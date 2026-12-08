"""Migration 19 (PR #706 review F3) clears allow_private_network on
destinations whose owner is not an administrator."""

from __future__ import annotations

import json

import storage.database as database_module
from api.security import hash_password
from storage.database import Database
from storage.destinations import DestinationStore
from storage.migrations import MIGRATIONS
from storage.users import UserStore


def fast_hash(password: str) -> str:
    return hash_password(password, salt=b"\x19" * 16, iterations=1_000)


def _settings(database, destination_id):
    with database.connect() as connection:
        row = connection.execute(
            "SELECT settings_json FROM destinations WHERE id = ?", (destination_id,)
        ).fetchone()
    return json.loads(str(row["settings_json"]))


def test_migration_19_clears_private_network_on_non_admin_destinations(tmp_path, monkeypatch):
    database = Database(tmp_path / "upgrade.db")
    with monkeypatch.context() as previous:
        previous.setattr(database_module, "MIGRATIONS", tuple(item for item in MIGRATIONS if item[0] <= 18))
        previous.setattr(database_module, "LATEST_SCHEMA_VERSION", 18)
        assert database.migrate() == 18
        users = UserStore(database, password_hasher=fast_hash)
        admin = users.bootstrap_admin("administrator", "correct horse battery staple")
        user = users.create("plain-user", "plain user secure password")
        store = DestinationStore(database)
        flagged = {"message_style": "modern", "method": "POST", "allow_private_network": True}
        admin_owned = store.create(admin.actor, admin.id, "Admin private", "webhook", settings=flagged)
        user_owned = store.create(admin.actor, user.id, "User private", "webhook", settings={"message_style": "modern"})
        user_plain = store.create(admin.actor, user.id, "User plain", "webhook", settings={"message_style": "modern"})
        email_settings = {
            "server": "smtp.internal.example",
            "port": 587,
            "security": "starttls",
            "from_address": "alerts@example.com",
            "to": ["ops@example.com"],
        }
        user_email = store.create(admin.actor, user.id, "User email", "email", settings=email_settings)
        # As the old update path left them: non-admin rows with the flag on.
        with database.transaction() as connection:
            connection.execute(
                "UPDATE destinations SET settings_json = ? WHERE id = ?",
                (json.dumps(flagged), user_owned.id),
            )
            connection.execute(
                "UPDATE destinations SET settings_json = ? WHERE id = ?",
                (
                    json.dumps({**_settings(database, user_email.id), "allow_private_network": True}),
                    user_email.id,
                ),
            )
            connection.execute("UPDATE destinations SET updated_at = 1000")

    assert database.migrate() == 21

    assert _settings(database, admin_owned.id)["allow_private_network"] is True
    cleared = _settings(database, user_owned.id)
    assert cleared["allow_private_network"] is False
    assert cleared["method"] == "POST"
    assert "allow_private_network" not in _settings(database, user_plain.id)
    email = _settings(database, user_email.id)
    assert email["allow_private_network"] is False
    assert email["server"] == "smtp.internal.example" and email["port"] == 587
    # The migration changes only the flag: updated_at stays as it was, so the
    # clean-up is not mistaken for an owner's edit.
    with database.connect() as connection:
        stamps = {
            row["id"]: row["updated_at"]
            for row in connection.execute("SELECT id, updated_at FROM destinations")
        }
    assert set(stamps.values()) == {1000}

    # Running migrations again is a no-op: nothing re-cleared, nothing changed.
    snapshot = {item.id: _settings(database, item.id) for item in (admin_owned, user_owned, user_plain, user_email)}
    assert database.migrate() == 21
    assert {item: _settings(database, item) for item in snapshot} == snapshot
    with database.connect() as connection:
        assert connection.execute(
            "SELECT COUNT(*) FROM schema_migrations WHERE version = 19"
        ).fetchone()[0] == 1
    with database.connect() as connection:
        names = [row[0] for row in connection.execute("SELECT name FROM schema_migrations ORDER BY version")]
    # Migration 19 is recorded by its name; later migrations follow it.
    assert names[18] == "clear unapproved private-network destinations"
