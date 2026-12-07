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


def _events(platform, destination_id):
    import json

    with platform["database"].connect() as connection:
        return [(row["action"], json.loads(row["details_json"] or "{}")) for row in connection.execute(
            "SELECT action, details_json FROM audit_events WHERE resource_id = ? ORDER BY id", (destination_id,),
        )]


def test_a_new_credential_alone_is_always_recorded(platform_api):  # noqa: F811
    # #742 review r4 F1: a PATCH that only sends a new webhook URL changes
    # where alerts go; it is recorded (the credential rotated, the
    # destination saved), never with the value or a hash of it.
    import hashlib

    headers = login(platform_api)
    destination = create_destination(platform_api, headers)
    before = len(_events(platform_api, destination["id"]))
    new_url = "https://hooks.example.invalid/rotated-target"

    response = call(platform_api, "PATCH", f"/api/v2/destinations/{destination['id']}",
                    {"secret": {"url": new_url}}, headers)

    assert response.status == 200, response.payload
    added = _events(platform_api, destination["id"])[before:]
    assert [action for action, _details in added] == ["destination.secret", "destination.update"]
    # Only that it rotated (plus the request context every event carries).
    details = {key: value for key, value in added[0][1].items() if not key.startswith("request_")}
    # Without the actor every event keeps (#746).
    assert {key: value for key, value in details.items() if not key.startswith("actor_")} == {"rotated": True}
    text = repr(added)
    assert new_url not in text and "rotated-target" not in text
    assert hashlib.sha256(new_url.encode()).hexdigest() not in text


def test_a_patch_without_changes_still_records_nothing(platform_api):  # noqa: F811
    headers = login(platform_api)
    destination = create_destination(platform_api, headers)
    before = len(_events(platform_api, destination["id"]))

    _save(platform_api, headers, destination["id"])

    assert _events(platform_api, destination["id"])[before:] == []


def test_a_configuration_sync_records_credential_changes(platform_api):  # noqa: F811
    # #742 review r5 note 1: like the API, never with the value.
    from storage.configuration_sync import UnifiedConfigurationService

    headers = login(platform_api)
    destination = create_destination(platform_api, headers)
    with platform_api["database"].transaction() as connection:
        connection.execute("UPDATE destinations SET secret_id = NULL WHERE id = ?", (destination["id"],))
    service = UnifiedConfigurationService(None, platform_api["database"])
    actor = platform_api["admin"].actor
    before = len(_events(platform_api, destination["id"]))
    first, second = "https://hooks.example.invalid/first-value", "https://hooks.example.invalid/second-value"

    service._sync_secret(actor, destination["id"], "Synthetic webhook", "webhook", first)
    service._sync_secret(actor, destination["id"], "Synthetic webhook", "webhook", second)
    service._sync_secret(actor, destination["id"], "Synthetic webhook", "webhook", second)
    service._sync_secret(actor, destination["id"], "Synthetic webhook", "webhook", None)

    added = _events(platform_api, destination["id"])[before:]
    assert [(action, details.get("configured"), details.get("rotated"), details.get("removed")) for action, details in added] == [
        ("destination.secret", True, None, None),
        ("destination.secret", None, True, None),
        ("destination.secret", None, None, True),
    ]
    assert "first-value" not in repr(added) and "second-value" not in repr(added)


def test_the_audit_log_names_added_and_removed_routes(platform_api):  # noqa: F811
    # #742 Test Engineer r5 L-1: the route IDs a routes_update records come
    # with the names of the routes that still exist; a deleted one keeps its ID.
    headers = login(platform_api)
    destination = create_destination(platform_api, headers)
    route = create_route(platform_api, headers, destination["id"])
    _save(platform_api, headers, destination["id"], route_ids=[])
    _save(platform_api, headers, destination["id"], route_ids=[route["id"]])
    with platform_api["database"].transaction() as connection:
        name = connection.execute("SELECT name FROM routes WHERE id = ?", (route["id"],)).fetchone()["name"]

    def updates():
        page = call(platform_api, "GET", "/api/v2/audit-events/page/1/size/50", headers=headers).payload
        return [item for item in page["audit_events"] if item["action"] == "destination.routes_update"]

    events = updates()
    assert {tuple(item["details"]["removed_route_ids"]) for item in events} >= {(route["id"],)}
    assert {tuple(item["details"]["added_route_ids"]) for item in events} >= {(route["id"],)}
    assert all(item["route_names"] == {route["id"]: name} for item in events), events

    with platform_api["database"].transaction() as connection:
        connection.execute("UPDATE audit_events SET details_json = json_set(details_json, '$.added_route_ids', json_array('gone-route')) "
                           "WHERE action = 'destination.routes_update' AND json_array_length(details_json, '$.added_route_ids') > 0")
    added = [item for item in updates() if item["details"]["added_route_ids"]]
    assert added and all("route_names" not in item for item in added)
