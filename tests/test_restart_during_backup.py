"""Test Engineer r4 H-1 on #747: a restart during a backup.

The background threads (scheduled backups, housekeeping, mailbox
synchronization) died on "database is locked" and stayed dead; the
interrupted backup kept today's slot, so it never ran again; a long
housekeeping run let no other writer in between its batches.
"""

from __future__ import annotations

import sqlite3
import threading
import time

from datetime import datetime, timezone

import pytest

from inputs.email_mailboxes import MailboxSyncScheduler
from storage import backup_scheduler as scheduler_module
from storage import background
from storage import housekeeping as housekeeping_module
from storage.audit_events import AuditEventStore
from storage.backup_scheduler import INTERRUPTED_OUTCOME, INTERRUPTED_RETRIES, BackupScheduler
from storage.backups import StateBackupStore
from storage.database import Database
from storage.housekeeping import HousekeepingService
from storage.housekeeping_scheduler import HousekeepingScheduler
from storage.users import UserStore


INSTANT = datetime(2026, 7, 22, 3, 0, tzinfo=timezone.utc).timestamp()
PERIOD = "daily:2026-07-22"


class Configuration:
    def __init__(self, data):
        self.data = data

    def get(self, *keys, default=None):
        value = self.data
        for key in keys:
            if not isinstance(value, dict) or key not in value:
                return default
            value = value[key]
        return value


class RecordingLog:
    def __init__(self):
        self.errors, self.infos = [], []

    def error(self, message, *args):
        self.errors.append(message % args)

    def info(self, message, *args):
        self.infos.append(message % args)


@pytest.fixture
def state(tmp_path, monkeypatch):
    monkeypatch.setattr(scheduler_module, "_ACTIVE_RUNS", set())
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    configuration = Configuration({
        "presentation": {"timezone": "UTC"},
        "platform": {"backups": {"schedule": "daily", "time": "02:00"}},
    })
    return database, admin, configuration


def _runs(database):
    with database.connect() as connection:
        return {
            str(row["period_key"]): dict(row)
            for row in connection.execute("SELECT * FROM backup_schedule_runs")
        }


def _crash_during_backup(database, backup_directory):
    """What a restart in the middle of a scheduled backup leaves: today's
    run row still open, and the backup's staging folder."""

    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO backup_schedule_runs(period_key, started_at) VALUES (?, ?)",
            (PERIOD, int(INSTANT)),
        )
    staging = backup_directory / f".create-{'a' * 32}"
    staging.mkdir(parents=True)
    (staging / "nowlert.db").write_bytes(b"partial")
    return staging


def test_a_backup_interrupted_by_a_restart_runs_again_and_leaves_nothing_behind(state, monkeypatch):
    database, _admin, configuration = state
    first = BackupScheduler(database, configuration, clock=lambda: INSTANT)
    staging = _crash_during_backup(database, first.store.backup_directory)

    # The next start: a new process, no backup running in it.
    monkeypatch.setattr(scheduler_module, "_ACTIVE_RUNS", set())
    second = BackupScheduler(database, configuration, clock=lambda: INSTANT)
    second.start()
    second.stop()
    assert StateBackupStore(database).sweep_restore_leftovers(at_startup=True) == 0
    assert not staging.exists()
    assert _runs(database)[PERIOD]["outcome"] == INTERRUPTED_OUTCOME

    result = second.run_due(INSTANT)

    assert result is not None and result["outcome"] == "success"
    runs = _runs(database)
    assert runs[PERIOD]["outcome"] == "success"
    kept = [key for key in runs if key.startswith(f"{PERIOD}:interrupted:")]
    assert len(kept) == 1 and runs[kept[0]]["outcome"] == INTERRUPTED_OUTCOME
    # Done for today: the next tick does not run it again.
    assert second.run_due(INSTANT) is None


def test_a_backup_that_keeps_being_interrupted_is_not_retried_forever(state):
    database, _admin, configuration = state
    scheduler = BackupScheduler(database, configuration, clock=lambda: INSTANT)
    for _attempt in range(INTERRUPTED_RETRIES + 1):
        with database.transaction() as connection:
            connection.execute(
                "INSERT INTO backup_schedule_runs(period_key, started_at, completed_at, outcome)"
                " VALUES (?, ?, ?, ?)",
                (PERIOD, int(INSTANT), int(INSTANT), INTERRUPTED_OUTCOME),
            )
        if _attempt < INTERRUPTED_RETRIES:
            with database.transaction() as connection:
                scheduler._free_interrupted_slot(connection, PERIOD)

    assert scheduler.run_due(INSTANT) is None
    assert _runs(database)[PERIOD]["outcome"] == INTERRUPTED_OUTCOME


def test_startup_does_not_fail_when_the_database_is_locked(state, monkeypatch):
    database, _admin, configuration = state
    recorded = RecordingLog()
    monkeypatch.setattr(scheduler_module, "log", recorded)
    scheduler = BackupScheduler(database, configuration, clock=lambda: INSTANT)

    def locked():
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(scheduler, "close_interrupted_runs", locked)
    scheduler.start()
    scheduler.stop()

    assert scheduler._closed_interrupted is False
    assert recorded.errors and "OperationalError" in recorded.errors[0]


def _fails_then_works(calls, ready):
    def step():
        calls.append(time.monotonic())
        if len(calls) <= 2:
            raise sqlite3.OperationalError("database is locked")
        ready.set()
    return step


def test_the_backup_thread_survives_a_locked_database(state, monkeypatch):
    database, _admin, configuration = state
    recorded = RecordingLog()
    monkeypatch.setattr(background, "log", recorded)
    scheduler = BackupScheduler(database, configuration, clock=lambda: INSTANT)
    scheduler.interval = 0.01
    calls, ready = [], threading.Event()
    monkeypatch.setattr(scheduler, "run_due", _fails_then_works(calls, ready))

    scheduler.start()
    try:
        assert ready.wait(5)
        assert scheduler._thread.is_alive()
    finally:
        scheduler.stop()
    assert len(recorded.errors) == 2
    assert "Scheduled backups failed (OperationalError: database is locked)" in recorded.errors[0]
    assert recorded.infos and "works again" in recorded.infos[0]
    # Backoff: the second wait is twice the first.
    assert calls[2] - calls[1] >= 0.02


def test_the_housekeeping_thread_survives_a_locked_database(state, monkeypatch):
    database, _admin, _configuration = state
    recorded = RecordingLog()
    monkeypatch.setattr(background, "log", recorded)
    scheduler = HousekeepingScheduler(database, Configuration({}))
    scheduler.interval = 0.01
    calls, ready = [], threading.Event()
    monkeypatch.setattr(scheduler, "run_due", _fails_then_works(calls, ready))

    scheduler.start()
    try:
        assert ready.wait(5)
        assert scheduler._thread.is_alive()
    finally:
        scheduler.stop()
    assert len(recorded.errors) == 2 and "Housekeeping failed" in recorded.errors[0]


def test_the_mailbox_thread_survives_a_really_locked_database(tmp_path, monkeypatch):
    recorded = RecordingLog()
    monkeypatch.setattr(background, "log", recorded)
    database = Database(tmp_path / "state" / "nowlert.db", timeout_seconds=0.1)
    database.migrate()
    scheduler = MailboxSyncScheduler(database)
    scheduler.interval_seconds = 0.02
    results, worked = [], threading.Event()
    real_sync = scheduler.service.sync_ready_mailboxes

    def sync():
        results.append(real_sync())
        worked.set()

    monkeypatch.setattr(scheduler.service, "sync_ready_mailboxes", sync)
    holder = sqlite3.connect(database.path, isolation_level=None)
    holder.execute("BEGIN EXCLUSIVE")
    scheduler.start()
    try:
        deadline = time.monotonic() + 5
        while not recorded.errors and time.monotonic() < deadline:
            time.sleep(0.01)
        assert recorded.errors and "database is locked" in recorded.errors[0]
        holder.rollback()
        assert worked.wait(5)
        assert scheduler._thread.is_alive()
    finally:
        holder.close()
        scheduler.stop()
    assert results and all(result == [] for result in results)


def test_messages_from_other_errors_are_not_logged(monkeypatch):
    recorded = RecordingLog()
    monkeypatch.setattr(background, "log", recorded)
    stop, calls = threading.Event(), []

    def step():
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("server said: access_token=throwaway-test-value")
        stop.set()

    background.keep_running("Mailbox synchronization", stop, 0.01, step, first_delay=0)

    assert recorded.errors == ["Mailbox synchronization failed (RuntimeError); trying again in 0 s"]


def test_housekeeping_lets_a_waiting_writer_in_between_batches(tmp_path, monkeypatch):
    monkeypatch.setattr(housekeeping_module, "_BATCH_SIZE", 10)
    now = int(time.time())
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    with database.transaction() as connection:
        connection.executemany(
            "INSERT INTO audit_events(action, resource_type, outcome, details_json, created_at)"
            " VALUES ('settings.update', 'settings', 'success', '{}', ?)",
            [(now - 400 * 86400,)] * 45,
        )
    service = HousekeepingService(database, clock=lambda: now)
    audit = AuditEventStore(database)
    written, yields = [], []
    real_yield = database.yield_to_writers

    def yield_to_writers(*args, **kwargs):
        # A writer arrives while the first batch commits: it goes before
        # the second batch, not after the whole run.
        if not yields:
            writer = threading.Thread(target=lambda: written.append(
                audit.write(None, "settings.update", "settings", None, "success", {})
            ))
            writer.start()
            deadline = time.monotonic() + 5
            while database.writer_waiting_seconds() == 0 and not written and time.monotonic() < deadline:
                time.sleep(0.001)
            real_yield(*args, **kwargs)
            yields.append(bool(written))
            writer.join(5)
            return
        yields.append(bool(written))
        real_yield(*args, **kwargs)

    monkeypatch.setattr(database, "yield_to_writers", yield_to_writers)
    removed = service._delete_before("audit_events", "created_at", now - 365 * 86400)

    assert removed == 45
    assert len(yields) == 4
    assert yields[0] is True


def test_yield_to_writers_returns_at_once_without_writers_and_waits_for_one(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    started = time.monotonic()
    database.yield_to_writers()
    assert time.monotonic() - started < 0.05

    release = threading.Event()

    def writer():
        with database.transaction():
            release.wait(5)

    thread = threading.Thread(target=writer)
    thread.start()
    while database.writer_waiting_seconds() == 0:
        time.sleep(0.001)
    threading.Timer(0.1, release.set).start()
    started = time.monotonic()
    database.yield_to_writers(limit_seconds=2)
    waited = time.monotonic() - started
    thread.join(5)
    assert 0.05 <= waited < 1.5
