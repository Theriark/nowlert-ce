"""Test Engineer P-5 (#733, older): a failed backup delete.

rmtree failing partway left a half-deleted backup the API could not remove
any more (a retry answered "backup manifest is invalid" and the folder
stayed, hidden from the list), and the 403 error showed the container path.
"""

from __future__ import annotations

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
