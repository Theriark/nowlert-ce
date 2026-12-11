"""A generic webhook's owner can store custom transport settings without
turning them on ("custom_transport": false): the webhook then shows Review
needed, exactly as one kept from an earlier release. That makes the review
state reachable for any owner, without importing old data."""

from __future__ import annotations

import pytest

from test_webhook_custom_transport import (  # noqa: F401
    LEGACY,
    SIGNING_KEY,
    URL,
    _create,
    _patch,
    _view,
    platform,
)

KEPT_OFF = {**LEGACY, "custom_transport": False}


def test_a_new_webhook_can_keep_its_custom_settings_off_with_signing_and_no_key(platform):  # noqa: F811
    destination_id = _create(platform, KEPT_OFF, {"url": URL})
    view = _view(platform, destination_id)
    assert view["webhook_transport"] == {"state": "pending_review", "warnings": ["hmac_secret_missing"]}
    assert view["signing_key_stored"] is False
    for key in ("method", "headers", "body_template", "timeout_seconds", "sign_hmac"):
        assert view["settings"][key] == LEGACY[key]


def test_the_owner_turns_them_on_later_with_a_signing_key(platform):  # noqa: F811
    destination_id = _create(platform, KEPT_OFF, {"url": URL})
    # Turning them on without a key is refused: signing never goes unsigned.
    with pytest.raises(ValueError):
        _patch(platform, destination_id, {"settings": {"custom_transport": True}})
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "pending_review"

    accepted = _patch(
        platform, destination_id,
        {"settings": {"custom_transport": True}, "secret": {"hmac_secret": SIGNING_KEY}},
    )
    assert accepted.status == 200, accepted.payload
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "custom"


def test_the_owner_can_switch_active_settings_back_off(platform):  # noqa: F811
    destination_id = _create(platform, LEGACY, {"url": URL, "hmac_secret": SIGNING_KEY})
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "custom"

    response = _patch(platform, destination_id, {"settings": {**LEGACY, "custom_transport": False}})
    assert response.status == 200, response.payload
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "pending_review"


def test_without_the_marker_a_new_webhook_still_uses_its_settings(platform):  # noqa: F811
    destination_id = _create(platform, LEGACY, {"url": URL, "hmac_secret": SIGNING_KEY})
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "custom"


def test_a_standard_webhook_saved_with_settings_kept_off_needs_review(platform):  # noqa: F811
    destination_id = _create(platform, {"message_style": "modern"}, {"url": URL})
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "standard"
    response = _patch(platform, destination_id, {"settings": {**LEGACY, "custom_transport": False}})
    assert response.status == 200, response.payload
    assert _view(platform, destination_id)["webhook_transport"] == {
        "state": "pending_review", "warnings": ["hmac_secret_missing"],
    }
