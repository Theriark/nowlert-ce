"""#747, the operator's decision on the 503 "database is locked" after a
cold restart, without WAL. SQLite runs in rollback-journal mode: while a
reader holds the shared lock, a writer waits to commit, and every new reader
waits behind that writer, for at most the busy timeout (30 s, #738). A long
cold read could push new readers past it.

- Every connection waits the busy timeout (tests/test_database_busy.py, from
  #738, shows a page load waiting out a 6 s commit and succeeding).
- The cold-start pattern (a long reader, then a pending writer, then the
  Audit log's opening calls) completes.
- An all-time search, the one query that reads every event, releases the
  lock between windows of events, so a writer never waits for the whole
  search and no reader behind it does either.
"""

from __future__ import annotations

import re
import sqlite3
import sys
import threading
import time
from pathlib import Path

import pytest

from storage.audit_events import AuditEventStore
from storage.database import DEFAULT_BUSY_TIMEOUT_SECONDS, Database
from storage.destination_access import AccessControlledAuditEventStore
from storage.ownership import Actor

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import bench_audit_log as bench  # noqa: E402

ADMIN = Actor(bench.ADMIN_ID, "admin")


def test_every_connection_waits_the_busy_timeout(tmp_path):
    database = Database(tmp_path / "nowlert.db")
    database.migrate()
    with database.connect() as connection:
        assert connection.execute("PRAGMA busy_timeout").fetchone()[0] == int(DEFAULT_BUSY_TIMEOUT_SECONDS * 1000)
    # Background and scheduler work uses Database too; the few direct
    # connections (backups, restore, migration copies) pass a timeout.
    for path in (ROOT / "src").rglob("*.py"):
        for match in re.finditer(r"sqlite3\.connect\((?:[^()]|\([^()]*\))*\)", path.read_text(encoding="utf-8")):
            assert "timeout" in match.group(0), f"{path.relative_to(ROOT)}: {match.group(0)}"


def _hold_shared(path, seconds, held):
    connection = sqlite3.connect(path, timeout=5, isolation_level=None)
    try:
        connection.execute("BEGIN")
        connection.execute("SELECT COUNT(*) FROM audit_events").fetchone()
        held.set()
        time.sleep(seconds)
        connection.execute("COMMIT")
    finally:
        connection.close()


def test_a_long_reader_a_pending_writer_and_new_readers_all_complete(tmp_path):
    database = Database(tmp_path / "nowlert.db", timeout_seconds=5)
    database.migrate()
    bench.seed(database, 20_000, now=int(time.time()), destinations=30)
    store = AccessControlledAuditEventStore(database)
    held = threading.Event()
    reader = threading.Thread(target=_hold_shared, args=(database.path, 1.5, held))
    reader.start()
    assert held.wait(5)
    errors = []
    written = threading.Event()

    def write():
        try:
            store.write(ADMIN, "settings.update", "settings", None, "success", {"namespace": "platform"})
            written.set()
        except Exception as error:  # noqa: BLE001 - reported below
            errors.append(f"writer: {error}")

    writer = threading.Thread(target=write)
    writer.start()
    time.sleep(0.3)  # the writer now waits for the reader (pending lock)
    week = {"since": int(time.time()) - 7 * 86400}
    calls = {
        "page": lambda: (store.list_visible(ADMIN, 25, 0, **week), store.count_visible(ADMIN, **week)),
        "summary": lambda: store.summary_visible(ADMIN),
        "options": lambda: store.filter_options(ADMIN),
        "account": lambda: store.count_visible(ADMIN, category="account"),
        "search": lambda: store.count_visible(ADMIN, search="lab"),
    }

    def run(name, call):
        try:
            call()
        except Exception as error:  # noqa: BLE001 - reported below
            errors.append(f"{name}: {error}")

    readers = [threading.Thread(target=run, args=item) for item in calls.items()]
    started = time.monotonic()
    for thread in readers:
        thread.start()
    for thread in (reader, writer, *readers):
        thread.join(15)
    assert errors == []
    assert written.is_set()
    assert time.monotonic() - started < database.timeout_seconds


def test_an_all_time_search_lets_a_writer_in_between_windows(tmp_path):
    # Deterministic (#747 Test Engineer r4 L-2): a write is made exactly
    # between two windows of a search, by a connection that waits at most
    # one second. It commits only if the search holds no lock there; while
    # a window is read it could not (the control at the end).
    database = Database(tmp_path / "nowlert.db")
    database.migrate()
    bench.seed(database, 12_000, now=int(time.time()), destinations=30)
    writer = AuditEventStore(Database(database.path, timeout_seconds=1.0))
    written = []

    def write_between():
        written.append(writer.write(ADMIN, "settings.update", "settings", None, "success", {}))

    class Hooked(AccessControlledAuditEventStore):
        def _windows(self, connection, filters, descending):
            for index, window in enumerate(super()._windows(connection, filters, descending)):
                if index:
                    write_between()
                yield window

    store = Hooked(database)
    store.SEARCH_WINDOW = 5_000
    assert store.count_visible(ADMIN, search="no such text anywhere") == 0
    assert store.list_visible(ADMIN, 25, 0, search="no such text anywhere") == []
    # Three windows each: two writes per search, every one committed.
    assert len(written) == 4

    # The control: the same write while a read is under way fails.
    with database.connect() as connection:
        cursor = connection.execute("SELECT id FROM audit_events")
        cursor.fetchone()
        with pytest.raises(sqlite3.OperationalError, match="locked"):
            write_between()


def test_windowed_search_answers_exactly_as_one_statement(tmp_path):
    database = Database(tmp_path / "nowlert.db")
    database.migrate()
    bench.seed(database, 6_000, now=int(time.time()), destinations=30)
    windowed = AccessControlledAuditEventStore(database)
    windowed.SEARCH_WINDOW = 700
    whole = AccessControlledAuditEventStore(database)
    whole.SEARCH_WINDOW = 10_000_000
    for filters in ({"search": "lab 1"}, {"search": "destination", "sort": "oldest"},
                    {"search": "zzz", "label_action": ["health.check"]}):
        assert windowed.count_visible(ADMIN, **filters) == whole.count_visible(ADMIN, **filters)
        for offset in (0, 25, 900):
            assert [item.id for item in windowed.list_visible(ADMIN, 25, offset, **filters)] == \
                [item.id for item in whole.list_visible(ADMIN, 25, offset, **filters)], (filters, offset)


def test_the_health_integrity_check_gives_way_to_a_waiting_writer(tmp_path):
    # The cold-start stall: a long integrity check holds the read lock, a
    # writer waits to commit, and every new reader waits behind it. The
    # check now stops once a writer has waited INTEGRITY_WRITER_WAIT_SECONDS
    # and reports "deferred"; the writer and the readers go on.
    from storage import health as health_module
    from storage.health import HealthCheckService

    database = Database(tmp_path / "nowlert.db")
    database.migrate()
    bench.seed(database, 2_000, now=int(time.time()), destinations=30)
    service = HealthCheckService(database, None)
    service.INTEGRITY_RETRY_SECONDS = 3600  # no background retry in this test
    # A check that runs far longer than the writer may wait, while holding
    # the read lock (it reads the audit log once per step).
    service.INTEGRITY_SQL = (
        "WITH RECURSIVE step(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM step WHERE n < 50000000) "
        "SELECT COUNT(*) FROM step WHERE (SELECT COUNT(*) FROM audit_events WHERE id = step.n % 2000) >= 0"
    )
    health_module._INTEGRITY_CACHE.pop(str(database.path), None)
    store = AccessControlledAuditEventStore(database)
    timings = {}

    def check():
        begun = time.monotonic()
        timings["result"] = service._integrity_result()
        timings["check"] = time.monotonic() - begun

    def write():
        time.sleep(0.3)
        begun = time.monotonic()
        store.write(ADMIN, "settings.update", "settings", None, "success", {"namespace": "platform"})
        timings["writer"] = time.monotonic() - begun

    threads = [threading.Thread(target=check), threading.Thread(target=write)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(120)
    assert timings["result"] is health_module._CHECK_BUSY, timings  # deferred, not a result
    assert timings["writer"] < service.INTEGRITY_WRITER_WAIT_SECONDS + 3, timings
    # A reader right after is not stuck either.
    begun = time.monotonic()
    store.summary_visible(ADMIN)
    assert time.monotonic() - begun < 5


LONG_CHECK = (
    "WITH RECURSIVE step(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM step WHERE n < 50000000) "
    "SELECT COUNT(*) FROM step WHERE (SELECT COUNT(*) FROM audit_events WHERE id = step.n % 2000) >= 0"
)


def test_a_busy_database_check_is_neutral_and_completes_later(tmp_path):
    # #747 review r4 L1: a check that gave way to a writer is not an error
    # ("checked later: the database was busy"), and it completes in the
    # background once the database is quiet. With no passed check in the
    # last 24 hours it is a warning, not healthy (review r5 note 2).
    from storage import health as health_module
    from storage.health import HealthCheckService

    database = Database(tmp_path / "nowlert.db")
    database.migrate()
    bench.seed(database, 2_000, now=int(time.time()), destinations=30)
    service = HealthCheckService(database, None)
    service.INTEGRITY_SQL = LONG_CHECK
    service.INTEGRITY_RETRY_SECONDS = 2
    health_module._INTEGRITY_CACHE.pop(str(database.path), None)
    held = threading.Event()

    def writer():
        with database.transaction() as connection:
            connection.execute("INSERT INTO audit_events(action, resource_type, outcome, details_json, created_at)"
                               " VALUES ('settings.update', 'settings', 'success', '{}', 1)")
            held.set()
            time.sleep(3)  # a writer held for 3 s

    thread = threading.Thread(target=writer)
    checks = {}

    def check():
        held.wait(5)
        checks["first"] = service._database()
        # From here a check is quick: the retry runs it once the writer ended.
        service.INTEGRITY_SQL = "PRAGMA quick_check"

    checker = threading.Thread(target=check)
    thread.start()
    checker.start()
    checker.join(60)
    thread.join(60)
    first = checks["first"]
    assert first["status"] == "warning", first
    assert first["detail"] == "checked later: the database was busy", first
    # The database is quiet now: the background retry completes the check.
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and str(database.path) not in health_module._INTEGRITY_CACHE:
        time.sleep(0.1)
    assert health_module._INTEGRITY_CACHE[str(database.path)][1] == "ok"
    assert service._database()["detail"] == "Integrity check passed"


def test_a_busy_check_is_healthy_only_with_a_pass_in_the_last_day(tmp_path, monkeypatch):
    # #747 review r5 note 2.
    from storage import health as health_module
    from storage.health import HealthCheckService

    database = Database(tmp_path / "nowlert.db")
    database.migrate()
    now = 1_800_000_000
    service = HealthCheckService(database, None, clock=lambda: now)
    monkeypatch.setattr(service, "_integrity_result", lambda: health_module._CHECK_BUSY)
    key = str(database.path)
    try:
        health_module._INTEGRITY_CACHE[key] = (now - 3600, "ok")
        assert service._database()["status"] == "healthy"
        health_module._INTEGRITY_CACHE[key] = (now - 86_401, "ok")
        old = service._database()
        assert (old["status"], old["detail"]) == ("warning", "checked later: the database was busy")
        health_module._INTEGRITY_CACHE[key] = (now - 60, "*** in database main ***")
        assert service._database()["status"] == "warning"
        health_module._INTEGRITY_CACHE.pop(key)
        assert service._database()["status"] == "warning"
    finally:
        health_module._INTEGRITY_CACHE.pop(key, None)
