"""Lock order: the database before Python locks (PR #732 review F3, F4).

A read request (Database.reading) holds its connection for the whole
request. Code that takes a Python lock and then waits on the database gate
(maintenance(), or a new connection behind a maintenance() waiter) deadlocks
against a read request that holds its connection and waits for that lock,
and every later request then blocks.
"""

from __future__ import annotations

import json
import threading
import time

from storage.audit_events import AuditEventStore
from storage.backups import StateBackupStore
from storage.database import Database
from storage.destination_access import _SYSTEM_ROUTE_RECONCILE_LOCK, SystemRoutingRouteStore
from storage.ownership import Actor
from storage.users import UserStore


def _wait_until(condition, timeout=10.0):
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "condition not reached"
        time.sleep(0.01)


def _run(threads, deadline_seconds=20):
    for thread in threads:
        thread.start()


def _finish(threads, deadline_seconds=20):
    deadline = time.monotonic() + deadline_seconds
    for thread in threads:
        thread.join(timeout=max(0.0, deadline - time.monotonic()))
    return [thread.name for thread in threads if thread.is_alive()]


def _database(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    return database


def test_a_backup_does_not_hang_a_read_request_listing_backups(tmp_path):
    # F3: create() took _lock and then maintenance(); GET /backups (inside
    # reading(), holding its connection) calls list(), which takes _lock.
    database = _database(tmp_path)
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    backups = StateBackupStore(
        database,
        audit=AuditEventStore(database),
        secret_directory=tmp_path / "state" / "secrets",
        backup_directory=tmp_path / "backups",
    )
    reading, go, errors, results = threading.Event(), threading.Event(), [], {}

    def read_request():
        try:
            with database.reading():
                reading.set()
                go.wait(timeout=10)
                results["list"] = backups.list(admin.actor)
        except Exception as error:  # surfaced below
            errors.append(error)

    def backup():
        try:
            results["backup"] = backups.create(admin.actor)
        except Exception as error:  # surfaced below
            errors.append(error)

    reader = threading.Thread(target=read_request, name="reader", daemon=True)
    creator = threading.Thread(target=backup, name="backup", daemon=True)
    reader.start()
    reading.wait(timeout=10)
    creator.start()
    # The backup is waiting in maintenance() for the reader's connection.
    _wait_until(lambda: database._maintenance_waiters == 1)
    go.set()

    assert _finish([reader, creator]) == []
    assert errors == []
    assert "backup" in results and isinstance(results["list"], list)


def test_route_reconcile_does_not_hang_against_a_read_request(tmp_path):
    # F4: _reconcile_catalogue_route_matrix took its lock and then opened a
    # connection; a read request holds its connection and waits for the lock.
    database = _database(tmp_path)
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    store = SystemRoutingRouteStore(database)
    reading, go, errors = threading.Event(), threading.Event(), []

    def guarded(name, function):
        def run():
            try:
                function()
            except Exception as error:  # surfaced below
                errors.append((name, error))
        return threading.Thread(target=run, name=name, daemon=True)

    def read_request():
        with database.reading():
            reading.set()
            go.wait(timeout=10)
            store.list_visible_safe(Actor(admin.id, "admin"))

    def maintenance():
        with database.maintenance():
            pass

    reader = guarded("reader", read_request)
    maintainer = guarded("maintenance", maintenance)
    reconciler = guarded("reconcile", store._reconcile_catalogue_route_matrix)
    reader.start()
    reading.wait(timeout=10)
    maintainer.start()
    _wait_until(lambda: database._maintenance_waiters == 1)
    reconciler.start()
    # The reconciler waits for a connection behind the maintenance waiter
    # (two threads wait on the gate), and must not hold the lock meanwhile.
    _wait_until(lambda: len(database._gate._waiters) >= 2)
    assert not _SYSTEM_ROUTE_RECONCILE_LOCK.locked()
    go.set()

    assert _finish([reader, maintainer, reconciler]) == []
    assert errors == []


# --- PR #733 Test Engineer P-4: the integrity check gives way ---------------

def test_a_health_check_gives_way_to_a_backup_and_new_requests_do_not_wait(tmp_path, monkeypatch):
    # The check holds a connection while it reads the whole database; a
    # backup's maintenance() waits for it and blocks every new connection.
    # Here the check never ends on its own: only giving way lets them run.
    from storage import health as health_module
    from storage.health import HealthCheckService

    database = _database(tmp_path)
    monkeypatch.setattr(health_module, "_INTEGRITY_CACHE", {})
    monkeypatch.setattr(
        HealthCheckService,
        "INTEGRITY_SQL",
        "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c",
    )
    monkeypatch.setattr(HealthCheckService, "INTEGRITY_PROGRESS_STEPS", 1000)
    service = HealthCheckService(database, None)
    results, order = {}, []

    def health():
        results["health"] = service._database()

    def backup():
        with database.maintenance():
            order.append("backup")

    def request():
        with database.connect() as connection:
            connection.execute("SELECT 1")
        order.append("request")

    checker = threading.Thread(target=health, daemon=True)
    checker.start()
    # The check is running and holds its connection.
    _wait_until(lambda: health_module._INTEGRITY_LOCK.locked() and database._active_connections == 1)
    backup_thread = threading.Thread(target=backup, daemon=True)
    request_thread = threading.Thread(target=request, daemon=True)
    backup_thread.start()
    _wait_until(lambda: database._maintenance_waiters == 1 or order)
    request_thread.start()

    assert _finish([checker, backup_thread, request_thread], deadline_seconds=10) == []
    assert order == ["backup", "request"]
    check = results["health"]
    assert check["status"] == "warning"
    assert "deferred while a backup or restore runs" in json.dumps(check)


def test_the_integrity_result_is_reused_for_a_while(tmp_path, monkeypatch):
    from storage import health as health_module
    from storage.health import HealthCheckService

    database = _database(tmp_path)
    monkeypatch.setattr(health_module, "_INTEGRITY_CACHE", {})
    now = [1_800_000_000.0]
    service = HealthCheckService(database, None, clock=lambda: now[0])
    calls = []
    real_connect = database.connect

    def counting_connect():
        calls.append(1)
        return real_connect()

    monkeypatch.setattr(database, "connect", counting_connect)
    assert service._database()["status"] == "healthy"
    assert service._database()["status"] == "healthy"
    assert len(calls) == 1, "the second check reuses the result"
    now[0] += HealthCheckService.INTEGRITY_CACHE_SECONDS + 1
    assert service._database()["status"] == "healthy"
    assert len(calls) == 2


def test_a_stale_result_is_not_shown_as_current_while_maintenance_waits(tmp_path, monkeypatch):
    # Review note 1: past the reuse window, a check that cannot run reports
    # "deferred" instead of the old result.
    from storage import health as health_module
    from storage.health import HealthCheckService

    database = _database(tmp_path)
    monkeypatch.setattr(health_module, "_INTEGRITY_CACHE", {})
    now = [1_800_000_000.0]
    service = HealthCheckService(database, None, clock=lambda: now[0])
    assert service._database()["status"] == "healthy"

    waiting = [True]
    monkeypatch.setattr(database, "maintenance_waiting", lambda: waiting[0])
    # Within the window the recent result is used, even while maintenance waits.
    assert service._database()["status"] == "healthy"
    # Past it, the old result is not presented as current.
    now[0] += HealthCheckService.INTEGRITY_CACHE_SECONDS + 1
    check = service._database()
    assert check["status"] == "warning"
    assert "deferred while a backup or restore runs" in json.dumps(check)
    # Another request checking at the same moment: deferred too, with a
    # neutral text (no backup is running).
    waiting[0] = False
    with health_module._INTEGRITY_LOCK:
        busy = service._database()
    assert busy["status"] == "warning"
    assert "database check deferred; showing again shortly" in json.dumps(busy)
    assert "backup" not in json.dumps(busy)
    # Once nothing waits, a new check runs and is current again.
    assert service._database()["status"] == "healthy"


def test_a_restore_forgets_the_integrity_result(tmp_path, monkeypatch):
    # Review note 2: the cached result described the database file a restore
    # replaced.
    from storage import health as health_module
    from storage.health import HealthCheckService

    database = _database(tmp_path)
    monkeypatch.setattr(health_module, "_INTEGRITY_CACHE", {})
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    backups = StateBackupStore(
        database,
        audit=AuditEventStore(database),
        secret_directory=tmp_path / "state" / "secrets",
        backup_directory=tmp_path / "backups",
    )
    backup = backups.create(admin.actor)
    HealthCheckService(database, None)._database()
    assert str(database.path) in health_module._INTEGRITY_CACHE

    backups.restore(admin.actor, backup.id, backup.id)

    assert str(database.path) not in health_module._INTEGRITY_CACHE
