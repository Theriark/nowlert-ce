"""An admin token in config.yaml with no sources keeps every source.

Before tokens followed their sources, an admin token was never limited, so
an admin token written without "sources" (or with an empty list) worked for
every source. It keeps doing so ("*"), both while config.yaml still holds
the tokens and after they move to the database. An admin token that lists
sources is limited to them.
"""

from __future__ import annotations

import logging

import pytest
import yaml

from api.config_service import ConfigService
from api.security import TokenAuthenticator, hash_token, legacy_token_sources
from storage.api_tokens import APITokenStore
from storage.configuration_sync import UnifiedConfigurationService
from storage.database import Database
from storage.users import UserStore
from test_unified_configuration import PASSWORD, TOKEN, Configuration, fast_hash, source


ADMIN_TOKEN = "legacy-admin-token-value"


class Settings:
    def __init__(self, data):
        self.data = data

    def get(self, *keys, default=None):
        value = self.data
        for key in keys:
            if not isinstance(value, dict) or key not in value:
                return default
            value = value[key]
        return value


def admin_token(**extra):
    return {"token_sha256": hash_token(ADMIN_TOKEN), "role": "admin", **extra}


@pytest.mark.parametrize("extra", [{}, {"sources": []}, {"sources": None}])
def test_an_admin_token_with_no_sources_is_accepted_for_any_source(extra):
    auth = TokenAuthenticator(Settings({"api": {"tokens": {"ops-admin": admin_token(**extra)}}}))
    for event_source in ("grafana", "proxmox", "dell_idrac"):
        principal = auth.authenticate(ADMIN_TOKEN, source=event_source)
        assert principal is not None
        assert principal.allows(event_source)


def test_an_admin_token_that_lists_sources_is_limited_to_them():
    auth = TokenAuthenticator(Settings({"api": {"tokens": {"ops-admin": admin_token(sources=["grafana"])}}}))
    assert auth.authenticate(ADMIN_TOKEN, source="grafana") is not None
    assert auth.authenticate(ADMIN_TOKEN, source="proxmox") is None


def test_an_application_token_with_no_sources_gets_none():
    assert legacy_token_sources("app", {"role": "application"}) == []
    assert legacy_token_sources("app", {"role": "application", "sources": []}) == []


def test_the_every_source_note_is_logged_once_per_token(caplog):
    caplog.set_level(logging.WARNING, logger="nowlert")
    for _ in range(3):
        assert legacy_token_sources("noted-once-admin", {"role": "admin"}) == ["*"]
    notes = [record for record in caplog.records if "noted-once-admin" in record.getMessage()]
    assert len(notes) == 1
    assert ADMIN_TOKEN not in notes[0].getMessage()


def _installation(tmp_path, token_settings):
    config_dir = tmp_path / "config"
    config_dir.mkdir()
    token_file = config_dir / "api-hardware-token.txt"
    token_file.write_text(TOKEN, encoding="utf-8")
    token_file.chmod(0o600)
    document = source(tmp_path / "state", token_file)
    document["api"]["tokens"]["ops-admin"] = token_settings
    path = config_dir / "config.yaml"
    path.write_text(yaml.safe_dump(document, sort_keys=False), encoding="utf-8")
    path.chmod(0o640)
    configuration = Configuration(path)
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    UserStore(database, password_hasher=fast_hash).bootstrap_admin("administrator", PASSWORD)
    service = UnifiedConfigurationService(ConfigService(path, configuration), database)
    return configuration, database, service


@pytest.mark.parametrize("extra", [{}, {"sources": []}])
def test_the_migration_stores_every_source_for_such_a_token(tmp_path, extra):
    _, database, service = _installation(tmp_path, admin_token(**extra))
    status = service.synchronize(force=True)
    assert status.ready, status
    with database.connect() as connection:
        row = connection.execute(
            "SELECT * FROM api_tokens WHERE name = ?", ("ops-admin",)
        ).fetchone()
    assert row is not None
    stored = {key: row[key] for key in row.keys()}
    assert any("*" in str(value) for key, value in stored.items() if "scope" in key or "source" in key)


def test_upgrade_path_keeps_the_admin_token_working(tmp_path):
    configuration, database, service = _installation(tmp_path, admin_token())
    # Before the move: config.yaml still holds the token.
    before = TokenAuthenticator(configuration).authenticate(ADMIN_TOKEN, source="grafana")
    assert before is not None
    # After the move: the database holds it, with every source.
    assert service.synchronize(force=True).ready
    after = APITokenStore(database).authenticate(ADMIN_TOKEN, "grafana")
    assert after is not None
    assert after.allows("proxmox")
