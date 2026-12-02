"""Health check names and details can be translated by the WebUI catalogues.

The WebUI shows the health checks as the API sends them and translates each
part (details joined with "; " are shown part by part) against
src/webui/i18n/source.json, the same way i18n.js does: an exact string, or a
pattern with {0}, {1}, ... whose literal text is at least two letters. The
backup schedule must be part of the matched sentence, never a value inserted
into it, so that every language can word it correctly.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from types import SimpleNamespace

import pytest

from api.security import hash_password
from storage.backup_targets import BackupTargetStore
from storage.database import Database
from storage.health import HealthCheckService
from storage.settings import DEFAULT_BACKUP_SETTINGS
from storage.users import UserStore


ROOT = Path(__file__).resolve().parents[1]
SOURCE = json.loads((ROOT / "src" / "webui" / "i18n" / "source.json").read_text(encoding="utf-8"))
NOW = 1_800_000_000


def _patterns():
    exact = set()
    patterns = []
    for key in SOURCE:
        if not re.search(r"\{\d+\}", key):
            exact.add(key)
            continue
        literal = re.sub(r"\{\d+\}", "", key)
        if len(re.findall(r"[^\W\d_]", literal)) < 2:
            continue
        expression = "".join(
            "([\\s\\S]*?)" if re.fullmatch(r"\{\d+\}", part) else re.escape(part)
            for part in re.split(r"(\{\d+\})", key)
        )
        patterns.append((len(literal), key, re.compile(f"^{expression}$")))
    patterns.sort(key=lambda item: -item[0])
    return exact, patterns


EXACT, PATTERNS = _patterns()


def matching_key(text: str) -> str | None:
    if text in EXACT:
        return text
    for _weight, key, pattern in PATTERNS:
        if pattern.match(text):
            return key
    return None


def assert_translatable(check):
    assert matching_key(check["name"]), check["name"]
    for part in check["detail"].split("; "):
        assert matching_key(part), part


class FakeConfigurationSync:
    def __init__(self, **backups):
        self.backups = {**DEFAULT_BACKUP_SETTINGS, **backups}

    def synchronize(self):
        return SimpleNamespace(ready=True, errors=[])

    def backup_settings(self):
        return dict(self.backups)


@pytest.fixture
def state(tmp_path, monkeypatch):
    mountinfo = tmp_path / "mountinfo"
    mountinfo.write_text("")
    monkeypatch.setattr("storage.backup_targets._MOUNTINFO", mountinfo)
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    users = UserStore(database, password_hasher=lambda password: hash_password(password, salt=b"\x31" * 16, iterations=1_000))
    admin = users.bootstrap_admin("administrator", "correct horse battery staple")
    return database, admin


def run(database, configuration_sync):
    return HealthCheckService(database, configuration_sync, clock=lambda: NOW).run()


def backup_check(database, configuration_sync):
    return next(item for item in run(database, configuration_sync) if item["key"] == "external_backup")


def test_every_default_health_check_is_translatable(state):
    database, _admin = state
    for check in run(database, FakeConfigurationSync()):
        assert_translatable(check)


@pytest.mark.parametrize("schedule", ["daily", "weekly", "monthly"])
def test_local_only_schedule_is_a_whole_sentence(state, schedule):
    database, _admin = state
    check = backup_check(database, FakeConfigurationSync(schedule=schedule))
    assert_translatable(check)
    keys = [matching_key(part) for part in check["detail"].split("; ")]
    assert f"{schedule} backups are kept in local state only" in keys


@pytest.mark.parametrize("schedule", ["disabled", "daily", "weekly", "monthly"])
@pytest.mark.parametrize("enabled", [True, False])
def test_backup_target_detail_names_the_schedule_in_the_sentence(state, tmp_path, schedule, enabled):
    database, admin = state
    target = BackupTargetStore(database).create(
        admin.actor,
        {"name": "Weekly archive", "type": "local", "local_path": str(tmp_path / "archive"), "enabled": enabled},
    )
    check = backup_check(database, FakeConfigurationSync(schedule=schedule, target_id=target.id))
    assert_translatable(check)
    key = matching_key(check["detail"])
    if schedule == "disabled":
        assert key.startswith("scheduled backups to {0} are disabled"), key
    else:
        assert key.startswith(f"{schedule} backups to "), key


def test_detail_parts_keep_a_name_with_a_semicolon_whole(state):
    database, admin = state
    with database.connect() as connection:
        connection.execute(
            """
            INSERT INTO destinations(
                id, owner_user_id, name, name_normalized, output_type,
                settings_json, shared, enabled, secret_id, created_at, updated_at
            ) VALUES ('d-ops', ?, 'Ops; Critical', 'ops; critical', 'slack',
                      '{}', 1, 1, NULL, ?, ?)
            """,
            (admin.id, NOW, NOW),
        )
    check = next(
        item for item in run(database, FakeConfigurationSync())
        if item["key"] == "destination_credentials"
    )

    assert check["status"] == "error"
    assert check["detail"] == "missing: Ops; Critical"
    assert check["detail_parts"] == [
        {"message": "missing: {0}", "values": ["Ops; Critical"]}
    ]


def test_every_health_check_has_translatable_detail_parts(state):
    database, _admin = state
    for check in run(database, FakeConfigurationSync(schedule="weekly")):
        assert check["detail_parts"], check["key"]
        rendered = []
        for part in check["detail_parts"]:
            assert set(part) == {"message", "values"}
            assert all(isinstance(value, str) for value in part["values"])
            assert matching_key(part["message"]) or part["message"] in EXACT, part
            rendered.append(part["message"].format(*part["values"]))
        assert "; ".join(rendered) == check["detail"]
