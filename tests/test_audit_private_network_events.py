"""AUD-PN-1 (Ruben's decision, item 216): administrators see private-network
approvals and withdrawals on other users' private destinations in the Audit
log, with who, when, approved or withdrawn, the destination name and the
owner; never the URL, the target or a secret. Non-administrators see only
what they saw before."""

from __future__ import annotations

import json

from test_platform_api import call, login, platform_api  # noqa: F401
from test_private_network_approval import _approve, _owner, _owner_destination, _settings

ACTIONS = ("destination.approve_private_network", "destination.withdraw_private_network")


def _events(platform, headers):
    response = call(platform, "GET", "/api/v2/audit-events", headers=headers)
    assert response.status == 200, response.payload
    return response, [item for item in response.payload["audit_events"] if item["action"] in ACTIONS]


def test_an_administrator_sees_approvals_and_withdrawals_on_another_owners_private_destination(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200
    assert _approve(platform_api, destination_id, allowed=False).status == 200

    response, events = _events(platform_api, login(platform_api))

    assert [item["action"] for item in events] == list(reversed(ACTIONS))
    for item in events:
        assert item["resource_id"] == destination_id
        assert item["actor_username"] == "administrator"
        assert isinstance(item["created_at"], int)
        assert item["details"]["destination"] == "Owner webhook"
        assert item["details"]["owner"] == "owner-user"
        assert "owner_user_id" not in item["details"], "no owner ID (#739 review L1)"
        assert "target" not in item["details"]
    # Never the URL, its host or a secret, anywhere in the answer.
    text = json.dumps(response.payload)
    assert "example.invalid" not in text and "https://" not in text
    # The page endpoint (the Audit log) shows them as well.
    page = call(platform_api, "GET", "/api/v2/audit-events/page/1", headers=login(platform_api))
    assert sum(1 for item in page.payload["audit_events"] if item["action"] in ACTIONS) == 2
    assert "example.invalid" not in json.dumps(page.payload)


def test_a_withdrawal_caused_by_the_owner_moving_the_target_is_shown_to_administrators(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200
    stored = _settings(platform_api, destination_id)
    moved = call(
        platform_api, "PATCH", f"/api/v2/destinations/{destination_id}",
        {"settings": stored, "secret": {"url": "https://moved.example.invalid/hook"}}, _owner(platform_api),
    )
    assert moved.status == 200 and moved.payload["private_network_approval_withdrawn"] is True

    response, events = _events(platform_api, login(platform_api))

    withdrawal = next(item for item in events if item["action"] == "destination.withdraw_private_network")
    assert withdrawal["actor_username"] == "owner-user"
    assert withdrawal["details"]["reason"] == "The owner changed the delivery target, so the approval was withdrawn."
    assert withdrawal["details"]["destination"] == "Owner webhook"
    assert "example.invalid" not in json.dumps(response.payload)


def test_a_user_does_not_see_another_owners_private_network_events(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200

    another = login(platform_api, "another-user", "another secure password", client="127.0.0.13")
    _response, events = _events(platform_api, another)

    assert events == []


def test_an_administrators_own_destination_keeps_its_target_in_the_event(platform_api):  # noqa: F811
    # Only on another user's private destination is the target left out.
    admin = login(platform_api)
    created = call(platform_api, "POST", "/api/v2/destinations", {
        "name": "Admin webhook", "output_type": "webhook", "shared": False,
        "settings": {"message_style": "modern", "method": "POST"},
        "secret": {"url": "https://example.invalid/admin"},
    }, admin)
    assert created.status == 201, created.payload
    destination_id = created.payload["destination"]["id"]
    assert _approve(platform_api, destination_id, headers=admin).status == 200

    _response, events = _events(platform_api, admin)

    [event] = [item for item in events if item["resource_id"] == destination_id]
    assert event["details"]["target"] == "example.invalid:443"
    assert event["details"]["destination"] == "Admin webhook"
    assert event["details"]["owner"] == "administrator"


def test_searching_never_reveals_another_owners_private_target(platform_api):  # noqa: F811
    # #739 review F1: search matched the stored details, so repeated searches
    # for a host or a port could rebuild a private target that the event
    # never shows. The target of these events is never searched.
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200
    admin = login(platform_api)

    def found(term):
        response = call(platform_api, "GET", f"/api/v2/audit-events/page/1?search={term}", headers=admin)
        assert response.status == 200, response.payload
        return [item for item in response.payload["audit_events"] if item["action"] in ACTIONS]

    for term in ("example.invalid", "invalid:443", ":443", "example"):
        assert found(term) == [], term
    # The event itself is still found by what it shows.
    assert len(found("approve_private_network")) == 1


def test_an_automatic_withdrawal_keeps_its_owner_and_name_after_the_destination_is_deleted(platform_api):  # noqa: F811
    # Test Engineer after #739: the withdrawal recorded when the owner moves
    # the target stored no owner, so once the destination was deleted the
    # administrator's details named neither it nor its owner. It stores both
    # now, as an approval does.
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200
    owner = _owner(platform_api)
    moved = call(
        platform_api, "PATCH", f"/api/v2/destinations/{destination_id}",
        {"settings": _settings(platform_api, destination_id), "secret": {"url": "https://moved.example.invalid/hook"}},
        owner,
    )
    assert moved.status == 200 and moved.payload["private_network_approval_withdrawn"] is True
    with platform_api["database"].connect() as connection:
        rows = connection.execute(
            "SELECT action, details_json FROM audit_events WHERE resource_id = ? AND action IN (?, ?) ORDER BY id",
            (destination_id, *ACTIONS),
        ).fetchall()
    stored = {row["action"]: json.loads(row["details_json"]) for row in rows}
    withdrawal = stored["destination.withdraw_private_network"]
    owner_id = stored["destination.approve_private_network"]["owner_user_id"]
    assert withdrawal["reason"] == "target_changed"
    assert withdrawal["owner_user_id"] == owner_id
    assert withdrawal["destination_name"] == "Owner webhook"
    assert stored["destination.approve_private_network"]["destination_name"] == "Owner webhook"

    assert call(platform_api, "DELETE", f"/api/v2/destinations/{destination_id}", headers=owner).status in (200, 204)
    response, events = _events(platform_api, login(platform_api))

    assert len(events) == 2
    for item in events:
        assert item["details"]["destination"] == "Owner webhook"
        assert item["details"]["owner"] == "owner-user"
        assert "owner_user_id" not in item["details"] and "destination_name" not in item["details"]
        assert "target" not in item["details"]
    assert "example.invalid" not in json.dumps(response.payload)
