"""#746 Test Engineer F-2: deleting a user clears the actor of their audit
events (ON DELETE SET NULL). Their sign-in and sign-out still come back as
session events with no actor, which the WebUI names "Deleted user"
(auditActorLabel), not "System"; a denied sign-in has no actor from the start
and stays "Unauthenticated"."""

from __future__ import annotations

from test_platform_api import call, login, platform_api  # noqa: F401


def test_a_deleted_users_session_events_keep_their_action_without_an_actor(platform_api):  # noqa: F811
    admin = login(platform_api)
    owner = platform_api["owner"]
    headers = login(platform_api, "owner-user", "owner secure password")
    assert call(platform_api, "DELETE", "/api/v2/session", headers=headers).status == 204
    assert call(platform_api, "DELETE", f"/api/v2/users/{owner.id}", headers=admin).status in {200, 204}

    page = call(platform_api, "GET", "/api/v2/audit-events/page/1/size/50?category=account", headers=admin).payload
    sessions = [
        item for item in page["audit_events"]
        if item["action"] in {"session.login", "session.logout"} and item["outcome"] == "success"
        and not item.get("actor_user_id")
    ]
    assert {item["action"] for item in sessions} == {"session.login", "session.logout"}
    assert all(not item.get("actor_username") for item in sessions)


def _actor_events(platform, admin, action):
    page = call(platform, "GET", "/api/v2/audit-events/page/1/size/100", headers=admin).payload
    return [item for item in page["audit_events"] if item["action"] == action]


def test_a_deleted_users_change_still_names_them(platform_api):  # noqa: F811
    # #746: an event keeps its actor's ID and username, so after the user is
    # deleted it names them ("Deleted user (owner-user)"), not "System".
    from test_platform_api import create_destination

    admin = login(platform_api)
    owner = platform_api["owner"]
    headers = login(platform_api, "owner-user", "owner secure password", client="127.0.0.9")
    destination = create_destination(platform_api, headers)
    renamed = call(platform_api, "PATCH", f"/api/v2/destinations/{destination['id']}", {"name": "Renamed by owner"}, headers)
    assert renamed.status == 200, renamed.payload
    # A user who still owns a destination cannot be deleted: it goes first.
    assert call(platform_api, "DELETE", f"/api/v2/destinations/{destination['id']}", headers=headers).status in {200, 204}
    assert call(platform_api, "DELETE", f"/api/v2/users/{owner.id}", headers=admin).status in {200, 204}

    [update] = [item for item in _actor_events(platform_api, admin, "destination.update")
                if item["resource_id"] == destination["id"]]
    assert update["actor_user_id"] is None and update["actor_username"] is None
    assert update["details"]["actor_user_id"] == owner.id
    assert update["details"]["actor_username"] == "owner-user"


def test_the_kept_actor_cannot_be_set_by_a_caller_and_is_never_withheld(platform_api):  # noqa: F811
    from storage.audit_events import AUDIT_ACTOR_KEYS, AuditEventStore, _SENSITIVE_KEY

    store = AuditEventStore(platform_api["database"])
    event_id = store.write(
        platform_api["owner"].actor, "destination.update", "destination", "d-1", "success",
        {"actor_username": "someone-else", "actor_user_id": "x", "name": "Lab"},
    )
    with platform_api["database"].connect() as connection:
        details = connection.execute("SELECT details_json FROM audit_events WHERE id = ?", (event_id,)).fetchone()[0]
    import json

    stored = json.loads(details)
    assert stored["actor_username"] == "owner-user"
    assert stored["actor_user_id"] == platform_api["owner"].id
    assert stored["name"] == "Lab"
    assert not any(_SENSITIVE_KEY.search(key) for key in AUDIT_ACTOR_KEYS)
    # A system event (no actor) keeps none.
    system_id = store.write(None, "housekeeping.run", "platform_state", None, "success", {})
    with platform_api["database"].connect() as connection:
        system = json.loads(connection.execute("SELECT details_json FROM audit_events WHERE id = ?", (system_id,)).fetchone()[0])
    assert not set(system) & AUDIT_ACTOR_KEYS


def test_the_cap_keeps_the_actor_then_the_request_then_the_details(platform_api):  # noqa: F811
    # #746 review r2 note 1: 32 keys are kept; the actor and the request
    # context come first, so a long details object cannot push them out, and
    # a caller's details cannot overwrite them.
    import json

    from storage.audit_events import AuditEventStore

    store = AuditEventStore(platform_api["database"])
    supplied = {f"field_{index:02d}": index for index in range(40)}
    supplied["request_path"] = "/spoofed"
    with store.request_scope(method="PATCH", path="/api/v2/destinations/x", client="127.0.0.1", user_agent="Browser 1"):
        event_id = store.write(platform_api["owner"].actor, "destination.update", "destination", "d-1", "success", supplied)
    with platform_api["database"].connect() as connection:
        stored = json.loads(connection.execute("SELECT details_json FROM audit_events WHERE id = ?", (event_id,)).fetchone()[0])

    assert len(stored) == 32
    assert stored["actor_username"] == "owner-user"
    assert stored["request_path"] == "/api/v2/destinations/x"
    assert stored["request_user_agent"] == "Browser 1"
    # 2 actor keys and 4 request keys leave room for the first 26 fields.
    assert sorted(key for key in stored if key.startswith("field_")) == [f"field_{index:02d}" for index in range(26)]


def test_request_keys_are_reserved_even_outside_a_request(platform_api):  # noqa: F811
    # #746 review r3 note 2: a caller's details cannot set a request key even
    # when no request context is present (a background job).
    import json

    from storage.audit_events import AUDIT_REQUEST_KEYS, AuditEventStore

    store = AuditEventStore(platform_api["database"])
    event_id = store.write(None, "housekeeping.run", "platform_state", None, "success",
                           {key: "spoofed" for key in AUDIT_REQUEST_KEYS} | {"deliveries_deleted": 1})
    with platform_api["database"].connect() as connection:
        stored = json.loads(connection.execute("SELECT details_json FROM audit_events WHERE id = ?", (event_id,)).fetchone()[0])
    assert stored == {"deliveries_deleted": 1}
    assert AUDIT_REQUEST_KEYS == {"request_method", "request_path", "request_client", "request_user_agent"}
