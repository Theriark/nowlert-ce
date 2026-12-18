"""Who may change a destination's sharing.

Through PATCH /api/v2/destinations/{id} only the destination's owner may change
it: another account (an administrator, or one given edit access to a shared
destination) gets 403 and the destination and its grants stay as they are
(making it private would also remove every grant on it). The record update
itself refuses a sharing change by anyone but the owner or an administrator,
so an access model in which edit grants apply cannot let an editor through
either; the grants-applied tests below reach that guard over the API.
"""

import json

import pytest

from storage.ownership import Actor
from test_platform_api import call, create_destination, login
from test_platform_api import platform_api  # noqa: F401

OWNER = ("owner-user", "owner secure password")
ANOTHER = ("another-user", "another secure password")
REFUSED = "Only the destination's owner or an administrator can change its sharing."


def _owner_shared_destination_with_editor(platform):
    admin_headers = login(platform)
    owner_headers = login(platform, *OWNER)
    destination = create_destination(platform, owner_headers, shared=True)
    editor_id = platform["another"].id
    granted = call(
        platform,
        "PUT",
        f"/api/v2/users/{editor_id}/destination-permissions",
        {"destination_id": destination["id"], "can_edit_destination": True, "can_manage_filters": False},
        admin_headers,
    )
    assert granted.status < 300, granted.payload
    return destination, admin_headers, owner_headers, editor_id


def _grants(platform, destination_id):
    with platform["database"].connect() as connection:
        return connection.execute(
            "SELECT setting_key, value_json FROM settings_records WHERE setting_key LIKE ? ORDER BY setting_key",
            (f"{destination_id}:%",),
        ).fetchall()


def test_an_editor_who_is_not_the_owner_cannot_make_it_private(platform_api):  # noqa: F811
    destination, admin_headers, _, _ = _owner_shared_destination_with_editor(platform_api)
    before = _grants(platform_api, destination["id"])
    assert before
    editor_headers = login(platform_api, *ANOTHER)

    refused = call(
        platform_api,
        "PATCH",
        "/api/v2/destinations/" + destination["id"],
        {"shared": False},
        editor_headers,
    )
    assert refused.status == 403, refused.payload

    current = call(platform_api, "GET", "/api/v2/destinations/" + destination["id"], headers=admin_headers)
    assert current.payload["destination"]["shared"] is True
    assert _grants(platform_api, destination["id"]) == before


def test_the_owner_can_make_it_private(platform_api):  # noqa: F811
    destination, _, owner_headers, _ = _owner_shared_destination_with_editor(platform_api)
    made_private = call(
        platform_api,
        "PATCH",
        "/api/v2/destinations/" + destination["id"],
        {"shared": False},
        owner_headers,
    )
    assert made_private.status == 200, made_private.payload
    assert made_private.payload["destination"]["shared"] is False


def test_an_administrator_changes_sharing_of_its_own_destination_and_it_is_audited(platform_api):  # noqa: F811
    admin_headers = login(platform_api)
    destination = create_destination(platform_api, admin_headers, shared=True)
    made_private = call(
        platform_api,
        "PATCH",
        "/api/v2/destinations/" + destination["id"],
        {"shared": False},
        admin_headers,
    )
    assert made_private.status == 200, made_private.payload
    assert made_private.payload["destination"]["shared"] is False
    with platform_api["database"].connect() as connection:
        rows = connection.execute(
            "SELECT details_json FROM audit_events WHERE action = 'destination.update' AND resource_id = ?",
            (destination["id"],),
        ).fetchall()
    assert any(json.loads(row[0]).get("shared") is False for row in rows)


def test_the_record_update_refuses_a_sharing_change_by_a_non_owner(platform_api):  # noqa: F811
    # The guard in the record update holds whatever access model is in use.
    _, _, owner_headers, editor_id = _owner_shared_destination_with_editor(platform_api)
    api = platform_api["service"].platform
    destination = next(
        item for item in api.destinations.list_visible(Actor(platform_api["owner"].id, "user"))
        if item.shared
    )
    editor = Actor(editor_id, "user")
    with pytest.raises(PermissionError) as refused:
        api._update_destination_record(
            editor,
            destination,
            next_name=destination.name,
            next_type=destination.output_type,
            next_settings=destination.settings,
            enabled=destination.enabled,
            shared=False,
        )
    assert str(refused.value) == REFUSED
    # An administrator passes the guard: sharing another account's private
    # destination with users is allowed at this level and recorded.
    owner = Actor(platform_api["owner"].id, "user")
    created = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Private webhook",
            "output_type": "webhook",
            "settings": {"method": "POST"},
            "shared": False,
            "secret": {"url": "https://example.invalid/private"},
        },
        owner_headers,
    )
    assert created.status == 201, created.payload
    private = created.payload["destination"]
    private_item = api.destinations.get(owner, private["id"])
    administrator = Actor(platform_api["admin"].id, "admin")
    updated = api._update_destination_record(
        administrator,
        private_item,
        next_name="Shared by an administrator",
        next_type=private_item.output_type,
        next_settings=private_item.settings,
        enabled=private_item.enabled,
        shared=True,
    )
    assert updated.shared is True


def _grants_apply(platform, monkeypatch):
    # The shipped access model lets only the owner edit a destination. Use the
    # model where edit grants apply, so an editor's PATCH reaches the record
    # update and its sharing guard.
    from storage.destination_access import DestinationAccessStore

    api = platform["service"].platform
    monkeypatch.setattr(api, "destination_access", DestinationAccessStore(api.database, audit=api.audit))


def test_with_edit_grants_applied_an_editor_still_cannot_make_it_private(platform_api, monkeypatch):  # noqa: F811
    destination, admin_headers, _, _ = _owner_shared_destination_with_editor(platform_api)
    _grants_apply(platform_api, monkeypatch)
    before = _grants(platform_api, destination["id"])
    editor_headers = login(platform_api, *ANOTHER)

    # The editor's grant applies: a rename goes through...
    renamed = call(
        platform_api,
        "PATCH",
        "/api/v2/destinations/" + destination["id"],
        {"name": "Renamed by the editor"},
        editor_headers,
    )
    assert renamed.status == 200, renamed.payload

    # ...but a sharing change is refused by the record update's guard.
    refused = call(
        platform_api,
        "PATCH",
        "/api/v2/destinations/" + destination["id"],
        {"shared": False},
        editor_headers,
    )
    assert refused.status == 403, refused.payload
    assert refused.payload["error"] == REFUSED
    current = call(platform_api, "GET", "/api/v2/destinations/" + destination["id"], headers=admin_headers)
    assert current.payload["destination"]["shared"] is True
    assert _grants(platform_api, destination["id"]) == before



def test_an_administrator_cannot_change_sharing_of_another_accounts_destination(platform_api):  # noqa: F811
    # In the shipped access model only the owner edits a destination, so an
    # administrator's PATCH on another account's shared destination is refused
    # and nothing changes.
    destination, admin_headers, _, _ = _owner_shared_destination_with_editor(platform_api)
    before = _grants(platform_api, destination["id"])
    refused = call(
        platform_api,
        "PATCH",
        "/api/v2/destinations/" + destination["id"],
        {"shared": False},
        admin_headers,
    )
    assert refused.status == 403, refused.payload
    current = call(platform_api, "GET", "/api/v2/destinations/" + destination["id"], headers=admin_headers)
    assert current.payload["destination"]["shared"] is True
    assert _grants(platform_api, destination["id"]) == before
