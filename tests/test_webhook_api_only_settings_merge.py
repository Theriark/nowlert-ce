"""Round-11 PR-H (CR702-L1): an editor save keeps API-only webhook settings."""

from __future__ import annotations

import pytest

from outputs.settings import merge_api_only_webhook_settings
from test_platform_api import call, login, platform_api  # noqa: F401


RESTORED = {
    "message_style": "modern",
    "method": "PUT",
    "headers": {"X-Auth": "restored-value"},
    "body_template": {"text": "${title}"},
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
            "secret": {"url": "https://example.invalid/events"},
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
    return platform["service"].platform.destinations.get(
        platform["admin"].actor, destination_id
    ).settings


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
    # allow_private_network is administrator-only and is never carried over.
    assert "allow_private_network" not in merge_api_only_webhook_settings(
        "webhook", "webhook", {**stored, "allow_private_network": True}, requested
    )
