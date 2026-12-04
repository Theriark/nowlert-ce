"""Lock order: the database before Python locks (PR #732 review F3, F4).

A read request (Database.reading) holds its connection for the whole
request. Code that takes a Python lock and then waits on the database gate
(maintenance(), or a new connection behind a maintenance() waiter) deadlocks
against a read request that holds its connection and waits for that lock,
and every later request then blocks.
"""

from __future__ import annotations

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
