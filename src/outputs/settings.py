"""Validation and normalization for v2 platform destination settings."""

from __future__ import annotations

import ipaddress
import json
import re
import uuid

from urllib.parse import urlsplit


OUTPUT_TYPES = {"discord", "teams", "slack", "webhook", "email", "nowlert_mobile"}
_HEADER = re.compile(r"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$")
_FORBIDDEN_HEADERS = {
    "authorization",
    "connection",
    "content-length",
    "cookie",
    "host",
    "proxy-authorization",
    "te",
    "transfer-encoding",
    "upgrade",
}


def normalize_output_settings(
    output_type: str,
    settings: dict | None,
    *,
    require_complete: bool = False,
) -> dict:
    """Return bounded canonical settings or raise a non-secret validation error."""

    kind = str(output_type or "").strip().casefold()
    if kind not in OUTPUT_TYPES:
        raise ValueError("unsupported destination output type")
    if settings is None:
        settings = {}
    if not isinstance(settings, dict):
        raise ValueError("destination settings must be an object")

    common = {}
    if "channel_name" in settings:
        channel_name = str(settings.get("channel_name") or "").strip()
        if not channel_name or len(channel_name) > 120:
            raise ValueError("destination channel name must contain 1 to 120 characters")
        common["channel_name"] = channel_name
    specific = {key: value for key, value in settings.items() if key != "channel_name"}
    validators = {
        "discord": _discord,
        "teams": _teams,
        "slack": _slack,
        "webhook": _webhook,
        "email": _email,
        "nowlert_mobile": _nowlert_mobile,
    }
    normalized = {**validators[kind](specific, require_complete), **common}
    encoded = json.dumps(
        normalized,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )
    if len(encoded.encode("utf-8")) > 16 * 1024:
        raise ValueError("destination settings must not exceed 16384 bytes")
    return normalized


def https_url_problem(value) -> str | None:
    """What is wrong with an outbound URL: "invalid", "credentials" (not a
    credential-free HTTPS URL), "length", or None."""

    text = str(value or "").strip()
    try:
        parsed = urlsplit(text)
    except ValueError:
        return "invalid"
    if (
        parsed.scheme.casefold() != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
    ):
        return "credentials"
    if len(text) > 2048:
        return "length"
    return None


def validate_public_https_url(value, field: str) -> str:
    """Validate the structural, credential-free part of an outbound URL.

    field names the value as an identifier (a configuration path such as
    "outputs.discord.ops.webhook"), which stays as it is in every language;
    a field the user sees gets whole sentences of its own (Gate 2 walk L-2).
    """

    problem = https_url_problem(value)
    if problem == "invalid":
        raise ValueError(f"{field} must be a valid HTTPS URL")
    if problem == "credentials":
        raise ValueError(f"{field} must be a credential-free HTTPS URL")
    if problem == "length":
        raise ValueError(f"{field} must not exceed 2048 characters")
    return str(value or "").strip()


SLACK_WEBHOOK_HOSTS = frozenset({"hooks.slack.com", "hooks.slack-gov.com"})

# The output types that keep their target address in the credential.
URL_SECRET_OUTPUT_TYPES = frozenset({"discord", "teams", "slack", "webhook"})


def validate_destination_secret_url(output_type, secret) -> None:
    """Refuse a destination URL that delivery would reject.

    Discord, Teams, Slack and Generic webhook destinations keep their target
    address in the secret (a plain string or an object with ``url``).
    Delivery accepts only an absolute, credential-free HTTPS URL
    (outputs/platform_common.validate_outbound_url); checking the same shape
    when the destination is saved stops a value such as "not-a-url" being
    stored and then failing every delivery. Other output types are ignored.
    """

    kind = str(output_type or "").strip().casefold()
    if kind not in URL_SECRET_OUTPUT_TYPES:
        return
    candidate = secret
    if isinstance(candidate, bytes):
        candidate = candidate.decode("utf-8", "replace")
    if isinstance(candidate, str) and candidate.strip().startswith("{"):
        try:
            candidate = json.loads(candidate)
        except json.JSONDecodeError:
            candidate = ""
    if isinstance(candidate, dict):
        candidate = candidate.get("url") or candidate.get("value")
    text = candidate.strip() if isinstance(candidate, str) else ""
    try:
        parsed = urlsplit(text)
        valid = (
            parsed.scheme.casefold() == "https"
            and bool(parsed.hostname)
            and parsed.username is None
            and parsed.password is None
            and not parsed.fragment
            and len(text) <= 2048
        )
    except ValueError:
        valid = False
    if not valid:
        # Whole sentences, named as the form names the field, so every
        # language translates all of it (Gate 2 walk L-2).
        if kind == "discord":
            raise ValueError(
                "Webhook URL must be a complete https:// address without a user name "
                "or password, for example one that starts with https://discord.com/api/webhooks/."
            )
        if kind == "teams":
            raise ValueError(
                "Webhook URL must be a complete https:// address without a user name "
                "or password, for example the HTTP POST URL of the Teams workflow."
            )
        if kind == "slack":
            raise ValueError(
                "Slack webhook URL must be a complete https:// address without a user name "
                "or password, for example one that starts with https://hooks.slack.com/services/."
            )
        raise ValueError(
            "Webhook URL must be a complete https:// address without a user name "
            "or password, for example https://hooks.example.com/nowlert."
        )
    # Slack delivery only posts to Slack's own webhook hosts
    # (outputs/platform.SlackPlatformAdapter); refuse any other host here so
    # the problem is reported when the destination is saved.
    if kind == "slack" and parsed.hostname.casefold() not in SLACK_WEBHOOK_HOSTS:
        raise ValueError(
            "Slack webhook URL must point to hooks.slack.com or hooks.slack-gov.com, "
            "for example one that starts with https://hooks.slack.com/services/."
        )


def _nowlert_mobile(settings, _complete):
    _unknown(settings, {"base_url", "topic_id", "topic_name", "message_style"})
    style = str(settings.get("message_style", "classic") or "").strip().casefold()
    if style not in {"modern", "classic"}:
        raise ValueError("The Mobile message style must be modern or classic.")
    problem = https_url_problem(settings.get("base_url"))
    if problem == "invalid":
        raise ValueError("The Mobile base URL must be a valid HTTPS URL.")
    if problem == "credentials":
        raise ValueError("The Mobile base URL must be an HTTPS URL without a user name or password.")
    if problem == "length":
        raise ValueError("The Mobile base URL must not be longer than 2048 characters.")
    base_url = str(settings.get("base_url") or "").strip()
    parsed = urlsplit(base_url)
    if parsed.query or parsed.path not in {"", "/"}:
        raise ValueError("Mobile base URL must be an HTTPS origin without a path or query")
    try:
        topic_id = str(uuid.UUID(str(settings.get("topic_id") or "")))
    except ValueError:
        raise ValueError("Mobile topic ID must be a UUID") from None
    return {"base_url": base_url.rstrip("/"), "topic_id": topic_id,
            **({"message_style": style} if "message_style" in settings else {}),
            **({"topic_name": str(settings["topic_name"])[:128]} if settings.get("topic_name") else {})}


def validate_mobile_publish_key(secret):
    token = secret.get("api_token") if isinstance(secret, dict) else None
    if not isinstance(token, str) or not token or len(token) > 8192 or any(
        ord(char) < 33 or ord(char) > 126 for char in token
    ):
        raise ValueError("Mobile topic-scoped publish key is required")
    return token


# Generic webhook settings the WebUI editor does not show; they are set only
# through the API (docs/data-portability.md). An update whose settings leave
# one out keeps the stored value, so an editor save does not delete them.
# allow_private_network is kept too: only an administrator may turn it on,
# while keeping a stored value or turning it off is allowed for the owner
# (storage/destinations.private_network_escalation).
WEBHOOK_API_ONLY_SETTINGS = (
    "method",
    "headers",
    "body_template",
    "timeout_seconds",
    "sign_hmac",
    "allow_private_network",
)
# Email destinations have one setting the editor does not show: an
# administrator's private-network approval. Keeping it here lets the target
# check (storage/destinations.withdraw_private_network_approval) withdraw it,
# with a notice, only when the server, port or security changes.
EMAIL_API_ONLY_SETTINGS = ("allow_private_network",)
_API_ONLY_SETTINGS = {
    "webhook": WEBHOOK_API_ONLY_SETTINGS,
    "email": EMAIL_API_ONLY_SETTINGS,
}
# The explicit values that clear a kept setting instead of replacing it.
_WEBHOOK_CLEAR_VALUES = {"headers": (None, {}), "body_template": (None, "")}


def merge_api_only_webhook_settings(stored_type, next_type, stored, requested):
    """Return the settings to save for an update of a generic webhook or an
    email destination.

    Keys from WEBHOOK_API_ONLY_SETTINGS (email: EMAIL_API_ONLY_SETTINGS)
    missing from ``requested`` are copied from ``stored``; for a webhook,
    ``headers`` set to null or {} and ``body_template`` set to null or "" are
    removed. Other types, a type change, or settings that are not an object
    are returned unchanged.
    """

    kind = str(stored_type or "").strip().casefold()
    keys = _API_ONLY_SETTINGS.get(kind)
    if (
        keys is None
        or str(next_type or "").strip().casefold() != kind
        or not isinstance(stored, dict)
        or not isinstance(requested, dict)
    ):
        return requested
    merged = dict(requested)
    for key in keys:
        if key not in requested:
            if key in stored:
                merged[key] = stored[key]
            continue
        clear = _WEBHOOK_CLEAR_VALUES.get(key, ())
        if any(merged[key] == value and type(merged[key]) is type(value) for value in clear):
            del merged[key]
    return merged


# --- Generic webhook custom transport (Ruben's decisions, 3 Dec 2026) -------
#
# A generic webhook's method, headers, body_template, timeout_seconds and
# sign_hmac are honoured only once the destination's owner has saved it with
# them (custom_transport: true). A destination that carries such values
# without that marker is "pending review" and is still delivered exactly as
# before: a plain POST of the event envelope.

CUSTOM_TRANSPORT_KEY = "custom_transport"
WEBHOOK_TRANSPORT_STANDARD = "standard"
WEBHOOK_TRANSPORT_PENDING = "pending_review"
WEBHOOK_TRANSPORT_CUSTOM = "custom"
# The values a destination has when nothing custom is set: such a row is
# delivered on the standard path whatever keys it stores (older releases
# stored these defaults next to an administrator's allow_private_network).
_TRANSPORT_DEFAULTS = {
    "method": "POST",
    "headers": {},
    "timeout_seconds": 15,
    "sign_hmac": False,
}
TRANSPORT_KEYS = ("method", "headers", "body_template", "timeout_seconds", "sign_hmac")
WEBHOOK_BODY_LIMIT = 64 * 1024
HMAC_SECRET_MIN_BYTES = 16
HMAC_SECRET_MAX_BYTES = 4096
# Headers Nowlert sets itself; a destination may not replace them.
_RESERVED_HEADERS = {"content-type"}
_RESERVED_HEADER_PREFIX = "x-nowlert-"
# Hop-by-hop and framing headers (RFC 9110 section 7.6.1) the HTTP client
# owns, refused in the credential headers too.
_TRANSPORT_HEADERS = {
    "connection",
    "content-length",
    "host",
    "keep-alive",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}

# Catalogued (src/webui/i18n) messages of the custom transport.
# Plain words, no field names (Test Engineer L-1 on #731).
HMAC_SECRET_REQUIRED_ERROR = (
    "Signing is on but no signing key is stored. Add a signing key of 16 to "
    "4096 bytes, or turn signing off."
)
DISCORD_CUSTOM_TRANSPORT_ERROR = (
    "A Discord webhook URL is always delivered as a native Discord message. "
    "Remove the method, headers, body template, timeout and signing "
    "settings, or use a non-Discord URL."
)


def custom_transport_values(settings) -> dict:
    """The transport settings of a webhook that differ from the standard
    delivery (POST, no extra headers, no template, 15 s, unsigned)."""

    if not isinstance(settings, dict):
        return {}
    values = {}
    for key in TRANSPORT_KEYS:
        if key not in settings:
            continue
        value = settings[key]
        if key == "body_template":
            if value not in (None, "", {}):
                values[key] = value
        elif key == "method":
            if str(value or "POST").strip().upper() != "POST":
                values[key] = value
        elif value != _TRANSPORT_DEFAULTS[key]:
            values[key] = value
    return values


def webhook_transport_state(settings) -> str:
    """standard, pending_review (custom values not yet saved by the owner)
    or custom (honoured at delivery)."""

    if not custom_transport_values(settings):
        return WEBHOOK_TRANSPORT_STANDARD
    if isinstance(settings, dict) and settings.get(CUSTOM_TRANSPORT_KEY) is True:
        return WEBHOOK_TRANSPORT_CUSTOM
    return WEBHOOK_TRANSPORT_PENDING


def is_discord_webhook_url(url) -> bool:
    try:
        host = str(urlsplit(str(url or "")).hostname or "").casefold()
    except ValueError:
        return False
    return (
        host in {"discord.com", "discordapp.com"}
        or host.endswith(".discord.com")
        or host.endswith(".discordapp.com")
    )


def requests_activation(request_settings) -> bool:
    """True when a save's settings ask to turn the custom transport on: they
    name a transport key (method, headers, body_template, timeout_seconds,
    sign_hmac) or send ``"custom_transport": true``. A rename, an enable
    toggle or a message_style-only save does not, and neither does a save
    that sends ``"custom_transport": false`` (keeps_transport_off)."""

    if not isinstance(request_settings, dict) or keeps_transport_off(request_settings):
        return False
    return request_settings.get(CUSTOM_TRANSPORT_KEY) is True or any(
        key in request_settings for key in TRANSPORT_KEYS
    )


def keeps_transport_off(request_settings) -> bool:
    """True when a save sends ``"custom_transport": false``: its method,
    headers, body template, timeout and signing are stored but not used, and
    the destination shows Review needed until its owner turns them on. A
    new destination can be saved this way too, so an owner can prepare the
    settings first and turn them on later."""

    return isinstance(request_settings, dict) and request_settings.get(CUSTOM_TRANSPORT_KEY) is False


def review_webhook_transport(
    output_type,
    stored,
    settings,
    *,
    activate: bool,
    credential=None,
    url=None,
    transport_requested: bool = False,
    credential_replaced: bool = False,
    credential_changed: bool = False,
    keep_off: bool = False,
):
    """Return normalized ``settings`` with the server-managed marker decided.

    ``activate`` is true for a new destination and for its owner's save that
    asks for it (requests_activation): the custom values are then honoured,
    after the strict checks (check_custom_transport) and, with sign_hmac, a
    signing key in ``credential`` (the credential JSON the destination will
    have). Otherwise the stored marker is kept only while the custom values
    are the ones the owner saved and nobody else replaced the credential
    (``credential_replaced``); any other change sends the destination back
    to pending review. So imports, YAML re-reads and other users' edits never
    put custom values into effect. A Discord ``url`` stays native Discord
    delivery: when ``transport_requested`` (the request sets custom values, or
    moves the URL to Discord) the save is refused; otherwise the values stay
    stored, unused, and the destination shows a warning.
    """

    if str(output_type or "").strip().casefold() != "webhook" or not isinstance(settings, dict):
        return settings
    result = {key: value for key, value in settings.items() if key != CUSTOM_TRANSPORT_KEY}
    custom = custom_transport_values(result)
    if not custom:
        return result
    if url is not None and is_discord_webhook_url(url):
        if transport_requested:
            raise ValueError(DISCORD_CUSTOM_TRANSPORT_ERROR)
        return result
    if not activate:
        if keep_off:
            # The owner asked for these settings to be kept but not used.
            return result
        if (
            isinstance(stored, dict)
            and stored.get(CUSTOM_TRANSPORT_KEY) is True
            and not credential_replaced
            and custom == custom_transport_values(stored)
        ):
            # The owner's credential edit must not leave an active signing
            # destination without its key (it would only fail closed later).
            if (
                credential_changed
                and result.get("sign_hmac") is True
                and credential is not None
                and not hmac_secret_bytes(credential)
            ):
                raise ValueError(HMAC_SECRET_REQUIRED_ERROR)
            result[CUSTOM_TRANSPORT_KEY] = True
        return result
    check_custom_transport(result)
    if result.get("sign_hmac") is True and credential is not None:
        if not hmac_secret_bytes(credential):
            raise ValueError(HMAC_SECRET_REQUIRED_ERROR)
    result[CUSTOM_TRANSPORT_KEY] = True
    return result


def check_custom_transport(settings) -> None:
    """The strict rules a custom transport must meet before it is honoured.

    normalize_output_settings keeps accepting what older releases stored, so
    a pending row still delivers; these rules apply when the owner turns the
    custom transport on, and again at delivery.
    """

    for name in (settings.get("headers") or {}):
        lowered = str(name).casefold()
        if (
            lowered in _RESERVED_HEADERS
            or lowered.startswith(_RESERVED_HEADER_PREFIX)
            or lowered in _TRANSPORT_HEADERS
        ):
            raise ValueError(f"webhook header is not allowed: {str(name)[:64]}")
    # The template itself is bounded by normalize_output_settings (settings
    # at most 16 KiB); the rendered body's 64 KiB cap is checked at delivery.


def hmac_secret_bytes(credential) -> bytes:
    """The credential's signing key as bytes, or b"" when there is none."""

    if not isinstance(credential, dict):
        return b""
    value = credential.get("hmac_secret")
    if not isinstance(value, str) or not value:
        return b""
    return value.encode("utf-8")


def credential_headers(credential) -> dict:
    """The validated headers of a webhook credential (for example
    Authorization), or ValueError."""

    headers = credential.get("headers") if isinstance(credential, dict) else None
    if headers in (None, {}):
        return {}
    if not isinstance(headers, dict) or len(headers) > 32:
        raise ValueError("webhook credential headers must be an object with at most 32 entries")
    result = {}
    for key, value in headers.items():
        name = str(key or "").strip()
        lowered = name.casefold()
        if (
            not _HEADER.fullmatch(name)
            or lowered in _TRANSPORT_HEADERS
            or lowered in _RESERVED_HEADERS
            or lowered.startswith(_RESERVED_HEADER_PREFIX)
        ):
            raise ValueError(f"webhook credential header is not allowed: {name[:64]}")
        text = value.strip() if isinstance(value, str) else ""
        if not text or "\r" in text or "\n" in text or len(text) > 2048:
            raise ValueError(f"webhook credential header {name} has an invalid value")
        result[name] = text
    return result


def validate_webhook_credential(credential) -> None:
    """Refuse a webhook credential whose signing key or headers delivery
    would reject. Only the keys present are checked."""

    if not isinstance(credential, dict):
        return
    if "hmac_secret" in credential and credential["hmac_secret"] is not None:
        value = credential["hmac_secret"]
        size = len(value.encode("utf-8")) if isinstance(value, str) else 0
        if not HMAC_SECRET_MIN_BYTES <= size <= HMAC_SECRET_MAX_BYTES:
            raise ValueError("The signing key must contain 16 to 4096 bytes.")
    credential_headers(credential)


_URL_KEYS = ("url", "value")


def merge_webhook_credential(stored, requested):
    """The credential to save when a webhook's secret is updated.

    Whole or partial is decided by the shape of the ``secret`` sent:

    * **Whole credential:** an object with ``url`` (or ``value``) and at
      least one other key. It replaces the stored credential exactly as sent;
      keys it does not name are dropped, as before.
    * **URL-only edit:** a plain string, or an object with only ``url`` (what
      the WebUI editor sends). The stored ``hmac_secret`` and credential
      ``headers`` are kept.
    * **Partial update:** an object without ``url``, for example
      ``{"hmac_secret": "..."}``. It is merged into the stored credential, and
      a key sent as null is removed.

    When nothing is stored besides the URL, the request is returned
    unchanged, so the stored bytes are the same as before.
    """

    if isinstance(requested, bytes):
        requested = requested.decode("utf-8", "replace")
    if isinstance(requested, str) and requested.strip().startswith("{"):
        try:
            decoded = json.loads(requested.strip())
        except json.JSONDecodeError:
            decoded = None
        if isinstance(decoded, dict):
            requested = decoded
    base = dict(stored) if isinstance(stored, dict) else {}
    kept = {key: value for key, value in base.items() if key not in _URL_KEYS}
    if isinstance(requested, str):
        # URL-only edit given as a plain string.
        if not kept:
            return requested
        return {**kept, "url": requested.strip()}
    if not isinstance(requested, dict):
        return requested
    names_url = any(key in requested for key in _URL_KEYS)
    if names_url and any(key not in _URL_KEYS for key in requested):
        return requested  # whole credential: full replace
    if names_url:
        # URL-only edit.
        if not kept:
            return requested
        return {**kept, **requested}
    # Partial update without the URL: merge; null removes a key.
    merged = {**base, **requested}
    return {key: value for key, value in merged.items() if value is not None}


def credential_object(value) -> dict:
    """A destination secret (string, bytes, JSON text or object) as a
    credential object: a plain string is the URL."""

    if isinstance(value, bytes):
        value = value.decode("utf-8", "replace")
    if isinstance(value, str):
        text = value.strip()
        if text.startswith("{"):
            try:
                decoded = json.loads(text)
            except json.JSONDecodeError:
                return {}
            return decoded if isinstance(decoded, dict) else {}
        return {"url": text} if text else {}
    return dict(value) if isinstance(value, dict) else {}


def review_webhook_save(
    output_type,
    stored_settings,
    settings,
    *,
    stored_secret=None,
    secret_sent: bool,
    secret=None,
    request_settings=None,
    activate: bool,
):
    """review_webhook_transport for a save that knows the stored and the
    requested secret (YAML-managed destinations). Returns ``(settings,
    secret)``: ``secret`` is the merged credential to store (the request
    merged into the stored one), or the request's own value when it is not a
    webhook or no secret was sent."""

    if str(output_type or "").strip().casefold() != "webhook":
        return settings, secret
    stored = credential_object(stored_secret)
    if secret_sent:
        merged = merge_webhook_credential(stored, secret)
        credential = credential_object(merged)
        validate_webhook_credential(credential)
    else:
        merged = secret
        credential = stored
    url = credential.get("url") or credential.get("value")
    stored_url = stored.get("url") or stored.get("value")
    transport_requested = bool(custom_transport_values(request_settings)) or (
        secret_sent and is_discord_webhook_url(url) and not is_discord_webhook_url(stored_url)
    )
    reviewed = review_webhook_transport(
        "webhook",
        stored_settings,
        settings,
        activate=activate,
        credential=credential,
        url=url,
        transport_requested=transport_requested,
        credential_changed=secret_sent,
    )
    return reviewed, merged


def _discord(settings, _complete):
    _unknown(settings, {"components_v2"})
    return {"components_v2": _boolean(settings, "components_v2", True)}


def _teams(settings, _complete):
    _unknown(settings, {"message_style"})
    style = str(
        settings.get("message_style", "modern") or ""
    ).strip().casefold()
    if style not in {"modern", "classic"}:
        raise ValueError(
            "The Teams message style must be modern or classic."
        )
    return {"message_style": style}


def _slack(settings, _complete):
    _unknown(settings, {"include_metadata", "message_style"})
    style = str(
        settings.get("message_style", "classic") or ""
    ).strip().casefold()
    if style not in {"modern", "classic"}:
        raise ValueError(
            "The Slack message style must be modern or classic."
        )
    return {
        "message_style": style,
        "include_metadata": _boolean(
            settings,
            "include_metadata",
            True,
        ),
    }


def _webhook(settings, _complete):
    # The normal editor exposes only message_style. Older releases exposed
    # raw HTTP controls; accept and validate those only so existing records
    # remain deliverable until they are saved through the simplified editor.
    legacy = {
        "allow_private_network",
        "body_template",
        "headers",
        "method",
        "sign_hmac",
        "timeout_seconds",
    }
    _unknown(settings, {"message_style", CUSTOM_TRANSPORT_KEY, *legacy})

    style = str(settings.get("message_style", "modern") or "").strip().casefold()
    if style not in {"modern", "classic"}:
        raise ValueError("The webhook message style must be modern or classic.")
    result = {"message_style": style}
    # Server-managed (review_webhook_transport): only an owner's save turns it
    # on, so any value a caller sends is replaced there.
    if _boolean(settings, CUSTOM_TRANSPORT_KEY, False):
        result[CUSTOM_TRANSPORT_KEY] = True

    if not any(key in settings for key in legacy):
        return result

    method = str(settings.get("method", "POST")).strip().upper()
    if method not in {"POST", "PUT", "PATCH"}:
        raise ValueError("webhook method must be POST, PUT, or PATCH")
    headers = settings.get("headers", {})
    if not isinstance(headers, dict) or len(headers) > 32:
        raise ValueError("webhook headers must be an object with at most 32 entries")
    normalized_headers = {}
    for key, value in headers.items():
        name = str(key or "").strip()
        lowered = name.casefold()
        if not _HEADER.fullmatch(name) or lowered in _FORBIDDEN_HEADERS:
            raise ValueError(f"webhook header is not allowed: {name[:64]}")
        text = str(value or "").strip()
        if not text or "\r" in text or "\n" in text or len(text) > 512:
            raise ValueError(f"webhook header {name} has an invalid value")
        normalized_headers[name] = text
    template = settings.get("body_template")
    if template is not None:
        if not isinstance(template, dict):
            raise ValueError("The body template must be a JSON object.")
        _bounded_template(template)

    result.update(
        {
            "method": method,
            "headers": normalized_headers,
            "timeout_seconds": _integer(settings, "timeout_seconds", 15, 1, 30),
            "sign_hmac": _boolean(settings, "sign_hmac", False),
            "allow_private_network": _boolean(
                settings,
                "allow_private_network",
                False,
            ),
        }
    )
    if template is not None:
        result["body_template"] = template
    return result



_EMAIL_LOCAL = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$")
_DOMAIN_LABEL = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")


def _email(settings, _complete):
    _unknown(settings, {
        "server", "port", "security", "username", "from_address",
        "to", "cc", "reply_to", "allow_private_network",
    })
    server = _smtp_host(settings.get("server"))
    security = str(settings.get("security", "starttls") or "").strip().casefold()
    if security not in {"starttls", "tls"}:
        raise ValueError("email security must be starttls or tls")
    port = _integer(settings, "port", 465 if security == "tls" else 587, 1, 65535)
    username = _smtp_username(settings.get("username"))
    from_address = _email_address(settings.get("from_address"), "from_address")
    to_addresses = _email_addresses(settings.get("to"), "to", required=True)
    cc_addresses = _email_addresses(settings.get("cc", []), "cc", required=False)
    if len(to_addresses) + len(cc_addresses) > 100:
        raise ValueError("email destination must not exceed 100 recipients")
    reply_to = ""
    if str(settings.get("reply_to") or "").strip():
        reply_to = _email_address(settings.get("reply_to"), "reply_to")
    return {
        "server": server, "port": port, "security": security,
        "username": username, "from_address": from_address,
        "to": to_addresses, "cc": cc_addresses, "reply_to": reply_to,
        "allow_private_network": _boolean(settings, "allow_private_network", False),
    }


def _smtp_host(value) -> str:
    text = str(value or "").strip()
    if not text or len(text) > 253 or any(ch.isspace() for ch in text) or any(ch in text for ch in "/?#@"):
        raise ValueError("email server must be a hostname or IP address")
    candidate = text[1:-1] if text.startswith("[") and text.endswith("]") else text
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        pass
    try:
        ascii_host = candidate.rstrip(".").encode("idna").decode("ascii")
    except UnicodeError as error:
        raise ValueError("email server must be a valid hostname") from error
    labels = ascii_host.split(".")
    if not labels or any(not _DOMAIN_LABEL.fullmatch(label) for label in labels):
        raise ValueError("email server must be a valid hostname")
    return ascii_host.casefold()


def _smtp_username(value) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if len(text) > 320 or "\r" in text or "\n" in text:
        raise ValueError("email username must not exceed 320 characters")
    return text


# Each email address field says what is wrong in plain words (catalogued in
# src/webui/i18n), never its field name (#737 Test Engineer L-5).
_EMAIL_MESSAGES = {
    "from_address": {"invalid": "The sender address must be a valid email address."},
    "reply_to": {"invalid": "The reply-to address must be a valid email address."},
    "to": {
        "invalid": "Each To address must be a valid email address.",
        "list": "The To addresses must be a list or separated by commas.",
        "required": "Enter at least one To address.",
        "too_many": "There can be at most 100 To addresses.",
    },
    "cc": {
        "invalid": "Each Cc address must be a valid email address.",
        "list": "The Cc addresses must be a list or separated by commas.",
        "too_many": "There can be at most 100 Cc addresses.",
    },
}


def _email_addresses(value, field: str, *, required: bool) -> list[str]:
    if value in (None, ""):
        raw = []
    elif isinstance(value, str):
        raw = [item.strip() for item in value.split(",")]
    elif isinstance(value, list):
        raw = [str(item or "").strip() for item in value]
    else:
        raise ValueError(_EMAIL_MESSAGES[field]["list"])
    normalized, seen = [], set()
    for item in raw:
        if not item:
            continue
        address = _email_address(item, field)
        key = address.casefold()
        if key not in seen:
            normalized.append(address)
            seen.add(key)
    if required and not normalized:
        raise ValueError(_EMAIL_MESSAGES[field]["required"])
    if len(normalized) > 100:
        raise ValueError(_EMAIL_MESSAGES[field]["too_many"])
    return normalized


def _email_address(value, field: str) -> str:
    invalid = _EMAIL_MESSAGES[field]["invalid"]
    text = str(value or "").strip()
    if not text or len(text) > 320 or "\r" in text or "\n" in text or text.count("@") != 1:
        raise ValueError(invalid)
    local, domain = text.rsplit("@", 1)
    if not _EMAIL_LOCAL.fullmatch(local):
        raise ValueError(invalid)
    try:
        ascii_domain = domain.rstrip(".").encode("idna").decode("ascii")
    except UnicodeError as error:
        raise ValueError(invalid) from error
    labels = ascii_domain.split(".")
    if not ascii_domain or len(ascii_domain) > 253 or any(not _DOMAIN_LABEL.fullmatch(label) for label in labels):
        raise ValueError(invalid)
    return f"{local}@{ascii_domain.casefold()}"


# What people see for a setting that is not a yes or no, or not a whole number
# in range: plain words for each setting a user can reach, never its field name
# (#736 Test Engineer L-3; catalogued in src/webui/i18n). Other keys keep the
# generic message, which names the key for API callers.
_BOOLEAN_MESSAGES = {
    "components_v2": "Use Components v2 must be on or off (true or false).",
    "include_metadata": "Include event metadata must be on or off (true or false).",
    CUSTOM_TRANSPORT_KEY: "The custom transport setting must be on or off (true or false).",
    "sign_hmac": "Signing must be on or off (true or false).",
    "allow_private_network": "Private-network delivery can only be approved or withdrawn (true or false).",
}
_WHOLE_NUMBER_MESSAGES = {
    "timeout_seconds": "The timeout must be a whole number of seconds.",
    "port": "The port must be a whole number.",
}
_RANGE_MESSAGES = {
    "timeout_seconds": "The timeout must be between {minimum} and {maximum} seconds.",
    "port": "The port must be between {minimum} and {maximum}.",
}
# Credential values sent among the settings by mistake.
_MISPLACED_MESSAGES = {
    "hmac_secret": "The signing key belongs in the credential, not in the settings.",
}


# A setting this destination type does not have (switching types, an import):
# named by its label for every setting a WebUI form or an import can carry
# (#737 Test Engineer L-5). Other keys keep the generic message, which names
# the key for API callers.
_NOT_APPLICABLE_MESSAGES = {
    "components_v2": "“Use Components v2” applies only to Discord destinations.",
    "include_metadata": "“Include event metadata” applies only to Slack destinations.",
    "message_style": "The message style does not apply to this destination type.",
    "method": "The method applies only to generic webhook destinations.",
    "headers": "Headers apply only to generic webhook destinations.",
    "body_template": "The body template applies only to generic webhook destinations.",
    "timeout_seconds": "The timeout applies only to generic webhook destinations.",
    "sign_hmac": "Signing applies only to generic webhook destinations.",
    CUSTOM_TRANSPORT_KEY: "Custom transport applies only to generic webhook destinations.",
    "allow_private_network": "Private-network delivery applies only to generic webhook and email destinations.",
}


def _unknown(settings, allowed):
    unknown = sorted(str(key) for key in set(settings) - allowed)
    if unknown:
        if unknown[0] in _MISPLACED_MESSAGES:
            raise ValueError(_MISPLACED_MESSAGES[unknown[0]])
        if unknown[0] in _NOT_APPLICABLE_MESSAGES:
            raise ValueError(_NOT_APPLICABLE_MESSAGES[unknown[0]])
        raise ValueError(f"unsupported destination setting: {unknown[0]}")


def _boolean(settings, key, default):
    value = settings.get(key, default)
    if not isinstance(value, bool):
        if key in _BOOLEAN_MESSAGES:
            raise ValueError(_BOOLEAN_MESSAGES[key])
        raise ValueError(f"destination setting {key} must be true or false")
    return value


def _integer(settings, key, default, minimum, maximum):
    value = settings.get(key, default)

    def not_whole():
        if key in _WHOLE_NUMBER_MESSAGES:
            return ValueError(_WHOLE_NUMBER_MESSAGES[key])
        return ValueError(f"destination setting {key} must be an integer")

    # Whole numbers only: 7.5 is refused rather than stored as 7. A string of
    # digits ("7") stays accepted, as before, for older clients and YAML.
    if isinstance(value, bool) or (isinstance(value, float) and not value.is_integer()):
        raise not_whole()
    if isinstance(value, str) and not value.strip().lstrip("+-").isdigit():
        raise not_whole()
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError) as error:
        raise not_whole() from error
    if not minimum <= number <= maximum:
        if key in _RANGE_MESSAGES:
            raise ValueError(_RANGE_MESSAGES[key].format(minimum=minimum, maximum=maximum))
        raise ValueError(
            f"destination setting {key} must be between {minimum} and {maximum}"
        )
    return number


def _bounded_template(value, depth=0):
    if depth > 6:
        raise ValueError("The body template must not be nested more than six levels deep.")
    if isinstance(value, dict):
        if len(value) > 64:
            raise ValueError("An object in the body template has more than 64 keys.")
        for key, item in value.items():
            if not str(key) or len(str(key)) > 128:
                raise ValueError("A key in the body template is empty or longer than 128 characters.")
            _bounded_template(item, depth + 1)
    elif isinstance(value, list):
        if len(value) > 128:
            raise ValueError("A list in the body template has more than 128 items.")
        for item in value:
            _bounded_template(item, depth + 1)
    elif isinstance(value, str):
        if len(value) > 4096:
            raise ValueError("A text in the body template is longer than 4096 characters.")
    elif value is not None and not isinstance(value, (bool, int, float)):
        raise ValueError("The body template must contain only JSON values.")
