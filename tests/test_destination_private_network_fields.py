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


# #742 review F1: the list never resolves a host. The target is judged when
# it is saved (or tested or imported) and stored; null while it is unknown.


def _target_of(platform, headers, destination_id):
    payload = _listed(platform, headers)
    rows = {item["id"]: item for item in [*payload["destinations"], *(payload.get("private_resources") or [])]}
    return rows[destination_id]["private_network_target"]


def test_a_slow_name_server_does_not_slow_the_list(platform_api, monkeypatch):  # noqa: F811
    import socket
    import time as clock

    destination_id = _owner_webhook(platform_api, "hooks.example.test", "Named webhook")
    calls = []

    def sleeping(*args, **kwargs):
        calls.append(args)
        clock.sleep(5)
        raise socket.gaierror("slow")

    monkeypatch.setattr(socket, "getaddrinfo", sleeping)
    admin = login(platform_api)
    started = clock.monotonic()
    value = _target_of(platform_api, admin, destination_id)
    elapsed = clock.monotonic() - started

    assert elapsed < 2, elapsed
    assert value is None


def test_a_failed_lookup_is_unknown_not_public(platform_api, monkeypatch):  # noqa: F811
    import socket

    def failing(*args, **kwargs):
        raise socket.gaierror("no such host")

    monkeypatch.setattr(socket, "getaddrinfo", failing)
    destination_id = _owner_webhook(platform_api, "missing.example.test", "Missing webhook")

    assert _target_of(platform_api, login(platform_api), destination_id) is None


def test_saving_a_new_target_updates_the_stored_value(platform_api):  # noqa: F811
    destination_id = _owner_webhook(platform_api, PUBLIC_HOST, "Moving webhook")
    admin = login(platform_api)
    assert _target_of(platform_api, admin, destination_id) is False

    moved = call(platform_api, "PATCH", f"/api/v2/destinations/{destination_id}",
                 {"secret": {"url": f"https://{PRIVATE_HOST}:8443/hook"}}, _owner(platform_api))
    assert moved.status == 200, moved.payload

    assert _target_of(platform_api, admin, destination_id) is True


def test_a_target_changed_elsewhere_reads_unknown_until_judged(platform_api, monkeypatch):  # noqa: F811
    # A stored value judged for an earlier target is never shown for a new one.
    destination_id = _owner_webhook(platform_api, PUBLIC_HOST, "Changed webhook")
    with platform_api["database"].transaction() as connection:
        connection.execute(
            "UPDATE settings_records SET value_json = ? WHERE namespace = ? AND setting_key = ?",
            ('{"at": 1, "private": false, "target": "another-target"}', "destination_private_network_target", destination_id),
        )
    import api.private_destination_actions as module
    monkeypatch.setattr(module.PlatformAPI, "_judge_private_target_later", lambda self, destination_id: None)

    assert _target_of(platform_api, login(platform_api), destination_id) is None
