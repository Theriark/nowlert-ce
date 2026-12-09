"""Imports must use the runtime's owner-private destination access policy."""
from dataclasses import replace

import pytest

from api.access_acceptance import AcceptanceDestinationAccessStore, AcceptanceDestinationStore, AcceptanceRouteDestinationStore
from api.security import hash_password
from storage.database import Database
from storage.portability import PlatformPortabilityService
from storage.users import UserStore


@pytest.fixture
def runtime(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    users = UserStore(database, password_hasher=lambda p: hash_password(p, salt=b"\x18" * 16, iterations=1000))
    admin = users.bootstrap_admin("administrator", "correct horse battery staple")
    owner = users.create("owner", "owner secure password")
    service = PlatformPortabilityService(database)
    access = AcceptanceDestinationAccessStore(database)
    service.destinations = AcceptanceDestinationStore(database, access=access)
    service.relationships = AcceptanceRouteDestinationStore(database, access=access)
    document = {"schema": "nowlert.platform.v2", "destinations": [], "routes": []}
    for index, (user, shared) in enumerate(((admin, False), (owner, True), (owner, False))):
        document["destinations"].append({
            "ref": f"d{index}", "owner": user.username, "name": f"Imported destination {index}",
            "output_type": "webhook", "settings": {"method": "POST", "allow_private_network": True},
            "shared": shared, "enabled": True, "secret_required": True, "route_refs": [f"r{index}"],
            "filters": [{"source": "grafana", "policy": {"version": 2, "rules": []}, "enabled": False}],
            "filtering_enabled": False,
        })
        document["routes"].append({"ref": f"r{index}", "owner": user.username, "name": f"Imported route {index}",
                                   "source": "grafana", "input_type": "http", "priority": 50, "enabled": True})
    return database, service, admin, owner, document


def counts(database):
    with database.connect() as connection:
        return {table: connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                for table in ("destinations", "routes", "route_destinations", "secret_records", "destination_filters")}


def test_an_import_belongs_to_the_administrator_who_applies_it(runtime):
    # Gate 2 final walk Q-1 (operator decision): whatever owner the export
    # names, every destination (private ones included), route and filter an
    # import creates belongs to the administrator who imports it, so they can
    # edit and delete it; before, it kept the exported owner and the
    # administrator could do neither.
    database, service, admin, owner, document = runtime
    plan = service.preview_document(admin.actor, document)
    assert plan.valid, plan.errors
    assert {item["owner_id"] for item in plan.destinations} == {admin.id}
    assert {item["owner_id"] for item in plan.routes} == {admin.id}
    # No name collides, so every destination keeps its exported name.
    assert [item["name"] for item in plan.destinations] == [f"Imported destination {index}" for index in range(3)]
    assert not any("will be imported as" in item for item in plan.warnings)
    result = service.apply_document(admin.actor, document, plan.fingerprint)
    assert result["destinations_created"] == result["routes_created"] == result["filters_created"] == 3
    assert counts(database) == {"destinations": 3, "routes": 3, "route_destinations": 3, "secret_records": 0, "destination_filters": 3}
    with database.connect() as connection:
        owners = {table: {row[0] for row in connection.execute(f"SELECT owner_user_id FROM {table}")}
                  for table in ("destinations", "routes")}
    assert owners == {"destinations": {admin.id}, "routes": {admin.id}}
    imported = service.destinations.list_visible(admin.actor)
    private = [item for item in imported if not item.shared]
    assert len(private) == 2 and all(item.owner_user_id == admin.id for item in private)
    for item in private:
        assert item.enabled is False and item.secret_configured is False
        assert service.destinations.get(admin.actor, item.id).id == item.id
        service.destinations.set_enabled(admin.actor, item.id, False)
    # The user the export named owns nothing private from it.
    assert not [item for item in service.destinations.list_visible(owner.actor) if not item.shared]


def test_import_remains_admin_only(runtime):
    database, service, admin, owner, document = runtime
    plan = service.preview_document(admin.actor, document)
    with pytest.raises(PermissionError):
        service.apply_document(owner.actor, document, plan.fingerprint)
    assert not any(counts(database).values())


@pytest.mark.parametrize("failure_call", [1, 3])
def test_late_import_failure_removes_all_owners_resources_and_secret_files(runtime, monkeypatch, failure_call):
    database, service, admin, _owner, document = runtime
    plan = service.preview_document(admin.actor, document)
    # Local YAML migration plans can carry credentials; exercise their shared apply/cleanup path too.
    plan = replace(plan, destinations=tuple({**item, "secret_value": b"qa-only-import-secret"} for item in plan.destinations))
    before_files = {str(path) for path in database.path.parent.rglob("*") if path.is_file()}
    install = service._install_portable_filters
    calls = 0
    def fail_late(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == failure_call:
            raise RuntimeError("injected late import failure")
        return install(*args, **kwargs)
    monkeypatch.setattr(service, "_install_portable_filters", fail_late)
    with pytest.raises(RuntimeError, match="injected late import failure"):
        service._apply(admin.actor, plan, plan.fingerprint)
    assert not any(counts(database).values())
    assert {str(path) for path in database.path.parent.rglob("*") if path.is_file()} == before_files
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM settings_records WHERE namespace LIKE 'destination_filter_%'").fetchone()[0] == 0


def test_local_migration_resource_rollback_uses_destination_owner(runtime):
    database, service, admin, owner, document = runtime
    plan = service.preview_document(admin.actor, document)
    plan = replace(plan, destinations=tuple({**item, "secret_value": b"qa-only-migration-secret"} for item in plan.destinations))
    result = service._apply_plan(admin.actor, plan, include_resources=True)
    with pytest.raises(PermissionError):
        service.rollback_resources(owner.actor, result["resources"])
    assert counts(database)["destinations"] == 3
    service.rollback_resources(admin.actor, result["resources"])
    assert not any(counts(database).values())
    assert not list(service.secrets.directory.glob("*.v*"))
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM settings_records WHERE namespace LIKE 'destination_filter_%'").fetchone()[0] == 0


def test_same_named_destinations_of_several_owners_are_renamed_and_keep_their_routes(runtime):
    # #748 review F1: with every import owned by the importer (Q-1), the
    # "Nowlert Mobile" of two users and the importer's own "Nowlert Mobile"
    # would collide. The plan renames the newcomers deterministically to
    # "<name> (<exported owner>)", says so in the preview, and each route
    # still reaches its own destination (references are by ref).
    database, service, admin, owner, _document = runtime
    users = UserStore(database, password_hasher=lambda p: hash_password(p, salt=b"\x18" * 16, iterations=1000))
    second = users.create("second", "second secure password")

    def destination(ref, user, route_ref):
        return {"ref": ref, "owner": user.username, "name": "Nowlert Mobile", "output_type": "webhook",
                "settings": {"method": "POST"}, "shared": False, "enabled": True, "secret_required": True,
                "route_refs": [route_ref], "filters": [], "filtering_enabled": True}

    def route(ref, user, name):
        return {"ref": ref, "owner": user.username, "name": name, "source": "grafana",
                "input_type": "http", "priority": 50, "enabled": True}

    existing = {"schema": "nowlert.platform.v2", "destinations": [destination("own", admin, "route-own")],
                "routes": [route("route-own", admin, "Admin route")]}
    first = service.preview_document(admin.actor, existing)
    service.apply_document(admin.actor, existing, first.fingerprint)

    document = {
        "schema": "nowlert.platform.v2",
        "destinations": [destination("d-owner", owner, "r-owner"), destination("d-second", second, "r-second")],
        "routes": [route("r-owner", owner, "Owner route"), route("r-second", second, "Second route")],
    }
    plan = service.preview_document(admin.actor, document)
    again = service.preview_document(admin.actor, document)

    assert plan.valid, plan.errors
    names = [item["name"] for item in plan.destinations]
    assert names == ["Nowlert Mobile (owner)", "Nowlert Mobile (second)"]
    assert [item["name"] for item in again.destinations] == names  # deterministic
    assert "Nowlert Mobile will be imported as Nowlert Mobile (owner)" in plan.warnings
    assert "Nowlert Mobile will be imported as Nowlert Mobile (second)" in plan.warnings

    service.apply_document(admin.actor, document, plan.fingerprint)
    imported = {item.name: item for item in service.destinations.list_visible(admin.actor)}
    assert {"Nowlert Mobile", "Nowlert Mobile (owner)", "Nowlert Mobile (second)"} <= set(imported)
    with database.connect() as connection:
        linked = {
            (row["destination"], row["route"])
            for row in connection.execute(
                "SELECT destinations.name AS destination, routes.name AS route FROM route_destinations "
                "JOIN destinations ON destinations.id = route_destinations.destination_id "
                "JOIN routes ON routes.id = route_destinations.route_id"
            )
        }
    assert linked == {
        ("Nowlert Mobile", "Admin route"),
        ("Nowlert Mobile (owner)", "Owner route"),
        ("Nowlert Mobile (second)", "Second route"),
    }


def test_a_renamed_name_that_is_also_taken_gets_a_number(runtime):
    # "<name> (<owner>)" already taken: " (2)", " (3)" and so on.
    database, service, admin, owner, _document = runtime
    def destination(ref, name):
        return {"ref": ref, "owner": owner.username, "name": name, "output_type": "webhook",
                "settings": {"method": "POST"}, "shared": False, "enabled": True, "secret_required": True,
                "route_refs": [], "filters": [], "filtering_enabled": True}
    document = {"schema": "nowlert.platform.v2", "routes": [], "destinations": [
        destination("a", "Ops"), destination("b", "Ops (owner)"), destination("c", "Ops"), destination("d", "Ops")]}
    plan = service.preview_document(admin.actor, document)
    assert plan.valid, plan.errors
    assert [item["name"] for item in plan.destinations] == ["Ops", "Ops (owner)", "Ops (owner) (2)", "Ops (owner) (3)"]
