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
