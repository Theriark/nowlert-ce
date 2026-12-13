"""Database-backed, secret-safe audit events for v2 platform operations."""

from __future__ import annotations

import json
import re
import time

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Callable

from storage.database import Database
from storage.ownership import Actor
from storage.sanitize import sanitize_text
from storage.validation import normalized_identifier


_SENSITIVE_KEY = re.compile(
    r"(?i)(authorization|cookie|password|secret|token|webhook|api[_-]?key)"
)
# Details whose name looks sensitive but that only count or flag credentials
# (a recovery snapshot's number of credential files, whether an export held
# credentials, how many legacy tokens a migration imported). A number or
# yes/no is kept; any other value is withheld.
_CREDENTIAL_COUNT_KEYS = frozenset({"secret_files", "secrets_exported", "tokens_imported"})


# The actor kept in every event's details (AuditEventStore.write).
AUDIT_ACTOR_KEYS = frozenset({"actor_user_id", "actor_username"})
# The request context of an API request (request_scope). Reserved whether or
# not a request sets each one: a caller's details never use these keys.
AUDIT_REQUEST_KEYS = frozenset({"request_method", "request_path", "request_client", "request_user_agent"})


# The stored values a search can match by their shown label (SRCH-I18N-1):
# the query key the WebUI sends and the SQL that matches its values. A
# reason and a destination type are read from their own detail key, so a
# label never matches the stored target of a private-network event.
# CASE, because SQLite may evaluate json_extract before json_valid.
_AUDIT_CODE = (
    "(CASE WHEN json_valid(details_json)"
    " THEN lower(COALESCE(json_extract(details_json, '$.code'),"
    " json_extract(details_json, '$.error_code'))) END)"
)
# A failed mailbox authorization records "oauth_<provider code>", shown as
# one message: for it the WebUI sends this fixed marker, matched as a prefix.
# Every other label_code value is an exact match.
AUDIT_CODE_PREFIXES = {"oauth_*": "oauth\\_%"}

AUDIT_LABEL_FIELDS = {
    "label_action": "lower(action) IN ({})",
    "label_outcome": "lower(outcome) IN ({})",
    "label_resource_type": "lower(resource_type) IN ({})",
    "label_resource_id": "lower(resource_id) IN ({})",
    "label_reason": (
        "(CASE WHEN json_valid(details_json)"
        " THEN lower(json_extract(details_json, '$.reason')) END) IN ({})"
    ),
    "label_output_type": (
        "(CASE WHEN json_valid(details_json)"
        " THEN lower(json_extract(details_json, '$.output_type')) END) IN ({})"
    ),
    # The fixed values the Audit details show by name.
    "label_role": (
        "(CASE WHEN json_valid(details_json)"
        " THEN lower(json_extract(details_json, '$.role')) END) IN ({})"
    ),
    "label_kind": (
        "(CASE WHEN json_valid(details_json)"
        " THEN lower(json_extract(details_json, '$.kind')) END) IN ({})"
    ),
    "label_type": (
        "(CASE WHEN json_valid(details_json)"
        " THEN lower(json_extract(details_json, '$.type')) END) IN ({})"
    ),
    "label_code": _AUDIT_CODE + " IN ({})",
    "label_source": (
        "(CASE WHEN json_valid(details_json)"
        " THEN lower(json_extract(details_json, '$.source')) END) IN ({})"
    ),
    "label_namespace": (
        "(CASE WHEN json_valid(details_json)"
        " THEN lower(json_extract(details_json, '$.namespace')) END) IN ({})"
    ),
    "label_provider": (
        "(CASE WHEN json_valid(details_json)"
        " THEN lower(json_extract(details_json, '$.provider')) END) IN ({})"
    ),
    "label_key": (
        "(CASE WHEN json_valid(details_json)"
        " THEN lower(json_extract(details_json, '$.key')) END) IN ({})"
    ),
}


@dataclass(frozen=True)
class AuditEvent:
    id: int
    actor_user_id: str | None
    action: str
    resource_type: str
    resource_id: str | None
    outcome: str
    details: dict
    created_at: int


class AuditEventStore:
    def __init__(
        self,
        database: Database,
        *,
        clock: Callable[[], float] = time.time,
    ):
        self.database = database
        self.clock = clock
        self._request_context = ContextVar(
            f"nowlert_audit_request_context_{id(self)}",
            default=None,
        )

    @contextmanager
    def request_scope(
        self,
        *,
        method: str,
        path: str,
        client: str,
        user_agent: str = "",
    ):
        """Attach bounded, non-secret HTTP context to audit writes in one request."""

        safe_path = str(path or "").split("?", 1)[0]
        context = {
            "request_method": sanitize_text(method)[:16].upper(),
            "request_path": sanitize_text(safe_path)[:256],
            "request_client": sanitize_text(client)[:128],
        }
        if user_agent:
            context["request_user_agent"] = sanitize_text(user_agent)[:256]
        token = self._request_context.set(context)
        try:
            yield
        finally:
            self._request_context.reset(token)

    def write(
        self,
        actor: Actor | None,
        action: str,
        resource_type: str,
        resource_id: str | None,
        outcome: str,
        details: dict | None = None,
    ) -> int:
        _action, normalized_action = normalized_identifier(
            action,
            "audit action",
            maximum=64,
        )
        _resource, normalized_resource = normalized_identifier(
            resource_type,
            "audit resource type",
            maximum=64,
        )
        _outcome, normalized_outcome = normalized_identifier(
            outcome,
            "audit outcome",
            maximum=32,
        )
        supplied_details = {} if details is None else details
        if not isinstance(supplied_details, dict):
            raise ValueError("audit details must be an object")
        request_context = self._request_context.get() or {}
        now = int(self.clock())
        with self.database.transaction() as connection:
            # The actor as it was, kept in the event: deleting a user clears
            # actor_user_id (ON DELETE SET NULL), and the event still names
            # who did it. The 32-key cap keeps the first
            # keys: the actor, then the request context, then the caller's
            # details; a caller's details cannot set
            # the actor or request keys.
            actor_snapshot = {}
            if actor is not None and actor.user_id:
                row = connection.execute(
                    "SELECT username FROM users WHERE id = ?", (actor.user_id,)
                ).fetchone()
                actor_snapshot["actor_user_id"] = str(actor.user_id)
                if row is not None and row["username"]:
                    actor_snapshot["actor_username"] = str(row["username"])
            reserved = AUDIT_ACTOR_KEYS | AUDIT_REQUEST_KEYS
            safe_details = self._safe_details({
                **actor_snapshot,
                **request_context,
                **{
                    key: value for key, value in supplied_details.items()
                    if str(key) not in reserved
                },
            })
            cursor = connection.execute(
                """
                INSERT INTO audit_events(
                    actor_user_id, action, resource_type, resource_id,
                    outcome, details_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    actor.user_id if actor else None,
                    normalized_action,
                    normalized_resource,
                    str(resource_id)[:128] if resource_id else None,
                    normalized_outcome,
                    json.dumps(safe_details, sort_keys=True, separators=(",", ":")),
                    now,
                ),
            )
        return int(cursor.lastrowid)

    # A free-text search reads every event in its range (instr over the
    # details); at about 900k events that is a few seconds. It runs as one
    # short statement per window of this many event IDs, so the database's
    # shared lock is released between windows: a writer waiting to commit
    # gets in, and no request waits behind a search for longer than one
    # window (the rollback journal blocks new readers while a writer
    # waits).
    SEARCH_WINDOW = 25_000

    def _windows(self, connection, filters: dict, descending: bool):
        """The (first, last) ID windows a search reads, in reading order;
        one window covering everything when nothing is searched."""

        if not filters.get("search"):
            return [(None, None)]
        low, high = connection.execute("SELECT MIN(id), MAX(id) FROM audit_events").fetchone()
        if low is None:
            return []
        windows = [(start, min(start + self.SEARCH_WINDOW - 1, high))
                   for start in range(int(low), int(high) + 1, self.SEARCH_WINDOW)]
        return list(reversed(windows)) if descending else windows

    @staticmethod
    def _within(where: str, parameters, window):
        first, last = window
        if first is None:
            return where, list(parameters)
        return f"{where} AND id BETWEEN ? AND ?", [*parameters, first, last]

    def list_visible(
        self, actor: Actor, limit: int = 100, offset: int = 0, **filters
    ) -> list[AuditEvent]:
        bounded = max(1, min(int(limit), 500))
        bounded_offset = max(0, int(offset))
        where, parameters = self._query_where(actor, filters)
        direction = "ASC" if filters.get("sort") == "oldest" else "DESC"
        with self.database.connect() as connection:
            if not filters.get("search"):
                rows = connection.execute(
                    f"SELECT * FROM audit_events WHERE {where} ORDER BY id {direction} LIMIT ? OFFSET ?",
                    (*parameters, bounded, bounded_offset),
                ).fetchall()
                return [self._event(row) for row in rows]
            # A search: window by window, in the page's order, until the page
            # and the events before it are found.
            wanted = bounded_offset + bounded
            rows: list = []
            for window in self._windows(connection, filters, direction == "DESC"):
                clause, values = self._within(where, parameters, window)
                rows.extend(connection.execute(
                    f"SELECT * FROM audit_events WHERE {clause} ORDER BY id {direction} LIMIT ?",
                    (*values, wanted - len(rows)),
                ).fetchall())
                if len(rows) >= wanted:
                    break
        return [self._event(row) for row in rows[bounded_offset:wanted]]

    # The visible events as signed parts whose counts add up to the visible
    # count: a store whose visibility is a costly per-row rule can
    # count most rows through an index and apply the rule to the rest.
    @classmethod
    def _visible_parts(cls, actor: Actor) -> list[tuple[str, tuple, int]]:
        visibility, parameters = cls._visibility(actor)
        return [(visibility, tuple(parameters), 1)]

    # The visible events as parts that together cover them (for EXISTS).
    @classmethod
    def _visible_exists_parts(cls, actor: Actor) -> list[tuple[str, tuple]]:
        visibility, parameters = cls._visibility(actor)
        return [(visibility, tuple(parameters))]

    def count_visible(self, actor: Actor, **filters) -> int:
        where, parameters = self._filter_where(filters)
        with self.database.connect() as connection:
            return sum(
                self._count_visible(connection, actor, *self._within(where, parameters, window))
                for window in self._windows(connection, filters, False)
            )

    def _count_visible(self, connection, actor: Actor, where: str, parameters) -> int:
        """The visible events matching where (a filter clause)."""
        total = 0
        for clause, part_parameters, sign in self._visible_parts(actor):
            row = connection.execute(
                f"SELECT COUNT(*) FROM audit_events WHERE ({clause}) AND {where}",
                (*part_parameters, *parameters),
            ).fetchone()
            total += sign * int(row[0] or 0)
        return total

    def filter_options(self, actor: Actor) -> dict:
        fields = (
            ("actions", "action"), ("outcomes", "outcome"),
            # So the WebUI can find the resource types whose label matches
            # a search (SRCH-I18N-1).
            ("resource_types", "resource_type"),
        )
        with self.database.connect() as connection:
            if not actor.is_admin:
                # A user's own events, through the actor index (schema 20).
                where, parameters = self._query_where(actor, {})
                return {
                    key: sorted(row[0] for row in connection.execute(
                        f"SELECT DISTINCT {field} FROM audit_events WHERE {where} AND {field} != ''",
                        parameters,
                    ))
                    for key, field in fields
                }
            parts = self._visible_exists_parts(actor)
            options = {}
            for key, field in fields:
                # Step from one value to the next through the field's index
                # (one lookup per distinct value, schema 20), then
                # keep a value only when a visible event has it.
                values = [row[0] for row in connection.execute(
                    f"""
                    WITH RECURSIVE value(item) AS (
                        SELECT MIN({field}) FROM audit_events WHERE {field} > ''
                        UNION ALL
                        SELECT (SELECT MIN({field}) FROM audit_events WHERE {field} > value.item)
                        FROM value WHERE value.item IS NOT NULL
                    )
                    SELECT item FROM value WHERE item IS NOT NULL
                    """
                )]
                if parts != [("1", ())]:
                    values = [
                        value for value in values
                        if any(
                            connection.execute(
                                f"SELECT 1 FROM audit_events WHERE {field} = ? AND ({clause}) LIMIT 1",
                                (value, *part_parameters),
                            ).fetchone()
                            for clause, part_parameters in parts
                        )
                    ]
                options[key] = sorted(values)
            return options

    @classmethod
    def _query_where(cls, actor: Actor, filters: dict) -> tuple[str, list]:
        visibility, visibility_parameters = cls._visibility(actor)
        where, parameters = cls._filter_where(filters)
        return f"({visibility}) AND {where}", [*visibility_parameters, *parameters]

    @classmethod
    def _filter_where(cls, filters: dict) -> tuple[str, list]:
        """The filters of a query (action, outcome, range, search), without
        the visibility clause."""
        clauses = ["1"]
        parameters: list = []
        for field in ("action", "outcome"):
            if filters.get(field):
                clauses.append(f"{field} = ?")
                parameters.append(filters[field])
        if filters.get("category") == "account":
            # Sign-ins, sessions and user changes, so mailbox or health noise
            # never pushes them out of the Users page activity list.
            clauses.append(
                "(action LIKE 'session.%' OR action LIKE 'user.%'"
                " OR resource_type IN ('user', 'session'))"
            )
        if filters.get("since") is not None:
            clauses.append("created_at >= ?")
            parameters.append(int(filters["since"]))
        if filters.get("until") is not None:
            clauses.append("created_at <= ?")
            parameters.append(int(filters["until"]))
        if filters.get("search"):
            fields = (
                "action", "resource_type", "resource_id", "outcome",
                # Private-network approvals and withdrawals never show their
                # stored target (host:port) for another owner's destination,
                # so search must not match it either: repeated searches could
                # otherwise rebuild it. For these two
                # actions the target is never searched.
                "(CASE WHEN action IN ('destination.approve_private_network',"
                " 'destination.withdraw_private_network')"
                " THEN CASE WHEN json_valid(details_json)"
                " THEN json_remove(details_json, '$.target') ELSE '' END"
                " ELSE details_json END)",
                "actor_user_id",
                "(SELECT username FROM users WHERE users.id = audit_events.actor_user_id)",
            )
            matches = [
                f"instr(lower(COALESCE({field}, '')), lower(?)) > 0" for field in fields
            ]
            parameters.extend([filters["search"]] * len(fields))
            # Stored values whose translated label, as the WebUI shows it,
            # contains the search (SRCH-I18N-1). Each is compared with one
            # field only, never with a private-network target.
            for key, field in AUDIT_LABEL_FIELDS.items():
                values = [str(value).lower() for value in filters.get(key) or ()]
                if key == "label_code":
                    for marker in sorted({value for value in values if value in AUDIT_CODE_PREFIXES}):
                        matches.append(_AUDIT_CODE + " LIKE ? ESCAPE '\\'")
                        parameters.append(AUDIT_CODE_PREFIXES[marker])
                    values = [value for value in values if value not in AUDIT_CODE_PREFIXES]
                if values:
                    matches.append(field.format(", ".join("?" for _ in values)))
                    parameters.extend(values)
            clauses.append("(" + " OR ".join(matches) + ")")
        return " AND ".join(clauses), parameters

    @staticmethod
    def _visibility(actor: Actor) -> tuple[str, tuple]:
        return ("1", ()) if actor.is_admin else ("actor_user_id = ?", (actor.user_id,))

    def newest_visible_id(self, actor: Actor) -> int:
        """The newest event the actor may see (0 when there is none): never
        a hint of events the actor cannot see. Read newest first, so it
        usually stops at the first event."""

        visibility, parameters = self._visibility(actor)
        with self.database.connect() as connection:
            row = connection.execute(
                f"SELECT id FROM audit_events WHERE {visibility} ORDER BY id DESC LIMIT 1", parameters,
            ).fetchone()
        return int(row[0]) if row else 0

    # The list's ranges in days. The summary's tiles count the "7d" range.
    RANGE_DAYS = {"1d": 1, "7d": 7, "30d": 30}
    SUMMARY_RANGE = "7d"

    def window(self, history_range: str = SUMMARY_RANGE, until: int | None = None) -> dict:
        """The events a range covers: created_at from since to until, both
        included. until is now (the store's clock) unless given, so a list
        and a summary asked for the same until count the same events.
        "all" has no lower bound, and no upper bound unless until is given."""

        if history_range == "all":
            return {"range": "all", "since": None, "until": None if until is None else int(until)}
        end = int(self.clock()) if until is None else int(until)
        return {"range": history_range, "since": end - self.RANGE_DAYS[history_range] * 86400, "until": end}

    def summary_visible(self, actor: Actor, until: int | None = None) -> dict:
        """Return fixed-size all-time totals and two adjacent seven-day
        windows ending at until (now by default). The current window is
        exactly window("7d", until): the events the list shows for
        range=7d with the same until."""
        window = self.window(self.SUMMARY_RANGE, until)
        now = window["until"]
        current_start = window["since"]
        previous_start = now - 14 * 86400
        result = {"total": 0, "current": dict.fromkeys(("success", "warning", "failed", "other"), 0),
                  "previous": dict.fromkeys(("success", "warning", "failed", "other"), 0)}
        with self.database.connect() as connection:
            # Per visible part, the total is one count and the two windows
            # read only the last 14 days through the (created_at, outcome) or
            # (resource_type, created_at, outcome) index (schema 20),
            # instead of grouping every event.
            result["total"] = self._count_visible(connection, actor, "1", [])
            for clause, parameters, sign in self._visible_parts(actor):
                rows = connection.execute(
                    f"""
                    SELECT CASE
                        WHEN created_at >= ? AND created_at < ? THEN 'current'
                        WHEN created_at >= ? AND created_at < ? THEN 'previous'
                        ELSE 'outside' END AS period,
                        CASE
                        WHEN lower(outcome) IN ('success','ok','healthy','delivered','accepted','completed') THEN 'success'
                        WHEN lower(outcome) IN ('warning','warn','pending','retrying') THEN 'warning'
                        WHEN lower(outcome) IN ('failed','failure','error','denied','invalid') THEN 'failed'
                        ELSE 'other' END AS bucket,
                        COUNT(*) AS count
                    FROM audit_events
                    WHERE ({clause}) AND created_at >= ? AND created_at < ?
                    GROUP BY period, bucket
                    """,
                    (current_start, now + 1, previous_start, current_start, *parameters, previous_start, now + 1),
                ).fetchall()
                for row in rows:
                    if row["period"] in {"current", "previous"}:
                        result[row["period"]][row["bucket"]] += sign * int(row["count"])
        return result

    @classmethod
    def _safe_details(cls, details: dict) -> dict:
        if not isinstance(details, dict):
            raise ValueError("audit details must be an object")
        safe = {}
        for key, value in list(details.items())[:32]:
            label = str(key)[:64]
            if label in _CREDENTIAL_COUNT_KEYS and isinstance(value, (bool, int)):
                safe[label] = value
            elif _SENSITIVE_KEY.search(label):
                safe[label] = "<redacted>"
            elif isinstance(value, bool) or value is None:
                safe[label] = value
            elif isinstance(value, (int, float)):
                safe[label] = value
            elif isinstance(value, (list, tuple)):
                safe[label] = [sanitize_text(item)[:128] for item in value[:32]]
            else:
                safe[label] = sanitize_text(value)[:256]
        return safe

    @staticmethod
    def _event(row) -> AuditEvent:
        return AuditEvent(
            id=int(row["id"]),
            actor_user_id=(
                str(row["actor_user_id"])
                if row["actor_user_id"] is not None
                else None
            ),
            action=str(row["action"]),
            resource_type=str(row["resource_type"]),
            resource_id=(
                str(row["resource_id"]) if row["resource_id"] is not None else None
            ),
            outcome=str(row["outcome"]),
            details=json.loads(str(row["details_json"])),
            created_at=int(row["created_at"]),
        )
