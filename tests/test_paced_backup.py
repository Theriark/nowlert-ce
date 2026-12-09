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
    monkeypatch.setattr(backups_module, "flush_paced", lambda path: (flushed.append(path.name), real(path)))

    backup = StateBackupStore(database).create(admin.actor)

    assert flushed == ["nowlert.db"]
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
