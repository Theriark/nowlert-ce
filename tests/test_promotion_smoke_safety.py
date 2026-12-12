"""Safety contract for notification-silent release promotions."""

from __future__ import annotations

import importlib.util
import inspect
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / ".github" / "scripts" / "dokploy_release.py"
STAGE_APPLICATION_ID = "x9zOew6dmrn-jmcnFbllk"


def load_helper():
    spec = importlib.util.spec_from_file_location("nowlert_dokploy_release", HELPER)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_release_reads_stage_identity_from_repository_variables() -> None:
    text = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    env = yaml.safe_load(text)["jobs"]["release"]["env"]

    # The Stage application and URL are repository variables, never hard-coded.
    assert env["CE_STAGE_APPLICATION_ID"] == "${{ vars.CE_STAGE_APPLICATION_ID }}"
    assert env["CE_STAGE_URL"] == "${{ vars.CE_STAGE_URL }}"
    assert env["CE_STAGE_HEALTH_URL"] == "${{ vars.CE_STAGE_URL }}/api/health"
    assert "theriark.dev" not in text
    assert STAGE_APPLICATION_ID not in text
    # The fail-fast check covers both variables and rejects a trailing slash.
    assert "CE_STAGE_URL CE_STAGE_APPLICATION_ID; do" in text
    assert '[[ "${!name}" != */ ]]' in text
    assert "must not end with a slash" in text


def test_release_workflow_yaml_is_valid() -> None:
    for relative in (
        ".github/workflows/promote-stage.yml",
        ".github/workflows/release.yml",
    ):
        payload = yaml.safe_load((ROOT / relative).read_text(encoding="utf-8"))
        assert isinstance(payload, dict), relative

    assert not (ROOT / ".github" / "workflows" / "promote-production-reference.yml").exists()


def test_stage_promotion_targets_migrated_vm09_application_and_hostname() -> None:
    stage = (ROOT / ".github" / "workflows" / "promote-stage.yml").read_text(
        encoding="utf-8"
    )

    assert "CE_STAGE_APPLICATION_ID: ${{ vars.CE_STAGE_APPLICATION_ID }}" in stage
    assert "CE_DEVELOPMENT_APPLICATION_ID: ${{ vars.CE_DEVELOPMENT_APPLICATION_ID }}" in stage
    assert STAGE_APPLICATION_ID not in stage
    assert "must not end with a slash" in stage
    # Environment URLs are repository variables, never hard-coded.
    assert "CE_STAGE_HEALTH_URL: ${{ vars.CE_STAGE_URL }}/api/health" in stage
    assert "CE_DEVELOPMENT_HEALTH_URL: ${{ vars.CE_DEVELOPMENT_URL }}/api/health" in stage
    assert "theriark.dev" not in stage
    assert "D0aI55MKe3G77LFdQcPdY" not in stage
    assert "https://ce-stage.nowlert.theriark.com/api/health" not in stage


def test_automatic_stage_promotion_has_zero_active_delivery_test_paths() -> None:
    forbidden = (
        "run-schedule",
        "stage_ce_qa_schedule_id",
        "prodref_ce_smoke_schedule_id",
        "schedule-id",
        "/api/v2",
    )

    content = (ROOT / ".github" / "workflows" / "promote-stage.yml").read_text(
        encoding="utf-8"
    )
    folded = content.casefold()
    assert "promotion-smoke" in content
    assert "external notification delivery during promotion: disabled" in folded
    assert "STAGE CE SILENT PROMOTION SMOKE PASSED" in content
    assert "aws-actions/configure-aws-credentials" not in content
    assert "GitHubActions-NowlertCE-LedgerWriter" not in content
    assert "ledger.py" not in content
    assert "id-token: write" not in content
    for value in forbidden:
        assert value not in folded, value


def test_stage_full_gate_runs_complete_suite_without_external_network() -> None:
    content = (ROOT / ".github" / "workflows" / "promote-stage.yml").read_text(
        encoding="utf-8"
    )
    assert "requirements-dev.txt" in content
    assert "env -i" in content
    assert '"${UNSHARE_BIN}" --net' in content
    assert "route show default" in content
    assert "addr show scope global" in content
    assert "PASS: promotion gate network namespace has no default route" in content
    assert '"${PYTHON_BIN}" -m pytest -q' in content
    assert "STAGE CE SILENT FULL GATE PASSED" in content


def test_promotion_smoke_function_is_passive_and_read_only() -> None:
    helper = load_helper()
    smoke = inspect.getsource(helper.promotion_smoke)
    folded = smoke.casefold()

    assert "wait_health(" in smoke
    assert "current_image(" in smoke
    assert "notification delivery tests disabled" in folded

    for forbidden in (
        "request_json(",
        "run_schedule(",
        "schedule.runmanually",
        "urllib.request",
        "post",
        "smtp",
        "/api/v2",
        "firing",
        "resolved",
    ):
        assert forbidden not in folded, forbidden

    health = inspect.getsource(helper.wait_health).casefold()
    assert "urllib.request.request(" in health
    assert "data=" not in health
    assert 'method="post"' not in health

    image_lookup = inspect.getsource(helper.current_image).casefold()
    assert '"get"' in image_lookup
    assert '"post"' not in image_lookup


def test_release_trusts_only_the_candidate_the_silent_gate_sealed() -> None:
    stage = (ROOT / ".github" / "workflows" / "promote-stage.yml").read_text(
        encoding="utf-8"
    )
    workflow = (ROOT / ".github" / "workflows" / "release.yml").read_text(
        encoding="utf-8"
    )

    # promote-stage.yml seals the candidate only after the silent full gate.
    assert stage.index("STAGE CE SILENT FULL GATE PASSED") < stage.index(
        "- name: Tag the release candidate"
    )
    # release.yml releases the stage head only when Stage runs the digest that
    # candidate sealed, and never deploys or runs delivery tests itself.
    assert "release_tags.py stage-candidate" in workflow
    assert "dokploy_release.py current-image" in workflow
    assert "dokploy_release.py deploy" not in workflow
    assert "promotion-smoke" not in workflow
    assert "run-schedule" not in workflow
    assert "production_reference_run_id" not in workflow
    assert "CE_PRODREF_APPLICATION_ID" not in workflow
    assert "aws-actions/configure-aws-credentials" not in workflow
    assert "GitHubActions-NowlertCE-LedgerWriter" not in workflow
    assert "ledger.py" not in workflow
    assert "id-token: write" not in workflow
    assert "Production deployment: none (CE)" in workflow


def test_release_pipeline_has_no_aws_ledger_dependency() -> None:
    stage = (ROOT / ".github" / "workflows" / "promote-stage.yml").read_text(
        encoding="utf-8"
    )
    release = (ROOT / ".github" / "workflows" / "release.yml").read_text(
        encoding="utf-8"
    )

    assert not (ROOT / ".github" / "scripts" / "ledger.py").exists()
    assert not (ROOT / "tests" / "test_ledger.py").exists()

    for workflow in (stage, release):
        assert "aws-actions/configure-aws-credentials" not in workflow
        assert "GitHubActions-NowlertCE-LedgerWriter" not in workflow
        assert "theriark-ops-ledger" not in workflow
        assert "ledger.py" not in workflow
        assert "id-token: write" not in workflow


def test_legacy_schedule_runner_remains_available_but_is_not_auto_promoted() -> None:
    helper = load_helper()
    assert callable(helper.run_schedule)

    stage = (ROOT / ".github" / "workflows" / "promote-stage.yml").read_text(
        encoding="utf-8"
    )
    assert "run-schedule" not in stage
    assert not (ROOT / ".github" / "workflows" / "promote-production-reference.yml").exists()
