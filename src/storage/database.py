"""Small, migration-aware SQLite boundary for Nowlert platform state."""

from __future__ import annotations

import os
import sqlite3
import stat
import threading
import time

from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from storage.migrations import LATEST_SCHEMA_VERSION, MIGRATIONS



# Internal (logged, never shown): maintenance() inside reading() while
# another thread holds a connection (it would deadlock).
MAINTENANCE_INSIDE_READING = (
    "database maintenance cannot wait inside a shared read request"
)


class DatabaseBusy(Exception):
    """maintenance(blocking=False) could not start at once."""


# How long a connection waits for another one's lock before "database is
# locked" (SQLite's busy handler, the retry for every read and write). Under
# heavy host I/O a commit's fsyncs can take longer than the earlier 5 s, and
# page loads failed with 500 (Test Engineer O-8). A request now waits up to
# 30 s, well inside a reverse proxy's usual 60 s, and only then answers 503.
DEFAULT_BUSY_TIMEOUT_SECONDS = 30.0


def is_database_busy(error: BaseException) -> bool:
    """A lock that outlasted the busy timeout: transient, not a bug."""

    if not isinstance(error, sqlite3.OperationalError):
        return False
    text = str(error).casefold()
    # Not "database table is locked" (SQLITE_LOCKED, a conflict inside one
    # connection): waiting does not clear it, so it stays a 500 (#738 review
    # note 1).
    return "database is locked" in text or "database is busy" in text


class Database:
    """Open short-lived SQLite connections with consistent safety settings."""

    def __init__(self, path: str | Path, timeout_seconds: float = DEFAULT_BUSY_TIMEOUT_SECONDS):
        self.path = Path(path).expanduser().absolute()
        self.timeout_seconds = max(0.1, float(timeout_seconds))
        self._gate = threading.Condition(threading.RLock())
        self._active_connections = 0
        self._connections_by_thread: dict[int, int] = {}
        self._maintenance_owner: int | None = None
        self._maintenance_depth = 0
        self._maintenance_waiters = 0
        # Write transactions in progress, by when each began (#747): a long
        # read such as the health integrity check gives way to a writer that
        # has waited too long, so no reader queues behind that writer past
        # the busy timeout.
        self._writers: dict[object, float] = {}
        self._writers_lock = threading.Lock()
        self._path_lock = threading.RLock()
        self._shared = threading.local()

    def migrate(self) -> int:
        """Apply every pending schema migration transactionally and idempotently."""

        self._prepare_path()
        with self.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                connection.execute(
                    """
                    CREATE TABLE IF NOT EXISTS schema_migrations (
                        version INTEGER PRIMARY KEY,
                        name TEXT NOT NULL,
                        applied_at INTEGER NOT NULL DEFAULT (unixepoch())
                    )
                    """
                )
                connection.commit()
            except Exception:
                connection.rollback()
                raise

            current = int(connection.execute("PRAGMA user_version").fetchone()[0])
            if current > LATEST_SCHEMA_VERSION:
                raise RuntimeError(
                    f"database schema {current} is newer than supported "
                    f"schema {LATEST_SCHEMA_VERSION}"
                )
            if 0 < current < LATEST_SCHEMA_VERSION:
                self._backup_before_migration(
                    connection,
                    current,
                    LATEST_SCHEMA_VERSION,
                )
            recorded = {
                int(row["version"]): str(row["name"])
                for row in connection.execute(
                    "SELECT version, name FROM schema_migrations"
                )
            }
            for version, name, statements in MIGRATIONS:
                if version <= current:
                    if recorded.get(version) != name:
                        raise RuntimeError(
                            f"database migration {version} does not match this build"
                        )
                    continue
                connection.execute("BEGIN IMMEDIATE")
                try:
                    for statement in statements:
                        connection.execute(statement)
                    connection.execute(
                        "INSERT INTO schema_migrations(version, name) VALUES (?, ?)",
                        (version, name),
                    )
                    connection.execute(f"PRAGMA user_version = {int(version)}")
                    connection.commit()
                except Exception:
                    connection.rollback()
                    raise
                current = version
        self._enforce_file_mode()
        return current

    @contextmanager
    def reading(self):
        """Share one connection for every connect() on this thread until exit.

        A read request otherwise opens a new connection (three PRAGMAs and
        file checks) per small query; the Filtering overview opened 280.
        transaction() still opens its own connection.
        """

        if getattr(self._shared, "connection", None) is not None:
            yield
            return
        with self._open() as connection:
            self._shared.connection = connection
            self._shared.cache = {}
            try:
                yield
            finally:
                self._shared.connection = None
                self._shared.cache = None

    def maintenance_held(self) -> bool:
        """Whether this thread holds maintenance() (no other connection is
        open meanwhile)."""

        return self._maintenance_owner == threading.get_ident()

    def maintenance_waiting(self) -> bool:
        """True while a maintenance() call waits for connections to close
        (or runs): long reads should give way."""

        with self._gate:
            return self._maintenance_waiters > 0 or self._maintenance_owner is not None

    def in_shared_read(self) -> bool:
        """True while this thread is inside reading() (holding its connection)."""

        return getattr(self._shared, "connection", None) is not None

    def read_cache(self):
        """Per-request dict while reading() is active on this thread, else None."""

        return getattr(self._shared, "cache", None)

    @contextmanager
    def connect(self):
        """Yield one normal connection without serializing peer connections."""

        shared = getattr(self._shared, "connection", None)
        if shared is not None and not shared.in_transaction:
            yield shared
            return
        with self._open() as connection:
            yield connection

    @contextmanager
    def _open(self):
        thread_id = self._enter_connection()
        connection = None
        try:
            with self._path_lock:
                self._prepare_path()
            connection = sqlite3.connect(
                self.path,
                timeout=self.timeout_seconds,
                isolation_level=None,
            )
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute(
                f"PRAGMA busy_timeout = {int(self.timeout_seconds * 1000)}"
            )
            connection.execute("PRAGMA secure_delete = ON")
            yield connection
        finally:
            if connection is not None:
                connection.close()
            with self._path_lock:
                self._enforce_file_mode()
            self._leave_connection(thread_id)

    @contextmanager
    def holding(self):
        """Hold the database like a connection, without opening one.

        For a short read of a state file next to the database (a secret's
        value file): maintenance() waits until it is released, and it waits
        while maintenance() runs, but other connections and holds are not
        blocked. Unlike maintenance(), it is safe inside reading().
        """

        thread_id = self._enter_connection()
        try:
            yield
        finally:
            self._leave_connection(thread_id)

    @contextmanager
    def maintenance(self, *, blocking: bool = True):
        """Block peer connections while state files are snapshotted or swapped.

        With blocking=False it starts only if it can start at once and raises
        DatabaseBusy otherwise (an optional job that must not wait).
        """

        # A shared read (reading()) keeps its connection for the whole
        # request: waiting here for every other connection to close could
        # deadlock against another request doing the same, so inside one it
        # starts only if it can start at once, and fails otherwise.
        reading = getattr(self._shared, "connection", None) is not None
        if not blocking and not reading:
            thread_id = self._enter_maintenance(wait=False, busy=DatabaseBusy)
        else:
            thread_id = self._enter_maintenance(wait=not reading)
        try:
            yield
        finally:
            self._leave_maintenance(thread_id)

    def _enter_connection(self) -> int:
        thread_id = threading.get_ident()
        with self._gate:
            while True:
                own_connections = self._connections_by_thread.get(thread_id, 0)
                maintenance_owner = self._maintenance_owner
                owner_allows = maintenance_owner in {None, thread_id}
                writer_allows = (
                    self._maintenance_waiters == 0
                    or own_connections > 0
                    or maintenance_owner == thread_id
                )
                if owner_allows and writer_allows:
                    break
                self._gate.wait()
            self._active_connections += 1
            self._connections_by_thread[thread_id] = (
                self._connections_by_thread.get(thread_id, 0) + 1
            )
        return thread_id

    def _leave_connection(self, thread_id: int) -> None:
        with self._gate:
            count = self._connections_by_thread.get(thread_id, 0)
            if count <= 1:
                self._connections_by_thread.pop(thread_id, None)
            else:
                self._connections_by_thread[thread_id] = count - 1
            self._active_connections = max(0, self._active_connections - 1)
            self._gate.notify_all()

    def _enter_maintenance(self, *, wait: bool = True, busy: type[Exception] | None = None) -> int:
        thread_id = threading.get_ident()
        with self._gate:
            if self._maintenance_owner == thread_id:
                self._maintenance_depth += 1
                return thread_id

            self._maintenance_waiters += 1
            try:
                while True:
                    own_connections = self._connections_by_thread.get(thread_id, 0)
                    if (
                        self._maintenance_owner is None
                        and self._active_connections <= own_connections
                    ):
                        break
                    if not wait:
                        if busy is not None:
                            raise busy()
                        raise RuntimeError(MAINTENANCE_INSIDE_READING)
                    self._gate.wait()
                self._maintenance_owner = thread_id
                self._maintenance_depth = 1
            finally:
                self._maintenance_waiters -= 1
            return thread_id

    def _leave_maintenance(self, thread_id: int) -> None:
        with self._gate:
            if self._maintenance_owner != thread_id:
                raise RuntimeError("database maintenance owner mismatch")
            self._maintenance_depth -= 1
            if self._maintenance_depth == 0:
                self._maintenance_owner = None
                self._gate.notify_all()

    @contextmanager
    def transaction(self):
        """Yield a write transaction that commits or rolls back as one unit."""

        token = object()
        with self._writers_lock:
            self._writers[token] = time.monotonic()
        try:
            with self._open() as connection:
                connection.execute("BEGIN IMMEDIATE")
                try:
                    yield connection
                    connection.commit()
                except Exception:
                    connection.rollback()
                    raise
        finally:
            with self._writers_lock:
                self._writers.pop(token, None)

    def yield_to_writers(self, limit_seconds: float = 2.0) -> None:
        """Between the transactions of a long job (housekeeping deletes in
        batches), let any writer that is waiting go first. SQLite's busy
        wait is not fair: a loop that begins its next transaction at once
        can keep another writer waiting past the busy timeout ("database is
        locked" at 30 s, #747 Test Engineer r4 H-1). Waits at most
        limit_seconds."""

        deadline = time.monotonic() + limit_seconds
        while self.writer_waiting_seconds() > 0 and time.monotonic() < deadline:
            time.sleep(0.01)

    def writer_waiting_seconds(self) -> float:
        """How long the oldest write transaction in progress has run (0 when
        none): a writer stuck behind a long read shows here."""

        with self._writers_lock:
            oldest = min(self._writers.values(), default=None)
        return 0.0 if oldest is None else time.monotonic() - oldest

    @property
    def schema_version(self) -> int:
        if not self.path.is_file():
            return 0
        with self.connect() as connection:
            return int(connection.execute("PRAGMA user_version").fetchone()[0])

    def _prepare_path(self) -> None:
        parent = self.path.parent
        if parent.is_symlink():
            raise ValueError("database directory must not be a symbolic link")
        parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(parent, 0o700)
        if self.path.is_symlink():
            raise ValueError("database file must not be a symbolic link")
        if not self.path.exists():
            descriptor = os.open(
                self.path,
                os.O_CREAT | os.O_EXCL | os.O_WRONLY,
                0o600,
            )
            os.close(descriptor)
        details = self.path.stat()
        if not stat.S_ISREG(details.st_mode):
            raise ValueError("database path must be a regular file")
        self._enforce_file_mode()

    def _enforce_file_mode(self) -> None:
        if self.path.exists() and not self.path.is_symlink():
            os.chmod(self.path, 0o600)

    def _backup_before_migration(self, connection, current: int, target: int) -> Path:
        directory = self.path.parent / "schema-backups"
        directory.mkdir(mode=0o700, exist_ok=True)
        os.chmod(directory, 0o700)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        destination = directory / (
            f"nowlert-schema-{current}-before-{target}-{stamp}.db"
        )
        position = 1
        while destination.exists():
            destination = directory / (
                f"nowlert-schema-{current}-before-{target}-{stamp}-{position}.db"
            )
            position += 1
        backup = sqlite3.connect(destination, timeout=self.timeout_seconds)
        try:
            connection.backup(backup)
        finally:
            backup.close()
        os.chmod(destination, 0o600)
        backups = sorted(directory.glob("nowlert-schema-*.db"), reverse=True)
        for obsolete in backups[3:]:
            obsolete.unlink()
        return destination
