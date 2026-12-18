"""Every account starts with the built-in routes, and an export carries them.
Importing that export into another installation must use the built-in
routes already there instead of colliding with their names."""

from __future__ import annotations

from test_platform_portability import fast_hash, platform_state  # noqa: F401

from storage.audit_events import AuditEventStore
from storage.database import Database
from storage.default_routes import built_in_route_name, is_built_in_route, seed_default_routes
from storage.portability import PlatformPortabilityService
from storage.routes import RouteStore
from storage.secrets import SecretStore
from storage.users import UserStore


def _fresh_installation(path):
    database = Database(path / "nowlert.db")
    database.migrate()
    admin = UserStore(database, password_hasher=fast_hash).bootstrap_admin("administrator", "another secure password")
    seed_default_routes(database, admin.id, admin.role)
    audit = AuditEventStore(database)
    service = PlatformPortabilityService(database, secrets=SecretStore(database), audit=audit, clock=lambda: 1_750_000_000)
    return database, admin, service, RouteStore(database, audit=audit)


def _exported_with_a_webhook_on_a_built_in_route(state):
    seed_default_routes(state["database"], state["admin"].id, state["admin"].role)
    document = state["portability"].export_document(state["admin"].actor)
    built_in = next(item for item in document["routes"] if built_in_route_name(item["source"], item["input_type"]))
    document["destinations"].append({
        "ref": "destination-imported",
        "owner": "administrator",
        "name": "Imported webhook",
        "output_type": "webhook",
        "settings": {},
        "shared": False,
        "enabled": True,
        "secret_required": False,
        "route_refs": [built_in["ref"]],
    })
    return document, built_in


def test_built_in_route_names_are_recognised():
    assert is_built_in_route("Checkmk HTTP", "checkmk", "http", {}) is True
    assert is_built_in_route("checkmk http (3)", "checkmk", "http", {}) is True
    assert is_built_in_route("Checkmk HTTP (copy)", "checkmk", "http", {}) is False
    assert is_built_in_route("Checkmk HTTP", "checkmk", "http", {"severity": ["critical"]}) is False
    assert is_built_in_route("Checkmk HTTP", "no-such-source", "http", {}) is False


def test_an_export_imports_into_a_fresh_installation_without_collisions(platform_state, tmp_path):
    document, built_in = _exported_with_a_webhook_on_a_built_in_route(platform_state)
    built_in_count = sum(1 for item in document["routes"] if built_in_route_name(item["source"], item["input_type"]))
    assert built_in_count > 0

    database, admin, service, routes = _fresh_installation(tmp_path / "other")
    before = {item.id: item.name for item in routes.list_for_owner(admin.actor, admin.id)}

    plan = service.preview_document(admin.actor, document)
    assert plan.valid is True, plan.public()["errors"]
    preview = plan.public()
    assert preview["summary"]["routes_existing"] == built_in_count
    assert preview["summary"]["routes"] == len(document["routes"]) - built_in_count
    matched = [item for item in preview["routes"] if item["existing"]]
    assert len(matched) == built_in_count
    assert any(
        warning.startswith(f"{built_in['name']}: a built-in route that already exists here as ")
        and warning.endswith("; the import uses it and creates no copy")
        for warning in preview["warnings"]
    )

    result = service.apply_document(admin.actor, document, plan.fingerprint)
    assert result["routes_matched"] == built_in_count
    after = {item.id: item.name for item in routes.list_for_owner(admin.actor, admin.id)}
    assert after == before, "no built-in route was copied"

    # The imported webhook uses the built-in route that was already here.
    with database.connect() as connection:
        destination_id = connection.execute(
            "SELECT id FROM destinations WHERE name = 'Imported webhook'"
        ).fetchone()[0]
    expected = [
        item.id for item in routes.list_for_owner(admin.actor, admin.id)
        if (item.source, item.input_type) == (built_in["source"], built_in["input_type"])
    ]
    assert len(expected) == 1
    assert list(service.relationships.route_ids_for_destination(admin.actor, destination_id)) == expected


def test_a_renamed_or_filtered_route_is_not_treated_as_built_in(platform_state, tmp_path):
    document, built_in = _exported_with_a_webhook_on_a_built_in_route(platform_state)
    document["routes"] = [dict(built_in, ref="route-custom", name="Night shift checks")]
    document["destinations"][-1]["route_refs"] = ["route-custom"]

    _database, admin, service, routes = _fresh_installation(tmp_path / "other")
    plan = service.preview_document(admin.actor, document)
    assert plan.valid is True, plan.public()["errors"]
    assert plan.public()["summary"]["routes_existing"] == 0
    result = service.apply_document(admin.actor, document, plan.fingerprint)
    assert result["routes_created"] == 1 and result["routes_matched"] == 0
    assert "Night shift checks" in {item.name for item in routes.list_for_owner(admin.actor, admin.id)}
