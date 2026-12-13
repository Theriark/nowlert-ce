"""Destination-specific visibility and delegated management for the WebUI platform."""

from __future__ import annotations

import json
import logging
import threading
import time

from dataclasses import replace

from integrations.catalog import canonical_source, infer_input_type, route_options
from models import Notification
from storage.audit_events import AuditEventStore
from storage.delivery import DeliveryHistoryStore
from storage.destinations import (
    DeliveryDestination,
    DestinationStore,
    destination_exists,
    private_network_escalation,
)
from storage.filtering import RoutingOnlyRouteStore
from storage.filtering_toggle import DestinationFilterStore as ToggleDestinationFilterStore
from storage.ownership import Actor, OwnershipPolicy
from storage.route_destinations import RouteDestinationCandidate, RouteDestinationStore
from storage.routes import route_name_taken
from storage.validation import ConflictError, normalized_name

# The application's logger (logger.py), without importing its configuration.
log = logging.getLogger("nowlert")


_PERMISSION_NAMESPACE = "destination_user_permissions"
_SYSTEM_ROUTE_RECONCILE_LOCK = threading.Lock()



# Internal (caught and logged by outputs/service.py); never shown to users,
# so it is not a catalogued message.
_TEST_RESULT_REFUSED = "destination test result cannot be recorded by this user"

class DestinationAccessStore:
    """Resolve owner/shared visibility and per-user delegated permissions."""

    def __init__(self, database, *, audit=None, clock=time.time):
        self.database = database
        self.audit = audit
        self.clock = clock

    @staticmethod
    def _key(destination_id: str, user_id: str) -> str:
        return f"{str(destination_id)}:{str(user_id)}"

    def destination_row(self, destination_id: str):
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM destinations WHERE id = ?",
                (str(destination_id),),
            ).fetchone()
        if row is None:
            raise KeyError("destination not found")
        return row

    def _user_row(self, user_id: str):
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT id, username, role, enabled FROM users WHERE id = ?",
                (str(user_id),),
            ).fetchone()
        if row is None:
            raise KeyError("user not found")
        return row

    def permissions(self, destination_id: str, user_id: str) -> dict:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT value_json FROM settings_records "
                "WHERE namespace = ? AND setting_key = ?",
                (_PERMISSION_NAMESPACE, self._key(destination_id, user_id)),
            ).fetchone()
        if row is None:
            return {"can_edit_destination": False, "can_manage_filters": False}
        try:
            value = json.loads(str(row["value_json"]))
        except (TypeError, ValueError, json.JSONDecodeError):
            value = {}
        return {
            "can_edit_destination": value.get("can_edit_destination") is True,
            "can_manage_filters": value.get("can_manage_filters") is True,
        }

    def can_view(self, actor: Actor, destination) -> bool:
        owner_user_id = str(destination["owner_user_id"])
        return actor.user_id == owner_user_id or bool(destination["shared"])

    def can_edit_destination(self, actor: Actor, destination) -> bool:
        owner_user_id = str(destination["owner_user_id"])
        if actor.user_id == owner_user_id:
            return True
        if not bool(destination["shared"]):
            return False
        if actor.is_admin:
            return True
        return self.permissions(str(destination["id"]), actor.user_id)[
            "can_edit_destination"
        ]

    def can_manage_filters(self, actor: Actor, destination) -> bool:
        owner_user_id = str(destination["owner_user_id"])
        if actor.user_id == owner_user_id:
            return True
        if not bool(destination["shared"]):
            return False
        if actor.is_admin:
            return True
        return self.permissions(str(destination["id"]), actor.user_id)[
            "can_manage_filters"
        ]

    def require_view(self, actor: Actor, destination) -> None:
        if not self.can_view(actor, destination):
            raise PermissionError("destination is not available to this user")

    def require_edit_destination(self, actor: Actor, destination) -> None:
        if not self.can_edit_destination(actor, destination):
            raise PermissionError("destination cannot be changed by this user")

    def require_manage_filters(self, actor: Actor, destination) -> None:
        if not self.can_manage_filters(actor, destination):
            raise PermissionError("destination filters cannot be changed by this user")

    def public_permissions(self, actor: Actor, destination) -> dict:
        owner = actor.user_id == str(destination["owner_user_id"])
        return {
            "owned": owner,
            "can_edit_destination": self.can_edit_destination(actor, destination),
            "can_manage_filters": self.can_manage_filters(actor, destination),
        }

    def private_destination_count(self, user_id: str) -> int:
        self._user_row(user_id)
        with self.database.connect() as connection:
            return int(
                connection.execute(
                    "SELECT COUNT(*) FROM destinations "
                    "WHERE owner_user_id = ? AND shared = 0",
                    (str(user_id),),
                ).fetchone()[0]
            )

    def list_for_user(self, actor: Actor, user_id: str) -> list[dict]:
        if not actor.is_admin:
            raise PermissionError("administrator access is required")
        user = self._user_row(user_id)
        if str(user["role"]) != "user":
            return []
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT id, owner_user_id, name, output_type, shared, enabled
                FROM destinations
                WHERE shared = 1 AND owner_user_id <> ?
                ORDER BY name_normalized
                """,
                (str(user_id),),
            ).fetchall()
        result = []
        for row in rows:
            permission = self.permissions(str(row["id"]), str(user_id))
            result.append(
                {
                    "destination_id": str(row["id"]),
                    "name": str(row["name"]),
                    "output_type": str(row["output_type"]),
                    "enabled": bool(row["enabled"]),
                    **permission,
                }
            )
        return result

    def set_for_user(
        self,
        actor: Actor,
        user_id: str,
        destination_id: str,
        *,
        can_edit_destination: bool,
        can_manage_filters: bool,
    ) -> dict:
        if not actor.is_admin:
            raise PermissionError("administrator access is required")
        user = self._user_row(user_id)
        if str(user["role"]) != "user":
            raise ValueError("destination permissions apply only to normal users")
        destination = self.destination_row(destination_id)
        if not bool(destination["shared"]):
            raise ValueError("permissions can be granted only for shared destinations")
        if str(destination["owner_user_id"]) == str(user_id):
            raise ValueError("destination owners already have full access")
        value = {
            "can_edit_destination": bool(can_edit_destination),
            "can_manage_filters": bool(can_manage_filters),
        }
        key = self._key(destination_id, user_id)
        now = int(self.clock())
        with self.database.transaction() as connection:
            if any(value.values()):
                connection.execute(
                    """
                    INSERT INTO settings_records(namespace, setting_key, value_json, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(namespace, setting_key) DO UPDATE SET
                        value_json = excluded.value_json,
                        updated_at = excluded.updated_at
                    """,
                    (
                        _PERMISSION_NAMESPACE,
                        key,
                        json.dumps(value, sort_keys=True, separators=(",", ":")),
                        now,
                    ),
                )
            else:
                connection.execute(
                    "DELETE FROM settings_records WHERE namespace = ? AND setting_key = ?",
                    (_PERMISSION_NAMESPACE, key),
                )
        if self.audit is not None:
            self.audit.write(
                actor,
                "destination.permission.update",
                "destination",
                str(destination_id),
                "success",
                {"user_id": str(user_id), **value},
            )
        return {"destination_id": str(destination_id), "user_id": str(user_id), **value}

    def clear_destination(self, destination_id: str) -> None:
        prefix = f"{str(destination_id)}:"
        with self.database.transaction() as connection:
            connection.execute(
                "DELETE FROM settings_records WHERE namespace = ? AND setting_key LIKE ?",
                (_PERMISSION_NAMESPACE, f"{prefix}%"),
            )

    def clear_user(self, user_id: str) -> None:
        suffix = f":{str(user_id)}"
        with self.database.transaction() as connection:
            connection.execute(
                "DELETE FROM settings_records WHERE namespace = ? AND setting_key LIKE ?",
                (_PERMISSION_NAMESPACE, f"%{suffix}"),
            )

    def audit_event_visible(self, actor: Actor, event) -> bool:
        if event.resource_type not in {"destination", "destination_filter"}:
            return True
        if event.resource_id:
            try:
                row = self.destination_row(str(event.resource_id))
            except KeyError:
                row = None
            if row is not None:
                return self.can_view(actor, row)
        if event.actor_user_id:
            try:
                user = self._user_row(str(event.actor_user_id))
            except KeyError:
                user = None
            if user is not None and str(user["role"]) == "user":
                return False
        return True


class AccessControlledAuditEventStore(AuditEventStore):
    """Read audit history using the owner/shared Destination visibility contract."""

    # Private-network approval and withdrawal are administrator decisions:
    # administrators see them on every destination, also other users' private
    # ones. The API shows the
    # destination's name and owner, never its URL, target or a secret.
    PRIVATE_NETWORK_ACTIONS = (
        "destination.approve_private_network",
        "destination.withdraw_private_network",
    )

    @classmethod
    def _visibility(cls, actor: Actor) -> tuple[str, tuple]:
        if not actor.is_admin:
            return "0", ()
        # SQL equivalent of DestinationAccessStore.audit_event_visible, before LIMIT/count.
        return """(
            resource_type NOT IN ('destination', 'destination_filter')
            OR (resource_type = 'destination' AND action IN (?, ?))
            OR EXISTS (
                SELECT 1 FROM destinations AS d WHERE d.id = audit_events.resource_id
                AND (d.owner_user_id = ? OR d.shared = 1)
            )
            OR (
                NOT EXISTS (SELECT 1 FROM destinations AS d WHERE d.id = audit_events.resource_id)
                AND NOT EXISTS (
                    SELECT 1 FROM users AS u WHERE u.id = audit_events.actor_user_id AND u.role = 'user'
                )
            )
        )""", (*cls.PRIVATE_NETWORK_ACTIONS, actor.user_id)

    # Only destination and destination filter events can be hidden from an
    # administrator; every other event is visible. Counting all events,
    # minus the destination ones, plus the visible destination ones reads
    # the indexes for the first two and applies the per-row rule only to the
    # destination events.
    DESTINATION_EVENTS = "resource_type IN ('destination', 'destination_filter')"

    @classmethod
    def _visible_parts(cls, actor: Actor) -> list[tuple[str, tuple, int]]:
        if not actor.is_admin:
            return super()._visible_parts(actor)
        visibility, parameters = cls._visibility(actor)
        return [
            ("1", (), 1),
            (cls.DESTINATION_EVENTS, (), -1),
            (f"{cls.DESTINATION_EVENTS} AND {visibility}", tuple(parameters), 1),
        ]

    # The same rule as _visibility, for destination events grouped by the
    # only columns it reads: resource type, resource ID, actor and whether
    # the action is a private-network one. Applied once per group instead of
    # once per event (a test keeps the two identical).
    @classmethod
    def _visible_group_rule(cls, actor: Actor) -> tuple[str, tuple]:
        return """(
            grouped.private_network
            OR EXISTS (
                SELECT 1 FROM destinations AS d WHERE d.id = grouped.resource_id
                AND (d.owner_user_id = ? OR d.shared = 1)
            )
            OR (
                NOT EXISTS (SELECT 1 FROM destinations AS d WHERE d.id = grouped.resource_id)
                AND NOT EXISTS (
                    SELECT 1 FROM users AS u WHERE u.id = grouped.actor_user_id AND u.role = 'user'
                )
            )
        )""", (actor.user_id,)

    def _count_visible(self, connection, actor: Actor, where: str, parameters) -> int:
        # A filtered count (a time range, a search) reads its rows through
        # the filter's index and the parts of _visible_parts; only the
        # unfiltered count, every event, is counted per group.
        if not actor.is_admin or where != "1":
            return super()._count_visible(connection, actor, where, parameters)
        # All matching events, minus the destination ones, plus the visible
        # destination ones; both destination counts come from one pass over
        # the (resource_type, resource_id, actor_user_id, action) index, the
        # rule applied once per group.
        everything = int(connection.execute(
            f"SELECT COUNT(*) FROM audit_events WHERE {where}", parameters,
        ).fetchone()[0] or 0)
        rule, rule_parameters = self._visible_group_rule(actor)
        destination, visible = connection.execute(
            f"""
            SELECT COALESCE(SUM(grouped.events), 0),
                   COALESCE(SUM(CASE WHEN {rule} THEN grouped.events ELSE 0 END), 0)
            FROM (
                SELECT resource_type, resource_id, actor_user_id,
                    (resource_type = 'destination' AND action IN (?, ?)) AS private_network,
                    COUNT(*) AS events
                FROM audit_events
                WHERE {self.DESTINATION_EVENTS} AND {where}
                -- The index's own order, so the groups stream from it.
                GROUP BY resource_type, resource_id, actor_user_id, action
            ) AS grouped
            """,
            (*rule_parameters, *self.PRIVATE_NETWORK_ACTIONS, *parameters),
        ).fetchone()
        return everything - int(destination) + int(visible)


class AccessControlledDestinationStore(DestinationStore):
    """Destination store that hides private user resources from administrators."""

    def __init__(self, database, *, access=None, audit=None, clock=time.time):
        super().__init__(database, audit=audit, clock=clock)
        self.access = access or DestinationAccessStore(
            database, audit=audit, clock=clock
        )

    @staticmethod
    def _elevated(actor: Actor) -> Actor:
        return actor if actor.is_admin else Actor(actor.user_id, "admin")

    def get(self, actor: Actor, destination_id: str):
        row = self._record(destination_id)
        self.access.require_view(actor, row)
        return self._destination(row)

    def list_visible_safe(self, actor: Actor):
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT * FROM destinations
                WHERE owner_user_id = ? OR shared = 1
                ORDER BY name_normalized
                """,
                (actor.user_id,),
            ).fetchall()
        items = []
        errors = []
        for row in rows:
            try:
                items.append(self._destination(row))
            except Exception as error:
                errors.append(
                    {
                        "resource_id": str(row["id"]),
                        "resource": str(row["name"]),
                        "code": "destination_record_invalid",
                        "message": f"Destination {str(row['name'])!r} could not be loaded: {error}",
                    }
                )
        return items, errors

    def for_delivery_metadata(self, actor: Actor, destination_id: str) -> DeliveryDestination:
        row = self._record(destination_id)
        self.access.require_view(actor, row)
        return DeliveryDestination(
            self._destination(row),
            str(row["secret_id"]) if row["secret_id"] is not None else None,
        )

    def record_test_result(self, actor, destination_id, result):
        """Store a Send test result for whoever may run the test.

        Send test is allowed for the owner and for an administrator, also on
        another account's destination (api/private_destination_actions.py).
        The result of a test the caller was allowed to run is stored, so the
        card shows the last real outcome. This writes only the last-test
        columns; it does not grant the administrator edit rights on the
        destination's settings. Anyone else is refused.
        """

        row = self._record(destination_id)
        if not (actor.is_admin or self.access.can_edit_destination(actor, row)):
            raise PermissionError(_TEST_RESULT_REFUSED)
        self._store_test_result(destination_id, result)
        # Not self.get(): an administrator may test, but not read, another
        # account's private destination.
        return self._destination(self._record(destination_id))

    def set_enabled(self, actor, destination_id, enabled):
        row = self._record(destination_id)
        self.access.require_edit_destination(actor, row)
        return super().set_enabled(self._elevated(actor), destination_id, enabled)

    def set_shared(self, actor, destination_id, shared):
        row = self._record(destination_id)
        if str(row["owner_user_id"]) != actor.user_id:
            raise PermissionError("only the destination owner can change sharing")
        self.access.require_view(actor, row)
        return super().set_shared(actor, destination_id, shared)

    def update(self, actor, destination_id, **kwargs):
        row = self._record(destination_id)
        self.access.require_edit_destination(actor, row)
        if "shared" in kwargs and kwargs["shared"] is not None:
            if (
                bool(kwargs["shared"]) != bool(row["shared"])
                and str(row["owner_user_id"]) != actor.user_id
            ):
                raise PermissionError("only the destination owner can change sharing")
        settings = kwargs.get("settings")
        if not actor.is_admin and private_network_escalation(row, settings):
            raise PermissionError(
                "only administrators can allow private-network destinations"
            )
        return super().update(self._elevated(actor), destination_id, **kwargs)

    def update_settings(self, actor, destination_id, settings):
        row = self._record(destination_id)
        self.access.require_edit_destination(actor, row)
        if not actor.is_admin and private_network_escalation(row, settings):
            raise PermissionError(
                "only administrators can allow private-network destinations"
            )
        return super().update_settings(
            self._elevated(actor), destination_id, settings
        )

    def set_secret(self, actor, destination_id, secret_id):
        row = self._record(destination_id)
        self.access.require_edit_destination(actor, row)
        destination = super().set_secret(
            self._elevated(actor), destination_id, secret_id
        )
        # The write above ran as an administrator; judge the approval with
        # the real actor.
        if self._withdraw_private_network_for_new_secret(actor, destination_id):
            destination = self.get(actor, destination_id)
        return destination

    def delete(self, actor, destination_id):
        row = self._record(destination_id)
        owner = str(row["owner_user_id"]) == actor.user_id
        if not owner:
            raise PermissionError("destination cannot be deleted by this user")
        self.access.require_view(actor, row)
        result = super().delete(self._elevated(actor), destination_id)
        self.access.clear_destination(destination_id)
        return result


class AccessControlledDestinationFilterStore(ToggleDestinationFilterStore):
    """Destination filtering with owner or explicitly delegated write authority."""

    def __init__(self, database, *, access=None, **kwargs):
        self.access = access or DestinationAccessStore(database)
        super().__init__(database, **kwargs)

    def _destination(self, actor: Actor, destination_id: str, *, write=False):
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT id, owner_user_id, name, output_type, shared, enabled "
                "FROM destinations WHERE id = ?",
                (str(destination_id),),
            ).fetchone()
        if row is None:
            raise KeyError("destination not found")
        if write:
            self.access.require_manage_filters(actor, row)
        else:
            self.access.require_view(actor, row)
        return row

    def destination_view(self, actor, destination_id):
        view = super().destination_view(actor, destination_id)
        row = self.access.destination_row(destination_id)
        view["destination"].update(
            {
                "shared": bool(row["shared"]),
                **self.access.public_permissions(actor, row),
            }
        )
        return view

    def list_visible(self, actor):
        self.migrate_legacy_route_filters()
        with self.database.connect() as connection:
            destinations = connection.execute(
                """
                SELECT id, owner_user_id, name, output_type, shared, enabled
                FROM destinations
                WHERE owner_user_id = ? OR shared = 1
                ORDER BY name_normalized
                """,
                (actor.user_id,),
            ).fetchall()
        result = []
        for destination in destinations:
            destination_id = str(destination["id"])
            policies = self._policies_for_destination(destination_id)
            if not policies:
                continue
            try:
                view = self.destination_view(actor, destination_id)
            except KeyError:
                # Deleted while the list was read: leave it out (a row that
                # still exists is a real error and is not hidden).
                if destination_exists(self.database, destination_id):
                    raise
                log.info(
                    "Destination %s was deleted while filters were listed; left out.",
                    destination_id,
                )
                continue
            active = [
                item["source"]
                for item in view["integrations"]
                if item.get("configured") and item.get("filter_enabled")
            ]
            result.append(
                {
                    "destination_id": destination_id,
                    "destination_name": str(destination["name"]),
                    "output_type": str(destination["output_type"]),
                    "enabled": bool(destination["enabled"]),
                    "shared": bool(destination["shared"]),
                    **self.access.public_permissions(actor, destination),
                    "configured_count": len(active),
                    "active_count": len(active),
                    "available_count": len(view["integrations"]),
                    "sources": active,
                }
            )
        return result


class SystemRoutingRouteStore(RoutingOnlyRouteStore):
    """Expose Route definitions as always-available system integration plumbing."""

    @staticmethod
    def _matrix_pair(source: str, input_type: str = "") -> tuple[str, str]:
        normalized_source = canonical_source(source)
        normalized_input = str(input_type or "").strip().casefold()
        if not normalized_input and normalized_source != "*":
            normalized_input = infer_input_type(normalized_source)
        return normalized_source, normalized_input

    @staticmethod
    def _matrix_route_base(option: dict) -> str:
        integration_name = str(option["integration_name"]).strip()
        input_name = str(option["input_name"]).strip()
        if integration_name.casefold() == input_name.casefold():
            return integration_name
        return f"{integration_name} {input_name}".strip()

    @classmethod
    def _matrix_suffix(cls, rows, options_by_pair) -> str:
        counts: dict[str, int] = {}
        for row in rows:
            option = options_by_pair.get(
                cls._matrix_pair(str(row["source"]), str(row["input_type"] or ""))
            )
            if option is None:
                continue
            base = cls._matrix_route_base(option)
            name = str(row["name"] or "")
            if not name.casefold().startswith(base.casefold()):
                continue
            suffix = name[len(base):]
            if not suffix.startswith(" ") or not suffix.strip():
                continue
            counts[suffix] = counts.get(suffix, 0) + 1
        if not counts:
            return ""
        return sorted(
            counts,
            key=lambda item: (-counts[item], item.casefold()),
        )[0]

    def _reconcile_catalogue_route_matrix(self) -> None:
        """Add one newly introduced catalogue route to an existing full matrix."""

        options = route_options()
        options_by_pair = {
            self._matrix_pair(item["source"], item["input_type"]): item
            for item in options
        }
        target_pairs = set(options_by_pair)

        # Lock order: a database connection first, then the lock. Holding
        # the lock while waiting for a connection (behind a maintenance()
        # waiter) could deadlock against a read request that holds its
        # connection and waits for this lock. With a
        # connection held, this thread's further connections never wait.
        with self.database.connect() as _held, _SYSTEM_ROUTE_RECONCILE_LOCK:
            with self.database.connect() as connection:
                rows = connection.execute(
                    """
                    SELECT id, owner_user_id, name, source, input_type
                    FROM routes
                    ORDER BY priority, name_normalized, id
                    """
                ).fetchall()

            renamed = False
            for row in rows:
                option = options_by_pair.get(
                    self._matrix_pair(
                        str(row["source"]),
                        str(row["input_type"] or ""),
                    )
                )
                if option is None:
                    continue
                integration_name = str(option["integration_name"]).strip()
                input_name = str(option["input_name"]).strip()
                legacy_base = f"{integration_name} {input_name}".strip()
                base = self._matrix_route_base(option)
                if legacy_base.casefold() == base.casefold():
                    continue
                if str(row["name"] or "").strip().casefold() != legacy_base.casefold():
                    continue
                display, normalized = normalized_name(base, "route name")
                with self.database.transaction() as connection:
                    if route_name_taken(connection, normalized, excluding_id=row["id"]):
                        continue
                    connection.execute(
                        """
                        UPDATE routes
                        SET name = ?, name_normalized = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            display,
                            normalized,
                            int(time.time()),
                            str(row["id"]),
                        ),
                    )
                    renamed = True

            if renamed:
                with self.database.connect() as connection:
                    rows = connection.execute(
                        """
                        SELECT id, owner_user_id, name, source, input_type
                        FROM routes
                        ORDER BY priority, name_normalized, id
                        """
                    ).fetchall()

            existing_pairs = {
                self._matrix_pair(
                    str(row["source"]),
                    str(row["input_type"] or ""),
                )
                for row in rows
            }
            missing_pairs = target_pairs - existing_pairs

            # A partial/custom route set is intentional. Only heal the exact
            # upgrade shape where one newly introduced catalogue pair is the
            # sole missing member of an otherwise complete system matrix.
            if len(missing_pairs) != 1:
                return
            if len(existing_pairs & target_pairs) != len(target_pairs) - 1:
                return

            missing_pair = next(iter(missing_pairs))
            option = options_by_pair[missing_pair]
            matching_rows = [
                row
                for row in rows
                if self._matrix_pair(
                    str(row["source"]),
                    str(row["input_type"] or ""),
                ) in target_pairs
            ]
            if not matching_rows:
                return

            owner_counts: dict[str, int] = {}
            for row in matching_rows:
                owner_id = str(row["owner_user_id"])
                owner_counts[owner_id] = owner_counts.get(owner_id, 0) + 1
            owner_id = sorted(
                owner_counts,
                key=lambda item: (-owner_counts[item], item),
            )[0]

            with self.database.connect() as connection:
                owner = connection.execute(
                    "SELECT id, role, enabled FROM users WHERE id = ?",
                    (owner_id,),
                ).fetchone()
            if owner is None or not bool(owner["enabled"]):
                return

            suffix = self._matrix_suffix(rows, options_by_pair)
            base = self._matrix_route_base(option)
            actor = Actor(str(owner["id"]), str(owner["role"]))
            candidates = (
                f"{base}{suffix}",
                f"{base} integration{suffix}",
                f"{base} system route{suffix}",
            )
            for candidate in candidates:
                try:
                    self.create(
                        actor,
                        owner_id,
                        candidate,
                        option["source"],
                        input_type=option["input_type"],
                        priority=100,
                        enabled=True,
                    )
                    return
                except ConflictError:
                    continue

    def _visible_destination_ids(self, actor: Actor, route_id: str) -> tuple[str, ...]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT destinations.id
                FROM route_destinations
                JOIN destinations
                  ON destinations.id = route_destinations.destination_id
                WHERE route_destinations.route_id = ?
                  AND (destinations.owner_user_id = ? OR destinations.shared = 1)
                ORDER BY destinations.name_normalized, destinations.id
                """,
                (str(route_id), actor.user_id),
            ).fetchall()
        return tuple(str(row["id"]) for row in rows)

    def _for_actor(self, actor: Actor, row, *, destination_ids=None):
        if destination_ids is None:
            destination_ids = self._visible_destination_ids(actor, str(row["id"]))
        route = self._route(row, destination_ids=destination_ids)
        return replace(route, enabled=True, filters={})

    def get(self, actor: Actor, route_id: str):
        row = self._record(route_id)
        return self._for_actor(actor, row)

    def list_visible_safe(self, actor: Actor):
        # The Destinations list asks once per destination; build it once per read request.
        cache = self.database.read_cache()
        key = ("system-routes", actor.user_id, bool(actor.is_admin))
        if cache is not None and key in cache:
            routes, errors = cache[key]
            return list(routes), list(errors)
        self._reconcile_catalogue_route_matrix()
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT * FROM routes ORDER BY priority, name_normalized, id"
            ).fetchall()
            assignments = connection.execute(
                """
                SELECT route_destinations.route_id, destinations.id
                FROM route_destinations
                JOIN destinations ON destinations.id = route_destinations.destination_id
                WHERE destinations.owner_user_id = ? OR destinations.shared = 1
                ORDER BY destinations.name_normalized, destinations.id
                """,
                (actor.user_id,),
            ).fetchall()
        visible_assignments = {}
        for assignment in assignments:
            visible_assignments.setdefault(str(assignment["route_id"]), []).append(str(assignment["id"]))
        # Routes are system integration plumbing, not account-specific filters.
        # Older accounts each own a seeded copy of the same source/input pair.
        # Project them as one choice, retaining every visible assignment and all
        # backing records (including their delivery history and ownership).
        items_by_pair = {}
        errors = []
        for row in rows:
            try:
                route = self._for_actor(
                    actor, row, destination_ids=tuple(visible_assignments.get(str(row["id"]), ()))
                )
                pair = self._matrix_pair(route.source, route.input_type)
                previous = items_by_pair.get(pair)
                if previous is None:
                    items_by_pair[pair] = route
                else:
                    # A regular user is shown their own record for the pair,
                    # never another account's (its name and owner); the
                    # visible assignments of every record are kept.
                    base = previous
                    if (
                        not actor.is_admin
                        and str(previous.owner_user_id) != actor.user_id
                        and str(route.owner_user_id) == actor.user_id
                    ):
                        base = route
                    items_by_pair[pair] = replace(
                        base,
                        destination_ids=tuple(dict.fromkeys(
                            (*previous.destination_ids, *route.destination_ids)
                        )),
                    )
            except Exception as error:
                errors.append(
                    {
                        "resource_id": str(row["id"]),
                        "resource": str(row["name"]),
                        "code": "route_record_invalid",
                        "message": f"Route {str(row['name'])!r} could not be loaded: {error}",
                    }
                )
        routes = list(items_by_pair.values())
        if cache is not None:
            cache[key] = (tuple(routes), tuple(errors))
        return routes, errors

    def list_actual_visible_safe(self, actor: Actor):
        with self.database.connect() as connection:
            rows = connection.execute(
                """SELECT routes.* FROM routes
                WHERE routes.owner_user_id = ? OR EXISTS (
                    SELECT 1 FROM route_destinations
                    JOIN destinations ON destinations.id = route_destinations.destination_id
                    WHERE route_destinations.route_id = routes.id
                      AND (destinations.owner_user_id = ? OR destinations.shared = 1)
                ) ORDER BY routes.priority, routes.name_normalized, routes.id""",
                (actor.user_id, actor.user_id),
            ).fetchall()
            editable = None
            if not actor.is_admin:
                # A regular user picks routes for destinations they can
                # change. Another account's route is listed only while it is
                # assigned to one of those (so it stays visible and can be
                # unticked); routes that only feed a shared destination the
                # user can merely view are left out. Every account owns its
                # own copy of each built-in route.
                access = DestinationAccessStore(self.database)
                editable = {
                    str(destination["id"])
                    for destination in connection.execute(
                        "SELECT id, owner_user_id, shared FROM destinations "
                        "WHERE owner_user_id = ? OR shared = 1",
                        (actor.user_id,),
                    ).fetchall()
                    if access.can_edit_destination(actor, destination)
                }
        routes, errors = [], []
        for row in rows:
            try:
                destination_ids = self._visible_destination_ids(actor, str(row["id"]))
                if (
                    editable is not None
                    and str(row["owner_user_id"]) != actor.user_id
                    and not editable.intersection(destination_ids)
                ):
                    continue
                routes.append(self._route(row, destination_ids=destination_ids))
            except Exception as error:
                errors.append({"resource_id": str(row["id"]), "resource": str(row["name"]), "code": "route_record_invalid", "message": f"Route {str(row['name'])!r} could not be loaded: {error}"})
        return routes, errors

    def matching(self, actor: Actor, owner_user_id: str, notification: Notification):
        source = canonical_source(notification.source)
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT DISTINCT routes.*
                FROM routes
                JOIN route_destinations
                  ON route_destinations.route_id = routes.id
                JOIN destinations
                  ON destinations.id = route_destinations.destination_id
                WHERE (routes.source = ? OR routes.source = '*')
                  AND routes.enabled = 1
                  AND destinations.owner_user_id = ?
                  AND destinations.enabled = 1
                ORDER BY routes.priority, routes.name_normalized
                """,
                (source, actor.user_id),
            ).fetchall()
        routes = [self._for_actor(actor, row) for row in rows]
        matched = [route for route in routes if self.matches(route, notification)]
        specific = [route for route in matched if route.source != "*"]
        return specific if specific else [route for route in matched if route.source == "*"]


class AccessControlledRouteDestinationStore(RouteDestinationStore):
    """Allow editable Destinations to select system Routes regardless of Route owner."""

    def __init__(self, database, *, access=None, **kwargs):
        self.access = access or DestinationAccessStore(database)
        super().__init__(database, **kwargs)

    def _destination(self, actor: Actor, destination_id: str, *, write: bool):
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT id, owner_user_id, shared, enabled "
                "FROM destinations WHERE id = ?",
                (str(destination_id),),
            ).fetchone()
        if row is None:
            raise KeyError("destination not found")
        if write:
            self.access.require_edit_destination(actor, row)
        else:
            self.access.require_view(actor, row)
        return row

    def _route(self, actor: Actor, route_id: str, *, write: bool):
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT id, owner_user_id FROM routes WHERE id = ?",
                (str(route_id),),
            ).fetchone()
        if row is None:
            raise KeyError("route not found")
        if write:
            OwnershipPolicy.require_write(actor, str(row["owner_user_id"]))
        return row

    def route_ids_for_destination(self, actor, destination_id):
        self._destination(actor, destination_id, write=False)
        # Return the same representative IDs as the system route selector. A
        # destination assigned an older account's copy must remain checked.
        routes, _errors = SystemRoutingRouteStore(self.database).list_visible_safe(actor)
        return tuple(
            route.id
            for route in routes
            if str(destination_id) in route.destination_ids
        )

    def validate_for_destination(self, actor, destination_id, route_ids):
        destination = self._destination(actor, destination_id, write=True)
        if isinstance(route_ids, (str, bytes)) or route_ids is None:
            raise ValueError("route_ids must be a list")
        try:
            normalized = tuple(
                dict.fromkeys(str(item).strip() for item in route_ids if str(item).strip())
            )
        except TypeError as error:
            raise ValueError("route_ids must be a list") from error
        for route_id in normalized:
            self._route(actor, route_id, write=False)
        return destination, normalized

    def destination_ids_for_route(self, actor, route_id):
        self._route(actor, route_id, write=False)
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT destinations.id
                FROM route_destinations
                JOIN destinations
                  ON destinations.id = route_destinations.destination_id
                WHERE route_destinations.route_id = ?
                  AND (destinations.owner_user_id = ? OR destinations.shared = 1)
                ORDER BY destinations.name_normalized, destinations.id
                """,
                (str(route_id), actor.user_id),
            ).fetchall()
        return tuple(str(row["id"]) for row in rows)

    def expand(self, actor: Actor, routes):
        result = []
        seen_destinations = set()
        for route in routes:
            with self.database.connect() as connection:
                rows = connection.execute(
                    """
                    SELECT destinations.id, destinations.owner_user_id,
                           destinations.shared, destinations.enabled
                    FROM route_destinations
                    JOIN destinations
                      ON destinations.id = route_destinations.destination_id
                    WHERE route_destinations.route_id = ?
                      AND destinations.enabled = 1
                    ORDER BY destinations.name_normalized, destinations.id
                    """,
                    (str(route.id),),
                ).fetchall()
            for row in rows:
                if not self.access.can_view(actor, row):
                    continue
                destination_id = str(row["id"])
                if destination_id in seen_destinations:
                    continue
                seen_destinations.add(destination_id)
                result.append(RouteDestinationCandidate(route, destination_id))
        return result


class AccessControlledDeliveryHistoryStore(DeliveryHistoryStore):
    """History visibility follows the same owner-or-shared Destination boundary."""

    @staticmethod
    def _query_where(actor: Actor, filters: dict):
        return DeliveryHistoryStore._query_where(Actor(actor.user_id, "user"), filters)

    @staticmethod
    def _visible_where(alias: str = "attempts") -> str:
        return (
            f"({alias}.owner_user_id = ? OR EXISTS ("
            "SELECT 1 FROM destinations AS visible_destination "
            f"WHERE visible_destination.id = {alias}.destination_id "
            "AND visible_destination.shared = 1))"
        )

    def get(self, actor: Actor, attempt_id: str):
        with self.database.connect() as connection:
            row = connection.execute(
                f"SELECT attempts.* FROM delivery_attempts AS attempts "
                f"WHERE attempts.id = ? AND {self._visible_where()}",
                (str(attempt_id), actor.user_id),
            ).fetchone()
        if row is None:
            raise KeyError("delivery attempt not found")
        return self._attempt(row)

    def metrics(self, actor: Actor, since: int) -> dict:
        where = f"attempts.created_at >= ? AND {self._visible_where('attempts')}"
        parameters = (int(since), actor.user_id)
        with self.database.connect() as connection:
            row = connection.execute(
                f"""
                WITH latest AS (
                    SELECT attempts.delivery_id, MAX(attempts.attempt_number) AS attempt_number
                    FROM delivery_attempts AS attempts
                    WHERE {where}
                    GROUP BY attempts.delivery_id
                )
                SELECT
                    COUNT(*) AS requests,
                    SUM(CASE WHEN attempts.outcome = 'delivered' THEN 1 ELSE 0 END) AS delivered
                FROM latest
                JOIN delivery_attempts AS attempts
                  ON attempts.delivery_id = latest.delivery_id
                 AND attempts.attempt_number = latest.attempt_number
                """,
                parameters,
            ).fetchone()
            sources = connection.execute(
                f"SELECT COUNT(DISTINCT attempts.source) "
                f"FROM delivery_attempts AS attempts WHERE {where}",
                parameters,
            ).fetchone()[0]
        requests = int(row["requests"] or 0)
        delivered = int(row["delivered"] or 0)
        return {
            "requests": requests,
            "delivered": delivered,
            "success_percent": round(delivered * 100 / requests) if requests else None,
            "sources": int(sources or 0),
        }
