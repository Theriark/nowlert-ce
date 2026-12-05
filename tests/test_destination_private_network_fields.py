"""The destination list tells an administrator, for Ruben's Approve button,
whether a destination allows private-network delivery and whether its saved
target is a non-public address, never the URL, host or port. Owners get the
same two fields for their own destinations; nobody else does."""

from __future__ import annotations

import json

from test_platform_api import call, login, platform_api  # noqa: F401
from test_private_network_approval import _owner

PRIVATE_HOST = "10.20.30.40"
PUBLIC_HOST = "8.8.8.8"


def _owner_webhook(platform, host, name):
    created = call(platform, "POST", "/api/v2/destinations", {
        "name": name, "output_type": "webhook", "shared": False,
        "settings": {"message_style": "modern", "method": "POST"},
        "secret": {"url": f"https://{host}:8443/hook"},
    }, _owner(platform))
    assert created.status == 201, created.payload
    return created.payload["destination"]["id"]


def _listed(platform, headers):
    response = call(platform, "GET", "/api/v2/destinations", headers=headers)
    assert response.status == 200, response.payload
    return response.payload


def test_an_administrator_sees_both_fields_on_another_owners_destination(platform_api):  # noqa: F811
    private_id = _owner_webhook(platform_api, PRIVATE_HOST, "Lab webhook")
    public_id = _owner_webhook(platform_api, PUBLIC_HOST, "Public webhook")

    payload = _listed(platform_api, login(platform_api))

    rows = {item["id"]: item for item in payload["private_resources"]}
    assert rows[private_id]["allow_private_network"] is False
    assert rows[private_id]["private_network_target"] is True
    assert rows[public_id]["private_network_target"] is False
    text = json.dumps(payload)
    for secret in (PRIVATE_HOST, PUBLIC_HOST, "8443", "/hook"):
        assert secret not in text


def test_an_owner_gets_the_fields_for_their_own_destinations(platform_api):  # noqa: F811
    private_id = _owner_webhook(platform_api, PRIVATE_HOST, "Lab webhook")

    payload = _listed(platform_api, _owner(platform_api))

    [own] = [item for item in payload["destinations"] if item["id"] == private_id]
    assert own["allow_private_network"] is False
    assert own["private_network_target"] is True


def test_a_user_never_sees_another_users_destination_or_its_fields(platform_api):  # noqa: F811
    private_id = _owner_webhook(platform_api, PRIVATE_HOST, "Lab webhook")
    another = login(platform_api, "another-user", "another secure password", client="127.0.0.13")

    payload = _listed(platform_api, another)

    text = json.dumps(payload)
    assert private_id not in text
    assert PRIVATE_HOST not in text
    assert not payload.get("private_resources")
    # This user owns no destination, so no listed one carries the fields.
    for item in payload["destinations"]:
        assert "private_network_target" not in item and "allow_private_network" not in item, item
