"""Platform API extension for destination-owned filtering and delegated access."""

from __future__ import annotations

import re
import sqlite3
import time

from urllib.parse import unquote

from api.platform import PlatformAPI as BasePlatformAPI
from logger import log
from api.response import APIResponse
from integrations.catalog import canonical_source
from outputs.settings import (
    custom_transport_values,
    hmac_secret_bytes,
    is_discord_webhook_url,
    merge_api_only_webhook_settings,
    normalize_output_settings,
    validate_destination_secret_url,
    webhook_transport_state,
)
from storage.default_routes import built_in_route_name, is_built_in_route
from storage.destination_access import (
    AccessControlledAuditEventStore,
    AccessControlledDeliveryHistoryStore,
    AccessControlledDestinationStore,
    AccessControlledRouteDestinationStore,
    DestinationAccessStore,
    SystemRoutingRouteStore,
)
from storage.destinations import (
    PRIVATE_NETWORK_WITHDRAWN_NOTICE,
    private_network_escalation,
    withdraw_private_network_approval,
)
from storage.filtering import FilteredPlatformDeliveryService
from storage.ownership import Actor
from storage.system_filtering import SystemDestinationFilterStore
from storage.validation import ConflictError, normalized_name


_DESTINATION_FILTER = re.compile(r"/api/v2/filters/destinations/([0-9a-f]{32})")
_SOURCE_FILTER = re.compile(
    r"/api/v2/filters/destinations/([0-9a-f]{32})/sources/([^/]+)"
)
_USER_DESTINATION_PERMISSIONS = re.compile(
    r"/api/v2/users/([0-9a-f]{32})/destination-permissions"
)


class PlatformAPI(BasePlatformAPI):
    """Expose destination ownership, delegated filtering, and system routing."""

    def __init__(self, database, *args, **kwargs):
        super().__init__(database, *args, **kwargs)
        self.destination_access = DestinationAccessStore(database, audit=self.audit)
        self.destinations = AccessControlledDestinationStore(
            database,
            audit=self.audit,
            access=self.destination_access,
        )
        self.routes = SystemRoutingRouteStore(database, audit=self.audit)
        self.relationships = AccessControlledRouteDestinationStore(
            database,
            audit=self.audit,
            access=self.destination_access,
        )
        self.filters = SystemDestinationFilterStore(
            database,
            audit=self.audit,
            access=self.destination_access,
        )
        self.history = AccessControlledDeliveryHistoryStore(database)
        self.outputs.destinations = self.destinations
        self.portability.destinations = self.destinations
        self.portability.relationships = self.relationships
        self.delivery = FilteredPlatformDeliveryService(
            self.routes,
            self.destinations,
            self.secrets,
            self.history,
            self.registry.delivery_adapters(),
            filters=self.filters,
            relationships=self.relationships,
        )

    def _access_store(self):
        access = getattr(self, "destination_access", None)
        if access is None:
            database = getattr(self, "database", None) or getattr(self.filters, "database", None)
            if database is None:
                raise RuntimeError("destination access store is unavailable")
            access = DestinationAccessStore(database)
            self.destination_access = access
        return access

    def _users_endpoint(self, method, payload, actor) -> APIResponse:
        response = super()._users_endpoint(method, payload, actor)
        if method == "GET" and response.status < 300 and isinstance(response.payload, dict):
            for user in response.payload.get("users", []):
                user["private_destination_count"] = self._access_store().private_destination_count(
                    user["id"]
                )
        return response

    def _user_resource(self, method, payload, actor, user_id, action):
        response = super()._user_resource(method, payload, actor, user_id, action)
        if method == "GET" and action is None and response.status < 300:
            response.payload["user"]["private_destination_count"] = (
                self._access_store().private_destination_count(user_id)
            )
        if method == "DELETE" and response.status < 300:
            self._access_store().clear_user(user_id)
        return response

    def _routes_endpoint(self, method, payload, actor) -> APIResponse:
        if method == "GET" and not self.yaml_resource_authority:
            routes, errors = self.routes.list_visible_safe(actor)
            actual_routes, actual_errors = self.routes.list_actual_visible_safe(actor)
            return APIResponse(
                200,
                {
                    "routes": self._routes_for_actor(
                        [self._route(item) for item in routes], actor
                    ),
                    "actual_routes": self._routes_for_actor(
                        [{**self._route(item), "enabled": item.enabled} for item in actual_routes],
                        actor,
                    ),
                    "errors": errors + [error for error in actual_errors if error not in errors],
                },
            )
        if method == "GET":
            response = super()._routes_endpoint(method, payload, actor)
            if response.status < 300 and isinstance(response.payload, dict):
                listed = response.payload.get("routes")
                if isinstance(listed, list):
                    response.payload["routes"] = self._routes_for_actor(listed, actor)
            return response
        if method != "GET" and self.yaml_resource_authority:
            self._require_admin(actor)
        requested_enabled = None
        if method == "POST" and isinstance(payload, dict):
            self._refuse_route_filters(payload)
            if isinstance(payload.get("enabled"), bool):
                requested_enabled = payload.get("enabled")
            payload = {**payload, "filters": {}}
        response = super()._routes_endpoint(method, payload, actor)
        self._present_route_response(response, actor)
        if (
            requested_enabled is not None
            and response.status < 300
            and isinstance(response.payload, dict)
            and isinstance(response.payload.get("route"), dict)
        ):
            response.payload["route"]["enabled"] = requested_enabled
        return response

    def _route_resource(self, method, payload, actor, route_id):
        if method in {"PATCH", "DELETE"} and self.yaml_resource_authority:
            self._require_admin(actor)
        requested_enabled = None
        if method == "PATCH" and isinstance(payload, dict):
            self._refuse_route_filters(payload)
            if isinstance(payload.get("enabled"), bool):
                requested_enabled = payload.get("enabled")
            payload = {**payload, "filters": {}}
        response = super()._route_resource(method, payload, actor, route_id)
        if (
            response.status < 300
            and isinstance(response.payload, dict)
            and isinstance(response.payload.get("route"), dict)
            and requested_enabled is not None
        ):
            response.payload["route"]["enabled"] = requested_enabled
        self._present_route_response(response, actor)
        return response

    def _present_route_response(self, response, actor) -> None:
        if (
            response.status < 300
            and isinstance(response.payload, dict)
            and isinstance(response.payload.get("route"), dict)
        ):
            response.payload["route"] = self._route_for_actor(response.payload["route"], actor)

    @staticmethod
    def _route_display_name(data) -> str:
        """The route's name without the number that keeps it unique across
        accounts ("Grafana HTTP (6)" shows as "Grafana HTTP"), for a built-in
        route; any other route keeps its name."""

        name = str(data.get("name") or "")
        source = str(data.get("source") or "")
        input_type = str(data.get("input_type") or "")
        if not is_built_in_route(name, source, input_type, data.get("filters")):
            return name
        return built_in_route_name(source, input_type) or name

    def _route_for_actor(self, data, actor):
        """A route as the requester sees it: ``owned`` says whether it is
        theirs, ``display_name`` drops the uniqueness number from their own
        built-in routes, and a regular user is not told another account's
        username. ``name`` is unchanged."""

        owned = str(data.get("owner_user_id") or "") == str(actor.user_id)
        view = {
            **data,
            "owned": owned,
            "display_name": (
                self._route_display_name(data) if owned else str(data.get("name") or "")
            ),
        }
        if not owned and not actor.is_admin and "owner_username" in view:
            view["owner_username"] = ""
        return view

    def _routes_for_actor(self, items, actor):
        """Present a route list; a regular user gets their own routes first,
        then the rest, each part ordered by display name. Administrators
        keep the stored order (priority, then name)."""

        views = [self._route_for_actor(item, actor) for item in items]
        if actor.is_admin:
            return views
        return sorted(
            views,
            key=lambda item: (
                not item["owned"],
                item["display_name"].casefold(),
                str(item.get("id") or ""),
            ),
        )

    @staticmethod
    def _refuse_route_filters(payload) -> None:
        """Routes carry no filters: filtering belongs to each destination.

        An empty ``filters`` object (what older clients send) is accepted and
        ignored; any criteria are refused instead of being dropped silently.
        """

        filters = payload.get("filters")
        if filters in (None, {}):
            return
        raise ValueError(
            "route filters are not supported; set filters per destination "
            "under Filtering (/api/v2/filters/destinations)"
        )

    def _destinations_endpoint(self, method, payload, actor) -> APIResponse:
        route_ids = None
        if method == "GET" and not self.yaml_resource_authority:
            destinations, errors = self.destinations.list_visible_safe(actor)
            listed = []
            for item in destinations:
                try:
                    listed.append(self._destination_for_actor(item, actor))
                except KeyError:
                    # Deleted while the list was read: leave it out rather
                    # than fail the whole list with 404. A row that still
                    # exists is a real error and is not hidden.
                    if self._destination_exists(item.id):
                        raise
                    log.info(
                        "Destination %s was deleted while the list was read; left out.",
                        item.id,
                    )
            return APIResponse(200, {"destinations": listed, "errors": errors})

        if method == "POST" and isinstance(payload, dict):
            if "route_ids" in payload:
                route_ids = payload.get("route_ids")
                payload = {
                    key: value for key, value in payload.items() if key != "route_ids"
                }
            requested_owner = str(payload.get("owner_user_id") or actor.user_id)
            requested_shared = payload.get("shared") is True
            if (
                not self.yaml_resource_authority
                and actor.is_admin
                and requested_owner != actor.user_id
                and not requested_shared
            ):
                return self._create_private_destination_for_user(
                    payload,
                    actor,
                    route_ids=route_ids,
                )

        response = super()._destinations_endpoint(method, payload, actor)
        if method == "POST" and response.status < 300:
            destination = response.payload.get("destination", {})
            destination_id = str(destination.get("id") or "")
            if route_ids is not None:
                try:
                    self.relationships.replace_for_destination(
                        actor,
                        destination_id,
                        route_ids,
                    )
                except Exception:
                    try:
                        if self.yaml_resource_authority:
                            self.configuration_sync.delete_destination(actor, destination_id)
                        else:
                            self.destinations.delete(actor, destination_id)
                    finally:
                        raise
            if not self.yaml_resource_authority:
                response.payload["destination"] = self._destination_for_actor(
                    self.destinations.get(actor, destination_id), actor
                )
        return response

    def _create_private_destination_for_user(self, payload, actor, *, route_ids=None):
        data = self._object(
            payload,
            {
                "owner_user_id",
                "name",
                "output_type",
                "settings",
                "shared",
                "enabled",
                "secret",
            },
        )
        owner_id = self._owner(data, actor)
        output_type = data.get("output_type")
        # The same checks as the normal create, before any write.
        settings, data = self._validated_new_destination(data)
        if not self.destinations.name_available(owner_id, data.get("name")):
            raise ConflictError(
                f"A destination named {str(data.get('name') or '').strip()} already exists."
            )
        secret_value = (
            self._secret_value(data.get("secret"))
            if "secret" in data
            else None
        )
        owner_actor = Actor(owner_id, "user")
        private_store = AccessControlledDestinationStore(
            self.database,
            access=self._access_store(),
            audit=None,
        )
        destination = private_store.create(
            owner_actor,
            owner_id,
            data.get("name"),
            output_type,
            settings=settings,
            shared=False,
            enabled=self._boolean(data, "enabled", True),
        )
        try:
            if secret_value is not None:
                secret = self.secrets.create(
                    owner_actor,
                    owner_id,
                    self._secret_name(destination.name),
                    f"{destination.output_type}-credentials",
                    secret_value,
                )
                destination = private_store.set_secret(
                    owner_actor,
                    destination.id,
                    secret.id,
                )
            if route_ids is not None:
                self.relationships.replace_for_destination(
                    owner_actor,
                    destination.id,
                    route_ids,
                )
                destination = private_store.get(owner_actor, destination.id)
        except Exception:
            try:
                private_store.delete(owner_actor, destination.id)
            finally:
                raise
        self.audit.write(
            actor,
            "destination.create",
            "destination",
            destination.id,
            "success",
            {"output_type": destination.output_type, "shared": False},
        )
        return APIResponse(201, {"destination": self._destination(destination)})

    def _destination_resource(self, method, payload, actor, destination_id, action):
        if self.yaml_resource_authority:
            return super()._destination_resource(
                method, payload, actor, destination_id, action
            )

        if action is not None:
            response = super()._destination_resource(
                method, payload, actor, destination_id, action
            )
            if (
                response.status < 300
                and isinstance(response.payload, dict)
                and isinstance(response.payload.get("destination"), dict)
            ):
                response.payload["destination"] = self._destination_for_actor(
                    self.destinations.get(actor, destination_id), actor
                )
            return response

        if method == "GET":
            destination = self.destinations.get(actor, destination_id)
            return APIResponse(
                200,
                {"destination": self._destination_for_actor(destination, actor)},
            )

        if method == "DELETE":
            self.destinations.delete(actor, destination_id)
            return APIResponse(204)

        if method != "PATCH" or not isinstance(payload, dict):
            return self._method_not_allowed("GET, PATCH, DELETE")

        data = self._object(
            payload,
            {
                "name",
                "output_type",
                "settings",
                "enabled",
                "shared",
                "secret",
                "route_ids",
                "message_style",
            },
        )
        destination = self.destinations.get(actor, destination_id)
        row = self._access_store().destination_row(destination_id)
        self._access_store().require_edit_destination(actor, row)
        self._apply_mobile_message_style(data, destination)

        route_ids = data.pop("route_ids", None) if "route_ids" in data else None
        normalized_routes = None
        if route_ids is not None:
            _destination_row, normalized_routes = self.relationships.validate_for_destination(
                actor,
                destination_id,
                route_ids,
            )

        next_name = data.get("name", destination.name)
        next_type = str(
            data.get("output_type", destination.output_type)
            or destination.output_type
        ).strip().casefold()
        type_changed = next_type != destination.output_type
        if not self.destinations.name_available(
            destination.owner_user_id,
            next_name,
            excluding_id=destination.id,
        ):
            raise ConflictError(
                f"A destination named {str(next_name or '').strip()} already exists."
            )
        if type_changed and "settings" not in data:
            raise ValueError(
                "destination settings are required when changing destination type"
            )
        if type_changed and "secret" not in data:
            raise ValueError(
                "new credentials are required when changing destination type"
            )

        next_settings = merge_api_only_webhook_settings(
            destination.output_type,
            next_type,
            destination.settings,
            data.get("settings", destination.settings),
        )
        normalized_settings = normalize_output_settings(next_type, next_settings)
        # Decide the private-network approval before anything is written
        # (a refused request must not have changed the secret first).
        requested_settings = normalized_settings
        normalized_settings = withdraw_private_network_approval(
            actor,
            next_type,
            destination.settings,
            normalized_settings,
            type_changed=type_changed,
            secret_changed="secret" in data,
        )
        if not actor.is_admin and private_network_escalation(
            destination.settings, normalized_settings
        ):
            raise PermissionError(
                "only administrators can allow private-network destinations"
            )
        approval_withdrawn = normalized_settings is not requested_settings
        normalized_settings, webhook_secret = self._review_webhook_write(
            actor, destination, data, next_type, normalized_settings
        )
        next_settings = normalized_settings
        if webhook_secret is not None:
            data = {**data, "secret": webhook_secret}
        if "secret" in data:
            validate_destination_secret_url(next_type, data.get("secret"))
        if (
            next_type == "email"
            and normalized_settings.get("username")
            and (
                (
                    "secret" in data
                    and not self._email_password_configured(data.get("secret"))
                )
                or (
                    "secret" not in data
                    and not destination.secret_configured
                )
            )
        ):
            raise ValueError(
                "Email destination password is required when username is configured"
            )
        enabled = (
            self._boolean(data, "enabled")
            if "enabled" in data
            else destination.enabled
        )
        shared = (
            self._boolean(data, "shared")
            if "shared" in data
            else destination.shared
        )
        secret_value = (
            self._secret_value(data.get("secret"))
            if "secret" in data
            else None
        )

        def write_secret():
            if secret_value is None:
                return
            target = self.destinations.for_delivery_metadata(actor, destination_id)
            secret_actor = Actor(target.destination.owner_user_id, "user")
            if target.secret_id:
                self.secrets.rotate(secret_actor, target.secret_id, secret_value)
                # Never the value or a hash of it.
                self.destinations._audit(actor, "destination.secret", destination_id, "success", {"rotated": True})
            else:
                secret = self.secrets.create(
                    secret_actor,
                    target.destination.owner_user_id,
                    self._secret_name(str(next_name)),
                    f"{next_type}-credentials",
                    secret_value,
                )
                self.destinations.set_secret(actor, destination_id, secret.id)

        def write_record():
            return self._update_destination_record(
                actor,
                destination,
                next_name=next_name,
                next_type=next_type,
                next_settings=next_settings,
                enabled=enabled,
                shared=shared,
                # An automatic withdrawal is recorded below, with its reason.
                private_network_audit=not approval_withdrawn,
                # A new credential is always recorded.
                credential_changed=secret_value is not None,
            )

        if approval_withdrawn:
            # The record update (one SQLite transaction with every change of
            # this request, including the approval turned off) runs first, so
            # a failure leaves the destination as it was. The new secret is
            # stored only after the approval is off, and the withdrawal is
            # recorded once both have succeeded.
            destination = write_record()
            if secret_value is not None:
                write_secret()
                destination = self.destinations.get(actor, destination_id)
            self.destinations.record_private_network_withdrawal(actor, destination_id)
        else:
            write_secret()
            destination = write_record()
        if not destination.shared:
            self._access_store().clear_destination(destination.id)
        if normalized_routes is not None:
            self.relationships.replace_for_destination(
                actor,
                destination_id,
                normalized_routes,
            )
            destination = self.destinations.get(actor, destination_id)
        return APIResponse(
            200,
            {
                "destination": self._destination_for_actor(destination, actor),
                **self._private_network_notice(approval_withdrawn),
            },
        )

    @staticmethod
    def _private_network_notice(withdrawn: bool) -> dict:
        """Tell the caller the private-network approval was withdrawn."""

        if not withdrawn:
            return {"private_network_approval_withdrawn": False}
        return {
            "private_network_approval_withdrawn": True,
            "notice": PRIVATE_NETWORK_WITHDRAWN_NOTICE,
        }

    def _update_destination_record(
        self,
        actor,
        destination,
        *,
        next_name,
        next_type,
        next_settings,
        enabled,
        shared,
        private_network_audit=True,
        credential_changed=False,
    ):
        """Update an authorized Destination without applying retired Route ownership rules."""

        # This writes the row directly, so it applies the store's rule itself:
        # only an administrator may turn on private-network delivery.
        if not actor.is_admin and private_network_escalation(
            destination.settings, next_settings
        ):
            raise PermissionError(
                "only administrators can allow private-network destinations"
            )
        # Sharing is the owner's choice, or an administrator's (recorded in
        # destination.update below). Another account with edit access may not
        # change it: making a shared destination private also removes every
        # access grant on it.
        if (
            bool(shared) != bool(destination.shared)
            and not actor.is_admin
            and str(destination.owner_user_id) != actor.user_id
        ):
            raise PermissionError(
                "Only the destination's owner or an administrator can change its sharing."
            )
        display, normalized = normalized_name(next_name, "destination name")
        encoded_settings = self.destinations._settings(next_type, next_settings)
        # A save that changes nothing writes and records nothing.
        stored = self.destinations._record(destination.id)
        if (
            not credential_changed
            and str(stored["name"]) == display
            and str(stored["name_normalized"]) == normalized
            and str(stored["output_type"]) == next_type
            and str(stored["settings_json"]) == encoded_settings
            and bool(stored["shared"]) == bool(shared)
            and bool(stored["enabled"]) == bool(enabled)
        ):
            return self.destinations.get(actor, destination.id)
        now = int(time.time())
        try:
            with self.database.transaction() as connection:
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
                        next_type,
                        encoded_settings,
                        1 if shared else 0,
                        1 if enabled else 0,
                        now,
                        destination.id,
                    ),
                )
        except sqlite3.IntegrityError as error:
            raise ConflictError(
                f"A destination named {display} already exists."
            ) from error
        updated = self.destinations.get(actor, destination.id)
        self.destinations._audit(
            actor,
            "destination.update",
            destination.id,
            "success",
            {"output_type": updated.output_type, "shared": updated.shared},
        )
        # Approving or withdrawing in the editor is recorded as the dedicated
        # endpoint records it.
        if private_network_audit:
            self.destinations._audit_private_network_change(
                actor,
                destination.id,
                self.destinations.private_network_allowed(destination.settings),
            )
        return updated

    def _resource_endpoint(self, method, path, payload, actor):
        access = self._access_store()
        permission_match = _USER_DESTINATION_PERMISSIONS.fullmatch(path)
        if permission_match:
            self._require_admin(actor)
            user_id = permission_match.group(1)
            user = self.users.get(user_id)
            if method == "GET":
                return APIResponse(
                    200,
                    {
                        "user": {
                            **self._user(user),
                            "private_destination_count": access.private_destination_count(
                                user_id
                            ),
                        },
                        "destinations": access.list_for_user(actor, user_id),
                    },
                )
            if method == "PUT":
                data = self._object(
                    payload,
                    {
                        "destination_id",
                        "can_edit_destination",
                        "can_manage_filters",
                    },
                )
                if set(data) != {
                    "destination_id",
                    "can_edit_destination",
                    "can_manage_filters",
                }:
                    raise ValueError("all destination permission fields are required")
                result = access.set_for_user(
                    actor,
                    user_id,
                    str(data.get("destination_id") or ""),
                    can_edit_destination=self._boolean(data, "can_edit_destination"),
                    can_manage_filters=self._boolean(data, "can_manage_filters"),
                )
                return APIResponse(200, {"permission": result})
            return self._method_not_allowed("GET, PUT")

        if path == "/api/v2/filters":
            if method != "GET":
                return self._method_not_allowed("GET")
            choices = []
            for destination in self.destinations.list_visible(actor):
                try:
                    row = access.destination_row(destination.id)
                    can_manage = access.can_manage_filters(actor, row)
                    if not actor.is_admin and not can_manage:
                        continue
                    available = self.filters.available_sources(actor, destination.id)
                except KeyError:
                    # Deleted while the list was read: leave it out.
                    if self._destination_exists(destination.id):
                        raise
                    log.info(
                        "Destination %s was deleted while filters were listed; left out.",
                        destination.id,
                    )
                    continue
                choices.append(
                    {
                        "id": destination.id,
                        "name": destination.name,
                        "output_type": destination.output_type,
                        "enabled": destination.enabled,
                        "shared": destination.shared,
                        "owned": actor.user_id == destination.owner_user_id,
                        "can_manage_filters": can_manage,
                        "available_integration_count": len(available),
                    }
                )
            filters = []
            for policy in self.filters.list_visible(actor):
                try:
                    view = self.filters.destination_view(actor, policy["destination_id"])
                except KeyError:
                    if self._destination_exists(policy["destination_id"]):
                        raise
                    log.info(
                        "Destination %s was deleted while filters were listed; left out.",
                        policy["destination_id"],
                    )
                    continue
                filters.append(policy)
                integrations = list(view["integrations"])
                configured = [
                    integration
                    for integration in integrations
                    if integration.get("configured")
                ]
                policy["configured_count"] = len(configured)
                policy["integrations"] = [
                    integration
                    for integration in configured
                    if integration.get("filter_enabled", True)
                ]
                policy["unconfigured_integrations"] = [
                    {
                        "source": integration["source"],
                        "name": integration.get("name"),
                    }
                    for integration in integrations
                    if not integration.get("configured")
                ]
            return APIResponse(200, {"filters": filters, "destinations": choices})

        source_match = _SOURCE_FILTER.fullmatch(path)
        if source_match:
            destination_id, encoded_source = source_match.groups()
            source = canonical_source(unquote(encoded_source))
            if method == "GET":
                view = self.filters.destination_view(actor, destination_id)
                item = next(
                    (
                        integration
                        for integration in view["integrations"]
                        if integration["source"] == source
                    ),
                    None,
                )
                if item is None:
                    raise KeyError("destination integration not found")
                return APIResponse(
                    200,
                    {"destination": view["destination"], "integration": item},
                )
            if method == "PUT":
                row = access.destination_row(destination_id)
                access.require_manage_filters(actor, row)
                data = self._object(payload, {"rules", "enabled"})
                if not data:
                    raise ValueError("filter rules or enabled state are required")
                if "enabled" in data and not isinstance(data["enabled"], bool):
                    raise ValueError("enabled must be a boolean")
                policy = None
                if "rules" in data:
                    policy = self.filters.set_rules(
                        actor,
                        destination_id,
                        source,
                        data["rules"],
                    )
                if "enabled" in data:
                    if "rules" not in data or policy is not None:
                        self.filters.set_enabled(
                            actor,
                            destination_id,
                            source,
                            data["enabled"],
                        )
                view = self.filters.destination_view(actor, destination_id)
                item = next(
                    integration
                    for integration in view["integrations"]
                    if integration["source"] == source
                )
                return APIResponse(
                    200,
                    {"destination": view["destination"], "integration": item},
                )
            if method == "DELETE":
                row = access.destination_row(destination_id)
                access.require_manage_filters(actor, row)
                self.filters.clear_source(actor, destination_id, source)
                return APIResponse(204)
            return self._method_not_allowed("GET, PUT, DELETE")

        destination_match = _DESTINATION_FILTER.fullmatch(path)
        if destination_match:
            destination_id = destination_match.group(1)
            if method == "GET":
                return APIResponse(
                    200,
                    self.filters.destination_view(actor, destination_id),
                )
            if method == "DELETE":
                row = access.destination_row(destination_id)
                access.require_manage_filters(actor, row)
                self.filters.clear_destination(actor, destination_id)
                return APIResponse(204)
            return self._method_not_allowed("GET, DELETE")

        return super()._resource_endpoint(method, path, payload, actor)

    def _audit_read_store(self):
        return AccessControlledAuditEventStore(self.database, clock=self.audit.clock)

    def _dashboard_topology(self, actor) -> dict:
        """The Dashboard's Integrations, Destinations and Routes, counted
        from what the requesting account's own lists show (scope
        "visible"), never the whole installation:

        - destinations: enabled destinations in GET /destinations (own and
          shared);
        - routes: routes in GET /routes "actual_routes" (a regular user's own
          routes, plus another account's route only while it is assigned to a
          destination the user owns or may edit) that deliver to at least
          one of those destinations;
        - integrations: the distinct sources of those routes.
        """
        with self.database.connect() as connection:
            enabled = {
                str(row["id"])
                for row in connection.execute(
                    "SELECT id FROM destinations WHERE enabled = 1 AND (owner_user_id = ? OR shared = 1)",
                    (actor.user_id,),
                ).fetchall()
            }
        routes, _errors = self.routes.list_actual_visible_safe(actor)
        active = [route for route in routes if enabled.intersection(route.destination_ids)]
        return {
            "scope": "visible",
            "integrations": len({str(route.source).strip().lower() for route in active if str(route.source).strip()}),
            "destinations": len(enabled),
            "routes": len({route.id for route in active}),
        }

    def _metrics_endpoint(self, method, actor, history_range) -> APIResponse:
        if method != "GET":
            return self._method_not_allowed("GET")
        windows = {
            "10m": 10 * 60,
            "1h": 60 * 60,
            "1d": 24 * 60 * 60,
            "1m": 31 * 24 * 60 * 60,
            "1y": 366 * 24 * 60 * 60,
        }
        if history_range not in windows:
            raise ValueError("history range is invalid")
        until = int(time.time()) + 1
        since = until - windows[history_range]
        delivery = self.history.metrics(actor, since)
        dashboard = self.history.dashboard(actor, since, until, {"10m": 10, "1h": 12, "1d": 24, "1m": 31, "1y": 12}[history_range])
        topology = self._dashboard_topology(actor)
        applications = self.tokens.list_for_owner(actor, actor.user_id)
        active_applications = sum(
            1 for item in applications if item.enabled and item.revoked_at is None
        )
        if actor.is_admin and self.configuration_sync is not None:
            active_applications += sum(
                1
                for item in self.configuration_sync.legacy_applications()
                if item["enabled"] and item["credential_available"]
            )
        return APIResponse(
            200,
            {
                "metrics": {
                    "range": history_range,
                    "since": since,
                    "destinations": topology["destinations"],
                    "routes": topology["routes"],
                    "applications": active_applications,
                    # "sources" (from the delivery metrics) is the number of
                    # sources with deliveries in the range.
                    **delivery,
                    **dashboard,
                    "topology": topology,
                }
            },
        )

    def _health_endpoint(self, method, actor) -> APIResponse:
        response = super()._health_endpoint(method, actor)
        if response.status < 300 and isinstance(response.payload, dict):
            for check in response.payload.get("checks", []):
                if check.get("key") in {"destination_credentials", "routes"}:
                    check["detail"] = (
                        "available"
                        if check.get("status") == "healthy"
                        else "one or more destinations require attention"
                    )
        return response

    def _portability_export(self, method, actor) -> APIResponse:
        response = super()._portability_export(method, actor)
        if method != "GET" or response.status >= 300:
            return response
        document = response.payload.get("document") if isinstance(response.payload, dict) else None
        if not isinstance(document, dict):
            return response
        username = self.users.get(actor.user_id).username
        document["destinations"] = [
            item
            for item in document.get("destinations", [])
            if item.get("shared") is True or item.get("owner") == username
        ]
        return response

    def _portability_import(self, method, payload, actor):
        response = super()._portability_import(method, payload, actor)
        if method == "POST" and response.status < 300:
            self.filters.migrate_legacy_route_filters(force=True)
        return response

    def _v1_migration_import(self, method, payload, actor):
        response = super()._v1_migration_import(method, payload, actor)
        if method == "POST" and response.status < 300:
            self.filters.migrate_legacy_route_filters(force=True)
        return response

    def _configuration_migration_apply(self, method, payload, actor):
        response = super()._configuration_migration_apply(method, payload, actor)
        if method == "POST" and response.status < 300:
            self.filters.migrate_legacy_route_filters(force=True)
        return response

    def _destination_exists(self, destination_id: str) -> bool:
        with self.database.connect() as connection:
            return connection.execute(
                "SELECT 1 FROM destinations WHERE id = ?", (str(destination_id),)
            ).fetchone() is not None

    def _destination_for_actor(self, item, actor):
        data = self._destination(item)
        row = self._access_store().destination_row(item.id)
        data.update(self._access_store().public_permissions(actor, row))
        self._add_webhook_owner_view(data, item, actor)
        return data

    def _destination_listed(self, item, actor):
        # The list served while the YAML file is still authoritative (the
        # first GET after the migration): the owner gets the same complete
        # transport view as from the database list.
        data = super()._destination_listed(item, actor)
        self._add_webhook_owner_view(data, item, actor)
        return data

    def _add_webhook_owner_view(self, data, item, actor) -> None:
        if "webhook_transport" not in data or actor.user_id != item.owner_user_id:
            return
        warnings, key_stored = self._webhook_transport_owner_view(item)
        data["webhook_transport"]["warnings"] = warnings
        # Whether a signing key is stored (never the key), so the editor
        # can say so.
        data["webhook_transport"]["signing_key_stored"] = key_stored

    def _webhook_transport_owner_view(self, item) -> tuple[list[str], bool]:
        """The owner's view of a generic webhook's custom transport:
        warning codes (discord_url: the values are not used for a Discord
        URL; hmac_secret_missing: signing without a key, which fails closed)
        and whether a signing key is stored."""

        if not custom_transport_values(item.settings):
            return [], False
        credential = self._stored_webhook_credential(item)
        key_stored = bool(hmac_secret_bytes(credential))
        url = credential.get("url") or credential.get("value")
        if is_discord_webhook_url(url):
            return ["discord_url"], key_stored
        if item.settings.get("sign_hmac") is True and not key_stored:
            return ["hmac_secret_missing"], key_stored
        return [], key_stored

    def _destination(self, item):
        data = BasePlatformAPI._destination(item)
        data["owner_username"] = self.users.get(item.owner_user_id).username
        data["route_ids"] = list(
            self.relationships.route_ids_for_destination(
                self._serialization_actor(item.owner_user_id), item.id
            )
        )
        with self.database.connect() as connection:
            data["actual_route_ids"] = [row[0] for row in connection.execute(
                "SELECT route_id FROM route_destinations WHERE destination_id = ? ORDER BY route_id",
                (item.id,),
            )]
        if item.output_type == "webhook":
            # standard, pending_review (custom values kept but not used until
            # the owner reviews and saves) or custom (honoured).
            data["webhook_transport"] = {
                "state": webhook_transport_state(item.settings),
                "warnings": [],
            }
        return data

    def _route(self, item):
        data = BasePlatformAPI._route(item)
        data.pop("destination_id", None)
        data["filters"] = {}
        data["destination_ids"] = list(item.destination_ids)
        data["destination_count"] = len(item.destination_ids)
        data["enabled"] = True
        # Numbered built-in copies ("Checkmk HTTP (2)") belong to different
        # accounts; the route picker names the owner so a user can tell them
        # apart. Destination cards already show the same owner usernames.
        data["owner_username"] = self._route_owner_username(item.owner_user_id)
        return data

    def _route_owner_username(self, owner_user_id):
        cache = self.database.read_cache()
        key = ("route-owner-usernames",)
        names = cache.get(key) if cache is not None else None
        if names is None:
            with self.database.connect() as connection:
                names = {
                    str(row["id"]): str(row["username"])
                    for row in connection.execute("SELECT id, username FROM users")
                }
            if cache is not None:
                cache[key] = names
        return names.get(str(owner_user_id), "")

    @staticmethod
    def _serialization_actor(owner_user_id):
        return Actor(str(owner_user_id), "user")
