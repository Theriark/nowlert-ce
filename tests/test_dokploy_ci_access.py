"""Contracts for GitHub Actions access to the protected Dokploy control plane."""

from __future__ import annotations

import importlib.util
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DOKPLOY_RELEASE = ROOT / ".github" / "scripts" / "dokploy_release.py"
WORKFLOWS = {
    "development": ROOT / ".github" / "workflows" / "ci.yml",
    "stage": ROOT / ".github" / "workflows" / "promote-stage.yml",
    "release": ROOT / ".github" / "workflows" / "release.yml",
}


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class DummyResponse:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def read(self):
        return b"{}"


def _capture_headers(monkeypatch, module, call):
    captured = {}

    def fake_urlopen(request, timeout):
        captured["headers"] = {
            key.lower(): value for key, value in request.header_items()
        }
        return DummyResponse()

    monkeypatch.setattr(module.urllib.request, "urlopen", fake_urlopen)
    call()
    return captured["headers"]


def _set_machine_auth_env(monkeypatch):
    monkeypatch.setenv("DOKPLOY_URL", "https://dokploy.theriark.com")
    monkeypatch.setenv("DOKPLOY_API_KEY", "dokploy-test-key")
    monkeypatch.setenv("CF_ACCESS_CLIENT_ID", "ci-client.access")
    monkeypatch.setenv("CF_ACCESS_CLIENT_SECRET", "ci-client-secret")


def test_release_helper_sends_cloudflare_service_auth_and_ci_user_agent(monkeypatch):
    module = load_module("dokploy_release", DOKPLOY_RELEASE)
    _set_machine_auth_env(monkeypatch)

    headers = _capture_headers(
        monkeypatch,
        module,
        lambda: module.request_json(
            "GET",
            "application.one",
            query={"applicationId": "ivj7Ixgw2cP29g6riR2AH"},
        ),
    )

    assert headers["x-api-key"] == "dokploy-test-key"
    assert headers["cf-access-client-id"] == "ci-client.access"
    assert headers["cf-access-client-secret"] == "ci-client-secret"
    assert headers["user-agent"] == "Theriark-GitHub-Actions/1.0"


def test_all_dokploy_workflows_use_shared_cloudflare_machine_auth_secrets():
    for name, path in WORKFLOWS.items():
        workflow = path.read_text(encoding="utf-8")
        assert (
            "CF_ACCESS_CLIENT_ID: ${{ secrets.CF_ACCESS_CLIENT_ID }}" in workflow
        ), name
        assert (
            "CF_ACCESS_CLIENT_SECRET: ${{ secrets.CF_ACCESS_CLIENT_SECRET }}" in workflow
        ), name


def test_development_ci_targets_vm09_and_flattened_hostname():
    workflow = WORKFLOWS["development"].read_text(encoding="utf-8")

    assert (
        "DOKPLOY_CE_DEVELOPMENT_APPLICATION_ID: ${{ vars.CE_DEVELOPMENT_APPLICATION_ID }}"
        in workflow
    )
    assert "ivj7Ixgw2cP29g6riR2AH" not in workflow
    assert '"${CE_DEVELOPMENT_URL}" != */' in workflow
    # The environment URL is a repository variable, never hard-coded.
    assert "CE_DEVELOPMENT_URL: ${{ vars.CE_DEVELOPMENT_URL }}" in workflow
    assert '--health-url "${CE_DEVELOPMENT_URL}/api/health"' in workflow
    assert "theriark.dev" not in workflow

    assert "LZHV0rpjSvusK9k9MGGpp" not in workflow
    assert "https://ce-dev.nowlert.theriark.com/api/health" not in workflow
    assert "https://ce-dev.nowlert.theriark.dev/api/health" not in workflow



def test_development_live_webui_acceptance_uses_cloudflare_service_token():
    workflow = WORKFLOWS["development"].read_text(encoding="utf-8")
    marker = "- name: Verify deployed WebUI acceptance bundle"
    assert marker in workflow
    live_check = workflow[workflow.index(marker):]

    assert 'CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}' in live_check
    assert 'CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}' in live_check
    assert 'User-Agent: Theriark-GitHub-Actions/1.0' in live_check
    assert 'BASE_URL="${CE_DEVELOPMENT_URL}"' in live_check
    assert 'nowlert-ui-build' in live_check
    assert 'qa_patch.css?v=${UI_BUILD}' in live_check
    assert 'app.js?v=${UI_BUILD}' in live_check


def test_development_live_webui_acceptance_checks_first_run_onboarding_styles():
    workflow = WORKFLOWS["development"].read_text(encoding="utf-8")
    marker = "- name: Verify deployed WebUI acceptance bundle"
    live_check = workflow[workflow.index(marker):]

    assert "BOOTSTRAP_ONBOARDING_CSS_BUILD" in live_check
    assert "/ui/bootstrap_onboarding.css?v=${BOOTSTRAP_ONBOARDING_CSS_BUILD}" in live_check
    assert "#bootstrap-view.bootstrap-onboarding" in live_check



def test_live_webui_acceptance_does_not_pipe_large_assets_into_grep_q():
    workflow = WORKFLOWS["development"].read_text(encoding="utf-8")
    marker = "- name: Verify deployed WebUI acceptance bundle"
    assert marker in workflow
    live_check = workflow[workflow.index(marker):]

    # With pipefail, "printf large-body | grep -q" can fail after grep finds a
    # match because printf receives SIGPIPE. Here-strings keep a successful
    # match successful and make this live gate deterministic.
    assert "printf '%s' \"${HTML}\" | grep -Fq" not in live_check
    assert "printf '%s' \"${CSS}\" | grep -Fq" not in live_check
    assert "printf '%s' \"${APP}\" | grep -Fq" not in live_check
    assert "printf '%s' \"${OWNERSHIP}\" | grep -Fq" not in live_check
    assert "require_contains()" in live_check
    assert 'grep -Fq "$needle" <<< "$haystack"' in live_check
    assert 'require_contains "qa_patch.css marker" "round-18 acceptance corrections"' in live_check
    assert 'require_contains "app.js preview" "Preview completed."' in live_check
