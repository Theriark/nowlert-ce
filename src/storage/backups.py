"""Server-side, integrity-checked recovery backups for complete Nowlert state."""

from __future__ import annotations

import errno
import hashlib
import hmac
import json
import logging
import os
import re
import shutil
import sqlite3
import stat
import threading
import time
import uuid

from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from storage.audit_events import AuditEventStore
from storage.database import DEFAULT_BUSY_TIMEOUT_SECONDS, Database, DatabaseBusy
from storage.health import forget_integrity_result
from storage.paced_io import copy_paced, copy_tree_paced, flush_paced
from storage.migrations import LATEST_SCHEMA_VERSION
from storage.ownership import Actor
from version import VERSION

# The application's logger (logger.py), without importing its configuration.
log = logging.getLogger("nowlert")

# Shown when a backup folder could not be read, restored or removed
# (catalogued in src/webui/i18n): never the container path or the operating
# system's text.
class RestoreInterrupted(ValueError):
    """A restore failed after the live state was touched; it was put back."""


class RestoreRollbackFailed(ValueError):
    """A restore failed and the previous state could not be fully put back."""


BACKUP_RESTORE_FAILED = (
    "The backup could not be read or restored. Check the permissions of the "
    "backup folder."
)
# Shown when a backup's files fail the integrity check before a restore
# (Test Engineer P-7): nothing was changed.
BACKUP_DAMAGED = "This snapshot is damaged and cannot be restored."
# Acknowledging stopped partway (500); the warning stays, a retry finishes.
ACKNOWLEDGE_INCOMPLETE = "Not every interrupted restore could be acknowledged. Try again."


class AcknowledgeIncomplete(RuntimeError):
    """Some kept-aside journals could not be archived (#736 review r2)."""


# Acknowledging when there is no uncertain restore to acknowledge (404).
UNCERTAIN_RESTORE_NOT_FOUND = "There is no interrupted restore to acknowledge."
BACKUP_DELETE_FAILED = (
    "The backup could not be deleted completely. Delete it again; if that "
    "fails too, check the permissions of the backup folder."
)


# Server log only (inside the critical rollback log line), never shown.
_NOT_PUT_BACK = "the previous %s was not put back"
_JOURNAL_INVALID = "restore journal %s is invalid"

# Leftovers of a restore that was cut short or could not clear away the
# previous state. They can hold the previous secret files and configuration,
# so they are swept at startup and before each restore (Test Engineer O-5).
_STATE_LEFTOVER = re.compile(
    r"^\.(?:restore-[0-9a-f]{32}|restore-journal-[0-9a-f]{32}\.tmp|restore-journal\.done"
    r"|rollback-[0-9a-f]{32}\.db(?:-journal|-wal|-shm)?|rollback-secrets-[0-9a-f]{32})$"
)
_ROLLBACK_DATABASE = re.compile(r"^\.rollback-[0-9a-f]{32}\.db$")
# SQLite's files beside a database: part of it. A hot -journal left by a
# crash is rolled into whatever database has the name on its next open, so
# they always move with their own database (Test Engineer P-9).
_DATABASE_SIDE_FILES = ("-journal", "-wal", "-shm")
_ROLLBACK_SECRETS = re.compile(r"^\.rollback-secrets-[0-9a-f]{32}$")
_ROLLBACK_CONFIG = re.compile(r"^\.rollback-config-[0-9a-f]{32}\.yaml$")
# Written beside the live database before a restore moves the first live
# file, removed when the swap has finished or was rolled back. Found at
# startup, it means the process stopped mid-swap (PR #734 review L1).
_RESTORE_JOURNAL = ".restore-journal.json"
# A backup run's period key, as the scheduler writes it (daily:2026-12-08,
# weekly:2026-W49, monthly:2026-12, manual:<hex>).
_RUN_PERIOD = re.compile(r"(?:daily|weekly|monthly|manual):[A-Za-z0-9-]{1,40}")
# The commit point of a restore: the journal renamed (atomic). A committed
# journal is never undone, even if removing it fails (PR #734 re-review 5 L2).
_RESTORE_JOURNAL_DONE = ".restore-journal.done"
# A journal recovery could not vouch for (its end was not recorded): kept
# aside as evidence, never replayed (PR #735 review F1).
_RESTORE_JOURNAL_UNCERTAIN = ".restore-journal-uncertain.json"
# Each uncertain recovery keeps its own journal, so a second one before an
# acknowledgement never overwrites the first (#736 review note 2). The fixed
# name above is still read (kept by #735 before this change).
_UNCERTAIN_JOURNAL = re.compile(
    r"^\.restore-journal-uncertain(?:-[0-9]+-[0-9a-f]{8})?\.json$"
)
# Database path -> what the startup recovery did; shown by Health.
_RESTORE_RECOVERY: dict[str, dict] = {}
_CONFIG_LEFTOVER = re.compile(r"^\.(?:rollback-config|restore-config)-[0-9a-f]{32}\.yaml$")
# An external restore stages its copy before it takes maintenance(), and a
# backup checks its copy after releasing it (#747), so these are swept only
# at startup, when no request runs: an external restore's staging copy and
# an unfinished backup's folder (#747 review r4 note 1).
_STAGE_LEFTOVER = re.compile(r"^\.(?:external-restore|local-restore|create)-[0-9a-f]{32}$")
# Database path -> how many leftovers the last sweep could not remove; shown
# by Health.
_UNSWEPT_LEFTOVERS: dict[str, int] = {}


def unswept_restore_leftovers(database_path) -> int:
    """How many restore leftovers the last sweep could not remove."""

    return _UNSWEPT_LEFTOVERS.get(str(database_path), 0)


def restore_recovery(database_path) -> dict | None:
    """What the startup recovery of an interrupted restore did, if anything:
    {"outcome": "recovered" | "uncertain" | "failed", "safety_id": str | None}.
    An uncertain recovery stays reported for as long as its journal is kept
    aside (.restore-journal-uncertain.json), also after a restart, until an
    administrator acknowledges it (item 413)."""

    recovery = _RESTORE_RECOVERY.get(str(database_path))
    if recovery is not None:
        if recovery.get("outcome") == "uncertain":
            # How many journals are kept aside, this start's included.
            evidence = _uncertain_journal(Path(database_path))
            if evidence is not None:
                return {**recovery, "count": evidence["count"]}
        return recovery
    evidence = _uncertain_journal(Path(database_path))
    if evidence is None:
        return None
    return {"outcome": "uncertain", "safety_id": evidence.get("safety_id"), "count": evidence["count"]}


def _uncertain_journals(database_path: Path) -> list[Path]:
    """The kept-aside journals of uncertain recoveries, oldest first."""

    try:
        candidates = [
            path for path in database_path.parent.iterdir()
            if _UNCERTAIN_JOURNAL.fullmatch(path.name) and path.is_file() and not path.is_symlink()
        ]
    except OSError:
        return []
    found = []
    for path in candidates:
        # A concurrent acknowledgement may archive a journal between the
        # listing and here: skip it rather than fail a Health read
        # (#736 review r2 note 2).
        try:
            found.append((path.stat().st_mtime, path.name, path))
        except FileNotFoundError:
            continue
    return [path for _mtime, _name, path in sorted(found)]


def _uncertain_journal(database_path: Path) -> dict | None:
    """What the kept-aside journals of uncertain recoveries say:
    {"safety_id": the newest one's safety snapshot, "count": how many}, or
    None when there are none."""

    journals = _uncertain_journals(database_path)
    if not journals:
        return None
    safety_id = None
    try:
        journal = json.loads(journals[-1].read_text(encoding="utf-8"))
        value = journal.get("safety_id") if isinstance(journal, dict) else None
        if isinstance(value, str) and _BACKUP_ID.fullmatch(value):
            safety_id = value
    except (OSError, ValueError):
        pass
    return {"safety_id": safety_id, "count": len(journals)}


def _live_database_missing(database_path: Path) -> bool:
    # An empty file is what a start creates before SQLite writes anything.
    try:
        return database_path.stat().st_size == 0
    except FileNotFoundError:
        return True


def _sync_directory(path: Path, *, strict: bool = False) -> None:
    """Make renames in a folder durable (PR #734 re-review 5 L1): without
    this, after a power loss a live file's move can reach the disk while
    the journal's rename does not. strict raises when it fails; file
    systems that cannot sync a folder (EINVAL) are accepted either way."""

    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    except OSError as error:
        if error.errno in (errno.EINVAL, errno.ENOTSUP, errno.EBADF):
            return
        if strict:
            raise
        log.warning("Folder %s could not be synced to disk: %s", path.name, error)


def _sync_file(path: Path) -> None:
    """Write a file's contents to disk before it is moved into the live
    state: a rename made durable is no use if the file it names is not."""

    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _side_file(database: Path, suffix: str) -> Path:
    return database.with_name(database.name + suffix)


def _move_side_files(source: Path, target: Path) -> None:
    """Move a database's SQLite side files to the name of target."""

    for suffix in _DATABASE_SIDE_FILES:
        if _side_file(source, suffix).exists():
            os.replace(_side_file(source, suffix), _side_file(target, suffix))


def _remove_side_files(database: Path) -> None:
    for suffix in _DATABASE_SIDE_FILES:
        _side_file(database, suffix).unlink(missing_ok=True)


def _has_side_files(database: Path) -> bool:
    return any(_side_file(database, suffix).exists() for suffix in _DATABASE_SIDE_FILES)


def _newest(state: Path, pattern, *, directory: bool) -> str | None:
    try:
        candidates = sorted(
            (
                path for path in state.iterdir()
                if pattern.fullmatch(path.name) and not path.is_symlink()
                and (path.is_dir() if directory else path.is_file())
            ),
            key=lambda path: path.stat().st_mtime,
        )
    except OSError:
        return None
    return candidates[-1].name if candidates else None


def recover_interrupted_restore(
    database_path: str | Path,
    *,
    secret_directory: str | Path | None = None,
    config_path: str | Path | None = None,
) -> str | None:
    """Put the previous state back after a restore stopped mid-swap.

    Call at startup BEFORE the database is opened or created: a crash after
    the live database was moved aside leaves no nowlert.db, and creating a
    fresh one would start first-run setup while the real state sits in
    .rollback-* (PR #734 review L1). config_path is the configured
    config.yaml; a journal naming another file is refused. Returns
    "recovered", "failed" or None when there was nothing to do.
    """

    database_path = Path(database_path).expanduser().absolute()
    state = database_path.parent
    secrets = Path(secret_directory or state / "secrets").absolute()
    journal_path = state / _RESTORE_JOURNAL
    done_path = state / _RESTORE_JOURNAL_DONE
    if done_path.exists():
        # A committed restore: only its clean-up was left. Never undone.
        try:
            done_path.unlink()
        except OSError as error:
            log.warning("The finished restore journal could not be removed: %s", error)

    def failed(backup_id, safety_id, reason):
        log.critical(
            "A restore of backup %s was interrupted and the previous state could not be "
            "put back (%s). Restore the latest safety snapshot%s.",
            backup_id, reason, f" {safety_id}" if safety_id else "",
        )
        _RESTORE_RECOVERY[str(database_path)] = {"outcome": "failed", "safety_id": safety_id}
        return "failed"

    journal = None
    unreadable = False
    if journal_path.exists() or journal_path.is_symlink():
        try:
            if journal_path.is_symlink() or not journal_path.is_file():
                raise ValueError(_JOURNAL_INVALID % "file")
            journal = json.loads(journal_path.read_text(encoding="utf-8"))
            if not isinstance(journal, dict):
                raise ValueError(_JOURNAL_INVALID % "content")
        except (OSError, ValueError) as error:
            log.critical("The restore journal could not be read: %s", error)
            journal = None
            unreadable = True
    if journal is not None and journal.get("rolled_back") is True:
        # The running process already put the previous state back and only
        # could not close the journal: nothing to do, nothing to report
        # (Test Engineer P-10).
        try:
            journal_path.unlink()
            _sync_directory(state)
        except OSError as error:
            log.warning("The rolled-back restore journal could not be removed: %s", error)
        return None
    if journal is None:
        # No journal (an older version) or one that cannot be read: what is
        # on disk decides (PR #734 re-review 5 note 1).
        rollback_database = _newest(state, _ROLLBACK_DATABASE, directory=False)
        rollback_secrets = _newest(state, _ROLLBACK_SECRETS, directory=True)
        if not _live_database_missing(database_path):
            if not unreadable:
                return None
            if rollback_database or rollback_secrets:
                # A live database and a previous state beside it, and no way
                # to tell which is whole: keep both (the sweep keeps
                # .rollback-* while the journal exists).
                return failed("unknown", None, "the restore journal could not be read")
            # Nothing was moved aside: the live state is the previous one.
            try:
                journal_path.unlink()
            except OSError as error:
                log.error("The restore journal could not be removed: %s", error)
            return None
        if rollback_database is None:
            if unreadable:
                return failed("unknown", None, _NOT_PUT_BACK % "database")
            return None
        # The database is moved first and the secrets next: put back the
        # newest of each (a power loss may have kept one move and not the
        # other's journal entry, PR #734 re-review 5 L1).
        journal = {
            "rollback_database": rollback_database,
            "rollback_secrets": rollback_secrets,
            # Not written by a restore: side files beside the live name are
            # the previous database's own unless the restore moved its own
            # aside (P-9).
            "fallback": True,
        }
    safety_id = journal.get("safety_id")
    safety_id = safety_id if isinstance(safety_id, str) and _BACKUP_ID.fullmatch(safety_id) else None
    backup_id = journal.get("backup_id")
    backup_id = backup_id if isinstance(backup_id, str) and _BACKUP_ID.fullmatch(backup_id) else "unknown"
    # The backup's files went in, yet the previous database is no longer
    # aside, and no earlier recovery run marked the journal: the running
    # process had already put it back and could not mark the journal rolled
    # back. Then this run cannot vouch for the state: say it may have
    # changed (Test Engineer O-7).
    rollback_name = journal.get("rollback_database")
    config = journal.get("config") if isinstance(journal.get("config"), dict) else {}
    uncertain = (
        not journal.get("fallback")
        and isinstance(rollback_name, str)
        and _ROLLBACK_DATABASE.fullmatch(rollback_name) is not None
        and not (state / rollback_name).exists()
        and (journal.get("secrets_installed") is True or config.get("installed") is True)
        and journal.get("recovering") is not True
    )
    if uncertain:
        # Hands off (PR #735 review F1): the running process already put the
        # previous state back, so secrets or a config.yaml there now may have
        # been created since. Remove and move nothing; keep the journal aside
        # as evidence, so later starts neither repeat this nor keep the
        # leftovers swept around it.
        try:
            os.replace(
                journal_path,
                state / f".restore-journal-uncertain-{int(time.time())}-{uuid.uuid4().hex[:8]}.json",
            )
            _sync_directory(state)
        except OSError as error:
            log.error("The restore journal could not be set aside: %s", error)
        log.critical(
            "A restore of backup %s was interrupted and its end was not recorded; the "
            "state may have changed since, and nothing was changed now. Check it, or "
            "restore the latest safety snapshot %s.",
            backup_id, safety_id or "",
        )
        _RESTORE_RECOVERY[str(database_path)] = {"outcome": "uncertain", "safety_id": safety_id}
        return "uncertain"
    if not journal.get("fallback") and journal.get("recovering") is not True:
        # So that a rerun after this run is cut short knows it was this
        # recovery, not the running process, that moved things back.
        try:
            StateBackupStore._write_journal(journal_path, {**journal, "recovering": True})
        except OSError as error:
            log.warning("The restore journal could not be marked as recovering: %s", error)
    try:
        _put_previous_state_back(state, database_path, secrets, journal, config_path)
    except Exception as error:
        return failed(backup_id, safety_id, error)
    try:
        journal_path.unlink(missing_ok=True)
        _sync_directory(state)
    except OSError as error:
        # The previous state is back; a rerun at the next start does nothing more.
        log.error("The restore journal could not be removed: %s", error)
    log.critical(
        "A restore of backup %s was interrupted; the previous state was put back "
        "(safety snapshot %s).",
        backup_id, safety_id or "unknown",
    )
    _RESTORE_RECOVERY[str(database_path)] = {"outcome": "recovered", "safety_id": safety_id}
    return "recovered"


def _put_previous_state_back(
    state: Path,
    database_path: Path,
    secrets: Path,
    journal: dict,
    configured_config: str | Path | None,
) -> None:
    def named(key, pattern):
        value = journal.get(key)
        if value is None:
            return None
        if not isinstance(value, str) or not pattern.fullmatch(value):
            raise ValueError(_JOURNAL_INVALID % key)
        return value

    # Check the whole journal before anything moves.
    rollback_database = named("rollback_database", _ROLLBACK_DATABASE)
    rollback_secrets = named("rollback_secrets", _ROLLBACK_SECRETS)
    config = journal.get("config")
    config_path = None
    rollback_config = None
    if config is not None:
        if not isinstance(config, dict) or configured_config is None:
            raise ValueError(_JOURNAL_INVALID % "config")
        config_path = Path(configured_config).absolute()
        # Only the configured config.yaml, never a path the journal names
        # (PR #734 re-review 5 note 2).
        if Path(str(config.get("path") or "")).absolute() != config_path or config_path.is_symlink():
            raise ValueError(_JOURNAL_INVALID % "config")
        rollback_config = config.get("rollback")
        if rollback_config is not None and not (
            isinstance(rollback_config, str) and _ROLLBACK_CONFIG.fullmatch(rollback_config)
        ):
            raise ValueError(_JOURNAL_INVALID % "config")

    # Removing the backup's secrets or config.yaml is safe only while this
    # restore's state is still in place: the previous database is still
    # aside, or this recovery marked the journal before it moved it back
    # (PR #735 review F1). Otherwise they may have been created since.
    may_remove = journal.get("recovering") is True or (
        rollback_database is not None and (state / rollback_database).exists()
    )
    if rollback_database is not None:
        previous = state / rollback_database
        if previous.exists():
            # A restore moves the side files aside before the database, so
            # any beside the live name now belong to the discarded database:
            # a hot -journal there would be rolled into the previous one on
            # its next open (Test Engineer P-9). Without a journal (an older
            # version moved only the .db) they are the previous database's
            # own and stay, unless its own were moved aside too.
            if not journal.get("fallback") or _has_side_files(previous):
                _remove_side_files(database_path)
            os.replace(previous, database_path)
        # The previous database's own side files, also on a rerun.
        _move_side_files(previous, database_path)
    if rollback_secrets is not None and (state / rollback_secrets).exists():
        if secrets.exists():
            shutil.rmtree(secrets)
        os.replace(state / rollback_secrets, secrets)
    elif (
        may_remove
        and journal.get("secrets_existed") is False
        and journal.get("secrets_installed") is True
        and secrets.exists()
    ):
        # There were no secrets before and the journal records that the
        # backup's were installed: only then are they removed, so a replay
        # can never delete secrets created later (re-review 6 F1). Not tied
        # to the database move, so a rerun finishes it (note 3).
        shutil.rmtree(secrets)
    if config_path is not None:
        if rollback_config is not None and (config_path.parent / rollback_config).exists():
            StateBackupStore._install_config(config_path.parent / rollback_config, config_path)
            (config_path.parent / rollback_config).unlink()
        elif may_remove and config.get("existed") is False and config.get("installed") is True:
            # Only on evidence that the backup's config.yaml was installed.
            config_path.unlink(missing_ok=True)
        _sync_directory(config_path.parent)
    _sync_directory(state)
    if secrets.parent != state:
        _sync_directory(secrets.parent)
    if _live_database_missing(database_path):
        raise RuntimeError(_NOT_PUT_BACK % "database")


BACKUP_SCHEMA = "nowlert.state-backup.v2"
_LEGACY_BACKUP_SCHEMA = "nowlert.state-backup.v1"
_BACKUP_ID = re.compile(r"^state-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$")
_SECRET_FILE = re.compile(r"^[0-9a-f]{32}\.v[1-9][0-9]*$")
_MAXIMUM_SECRET_FILES = 5000
_MAXIMUM_SECRET_BYTES = 64 * 1024
_MAXIMUM_CONFIG_BYTES = 2 * 1024 * 1024
_VERIFICATION_RECORD = ".verified.json"
_VERIFICATION_SCHEMA = "nowlert.state-backup-verification.v1"
_MAXIMUM_VERIFICATION_RECORD_BYTES = 4 * 1024 * 1024


@dataclass(frozen=True)
class StateBackup:
    id: str
    created_at: int
    schema_version: int
    secret_files: int
    size_bytes: int
    config_included: bool = False
    application_version: str = ""
    # The backup run (backup_schedule_runs.period_key) that made it (#747
    # Code Reviewer r7 note 1): "" when no run did (a snapshot from the
    # Backups page), None for a backup from before manifests recorded it.
    run_period: str | None = None
    # "safety" for the snapshot a restore takes of the state it replaces
    # (Gate 2 final walk L-1); "" otherwise and for older backups.
    purpose: str = ""

    def public(self) -> dict:
        return {
            "id": self.id,
            "created_at": self.created_at,
            "schema_version": self.schema_version,
            "secret_files": self.secret_files,
            "size_bytes": self.size_bytes,
            "config_included": self.config_included,
            "application_version": self.application_version,
        }


class StateBackupStore:
    """Create and restore private snapshots without returning secret bytes."""

    def __init__(
        self,
        database: Database,
        *,
        secret_directory: str | Path | None = None,
        backup_directory: str | Path | None = None,
        config_path: str | Path | None = None,
        audit: AuditEventStore | None = None,
        clock=time.time,
        retention: int = 20,
    ):
        self.database = database
        self.secret_directory = Path(
            secret_directory or database.path.parent / "secrets"
        ).absolute()
        self.backup_directory = Path(
            backup_directory or database.path.parent / "backups"
        ).absolute()
        self.config_path = Path(config_path).absolute() if config_path else None
        self.audit = audit
        self.clock = clock
        self.retention = max(1, min(100, int(retention)))
        # Lock order: database.maintenance() first, then _lock. A read
        # request (GET /backups) holds its connection and then takes _lock;
        # taking _lock first and then waiting in maintenance() for that
        # connection would hang every request (PR #732 review F3).
        self._lock = threading.RLock()
        self._verified: dict[str, tuple[tuple, StateBackup]] = {}
        self._recorded: dict[str, tuple] | None = None
        self._prepare_directory(self.backup_directory)

    def list(self, actor: Actor) -> list[StateBackup]:
        return self.list_with_incomplete(actor)[0]

    def list_with_incomplete(self, actor: Actor) -> tuple[list[StateBackup], list[dict]]:
        """The verified backups, and the incomplete ones: backup folders
        (real directories with a backup ID, never a symlink) that no longer
        validate, for example half removed by a failed delete or damaged.
        Incomplete ones can only be deleted (Test Engineer P-5)."""

        self._require_admin(actor)
        backups = []
        incomplete = []
        with self._lock:
            verified = {}
            recorded = None
            for path in sorted(self.backup_directory.iterdir(), reverse=True):
                if path.is_dir() and _BACKUP_ID.fullmatch(path.name):
                    try:
                        signature = self._file_signature(path)
                        cached = self._verified.get(path.name)
                        if cached and cached[0] == signature:
                            backup = cached[1]
                        else:
                            if recorded is None:
                                recorded = self._read_verification_record()
                            # A full check recorded by an earlier process still
                            # holds while no file changed; the manifest is re-read.
                            backup = self._validate(
                                path,
                                verify_contents=recorded.get(path.name) != signature,
                            )
                        verified[path.name] = (signature, backup)
                        backups.append(backup)
                    except (OSError, sqlite3.OperationalError) as error:
                        # A read error (for example a passing NFS or SMB
                        # hiccup, or a database file SQLite cannot open right
                        # now) says nothing about the backup itself: never
                        # offer only Delete for a backup that may be healthy.
                        # Leave it out of this load and log it (Code Reviewer
                        # notes on #734).
                        log.warning("Backup %s could not be read for the list: %s", path.name, error)
                        continue
                    except (RuntimeError, TypeError, ValueError, sqlite3.DatabaseError):
                        # sqlite3.DatabaseError here is a damaged database
                        # file ("file is not a database").
                        # A real validation failure: half deleted or damaged.
                        if not path.is_symlink():
                            partial = self._partial_backup(path)
                            incomplete.append({"id": partial.id, "created_at": partial.created_at})
                        continue
            self._verified = verified
            if recorded is not None:
                self._recorded = recorded
            self._write_verification_record(
                {name: signature for name, (signature, _backup) in verified.items()}
            )
        return backups, incomplete

    @staticmethod
    def _file_signature(directory: Path) -> tuple:
        # Snapshots never change after creation, so a full hash and integrity
        # check is repeated only when a file's size, modification time or
        # inode change time does. The change time cannot be set back by hand.
        return tuple(sorted(
            (
                str(path.relative_to(directory)),
                stat.st_size,
                stat.st_mtime_ns,
                stat.st_ctime_ns,
            )
            for path in directory.rglob("*")
            if path.is_file()
            for stat in (path.stat(),)
        ))

    def _read_verification_record(self) -> dict[str, tuple]:
        """Return signatures of snapshots fully verified by any earlier process.

        A missing, unreadable or malformed record trusts nothing; a malformed
        entry is dropped on its own.
        """

        path = self.backup_directory / _VERIFICATION_RECORD
        try:
            descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        except OSError:
            return {}
        try:
            with os.fdopen(descriptor, "rb") as stream:
                if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                    return {}
                payload = stream.read(_MAXIMUM_VERIFICATION_RECORD_BYTES + 1)
            if len(payload) > _MAXIMUM_VERIFICATION_RECORD_BYTES:
                return {}
            record = json.loads(payload.decode("utf-8"))
        except (OSError, UnicodeDecodeError, ValueError):
            return {}
        if (
            not isinstance(record, dict)
            or record.get("schema") != _VERIFICATION_SCHEMA
            or not isinstance(record.get("snapshots"), dict)
        ):
            return {}
        signatures = {}
        for backup_id, files in record["snapshots"].items():
            if not _BACKUP_ID.fullmatch(backup_id) or not isinstance(files, list):
                continue
            entries = []
            for entry in files:
                if (
                    not isinstance(entry, list)
                    or len(entry) != 4
                    or not isinstance(entry[0], str)
                    or not all(
                        type(value) is int and value >= 0 for value in entry[1:]
                    )
                ):
                    break
                entries.append(tuple(entry))
            else:
                signatures[backup_id] = tuple(entries)
        return signatures

    def _write_verification_record(self, signatures: dict[str, tuple]) -> None:
        if signatures == self._recorded:
            return
        path = self.backup_directory / _VERIFICATION_RECORD
        temporary = self.backup_directory / f".verified-{uuid.uuid4().hex}.tmp"
        record = {
            "schema": _VERIFICATION_SCHEMA,
            "snapshots": {
                backup_id: [list(entry) for entry in signature]
                for backup_id, signature in sorted(signatures.items())
            },
        }
        try:
            self._write_manifest(temporary, record)
            os.replace(temporary, path)
        except OSError:
            # The record only saves work; without it the next process
            # verifies every snapshot in full again.
            temporary.unlink(missing_ok=True)
            return
        self._recorded = dict(signatures)

    def _record_verified(self, directory: Path, backup: StateBackup) -> None:
        try:
            signature = self._file_signature(directory)
        except OSError:
            return
        self._verified[directory.name] = (signature, backup)
        signatures = {
            backup_id: recorded
            for backup_id, recorded in self._read_verification_record().items()
            if (self.backup_directory / backup_id).is_dir()
        }
        signatures[directory.name] = signature
        self._write_verification_record(signatures)

    def _validate_local(self, directory: Path) -> StateBackup:
        """Verify a local snapshot in full and stop trusting it when that fails."""

        try:
            return self._validate(directory)
        except Exception:
            if directory.parent == self.backup_directory:
                with self._lock:
                    self._verified.pop(directory.name, None)
                    signatures = self._read_verification_record()
                    if signatures.pop(directory.name, None) is not None:
                        self._recorded = None
                        self._write_verification_record(signatures)
            raise

    def create(
        self,
        actor: Actor,
        *,
        protected: set[str] | None = None,
        run_period: str | None = None,
        purpose: str | None = None,
    ) -> StateBackup:
        self._require_admin(actor)
        # #747: maintenance() blocks every other connection, so it is held
        # only while the database, the secrets and the configuration are
        # copied together. Checking the copy (an integrity check of the whole
        # database copy, about 40 s at 900,000 audit events) and publishing it
        # happen after it is released: they read only the copy.
        with self.database.maintenance(), self._lock:
            # One clock reading names the backup and dates its manifest, both
            # at the moment the state is copied (#747 review r4 L2).
            created_at = int(self.clock())
            stamp = datetime.fromtimestamp(
                created_at,
                timezone.utc,
            ).strftime("%Y%m%dT%H%M%SZ")
            backup_id = f"state-{stamp}-{uuid.uuid4().hex[:8]}"
            final = self.backup_directory / backup_id
            temporary = self.backup_directory / f".create-{uuid.uuid4().hex}"
            temporary.mkdir(mode=0o700)
            os.chmod(temporary, 0o700)
            try:
                database_target = temporary / "nowlert.db"
                self._snapshot_database(database_target, validate=False)
                secret_target = temporary / "secrets"
                secret_target.mkdir(mode=0o700)
                files: dict[str, str] = {}
                secret_count = 0
                if self.secret_directory.exists():
                    if self.secret_directory.is_symlink():
                        raise ValueError("secret directory must not be a symbolic link")
                    directory_mode = self.secret_directory.stat().st_mode
                    if not stat.S_ISDIR(directory_mode) or directory_mode & 0o077:
                        raise PermissionError("secret directory must be mode 0700")
                    for source in sorted(self.secret_directory.iterdir()):
                        if source.name == ".mobile-connect.lock":
                            details = source.lstat()
                            if (stat.S_ISREG(details.st_mode) and details.st_size == 0
                                    and stat.S_IMODE(details.st_mode) == 0o600
                                    and details.st_nlink == 1):
                                # Mobile workers coordinate on this inode; it is not a secret.
                                continue
                        if (
                            source.is_symlink()
                            or not source.is_file()
                            or not _SECRET_FILE.fullmatch(source.name)
                        ):
                            raise ValueError("secret directory contains an invalid file")
                        secret_count += 1
                        if secret_count > _MAXIMUM_SECRET_FILES:
                            raise ValueError("secret file count exceeds backup limit")
                        destination = secret_target / source.name
                        self._copy_secret(source, destination)
                        files[f"secrets/{source.name}"] = self._digest(destination)

                config_included = False
                if self.config_path is not None and self.config_path.exists():
                    config_target_dir = temporary / "config"
                    config_target_dir.mkdir(mode=0o700)
                    config_target = config_target_dir / "config.yaml"
                    self._copy_config(self.config_path, config_target)
                    files["config/config.yaml"] = self._digest(config_target)
                    config_included = True
            except Exception:
                shutil.rmtree(temporary, ignore_errors=True)
                self._audit(actor, "state.backup.create", "failed")
                raise
        try:
            # The copy is written to disk in small paced chunks before it is
            # checked: left in memory, its hundreds of MB are written out at
            # once later, and every commit waits for that meanwhile (#747
            # operator decision, after VM-09 r8).
            # Inside a restore (its safety backup) the database is held
            # already: no commit can wait for this copy, so no pacing.
            flush_paced(database_target, paced=not self.database.maintenance_held())
            # The whole backup durable before it is published (#747 review
            # r10 note 2): secrets are synced as they are copied, the
            # configuration and the folders here.
            if config_included:
                _sync_file(temporary / "config" / "config.yaml")
                _sync_directory(temporary / "config")
            _sync_directory(temporary / "secrets")
            copied_schema = self._validate_database(database_target, require_latest=True)
            files = {"nowlert.db": self._digest(database_target), **files}
            manifest = {
                "schema": BACKUP_SCHEMA,
                "id": backup_id,
                "created_at": created_at,
                "application_version": VERSION,
                "database_schema": copied_schema,
                "secret_files": secret_count,
                "config_included": config_included,
                "files": files,
            }
            # Always recorded, empty when no run made it: a restore of this
            # backup closes exactly this run, or none (review r8 L2).
            manifest["run_period"] = (
                str(run_period) if run_period and _RUN_PERIOD.fullmatch(str(run_period)) else ""
            )
            # The safety snapshot a restore takes first says so, so the list
            # can tell it from the snapshot it protects (Gate 2 final L-1).
            if purpose == "safety":
                manifest["purpose"] = "safety"
            self._write_manifest(temporary / "manifest.json", manifest)
            _sync_directory(temporary)
            with self._lock:
                os.replace(temporary, final)
                _sync_directory(self.backup_directory)
                backup = self._validate(final)
                self._trim({backup_id, *(protected or set())})
                self._record_verified(final, backup)
        except Exception:
            shutil.rmtree(temporary, ignore_errors=True)
            self._audit(actor, "state.backup.create", "failed")
            raise
        self._audit(actor, "state.backup.create", "success", backup.public())
        return backup

    def restore(
        self,
        actor: Actor,
        backup_id: str,
        confirmation: str,
    ) -> dict:
        self._require_admin(actor)
        self._validate_backup_identity(backup_id, confirmation)
        source = self.backup_directory / str(backup_id)
        if not source.exists() and not source.is_symlink():
            # Like delete: a missing backup is not found, not a bad path
            # (Test Engineer O-3).
            raise KeyError("backup not found")
        # Staged (paced, checked) before the database is held, as for an
        # external backup: only the upgrade, the checks and the swap hold it
        # (#747 review r10 note 1). The backup cannot change meanwhile: the
        # copy is made under _lock, which trimming and deleting take too.
        stage_root = self.backup_directory / f".local-restore-{uuid.uuid4().hex}"
        staged = stage_root / str(backup_id)
        stage_root.mkdir(mode=0o700)
        os.chmod(stage_root, 0o700)
        try:
            with self._lock:
                # A damaged backup is refused before anything is copied.
                self._validate_source(source, backup_id)
                copy_tree_paced(source, staged)
            validated = self._validate_source(staged, backup_id, local=False)
            with self.database.maintenance(), self._lock:
                return self._restore_from_directory(
                    actor, staged, backup_id, validated=validated, move_database=True,
                )
        except OSError as error:
            log.warning("Backup %s could not be read or restored: %s", backup_id, error)
            raise ValueError(BACKUP_RESTORE_FAILED) from None
        finally:
            shutil.rmtree(stage_root, ignore_errors=True)

    def list_external(
        self,
        actor: Actor,
        external_root: str | Path,
    ) -> list[StateBackup]:
        self._require_admin(actor)
        managed = self._external_managed_root(external_root)
        if not managed.exists():
            return []
        backups = []
        for path in sorted(managed.iterdir(), reverse=True):
            if not path.is_dir() or not _BACKUP_ID.fullmatch(path.name):
                continue
            try:
                backups.append(self._validate(path, verify_contents=False))
            except (OSError, RuntimeError, TypeError, ValueError):
                continue
        return backups

    def restore_external(
        self,
        actor: Actor,
        backup_id: str,
        confirmation: str,
        external_root: str | Path,
    ) -> dict:
        self._require_admin(actor)
        self._validate_backup_identity(backup_id, confirmation)
        managed = self._external_managed_root(external_root)
        source = managed / str(backup_id)
        if not source.exists():
            raise KeyError("backup not found")
        stage_root = self.backup_directory / f".external-restore-{uuid.uuid4().hex}"
        staged = stage_root / str(backup_id)
        stage_root.mkdir(mode=0o700)
        os.chmod(stage_root, 0o700)
        try:
            copy_tree_paced(source, staged)
            validated = self._validate_source(staged, backup_id, local=False)
            with self.database.maintenance(), self._lock:
                return self._restore_from_directory(
                    actor, staged, backup_id, validated=validated, move_database=True,
                )
        except OSError as error:
            # Copying or reading the mounted backup failed: never show the
            # container path (Test Engineer P-6).
            log.warning("Backup %s could not be read or restored: %s", backup_id, error)
            raise ValueError(BACKUP_RESTORE_FAILED) from None
        finally:
            shutil.rmtree(stage_root, ignore_errors=True)

    def acknowledge_uncertain_restore(self, actor: Actor) -> dict:
        """An administrator has checked the state after an uncertain
        recovery: archive its journal (kept for inspection, no longer
        reported) and clear the Health warning (item 413)."""

        self._require_admin(actor)
        state = self.database.path.parent
        with self._lock:
            evidence = _uncertain_journal(self.database.path)
            recovery = _RESTORE_RECOVERY.get(str(self.database.path))
            if evidence is None and not (recovery and recovery.get("outcome") == "uncertain"):
                raise KeyError(UNCERTAIN_RESTORE_NOT_FOUND)
            # Every kept-aside journal: one acknowledgement covers them all.
            journals = _uncertain_journals(self.database.path)
            archived = 0
            failure = None
            for journal in journals:
                try:
                    os.replace(journal, state / (
                        f".restore-journal-acknowledged-{int(self.clock())}-{uuid.uuid4().hex[:8]}.json"
                    ))
                except FileNotFoundError:
                    # Archived meanwhile by another acknowledgement.
                    continue
                except OSError as error:
                    failure = error
                    break
                archived += 1
            if archived:
                _sync_directory(state)
            if failure is None and recovery and recovery.get("outcome") == "uncertain":
                _RESTORE_RECOVERY.pop(str(self.database.path), None)
        safety_id = (evidence or recovery or {}).get("safety_id")
        if failure is not None:
            # Stopped partway (#736 review r2 note 1): audit what was done
            # and what is left; the warning stays and a retry finishes it.
            remaining = len(_uncertain_journals(self.database.path))
            self._audit(
                actor,
                "state.backup.restore_acknowledged",
                "partial" if archived else "failed",
                {"safety_backup_id": safety_id, "archived": archived, "remaining": remaining},
            )
            log.error(
                "Acknowledging the uncertain restore stopped after %d journal(s); %d remain: %s",
                archived, remaining, failure,
            )
            raise AcknowledgeIncomplete(ACKNOWLEDGE_INCOMPLETE) from None
        self._audit(
            actor,
            "state.backup.restore_acknowledged",
            "success",
            {"safety_backup_id": safety_id, "archived": archived},
        )
        log.warning("An administrator acknowledged the uncertain restore (safety snapshot %s).", safety_id or "unknown")
        return {"acknowledged": True, "safety_backup_id": safety_id}

    def sweep_restore_leftovers(self, *, at_startup: bool = False) -> int:
        """Remove what an earlier restore left behind; returns how many
        leftovers could not be removed. Takes maintenance(), so no restore
        runs meanwhile (one process per state directory)."""

        with self.database.maintenance(), self._lock:
            return self._sweep_restore_leftovers(at_startup=at_startup)

    def refresh_restore_leftovers(self) -> int | None:
        """For Run checks: look for leftovers again and sweep them, so a
        fixed permission clears the Health warning without a restart (Test
        Engineer P-8). Same rules as the other sweeps. Takes maintenance()
        only when there is something to remove, and only if it is free now:
        while a backup or restore holds it, returns None and keeps the last
        count rather than holding up the health check."""

        entries, failed = self._restore_leftover_paths()
        if not entries and not failed:
            _UNSWEPT_LEFTOVERS.pop(str(self.database.path), None)
            return 0
        try:
            with self.database.maintenance(blocking=False), self._lock:
                return self._sweep_restore_leftovers()
        except DatabaseBusy:
            return None

    def _restore_leftover_paths(self, *, at_startup: bool = False) -> tuple[list[Path], int]:
        """The leftovers a sweep may remove, and how many folders could not
        be looked in."""

        state = self.database.path.parent
        # While a restore journal exists or the live database is missing,
        # the .rollback-* copies may be the only previous state: never remove
        # them then (PR #734 review L1). Staging is still swept.
        keep_rollback = (state / _RESTORE_JOURNAL).exists() or _live_database_missing(self.database.path)
        places = [(state, _STATE_LEFTOVER)]
        if self.config_path is not None:
            places.append((self.config_path.parent, _CONFIG_LEFTOVER))
        if at_startup:
            places.append((self.backup_directory, _STAGE_LEFTOVER))
        entries = []
        failed = 0
        for directory, pattern in places:
            try:
                for path in directory.iterdir():
                    if not pattern.fullmatch(path.name):
                        continue
                    if keep_rollback and path.name.startswith(".rollback-"):
                        log.warning(
                            "Restore leftovers: %s is kept, since the live database is "
                            "missing or a restore journal exists",
                            path.name,
                        )
                        continue
                    entries.append(path)
            except FileNotFoundError:
                continue
            except OSError as error:
                failed += 1
                log.warning("Restore leftovers could not be looked for: %s", error)
        return entries, failed

    def _sweep_restore_leftovers(self, *, at_startup: bool = False) -> int:
        state = self.database.path.parent
        entries, failed = self._restore_leftover_paths(at_startup=at_startup)
        removed = 0
        for path in entries:
            if _ROLLBACK_DATABASE.fullmatch(path.name) and path.parent == state:
                log.warning(
                    "Restore leftovers: a previous database (%s) kept by an earlier "
                    "restore was found beside the live database and is removed",
                    path.name,
                )
            try:
                if path.is_dir() and not path.is_symlink():
                    shutil.rmtree(path)
                else:
                    path.unlink()
                removed += 1
            except FileNotFoundError:
                continue
            except OSError as error:
                failed += 1
                log.warning("Restore leftover %s could not be removed: %s", path.name, error)
        if removed:
            log.warning("Removed %d leftover(s) of an earlier restore", removed)
        if failed:
            _UNSWEPT_LEFTOVERS[str(self.database.path)] = failed
        else:
            _UNSWEPT_LEFTOVERS.pop(str(self.database.path), None)
        return failed

    def _restore_from_directory(
        self,
        actor: Actor,
        source: Path,
        backup_id: str,
        *,
        validated: StateBackup | None = None,
        move_database: bool = False,
    ) -> dict:
        # Before anything is staged: an earlier restore's leftovers may hold
        # old secrets (Test Engineer O-5). A failure only logs.
        self._sweep_restore_leftovers()
        try:
            return self._restore_checked(
                actor, source, backup_id, validated=validated, move_database=move_database,
            )
        except (RestoreInterrupted, RestoreRollbackFailed):
            raise
        except OSError as error:
            # Before the live state was touched (reading or staging the
            # backup): a read or permission problem.
            # The operating system's text names the container path: log it
            # for the operator, show a fixed message (Test Engineer P-6).
            log.warning("Backup %s could not be read or restored: %s", backup_id, error)
            raise ValueError(BACKUP_RESTORE_FAILED) from None

    @staticmethod
    def _write_journal(path: Path, journal: dict) -> None:
        temporary = path.parent / f".restore-journal-{uuid.uuid4().hex}.tmp"
        try:
            descriptor = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump(journal, handle)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
            # Durable before the first live file moves (re-review 5 L1).
            _sync_directory(path.parent, strict=True)
        except Exception:
            temporary.unlink(missing_ok=True)
            raise

    @staticmethod
    def _revoke_sessions(database: Path) -> None:
        connection = sqlite3.connect(database, timeout=DEFAULT_BUSY_TIMEOUT_SECONDS, isolation_level=None)
        try:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("DELETE FROM sessions")
            connection.execute("COMMIT")
        finally:
            connection.close()

    @staticmethod
    def _close_backup_runs(
        database: Path, backup_id: str, created_at: int, now: int, *, run_period: str | None = None,
    ) -> None:
        """A backup copies the database while its own run row is still open.
        Restored as it is, that row would look interrupted at the next start
        and the scheduled backup would run again at once (#747 Code Reviewer
        r5 note 3). The run that made this backup is closed as such: the run
        its manifest names (review r7 note 1), or none when the manifest says
        no run made it (review r8 L2). Only for a backup from before
        manifests recorded it, the open run without a backup yet that
        started last before the backup was created (review r6 note 2). Any
        other open row stays for the next start to close as interrupted."""

        connection = sqlite3.connect(database, timeout=DEFAULT_BUSY_TIMEOUT_SECONDS, isolation_level=None)
        try:
            connection.execute("BEGIN IMMEDIATE")
            if run_period == "":
                # A snapshot no run made: no run is closed.
                connection.execute("COMMIT")
                return
            if run_period:
                connection.execute(
                    """
                    UPDATE backup_schedule_runs
                    SET completed_at = ?, outcome = 'success', backup_id = ?
                    WHERE period_key = ? AND completed_at IS NULL
                    """,
                    (now, backup_id, run_period),
                )
                connection.execute("COMMIT")
                return
            connection.execute(
                """
                UPDATE backup_schedule_runs
                SET completed_at = ?, outcome = 'success', backup_id = ?
                WHERE rowid = (
                    SELECT rowid FROM backup_schedule_runs
                    WHERE completed_at IS NULL
                      AND (backup_id IS NULL OR backup_id = '')
                      AND started_at <= ?
                    ORDER BY started_at DESC, rowid DESC
                    LIMIT 1
                )
                """,
                (now, backup_id, created_at),
            )
            connection.execute("COMMIT")
        finally:
            connection.close()

    @staticmethod
    def _finish_journal(path: Path) -> None:
        """Close the journal: rename it (atomic, synced), so a later start
        never replays it, even if removing it fails. Marks both the commit
        of a restore (PR #734 re-review 5 L2) and the end of a rollback
        (re-review 6 F1). Raises if it cannot be recorded."""

        done = path.with_name(_RESTORE_JOURNAL_DONE)
        try:
            os.replace(path, done)
        except OSError:
            # Removing the journal records the commit as well.
            path.unlink()
            _sync_directory(path.parent, strict=True)
            return
        _sync_directory(path.parent, strict=True)
        try:
            done.unlink()
        except OSError as error:
            log.warning("The finished restore journal could not be removed: %s", error)

    def _validate_source(self, source: Path, backup_id: str, *, local: bool = True) -> StateBackup:
        """Validate a backup before a restore touches anything.

        Failed digests or a damaged database file are a damaged snapshot
        (Test Engineer P-7); a file SQLite cannot open is a read problem.
        """

        try:
            return self._validate_local(source) if local else self._validate(source)
        except sqlite3.OperationalError as error:
            log.warning("Backup %s could not be read or restored: %s", backup_id, error)
            raise ValueError(BACKUP_RESTORE_FAILED) from None
        except (RuntimeError, sqlite3.DatabaseError) as error:
            log.warning("Backup %s is damaged and was not restored: %s", backup_id, error)
            raise ValueError(BACKUP_DAMAGED) from None

    def _restore_checked(
        self,
        actor: Actor,
        source: Path,
        backup_id: str,
        *,
        validated: StateBackup | None = None,
        move_database: bool = False,
    ) -> dict:
        # A private staged copy is checked before the database is held;
        # checking it again here would hold every request for nothing.
        backup = validated if validated is not None else self._validate_source(source, backup_id)
        protected = (
            {str(backup_id)}
            if (self.backup_directory / str(backup_id)).exists()
            else set()
        )
        safety = self.create(actor, protected=protected, purpose="safety")
        stage = self.database.path.parent / f".restore-{uuid.uuid4().hex}"
        rollback_database = self.database.path.parent / f".rollback-{uuid.uuid4().hex}.db"
        rollback_secrets = self.database.path.parent / f".rollback-secrets-{uuid.uuid4().hex}"
        rollback_config = None
        stage.mkdir(mode=0o700)
        os.chmod(stage, 0o700)
        try:
            staged_database = stage / "nowlert.db"
            if move_database:
                # The private staged copy (made before the database was
                # held) is moved, not copied again while it is held.
                try:
                    os.replace(source / "nowlert.db", staged_database)
                except OSError as error:
                    if error.errno != errno.EXDEV:
                        raise
                    copy_paced(source / "nowlert.db", staged_database, paced=False)
            else:
                copy_paced(source / "nowlert.db", staged_database, paced=False)
            os.chmod(staged_database, 0o600)
            self._upgrade_database(staged_database)
            # Every write happens here, on the staged copy (Test Engineer
            # P-9): after the swap nothing writes to nowlert.db before the
            # commit, so a crash there leaves no hot journal on it.
            self._revoke_sessions(staged_database)
            self._close_backup_runs(
                staged_database, str(backup_id), int(backup.created_at), int(self.clock()),
                run_period=backup.run_period,
            )
            self._validate_database(staged_database, require_latest=True)
            # Its last write is done: on disk before it can become live.
            _sync_file(staged_database)

            staged_secrets = stage / "secrets"
            staged_secrets.mkdir(mode=0o700)
            for item in sorted((source / "secrets").iterdir()):
                # Each secret file is fsynced as it is written.
                self._copy_secret(item, staged_secrets / item.name)
            _sync_directory(staged_secrets, strict=True)

            staged_config = None
            if backup.config_included:
                staged_config = stage / "config.yaml"
                self._copy_config(source / "config" / "config.yaml", staged_config)
                _sync_file(staged_config)
            _sync_directory(stage, strict=True)

            moved_database = False
            moved_secrets = False
            installed_database = False
            installed_secrets = False
            installed_config = False
            original_config_existed = False
            journal_path = self.database.path.parent / _RESTORE_JOURNAL
            journal = {
                "backup_id": str(backup_id),
                "safety_id": safety.id,
                "rollback_database": rollback_database.name,
                "rollback_secrets": rollback_secrets.name,
                "secrets_existed": self.secret_directory.exists(),
                "config": None,
            }
            if staged_config is not None and self.config_path is not None:
                rollback_config = self.config_path.parent / (
                    f".rollback-config-{uuid.uuid4().hex}.yaml"
                )
                journal["config"] = {
                    "path": str(self.config_path),
                    "rollback": rollback_config.name if self.config_path.exists() else None,
                    "existed": self.config_path.exists(),
                }
            # Before the first live file moves: a crash from here on is
            # undone at the next start (recover_interrupted_restore).
            self._write_journal(journal_path, journal)
            try:
                # Side files first (P-9): a crash between the two moves then
                # never leaves the previous database's files beside the
                # discarded one's name.
                _move_side_files(self.database.path, rollback_database)
                os.replace(self.database.path, rollback_database)
                moved_database = True
                if self.secret_directory.exists():
                    os.replace(self.secret_directory, rollback_secrets)
                    moved_secrets = True
                os.replace(staged_database, self.database.path)
                installed_database = True
                os.chmod(self.database.path, 0o600)
                # Evidence first (re-review 6 F1): recovery removes the
                # backup's secrets only when the journal says they went in.
                journal["secrets_installed"] = True
                self._write_journal(journal_path, journal)
                os.replace(staged_secrets, self.secret_directory)
                installed_secrets = True
                os.chmod(self.secret_directory, 0o700)

                if staged_config is not None and self.config_path is not None:
                    original_config_existed = self.config_path.exists()
                    if original_config_existed:
                        shutil.copy2(self.config_path, rollback_config)
                        _sync_file(rollback_config)
                    journal["config"]["installed"] = True
                    self._write_journal(journal_path, journal)
                    self._install_config(staged_config, self.config_path)
                    installed_config = True
                    _sync_directory(self.config_path.parent)
                _sync_directory(self.database.path.parent)
                if self.secret_directory.parent != self.database.path.parent:
                    _sync_directory(self.secret_directory.parent)

                # The health check's integrity result described the old file.
                forget_integrity_result(self.database.path)
                # Last: if the commit cannot be recorded, the rollback below
                # runs, so the files always match the journal.
                self._finish_journal(journal_path)
            except Exception as failure:
                try:
                    if installed_database and self.database.path.exists():
                        self.database.path.unlink()
                    if moved_database and rollback_database.exists():
                        _remove_side_files(self.database.path)
                        os.replace(rollback_database, self.database.path)
                    _move_side_files(rollback_database, self.database.path)
                    if installed_secrets and self.secret_directory.exists():
                        shutil.rmtree(self.secret_directory)
                    if moved_secrets and rollback_secrets.exists():
                        os.replace(rollback_secrets, self.secret_directory)
                    if installed_config and self.config_path is not None:
                        if rollback_config is not None and rollback_config.exists():
                            self._install_config(rollback_config, self.config_path)
                        elif not original_config_existed:
                            self.config_path.unlink(missing_ok=True)
                    if rollback_config is not None:
                        # Re-installed (or never needed): a copy left behind
                        # could be installed over a newer config later (P-10).
                        rollback_config.unlink(missing_ok=True)
                    # A rollback copy removed from outside is skipped above:
                    # never claim the previous state is back without it.
                    if moved_database and not self.database.path.exists():
                        raise RuntimeError(_NOT_PUT_BACK % "database")
                    if moved_secrets and not self.secret_directory.exists():
                        raise RuntimeError(_NOT_PUT_BACK % "secrets")
                    _sync_directory(self.database.path.parent)
                    if self.config_path is not None:
                        _sync_directory(self.config_path.parent)
                except Exception as rollback_failure:
                    # The live database or secrets were moved and could not
                    # all be put back: the administrator must restore the
                    # safety snapshot (PR #734 review F1).
                    log.critical(
                        "Restore of backup %s failed (%s) and returning to the previous "
                        "state failed too (%s); the live state may be incomplete. Restore "
                        "the safety snapshot %s.",
                        backup_id, failure, rollback_failure, safety.id,
                    )
                    # The journal stays: the next start tries again. Until
                    # then Health shows it (re-review 5 L2).
                    _RESTORE_RECOVERY[str(self.database.path)] = {
                        "outcome": "failed", "safety_id": safety.id,
                    }
                    raise RestoreRollbackFailed(
                        f"The restore failed and Nowlert could not fully return to the previous state, so the live data may be incomplete. Restore the safety snapshot {safety.id}."
                    ) from None
                # The rollback is finished. First say so in the journal
                # (atomic, synced): rolled back, nothing installed, no config
                # copy to put back, so a replay can never change state
                # created since (re-review 6 F1, Test Engineer P-10). Then
                # close it like a commit.
                try:
                    journal.update(rolled_back=True, secrets_installed=False)
                    if journal.get("config"):
                        journal["config"].update(installed=False, rollback=None)
                    self._write_journal(journal_path, journal)
                except Exception as mark_failure:
                    if not moved_database:
                        # Nothing was moved or installed: replaying the
                        # journal changes nothing.
                        log.critical(
                            "The restore journal of backup %s could not be closed: %s",
                            backup_id, mark_failure,
                        )
                    else:
                        log.critical(
                            "Restore of backup %s failed (%s); the previous state was put "
                            "back, but that could not be recorded (%s), so the next start "
                            "may change it again. Restore the safety snapshot %s.",
                            backup_id, failure, mark_failure, safety.id,
                        )
                        _RESTORE_RECOVERY[str(self.database.path)] = {
                            "outcome": "failed", "safety_id": safety.id,
                        }
                        raise RestoreRollbackFailed(
                            f"The restore failed and Nowlert could not fully return to the previous state, so the live data may be incomplete. Restore the safety snapshot {safety.id}."
                        ) from None
                else:
                    try:
                        self._finish_journal(journal_path)
                    except Exception as finish_failure:
                        # Marked rolled back: the next start only removes it.
                        log.warning(
                            "The rolled-back restore journal of backup %s could not be "
                            "closed (%s); it is removed at the next start.",
                            backup_id, finish_failure,
                        )
                if moved_database:
                    # The live state was touched and is back as it was.
                    log.error(
                        "Restore of backup %s was interrupted and the previous state was "
                        "put back; safety snapshot %s.",
                        backup_id, safety.id, exc_info=failure,
                    )
                    raise RestoreInterrupted(
                        f"The restore was interrupted and Nowlert returned to the previous state. A safety snapshot was taken first: {safety.id}."
                    ) from None
                raise
        except Exception:
            try:
                self._audit(
                    actor,
                    "state.backup.restore",
                    "failed",
                    {"backup_id": backup_id, "safety_backup_id": safety.id},
                )
            except Exception as audit_error:
                # After a failed rollback the live database may be missing:
                # the audit must not hide the restore's own error.
                log.error("Restore of backup %s: the failure could not be audited: %s", backup_id, audit_error)
            raise
        finally:
            shutil.rmtree(stage, ignore_errors=True)

        # The restore succeeded: clearing away the previous state only logs
        # when it fails, and the result stays a success (PR #734 review F1).
        try:
            rollback_database.unlink(missing_ok=True)
            _remove_side_files(rollback_database)
            if rollback_secrets.exists():
                shutil.rmtree(rollback_secrets)
            if rollback_config is not None:
                rollback_config.unlink(missing_ok=True)
        except Exception as error:
            log.warning(
                "Backup %s was restored, but the previous state could not be removed: %s",
                backup_id, error,
            )

        result = {
            "restored": backup.public(),
            "safety_backup_id": safety.id,
            "sessions_revoked": True,
            "config_restored": bool(backup.config_included and self.config_path is not None),
        }
        self._audit(
            actor,
            "state.backup.restore",
            "success",
            {
                "backup_id": backup_id,
                "safety_backup_id": safety.id,
                "sessions_revoked": True,
                "config_restored": result["config_restored"],
            },
        )
        return result

    def delete(self, actor: Actor, backup_id: str) -> StateBackup:
        self._require_admin(actor)

        if not _BACKUP_ID.fullmatch(str(backup_id)):
            raise ValueError("backup identifier is invalid")

        failure = None
        with self._lock:
            path = self.backup_directory / str(backup_id)

            if not path.exists() and not path.is_symlink():
                raise KeyError("backup not found")
            if path.is_symlink() or not path.is_dir():
                raise ValueError("backup path must be a directory")

            try:
                backup = self._validate_local(path)
            except Exception:
                # A backup a failed delete left half removed no longer
                # validates; it is being deleted anyway, so remove what is
                # left instead of refusing (Test Engineer P-5).
                backup = self._partial_backup(path)

            try:
                shutil.rmtree(path)
            except Exception as error:
                failure = error

        if failure is not None:
            # The audit is a database write: never while holding _lock, which
            # a backup waiting in maintenance() needs next (PR #733 review L1).
            self._audit(
                actor,
                "state.backup.delete",
                "failed",
                {"backup_id": backup_id},
            )
            # The operating system's text names the container path: log it
            # for the operator, show a fixed message (P-5).
            log.warning("Backup %s could not be deleted completely: %s", backup_id, failure)
            raise ValueError(BACKUP_DELETE_FAILED) from None

        self._audit(
            actor,
            "state.backup.delete",
            "success",
            {"backup_id": backup.id},
        )
        return backup

    @staticmethod
    def _partial_backup(path: Path) -> StateBackup:
        """What is known of a backup folder that no longer validates."""

        try:
            created_at = int(path.stat().st_mtime)
        except OSError:
            created_at = 0
        return StateBackup(path.name, created_at, 0, 0, 0)

    def mirror(self, actor: Actor, backup_id: str, external_root: str | Path) -> Path:
        """Copy one verified state backup to a host-mounted NFS/SMB directory."""

        self._require_admin(actor)
        source = self.backup_directory / str(backup_id)
        self._validate_local(source)
        managed = self._external_managed_root(external_root, create=True)
        final = managed / str(backup_id)
        temporary = managed / f".copy-{uuid.uuid4().hex}"
        if final.exists():
            return final
        try:
            copy_tree_paced(source, temporary)
            os.replace(temporary, final)
        except Exception:
            shutil.rmtree(temporary, ignore_errors=True)
            raise
        self._audit(
            actor,
            "state.backup.mirror",
            "success",
            {"backup_id": backup_id, "external_path": str(final)},
        )
        return final

    def _validate(self, directory: Path, *, verify_contents: bool = True) -> StateBackup:
        if directory.is_symlink() or not directory.is_dir():
            raise ValueError("backup path must be a directory")
        manifest_path = directory / "manifest.json"
        if manifest_path.is_symlink() or not manifest_path.is_file():
            raise ValueError("backup manifest is invalid")
        if manifest_path.stat().st_size > 1024 * 1024:
            raise ValueError("backup manifest is too large")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        schema = manifest.get("schema") if isinstance(manifest, dict) else None
        if (
            not isinstance(manifest, dict)
            or schema not in {BACKUP_SCHEMA, _LEGACY_BACKUP_SCHEMA}
            or manifest.get("id") != directory.name
        ):
            raise ValueError("backup manifest is invalid")
        files = manifest.get("files")
        if not isinstance(files, dict) or "nowlert.db" not in files:
            raise ValueError("backup manifest files are invalid")
        expected_names = {"nowlert.db"}
        secret_directory = directory / "secrets"
        if secret_directory.is_symlink() or not secret_directory.is_dir():
            raise ValueError("backup secret directory is invalid")
        for item in secret_directory.iterdir():
            if item.is_symlink() or not item.is_file() or not _SECRET_FILE.fullmatch(item.name):
                raise ValueError("backup contains an invalid secret file")
            if item.stat().st_size > _MAXIMUM_SECRET_BYTES:
                raise ValueError("backup secret file is too large")
            expected_names.add(f"secrets/{item.name}")
            if len(expected_names) - 1 > _MAXIMUM_SECRET_FILES:
                raise ValueError("secret file count exceeds backup limit")
        config_included = bool(manifest.get("config_included", False))
        if config_included:
            config_file = directory / "config" / "config.yaml"
            if config_file.is_symlink() or not config_file.is_file():
                raise ValueError("backup configuration file is invalid")
            if config_file.stat().st_size > _MAXIMUM_CONFIG_BYTES:
                raise ValueError("backup configuration file is too large")
            expected_names.add("config/config.yaml")
        if set(files) != expected_names:
            raise ValueError("backup manifest file list does not match contents")
        size = 0
        for relative, digest in files.items():
            if not re.fullmatch(r"[0-9a-f]{64}", str(digest)):
                raise ValueError("backup manifest digest is invalid")
            path = directory / relative
            if not path.is_file() or path.is_symlink():
                raise ValueError("backup file is missing")
            if verify_contents and not hmac.compare_digest(self._digest(path), str(digest)):
                raise RuntimeError("backup integrity check failed")
            size += path.stat().st_size
        manifest_version = int(manifest.get("database_schema", -1))
        if manifest_version < 1 or manifest_version > LATEST_SCHEMA_VERSION:
            raise ValueError("backup database schema is not supported")
        if verify_contents:
            database_version = self._validate_database(directory / "nowlert.db")
            if manifest_version != database_version:
                raise ValueError("backup database schema does not match manifest")
        secret_count = int(manifest.get("secret_files", -1))
        actual_secret_count = len(
            [name for name in expected_names if name.startswith("secrets/")]
        )
        if secret_count != actual_secret_count:
            raise ValueError("backup secret count does not match contents")
        return StateBackup(
            id=directory.name,
            created_at=int(manifest["created_at"]),
            schema_version=manifest_version,
            secret_files=secret_count,
            size_bytes=size,
            config_included=config_included,
            application_version=str(manifest.get("application_version") or ""),
            run_period=(
                None if "run_period" not in manifest
                else manifest["run_period"]
                if isinstance(manifest["run_period"], str) and _RUN_PERIOD.fullmatch(manifest["run_period"])
                else ""
            ),
            purpose="safety" if manifest.get("purpose") == "safety" else "",
        )

    def _snapshot_database(self, target: Path, *, validate: bool = True) -> None:
        with self.database.connect() as source:
            destination = sqlite3.connect(target, timeout=DEFAULT_BUSY_TIMEOUT_SECONDS)
            try:
                # The copy is a new private file, checked and written to disk
                # (paced) once the database is released, and swept if a crash
                # leaves it: so no journal and no sync while every connection
                # waits for the copy (#747; at 37 MB the synced copy held
                # them for 6.6 s).
                destination.execute("PRAGMA journal_mode = OFF")
                destination.execute("PRAGMA synchronous = OFF")
                source.backup(destination)
                destination.commit()
            finally:
                destination.close()
        os.chmod(target, 0o600)
        if validate:
            self._validate_database(target, require_latest=True)

    @staticmethod
    def _validate_database(path: Path, *, require_latest: bool = False) -> int:
        connection = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=DEFAULT_BUSY_TIMEOUT_SECONDS)
        try:
            integrity = str(connection.execute("PRAGMA integrity_check").fetchone()[0])
            version = int(connection.execute("PRAGMA user_version").fetchone()[0])
        finally:
            connection.close()
        if integrity != "ok":
            raise RuntimeError("backup database integrity check failed")
        if version < 1 or version > LATEST_SCHEMA_VERSION:
            raise RuntimeError(
                f"backup database schema {version} is not supported"
            )
        if require_latest and version != LATEST_SCHEMA_VERSION:
            raise RuntimeError(
                f"backup database schema must be {LATEST_SCHEMA_VERSION}"
            )
        return version

    @staticmethod
    def _upgrade_database(path: Path) -> None:
        database = Database(path)
        database.migrate()

    @staticmethod
    def _validate_backup_identity(backup_id: str, confirmation: str) -> None:
        if not _BACKUP_ID.fullmatch(str(backup_id)):
            raise ValueError("backup identifier is invalid")
        if str(confirmation) != str(backup_id):
            raise ValueError("restore confirmation must match the backup identifier")

    @staticmethod
    def _external_managed_root(
        external_root: str | Path,
        *,
        create: bool = False,
    ) -> Path:
        root = Path(external_root).expanduser().absolute()
        if root == Path("/") or root.is_symlink() or not root.is_dir():
            raise ValueError("external backup path must be a mounted directory")
        managed = root / "nowlert-state-backups"
        if managed.is_symlink():
            raise ValueError("external backup directory must not be a symbolic link")
        if create:
            # Do not chmod an existing external directory: CIFS/NFS permission
            # semantics may reject chmod even when the target is writable.
            managed.mkdir(mode=0o700, exist_ok=True)
        elif managed.exists() and not managed.is_dir():
            raise ValueError("external backup directory is invalid")
        return managed

    @staticmethod
    def _copy_config(source: Path, destination: Path) -> None:
        if source.is_symlink() or not source.is_file():
            raise ValueError("configuration backup source is invalid")
        if source.stat().st_size > _MAXIMUM_CONFIG_BYTES:
            raise ValueError("configuration file exceeds backup size limit")
        destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(destination.parent, 0o700)
        shutil.copyfile(source, destination)
        os.chmod(destination, 0o600)

    @staticmethod
    def _install_config(source: Path, destination: Path) -> None:
        destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        original = destination.stat() if destination.exists() else None
        temporary = destination.parent / f".restore-config-{uuid.uuid4().hex}.yaml"
        try:
            shutil.copyfile(source, temporary)
            os.chmod(temporary, (original.st_mode & 0o777) if original else 0o600)
            if original is not None:
                try:
                    os.chown(temporary, original.st_uid, original.st_gid)
                except PermissionError:
                    pass
            _sync_file(temporary)
            os.replace(temporary, destination)
        except Exception:
            temporary.unlink(missing_ok=True)
            raise

    @staticmethod
    def _copy_secret(source: Path, destination: Path) -> None:
        if source.is_symlink() or not _SECRET_FILE.fullmatch(source.name):
            raise ValueError("secret backup source is invalid")
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        descriptor = os.open(source, flags)
        with os.fdopen(descriptor, "rb") as stream:
            details = os.fstat(stream.fileno())
            if not stat.S_ISREG(details.st_mode) or details.st_mode & 0o077:
                raise PermissionError("secret file must be regular and mode 0600")
            payload = stream.read(_MAXIMUM_SECRET_BYTES + 1)
        if len(payload) > _MAXIMUM_SECRET_BYTES:
            raise ValueError("secret file exceeds backup size limit")
        target_descriptor = os.open(
            destination,
            os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0),
            0o600,
        )
        with os.fdopen(target_descriptor, "wb") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(destination, 0o600)

    @staticmethod
    def _write_manifest(path: Path, manifest: dict) -> None:
        descriptor = os.open(
            path,
            os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0),
            0o600,
        )
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump(manifest, stream, sort_keys=True, separators=(",", ":"))
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(path, 0o600)

    @staticmethod
    def _digest(path: Path) -> str:
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(128 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()

    @staticmethod
    def _prepare_directory(path: Path) -> None:
        if path.is_symlink():
            raise ValueError("backup directory must not be a symbolic link")
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(path, 0o700)

    def _trim(self, protected: set[str]) -> None:
        candidates = [
            path
            for path in sorted(self.backup_directory.iterdir(), reverse=True)
            if (
                not path.is_symlink()
                and path.is_dir()
                and _BACKUP_ID.fullmatch(path.name)
            )
        ]
        retained_unprotected = 0
        allowed_unprotected = max(0, self.retention - len(protected))
        for path in candidates:
            if path.name in protected:
                continue
            retained_unprotected += 1
            if retained_unprotected > allowed_unprotected:
                shutil.rmtree(path)

    @staticmethod
    def _require_admin(actor: Actor) -> None:
        if not actor.is_admin:
            raise PermissionError("administrator role is required")

    def _audit(self, actor, action, outcome, details=None):
        if self.audit is not None:
            try:
                self.audit.write(
                    actor,
                    action,
                    "state_backup",
                    None,
                    outcome,
                    details,
                )
            except Exception:
                self.audit.write(
                    None,
                    action,
                    "state_backup",
                    None,
                    outcome,
                    details,
                )
