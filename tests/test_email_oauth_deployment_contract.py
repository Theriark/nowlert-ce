"""Self-hosted Email Alerts OAuth deployment contract."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_public_compose_prefers_mounted_oauth_secret_files():
    compose = (ROOT / "compose.production.yaml").read_text(encoding="utf-8")
    example = (ROOT / ".env.example").read_text(encoding="utf-8")
    gitignore = (ROOT / ".gitignore").read_text(encoding="utf-8")

    assert "NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE" in compose
    assert "/run/secrets/nowlert_email_gmail_client_secret" in compose
    assert "NOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE" in compose
    assert "/run/secrets/nowlert_email_microsoft_client_secret" in compose
    # The conventional files are read when present; an explicit path stays
    # empty by default so a fresh install without mailbox login starts.
    assert '"${NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE:-}"' in compose
    assert '"${NOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE:-}"' in compose
    assert '"${NOWLERT_SECRETS_DIR:-./secrets}:/run/secrets:ro"' in compose

    assert "NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE=" in example
    assert "NOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE=" in example
    assert "\nNOWLERT_EMAIL_GMAIL_CLIENT_SECRET=\n" not in example
    assert "\nNOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET=\n" not in example
    assert "secrets/" in gitignore


def test_oauth_documentation_declares_per_installation_secret_ownership():
    deployment = (ROOT / "docs" / "deployment.md").read_text(encoding="utf-8")
    readme = (ROOT / "README.md").read_text(encoding="utf-8")

    assert "per-installation OAuth model" in deployment
    assert "Theriark does not ship a shared OAuth client secret" in deployment
    assert "Docker Swarm/Portainer" in deployment
    assert "legacy `NOWLERT_EMAIL_*_CLIENT_SECRET` environment variable" in deployment
    assert "does not contain a Theriark-owned OAuth secret" in readme


def _compose_environment(path, provided=None):
    """The container environment compose would build from ``provided``."""

    import re

    import yaml

    provided = provided or {}
    document = yaml.safe_load(path.read_text(encoding="utf-8"))
    service = next(iter(document["services"].values()))
    pattern = re.compile(r"\$\{([A-Z0-9_]+)(?::-([^}]*))?\}")

    def resolve(value):
        return pattern.sub(
            lambda match: provided.get(match.group(1)) or (match.group(2) or ""),
            str(value),
        )

    return {key: resolve(value) for key, value in service["environment"].items()}


def test_fresh_install_without_mailbox_secrets_starts(tmp_path, monkeypatch):
    # Gate 2 H-1: the quick start creates an empty secrets/ folder. The
    # startup call that loads mailbox OAuth applications must not fail.
    import pytest

    from environment import secret_environment
    from inputs.email_mailboxes import email_oauth_applications

    for name in ("compose.production.yaml", "docker-compose.yml"):
        environment = _compose_environment(ROOT / name)
        assert environment["NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE"] == ""
        assert environment["NOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE"] == ""
        applications = email_oauth_applications(environment=environment)
        assert applications["gmail"]["client_secret"] == ""
        assert applications["microsoft_365"]["client_secret"] == ""

    # The old default (an explicit path to a file that is not there) is
    # what stopped the start; an operator who sets a path still gets that
    # error, because a path that is set must exist.
    with pytest.raises(ValueError, match="secret file does not exist"):
        secret_environment(
            "NOWLERT_EMAIL_GMAIL_CLIENT_SECRET",
            environment={
                "NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE": str(tmp_path / "missing")
            },
        )


def test_env_example_leaves_secret_file_paths_empty():
    example = (ROOT / ".env.example").read_text(encoding="utf-8")
    assert "\nNOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE=\n" in example
    assert "\nNOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE=\n" in example


def test_unreadable_mailbox_secret_file_leaves_login_unconfigured(tmp_path):
    # Gate 2 H-1, defence in depth: an operator's *_CLIENT_SECRET_FILE that
    # points at a missing file turns that mailbox login off; it does not stop
    # Nowlert (src/main.py loads these at startup).
    from inputs.email_mailboxes import email_oauth_applications

    applications = email_oauth_applications(
        environment={
            "NOWLERT_EMAIL_GMAIL_CLIENT_ID": "client-id",
            "NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE": str(tmp_path / "missing"),
            "NOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE": str(tmp_path / "missing-too"),
        }
    )

    assert applications["gmail"]["client_id"] == "client-id"
    assert applications["gmail"]["client_secret"] == ""
    assert applications["microsoft_365"]["client_secret"] == ""


def test_readable_mailbox_secret_file_is_used(tmp_path):
    from inputs.email_mailboxes import email_oauth_applications

    secret = tmp_path / "gmail-secret"
    secret.write_text("value-from-file\n", encoding="utf-8")
    applications = email_oauth_applications(
        environment={"NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE": str(secret)}
    )
    assert applications["gmail"]["client_secret"] == "value-from-file"


def test_fresh_install_check_runs_in_its_own_project_and_container():
    # Gate 2 CR714-L2: the CI fresh-install run must not share the
    # "nowlert-ce" container name of compose.production.yaml with a Nowlert
    # already running on the host.
    script = (ROOT / ".github" / "scripts" / "fresh_install_smoke.sh").read_text(encoding="utf-8")
    workflow = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")

    assert 'PROJECT="nowlert-fresh-install-$$"' in script
    assert '-f compose.production.yaml -f fresh-install.override.yaml' in script
    assert 'container_name: "$PROJECT"' in script
    assert 'resolved_name" != "$PROJECT"' in script
    # Every Compose call goes through the isolated helper.
    assert script.count("docker compose") == 1
    assert ".github/scripts/fresh_install_smoke.sh nowlert:ci" in workflow
