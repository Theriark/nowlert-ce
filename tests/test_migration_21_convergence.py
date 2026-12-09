"""#747 Code Reviewer r8 L1: schema 20 changed after copies had applied it.
Those statements are schema 21 now, so a database at schema 20 from either
earlier version of this PR ends with the same indexes as a new one."""

from __future__ import annotations

from storage.database import Database
from storage.migrations import LATEST_SCHEMA_VERSION


def _indexes(database):
    with database.connect() as connection:
        return {
            row[0] for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'"
            )
        }


def _back_to_20(database, *, keep, drop, add):
    """Make a schema 21 database look like a schema 20 copy of an earlier head."""

    with database.connect() as connection:
        for name in drop:
            connection.execute(f"DROP INDEX IF EXISTS {name}")
        for statement in add:
            connection.execute(statement)
        connection.execute("DELETE FROM schema_migrations WHERE version = 21")
        connection.execute("PRAGMA user_version = 20")
        connection.commit()


TIME_INDEXES = (
    "delivery_attempts_created", "backup_schedule_runs_started", "email_message_contents_stored",
    "email_processing_history_created", "email_messages_created",
)


def test_every_schema_20_copy_converges_on_schema_21(tmp_path):
    assert LATEST_SCHEMA_VERSION == 21
    fresh = Database(tmp_path / "fresh" / "nowlert.db")
    fresh.migrate()
    expected = _indexes(fresh)
    assert {"audit_events_resource_created", "audit_events_resource_actor", *TIME_INDEXES} <= expected
    assert "audit_events_resource_type" not in expected and "audit_events_created_at" not in expected

    # Schema 20 as first pushed (bc8daf1): the resource_type index and the
    # schema 1 created_at index, no composites, no time indexes.
    first = Database(tmp_path / "first" / "nowlert.db")
    first.migrate()
    _back_to_20(
        first,
        keep=(),
        drop=("audit_events_resource_created", "audit_events_resource_actor", *TIME_INDEXES),
        add=(
            "CREATE INDEX audit_events_resource_type ON audit_events(resource_type)",
            "CREATE INDEX audit_events_created_at ON audit_events(created_at)",
        ),
    )
    # Schema 20 of 3281234-26d6835: the composites, no time indexes.
    later = Database(tmp_path / "later" / "nowlert.db")
    later.migrate()
    _back_to_20(later, keep=(), drop=TIME_INDEXES, add=())

    for database in (first, later):
        assert database.migrate() == 21
        assert _indexes(database) == expected
