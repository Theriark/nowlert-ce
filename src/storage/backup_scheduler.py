"""Privilege-free scheduled backups to local and host-mounted storage."""

from __future__ import annotations

import logging
import sqlite3
import threading
import time
import uuid

from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from storage.background import keep_running
from storage.backups import StateBackupStore
from storage.backup_targets import BackupTargetStore
from storage.ownership import Actor


# Backups this process is running (period keys), shared by every scheduler
# instance (main.py's loop and the API's manual backups). A run row without
# completed_at that is not listed here was left by a crash or restart: it is
# closed as "interrupted" instead of blocking every later backup.
_ACTIVE_RUNS: set[str] = set()
_ACTIVE_RUNS_LOCK = threading.Lock()
INTERRUPTED_OUTCOME = "interrupted"
# How often one period's scheduled backup is started again after a restart
# interrupted it.
INTERRUPTED_RETRIES = 2

log = logging.getLogger("nowlert")


class BackupScheduler:
    def __init__(
        self,
        database,
        configuration,
        *,
        config_path=None,
        clock=time.time,
        interval=30,
    ):
        self.database = database
        self.configuration = configuration
        self.clock = clock
        self.interval = max(5, int(interval))
        self.store = StateBackupStore(database, config_path=config_path)
        self.targets = BackupTargetStore(database, configuration)
        self._stop = threading.Event()
        self._thread = None

    def start(self) -> None:
        if self._thread is not None:
            return
        # Nothing runs yet in this process: every open run row is left over
        # from before a crash or restart. If the database is busy now, the
        # loop does it on its first tick instead of the start failing (#747
        # r4 H-1).
        try:
            self.close_interrupted_runs()
            self._closed_interrupted = True
        except Exception as error:
            self._closed_interrupted = False
            log.error(
                "Scheduled backups could not close interrupted runs yet (%s)",
                type(error).__name__,
            )
        self._thread = threading.Thread(
            target=self._run,
            name="nowlert-backups",
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
        self._thread = None

    def run_due(self, now: float | None = None) -> dict | None:
        reload_configuration = getattr(self.configuration, "reload", None)
        if callable(reload_configuration):
            try:
                reload_configuration()
            except Exception:
                return None
        values = self.configuration.get("platform", "backups", default={}) or {}
        if not isinstance(values, dict):
            return None
        schedule = str(values.get("schedule") or "disabled").casefold()
        if schedule == "disabled":
            return None
        try:
            zone = ZoneInfo(
                str(
                    self.configuration.get(
                        "presentation", "timezone", default="Europe/Lisbon"
                    )
                    or "Europe/Lisbon"
                )
            )
        except (ValueError, ZoneInfoNotFoundError):
            zone = ZoneInfo("UTC")
        current = datetime.fromtimestamp(self.clock() if now is None else now, zone)
        hour, minute = (int(part) for part in str(values.get("time") or "02:00").split(":"))
        if (current.hour, current.minute) < (hour, minute):
            return None
        if schedule == "weekly" and current.weekday() != int(values.get("weekday", 0)):
            return None
        if schedule == "monthly" and current.day != int(values.get("day", 1)):
            return None
        period = self._period(schedule, current)
        started_at = int(self.clock() if now is None else now)
        try:
            # Database first, then the lock (the lock-order rule): the row is
            # inserted and registered as running in one step, so a manual
            # backup never takes it for a stale row.
            with self.database.connect(), _ACTIVE_RUNS_LOCK:
                with self.database.transaction() as connection:
                    self._free_interrupted_slot(connection, period)
                    connection.execute(
                        "INSERT INTO backup_schedule_runs(period_key, started_at) VALUES (?, ?)",
                        (period, started_at),
                    )
                _ACTIVE_RUNS.add(period)
        except sqlite3.IntegrityError:
            return None
        try:
            # Inside the try: if this lookup fails, the run is still finished
            # and unregistered, so it cannot block manual backups (PR #733
            # review note 1).
            actor = self._administrator()
            if actor is None:
                self._finish(period, "skipped_no_administrator", None, None)
                return {"period": period, "outcome": "skipped_no_administrator"}
            backup = self.store.create(actor, run_period=period)
            external_path = None
            target_id = str(values.get("target_id") or "")
            if target_id:
                target = self.targets.get(actor, target_id)
                destination = self.targets.ensure_ready(actor, target)
                external_path = str(self.store.mirror(actor, backup.id, str(destination)))
            elif values.get("external_enabled") is True:
                external_path = str(
                    self.store.mirror(actor, backup.id, str(values.get("external_path") or ""))
                )
            self._finish(period, "success", backup.id, external_path)
            return {
                "period": period,
                "outcome": "success",
                "backup_id": backup.id,
                "external_path": external_path,
            }
        except Exception:
            self._finish(period, "failed", None, None)
            return {"period": period, "outcome": "failed"}

    def run_now(self, actor: Actor, target_id: str | None = None) -> dict:
        """Run one non-overlapping manual backup against the selected target."""

        period = f"manual:{uuid.uuid4().hex}"
        started_at = int(self.clock())
        with self.database.connect(), _ACTIVE_RUNS_LOCK:
            with self.database.transaction() as connection:
                open_runs = [
                    str(row["period_key"])
                    for row in connection.execute(
                        "SELECT period_key FROM backup_schedule_runs WHERE completed_at IS NULL"
                    ).fetchall()
                ]
                if any(key in _ACTIVE_RUNS for key in open_runs):
                    raise ValueError("another backup is already running")
                # Open rows no backup in this process is running: left by a
                # crash or restart, so they no longer block (TE P-3).
                self._mark_interrupted(connection, open_runs)
                connection.execute(
                    "INSERT INTO backup_schedule_runs(period_key, started_at) VALUES (?, ?)",
                    (period, started_at),
                )
            _ACTIVE_RUNS.add(period)
        try:
            backup = self.store.create(actor, run_period=period)
            external_path = None
            selected = str(target_id or "")
            if selected:
                target = self.targets.get(actor, selected)
                destination = self.targets.ensure_ready(actor, target)
                external_path = str(self.store.mirror(actor, backup.id, str(destination)))
            self._finish(period, "success", backup.id, external_path)
            return {
                "period": period,
                "outcome": "success",
                "backup_id": backup.id,
                "external_path": external_path,
            }
        except Exception as error:
            self._finish(period, "failed", None, None)
            raise RuntimeError("manual backup failed") from error

    def last_run(self) -> dict | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM backup_schedule_runs ORDER BY started_at DESC LIMIT 1"
            ).fetchone()
        return dict(row) if row is not None else None

    def _run(self) -> None:
        keep_running("Scheduled backups", self._stop, self.interval, self._tick)

    def _tick(self) -> None:
        if not getattr(self, "_closed_interrupted", True):
            self.close_interrupted_runs()
            self._closed_interrupted = True
        self.run_due()

    def _administrator(self) -> Actor | None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT id FROM users
                WHERE role = 'admin' AND enabled = 1
                ORDER BY created_at, id LIMIT 1
                """
            ).fetchone()
        return Actor(str(row["id"]), "admin") if row is not None else None

    def _finish(self, period, outcome, backup_id, external_path) -> None:
        try:
            with self.database.transaction() as connection:
                connection.execute(
                    """
                    UPDATE backup_schedule_runs
                    SET completed_at = ?, outcome = ?, backup_id = ?, external_path = ?
                    WHERE period_key = ?
                    """,
                    (int(self.clock()), outcome, backup_id, external_path, period),
                )
        finally:
            with _ACTIVE_RUNS_LOCK:
                _ACTIVE_RUNS.discard(period)

    def close_interrupted_runs(self) -> int:
        """Close open run rows that no backup in this process is running
        (left by a crash or restart) as "interrupted". Returns how many."""

        with self.database.connect(), _ACTIVE_RUNS_LOCK:
            with self.database.transaction() as connection:
                open_runs = [
                    str(row["period_key"])
                    for row in connection.execute(
                        "SELECT period_key FROM backup_schedule_runs WHERE completed_at IS NULL"
                    ).fetchall()
                    if str(row["period_key"]) not in _ACTIVE_RUNS
                ]
                self._mark_interrupted(connection, open_runs)
        return len(open_runs)

    def _free_interrupted_slot(self, connection, period: str) -> None:
        """A scheduled run that a restart interrupted did not make this
        period's backup: its row is kept under another key, so the backup
        runs again now (#747 Test Engineer r4 H-1). At most
        INTERRUPTED_RETRIES times, so a backup that itself brings the
        process down does not run at every start."""

        row = connection.execute(
            "SELECT outcome FROM backup_schedule_runs WHERE period_key = ?",
            (period,),
        ).fetchone()
        if row is None or row["outcome"] != INTERRUPTED_OUTCOME:
            return
        prefix = f"{period}:interrupted:"
        retried = connection.execute(
            """
            SELECT COUNT(*) FROM backup_schedule_runs
            WHERE substr(period_key, 1, ?) = ?
            """,
            (len(prefix), prefix),
        ).fetchone()[0]
        if int(retried) >= INTERRUPTED_RETRIES:
            return
        connection.execute(
            "UPDATE backup_schedule_runs SET period_key = ? WHERE period_key = ?",
            (f"{prefix}{uuid.uuid4().hex[:12]}", period),
        )

    def _mark_interrupted(self, connection, periods) -> None:
        for period in periods:
            if period in _ACTIVE_RUNS:
                continue
            connection.execute(
                """
                UPDATE backup_schedule_runs SET completed_at = ?, outcome = ?
                WHERE period_key = ? AND completed_at IS NULL
                """,
                (int(self.clock()), INTERRUPTED_OUTCOME, period),
            )

    @staticmethod
    def _period(schedule: str, current: datetime) -> str:
        if schedule == "daily":
            return f"daily:{current:%Y-%m-%d}"
        if schedule == "weekly":
            year, week, _weekday = current.isocalendar()
            return f"weekly:{year}-W{week:02d}"
        return f"monthly:{current:%Y-%m}"
