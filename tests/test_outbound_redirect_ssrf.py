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


# PR #722 review: NAT64, environment proxies (L1), YAML pooled connection (L2).

from outputs.platform_common import public_address, validate_outbound_url  # noqa: E402


@pytest.mark.parametrize(
    "address, public",
    [
        ("64:ff9b::a00:1", False),        # NAT64 of 10.0.0.1
        ("64:ff9b::7f00:1", False),       # NAT64 of 127.0.0.1
        ("64:ff9b::a9fe:a9fe", False),    # NAT64 of 169.254.169.254
        ("64:ff9b::808:808", True),       # NAT64 of 8.8.8.8
        ("64:ff9b:1::a00:1", False),      # local-use NAT64 prefix
        ("2002:a00:1::1", False),         # 6to4 of 10.0.0.1
        ("::ffff:10.0.0.1", False),
        ("93.184.216.34", True),
        ("2606:4700::1111", True),
    ],
)
def test_public_address_judges_embedded_ipv4(address, public):
    assert public_address(address) is public


def _resolving_to(address):
    def resolve(host, port, **_kwargs):
        return [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", (address, port, 0, 0))]
    return resolve


def test_nat64_private_target_is_refused_unless_approved():
    nat64_private = _resolving_to("64:ff9b::a00:1")
    with pytest.raises(ValueError, match="non-public"):
        validate_outbound_url("https://nat64.example/hook", resolver=nat64_private)
    assert validate_outbound_url(
        "https://nat64.example/hook", allow_private_network=True, resolver=nat64_private,
    ) == "https://nat64.example/hook"
    validate_outbound_url("https://nat64.example/hook", resolver=_resolving_to("64:ff9b::808:808"))


def test_nat64_private_redirect_and_peer_are_refused():
    client = Client(Response(307, "https://[64:ff9b::a00:1]/internal"))
    assert_refused(deliver("webhook", client), client)

    policy = OutboundPolicy()
    assert policy.peer_allowed("64:ff9b::a00:1") is False
    assert policy.peer_allowed("64:ff9b::808:808") is True
    assert OutboundPolicy(allow_private_network=True).peer_allowed("64:ff9b::a00:1") is True


class _Scripted(http.server.BaseHTTPRequestHandler):
    """HTTP/1.1 keep-alive server answering from a script."""

    protocol_version = "HTTP/1.1"
    script = []
    hits = []

    def _answer(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)
        _Scripted.hits.append(self.path)
        status, location = _Scripted.script.pop(0) if _Scripted.script else (204, None)
        self.send_response(status)
        if location:
            self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()

    do_POST = _answer  # noqa: N815
    do_GET = _answer  # noqa: N815

    def log_message(self, *_args):
        pass


@pytest.fixture
def scripted_server():
    _Scripted.script = []
    _Scripted.hits = []
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Scripted)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_address[1]
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture
def clean_proxy_env(monkeypatch):
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
                 "http_proxy", "https_proxy", "all_proxy", "no_proxy"):
        monkeypatch.delenv(name, raising=False)
    return monkeypatch


def test_environment_proxy_keeps_working_and_is_reported(scripted_server, clean_proxy_env):
    # L1: a proxy from the environment stays supported. Its connection goes
    # to the proxy (here on 127.0.0.1, which the peer check would refuse), so
    # the peer check does not apply to proxied hops; this is recorded.
    clean_proxy_env.setenv("HTTP_PROXY", f"http://127.0.0.1:{scripted_server}")
    policy = OutboundPolicy(resolver=resolver)

    response = outbound_request(
        requests, "http://events.example.com/hook", policy=policy, json={"a": 1}, timeout=5,
    )

    assert response.status_code == 204
    assert policy.proxied_hops == 1
    assert _Scripted.hits == ["http://events.example.com/hook"]


def test_environment_proxy_still_gets_redirect_checks(scripted_server, clean_proxy_env):
    clean_proxy_env.setenv("HTTP_PROXY", f"http://127.0.0.1:{scripted_server}")
    _Scripted.script = [(307, "https://10.0.0.5/internal")]

    with pytest.raises(OutboundRefused) as refused:
        outbound_request(
            requests, "http://events.example.com/hook",
            policy=OutboundPolicy(resolver=resolver), json={"a": 1}, timeout=5,
        )

    assert refused.value.code == "redirect_refused"
    assert _Scripted.hits == ["http://events.example.com/hook"]


class _LenientPolicy(OutboundPolicy):
    """YAML first hop unchecked; redirect URL check relaxed to plain http so a
    local server can stand in for the operator's endpoint. The peer check is
    what this test exercises."""

    def check_url(self, url):
        return None


def test_yaml_same_origin_redirect_does_not_reuse_the_unchecked_connection(
    scripted_server, clean_proxy_env
):
    # L2: hop 0 (operator's URL) is not peer-checked; the same-origin redirect
    # hop must connect afresh and be peer-checked, not reuse the kept-alive
    # hop-0 connection.
    _Scripted.script = [(307, "/second")]
    policy = _LenientPolicy(check_first_hop=False, resolver=resolver)

    with pytest.raises(OutboundRefused) as refused:
        outbound_request(
            requests, f"http://127.0.0.1:{scripted_server}/first",
            policy=policy, json={"a": 1}, timeout=5,
        )

    assert refused.value.code == "address_refused"
    assert _Scripted.hits == ["/first"], "the checked hop must not reach the private address"


# PR #722 test pass F-1: the checked address is pinned, so a rebinding answer
# is refused before any TCP connect (no internal port oracle).

import urllib3.util.connection as urllib3_connection  # noqa: E402


@pytest.fixture
def connect_log(monkeypatch):
    """Record every TCP connect urllib3 makes, then make it as usual."""

    calls = []
    real = urllib3_connection.create_connection

    def recording(address, *args, **kwargs):
        calls.append(address)
        return real(address, *args, **kwargs)

    monkeypatch.setattr(urllib3_connection, "create_connection", recording)
    return calls


def _free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@pytest.mark.parametrize("port_state", ["open", "closed"])
def test_rebinding_gives_the_same_refusal_for_open_and_closed_ports(
    port_state, local_server, rebinding, connect_log, clean_proxy_env
):
    port = local_server if port_state == "open" else _free_port()
    policy = OutboundPolicy(resolver=resolver)

    with pytest.raises(OutboundRefused) as refused:
        outbound_request(
            requests, f"http://rebind.test:{port}/hook",
            policy=policy, json={"probe": True}, timeout=5,
        )

    assert refused.value.code == "address_refused"
    assert connect_log == [], "no TCP connect may reach the private address"
    assert _Recorder.hits == []


@pytest.mark.parametrize("port_state", ["open", "closed"])
def test_adapter_result_is_identical_for_open_and_closed_private_ports(
    port_state, local_server, rebinding, connect_log, clean_proxy_env, monkeypatch
):
    port = local_server if port_state == "open" else _free_port()
    adapter = WebhookPlatformAdapter(resolver=resolver)  # real requests transport
    monkeypatch.setattr(adapter, "_url", lambda value, settings: str(value))

    result = adapter.deliver(
        destination("webhook", {"message_style": "modern"}),
        f"http://rebind.test:{port}/hook".encode(),
        notification(),
    )

    assert (result.success, result.retryable, result.error_code) == (False, False, "address_refused")
    assert connect_log == []


class _FakeSocket:
    def __init__(self, address):
        self.address = address

    def getpeername(self):
        return (self.address, 443)

    def setsockopt(self, *_args):
        pass

    def close(self):
        pass


def test_connection_is_pinned_to_the_checked_address_and_keeps_the_host_name(monkeypatch):
    # The TCP connect goes to the address that was checked; the connection's
    # host name (used for TLS SNI and certificate verification) is unchanged.
    from outputs.outbound_http import _peer_checked
    from urllib3.connection import HTTPSConnection

    answers = iter([
        [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))],
        [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))],
    ])
    monkeypatch.setattr(socket, "getaddrinfo", lambda *args, **kwargs: next(answers))
    connected = []

    def fake_connect(address, *args, **kwargs):
        connected.append(address)
        return _FakeSocket(address[0])

    monkeypatch.setattr(urllib3_connection, "create_connection", fake_connect)
    policy = OutboundPolicy()
    connection = _peer_checked(HTTPSConnection, policy)("events.example.com", 443)

    sock = connection._new_conn()

    assert connected == [("93.184.216.34", 443)]
    assert connection.host == "events.example.com"
    assert sock.getpeername()[0] == "93.184.216.34"


def test_pinned_connect_tries_the_next_checked_address(monkeypatch):
    from outputs.outbound_http import _peer_checked
    from urllib3.connection import HTTPSConnection

    monkeypatch.setattr(socket, "getaddrinfo", lambda *args, **kwargs: [
        (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443)),
        (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.35", 443)),
    ])
    connected = []

    def fake_connect(address, *args, **kwargs):
        connected.append(address)
        if address[0] == "93.184.216.34":
            raise ConnectionRefusedError("refused")
        return _FakeSocket(address[0])

    monkeypatch.setattr(urllib3_connection, "create_connection", fake_connect)
    connection = _peer_checked(HTTPSConnection, OutboundPolicy())("events.example.com", 443)

    assert connection._new_conn().getpeername()[0] == "93.184.216.35"
    assert connected == [("93.184.216.34", 443), ("93.184.216.35", 443)]


# PR #722 re-review L1: a failed lookup is not retried unpinned; and TLS over
# a pinned connection verifies the original host name end to end.

@pytest.fixture
def flaky_dns(monkeypatch):
    """flaky.test: the first lookup fails (SERVFAIL/NXDOMAIN), every later one
    answers 127.0.0.1."""

    real = socket.getaddrinfo
    lookups = []

    def lookup(host, port, *args, **kwargs):
        if str(host).casefold() == "flaky.test":
            lookups.append(host)
            if len(lookups) == 1:
                raise socket.gaierror(socket.EAI_NONAME, "Name or service not known")
            return real("127.0.0.1", port, *args, **kwargs)
        return real(host, port, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    return lookups


@pytest.mark.parametrize("port_state", ["open", "closed"])
def test_failed_lookup_is_not_retried_unpinned(
    port_state, local_server, flaky_dns, connect_log, clean_proxy_env
):
    port = local_server if port_state == "open" else _free_port()

    with pytest.raises(requests.ConnectionError) as failed:
        outbound_request(
            requests, f"http://flaky.test:{port}/hook",
            policy=OutboundPolicy(resolver=resolver), json={"probe": True}, timeout=5,
        )

    assert "NameResolutionError" in repr(failed.value) or "resolve" in str(failed.value).casefold()
    assert flaky_dns == ["flaky.test"], "the host must be looked up exactly once"
    assert connect_log == []
    assert _Recorder.hits == []


@pytest.mark.parametrize("port_state", ["open", "closed"])
def test_failed_lookup_gives_the_same_adapter_result_for_open_and_closed_ports(
    port_state, local_server, flaky_dns, connect_log, clean_proxy_env, monkeypatch
):
    port = local_server if port_state == "open" else _free_port()
    adapter = WebhookPlatformAdapter(resolver=resolver)
    monkeypatch.setattr(adapter, "_url", lambda value, settings: str(value))

    result = adapter.deliver(
        destination("webhook", {"message_style": "modern"}),
        f"http://flaky.test:{port}/hook".encode(),
        notification(),
    )

    assert (result.success, result.error_code) == (False, "transport_unavailable")
    assert connect_log == []


def _throwaway_ca_and_certificate(tmp_path, server_name):
    import datetime

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    now = datetime.datetime.now(datetime.timezone.utc)

    def name(text):
        return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, text)])

    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca = (
        x509.CertificateBuilder()
        .subject_name(name("Nowlert test CA")).issuer_name(name("Nowlert test CA"))
        .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=1))
        .not_valid_after(now + datetime.timedelta(hours=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(
            digital_signature=True, content_commitment=False, key_encipherment=False,
            data_encipherment=False, key_agreement=False, key_cert_sign=True,
            crl_sign=True, encipher_only=False, decipher_only=False,
        ), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    key = ec.generate_private_key(ec.SECP256R1())
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name(server_name)).issuer_name(ca.subject)
        .public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=1))
        .not_valid_after(now + datetime.timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(server_name)]), critical=False)
        # Python 3.13 verifies with VERIFY_X509_STRICT: key identifiers and
        # key usage must be present.
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(
            digital_signature=True, content_commitment=False, key_encipherment=False,
            data_encipherment=False, key_agreement=False, key_cert_sign=False,
            crl_sign=False, encipher_only=False, decipher_only=False,
        ), critical=True)
        .add_extension(x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False,
        )
        .sign(ca_key, hashes.SHA256())
    )
    paths = {
        "ca": tmp_path / "ca.pem",
        "certificate": tmp_path / "server.pem",
        "key": tmp_path / "server.key",
    }
    paths["ca"].write_bytes(ca.public_bytes(serialization.Encoding.PEM))
    paths["certificate"].write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    paths["key"].write_bytes(key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ))
    return paths


@pytest.fixture
def tls_server(tmp_path):
    import ssl

    servers = []

    def start(certificate_name):
        folder = tmp_path / certificate_name
        folder.mkdir()
        paths = _throwaway_ca_and_certificate(folder, certificate_name)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(paths["certificate"], paths["key"])
        seen = []
        context.sni_callback = lambda _sock, server_name, _ctx: seen.append(server_name)
        _Recorder.hits = []
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Recorder)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return server.server_address[1], paths["ca"], seen

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


@pytest.fixture
def pinned_to_loopback(monkeypatch, connect_log, clean_proxy_env):
    """pinned.test resolves to 127.0.0.1, and the address rule treats it as
    allowed so the pinned path (not the approval shortcut) is exercised."""

    real = socket.getaddrinfo

    def lookup(host, port, *args, **kwargs):
        if str(host).casefold() == "pinned.test":
            return real("127.0.0.1", port, *args, **kwargs)
        return real(host, port, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setattr("outputs.outbound_http.public_address", lambda _address: True)
    return connect_log


def test_tls_over_a_pinned_connection_verifies_the_host_name(tls_server, pinned_to_loopback):
    port, ca, seen_server_names = tls_server("pinned.test")

    response = outbound_request(
        requests, f"https://pinned.test:{port}/hook",
        policy=OutboundPolicy(resolver=resolver), json={"a": 1}, timeout=5, verify=str(ca),
    )

    assert response.status_code == 204
    assert pinned_to_loopback and pinned_to_loopback[0][0] == "127.0.0.1"
    assert seen_server_names == ["pinned.test"], "SNI carries the original host name"


def test_tls_over_a_pinned_connection_rejects_a_certificate_for_another_name(
    tls_server, pinned_to_loopback
):
    port, ca, _seen = tls_server("other.test")

    with pytest.raises(requests.exceptions.SSLError):
        outbound_request(
            requests, f"https://pinned.test:{port}/hook",
            policy=OutboundPolicy(resolver=resolver), json={"a": 1}, timeout=5, verify=str(ca),
        )
    assert pinned_to_loopback and pinned_to_loopback[0][0] == "127.0.0.1"


def test_throwaway_certificate_passes_strict_x509_verification(tmp_path):
    # Python 3.13 verifies with VERIFY_X509_STRICT by default (CI); the test
    # certificates must pass it on every Python version.
    import ssl

    paths = _throwaway_ca_and_certificate(tmp_path, "pinned.test")
    client = ssl.create_default_context(cafile=str(paths["ca"]))
    client.verify_flags |= ssl.VERIFY_X509_STRICT
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(paths["certificate"], paths["key"])
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)

    def serve():
        connection, _ = listener.accept()
        try:
            server.wrap_socket(connection, server_side=True).close()
        except OSError:
            connection.close()

    threading.Thread(target=serve, daemon=True).start()
    try:
        with socket.create_connection(listener.getsockname()) as raw:
            with client.wrap_socket(raw, server_hostname="pinned.test") as tls:
                assert tls.version()
    finally:
        listener.close()
