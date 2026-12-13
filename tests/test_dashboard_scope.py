"""The Dashboard counts what the requesting account can see.

GET /api/v2/metrics/{range} "topology" (scope "visible"): destinations are
the enabled ones GET /destinations lists (own and shared), routes the
"actual_routes" of GET /routes that deliver to one of them, integrations the
distinct sources of those routes. Recent Activity (GET /deliveries) follows
the delivery history rule: own deliveries and deliveries to shared
destinations, never to another account's private destination.
"""

import pytest

from models import Notification
from storage.default_routes import seed_default_routes
from storage.delivery import DeliveryHistoryStore, DeliveryResult
from test_platform_api import call, create_destination, login
from test_platform_api import platform_api as _platform_api  # noqa: F401

OWNER = ("owner-user", "owner secure password")
ANOTHER = ("another-user", "another secure password")


@pytest.fixture
def platform_api(_platform_api):  # noqa: F811
    for user in (_platform_api["admin"], _platform_api["owner"], _platform_api["another"]):
        seed_default_routes(_platform_api["database"], user.id, user.role)
    return _platform_api


def _own_routes(platform, headers):
    listed = call(platform, "GET", "/api/v2/routes", headers=headers).payload
    return [item["id"] for item in listed["actual_routes"] if item["owned"]]


def _assign(platform, headers, destination, route_ids):
    saved = call(platform, "PATCH", "/api/v2/destinations/" + destination["id"], {"route_ids": route_ids}, headers)
    assert saved.status == 200, saved.payload


@pytest.fixture
def installation(platform_api):
    platform = platform_api
    admin_headers = login(platform)
    owner_headers = login(platform, *OWNER)
    another_headers = login(platform, *ANOTHER)
    # The administrator's routes all feed a shared destination the user can
    # view but not change.
    shared = create_destination(platform, admin_headers, shared=True)
    admin_routes = _own_routes(platform, admin_headers)
    _assign(platform, admin_headers, shared, admin_routes)
    # The user's own destination with three of the user's routes.
    own = create_destination(platform, owner_headers)
    owner_routes = _own_routes(platform, owner_headers)[:3]
    _assign(platform, owner_headers, own, owner_routes)
    # Another account's private destination with two of its routes.
    private = create_destination(platform, another_headers)
    another_routes = _own_routes(platform, another_headers)[:2]
    _assign(platform, another_headers, private, another_routes)
    return {
        "platform": platform,
        "admin": admin_headers,
        "owner": owner_headers,
        "another": another_headers,
        "shared": shared,
        "own": own,
        "private": private,
        "admin_routes": admin_routes,
        "owner_routes": owner_routes,
        "another_routes": another_routes,
    }


def _topology(platform, headers):
    response = call(platform, "GET", "/api/v2/metrics/1d", headers=headers)
    assert response.status == 200, response.payload
    metrics = response.payload["metrics"]
    assert metrics["topology"]["scope"] == "visible"
    assert metrics["destinations"] == metrics["topology"]["destinations"]
    assert metrics["routes"] == metrics["topology"]["routes"]
    return metrics["topology"]


def _from_lists(platform, headers):
    destinations = call(platform, "GET", "/api/v2/destinations", headers=headers).payload["destinations"]
    enabled = {item["id"] for item in destinations if item.get("enabled", True)}
    actual = call(platform, "GET", "/api/v2/routes", headers=headers).payload["actual_routes"]
    active = [item for item in actual if enabled.intersection(item["destination_ids"])]
    return {
        "scope": "visible",
        "integrations": len({item["source"].strip().lower() for item in active}),
        "destinations": len(enabled),
        "routes": len({item["id"] for item in active}),
    }


def test_a_regular_users_totals_are_what_their_lists_show(installation):
    platform = installation["platform"]
    topology = _topology(platform, installation["owner"])
    assert topology == _from_lists(platform, installation["owner"])
    # Own destination and the shared one; the user's three routes only:
    # the administrator's routes feed a destination the user cannot change.
    assert topology["destinations"] == 2
    assert topology["routes"] == 3
    admin = _topology(platform, installation["admin"])
    assert topology != admin


def test_a_delegated_editor_counts_the_shared_destinations_routes(installation):
    platform = installation["platform"]
    owner_id = platform["owner"].id
    granted = call(
        platform,
        "PUT",
        f"/api/v2/users/{owner_id}/destination-permissions",
        {"destination_id": installation["shared"]["id"], "can_edit_destination": True, "can_manage_filters": False},
        installation["admin"],
    )
    assert granted.status < 300, granted.payload
    topology = _topology(platform, installation["owner"])
    assert topology == _from_lists(platform, installation["owner"])
    assert topology["routes"] == 3 + len(installation["admin_routes"])


def test_the_administrators_totals_are_unchanged(installation):
    platform = installation["platform"]
    topology = _topology(platform, installation["admin"])
    assert topology == _from_lists(platform, installation["admin"])
    # As before: routes delivering to an enabled destination the
    # administrator can see (own or shared, never another account's private
    # one), and those destinations.
    with platform["database"].connect() as connection:
        admin_id = platform["admin"].id
        routes = connection.execute(
            """SELECT COUNT(DISTINCT routes.id) FROM routes
            JOIN route_destinations ON route_destinations.route_id = routes.id
            JOIN destinations ON destinations.id = route_destinations.destination_id
            WHERE destinations.enabled = 1 AND (destinations.owner_user_id = ? OR destinations.shared = 1)""",
            (admin_id,),
        ).fetchone()[0]
        destinations = connection.execute(
            "SELECT COUNT(*) FROM destinations WHERE enabled = 1 AND (owner_user_id = ? OR shared = 1)",
            (admin_id,),
        ).fetchone()[0]
    assert topology["routes"] == routes == len(installation["admin_routes"])
    assert topology["destinations"] == destinations == 1


def test_recent_activity_never_shows_another_accounts_private_deliveries(installation):
    platform = installation["platform"]
    api = platform["service"].platform
    store = DeliveryHistoryStore(platform["database"], batch_wait_seconds=0)
    users = {"admin": platform["admin"], "owner": platform["owner"], "another": platform["another"]}
    cases = [
        ("admin", installation["admin_routes"][0], installation["shared"]["id"], "to-shared"),
        ("owner", installation["owner_routes"][0], installation["own"]["id"], "to-own"),
        ("another", installation["another_routes"][0], installation["private"]["id"], "to-private"),
    ]
    for account, route_id, destination_id, title in cases:
        user = users[account]
        route = api.routes.get(user.actor, route_id)
        store.record(
            user.id, f"event-{title}", route, Notification(source="grafana", title=title, status="critical"),
            1, "delivered", DeliveryResult(True), destination_id,
        )

    def titles(headers):
        response = call(platform, "GET", "/api/v2/deliveries", headers=headers)
        assert response.status == 200
        return sorted(item["title"] for item in response.payload["deliveries"])

    assert titles(installation["owner"]) == ["to-own", "to-shared"]
    assert titles(installation["admin"]) == ["to-shared"]
    assert titles(installation["another"]) == ["to-private", "to-shared"]
    # The Dashboard's delivery figures follow the same rule.
    metrics = call(platform, "GET", "/api/v2/metrics/1d", headers=installation["owner"]).payload["metrics"]
    assert metrics["requests"] == 2
