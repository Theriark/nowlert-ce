"""#747, the cold-open stall: a backup's maintenance() blocks every other
connection, and it was held while the backup's database copy was checked
(PRAGMA integrity_check of the whole copy, about 40 s at 900,000 audit
events), so pages waited that long after a scheduled backup. It is now held
only while the database, the secrets and the configuration are copied;
checking and publishing the copy happen after it is released."""

from __future__ import annotations

from storage.audit_events import AuditEventStore
from storage.backups import StateBackupStore
from storage.database import Database
from storage.ownership import Actor


def test_the_copy_is_checked_after_maintenance_is_released(tmp_path):
    state = tmp_path / "state"
    state.mkdir(mode=0o700)
    (state / "secrets").mkdir(mode=0o700)
    database = Database(state / "nowlert.db")
    database.migrate()
    store = StateBackupStore(database, audit=AuditEventStore(database))
    seen = []
    validate = store._validate_database

    def recording(path, **kwargs):
        seen.append(database.maintenance_waiting())
        return validate(path, **kwargs)

    store._validate_database = recording
    backup = store.create(Actor("a" * 32, "admin"))

    assert seen and seen[0] is False  # maintenance() was released first
    assert backup.id.startswith("state-")
    assert (store.backup_directory / backup.id / "nowlert.db").is_file()
    assert not database.maintenance_waiting()


def _store(tmp_path, clock=None):
    state = tmp_path / "state"
    state.mkdir(mode=0o700)
    (state / "secrets").mkdir(mode=0o700)
    database = Database(state / "nowlert.db")
    database.migrate()
    kwargs = {"clock": clock} if clock else {}
    return database, StateBackupStore(database, audit=AuditEventStore(database), **kwargs)


def test_the_manifest_date_is_the_backup_names_moment(tmp_path):
    # #747 review r4 L2: one clock reading names the backup and dates its
    # manifest, though the copy is checked later.
    import json
    from datetime import datetime, timezone

    readings = iter(range(1_800_000_000, 1_800_000_000 + 10_000, 100))
    database, store = _store(tmp_path, clock=lambda: next(readings))
    backup = store.create(Actor("a" * 32, "admin"))
    manifest = json.loads((store.backup_directory / backup.id / "manifest.json").read_text(encoding="utf-8"))
    stamp = datetime.fromtimestamp(manifest["created_at"], timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    assert backup.id.startswith(f"state-{stamp}-")


def test_an_unfinished_backup_folder_is_swept_at_startup(tmp_path):
    # #747 review r4 note 1: a .create-<id> folder left by a backup that was
    # cut short (it may hold copied secrets) is removed at startup only, when
    # no backup runs.
    database, store = _store(tmp_path)
    store.backup_directory.mkdir(mode=0o700, exist_ok=True)
    leftover = store.backup_directory / f".create-{'c' * 32}"
    leftover.mkdir(mode=0o700)
    (leftover / "nowlert.db").write_bytes(b"x")
    store.sweep_restore_leftovers()
    assert leftover.exists()  # not while the application runs
    store.sweep_restore_leftovers(at_startup=True)
    assert not leftover.exists()
