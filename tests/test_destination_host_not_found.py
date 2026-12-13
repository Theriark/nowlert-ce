"""A destination whose host name does not resolve fails with its own code,
destination_host_not_found, and not with invalid_destination (which stays
for a real configuration error)."""

from __future__ import annotations

import json
import socket

import pytest
import requests

from urllib3.exceptions import MaxRetryError, NameResolutionError

from models import Notification
from outputs.delivery_errors import DELIVERY_ERROR_TEMPLATES, DESTINATION_HOST_NOT_FOUND_MESSAGE
from outputs.platform import (
    DiscordPlatformAdapter,
    EmailPlatformAdapter,
    NowlertMobilePlatformAdapter,
    PlatformOutputRegistry,
    SlackPlatformAdapter,
    TeamsPlatformAdapter,
    WebhookPlatformAdapter,
)
from outputs.platform_common import DESTINATION_HOST_NOT_FOUND, request_failure
from api.service import APIService
from dispatcher import Dispatcher
from storage.database import Database
from storage.destinations import Destination
from storage.users import UserStore

import test_platform_api as api_tests


UNRESOLVABLE = "hooks.example.com"


def no_such_host(host, port, *args, **kwargs):
    raise socket.gaierror(socket.EAI_NONAME, "Name or service not known")


def public_resolver(host, port, *args, **kwargs):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]


class NoNetwork:
    """A requests stand-in: any call means the delivery got past the checks."""

    def post(self, *args, **kwargs):
        raise AssertionError("nothing may be sent")

    def request(self, *args, **kwargs):
        raise AssertionError("nothing may be sent")


def destination(output_type, settings=None):
    return Destination(
        id=f"{output_type}-destination", owner_user_id="owner", name=output_type.title(),
        output_type=output_type, settings=settings or {}, shared=False, enabled=True,
        secret_configured=True, created_at=1, updated_at=1,
    )


def notification():
    return Notification(
        source="grafana", category="alert", status="firing", title="Database latency",
        body="Latency is high", metadata={"event_id": "grafana-42", "severity": "critical"},
    )


def assert_host_not_found(result):
    assert result.success is False
    assert result.error_code == DESTINATION_HOST_NOT_FOUND == "destination_host_not_found"
    assert result.safe_error == DESTINATION_HOST_NOT_FOUND_MESSAGE
    assert result.retryable is True


def test_message_is_a_catalogued_delivery_error_template():
    assert DESTINATION_HOST_NOT_FOUND_MESSAGE == "The destination host could not be found. Check its address."
    assert DESTINATION_HOST_NOT_FOUND_MESSAGE in DELIVERY_ERROR_TEMPLATES


@pytest.mark.parametrize(
    ("adapter_type", "output_type", "settings", "secret"),
    [
        (WebhookPlatformAdapter, "webhook", {}, f"https://{UNRESOLVABLE}/events"),
        (DiscordPlatformAdapter, "discord", {}, f"https://{UNRESOLVABLE}/api/webhooks/1/x"),
        (TeamsPlatformAdapter, "teams", {"message_style": "classic"}, f"https://{UNRESOLVABLE}/workflows/1"),
        (SlackPlatformAdapter, "slack", {}, "https://hooks.slack.com/services/T/B/X"),
        (
            NowlertMobilePlatformAdapter,
            "nowlert_mobile",
            {"base_url": f"https://{UNRESOLVABLE}", "topic_id": "6e2a7c1e-0b8f-4f43-9a51-2f4d0c8e9b10"},
            json.dumps({"api_token": "synthetic-publish-key"}),
        ),
    ],
)
def test_http_adapters_report_an_unresolvable_host(adapter_type, output_type, settings, secret):
    adapter = adapter_type(http_client=NoNetwork(), resolver=no_such_host)

    result = adapter.deliver(destination(output_type, settings), secret.encode(), notification())

    assert_host_not_found(result)


def test_connect_time_lookup_failure_is_host_not_found():
    lookup = socket.gaierror(socket.EAI_NONAME, "Name or service not known")
    name_error = NameResolutionError(UNRESOLVABLE, None, lookup)
    wrapped = requests.ConnectionError(MaxRetryError(None, f"https://{UNRESOLVABLE}/", name_error))

    assert_host_not_found(request_failure(wrapped))
    # Any other connection failure keeps its code.
    other = request_failure(requests.ConnectionError("connection refused"))
    assert (other.error_code, other.retryable) == ("transport_unavailable", True)


def test_smtp_host_that_does_not_resolve():
    adapter = EmailPlatformAdapter(
        smtp_factory=lambda *a, **k: pytest.fail("nothing may connect"),
        smtp_ssl_factory=lambda *a, **k: pytest.fail("nothing may connect"),
        resolver=no_such_host,
        tls_context_factory=lambda: object(),
    )
    settings = {
        "server": "smtp.example.com", "port": 587, "security": "starttls",
        "from_address": "alerts@example.com", "to": ["noc@example.com"],
    }

    assert_host_not_found(adapter.deliver(destination("email", settings), None, notification()))


def test_smtp_connect_lookup_failure_with_private_network_allowed():
    def refuse(*args, **kwargs):
        raise socket.gaierror(socket.EAI_NONAME, "Name or service not known")

    adapter = EmailPlatformAdapter(
        smtp_factory=refuse, smtp_ssl_factory=refuse, resolver=no_such_host,
        tls_context_factory=lambda: object(),
    )
    settings = {
        "server": "smtp.example.com", "port": 587, "security": "starttls",
        "from_address": "alerts@example.com", "to": ["noc@example.com"],
        "allow_private_network": True,
    }

    assert_host_not_found(adapter.deliver(destination("email", settings), None, notification()))


@pytest.mark.parametrize(
    "secret",
    [
        b"http://events.example.com/plain-http",  # not HTTPS
        b"https://user:password@events.example.com/hook",  # credentials in the URL
        b"not a url",
    ],
)
def test_malformed_webhook_configuration_is_still_invalid_destination(secret):
    adapter = WebhookPlatformAdapter(http_client=NoNetwork(), resolver=public_resolver)

    result = adapter.deliver(destination("webhook"), secret, notification())

    assert (result.success, result.error_code) == (False, "invalid_destination")


def test_slack_host_outside_slack_is_still_invalid_destination():
    adapter = SlackPlatformAdapter(http_client=NoNetwork(), resolver=public_resolver)

    result = adapter.deliver(destination("slack"), b"https://events.example.com/hook", notification())

    assert (result.success, result.error_code) == (False, "invalid_destination")


# The Destinations "Send test" API end to end.

@pytest.fixture
def platform_with_real_webhook(tmp_path, monkeypatch):
    real_lookup = socket.getaddrinfo

    def lookup(host, port, *args, **kwargs):
        if str(host).casefold() == UNRESOLVABLE:
            return no_such_host(host, port)
        if str(host).casefold() == "events.example.com":
            return public_resolver(host, port)
        return real_lookup(host, port, *args, **kwargs)

    # The destination form's private-network hint resolves with socket.getaddrinfo.
    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()

    def users(database_value):
        return UserStore(database_value, password_hasher=api_tests.fast_hash)

    monkeypatch.setattr(api_tests.platform_module, "UserStore", users)
    users(database).bootstrap_admin("administrator", api_tests.PASSWORD)
    registry = PlatformOutputRegistry([WebhookPlatformAdapter(http_client=NoNetwork(), resolver=lookup)])
    configuration = api_tests.Configuration({
        "api": {"enabled": True},
        "platform": {"enabled": True, "state_dir": str(tmp_path / "state"), "secure_cookies": False},
    })
    service = APIService(
        Dispatcher(), api_tests.Router(), configuration,
        platform_database=database, platform_registry=registry,
    )
    yield {"service": service}
    # The destination list judges private-network targets in background
    # threads; let them finish while the stand-in resolver is still in place,
    # so none of them reaches a real name server after this test.
    import threading
    import time

    deadline = time.monotonic() + 5
    for thread in threading.enumerate():
        if thread.name.startswith("nowlert-private-target"):
            thread.join(max(0.0, deadline - time.monotonic()))


def _create(platform, headers, url):
    created = api_tests.call(
        platform, "POST", "/api/v2/destinations",
        {
            "name": "Webhook", "output_type": "webhook",
            "settings": {"method": "POST"}, "secret": {"url": url},
        },
        headers,
    )
    assert created.status == 201, created.payload
    return created.payload["destination"]["id"]


def _send_test(platform, headers, destination_id):
    return api_tests.call(
        platform, "POST", f"/api/v2/destinations/{destination_id}/test",
        {"event": api_tests.event()}, headers,
    )


def test_send_test_to_an_unresolvable_webhook_host(platform_with_real_webhook):
    platform = platform_with_real_webhook
    headers = api_tests.login(platform)

    response = _send_test(platform, headers, _create(platform, headers, f"https://{UNRESOLVABLE}/events"))

    assert response.status == 200
    result = response.payload["result"]
    assert result["success"] is False
    assert result["error_code"] == "destination_host_not_found"
    assert result["safe_error"] == "The destination host could not be found. Check its address."
    assert UNRESOLVABLE not in json.dumps(result)


def test_send_test_to_a_malformed_webhook_is_invalid_destination(platform_with_real_webhook, monkeypatch):
    platform = platform_with_real_webhook
    headers = api_tests.login(platform)
    destination_id = _create(platform, headers, "https://events.example.com/hook")
    # A stored URL that is not credential-free HTTPS (saved by an older
    # version, or changed outside the form): a configuration error.
    secrets = platform["service"].platform.outputs.secrets
    monkeypatch.setattr(secrets, "resolve", lambda *args, **kwargs: b"http://events.example.com/plain-http")

    response = _send_test(platform, headers, destination_id)

    assert response.status == 200
    assert response.payload["result"]["success"] is False
    assert response.payload["result"]["error_code"] == "invalid_destination"
