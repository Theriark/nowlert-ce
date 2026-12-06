"""Bounded administrator preview/test operations for private Destinations.

The acceptance access model intentionally keeps another user's private
Destination configuration hidden from administrators.  This module adds only
the two operational actions explicitly surfaced by the Destinations overview:
preview and one-shot test delivery.  Read, edit, delete, sharing, filtering,
settings, and credentials continue through the existing privacy boundary.

It is also the outermost API layer, so it releases a destination's credential
record after a delete and clears credential records left behind by earlier
deletes when an administrator removes their owner.
"""

from __future__ import annotations

import hashlib
import json
import queue
import re
import socket
import threading
import time
from urllib.parse import urlsplit

from api.access_acceptance import PlatformAPI as AcceptancePlatformAPI
from api.response import APIResponse
from storage.destinations import PRIVATE_NETWORK_CHOICE, PRIVATE_NETWORK_TARGET_NAMESPACE
from outputs.platform_common import public_address, secret_url
from storage.ownership import Actor
from storage.validation import ConflictError
from logger import log


# Guards the first creation of each API instance's judging state.
_PRIVATE_TARGET_SETUP = threading.Lock()


class PlatformAPI(AcceptancePlatformAPI):
    """Permit bounded admin operations without exposing private configuration."""

    _PRIVATE_NETWORK = re.compile(r"/api/v2/destinations/([0-9a-f]{32})/private-network")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Every path that approves or withdraws private-network delivery
        # records the target as this endpoint does (Gate 2 walk M-1).
        self.destinations.private_network_target = self._private_network_target

    # Where the judged delivery target of each destination is kept: one
    # settings record per destination, {"target": fingerprint of host:port,
    # "private": true, false or null, "at": time}. #742 review F1: the list
    # only reads it, never resolves a host.
    _PRIVATE_TARGET_NAMESPACE = PRIVATE_NETWORK_TARGET_NAMESPACE
    # A lookup may take this long; a slower one counts as unknown (null).
    _PRIVATE_TARGET_LOOKUP_SECONDS = 3.0
    # An unknown result is tried again after this long, in the background.
    _PRIVATE_TARGET_RETRY_SECONDS = 300
    # At most this many lookups run at once (a lookup stuck on a dead name
    # server keeps its slot until it returns); one worker feeds them
    # (#742 review r2 L1).
    _PRIVATE_TARGET_LOOKUPS = 2

    def _destinations_endpoint(self, method, payload, actor):
        """The destination list, with each destination's private-network
        state where the caller may see it (Ruben's admin Approve button):
        allow_private_network and private_network_target (whether the saved
        target resolves to a non-public address, judged as
        validate_outbound_url judges it, or null while that is not known).
        Never the URL, host or port. An administrator gets them for every
        destination listed, also other users' private ones; another user
        only for their own. A created destination's target is judged at
        once."""

        response = super()._destinations_endpoint(method, payload, actor)
        if not isinstance(response.payload, dict) or response.status >= 300:
            return response
        if method == "POST":
            created = response.payload.get("destination")
            if isinstance(created, dict) and created.get("id"):
                self._judge_private_target(str(created["id"]))
            return response
        if method != "GET":
            return response
        for key in ("destinations", "private_resources"):
            for item in response.payload.get(key) or ():
                if not isinstance(item, dict) or not item.get("id"):
                    continue
                if not actor.is_admin and str(item.get("owner_user_id") or "") != actor.user_id:
                    continue
                try:
                    row = self.destination_access.destination_row(str(item["id"]))
                except KeyError:
                    continue
                item["allow_private_network"] = self._stored_private_network(row)
                item["private_network_target"] = self._known_private_target(row)
        return response

    @staticmethod
    def _target_fingerprint(destination_id: str, target: str) -> str:
        # SHA-256 of the destination and its target: no per-installation
        # secret exists to key an HMAC with (#742 review r2 note 3); the
        # destination ID keeps two destinations with one target apart.
        text = f"{destination_id}\n{str(target).casefold()}"
        return hashlib.sha256(text.encode("utf-8")).hexdigest()[:32]

    def _known_private_target(self, row):
        """The stored judgement of a destination's target: True, False or
        None. None while it is not known for the target the destination has
        now (never judged, judged for an earlier target, or the lookup
        failed); then it is judged again in the background, never here."""

        target = self._private_network_target(row)
        if not target:
            return None
        destination_id = str(row["id"])
        with self.database.connect() as connection:
            record = connection.execute(
                "SELECT value_json FROM settings_records WHERE namespace = ? AND setting_key = ?",
                (self._PRIVATE_TARGET_NAMESPACE, destination_id),
            ).fetchone()
        stored = {}
        if record is not None:
            try:
                stored = json.loads(str(record["value_json"])) or {}
            except (TypeError, ValueError):
                stored = {}
        if not isinstance(stored, dict) or stored.get("target") != self._target_fingerprint(destination_id, target):
            self._judge_private_target_later(destination_id)
            return None
        private = stored.get("private")
        if private is None:
            if time.time() - float(stored.get("at") or 0) >= self._PRIVATE_TARGET_RETRY_SECONDS:
                self._judge_private_target_later(destination_id)
            return None
        return bool(private)

    def _judge_private_target(self, destination_id: str) -> None:
        """Resolve a destination's saved target (bounded in time) and store
        whether it is a non-public address: after a save, a Send test or an
        import, never during a list."""

        try:
            row = self.destination_access.destination_row(destination_id)
        except KeyError:
            return
        target = self._private_network_target(row)
        if not target:
            return
        host, _separator, port = target.rpartition(":")
        if not host or not port.isdigit():
            host, port = target, "443"
        private = self._resolve_private(host.strip("[]"), int(port))
        value = json.dumps(
            {"target": self._target_fingerprint(destination_id, target), "private": private, "at": int(time.time())},
            sort_keys=True,
        )
        # Written only while the destination still exists: one deleted
        # during the lookup leaves no record behind (#742 review note 2).
        with self.database.transaction() as connection:
            connection.execute(
                """
                INSERT INTO settings_records(namespace, setting_key, value_json, updated_at)
                SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM destinations WHERE id = ?)
                ON CONFLICT(namespace, setting_key) DO UPDATE SET
                    value_json = excluded.value_json,
                    updated_at = excluded.updated_at
                """,
                (self._PRIVATE_TARGET_NAMESPACE, destination_id, value, int(time.time()), destination_id),
            )

    def _private_target_state(self) -> dict:
        """The worker queue, the lookup slots and the IDs waiting, shared by
        every judgement of this API instance."""

        state = self.__dict__.get("_private_target_shared")
        if state is None:
            with _PRIVATE_TARGET_SETUP:
                state = self.__dict__.get("_private_target_shared")
                if state is None:
                    state = {
                        "queue": queue.Queue(),
                        "pending": set(),
                        "lock": threading.Lock(),
                        "slots": threading.BoundedSemaphore(self._PRIVATE_TARGET_LOOKUPS),
                        "worker": None,
                    }
                    self.__dict__["_private_target_shared"] = state
        return state

    def _resolve_private(self, host: str, port: int):
        """True when the host resolves to an address delivery may reach only
        with private-network approval (public_address, as
        validate_outbound_url uses it), False when every address is public,
        None when it cannot be resolved in time. The lookup takes one of the
        shared slots and runs in its own thread, so a dead name server
        delays the caller by at most _PRIVATE_TARGET_LOOKUP_SECONDS and
        never holds more than _PRIVATE_TARGET_LOOKUPS threads."""

        # A reserved name that never resolves (RFC 6761) needs no lookup.
        if host.casefold().rstrip(".").endswith(".invalid"):
            return None
        slots = self._private_target_state()["slots"]
        deadline = time.monotonic() + self._PRIVATE_TARGET_LOOKUP_SECONDS
        if not slots.acquire(timeout=self._PRIVATE_TARGET_LOOKUP_SECONDS):
            return None
        result = {}

        def lookup():
            try:
                result["addresses"] = {
                    item[4][0] for item in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
                }
            except (OSError, ValueError, UnicodeError):
                result["addresses"] = None
            finally:
                slots.release()

        worker = threading.Thread(target=lookup, name="nowlert-private-target-lookup", daemon=True)
        worker.start()
        worker.join(max(0.0, deadline - time.monotonic()))
        addresses = result.get("addresses")
        if not addresses:
            return None
        return any(not public_address(address) for address in addresses)

    def _judge_private_target_later(self, destination_id: str) -> None:
        """Queue a destination for the background worker (once while it
        waits); the one worker judges them one after another."""

        state = self._private_target_state()
        with state["lock"]:
            if destination_id in state["pending"]:
                return
            state["pending"].add(destination_id)
            state["queue"].put(destination_id)
            worker = state["worker"]
            if worker is None or not worker.is_alive():
                worker = threading.Thread(
                    target=self._private_target_worker, name="nowlert-private-target-worker", daemon=True,
                )
                state["worker"] = worker
                worker.start()

    def _private_target_worker(self) -> None:
        state = self._private_target_state()
        while True:
            try:
                destination_id = state["queue"].get(timeout=30)
            except queue.Empty:
                with state["lock"]:
                    if state["queue"].empty():
                        state["worker"] = None
                        return
                continue
            try:
                self._judge_private_target(destination_id)
            except Exception:  # noqa: BLE001 - the list shows null until it works
                pass
            finally:
                with state["lock"]:
                    state["pending"].discard(destination_id)

    def _forget_private_targets(self) -> None:
        """Drop the stored judgement of every destination that no longer
        exists (a deleted destination, or one deleted with its owner)."""

        with self.database.transaction() as connection:
            connection.execute(
                "DELETE FROM settings_records WHERE namespace = ? "
                "AND setting_key NOT IN (SELECT id FROM destinations)",
                (self._PRIVATE_TARGET_NAMESPACE,),
            )

    def _portability_import(self, method, payload, actor):
        """After an import, judge the imported destinations' targets in the
        background (#742 review r2 note 1: only those)."""

        with self.database.connect() as connection:
            before = {str(row["id"]) for row in connection.execute("SELECT id FROM destinations")}
        response = super()._portability_import(method, payload, actor)
        if response.status < 300:
            with self.database.connect() as connection:
                after = [str(row["id"]) for row in connection.execute("SELECT id FROM destinations")]
            for destination_id in after:
                if destination_id not in before:
                    self._judge_private_target_later(destination_id)
        return response

    def _resource_endpoint(self, method, path, payload, actor):
        match = self._PRIVATE_NETWORK.fullmatch(path)
        if match:
            return self._private_network_approval(method, payload, actor, match.group(1))
        return super()._resource_endpoint(method, path, payload, actor)

    def _private_network_approval(self, method, payload, actor, destination_id):
        """Administrator approval of private-network delivery.

        Owner-only editing stays in place for every other field: this action
        reads and changes allow_private_network alone, on any destination
        (including another account's private one), and is audited as
        destination.approve_private_network / withdraw_private_network.
        """

        self._require_admin(actor)
        if self.yaml_resource_authority:
            raise ValueError(
                "private-network approval is not available while destinations "
                "are managed by the YAML configuration"
            )
        # The state is read before the target, so any change made while the
        # target is read is caught when the approval is written.
        state = self.destinations.private_network_target_state(destination_id)
        row = self.destination_access.destination_row(destination_id)
        target = self._private_network_target(row)
        if method == "GET":
            return APIResponse(
                200,
                {
                    "destination_id": destination_id,
                    "output_type": str(row["output_type"]),
                    "allow_private_network": self._stored_private_network(row),
                    "target": target,
                },
            )
        if method != "PUT":
            return self._method_not_allowed("GET, PUT")
        data = self._object(payload, {"allow_private_network", "expected_target"})
        if "allow_private_network" not in data:
            raise ValueError(PRIVATE_NETWORK_CHOICE)
        allowed = data["allow_private_network"]
        if allowed is True:
            # An approval names the target it approves: the administrator
            # reads it with GET and sends it back. Withdrawing needs none.
            if not target:
                raise ValueError(
                    "The delivery target of this destination cannot be read, so "
                    "private-network delivery cannot be approved."
                )
            if not str(data.get("expected_target") or "").strip():
                raise ValueError(
                    "expected_target is required to approve private-network "
                    "delivery; read it with GET first."
                )
        if "expected_target" in data and (
            str(data["expected_target"] or "").strip().casefold() != target.casefold()
        ):
            raise ConflictError(
                "The destination's delivery target changed; read it again before "
                "approving private-network delivery."
            )
        _destination, changed = self.destinations.set_private_network_approval(
            actor,
            destination_id,
            allowed,
            target=target,
            expected_state=state if allowed is True else None,
        )
        return APIResponse(
            200,
            {
                "destination_id": destination_id,
                "allow_private_network": data["allow_private_network"],
                "changed": changed,
                "target": target,
            },
        )

    def _private_network_target(self, row) -> str:
        """The host and port the destination delivers to, as "host:port".

        Only the host and port are shown: never the path, query, user
        information or any other part of the stored URL. "" when the target
        cannot be read (for example a destination without a credential).
        """

        output_type = str(row["output_type"])
        try:
            settings = json.loads(str(row["settings_json"] or "{}"))
        except (TypeError, ValueError):
            settings = {}
        if output_type == "email":
            host = str(settings.get("server") or "")
            port = settings.get("port")
        else:
            if not row["secret_id"]:
                return ""
            try:
                value = self.secrets.resolve(
                    Actor(str(row["owner_user_id"]), "user"), str(row["secret_id"])
                )
                parsed = urlsplit(secret_url(value))
                host = parsed.hostname or ""
                port = parsed.port or {"https": 443, "http": 80}.get(
                    parsed.scheme.casefold()
                )
            except (KeyError, OSError, PermissionError, RuntimeError, ValueError):
                return ""
        if not host:
            return ""
        shown = f"[{host}]" if ":" in host else host
        return f"{shown}:{port}" if port else shown

    @staticmethod
    def _stored_private_network(row) -> bool:
        try:
            settings = json.loads(str(row["settings_json"] or "{}"))
        except (TypeError, ValueError):
            return False
        return isinstance(settings, dict) and settings.get("allow_private_network") is True

    def _is_private_admin_operation(self, actor, destination_id: str) -> bool:
        if self.yaml_resource_authority or not actor.is_admin:
            return False
        row = self.destination_access.destination_row(destination_id)
        return (
            str(row["owner_user_id"]) != actor.user_id
            and not bool(row["shared"])
        )

    def _destination_secret_id(self, destination_id: str) -> str | None:
        try:
            row = self.destinations._record(destination_id)
        except KeyError:
            return None
        return str(row["secret_id"]) if row["secret_id"] else None

    def _release_secret(self, actor, secret_id: str) -> None:
        """Delete a credential record nothing references any more."""

        try:
            self.secrets.delete_if_unreferenced(actor, secret_id)
        except (KeyError, PermissionError, ValueError, OSError):
            log.warning("Credential cleanup failed for a deleted destination")

    def _purge_unreferenced_secrets(self, actor, owner_user_id: str) -> None:
        """Remove credential records left behind by earlier destination deletes."""

        for secret_id in self.secrets.unreferenced_ids(owner_user_id):
            self._release_secret(actor, secret_id)

    def _user_resource(self, method, payload, actor, user_id, action):
        if (
            method == "DELETE"
            and action is None
            and actor.is_admin
            and user_id != actor.user_id
        ):
            self._purge_unreferenced_secrets(actor, user_id)
        response = super()._user_resource(method, payload, actor, user_id, action)
        if method == "DELETE" and action is None and response.status < 300:
            # The deleted user's destinations take their judgements along.
            self._forget_private_targets()
        return response

    def _destination_resource(self, method, payload, actor, destination_id, action):
        response = self._destination_resource_checked(method, payload, actor, destination_id, action)
        # A saved destination's target is judged at once; a Send test has
        # resolved it anyway, so it is judged again in the background.
        if response.status < 300:
            if method == "PATCH" and action is None:
                self._judge_private_target(destination_id)
            elif action == "test":
                self._judge_private_target_later(destination_id)
            elif method == "DELETE" and action is None:
                # #742 review r2 note 2: its judgement goes with it.
                self._forget_private_targets()
        return response

    def _destination_resource_checked(self, method, payload, actor, destination_id, action):
        # A test delivery really sends to the destination. Sharing lets other
        # users select a destination, not send tests through someone else's.
        if (
            action == "test"
            and not actor.is_admin
            and not self.yaml_resource_authority
        ):
            row = self.destination_access.destination_row(destination_id)
            if str(row["owner_user_id"]) != actor.user_id:
                raise PermissionError(
                    "Only the destination owner or an administrator can send a test."
                )

        if (
            method == "DELETE"
            and action is None
            and not self.yaml_resource_authority
        ):
            secret_id = self._destination_secret_id(destination_id)
            response = super()._destination_resource(
                method,
                payload,
                actor,
                destination_id,
                action,
            )
            if response.status < 300 and secret_id:
                self._release_secret(actor, secret_id)
            return response

        if (
            action not in {"preview", "test"}
            or not self._is_private_admin_operation(actor, destination_id)
        ):
            return super()._destination_resource(
                method,
                payload,
                actor,
                destination_id,
                action,
            )

        if method != "POST":
            return self._method_not_allowed("POST")

        data = self._object(payload, {"event"})
        notification = self._notification(data.get("event"))
        row = self.destination_access.destination_row(destination_id)
        destination = self.destinations._destination(row)

        if action == "preview":
            try:
                adapter = self.registry.get(destination.output_type)
                preview = adapter.preview(destination, notification)
            except (KeyError, TypeError, ValueError):
                self.audit.write(
                    actor,
                    "destination.preview",
                    "destination",
                    destination_id,
                    "invalid",
                )
                raise ValueError(
                    "destination cannot preview this notification"
                ) from None
            self.audit.write(
                actor,
                "destination.preview",
                "destination",
                destination_id,
                "success",
                {"output_type": destination.output_type, "private_operation": True},
            )
            return APIResponse(
                200,
                {
                    "preview": {
                        "output_type": preview.output_type,
                        "content_type": preview.content_type,
                        "payload": preview.payload,
                        "metadata": preview.metadata,
                    }
                },
            )

        result = self.outputs.test_delivery(
            actor,
            destination_id,
            notification,
        )
        return APIResponse(
            200,
            {"result": self._delivery_result(result)},
        )
