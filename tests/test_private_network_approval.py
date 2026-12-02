"""Round-11 PR-K: administrator approval of private-network delivery on any
destination, and a visible, audited withdrawal when an owner moves the
delivery target (TE-M1, TE-L1, CR706-N2)."""

from __future__ import annotations

import json

import pytest

from test_platform_api import call, login, platform_api  # noqa: F401


NOTICE = (
    "Private-network delivery was turned off because the delivery target "
    "changed; an administrator must approve it again."
)


def _owner(platform):
    return login(platform, "owner-user", "owner secure password", client="127.0.0.12")


def _settings(platform, destination_id):
    with platform["database"].connect() as connection:
        row = connection.execute(
            "SELECT settings_json FROM destinations WHERE id = ?", (destination_id,)
        ).fetchone()
    return json.loads(str(row["settings_json"]))


def _audit(platform, destination_id, action):
    with platform["database"].connect() as connection:
        rows = connection.execute(
            "SELECT actor_user_id, details_json FROM audit_events "
            "WHERE action = ? AND resource_id = ? ORDER BY id",
            (action, destination_id),
        ).fetchall()
    return [(row["actor_user_id"], json.loads(row["details_json"])) for row in rows]


def _owner_destination(platform, output_type="webhook"):
    payload = {
        "name": f"Owner {output_type}",
        "output_type": output_type,
        "shared": False,
    }
    if output_type == "webhook":
        payload["settings"] = {"message_style": "modern", "method": "POST"}
        payload["secret"] = {"url": "https://example.invalid/original"}
    elif output_type == "email":
        payload["settings"] = {
            "server": "smtp.internal.example",
            "port": 587,
            "security": "starttls",
            "from_address": "alerts@example.com",
            "to": ["ops@example.com"],
        }
        payload["secret"] = {"password": "not-used"}
    else:
        payload["settings"] = {}
        payload["secret"] = {"url": "https://hooks.slack.com/services/T0/B0/x"}
    created = call(platform, "POST", "/api/v2/destinations", payload, _owner(platform))
    assert created.status == 201, created.payload
    return created.payload["destination"]["id"]


def _approve(platform, destination_id, allowed=True, headers=None):
    return call(
        platform,
        "PUT",
        f"/api/v2/destinations/{destination_id}/private-network",
        {"allow_private_network": allowed},
        headers or login(platform),
    )


def test_admin_approves_private_network_on_another_owners_private_destination(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    before = _settings(platform_api, destination_id)

    approved = _approve(platform_api, destination_id)

    assert approved.status == 200, approved.payload
    assert approved.payload == {
        "destination_id": destination_id,
        "allow_private_network": True,
        "changed": True,
    }
    after = _settings(platform_api, destination_id)
    assert after["allow_private_network"] is True
    assert {k: v for k, v in after.items() if k != "allow_private_network"} == {
        k: v for k, v in before.items() if k != "allow_private_network"
    }
    state = call(
        platform_api,
        "GET",
        f"/api/v2/destinations/{destination_id}/private-network",
        headers=login(platform_api),
    )
    assert state.status == 200 and state.payload["allow_private_network"] is True
    [(actor_id, details)] = _audit(platform_api, destination_id, "destination.approve_private_network")
    assert actor_id == platform_api["admin"].id
    assert details["changed"] is True and details["owner_user_id"] == platform_api["owner"].id


def test_admin_withdraws_and_approval_changes_nothing_else(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200

    withdrawn = _approve(platform_api, destination_id, allowed=False)
    other_field = call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {"name": "Renamed by admin"},
        login(platform_api),
    )

    assert withdrawn.status == 200 and withdrawn.payload["changed"] is True
    assert _settings(platform_api, destination_id)["allow_private_network"] is False
    assert _audit(platform_api, destination_id, "destination.withdraw_private_network")
    # The approval action does not open the rest of the destination.
    assert other_field.status in {403, 404}


def test_private_network_approval_is_admin_only_and_typed(platform_api):  # noqa: F811
    webhook = _owner_destination(platform_api)
    slack = _owner_destination(platform_api, "slack")

    by_owner = _approve(platform_api, webhook, headers=_owner(platform_api))
    wrong_type = _approve(platform_api, slack)
    not_bool = _approve(platform_api, webhook, allowed="true")
    missing = call(
        platform_api, "PUT", f"/api/v2/destinations/{webhook}/private-network", {}, login(platform_api)
    )
    wrong_method = call(
        platform_api, "POST", f"/api/v2/destinations/{webhook}/private-network",
        {"allow_private_network": True}, login(platform_api),
    )

    assert by_owner.status == 403
    assert wrong_type.status == 400
    assert "generic webhook and email" in wrong_type.payload["error"]
    assert not_bool.status == 400
    assert missing.status == 400
    assert wrong_method.status == 405
    assert not _settings(platform_api, webhook).get("allow_private_network")


@pytest.mark.parametrize(
    "output_type, change",
    [
        ("webhook", {"secret": {"url": "https://169.254.169.254/latest"}}),
        ("email", {"settings_change": {"server": "10.0.0.5"}}),
        ("email", {"settings_change": {"port": 2525}}),
    ],
)
def test_owner_moving_an_approved_target_withdraws_it_end_to_end(  # noqa: F811
    platform_api, output_type, change
):
    # TE-L1 + CR706-N2: approved through the API, then the owner changes the
    # target; the response says so and the withdrawal is audited.
    destination_id = _owner_destination(platform_api, output_type)
    assert _approve(platform_api, destination_id).status == 200
    stored = _settings(platform_api, destination_id)
    body = {"settings": {**stored, **change.get("settings_change", {})}}
    if "secret" in change:
        body["secret"] = change["secret"]

    moved = call(
        platform_api, "PATCH", f"/api/v2/destinations/{destination_id}", body, _owner(platform_api)
    )

    assert moved.status == 200, moved.payload
    assert moved.payload["private_network_approval_withdrawn"] is True
    assert moved.payload["notice"] == NOTICE
    assert _settings(platform_api, destination_id)["allow_private_network"] is False
    [(actor_id, details)] = _audit(platform_api, destination_id, "destination.withdraw_private_network")
    assert actor_id == platform_api["owner"].id
    assert details["reason"] == "target_changed" and details["changed"] is True


def test_owner_save_without_target_change_keeps_approval_and_says_so(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200

    saved = call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {"name": "Owner renamed", "settings": {"message_style": "classic"}},
        _owner(platform_api),
    )

    assert saved.status == 200
    assert saved.payload["private_network_approval_withdrawn"] is False
    assert "notice" not in saved.payload
    assert _settings(platform_api, destination_id)["allow_private_network"] is True
    assert _audit(platform_api, destination_id, "destination.withdraw_private_network") == []


def test_withdrawal_notice_is_catalogued():
    from pathlib import Path

    root = Path(__file__).resolve().parents[1] / "src" / "webui" / "i18n"
    source = json.loads((root / "source.json").read_text(encoding="utf-8"))
    assert NOTICE in source
    for path in root.glob("*.json"):
        if path.name != "source.json":
            assert NOTICE in json.loads(path.read_text(encoding="utf-8")), path.name
