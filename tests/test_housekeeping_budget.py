"""Operator decision on #747 H-2: a housekeeping run deletes for a bounded
time; what is left goes on in the next runs, and Settings says how many old
records are still being removed."""

from __future__ import annotations

from datetime import datetime, timezone

from api.security import hash_password
from storage import housekeeping as housekeeping_module
from storage.audit_events import AuditEventStore
from storage.database import Database
from storage.housekeeping import PARTIAL_OUTCOME, HousekeepingService
from storage.housekeeping_scheduler import HousekeepingScheduler
from storage.users import UserStore


PASSWORD = "correct horse battery staple"
# 2033-05-18 03:33 UTC: after the 00:00 run time.
NOW = 2_000_000_000


def fast_hash(password: str) -> str:
    return hash_password(password, iterations=1_000)


class _Configuration:
    def reload(self):
        return None


def _state(tmp_path, monkeypatch, *, old=60, recent=10):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database, password_hasher=fast_hash).bootstrap_admin("administrator", PASSWORD)
    HousekeepingService(database, clock=lambda: NOW).update_settings(
        admin.actor,
        {
            "enabled": True,
            "time": "00:00",
            "delivery_history_days": 90,
            "audit_history_days": 90,
            "backup_run_history_days": 180,
        },
    )
    with database.transaction() as connection:
        connection.executemany(
            "INSERT INTO audit_events(action, resource_type, outcome, details_json, created_at)"
            " VALUES ('settings.update', 'settings', 'success', '{}', ?)",
            [(NOW - 200 * 86400,)] * old + [(NOW - 86400,)] * recent,
        )
    for name in ("STEP_FIRST_ROWIDS", "STEP_MIN_ROWIDS", "STEP_MAX_ROWIDS"):
        monkeypatch.setattr(housekeeping_module, name, 10)
    return database, admin


def _service(database):
    # Its audit events carry this test's time, not "old" ones.
    return HousekeepingService(database, audit=AuditEventStore(database, clock=lambda: NOW), clock=lambda: NOW)


def _paced(service, step_seconds):
    """No real pauses; every step takes step_seconds by the service's clock."""

    ticks = {"now": 0.0}

    def monotonic():
        ticks["now"] += step_seconds / 2
        return ticks["now"]

    service.monotonic = monotonic
    service.sleep = lambda seconds: None
    return service


def _old_audit(database):
    with database.connect() as connection:
        return connection.execute(
            "SELECT COUNT(*) FROM audit_events WHERE created_at < ?", (NOW - 90 * 86400,)
        ).fetchone()[0]


def test_a_run_stops_at_its_budget_and_the_next_runs_finish(tmp_path, monkeypatch):
    database, admin = _state(tmp_path, monkeypatch)
    monkeypatch.setattr(housekeeping_module, "RUN_BUDGET_SECONDS", 2.0)
    # A step takes 1 s of deleting: two steps (20 rowids) per run.
    service = _paced(_service(database), 1.0)

    first = service.run(admin.actor)

    assert first["outcome"] == PARTIAL_OUTCOME
    left = _old_audit(database)
    assert 0 < left < 60
    status = service.status()["cleanup"]
    assert status == {"rows_left": left, "in_progress": True}
    assert service.last_outcome() == PARTIAL_OUTCOME

    outcomes = []
    for _run in range(10):
        outcomes.append(service.run(admin.actor)["outcome"])
        if outcomes[-1] == "success":
            break
    assert outcomes[-1] == "success" and set(outcomes[:-1]) <= {PARTIAL_OUTCOME}
    assert _old_audit(database) == 0
    assert service.status()["cleanup"] == {"rows_left": 0, "in_progress": False}
    with database.connect() as connection:
        # The recent events stay.
        assert connection.execute("SELECT COUNT(*) FROM audit_events WHERE created_at >= ?",
                                  (NOW - 90 * 86400,)).fetchone()[0] >= 10


def test_pauses_do_not_count_against_the_budget(tmp_path, monkeypatch):
    database, admin = _state(tmp_path, monkeypatch, old=30)
    monkeypatch.setattr(housekeeping_module, "RUN_BUDGET_SECONDS", 3.0)
    service = _paced(_service(database), 0.5)
    pauses = []
    service.sleep = pauses.append

    result = service.run(admin.actor)

    # The steps of 0.5 s (45 or so rowids, 10 per step) fit in the 3 s
    # budget although the pauses (1.5 s each) add up to more.
    assert result["outcome"] == "success" and result["audit_deleted"] >= 30
    assert _old_audit(database) == 0
    assert sum(pauses) > 3.0


def test_the_scheduler_continues_a_partial_run_once_per_slot(tmp_path, monkeypatch):
    database, admin = _state(tmp_path, monkeypatch)
    monkeypatch.setattr(housekeeping_module, "RUN_BUDGET_SECONDS", 2.0)
    scheduler = HousekeepingScheduler(database, _Configuration(), clock=lambda: NOW)
    scheduler.service = _paced(_service(database), 1.0)

    first = scheduler.run_due(now=NOW)
    assert first["period"] == f"daily:{datetime.fromtimestamp(NOW, timezone.utc):%Y-%m-%d}"
    assert first["outcome"] == PARTIAL_OUTCOME

    # The same 15-minute slot: one continuation, then nothing.
    second = scheduler.run_due(now=NOW + 60)
    assert second is not None and second["period"].startswith("continue:")
    if second["outcome"] == PARTIAL_OUTCOME:
        assert scheduler.run_due(now=NOW + 120) is None

    # Later slots go on until nothing is left; then only the daily run.
    moment = NOW
    for _slot in range(20):
        if scheduler.service.last_outcome() == "success":
            break
        moment += 15 * 60
        scheduler.run_due(now=moment)
    assert scheduler.service.last_outcome() == "success"
    assert _old_audit(database) == 0
    assert scheduler.run_due(now=moment + 15 * 60) is None


def test_no_continuation_after_a_complete_run(tmp_path, monkeypatch):
    database, _admin = _state(tmp_path, monkeypatch, old=5)
    scheduler = HousekeepingScheduler(database, _Configuration(), clock=lambda: NOW)
    scheduler.service = _paced(_service(database), 0.01)

    assert scheduler.run_due(now=NOW)["outcome"] == "success"
    assert scheduler.run_due(now=NOW + 15 * 60) is None


def test_a_step_that_wrote_much_pauses_long_enough_to_cap_the_write_rate(tmp_path, monkeypatch):
    # Review of 054b90b: on a slow disk the paced steps alone still filled
    # it after a few minutes. A step's writes (twice its journal) are
    # followed by a pause that keeps the average under the cap.
    database, admin = _state(tmp_path, monkeypatch, old=5, recent=0)
    service = _paced(_service(database), 0.01)
    pauses = []
    service.sleep = pauses.append
    monkeypatch.setattr(service, "_journal_bytes", lambda: 1024 * 1024)

    service.run(admin.actor)

    cap = housekeeping_module.STEP_MAX_WRITE_BYTES_PER_SECOND
    assert pauses and min(pauses) >= 2 * 1024 * 1024 / cap


def test_the_journal_is_read_inside_the_step(tmp_path, monkeypatch):
    # The real journal of a step: present before its commit, with the
    # changed pages in it.
    database, admin = _state(tmp_path, monkeypatch, old=5, recent=0)
    service = _paced(_service(database), 0.01)
    seen = []
    real = service._journal_bytes
    monkeypatch.setattr(service, "_journal_bytes", lambda: seen.append(real()) or seen[-1])

    service.run(admin.actor)

    assert seen and max(seen) > 0


def test_a_step_that_runs_too_long_is_rolled_back_and_done_smaller(tmp_path, monkeypatch):
    # A step's DELETE that has to read its pages from a slow disk is stopped
    # after STEP_MAX_STATEMENT_SECONDS, rolled back, and done again in a
    # quarter of the range; nothing is lost and nothing is deleted twice.
    database, admin = _state(tmp_path, monkeypatch, old=40, recent=0)
    for name, value in (("STEP_FIRST_ROWIDS", 40), ("STEP_MIN_ROWIDS", 10), ("STEP_MAX_ROWIDS", 40)):
        monkeypatch.setattr(housekeeping_module, name, value)
    monkeypatch.setattr(housekeeping_module, "STEP_MAX_DELETE_ROWS", 40)
    monkeypatch.setattr(housekeeping_module, "STEP_MAX_STATEMENT_SECONDS", -1.0)  # every guarded step is too long
    service = _paced(_service(database), 0.01)
    pauses = []
    service.sleep = pauses.append
    interrupted = []
    real_transaction = database.transaction

    from contextlib import contextmanager

    @contextmanager
    def watched():
        try:
            with real_transaction() as connection:
                yield connection
        except Exception as error:
            interrupted.append(str(error))
            raise

    monkeypatch.setattr(database, "transaction", watched)

    result = service.run(admin.actor)

    # The 40-rowid step was stopped; steps of 10 (the smallest, unguarded)
    # deleted everything.
    assert interrupted and all("interrupt" in text for text in interrupted)
    assert result["outcome"] == "success"
    assert _old_audit(database) == 0
    assert result["audit_deleted"] >= 40


def test_a_run_also_ends_after_its_time_in_all(tmp_path, monkeypatch):
    # With the write cap the pauses dominate on a slow disk: a run stops
    # after RUN_MAX_SECONDS in all, although little of its deleting budget
    # is used.
    database, admin = _state(tmp_path, monkeypatch, old=60, recent=0)
    monkeypatch.setattr(housekeeping_module, "RUN_MAX_SECONDS", 5.0)
    service = _service(database)
    clock = {"now": 0.0}

    def monotonic():
        clock["now"] += 0.001
        return clock["now"]

    def sleep(seconds):
        clock["now"] += 2.0  # every pause takes 2 s

    service.monotonic = monotonic
    service.sleep = sleep

    result = service.run(admin.actor)

    assert result["outcome"] == PARTIAL_OUTCOME
    assert 0 < _old_audit(database) < 60


def test_a_step_deletes_at_most_its_row_cap(tmp_path, monkeypatch):
    # Test Engineer r6: a step may cover a wide range of rowids, but it
    # deletes at most STEP_MAX_DELETE_ROWS, so no commit writes thousands
    # of rows' pages at once.
    database, admin = _state(tmp_path, monkeypatch, old=40, recent=0)
    for name, value in (("STEP_FIRST_ROWIDS", 1000), ("STEP_MIN_ROWIDS", 1000), ("STEP_MAX_ROWIDS", 1000)):
        monkeypatch.setattr(housekeeping_module, name, value)
    monkeypatch.setattr(housekeeping_module, "STEP_MAX_DELETE_ROWS", 6)
    service = _paced(_service(database), 0.01)
    removed_per_step = []
    real_transaction = database.transaction

    from contextlib import contextmanager

    @contextmanager
    def counted():
        with real_transaction() as connection:
            before = connection.total_changes
            yield connection
            removed_per_step.append(connection.total_changes - before)

    monkeypatch.setattr(database, "transaction", counted)
    service.run(admin.actor)

    assert _old_audit(database) == 0
    deleting = [count for count in removed_per_step if count]
    assert max(deleting) <= 6 + 1  # the run's own bookkeeping rows are single writes
    assert sum(1 for count in deleting if count == 6) >= 6


def test_an_empty_step_does_not_grow_the_next(tmp_path, monkeypatch):
    # Test Engineer r6: never grow the step after empty or cheap ranges.
    database, admin = _state(tmp_path, monkeypatch, old=3, recent=0)
    # 400 recent rows between two old ones.
    with database.transaction() as connection:
        connection.executemany(
            "INSERT INTO audit_events(action, resource_type, outcome, details_json, created_at)"
            " VALUES ('settings.update', 'settings', 'success', '{}', ?)",
            [(NOW - 86400,)] * 400 + [(NOW - 200 * 86400,)],
        )
    seen = []
    real = housekeeping_module.next_step_size
    monkeypatch.setattr(housekeeping_module, "next_step_size", lambda size, took: seen.append(size) or real(size, took))
    service = _paced(_service(database), 0.0001)

    service.run(admin.actor)

    assert _old_audit(database) == 0
    # Sized again only after the steps that deleted something (the first
    # and the last), never after the 40 empty ones in between.
    assert len(seen) <= 3


def test_a_slow_step_is_logged(tmp_path, monkeypatch):
    database, admin = _state(tmp_path, monkeypatch, old=5, recent=0)
    warnings = []

    class Recording:
        def warning(self, message, *args):
            warnings.append(message % args)

    monkeypatch.setattr(housekeeping_module, "log", Recording())
    service = _paced(_service(database), 3.0)  # every step "takes" 3 s

    service._delete_before("audit_events", "created_at", NOW - 90 * 86400)

    assert warnings and warnings[0].startswith("Housekeeping step on audit_events took 3.0 s (delete 1.50 s, commit 1.50 s:")


def test_the_backlog_is_counted_at_most_once_in_a_while(tmp_path, monkeypatch):
    # Counting a large backlog reads its whole index range, and commits wait
    # for that read: status() keeps the count for CLEANUP_COUNT_SECONDS, and
    # a finished run makes the next status count again.
    database, admin = _state(tmp_path, monkeypatch, old=30, recent=0)
    monkeypatch.setattr(housekeeping_module, "_CLEANUP_COUNTS", {})
    monkeypatch.setattr(housekeeping_module, "RUN_BUDGET_SECONDS", 1.0)
    service = _paced(_service(database), 1.0)

    first = service.status()["cleanup"]["rows_left"]
    with database.transaction() as connection:
        connection.execute("DELETE FROM audit_events WHERE rowid IN (SELECT rowid FROM audit_events LIMIT 5)")
    assert service.status()["cleanup"]["rows_left"] == first  # kept

    service.run(admin.actor)
    assert service.status()["cleanup"]["rows_left"] == _old_audit(database) < first


def test_a_commit_gives_way_to_a_reader_instead_of_making_requests_queue(tmp_path, monkeypatch):
    # Test Engineer r7: a step's commit waited 9.8 s for a reader, and
    # every new request queued behind it. The commit now waits at most
    # STEP_COMMIT_WAIT_SECONDS, rolls the step back (new readers go on), and
    # does it again after its pause, once the reader is done.
    import sqlite3
    import threading
    import time

    database, admin = _state(tmp_path, monkeypatch, old=20, recent=0)
    service = _service(database)
    pauses = []
    reader = sqlite3.connect(database.path, check_same_thread=False)
    cursor = reader.execute("SELECT id FROM audit_events")
    cursor.fetchone()  # holds a shared lock until the cursor is done

    def release():
        time.sleep(0.6)
        cursor.fetchall()
        reader.close()

    def pause(seconds):
        pauses.append(seconds)
        time.sleep(0.05)

    service.sleep = pause
    threading.Thread(target=release).start()
    started = time.monotonic()
    removed = service._delete_before("audit_events", "created_at", NOW - 90 * 86400)

    assert removed >= 20 and _old_audit(database) == 0
    assert service._gave_way >= 1
    # A new reader was never kept out for long: each attempt ended within
    # about STEP_COMMIT_WAIT_SECONDS.
    assert time.monotonic() - started < 5


def test_housekeeping_reads_every_history_table_through_its_time_index(tmp_path):
    # #747 Code Reviewer r7 note 2: the rowid bounds of the records past
    # their retention, and the backlog count Settings shows, use an index on
    # the table's timestamp instead of reading every row.
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    with database.connect() as connection:
        for _setting, table, column, extra in HousekeepingService._RETAINED:
            for sql in (
                f"SELECT MIN(rowid), MAX(rowid) FROM {table} WHERE {column} < ?{extra}",
                f"SELECT COUNT(*) FROM {table} WHERE {column} < ?{extra}",
            ):
                plan = " | ".join(row[-1] for row in connection.execute("EXPLAIN QUERY PLAN " + sql, (NOW,)))
                assert "USING" in plan and "INDEX" in plan and f"({column}<?)" in plan, (table, plan)


def test_a_partial_run_is_audited_as_partial(tmp_path, monkeypatch):
    # Test Engineer r7 L-3: the Audit log's outcome and its details agree.
    database, admin = _state(tmp_path, monkeypatch)
    monkeypatch.setattr(housekeeping_module, "RUN_BUDGET_SECONDS", 1.0)
    service = _paced(_service(database), 1.0)

    result = service.run(admin.actor)

    assert result["outcome"] == PARTIAL_OUTCOME
    with database.connect() as connection:
        row = connection.execute(
            "SELECT outcome, details_json FROM audit_events WHERE action = 'housekeeping.run'"
            " ORDER BY id DESC LIMIT 1"
        ).fetchone()
    assert row["outcome"] == "partial" and '"outcome":"partial"' in row["details_json"]


def test_saving_the_settings_counts_the_backlog_again(tmp_path, monkeypatch):
    # After a retention change Settings shows the new backlog at once, not
    # the count kept from before.
    database, admin = _state(tmp_path, monkeypatch, old=30, recent=10)
    monkeypatch.setattr(housekeeping_module, "_CLEANUP_COUNTS", {})
    service = _service(database)
    before = service.status()["cleanup"]["rows_left"]
    assert before >= 30

    service.update_settings(admin.actor, {**service.settings(), "audit_history_days": 0})

    assert service.status()["cleanup"]["rows_left"] < before


def test_always_active_readers_still_let_a_run_delete(tmp_path, monkeypatch):
    # #747 Code Reviewer r8 F1: with a reader always active (each holds the
    # database for 0.3 s, longer than a commit gives way after), the
    # commits give way at first, then wait longer and longer (0.2, 0.4 s)
    # until one goes through: the run still deletes, and says how often it
    # gave way.
    import sqlite3
    import threading
    import time

    database, admin = _state(tmp_path, monkeypatch, old=60, recent=0)
    monkeypatch.setattr(housekeeping_module, "RUN_MAX_SECONDS", 30.0)
    service = _service(database)
    service.sleep = lambda seconds: time.sleep(0.01)
    stop = threading.Event()

    def reader(offset):
        connection = sqlite3.connect(database.path, timeout=10)
        time.sleep(offset)
        while not stop.is_set():
            cursor = connection.execute("SELECT id FROM audit_events")
            cursor.fetchone()
            time.sleep(0.3)
            cursor.close()
        connection.close()

    threads = [threading.Thread(target=reader, args=(offset,)) for offset in (0.0, 0.15)]
    for thread in threads:
        thread.start()
    time.sleep(0.2)
    try:
        result = service.run(admin.actor)
    finally:
        stop.set()
        for thread in threads:
            thread.join(5)

    assert result["audit_deleted"] >= 10
    assert result["steps_given_way"] >= 1


def test_the_commit_wait_grows_after_five_give_ways_in_a_row(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    service = HousekeepingService(database)
    waits = []
    for in_a_row in range(10):
        service._gave_way_in_a_row = in_a_row
        waits.append(service._commit_wait())
    assert waits == [0.1, 0.1, 0.1, 0.1, 0.1, 0.2, 0.4, 0.8, 1.0, 1.0]
