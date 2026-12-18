"""Routing Flow route objects carry the owner fields of the route list.

GET /api/v2/routing-flow/{range} gives every route ``owned``,
``display_name`` and ``owner_username`` exactly as GET /api/v2/routes gives
them, so the WebUI can tell repeated route titles apart by owner. A regular
user is never told another account's username.
"""

from types import SimpleNamespace

import pytest

from api.filtering import PlatformAPI
from api.routing_flow import _route_owner_fields
from storage.default_routes import seed_default_routes
from test_platform_api import call, create_destination, create_route, login
from test_platform_api import platform_api as _platform_api  # noqa: F401

OWNER = ("owner-user", "owner secure password")
ANOTHER = ("another-user", "another secure password")


@pytest.fixture
def platform_api(_platform_api):  # noqa: F811
    for user in (_platform_api["admin"], _platform_api["owner"], _platform_api["another"]):
        seed_default_routes(_platform_api["database"], user.id, user.role)
    return _platform_api


def _flow_routes(platform, headers):
    response = call(platform, "GET", "/api/v2/routing-flow/1d", headers=headers)
    assert response.status == 200, response.payload
    return response.payload["routes"]


def _listed_routes(platform, headers):
    response = call(platform, "GET", "/api/v2/routes", headers=headers)
    assert response.status == 200, response.payload
    listed = {}
    for key in ("routes", "actual_routes"):
        for item in response.payload[key]:
            listed.setdefault(item["id"], item)
    return listed


@pytest.mark.parametrize("credentials", [(), OWNER, ANOTHER])
def test_flow_routes_carry_the_route_list_owner_fields(platform_api, credentials):
    headers = login(platform_api, *credentials)
    routes = _flow_routes(platform_api, headers)
    listed = _listed_routes(platform_api, headers)
    assert routes
    for route in routes:
        expected = listed[route["id"]]
        assert route["owned"] is expected["owned"]
        assert route["display_name"] == expected["display_name"]
        assert route["owner_username"] == expected.get("owner_username", "")


def test_own_built_in_route_shows_its_name_without_the_number(platform_api):
    headers = login(platform_api, *OWNER)
    routes = _flow_routes(platform_api, headers)
    numbered = [route for route in routes if route["name"].endswith(")") and route["owned"]]
    assert numbered, "the second account's built-in routes carry a uniqueness number"
    for route in numbered:
        assert route["display_name"] != route["name"]
        assert route["owner_username"] == OWNER[0]


def test_another_accounts_route_names_its_owner_for_the_administrator_only(platform_api):
    admin_headers = login(platform_api)
    owner_headers = login(platform_api, *OWNER)
    shared = create_destination(platform_api, owner_headers, shared=True)
    route = create_route(platform_api, owner_headers, shared["id"])

    admin_view = {item["id"]: item for item in _flow_routes(platform_api, admin_headers)}
    assert admin_view[route["id"]]["owned"] is False
    assert admin_view[route["id"]]["owner_username"] == OWNER[0]
    assert admin_view[route["id"]]["display_name"] == route["name"]

    owner_view = {item["id"]: item for item in _flow_routes(platform_api, owner_headers)}
    assert owner_view[route["id"]]["owned"] is True
    assert owner_view[route["id"]]["owner_username"] == OWNER[0]


def _route(owner_user_id, name="Grafana HTTP (2)"):
    return SimpleNamespace(
        owner_user_id=owner_user_id,
        name=name,
        source="grafana",
        input_type="http",
        filters={},
    )


class _API:
    _route_for_actor = PlatformAPI._route_for_actor
    _route_display_name = staticmethod(PlatformAPI._route_display_name)

    def _route_owner_username(self, owner_user_id):
        return {"u1": "first-user", "u2": "second-user"}[owner_user_id]


def test_regular_user_is_not_told_another_accounts_username():
    actor = SimpleNamespace(user_id="u1", is_admin=False)
    fields = _route_owner_fields(_API(), actor, _route("u2"))
    assert fields == {"owned": False, "display_name": "Grafana HTTP (2)", "owner_username": ""}


def test_administrator_is_told_another_accounts_username():
    actor = SimpleNamespace(user_id="u1", is_admin=True)
    fields = _route_owner_fields(_API(), actor, _route("u2"))
    assert fields["owned"] is False
    assert fields["owner_username"] == "second-user"


def test_own_route_is_owned_with_its_username():
    actor = SimpleNamespace(user_id="u1", is_admin=False)
    fields = _route_owner_fields(_API(), actor, _route("u1"))
    assert fields["owned"] is True
    assert fields["display_name"] == "Grafana HTTP"
    assert fields["owner_username"] == "first-user"
