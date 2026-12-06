"""Private/shared destination metadata with strict secret separation."""

from __future__ import annotations

import json
import re
import sqlite3
import time
import uuid

from dataclasses import dataclass
from typing import Callable

from outputs.settings import OUTPUT_TYPES, normalize_output_settings
from storage.audit_events import AuditEventStore
from storage.database import Database
from storage.ownership import Actor, OwnershipPolicy
from storage.sanitize import sanitize_text
from storage.validation import ConflictError, normalized_identifier, normalized_name


_SECRET_KEY = re.compile(
    r"(?i)(authorization|cookie|password|secret|token|webhook|api[_-]?key)"
)


@dataclass(frozen=True)
class Destination:
    id: str
    owner_user_id: str
    name: str
    output_type: str
    settings: dict
    shared: bool
    enabled: bool
    secret_configured: bool
    created_at: int
    updated_at: int
    last_test_at: int | None = None
    last_test_outcome: str = ""
    last_test_response_status: int | None = None
    last_test_error_code: str = ""
    last_test_safe_error: str = ""


@dataclass(frozen=True)
class DeliveryDestination:
    destination: Destination
    secret_id: str | None


def destination_exists(database, destination_id) -> bool:
    """True while the destination row exists.

    A list that reads one destination at a time can meet one that was just
    deleted: callers leave it out when this is false, and treat a missing
    lookup as a real error when it is still true.
    """

    with database.connect() as connection:
        return connection.execute(
            "SELECT 1 FROM destinations WHERE id = ?", (str(destination_id),)
        ).fetchone() is not None


def private_network_escalation(stored, settings) -> bool:
    """True when ``settings`` turns on allow_private_network.

    Only an administrator may allow private-network delivery. Keeping a value
    an administrator already stored, or turning it off, is not an escalation,
    so an owner who is not an administrator can still save the destination.
    ``stored`` is the destination's stored settings (a dict), its database
    row, or None for a new destination.
    """

    if not isinstance(settings, dict) or not settings.get("allow_private_network"):
        return False
    if stored is not None and not isinstance(stored, dict):
        try:
            stored = json.loads(str(stored["settings_json"] or "{}"))
        except (TypeError, ValueError, json.JSONDecodeError):
            return True
    return not (isinstance(stored, dict) and stored.get("allow_private_network") is True)


# Shown to the owner when their change withdrew the approval (catalogued in
# src/webui/i18n; the extractor reads it from tools/i18n_extract.mjs).
PRIVATE_NETWORK_WITHDRAWN_NOTICE = (
    "Private-network delivery was turned off because the delivery target "
    "changed; an administrator must approve it again."
)

# Settings that decide where an email destination connects; for the URL
# output types the target is the secret itself.
_EMAIL_TARGET_SETTINGS = ("server", "port", "security")


# Where the API keeps the judged delivery target of each destination
# (private_destination_actions.py); removed with its destination.
PRIVATE_NETWORK_TARGET_NAMESPACE = "destination_private_network_target"

# A private-network approval that is not a yes or no (catalogued): plain
# words, no field name (#736 Test Engineer L-2).
PRIVATE_NETWORK_CHOICE = "Private-network delivery can only be approved or withdrawn (true or false)."


def withdraw_private_network_approval(
    actor,
    output_type,
    stored,
    settings,
    *,
    type_changed=False,
    secret_changed=False,
):
    """Return ``settings`` without an administrator's private-network approval
    when an owner who is not an administrator moves the delivery target.

    The approval covers the target it was given for: the webhook URL (the
    secret) or the email server, port and security. Changing any of them, or
    the type, turns allow_private_network off; an administrator approves the
    new target again. ``stored`` and ``settings`` are normalized settings.
    """

    if (
        getattr(actor, "is_admin", False)
        or not isinstance(settings, dict)
        or settings.get("allow_private_network") is not True
        or not isinstance(stored, dict)
        or stored.get("allow_private_network") is not True
    ):
        return settings
    kind = str(output_type or "").strip().casefold()
    moved = type_changed or (
        any(stored.get(key) != settings.get(key) for key in _EMAIL_TARGET_SETTINGS)
        if kind == "email"
        else secret_changed
    )
    if not moved:
        return settings
    return {**settings, "allow_private_network": False}


class DestinationStore:
    def __init__(
        self,
        database: Database,
        *,
        audit: AuditEventStore | None = None,
        clock: Callable[[], float] = time.time,
    ):
        self.database = database
        self.audit = audit
        self.clock = clock
        # Reads a destination row's delivery target ("host:port") for the
        # private-network events; the API sets it (it can read credentials).
        self.private_network_target = None

    def create(
        self,
        actor: Actor,
        owner_user_id: str,
        name: str,
        output_type: str,
        *,
        secret_id: str | None = None,
        settings: dict | None = None,
        shared: bool = False,
        enabled: bool = True,
        private_network_audit: bool = True,
    ) -> Destination:
        OwnershipPolicy.require_write(actor, str(owner_user_id))
        display, normalized = normalized_name(name, "destination name")
        _output_display, normalized_output = normalized_identifier(
            output_type,
            "output type",
            maximum=32,
        )
        if normalized_output not in OUTPUT_TYPES:
            raise ValueError("unsupported destination output type")
        raw_settings = {} if settings is None else settings
        if not actor.is_admin and private_network_escalation(None, raw_settings):
            raise PermissionError(
                "only administrators can allow private-network destinations"
            )
        encoded_settings = self._settings(normalized_output, raw_settings)
        destination_id = uuid.uuid4().hex
        now = int(self.clock())
        try:
            with self.database.transaction() as connection:
                owner = connection.execute(
                    "SELECT enabled FROM users WHERE id = ?",
                    (str(owner_user_id),),
                ).fetchone()
                if owner is None:
                    raise KeyError("destination owner not found")
                if not bool(owner["enabled"]):
                    raise PermissionError("disabled users cannot own new destinations")
                if secret_id is not None:
                    secret = connection.execute(
                        "SELECT owner_user_id FROM secret_records WHERE id = ?",
                        (str(secret_id),),
                    ).fetchone()
                    if secret is None:
                        raise KeyError("destination secret not found")
                    if str(secret["owner_user_id"]) != str(owner_user_id):
                        raise PermissionError(
                            "destination and secret must have the same owner"
                        )
                connection.execute(
                    """
                    INSERT INTO destinations(
                        id, owner_user_id, name, name_normalized, output_type,
                        secret_id, settings_json, shared, enabled,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        destination_id,
                        str(owner_user_id),
                        display,
                        normalized,
                        normalized_output,
                        str(secret_id) if secret_id else None,
                        encoded_settings,
                        1 if shared else 0,
                        1 if enabled else 0,
                        now,
                        now,
                    ),
                )
        except sqlite3.IntegrityError as error:
            raise ValueError(
                "destination name is already configured for this owner"
            ) from error
        destination = self.get(actor, destination_id)
        self._audit(
            actor,
            "destination.create",
            destination_id,
            "success",
            {"output_type": destination.output_type, "shared": destination.shared},
        )
        # Created already approved (an import or the API). A caller that
        # stores the credential afterwards records it then, with its target.
        if private_network_audit:
            self._audit_private_network_change(actor, destination_id, False)
        return destination

    def get(self, actor: Actor, destination_id: str) -> Destination:
        row = self._record(destination_id)
        OwnershipPolicy.require_read(
            actor,
            str(row["owner_user_id"]),
            bool(row["shared"]),
        )
        return self._destination(row)

    def list_visible(self, actor: Actor) -> list[Destination]:
        items, errors = self.list_visible_safe(actor)
        if errors:
            raise ValueError(errors[0]["message"])
        return items

    def list_visible_safe(self, actor: Actor) -> tuple[list[Destination], list[dict]]:
        """Return every readable valid destination plus per-row failures."""

        with self.database.connect() as connection:
            if actor.is_admin:
                rows = connection.execute(
                    "SELECT * FROM destinations ORDER BY name_normalized"
                ).fetchall()
            else:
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
            except Exception:
                errors.append(
                    {
                        "resource_id": str(row["id"]),
                        "resource": str(row["name"]),
                        "code": "destination_record_invalid",
                        "message": f"Destination {str(row['name'])!r} could not be loaded.",
                    }
                )
        return items, errors

    def for_delivery(self, actor: Actor, destination_id: str) -> DeliveryDestination:
        target = self.for_delivery_metadata(actor, destination_id)
        if not target.destination.enabled:
            raise PermissionError("destination is disabled")
        return target

    def for_delivery_metadata(
        self,
        actor: Actor,
        destination_id: str,
    ) -> DeliveryDestination:
        """Return secret identity without resolving or exposing its value."""

        row = self._record(destination_id)
        OwnershipPolicy.require_read(
            actor,
            str(row["owner_user_id"]),
            bool(row["shared"]),
        )
        return self._delivery_destination(row)

    def record_test_result(
        self,
        actor: Actor,
        destination_id: str,
        result,
    ) -> Destination:
        """Persist one safe destination test result without changing config."""

        row = self._record(destination_id)
        OwnershipPolicy.require_read(
            actor,
            str(row["owner_user_id"]),
            bool(row["shared"]),
        )
        self._store_test_result(destination_id, result)
        return self.get(actor, destination_id)

    def _store_test_result(self, destination_id: str, result) -> None:
        """Write only the last-test columns of one destination."""

        outcome = "success" if bool(getattr(result, "success", False)) else "failed"
        response_status = getattr(result, "response_status", None)
        if response_status is not None:
            response_status = int(response_status)
        error_code = sanitize_text(getattr(result, "error_code", ""))[:64]
        safe_error = sanitize_text(getattr(result, "safe_error", ""))[:500]
        now = int(self.clock())
        with self.database.transaction() as connection:
            connection.execute(
                """
                UPDATE destinations
                SET last_test_at = ?,
                    last_test_outcome = ?,
                    last_test_response_status = ?,
                    last_test_error_code = ?,
                    last_test_safe_error = ?
                WHERE id = ?
                """,
                (
                    now,
                    outcome,
                    response_status,
                    error_code or None,
                    safe_error or None,
                    str(destination_id),
                ),
            )

    def set_enabled(
        self,
        actor: Actor,
        destination_id: str,
        enabled: bool,
    ) -> Destination:
        row = self._record(destination_id)
        OwnershipPolicy.require_write(actor, str(row["owner_user_id"]))
        now = int(self.clock())
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE destinations SET enabled = ?, updated_at = ? WHERE id = ?",
                (1 if enabled else 0, now, str(destination_id)),
            )
        self._audit(
            actor,
            "destination.enable" if enabled else "destination.disable",
            destination_id,
            "success",
        )
        return self.get(actor, destination_id)

    def set_shared(
        self,
        actor: Actor,
        destination_id: str,
        shared: bool,
    ) -> Destination:
        row = self._record(destination_id)
        if str(row["owner_user_id"]) != actor.user_id:
            raise PermissionError("only the destination owner can change sharing")
        now = int(self.clock())
        with self.database.transaction() as connection:
            if not shared:
                external_routes = int(
                    connection.execute(
                        """
                        SELECT COUNT(*)
                        FROM route_destinations
                        JOIN routes ON routes.id = route_destinations.route_id
                        WHERE route_destinations.destination_id = ?
                          AND routes.owner_user_id != ?
                        """,
                        (str(destination_id), str(row["owner_user_id"])),
                    ).fetchone()[0]
                )
                if external_routes:
                    raise ValueError(
                        "shared destination is referenced by another user's route"
                    )
            connection.execute(
                "UPDATE destinations SET shared = ?, updated_at = ? WHERE id = ?",
                (1 if shared else 0, now, str(destination_id)),
            )
        self._audit(
            actor,
            "destination.share",
            destination_id,
            "success",
            {"shared": shared},
        )
        return self.get(actor, destination_id)

    def update(
        self,
        actor: Actor,
        destination_id: str,
        *,
        name=None,
        output_type=None,
        settings=None,
        shared=None,
        enabled=None,
        private_network_audit=True,
        credential_changed=False,
    ) -> Destination:
        """Update destination metadata while preserving its stable database ID.

        credential_changed: the request also sent a new credential, so the
        save is recorded even when no field changes (#742 review r4 F1).

        A change of private-network approval is recorded as its own event;
        private_network_audit=False leaves that to the caller (an automatic
        withdrawal records it with its reason)."""

        row = self._record(destination_id)
        owner_user_id = str(row["owner_user_id"])
        OwnershipPolicy.require_write(actor, owner_user_id)
        display, normalized = normalized_name(
            row["name"] if name is None else name,
            "destination name",
        )
        _output_display, normalized_output = normalized_identifier(
            row["output_type"] if output_type is None else output_type,
            "output type",
            maximum=32,
        )
        if normalized_output not in OUTPUT_TYPES:
            raise ValueError("unsupported destination output type")
        raw_settings = (
            json.loads(str(row["settings_json"])) if settings is None else settings
        )
        if not actor.is_admin and private_network_escalation(row, raw_settings):
            raise PermissionError(
                "only administrators can allow private-network destinations"
            )
        encoded_settings = self._settings(normalized_output, raw_settings)
        if shared is None:
            shared_value = bool(row["shared"])
        elif isinstance(shared, bool):
            shared_value = shared
        else:
            raise ValueError("destination shared must be a boolean")
        if enabled is None:
            enabled_value = bool(row["enabled"])
        elif isinstance(enabled, bool):
            enabled_value = enabled
        else:
            raise ValueError("destination enabled must be a boolean")
        # A save that changes nothing writes and records nothing (#742 Test
        # Engineer L-1); a new credential is a change of where alerts go.
        if (
            not credential_changed
            and str(row["name"]) == display
            and str(row["name_normalized"]) == normalized
            and str(row["output_type"]) == normalized_output
            and str(row["settings_json"]) == encoded_settings
            and bool(row["shared"]) == shared_value
            and bool(row["enabled"]) == enabled_value
        ):
            return self.get(actor, destination_id)
        now = int(self.clock())
        try:
            with self.database.transaction() as connection:
                if not shared_value:
                    external_routes = int(
                        connection.execute(
                            """
                            SELECT COUNT(*)
                            FROM route_destinations
                            JOIN routes ON routes.id = route_destinations.route_id
                            WHERE route_destinations.destination_id = ?
                              AND routes.owner_user_id != ?
                            """,
                            (str(destination_id), owner_user_id),
                        ).fetchone()[0]
                    )
                    if external_routes:
                        raise ValueError(
                            "shared destination is referenced by another user's route"
                        )
                connection.execute(
                    """
                    UPDATE destinations
                    SET name = ?, name_normalized = ?, output_type = ?,
                        settings_json = ?, shared = ?, enabled = ?, updated_at = ?,
                        configuration_key = NULL
                    WHERE id = ?
                    """,
                    (
                        display,
                        normalized,
                        normalized_output,
                        encoded_settings,
                        1 if shared_value else 0,
                        1 if enabled_value else 0,
                        now,
                        str(destination_id),
                    ),
                )
        except sqlite3.IntegrityError as error:
            raise ValueError(
                "destination name is already configured for this owner"
            ) from error
        destination = self.get(actor, destination_id)
        self._audit(
            actor,
            "destination.update",
            destination_id,
            "success",
            {"output_type": destination.output_type, "shared": destination.shared},
        )
        if private_network_audit:
            self._audit_private_network_change(
                actor, destination_id, self.private_network_allowed(row)
            )
        return destination

    def name_available(
        self,
        owner_user_id: str,
        name: str,
        *,
        excluding_id: str | None = None,
    ) -> bool:
        _display, normalized = normalized_name(name, "destination name")
        query = (
            "SELECT 1 FROM destinations WHERE owner_user_id = ? "
            "AND name_normalized = ?"
        )
        values: list[str] = [str(owner_user_id), normalized]
        if excluding_id is not None:
            query += " AND id != ?"
            values.append(str(excluding_id))
        with self.database.connect() as connection:
            return connection.execute(query, tuple(values)).fetchone() is None

    def update_settings(
        self,
        actor: Actor,
        destination_id: str,
        settings: dict,
    ) -> Destination:
        row = self._record(destination_id)
        OwnershipPolicy.require_write(actor, str(row["owner_user_id"]))
        if not actor.is_admin and private_network_escalation(row, settings):
            raise PermissionError(
                "only administrators can allow private-network destinations"
            )
        encoded = self._settings(str(row["output_type"]), settings)
        now = int(self.clock())
        with self.database.transaction() as connection:
            connection.execute(
                """
                UPDATE destinations SET settings_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (encoded, now, str(destination_id)),
            )
        self._audit(actor, "destination.update", destination_id, "success")
        self._audit_private_network_change(
            actor, destination_id, self.private_network_allowed(row)
        )
        return self.get(actor, destination_id)

    def set_secret(
        self,
        actor: Actor,
        destination_id: str,
        secret_id: str,
    ) -> Destination:
        row = self._record(destination_id)
        OwnershipPolicy.require_write(actor, str(row["owner_user_id"]))
        with self.database.transaction() as connection:
            secret = connection.execute(
                "SELECT owner_user_id FROM secret_records WHERE id = ?",
                (str(secret_id),),
            ).fetchone()
            if secret is None:
                raise KeyError("destination secret not found")
            if str(secret["owner_user_id"]) != str(row["owner_user_id"]):
                raise PermissionError("destination and secret must have the same owner")
            connection.execute(
                "UPDATE destinations SET secret_id = ?, updated_at = ? WHERE id = ?",
                (str(secret_id), int(self.clock()), str(destination_id)),
            )
        self._withdraw_private_network_for_new_secret(actor, destination_id)
        self._audit(
            actor,
            "destination.secret",
            destination_id,
            "success",
            {"configured": True},
        )
        return self.get(actor, destination_id)

    # Output types whose settings carry allow_private_network.
    PRIVATE_NETWORK_OUTPUT_TYPES = ("webhook", "email")

    _TARGET_STATE_QUERY = """
        SELECT d.updated_at, d.output_type, d.settings_json, d.secret_id,
               s.value_sha256, s.version
        FROM destinations AS d
        LEFT JOIN secret_records AS s ON s.id = d.secret_id
        WHERE d.id = ?
    """

    def private_network_target_state(self, destination_id: str, connection=None) -> tuple:
        """Everything that decides where a destination delivers.

        A change of the webhook URL (the secret's content), of the email
        server or port (the settings), or any update of the record changes
        this value, so it guards an approval against a target moved after
        the administrator read it.
        """

        def read(db):
            row = db.execute(self._TARGET_STATE_QUERY, (str(destination_id),)).fetchone()
            if row is None:
                raise KeyError("destination not found")
            return tuple(row)

        if connection is not None:
            return read(connection)
        with self.database.connect() as fresh:
            return read(fresh)

    def set_private_network_approval(
        self,
        actor: Actor,
        destination_id: str,
        allowed,
        *,
        target: str = "",
        expected_state: tuple | None = None,
    ) -> tuple[Destination, bool]:
        """Approve or withdraw private-network delivery on any destination.

        Administrator only. It changes allow_private_network and nothing
        else, so an administrator can re-approve another owner's destination
        without being able to edit it. With ``expected_state`` (from
        private_network_target_state when the target was read), the check and
        the write happen in one BEGIN IMMEDIATE transaction, and a target
        changed in between answers ConflictError. Returns the destination and
        whether the stored value changed.
        """

        if not actor.is_admin:
            raise PermissionError("administrator access is required")
        if not isinstance(allowed, bool):
            raise ValueError(PRIVATE_NETWORK_CHOICE)
        row = self._record(destination_id)
        output_type = str(row["output_type"])
        if output_type not in self.PRIVATE_NETWORK_OUTPUT_TYPES:
            raise ValueError(
                "private-network delivery applies only to generic webhook and "
                "email destinations"
            )
        with self.database.transaction() as connection:
            if expected_state is not None and tuple(expected_state) != (
                self.private_network_target_state(destination_id, connection)
            ):
                raise ConflictError(
                    "The destination's delivery target changed; read it again before "
                    "approving private-network delivery."
                )
            current = connection.execute(
                "SELECT settings_json FROM destinations WHERE id = ?",
                (str(destination_id),),
            ).fetchone()
            stored = json.loads(str(current["settings_json"] or "{}"))
            changed = stored.get("allow_private_network") is not allowed
            if changed:
                encoded = self._settings(
                    output_type, {**stored, "allow_private_network": allowed}
                )
                connection.execute(
                    "UPDATE destinations SET settings_json = ?, updated_at = ? WHERE id = ?",
                    (encoded, int(self.clock()), str(destination_id)),
                )
        self._audit(
            actor,
            "destination.approve_private_network"
            if allowed
            else "destination.withdraw_private_network",
            destination_id,
            "success",
            {
                "owner_user_id": str(row["owner_user_id"]),
                # Kept, so the event still names the destination once it is
                # deleted.
                "destination_name": str(row["name"])[:200],
                "changed": changed,
                # host:port only, as the administrator saw it.
                "target": str(target or "")[:300],
            },
        )
        return self._destination(self._record(destination_id)), changed

    def record_private_network_withdrawal(self, actor, destination_id) -> None:
        """Audit an approval withdrawn because the owner moved the target.

        Like an approval, it keeps the owner and the destination's name, so
        the event still names them once the destination is deleted.
        """

        self._audit_private_network_change(
            actor, destination_id, True, reason="target_changed"
        )

    @staticmethod
    def private_network_allowed(row_or_settings) -> bool:
        """Whether a destination row (or its settings) allows private-network
        delivery."""

        settings = row_or_settings
        if settings is not None and not isinstance(settings, dict):
            try:
                settings = json.loads(str(settings["settings_json"] or "{}"))
            except (TypeError, ValueError):
                return False
        return isinstance(settings, dict) and settings.get("allow_private_network") is True

    def _audit_private_network_change(self, actor, destination_id, before, *, reason=None) -> None:
        """Record a change of private-network approval, whatever path wrote it
        (Gate 2 walk M-1): destination.approve_private_network or
        destination.withdraw_private_network with the details the dedicated
        endpoint records (AUD-PN-1). Nothing when the stored value is still
        ``before``."""

        row = self._record(destination_id)
        allowed = self.private_network_allowed(row)
        if allowed is bool(before):
            return
        details = {
            "owner_user_id": str(row["owner_user_id"]),
            # Kept, so the event still names the destination once it is
            # deleted.
            "destination_name": str(row["name"])[:200],
            "changed": True,
        }
        if reason:
            details["reason"] = reason
        target = ""
        if self.private_network_target is not None:
            try:
                target = str(self.private_network_target(row) or "")
            except Exception:  # noqa: BLE001 - the event is recorded without it
                target = ""
        if target:
            # host:port only, as the dedicated endpoint records it.
            details["target"] = target[:300]
        self._audit(
            actor,
            "destination.approve_private_network"
            if allowed
            else "destination.withdraw_private_network",
            destination_id,
            "success",
            details,
        )

    def _withdraw_private_network_for_new_secret(self, actor, destination_id) -> bool:
        """A new webhook URL is a new target: an owner who is not an
        administrator does not keep the private-network approval."""

        row = self._record(destination_id)
        output_type = str(row["output_type"])
        if output_type == "email":
            # The email secret is the password; the target is in settings.
            return False
        try:
            stored = json.loads(str(row["settings_json"] or "{}"))
        except (TypeError, ValueError, json.JSONDecodeError):
            return False
        withdrawn = withdraw_private_network_approval(
            actor, output_type, stored, stored, secret_changed=True
        )
        if withdrawn is stored:
            return False
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE destinations SET settings_json = ?, updated_at = ? WHERE id = ?",
                (
                    self._settings(output_type, withdrawn),
                    int(self.clock()),
                    str(destination_id),
                ),
            )
        self.record_private_network_withdrawal(actor, destination_id)
        return True

    def delete(self, actor: Actor, destination_id: str) -> None:
        row = self._record(destination_id)
        OwnershipPolicy.require_write(actor, str(row["owner_user_id"]))
        with self.database.transaction() as connection:
            connection.execute(
                "DELETE FROM destinations WHERE id = ?",
                (str(destination_id),),
            )
            connection.execute(
                "DELETE FROM settings_records WHERE namespace = ? AND setting_key = ?",
                (PRIVATE_NETWORK_TARGET_NAMESPACE, str(destination_id)),
            )
        self._audit(actor, "destination.delete", destination_id, "success")

    def _record(self, destination_id: str):
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM destinations WHERE id = ?",
                (str(destination_id),),
            ).fetchone()
        if row is None:
            raise KeyError("destination not found")
        return row

    @classmethod
    def _delivery_destination(cls, row) -> DeliveryDestination:
        return DeliveryDestination(
            cls._destination(row),
            str(row["secret_id"]) if row["secret_id"] is not None else None,
        )

    @staticmethod
    def _destination(row) -> Destination:
        return Destination(
            id=str(row["id"]),
            owner_user_id=str(row["owner_user_id"]),
            name=str(row["name"]),
            output_type=str(row["output_type"]),
            settings=json.loads(str(row["settings_json"])),
            shared=bool(row["shared"]),
            enabled=bool(row["enabled"]),
            secret_configured=row["secret_id"] is not None,
            created_at=int(row["created_at"]),
            updated_at=int(row["updated_at"]),
            last_test_at=(
                int(row["last_test_at"])
                if "last_test_at" in row.keys()
                and row["last_test_at"] is not None
                else None
            ),
            last_test_outcome=(
                str(row["last_test_outcome"] or "")
                if "last_test_outcome" in row.keys()
                else ""
            ),
            last_test_response_status=(
                int(row["last_test_response_status"])
                if "last_test_response_status" in row.keys()
                and row["last_test_response_status"] is not None
                else None
            ),
            last_test_error_code=(
                str(row["last_test_error_code"] or "")
                if "last_test_error_code" in row.keys()
                else ""
            ),
            last_test_safe_error=(
                str(row["last_test_safe_error"] or "")
                if "last_test_safe_error" in row.keys()
                else ""
            ),
        )

    @classmethod
    def _settings(cls, output_type: str, settings: dict) -> str:
        if not isinstance(settings, dict):
            raise ValueError("destination settings must be an object")
        cls._reject_secrets(settings)
        normalized = normalize_output_settings(output_type, settings)
        try:
            encoded = json.dumps(
                normalized,
                sort_keys=True,
                separators=(",", ":"),
                allow_nan=False,
            )
        except (TypeError, ValueError) as error:
            raise ValueError("destination settings must contain JSON values") from error
        if len(encoded.encode("utf-8")) > 16 * 1024:
            raise ValueError("destination settings must not exceed 16384 bytes")
        return encoded

    @classmethod
    def _reject_secrets(cls, value, path="settings") -> None:
        if isinstance(value, dict):
            for key, item in value.items():
                if _SECRET_KEY.search(str(key)):
                    raise ValueError(f"{path}.{key} must use an owner-scoped secret")
                cls._reject_secrets(item, f"{path}.{key}")
        elif isinstance(value, list):
            for index, item in enumerate(value):
                cls._reject_secrets(item, f"{path}.{index}")

    def _audit(self, actor, action, resource_id, outcome, details=None):
        if self.audit is not None:
            self.audit.write(
                actor,
                action,
                "destination",
                resource_id,
                outcome,
                details,
            )
