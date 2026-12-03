"""Outbound delivery cannot be redirected to a refused address (SSRF).

Code Reviewer, 3 Dec 2026, HIGH: requests followed redirects after only the
first URL was checked. Every outbound delivery call now goes through
outputs/outbound_http.outbound_request: no automatic redirects, at most three
redirect hops each checked like the first URL, no credential headers to
another origin, and (real transport) the connected peer address checked.
"""

from __future__ import annotations

import http.server
import json
import socket
import threading

import pytest
import requests

from models import Notification
from outputs.outbound_http import (
    OutboundPolicy,
    OutboundRefused,
    outbound_request,
)
from outputs.platform import (
    DiscordPlatformAdapter,
    SlackPlatformAdapter,
    TeamsPlatformAdapter,
    WebhookPlatformAdapter,
)
from storage.destinations import Destination


PUBLIC = {
    "events.example.com": "93.184.216.34",
    "other.example.net": "93.184.216.35",
    "hooks.slack.com": "93.184.216.36",
    "discord.com": "93.184.216.37",
    "outlook.example.com": "93.184.216.38",
    "rebind.test": "93.184.216.39",
}


def resolver(host, port, **_kwargs):
    address = PUBLIC.get(str(host).casefold(), host)
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    return [(family, socket.SOCK_STREAM, 6, "", (address, port))]


class Response:
    def __init__(self, status_code, location=None):
        self.status_code = status_code
        self.headers = {"Location": location} if location else {}
        self.text = ""
        self.closed = False

    def json(self):
        return {"attachments": []}

    def close(self):
        self.closed = True


class Client:
    """Answers with the scripted responses and records every request."""

    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def _answer(self, method, url, kwargs):
        self.calls.append((method, url, kwargs))
        return self.responses.pop(0)

    def post(self, url, **kwargs):
        return self._answer("POST", url, kwargs)

    def request(self, method, url, **kwargs):
        return self._answer(method, url, kwargs)


def destination(output_type, settings=None):
    return Destination(
        id="destination", owner_user_id="owner", name="Target",
        output_type=output_type, settings=settings or {}, shared=False,
        enabled=True, secret_configured=True, created_at=1, updated_at=1,
    )


def notification(source="xo"):
    return Notification(
        source=source, category="backup", status="failure",
        title="Backup failed", body="The backup failed.",
        metadata={"event_id": "event-1", "severity": "critical"},
    )


ADAPTERS = {
    "webhook": (WebhookPlatformAdapter, {"message_style": "modern"}, b"https://events.example.com/hook"),
    "teams": (TeamsPlatformAdapter, {"message_style": "classic"}, b"https://outlook.example.com/workflow"),
    "slack": (SlackPlatformAdapter, {"message_style": "classic"}, b"https://hooks.slack.com/services/T/B/x"),
}


def deliver(kind, client, settings=None):
    adapter_class, default_settings, secret = ADAPTERS[kind]
    adapter = adapter_class(http_client=client, resolver=resolver)
    return adapter.deliver(destination(kind, settings or default_settings), secret, notification())


def assert_refused(result, client, code="redirect_refused"):
    assert result.success is False
    assert result.retryable is False
    assert result.error_code == code
    assert result.safe_error
    for _method, _url, kwargs in client.calls:
        assert kwargs["allow_redirects"] is False


@pytest.mark.parametrize("kind", sorted(ADAPTERS))
@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
@pytest.mark.parametrize(
    "location",
    [
        "https://127.0.0.1/admin",
        "https://169.254.169.254/latest/meta-data/",
        "https://10.0.0.5/internal",
        "https://[::ffff:127.0.0.1]/",
    ],
)
def test_redirect_to_a_private_or_link_local_address_is_refused(kind, status, location):
    client = Client(Response(status, location))

    result = deliver(kind, client)

    assert_refused(result, client)
    assert len(client.calls) == 1, "the refused hop must never be requested"


@pytest.mark.parametrize("kind", sorted(ADAPTERS))
def test_https_to_http_downgrade_is_refused(kind):
    client = Client(Response(302, "http://events.example.com/plain"))

    result = deliver(kind, client)

    assert_refused(result, client)
    assert len(client.calls) == 1


@pytest.mark.parametrize("kind", ["webhook", "teams"])
def test_public_to_public_redirect_is_still_delivered(kind):
    client = Client(Response(307, "https://other.example.net/moved"), Response(204))

    result = deliver(kind, client)

    assert result.success is True
    assert [call[1] for call in client.calls][1] == "https://other.example.net/moved"
    # 307 keeps the method and the body.
    assert client.calls[1][0] == "POST"
    assert client.calls[1][2]["json"] == client.calls[0][2]["json"]
    assert all(call[2]["allow_redirects"] is False for call in client.calls)


def test_302_to_a_public_host_follows_with_get_and_no_body():
    client = Client(Response(302, "https://other.example.net/moved"), Response(200))

    result = deliver("webhook", client)

    assert result.success is True
    method, url, kwargs = client.calls[1]
    assert (method, url) == ("GET", "https://other.example.net/moved")
    assert "json" not in kwargs


def test_a_chain_of_more_than_three_redirects_is_refused():
    client = Client(
        Response(302, "https://other.example.net/1"),
        Response(302, "https://other.example.net/2"),
        Response(302, "https://other.example.net/3"),
        Response(302, "https://other.example.net/4"),
        Response(204),
    )

    result = deliver("webhook", client)

    assert_refused(result, client)
    assert len(client.calls) == 4


def test_a_chain_of_three_public_redirects_is_delivered():
    client = Client(
        Response(307, "https://other.example.net/1"),
        Response(307, "https://other.example.net/2"),
        Response(307, "https://other.example.net/3"),
        Response(204),
    )

    assert deliver("webhook", client).success is True
    assert len(client.calls) == 4


def test_public_then_private_hop_is_refused_at_that_hop():
    client = Client(
        Response(307, "https://other.example.net/next"),
        Response(307, "https://10.1.2.3/private"),
        Response(204),
    )

    result = deliver("webhook", client)

    assert_refused(result, client)
    assert [call[1] for call in client.calls] == [
        "https://events.example.com/hook",
        "https://other.example.net/next",
    ]


def test_private_redirect_target_is_followed_only_with_private_network_approval():
    approved = Client(Response(307, "https://10.0.0.5/internal"), Response(204))
    result = deliver("webhook", approved, {"message_style": "modern", "allow_private_network": True})
    assert result.success is True
    assert approved.calls[1][1] == "https://10.0.0.5/internal"

    unapproved = Client(Response(307, "https://10.0.0.5/internal"), Response(204))
    assert_refused(deliver("webhook", unapproved), unapproved)


def test_slack_redirect_must_stay_on_slack_hosts():
    client = Client(Response(307, "https://other.example.net/hook"), Response(200))

    result = deliver("slack", client)

    assert_refused(result, client)
    assert len(client.calls) == 1


def test_credential_headers_are_not_sent_to_another_origin():
    client = Client(
        Response(307, "https://events.example.com/same-origin"),
        Response(307, "https://other.example.net/cross-origin"),
        Response(204),
    )
    headers = {
        "Content-Type": "application/json",
        "Authorization": "Bearer placeholder-not-a-secret",
        "X-Nowlert-Signature": "sha256=placeholder",
        "X-Nowlert-Idempotency-Key": "event-1",
    }

    outbound_request(
        client,
        "https://events.example.com/hook",
        policy=OutboundPolicy(resolver=resolver),
        json={"a": 1},
        headers=headers,
    )

    same_origin = client.calls[1][2]["headers"]
    cross_origin = client.calls[2][2]["headers"]
    assert same_origin["Authorization"] and same_origin["X-Nowlert-Signature"]
    assert "Authorization" not in cross_origin
    assert "X-Nowlert-Signature" not in cross_origin
    assert cross_origin["X-Nowlert-Idempotency-Key"] == "event-1"


def test_discord_components_v2_image_upload_refuses_a_private_redirect(monkeypatch):
    client = Client(Response(307, "https://169.254.169.254/latest"))
    adapter = DiscordPlatformAdapter(http_client=client, resolver=resolver)
    monkeypatch.setattr(
        adapter.output, "render_modern_image",
        lambda _notification, _formatter=None: b"\x89PNG\r\n\x1a\nsynthetic",
    )

    result = adapter.deliver(
        destination("discord", {"components_v2": True}),
        b"https://discord.com/api/webhooks/1/token",
        notification("qnap"),
    )

    assert_refused(result, client)
    assert "files" in client.calls[0][2]
    assert len(client.calls) == 1


def test_discord_icon_upload_refuses_a_private_redirect(monkeypatch, tmp_path):
    client = Client(Response(308, "https://127.0.0.1/hook"))
    adapter = DiscordPlatformAdapter(http_client=client, resolver=resolver)
    monkeypatch.setattr(adapter.output, "render_modern_image", lambda *_args, **_kwargs: None)
    icon = tmp_path / "icon.png"
    icon.write_bytes(b"synthetic-png")
    monkeypatch.setattr(
        adapter.output, "_local_icon",
        lambda _payload, _formatter: ("icon.png", icon, {}),
    )

    result = adapter.deliver(
        destination("discord", {"components_v2": False}),
        b"https://discord.com/api/webhooks/1/token",
        notification("synology"),
    )

    assert_refused(result, client)
    assert "files" in client.calls[0][2]
    assert len(client.calls) == 1


@pytest.mark.parametrize("module_name, class_name", [("outputs.discord", "DiscordOutput"), ("outputs.teams", "TeamsOutput")])
def test_yaml_outputs_do_not_follow_a_private_redirect(monkeypatch, module_name, class_name):
    # Older YAML-configured Discord and Teams outputs: the operator's URL is
    # sent as before, but a redirect to a private address is refused.
    import importlib

    module = importlib.import_module(module_name)
    calls = []

    def fake_post(url, **kwargs):
        calls.append((url, kwargs))
        return Response(307, "https://127.0.0.1/admin")

    monkeypatch.setattr(module.requests, "post", fake_post)
    monkeypatch.setattr(
        module, "config",
        type("Config", (), {"get": staticmethod(lambda *keys, default=None: (
            "https://discord.com/api/webhooks/1/token" if "webhook" in keys else default
        ))})(),
    )
    output = getattr(module, class_name)()

    assert output.send(notification("synology"), target="default") is False
    assert len(calls) == 1
    assert calls[0][1]["allow_redirects"] is False


# Real transport: the connected peer address is checked (DNS rebinding).

class _Recorder(http.server.BaseHTTPRequestHandler):
    hits = []

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        _Recorder.hits.append(self.rfile.read(length))
        self.send_response(204)
        self.end_headers()

    def log_message(self, *_args):
        pass


@pytest.fixture
def local_server():
    _Recorder.hits = []
    server = http.server.HTTPServer(("127.0.0.1", 0), _Recorder)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_address[1]
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture
def rebinding(monkeypatch):
    """The checked lookup answers public; the connect-time lookup answers
    127.0.0.1 (a DNS rebinding answer)."""

    real = socket.getaddrinfo

    def connect_time_lookup(host, port, *args, **kwargs):
        if str(host).casefold() == "rebind.test":
            return real("127.0.0.1", port, *args, **kwargs)
        return real(host, port, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", connect_time_lookup)


def test_dns_rebinding_to_a_private_peer_is_refused_before_sending(local_server, rebinding):
    assert requests.post is requests.api.post
    policy = OutboundPolicy(resolver=resolver)

    with pytest.raises(OutboundRefused) as refused:
        outbound_request(
            requests,
            f"http://rebind.test:{local_server}/hook",
            policy=policy,
            json={"probe": True},
            timeout=5,
        )

    assert refused.value.code == "address_refused"
    assert _Recorder.hits == [], "nothing may reach the private address"


def test_approved_private_peer_is_reached_through_the_real_transport(local_server, rebinding):
    policy = OutboundPolicy(allow_private_network=True, resolver=resolver)

    response = outbound_request(
        requests,
        f"http://rebind.test:{local_server}/hook",
        policy=policy,
        json={"probe": True},
        timeout=5,
    )

    assert response.status_code == 204
    assert json.loads(_Recorder.hits[0]) == {"probe": True}


def test_adapter_reports_address_refused_for_a_rebound_peer(monkeypatch):
    def refuse(*_args, **_kwargs):
        raise OutboundRefused("address_refused")

    monkeypatch.setattr("outputs.platform.outbound_request", refuse)
    adapter = WebhookPlatformAdapter(http_client=Client(), resolver=resolver)

    result = adapter.deliver(
        destination("webhook", {"message_style": "modern"}),
        b"https://events.example.com/hook",
        notification(),
    )

    assert result.success is False and result.retryable is False
    assert result.error_code == "address_refused"
    assert "nothing was sent" in result.safe_error


def test_nowlert_mobile_still_refuses_every_redirect():
    import inspect

    from outputs.platform import NowlertMobilePlatformAdapter

    source = inspect.getsource(NowlertMobilePlatformAdapter.deliver)
    assert "allow_redirects=False" in source
