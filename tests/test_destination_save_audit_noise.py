"""Gate 2 walk L-1: saving a destination records only what changed. A save
that keeps the same routes records no destination.routes_update, and saving
a destination that is already disabled records no filter.destination.disable;
turning it off still does, once."""

from __future__ import annotations

from test_platform_api import call, create_destination, create_route, login, platform_api  # noqa: F401


def _actions(platform, destination_id):
    with platform["database"].connect() as connection:
        return [row["action"] for row in connection.execute(
            "SELECT action FROM audit_events WHERE resource_id = ? ORDER BY id", (destination_id,),
        )]


def _save(platform, headers, destination_id, **changes):
    current = call(platform, "GET", f"/api/v2/destinations/{destination_id}", headers=headers).payload["destination"]
    # The editor sends the whole form: name, enabled, settings and routes.
    payload = {"name": current["name"], "enabled": current["enabled"], "settings": current["settings"],
               "route_ids": current.get("route_ids", []), **changes}
    response = call(platform, "PATCH", f"/api/v2/destinations/{destination_id}", payload, headers)
    assert response.status == 200, response.payload


def test_a_save_without_changes_records_no_route_or_filter_event(platform_api):  # noqa: F811
    headers = login(platform_api)
    destination = create_destination(platform_api, headers)
    route = create_route(platform_api, headers, destination["id"])
    _save(platform_api, headers, destination["id"], route_ids=[route["id"]])
    before = _actions(platform_api, destination["id"])

    _save(platform_api, headers, destination["id"], route_ids=[route["id"]])

    added = _actions(platform_api, destination["id"])[len(before):]
    assert "destination.routes_update" not in added
    assert "filter.destination.disable" not in added


def test_route_changes_are_still_recorded(platform_api):  # noqa: F811
    headers = login(platform_api)
    destination = create_destination(platform_api, headers)
    route = create_route(platform_api, headers, destination["id"])
    _save(platform_api, headers, destination["id"], route_ids=[])
    before = _actions(platform_api, destination["id"])

    _save(platform_api, headers, destination["id"], route_ids=[route["id"]])

    assert _actions(platform_api, destination["id"])[len(before):].count("destination.routes_update") == 1


def test_turning_a_destination_off_disables_filtering_once(platform_api):  # noqa: F811
    headers = login(platform_api)
    destination = create_destination(platform_api, headers)

    _save(platform_api, headers, destination["id"], enabled=False)
    _save(platform_api, headers, destination["id"], enabled=False)
    _save(platform_api, headers, destination["id"])

    assert _actions(platform_api, destination["id"]).count("filter.destination.disable") == 1
