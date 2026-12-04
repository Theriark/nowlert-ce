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
