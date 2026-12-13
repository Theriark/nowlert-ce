"""Preserve historical v2.5.2 assets and validate current v3.1.6 docs."""

from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[1]


def test_stable_documentation_uses_v316_and_preserves_v252_assets():
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    dockerhub = (ROOT / "DOCKERHUB_README.md").read_text(encoding="utf-8")
    webui = (ROOT / "docs" / "webui.md").read_text(encoding="utf-8")

    assert "v3.1.6" in readme
    assert "v3.1.6" in dockerhub

    # Historical v3.1.0 captures stay packaged but are no longer the preview;
    # the current captures live under docs/images/v27.0.0-rc.1/.
    historical_v310 = (
        "v3.1.0-dashboard.png",
        "v3.1.0-routing-flow.png",
        "v3.1.0-destinations.png",
    )
    for name in historical_v310:
        assert (ROOT / "docs" / "images" / name).is_file(), name
        assert name not in readme and name not in dockerhub and name not in webui, name
    assert "docs/images/v27.0.0-rc.1/" in readme
    assert "images/v27.0.0-rc.1/" in webui

    # Withdrawn on 22 October 2026 and restored with masked labels on
    # 2 November 2026 (screenshot privacy review): history only, so the
    # README, Docker Hub README and WebUI guide still do not embed them.
    restored_v310 = (
        "v3.1.0-delivery-history.png",
        "v3.1.0-discord-xen-orchestra.png",
        "v3.1.0-teams-xen-orchestra.png",
    )
    for name in restored_v310:
        path = ROOT / "docs" / "images" / name
        assert path.is_file() and path.stat().st_size > 0, name
        assert name not in readme and name not in dockerhub and name not in webui, name

    historical = (
        "v2.5.2-overview.png",
        "v2.5.2-routing-flow.png",
        "v2.5.2-sources.png",
        "v2.5.2-destinations.png",
        "v2.5.2-inputs.png",
        "v2.5.2-settings.png",
        "v2.5.2-discord-idrac.png",
        "v2.5.2-teams.png",
    )
    # Removed on 13 December 2026 (docs/guides/screenshot-privacy.md).
    for name in historical:
        assert not (ROOT / "docs" / "images" / name).exists(), name

    assert "v2.5.2-overview.png" not in readme
    assert "teams-xen-orchestra-v1.9.6.png" not in readme
    assert "discord-xen-orchestra-v1.9.6.png" not in readme


def test_dockerhub_does_not_publish_legacy_yaml_authority_examples():
    content = (ROOT / "DOCKERHUB_README.md").read_text(encoding="utf-8")

    assert "database-authoritative" in content.casefold()
    assert "config.yaml" in content
    assert "\noutputs:\n" not in content
    assert "\nrouting:\n" not in content
    assert "mounted `config.yaml` is the single configuration authority" not in content


def test_public_config_matches_production_state_mount():
    config = yaml.safe_load(
        (ROOT / "config" / "config.example.yaml").read_text(encoding="utf-8")
    )
    assert config["platform"]["configuration_model"] == "platform_database_v1"
    assert config["platform"]["state_dir"] == "/nowlert/state"

    for removed in (
        "outputs",
        "routing",
        "notifications",
        "presentation",
        "home_assistant",
        "redfish",
    ):
        assert removed not in config

    assert "tokens" not in config["api"]
    assert "backups" not in config["platform"]
    assert "language" not in config["webui"]


def test_current_docs_and_roadmap_exist():
    required = (
        "docs/README.md",
        "docs/current-configuration-model.md",
        "docs/deployment.md",
        "docs/integrations-and-inputs.md",
        "docs/platform-api.md",
        "docs/platform-routing.md",
        "docs/platform-state.md",
        "docs/releases/v3.1.6.md",
        "docs/roadmap.md",
        "docs/releases/validation/v3.1.6-release-checklist.md",
        "docs/webui.md",
    )
    for relative in required:
        assert (ROOT / relative).is_file(), relative
