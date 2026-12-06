"""Round-11 PR-E backend lows: health caps, Slack host, Routing Flow rule
text, and the Filtering overview's named filters."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from outputs.settings import validate_destination_secret_url
from storage.database import Database
from storage.health import HealthCheckService
from test_platform_api import call, login, platform_api  # noqa: F401
from test_route_destination_api import (  # noqa: F401
    api,
    create_destination,
    create_route,
)
from test_route_destination_api import login as admin_login


ROOT = Path(__file__).resolve().parents[1]
SOURCE = set(json.loads((ROOT / "src" / "webui" / "i18n" / "source.json").read_text(encoding="utf-8")))


class _Rows:
    def __init__(self, value):
        self.value = value

    def fetchone(self):
        return [self.value]


class _Connection:
    def __init__(self, result):
        self.result = result

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, _sql, *_args):
        return _Rows(self.result)

    def set_progress_handler(self, _handler, _steps):
        pass


class _IntegrityDatabase:
    _created = iter(range(1_000_000))

    def __init__(self, result):
        self.result = result
        # Each fake is its own database, so integrity results are not shared.
        self.path = f"memory-{next(_IntegrityDatabase._created)}"

    def connect(self):
        return _Connection(self.result)

    def maintenance_waiting(self):
        return False


def test_sqlite_integrity_result_is_a_value_of_a_catalogued_template():
    # L2: the raw SQLite text is a value, never the template.
    result = "*** in database main ***\nPage 7: btreeInitPage() returns error code 11"
    check = HealthCheckService(_IntegrityDatabase(result), None)._database()

    assert check["status"] == "error"
    assert check["detail_parts"] == [{"message": "integrity check: {0}", "values": [result]}]
    assert "integrity check: {0}" in SOURCE
    # A healthy result reads as a plain message, not SQLite's raw "ok"
    # (UI walk UI-EN-30).
    assert HealthCheckService(_IntegrityDatabase("ok"), None)._database()["detail_parts"] == [
        {"message": "Integrity check passed", "values": []}
    ]


def test_detail_parts_are_capped_like_detail():
    # L5: values are cut to 500 characters and only the parts that start
    # inside detail's 500 characters are kept, at most 16.
    long_name = "n" * 2000
    parts = [HealthCheckService._part("owners: {0}", long_name)] + [
        HealthCheckService._part("{0} failed attempt to deleted destinations|{0} failed attempts to deleted destinations", index)
        for index in range(40)
    ]
    check = HealthCheckService._check("recent_delivery", False, "Recent delivery failures", parts)

    assert len(check["detail"]) <= 500
    assert check["detail_parts"] == [{"message": "owners: {0}", "values": ["n" * 500]}]

    many = [HealthCheckService._part("disabled") for _ in range(40)]
    capped = HealthCheckService._check("mailbox_sync", False, "Mailbox synchronization", many)
    assert len(capped["detail_parts"]) == HealthCheckService.MAXIMUM_DETAIL_PARTS
    assert capped["detail"] == "; ".join(
        part["message"] for part in capped["detail_parts"]
    )[:500]


@pytest.mark.parametrize(
    "url",
    ["https://hooks.slack.com/services/T0/B0/x", "https://HOOKS.slack-gov.com/services/T0/B0/x"],
)
def test_slack_destination_accepts_slack_webhook_hosts(url):
    validate_destination_secret_url("slack", url)
    validate_destination_secret_url("slack", {"url": url})


def test_slack_destination_refuses_another_host_at_save():
    # TE low: delivery only posts to Slack's hosts, so saving refuses others.
    message = (
        "Slack webhook URL must point to hooks.slack.com or hooks.slack-gov.com, "
        "for example one that starts with https://hooks.slack.com/services/."
    )
    with pytest.raises(ValueError) as error:
        validate_destination_secret_url("slack", "https://mock-dev.example.com/synthetic/slack")
    assert str(error.value) == message
    assert message in SOURCE
    # Other output types keep accepting any public HTTPS host.
    validate_destination_secret_url("webhook", "https://mock-dev.example.com/synthetic/webhook")


def test_slack_destination_api_reports_the_host_rule(platform_api):  # noqa: F811
    headers = login(platform_api)
    response = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Slack on a mock host",
            "output_type": "slack",
            "settings": {},
            "secret": {"url": "https://mock-dev.example.com/synthetic/slack"},
        },
        headers,
    )
    assert response.status == 400
    assert "hooks.slack.com" in json.dumps(response.payload)


def test_routing_flow_sends_structured_rules_without_server_english(api):  # noqa: F811
    # Gap 63: current allow/block rules travel only as policy_rules.
    headers = admin_login(api)
    grafana = create_route(api, headers, "Grafana rule text", source="grafana")
    destination = create_destination(api, headers, "Rule text destination", [grafana["id"]])
    api["service"].platform.filters.set_rules(
        api["admin"].actor,
        destination["id"],
        "grafana",
        {"policy": [{"action": "block", "conditions": {"severity": ["warning", "critical"]}}]},
    )

    flow = call(api, "GET", "/api/v2/routing-flow/10m", headers=headers).payload
    policies = [
        policy
        for link in flow["links"]
        if link["destination_id"] == destination["id"]
        for policy in link.get("policies", [])
        if policy.get("source") == "grafana"
    ]

    assert policies, flow["links"]
    for policy in policies:
        assert policy["policy_rules"] == [
            {"action": "block", "conditions": {"severity": ["warning", "critical"]}}
        ]
        assert policy["legacy_clauses"] == []
        assert policy["rules"] == {}
        assert not any(key.startswith("__policy_") for key in policy["labels"])
        encoded = json.dumps(policy)
        assert " AND " not in encoded and "BLOCK" not in encoded


def test_admin_does_not_see_another_owners_empty_named_filter(platform_api):  # noqa: F811
    # CR700-L1: a named filter without integration filters is listed only for
    # its owner, never for an administrator looking at another account.
    owner_headers = login(platform_api, "owner-user", "owner secure password", client="127.0.0.9")
    created = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Owner private webhook",
            "output_type": "webhook",
            "settings": {"method": "POST"},
            "shared": False,
            "secret": {"url": "https://example.invalid/events"},
        },
        owner_headers,
    )
    assert created.status == 201
    destination_id = created.payload["destination"]["id"]
    named = call(
        platform_api,
        "PUT",
        f"/api/v2/filters/destinations/{destination_id}",
        {"name": "Owner night shift"},
        owner_headers,
    )
    assert named.status == 200

    def listed(headers):
        overview = call(platform_api, "GET", "/api/v2/filters", headers=headers).payload
        return [item for item in overview["filters"] if item["destination_id"] == destination_id]

    [record] = listed(owner_headers)
    assert record["filter_name"] == "Owner night shift"
    assert listed(login(platform_api)) == []


def test_filters_overview_reads_each_filter_name_once(platform_api, monkeypatch):  # noqa: F811
    # CR700-L2: one filter_name() read per destination.
    headers = login(platform_api)
    for name in ("Count one", "Count two"):
        response = call(
            platform_api,
            "POST",
            "/api/v2/destinations",
            {
                "name": name,
                "output_type": "webhook",
                "settings": {"method": "POST"},
                "shared": True,
                "secret": {"url": "https://example.invalid/events"},
            },
            headers,
        )
        assert response.status == 201
        call(
            platform_api,
            "PUT",
            f"/api/v2/filters/destinations/{response.payload['destination']['id']}",
            {"name": f"{name} filter"},
            headers,
        )
    filters = platform_api["service"].platform.filters
    original = filters.filter_name
    reads = []

    def counted(destination_id):
        reads.append(destination_id)
        return original(destination_id)

    monkeypatch.setattr(filters, "filter_name", counted)
    overview = call(platform_api, "GET", "/api/v2/filters", headers=headers).payload

    assert {item["filter_name"] for item in overview["filters"]} >= {"Count one filter", "Count two filter"}
    assert len(reads) == len(set(reads))


def test_documented_patch_restores_api_only_webhook_settings(platform_api):  # noqa: F811
    # TE-R1: the recovery path the import warning names works and is documented.
    headers = login(platform_api)
    created = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": "Imported webhook",
            "output_type": "webhook",
            "settings": {"message_style": "modern"},
            "enabled": False,
            "shared": True,
            "secret": {"url": "https://example.invalid/events"},
        },
        headers,
    )
    assert created.status == 201
    destination_id = created.payload["destination"]["id"]
    restored = call(
        platform_api,
        "PATCH",
        f"/api/v2/destinations/{destination_id}",
        {
            "settings": {
                "message_style": "modern",
                "method": "POST",
                "headers": {"X-Auth": "restored-value"},
                "body_template": {"text": "${title}"},
            },
            "enabled": True,
        },
        headers,
    )
    assert restored.status == 200
    settings = platform_api["service"].platform.destinations.get(
        platform_api["admin"].actor, destination_id
    ).settings
    assert settings["headers"] == {"X-Auth": "restored-value"}
    assert settings["body_template"] == {"text": "${title}"}
    # Ruben's decisions (3 Dec 2026): the owner's restore is also the review
    # that turns the custom transport on.
    assert settings["custom_transport"] is True

    portability = (ROOT / "docs" / "data-portability.md").read_text(encoding="utf-8")
    webui = (ROOT / "docs" / "webui.md").read_text(encoding="utf-8")
    assert "### Restoring custom webhook headers and body templates" in portability
    assert "PATCH /api/v2/destinations/<id>" in portability
    assert "for a generic webhook are API-only settings" in " ".join(webui.split())


@pytest.mark.parametrize(
    "output_type, settings, secret, fragment",
    [
        ("webhook", {}, {"url": "not-a-url"}, "complete https:// address"),
        ("webhook", {}, {"url": "http://example.invalid/hook"}, "complete https:// address"),
        ("webhook", {}, {"url": "https://user:pass@example.invalid/hook"}, "complete https:// address"),
        ("webhook", {}, {"url": "https://example.invalid/hook#part"}, "complete https:// address"),
        ("slack", {}, {"url": "https://mock-dev.example.com/synthetic/slack"}, "hooks.slack.com"),
        (
            "nowlert_mobile",
            {"base_url": "https://mobile.example.com", "topic_id": "6f1c2a8e-4d1b-4c55-9f7e-2a7b9c3d4e5f"},
            {"api_token": ""},
            "publish key",
        ),
    ],
)
def test_admin_creating_for_another_user_validates_the_url(  # noqa: F811
    platform_api, output_type, settings, secret, fragment
):
    # Gate 2 docs M-14: the administrator path that creates a private
    # destination for another account applies the same checks as the normal
    # create, before anything is written.
    headers = login(platform_api)
    response = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": f"For owner {output_type}",
            "output_type": output_type,
            "settings": settings,
            "owner_user_id": platform_api["owner"].id,
            "shared": False,
            "secret": secret,
        },
        headers,
    )
    assert response.status == 400, response.payload
    assert fragment in response.payload["error"]
    with platform_api["database"].connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM destinations").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM secret_records").fetchone()[0] == 0


def test_admin_creating_for_another_user_accepts_a_valid_url(platform_api):  # noqa: F811
    response = call(
        platform_api,
        "POST",
        "/api/v2/destinations",
        {
            "name": "For owner valid",
            "output_type": "webhook",
            "settings": {},
            "owner_user_id": platform_api["owner"].id,
            "shared": False,
            "secret": {"url": "https://hooks.example.com/nowlert"},
        },
        login(platform_api),
    )
    assert response.status == 201, response.payload
