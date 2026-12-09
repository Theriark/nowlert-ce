"""Writing large files without stalling the database (#747).

A file sync (fsync) on a filesystem waits while other unwritten data on that
filesystem is written out. Every SQLite commit syncs the database file while
it holds the exclusive lock, so a large file left unwritten in memory (a
state backup's 440 MB copy at 900,000 audit events) made every commit, and
every request waiting on it, take seconds once the kernel wrote it out at
once. These helpers write such files to disk in small chunks, each one
synced on its own, at a limited rate, so no backlog builds up for a commit
to wait on.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import errno
import os
import stat
import time

from pathlib import Path


# Each chunk is written to disk before the next, so a commit arriving
# meanwhile queues behind one small chunk at most. After each chunk a pause
# of at least PAUSE_FACTOR times its writing time (and the rate) leaves the
# disk to the database's own commits most of the time: on a slow disk the
# copy slows down instead of them (#747: 8 MiB chunks took 1.5 s each on a
# busy disk, and commits waited behind them).
CHUNK_BYTES = 1024 * 1024
MAX_BYTES_PER_SECOND = 32 * 1024 * 1024
PAUSE_FACTOR = 2.0

# sync_file_range(2): write one range of a file to disk and wait for it,
# without the filesystem journal commit an fsync forces. Linux only; other
# systems sync the file as a whole (fdatasync where Python has it, fsync on
# macOS and Windows: #747 review r10 L1).
_SYNC_FILE_RANGE_WAIT_BEFORE = 1
_SYNC_FILE_RANGE_WRITE = 2
_SYNC_FILE_RANGE_WAIT_AFTER = 4
_sync_file_range = None
try:
    _libc = ctypes.CDLL(ctypes.util.find_library("c") or "libc.so.6", use_errno=True)
    _sync_file_range = _libc.sync_file_range
    _sync_file_range.argtypes = (ctypes.c_int, ctypes.c_longlong, ctypes.c_longlong, ctypes.c_uint)
    _sync_file_range.restype = ctypes.c_int
except (OSError, AttributeError):
    _sync_file_range = None

sleep = time.sleep
monotonic = time.monotonic

# Internal reasons, never shown as such in the WebUI (the backup and restore
# endpoints answer with their own catalogued messages).
_NOT_A_REGULAR_FILE = "only regular files are copied"
_UNSUPPORTED_FILE = "backup copy contains an unsupported file"


def _flush_range(descriptor: int, offset: int, length: int) -> None:
    if _sync_file_range is not None:
        flags = _SYNC_FILE_RANGE_WAIT_BEFORE | _SYNC_FILE_RANGE_WRITE | _SYNC_FILE_RANGE_WAIT_AFTER
        if _sync_file_range(descriptor, offset, length, flags) == 0:
            return
    getattr(os, "fdatasync", os.fsync)(descriptor)


def _pace(started: float, written: int, chunk_seconds: float = 0.0) -> float:
    """Sleep so that written bytes since started stay under the rate, and
    at least PAUSE_FACTOR times the last chunk's writing time. Returns the
    pause slept."""

    due = started + written / MAX_BYTES_PER_SECOND
    remaining = max(due - monotonic(), chunk_seconds * PAUSE_FACTOR)
    if remaining > 0:
        sleep(remaining)
        return remaining
    return 0.0


def flush_paced(path: Path, *, paced: bool = True) -> None:
    """Write a file already in memory to disk chunk by chunk at the paced
    rate, then sync it (data and size) as a whole. With paced False (the
    caller holds the database for itself, so no commit can wait for it),
    only the final sync."""

    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        size = os.fstat(descriptor).st_size
        started = monotonic()
        for offset in (range(0, size, CHUNK_BYTES) if paced else ()):
            chunk_started = monotonic()
            _flush_range(descriptor, offset, CHUNK_BYTES)
            _pace(started, min(size, offset + CHUNK_BYTES), monotonic() - chunk_started)
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def copy_paced(source: Path, destination: Path, *, mode: int = 0o600, paced: bool = True) -> None:
    """Copy a regular file chunk by chunk, each chunk written to disk before
    the next, at the paced rate. The destination must not exist yet. With
    paced False, one sync at the end (see flush_paced)."""

    source_descriptor = os.open(source, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        if not stat.S_ISREG(os.fstat(source_descriptor).st_mode):
            raise ValueError(_NOT_A_REGULAR_FILE)
        target = os.open(
            destination,
            os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0),
            mode,
        )
        try:
            started = monotonic()
            written = 0
            while True:
                chunk = os.read(source_descriptor, CHUNK_BYTES)
                if not chunk:
                    break
                chunk_started = monotonic()
                view = memoryview(chunk)
                while view:
                    done = os.write(target, view)
                    view = view[done:]
                if paced:
                    _flush_range(target, written, len(chunk))
                written += len(chunk)
                if paced:
                    _pace(started, written, monotonic() - chunk_started)
            os.fsync(target)
        finally:
            os.close(target)
    finally:
        os.close(source_descriptor)
    try:
        os.chmod(destination, mode)
    except PermissionError:
        pass


def copy_tree_paced(source: Path, destination: Path) -> None:
    """Copy a backup folder (folders and regular files only) with
    copy_paced. A symbolic link anywhere in it is refused."""

    if source.is_symlink() or not source.is_dir():
        raise ValueError("backup copy contains a symbolic link")
    destination.mkdir(mode=0o700)
    try:
        os.chmod(destination, 0o700)
    except PermissionError:
        # A mounted NFS/SMB target may refuse chmod although it is writable.
        pass
    for item in sorted(source.iterdir()):
        target = destination / item.name
        if item.is_symlink():
            raise ValueError("backup copy contains a symbolic link")
        if item.is_dir():
            copy_tree_paced(item, target)
        elif item.is_file():
            copy_paced(item, target)
        else:
            raise ValueError(_UNSUPPORTED_FILE)
    sync_directory(destination)


def sync_directory(path: Path) -> None:
    """Make a folder's entries durable; a filesystem that cannot sync a
    folder (EINVAL and the like) is accepted."""

    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    except OSError:
        return
    try:
        os.fsync(descriptor)
    except OSError as error:
        if error.errno not in (errno.EINVAL, errno.ENOTSUP, errno.EBADF, errno.EACCES):
            raise
    finally:
        os.close(descriptor)
