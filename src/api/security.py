"""Token, password-hash, and rate-limit foundations for the local API."""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import secrets
import stat
import threading
import time

from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Principal:
    name: str
    role: str
    sources: frozenset[str]
    rate_limit_per_minute: int

    def allows(self, source: str) -> bool:
        # Every token, admin included, submits only the sources in its scope
        # ("*" for all), as platform tokens do.
        normalized = str(source or "").casefold()
        return "*" in self.sources or normalized in self.sources


def hash_token(value: str) -> str:
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()


def hash_password(password: str, salt: bytes | None = None, iterations: int = 600_000) -> str:
    """Return a portable PBKDF2 record for the v2.0 local-login layer."""

    if len(str(password)) < 12:
        raise ValueError("password must contain at least 12 characters")
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        str(password).encode("utf-8"),
        salt,
        iterations,
    )
    return f"pbkdf2_sha256${iterations}${salt.hex()}${digest.hex()}"


def verify_password(password: str, record: str) -> bool:
    try:
        algorithm, iterations, salt, expected = str(record).split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256",
            str(password).encode("utf-8"),
            bytes.fromhex(salt),
            int(iterations),
        ).hex()
    except (TypeError, ValueError):
        return False
    return hmac.compare_digest(digest, expected)


_ALL_SOURCES_NOTED: set[str] = set()
_ALL_SOURCES_LOCK = threading.Lock()
_ALL_SOURCES_WARNING = (
    "API token %s is an admin token with no sources in config.yaml; it keeps "
    "access to every source (*). To limit it, create an Event API token with "
    "the integrations it needs and revoke this one."
)


def legacy_token_sources(name, settings: dict) -> list[str]:
    """The sources of a token defined in config.yaml.

    An admin token with no sources (missing or empty) was never limited
    before tokens followed their sources, so it keeps every source ("*").
    This is noted once per token, by name. An admin token that lists
    sources, and every application token, is held to the sources listed.
    """

    sources = settings.get("sources") or []
    if isinstance(sources, str):
        sources = [sources]
    sources = [str(item) for item in sources if str(item).strip()]
    role = str(settings.get("role") or "application").casefold()
    if role == "admin" and not sources:
        label = str(name)[:128]
        with _ALL_SOURCES_LOCK:
            first = label not in _ALL_SOURCES_NOTED
            _ALL_SOURCES_NOTED.add(label)
        if first:
            logging.getLogger("nowlert").warning(_ALL_SOURCES_WARNING, label)
        return ["*"]
    return sources


class TokenAuthenticator:
    def __init__(self, configuration):
        self.configuration = configuration

    def authenticate(
        self,
        supplied: str,
        source: str = "",
        require_admin: bool = False,
    ) -> Principal | None:
        candidate = str(supplied or "")
        tokens = self.configuration.get("api", "tokens", default={}) or {}
        if not candidate or not isinstance(tokens, dict):
            return None
        candidate_hash = hash_token(candidate)
        for name, settings in tokens.items():
            if not isinstance(settings, dict) or settings.get("enabled", True) is not True:
                continue
            expected_hash = self._expected_hash(settings)
            if not expected_hash or not hmac.compare_digest(candidate_hash, expected_hash):
                continue
            role = str(settings.get("role") or "application").casefold()
            sources = legacy_token_sources(name, settings)
            principal = Principal(
                name=str(name)[:128],
                role=role,
                sources=frozenset(str(item).casefold() for item in sources),
                rate_limit_per_minute=max(
                    1,
                    min(int(settings.get("rate_limit_per_minute", 60)), 10_000),
                ),
            )
            if require_admin and principal.role != "admin":
                return None
            if source and not principal.allows(source):
                return None
            return principal
        return None

    @staticmethod
    def _expected_hash(settings: dict) -> str:
        configured_hash = str(settings.get("token_sha256") or "").strip().casefold()
        if len(configured_hash) == 64 and all(ch in "0123456789abcdef" for ch in configured_hash):
            return configured_hash
        value = ""
        env_name = str(settings.get("token_env") or "").strip()
        file_name = str(settings.get("token_file") or "").strip()
        if env_name:
            value = os.environ.get(env_name, "")
        elif file_name:
            path = Path(file_name)
            try:
                flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
                descriptor = os.open(path, flags)
                with os.fdopen(descriptor, "r", encoding="utf-8") as stream:
                    details = os.fstat(stream.fileno())
                    if stat.S_ISREG(details.st_mode) and details.st_mode & 0o077 == 0:
                        value = stream.read(4097).strip()
                        if len(value) > 4096:
                            value = ""
            except OSError:
                value = ""
        return hash_token(value) if value else ""


class RateLimiter:
    """Small fixed-window limiter scoped to token identity and client address."""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self._entries: dict[tuple[str, str], tuple[int, float]] = {}
        self._lock = threading.Lock()

    def allow(self, principal: Principal, client: str) -> bool:
        key = (principal.name, str(client))
        now = self.clock()
        with self._lock:
            self._entries = {
                item: state
                for item, state in self._entries.items()
                if now - state[1] < 120
            }
            count, started = self._entries.get(key, (0, now))
            if now - started >= 60:
                count, started = 0, now
            if count >= principal.rate_limit_per_minute:
                self._entries[key] = (count, started)
                return False
            self._entries[key] = (count + 1, started)
            return True
