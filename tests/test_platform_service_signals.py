"""Signals the WebUI reads from the server: the per-start boot_id on
/api/health, the deployment environment on the session, the administrator's
previews of the busy and "could not start" answers, and the Interrupted
restore check, which every signed-in user sees."""

from __future__ import annotations

import json
import re

import pytest

import api.service as service_module
import storage.backups as backups_module
from test_platform_api import call, login, platform_api  # noqa: F401

USER = ("owner-user", "owner secure password")
PREVIEWS = ("/api/v2/diagnostics/busy-preview", "/api/v2/diagnostics/startup-preview")


def _preview_audits(platform):
    with platform["database"].connect() as connection:
        rows = connection.execute(
            "SELECT actor_user_id, resource_type, outcome, details_json FROM audit_events"
            " WHERE action = 'platform.diagnostics_preview' ORDER BY id"
        ).fetchall()
    return [(row[0], row[1], row[2], json.loads(row[3])) for row in rows]


def test_health_names_this_start_with_a_boot_id(platform_api):  # noqa: F811
    first = call(platform_api, "GET", "/api/health")
    second = call(platform_api, "GET", "/api/health")
    assert first.status == 200
    assert re.fullmatch(r"[0-9a-f]{32}", first.payload["boot_id"])
    assert second.payload["boot_id"] == first.payload["boot_id"] == service_module.BOOT_ID


@pytest.mark.parametrize("path", PREVIEWS)
def test_an_administrator_previews_the_busy_answer(platform_api, path):  # noqa: F811
    headers = login(platform_api)
    response = call(platform_api, "GET", path, headers=headers)
    assert response.status == 503
    assert response.payload == {
        "error": "Nowlert is busy right now. Try again in a moment.",
        "code": "database_busy",
        "path": path,
    }
    assert ("Retry-After", "1") in list(response.headers)
    kind = "busy" if "busy" in path else "startup"
    [(actor_id, resource_type, outcome, details)] = _preview_audits(platform_api)
    assert (actor_id, resource_type, outcome) == (platform_api["admin"].id, "platform", "success")
    assert details["kind"] == kind and details["request_path"] == path


@pytest.mark.parametrize("path", PREVIEWS)
def test_a_user_cannot_preview_and_nothing_is_audited(platform_api, path):  # noqa: F811
    headers = login(platform_api, *USER, client="127.0.0.8")
    response = call(platform_api, "GET", path, headers=headers)
    assert response.status == 403
    assert response.payload["error"] == "administrator access is required"
    assert response.payload["code"] == "operation_not_permitted"
    assert _preview_audits(platform_api) == []


@pytest.mark.parametrize("path", PREVIEWS)
def test_previews_only_answer_get(platform_api, path):  # noqa: F811
    headers = login(platform_api)
    response = call(platform_api, "POST", path, {}, headers)
    assert response.status == 405
    assert _preview_audits(platform_api) == []


@pytest.mark.parametrize(
    ("value", "expected"),
    [(None, None), ("development", "development"), (" Staging ", "stage"), ("prod", "production"), ("lab", None)],
)
def test_the_session_names_the_deployment_environment(platform_api, monkeypatch, value, expected):  # noqa: F811
    if value is None:
        monkeypatch.delenv("NOWLERT_DEPLOYMENT_ENVIRONMENT", raising=False)
    else:
        monkeypatch.setenv("NOWLERT_DEPLOYMENT_ENVIRONMENT", value)
    headers = login(platform_api, *USER, client="127.0.0.8")
    response = call(platform_api, "GET", "/api/v2/session", headers=headers)
    assert response.status == 200
    assert response.payload["deployment_environment"] == expected


@pytest.mark.parametrize("outcome", ["recovered", "uncertain", "failed"])
def test_every_user_sees_an_interrupted_restore(platform_api, monkeypatch, outcome):  # noqa: F811
    monkeypatch.setattr(
        backups_module, "restore_recovery",
        lambda _path: {"outcome": outcome, "safety_id": "state-0001", "count": 1},
    )
    headers = login(platform_api, *USER, client="127.0.0.8")
    response = call(platform_api, "GET", "/api/v2/health-checks", headers=headers)
    assert response.status == 200
    checks = {item["key"]: item for item in response.payload["checks"]}
    assert checks["interrupted_restore"]["name"] == "Interrupted restore"
    assert checks["interrupted_restore"]["detail_parts"][0]["message"] == "a restore was interrupted"

    # Only an administrator acknowledges an uncertain one.
    refused = call(platform_api, "POST", "/api/v2/backups/uncertain-restore/acknowledge", {}, headers)
    assert refused.status == 403
