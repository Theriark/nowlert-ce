"""Release metadata invariants: stable v3.1.6 records and application 27.0.0."""

import json
from pathlib import Path

from version import EDITION, EDITION_SLUG, REPOSITORY, VERSION


ROOT = Path(__file__).resolve().parents[1]
CURRENT_RELEASE_GUIDES = (
    "docs/current-configuration-model.md",
    "docs/data-portability.md",
    "docs/database-authoritative-resources.md",
    "docs/integrations-and-inputs.md",
    "docs/platform-api.md",
    "docs/platform-outputs.md",
    "docs/platform-routing.md",
    "docs/platform-state.md",
    "docs/presentation-contract.md",
    "docs/smtp-security.md",
    "docs/webui.md",
)


def test_application_version_and_repository_are_current():
    assert VERSION == "27.0.0"
    assert EDITION == "Community Edition"
    assert EDITION_SLUG == "ce"
    assert REPOSITORY == "https://github.com/Theriark/nowlert-ce"


def test_public_enterprise_release_manifest_is_valid():
    manifest = json.loads(
        (ROOT / "release-manifests" / "nowlert-ee.json").read_text(
            encoding="utf-8"
        )
    )

    assert manifest["edition"] == "ee"
    assert manifest["version"] == "3.0.0"
    assert "release_url" in manifest


def test_readme_release_metadata_is_current():
    readme = (ROOT / "README.md").read_text(encoding="utf-8")

    assert "release-v27.0.0-F4C542" in readme
    assert "| **Current Release** | **v27.0.0** |" in readme
    assert "stable-v3.1.6-F4C542" not in readme
    assert "https://github.com/Theriark/nowlert-ce/releases" in readme
    assert "stable-v3.1.5-F4C542" not in readme


def test_changelog_preserves_release_history():
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")

    # Documentation/release-engineering patch records are authoritative in
    # docs/releases/. Preserve the existing historical changelog order.
    assert "## 3.1.2 - 2026-08-20" in changelog
    assert "## 3.1.1 - 2026-08-14" in changelog
    assert "## 3.1.0 - 2026-08-08" in changelog
    assert "## 3.0.0 - 2026-07-29" in changelog
    assert "## 2.5.5 - 2026-07-27" in changelog
    assert changelog.index("## Unreleased") < changelog.index("## 3.1.2")
    assert changelog.index("## 3.1.2") < changelog.index("## 3.1.1")
    assert changelog.index("## 3.1.1") < changelog.index("## 3.1.0")
    assert changelog.index("## 3.1.0") < changelog.index("## 3.0.0")


def test_current_runtime_guides_do_not_regress_to_v311_contract():
    """Current guides may evolve on development; historical release docs stay versioned."""

    for relative in CURRENT_RELEASE_GUIDES:
        document = (ROOT / relative).read_text(encoding="utf-8")
        assert document.strip(), relative
        assert "Nowlert v3.1.1" not in document, relative

    from storage.migrations import LATEST_SCHEMA_VERSION

    assert f"database schema **{LATEST_SCHEMA_VERSION}**" in (
        ROOT / "docs" / "current-configuration-model.md"
    ).read_text(encoding="utf-8")
    assert "nowlert.platform.v2" in (
        ROOT / "docs" / "data-portability.md"
    ).read_text(encoding="utf-8")
    assert f"schema **{LATEST_SCHEMA_VERSION}**" in (
        ROOT / "docs" / "platform-state.md"
    ).read_text(encoding="utf-8")


def test_historical_v300_v310_v311_v312_v313_v314_and_v315_documents_remain_historical():
    v300_notes = ROOT / "docs" / "releases" / "v3.0.0.md"
    v300_checklist = ROOT / "docs" / "releases" / "validation" / "v3.0.0-acceptance-checklist.md"
    v310_notes = ROOT / "docs" / "releases" / "v3.1.0.md"
    v311_notes = ROOT / "docs" / "releases" / "v3.1.1.md"
    v311_checklist = ROOT / "docs" / "releases" / "validation" / "v3.1.1-release-checklist.md"
    v312_notes = ROOT / "docs" / "releases" / "v3.1.2.md"
    v312_checklist = ROOT / "docs" / "releases" / "validation" / "v3.1.2-release-checklist.md"
    v313_notes = ROOT / "docs" / "releases" / "v3.1.3.md"
    v313_checklist = ROOT / "docs" / "releases" / "validation" / "v3.1.3-release-checklist.md"
    v314_notes = ROOT / "docs" / "releases" / "v3.1.4.md"
    v314_checklist = ROOT / "docs" / "releases" / "validation" / "v3.1.4-release-checklist.md"
    v315_notes = ROOT / "docs" / "releases" / "v3.1.5.md"
    v315_checklist = ROOT / "docs" / "releases" / "validation" / "v3.1.5-release-checklist.md"
    docker_hub = (ROOT / "DOCKERHUB_README.md").read_text(encoding="utf-8")

    assert v300_notes.read_text(encoding="utf-8").startswith(
        "# Nowlert v3.0.0 release notes"
    )
    assert v300_checklist.read_text(encoding="utf-8").startswith(
        "# Nowlert v3.0.0 acceptance checklist"
    )
    assert v310_notes.read_text(encoding="utf-8").startswith(
        "# Nowlert v3.1.0 release notes"
    )
    assert v311_notes.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.1 release notes"
    )
    assert v311_checklist.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.1 release checklist"
    )
    assert v312_notes.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.2 release notes"
    )
    assert v312_checklist.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.2 release checklist"
    )
    assert v313_notes.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.3 release notes"
    )
    assert v313_checklist.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.3 release checklist"
    )
    assert v314_notes.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.4 release notes"
    )
    assert v314_checklist.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.4 release checklist"
    )
    assert v315_notes.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.5 release notes"
    )
    assert v315_checklist.read_text(encoding="utf-8").startswith(
        "# Nowlert CE v3.1.5 release checklist"
    )
    assert "The current release is **v27.0.0**" in docker_hub
    assert "theriark/nowlert-ce:27.0.0" in docker_hub
    assert "current stable release is **v3.1.6**" not in docker_hub.casefold()


def test_historical_v255_release_identity_is_preserved():
    notes = (ROOT / "docs" / "releases" / "v2.5.5.md").read_text(
        encoding="utf-8"
    )

    assert notes.startswith("# Nowlert v2.5.5 release notes")


def test_quick_starts_prepare_platform_state():
    for path in (ROOT / "README.md", ROOT / "DOCKERHUB_README.md"):
        document = path.read_text(encoding="utf-8")

        assert "mkdir -p logs/emails secrets state" in document
        assert "chmod 700 logs logs/emails secrets state" in document


def test_production_defaults_are_versioned_and_compatible():
    environment = (ROOT / ".env.example").read_text(encoding="utf-8")
    compose = (ROOT / "compose.production.yaml").read_text(encoding="utf-8")

    assert "NOWLERT_IMAGE=theriark/nowlert-ce:27.0.0" in environment
    assert "theriark/nowlert-ce:27.0.0" in compose
    assert "NOWLERT_IMAGE" in compose
    assert "NOWLERT_EXTERNAL_BACKUP_DIR" in compose
    assert "/nowlert/external-backups" in compose


def test_release_notes_cover_v316_compatibility_and_rollback():
    notes = (ROOT / "docs" / "releases" / "v3.1.6.md").read_text(
        encoding="utf-8"
    )

    for heading in (
        "## Highlights",
        "## Compatibility",
        "## Upgrade from v3.1.5",
        "## Rollback",
    ):
        assert heading in notes

    assert "schema **9**" in notes
    assert "platform_database_v1" in notes
    assert "without rebuild" in notes.casefold()


def test_release_workflow_is_guarded_and_reuses_approved_image():
    release = (ROOT / ".github" / "workflows" / "release.yml").read_text(
        encoding="utf-8"
    )
    stage = (ROOT / ".github" / "workflows" / "promote-stage.yml").read_text(
        encoding="utf-8"
    )
    ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")

    # The release reads the digest Stage runs; it takes no image input.
    assert "dokploy_release.py current-image" in release
    assert "skopeo copy --all --preserve-digests" in release
    assert '"${IMAGE_REPOSITORY}:${VERSION}"' in release
    assert '"${DOCKERHUB_REPOSITORY}:${VERSION}"' in release
    assert "docker/build-push-action" not in release

    assert '--title "Nowlert CE ${STABLE_TAG}"' in release
    assert 'gh release create "${STABLE_TAG}"' in release
    assert "releases/generate-notes" in release
    assert "The release must be launched from development" in release
    assert "refs/remotes/origin/stage" in release
    # The gate script moves stage and main; neither workflow writes a branch.
    assert "refs/heads/main" not in release
    assert "--method PATCH" not in release
    assert "production_reference_run_id" not in release

    assert "      - main\n" not in ci
    assert "--method PATCH" not in stage
    assert "Waiting for stage ref propagation" not in stage

    assert "fortpt/nowlert:" not in release
    assert "ghcr.io/fortpt/nowlert:" not in release


def test_release_workflows_use_current_action_majors():
    ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    release = (ROOT / ".github" / "workflows" / "release.yml").read_text(
        encoding="utf-8"
    )

    assert "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7" in ci
    assert "actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0 # v7" in ci
    assert "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7" in ci

    assert "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7" in release
    assert "docker/login-action@dbcb813823bdd20940b903addbd779551569679f # v4" in release
    assert "docker/setup-buildx-action" not in release
    assert "docker/build-push-action" not in release
    assert "skopeo copy --all --preserve-digests" in release


def test_development_ci_targets_only_ce():
    workflow = (ROOT / ".github" / "workflows" / "ci.yml").read_text(
        encoding="utf-8"
    )

    assert "IMAGE: ghcr.io/theriark/nowlert-ce" in workflow
    assert "environment: development" in workflow
    assert "DOKPLOY_CE_DEVELOPMENT_APPLICATION_ID" in workflow
    assert "DOKPLOY_EE_DEVELOPMENT_APPLICATION_ID" not in workflow
    assert not (ROOT / ".github" / "workflows" / "docker-development.yml").exists()
