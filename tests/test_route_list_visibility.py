"""What GET /api/v2/routes shows a regular user (the Manage routes picker).

Every account owns its own copy of the built-in routes; later copies get
numbered names ("Grafana HTTP (2)") because route names are unique across
accounts. A regular user sees their own routes first, without the number,
and never another account's username.
"""

import pytest

from storage.default_routes import seed_default_routes
from test_platform_api import call, create_destination, login
from test_platform_api import platform_api as _platform_api  # noqa: F401

OWNER = ("owner-user", "owner secure password")


@pytest.fixture
def platform_api(_platform_api):  # noqa: F811
    # The administrator gets the built-in routes first, so the user's copies
    # are numbered ("Grafana HTTP (2)"), as on an installation with accounts.
    for user in (_platform_api["admin"], _platform_api["owner"], _platform_api["another"]):
        seed_default_routes(_platform_api["database"], user.id, user.role)
    return _platform_api


def _own_destination(platform, headers):
    return create_destination(platform, headers)


def _admin_shared_destination_with_admin_routes(platform, admin_headers):
    destination = create_destination(platform, admin_headers, shared=True)
    listed = call(platform, "GET", "/api/v2/routes", headers=admin_headers).payload
    admin_routes = [item["id"] for item in listed["actual_routes"] if item["owned"]]
    assert admin_routes
    saved = call(
        platform,
        "PATCH",
        "/api/v2/destinations/" + destination["id"],
        {"route_ids": admin_routes},
        admin_headers,
    )
    assert saved.status == 200
    return destination, admin_routes


def test_regular_user_sees_own_routes_first_without_number_or_other_usernames(platform_api):
    admin_headers = login(platform_api)
    _admin_shared_destination_with_admin_routes(platform_api, admin_headers)
    user_headers = login(platform_api, *OWNER)
    user_id = platform_api["owner"].id
    _own_destination(platform_api, user_headers)

    response = call(platform_api, "GET", "/api/v2/routes", headers=user_headers)
    assert response.status == 200
    actual = response.payload["actual_routes"]

    # Only the user's own routes: the administrator's routes only feed a
    # shared destination the user can view but not change.
    assert actual
    assert all(item["owner_user_id"] == user_id for item in actual)
    assert all(item["owned"] is True for item in actual)
    display = [item["display_name"] for item in actual]
    assert display == sorted(display, key=str.casefold)

    # The user's copy of a built-in route is numbered, but its display name
    # is not; "name" is unchanged.
    grafana = [item for item in actual if item["source"] == "grafana"]
    assert grafana
    assert any(item["name"] != item["display_name"] for item in grafana)
    for item in grafana:
        assert not item["display_name"].endswith(")")
        assert item["name"].startswith(item["display_name"])

    # No other account's username anywhere in the response.
    for item in actual + response.payload["routes"]:
        if item["owner_user_id"] != user_id:
            assert item["owner_username"] == ""
            assert item["owned"] is False
        else:
            assert item["owner_username"] == "owner-user"
    owners = [item["owned"] for item in response.payload["routes"]]
    assert owners == sorted(owners, reverse=True)


def test_other_accounts_route_on_editable_destination_stays_listed(platform_api):
    admin_headers = login(platform_api)
    user_headers = login(platform_api, *OWNER)
    user_id = platform_api["owner"].id
    destination = _own_destination(platform_api, user_headers)
    admin_routes = [
        item
        for item in call(platform_api, "GET", "/api/v2/routes", headers=admin_headers).payload["actual_routes"]
        if item["owned"]
    ]
    foreign = admin_routes[0]

    # Another account's route can still be assigned; it is kept in the
    # picker (after the user's own routes) so it stays ticked and can be
    # removed, without naming its owner.
    saved = call(
        platform_api,
        "PATCH",
        "/api/v2/destinations/" + destination["id"],
        {"route_ids": [foreign["id"]]},
        user_headers,
    )
    assert saved.status == 200

    actual = call(platform_api, "GET", "/api/v2/routes", headers=user_headers).payload["actual_routes"]
    listed = next(item for item in actual if item["id"] == foreign["id"])
    assert listed["owned"] is False
    assert listed["owner_username"] == ""
    assert listed["display_name"] == listed["name"]
    assert listed["destination_ids"] == [destination["id"]]
    owned_flags = [item["owned"] for item in actual]
    assert owned_flags == sorted(owned_flags, reverse=True)
    assert sum(1 for item in actual if item["owner_user_id"] != user_id) == 1


def test_delegated_editor_sees_the_shared_destinations_routes(platform_api):
    admin_headers = login(platform_api)
    destination, admin_routes = _admin_shared_destination_with_admin_routes(platform_api, admin_headers)
    user_headers = login(platform_api, *OWNER)
    user_id = platform_api["owner"].id
    granted = call(
        platform_api,
        "PUT",
        f"/api/v2/users/{user_id}/destination-permissions",
        {"destination_id": destination["id"], "can_edit_destination": True, "can_manage_filters": False},
        admin_headers,
    )
    assert granted.status < 300, granted.payload

    actual = call(platform_api, "GET", "/api/v2/routes", headers=user_headers).payload["actual_routes"]
    ids = {item["id"] for item in actual}
    assert set(admin_routes) <= ids
    for item in actual:
        if item["id"] in admin_routes:
            assert item["owner_username"] == ""


def test_admin_keeps_names_order_and_usernames(platform_api):
    admin_headers = login(platform_api)
    user_headers = login(platform_api, *OWNER)
    user_id = platform_api["owner"].id
    destination = create_destination(platform_api, user_headers, shared=True)
    user_routes = [
        item["id"]
        for item in call(platform_api, "GET", "/api/v2/routes", headers=user_headers).payload["actual_routes"]
    ]
    call(
        platform_api,
        "PATCH",
        "/api/v2/destinations/" + destination["id"],
        {"route_ids": user_routes[:3]},
        user_headers,
    )

    response = call(platform_api, "GET", "/api/v2/routes", headers=admin_headers)
    assert response.status == 200
    actual = response.payload["actual_routes"]
    others = [item for item in actual if item["owner_user_id"] == user_id]
    assert others
    assert all(item["owner_username"] == "owner-user" for item in others)
    assert all(item["owned"] is False and item["display_name"] == item["name"] for item in others)
    # Stored order (priority, then name) for administrators.
    keys = [(item["priority"], item["name"].casefold()) for item in actual]
    assert keys == sorted(keys)
    for item in actual:
        assert "display_name" in item and "name" in item



def test_a_regular_users_projected_routes_are_their_own_records(platform_api):
    # "routes" has one route per source and input. The administrator's copy
    # sorts first ("Grafana HTTP" before "Grafana HTTP (2)") and feeds a
    # shared destination the user can see, yet the user is shown their own
    # record for each pair, never the administrator's.
    admin_headers = login(platform_api)
    destination, _ = _admin_shared_destination_with_admin_routes(platform_api, admin_headers)
    user_headers = login(platform_api, *OWNER)
    user_id = platform_api["owner"].id

    response = call(platform_api, "GET", "/api/v2/routes", headers=user_headers)
    assert response.status == 200
    projected = response.payload["routes"]
    assert projected
    with platform_api["database"].connect() as connection:
        own_pairs = {
            (str(row[0]), str(row[1] or ""))
            for row in connection.execute(
                "SELECT source, input_type FROM routes WHERE owner_user_id = ?", (user_id,)
            )
        }
    for item in projected:
        if (str(item["source"]), str(item.get("input_type") or "")) in own_pairs:
            assert str(item["owner_user_id"]) == user_id, item["name"]
            assert item["owned"] is True
        else:
            # A pair the user has no record for (the fallback routes): no
            # other account's username is shown.
            assert item["owner_username"] == ""
    # The shared destination's assignments are kept on the user's records.
    assert any(destination["id"] in item["destination_ids"] for item in projected)
