"""Gate 2 walk M-1: approving or withdrawing private-network delivery is
recorded as destination.approve_private_network or
destination.withdraw_private_network, with the AUD-PN-1 details, whatever
path changes it: the destination editor (PATCH), the API (POST), an import,
or the dedicated endpoint. An automatic withdrawal stays one event with its
reason, and a save that does not change the setting records none."""

from __future__ import annotations

import json

from test_platform_api import call, login, platform_api  # noqa: F401
from test_private_network_approval import _approve, _owner, _owner_destination, _settings

ACTIONS = ("destination.approve_private_network", "destination.withdraw_private_network")


def _events(platform, destination_id):
    with platform["database"].connect() as connection:
        rows = connection.execute(
            "SELECT action, details_json FROM audit_events WHERE resource_id = ? AND action IN (?, ?) ORDER BY id",
            (destination_id, *ACTIONS),
        ).fetchall()
    return [(row["action"], json.loads(row["details_json"])) for row in rows]


def _admin_webhook(platform, headers, allow=False):
    created = call(platform, "POST", "/api/v2/destinations", {
        "name": "Lab webhook", "output_type": "webhook", "shared": False,
        "settings": {"message_style": "modern", "method": "POST", "allow_private_network": allow},
        "secret": {"url": "https://lab.example.invalid:8443/hook"},
    }, headers)
    assert created.status == 201, created.payload
    return created.payload["destination"]["id"]


def _patch_allow(platform, headers, destination_id, allow):
    settings = {**_settings(platform, destination_id), "allow_private_network": allow}
    response = call(platform, "PATCH", f"/api/v2/destinations/{destination_id}", {"settings": settings}, headers)
    assert response.status == 200, response.payload
    return response


def _assert_details(details, *, owner_id, name, target="lab.example.invalid:8443"):
    assert details["owner_user_id"] == owner_id
    assert details["destination_name"] == name
    assert details["changed"] is True
    assert details["target"] == target


def test_the_editor_records_approval_and_withdrawal(platform_api):  # noqa: F811
    admin = login(platform_api)
    destination_id = _admin_webhook(platform_api, admin)
    assert _events(platform_api, destination_id) == []

    _patch_allow(platform_api, admin, destination_id, True)
    _patch_allow(platform_api, admin, destination_id, False)

    events = _events(platform_api, destination_id)
    assert [action for action, _details in events] == list(ACTIONS)
    for _action, details in events:
        _assert_details(details, owner_id=platform_api["admin"].id, name="Lab webhook")
        assert "reason" not in details


def test_a_save_that_keeps_the_approval_records_nothing(platform_api):  # noqa: F811
    admin = login(platform_api)
    destination_id = _admin_webhook(platform_api, admin, allow=True)
    before = _events(platform_api, destination_id)

    _patch_allow(platform_api, admin, destination_id, True)
    response = call(platform_api, "PATCH", f"/api/v2/destinations/{destination_id}", {"name": "Lab webhook 2"}, admin)
    assert response.status == 200, response.payload

    assert _events(platform_api, destination_id) == before


def test_creating_an_approved_destination_records_the_approval(platform_api):  # noqa: F811
    admin = login(platform_api)

    destination_id = _admin_webhook(platform_api, admin, allow=True)

    [(action, details)] = _events(platform_api, destination_id)
    assert action == "destination.approve_private_network"
    _assert_details(details, owner_id=platform_api["admin"].id, name="Lab webhook")


def test_an_import_records_the_approval(platform_api):  # noqa: F811
    admin = login(platform_api)
    document = {
        "schema": "nowlert.platform.v1",
        "destinations": [{
            "ref": "destination-1", "owner": "administrator", "name": "Imported lab",
            "output_type": "email", "shared": False, "enabled": True, "secret_required": False,
            "settings": {
                "server": "smtp.lab.example.invalid", "port": 587, "security": "starttls",
                "from_address": "alerts@example.invalid", "to": ["ops@example.invalid"],
                "allow_private_network": True,
            },
            "route_refs": [],
        }],
        "routes": [],
    }
    preview = call(platform_api, "POST", "/api/v2/portability/preview", {"document": document}, admin)
    assert preview.status == 200, preview.payload
    imported = call(platform_api, "POST", "/api/v2/portability/import", {
        "document": document, "fingerprint": preview.payload["preview"]["fingerprint"], "confirm": True,
    }, admin)
    assert imported.status == 200, imported.payload
    with platform_api["database"].connect() as connection:
        row = connection.execute("SELECT id FROM destinations WHERE name = 'Imported lab'").fetchone()

    [(action, details)] = _events(platform_api, str(row["id"]))
    assert action == "destination.approve_private_network"
    _assert_details(details, owner_id=platform_api["admin"].id, name="Imported lab", target="smtp.lab.example.invalid:587")


def test_the_dedicated_endpoint_still_records_once(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)

    assert _approve(platform_api, destination_id).status == 200
    assert _approve(platform_api, destination_id, allowed=False).status == 200

    assert [action for action, _details in _events(platform_api, destination_id)] == list(ACTIONS)


def test_an_automatic_withdrawal_is_one_event_with_its_reason(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200
    moved = call(
        platform_api, "PATCH", f"/api/v2/destinations/{destination_id}",
        {"settings": _settings(platform_api, destination_id), "secret": {"url": "https://moved.example.invalid/hook"}},
        _owner(platform_api),
    )
    assert moved.status == 200 and moved.payload["private_network_approval_withdrawn"] is True

    events = _events(platform_api, destination_id)
    assert [action for action, _details in events] == list(ACTIONS)
    assert events[1][1]["reason"] == "target_changed"
