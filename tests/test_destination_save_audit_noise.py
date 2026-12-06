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
    # The editor sends the whole form: name, enabled, settings and the
    # routes it shows, the stored ones (actual_route_ids, #742 TE L-1).
    payload = {"name": current["name"], "enabled": current["enabled"], "settings": current["settings"],
               "route_ids": current.get("actual_route_ids", current.get("route_ids", [])), **changes}
    response = call(platform, "PATCH", f"/api/v2/destinations/{destination_id}", payload, headers)
    assert response.status == 200, response.payload


def test_a_save_without_changes_records_no_route_or_filter_event(platform_api):  # noqa: F811
    headers = login(platform_api)
    destination = create_destination(platform_api, headers)
    route = create_route(platform_api, headers, destination["id"])
    _save(platform_api, headers, destination["id"], route_ids=[route["id"]])
    before = _actions(platform_api, destination["id"])

    # The editor saves again without a change: it sends back what it read.
    _save(platform_api, headers, destination["id"])

    added = _actions(platform_api, destination["id"])[len(before):]
    # Nothing at all (#742 Test Engineer L-1): no routes_update comparing
    # stored with representative routes, no destination.update.
    assert added == []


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


def test_an_editor_save_of_a_route_copy_records_nothing(platform_api):  # noqa: F811
    # #742 Test Engineer L-1: the selector shows one representative route per
    # source (route_ids) while the destination is linked to another account's
    # copy (actual_route_ids). The editor sends the stored links back; that is
    # no change and records nothing.
    import uuid

    headers = login(platform_api)
    destination = create_destination(platform_api, headers, shared=True)
    create_route(platform_api, headers, destination["id"])
    copy_id = uuid.uuid4().hex
    with platform_api["database"].transaction() as connection:
        template = connection.execute("SELECT * FROM routes LIMIT 1").fetchone()
        owner = connection.execute("SELECT id FROM users WHERE username = 'owner-user'").fetchone()["id"]
        columns = [row[1] for row in connection.execute("PRAGMA table_info(routes)")]
        values = {**dict(template), "id": copy_id, "owner_user_id": owner}
        if "name_normalized" in values:
            values["name_normalized"] = f"{values['name_normalized']} copy"
        if "name" in values:
            values["name"] = f"{values['name']} copy"
        connection.execute(
            f"INSERT INTO routes({', '.join(columns)}) VALUES ({', '.join('?' for _ in columns)})",
            [values[column] for column in columns],
        )
        connection.execute("DELETE FROM route_destinations WHERE destination_id = ?", (destination["id"],))
        connection.execute(
            "INSERT INTO route_destinations(route_id, destination_id, created_at) VALUES (?, ?, 1)",
            (copy_id, destination["id"]),
        )
    current = call(platform_api, "GET", f"/api/v2/destinations/{destination['id']}", headers=headers).payload["destination"]
    assert current["actual_route_ids"] == [copy_id]
    before = _actions(platform_api, destination["id"])

    _save(platform_api, headers, destination["id"])

    assert _actions(platform_api, destination["id"])[len(before):] == []
