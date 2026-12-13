"""The settings the WebUI sends when a user creates a generic webhook with
the Custom transport section (tests/webui/fixtures/new-webhook-transport-
payloads.json, checked against app.js in tests/webui) are accepted by the
create endpoint: kept off they give Review needed, ticked they are in use.
An empty body template is left out of a create; the server refuses ""."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from test_webhook_custom_transport import URL, _view, platform  # noqa: F401

CASES = json.loads(
    (Path(__file__).parent / "webui" / "fixtures" / "new-webhook-transport-payloads.json").read_text(encoding="utf-8")
)["cases"]


def _create_as_webui(platform, settings):  # noqa: F811
    """POST /api/v2/destinations with the body saveDestination builds for a
    new generic webhook (name, type, settings, enabled, route_ids, secret)."""

    return platform["api"]._destinations_endpoint(
        "POST",
        {
            "name": "Operations webhook",
            "output_type": "webhook",
            "settings": {"message_style": "modern", **settings},
            "enabled": True,
            "route_ids": [],
            "secret": {"url": URL, **({"hmac_secret": "throwaway-test-signing-key"} if settings.get("sign_hmac") and settings.get("custom_transport") else {})},
        },
        platform["owner"].actor,
    )


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_the_webui_create_payload_is_accepted(platform, case):  # noqa: F811
    response = _create_as_webui(platform, case["settings"])
    assert response.status == 201, response.payload
    destination_id = response.payload["destination"]["id"]
    assert _view(platform, destination_id)["webhook_transport"]["state"] == case["state"]


def test_an_empty_body_template_is_refused_on_create(platform):  # noqa: F811
    """Why the WebUI leaves it out: "" only means "remove" on an update."""

    with pytest.raises(ValueError, match="body template must be a JSON object"):
        _create_as_webui(platform, {"method": "PUT", "body_template": "", "custom_transport": False})


def test_other_transport_fields_validate_the_same_on_create_and_update(platform):  # noqa: F811
    """Empty headers ({}), a timeout of 1 and sign_hmac false, as the WebUI
    sends them, pass on create as they do on update."""

    response = _create_as_webui(platform, {"method": "POST", "timeout_seconds": 1, "headers": {}, "sign_hmac": False, "custom_transport": False})
    assert response.status == 201, response.payload
    assert _view(platform, response.payload["destination"]["id"])["webhook_transport"]["state"] == "pending_review"
