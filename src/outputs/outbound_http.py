"""Outbound delivery requests that cannot be redirected to a refused address.

Every outbound delivery call (Discord, Teams, Slack, Generic webhook, the
Discord image uploads and the older YAML-configured Discord and Teams
outputs) goes through :func:`outbound_request`:

* ``requests`` never follows a redirect itself (``allow_redirects=False``).
  A 301/302/303/307/308 is followed here, at most ``max_redirects`` times,
  and only when the next ``Location`` passes the same check as the first URL:
  credential-free ``https`` (so no downgrade to ``http``), a public address
  unless the destination has private-network approval, and the same host
  rule (Slack's own hosts). Anything else raises :class:`OutboundRefused`
  with ``code="redirect_refused"``.
* Credential-bearing headers are not sent on to a different origin.
* DNS rebinding: with the real ``requests`` transport, the host is resolved
  once at connect time, every answer is checked, and the connection is made
  only to a checked address (pinned; TLS keeps the host name for SNI and
  certificate checks). A non-public answer without approval raises
  ``code="address_refused"`` before any TCP connect, so an open and a closed
  private port look the same; the connected peer is checked again as defence
  in depth. This
  covers the first hop and every redirect hop, except a hop sent through an
  HTTP(S) proxy from the environment (HTTPS_PROXY, HTTP_PROXY, ALL_PROXY):
  that connection goes to the proxy, which resolves the target itself, so
  only the URL and redirect checks apply (``OutboundPolicy.proxied_hops``,
  plus a one-time warning in the log). Addresses are judged by
  ``platform_common.public_address`` (IPv4-mapped and NAT64 addresses by
  their embedded IPv4 address).

Nowlert Mobile keeps its own ``allow_redirects=False`` call and refuses every
redirect; it does not use this module.
"""

from __future__ import annotations

import socket

from dataclasses import dataclass, field
from urllib.parse import urljoin, urlsplit

import requests
import requests.api
from requests.adapters import HTTPAdapter
from urllib3.connection import HTTPConnection, HTTPSConnection
from urllib3.connectionpool import HTTPConnectionPool, HTTPSConnectionPool
from urllib3.exceptions import NameResolutionError

from outputs.platform_common import public_address, validate_outbound_url


REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
MAXIMUM_REDIRECTS = 3
# Headers that carry a credential or proof of one; never sent to another origin.
_CREDENTIAL_HEADERS = frozenset(
    {"authorization", "proxy-authorization", "cookie", "x-nowlert-signature"}
)
# Internal details (logs only); users see the catalogued delivery messages
# from platform_common.refused_delivery_result.
_PEER_REFUSED = "connected address is not allowed"
_CROSS_ORIGIN = "redirect to another origin is not allowed for a custom webhook transport"
_HOST_REFUSED = "destination host is not allowed"
_TOO_MANY = "too many redirects"


class OutboundRefused(Exception):
    """A redirect or connected address that delivery must not use."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(detail or code)
        # "redirect_refused" or "address_refused"; the delivery result and its
        # catalogued message come from platform_common.refused_delivery_result.
        self.code = code


@dataclass
class OutboundPolicy:
    """The rules every hop of one delivery must satisfy."""

    allow_private_network: bool = False
    # Exact host names every hop must use (Slack); None allows any host.
    allowed_hosts: frozenset[str] | None = None
    resolver: object = socket.getaddrinfo
    # Operator-configured YAML webhooks keep their unchecked first hop; their
    # redirect hops are checked like every other delivery.
    check_first_hop: bool = True
    # Set per hop: whether the connected peer address is checked.
    check_peer: bool = field(default=True, repr=False)
    refused_peer: str = field(default="", repr=False)
    # Hops sent through an HTTP(S) proxy from the environment. The proxy
    # resolves and connects to the target itself, so the peer check cannot
    # run for them; the redirect checks still apply (see outbound_request).
    proxied_hops: int = field(default=0, repr=False)

    def check_url(self, url: str) -> None:
        validate_outbound_url(
            url,
            allow_private_network=self.allow_private_network,
            resolver=self.resolver,
        )
        if self.allowed_hosts is not None:
            host = str(urlsplit(url).hostname or "").casefold()
            if host not in self.allowed_hosts:
                raise ValueError(_HOST_REFUSED)

    def peer_allowed(self, address: str) -> bool:
        if self.allow_private_network or not self.check_peer:
            return True
        return public_address(address)


def _peer_checked(base, policy: OutboundPolicy):
    class PeerCheckedConnection(base):
        def _new_conn(self):
            if not policy.check_peer or policy.allow_private_network:
                return self._checked(super()._new_conn())
            # Pin the checked address (DNS rebinding): resolve once here,
            # check every answer before any connect, and connect only to an
            # address that passed. No SYN ever reaches a refused address, so
            # an open and a closed private port give the same refusal. TLS
            # still uses the original host name for SNI and certificate
            # verification: it reads self.host after this returns.
            hostname = self._dns_host
            try:
                answers = socket.getaddrinfo(hostname, self.port, 0, socket.SOCK_STREAM)
            except socket.gaierror as error:
                # The usual name-resolution error, without resolving again: a
                # second lookup would connect unpinned (a DNS server could fail
                # once, then answer a private address).
                raise NameResolutionError(self.host, self, error) from error
            addresses = []
            for answer in answers:
                address = answer[4][0]
                if not public_address(address):
                    policy.refused_peer = address or "unknown"
                    raise OSError(_PEER_REFUSED)
                if address not in addresses:
                    addresses.append(address)
            last_error = None
            for address in addresses:
                self._dns_host = address
                try:
                    sock = super()._new_conn()
                except Exception as error:  # try the next checked address
                    last_error = error
                    continue
                finally:
                    self._dns_host = hostname
                return self._checked(sock)
            if last_error is not None:
                raise last_error
            policy.refused_peer = "unknown"
            raise OSError(_PEER_REFUSED)

        def _checked(self, sock):
            # Defence in depth: the address actually connected to.
            try:
                peer = sock.getpeername()[0]
            except (AttributeError, OSError):
                peer = ""
            if not policy.peer_allowed(peer):
                policy.refused_peer = peer or "unknown"
                try:
                    sock.close()
                finally:
                    raise OSError(_PEER_REFUSED)
            return sock

    return PeerCheckedConnection


class _PeerCheckingAdapter(HTTPAdapter):
    """A transport that refuses a connection to a non-public peer address."""

    def __init__(self, policy: OutboundPolicy):
        self._policy = policy
        super().__init__(max_retries=0)

    def init_poolmanager(self, connections, maxsize, block=False, **pool_kwargs):
        super().init_poolmanager(connections, maxsize, block=block, **pool_kwargs)
        policy = self._policy

        class CheckedHTTPPool(HTTPConnectionPool):
            ConnectionCls = _peer_checked(HTTPConnection, policy)

        class CheckedHTTPSPool(HTTPSConnectionPool):
            ConnectionCls = _peer_checked(HTTPSConnection, policy)

        self.poolmanager.pool_classes_by_scheme = {
            "http": CheckedHTTPPool,
            "https": CheckedHTTPSPool,
        }


def _checked_session(policy: OutboundPolicy) -> requests.Session:
    session = requests.Session()
    adapter = _PeerCheckingAdapter(policy)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def _proxy_for(session: requests.Session, url: str) -> str | None:
    """The proxy requests would use for ``url`` (HTTPS_PROXY, HTTP_PROXY,
    ALL_PROXY, honouring NO_PROXY), or None."""

    settings = session.merge_environment_settings(url, {}, None, None, None)
    return requests.utils.select_proxy(url, settings.get("proxies") or {})


_PROXY_WARNING_LOGGED = False


def _note_proxy(policy: OutboundPolicy) -> None:
    global _PROXY_WARNING_LOGGED
    policy.proxied_hops += 1
    if not _PROXY_WARNING_LOGGED:
        _PROXY_WARNING_LOGGED = True
        from logger import log

        log.warning(
            "Outbound deliveries use an HTTP proxy from the environment: "
            "redirects are still checked, but the connected-address "
            "(DNS rebinding) check runs at the proxy, not in Nowlert."
        )


def _uses_real_requests(http_client) -> bool:
    return http_client is requests and getattr(requests, "post", None) is requests.api.post


def _origin(url: str) -> tuple[str, str, int]:
    parts = urlsplit(url)
    scheme = parts.scheme.casefold()
    return scheme, str(parts.hostname or "").casefold(), parts.port or (443 if scheme == "https" else 80)


def _close(response) -> None:
    close = getattr(response, "close", None)
    if callable(close):
        try:
            close()
        except Exception:
            pass


def _rewind_files(files) -> None:
    """Send an uploaded file from its start on every hop (307/308 resend)."""

    for item in (files or {}).values():
        stream = item[1] if isinstance(item, tuple) and len(item) > 1 else item
        seek = getattr(stream, "seek", None)
        if callable(seek):
            try:
                seek(0)
            except (OSError, ValueError):
                pass


def outbound_request(
    http_client,
    url: str,
    *,
    policy: OutboundPolicy,
    method: str = "POST",
    headers: dict | None = None,
    max_redirects: int = MAXIMUM_REDIRECTS,
    same_origin_only: bool = False,
    **kwargs,
):
    """Send one delivery request, following only redirects that pass the policy.

    Returns the final ``requests`` response (or the test client's response).
    Raises :class:`OutboundRefused` for a refused redirect or peer address;
    transport errors propagate as usual. With ``same_origin_only`` (a generic
    webhook's custom transport) a redirect to another origin is refused, so
    its headers, body and signature never reach another host.
    """

    session = _checked_session(policy) if _uses_real_requests(http_client) else None
    try:
        current = url
        method = str(method or "POST").upper()
        headers = dict(headers or {})
        for hop in range(max_redirects + 1):
            if hop or policy.check_first_hop:
                if hop:
                    try:
                        policy.check_url(current)
                    except ValueError as error:
                        raise OutboundRefused("redirect_refused", str(error)) from error
                policy.check_peer = True
            else:
                policy.check_peer = False
            policy.refused_peer = ""
            unchecked_hop = not policy.check_peer
            # Proxies stay supported. A proxied hop connects to the proxy, not
            # to the target, so the peer check cannot apply to it: the proxy
            # resolves the target. The URL and redirect checks above still
            # run on every hop (documented in docs/deployment.md).
            if session is not None and _proxy_for(session, current):
                _note_proxy(policy)
            _rewind_files(kwargs.get("files"))
            options = dict(kwargs, allow_redirects=False)
            if headers:
                options["headers"] = headers
            try:
                if session is not None:
                    response = session.request(method, current, **options)
                elif method == "POST":
                    response = http_client.post(current, **options)
                else:
                    response = http_client.request(method, current, **options)
            except requests.RequestException as error:
                if policy.refused_peer:
                    raise OutboundRefused("address_refused", _PEER_REFUSED) from error
                raise
            status = int(getattr(response, "status_code", 0) or 0)
            if status not in REDIRECT_STATUSES:
                return response
            location = str((getattr(response, "headers", None) or {}).get("Location") or "")
            if not location:
                return response
            _close(response)
            if session is not None and unchecked_hop:
                # A kept-alive connection from an unchecked hop (the YAML
                # operator's first hop) must not be reused for a checked hop:
                # start a new session so the next hop connects, and is
                # peer-checked, afresh.
                session.close()
                session = _checked_session(policy)
            if hop >= max_redirects:
                raise OutboundRefused("redirect_refused", _TOO_MANY)
            following = urljoin(current, location)
            if _origin(following) != _origin(current):
                if same_origin_only:
                    raise OutboundRefused("redirect_refused", _CROSS_ORIGIN)
                headers = {
                    name: value
                    for name, value in headers.items()
                    if name.casefold() not in _CREDENTIAL_HEADERS
                }
            if status in {301, 302, 303} and method not in {"GET", "HEAD"}:
                # The same method change as browsers and requests: the body
                # is not sent again.
                method = "GET"
                for key in ("json", "data", "files"):
                    kwargs.pop(key, None)
                headers = {
                    name: value
                    for name, value in headers.items()
                    if name.casefold() != "content-type"
                }
            current = following
        raise OutboundRefused("redirect_refused", _TOO_MANY)
    finally:
        if session is not None:
            session.close()


def yaml_webhook_post(url: str, **kwargs):
    """POST for the older YAML-configured Discord and Teams outputs.

    The operator configured these URLs in config.yaml, so the first hop is
    sent as before; every redirect hop and its connected address must be a
    credential-free https URL on a public address.
    """

    from logger import log

    policy = OutboundPolicy(check_first_hop=False)
    try:
        return outbound_request(requests, url, policy=policy, **kwargs)
    except OutboundRefused as error:
        log.error("Delivery stopped: %s (%s).", error.code, error)
        raise
