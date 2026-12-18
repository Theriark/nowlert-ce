"""Re-importing an export into the installation it came from: the importer's
own identical custom routes are used, not copied, and a route whose name is
taken reports one error, without a follow-on error per destination."""

from __future__ import annotations

from test_platform_portability import fast_hash, platform_state  # noqa: F401

from storage.default_routes import built_in_route_name, seed_default_routes


REUSE_WARNING = (
    "{0}: a route with the same source, input and filters already exists here; "
    "the import uses it and creates no copy"
)


def _installation_with_custom_routes(state):
    admin = state["admin"]
    seed_default_routes(state["database"], admin.id, admin.role)
    routes = state["routes"]
    custom = [
        routes.create(
            admin.actor, admin.id, "Ops Checkmk", "checkmk", input_type="http",
        ),
        routes.create(admin.actor, admin.id, "Ops Grafana", "grafana"),
    ]
    destination = state["destinations"].create(
        admin.actor, admin.id, "Ops webhook", "webhook",
        settings={},
    )
    built_in = next(
        item for item in routes.list_for_owner(admin.actor, admin.id)
        if built_in_route_name(item.source, item.input_type)
    )
    linked = [item.id for item in custom] + [built_in.id]
    state["portability"].relationships.replace_for_destination(
        admin.actor, destination.id, linked,
    )
    return custom, built_in


def _route_ids(state):
    with state["database"].connect() as connection:
        return {str(row[0]) for row in connection.execute("SELECT id FROM routes")}


def test_reimporting_own_export_uses_existing_routes(platform_state):
    state = platform_state
    admin = state["admin"]
    custom, built_in = _installation_with_custom_routes(state)
    document = state["portability"].export_document(admin.actor)
    before = _route_ids(state)

    plan = state["portability"].preview_document(admin.actor, document)
    preview = plan.public()

    assert preview["errors"] == []
    assert preview["summary"]["routes"] == 0
    assert preview["summary"]["routes_existing"] == len(document["routes"])
    assert all(item["existing"] for item in preview["routes"])
    for route in custom:
        assert REUSE_WARNING.format(route.name) in preview["warnings"]

    result = state["portability"].apply_document(admin.actor, document, plan.fingerprint)

    assert result["routes_created"] == 0
    assert result["routes_matched"] == len(document["routes"])
    assert _route_ids(state) == before
    with state["database"].connect() as connection:
        copy_id = connection.execute(
            "SELECT id FROM destinations WHERE name <> 'Ops webhook'"
        ).fetchone()[0]
    assigned = set(
        state["portability"].relationships.route_ids_for_destination(admin.actor, copy_id)
    )
    assert assigned == {custom[0].id, custom[1].id, built_in.id}


def test_same_name_with_different_source_or_input_is_one_error_without_cascade(platform_state):
    state = platform_state
    admin = state["admin"]
    _installation_with_custom_routes(state)
    document = state["portability"].export_document(admin.actor)
    changed = next(item for item in document["routes"] if item["name"] == "Ops Checkmk")
    changed["input_type"] = "smtp"
    moved = next(item for item in document["routes"] if item["name"] == "Ops Grafana")
    moved["source"] = "prometheus"
    # A second destination also names the conflicting routes.
    document["destinations"].append(dict(
        document["destinations"][0],
        ref="destination-second",
        name="Second webhook",
    ))

    plan = state["portability"].preview_document(admin.actor, document)

    assert sorted(plan.errors) == sorted([
        f"route {document['routes'].index(changed) + 1}: a route named Ops Checkmk already exists",
        f"route {document['routes'].index(moved) + 1}: a route named Ops Grafana already exists",
    ])
    assert not any("does not exist" in error for error in plan.errors)


def test_a_route_of_another_account_with_the_same_name_is_not_reused(platform_state):
    state = platform_state
    admin, owner = state["admin"], state["owner"]
    state["routes"].create(admin.actor, owner.id, "Shared name", "grafana")
    document = {
        "schema": "nowlert.platform.v2",
        "destinations": [{
            "ref": "destination-1",
            "owner": "administrator",
            "name": "Imported webhook",
            "output_type": "webhook",
            "settings": {},
            "shared": False,
            "enabled": True,
            "secret_required": False,
            "route_refs": ["route-1"],
        }],
        "routes": [{
            "ref": "route-1",
            "owner": "administrator",
            "name": "Shared name",
            "source": "grafana",
            "input_type": "",
            "filters": {},
            "priority": 100,
            "enabled": True,
        }],
    }

    plan = state["portability"].preview_document(admin.actor, document)

    assert plan.errors == ("route 1: a route named Shared name already exists",)
    assert plan.public()["summary"]["routes_existing"] == 0


def _legacy_document(filters):
    return {
        "schema": "nowlert.platform.v1",
        "destinations": [{
            "ref": "destination-1",
            "owner": "administrator",
            "name": "Imported webhook",
            "output_type": "webhook",
            "settings": {},
            "shared": False,
            "enabled": True,
            "secret_required": False,
        }],
        "routes": [{
            "ref": "route-1",
            "owner": "administrator",
            "name": "core switches",
            "source": "checkmk",
            "input_type": "http",
            "destination_ref": "destination-1",
            "filters": filters,
            "priority": 100,
            "enabled": True,
        }],
    }


def test_route_filters_must_be_identical_to_reuse(platform_state):
    state = platform_state
    admin = state["admin"]
    existing = state["routes"].create(
        admin.actor, admin.id, "Core Switches", "checkmk",
        input_type="http", filters={"hosts": ["core-*", "edge-*"]},
    )

    same = state["portability"].preview_document(
        admin.actor, _legacy_document({"hosts": ["CORE-*", "edge-*", "core-*"]}),
    )
    assert same.errors == ()
    assert [item.get("existing_id") for item in same.routes] == [existing.id]
    assert REUSE_WARNING.format("core switches") in same.warnings

    different = state["portability"].preview_document(
        admin.actor, _legacy_document({"hosts": ["core-*"]}),
    )
    assert different.errors == ("route 1: a route named core switches already exists",)


def test_a_different_enabled_state_is_no_match(platform_state):
    state = platform_state
    admin = state["admin"]
    _installation_with_custom_routes(state)
    document = state["portability"].export_document(admin.actor)
    switched = next(item for item in document["routes"] if item["name"] == "Ops Checkmk")
    switched["enabled"] = not switched.get("enabled", True)

    plan = state["portability"].preview_document(admin.actor, document)

    assert list(plan.errors) == [
        f"route {document['routes'].index(switched) + 1}: a route named Ops Checkmk already exists"
    ]
    assert not any("does not exist" in error for error in plan.errors)
