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

import json
import re
import socket
import threading
import time
from urllib.parse import urlsplit

from api.access_acceptance import PlatformAPI as AcceptancePlatformAPI
from api.response import APIResponse
from storage.destinations import PRIVATE_NETWORK_CHOICE
from outputs.platform_common import public_address, secret_url
from storage.ownership import Actor
from storage.validation import ConflictError
from logger import log


class PlatformAPI(AcceptancePlatformAPI):
    """Permit bounded admin operations without exposing private configuration."""

    _PRIVATE_NETWORK = re.compile(r"/api/v2/destinations/([0-9a-f]{32})/private-network")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Every path that approves or withdraws private-network delivery
        # records the target as this endpoint does (Gate 2 walk M-1).
        self.destinations.private_network_target = self._private_network_target

    # How long a judged target is reused, so listing destinations does not
    # resolve every host on every load.
    _PRIVATE_TARGET_TTL = 60.0

    def _destinations_endpoint(self, method, payload, actor):
        """The destination list, with each destination's private-network
        state where the caller may see it (Ruben's admin Approve button):
        allow_private_network and private_network_target (whether the saved
        target resolves to a non-public address, judged as
        validate_outbound_url judges it). Never the URL, host or port. An
        administrator gets them for every destination listed, also other
        users' private ones; another user only for their own."""

        response = super()._destinations_endpoint(method, payload, actor)
        if method != "GET" or response.status >= 300 or not isinstance(response.payload, dict):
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
                item["private_network_target"] = self._private_target_is_private(row)
        return response

    def _private_target_is_private(self, row) -> bool:
        """Whether the saved delivery target resolves to an address delivery
        may reach only with private-network approval (public_address, as
        validate_outbound_url uses it). False when it cannot be read or
        resolved."""

        target = self._private_network_target(row)
        if not target:
            return False
        host, _separator, port = target.rpartition(":")
        if not host or not port.isdigit():
            host, port = target, "443"
        host = host.strip("[]")
        now = time.monotonic()
        cache = self.__dict__.setdefault("_private_target_cache", {})
        lock = self.__dict__.setdefault("_private_target_lock", threading.Lock())
        with lock:
            cached = cache.get((host, port))
            if cached and now - cached[0] < self._PRIVATE_TARGET_TTL:
                return cached[1]
        try:
            addresses = {item[4][0] for item in socket.getaddrinfo(host, int(port), type=socket.SOCK_STREAM)}
            private = bool(addresses) and any(not public_address(address) for address in addresses)
        except (OSError, ValueError):
            private = False
        with lock:
            if len(cache) > 1024:
                cache.clear()
            cache[(host, port)] = (now, private)
        return private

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
        return super()._user_resource(method, payload, actor, user_id, action)

    def _destination_resource(self, method, payload, actor, destination_id, action):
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
