"""Safe operational checks shown beside the platform audit trail."""

from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
from pathlib import Path

from storage.backup_targets import _remote_mounted


# The last SQLite integrity result (database path -> (checked_at, result)),
# shared by every HealthCheckService of this process.
_INTEGRITY_CACHE: dict[str, tuple[float, str]] = {}
_INTEGRITY_LOCK = threading.Lock()
# _integrity_result() while another request runs the check.
_CHECK_IN_PROGRESS = object()
# _integrity_result() when the check gave way to a writer that waited (the
# database was busy, #747 review r4 L1): not a fault, checked again later.
_CHECK_BUSY = object()
# One background retry per database at a time.
_RETRYING: set[str] = set()
_RETRYING_LOCK = threading.Lock()


def forget_integrity_result(database_path) -> None:
    """Drop the cached integrity result, for example after a restore
    replaced the database."""

    _INTEGRITY_CACHE.pop(str(database_path), None)


class HealthCheckService:
    # PR #733 Test Engineer P-4: the integrity check holds a database
    # connection for as long as it reads the whole file (tens of seconds on
    # a large database), and a backup's maintenance() waits for it while
    # blocking every new connection. So the result is reused for this long,
    # only one check runs at a time, and a running check gives way as soon
    # as maintenance waits (an SQLite progress handler interrupts it).
    INTEGRITY_CACHE_SECONDS = 600
    INTEGRITY_SQL = "PRAGMA quick_check"
    INTEGRITY_PROGRESS_STEPS = 10_000
    # #747: it also gives way to a writer that has waited this long. In
    # SQLite's rollback journal a writer waiting for the check to end makes
    # every new reader wait behind it; on a large cold database the check
    # runs for tens of seconds, which pushed the Audit log past the 30 s busy
    # timeout after a restart.
    INTEGRITY_WRITER_WAIT_SECONDS = 0.25
    # A check that gave way to a writer is tried again in the background
    # after this many seconds, up to INTEGRITY_RETRIES times, so it completes
    # once the database is quiet; meanwhile a passed result from the last
    # INTEGRITY_KEEP_SECONDS is still shown (#747 review r4 L1). Every backup
    # also runs a full integrity_check on its copy.
    INTEGRITY_RETRY_SECONDS = 30.0
    INTEGRITY_RETRIES = 20
    INTEGRITY_KEEP_SECONDS = 86_400

    def __init__(self, database, configuration_sync, *, clock=time.time):
        self.database = database
        self.configuration_sync = configuration_sync
        self.clock = clock

    # Background polls retry a failing mailbox every few minutes, so a single
    # failure is noise; this many in a day means synchronization is broken.
    MAILBOX_FAILURE_WINDOW_SECONDS = 24 * 3600
    MAILBOX_FAILURE_THRESHOLD = 3

    def run(self, actor=None) -> list[dict]:
        checks = [self._database(), self._configuration()]
        checks.extend(self._routing())
        checks.append(self._backup_target())
        checks.append(self._deliveries(actor))
        checks.append(self._mailbox_sync())
        for extra in (self._interrupted_restore(), self._restore_leftovers()):
            if extra is not None:
                checks.append(extra)
        return checks

    def _interrupted_restore(self):
        """Only after a start that found a restore stopped mid-swap
        (PR #734 review L1)."""

        # storage.backups imports this module: import it here.
        from storage.backups import restore_recovery

        recovery = restore_recovery(self.database.path)
        if recovery is None:
            return None
        safety_id = recovery.get("safety_id")
        if recovery.get("outcome") == "recovered":
            parts = [
                self._part("a restore was interrupted"),
                self._part("the previous state was put back"),
            ]
            if safety_id:
                parts.append(self._part("safety snapshot {0}", safety_id))
            return self._check("interrupted_restore", False, "Interrupted restore", parts, warning=True)
        if recovery.get("outcome") == "uncertain":
            # Its end was not recorded: never claim a put-back (O-7). Shown
            # until an administrator acknowledges it (item 413).
            count = int(recovery.get("count") or 1)
            parts = [
                # More than one kept-aside journal: say how many (#736 follow-up).
                self._part("{0} interrupted restores", count) if count > 1
                else self._part("a restore was interrupted"),
                self._part("the state may have changed since"),
                self._part("check it, or restore the latest safety snapshot {0}", safety_id)
                if safety_id
                else self._part("check it, or restore the latest safety snapshot"),
            ]
            check = self._check("interrupted_restore", False, "Interrupted restore", parts, warning=True)
            check["action"] = "acknowledge_uncertain_restore"
            return check
        parts = [
            self._part("a restore was interrupted"),
            self._part("the previous state could not be put back"),
            self._part("restore the latest safety snapshot {0}", safety_id)
            if safety_id
            else self._part("restore the latest safety snapshot"),
        ]
        return self._check("interrupted_restore", False, "Interrupted restore", parts)

    def _restore_leftovers(self):
        """Only while a sweep could not remove an earlier restore's
        leftovers, which can hold old secret files (Test Engineer O-5)."""

        # storage.backups imports this module: import it here.
        from storage.backups import unswept_restore_leftovers

        count = unswept_restore_leftovers(self.database.path)
        if not count:
            return None
        return self._check(
            "restore_leftovers",
            False,
            "Restore leftovers",
            [
                self._part(
                    "{0} leftover item of an earlier restore could not be removed and may hold old secret files"
                    "|{0} leftover items of an earlier restore could not be removed and may hold old secret files",
                    count,
                ),
                self._part("check the permissions of the state folder"),
            ],
            warning=True,
        )

    def _database(self):
        try:
            result = self._integrity_result()
        except Exception:
            return self._check("database", False, "SQLite integrity", "check failed")
        if result is _CHECK_IN_PROGRESS:
            return self._check(
                "database",
                False,
                "SQLite integrity",
                "database check deferred; showing again shortly",
                warning=True,
            )
        if result is _CHECK_BUSY:
            # Gave way to a waiting change: not a fault. The last passed
            # result of the day stands; without one nothing has been
            # checked, so it is not shown as healthy either: a warning that
            # says when, like a check in progress (#747 Code Reviewer r5
            # note 2).
            kept = _INTEGRITY_CACHE.get(str(self.database.path))
            if kept is not None and kept[1] == "ok" and self.clock() - kept[0] < self.INTEGRITY_KEEP_SECONDS:
                return self._check("database", True, "SQLite integrity", "Integrity check passed")
            return self._check(
                "database",
                False,
                "SQLite integrity",
                "checked later: the database was busy",
                warning=True,
            )
        if result is None:
            # Gave way to a backup, restore or credential change, and no
            # result from the last 10 minutes is known.
            return self._check(
                "database",
                False,
                "SQLite integrity",
                "deferred while a backup or restore runs",
                warning=True,
            )
        # The SQLite result is raw text: a value of a fixed template.
        return self._check(
            "database",
            result == "ok",
            "SQLite integrity",
            # A plain message, not SQLite's raw "ok" (UI walk UI-EN-30).
            "Integrity check passed" if result == "ok" else self._part("integrity check: {0}", result),
        )

    def _integrity_result(self):
        """The SQLite integrity result: one from the last 10 minutes, or a
        new check. None (deferred) when no recent result exists and the check
        gave way to maintenance; _CHECK_IN_PROGRESS when another request is
        checking."""

        key = str(self.database.path)
        cached = _INTEGRITY_CACHE.get(key)
        now = self.clock()
        if cached is not None and now - cached[0] < self.INTEGRITY_CACHE_SECONDS:
            return cached[1]
        # From here the cached result (if any) is older than the reuse window:
        # it is never presented as current, so a check that cannot run now
        # reports "deferred" (PR #733 review note 1).
        if self.database.maintenance_waiting():
            return None
        if not _INTEGRITY_LOCK.acquire(blocking=False):
            # Another request is checking right now: not a backup, so say so
            # neutrally (Code Reviewer note on #733).
            return _CHECK_IN_PROGRESS
        try:
            with self.database.connect() as connection:
                connection.set_progress_handler(
                    lambda: 1 if (
                        self.database.maintenance_waiting()
                        or self.database.writer_waiting_seconds() > self.INTEGRITY_WRITER_WAIT_SECONDS
                    ) else 0,
                    self.INTEGRITY_PROGRESS_STEPS,
                )
                try:
                    row = connection.execute(self.INTEGRITY_SQL).fetchone()
                except sqlite3.OperationalError as error:
                    if "interrupt" not in str(error).casefold():
                        raise
                    if self.database.maintenance_waiting():
                        return None
                    self._retry_later()
                    return _CHECK_BUSY
                finally:
                    connection.set_progress_handler(None, 0)
            result = str(row[0])
            _INTEGRITY_CACHE[key] = (now, result)
            return result
        finally:
            _INTEGRITY_LOCK.release()

    def _retry_later(self) -> None:
        """Run the check again in the background once the database is quiet
        (one retry thread per database)."""

        key = str(self.database.path)
        with _RETRYING_LOCK:
            if key in _RETRYING:
                return
            _RETRYING.add(key)

        def retry():
            try:
                for _attempt in range(self.INTEGRITY_RETRIES):
                    time.sleep(self.INTEGRITY_RETRY_SECONDS)
                    try:
                        result = self._integrity_result()
                    except Exception:
                        return
                    if isinstance(result, str):
                        return
            finally:
                with _RETRYING_LOCK:
                    _RETRYING.discard(key)

        threading.Thread(target=retry, name="nowlert-integrity-retry", daemon=True).start()

    def _configuration(self):
        if self.configuration_sync is None:
            return self._check("configuration", True, "Configuration", "legacy mode")
        status = self.configuration_sync.synchronize()
        if status.ready and status.errors:
            return self._check(
                "configuration",
                False,
                "Database settings",
                [self._part(error) for error in status.errors],
                warning=True,
            )
        return self._check(
            "configuration",
            status.ready,
            "Core configuration",
            "synchronized" if status.ready else [self._part(error) for error in status.errors],
        )

    def _routing(self):
        checks = []
        with self.database.connect() as connection:
            destinations = connection.execute(
                """
                SELECT id, name, output_type, enabled, secret_id, settings_json
                FROM destinations ORDER BY name_normalized
                """
            ).fetchall()
            broken_bindings = connection.execute(
                """
                SELECT DISTINCT routes.name
                FROM route_destinations
                JOIN routes ON routes.id = route_destinations.route_id
                LEFT JOIN destinations
                  ON destinations.id = route_destinations.destination_id
                WHERE routes.enabled = 1
                  AND destinations.id IS NULL
                ORDER BY routes.name_normalized
                """
            ).fetchall()
        missing = [
            str(row["name"])
            for row in destinations
            if bool(row["enabled"])
            and self._destination_requires_credentials(row)
            and row["secret_id"] is None
        ]
        checks.append(
            self._check(
                "destination_credentials",
                not missing,
                "Destination credentials",
                "available" if not missing
                else self._part("missing: {0}", ", ".join(missing[:5])),
            )
        )
        names = [str(row["name"]) for row in broken_bindings]
        checks.append(
            self._check(
                "routes",
                not names,
                "Enabled route assignments",
                "healthy" if not names
                else self._part("unavailable destination: {0}", ", ".join(names[:5])),
            )
        )
        return checks

    @staticmethod
    def _destination_requires_credentials(row) -> bool:
        output_type = str(row["output_type"] or "").strip().casefold()
        if output_type in {"discord", "teams", "slack", "webhook", "nowlert_mobile"}:
            return True
        if output_type != "email":
            return False
        try:
            settings = json.loads(str(row["settings_json"] or "{}"))
        except (TypeError, ValueError, json.JSONDecodeError):
            return True
        if not isinstance(settings, dict):
            return True
        return bool(str(settings.get("username") or "").strip())

    def _backup_target(self):
        if self.configuration_sync is None:
            return self._check("external_backup", True, "External backup", "not configured")
        settings = self.configuration_sync.backup_settings()
        schedule = str(settings.get("schedule") or "disabled").strip().casefold()
        target_id = str(settings.get("target_id") or "").strip()
        # The scheduler prefers a named backup target over the legacy
        # external path (storage/backup_scheduler.py), so health does too.
        if target_id:
            return self._scheduled_backup_target(schedule, target_id)
        if not settings.get("external_enabled"):
            if schedule != "disabled":
                return self._check(
                    "external_backup",
                    True,
                    "External backup",
                    [
                        # The schedule is part of the sentence so every
                        # language can word it; it is never a value.
                        self._part(f"{schedule} backups are kept in local state only"),
                        self._part("no external backup target is selected"),
                    ],
                )
            return self._check("external_backup", True, "External backup", "disabled")
        path = Path(settings["external_path"])
        healthy = path.is_dir() and not path.is_symlink()
        return self._check(
            "external_backup",
            healthy,
            f"{settings['external_type'].upper()} backup target",
            "mounted" if healthy else "mounted path is unavailable",
        )

    def _scheduled_backup_target(self, schedule, target_id):
        with self.database.connect() as connection:
            target = connection.execute(
                """
                SELECT name, target_type, local_path, enabled
                FROM backup_targets WHERE id = ?
                """,
                (target_id,),
            ).fetchone()
            last_run = connection.execute(
                """
                SELECT outcome FROM backup_schedule_runs
                WHERE period_key NOT LIKE 'manual:%' AND completed_at IS NOT NULL
                ORDER BY started_at DESC LIMIT 1
                """
            ).fetchone()
        if target is None:
            return self._check(
                "external_backup",
                False,
                "Backup target",
                "the selected backup target no longer exists",
            )
        target_type = str(target["target_type"] or "local").casefold()
        label = f"{target_type.upper() if target_type != 'local' else 'Local'} backup target"
        name = str(target["name"])
        # The backup target name is user data: it is passed as a value so a
        # name containing "; " or ": " stays whole. The schedule stays part of
        # the sentence.
        if schedule == "disabled":
            subject = "scheduled backups to {0} are disabled"
        else:
            subject = f"{schedule} backups to {{0}}"

        def detail(suffix=""):
            return self._part(subject + suffix, name)

        if not bool(target["enabled"]):
            return self._check(
                "external_backup",
                False,
                label,
                detail(": the target is disabled"),
                warning=True,
            )
        if target_type != "local" and not _remote_mounted(
            str(target["local_path"]), target_type
        ):
            return self._check(
                "external_backup",
                False,
                label,
                detail(": mounted path is unavailable"),
            )
        if schedule != "disabled" and last_run is not None and last_run["outcome"] == "failed":
            return self._check(
                "external_backup",
                False,
                label,
                detail(": the last scheduled backup failed"),
                warning=True,
            )
        return self._check(
            "external_backup",
            True,
            label,
            detail("" if target_type == "local" else ": mounted"),
        )

    def _mailbox_sync(self):
        since = int(self.clock()) - self.MAILBOX_FAILURE_WINDOW_SECONDS
        try:
            with self.database.connect() as connection:
                states = [
                    str(row[0])
                    for row in connection.execute(
                        "SELECT connection_state FROM email_mailboxes WHERE enabled = 1"
                    )
                ]
                failures = int(
                    connection.execute(
                        """
                        SELECT COUNT(*) FROM audit_events
                        WHERE action = 'email.mailbox.sync'
                          AND outcome = 'failed' AND created_at >= ?
                        """,
                        (since,),
                    ).fetchone()[0]
                )
        except sqlite3.Error:
            return self._check(
                "mailbox_sync",
                False,
                "Mailbox synchronization",
                "mailbox status could not be read",
                warning=True,
            )
        if not states:
            return self._check(
                "mailbox_sync", True, "Mailbox synchronization", "no mailboxes connected"
            )
        attention = sum(1 for state in states if state in {"degraded", "error"})
        repeated = failures >= self.MAILBOX_FAILURE_THRESHOLD
        parts = []
        if attention:
            parts.append(
                self._part("{1} of {0} mailbox cannot synchronize|{1} of {0} mailboxes cannot synchronize", len(states), attention)
            )
            parts.append(self._part("reconnect them under Email Alerts"))
        if failures and (attention or repeated):
            parts.append(
                self._part("{0} failed synchronization in the last 24 hours|{0} failed synchronizations in the last 24 hours", failures)
            )
        if attention or repeated:
            return self._check(
                "mailbox_sync",
                False,
                "Mailbox synchronization",
                parts,
                warning=True,
            )
        detail = [self._part("{0} mailbox synchronizing|{0} mailboxes synchronizing", len(states))]
        if failures:
            detail.append(
                self._part("{0} failed attempt in the last 24 hours|{0} failed attempts in the last 24 hours", failures)
            )
        return self._check("mailbox_sync", True, "Mailbox synchronization", detail)

    RECENT_DELIVERY_LIMIT = 3

    def _deliveries(self, actor=None):
        """Recent delivery failures, named so the viewer can act on them.

        Failures to destinations the viewer can see (its own and shared ones)
        are listed by destination. An administrator also gets a part with the
        total of failures to other accounts' private destinations, because
        those deliveries do not appear in the administrator's own Delivery
        history, followed by a part listing their owners, and a part for
        failures to deleted destinations. A regular user is not told about
        other accounts' private destinations or deleted ones. Without a viewer
        every destination counts as visible: the three with the most failures
        are named, the others counted, and failures to deleted destinations
        are reported.
        """

        since = int(self.clock()) - 3600
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT attempts.destination_id AS destination_id,
                       destinations.name AS name,
                       destinations.owner_user_id AS owner_id,
                       destinations.shared AS shared,
                       users.username AS owner,
                       COUNT(*) AS failures
                FROM delivery_attempts AS attempts
                LEFT JOIN destinations ON destinations.id = attempts.destination_id
                LEFT JOIN users ON users.id = destinations.owner_user_id
                WHERE attempts.created_at >= ? AND attempts.outcome = 'failed'
                GROUP BY attempts.destination_id
                ORDER BY failures DESC, name
                """,
                (since,),
            ).fetchall()
        # Each part is translated on its own and shown on its own line; only
        # names and numbers are inserted. The first part and the owners part
        # end with a list, the others are whole sentences.
        visible = []
        hidden = {}
        hidden_total = 0
        deleted = 0
        for row in rows:
            count = int(row["failures"])
            if row["name"] is None:
                deleted += count
                continue
            name = str(row["name"])
            mine = actor is not None and str(row["owner_id"] or "") == str(actor.user_id)
            if actor is None or mine or bool(row["shared"]):
                visible.append((name, count))
                continue
            hidden_total += count
            if row["owner"] is not None:
                owner = str(row["owner"])
                hidden[owner] = hidden.get(owner, 0) + count
        administrator = actor is None or actor.is_admin
        parts = []
        if visible:
            total = sum(count for _name, count in visible)
            listed = ", ".join(
                f"{name} ({count})" for name, count in visible[: self.RECENT_DELIVERY_LIMIT]
            )
            parts.append(
                self._part("{0} failed attempt in the last hour: {1}|{0} failed attempts in the last hour: {1}", total, listed)
            )
            more = len(visible) - self.RECENT_DELIVERY_LIMIT
            if more > 0:
                parts.append(self._part("{0} more destination with failed attempts|{0} more destinations with failed attempts", more))
        if hidden_total and administrator:
            parts.append(
                self._part(
                    "{0} failed attempt to other accounts' private destinations, "
                    "which your Delivery history does not show"
                    "|{0} failed attempts to other accounts' private destinations, "
                    "which your Delivery history does not show",
                    hidden_total,
                )
            )
            if hidden:
                owners = ", ".join(f"{owner} ({count})" for owner, count in sorted(hidden.items()))
                parts.append(self._part("owners: {0}", owners))
        if deleted and administrator:
            parts.append(self._part("{0} failed attempt to deleted destinations|{0} failed attempts to deleted destinations", deleted))
        return self._check(
            "recent_delivery",
            not parts,
            "Recent delivery failures",
            parts if parts else "none in the last hour",
            warning=True,
        )

    # detail is cut to DETAIL_LIMIT characters; detail_parts follows the same
    # limit so the structured form never grows past what detail shows.
    DETAIL_LIMIT = 500
    MAXIMUM_DETAIL_PARTS = 16

    @staticmethod
    def _part(message, *values):
        """One detail part: a fixed English template and its raw values.

        The template uses {0}, {1}… for the values and is translated by the
        WebUI; values (names, numbers, server text) are never translated.
        """

        limit = HealthCheckService.DETAIL_LIMIT
        return {
            "message": str(message),
            "values": [str(value)[:limit] for value in values],
        }

    @staticmethod
    def _english(part) -> str:
        """The English text of a detail part. A plural message ("{0} item|{0}
        items") takes its form for the count in its first value (the WebUI
        chooses each language's own form; Gate 2 walk L-5)."""

        message = part["message"]
        values = part["values"]
        if values and re.fullmatch(r"[^|]*\{\d+\}[^|]*\|[^|]*\{\d+\}[^|]*", message):
            one, other = message.split("|")
            message = one if str(values[0]).strip() == "1" else other
        return message.format(*values) if values else message

    @staticmethod
    def _check(key, healthy, name, detail, warning=False):
        # detail is a plain fixed message, one part, or a list of parts.
        # detail_parts is authoritative; detail keeps the earlier string joined
        # with "; " for API compatibility.
        if isinstance(detail, str):
            parts = [HealthCheckService._part(detail)]
        elif isinstance(detail, dict):
            parts = [detail]
        else:
            parts = list(detail)
        # Keep only the parts that start inside detail's first DETAIL_LIMIT
        # characters, and at most MAXIMUM_DETAIL_PARTS of them.
        kept = []
        rendered = []
        length = 0
        for part in parts[: HealthCheckService.MAXIMUM_DETAIL_PARTS]:
            if kept and length >= HealthCheckService.DETAIL_LIMIT:
                break
            text = HealthCheckService._english(part)
            length += len(text) + (2 if kept else 0)
            kept.append(part)
            rendered.append(text)
        return {
            "key": key,
            "name": name,
            "status": "healthy" if healthy else "warning" if warning else "error",
            "detail": "; ".join(rendered)[: HealthCheckService.DETAIL_LIMIT],
            "detail_parts": kept,
        }
