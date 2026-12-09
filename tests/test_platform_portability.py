"""Safe platform export, migration preview, and state backup tests."""

from __future__ import annotations

import json
import os
import shutil
import threading

from pathlib import Path

import pytest

from api.security import hash_password
from storage.audit_events import AuditEventStore
from storage.backups import StateBackupStore
from storage.database import Database
from storage.destinations import DestinationStore
from storage.migrations import LATEST_SCHEMA_VERSION
from storage.portability import PlatformPortabilityService
from storage.routes import RouteStore
from storage.secrets import SecretStore
from storage.sessions import SessionStore
from storage.users import UserStore


PASSWORD = "correct horse battery staple"


def fast_hash(password: str) -> str:
    return hash_password(password, salt=b"\x09" * 16, iterations=1_000)


@pytest.fixture
def platform_state(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    users = UserStore(database, password_hasher=fast_hash)
    admin = users.bootstrap_admin("administrator", PASSWORD)
    owner = users.create("owner-user", "owner secure password")
    audit = AuditEventStore(database)
    secrets = SecretStore(database)
    destinations = DestinationStore(database, audit=audit)
    routes = RouteStore(database, audit=audit)
    portability = PlatformPortabilityService(
        database,
        secrets=secrets,
        audit=audit,
        clock=lambda: 1_750_000_000,
    )
    return {
        "database": database,
        "users": users,
        "admin": admin,
        "owner": owner,
        "audit": audit,
        "secrets": secrets,
        "destinations": destinations,
        "routes": routes,
        "portability": portability,
        "tmp_path": tmp_path,
    }


def seed_destination(state, *, owner=None, name="Primary Discord"):
    owner = owner or state["admin"]
    secret = state["secrets"].create(
        state["admin"].actor,
        owner.id,
        f"{name} credential",
        "discord_webhook",
        "https://discord.com/api/webhooks/123/private-value",
    )
    destination = state["destinations"].create(
        state["admin"].actor,
        owner.id,
        name,
        "discord",
        secret_id=secret.id,
        settings={"components_v2": True},
        shared=owner.id == state["admin"].id,
    )
    route = state["routes"].create(
        state["admin"].actor,
        owner.id,
        f"{name} route",
        "grafana",
        destination.id,
        filters={"hosts": ["monitor-*"]},
    )
    return secret, destination, route


def test_portable_export_never_contains_credentials_or_auth_material(platform_state):
    state = platform_state
    _secret, destination, route = seed_destination(state)

    document = state["portability"].export_document(state["admin"].actor)
    encoded = json.dumps(document, sort_keys=True)

    assert document["schema"] == "nowlert.platform.v2"
    assert len(document["destinations"]) == 1
    assert len(document["routes"]) == 1
    assert document["destinations"][0]["secret_required"] is True
    assert document["destinations"][0]["route_refs"] == ["route-1"]
    assert document["routes"][0]["ref"] == "route-1"
    assert "destination_ref" not in document["routes"][0]
    assert route.destination_ids == (destination.id,)
    for forbidden in (
        "private-value",
        "password_hash",
        "token_hash",
        "value_sha256",
        "secret_id",
        "file_name",
    ):
        assert forbidden not in encoded


def test_portable_import_requires_preview_fingerprint_and_disables_missing_secret(
    platform_state,
):
    state = platform_state
    # Legacy singular destination_ref remains accepted during the compatibility
    # window and is translated to one route_destinations relationship.
    document = {
        "schema": "nowlert.platform.v1",
        "destinations": [{
            "ref": "destination-1",
            "owner": "owner-user",
            "name": "Imported Slack",
            "output_type": "slack",
            "settings": {"include_metadata": True},
            "shared": False,
            "enabled": True,
            "secret_required": True,
        }],
        "routes": [{
            "owner": "owner-user",
            "name": "Imported Slack route",
            "source": "zabbix",
            "destination_ref": "destination-1",
            "filters": {"severities": ["warning"]},
            "priority": 100,
            "enabled": True,
        }],
    }
    plan = state["portability"].preview_document(state["admin"].actor, document)

    assert plan.valid is True
    assert plan.public()["destinations"][0]["secret_present"] is False
    assert plan.public()["destinations"][0]["route_refs"]
    assert "credential was intentionally not exported" in plan.warnings[0]
    with pytest.raises(ValueError, match="fingerprint"):
        state["portability"].apply_document(
            state["admin"].actor,
            document,
            "0" * 64,
        )
    result = state["portability"].apply_document(
        state["admin"].actor,
        document,
        plan.fingerprint,
    )
    # An import belongs to the administrator who applies it (Gate 2 final
    # walk Q-1), whatever owner the export names.
    destination = next(
        item for item in state["destinations"].list_visible(state["admin"].actor)
        if item.name == "Imported Slack"
    )
    route = state["routes"].list_for_owner(
        state["admin"].actor,
        state["admin"].id,
    )[0]

    assert result["destinations_created"] == 1
    assert destination.owner_user_id == state["admin"].id
    assert result["routes_created"] == 1
    assert destination.enabled is False
    assert destination.secret_configured is False
    # Route enablement is independent from destination credential health.
    assert route.enabled is True
    assert route.destination_ids == (destination.id,)


def test_portable_preview_rejects_ownership_conflicts_and_duplicate_names(
    platform_state,
):
    state = platform_state
    document = {
        "schema": "nowlert.platform.v1",
        "destinations": [
            {
                "ref": reference,
                "owner": "administrator",
                "name": "Duplicate",
                "output_type": "teams",
                "settings": {},
                "shared": False,
                "enabled": True,
                "secret_required": False,
            }
            for reference in ("one", "two")
        ],
        "routes": [{
            "owner": "owner-user",
            "name": "Wrong owner route",
            "source": "grafana",
            "destination_ref": "one",
            "filters": {},
            "priority": 100,
            "enabled": True,
        }],
    }

    plan = state["portability"].preview_document(state["admin"].actor, document)

    # Every imported item belongs to the importer (Gate 2 final walk Q-1):
    # a route can no longer name a destination of another owner, and a
    # second destination with the same name is renamed in the plan, with a
    # warning, instead of stopping the import (#748 review F1).
    assert plan.valid is True, plan.errors
    assert not any("owned or shared" in item for item in plan.errors)
    assert [item["name"] for item in plan.destinations] == ["Duplicate", "Duplicate (administrator)"]
    assert "Duplicate will be imported as Duplicate (administrator)" in plan.warnings
    with pytest.raises(PermissionError):
        state["portability"].preview_document(state["owner"].actor, document)


def test_portable_new_format_round_trips_destination_route_refs(platform_state):
    state = platform_state
    document = {
        "schema": "nowlert.platform.v1",
        "destinations": [{
            "ref": "destination-1",
            "owner": "owner-user",
            "name": "Imported webhook",
            "output_type": "webhook",
            "settings": {},
            "shared": False,
            "enabled": True,
            "secret_required": False,
            "route_refs": ["route-a", "route-b"],
        }],
        "routes": [
            {
                "ref": "route-a",
                "owner": "owner-user",
                "name": "Grafana reusable",
                "source": "grafana",
                "input_type": "http",
                "filters": {},
                "priority": 25,
                "enabled": True,
            },
            {
                "ref": "route-b",
                "owner": "owner-user",
                "name": "Zabbix reusable",
                "source": "zabbix",
                "input_type": "smtp",
                "filters": {},
                "priority": 50,
                "enabled": True,
            },
        ],
    }
    plan = state["portability"].preview_document(state["admin"].actor, document)
    assert plan.valid is True
    result = state["portability"].apply_document(
        state["admin"].actor,
        document,
        plan.fingerprint,
    )
    assert result["routes_created"] == 2
    destination = next(
        item for item in state["destinations"].list_visible(state["admin"].actor)
        if item.name == "Imported webhook"
    )
    routes = state["routes"].list_for_owner(state["admin"].actor, state["admin"].id)
    assert {item.id for item in routes} == set(
        state["portability"].relationships.route_ids_for_destination(
            state["admin"].actor,
            destination.id,
        )
    )


def test_v1_yaml_preview_redacts_webhooks_and_imports_routes(platform_state):
    state = platform_state
    source = """
outputs:
  discord:
    enabled: true
    default:
      webhook: https://discord.com/api/webhooks/123/v1-private
    unused:
      webhook: PASTE_DISCORD_WEBHOOK_HERE
  teams:
    enabled: false
    default:
      webhook: https://example.webhook.office.com/v1-private
routing:
  grafana:
    outputs:
      - output: discord
        target: default
        match:
          hosts: [monitor-01]
      - output: teams
        target: default
"""
    plan = state["portability"].preview_v1_yaml(state["admin"].actor, source)
    public = json.dumps(plan.public(), sort_keys=True)

    assert plan.valid is True
    assert len(plan.destinations) == 2
    assert len(plan.routes) == 2
    assert "v1-private" not in public
    assert any("placeholder credential skipped" in item for item in plan.warnings)
    result = state["portability"].apply_v1_yaml(
        state["admin"].actor,
        source,
        plan.fingerprint,
    )
    destinations = state["destinations"].list_visible(state["admin"].actor)
    routes = state["routes"].list_for_owner(
        state["admin"].actor,
        state["admin"].id,
    )

    assert result["destinations_created"] == 2
    assert result["routes_created"] == 2
    assert all(item.secret_configured for item in destinations)
    assert {item.enabled for item in destinations} == {False, True}
    assert routes[0].filters["hosts"] == ("monitor-01",)
    assert all(item.destination_ids for item in routes)


def test_failed_import_rolls_back_destinations_and_secret_files(
    platform_state,
    monkeypatch,
):
    state = platform_state
    source = """
outputs:
  discord:
    default:
      webhook: https://discord.com/api/webhooks/123/rollback-secret
routing:
  grafana:
    output: discord
    target: default
"""
    plan = state["portability"].preview_v1_yaml(state["admin"].actor, source)

    def fail(*_args, **_kwargs):
        raise RuntimeError("synthetic route failure")

    monkeypatch.setattr(state["portability"].routes, "create", fail)
    with pytest.raises(RuntimeError, match="synthetic"):
        state["portability"].apply_v1_yaml(
            state["admin"].actor,
            source,
            plan.fingerprint,
        )
    with state["database"].connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM destinations").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM secret_records").fetchone()[0] == 0
    assert list(state["secrets"].directory.iterdir()) == []


def test_state_backup_restores_database_and_secret_then_revokes_sessions(
    platform_state,
):
    state = platform_state
    secret, destination, _route = seed_destination(state)
    sessions = SessionStore(state["database"])
    sessions.create(state["admin"].id)
    backups = StateBackupStore(
        state["database"],
        audit=state["audit"],
        clock=lambda: 1_750_000_100,
    )
    backup = backups.create(state["admin"].actor)
    state["secrets"].rotate(
        state["admin"].actor,
        secret.id,
        "https://discord.com/api/webhooks/123/rotated-private",
    )
    state["destinations"].set_enabled(
        state["admin"].actor,
        destination.id,
        False,
    )

    with pytest.raises(ValueError, match="confirmation"):
        backups.restore(state["admin"].actor, backup.id, "wrong")
    result = backups.restore(state["admin"].actor, backup.id, backup.id)
    restored_secret = SecretStore(state["database"]).resolve(
        state["admin"].actor,
        secret.id,
    )
    restored_destination = DestinationStore(state["database"]).get(
        state["admin"].actor,
        destination.id,
    )
    with state["database"].connect() as connection:
        session_count = connection.execute("SELECT COUNT(*) FROM sessions").fetchone()[0]

    assert restored_secret.endswith(b"/private-value")
    assert restored_destination.enabled is True
    assert session_count == 0
    assert result["sessions_revoked"] is True
    assert result["safety_backup_id"] != backup.id
    assert len(backups.list(state["admin"].actor)) == 2
    with pytest.raises(PermissionError):
        backups.list(state["owner"].actor)


def test_state_backup_detects_tampering_and_ignores_unrecognized_directories(
    platform_state,
):
    state = platform_state
    seed_destination(state)
    backups = StateBackupStore(state["database"], audit=state["audit"])
    backup = backups.create(state["admin"].actor)
    path = backups.backup_directory / backup.id / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    manifest["files"]["nowlert.db"] = "0" * 64
    path.write_text(json.dumps(manifest), encoding="utf-8")
    os.chmod(path, 0o600)
    (backups.backup_directory / "untrusted-name").mkdir()

    assert backups.list(state["admin"].actor) == []
    with pytest.raises(ValueError, match="snapshot is damaged"):  # Test Engineer P-7
        backups.restore(state["admin"].actor, backup.id, backup.id)


def test_state_restore_swap_failure_rolls_back_live_database_and_secrets(
    platform_state,
    monkeypatch,
):
    state = platform_state
    secret, destination, _route = seed_destination(state)
    backups = StateBackupStore(state["database"], audit=state["audit"])
    backup = backups.create(state["admin"].actor)
    rotated_value = "https://discord.com/api/webhooks/123/live-after-backup"
    state["secrets"].rotate(state["admin"].actor, secret.id, rotated_value)
    state["destinations"].set_enabled(state["admin"].actor, destination.id, False)
    replace = os.replace

    def fail_staged_secret_install(source, target):
        source_path = Path(source)
        if (
            source_path.name == "secrets"
            and source_path.parent.name.startswith(".restore-")
        ):
            raise OSError("synthetic secret swap failure")
        return replace(source, target)

    monkeypatch.setattr("storage.backups.os.replace", fail_staged_secret_install)
    # The live state was touched and put back: the caller is told so, with
    # the safety snapshot (PR #734 review F1).
    with pytest.raises(ValueError, match="interrupted and Nowlert returned to the previous state"):
        backups.restore(state["admin"].actor, backup.id, backup.id)

    live_destination = DestinationStore(state["database"]).get(
        state["admin"].actor,
        destination.id,
    )
    live_secret = SecretStore(state["database"]).resolve(
        state["admin"].actor,
        secret.id,
    )
    assert live_destination.enabled is False
    assert live_secret == rotated_value.encode()


def test_database_maintenance_blocks_concurrent_connections(platform_state):
    database = platform_state["database"]
    entered = threading.Event()

    def connect():
        with database.connect() as connection:
            connection.execute("SELECT 1").fetchone()
        entered.set()

    with database.maintenance():
        worker = threading.Thread(target=connect)
        worker.start()
        assert entered.wait(0.05) is False
    worker.join(timeout=2)

    assert entered.is_set()


def test_database_waiting_maintenance_is_not_overtaken_by_new_connection(
    platform_state,
):
    database = platform_state["database"]
    first_open = threading.Event()
    release_first = threading.Event()
    maintenance_waiting = threading.Event()
    maintenance_entered = threading.Event()
    release_maintenance = threading.Event()
    late_connection_entered = threading.Event()

    def first_connection():
        with database.connect():
            first_open.set()
            release_first.wait(2)

    def maintenance():
        assert first_open.wait(1)
        maintenance_waiting.set()
        with database.maintenance():
            maintenance_entered.set()
            release_maintenance.wait(2)

    def late_connection():
        assert maintenance_waiting.wait(1)
        with database.connect():
            late_connection_entered.set()

    first = threading.Thread(target=first_connection)
    waiting = threading.Thread(target=maintenance)
    late = threading.Thread(target=late_connection)
    first.start()
    waiting.start()
    assert maintenance_waiting.wait(1)
    late.start()
    try:
        assert late_connection_entered.wait(0.05) is False
        release_first.set()
        assert maintenance_entered.wait(1)
        assert late_connection_entered.wait(0.05) is False
    finally:
        release_maintenance.set()
        release_first.set()
        first.join(timeout=3)
        waiting.join(timeout=3)
        late.join(timeout=3)

    assert late_connection_entered.is_set()

def test_portable_v2_round_trips_destination_filters_without_route_filter_backup(
    platform_state,
):
    state = platform_state
    _secret, destination, _route = seed_destination(state)
    policy = {
        "version": 2,
        "rules": [
            {
                "action": "allow",
                "conditions": {"host": ["monitor-*"]},
            }
        ],
    }
    with state["database"].transaction() as connection:
        connection.execute(
            """
            INSERT INTO destination_filters(
                destination_id, source, clauses_json, created_at, updated_at
            ) VALUES (?, 'grafana', ?, 1, 1)
            """,
            (destination.id, json.dumps(policy)),
        )
        connection.execute(
            """
            INSERT INTO settings_records(namespace, setting_key, value_json, updated_at)
            VALUES ('destination_filter_enabled', ?, 'false', 1)
            """,
            (f"{destination.id}:grafana",),
        )
        connection.execute(
            """
            INSERT INTO settings_records(namespace, setting_key, value_json, updated_at)
            VALUES ('destination_filter_master_enabled', ?, 'false', 1)
            """,
            (destination.id,),
        )

    document = state["portability"].export_document(state["admin"].actor)

    assert document["schema"] == "nowlert.platform.v2"
    assert "filters" not in document["routes"][0]
    assert document["destinations"][0]["filtering_enabled"] is False
    assert document["destinations"][0]["filters"] == [
        {"source": "grafana", "policy": policy, "enabled": False}
    ]

    target_database = Database(state["tmp_path"] / "target" / "nowlert.db")
    target_database.migrate()
    target_users = UserStore(target_database, password_hasher=fast_hash)
    target_admin = target_users.bootstrap_admin("administrator", PASSWORD)
    target_users.create("owner-user", "owner secure password")
    portability = PlatformPortabilityService(target_database)
    plan = portability.preview_document(target_admin.actor, document)
    assert plan.valid is True
    result = portability.apply_document(target_admin.actor, document, plan.fingerprint)

    assert result["filters_created"] == 1
    with target_database.connect() as connection:
        stored = connection.execute(
            "SELECT source, clauses_json FROM destination_filters"
        ).fetchone()
        disabled = connection.execute(
            """
            SELECT value_json FROM settings_records
            WHERE namespace = 'destination_filter_enabled'
            """
        ).fetchone()
        master_disabled = connection.execute(
            """
            SELECT value_json FROM settings_records
            WHERE namespace = 'destination_filter_master_enabled'
            """
        ).fetchone()
    assert stored["source"] == "grafana"
    assert json.loads(stored["clauses_json"]) == policy
    assert disabled["value_json"] == "false"
    assert master_disabled["value_json"] == "false"


def test_complete_backup_includes_and_restores_bootstrap_configuration(platform_state):
    state = platform_state
    seed_destination(state)
    config_path = state["tmp_path"] / "config" / "config.yaml"
    config_path.parent.mkdir()
    config_path.write_text("http:\n  enabled: true\n", encoding="utf-8")
    os.chmod(config_path, 0o600)
    backups = StateBackupStore(
        state["database"],
        config_path=config_path,
        audit=state["audit"],
        clock=lambda: 1_750_000_200,
    )

    backup = backups.create(state["admin"].actor)
    config_path.write_text("http:\n  enabled: false\n", encoding="utf-8")
    os.chmod(config_path, 0o600)

    result = backups.restore(state["admin"].actor, backup.id, backup.id)

    assert backup.config_included is True
    assert "enabled: true" in config_path.read_text(encoding="utf-8")
    assert result["config_restored"] is True
    assert result["sessions_revoked"] is True


def test_external_backup_can_restore_after_local_copy_is_removed(platform_state):
    state = platform_state
    _secret, destination, _route = seed_destination(state)
    external_root = state["tmp_path"] / "external"
    external_root.mkdir(mode=0o700)
    backups = StateBackupStore(
        state["database"],
        audit=state["audit"],
        clock=lambda: 1_750_000_300,
    )
    backup = backups.create(state["admin"].actor)
    backups.mirror(state["admin"].actor, backup.id, external_root)
    shutil.rmtree(backups.backup_directory / backup.id)
    state["destinations"].set_enabled(state["admin"].actor, destination.id, False)

    external = backups.list_external(state["admin"].actor, external_root)
    result = backups.restore_external(
        state["admin"].actor,
        backup.id,
        backup.id,
        external_root,
    )
    restored = DestinationStore(state["database"]).get(
        state["admin"].actor,
        destination.id,
    )

    assert [item.id for item in external] == [backup.id]
    assert restored.enabled is True
    assert result["sessions_revoked"] is True


@pytest.mark.parametrize("operation", ["_digest", "_validate_database"])
def test_external_backup_listing_does_not_read_archive_contents(
    platform_state, monkeypatch, operation,
):
    state = platform_state
    seed_destination(state)
    external_root = state["tmp_path"] / "external"
    external_root.mkdir(mode=0o700)
    backups = StateBackupStore(state["database"])
    backup = backups.create(state["admin"].actor)
    backups.mirror(state["admin"].actor, backup.id, external_root)

    def reject_content_read(*_args, **_kwargs):
        pytest.fail("listing must not hash archive files or open the archive database")

    monkeypatch.setattr(backups, operation, reject_content_read)
    listed = backups.list_external(state["admin"].actor, external_root)

    assert [item.public() for item in listed] == [backup.public()]


def test_external_backup_corruption_is_rejected_before_live_state_changes(platform_state):
    state = platform_state
    secret, destination, _route = seed_destination(state)
    external_root = state["tmp_path"] / "external"
    external_root.mkdir(mode=0o700)
    backups = StateBackupStore(state["database"])
    backup = backups.create(state["admin"].actor)
    archive = backups.mirror(state["admin"].actor, backup.id, external_root)
    with (archive / "nowlert.db").open("r+b") as stream:
        stream.write(b"corrupt database!")
    live_secret = "https://discord.com/api/webhooks/123/live-after-backup"
    state["secrets"].rotate(state["admin"].actor, secret.id, live_secret)
    state["destinations"].set_enabled(state["admin"].actor, destination.id, False)
    sessions = SessionStore(state["database"])
    sessions.create(state["admin"].id)

    assert [item.id for item in backups.list_external(
        state["admin"].actor, external_root,
    )] == [backup.id]
    with pytest.raises(ValueError, match="snapshot is damaged"):  # Test Engineer P-7
        backups.restore_external(state["admin"].actor, backup.id, backup.id, external_root)

    assert state["secrets"].resolve(state["admin"].actor, secret.id) == live_secret.encode()
    assert state["destinations"].get(state["admin"].actor, destination.id).enabled is False
    with state["database"].connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 1
    assert [item.id for item in backups.list(state["admin"].actor)] == [backup.id]


@pytest.mark.parametrize("invalid", [
    "manifest", "digest", "schema_old", "schema_new", "file_list",
    "secret_count", "secret_limit", "secret_size", "symlink",
])
def test_external_backup_listing_rejects_invalid_metadata(platform_state, monkeypatch, invalid):
    state = platform_state
    seed_destination(state)
    external_root = state["tmp_path"] / "external"
    external_root.mkdir(mode=0o700)
    backups = StateBackupStore(state["database"])
    backup = backups.create(state["admin"].actor)
    archive = backups.mirror(state["admin"].actor, backup.id, external_root)
    manifest_path = archive / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    if invalid == "manifest":
        manifest["schema"] = "unknown"
    elif invalid == "digest":
        manifest["files"]["nowlert.db"] = "not-a-digest"
    elif invalid.startswith("schema_"):
        manifest["database_schema"] = 0 if invalid == "schema_old" else LATEST_SCHEMA_VERSION + 1
    elif invalid == "file_list":
        manifest["files"]["../outside"] = "0" * 64
    elif invalid == "secret_count":
        manifest["secret_files"] = 2
    elif invalid == "secret_limit":
        monkeypatch.setattr("storage.backups._MAXIMUM_SECRET_FILES", 0)
    elif invalid == "secret_size":
        secret_file = next((archive / "secrets").iterdir())
        secret_file.write_bytes(b"x" * (64 * 1024 + 1))
        manifest["files"][f"secrets/{secret_file.name}"] = backups._digest(secret_file)
    elif invalid == "symlink":
        database = archive / "nowlert.db"
        database.unlink()
        database.symlink_to(state["database"].path)
    manifest_path.write_text(json.dumps(manifest))

    assert backups.list_external(state["admin"].actor, external_root) == []



def test_state_backup_excludes_empty_mobile_connection_lock(platform_state):
    state = platform_state
    seed_destination(state)
    lock = state["secrets"].directory / ".mobile-connect.lock"
    lock.touch(mode=0o600)
    inode = lock.stat().st_ino
    backups = StateBackupStore(state["database"])
    backup = backups.create(state["admin"].actor)
    manifest = json.loads((backups.backup_directory / backup.id / "manifest.json").read_text())
    assert manifest["secret_files"] == 1
    assert "secrets/.mobile-connect.lock" not in manifest["files"]
    assert not (backups.backup_directory / backup.id / "secrets" / lock.name).exists()
    assert lock.stat().st_ino == inode
    assert lock.read_bytes() == b""


@pytest.mark.parametrize("kind", ["nonempty", "symlink", "directory", "unknown", "public", "hardlink"])
def test_state_backup_rejects_invalid_mobile_connection_lock(platform_state, kind):
    state = platform_state
    seed_destination(state)
    lock = state["secrets"].directory / ".mobile-connect.lock"
    if kind == "symlink":
        lock.symlink_to(state["tmp_path"] / "missing")
    elif kind == "directory":
        lock.mkdir(mode=0o700)
    elif kind == "hardlink":
        original = state["tmp_path"] / "lock"
        original.touch(mode=0o600)
        os.link(original, lock)
    else:
        if kind == "unknown":
            lock = lock.with_name(".unknown.lock")
        lock.write_bytes(b"unexpected" if kind == "nonempty" else b"")
        lock.chmod(0o644 if kind == "public" else 0o600)
    backups = StateBackupStore(state["database"])
    with pytest.raises(ValueError, match="invalid file"):
        backups.create(state["admin"].actor)
    assert backups.list(state["admin"].actor) == []


def test_state_backup_list_verifies_each_snapshot_once_until_a_file_changes(
    platform_state,
    monkeypatch,
):
    state = platform_state
    seed_destination(state)
    backups = StateBackupStore(state["database"], audit=state["audit"])
    backup = backups.create(state["admin"].actor)
    assert [item.id for item in backups.list(state["admin"].actor)] == [backup.id]

    def no_rehash(_path):
        raise AssertionError("unchanged snapshot was hashed again")

    monkeypatch.setattr(backups, "_digest", no_rehash)
    assert [item.id for item in backups.list(state["admin"].actor)] == [backup.id]

    monkeypatch.undo()
    manifest_path = backups.backup_directory / backup.id / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["files"]["nowlert.db"] = "0" * 64
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    os.utime(manifest_path, ns=(1, 1))
    assert backups.list(state["admin"].actor) == []


LEAK = "leak-me"


def _every_output_type_settings():
    return {
        "discord": {"components_v2": True, "channel_name": "alerts"},
        "teams": {"message_style": "modern"},
        "slack": {"message_style": "classic", "include_metadata": True},
        "webhook": {
            "message_style": "modern",
            "method": "POST",
            "headers": {"X-Auth": LEAK, "X-Tenant": "tenant-a"},
            "body_template": {"text": f"token {LEAK}", "nested": {"key": LEAK}},
        },
        "email": {
            "server": "smtp.example.com",
            "security": "starttls",
            "username": "alerts@example.com",
            "from_address": "alerts@example.com",
            "to": ["ops@example.com"],
        },
        "nowlert_mobile": {
            "base_url": "https://mobile.example.com",
            "topic_id": "6f1c2a8e-4d1b-4c55-9f7e-2a7b9c3d4e5f",
            "topic_name": "Ops",
        },
    }


def seed_every_output_type(state):
    created = {}
    for output_type, settings in _every_output_type_settings().items():
        secret = state["secrets"].create(
            state["admin"].actor,
            state["admin"].id,
            f"{output_type} credential",
            f"{output_type}_credential",
            f"https://hooks.example.com/{output_type}/{LEAK}",
        )
        created[output_type] = state["destinations"].create(
            state["admin"].actor,
            state["admin"].id,
            f"Every {output_type}",
            output_type,
            secret_id=secret.id,
            settings=settings,
            shared=True,
        )
    return created


def test_portable_export_redacts_free_text_settings_of_every_output_type(platform_state):
    state = platform_state
    seed_every_output_type(state)

    document = state["portability"].export_document(state["admin"].actor)
    encoded = json.dumps(document, sort_keys=True)

    assert LEAK not in encoded
    by_type = {item["output_type"]: item for item in document["destinations"]}
    assert set(by_type) == set(_every_output_type_settings())
    webhook = by_type["webhook"]
    # Header names are kept so an owner knows what to re-enter; values are not.
    assert webhook["settings"]["headers"] == {"X-Auth": "", "X-Tenant": ""}
    assert "body_template" not in webhook["settings"]
    assert webhook["settings"]["method"] == "POST"
    assert sorted(webhook["settings_redacted"]) == [
        "body_template", "headers.X-Auth", "headers.X-Tenant",
    ]
    for output_type, item in by_type.items():
        assert item["secret_required"] is True
        if output_type != "webhook":
            assert "settings_redacted" not in item, output_type
    assert by_type["email"]["settings"]["username"] == "alerts@example.com"
    with state["database"].connect() as connection:
        details = [
            str(row["details_json"])
            for row in connection.execute(
                "SELECT details_json FROM audit_events WHERE action = 'portability.export'"
            )
        ]
    assert details and all(LEAK not in item for item in details)
    assert json.loads(details[-1])["settings_redacted"] == 3


def test_redacted_export_imports_disabled_and_lists_settings_to_reenter(platform_state):
    state = platform_state
    seed_every_output_type(state)
    document = state["portability"].export_document(state["admin"].actor)
    # Import into the same instance under new names.
    for item in document["destinations"]:
        item["name"] = f"Copy of {item['name']}"
    for item in document["routes"]:
        item["name"] = f"Copy of {item['name']}"

    plan = state["portability"].preview_document(state["admin"].actor, document)

    assert plan.valid is True, plan.errors
    public = {item["output_type"]: item for item in plan.public()["destinations"]}
    assert sorted(public["webhook"]["settings_reentry"]) == [
        "body_template", "headers.X-Auth", "headers.X-Tenant",
    ]
    assert public["slack"]["settings_reentry"] == []
    assert any(
        "API-only settings, so set them again with PATCH /api/v2/destinations/<id>"
        in warning and "headers.X-Auth" in warning
        for warning in plan.warnings
    )
    result = state["portability"].apply_document(
        state["admin"].actor, document, plan.fingerprint,
    )
    assert result["destinations_created"] == len(_every_output_type_settings())
    imported = {
        item.output_type: item
        for item in state["destinations"].list_visible(state["admin"].actor)
        if item.name.startswith("Copy of ")
    }
    webhook = imported["webhook"]
    assert webhook.enabled is False
    assert webhook.settings.get("headers", {}) == {}
    assert "body_template" not in webhook.settings
    assert LEAK not in json.dumps(webhook.settings)


def test_portable_import_rejects_invalid_settings_redacted(platform_state):
    state = platform_state
    document = {
        "schema": "nowlert.platform.v2",
        "destinations": [{
            "ref": "destination-1",
            "owner": "administrator",
            "name": "Bad redaction list",
            "output_type": "slack",
            "settings": {},
            "settings_redacted": "headers.X-Auth",
        }],
        "routes": [],
    }
    plan = state["portability"].preview_document(state["admin"].actor, document)
    assert plan.valid is False
    assert "settings_redacted must be a list" in plan.errors[0]


# Round-11 PR-E: catalogued warnings, recovery path, redaction hardening.

def _catalogue_patterns():
    root = Path(__file__).resolve().parents[1] / "src" / "webui" / "i18n"
    source = json.loads((root / "source.json").read_text(encoding="utf-8"))
    german = json.loads((root / "de.json").read_text(encoding="utf-8"))
    import re

    def compiled(key):
        expression = "".join(
            "([\\s\\S]*?)" if re.fullmatch(r"\{\d+\}", part) else re.escape(part)
            for part in re.split(r"(\{\d+\})", key)
        )
        return re.compile(f"^{expression}$")

    # The longest literal text wins, as in the WebUI (i18n.js).
    keys = sorted(
        (key for key in source if "{0}" in key),
        key=lambda key: -len(re.sub(r"\{\d+\}", "", key)),
    )
    return [(key, compiled(key)) for key in keys], german


def _translate(text, patterns, catalogue):
    for key, pattern in patterns:
        match = pattern.match(text)
        if match and key in catalogue:
            result = catalogue[key]
            for index, value in enumerate(match.groups()):
                result = result.replace(f"{{{index}}}", value)
            return key, result
    return None, None


def test_import_warnings_are_catalogued_and_keep_names_and_paths_in_german(platform_state):
    # M-2 / L1: every import preview warning is a catalogued template whose
    # values (the destination name and the setting paths) are not translated.
    state = platform_state
    seed_every_output_type(state)
    document = state["portability"].export_document(state["admin"].actor)
    for item in document["destinations"]:
        item["name"] = f"Copy of {item['name']}"
    document["destinations"][0]["settings_redacted"] = ["channel_name"]
    document["routes"] = []
    for item in document["destinations"]:
        item["route_refs"] = []

    plan = state["portability"].preview_document(state["admin"].actor, document)
    patterns, german = _catalogue_patterns()

    assert plan.valid is True, plan.errors
    assert plan.warnings
    shown = []
    for warning in plan.warnings:
        key, translated = _translate(warning, patterns, german)
        assert key is not None, warning
        assert translated and translated != key
        shown.append(translated)
    webhook = next(text for text in shown if "headers.X-Auth" in text)
    assert "Copy of Every webhook" in webhook
    assert "PATCH /api/v2/destinations/<id>" in webhook
    assert any("channel_name" in text for text in shown)


def test_reentry_paths_are_split_into_api_only_and_editor_settings():
    api_only, editable = PlatformPortabilityService._reentry_groups(
        ("headers.X-Auth", "body_template", "base_url", "headers")
    )
    assert api_only == "headers.X-Auth, body_template, headers"
    assert editable == "base_url"


def test_export_drops_a_non_dict_headers_value():
    from storage.portability import export_safe_settings

    for headers in ("X-Auth: s3cr3t", ["X-Auth", "s3cr3t"]):
        safe, redacted = export_safe_settings({"message_style": "modern", "headers": headers})
        assert "headers" not in safe
        assert redacted == ["headers"]
        assert "s3cr3t" not in json.dumps(safe)


def test_export_blanks_nested_credential_keys_and_sanitizes_free_text():
    # L4: nested credential key, the sanitizer path, URL user info and Basic.
    from storage.portability import export_safe_settings

    safe, redacted = export_safe_settings({
        "nested": {"list": [{"password": "p4ss", "label": "kept"}]},
        "base_url": "https://mobile.example.com/?token=abc123",
        "relay": "https://user:pa55@relay.example.com/hook",
        "note": "use Basic dXNlcjpwYTU1 for the relay",
        "plain": "basic auth is off",
    })
    encoded = json.dumps(safe)

    for leaked in ("p4ss", "abc123", "pa55", "dXNlcjpwYTU1"):
        assert leaked not in encoded
    assert safe["nested"]["list"][0] == {"password": "", "label": "kept"}
    assert safe["plain"] == "basic auth is off"
    assert sorted(redacted) == [
        "base_url", "nested.list[0].password", "note", "relay",
    ]


def test_export_redacts_a_raw_legacy_settings_row(platform_state):
    # L4: a row written by an older release, bypassing today's validation.
    state = platform_state
    _secret, destination, _route = seed_destination(state)
    legacy = {
        "method": "POST",
        "headers": "X-Auth: legacy-leak",
        "body_template": {"auth": "legacy-leak"},
        "relay": "https://user:legacy-leak@relay.example.com/",
        "api_key": "legacy-leak",
    }
    with state["database"].connect() as connection:
        connection.execute(
            "UPDATE destinations SET settings_json = ? WHERE id = ?",
            (json.dumps(legacy), destination.id),
        )

    document = state["portability"].export_document(state["admin"].actor)

    assert "legacy-leak" not in json.dumps(document)
    [item] = document["destinations"]
    assert sorted(item["settings_redacted"]) == [
        "api_key", "body_template", "headers", "relay",
    ]
