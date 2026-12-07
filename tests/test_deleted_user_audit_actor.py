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
