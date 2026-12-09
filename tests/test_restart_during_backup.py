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
import requests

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
    for name in ("STEP_FIRST_ROWIDS", "STEP_MIN_ROWIDS", "STEP_MAX_ROWIDS"):
        monkeypatch.setattr(housekeeping_module, name, 10)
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
    assert len(yields) == 5
    assert yields[0] is True


def test_housekeeping_deletes_in_short_steps_with_a_pause_after_each(tmp_path, monkeypatch):
    # #747 Test Engineer r5 H-2: old and recent events mixed in rowid order
    # (as when created_at does not follow insertion); only the old ones go,
    # a range of rowids per transaction, each followed by a pause at least
    # as long as the step.
    for name, value in (("STEP_FIRST_ROWIDS", 7), ("STEP_MIN_ROWIDS", 7), ("STEP_MAX_ROWIDS", 7)):
        monkeypatch.setattr(housekeeping_module, name, value)
    now = int(time.time())
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    ages = [(index * 37) % 500 for index in range(100)]
    with database.transaction() as connection:
        connection.executemany(
            "INSERT INTO audit_events(action, resource_type, outcome, details_json, created_at)"
            " VALUES ('settings.update', 'settings', 'success', '{}', ?)",
            [(now - age * 86400,) for age in ages],
        )
    service = HousekeepingService(database, clock=lambda: now)
    pauses, transactions = [], []
    service.sleep = pauses.append
    real_transaction = database.transaction

    def counted():
        transactions.append(1)
        return real_transaction()

    monkeypatch.setattr(database, "transaction", counted)
    removed = service._delete_before("audit_events", "created_at", now - 90 * 86400)

    assert removed == sum(1 for age in ages if age > 90)
    with database.connect() as connection:
        left = [row[0] for row in connection.execute("SELECT created_at FROM audit_events")]
    assert sorted(left) == sorted(now - age * 86400 for age in ages if age <= 90)
    # Steps cover the rowids from the first to the last old event, 7 each.
    old_rowids = [index + 1 for index, age in enumerate(ages) if age > 90]
    assert len(transactions) == -(-(max(old_rowids) - min(old_rowids) + 1) // 7)
    assert len(pauses) == len(transactions) and min(pauses) >= housekeeping_module.STEP_MIN_PAUSE_SECONDS


def test_a_slow_step_is_followed_by_a_longer_pause(tmp_path, monkeypatch):
    # The pause is STEP_PAUSE_FACTOR times the whole step, commit included:
    # on a slow disk the cleanup slows down with it.
    now = int(time.time())
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO audit_events(action, resource_type, outcome, details_json, created_at)"
            " VALUES ('settings.update', 'settings', 'success', '{}', ?)",
            (now - 400 * 86400,),
        )
    service = HousekeepingService(database, clock=lambda: now)
    pauses = []
    service.sleep = pauses.append
    # The run-time check, then the step: statement 10 ms, with commit 400 ms.
    ticks = iter([99.0, 100.0, 100.01, 100.4])
    service.monotonic = lambda: next(ticks)
    monkeypatch.setattr(database, "yield_to_writers", lambda *args, **kwargs: None)

    assert service._delete_before("audit_events", "created_at", now - 90 * 86400) == 1
    assert pauses == [pytest.approx(0.4 * housekeeping_module.STEP_PAUSE_FACTOR)]


def test_the_step_size_follows_the_time_a_step_took():
    from storage.housekeeping import STEP_MAX_ROWIDS, STEP_MIN_ROWIDS, STEP_TARGET_SECONDS, next_step_size

    assert next_step_size(1000, STEP_TARGET_SECONDS) == 1000
    assert next_step_size(1000, STEP_TARGET_SECONDS * 2) == 500
    assert next_step_size(1000, 5.0) == 250  # at most a quarter as large
    assert next_step_size(1000, 0.0) == 2000  # at most twice as large
    assert next_step_size(STEP_MAX_ROWIDS, 0.0) == STEP_MAX_ROWIDS
    assert next_step_size(STEP_MIN_ROWIDS, 5.0) == STEP_MIN_ROWIDS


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


def test_a_remote_error_logs_only_its_type(monkeypatch):
    # #747 Code Reviewer r5 note 1: a requests error is an OSError too, and
    # its message can carry the URL or the server's answer.
    recorded = RecordingLog()
    monkeypatch.setattr(background, "log", recorded)
    stop, calls = threading.Event(), []

    def step():
        calls.append(1)
        if len(calls) == 1:
            raise requests.ConnectionError("https://user:throwaway-test-value@mail.example.invalid/token?code=x")
        stop.set()

    background.keep_running("Mailbox synchronization", stop, 0.01, step, first_delay=0)

    assert recorded.errors == ["Mailbox synchronization failed (ConnectionError); trying again in 0 s"]


def test_restoring_a_scheduled_backup_does_not_start_another(state, monkeypatch):
    # #747 Code Reviewer r5 note 3: the backup copies the database while its
    # own run row is open; restored, that row is closed as the run that made
    # this backup, so the next start finds nothing interrupted to run again.
    database, admin, configuration = state
    scheduler = BackupScheduler(database, configuration, clock=lambda: INSTANT)
    made = scheduler.run_due(INSTANT)
    assert made is not None and made["outcome"] == "success"

    scheduler.store.restore(admin.actor, made["backup_id"], made["backup_id"])

    runs = _runs(database)
    assert runs[PERIOD]["outcome"] == "success"
    assert runs[PERIOD]["backup_id"] == made["backup_id"]
    assert runs[PERIOD]["completed_at"] is not None
    monkeypatch.setattr(scheduler_module, "_ACTIVE_RUNS", set())
    after = BackupScheduler(database, configuration, clock=lambda: INSTANT)
    assert after.close_interrupted_runs() == 0
    assert after.run_due(INSTANT) is None


def test_a_restore_closes_only_the_run_that_made_the_backup(tmp_path):
    # #747 Code Reviewer r6 note 2: the open run without a backup that
    # started last before the backup was created; a later open run, and a
    # run that already names a backup, are left as they are.
    path = tmp_path / "staged.db"
    database = Database(path)
    database.migrate()
    with database.transaction() as connection:
        connection.executemany(
            "INSERT INTO backup_schedule_runs(period_key, started_at, completed_at, outcome, backup_id)"
            " VALUES (?, ?, ?, ?, ?)",
            [
                ("daily:early", 90, None, None, None),
                ("daily:maker", 100, None, None, None),
                ("manual:named", 120, None, None, "state-other"),
                ("manual:later", 200, None, None, None),
                ("daily:done", 50, 60, "success", "state-old"),
            ],
        )

    StateBackupStore._close_backup_runs(path, "state-restored", 150, 999)

    runs = _runs(database)
    assert (runs["daily:maker"]["outcome"], runs["daily:maker"]["backup_id"], runs["daily:maker"]["completed_at"]) \
        == ("success", "state-restored", 999)
    for open_run in ("daily:early", "manual:named", "manual:later"):
        assert runs[open_run]["completed_at"] is None, open_run
    assert runs["manual:named"]["backup_id"] == "state-other"
    assert (runs["daily:done"]["backup_id"], runs["daily:done"]["completed_at"]) == ("state-old", 60)


def test_a_restore_closes_the_run_its_manifest_names(state, monkeypatch):
    # #747 Code Reviewer r7 note 1: a manual backup's manifest names its run,
    # and restoring it closes exactly that run, even when another open run
    # started later but before the backup was created.
    database, admin, configuration = state
    scheduler = BackupScheduler(database, configuration, clock=lambda: INSTANT)
    made = scheduler.run_now(admin.actor)
    backup = scheduler.store._validate(scheduler.store.backup_directory / made["backup_id"])
    assert backup.run_period == made["period"] and backup.run_period.startswith("manual:")

    path = database.path.parent / "staged.db"
    staged = Database(path)
    staged.migrate()
    with staged.transaction() as connection:
        connection.executemany(
            "INSERT INTO backup_schedule_runs(period_key, started_at) VALUES (?, ?)",
            [(made["period"], 100), ("daily:other", 140)],
        )

    StateBackupStore._close_backup_runs(path, made["backup_id"], 150, 999, run_period=backup.run_period)

    runs = _runs(staged)
    assert (runs[made["period"]]["outcome"], runs[made["period"]]["backup_id"]) == ("success", made["backup_id"])
    assert runs["daily:other"]["completed_at"] is None


def test_a_manifest_run_period_must_look_like_one(state):
    # A hand-edited manifest cannot name an arbitrary run.
    database, admin, configuration = state
    scheduler = BackupScheduler(database, configuration, clock=lambda: INSTANT)
    made = scheduler.run_now(admin.actor)
    directory = scheduler.store.backup_directory / made["backup_id"]
    import json
    manifest = json.loads((directory / "manifest.json").read_text())
    manifest["run_period"] = "x' OR 1=1 --"
    (directory / "manifest.json").write_text(json.dumps(manifest))
    assert scheduler.store._validate(directory, verify_contents=False).run_period == ""


def test_a_snapshot_no_run_made_closes_no_run(state):
    # #747 Code Reviewer r8 L2: a snapshot from the Backups page (no run)
    # records an empty run_period, and restoring it closes no run, even a
    # scheduled run that was open when the snapshot was copied.
    database, admin, _configuration = state
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO backup_schedule_runs(period_key, started_at) VALUES (?, ?)",
            (PERIOD, int(INSTANT) - 60),
        )
    store = StateBackupStore(database)
    snapshot = store.create(admin.actor)
    assert store._validate(store.backup_directory / snapshot.id).run_period == ""

    store.restore(admin.actor, snapshot.id, snapshot.id)

    assert _runs(database)[PERIOD]["completed_at"] is None  # the next start closes it as interrupted


def test_a_backup_from_before_run_periods_still_gets_the_old_rule(state):
    database, admin, _configuration = state
    store = StateBackupStore(database)
    snapshot = store.create(admin.actor)
    import json
    manifest_path = store.backup_directory / snapshot.id / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    del manifest["run_period"]
    manifest_path.write_text(json.dumps(manifest))
    assert store._validate(store.backup_directory / snapshot.id, verify_contents=False).run_period is None
