"""The destination list tells an administrator, for the Approve button,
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


# The list never resolves a host. The target is judged when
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


# One worker and a bounded number of lookups; imports judge
# only what they imported; a deleted destination's judgement is removed.


def _judging_threads(exclude=()):
    import threading

    return [
        thread
        for thread in threading.enumerate()
        if thread.name.startswith("nowlert-private-target") and thread.ident not in exclude
    ]


def test_many_unjudged_destinations_keep_the_threads_bounded(platform_api, monkeypatch):  # noqa: F811
    import socket
    import threading
    import time as clock

    import api.private_destination_actions as module

    def failing(*args, **kwargs):
        raise socket.gaierror("no such host")

    monkeypatch.setattr(socket, "getaddrinfo", failing)
    import uuid

    first = _owner_webhook(platform_api, "hooks.example.test", "Webhook 0")
    ids = [first]
    with platform_api["database"].transaction() as connection:
        # 49 more with the same target (the API's rate limit allows fewer
        # creations), none judged yet.
        columns = [row[1] for row in connection.execute("PRAGMA table_info(destinations)")]
        for index in range(1, 50):
            new_id = uuid.uuid4().hex
            ids.append(new_id)
            values = {"id": new_id, "name": f"Webhook {index}", "name_normalized": f"webhook {index}"}
            selected = ", ".join("?" if column in values else column for column in columns)
            connection.execute(
                f"INSERT INTO destinations({', '.join(columns)}) SELECT {selected} FROM destinations WHERE id = ?",
                (*[values[column] for column in columns if column in values], first),
            )
        connection.execute("DELETE FROM settings_records WHERE namespace = ?", ("destination_private_network_target",))
    # Count only the lookups this listing starts, not any left running by
    # an earlier test.
    earlier = {thread.ident for thread in _judging_threads()}
    release = threading.Event()

    def blocking(*args, **kwargs):
        release.wait(10)
        raise socket.gaierror("released")

    monkeypatch.setattr(socket, "getaddrinfo", blocking)
    try:
        payload = _listed(platform_api, login(platform_api))
        assert all(item["private_network_target"] is None for item in payload["private_resources"] if item["id"] in ids)
        peak = 0
        for _ in range(30):
            peak = max(peak, len(_judging_threads(earlier)))
            clock.sleep(0.05)
        assert 1 <= peak <= module.PlatformAPI._PRIVATE_TARGET_LOOKUPS + 1, peak
    finally:
        release.set()


def test_an_import_judges_only_the_imported_destinations(platform_api, monkeypatch):  # noqa: F811
    import api.private_destination_actions as module

    existing = _owner_webhook(platform_api, PUBLIC_HOST, "Existing webhook")
    queued = []
    monkeypatch.setattr(module.PlatformAPI, "_judge_private_target_later", lambda self, destination_id: queued.append(destination_id))
    admin = login(platform_api)
    document = {"schema": "nowlert.platform.v1", "destinations": [{
        "ref": "destination-1", "owner": "administrator", "name": "Imported mail", "output_type": "email",
        "shared": False, "enabled": True, "secret_required": False, "route_refs": [],
        "settings": {"server": "smtp.example.invalid", "port": 587, "security": "starttls",
                     "from_address": "alerts@example.invalid", "to": ["ops@example.invalid"]},
    }], "routes": []}
    preview = call(platform_api, "POST", "/api/v2/portability/preview", {"document": document}, admin)
    imported = call(platform_api, "POST", "/api/v2/portability/import", {
        "document": document, "fingerprint": preview.payload["preview"]["fingerprint"], "confirm": True}, admin)
    assert imported.status == 200, imported.payload

    with platform_api["database"].connect() as connection:
        new_id = str(connection.execute("SELECT id FROM destinations WHERE name = 'Imported mail'").fetchone()["id"])
    assert queued == [new_id]
    assert existing not in queued


def _records(platform):
    with platform["database"].connect() as connection:
        return {str(row["setting_key"]) for row in connection.execute(
            "SELECT setting_key FROM settings_records WHERE namespace = ?", ("destination_private_network_target",))}


def test_deleting_a_destination_removes_its_judgement_and_orphans(platform_api):  # noqa: F811
    kept = _owner_webhook(platform_api, PUBLIC_HOST, "Kept webhook")
    deleted = _owner_webhook(platform_api, PRIVATE_HOST, "Deleted webhook")
    with platform_api["database"].transaction() as connection:
        connection.execute(
            "INSERT INTO settings_records(namespace, setting_key, value_json, updated_at) VALUES (?, ?, ?, 1)",
            ("destination_private_network_target", "f" * 32, '{"private": true}'),
        )
    assert {kept, deleted, "f" * 32} <= _records(platform_api)

    response = call(platform_api, "DELETE", f"/api/v2/destinations/{deleted}", headers=_owner(platform_api))

    assert response.status in (200, 204), response.payload
    assert _records(platform_api) == {kept}


def test_a_configuration_sync_delete_removes_the_judgement(platform_api):  # noqa: F811
    # A destination removed because the configuration no
    # longer has it takes its stored judgement along.
    destination_id = _owner_webhook(platform_api, PUBLIC_HOST, "Configured webhook")
    with platform_api["database"].transaction() as connection:
        connection.execute("UPDATE destinations SET configuration_key = 'gone' WHERE id = ?", (destination_id,))
    assert destination_id in _records(platform_api)
    from storage.configuration_sync import UnifiedConfigurationService

    service = UnifiedConfigurationService(None, platform_api["database"])

    service._remove_stale(platform_api["admin"].actor, set(), set())

    assert destination_id not in _records(platform_api)


def test_a_late_judgement_of_a_deleted_destination_writes_nothing(platform_api, monkeypatch):  # noqa: F811
    # The background judgement may finish after the destination is deleted;
    # it must not leave a record behind.
    destination_id = _owner_webhook(platform_api, PUBLIC_HOST, "Short-lived webhook")
    api = platform_api["service"].platform
    row = api.destination_access.destination_row(destination_id)
    monkeypatch.setattr(api.destination_access, "destination_row", lambda _id: row)
    with platform_api["database"].transaction() as connection:
        connection.execute("DELETE FROM settings_records WHERE setting_key = ?", (destination_id,))
        connection.execute("DELETE FROM destinations WHERE id = ?", (destination_id,))

    api._judge_private_target(destination_id)

    assert destination_id not in _records(platform_api)
