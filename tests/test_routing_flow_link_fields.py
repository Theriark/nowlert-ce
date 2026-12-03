"""Routing Flow link-level policies carry the field vocabulary (fields).

Code Reviewer note on #726: the link dialog got policies without fields, so
enum values showed raw (warn, warning) instead of translated labels with the
partial-label convention. The server now sends each policy's field
vocabulary; the WebUI words it with the same policySummary as the card.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from test_route_destination_api import api, call, create_destination, create_route, login  # noqa: F401


ROOT = Path(__file__).resolve().parents[1]
GERMAN = json.loads((ROOT / "src" / "webui" / "i18n" / "de.json").read_text(encoding="utf-8"))


def _link_policies(api, values):  # noqa: F811
    headers = login(api)
    route = create_route(api, headers, "Prometheus link labels", source="prometheus")
    destination = create_destination(api, headers, "Link labels destination", [route["id"]])
    api["service"].platform.filters.set_rules(
        api["admin"].actor,
        destination["id"],
        "prometheus",
        {"policy": [{"action": "block", "conditions": {"severity": values}}]},
    )
    flow = call(api, "GET", "/api/v2/routing-flow/10m", headers=headers).payload
    policies = [
        policy
        for link in flow["links"]
        if link["destination_id"] == destination["id"]
        for policy in link.get("policies", [])
        if policy.get("source") == "prometheus"
    ]
    assert policies, flow["links"]
    return policies


def test_link_policies_carry_the_field_vocabulary_without_payload_paths(api):  # noqa: F811
    [policy] = _link_policies(api, ["warn"])

    severity = next(field for field in policy["fields"] if field["key"] == "severity")
    assert severity["kind"] == "enum"
    assert {"warn", "warning"} <= set(severity["values"])
    assert severity["label"] == "Severity"
    assert all("paths" not in field for field in policy["fields"])
    assert all(set(field) <= {"key", "label", "kind", "values"} for field in policy["fields"])


def _summaries(policies):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not available")
    result = subprocess.run(
        [node, str(ROOT / "tests" / "webui" / "policy_summary_cli.mjs")],
        input=json.dumps(policies),
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
        env={**os.environ, "NOWLERT_POLICY_SUMMARY_CLI": "1"},
    )
    return json.loads(result.stdout)


@pytest.mark.parametrize(
    "values, english, german_value",
    [
        (["warn"], "Block: Severity: Warning (warn)", f"{GERMAN['Warning']} (warn)"),
        (["warn", "warning"], "Block: Severity: Warning", GERMAN["Warning"]),
    ],
)
def test_link_summary_is_translated_in_english_and_german(api, values, english, german_value):  # noqa: F811
    policies = _link_policies(api, values)

    summaries = _summaries(policies)

    assert summaries["en"] == [english]
    [german] = summaries["de"]
    assert german.startswith(f"{GERMAN['Block']}: {GERMAN['Severity']}: ")
    assert german.endswith(german_value)
    # No raw enum value on its own: a raw value appears only inside the
    # partial-label brackets.
    shown = german.split(": ")[-1]
    assert shown in {german_value}
