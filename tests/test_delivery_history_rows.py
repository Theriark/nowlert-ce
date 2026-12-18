"""Delivery history rows: one row per destination an event was delivered to
(not duplicates), each naming its destination for a requester who may view
it, and sharing the event's source_event_id."""

from __future__ import annotations

from storage.ownership import Actor
from storage.route_destinations import RouteDestinationStore

from test_platform_api import (  # noqa: F401  (platform_api is a fixture)
    call,
    create_destination,
    create_route,
    create_token,
    event,
    login,
    platform_api,
)


def named_destination(platform, headers, name, **kwargs):
    destination = create_destination(platform, headers, **kwargs)
    response = call(platform, "PATCH", f"/api/v2/destinations/{destination['id']}", {"name": name}, headers)
    assert response.status == 200, response.payload
    return response.payload["destination"]


def bind(platform, actor_id, destination_id, route_ids, *, admin=True):
    RouteDestinationStore(platform["database"]).replace_for_destination(
        Actor(actor_id, "admin" if admin else "user"), destination_id, route_ids,
    )


def post_event(platform, headers, **token_options):
    credentials = create_token(platform, headers, **token_options)
    response = call(
        platform, "POST", "/api/v2/events", event(),
        {"Authorization": f"Bearer {credentials['value']}"},
    )
    assert response.status == 202, response.payload


def history(platform, headers):
    response = call(platform, "GET", "/api/v2/deliveries/page/1", headers=headers)
    assert response.status == 200
    return response.payload["deliveries"]


def test_one_event_to_two_destinations_gives_one_named_row_each(platform_api):
    headers = login(platform_api)
    first = named_destination(platform_api, headers, "Operations webhook")
    second = named_destination(platform_api, headers, "Archive webhook")
    route = create_route(platform_api, headers, first["id"])
    bind(platform_api, platform_api["admin"].id, second["id"], [route["id"]])

    post_event(platform_api, headers)
    rows = history(platform_api, headers)

    # Two real deliveries: the adapter was called once per destination.
    assert len(platform_api["adapter"].deliveries) == 2
    assert len(rows) == 2
    assert {row["destination_id"] for row in rows} == {first["id"], second["id"]}
    assert {row["destination_name"] for row in rows} == {"Operations webhook", "Archive webhook"}
    assert {row["destination_type"] for row in rows} == {"webhook"}
    # Both belong to the same received event.
    assert len({row["source_event_id"] for row in rows}) == 1
    assert rows[0]["source_event_id"]
    # The stored title is the event's own title; the server adds no source
    # or host to it.
    assert {row["title"] for row in rows} == {"Synthetic platform event"}
    assert {row["event_name"] for row in rows} == {"Synthetic platform event"}


def test_one_destination_matched_by_two_routes_is_delivered_once(platform_api):
    headers = login(platform_api)
    destination = named_destination(platform_api, headers, "Operations webhook")
    first = create_route(platform_api, headers, destination["id"])
    second = call(
        platform_api, "POST", "/api/v2/routes",
        {"name": "Second synthetic route", "source": "home_lab", "destination_id": destination["id"], "filters": {}},
        headers,
    )
    assert second.status == 201, second.payload
    bind(platform_api, platform_api["admin"].id, destination["id"], [first["id"], second.payload["route"]["id"]])

    post_event(platform_api, headers)
    rows = history(platform_api, headers)

    assert len(platform_api["adapter"].deliveries) == 1
    assert len(rows) == 1
    assert rows[0]["destination_id"] == destination["id"]
    assert rows[0]["destination_name"] == "Operations webhook"


def test_destination_name_only_for_a_requester_who_may_view_the_destination(platform_api):
    owner_headers = login(platform_api, "owner-user", "owner secure password", client="127.0.0.2")
    user_headers = login(platform_api, "another-user", "another secure password", client="127.0.0.3")
    shared = named_destination(platform_api, owner_headers, "Owner shared webhook", shared=True)
    create_route(platform_api, owner_headers, shared["id"])
    post_event(platform_api, owner_headers)

    # Another user sees the attempt to a shared destination, with its name.
    while_shared = history(platform_api, user_headers)
    unshared = call(
        platform_api, "PATCH", f"/api/v2/destinations/{shared['id']}", {"shared": False}, owner_headers,
    )
    assert unshared.status == 200, unshared.payload
    after = history(platform_api, user_headers)
    owner_view = history(platform_api, owner_headers)

    assert [row["destination_name"] for row in while_shared] == ["Owner shared webhook"]
    assert after == []
    assert [row["destination_name"] for row in owner_view] == ["Owner shared webhook"]
    # The name lookup itself applies the destination read rule: for an
    # attempt the requester could see by another path, a destination they
    # cannot view gives no name.
    api = platform_api["service"].platform
    attempts = api.history.list_visible(Actor(platform_api["owner"].id, "user"))
    assert attempts
    assert api._delivery_destinations(Actor(platform_api["another"].id, "user"), attempts) == {}
    assert api._delivery(attempts[0])["destination_name"] is None


def test_unpaged_delivery_list_carries_the_same_fields(platform_api):
    headers = login(platform_api)
    destination = named_destination(platform_api, headers, "Operations webhook")
    create_route(platform_api, headers, destination["id"])

    post_event(platform_api, headers)
    response = call(platform_api, "GET", "/api/v2/deliveries", headers=headers)

    assert response.status == 200
    row = response.payload["deliveries"][0]
    assert row["destination_name"] == "Operations webhook"
    assert row["destination_type"] == "webhook"
    assert row["source_event_id"]
