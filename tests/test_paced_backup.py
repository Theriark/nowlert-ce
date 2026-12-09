"""#747 operator decision after VM-09 r8: a state backup writes its copy to
disk in small paced chunks, so its hundreds of MB are never left in memory
for the kernel to write out at once while every commit waits."""

from __future__ import annotations

import os
import sqlite3
import threading
import time

import pytest

from storage import backups as backups_module
from storage import paced_io
from storage.backups import StateBackupStore
from storage.database import Database
from storage.users import UserStore


def _recorder(monkeypatch):
    flushed, pauses = [], []
    real = paced_io._flush_range

    def flush(descriptor, offset, length):
        flushed.append((offset, length))
        real(descriptor, offset, length)

    clock = {"now": 0.0}

    def sleep(seconds):
        pauses.append(seconds)
        clock["now"] += seconds

    monkeypatch.setattr(paced_io, "_flush_range", flush)
    monkeypatch.setattr(paced_io, "sleep", sleep)
    monkeypatch.setattr(paced_io, "monotonic", lambda: clock["now"])
    return flushed, pauses


def test_copy_paced_writes_each_chunk_to_disk_at_the_rate(tmp_path, monkeypatch):
    monkeypatch.setattr(paced_io, "CHUNK_BYTES", 64 * 1024)
    monkeypatch.setattr(paced_io, "MAX_BYTES_PER_SECOND", 1024 * 1024)
    monkeypatch.setattr(paced_io, "PAUSE_FACTOR", 0.0)
    flushed, pauses = _recorder(monkeypatch)
    source = tmp_path / "source.bin"
    payload = os.urandom(300 * 1024)
    source.write_bytes(payload)

    paced_io.copy_paced(source, tmp_path / "copy.bin")

    assert (tmp_path / "copy.bin").read_bytes() == payload
    assert oct((tmp_path / "copy.bin").stat().st_mode & 0o777) == oct(0o600)
    assert [length for _offset, length in flushed] == [65536, 65536, 65536, 65536, 45056]
    # 300 KiB at 1 MiB/s: the pauses add up to 300/1024 s.
    assert sum(pauses) == pytest.approx(300 / 1024)
    with pytest.raises(FileExistsError):
        paced_io.copy_paced(source, tmp_path / "copy.bin")


def test_flush_paced_writes_a_file_in_chunks(tmp_path, monkeypatch):
    monkeypatch.setattr(paced_io, "CHUNK_BYTES", 32 * 1024)
    flushed, _pauses = _recorder(monkeypatch)
    path = tmp_path / "big.bin"
    path.write_bytes(os.urandom(100 * 1024))

    paced_io.flush_paced(path)

    assert [offset for offset, _length in flushed] == [0, 32768, 65536, 98304]


def test_copy_tree_paced_refuses_symbolic_links(tmp_path):
    source = tmp_path / "backup"
    (source / "secrets").mkdir(parents=True)
    (source / "nowlert.db").write_bytes(b"db")
    (source / "secrets" / "one").write_bytes(b"s")
    paced_io.copy_tree_paced(source, tmp_path / "copy")
    assert (tmp_path / "copy" / "secrets" / "one").read_bytes() == b"s"

    os.symlink(source / "nowlert.db", source / "secrets" / "link")
    with pytest.raises(ValueError, match="symbolic link"):
        paced_io.copy_tree_paced(source, tmp_path / "copy-2")


@pytest.fixture
def state(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    return database, admin


def test_a_backup_writes_its_database_copy_paced(state, monkeypatch):
    database, admin = state
    flushed = []
    real = backups_module.flush_paced
    monkeypatch.setattr(
        backups_module, "flush_paced",
        lambda path, **options: (flushed.append((path.name, options)), real(path, **options)),
    )

    backup = StateBackupStore(database).create(admin.actor)

    assert flushed == [("nowlert.db", {"paced": True})]
    assert backup.id


def test_commits_alongside_a_backup_stay_fast(state):
    # A backup of a database of some tens of MB runs while small writes
    # commit every few milliseconds: none waits for the backup's data.
    database, admin = state
    with database.transaction() as connection:
        connection.executemany(
            "INSERT INTO audit_events(action, resource_type, outcome, details_json, created_at)"
            " VALUES ('settings.update', 'settings', 'success', ?, ?)",
            [("x" * 400, 1_700_000_000 + index) for index in range(30_000)],
        )
    store = StateBackupStore(database)
    done = threading.Event()
    errors = []

    def backup():
        try:
            store.create(admin.actor)
        except Exception as error:  # pragma: no cover - reported below
            errors.append(error)
        finally:
            done.set()

    commits = []
    thread = threading.Thread(target=backup)
    thread.start()
    while not done.is_set():
        started = time.perf_counter()
        try:
            with database.transaction() as connection:
                connection.execute(
                    "INSERT INTO audit_events(action, resource_type, outcome, details_json, created_at)"
                    " VALUES ('settings.update', 'settings', 'success', '{}', 1)"
                )
        except sqlite3.OperationalError as error:  # pragma: no cover - reported below
            errors.append(error)
        commits.append(time.perf_counter() - started)
        time.sleep(0.01)
    thread.join(60)

    assert not errors
    assert commits
    # The backup holds every connection only while it copies into memory
    # (about 0.1 s here, 6.6 s before #747 at this size), and its data is
    # written out in small paced chunks: no commit waits anywhere near the
    # 2 s request bar, even on a shared, busy disk.
    assert max(commits) < 2.0, max(commits)


def test_a_slow_chunk_is_followed_by_a_longer_pause(tmp_path, monkeypatch):
    # On a slow disk the copy slows down, not the commits: after each chunk
    # at least PAUSE_FACTOR times the chunk's writing time.
    monkeypatch.setattr(paced_io, "CHUNK_BYTES", 64 * 1024)
    monkeypatch.setattr(paced_io, "MAX_BYTES_PER_SECOND", 1024 ** 3)
    clock = {"now": 0.0}
    pauses = []

    def slow_flush(descriptor, offset, length):
        clock["now"] += 0.5  # every chunk takes 0.5 s to reach the disk

    def sleep(seconds):
        pauses.append(seconds)
        clock["now"] += seconds

    monkeypatch.setattr(paced_io, "_flush_range", slow_flush)
    monkeypatch.setattr(paced_io, "sleep", sleep)
    monkeypatch.setattr(paced_io, "monotonic", lambda: clock["now"])
    path = tmp_path / "big.bin"
    path.write_bytes(os.urandom(128 * 1024))

    paced_io.flush_paced(path)

    assert pauses == [pytest.approx(0.5 * paced_io.PAUSE_FACTOR)] * 2


def test_without_sync_file_range_or_fdatasync_the_copy_is_still_synced(tmp_path, monkeypatch):
    # #747 review r10 L1: macOS and Windows have neither; fsync is used.
    monkeypatch.setattr(paced_io, "_sync_file_range", None)
    monkeypatch.delattr(os, "fdatasync", raising=False)
    monkeypatch.setattr(paced_io, "sleep", lambda seconds: None)
    synced = []
    real_fsync = os.fsync
    monkeypatch.setattr(os, "fsync", lambda descriptor: (synced.append(descriptor), real_fsync(descriptor)))
    source = tmp_path / "source.bin"
    payload = os.urandom(3 * 1024 * 1024 + 17)
    source.write_bytes(payload)

    paced_io.copy_paced(source, tmp_path / "copy.bin")
    paced_io.flush_paced(tmp_path / "copy.bin")

    assert (tmp_path / "copy.bin").read_bytes() == payload
    assert len(synced) >= 4  # a sync per chunk and at the end, each time


def test_a_backup_inside_a_restore_is_not_paced(state, monkeypatch):
    # The safety backup a restore makes runs while the database is held:
    # no commit can wait for its copy, so it is synced at once.
    database, admin = state
    seen = []
    real = backups_module.flush_paced
    monkeypatch.setattr(
        backups_module, "flush_paced",
        lambda path, **options: (seen.append(options["paced"]), real(path, **options)),
    )
    store = StateBackupStore(database)
    with database.maintenance():
        store.create(admin.actor)
    assert seen == [False]


def test_a_new_backup_is_durable_before_it_is_published(state, tmp_path, monkeypatch):
    # #747 review r10 note 2: the configuration file and every folder are
    # synced before os.replace publishes the backup (secrets are synced as
    # they are copied).
    database, admin = state
    config = tmp_path / "config.yaml"
    config.write_text("presentation: {}\n")
    synced_files, synced_folders = [], []
    real_file, real_folder = backups_module._sync_file, backups_module._sync_directory
    monkeypatch.setattr(backups_module, "_sync_file", lambda path: (synced_files.append(path.name), real_file(path)))
    monkeypatch.setattr(
        backups_module, "_sync_directory",
        lambda path, **options: (synced_folders.append(path.name), real_folder(path, **options)),
    )
    store = StateBackupStore(database, config_path=config)

    backup = store.create(admin.actor)

    assert "config.yaml" in synced_files
    assert {"config", "secrets", store.backup_directory.name} <= set(synced_folders)
    assert any(name.startswith(".create-") for name in synced_folders)
    assert backup.config_included


def test_a_local_restore_copies_before_it_holds_the_database(state, monkeypatch):
    # #747 review r10 note 1: as for an external backup, the paced copy into
    # the stage and its check run before maintenance(); under it the staged
    # database is moved, not copied or checked again.
    database, admin = state
    store = StateBackupStore(database)
    backup = store.create(admin.actor)
    events = []
    real_tree = backups_module.copy_tree_paced
    real_copy = backups_module.copy_paced

    def tree(source, destination):
        events.append(("copy_tree_paced", database.maintenance_held()))
        real_tree(source, destination)

    def copy(source, destination, **options):
        events.append(("copy_paced", database.maintenance_held()))
        real_copy(source, destination, **options)

    real_validate = store._validate_source

    def validate(*args, **options):
        events.append(("validate", database.maintenance_held()))
        return real_validate(*args, **options)

    monkeypatch.setattr(backups_module, "copy_tree_paced", tree)
    monkeypatch.setattr(backups_module, "copy_paced", copy)
    monkeypatch.setattr(store, "_validate_source", validate)

    store.restore(admin.actor, backup.id, backup.id)

    assert ("copy_tree_paced", False) in events
    # Nothing copied or checked again while the database is held, apart
    # from the safety backup's own work.
    assert ("copy_paced", True) not in events
    assert ("validate", True) not in events
    assert not any(path.name.startswith(".local-restore-") for path in store.backup_directory.iterdir())
