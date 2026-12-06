"""Test Engineer P-5 (#733, older): a failed backup delete.

rmtree failing partway left a half-deleted backup the API could not remove
any more (a retry answered "backup manifest is invalid" and the folder
stayed, hidden from the list), and the 403 error showed the container path.
"""

from __future__ import annotations

import json
import shutil

import pytest

from storage import backups as backups_module
from storage.audit_events import AuditEventStore
from storage.backups import BACKUP_DELETE_FAILED, StateBackupStore
from storage.database import Database
from storage.users import UserStore
from test_platform_api import call, login, platform_api  # noqa: F401


@pytest.fixture
def store(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    backups = StateBackupStore(
        database,
        audit=AuditEventStore(database),
        secret_directory=tmp_path / "state" / "secrets",
        backup_directory=tmp_path / "backups",
    )
    return backups, admin


def test_a_half_deleted_backup_can_be_deleted_again(store):
    backups, admin = store
    backup = backups.create(admin.actor)
    folder = backups.backup_directory / backup.id
    # What a delete that failed partway leaves: the manifest is gone.
    (folder / "manifest.json").unlink()
    assert backup.id not in {item.id for item in backups.list(admin.actor)}

    deleted = backups.delete(admin.actor, backup.id)

    assert deleted.id == backup.id
    assert not folder.exists()


def test_a_failed_delete_shows_a_safe_message_and_the_retry_removes_the_rest(store, monkeypatch):
    backups, admin = store
    backup = backups.create(admin.actor)
    folder = backups.backup_directory / backup.id
    real_rmtree = shutil.rmtree

    def partial_rmtree(path, *args, **kwargs):
        # Removes some files, then the operating system refuses.
        (folder / "manifest.json").unlink()
        raise PermissionError(13, "Permission denied", str(folder / "nowlert.db"))

    monkeypatch.setattr(backups_module.shutil, "rmtree", partial_rmtree)
    with pytest.raises(ValueError) as refused:
        backups.delete(admin.actor, backup.id)
    assert str(refused.value) == BACKUP_DELETE_FAILED
    assert str(backups.backup_directory) not in str(refused.value)
    assert folder.exists()

    monkeypatch.setattr(backups_module.shutil, "rmtree", real_rmtree)
    backups.delete(admin.actor, backup.id)
    assert not folder.exists()


def test_a_missing_backup_is_still_not_found_and_a_symlink_is_refused(store, tmp_path):
    backups, admin = store
    with pytest.raises(KeyError):
        backups.delete(admin.actor, "state-20261204T000000Z-" + "a" * 8)
    outside = tmp_path / "outside"
    outside.mkdir()
    link_name = backups.create(admin.actor).id
    real = backups.backup_directory / link_name
    shutil.rmtree(real)
    real.symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError, match="backup path must be a directory"):
        backups.delete(admin.actor, link_name)
    assert outside.exists()


def test_an_incomplete_backup_is_listed_with_id_and_time_only(store, tmp_path):
    # Without this a WebUI user could not retry after a reload: the folder
    # was hidden from the list.
    backups, admin = store
    good = backups.create(admin.actor)
    broken = backups.create(admin.actor)
    (backups.backup_directory / broken.id / "manifest.json").unlink()
    outside = tmp_path / "outside"
    outside.mkdir()
    link_id = "state-20261204T010203Z-0123abcd"
    (backups.backup_directory / link_id).symlink_to(outside, target_is_directory=True)

    listed, incomplete = backups.list_with_incomplete(admin.actor)

    assert [item.id for item in listed] == [good.id]
    assert [item["id"] for item in incomplete] == [broken.id]
    assert set(incomplete[0]) == {"id", "created_at"} and incomplete[0]["created_at"] > 0
    assert backups.list(admin.actor) == listed


def test_the_backups_api_lists_incomplete_backups_and_deletes_them(platform_api):  # noqa: F811
    headers = login(platform_api)
    api = platform_api["service"].platform
    created = call(platform_api, "POST", "/api/v2/backups", {}, headers)
    assert created.status == 201, created.payload
    backup_id = created.payload["backup"]["id"]
    (api.backups.backup_directory / backup_id / "manifest.json").unlink()

    listed = call(platform_api, "GET", "/api/v2/backups", headers=headers)
    assert listed.status == 200
    assert backup_id not in {item["id"] for item in listed.payload["backups"]}
    assert [item["id"] for item in listed.payload["incomplete_backups"]] == [backup_id]
    assert str(api.backups.backup_directory) not in str(listed.payload)

    assert call(platform_api, "DELETE", f"/api/v2/backups/{backup_id}", headers=headers).status == 204
    after = call(platform_api, "GET", "/api/v2/backups", headers=headers).payload
    assert after["incomplete_backups"] == []


def test_a_read_error_does_not_list_a_backup_as_incomplete(store, monkeypatch, caplog):
    # Code Reviewer note on #734: a passing read error (NFS or SMB) must not
    # show a possibly healthy backup with only a Delete action.
    import logging

    backups, admin = store
    healthy = backups.create(admin.actor)
    broken = backups.create(admin.actor)
    (backups.backup_directory / broken.id / "manifest.json").unlink()
    real_validate = backups._validate

    def flaky_validate(path, **kwargs):
        if path.name == healthy.id:
            raise OSError(5, "Input/output error")
        return real_validate(path, **kwargs)

    monkeypatch.setattr(backups, "_validate", flaky_validate)
    backups._verified.clear()
    with caplog.at_level(logging.WARNING, logger="nowlert"):
        listed, incomplete = backups.list_with_incomplete(admin.actor)

    assert [item["id"] for item in incomplete] == [broken.id]
    assert healthy.id not in {item.id for item in listed}
    assert any(healthy.id in record.getMessage() for record in caplog.records)
    # Once it can be read again, it is listed as a normal backup.
    monkeypatch.setattr(backups, "_validate", real_validate)
    assert healthy.id in {item.id for item in backups.list(admin.actor)}


def test_a_missing_backup_answers_a_clean_not_found_message(platform_api):  # noqa: F811
    # Test Engineer (#734): str(KeyError) put quotes around the message.
    headers = login(platform_api)
    response = call(platform_api, "DELETE", "/api/v2/backups/state-20261204T000000Z-aaaaaaaa", headers=headers)
    assert response.status == 404
    assert response.payload["error"] == "backup not found"


def _replace_database_with_junk(backups, backup_id):
    import hashlib
    import json as json_module

    folder = backups.backup_directory / backup_id
    junk = b"this is not a database " * 64
    (folder / "nowlert.db").write_bytes(junk)
    # Keep the manifest's digest right, so the SQLite check itself runs.
    manifest_path = folder / "manifest.json"
    manifest = json_module.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["files"]["nowlert.db"] = hashlib.sha256(junk).hexdigest()
    manifest_path.write_text(json_module.dumps(manifest), encoding="utf-8")


def test_a_damaged_database_file_lists_the_backup_as_incomplete(platform_api):  # noqa: F811
    # Code Reviewer L1 on #734: sqlite3.DatabaseError ("file is not a
    # database") escaped and GET /api/v2/backups answered 500.
    headers = login(platform_api)
    api = platform_api["service"].platform
    backup_id = call(platform_api, "POST", "/api/v2/backups", {}, headers).payload["backup"]["id"]
    _replace_database_with_junk(api.backups, backup_id)
    api.backups._verified.clear()

    listed = call(platform_api, "GET", "/api/v2/backups", headers=headers)

    assert listed.status == 200, listed.payload
    assert [item["id"] for item in listed.payload["incomplete_backups"]] == [backup_id]
    assert call(platform_api, "DELETE", f"/api/v2/backups/{backup_id}", headers=headers).status == 204
    assert not (api.backups.backup_directory / backup_id).exists()


def test_a_database_file_sqlite_cannot_open_now_is_left_out_not_incomplete(store, monkeypatch):
    import sqlite3

    backups, admin = store
    backup = backups.create(admin.actor)

    def unreadable(_path, **_kwargs):
        raise sqlite3.OperationalError("unable to open database file")

    monkeypatch.setattr(backups, "_validate_database", unreadable)
    backups._verified.clear()
    # Force the full check (the database file is read).
    monkeypatch.setattr(backups, "_read_verification_record", lambda: {})

    listed, incomplete = backups.list_with_incomplete(admin.actor)

    assert incomplete == [] and backup.id not in {item.id for item in listed}


# --- Test Engineer P-6 and O-3: the restore twins of P-5 ---------------------

def test_restoring_a_missing_backup_is_not_found(store):
    backups, admin = store
    missing = "state-20261204T000000Z-aaaaaaaa"
    with pytest.raises(KeyError, match="backup not found"):
        backups.restore(admin.actor, missing, missing)


def test_restoring_an_unreadable_backup_shows_a_safe_message(store, monkeypatch):
    from storage.backups import BACKUP_RESTORE_FAILED

    backups, admin = store
    backup = backups.create(admin.actor)
    folder = backups.backup_directory / backup.id

    def unreadable(path, **_kwargs):
        raise PermissionError(13, "Permission denied", str(folder / "manifest.json"))

    monkeypatch.setattr(backups, "_validate", unreadable)
    with pytest.raises(ValueError) as refused:
        backups.restore(admin.actor, backup.id, backup.id)
    assert str(refused.value) == BACKUP_RESTORE_FAILED
    assert str(backups.backup_directory) not in str(refused.value)


def test_the_restore_api_answers_404_and_a_safe_message(platform_api, monkeypatch):  # noqa: F811
    headers = login(platform_api)
    api = platform_api["service"].platform
    missing = "state-20261204T000000Z-aaaaaaaa"
    response = call(platform_api, "POST", f"/api/v2/backups/{missing}/restore", {"confirmation": missing}, headers)
    assert response.status == 404 and response.payload["error"] == "backup not found"

    backup_id = call(platform_api, "POST", "/api/v2/backups", {}, headers).payload["backup"]["id"]
    folder = api.backups.backup_directory / backup_id

    def unreadable(path, **_kwargs):
        raise PermissionError(13, "Permission denied", str(folder / "manifest.json"))

    monkeypatch.setattr(api.backups, "_validate", unreadable)
    response = call(platform_api, "POST", f"/api/v2/backups/{backup_id}/restore", {"confirmation": backup_id}, headers)
    assert response.status == 400, response.payload
    assert str(api.backups.backup_directory) not in json.dumps(response.payload)
    assert "Check the permissions of the backup folder" in response.payload["error"]


# --- PR #734 review F1: restore failures after the live state was touched ---

def _swap_failures(monkeypatch, *, fail_install, fail_rollback):
    """os.replace that fails installing the staged secrets and/or putting the
    previous database back."""

    import os as os_module

    from storage import backups as module

    real_replace = os_module.replace

    def replace(source, target):
        source, target = str(source), str(target)
        if fail_install and "/.restore-" in source and source.endswith("/secrets"):
            raise OSError(28, "No space left on device", source)
        if fail_rollback and "/.rollback-" in source and source.endswith(".db"):
            raise OSError(5, "Input/output error", source)
        return real_replace(source, target)

    monkeypatch.setattr(module.os, "replace", replace)


def test_an_interrupted_restore_that_was_put_back_says_so(store, monkeypatch, caplog):
    import logging

    from storage.backups import BACKUP_RESTORE_FAILED, RestoreInterrupted

    backups, admin = store
    backup = backups.create(admin.actor)
    _swap_failures(monkeypatch, fail_install=True, fail_rollback=False)

    with caplog.at_level(logging.ERROR, logger="nowlert"), pytest.raises(RestoreInterrupted) as stopped:
        backups.restore(admin.actor, backup.id, backup.id)

    message = str(stopped.value)
    assert message != BACKUP_RESTORE_FAILED
    assert "returned to the previous state" in message
    safety_id = message.rsplit(" ", 1)[-1].rstrip(".")
    assert safety_id.startswith("state-") and safety_id != backup.id
    assert any(safety_id in record.getMessage() for record in caplog.records)
    assert backups.database.path.exists(), "the live database is back"


def test_a_failed_rollback_names_the_safety_snapshot(store, monkeypatch, caplog):
    import logging

    from storage.backups import BACKUP_RESTORE_FAILED, RestoreRollbackFailed

    backups, admin = store
    backup = backups.create(admin.actor)
    _swap_failures(monkeypatch, fail_install=True, fail_rollback=True)

    with caplog.at_level(logging.CRITICAL, logger="nowlert"), pytest.raises(RestoreRollbackFailed) as failed:
        backups.restore(admin.actor, backup.id, backup.id)

    message = str(failed.value)
    assert message != BACKUP_RESTORE_FAILED
    assert "may be incomplete" in message and "Restore the safety snapshot state-" in message
    safety_id = message.rsplit(" ", 1)[-1].rstrip(".")
    critical = [record for record in caplog.records if record.levelno == logging.CRITICAL]
    assert critical and safety_id in critical[0].getMessage()
    assert "No space left" in critical[0].getMessage() and "Input/output" in critical[0].getMessage()


def test_a_failed_clean_up_after_a_successful_restore_keeps_it_a_success(store, monkeypatch, caplog):
    import logging

    from storage import backups as module

    backups, admin = store
    # A live secrets folder, so the restore moves it aside and must clear it.
    backups.secret_directory.mkdir(mode=0o700, exist_ok=True)
    backup = backups.create(admin.actor)
    real_rmtree = module.shutil.rmtree

    def rmtree(path, *args, **kwargs):
        if ".rollback-secrets-" in str(path):
            raise PermissionError(13, "Permission denied", str(path))
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(module.shutil, "rmtree", rmtree)
    with caplog.at_level(logging.WARNING, logger="nowlert"):
        result = backups.restore(admin.actor, backup.id, backup.id)

    assert result["restored"]["id"] == backup.id
    assert any("was restored, but the previous state could not be removed" in record.getMessage() for record in caplog.records)
    with backups.database.connect() as connection:
        outcomes = [row["outcome"] for row in connection.execute(
            "SELECT outcome FROM audit_events WHERE action = 'state.backup.restore'"
        ).fetchall()]
    assert outcomes[-1] == "success"


# --- PR #734 review L1: a failed restore is a server error, not a validation error ---

def test_the_restore_api_answers_500_when_the_rollback_fails(platform_api, monkeypatch):  # noqa: F811
    headers = login(platform_api)
    backup_id = call(platform_api, "POST", "/api/v2/backups", {}, headers).payload["backup"]["id"]
    _swap_failures(monkeypatch, fail_install=True, fail_rollback=True)

    response = call(platform_api, "POST", f"/api/v2/backups/{backup_id}/restore", {"confirmation": backup_id}, headers)

    assert response.status == 500, response.payload
    assert response.payload["code"] == "restore_rollback_failed"
    assert response.payload["error"].startswith(
        "The restore failed and Nowlert could not fully return to the previous state"
    )
    assert "Restore the safety snapshot state-" in response.payload["error"]


def test_the_restore_api_answers_500_when_the_restore_was_interrupted(platform_api, monkeypatch):  # noqa: F811
    headers = login(platform_api)
    backup_id = call(platform_api, "POST", "/api/v2/backups", {}, headers).payload["backup"]["id"]
    _swap_failures(monkeypatch, fail_install=True, fail_rollback=False)

    response = call(platform_api, "POST", f"/api/v2/backups/{backup_id}/restore", {"confirmation": backup_id}, headers)

    assert response.status == 500, response.payload
    assert response.payload["code"] == "restore_interrupted"
    assert response.payload["error"].startswith(
        "The restore was interrupted and Nowlert returned to the previous state."
    )


def test_a_rollback_copy_removed_from_outside_is_a_failed_rollback(store, monkeypatch, caplog):
    import logging
    import os as os_module

    from storage import backups as module
    from storage.backups import RestoreRollbackFailed

    backups, admin = store
    backup = backups.create(admin.actor)
    real_replace = os_module.replace

    def replace(source, target):
        source = str(source)
        if "/.restore-" in source and source.endswith("/secrets"):
            # Something outside Nowlert removes the previous database's
            # rollback copy, then installing the secrets fails.
            for copy in backups.database.path.parent.glob(".rollback-*.db"):
                copy.unlink()
            raise OSError(28, "No space left on device", source)
        return real_replace(source, target)

    monkeypatch.setattr(module.os, "replace", replace)
    with caplog.at_level(logging.CRITICAL, logger="nowlert"), pytest.raises(RestoreRollbackFailed) as failed:
        backups.restore(admin.actor, backup.id, backup.id)

    assert "may be incomplete" in str(failed.value)
    critical = [record for record in caplog.records if record.levelno == logging.CRITICAL]
    assert critical and "the previous database was not put back" in critical[0].getMessage()


# --- Test Engineer P-7: a damaged snapshot is a clean 400, nothing changes ---

def _restore_count(api):
    with api.backups.database.connect() as connection:
        return connection.execute(
            "SELECT COUNT(*) FROM audit_events WHERE action = 'state.backup.restore'"
        ).fetchone()[0]


def test_restoring_a_damaged_snapshot_answers_400_and_changes_nothing(platform_api, caplog):  # noqa: F811
    import logging

    from storage.backups import BACKUP_DAMAGED

    headers = login(platform_api)
    api = platform_api["service"].platform
    backup_id = call(platform_api, "POST", "/api/v2/backups", {}, headers).payload["backup"]["id"]
    _replace_database_with_junk(api.backups, backup_id)
    api.backups._verified.clear()
    snapshots_before = sorted(path.name for path in api.backups.backup_directory.iterdir())
    restores_before = _restore_count(api)

    with caplog.at_level(logging.WARNING, logger="nowlert"):
        response = call(platform_api, "POST", f"/api/v2/backups/{backup_id}/restore", {"confirmation": backup_id}, headers)

    assert response.status == 400, response.payload
    assert response.payload == {
        "error": BACKUP_DAMAGED,
        "code": "validation_error",
        "path": f"/api/v2/backups/{backup_id}/restore",
    }
    assert any(f"Backup {backup_id} is damaged" in record.getMessage() for record in caplog.records)
    # No safety snapshot, no restore attempt, and the live database was not
    # replaced: a restore clears every session, this one still works.
    assert sorted(path.name for path in api.backups.backup_directory.iterdir()) == snapshots_before
    assert _restore_count(api) == restores_before
    assert call(platform_api, "GET", "/api/v2/backups", headers=headers).status == 200


def test_restoring_a_snapshot_with_a_wrong_digest_is_damaged(store):
    from storage.backups import BACKUP_DAMAGED

    backups, admin = store
    backup = backups.create(admin.actor)
    with (backups.backup_directory / backup.id / "nowlert.db").open("ab") as database:
        database.write(b"tampered")
    backups._verified.clear()

    with pytest.raises(ValueError) as refused:
        backups.restore(admin.actor, backup.id, backup.id)
    assert str(refused.value) == BACKUP_DAMAGED


# --- Test Engineer O-5: leftovers of an earlier restore hold old secrets ---

def _plant_leftovers(state_dir, config_dir, backup_dir):
    hexid = "0123456789abcdef0123456789abcdef"
    (state_dir / f".restore-{hexid}" / "secrets").mkdir(parents=True)
    (state_dir / f".rollback-{hexid}.db").write_bytes(b"old database")
    secrets = state_dir / f".rollback-secrets-{hexid}"
    secrets.mkdir()
    (secrets / f"{hexid}.v1").write_bytes(b"throwaway-old-secret")
    config_dir.mkdir(parents=True, exist_ok=True)
    (config_dir / f".rollback-config-{hexid}.yaml").write_text("old: config\n")
    (config_dir / f".restore-config-{hexid}.yaml").write_text("half: written\n")
    (backup_dir / f".external-restore-{hexid}").mkdir()
    # Look-alikes that are not Nowlert's leftovers stay.
    keep = [
        state_dir / ".rollback-notes.db",
        state_dir / ".restore-mine",
        config_dir / "rollback-config-0123.yaml",
    ]
    for path in keep:
        path.write_text("keep")
    return keep


def _leftovers(*directories):
    from storage import backups as module

    found = []
    for directory in directories:
        for path in directory.iterdir():
            if any(pattern.fullmatch(path.name) for pattern in (
                module._STATE_LEFTOVER, module._CONFIG_LEFTOVER, module._STAGE_LEFTOVER,
            )):
                found.append(path.name)
    return found


def test_the_startup_sweep_removes_restore_leftovers_and_nothing_else(tmp_path, caplog):
    import logging

    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    config_path = tmp_path / "config" / "config.yaml"
    backups = StateBackupStore(database, backup_directory=tmp_path / "backups", config_path=config_path)
    state_dir = database.path.parent
    keep = _plant_leftovers(state_dir, config_path.parent, backups.backup_directory)

    with caplog.at_level(logging.WARNING, logger="nowlert"):
        assert backups.sweep_restore_leftovers(at_startup=True) == 0

    assert _leftovers(state_dir, config_path.parent, backups.backup_directory) == []
    assert all(path.exists() for path in keep)
    assert database.path.exists()
    assert any("Removed 6 leftover(s) of an earlier restore" in record.getMessage() for record in caplog.records)


def test_a_restore_sweeps_old_leftovers_first_but_not_external_staging(store):
    backups, admin = store
    state_dir = backups.database.path.parent
    _plant_leftovers(state_dir, state_dir / "config", backups.backup_directory)
    backup = backups.create(admin.actor)

    backups.restore(admin.actor, backup.id, backup.id)

    assert _leftovers(state_dir) == []
    # An external restore stages before it takes maintenance(): only the
    # startup sweep removes those.
    assert _leftovers(backups.backup_directory) == [".external-restore-0123456789abcdef0123456789abcdef"]


def test_the_platform_sweeps_at_startup(platform_api, tmp_path):  # noqa: F811
    import test_platform_api as harness

    state_dir = platform_api["service"].platform.backups.database.path.parent
    leftover = state_dir / ".rollback-secrets-0123456789abcdef0123456789abcdef"
    leftover.mkdir()
    (leftover / "0123456789abcdef0123456789abcdef.v1").write_bytes(b"throwaway-old-secret")

    # A restart: a new service on the same state runs PlatformAPI.__init__.
    harness.APIService(
        harness.Dispatcher(),
        harness.Router(),
        harness.Configuration({
            "api": {"enabled": True},
            "platform": {"enabled": True, "state_dir": str(state_dir), "secure_cookies": False},
        }),
        platform_database=platform_api["database"],
        platform_registry=harness.PlatformOutputRegistry([harness.FakeWebhookAdapter()]),
    )
    assert not leftover.exists()


def test_a_failed_sweep_is_logged_and_shown_in_health(platform_api, monkeypatch, caplog):  # noqa: F811
    import logging

    from storage import backups as module

    headers = login(platform_api)
    api = platform_api["service"].platform
    leftover = api.backups.database.path.parent / ".rollback-secrets-0123456789abcdef0123456789abcdef"
    leftover.mkdir()
    real_rmtree = module.shutil.rmtree

    def rmtree(path, *args, **kwargs):
        if ".rollback-secrets-" in str(path):
            raise PermissionError(13, "Permission denied", str(path))
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(module.shutil, "rmtree", rmtree)
    with caplog.at_level(logging.WARNING, logger="nowlert"):
        assert api.backups.sweep_restore_leftovers() == 1
    assert any("could not be removed" in record.getMessage() for record in caplog.records)

    checks = call(platform_api, "GET", "/api/v2/health-checks", headers=headers).payload["checks"]
    hint = next(check for check in checks if check["key"] == "restore_leftovers")
    assert hint["status"] == "warning"
    assert hint["detail_parts"][0] == {
        "message": "{0} leftover item of an earlier restore could not be removed and may hold old secret files"
        "|{0} leftover items of an earlier restore could not be removed and may hold old secret files",
        "values": ["1"],
    }
    assert str(leftover) not in json.dumps(hint)

    # Once a sweep succeeds the hint goes away.
    monkeypatch.setattr(module.shutil, "rmtree", real_rmtree)
    assert api.backups.sweep_restore_leftovers() == 0
    checks = call(platform_api, "GET", "/api/v2/health-checks", headers=headers).payload["checks"]
    assert all(check["key"] != "restore_leftovers" for check in checks)


# --- PR #734 review L1 (re-review 4): a crash mid-swap is undone at startup ---

class _Crash(BaseException):
    """A process killed mid-swap: not an Exception, so the in-process
    rollback does not run and the files stay as a crash leaves them."""


def _crash_restore(monkeypatch, backups, admin, backup_id, crash_when):
    from storage import backups as module

    real_replace = module.os.replace

    def replace(source, target):
        if crash_when(str(source), str(target)):
            raise _Crash()
        return real_replace(source, target)

    monkeypatch.setattr(module.os, "replace", replace)
    with pytest.raises(_Crash):
        backups.restore(admin.actor, backup_id, backup_id)
    monkeypatch.setattr(module.os, "replace", real_replace)


def _start(state_dir, config_path=None):
    from storage.runtime import initialize_state
    from test_state_database import Configuration

    return initialize_state(
        Configuration({"platform": {"enabled": True, "state_dir": str(state_dir)}}),
        config_path=config_path,
    )


def _usernames(database):
    with database.connect() as connection:
        return sorted(row["username"] for row in connection.execute("SELECT username FROM users"))


def test_a_crash_after_the_database_moved_aside_is_undone_at_startup(store, monkeypatch, caplog):
    import logging

    from storage import runtime
    from storage.health import HealthCheckService

    backups, admin = store
    database_path = backups.database.path
    backup = backups.create(admin.actor)
    # Changed after the backup: only the previous (live) state has it.
    UserStore(backups.database).create("added-after-backup", "another secure password")
    # Crash while installing the staged database: nowlert.db is gone and the
    # live state is only in .rollback-<hex>.db.
    _crash_restore(
        monkeypatch, backups, admin, backup.id,
        lambda source, target: "/.restore-" in source and target == str(database_path),
    )
    assert not database_path.exists()
    assert len(list(database_path.parent.glob(".rollback-*.db"))) == 1

    # The start order: recovery runs before the database is opened or created.
    real_database = runtime.Database

    def database_after_recovery(path, *args, **kwargs):
        assert path.exists() and path.stat().st_size > 0, "an empty database was created first"
        return real_database(path, *args, **kwargs)

    monkeypatch.setattr(runtime, "Database", database_after_recovery)
    with caplog.at_level(logging.CRITICAL, logger="nowlert"):
        started = _start(database_path.parent)

    assert "added-after-backup" in _usernames(started)
    assert not list(database_path.parent.glob(".rollback-*.db"))
    assert not (database_path.parent / ".restore-journal.json").exists()
    assert any("the previous state was put back" in record.getMessage() for record in caplog.records)
    check = HealthCheckService(started, None)._interrupted_restore()
    assert check["key"] == "interrupted_restore" and check["status"] == "warning"
    messages = [part["message"] for part in check["detail_parts"]]
    assert messages[:2] == ["a restore was interrupted", "the previous state was put back"]
    assert check["detail_parts"][2]["message"] == "safety snapshot {0}"
    assert check["detail_parts"][2]["values"][0].startswith("state-")


def test_a_crash_after_the_new_database_and_secrets_were_installed_is_undone(tmp_path, monkeypatch):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    config_path = tmp_path / "config" / "config.yaml"
    config_path.parent.mkdir()
    config_path.write_text("version: backup\n")
    secrets = tmp_path / "state" / "secrets"
    secrets.mkdir(mode=0o700)
    (secrets / ("a" * 32 + ".v1")).write_bytes(b"throwaway-backup-secret")
    (secrets / ("a" * 32 + ".v1")).chmod(0o600)
    backups = StateBackupStore(
        database, secret_directory=secrets, backup_directory=tmp_path / "backups", config_path=config_path,
    )
    backup = backups.create(admin.actor)
    # The live state moves on after the backup.
    (secrets / ("b" * 32 + ".v1")).write_bytes(b"throwaway-live-secret")
    (secrets / ("b" * 32 + ".v1")).chmod(0o600)
    config_path.write_text("version: live\n")
    UserStore(database).create("added-after-backup", "another secure password")

    # Crash while installing the backup's config: the backup's database and
    # secrets are already live, the previous ones are in .rollback-*.
    _crash_restore(
        monkeypatch, backups, admin, backup.id,
        lambda source, target: target == str(config_path),
    )
    assert "added-after-backup" not in _usernames(database)

    started = _start(tmp_path / "state", config_path)

    assert "added-after-backup" in _usernames(started)
    assert sorted(path.name for path in secrets.iterdir()) == ["a" * 32 + ".v1", "b" * 32 + ".v1"]
    assert config_path.read_text() == "version: live\n"
    assert not list((tmp_path / "state").glob(".rollback-*"))


def test_a_failed_recovery_names_the_safety_snapshot_in_health(tmp_path):
    import json as json_module

    from storage.backups import recover_interrupted_restore
    from storage.health import HealthCheckService

    state = tmp_path / "state"
    state.mkdir()
    (state / ".restore-journal.json").write_text(json_module.dumps({
        "backup_id": "state-20261204T000000Z-aaaaaaaa",
        "safety_id": "state-20261204T000001Z-bbbbbbbb",
        # Moved aside, then lost: nothing to put back.
        "rollback_database": ".rollback-" + "c" * 32 + ".db",
    }))

    assert recover_interrupted_restore(state / "nowlert.db") == "failed"
    started = _start(state)
    check = HealthCheckService(started, None)._interrupted_restore()
    assert check["status"] == "error"
    assert check["detail_parts"][-1] == {
        "message": "restore the latest safety snapshot {0}",
        "values": ["state-20261204T000001Z-bbbbbbbb"],
    }


def test_the_sweep_keeps_the_previous_state_while_the_live_database_is_missing(store):
    backups, _admin = store
    state = backups.database.path.parent
    rollback = state / (".rollback-" + "d" * 32 + ".db")
    rollback.write_bytes(b"the only previous state")
    staging = state / (".restore-" + "e" * 32)
    staging.mkdir()
    backups.database.path.unlink()

    backups._sweep_restore_leftovers(at_startup=True)
    assert rollback.exists(), "never sweep .rollback-* while nowlert.db is missing"
    assert not staging.exists(), "staging is still swept"

    # The same while a restore journal exists.
    backups.database.migrate()
    (state / ".restore-journal.json").write_text("{}")
    backups._sweep_restore_leftovers(at_startup=True)
    assert rollback.exists()


def test_a_previous_database_beside_the_live_one_is_swept_with_a_warning(store, caplog):
    import logging

    backups, _admin = store
    rollback = backups.database.path.parent / (".rollback-" + "f" * 32 + ".db")
    rollback.write_bytes(b"previous state of a finished restore")

    with caplog.at_level(logging.WARNING, logger="nowlert"):
        backups._sweep_restore_leftovers(at_startup=True)

    assert not rollback.exists()
    assert any("found beside the live database" in record.getMessage() for record in caplog.records)


# --- Test Engineer P-8: Run checks looks for leftovers again ---

def test_run_checks_clears_the_leftover_warning_once_permissions_are_fixed(platform_api, monkeypatch):  # noqa: F811
    from storage import backups as module

    headers = login(platform_api)
    api = platform_api["service"].platform
    leftover = api.backups.database.path.parent / (".rollback-secrets-" + "1" * 32)
    leftover.mkdir()
    real_rmtree = module.shutil.rmtree

    def rmtree(path, *args, **kwargs):
        if ".rollback-secrets-" in str(path):
            raise PermissionError(13, "Permission denied", str(path))
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(module.shutil, "rmtree", rmtree)
    checks = call(platform_api, "GET", "/api/v2/health-checks", headers=headers).payload["checks"]
    assert any(check["key"] == "restore_leftovers" for check in checks)

    # The administrator fixes the permissions and presses Run checks.
    monkeypatch.setattr(module.shutil, "rmtree", real_rmtree)
    checks = call(platform_api, "GET", "/api/v2/health-checks", headers=headers).payload["checks"]

    assert all(check["key"] != "restore_leftovers" for check in checks)
    assert not leftover.exists()


def test_run_checks_does_not_wait_for_a_running_backup(store):
    import threading

    from storage.backups import unswept_restore_leftovers

    backups, _admin = store
    leftover = backups.database.path.parent / (".restore-" + "2" * 32)
    leftover.mkdir()
    holding = threading.Event()
    release = threading.Event()

    def backup_running():
        with backups.database.maintenance():
            holding.set()
            release.wait(10)

    worker = threading.Thread(target=backup_running)
    worker.start()
    try:
        assert holding.wait(5)
        assert backups.refresh_restore_leftovers() is None
        assert leftover.exists()
    finally:
        release.set()
        worker.join(5)
    assert backups.refresh_restore_leftovers() == 0
    assert not leftover.exists() and unswept_restore_leftovers(backups.database.path) == 0


def test_run_checks_keeps_the_previous_state_while_the_live_database_is_missing(store):
    backups, _admin = store
    rollback = backups.database.path.parent / (".rollback-" + "3" * 32 + ".db")
    rollback.write_bytes(b"the only previous state")
    backups.database.path.unlink()

    assert backups.refresh_restore_leftovers() == 0
    assert rollback.exists()


# --- PR #734 re-review 5: durable journal, commit point, recovery reruns ---

def _record_syncs_and_moves(monkeypatch):
    """Every fsync (by path) and every rename, in order."""

    import os as os_module

    from storage import backups as module

    events = []
    real_fsync = module.os.fsync
    real_replace = module.os.replace

    def fsync(descriptor):
        events.append(("fsync", os_module.readlink(f"/proc/self/fd/{descriptor}")))
        return real_fsync(descriptor)

    def replace(source, target):
        events.append(("replace", str(source), str(target)))
        return real_replace(source, target)

    monkeypatch.setattr(module.os, "fsync", fsync)
    monkeypatch.setattr(module.os, "replace", replace)
    return events


def _first(events, predicate):
    return next(index for index, event in enumerate(events) if predicate(event))


def test_staged_files_and_the_journal_reach_the_disk_before_anything_live_moves(tmp_path, monkeypatch):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    config_path = tmp_path / "config" / "config.yaml"
    config_path.parent.mkdir()
    config_path.write_text("version: backup\n")
    secrets = tmp_path / "state" / "secrets"
    secrets.mkdir(mode=0o700)
    secret_name = "a" * 32 + ".v1"
    (secrets / secret_name).write_bytes(b"throwaway-backup-secret")
    (secrets / secret_name).chmod(0o600)
    backups = StateBackupStore(
        database, secret_directory=secrets, backup_directory=tmp_path / "backups", config_path=config_path,
    )
    backup = backups.create(admin.actor)
    state = str(tmp_path / "state")
    events = _record_syncs_and_moves(monkeypatch)

    backups.restore(admin.actor, backup.id, backup.id)

    first_live_move = _first(events, lambda e: e[0] == "replace" and e[1] == f"{state}/nowlert.db")
    journal_renamed = _first(events, lambda e: e[0] == "replace" and e[2].endswith("/.restore-journal.json"))
    synced = lambda test: _first(events, lambda e: e[0] == "fsync" and test(e[1]))  # noqa: E731
    # The staged copies' contents and their folders, before the journal.
    staged_database = synced(lambda path: "/.restore-" in path and path.endswith("/nowlert.db"))
    staged_secret = synced(lambda path: "/.restore-" in path and path.endswith(f"/secrets/{secret_name}"))
    staged_secrets_folder = synced(lambda path: "/.restore-" in path and path.endswith("/secrets"))
    staged_config = synced(lambda path: "/.restore-" in path and path.endswith("/config.yaml"))
    assert max(staged_database, staged_secret, staged_secrets_folder, staged_config) < journal_renamed
    # The journal's rename is synced (its folder) before the first live move.
    state_synced = next(
        index for index, event in enumerate(events)
        if index > journal_renamed and event == ("fsync", state)
    )
    assert journal_renamed < state_synced < first_live_move
    # config.yaml is written to a temporary file, synced, then renamed.
    config_renamed = _first(events, lambda e: e[0] == "replace" and e[2] == str(config_path))
    temporary = events[config_renamed][1]
    assert _first(events, lambda e: e == ("fsync", temporary)) < config_renamed
    # The previous config's rollback copy is on disk before the new one is installed.
    rollback_config = synced(lambda path: "/.rollback-config-" in path)
    assert rollback_config < config_renamed


def test_without_a_journal_the_previous_secrets_come_back_with_the_database(tmp_path):
    from storage.backups import recover_interrupted_restore

    state = tmp_path / "state"
    state.mkdir()
    previous = Database(state / "nowlert.db")
    previous.migrate()
    (state / "nowlert.db").rename(state / (".rollback-" + "4" * 32 + ".db"))
    (state / ("." + "rollback-secrets-" + "5" * 32)).mkdir()
    (state / (".rollback-secrets-" + "5" * 32) / ("6" * 32 + ".v1")).write_bytes(b"throwaway-old-secret")
    (state / "secrets").mkdir()
    (state / "secrets" / ("7" * 32 + ".v1")).write_bytes(b"throwaway-backup-secret")

    # The journal's rename did not survive a power loss.
    assert recover_interrupted_restore(state / "nowlert.db") == "recovered"

    assert (state / "nowlert.db").stat().st_size > 0
    assert sorted(path.name for path in (state / "secrets").iterdir()) == ["6" * 32 + ".v1"]


def test_a_finished_restore_is_kept_when_its_journal_cannot_be_removed(store, monkeypatch):
    import pathlib

    from storage.backups import recover_interrupted_restore

    backups, admin = store
    backup = backups.create(admin.actor)
    UserStore(backups.database).create("added-after-backup", "another secure password")
    real_unlink = pathlib.Path.unlink

    def unlink(path, *args, **kwargs):
        if path.name.startswith(".restore-journal"):
            raise OSError(5, "Input/output error", str(path))
        return real_unlink(path, *args, **kwargs)

    monkeypatch.setattr(pathlib.Path, "unlink", unlink)
    backups.restore(admin.actor, backup.id, backup.id)
    monkeypatch.setattr(pathlib.Path, "unlink", real_unlink)
    state = backups.database.path.parent
    assert (state / ".restore-journal.done").exists()
    assert not (state / ".restore-journal.json").exists()

    # A restart days later keeps the restored state.
    assert recover_interrupted_restore(backups.database.path) is None
    assert "added-after-backup" not in _usernames(backups.database)
    assert not (state / ".restore-journal.done").exists()


def test_a_restore_whose_commit_cannot_be_recorded_is_rolled_back(store, monkeypatch):
    import pathlib

    from storage import backups as module
    from storage.backups import RestoreInterrupted, recover_interrupted_restore, restore_recovery

    backups, admin = store
    backup = backups.create(admin.actor)
    UserStore(backups.database).create("added-after-backup", "another secure password")
    real_replace = module.os.replace
    real_unlink = pathlib.Path.unlink

    def replace(source, target):
        if str(target).endswith(".restore-journal.done"):
            raise OSError(30, "Read-only file system", str(target))
        return real_replace(source, target)

    def unlink(path, *args, **kwargs):
        if path.name == ".restore-journal.json":
            raise OSError(30, "Read-only file system", str(path))
        return real_unlink(path, *args, **kwargs)

    monkeypatch.setattr(module.os, "replace", replace)
    monkeypatch.setattr(pathlib.Path, "unlink", unlink)
    # Neither the commit nor the journal's close can be recorded, but the
    # journal says "rolled back" (Test Engineer P-10): an ordinary
    # interrupted restore, and a restart leaves the state alone.
    with pytest.raises(RestoreInterrupted):
        backups.restore(admin.actor, backup.id, backup.id)
    monkeypatch.setattr(module.os, "replace", real_replace)
    monkeypatch.setattr(pathlib.Path, "unlink", real_unlink)

    assert "added-after-backup" in _usernames(backups.database)
    assert recover_interrupted_restore(backups.database.path) is None
    assert "added-after-backup" in _usernames(backups.database)
    assert restore_recovery(backups.database.path) is None


def test_a_crash_during_recovery_is_finished_by_the_next_start(tmp_path, monkeypatch):
    from storage import backups as module
    from storage.backups import recover_interrupted_restore

    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    secrets = tmp_path / "state" / "secrets"
    secrets.mkdir(mode=0o700)
    backups = StateBackupStore(database, secret_directory=secrets, backup_directory=tmp_path / "backups")
    backup = backups.create(admin.actor)
    (secrets / ("b" * 32 + ".v1")).write_bytes(b"throwaway-live-secret")
    (secrets / ("b" * 32 + ".v1")).chmod(0o600)
    UserStore(database).create("added-after-backup", "another secure password")
    # Crash after the backup's database and secrets were installed.
    _crash_restore(
        monkeypatch, backups, admin, backup.id,
        lambda source, target: source.endswith("/secrets") and target == str(secrets),
    )

    # The first recovery is killed after the database is back, before the secrets.
    real_replace = module.os.replace

    def replace(source, target):
        if ".rollback-secrets-" in str(source):
            raise _Crash()
        return real_replace(source, target)

    monkeypatch.setattr(module.os, "replace", replace)
    with pytest.raises(_Crash):
        recover_interrupted_restore(database.path)
    monkeypatch.setattr(module.os, "replace", real_replace)

    assert recover_interrupted_restore(database.path) == "recovered"
    assert "added-after-backup" in _usernames(database)
    assert (secrets / ("b" * 32 + ".v1")).exists()
    assert not (database.path.parent / ".restore-journal.json").exists()


def test_a_rerun_removes_the_backups_secrets_when_there_were_none_before(tmp_path):
    import json as json_module

    from storage.backups import recover_interrupted_restore

    state = tmp_path / "state"
    Database(state / "nowlert.db").migrate()
    (state / "secrets").mkdir()
    (state / "secrets" / ("8" * 32 + ".v1")).write_bytes(b"throwaway-backup-secret")
    # The first run already moved the database back, then stopped.
    (state / ".restore-journal.json").write_text(json_module.dumps({
        "rollback_database": ".rollback-" + "9" * 32 + ".db",
        "rollback_secrets": ".rollback-secrets-" + "9" * 32,
        "secrets_existed": False,
        "secrets_installed": True,
        # Written by the first recovery run before it moved anything.
        "recovering": True,
    }))

    assert recover_interrupted_restore(state / "nowlert.db") == "recovered"
    assert not (state / "secrets").exists()


def test_an_unreadable_journal_never_claims_a_recovery(tmp_path):
    from storage.backups import recover_interrupted_restore, restore_recovery

    # A live database and a previous one beside it: keep both, report failed.
    state = tmp_path / "both"
    Database(state / "nowlert.db").migrate()
    rollback = state / (".rollback-" + "a" * 32 + ".db")
    rollback.write_bytes(b"previous state")
    (state / ".restore-journal.json").write_text("{not json")
    live_before = (state / "nowlert.db").read_bytes()
    assert recover_interrupted_restore(state / "nowlert.db") == "failed"
    assert restore_recovery((state / "nowlert.db").absolute())["outcome"] == "failed"
    assert rollback.exists() and (state / ".restore-journal.json").exists()
    assert (state / "nowlert.db").read_bytes() == live_before

    # Nothing moved aside: the live state is the previous one.
    state = tmp_path / "nothing"
    Database(state / "nowlert.db").migrate()
    (state / ".restore-journal.json").write_text("{not json")
    assert recover_interrupted_restore(state / "nowlert.db") is None
    assert not (state / ".restore-journal.json").exists()

    # The live database is missing: what is on disk decides.
    state = tmp_path / "missing"
    Database(state / "nowlert.db").migrate()
    (state / "nowlert.db").rename(state / (".rollback-" + "b" * 32 + ".db"))
    (state / ".restore-journal.json").write_text("{not json")
    assert recover_interrupted_restore(state / "nowlert.db") == "recovered"
    assert (state / "nowlert.db").stat().st_size > 0


def test_a_journal_naming_another_config_file_is_refused_before_anything_moves(tmp_path):
    import json as json_module

    from storage.backups import recover_interrupted_restore

    state = tmp_path / "state"
    Database(state / "nowlert.db").migrate()
    (state / "nowlert.db").rename(state / (".rollback-" + "c" * 32 + ".db"))
    other = tmp_path / "elsewhere" / "config.yaml"
    other.parent.mkdir()
    other.write_text("someone else's\n")
    (state / ".restore-journal.json").write_text(json_module.dumps({
        "rollback_database": ".rollback-" + "c" * 32 + ".db",
        "config": {"path": str(other), "rollback": None, "existed": False},
    }))

    configured = tmp_path / "config" / "config.yaml"
    assert recover_interrupted_restore(state / "nowlert.db", config_path=configured) == "failed"
    assert other.read_text() == "someone else's\n"
    assert (state / (".rollback-" + "c" * 32 + ".db")).exists(), "nothing moved"


# --- Test Engineer P-9: SQLite side files belong to their own database ---

_HOT_JOURNAL = """
import os, sqlite3, sys
connection = sqlite3.connect(sys.argv[1], isolation_level=None)
connection.execute("PRAGMA cache_size=2")
connection.execute("BEGIN IMMEDIATE")
connection.execute("DELETE FROM users")
connection.execute("CREATE TABLE crash_junk(x)")
connection.execute(
    "INSERT INTO crash_junk WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400) "
    "SELECT randomblob(4000) FROM n"
)
os._exit(9)  # killed mid-transaction: no rollback, the journal stays hot
"""


def _leave_hot_journal(database_path):
    import subprocess
    import sys

    subprocess.run([sys.executable, "-c", _HOT_JOURNAL, str(database_path)], check=False, timeout=60)
    journal = database_path.with_name(database_path.name + "-journal")
    assert journal.exists() and journal.stat().st_size > 0, "no hot journal was left"


def test_a_hot_journal_of_the_discarded_database_never_reaches_the_previous_one(store, monkeypatch):
    import sqlite3

    from storage import backups as module

    backups, admin = store
    database_path = backups.database.path
    backup = backups.create(admin.actor)
    UserStore(backups.database).create("added-after-backup", "another secure password")

    # Killed right before the commit: the backup's database is live.
    def crash(_path):
        raise _Crash()

    monkeypatch.setattr(module.StateBackupStore, "_finish_journal", staticmethod(crash))
    with pytest.raises(_Crash):
        backups.restore(admin.actor, backup.id, backup.id)
    monkeypatch.undo()
    # Something wrote to the discarded database and was killed (the window
    # Test Engineer reproduced): a hot journal beside the live name.
    _leave_hot_journal(database_path)

    started = _start(database_path.parent)

    assert started is not None, "the previous database migrates and starts"
    assert "added-after-backup" in _usernames(started)
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert not database_path.with_name("nowlert.db-journal").exists()


def test_the_restore_writes_nothing_to_the_live_database_after_the_swap(store, monkeypatch):
    from storage import backups as module

    backups, admin = store
    backup = backups.create(admin.actor)
    database_path = str(backups.database.path)
    swapped = []
    committed = []
    real_replace = module.os.replace
    real_connect = module.sqlite3.connect
    real_commit = module.StateBackupStore._finish_journal

    def replace(source, target):
        if str(target) == database_path:
            swapped.append(True)
        return real_replace(source, target)

    def connect(target, *args, **kwargs):
        # Between the swap and the commit (the audit after it is fine).
        if swapped and not committed and database_path in str(target) and "mode=ro" not in str(target):
            raise AssertionError("a write connection to nowlert.db after the swap")
        return real_connect(target, *args, **kwargs)

    def commit(path):
        real_commit(path)
        committed.append(True)

    monkeypatch.setattr(module.os, "replace", replace)
    monkeypatch.setattr(module.sqlite3, "connect", connect)
    monkeypatch.setattr(module.StateBackupStore, "_finish_journal", staticmethod(commit))
    result = backups.restore(admin.actor, backup.id, backup.id)

    assert swapped and result["sessions_revoked"] is True
    with backups.database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0


def test_side_files_move_with_their_database_and_come_back_with_it(store, monkeypatch):
    from storage import backups as module
    from storage.backups import recover_interrupted_restore

    backups, admin = store
    database_path = backups.database.path
    backup = backups.create(admin.actor)
    real_write = module.StateBackupStore._write_journal

    def write_journal(path, journal):
        real_write(path, journal)
        # The previous database has a side file of its own at the swap (the
        # first write; later ones record the installs).
        if "secrets_installed" not in journal:
            database_path.with_name("nowlert.db-shm").write_bytes(b"previous database's own")

    def crash(_path):
        raise _Crash()

    monkeypatch.setattr(module.StateBackupStore, "_write_journal", staticmethod(write_journal))
    monkeypatch.setattr(module.StateBackupStore, "_finish_journal", staticmethod(crash))
    with pytest.raises(_Crash):
        backups.restore(admin.actor, backup.id, backup.id)
    monkeypatch.undo()

    state = database_path.parent
    rollback = next(state.glob(".rollback-*.db"))
    assert rollback.with_name(rollback.name + "-shm").read_bytes() == b"previous database's own"
    assert not database_path.with_name("nowlert.db-shm").exists()
    # The discarded database gets a side file of its own after the swap.
    database_path.with_name("nowlert.db-wal").write_bytes(b"discarded database's")

    assert recover_interrupted_restore(database_path) == "recovered"
    assert database_path.with_name("nowlert.db-shm").read_bytes() == b"previous database's own"
    assert not database_path.with_name("nowlert.db-wal").exists()
    assert not list(state.glob(".rollback-*"))


def test_without_a_journal_the_previous_databases_own_journal_stays_with_it(tmp_path):
    from storage.backups import recover_interrupted_restore

    state = tmp_path / "state"
    Database(state / "nowlert.db").migrate()
    # An older version moved only the .db; its own journal kept the live name.
    (state / "nowlert.db").rename(state / (".rollback-" + "d" * 32 + ".db"))
    own_journal = state / "nowlert.db-journal"
    own_journal.write_bytes(b"")

    assert recover_interrupted_restore(state / "nowlert.db") == "recovered"
    assert own_journal.exists()


# --- PR #734 re-review 6 F1: a finished rollback is never replayed ---

def _restore_into_empty_install(tmp_path):
    """An installation with no secrets folder and no config.yaml, and a
    backup that brings both."""

    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    config_path = tmp_path / "config" / "config.yaml"
    config_path.parent.mkdir()
    config_path.write_text("version: backup\n")
    secrets = tmp_path / "state" / "secrets"
    secrets.mkdir(mode=0o700)
    (secrets / ("a" * 32 + ".v1")).write_bytes(b"throwaway-backup-secret")
    (secrets / ("a" * 32 + ".v1")).chmod(0o600)
    backups = StateBackupStore(
        database, secret_directory=secrets, backup_directory=tmp_path / "backups", config_path=config_path,
    )
    backup = backups.create(admin.actor)
    shutil.rmtree(secrets)
    config_path.unlink()
    return backups, admin, backup, secrets, config_path


def test_a_finished_rollback_is_never_replayed_over_state_created_later(tmp_path, monkeypatch, caplog):
    import pathlib

    from storage import backups as module
    from storage.backups import RestoreInterrupted, recover_interrupted_restore

    backups, admin, backup, secrets, config_path = _restore_into_empty_install(tmp_path)
    real_validate = module.StateBackupStore._finish_journal
    real_unlink = pathlib.Path.unlink

    # The swap fails after everything was installed; the rollback succeeds,
    # but removing the journal fails.
    def fail_commit(path):
        if not getattr(fail_commit, "called", False):
            fail_commit.called = True
            raise OSError(5, "Input/output error", str(path))
        return real_validate(path)

    def unlink(path, *args, **kwargs):
        if path.name == ".restore-journal.json":
            raise OSError(5, "Input/output error", str(path))
        return real_unlink(path, *args, **kwargs)

    monkeypatch.setattr(module.StateBackupStore, "_finish_journal", staticmethod(fail_commit))
    monkeypatch.setattr(pathlib.Path, "unlink", unlink)
    with pytest.raises(RestoreInterrupted):
        backups.restore(admin.actor, backup.id, backup.id)
    monkeypatch.undo()
    state = backups.database.path.parent
    assert not secrets.exists() and not config_path.exists(), "the rollback put the empty state back"
    assert not (state / ".restore-journal.json").exists(), "the end of the rollback is recorded"

    # Days later: real secrets and a config.yaml exist, then Nowlert restarts.
    secrets.mkdir(mode=0o700)
    (secrets / ("b" * 32 + ".v1")).write_bytes(b"throwaway-new-secret")
    config_path.write_text("version: created later\n")

    assert recover_interrupted_restore(backups.database.path, config_path=config_path) is None
    assert (secrets / ("b" * 32 + ".v1")).exists()
    assert config_path.read_text() == "version: created later\n"


def test_a_rollback_whose_end_cannot_be_recorded_is_reported_as_failed(tmp_path, monkeypatch):
    from storage import backups as module
    from storage.backups import RestoreRollbackFailed, restore_recovery

    backups, admin, backup, _secrets, _config_path = _restore_into_empty_install(tmp_path)

    real_write = module.StateBackupStore._write_journal

    def cannot_close(path):
        raise OSError(30, "Read-only file system", str(path))

    def cannot_mark_rolled_back(path, journal):
        if journal.get("rolled_back"):
            raise OSError(30, "Read-only file system", str(path))
        return real_write(path, journal)

    # Not even "rolled back" can be written into the journal.
    monkeypatch.setattr(module.StateBackupStore, "_finish_journal", staticmethod(cannot_close))
    monkeypatch.setattr(module.StateBackupStore, "_write_journal", staticmethod(cannot_mark_rolled_back))
    with pytest.raises(RestoreRollbackFailed) as failed:
        backups.restore(admin.actor, backup.id, backup.id)

    assert "Restore the safety snapshot state-" in str(failed.value)
    assert restore_recovery(backups.database.path)["outcome"] == "failed"


def test_without_install_evidence_a_replay_removes_nothing(tmp_path):
    import json as json_module

    from storage.backups import recover_interrupted_restore

    state = tmp_path / "state"
    Database(state / "nowlert.db").migrate()
    (state / "secrets").mkdir()
    (state / "secrets" / ("c" * 32 + ".v1")).write_bytes(b"throwaway-secret")
    config_path = tmp_path / "config" / "config.yaml"
    config_path.parent.mkdir()
    config_path.write_text("version: live\n")
    # A journal from a swap that stopped before anything was installed.
    (state / ".restore-journal.json").write_text(json_module.dumps({
        "rollback_database": ".rollback-" + "d" * 32 + ".db",
        "secrets_existed": False,
        "config": {"path": str(config_path), "rollback": None, "existed": False},
    }))

    recover_interrupted_restore(state / "nowlert.db", config_path=config_path)

    assert (state / "secrets" / ("c" * 32 + ".v1")).exists()
    assert config_path.read_text() == "version: live\n"


# --- Test Engineer P-10: a journal left after a successful rollback ---

def _leave_journal_after_a_successful_rollback(monkeypatch, backups, admin, backup):
    """The swap fails at the commit, the rollback succeeds, and the
    journal can be neither renamed to .done nor removed."""

    import pathlib

    from storage import backups as module
    from storage.backups import RestoreInterrupted, RestoreRollbackFailed

    real_replace = module.os.replace
    real_unlink = pathlib.Path.unlink

    def replace(source, target):
        if str(target).endswith(".restore-journal.done"):
            raise OSError(5, "Input/output error", str(target))
        return real_replace(source, target)

    def unlink(path, *args, **kwargs):
        if path.name == ".restore-journal.json":
            raise OSError(5, "Input/output error", str(path))
        return real_unlink(path, *args, **kwargs)

    monkeypatch.setattr(module.os, "replace", replace)
    monkeypatch.setattr(pathlib.Path, "unlink", unlink)
    with pytest.raises((RestoreInterrupted, RestoreRollbackFailed)) as raised:
        backups.restore(admin.actor, backup.id, backup.id)
    monkeypatch.undo()
    journal = backups.database.path.parent / ".restore-journal.json"
    assert journal.exists(), "the journal was left behind"
    return raised.type


def test_a_left_journal_never_puts_an_old_config_back_over_a_newer_one(tmp_path, monkeypatch):
    from storage.backups import recover_interrupted_restore, restore_recovery

    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    config_path = tmp_path / "config" / "config.yaml"
    config_path.parent.mkdir()
    config_path.write_text("version: backup\n")
    backups = StateBackupStore(database, backup_directory=tmp_path / "backups", config_path=config_path)
    backup = backups.create(admin.actor)
    config_path.write_text("version: live\n")

    raised = _leave_journal_after_a_successful_rollback(monkeypatch, backups, admin, backup)
    assert config_path.read_text() == "version: live\n"
    # Later, the administrator changes the config; then Nowlert restarts.
    config_path.write_text("version: newer\n")

    assert recover_interrupted_restore(database.path, config_path=config_path) is None
    assert config_path.read_text() == "version: newer\n"
    assert restore_recovery(database.path) is None, "Health claims no put-back"
    assert not (database.path.parent / ".restore-journal.json").exists()
    assert not list(config_path.parent.glob(".rollback-config-*")), "the copy is gone once re-installed"
    # The rollback itself succeeded: an ordinary interrupted restore.
    assert raised.__name__ == "RestoreInterrupted"


def test_a_left_journal_never_deletes_secrets_or_config_created_since(tmp_path, monkeypatch):
    from storage.backups import recover_interrupted_restore, restore_recovery

    backups, admin, backup, secrets, config_path = _restore_into_empty_install(tmp_path)

    raised = _leave_journal_after_a_successful_rollback(monkeypatch, backups, admin, backup)
    assert not secrets.exists() and not config_path.exists()
    secrets.mkdir(mode=0o700)
    (secrets / ("e" * 32 + ".v1")).write_bytes(b"throwaway-new-secret")
    config_path.write_text("version: created later\n")

    assert recover_interrupted_restore(backups.database.path, config_path=config_path) is None
    assert (secrets / ("e" * 32 + ".v1")).exists()
    assert config_path.read_text() == "version: created later\n"
    assert restore_recovery(backups.database.path) is None
    assert raised.__name__ == "RestoreInterrupted"


# --- Test Engineer O-7: an unrecorded rollback is never called a put-back ---

def test_a_replay_after_an_unrecorded_rollback_says_the_state_may_have_changed(tmp_path, monkeypatch):
    from storage import backups as module
    from storage.backups import RestoreRollbackFailed, recover_interrupted_restore
    from storage.health import HealthCheckService

    backups, admin, backup, secrets, config_path = _restore_into_empty_install(tmp_path)
    real_write = module.StateBackupStore._write_journal

    def fail_commit(path):
        raise OSError(5, "Input/output error", str(path))

    def cannot_mark_rolled_back(path, journal):
        if journal.get("rolled_back"):
            raise OSError(30, "Read-only file system", str(path))
        return real_write(path, journal)

    # The swap fails at the commit, the rollback succeeds, and not even
    # "rolled back" can be written into the journal.
    monkeypatch.setattr(module.StateBackupStore, "_finish_journal", staticmethod(fail_commit))
    monkeypatch.setattr(module.StateBackupStore, "_write_journal", staticmethod(cannot_mark_rolled_back))
    with pytest.raises(RestoreRollbackFailed):
        backups.restore(admin.actor, backup.id, backup.id)
    monkeypatch.undo()
    # Afterwards, real secrets and a config.yaml are created (PR #735 F1).
    secrets.mkdir(mode=0o700)
    (secrets / ("f" * 32 + ".v1")).write_bytes(b"throwaway-new-secret")
    config_path.write_text("version: created later\n")
    state = backups.database.path.parent

    assert recover_interrupted_restore(backups.database.path, config_path=config_path) == "uncertain"
    # Nothing was removed, and the journal is kept aside, not replayed again.
    assert (secrets / ("f" * 32 + ".v1")).exists()
    assert config_path.read_text() == "version: created later\n"
    assert not (state / ".restore-journal.json").exists()
    assert len(list(state.glob(".restore-journal-uncertain-*.json"))) == 1
    assert recover_interrupted_restore(backups.database.path, config_path=config_path) is None
    check = HealthCheckService(backups.database, None)._interrupted_restore()
    messages = [part["message"] for part in check["detail_parts"]]
    assert check["status"] == "warning"
    assert "the previous state was put back" not in messages
    assert messages[:2] == ["a restore was interrupted", "the state may have changed since"]
    assert check["detail_parts"][2]["message"] == "check it, or restore the latest safety snapshot {0}"
    assert check["detail_parts"][2]["values"][0].startswith("state-")


# --- Item 413: the uncertain warning lasts until an administrator acknowledges it ---

def _leave_uncertain_journal(database, safety_id="state-20261204T000001Z-bbbbbbbb"):
    import json as json_module

    from storage import backups as module

    path = database.path.parent / ".restore-journal-uncertain.json"
    path.write_text(json_module.dumps({"backup_id": "state-20261204T000000Z-aaaaaaaa", "safety_id": safety_id}))
    # A restart: nothing in memory from the recovery run.
    module._RESTORE_RECOVERY.pop(str(database.path), None)
    return path


def _interrupted_check(platform_api, headers):  # noqa: F811
    checks = call(platform_api, "GET", "/api/v2/health-checks", headers=headers).payload["checks"]
    return next((check for check in checks if check["key"] == "interrupted_restore"), None)


def test_the_uncertain_warning_stays_after_a_restart_until_acknowledged(platform_api):  # noqa: F811
    headers = login(platform_api)
    api = platform_api["service"].platform
    journal = _leave_uncertain_journal(api.backups.database)

    check = _interrupted_check(platform_api, headers)
    assert check is not None and check["status"] == "warning"
    assert check["action"] == "acknowledge_uncertain_restore"
    assert [part["message"] for part in check["detail_parts"]][:2] == ["a restore was interrupted", "the state may have changed since"]
    assert check["detail_parts"][2]["values"] == ["state-20261204T000001Z-bbbbbbbb"]
    # Still there on the next run: it is not a one-start message any more.
    assert _interrupted_check(platform_api, headers) is not None

    response = call(platform_api, "POST", "/api/v2/backups/uncertain-restore/acknowledge", {}, headers)
    assert response.status == 200, response.payload
    assert response.payload["acknowledgement"] == {"acknowledged": True, "safety_backup_id": "state-20261204T000001Z-bbbbbbbb"}

    assert _interrupted_check(platform_api, headers) is None
    assert not journal.exists()
    archived = list(journal.parent.glob(".restore-journal-acknowledged-*.json"))
    assert len(archived) == 1, "kept for inspection"
    with api.backups.database.connect() as connection:
        actions = [row["action"] for row in connection.execute("SELECT action FROM audit_events").fetchall()]
    assert "state.backup.restore_acknowledged" in actions
    # Nothing left to acknowledge.
    again = call(platform_api, "POST", "/api/v2/backups/uncertain-restore/acknowledge", {}, headers)
    assert again.status == 404 and again.payload["error"] == "There is no interrupted restore to acknowledge."


def test_only_an_administrator_may_acknowledge(platform_api):  # noqa: F811
    from test_platform_api import PASSWORD  # noqa: F401

    api = platform_api["service"].platform
    journal = _leave_uncertain_journal(api.backups.database)
    owner_headers = login(platform_api, "owner-user", "owner secure password")

    response = call(platform_api, "POST", "/api/v2/backups/uncertain-restore/acknowledge", {}, owner_headers)

    assert response.status == 403, response.payload
    assert journal.exists()
    assert call(platform_api, "GET", "/api/v2/backups/uncertain-restore/acknowledge", headers=login(platform_api)).status == 405


def test_two_uncertain_recoveries_keep_both_journals_and_one_acknowledge_archives_both(platform_api):  # noqa: F811
    # #736 review note 2: a second uncertain recovery before an
    # acknowledgement must not overwrite the first one's evidence.
    import json as json_module

    from storage.backups import recover_interrupted_restore

    headers = login(platform_api)
    api = platform_api["service"].platform
    database = api.backups.database
    state = database.path.parent
    for safety in ("state-20261204T000001Z-aaaaaaaa", "state-20261204T000002Z-bbbbbbbb"):
        # The journal of a rollback that could not be marked: installs
        # recorded, previous database no longer aside.
        (state / ".restore-journal.json").write_text(json_module.dumps({
            "safety_id": safety, "rollback_database": ".rollback-" + "9" * 32 + ".db",
            "secrets_existed": True, "secrets_installed": True,
        }))
        assert recover_interrupted_restore(database.path) == "uncertain"

    kept = sorted(state.glob(".restore-journal-uncertain-*.json"))
    assert len(kept) == 2
    assert {json_module.loads(path.read_text())["safety_id"] for path in kept} == {
        "state-20261204T000001Z-aaaaaaaa", "state-20261204T000002Z-bbbbbbbb",
    }
    from storage import backups as module

    module._RESTORE_RECOVERY.pop(str(database.path), None)
    check = _interrupted_check(platform_api, headers)
    assert check["detail_parts"][0] == {"message": "{0} interrupted restores", "values": ["2"]}, "says how many"
    assert check["detail_parts"][2]["values"] == ["state-20261204T000002Z-bbbbbbbb"], "the latest one"

    response = call(platform_api, "POST", "/api/v2/backups/uncertain-restore/acknowledge", {}, headers)

    assert response.status == 200
    assert not list(state.glob(".restore-journal-uncertain*.json"))
    assert len(list(state.glob(".restore-journal-acknowledged-*.json"))) == 2
    assert _interrupted_check(platform_api, headers) is None


# --- #736 review r2: a partial acknowledgement, and a journal that vanishes ---

def _two_uncertain_journals(database):
    import json as json_module

    state = database.path.parent
    for index, safety in enumerate(("state-20261204T000001Z-aaaaaaaa", "state-20261204T000002Z-bbbbbbbb")):
        path = state / f".restore-journal-uncertain-{1000 + index}-{index:08x}.json"
        path.write_text(json_module.dumps({"safety_id": safety}))
    from storage import backups as module

    module._RESTORE_RECOVERY.pop(str(database.path), None)
    return state


def test_an_acknowledgement_that_stops_partway_is_audited_and_a_retry_finishes(platform_api, monkeypatch):  # noqa: F811
    from storage import backups as module

    headers = login(platform_api)
    api = platform_api["service"].platform
    state = _two_uncertain_journals(api.backups.database)
    real_replace = module.os.replace
    calls = []

    def replace(source, target):
        if ".restore-journal-acknowledged-" in str(target):
            calls.append(source)
            if len(calls) == 2:
                raise OSError(5, "Input/output error", str(source))
        return real_replace(source, target)

    monkeypatch.setattr(module.os, "replace", replace)
    response = call(platform_api, "POST", "/api/v2/backups/uncertain-restore/acknowledge", {}, headers)
    monkeypatch.setattr(module.os, "replace", real_replace)

    assert response.status == 500, response.payload
    assert response.payload["code"] == "acknowledge_incomplete"
    assert response.payload["error"] == "Not every interrupted restore could be acknowledged. Try again."
    with api.backups.database.connect() as connection:
        rows = connection.execute(
            "SELECT outcome, details_json FROM audit_events WHERE action = 'state.backup.restore_acknowledged' ORDER BY id"
        ).fetchall()
    assert [row["outcome"] for row in rows] == ["partial"]
    details = json.loads(rows[0]["details_json"])
    assert (details["archived"], details["remaining"]) == (1, 1)
    # The warning stays until the rest is archived.
    assert _interrupted_check(platform_api, headers) is not None
    assert len(list(state.glob(".restore-journal-uncertain-*.json"))) == 1

    retry = call(platform_api, "POST", "/api/v2/backups/uncertain-restore/acknowledge", {}, headers)

    assert retry.status == 200, retry.payload
    assert not list(state.glob(".restore-journal-uncertain*.json"))
    assert _interrupted_check(platform_api, headers) is None


def test_a_journal_archived_meanwhile_never_breaks_a_health_read(platform_api, monkeypatch):  # noqa: F811
    import pathlib

    from storage.backups import restore_recovery

    headers = login(platform_api)
    api = platform_api["service"].platform
    state = _two_uncertain_journals(api.backups.database)
    vanishing = next(iter(sorted(state.glob(".restore-journal-uncertain-*.json"))))
    real_stat = pathlib.Path.stat
    seen = []

    def stat(path, *args, **kwargs):
        # The first look (the listing) finds it; by the next one a concurrent
        # acknowledgement has archived it.
        if path == vanishing:
            seen.append(path)
            if len(seen) > 1:
                raise FileNotFoundError(2, "No such file or directory", str(path))
        return real_stat(path, *args, **kwargs)

    monkeypatch.setattr(pathlib.Path, "stat", stat)
    recovery = restore_recovery(api.backups.database.path)
    monkeypatch.setattr(pathlib.Path, "stat", real_stat)

    assert recovery == {"outcome": "uncertain", "safety_id": "state-20261204T000002Z-bbbbbbbb", "count": 1}
    assert len(seen) >= 2, "the race was exercised"
    assert _interrupted_check(platform_api, headers) is not None
