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
    """Approve as a client should: read the target, then send it back."""

    headers = headers or login(platform)
    body = {"allow_private_network": allowed}
    if allowed is True:
        seen = call(
            platform, "GET", f"/api/v2/destinations/{destination_id}/private-network",
            headers=headers,
        )
        if seen.status == 200:
            body["expected_target"] = seen.payload["target"]
    return call(
        platform,
        "PUT",
        f"/api/v2/destinations/{destination_id}/private-network",
        body,
        headers,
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
        "target": "example.invalid:443",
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


# Round-11 PR-L (PR #708 review L1, L2).

def _secret_digest(platform, destination_id):
    with platform["database"].connect() as connection:
        row = connection.execute(
            "SELECT s.value_sha256 FROM destinations d JOIN secret_records s "
            "ON s.id = d.secret_id WHERE d.id = ?",
            (destination_id,),
        ).fetchone()
    return row["value_sha256"]


def test_get_shows_only_host_and_port_of_the_target(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {"secret": {"url": "https://hooks.internal.example:8443/path/x?token=abc123"}},
        _owner(platform_api),
    )
    email_id = _owner_destination(platform_api, "email")

    webhook = call(
        platform_api, "GET", f"/api/v2/destinations/{destination_id}/private-network",
        headers=login(platform_api),
    )
    email = call(
        platform_api, "GET", f"/api/v2/destinations/{email_id}/private-network",
        headers=login(platform_api),
    )

    assert webhook.payload["target"] == "hooks.internal.example:8443"
    encoded = json.dumps(webhook.payload)
    assert "/path" not in encoded and "token" not in encoded and "abc123" not in encoded
    assert email.payload["target"] == "smtp.internal.example:587"


def test_approval_records_the_target_and_accepts_the_expected_one(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    approved = call(
        platform_api,
        "PUT",
        f"/api/v2/destinations/{destination_id}/private-network",
        {"allow_private_network": True, "expected_target": "EXAMPLE.invalid:443"},
        login(platform_api),
    )

    assert approved.status == 200, approved.payload
    [(_actor, details)] = _audit(platform_api, destination_id, "destination.approve_private_network")
    assert details["target"] == "example.invalid:443"


def test_approval_refuses_a_target_changed_since_it_was_read(platform_api):  # noqa: F811
    # The race: the administrator reads the target, the owner moves it, then
    # the administrator approves what they saw.
    destination_id = _owner_destination(platform_api)
    admin = login(platform_api)
    seen = call(
        platform_api, "GET", f"/api/v2/destinations/{destination_id}/private-network", headers=admin
    ).payload["target"]
    moved = call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {"secret": {"url": "https://169.254.169.254/latest"}},
        _owner(platform_api),
    )
    assert moved.status == 200

    refused = call(
        platform_api,
        "PUT",
        f"/api/v2/destinations/{destination_id}/private-network",
        {"allow_private_network": True, "expected_target": seen},
        admin,
    )

    assert refused.status == 409
    assert "delivery target changed" in refused.payload["error"]
    assert not _settings(platform_api, destination_id).get("allow_private_network")
    assert _audit(platform_api, destination_id, "destination.approve_private_network") == []


def test_failed_update_leaves_the_approval_and_secret_unchanged(platform_api, monkeypatch):  # noqa: F811
    # L2: the withdrawal is part of the update; a failure writes nothing.
    from storage.validation import ConflictError

    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200
    digest = _secret_digest(platform_api, destination_id)

    def fail(*_args, **_kwargs):
        raise ConflictError("A destination named Taken already exists.")

    monkeypatch.setattr(platform_api["service"].platform, "_update_destination_record", fail)
    failed = call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {"name": "Taken", "secret": {"url": "https://10.0.0.7/hook"}},
        _owner(platform_api),
    )

    assert failed.status == 409
    assert _settings(platform_api, destination_id)["allow_private_network"] is True
    assert _secret_digest(platform_api, destination_id) == digest
    assert _audit(platform_api, destination_id, "destination.withdraw_private_network") == []


# Round-11 PR-M (PR #709 review L1-L3).

def _put(platform, destination_id, body, headers=None):
    return call(
        platform,
        "PUT",
        f"/api/v2/destinations/{destination_id}/private-network",
        body,
        headers or login(platform),
    )


def test_approving_requires_expected_target_but_withdrawing_does_not(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)

    missing = _put(platform_api, destination_id, {"allow_private_network": True})
    blank = _put(platform_api, destination_id, {"allow_private_network": True, "expected_target": " "})
    withdraw = _put(platform_api, destination_id, {"allow_private_network": False})

    assert missing.status == 400
    assert "expected_target is required" in missing.payload["error"]
    assert blank.status == 400
    assert withdraw.status == 200
    assert not _settings(platform_api, destination_id).get("allow_private_network")
    assert _audit(platform_api, destination_id, "destination.approve_private_network") == []


def test_a_destination_without_a_readable_target_cannot_be_approved(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    with platform_api["database"].transaction() as connection:
        connection.execute("UPDATE destinations SET secret_id = NULL WHERE id = ?", (destination_id,))

    state = call(
        platform_api, "GET", f"/api/v2/destinations/{destination_id}/private-network",
        headers=login(platform_api),
    )
    refused = _put(
        platform_api, destination_id, {"allow_private_network": True, "expected_target": ""}
    )

    assert state.payload["target"] == ""
    assert refused.status == 400
    assert "cannot be read" in refused.payload["error"]
    assert not _settings(platform_api, destination_id).get("allow_private_network")


def test_target_moved_after_it_was_read_is_refused_inside_the_transaction(  # noqa: F811
    platform_api, monkeypatch
):
    # L2: the owner's change lands after the endpoint read and compared the
    # target but before the approval is written.
    destination_id = _owner_destination(platform_api)
    platform = platform_api["service"].platform
    original = type(platform)._private_network_target

    def read_then_owner_moves_it(self, row):
        target = original(self, row)
        owner = platform_api["owner"]
        platform.secrets.rotate(owner.actor, str(row["secret_id"]), json.dumps({"url": "https://10.0.0.8/hook"}))
        return target

    monkeypatch.setattr(type(platform), "_private_network_target", read_then_owner_moves_it)
    refused = _put(
        platform_api,
        destination_id,
        {"allow_private_network": True, "expected_target": "example.invalid:443"},
    )

    assert refused.status == 409
    assert "delivery target changed" in refused.payload["error"]
    assert not _settings(platform_api, destination_id).get("allow_private_network")
    assert _audit(platform_api, destination_id, "destination.approve_private_network") == []


def test_store_refuses_a_stale_target_state(platform_api):  # noqa: F811
    from storage.validation import ConflictError

    destination_id = _owner_destination(platform_api)
    store = platform_api["service"].platform.destinations
    state = store.private_network_target_state(destination_id)
    call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {"secret": {"url": "https://10.0.0.9/hook"}},
        _owner(platform_api),
    )

    # The guard compares the secret digest and settings, not only the time
    # stamp, so a change within the same second is caught too.
    with pytest.raises(ConflictError):
        store.set_private_network_approval(
            platform_api["admin"].actor, destination_id, True, expected_state=state
        )
    assert not _settings(platform_api, destination_id).get("allow_private_network")


@pytest.mark.parametrize(
    "url, expected",
    [
        ("https://legacy-user:legacy-pass@legacy.example:9443/x?token=t", "legacy.example:9443"),
        ("https://[::1]:8443/hook", "[::1]:8443"),
        ("https://[fd00::5]/hook", "[fd00::5]:443"),
        ("http://plain.example/hook", "plain.example:80"),
        ("https://bad-port.example:99999/hook", ""),
        ("not a url", ""),
    ],
)
def test_private_network_target_of_legacy_and_odd_urls(platform_api, url, expected):  # noqa: F811
    # L3: secrets stored by older releases, written directly.
    destination_id = _owner_destination(platform_api)
    platform = platform_api["service"].platform
    owner = platform_api["owner"]
    with platform_api["database"].connect() as connection:
        secret_id = connection.execute(
            "SELECT secret_id FROM destinations WHERE id = ?", (destination_id,)
        ).fetchone()[0]
    platform.secrets.rotate(owner.actor, secret_id, json.dumps({"url": url}))

    target = platform._private_network_target(platform.destination_access.destination_row(destination_id))

    assert target == expected
    assert "legacy-user" not in target and "legacy-pass" not in target and "token" not in target


# Round-11 PR-N (final sweep F-1): an owner's editor save of an approved
# email destination keeps the approval unless the target moves.

def _editor_email_settings(**changes):
    # What the WebUI email editor sends: its own fields, no
    # allow_private_network (owners have no control for it).
    settings = {
        "server": "smtp.internal.example",
        "port": 587,
        "security": "starttls",
        "username": "",
        "from_address": "alerts@example.com",
        "to": ["ops@example.com"],
        "cc": [],
        "reply_to": "",
    }
    settings.update(changes)
    return settings


def test_owner_email_rename_keeps_the_approval(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api, "email")
    assert _approve(platform_api, destination_id).status == 200

    saved = call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {"name": "Owner email renamed", "settings": _editor_email_settings()},
        _owner(platform_api),
    )

    assert saved.status == 200, saved.payload
    assert saved.payload["private_network_approval_withdrawn"] is False
    assert "notice" not in saved.payload
    assert _settings(platform_api, destination_id)["allow_private_network"] is True
    assert _audit(platform_api, destination_id, "destination.withdraw_private_network") == []


@pytest.mark.parametrize(
    "change",
    [{"port": 2525}, {"server": "10.0.0.5"}, {"security": "tls", "port": 465}],
)
def test_owner_email_editor_target_change_withdraws_with_notice(platform_api, change):  # noqa: F811
    destination_id = _owner_destination(platform_api, "email")
    assert _approve(platform_api, destination_id).status == 200

    saved = call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {"settings": _editor_email_settings(**change)},
        _owner(platform_api),
    )

    assert saved.status == 200, saved.payload
    assert saved.payload["private_network_approval_withdrawn"] is True
    assert saved.payload["notice"] == NOTICE
    assert _settings(platform_api, destination_id)["allow_private_network"] is False
    [(actor_id, details)] = _audit(platform_api, destination_id, "destination.withdraw_private_network")
    assert actor_id == platform_api["owner"].id and details["reason"] == "target_changed"


def test_admin_email_editor_save_keeps_its_own_approval(platform_api):  # noqa: F811
    admin = login(platform_api)
    created = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Admin email",
            "output_type": "email",
            "settings": {**_editor_email_settings(), "allow_private_network": True},
            "shared": False,
            "secret": {"password": "not-used"},
        },
        admin,
    )
    assert created.status == 201, created.payload
    destination_id = created.payload["destination"]["id"]

    saved = call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {"name": "Admin email renamed", "settings": _editor_email_settings(port=2525)},
        admin,
    )

    # An administrator may move an approved target; the approval stays.
    assert saved.status == 200
    assert saved.payload["private_network_approval_withdrawn"] is False
    assert _settings(platform_api, destination_id)["allow_private_network"] is True
