"""Retention and housekeeping for persisted operational history."""

from __future__ import annotations

import logging
import os
import sqlite3
import sys
import threading
import time
import traceback
import uuid

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from storage.audit_events import AuditEventStore
from storage.database import Database
from storage.settings import (
    DEFAULT_HOUSEKEEPING_SETTINGS,
    DEFAULT_REGIONAL_SETTINGS,
    SettingsStore,
)


_SESSION_GRACE_SECONDS = 7 * 24 * 60 * 60

log = logging.getLogger("nowlert")

# The count of records past their retention, by database, with when it was
# counted: counting a large backlog reads its whole index range, and every
# write's commit waits for that read, so it is counted at most once in
# CLEANUP_COUNT_SECONDS (Settings shows "about" that many).
_CLEANUP_COUNTS: dict[str, tuple[float, int]] = {}
CLEANUP_COUNT_SECONDS = 300.0

# Deleting history must never hold up the application (#747 Test Engineer
# r5 H-2). Without WAL, a write transaction keeps other writers out, and its
# commit keeps readers out, so the deletes run as short steps: each one a
# range of rowids in rowid order, sized so that its DELETE takes about
# STEP_TARGET_SECONDS (the size adapts to the last step), followed by a
# pause of STEP_PAUSE_FACTOR times the whole step with its commit (longer
# when the step wrote more than STEP_MAX_WRITE_BYTES_PER_SECOND allows), so
# that the cleanup has the database at most a quarter of the time and never
# fills the disk while a large backlog is removed. Larger steps write less per row
# but keep readers out for longer at each commit; on a slow disk, 50 ms
# steps kept requests under a second where 250 ms steps did not (#747).
STEP_TARGET_SECONDS = 0.05
STEP_FIRST_ROWIDS = 200
STEP_MIN_ROWIDS = 10
STEP_MAX_ROWIDS = 5_000
STEP_MIN_PAUSE_SECONDS = 0.02
# The longest a step's DELETE may hold the write lock before it is stopped,
# rolled back and done again in a smaller range.
STEP_MAX_STATEMENT_SECONDS = 0.5
# The most rows one step deletes, whatever its range: the commit writes
# every page these rows touch, so this bounds how long a commit keeps
# readers out (Test Engineer r6: steps grown toward 20,000 rowids over
# cheap ranges deleted thousands of rows at once, and their commits held the
# database for 30 s and more).
STEP_MAX_DELETE_ROWS = 20
# A step longer than this, DELETE and commit together, is logged.
STEP_LOG_SECONDS = 1.0
# The longest a step's commit waits for readers to finish. While a commit
# waits for its exclusive lock, SQLite keeps new readers out (the rollback
# journal's pending lock), so every request queues behind it: a step whose
# commit cannot start within this time is rolled back, which lets the
# readers go on at once, and done again after its pause (Test Engineer r7:
# 100-row commits took 1.4-6.7 s on a quiet host).
STEP_COMMIT_WAIT_SECONDS = 0.1
# But the cleanup must go on (#747 Code Reviewer r8 F1): after this many
# give-ways in a row, each next commit waits twice as long (0.2, 0.4, 0.8 s)
# up to STEP_COMMIT_MAX_WAIT_SECONDS, until a step is committed. While a
# commit waits, new readers wait too, so it ends once the readers already
# running are done, within the bar.
STEP_GIVE_WAY_LIMIT = 5
STEP_COMMIT_MAX_WAIT_SECONDS = 1.0


class _ReadersBusy(Exception):
    """A step's commit did not get the database within STEP_COMMIT_WAIT_SECONDS."""
STEP_PAUSE_FACTOR = 3.0
STEP_CACHE_KIB = 32 * 1024
# The most the cleanup writes to disk per second, on average: a step's
# writes (its journal, then the same pages in the database file) are
# followed by a pause long enough to stay under it. A slow disk then never
# fills with the cleanup's writes, so requests keep their turn at the disk
# too (#747: at 50 % and 25 % of the time without this, a disk that takes
# about 2 MB/s saturated after a few minutes, and requests took up to 7.5 s).
STEP_MAX_WRITE_BYTES_PER_SECOND = 512 * 1024

# One run deletes for at most this long (the steps' own time, pauses not
# counted); what is left is removed by the next runs (operator decision on
# #747 H-2). A shortened retention on a large installation therefore catches
# up over hours or days, and no run holds the disk for longer than this.
RUN_BUDGET_SECONDS = 120.0
# And a run ends after this long in all, pauses included: with the write cap
# a slow disk makes the pauses much longer than the steps, and the next run
# (in the next CONTINUE_MINUTES slot) goes on.
RUN_MAX_SECONDS = 600.0
# The outcome of a run that used its budget before everything was removed.
PARTIAL_OUTCOME = "partial"


def _dump_threads(committing: int, started: float) -> None:
    """DIAGNOSTIC BUILD ONLY (#747 VM-09): a commit still running after 0.5 s
    logs what every thread of the process is doing (top frames only)."""

    names = {thread.ident: thread.name for thread in threading.enumerate()}
    lines = [f"COMMIT-DIAG commit running {time.monotonic() - started:.2f} s; threads:"]
    for ident, frame in sys._current_frames().items():
        stack = traceback.extract_stack(frame)[-4:]
        where = " <- ".join(f"{os.path.basename(item.filename)}:{item.lineno} {item.name}" for item in reversed(stack))
        mark = "*COMMITTING* " if ident == committing else ""
        lines.append(f"  {mark}{names.get(ident, ident)}: {where}")
    log.warning("\n".join(lines))


def next_step_size(size: int, took: float) -> int:
    """The next step's range of rowids: toward STEP_TARGET_SECONDS, at most
    twice or a quarter of the last one, within the step bounds."""

    wanted = size * STEP_TARGET_SECONDS / max(took, 0.001)
    return int(min(STEP_MAX_ROWIDS, max(STEP_MIN_ROWIDS, size / 4, min(size * 2, wanted))))


class HousekeepingService:
    """Apply bounded retention to operational history without touching configuration."""

    def __init__(self, database: Database, *, audit=None, settings=None, clock=time.time):
        self.database = database
        self.audit = audit or AuditEventStore(database)
        self.settings_store = settings or SettingsStore(database, audit=self.audit)
        self.clock = clock
        self.sleep = time.sleep
        self.monotonic = time.monotonic
        self._budget_left = float("inf")
        self._run_ends = float("inf")
        self._gave_way = 0
        self._gave_way_in_a_row = 0
        self._unfinished = False

    def settings(self) -> dict:
        values, _error = self.settings_store.get_safe(
            "platform", "housekeeping", DEFAULT_HOUSEKEEPING_SETTINGS
        )
        return values

    def update_settings(self, actor, values: dict) -> dict:
        record = self.settings_store.set(actor, "platform", "housekeeping", values)
        # A changed retention changes what is left to remove: count again.
        _CLEANUP_COUNTS.pop(str(self.database.path), None)
        return record.value

    def status(self) -> dict:
        settings = self.settings()
        with self.database.connect() as connection:
            deliveries = connection.execute(
                "SELECT COUNT(*) AS total, MIN(created_at) AS oldest FROM delivery_attempts"
            ).fetchone()
            audit = connection.execute(
                "SELECT COUNT(*) AS total, MIN(created_at) AS oldest FROM audit_events"
            ).fetchone()
            backup_runs = connection.execute(
                "SELECT COUNT(*) AS total, MIN(started_at) AS oldest FROM backup_schedule_runs"
            ).fetchone()
            email_messages = connection.execute(
                "SELECT COUNT(*) AS total, MIN(created_at) AS oldest FROM email_messages"
            ).fetchone()
            email_content = connection.execute(
                "SELECT COUNT(*) AS total, MIN(stored_at) AS oldest FROM email_message_contents"
            ).fetchone()
            email_processing = connection.execute(
                "SELECT COUNT(*) AS total, MIN(created_at) AS oldest FROM email_processing_history"
            ).fetchone()
            last = connection.execute(
                """
                SELECT * FROM housekeeping_runs
                WHERE completed_at IS NOT NULL
                ORDER BY completed_at DESC, started_at DESC, rowid DESC
                LIMIT 1
                """
            ).fetchone()
            recent = connection.execute(
                """
                SELECT * FROM housekeeping_runs
                WHERE completed_at IS NOT NULL
                  AND period_key LIKE 'daily:%'
                ORDER BY completed_at DESC, started_at DESC
                LIMIT 3
                """
            ).fetchall()
        return {
            "delivery_history": {
                "rows": int(deliveries["total"] or 0),
                "oldest_at": int(deliveries["oldest"]) if deliveries["oldest"] is not None else None,
            },
            "audit_history": {
                "rows": int(audit["total"] or 0),
                "oldest_at": int(audit["oldest"]) if audit["oldest"] is not None else None,
            },
            "backup_runs": {
                "rows": int(backup_runs["total"] or 0),
                "oldest_at": int(backup_runs["oldest"]) if backup_runs["oldest"] is not None else None,
            },
            "email_message_metadata": {
                "rows": int(email_messages["total"] or 0),
                "oldest_at": int(email_messages["oldest"]) if email_messages["oldest"] is not None else None,
            },
            "email_raw_content": {
                "rows": int(email_content["total"] or 0),
                "oldest_at": int(email_content["oldest"]) if email_content["oldest"] is not None else None,
            },
            "email_processing_history": {
                "rows": int(email_processing["total"] or 0),
                "oldest_at": int(email_processing["oldest"]) if email_processing["oldest"] is not None else None,
            },
            "last_run": dict(last) if last is not None else None,
            "recent_runs": [dict(row) for row in recent],
            "next_run_at": self._next_run_at(settings),
            "cleanup": self._cleanup_left(settings),
        }

    # The retention each table follows: (setting, table, timestamp column,
    # extra condition). The same rules as run().
    _RETAINED = (
        ("delivery_history_days", "delivery_attempts", "created_at", ""),
        ("audit_history_days", "audit_events", "created_at", ""),
        ("backup_run_history_days", "backup_schedule_runs", "started_at", " AND completed_at IS NOT NULL"),
        ("email_raw_content_days", "email_message_contents", "stored_at", ""),
        ("email_processing_history_days", "email_processing_history", "created_at", ""),
        ("email_message_metadata_days", "email_messages", "created_at", ""),
    )

    def _cleanup_left(self, settings: dict) -> dict:
        """How many records are older than their retention and not removed
        yet: after a retention period is shortened on a large installation
        the runs catch up over hours or days, and Settings says so (operator
        decision on #747 H-2). Counted only for a table whose oldest record
        is past its retention."""

        now = int(self.clock())
        key = str(self.database.path)
        counted = _CLEANUP_COUNTS.get(key)
        if counted is not None and time.monotonic() - counted[0] < CLEANUP_COUNT_SECONDS:
            rows_left = counted[1]
            return {
                "rows_left": rows_left,
                "in_progress": rows_left > 0 and settings.get("enabled") is True,
            }
        rows_left = 0
        with self.database.connect() as connection:
            for setting, table, column, extra in self._RETAINED:
                try:
                    days = int(settings.get(setting) or 0)
                except (TypeError, ValueError):
                    continue
                if days <= 0:
                    continue
                cutoff = now - days * 86400
                oldest = connection.execute(f"SELECT MIN({column}) FROM {table}").fetchone()[0]
                if oldest is None or int(oldest) >= cutoff:
                    continue
                rows_left += int(connection.execute(
                    f"SELECT COUNT(*) FROM {table} WHERE {column} < ?{extra}", (cutoff,),
                ).fetchone()[0] or 0)
        _CLEANUP_COUNTS[key] = (time.monotonic(), rows_left)
        return {
            "rows_left": rows_left,
            "in_progress": rows_left > 0 and settings.get("enabled") is True,
        }

    def _next_run_at(self, settings: dict) -> int | None:
        if settings.get("enabled") is not True:
            return None
        regional, _error = self.settings_store.get_safe(
            "platform", "regional", DEFAULT_REGIONAL_SETTINGS
        )
        try:
            zone = ZoneInfo(str(regional.get("timezone") or "Europe/Lisbon"))
        except (ValueError, ZoneInfoNotFoundError):
            zone = ZoneInfo("UTC")
        timestamp = int(self.clock())
        current = datetime.fromtimestamp(timestamp, zone)
        hour, minute = (
            int(part) for part in str(settings.get("time") or "03:15").split(":")
        )
        candidate = datetime(
            current.year,
            current.month,
            current.day,
            hour,
            minute,
            tzinfo=zone,
        )
        if int(candidate.timestamp()) <= timestamp:
            tomorrow = current.date() + timedelta(days=1)
            candidate = datetime(
                tomorrow.year,
                tomorrow.month,
                tomorrow.day,
                hour,
                minute,
                tzinfo=zone,
            )
        return int(candidate.timestamp())

    def run(self, actor=None, *, period_key: str | None = None) -> dict | None:
        now = int(self.clock())
        period = str(period_key or f"manual:{uuid.uuid4().hex}")
        try:
            with self.database.transaction() as connection:
                connection.execute(
                    "INSERT INTO housekeeping_runs(period_key, started_at) VALUES (?, ?)",
                    (period, now),
                )
        except sqlite3.IntegrityError:
            return None

        values = self.settings()
        self._budget_left = RUN_BUDGET_SECONDS
        self._run_ends = self.monotonic() + RUN_MAX_SECONDS
        self._unfinished = False
        self._gave_way = 0
        self._gave_way_in_a_row = 0
        removed = {
            "deliveries_deleted": 0,
            "audit_deleted": 0,
            "backup_runs_deleted": 0,
            "sessions_deleted": 0,
            "email_messages_deleted": 0,
            "email_raw_content_deleted": 0,
            "email_processing_deleted": 0,
        }
        try:
            delivery_days = int(values["delivery_history_days"])
            if delivery_days > 0:
                removed["deliveries_deleted"] = self._delete_before(
                    "delivery_attempts", "created_at", now - delivery_days * 86400
                )

            audit_days = int(values["audit_history_days"])
            if audit_days > 0:
                removed["audit_deleted"] = self._delete_before(
                    "audit_events", "created_at", now - audit_days * 86400
                )

            run_days = int(values["backup_run_history_days"])
            if run_days > 0:
                removed["backup_runs_deleted"] = self._delete_before(
                    "backup_schedule_runs", "started_at", now - run_days * 86400,
                    extra="completed_at IS NOT NULL",
                )

            email_raw_days = int(values["email_raw_content_days"])
            if email_raw_days > 0:
                removed["email_raw_content_deleted"] = self._delete_before(
                    "email_message_contents",
                    "stored_at",
                    now - email_raw_days * 86400,
                )

            email_processing_days = int(
                values["email_processing_history_days"]
            )
            if email_processing_days > 0:
                removed["email_processing_deleted"] = self._delete_before(
                    "email_processing_history",
                    "created_at",
                    now - email_processing_days * 86400,
                )

            email_metadata_days = int(values["email_message_metadata_days"])
            if email_metadata_days > 0:
                removed["email_messages_deleted"] = self._delete_before(
                    "email_messages",
                    "created_at",
                    now - email_metadata_days * 86400,
                )

            session_cutoff = now - _SESSION_GRACE_SECONDS
            removed["sessions_deleted"] = self._delete_sessions(session_cutoff)
            outcome = PARTIAL_OUTCOME if self._unfinished else "success"
            self._finish(period, outcome, removed)
        except Exception:
            self._finish(period, "failed", removed)
            self.audit.write(
                actor,
                "housekeeping.run",
                "platform",
                None,
                "failed",
                {"period": period, **removed},
            )
            raise

        result = {
            "period": period,
            "outcome": outcome,
            **removed,
            # How many steps rolled back for readers and were done again: a
            # run that removed little shows why (#747 review r8 F1).
            "steps_given_way": int(self._gave_way),
            "completed_at": int(self.clock()),
        }
        # The outcome is "partial" when the run used its budget with records
        # left, so the Audit log's outcome and its details agree: Test
        # Engineer r7 L-3.
        self.audit.write(
            actor,
            "housekeeping.run",
            "platform",
            None,
            outcome,
            result,
        )
        return result

    def last_outcome(self) -> str | None:
        """The outcome of the latest finished run."""

        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT outcome FROM housekeeping_runs
                WHERE completed_at IS NOT NULL
                ORDER BY completed_at DESC, started_at DESC, rowid DESC
                LIMIT 1
                """
            ).fetchone()
        return str(row["outcome"]) if row is not None and row["outcome"] is not None else None

    def _delete_before(self, table: str, column: str, cutoff: int, *, extra: str = "") -> int:
        if table not in {
            "delivery_attempts",
            "audit_events",
            "backup_schedule_runs",
            "email_messages",
            "email_message_contents",
            "email_processing_history",
        }:
            raise ValueError("unsupported housekeeping table")
        if column not in {"created_at", "started_at", "stored_at"}:
            raise ValueError("unsupported housekeeping timestamp")
        suffix = f" AND {extra}" if extra else ""
        return self._delete_in_steps(table, f"{column} < ?{suffix}", (int(cutoff),))

    def _delete_sessions(self, cutoff: int) -> int:
        return self._delete_in_steps(
            "sessions",
            "(expires_at < ? OR idle_expires_at < ?"
            " OR (revoked_at IS NOT NULL AND revoked_at < ?))",
            (cutoff, cutoff, cutoff),
        )

    def _commit_wait(self) -> float:
        """How long the next commit may wait for readers."""

        beyond = self._gave_way_in_a_row - STEP_GIVE_WAY_LIMIT + 1
        if beyond <= 0:
            return STEP_COMMIT_WAIT_SECONDS
        return min(STEP_COMMIT_MAX_WAIT_SECONDS, STEP_COMMIT_WAIT_SECONDS * 2 ** beyond)

    def _commit(self, connection, wait: float = STEP_COMMIT_WAIT_SECONDS) -> tuple[float, float]:
        """Commit the step without SQLite's busy wait: try again every few
        milliseconds for at most wait seconds while readers hold the
        database, then give way (_ReadersBusy; the caller's transaction
        rolls back). Returns how long it waited and how long the commit
        itself (the writing) took."""

        connection.execute("PRAGMA busy_timeout = 0")
        diagnose = os.environ.get("NOWLERT_HOUSEKEEPING_COMMIT_DIAG") == "1"
        if diagnose:
            # DIAGNOSTIC BUILD ONLY (#747 VM-09): the journal synced on its
            # own first, so its share shows apart from the rest.
            journal_sync = self._sync_journal()
        began = time.monotonic()
        while True:
            attempt = time.monotonic()
            watchdog = None
            if diagnose:
                watchdog = threading.Timer(0.5, _dump_threads, args=(threading.get_ident(), attempt))
                watchdog.daemon = True
                watchdog.start()
            try:
                connection.execute("COMMIT")
            except sqlite3.OperationalError as error:
                text = str(error).casefold()
                if "locked" not in text and "busy" not in text:
                    raise
                if attempt - began >= wait:
                    raise _ReadersBusy(attempt - began) from None
                time.sleep(0.005)
                continue
            finally:
                if watchdog is not None:
                    watchdog.cancel()
            wrote = time.monotonic() - attempt
            if diagnose and wrote > 0.5:
                log.warning(
                    "COMMIT-DIAG slow commit %.2f s (journal sync done before it %.3f s, %d journal bytes)",
                    wrote, journal_sync, self._journal_bytes(),
                )
            return attempt - began, wrote

    def _sync_journal(self) -> float:
        """DIAGNOSTIC BUILD ONLY: fsync the open journal; returns seconds."""

        try:
            fd = os.open(f"{self.database.path}-journal", os.O_RDONLY)
        except OSError:
            return -1.0
        try:
            started = time.monotonic()
            os.fsync(fd)
            return time.monotonic() - started
        finally:
            os.close(fd)

    def _journal_bytes(self) -> int:
        """The size of the open transaction's rollback journal (0 when it
        cannot be read)."""

        try:
            return os.path.getsize(f"{self.database.path}-journal")
        except OSError:
            return 0

    def _delete_in_steps(self, table: str, condition: str, parameters: tuple) -> int:
        """Delete the rows of table matching condition, a range of rowids at
        a time in rowid order (see STEP_TARGET_SECONDS). Each step is its own
        short transaction; the only read outside them is the rowid bounds of
        the matching rows."""

        # Only the rowids of rows to delete: after a backlog is gone a run
        # does not walk the newer rows (with a budget it would never end).
        # Read once, through the timestamp's index where there is one.
        with self.database.connect() as connection:
            low, high = connection.execute(
                f"SELECT MIN(rowid), MAX(rowid) FROM {table} WHERE {condition}",
                parameters,
            ).fetchone()
        if low is None:
            return 0
        total = 0
        size = STEP_FIRST_ROWIDS
        position = int(low) - 1
        while position < int(high):
            if self._budget_left <= 0 or self.monotonic() >= self._run_ends:
                # The run's budget or time is used: the next run goes on.
                self._unfinished = True
                break
            last = min(position + size, int(high))
            try:
                with self.database.transaction() as connection:
                    # Timed from when the step has the lock: waiting for
                    # other writers is not the step's own length.
                    started = self.monotonic()
                    # Room for every page the step changes, so it never
                    # spills to the database file (and keeps readers out)
                    # before its commit.
                    connection.execute(f"PRAGMA cache_size = {-STEP_CACHE_KIB}")
                    guarded = size > STEP_MIN_ROWIDS
                    if guarded:
                        # A step that has to read its pages from a slow disk
                        # can take seconds with the write lock held: it is
                        # stopped and rolled back after
                        # STEP_MAX_STATEMENT_SECONDS, and done again in a
                        # quarter of the range. The smallest step always runs
                        # to its end, so the cleanup goes on.
                        deadline = time.monotonic() + STEP_MAX_STATEMENT_SECONDS
                        connection.set_progress_handler(
                            lambda: 1 if time.monotonic() > deadline else 0, 1000,
                        )
                    # At most STEP_MAX_DELETE_ROWS matching rows: the range
                    # ends at the last of them.
                    edge = connection.execute(
                        f"SELECT rowid FROM {table} WHERE rowid > ? AND rowid <= ? AND {condition}"
                        " ORDER BY rowid LIMIT 1 OFFSET ?",
                        (position, last, *parameters, STEP_MAX_DELETE_ROWS - 1),
                    ).fetchone()
                    if edge is not None:
                        last = int(edge[0])
                    cursor = connection.execute(
                        f"DELETE FROM {table} WHERE rowid > ? AND rowid <= ? AND {condition}",
                        (position, last, *parameters),
                    )
                    connection.set_progress_handler(None, 0)
                    deleted = max(0, int(cursor.rowcount))
                    statement = self.monotonic() - started
                    # Before the commit the journal holds a copy of every
                    # page the step changed; the commit writes them to the
                    # database file as well.
                    written = 2 * self._journal_bytes()
                    waited, wrote = self._commit(connection, self._commit_wait())
            except _ReadersBusy as busy:
                took = self.monotonic() - started
                self._budget_left -= took
                self._gave_way += 1
                self._gave_way_in_a_row += 1
                log.info(
                    "Housekeeping step on %s gave way to readers after %.2f s; done again after a pause",
                    table, busy.args[0],
                )
                # Done again smaller, so a rolled-back step wastes less, and
                # paced by the write cap too: its journal was written.
                size = max(STEP_MIN_ROWIDS, size // 4)
                self.sleep(max(
                    STEP_MIN_PAUSE_SECONDS,
                    took * STEP_PAUSE_FACTOR,
                    written / STEP_MAX_WRITE_BYTES_PER_SECOND,
                ))
                continue
            except sqlite3.OperationalError as error:
                if "interrupt" not in str(error).casefold():
                    raise
                took = self.monotonic() - started
                self._budget_left -= took
                if took > STEP_LOG_SECONDS:
                    log.warning(
                        "Housekeeping step on %s stopped after %.1f s; done again in a smaller range",
                        table, took,
                    )
                size = max(STEP_MIN_ROWIDS, size // 4)
                self.sleep(max(STEP_MIN_PAUSE_SECONDS, took * STEP_PAUSE_FACTOR))
                continue
            # With the commit: its syncs to disk cost about the same for
            # any step, so the size follows the statement alone (sized by
            # the whole step, steps shrink to a few rows each and a large
            # backlog takes hours), and the pause follows the whole step.
            took = self.monotonic() - started
            self._budget_left -= took
            self._gave_way_in_a_row = 0
            total += deleted
            position = last
            if took > STEP_LOG_SECONDS:
                log.warning(
                    "Housekeeping step on %s took %.1f s (delete %.2f s, commit %.2f s:"
                    " %.2f s waiting for readers, %.2f s writing; %d rows)",
                    table, took, statement, took - statement, waited, wrote, deleted,
                )
            if deleted:
                # Grows only after a step that deleted rows: an empty or
                # cheap range says nothing about the next one (Test
                # Engineer r6).
                size = next_step_size(size, statement)
                # A waiting writer goes first; then the pause, so readers
                # and writers always get their turn.
                self.database.yield_to_writers()
                self.sleep(max(
                    STEP_MIN_PAUSE_SECONDS,
                    took * STEP_PAUSE_FACTOR,
                    written / STEP_MAX_WRITE_BYTES_PER_SECOND,
                ))
        return total

    def _finish(self, period: str, outcome: str, removed: dict) -> None:
        # The next status counts what this run left.
        _CLEANUP_COUNTS.pop(str(self.database.path), None)
        with self.database.transaction() as connection:
            connection.execute(
                """
                UPDATE housekeeping_runs
                SET completed_at = ?, outcome = ?,
                    deliveries_deleted = ?, audit_deleted = ?,
                    backup_runs_deleted = ?, sessions_deleted = ?
                WHERE period_key = ?
                """,
                (
                    int(self.clock()),
                    outcome,
                    int(removed["deliveries_deleted"]),
                    int(removed["audit_deleted"]),
                    int(removed["backup_runs_deleted"]),
                    int(removed["sessions_deleted"]),
                    period,
                ),
            )
