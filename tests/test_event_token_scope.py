"""Event API token source scope on /api/events, /api/preview and /api/test-send."""

from __future__ import annotations

import pytest

import api.platform as platform_module

from api.security import hash_password
from api.service import APIService
from dispatcher import Dispatcher
from storage.database import Database
from storage.users import UserStore


PASSWORD = "correct horse battery staple"


class Configuration:
    def __init__(self, data):
        self.data = data

    def get(self, *keys, default=None):
        value = self.data
        for key in keys:
            if not isinstance(value, dict) or key not in value:
                return default
            value = value[key]
        return value


class RecordingRouter:
    def __init__(self):
        self.items = []

    def route(self, notification):
        self.items.append(notification)
        return True


def fast_hash(password: str) -> str:
    return hash_password(password, salt=b"\x07" * 16, iterations=1_000)


@pytest.fixture
def scoped(tmp_path, monkeypatch):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()

    def users(database_value):
        return UserStore(database_value, password_hasher=fast_hash)

    monkeypatch.setattr(platform_module, "UserStore", users)
    admin = users(database).bootstrap_admin("administrator", PASSWORD)
    router = RecordingRouter()
    service = APIService(
        Dispatcher(),
        router,
        Configuration({
            "api": {"enabled": True},
            "platform": {
                "enabled": True,
                "state_dir": str(tmp_path / "state"),
                "secure_cookies": False,
            },
        }),
        platform_database=database,
    )
    tokens = service.platform.tokens
    values = {}
    for role in ("admin", "application"):
        credentials = tokens.create(
            admin.actor,
            admin.id,
            f"Scoped {role}",
            source_scopes=["home_lab"],
            role=role,
        )
        values[role] = credentials.value
    return {"service": service, "router": router, "tokens": values}


def event(source):
    return {
        "schema": "nowlert.event.v1",
        "source": source,
        "title": "Synthetic scope check",
        "message": "Token scope validation.",
        "severity": "warning",
        "status": "active",
    }


def send(scoped, path, payload, token, client="127.0.0.1"):
    response = scoped["service"].handle_http(
        "POST",
        path,
        payload,
        {"Authorization": f"Bearer {token}"},
        client,
    )
    return response.status, response.payload


def test_admin_token_in_scope_can_preview_and_test_send(scoped):
    token = scoped["tokens"]["admin"]

    status, body = send(
        scoped, "/api/preview", {"event": event("home_lab"), "output": "discord"}, token
    )
    assert status == 200
    assert "preview" in body

    status, body = send(scoped, "/api/test-send", {"event": event("home_lab")}, token)
    assert status == 200
    assert body == {"delivered": True}
    assert [item.source for item in scoped["router"].items] == ["home_lab"]


@pytest.mark.parametrize("path", ["/api/preview", "/api/test-send"])
@pytest.mark.parametrize("role", ["admin", "application"])
def test_out_of_scope_token_is_refused_like_events(scoped, path, role):
    token = scoped["tokens"][role]
    payload = {"event": event("other_source"), "output": "discord"}

    status, body = send(scoped, path, payload, token)
    events_status, events_body = send(
        scoped, "/api/events", event("other_source"), token, client="127.0.0.2"
    )

    assert (status, body) == (401, None)
    assert (events_status, events_body) == (401, None)
    assert scoped["router"].items == []


def test_application_token_in_scope_is_still_not_admin(scoped):
    token = scoped["tokens"]["application"]
    status, _ = send(scoped, "/api/test-send", {"event": event("home_lab")}, token)
    assert status == 401
    assert scoped["router"].items == []


def test_events_endpoint_is_unchanged(scoped):
    for role in ("admin", "application"):
        status, body = send(
            scoped, "/api/events", event("home_lab"), scoped["tokens"][role]
        )
        assert status == 202
        assert body == {"accepted": True, "delivered": True}


def test_browser_session_is_not_an_event_api_credential(scoped):
    service = scoped["service"]
    login = service.handle_http(
        "POST",
        "/api/v2/session",
        {"username": "administrator", "password": PASSWORD},
        {},
        "127.0.0.1",
    )
    assert login.status == 200
    cookie = next(
        value.split(";", 1)[0]
        for name, value in login.headers
        if name == "Set-Cookie" and "session=" in value
    )
    for path in ("/api/preview", "/api/test-send"):
        response = service.handle_http(
            "POST",
            path,
            {"event": event("home_lab")},
            {"Cookie": cookie},
            "127.0.0.3",
        )
        assert response.status == 401
    assert scoped["router"].items == []


# Tokens defined in config.yaml (installations without the platform database,
# or before their tokens move to it) follow the same source scope: an admin
# token is not a bypass.


def legacy_service(sources):
    from api.security import hash_token

    router = RecordingRouter()
    secret = "legacy-admin-token-value"
    service = APIService(
        Dispatcher(),
        router,
        Configuration({
            "api": {
                "enabled": True,
                "tokens": {
                    "legacy-admin": {
                        "token_sha256": hash_token(secret),
                        "role": "admin",
                        "sources": list(sources),
                        "rate_limit_per_minute": 60,
                    }
                },
            },
        }),
    )
    return {"service": service, "router": router}, secret


@pytest.mark.parametrize("path", ["/api/events", "/api/preview", "/api/test-send"])
def test_legacy_admin_token_is_held_to_its_sources(path):
    legacy, secret = legacy_service(["home_lab"])
    payload = event("another_source") if path == "/api/events" else {"event": event("another_source")}
    status, body = send(legacy, path, payload, secret)
    assert status == 401
    assert body is None
    assert legacy["router"].items == []


@pytest.mark.parametrize("path", ["/api/events", "/api/preview", "/api/test-send"])
def test_legacy_admin_token_in_scope_is_accepted(path):
    legacy, secret = legacy_service(["home_lab"])
    payload = event("home_lab") if path == "/api/events" else {"event": event("home_lab"), "output": "discord"}
    status, _ = send(legacy, path, payload, secret)
    assert status == (202 if path == "/api/events" else 200)


def test_legacy_admin_token_with_every_source():
    legacy, secret = legacy_service(["*"])
    status, _ = send(legacy, "/api/test-send", {"event": event("another_source")}, secret)
    assert status == 200


def test_legacy_admin_principal_allows_only_its_sources():
    from api.security import Principal

    principal = Principal("legacy-admin", "admin", frozenset({"home_lab"}), 60)
    assert principal.allows("home_lab") is True
    assert principal.allows("another_source") is False
    assert Principal("all", "admin", frozenset({"*"}), 60).allows("another_source") is True
