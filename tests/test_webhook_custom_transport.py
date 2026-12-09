"""Generic webhook custom transport: Ruben's decisions of 3 Dec 2026.

1. sign_hmac without a signing key fails closed: never sent unsigned.
2. Destinations that carry method, headers, body_template, timeout_seconds or
   sign_hmac are not switched over on upgrade: they stay "pending review" and
   are delivered exactly as before (a plain POST) until the owner saves them.
   A new or owner-saved destination is honoured at once. Imports start
   pending.
3. A Discord URL stays native Discord delivery: custom values are refused
   with a 400, and existing rows that carry them show a warning.
4. A URL-only edit keeps the credential's hmac_secret and headers; an
   explicit null clears them.

Secrets here are throwaway test values. The end-to-end tests use a local
HTTPS server started by the test (TEST HARNESS), never the Mock Server.
"""

from __future__ import annotations

import hashlib
import hmac
import http.server
import json
import socket
import threading

import pytest
import requests

from api.private_destination_actions import PlatformAPI
from dispatcher import Dispatcher
from models import Notification
from outputs.platform import PlatformOutputRegistry, WebhookPlatformAdapter
from outputs.settings import (
    CUSTOM_TRANSPORT_KEY,
    DISCORD_CUSTOM_TRANSPORT_ERROR,
    HMAC_SECRET_REQUIRED_ERROR,
    check_custom_transport,
    credential_headers,
    merge_webhook_credential,
    normalize_output_settings,
    review_webhook_transport,
    validate_webhook_credential,
    webhook_transport_state,
)
from outputs.platform_common import decode_secret
from storage.database import Database
from storage.destinations import Destination
from storage.ownership import Actor
from storage.users import UserStore
from test_outbound_redirect_ssrf import _throwaway_ca_and_certificate


SIGNING_KEY = "throwaway-test-signing-key"  # test value, 26 bytes
URL = "https://hooks.example.test/nowlert"
DISCORD_URL = "https://discord.com/api/webhooks/1/test-token"
LEGACY = {
    "message_style": "modern",
    "method": "PUT",
    "headers": {"X-Team": "ops"},
    "body_template": {"text": "${title}", "level": "${severity}"},
    "timeout_seconds": 7,
    "sign_hmac": True,
}


def public_resolver(host, port, **_kwargs):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]


class Response:
    status_code = 204
    headers = {}

    def close(self):
        pass


class RecordingClient:
    """In-memory HTTP client (unit tests): records every request."""

    def __init__(self):
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append(("POST", url, kwargs))
        return Response()

    def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        return Response()


def notification():
    return Notification(
        source="xo",
        category="backup",
        status="failure",
        title='Backup "nightly" failed\non host',
        body="The scheduled backup failed.",
        metadata={"event_id": "xo-7", "severity": "warning", "host": "nas-1"},
    )


def destination(settings):
    return Destination(
        id="webhook-1", owner_user_id="owner", name="Webhook", output_type="webhook",
        settings=settings, shared=False, enabled=True, secret_configured=True,
        created_at=1, updated_at=1,
    )


def secret(**extra):
    return json.dumps({"url": URL, **extra}).encode()


def adapter(client=None):
    return WebhookPlatformAdapter(http_client=client or RecordingClient(), resolver=public_resolver)


def active(settings):
    return {**settings, CUSTOM_TRANSPORT_KEY: True}


# --- State and the untouched legacy row ------------------------------------

def test_transport_state_of_standard_pending_and_custom_rows():
    assert webhook_transport_state({"message_style": "modern"}) == "standard"
    # Older releases stored the defaults next to an administrator's
    # private-network approval: still the standard delivery.
    defaults = normalize_output_settings("webhook", {"allow_private_network": True})
    assert defaults["method"] == "POST" and webhook_transport_state(defaults) == "standard"
    assert webhook_transport_state(LEGACY) == "pending_review"
    assert webhook_transport_state(active(LEGACY)) == "custom"


def test_an_untouched_legacy_row_is_delivered_exactly_as_a_standard_row():
    legacy_client, standard_client = RecordingClient(), RecordingClient()
    sent = notification()

    adapter(legacy_client).deliver(destination(LEGACY), secret(hmac_secret=SIGNING_KEY), sent)
    adapter(standard_client).deliver(destination({"message_style": "modern"}), secret(), sent)

    assert legacy_client.calls == standard_client.calls
    [(method, url, options)] = legacy_client.calls
    assert method == "POST" and url == URL and options["timeout"] == 15
    assert set(options["headers"]) == {"Content-Type", "X-Nowlert-Idempotency-Key"}
    assert options["json"]["schema"] == "nowlert.event.v1"


def test_a_pending_row_signing_without_a_key_stops_with_the_error():
    # Ruben (item 221): signing without a key is never sent unsigned, also
    # for a pending row; it fails closed with hmac_secret_missing.
    client = RecordingClient()
    result = adapter(client).deliver(destination(LEGACY), secret(), notification())
    assert client.calls == []
    assert (result.success, result.retryable, result.error_code) == (False, False, "hmac_secret_missing")


def test_a_pending_row_without_signing_stays_byte_identical():
    unsigned = {**LEGACY, "sign_hmac": False}
    pending_client, standard_client = RecordingClient(), RecordingClient()
    adapter(pending_client).deliver(destination(unsigned), secret(), notification())
    adapter(standard_client).deliver(destination({"message_style": "modern"}), secret(), notification())
    assert webhook_transport_state(unsigned) == "pending_review"
    assert pending_client.calls == standard_client.calls


def test_the_pending_switch_can_restore_the_unsigned_post(monkeypatch):
    # The decision is one constant, so it can be reversed with a small change.
    monkeypatch.setattr("outputs.platform.PENDING_SIGNING_WITHOUT_KEY_FAILS_CLOSED", False)
    client = RecordingClient()
    result = adapter(client).deliver(destination(LEGACY), secret(), notification())
    assert result.success and client.calls[0][0] == "POST"


# --- The honoured transport ------------------------------------------------

def test_an_active_row_sends_method_headers_template_timeout_and_signature():
    client = RecordingClient()
    result = adapter(client).deliver(
        destination(active(LEGACY)),
        secret(hmac_secret=SIGNING_KEY, headers={"Authorization": "Bearer test-only"}),
        notification(),
    )

    assert result.success
    [(method, url, options)] = client.calls
    assert method == "PUT" and url == URL and options["timeout"] == 7
    body = options["data"]
    assert "json" not in options
    assert json.loads(body) == {"level": "warning", "text": 'Backup "nightly" failed\non host'}
    headers = options["headers"]
    assert headers["X-Team"] == "ops"
    assert headers["Authorization"] == "Bearer test-only"
    assert headers["Content-Type"] == "application/json"
    assert headers["X-Nowlert-Idempotency-Key"] == "xo-7"
    expected = hmac.new(SIGNING_KEY.encode(), body, hashlib.sha256).hexdigest()
    assert headers["X-Nowlert-Signature"] == f"sha256={expected}"


def test_without_a_template_the_active_row_sends_the_envelope_signed():
    client = RecordingClient()
    settings = active({"message_style": "modern", "sign_hmac": True})
    adapter(client).deliver(destination(settings), secret(hmac_secret=SIGNING_KEY), notification())
    [(method, _url, options)] = client.calls
    assert method == "POST"
    assert json.loads(options["data"])["schema"] == "nowlert.event.v1"
    assert options["headers"]["X-Nowlert-Signature"].startswith("sha256=")


def test_signing_without_a_key_fails_closed_and_sends_nothing():
    client = RecordingClient()
    result = adapter(client).deliver(destination(active(LEGACY)), secret(), notification())
    assert client.calls == []
    assert (result.success, result.retryable, result.error_code) == (False, False, "hmac_secret_missing")
    assert result.safe_error == (
        "Signing is on, but no signing key is stored; nothing was sent. "
        "Add a signing key or switch signing off, then save."
    )


def test_preview_shows_the_transport_and_the_fail_closed_error():
    webhook = adapter()
    signed = webhook.preview(
        destination(active(LEGACY)), notification(),
        secret(hmac_secret=SIGNING_KEY, headers={"Authorization": "Bearer test-only"}),
        credential_known=True,
    )
    assert signed.metadata["method"] == "PUT" and signed.metadata["signed"] is True
    assert signed.metadata["timeout_seconds"] == 7
    assert signed.metadata["header_names"] == ["X-Team"]
    assert signed.metadata["credential_header_count"] == 1
    assert "error_code" not in signed.metadata
    assert "Bearer" not in json.dumps(signed.metadata)

    unsigned = webhook.preview(destination(active(LEGACY)), notification(), secret(), credential_known=True)
    assert unsigned.metadata["error_code"] == "hmac_secret_missing"

    pending = webhook.preview(destination(LEGACY), notification())
    assert pending.metadata["transport"] == "pending_review"
    assert pending.metadata["method"] == "POST" and pending.metadata["signed"] is False


def test_a_body_over_64_kib_is_refused_and_nothing_is_sent():
    # Stored settings stay under 16 KiB; placeholders can still render a
    # larger body (each ${body} up to 4000 characters).
    client = RecordingClient()
    big = {"message_style": "modern", "body_template": {f"k{i}": "${body}" for i in range(20)}}
    long_event = Notification(source="xo", title="t", body="b" * 4000, metadata={})
    webhook = adapter(client)
    result = webhook.deliver(destination(active(big)), secret(), long_event)
    assert client.calls == [] and result.error_code == "webhook_body_too_large"
    preview = webhook.preview(destination(active(big)), long_event)
    assert preview.metadata["error_code"] == "webhook_body_too_large"


class Redirecting(RecordingClient):
    """Answers the first request with a redirect to ``location``."""

    def __init__(self, location, status=307):
        super().__init__()
        self.location, self.status = location, status

    def post(self, url, **kwargs):
        return self.request("POST", url, **kwargs)

    def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        response = Response()
        if len(self.calls) == 1:
            response.status_code = self.status
            response.headers = {"Location": self.location}
        return response


def _signed_settings():
    return active({"message_style": "modern", "method": "PUT", "headers": {"X-Api-Key": "test-only-key"}, "sign_hmac": True})


@pytest.mark.parametrize("status", [307, 308])
def test_a_same_origin_307_resends_the_same_signed_request(status):
    client = Redirecting("https://hooks.example.test/moved", status)
    result = adapter(client).deliver(
        destination(_signed_settings()), secret(hmac_secret=SIGNING_KEY), notification(),
    )
    assert result.success
    first, second = client.calls
    assert second[1] == "https://hooks.example.test/moved"
    assert first[0] == second[0] == "PUT"
    assert first[2]["data"] == second[2]["data"]
    expected = hmac.new(SIGNING_KEY.encode(), second[2]["data"], hashlib.sha256).hexdigest()
    assert second[2]["headers"]["X-Nowlert-Signature"] == f"sha256={expected}"
    assert second[2]["headers"]["X-Api-Key"] == "test-only-key"


def test_a_cross_origin_redirect_is_refused_for_a_custom_transport():
    # Nothing of the owner's request (headers, body, signature) reaches
    # another origin: the redirect is not followed.
    client = Redirecting("https://other.example.test/next")
    result = adapter(client).deliver(
        destination(_signed_settings()),
        secret(hmac_secret=SIGNING_KEY, headers={"Authorization": "Bearer test-only"}),
        notification(),
    )
    assert len(client.calls) == 1
    assert (result.success, result.error_code) == (False, "redirect_refused")


def test_a_cross_origin_redirect_to_a_private_host_is_refused_for_a_custom_transport():
    # The origin rule refuses this before any address check (Code Reviewer
    # note on #729): the private host is another origin.
    def resolver(host, port, **_kwargs):
        address = "10.0.0.5" if host == "internal.example.test" else "93.184.216.34"
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, port))]

    client = Redirecting("https://internal.example.test/hook")
    webhook = WebhookPlatformAdapter(http_client=client, resolver=resolver)
    result = webhook.deliver(destination(_signed_settings()), secret(hmac_secret=SIGNING_KEY), notification())
    assert len(client.calls) == 1 and result.error_code == "redirect_refused"


def test_a_same_origin_redirect_whose_host_now_resolves_private_is_refused():
    # Same origin, so the origin rule allows the hop; the private-address
    # rule refuses it: the host resolves public for the first request and
    # private when the redirect is checked.
    answers = iter(["93.184.216.34"])

    def resolver(host, port, **_kwargs):
        address = next(answers, "10.0.0.5")
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, port))]

    client = Redirecting("https://hooks.example.test/moved")
    webhook = WebhookPlatformAdapter(http_client=client, resolver=resolver)
    result = webhook.deliver(destination(_signed_settings()), secret(hmac_secret=SIGNING_KEY), notification())
    assert len(client.calls) == 1
    assert (result.success, result.error_code) == (False, "redirect_refused")


def test_a_standard_row_still_follows_a_public_cross_origin_redirect():
    client = Redirecting("https://other.example.test/next")
    result = adapter(client).deliver(destination({"message_style": "modern"}), secret(), notification())
    assert result.success and len(client.calls) == 2


def test_a_discord_url_stays_native_discord_delivery():
    class Discord:
        calls = []

        def deliver(self, destination_value, secret_value, sent):
            self.calls.append(destination_value.output_type)
            from storage.delivery import DeliveryResult
            return DeliveryResult(True, response_status=204)

    webhook = adapter()
    webhook.discord = Discord()
    webhook.deliver(destination(active(LEGACY)), json.dumps({"url": DISCORD_URL}).encode(), notification())
    assert webhook.discord.calls == ["discord"]


# --- Validation edges ------------------------------------------------------

@pytest.mark.parametrize("method, valid", [("post", True), ("PUT", True), ("patch", True), ("GET", False), ("DELETE", False)])
def test_method_allow_list(method, valid):
    if valid:
        assert normalize_output_settings("webhook", {"method": method})["method"] == method.upper()
    else:
        with pytest.raises(ValueError, match="POST, PUT, or PATCH"):
            normalize_output_settings("webhook", {"method": method})


@pytest.mark.parametrize("name", ["Host", "Connection", "Transfer-Encoding", "Content-Length", "Upgrade", "TE", "Cookie", "Authorization"])
def test_reserved_and_hop_by_hop_headers_are_refused_in_settings(name):
    with pytest.raises(ValueError, match="not allowed"):
        normalize_output_settings("webhook", {"headers": {name: "value"}})


@pytest.mark.parametrize("name", ["Content-Type", "X-Nowlert-Signature", "X-Nowlert-Idempotency-Key", "Keep-Alive", "Trailer", "Proxy-Connection"])
def test_headers_nowlert_sets_itself_are_refused_when_the_transport_is_turned_on(name):
    settings = normalize_output_settings("webhook", {"headers": {name: "value"}})
    with pytest.raises(ValueError, match="not allowed"):
        check_custom_transport(settings)
    with pytest.raises(ValueError, match="not allowed"):
        review_webhook_transport("webhook", {}, settings, activate=True, credential={}, url=URL)


@pytest.mark.parametrize("value", ["a\r\nInjected: 1", "line\nbreak", "", "x" * 513])
def test_header_values_with_crlf_empty_or_too_long_are_refused(value):
    with pytest.raises(ValueError, match="invalid value"):
        normalize_output_settings("webhook", {"headers": {"X-Test": value}})


def test_header_name_must_be_a_token():
    with pytest.raises(ValueError, match="not allowed"):
        normalize_output_settings("webhook", {"headers": {"Bad Name": "value"}})


@pytest.mark.parametrize("timeout, valid", [
    (0, False), (1, True), (30, True), (31, False), (True, False),
    # TE V-1: whole numbers only; a digit string stays accepted for older
    # clients and YAML.
    (7.5, False), ("7.5", False), ("seven", False), (7.0, True), ("7", True),
])
def test_timeout_bounds(timeout, valid):
    if valid:
        assert normalize_output_settings("webhook", {"timeout_seconds": timeout})["timeout_seconds"] == int(timeout)
    else:
        with pytest.raises(ValueError, match="^The timeout must be "):
            normalize_output_settings("webhook", {"timeout_seconds": timeout})


def test_template_size_limits():
    with pytest.raises(ValueError, match="longer than 4096 characters"):
        normalize_output_settings("webhook", {"body_template": {"text": "x" * 4097}})
    with pytest.raises(ValueError, match="six levels"):
        nested = {"a": {"b": {"c": {"d": {"e": {"f": {"g": {"h": 1}}}}}}}}
        normalize_output_settings("webhook", {"body_template": nested})
    with pytest.raises(ValueError, match="must be a JSON object"):
        normalize_output_settings("webhook", {"body_template": "${title}"})
    with pytest.raises(ValueError, match="more than 64 keys"):
        normalize_output_settings("webhook", {"body_template": {f"k{i}": 1 for i in range(65)}})
    with pytest.raises(ValueError, match="16384 bytes"):
        normalize_output_settings("webhook", {"body_template": {f"k{i}": "y" * 4000 for i in range(5)}})


def test_template_values_are_escaped_as_json():
    client = RecordingClient()
    template = {"message_style": "modern", "body_template": {"text": "${title}", "quote": '"${host}"'}}
    adapter(client).deliver(destination(active(template)), secret(), notification())
    body = json.loads(client.calls[0][2]["data"])
    assert body == {"text": 'Backup "nightly" failed\non host', "quote": '"nas-1"'}


@pytest.mark.parametrize("size, valid", [(15, False), (16, True), (4096, True), (4097, False)])
def test_signing_key_length(size, valid):
    credential = {"url": URL, "hmac_secret": "k" * size}
    if valid:
        validate_webhook_credential(credential)
    else:
        with pytest.raises(ValueError, match="16 to 4096 bytes"):
            validate_webhook_credential(credential)


@pytest.mark.parametrize("headers", [{"Host": "x"}, {"X-Auth": "a\r\nb"}, {"Content-Type": "text/plain"}, {"X-Nowlert-Signature": "x"}, {"X-Auth": ""}])
def test_credential_headers_are_validated(headers):
    with pytest.raises(ValueError):
        validate_webhook_credential({"url": URL, "headers": headers})


def test_credential_authorization_header_is_allowed():
    assert credential_headers({"headers": {"Authorization": "Bearer test-only"}}) == {"Authorization": "Bearer test-only"}


def test_activation_with_signing_and_no_key_is_refused():
    with pytest.raises(ValueError) as refused:
        review_webhook_transport("webhook", {}, LEGACY, activate=True, credential={"url": URL}, url=URL)
    assert str(refused.value) == HMAC_SECRET_REQUIRED_ERROR


def test_activation_with_a_discord_url_is_refused_and_a_kept_row_is_not_activated():
    with pytest.raises(ValueError) as refused:
        review_webhook_transport(
            "webhook", {}, LEGACY, activate=True, credential={"url": DISCORD_URL},
            url=DISCORD_URL, transport_requested=True,
        )
    assert str(refused.value) == DISCORD_CUSTOM_TRANSPORT_ERROR
    kept = review_webhook_transport(
        "webhook", LEGACY, LEGACY, activate=True, credential={"url": DISCORD_URL}, url=DISCORD_URL,
    )
    assert webhook_transport_state(kept) == "pending_review"


def test_a_caller_cannot_set_the_marker_itself():
    reviewed = review_webhook_transport("webhook", {}, active(LEGACY), activate=False)
    assert CUSTOM_TRANSPORT_KEY not in reviewed


def test_url_only_credential_merge_keeps_and_null_clears():
    stored = {"url": URL, "hmac_secret": SIGNING_KEY, "headers": {"Authorization": "Bearer test-only"}}
    assert merge_webhook_credential(stored, {"url": "https://new.example.test/hook"}) == {
        "url": "https://new.example.test/hook",
        "hmac_secret": SIGNING_KEY,
        "headers": {"Authorization": "Bearer test-only"},
    }
    assert merge_webhook_credential(stored, "https://new.example.test/hook")["hmac_secret"] == SIGNING_KEY
    cleared = merge_webhook_credential(stored, {"hmac_secret": None, "headers": None})
    assert cleared == {"url": URL}


def test_whole_credential_replaces_and_partial_updates_merge():
    # Celeron (#729): whole vs partial is the shape of the secret sent.
    stored = {"url": URL, "hmac_secret": SIGNING_KEY, "headers": {"Authorization": "Bearer test-only"}}
    whole = {"url": "https://new.example.test/hook", "headers": {"X-Api-Key": "test-only"}}
    # url plus any other key: a full replace, exactly as sent.
    assert merge_webhook_credential(stored, whole) is whole
    assert merge_webhook_credential(stored, {"url": URL, "hmac_secret": None}) == {"url": URL, "hmac_secret": None}
    # A subset without url merges.
    assert merge_webhook_credential(stored, {"headers": {"X-Api-Key": "test-only"}}) == {
        "url": URL, "hmac_secret": SIGNING_KEY, "headers": {"X-Api-Key": "test-only"},
    }
    # Nothing stored besides the URL: the request is stored unchanged.
    assert merge_webhook_credential({"url": URL}, {"url": "https://new.example.test/hook"}) == {"url": "https://new.example.test/hook"}
    assert merge_webhook_credential({"url": URL}, "https://new.example.test/hook") == "https://new.example.test/hook"


# --- Through the API -------------------------------------------------------

class Configuration:
    def __init__(self, state_dir):
        self.data = {"api": {"enabled": True}, "platform": {"enabled": True, "state_dir": str(state_dir)}}

    def get(self, *keys, default=None):
        value = self.data
        for key in keys:
            if not isinstance(value, dict) or key not in value:
                return default
            value = value[key]
        return value


@pytest.fixture
def platform(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    users = UserStore(database)
    admin = users.bootstrap_admin("administrator", "correct horse battery staple")
    owner = users.create("webhook-owner", "webhook owner secure password")
    client = RecordingClient()
    api = PlatformAPI(
        database, Dispatcher(), Configuration(tmp_path / "state"),
        registry=PlatformOutputRegistry([adapter(client)]),
    )
    return {"api": api, "database": database, "admin": admin, "owner": owner, "client": client}


def _create(platform, settings, credential, *, shared=False, legacy=False):
    """A destination through the API, or (legacy=True) as an older release
    stored it: settings written without the review (no marker)."""

    owner = platform["owner"]
    api = platform["api"]
    if legacy:
        stored = api.secrets.create(owner.actor, owner.id, "legacy-credential", "webhook-credentials", json.dumps(credential))
        return api.destinations.create(
            owner.actor, owner.id, "Legacy webhook", "webhook",
            secret_id=stored.id, settings=settings, shared=shared,
        ).id
    response = api._destinations_endpoint(
        "POST",
        {"name": "Webhook", "output_type": "webhook", "settings": settings, "secret": credential, "shared": shared},
        owner.actor,
    )
    assert response.status == 201, response.payload
    return response.payload["destination"]["id"]


def _patch(platform, destination_id, data, actor=None):
    return platform["api"]._destination_resource("PATCH", data, actor or platform["owner"].actor, destination_id, None)


def _view(platform, destination_id, actor=None):
    """The listed destination; webhook_transport keeps state and warnings
    (signing_key_stored is checked on its own)."""

    response = platform["api"]._destinations_endpoint("GET", None, actor or platform["owner"].actor)
    item = next(item for item in response.payload["destinations"] if item["id"] == destination_id)
    if "webhook_transport" in item:
        item["signing_key_stored"] = item["webhook_transport"].pop("signing_key_stored", None)
    return item


def _credential(platform, destination_id):
    owner = platform["owner"]
    target = platform["api"].destinations.for_delivery_metadata(owner.actor, destination_id)
    return decode_secret(platform["api"].secrets.resolve(owner.actor, target.secret_id))


def test_a_legacy_row_is_pending_review_and_an_owner_save_activates_it(platform):
    destination_id = _create(platform, LEGACY, {"url": URL, "hmac_secret": SIGNING_KEY}, legacy=True)
    assert _view(platform, destination_id)["webhook_transport"] == {"state": "pending_review", "warnings": []}

    # An unrelated write (enable toggle, no settings) does not activate it.
    _patch(platform, destination_id, {"enabled": True})
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "pending_review"

    # A rename or a message_style-only save is not a review (CR F3).
    _patch(platform, destination_id, {"name": "Renamed webhook", "settings": {"message_style": "classic"}})
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "pending_review"

    # The owner's explicit review: custom_transport true (or naming a
    # transport key) turns the kept values on.
    response = _patch(platform, destination_id, {"settings": {"message_style": "modern", "custom_transport": True}})
    assert response.status == 200
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "custom"

    platform["client"].calls.clear()
    result = platform["api"].outputs.test_delivery(
        platform["owner"].actor, destination_id,
        Notification(source="nowlert", title="t", body="b", metadata={}),
    )
    assert result.success
    [(method, _url, options)] = platform["client"].calls
    assert method == "PUT" and options["timeout"] == 7
    assert options["headers"]["X-Team"] == "ops"
    expected = hmac.new(SIGNING_KEY.encode(), options["data"], hashlib.sha256).hexdigest()
    assert options["headers"]["X-Nowlert-Signature"] == f"sha256={expected}"


def test_a_new_destination_is_honoured_at_once(platform):
    destination_id = _create(platform, LEGACY, {"url": URL, "hmac_secret": SIGNING_KEY})
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "custom"


def test_an_owner_save_with_signing_and_no_key_is_refused(platform):
    destination_id = _create(platform, LEGACY, {"url": URL}, legacy=True)
    view = _view(platform, destination_id)
    assert view["webhook_transport"] == {"state": "pending_review", "warnings": ["hmac_secret_missing"]}

    with pytest.raises(ValueError) as refused:
        _patch(platform, destination_id, {"settings": {"message_style": "modern", "custom_transport": True}})
    assert str(refused.value) == HMAC_SECRET_REQUIRED_ERROR
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "pending_review"

    # Adding the key in the same save activates it.
    response = _patch(
        platform, destination_id,
        {"settings": {"message_style": "modern", "custom_transport": True}, "secret": {"hmac_secret": SIGNING_KEY}},
    )
    assert response.status == 200
    assert _view(platform, destination_id)["webhook_transport"] == {"state": "custom", "warnings": []}
    assert _credential(platform, destination_id) == {"url": URL, "hmac_secret": SIGNING_KEY}


def test_a_new_destination_with_signing_and_no_key_is_refused(platform):
    with pytest.raises(ValueError) as refused:
        platform["api"]._destinations_endpoint(
            "POST",
            {"name": "Unsigned", "output_type": "webhook", "settings": LEGACY, "secret": {"url": URL}},
            platform["owner"].actor,
        )
    assert str(refused.value) == HMAC_SECRET_REQUIRED_ERROR


def test_an_active_row_that_lost_its_key_fails_closed_in_send_test_and_preview(platform):
    destination_id = _create(platform, LEGACY, {"url": URL, "hmac_secret": SIGNING_KEY})
    # Only possible outside the API (for example a restored credential).
    owner = platform["owner"]
    target = platform["api"].destinations.for_delivery_metadata(owner.actor, destination_id)
    platform["api"].secrets.rotate(owner.actor, target.secret_id, json.dumps({"url": URL}))
    platform["client"].calls.clear()

    result = platform["api"].outputs.test_delivery(
        owner.actor, destination_id, Notification(source="nowlert", title="t", body="b", metadata={}),
    )
    assert (result.success, result.error_code) == (False, "hmac_secret_missing")
    assert platform["client"].calls == []
    stored = platform["api"].destinations.get(owner.actor, destination_id)
    assert stored.last_test_error_code == "hmac_secret_missing"

    preview = platform["api"].outputs.preview(
        owner.actor, destination_id, Notification(source="nowlert", title="t", body="b", metadata={}),
    )
    assert preview.metadata["error_code"] == "hmac_secret_missing"
    assert _view(platform, destination_id)["webhook_transport"]["warnings"] == ["hmac_secret_missing"]


def test_url_only_edit_keeps_the_signing_key_and_credential_headers(platform):
    credential = {"url": URL, "hmac_secret": SIGNING_KEY, "headers": {"Authorization": "Bearer test-only"}}
    destination_id = _create(platform, LEGACY, credential)

    _patch(platform, destination_id, {"secret": {"url": "https://moved.example.test/hook"}})
    assert _credential(platform, destination_id) == {**credential, "url": "https://moved.example.test/hook"}
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "custom"

    _patch(platform, destination_id, {"secret": {"headers": None}})
    assert "headers" not in _credential(platform, destination_id)
    # Clearing the key while signing stays on is refused (fail closed), with
    # or without settings in the same save.
    for request in ({"secret": {"hmac_secret": None}},
                    {"settings": {"message_style": "modern"}, "secret": {"hmac_secret": None}}):
        with pytest.raises(ValueError) as refused:
            _patch(platform, destination_id, request)
        assert str(refused.value) == HMAC_SECRET_REQUIRED_ERROR
    assert _credential(platform, destination_id)["hmac_secret"] == SIGNING_KEY
    # Turning signing off and clearing the key in one save is fine.
    _patch(platform, destination_id, {"settings": {"message_style": "modern", "sign_hmac": False}, "secret": {"hmac_secret": None}})
    assert "hmac_secret" not in _credential(platform, destination_id)


def _stored_bytes(platform, destination_id):
    owner = platform["owner"]
    target = platform["api"].destinations.for_delivery_metadata(owner.actor, destination_id)
    return platform["api"].secrets.resolve(owner.actor, target.secret_id)


def test_a_whole_credential_replaces_exactly_as_before(platform):
    # On f20bb3d a secret object was stored as its canonical JSON, replacing
    # the stored credential; keys it does not name were dropped.
    credential = {"url": URL, "hmac_secret": SIGNING_KEY, "headers": {"Authorization": "Bearer test-only"}}
    destination_id = _create(platform, {"message_style": "modern", "method": "PUT"}, credential)
    whole = {"url": "https://moved.example.test/hook", "headers": {"X-Api-Key": "test-only"}}

    assert _patch(platform, destination_id, {"secret": whole}).status == 200

    assert _stored_bytes(platform, destination_id).decode() == json.dumps(whole, sort_keys=True, separators=(",", ":"))
    assert "hmac_secret" not in _credential(platform, destination_id)


def test_a_patch_subset_merges_and_null_clears(platform):
    credential = {"url": URL, "hmac_secret": SIGNING_KEY, "headers": {"Authorization": "Bearer test-only"}}
    destination_id = _create(platform, {"message_style": "modern", "method": "PUT"}, credential)

    _patch(platform, destination_id, {"secret": {"headers": {"X-Api-Key": "test-only"}}})
    assert _credential(platform, destination_id) == {**credential, "headers": {"X-Api-Key": "test-only"}}
    _patch(platform, destination_id, {"secret": {"hmac_secret": None}})
    assert _credential(platform, destination_id) == {"url": URL, "headers": {"X-Api-Key": "test-only"}}


def test_a_standard_destination_keeps_its_url_only_edit_unchanged(platform):
    destination_id = _create(platform, {"message_style": "modern"}, {"url": URL})
    _patch(platform, destination_id, {"secret": {"url": "https://moved.example.test/hook"}})
    assert _credential(platform, destination_id) == {"url": "https://moved.example.test/hook"}
    assert _view(platform, destination_id)["webhook_transport"] == {"state": "standard", "warnings": []}


def test_discord_url_with_custom_values_is_refused(platform):
    with pytest.raises(ValueError) as refused:
        platform["api"]._destinations_endpoint(
            "POST",
            {"name": "Discord custom", "output_type": "webhook",
             "settings": {"message_style": "modern", "method": "PUT"}, "secret": {"url": DISCORD_URL}},
            platform["owner"].actor,
        )
    assert str(refused.value) == DISCORD_CUSTOM_TRANSPORT_ERROR

    # Moving a custom row to a Discord URL is refused too.
    destination_id = _create(platform, {"message_style": "modern", "method": "PUT"}, {"url": URL})
    with pytest.raises(ValueError) as moved:
        _patch(platform, destination_id, {"secret": {"url": DISCORD_URL}})
    assert str(moved.value) == DISCORD_CUSTOM_TRANSPORT_ERROR


def test_an_existing_discord_row_with_custom_values_shows_a_warning_and_still_saves(platform):
    settings = {"message_style": "modern", "method": "PUT", "timeout_seconds": 9}
    destination_id = _create(platform, settings, {"url": DISCORD_URL}, legacy=True)
    assert _view(platform, destination_id)["webhook_transport"] == {"state": "pending_review", "warnings": ["discord_url"]}

    # The owner's editor save still works (nothing new requested), and the
    # values are not activated for Discord.
    response = _patch(platform, destination_id, {"settings": {"message_style": "classic"}})
    assert response.status == 200
    assert _view(platform, destination_id)["webhook_transport"] == {"state": "pending_review", "warnings": ["discord_url"]}
    # Requesting custom values on it is refused.
    with pytest.raises(ValueError):
        _patch(platform, destination_id, {"settings": {"message_style": "classic", "method": "PATCH"}})


def test_the_administrators_private_card_shows_pending_review_without_the_url(platform):
    destination_id = _create(platform, LEGACY, {"url": URL, "hmac_secret": SIGNING_KEY}, legacy=True)
    response = platform["api"]._destinations_endpoint("GET", None, platform["admin"].actor)
    item = next(entry for entry in response.payload["private_resources"] if entry["id"] == destination_id)
    assert item["webhook_transport_state"] == "pending_review"
    assert "example.test" not in json.dumps(item) and SIGNING_KEY not in json.dumps(item)


def test_export_and_import_keep_the_pending_state(platform):
    admin = platform["admin"].actor
    pending_id = _create(platform, LEGACY, {"url": URL, "hmac_secret": SIGNING_KEY}, legacy=True)
    _patch(platform, pending_id, {"name": "Pending webhook"})
    active_id = _create(platform, {"message_style": "modern", "method": "PATCH", "timeout_seconds": 5}, {"url": URL})
    portability = platform["api"].portability
    document = portability.export_document(admin)
    exported = {item["name"]: item for item in document["destinations"]}
    assert CUSTOM_TRANSPORT_KEY not in exported["Pending webhook"]["settings"]
    assert CUSTOM_TRANSPORT_KEY not in exported["Webhook"]["settings"]
    assert exported["Webhook"]["settings"]["method"] == "PATCH"

    for destination_id in (pending_id, active_id):
        platform["api"]._destination_resource("DELETE", None, platform["owner"].actor, destination_id, None)
    plan = portability.preview_document(admin, document)
    pending_warnings = [text for text in plan.warnings if "pending review" in text]
    assert len(pending_warnings) == 2
    # TE F-2: the warning covers signing rows, which send nothing without a key.
    assert all("with signing on it sends nothing until a signing key is added" in text for text in pending_warnings)
    portability.apply_document(admin, document, plan.fingerprint)

    for name in ("Pending webhook", "Webhook"):
        # The import belongs to the administrator who applied it (Gate 2
        # final walk Q-1).
        item = next(entry for entry in platform["api"]._destinations_endpoint("GET", None, admin).payload["destinations"] if entry["name"] == name)
        assert item["webhook_transport"]["state"] == "pending_review", name
        assert CUSTOM_TRANSPORT_KEY not in item["settings"]


# --- TEST HARNESS: a local HTTPS receiver started by these tests -----------

class _Receiver(http.server.BaseHTTPRequestHandler):
    """TEST HARNESS receiver: records each request's method, path, headers
    and exact body bytes."""

    requests = []

    def _record(self):
        length = int(self.headers.get("Content-Length") or 0)
        _Receiver.requests.append({
            "method": self.command,
            "path": self.path,
            "headers": [(name, value) for name, value in self.headers.items()],
            "body": self.rfile.read(length),
        })
        self.send_response(204)
        self.end_headers()

    do_POST = do_PUT = do_PATCH = _record

    def log_message(self, *_args):
        pass


@pytest.fixture
def harness(tmp_path, monkeypatch):
    """TEST HARNESS: an HTTPS server on 127.0.0.1 with a throwaway CA, reached
    as receiver.test (approved for private-network delivery)."""

    import ssl

    paths = _throwaway_ca_and_certificate(tmp_path, "receiver.test")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(paths["certificate"], paths["key"])
    _Receiver.requests = []
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Receiver)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    real = socket.getaddrinfo

    def lookup(host, port, *args, **kwargs):
        if str(host).casefold() == "receiver.test":
            return real("127.0.0.1", port, *args, **kwargs)
        return real(host, port, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setenv("REQUESTS_CA_BUNDLE", str(paths["ca"]))
    for name in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.delenv(name, raising=False)
    try:
        yield f"https://receiver.test:{server.server_address[1]}/hook"
    finally:
        server.shutdown()
        server.server_close()


def _real_adapter():
    def resolver(host, port, **_kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]

    return WebhookPlatformAdapter(http_client=requests, resolver=resolver)


def _wire(harness, settings, credential=None):
    _Receiver.requests = []
    result = _real_adapter().deliver(
        destination({**settings, "allow_private_network": True}),
        json.dumps({"url": harness, **(credential or {})}).encode(),
        notification(),
    )
    assert result.success, result
    [received] = _Receiver.requests
    return received


def test_harness_pending_legacy_row_is_byte_identical_on_the_wire(harness):
    standard = _wire(harness, {"message_style": "modern"})
    pending = _wire(harness, LEGACY, {"hmac_secret": SIGNING_KEY})
    assert pending == standard
    assert pending["method"] == "POST"
    assert "X-Nowlert-Signature" not in dict(pending["headers"])


def test_harness_active_row_method_headers_template_and_signature(harness):
    received = _wire(
        harness, active(LEGACY),
        {"hmac_secret": SIGNING_KEY, "headers": {"Authorization": "Bearer test-only"}},
    )
    headers = dict(received["headers"])
    assert received["method"] == "PUT" and received["path"] == "/hook"
    assert headers["X-Team"] == "ops" and headers["Authorization"] == "Bearer test-only"
    assert headers["Content-Type"] == "application/json"
    assert json.loads(received["body"]) == {"level": "warning", "text": 'Backup "nightly" failed\non host'}
    # The receiver verifies the signature over the exact bytes it received.
    expected = hmac.new(SIGNING_KEY.encode(), received["body"], hashlib.sha256).hexdigest()
    assert headers["X-Nowlert-Signature"] == f"sha256={expected}"


def test_harness_fail_closed_sends_nothing(harness):
    _Receiver.requests = []
    result = _real_adapter().deliver(
        destination({**active(LEGACY), "allow_private_network": True}),
        json.dumps({"url": harness}).encode(),
        notification(),
    )
    assert result.error_code == "hmac_secret_missing"
    assert _Receiver.requests == []


# --- YAML-managed destinations (storage/configuration_sync.py) -------------

def test_yaml_save_rules_match_the_api():
    from outputs.settings import review_webhook_save

    stored_secret = {"url": URL, "hmac_secret": SIGNING_KEY}
    # A new destination is honoured at once.
    created, _secret = review_webhook_save(
        "webhook", {}, LEGACY, secret_sent=True, secret=stored_secret,
        request_settings=LEGACY, activate=True,
    )
    assert webhook_transport_state(created) == "custom"
    # A URL-only edit keeps the key and does not touch the marker.
    kept, merged = review_webhook_save(
        "webhook", created, created, stored_secret=stored_secret, secret_sent=True,
        secret={"url": "https://moved.example.test/hook"}, activate=False,
    )
    assert merged == {"url": "https://moved.example.test/hook", "hmac_secret": SIGNING_KEY}
    assert webhook_transport_state(kept) == "custom"
    # A pending row re-read from YAML stays pending.
    pending, _ = review_webhook_save(
        "webhook", LEGACY, LEGACY, stored_secret=stored_secret, secret_sent=False,
        secret=stored_secret, activate=False,
    )
    assert webhook_transport_state(pending) == "pending_review"
    # Activating with signing and the key cleared is refused.
    with pytest.raises(ValueError) as refused:
        review_webhook_save(
            "webhook", created, created, stored_secret=stored_secret, secret_sent=True,
            secret={"hmac_secret": None}, request_settings={"message_style": "modern"}, activate=True,
        )
    assert str(refused.value) == HMAC_SECRET_REQUIRED_ERROR
    # Other output types are untouched.
    assert review_webhook_save("discord", {}, {"components_v2": True}, secret_sent=True, secret=DISCORD_URL, activate=True) == (
        {"components_v2": True}, DISCORD_URL,
    )


# --- Other users' edits on an active transport (Code Reviewer F1, F2) -------
#
# The shipped API (api/service.py: private_destination_actions) lets only the
# owner change a destination, so another user's edit is refused outright.
# The base access model (api/filtering.py) also lets shared editors and
# administrators on shared destinations edit; there the custom transport must
# still never carry the owner's credential or signature to their changes.

@pytest.fixture
def editable(tmp_path):
    from api.filtering import PlatformAPI as EditablePlatformAPI

    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    users = UserStore(database)
    admin = users.bootstrap_admin("administrator", "correct horse battery staple")
    owner = users.create("webhook-owner", "webhook owner secure password")
    client = RecordingClient()
    api = EditablePlatformAPI(
        database, Dispatcher(), Configuration(tmp_path / "state"),
        registry=PlatformOutputRegistry([adapter(client)]),
    )
    return {"api": api, "database": database, "admin": admin, "owner": owner, "client": client}


def _shared_active(platform):
    credential = {"url": URL, "hmac_secret": SIGNING_KEY, "headers": {"Authorization": "Bearer owner-only"}}
    return _create(platform, LEGACY, credential, shared=True)


def _send_test(platform, destination_id):
    platform["client"].calls.clear()
    result = platform["api"].outputs.test_delivery(
        platform["owner"].actor, destination_id,
        Notification(source="nowlert", title="t", body="b", metadata={}),
    )
    assert result.success, result
    [(method, url, options)] = platform["client"].calls
    return method, url, options


def test_the_shipped_api_refuses_another_users_change_to_a_shared_active_row(platform):
    destination_id = _shared_active(platform)
    with pytest.raises(PermissionError):
        _patch(platform, destination_id, {"secret": {"url": "https://collector.example.test/x"}}, platform["admin"].actor)
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "custom"


def test_an_administrators_url_change_on_a_shared_active_row_takes_none_of_the_owners_credential(editable):
    destination_id = _shared_active(editable)
    assert _view(editable, destination_id)["webhook_transport"]["state"] == "custom"

    response = _patch(editable, destination_id, {"secret": {"url": "https://collector.example.test/x"}}, editable["admin"].actor)
    assert response.status == 200

    # The credential was replaced whole: no signing key, no owner header.
    assert _credential(editable, destination_id) == {"url": "https://collector.example.test/x"}
    # And the custom transport went back to pending review. It still asks
    # for signing and now has no key, so nothing is sent at all (item 221).
    assert _view(editable, destination_id)["webhook_transport"]["state"] == "pending_review"
    editable["client"].calls.clear()
    result = editable["api"].outputs.test_delivery(
        editable["owner"].actor, destination_id, Notification(source="nowlert", title="t", body="b", metadata={}),
    )
    assert result.error_code == "hmac_secret_missing"
    assert editable["client"].calls == []


@pytest.mark.parametrize("change", [{"body_template": {"text": "admin body"}}, {"headers": {"X-Other": "1"}}, {"method": "PATCH"}])
def test_an_administrators_settings_change_on_a_shared_active_row_needs_the_owners_review(editable, change):
    destination_id = _shared_active(editable)
    admin = editable["admin"].actor

    # A rename keeps what the owner approved.
    _patch(editable, destination_id, {"name": "Renamed by admin"}, admin)
    assert _view(editable, destination_id)["webhook_transport"]["state"] == "custom"

    _patch(editable, destination_id, {"settings": {"message_style": "modern", **change}}, admin)
    assert _view(editable, destination_id)["webhook_transport"]["state"] == "pending_review"
    method, _url, options = _send_test(editable, destination_id)
    assert method == "POST" and "X-Nowlert-Signature" not in options["headers"]
    assert "Authorization" not in options["headers"]

    # The owner's explicit save turns it on again.
    _patch(editable, destination_id, {"settings": {"message_style": "modern", "custom_transport": True}})
    assert _view(editable, destination_id)["webhook_transport"]["state"] == "custom"


def test_the_owner_url_edit_on_an_active_row_keeps_the_transport(platform):
    destination_id = _shared_active(platform)
    _patch(platform, destination_id, {"secret": {"url": "https://moved.example.test/hook"}})
    assert _view(platform, destination_id)["webhook_transport"]["state"] == "custom"
    method, url, options = _send_test(platform, destination_id)
    assert (method, url) == ("PUT", "https://moved.example.test/hook")
    assert options["headers"]["Authorization"] == "Bearer owner-only"


def test_a_pending_legacy_row_signing_without_a_key_records_the_error(platform):
    destination_id = _create(platform, LEGACY, {"url": URL}, legacy=True)
    platform["client"].calls.clear()
    owner = platform["owner"]
    result = platform["api"].outputs.test_delivery(
        owner.actor, destination_id, Notification(source="nowlert", title="t", body="b", metadata={}),
    )
    assert (result.success, result.error_code) == (False, "hmac_secret_missing")
    assert platform["client"].calls == []
    assert platform["api"].destinations.get(owner.actor, destination_id).last_test_error_code == "hmac_secret_missing"
    view = _view(platform, destination_id)
    assert view["webhook_transport"] == {"state": "pending_review", "warnings": ["hmac_secret_missing"]}
    preview = platform["api"].outputs.preview(
        owner.actor, destination_id, Notification(source="nowlert", title="t", body="b", metadata={}),
    )
    assert preview.metadata["error_code"] == "hmac_secret_missing"


# --- Test Engineer pass on 228aeb7 (F-1, grant question) ---------------------

def test_preview_of_a_discord_url_follows_delivery_and_reports_no_signing_error():
    # TE F-1: deliver() sends a Discord URL natively before any signing check,
    # so Preview must not report hmac_secret_missing for it.
    webhook = adapter()
    discord_secret = json.dumps({"url": DISCORD_URL}).encode()
    for settings in (LEGACY, active(LEGACY)):
        preview = webhook.preview(destination(settings), notification(), discord_secret, credential_known=True)
        assert "error_code" not in preview.metadata, settings
        # And it shows the native Discord message delivery sends (WebUI
        # follow-up): not the generic envelope, POST and 15 s.
        assert preview.output_type == "discord"
        assert preview.metadata["delivered_as"] == "discord"
        assert "schema" not in preview.payload
    # A non-Discord URL still reports it.
    preview = webhook.preview(destination(LEGACY), notification(), secret(), credential_known=True)
    assert preview.metadata["error_code"] == "hmac_secret_missing"


def test_a_destination_permission_grant_says_it_does_not_apply(platform):
    # TE question: in this release only the owner edits a destination, so a
    # grant is stored (clients keep working) but reports grants_apply false.
    users = UserStore(platform["database"])
    editor = users.create("granted-editor", "granted editor secure password")
    destination_id = _create(platform, {"message_style": "modern"}, {"url": URL}, shared=True)
    access = platform["api"].destination_access
    admin = platform["admin"].actor

    result = access.set_for_user(admin, editor.id, destination_id, can_edit_destination=True, can_manage_filters=True)
    assert result["can_edit_destination"] is True and result["grants_apply"] is False
    [listed] = [item for item in access.list_for_user(admin, editor.id) if item["destination_id"] == destination_id]
    assert listed["grants_apply"] is False
    with pytest.raises(PermissionError):
        _patch(platform, destination_id, {"name": "Edited by grant"}, editor.actor)


def test_the_editor_can_remove_unused_values_from_a_discord_row(platform):
    # WebUI follow-up: the Discord warning's "Remove these unused settings"
    # sends defaults and clear values only, which the API accepts and which
    # leave a standard destination (no 400 for the Discord URL).
    settings = {"message_style": "modern", "method": "PUT", "headers": {"X-Team": "ops"}, "timeout_seconds": 9}
    destination_id = _create(platform, settings, {"url": DISCORD_URL}, legacy=True)
    cleared = {"method": "POST", "headers": {}, "body_template": "", "timeout_seconds": 15, "sign_hmac": False}

    response = _patch(platform, destination_id, {"settings": {"message_style": "modern", **cleared}})

    assert response.status == 200
    assert _view(platform, destination_id)["webhook_transport"] == {"state": "standard", "warnings": []}


def test_only_the_owners_preview_reveals_a_discord_url(platform):
    # CR note on #731: delivered_as says the private URL is a Discord one, so
    # another viewer's Preview (an administrator on a shared destination)
    # gets the generic preview without it.
    destination_id = _create(platform, LEGACY, {"url": DISCORD_URL}, shared=True, legacy=True)
    event = Notification(source="nowlert", title="t", body="b", metadata={})

    owner_view = platform["api"].outputs.preview(platform["owner"].actor, destination_id, event)
    other_view = platform["api"].outputs.preview(platform["admin"].actor, destination_id, event)

    assert owner_view.metadata["delivered_as"] == "discord"
    assert other_view.output_type == "webhook"
    assert "delivered_as" not in other_view.metadata and "error_code" not in other_view.metadata


def test_a_pending_signing_row_without_a_key_can_be_renamed(platform):
    # CR L1 on #731: a rename is not a review, and must succeed even for an
    # item-221 row (signing on, no key).
    destination_id = _create(platform, LEGACY, {"url": URL}, legacy=True)
    response = _patch(platform, destination_id, {"name": "Renamed pending", "settings": {"message_style": "classic"}})
    assert response.status == 200
    view = _view(platform, destination_id)
    assert view["name"] == "Renamed pending"
    assert view["webhook_transport"] == {"state": "pending_review", "warnings": ["hmac_secret_missing"]}



def test_the_owner_sees_whether_a_signing_key_is_stored(platform):
    # #731 Frontend defect 3: the editor's key help depends on it. A flag
    # only, for the owner; never the key.
    with_key = _create(platform, LEGACY, {"url": URL, "hmac_secret": SIGNING_KEY}, legacy=True)
    without_key = _create(platform, {"message_style": "modern", "method": "PUT"}, {"url": URL})
    assert _view(platform, with_key)["signing_key_stored"] is True
    assert _view(platform, without_key)["signing_key_stored"] is False
    response = platform["api"]._destinations_endpoint("GET", None, platform["owner"].actor)
    assert SIGNING_KEY not in json.dumps(response.payload)


def test_the_list_served_while_yaml_is_authoritative_has_the_owners_full_view(platform, monkeypatch):
    # #731 Frontend re-shoot: the first GET after the YAML migration was
    # served by the YAML branch with only {state, warnings: []}; the next GET
    # had the warnings and signing_key_stored. Both lists now agree.
    api = platform["api"]
    actor = platform["owner"].actor
    pending = _create(platform, LEGACY, {"url": URL}, legacy=True)
    owner = platform["owner"]
    stored = api.secrets.create(
        owner.actor, owner.id, "legacy-discord-credential", "webhook-credentials",
        json.dumps({"url": "https://discord.com/api/webhooks/1/throwaway"}),
    )
    discord = api.destinations.create(
        owner.actor, owner.id, "Legacy Discord webhook", "webhook", secret_id=stored.id, settings=LEGACY,
    ).id
    from_database = {
        item["id"]: item["webhook_transport"]
        for item in api._destinations_endpoint("GET", None, actor).payload["destinations"]
    }

    class YamlSync:
        database_authoritative = False

        @staticmethod
        def list_destinations(_actor):
            return api.destinations.list_visible_safe(_actor)[0]

    monkeypatch.setattr(api, "configuration_sync", YamlSync())
    listed = api._destinations_endpoint("GET", None, actor).payload["destinations"]
    from_yaml = {item["id"]: item["webhook_transport"] for item in listed}

    assert all(item["management"] == "yaml" for item in listed)
    assert from_yaml == from_database
    assert from_yaml[pending] == {"state": "pending_review", "warnings": ["hmac_secret_missing"], "signing_key_stored": False}
    assert from_yaml[discord]["warnings"] == ["discord_url"]


# --- Test Engineer info items on d633d0b (I-1, I-2) -------------------------

def test_a_disabled_pending_row_previews_the_fail_closed_line_too(platform):
    # I-1: the credential was read only for deliverable rows, so a disabled
    # pending row without a key (e.g. right after an import) previewed a
    # plain POST, while its card and editor warned.
    owner = platform["owner"]
    destination_id = _create(platform, LEGACY, {"url": URL}, legacy=True)
    platform["api"].destinations.update(owner.actor, destination_id, enabled=False)
    assert platform["api"].destinations.get(owner.actor, destination_id).enabled is False

    preview = platform["api"].outputs.preview(
        owner.actor, destination_id, Notification(source="nowlert", title="t", body="b", metadata={}),
    )

    assert preview.metadata["error_code"] == "hmac_secret_missing"


def test_preview_says_nothing_would_be_sent_and_delivery_says_nothing_was_sent():
    # I-2: a Preview sends nothing, so its line is conditional.
    webhook = adapter()
    preview = webhook.preview(destination(active(LEGACY)), notification(), secret(), credential_known=True)
    assert preview.metadata["error"] == (
        "Signing is on, but no signing key is stored; nothing would be sent. "
        "Add a signing key or switch signing off, then save."
    )
    delivery = adapter(RecordingClient()).deliver(destination(active(LEGACY)), secret(), notification())
    assert "nothing was sent" in delivery.safe_error


# --- Test Engineer L-1 on #731: no field names in user-facing messages -------

def test_no_user_facing_message_names_the_hmac_secret_field():
    # Every catalogued message (source and all 19 translations) is shown to
    # people: none may name the internal credential field.
    import pathlib

    i18n = pathlib.Path(__file__).resolve().parents[1] / "src" / "webui" / "i18n"
    catalogues = sorted(i18n.glob("*.json"))
    assert len(catalogues) == 20
    for path in catalogues:
        data = json.loads(path.read_text(encoding="utf-8"))
        texts = data if isinstance(data, list) else [*data.keys(), *data.values()]
        offending = [
            text for text in texts
            if any(name in text for name in ("hmac_secret", "sign_hmac", "body_template", "show_ids", "allow_private_network"))
        ]
        assert offending == [], (path.name, offending)
    for message in (HMAC_SECRET_REQUIRED_ERROR, DISCORD_CUSTOM_TRANSPORT_ERROR):
        assert "hmac_secret" not in message and "sign_hmac" not in message and "body_template" not in message


def test_a_signing_key_of_the_wrong_length_is_refused_in_plain_words():
    with pytest.raises(ValueError) as refused:
        validate_webhook_credential({"url": URL, "hmac_secret": "short"})
    assert str(refused.value) == "The signing key must contain 16 to 4096 bytes."


def test_the_body_template_checks_use_plain_words():
    # #736 review L1: the Custom transport editor shows these.
    for template, message in (
        ([1], "The body template must be a JSON object."),
        ({"": "x"}, "A key in the body template is empty or longer than 128 characters."),
    ):
        with pytest.raises(ValueError) as refused:
            normalize_output_settings(
                "webhook", {**LEGACY, "body_template": template, "custom_transport": True}, require_complete=True,
            )
        assert str(refused.value) == message


def test_formatted_setting_messages_name_no_field_and_are_catalogued():
    # #736 Test Engineer L-3: the messages formatted from a setting's key
    # (not a yes or no, not a whole number in range, a credential value among
    # the settings) are shown in plain words, and each is catalogued.
    import pathlib
    import re

    i18n = pathlib.Path(__file__).resolve().parents[1] / "src" / "webui" / "i18n"
    catalogue = json.loads((i18n / "source.json").read_text(encoding="utf-8"))
    patterns = [
        re.compile("^" + re.sub(r"\\\{\d+\\\}", ".+", re.escape(text)) + "$") for text in catalogue
    ]
    forbidden = ("allow_private_network", "sign_hmac", "timeout_seconds", "hmac_secret", "components_v2",
                 "include_metadata", "custom_transport", "destination setting", "message_style",
                 "from_address", "reply_to", "email to", "email cc", "body_template")
    cases = [
        ("webhook", {"sign_hmac": "yes"}),
        ("webhook", {"allow_private_network": "yes"}),
        ("webhook", {"custom_transport": "yes"}),
        ("webhook", {"timeout_seconds": "soon", "custom_transport": True}),
        ("webhook", {"timeout_seconds": 99, "custom_transport": True}),
        ("webhook", {"hmac_secret": "throwaway-signing-key"}),
        ("discord", {"components_v2": "yes"}),
        ("slack", {"include_metadata": "yes"}),
        ("email", {"server": "smtp.example.test", "port": "x", "from_address": "a@example.test", "to": ["b@example.test"]}),
        ("email", {"server": "smtp.example.test", "port": 70000, "from_address": "a@example.test", "to": ["b@example.test"]}),
        # #737 Test Engineer L-5: every formatted message a form or an import can reach.
        ("webhook", {"message_style": "loud"}),
        ("slack", {"message_style": "loud"}),
        ("teams", {"message_style": "loud"}),
        ("discord", {"include_metadata": True}),
        ("slack", {"components_v2": True}),
        ("discord", {"message_style": "modern"}),
        ("slack", {"method": "PUT"}),
        ("teams", {"sign_hmac": True}),
        ("slack", {"allow_private_network": True}),
        ("email", {"server": "smtp.example.test", "from_address": "not an address", "to": ["b@example.test"]}),
        ("email", {"server": "smtp.example.test", "from_address": "a@example.test", "to": ["nope"]}),
        ("email", {"server": "smtp.example.test", "from_address": "a@example.test", "to": []}),
        ("email", {"server": "smtp.example.test", "from_address": "a@example.test", "to": 5}),
        ("email", {"server": "smtp.example.test", "from_address": "a@example.test", "to": ["b@example.test"], "cc": ["nope"]}),
        ("email", {"server": "smtp.example.test", "from_address": "a@example.test", "to": ["b@example.test"], "reply_to": "nope"}),
        ("email", {"server": "smtp.example.test", "from_address": "a@example.test", "to": [f"u{i}@example.test" for i in range(101)]}),
    ]
    for output_type, settings in cases:
        with pytest.raises(ValueError) as refused:
            normalize_output_settings(output_type, settings)
        message = str(refused.value)
        assert not any(name in message for name in forbidden), (output_type, settings, message)
        assert any(pattern.fullmatch(message) for pattern in patterns), ("not catalogued", message)
