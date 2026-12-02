"""Credential-safe text handling without importing runtime configuration."""

from __future__ import annotations

import base64
import binascii
import re


_SECRET_ASSIGNMENT = re.compile(
    r"(?i)\b(authorization|api[_ -]?key|password|secret|session[_ -]?id|"
    r"token)\b([\"']?\s*[:=]\s*)"
    r"(?:\"(?:\\[\s\S]|[^\"\\])*(?:\"|\\?\Z)|"
    r"'(?:\\[\s\S]|[^'\\])*(?:'|\\?\Z)|[^\s,;)}\]]+)"
)
_BEARER_SECRET = re.compile(r"(?i)\bbearer\s+[a-z0-9._~+/=-]+")
_BASIC_SECRET = re.compile(r"(?i)\bbasic\s+([a-z0-9+/]{4,}={0,2})(?![a-z0-9+/=])")
# user:password@ (or a lone user token@) in front of a URL host.
_URL_USERINFO = re.compile(r"(?i)\b([a-z][a-z0-9+.-]*://)[^/\s@?#]+@")
_DISCORD_WEBHOOK = re.compile(
    r"(?i)(https://(?:canary\.|ptb\.)?discord(?:app)?\.com/api/webhooks/)"
    r"[^\s/]+/[^\s)\]}]+"
)
_TOKEN_QUERY = re.compile(r"(?i)([?&](?:api[_-]?key|secret|token)=)[^&#\s]+")


def _basic_credentials(match) -> str:
    # Only a token that decodes to "user:password" is a credential; ordinary
    # words after "basic" ("basic auth") are kept.
    token = match.group(1)
    try:
        decoded = base64.b64decode(token + "=" * (-len(token) % 4), validate=True)
    except (binascii.Error, ValueError):
        return match.group(0)
    if b":" not in decoded:
        return match.group(0)
    return "Basic <redacted>"


def sanitize_text(value) -> str:
    text = "" if value is None else str(value).strip()
    text = _BEARER_SECRET.sub("Bearer <redacted>", text)
    text = _BASIC_SECRET.sub(_basic_credentials, text)
    text = _URL_USERINFO.sub(r"\1<redacted>@", text)
    text = _SECRET_ASSIGNMENT.sub(
        lambda match: f"{match.group(1)}{match.group(2)}<redacted>",
        text,
    )
    text = _DISCORD_WEBHOOK.sub(r"\1<redacted>", text)
    return _TOKEN_QUERY.sub(r"\1<redacted>", text)
