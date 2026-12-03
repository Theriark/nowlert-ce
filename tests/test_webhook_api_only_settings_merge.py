"""Round-11 PR-H (CR702-L1): an editor save keeps API-only webhook settings."""

from __future__ import annotations

import json

import pytest

from outputs.settings import merge_api_only_webhook_settings
from test_platform_api import call, login, platform_api  # noqa: F401


RESTORED = {
    "message_style": "modern",
    "method": "PUT",
    "headers": {"X-Auth": "restored-value"},
    "body_template": {"text": "${title}"},
    "timeout_seconds": 25,
    "sign_hmac": True,
}


def _webhook(platform):
    headers = login(platform)
    created = call(
        platform,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Restored webhook",
            "output_type": "webhook",
            "settings": {"message_style": "modern"},
            "shared": True,
            # sign_hmac needs a signing key (throwaway test value).
            "secret": {
                "url": "https://example.invalid/events",
                "hmac_secret": "test-signing-key-not-real",
            },
        },
        headers,
    )
    assert created.status == 201
    destination_id = created.payload["destination"]["id"]
    path = f"/api/v2/destinations/{destination_id}"
    # The documented recovery path after a safe JSON import.
    assert call(platform, "PATCH", path, {"settings": RESTORED}, headers).status == 200
    return headers, path, destination_id


def _settings(platform, destination_id):
    with platform["database"].connect() as connection:
        row = connection.execute(
            "SELECT settings_json FROM destinations WHERE id = ?", (destination_id,)
        ).fetchone()
    return json.loads(str(row["settings_json"]))


def test_editor_style_save_keeps_restored_headers_and_body_template(platform_api):  # noqa: F811
    headers, path, destination_id = _webhook(platform_api)

    # What the WebUI editor sends: its own fields only.
    saved = call(
        platform_api,
        "PATCH",
        path,
        {"name": "Restored webhook", "settings": {"message_style": "classic"}, "enabled": True},
        headers,
    )

    assert saved.status == 200
    settings = _settings(platform_api, destination_id)
    assert settings["message_style"] == "classic"
    assert settings["headers"] == {"X-Auth": "restored-value"}
    assert settings["body_template"] == {"text": "${title}"}
    assert settings["method"] == "PUT"
    # CR703-N1: the timeout and signing choice survive an editor save too.
    assert settings["timeout_seconds"] == 25
    assert settings["sign_hmac"] is True
    # The owner's editor save keeps the custom transport turned on.
    assert settings["custom_transport"] is True


@pytest.mark.parametrize(
    "clear, removed",
    [
        ({"headers": None}, "headers"),
        ({"headers": {}}, "headers"),
        ({"body_template": None}, "body_template"),
        ({"body_template": ""}, "body_template"),
    ],
)
def test_explicit_null_or_empty_clears_the_setting(platform_api, clear, removed):  # noqa: F811
    headers, path, destination_id = _webhook(platform_api)

    saved = call(
        platform_api,
        "PATCH",
        path,
        {"settings": {"message_style": "modern", **clear}},
        headers,
    )

    assert saved.status == 200
    settings = _settings(platform_api, destination_id)
    assert removed not in settings or settings[removed] in ({}, None)
    kept = {"headers", "body_template"} - {removed}
    for key in kept:
        assert settings[key] == RESTORED[key]


def test_explicit_values_replace_the_stored_ones(platform_api):  # noqa: F811
    headers, path, destination_id = _webhook(platform_api)
    replaced = call(
        platform_api,
        "PATCH",
        path,
        {"settings": {"message_style": "modern", "headers": {"X-Other": "new"}}},
        headers,
    )
    assert replaced.status == 200
    settings = _settings(platform_api, destination_id)
    assert settings["headers"] == {"X-Other": "new"}
    assert settings["body_template"] == {"text": "${title}"}


def test_merge_leaves_other_types_and_type_changes_alone():
    stored = {"message_style": "modern", "headers": {"X-Auth": "v"}}
    requested = {"message_style": "classic"}
    assert merge_api_only_webhook_settings("webhook", "slack", stored, requested) is requested
    assert merge_api_only_webhook_settings("slack", "slack", stored, requested) is requested
    assert merge_api_only_webhook_settings("webhook", "webhook", stored, requested) == {
        "message_style": "classic",
        "headers": {"X-Auth": "v"},
    }
    # allow_private_network is kept like the other API-only settings
    # (round-11 PR-I); who may turn it on is checked by the store.
    assert merge_api_only_webhook_settings(
        "webhook", "webhook", {**stored, "allow_private_network": True}, requested
    )["allow_private_network"] is True


# Round-11 PR-I (CR703-N2): allow_private_network survives editor saves; only
# an administrator may turn it on.

def _private_webhook(platform, *, owner_user_id=None):
    """A webhook with allow_private_network stored as an administrator set it.

    An administrator creates their own through the API. For another owner the
    stored value is written directly, as an import or an administrator's
    earlier change would leave it (the API refuses that owner turning it on).
    """

    admin_headers = login(platform)
    settings = {"message_style": "modern", "method": "POST", "allow_private_network": True}
    if owner_user_id is None:
        created = call(
            platform,
            "POST",
            "/api/v2/destinations",
            {
                "name": "Private network webhook",
                "output_type": "webhook",
                "settings": settings,
                "shared": False,
                "secret": {"url": "https://example.invalid/events"},
            },
            admin_headers,
        )
        assert created.status == 201, created.payload
        destination_id = created.payload["destination"]["id"]
    else:
        created = call(
            platform,
            "POST",
            "/api/v2/destinations",
            {
                "name": "Owner private network webhook",
                "output_type": "webhook",
                "settings": {"message_style": "modern", "method": "POST"},
                "shared": False,
                "secret": {"url": "https://example.invalid/events"},
            },
            _owner_headers(platform),
        )
        assert created.status == 201, created.payload
        destination_id = created.payload["destination"]["id"]
        stored = {**_settings(platform, destination_id), "allow_private_network": True}
        with platform["database"].transaction() as connection:
            connection.execute(
                "UPDATE destinations SET settings_json = ? WHERE id = ?",
                (json.dumps(stored), destination_id),
            )
    assert _settings(platform, destination_id)["allow_private_network"] is True
    return admin_headers, f"/api/v2/destinations/{destination_id}", destination_id


def _owner_headers(platform):
    return login(platform, "owner-user", "owner secure password", client="127.0.0.11")


def test_admin_editor_save_keeps_allow_private_network(platform_api):  # noqa: F811
    headers, path, destination_id = _private_webhook(platform_api)

    saved = call(
        platform_api,
        "PATCH",
        path,
        {"name": "Renamed private webhook", "settings": {"message_style": "classic"}},
        headers,
    )

    assert saved.status == 200
    settings = _settings(platform_api, destination_id)
    assert settings["allow_private_network"] is True
    assert settings["message_style"] == "classic"


def test_non_admin_owner_save_succeeds_and_keeps_allow_private_network(platform_api):  # noqa: F811
    _admin, path, destination_id = _private_webhook(
        platform_api, owner_user_id=platform_api["owner"].id
    )
    owner = _owner_headers(platform_api)

    renamed = call(platform_api, "PATCH", path, {"name": "Owner renamed"}, owner)
    editor = call(
        platform_api,
        "PATCH",
        path,
        {"name": "Owner renamed", "settings": {"message_style": "classic"}},
        owner,
    )

    assert renamed.status == 200, renamed.payload
    assert editor.status == 200, editor.payload
    assert _settings(platform_api, destination_id)["allow_private_network"] is True


def test_explicit_false_clears_allow_private_network(platform_api):  # noqa: F811
    headers, path, destination_id = _private_webhook(platform_api)

    cleared = call(
        platform_api,
        "PATCH",
        path,
        {"settings": {"message_style": "modern", "allow_private_network": False}},
        headers,
    )

    assert cleared.status == 200
    assert _settings(platform_api, destination_id)["allow_private_network"] is False


def test_only_an_administrator_can_turn_allow_private_network_on(platform_api):  # noqa: F811
    owner = _owner_headers(platform_api)
    created = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Owner public webhook",
            "output_type": "webhook",
            "settings": {"message_style": "modern"},
            "shared": False,
            "secret": {"url": "https://example.invalid/events"},
        },
        owner,
    )
    assert created.status == 201
    destination_id = created.payload["destination"]["id"]
    path = f"/api/v2/destinations/{destination_id}"

    refused = call(
        platform_api,
        "PATCH",
        path,
        {"settings": {"message_style": "modern", "method": "POST", "allow_private_network": True}},
        owner,
    )
    refused_create = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Owner private webhook",
            "output_type": "webhook",
            "settings": {"message_style": "modern", "method": "POST", "allow_private_network": True},
            "shared": False,
            "secret": {"url": "https://example.invalid/events"},
        },
        owner,
    )

    assert refused.status == 403
    assert refused_create.status == 403
    assert not _settings(platform_api, destination_id).get("allow_private_network")
    # An owner may still turn a stored value off (not an escalation).
    _admin, owned_path, owned_id = _private_webhook(
        platform_api, owner_user_id=platform_api["owner"].id
    )
    off = call(
        platform_api,
        "PATCH",
        owned_path,
        {"settings": {"message_style": "modern", "allow_private_network": False}},
        owner,
    )
    assert off.status == 200
    assert _settings(platform_api, owned_id)["allow_private_network"] is False


# PR #706 review F1-F3: an administrator's approval covers one delivery
# target; a refused request writes nothing; flags set through the old bug
# are cleared by migration 19.

def test_non_admin_new_webhook_url_withdraws_the_private_network_approval(platform_api):  # noqa: F811
    _admin, path, destination_id = _private_webhook(
        platform_api, owner_user_id=platform_api["owner"].id
    )
    owner = _owner_headers(platform_api)

    moved = call(
        platform_api,
        "PATCH",
        path,
        {
            "settings": {"message_style": "modern", "allow_private_network": True},
            "secret": {"url": "https://169.254.169.254/latest"},
        },
        owner,
    )

    assert moved.status == 200, moved.payload
    assert _settings(platform_api, destination_id)["allow_private_network"] is False


def test_admin_new_webhook_url_keeps_the_approval(platform_api):  # noqa: F811
    headers, path, destination_id = _private_webhook(platform_api)
    moved = call(
        platform_api,
        "PATCH",
        path,
        {"settings": {"message_style": "modern"}, "secret": {"url": "https://internal.example/hook"}},
        headers,
    )
    assert moved.status == 200
    assert _settings(platform_api, destination_id)["allow_private_network"] is True


def _owner_private_email(platform):
    owner = _owner_headers(platform)
    created = call(
        platform,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Owner private email",
            "output_type": "email",
            "settings": {
                "server": "smtp.internal.example",
                "port": 587,
                "security": "starttls",
                "from_address": "alerts@example.com",
                "to": ["ops@example.com"],
            },
            "shared": False,
            "secret": {"password": "not-used"},
        },
        owner,
    )
    assert created.status == 201, created.payload
    destination_id = created.payload["destination"]["id"]
    stored = {**_settings(platform, destination_id), "allow_private_network": True}
    with platform["database"].transaction() as connection:
        connection.execute(
            "UPDATE destinations SET settings_json = ? WHERE id = ?",
            (json.dumps(stored), destination_id),
        )
    return owner, f"/api/v2/destinations/{destination_id}", destination_id, stored


@pytest.mark.parametrize("change", [{"server": "10.0.0.5"}, {"port": 2525}])
def test_non_admin_new_smtp_target_withdraws_the_approval(platform_api, change):  # noqa: F811
    owner, path, destination_id, stored = _owner_private_email(platform_api)
    settings = {**stored, **change}

    moved = call(platform_api, "PATCH", path, {"settings": settings}, owner)

    assert moved.status == 200, moved.payload
    assert _settings(platform_api, destination_id)["allow_private_network"] is False


def test_non_admin_unchanged_smtp_target_keeps_the_approval(platform_api):  # noqa: F811
    owner, path, destination_id, stored = _owner_private_email(platform_api)
    saved = call(
        platform_api,
        "PATCH",
        path,
        {"name": "Owner email renamed", "settings": {**stored, "to": ["oncall@example.com"]}},
        owner,
    )
    assert saved.status == 200, saved.payload
    assert _settings(platform_api, destination_id)["allow_private_network"] is True


def test_set_secret_by_non_admin_withdraws_the_approval(platform_api):  # noqa: F811
    _admin, _path, destination_id = _private_webhook(
        platform_api, owner_user_id=platform_api["owner"].id
    )
    platform = platform_api["service"].platform
    owner = platform_api["owner"]
    secret = platform.secrets.create(
        owner.actor, owner.id, "new url", "webhook-credentials", "https://10.0.0.9/hook"
    )

    platform.destinations.set_secret(owner.actor, destination_id, secret.id)

    assert _settings(platform_api, destination_id)["allow_private_network"] is False


def test_refused_patch_leaves_the_secret_unchanged(platform_api):  # noqa: F811
    owner = _owner_headers(platform_api)
    created = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Owner public webhook",
            "output_type": "webhook",
            "settings": {"message_style": "modern"},
            "shared": False,
            "secret": {"url": "https://example.invalid/original"},
        },
        owner,
    )
    assert created.status == 201
    destination_id = created.payload["destination"]["id"]
    with platform_api["database"].connect() as connection:
        before = connection.execute(
            "SELECT d.secret_id, s.updated_at, s.value_sha256 FROM destinations d "
            "JOIN secret_records s ON s.id = d.secret_id WHERE d.id = ?",
            (destination_id,),
        ).fetchone()

    refused = call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {
            "settings": {"message_style": "modern", "method": "POST", "allow_private_network": True},
            "secret": {"url": "https://169.254.169.254/latest"},
        },
        owner,
    )

    assert refused.status == 403
    with platform_api["database"].connect() as connection:
        after = connection.execute(
            "SELECT d.secret_id, s.updated_at, s.value_sha256 FROM destinations d "
            "JOIN secret_records s ON s.id = d.secret_id WHERE d.id = ?",
            (destination_id,),
        ).fetchone()
    assert tuple(after) == tuple(before)
