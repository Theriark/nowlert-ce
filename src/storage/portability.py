"""Validated, preview-first platform export and v1 YAML migration."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
import unicodedata

from dataclasses import dataclass

import yaml

from integrations.catalog import canonical_source
from outputs.settings import (
    CUSTOM_TRANSPORT_KEY,
    WEBHOOK_TRANSPORT_PENDING,
    normalize_output_settings,
    validate_public_https_url,
    webhook_transport_state,
)
from storage.audit_events import AuditEventStore
from storage.database import Database
from storage.default_routes import is_built_in_route
from storage.destinations import DestinationStore
from storage.ownership import Actor
from storage.route_destinations import RouteDestinationStore
from storage.routes import RouteStore
from storage.sanitize import sanitize_text
from storage.secrets import SecretStore
from storage.validation import normalized_name


PORTABLE_SCHEMA = "nowlert.platform.v2"
LEGACY_PORTABLE_SCHEMA = "nowlert.platform.v1"
MAXIMUM_DOCUMENT_BYTES = 1024 * 1024
MAXIMUM_DESTINATIONS = 500
MAXIMUM_ROUTES = 1000
MAXIMUM_FILTERS = 5000
_FILTER_SOURCE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,79}$")
_SENSITIVE_KEY = re.compile(
    r"(?i)(authorization|cookie|password|secret|token|webhook|api[_-]?key)"
)
MAXIMUM_REDACTED_SETTINGS = 128


def export_safe_settings(settings: dict) -> tuple[dict, list[str]]:
    """Return destination settings with every credential-capable value blanked.

    Webhook header values and body templates are free text an operator can use
    to carry a credential, so they are never exported: header names are kept
    with empty values and ``body_template`` is removed. Every other key whose
    name looks sensitive is blanked, and any text the credential sanitizer
    would change is replaced by its sanitized form. The returned paths name
    what was redacted so import can mark it as needing re-entry.
    """

    redacted: list[str] = []
    safe = _export_safe_value(settings, "", redacted)
    return (safe if isinstance(safe, dict) else {}), redacted


def _export_safe_value(value, path: str, redacted: list[str]):
    if isinstance(value, dict):
        safe = {}
        for key, item in value.items():
            label = str(key)
            child = f"{path}.{label}" if path else label
            if not path and label == "body_template":
                redacted.append(child)
                continue
            if not path and label == "headers":
                if not isinstance(item, dict):
                    # Validation has always required an object; any other
                    # shape is dropped whole rather than exported as text.
                    redacted.append(child)
                    continue
                safe[label] = {}
                for name in item:
                    safe[label][str(name)] = ""
                    redacted.append(f"headers.{name}")
                continue
            if _SENSITIVE_KEY.search(label) and not isinstance(item, bool):
                safe[label] = ""
                redacted.append(child)
                continue
            safe[label] = _export_safe_value(item, child, redacted)
        return safe
    if isinstance(value, list):
        return [
            _export_safe_value(item, f"{path}[{index}]", redacted)
            for index, item in enumerate(value)
        ]
    if isinstance(value, str):
        cleaned = sanitize_text(value)
        if cleaned != value.strip():
            redacted.append(path)
            return cleaned
    return value


@dataclass(frozen=True)
class ImportPlan:
    kind: str
    fingerprint: str
    destinations: tuple[dict, ...]
    routes: tuple[dict, ...]
    warnings: tuple[str, ...]
    errors: tuple[str, ...]

    @property
    def valid(self) -> bool:
        return not self.errors

    def public(self) -> dict:
        return {
            "kind": self.kind,
            "fingerprint": self.fingerprint,
            "valid": self.valid,
            "destinations": [
                {
                    "ref": item["ref"],
                    "owner": item["owner"],
                    "name": item["name"],
                    "output_type": item["output_type"],
                    "shared": item["shared"],
                    "enabled": item["enabled"],
                    "secret_present": bool(item.get("secret_value")),
                    "secret_required": bool(item.get("secret_required")),
                    "settings_reentry": list(item.get("settings_reentry") or ()),
                    "route_refs": list(item.get("route_refs") or ()),
                    "filtering_enabled": bool(item.get("filtering_enabled", True)),
                    "filters": len(item.get("filters") or ()),
                }
                for item in self.destinations
            ],
            "routes": [
                {
                    "ref": item["ref"],
                    "owner": item["owner"],
                    "name": item["name"],
                    "source": item["source"],
                    "input_type": item.get("input_type", ""),
                    "enabled": item["enabled"],
                    # A route the importer already has (a built-in one, or
                    # its own identical route): used, not created.
                    "existing": bool(item.get("existing_id")),
                }
                for item in self.routes
            ],
            "warnings": list(self.warnings),
            "errors": list(self.errors),
            "summary": {
                "destinations": len(self.destinations),
                "routes": sum(1 for item in self.routes if not item.get("existing_id")),
                "routes_existing": sum(1 for item in self.routes if item.get("existing_id")),
                "filters": sum(len(item.get("filters") or ()) for item in self.destinations),
            },
        }


class PlatformPortabilityService:
    """Export safe metadata and import only after an unchanged preview."""

    def __init__(
        self,
        database: Database,
        *,
        secrets: SecretStore | None = None,
        audit: AuditEventStore | None = None,
        clock=time.time,
    ):
        self.database = database
        self.secrets = secrets or SecretStore(database)
        self.audit = audit
        self.clock = clock
        self.destinations = DestinationStore(database, audit=audit)
        self.routes = RouteStore(database, audit=audit)
        self.relationships = RouteDestinationStore(database, audit=audit)

    def export_document(self, actor: Actor) -> dict:
        self._require_admin(actor)
        with self.database.connect() as connection:
            destination_rows = connection.execute(
                """
                SELECT destinations.*, users.username AS owner_username
                FROM destinations
                JOIN users ON users.id = destinations.owner_user_id
                ORDER BY users.username_normalized, destinations.name_normalized
                """
            ).fetchall()
            route_rows = connection.execute(
                """
                SELECT routes.*, users.username AS owner_username
                FROM routes
                JOIN users ON users.id = routes.owner_user_id
                ORDER BY users.username_normalized, routes.priority,
                         routes.name_normalized
                """
            ).fetchall()
            relationship_rows = connection.execute(
                """
                SELECT route_id, destination_id FROM route_destinations
                ORDER BY destination_id, route_id
                """
            ).fetchall()
            filter_rows = connection.execute(
                """
                SELECT destination_id, source, clauses_json
                FROM destination_filters
                ORDER BY destination_id, source
                """
            ).fetchall()
            filter_state_rows = connection.execute(
                """
                SELECT setting_key, value_json
                FROM settings_records
                WHERE namespace = 'destination_filter_enabled'
                """
            ).fetchall()
            filter_master_rows = connection.execute(
                """
                SELECT setting_key, value_json
                FROM settings_records
                WHERE namespace = 'destination_filter_master_enabled'
                """
            ).fetchall()
        destination_refs = {
            str(row["id"]): f"destination-{index}"
            for index, row in enumerate(destination_rows, start=1)
        }
        route_refs = {
            str(row["id"]): f"route-{index}"
            for index, row in enumerate(route_rows, start=1)
        }
        destination_routes: dict[str, list[str]] = {
            str(row["id"]): [] for row in destination_rows
        }
        for relationship in relationship_rows:
            destination_id = str(relationship["destination_id"])
            route_id = str(relationship["route_id"])
            if destination_id in destination_routes and route_id in route_refs:
                destination_routes[destination_id].append(route_refs[route_id])

        disabled_filters = set()
        for row in filter_state_rows:
            try:
                enabled = bool(json.loads(str(row["value_json"])))
            except (TypeError, ValueError, json.JSONDecodeError):
                enabled = True
            if not enabled:
                disabled_filters.add(str(row["setting_key"]))

        disabled_filtering = set()
        for row in filter_master_rows:
            try:
                enabled = bool(json.loads(str(row["value_json"])))
            except (TypeError, ValueError, json.JSONDecodeError):
                enabled = True
            if not enabled:
                disabled_filtering.add(str(row["setting_key"]))

        destination_filters: dict[str, list[dict]] = {
            str(row["id"]): [] for row in destination_rows
        }
        for row in filter_rows:
            destination_id = str(row["destination_id"])
            if destination_id not in destination_filters:
                continue
            source = canonical_source(str(row["source"]))
            try:
                policy = json.loads(str(row["clauses_json"]))
            except (TypeError, ValueError, json.JSONDecodeError) as error:
                raise ValueError("stored destination filter contains invalid JSON") from error
            if not isinstance(policy, (list, dict)):
                raise ValueError("stored destination filter policy is invalid")
            destination_filters[destination_id].append(
                {
                    "source": source,
                    "policy": policy,
                    "enabled": f"{destination_id}:{source}" not in disabled_filters,
                }
            )

        exported_destinations = []
        settings_redacted = 0
        for row in destination_rows:
            settings, redacted = export_safe_settings(
                json.loads(str(row["settings_json"]))
            )
            # An import starts every custom webhook transport pending review,
            # so the export never marks one as active.
            settings.pop(CUSTOM_TRANSPORT_KEY, None)
            settings_redacted += len(redacted)
            exported = {
                "ref": destination_refs[str(row["id"])],
                "owner": str(row["owner_username"]),
                "name": str(row["name"]),
                "output_type": str(row["output_type"]),
                "settings": settings,
                "shared": bool(row["shared"]),
                "enabled": bool(row["enabled"]),
                "secret_required": row["secret_id"] is not None,
                "route_refs": destination_routes[str(row["id"])],
                "filtering_enabled": str(row["id"]) not in disabled_filtering,
                "filters": destination_filters[str(row["id"])],
            }
            if redacted:
                exported["settings_redacted"] = redacted
            exported_destinations.append(exported)

        document = {
            "schema": PORTABLE_SCHEMA,
            "exported_at": int(self.clock()),
            "destinations": exported_destinations,
            "routes": [
                {
                    "ref": route_refs[str(row["id"])],
                    "owner": str(row["owner_username"]),
                    "name": str(row["name"]),
                    "source": str(row["source"]),
                    "input_type": str(row["input_type"] or ""),
                    "priority": int(row["priority"]),
                    "enabled": bool(row["enabled"]),
                }
                for row in route_rows
            ],
        }
        self._audit(actor, "portability.export", "success", {
            "destinations": len(destination_rows),
            "routes": len(route_rows),
            "filters": sum(len(items) for items in destination_filters.values()),
            "secrets_exported": False,
            "settings_redacted": settings_redacted,
        })
        return document

    def preview_document(self, actor: Actor, document) -> ImportPlan:
        self._require_admin(actor)
        fingerprint, decoded, size_error = self._json_document(document)
        if size_error:
            return ImportPlan("portable", fingerprint, (), (), (), (size_error,))
        errors: list[str] = []
        warnings: list[str] = []
        destinations: list[dict] = []
        routes: list[dict] = []
        schema = decoded.get("schema") if isinstance(decoded, dict) else None
        if schema not in {PORTABLE_SCHEMA, LEGACY_PORTABLE_SCHEMA}:
            return ImportPlan(
                "portable",
                fingerprint,
                (),
                (),
                (),
                (
                    f"document schema must be {PORTABLE_SCHEMA} "
                    f"or {LEGACY_PORTABLE_SCHEMA}",
                ),
            )
        raw_destinations = decoded.get("destinations", [])
        raw_routes = decoded.get("routes", [])
        if not isinstance(raw_destinations, list):
            errors.append("destinations must be a list")
            raw_destinations = []
        if not isinstance(raw_routes, list):
            errors.append("routes must be a list")
            raw_routes = []
        if len(raw_destinations) > MAXIMUM_DESTINATIONS:
            errors.append(f"destinations must not exceed {MAXIMUM_DESTINATIONS}")
            raw_destinations = []
        if len(raw_routes) > MAXIMUM_ROUTES:
            errors.append(f"routes must not exceed {MAXIMUM_ROUTES}")
            raw_routes = []

        users = self._users()
        # An import belongs to the person who imports it: every destination and route it creates is
        # owned by the importing administrator, whatever owner the export
        # names. Before, an import kept the exported owner, so the
        # administrator who applied it could neither edit nor delete it.
        importer = users.get(actor.user_id)
        if importer is None:
            raise PermissionError("the importing account does not exist")
        existing_destinations, existing_routes = self._existing_names()
        planned_destination_names = set(existing_destinations)
        # Route names are unique across all accounts, ignoring case.
        planned_route_names = {name for _owner, name in existing_routes}
        destination_refs: dict[str, dict] = {}
        for index, raw in enumerate(raw_destinations, start=1):
            label = f"destination {index}"
            try:
                item = self._portable_destination(
                    raw,
                    users,
                    allow_filters=schema == PORTABLE_SCHEMA,
                    owner_record=importer,
                )
                if item["ref"] in destination_refs:
                    raise ValueError("destination reference is duplicated")
                key = (item["owner_id"], item["name_normalized"])
                if key in planned_destination_names:
                    # Every imported destination belongs to the importer,
                    # so names that were unique per exported owner
                    # can collide ("Nowlert Mobile" of two users, or one
                    # the importer already has). The plan renames such a
                    # destination, deterministically, and says so in the
                    # preview. References are by ref, not
                    # by name, so routes and filters follow.
                    original = item["name"]
                    renamed, renamed_normalized = self._unique_import_name(
                        original,
                        str((raw or {}).get("owner") or "").strip() if isinstance(raw, dict) else "",
                        item["owner_id"],
                        planned_destination_names,
                    )
                    item["name"], item["name_normalized"] = renamed, renamed_normalized
                    key = (item["owner_id"], renamed_normalized)
                    warnings.append(f"{original} will be imported as {renamed}")
                planned_destination_names.add(key)
                destination_refs[item["ref"]] = item
                destinations.append(item)
                if item["secret_required"]:
                    warnings.append(
                        f"{item['name']}: credential was intentionally not exported; "
                        "destination will be imported disabled"
                    )
                api_only, editable = self._reentry_groups(item["settings_reentry"])
                # Each warning is one catalogued template: the destination
                # name and the setting paths are values, never translated.
                if api_only:
                    warnings.append(
                        f"{item['name']}: custom webhook headers and body template were "
                        f"removed from the export ({api_only}); they are API-only "
                        "settings, so set them again with PATCH /api/v2/destinations/<id>; "
                        "the destination will be imported disabled"
                    )
                if (
                    item["output_type"] == "webhook"
                    and webhook_transport_state(item["settings"]) == WEBHOOK_TRANSPORT_PENDING
                ):
                    warnings.append(
                        f"{item['name']}: the custom webhook transport (method, headers, "
                        "body template, timeout, signing) is pending review; until the "
                        "owner reviews and saves the destination, it is delivered as a "
                        "standard POST, but with signing on it sends nothing until a "
                        "signing key is added or signing is switched off"
                    )
                if editable:
                    warnings.append(
                        f"{item['name']}: settings were removed from the export "
                        f"({editable}); set them again in the destination editor; "
                        "the destination will be imported disabled"
                    )
            except (TypeError, ValueError) as error:
                errors.append(f"{label}: {error}")

        route_refs: dict[str, dict] = {}
        # References of routes that failed validation: their error is
        # reported once, so a destination that names one adds no second
        # "route reference ... does not exist" error.
        failed_route_refs: set[str] = set()
        for index, raw in enumerate(raw_routes, start=1):
            label = f"route {index}"
            try:
                item = self._portable_route(raw, users, destination_refs, index=index, owner_record=importer)
                if item["ref"] in route_refs:
                    raise ValueError("route reference is duplicated")
                existing = self._matching_built_in_route(item)
                if existing is not None:
                    # A built-in route every account starts with: the
                    # importer already has it, so the import uses that one
                    # (and assigns it to the imported destinations that
                    # name it) instead of failing on the name.
                    item["existing_id"] = existing["id"]
                    route_refs[item["ref"]] = item
                    routes.append(item)
                    warnings.append(
                        f"{item['name']}: a built-in route that already exists here as {existing['name']}; "
                        "the import uses it and creates no copy"
                    )
                    continue
                owned = self._matching_owned_route(item)
                if owned is not None and not any(
                    route.get("existing_id") == owned["id"] for route in routes
                ):
                    # The importer's own route with the same name, source,
                    # input and filters, typically from re-importing an
                    # export of this installation: used, not copied.
                    item["existing_id"] = owned["id"]
                    route_refs[item["ref"]] = item
                    routes.append(item)
                    warnings.append(
                        f"{item['name']}: a route with the same source, input and filters "
                        "already exists here; the import uses it and creates no copy"
                    )
                    continue
                key = item["name_normalized"]
                if key in planned_route_names:
                    raise ValueError(f"a route named {item['name']} already exists")
                planned_route_names.add(key)
                route_refs[item["ref"]] = item
                routes.append(item)
            except (KeyError, TypeError, ValueError) as error:
                errors.append(f"{label}: {error}")
                if isinstance(raw, dict):
                    failed = str(raw.get("ref") or f"legacy-route-{index}").strip()
                    if failed and failed not in route_refs:
                        failed_route_refs.add(failed)

        # Validate new Destination-owned relationships after both resource sets
        # have been parsed. Translate old Route.destination_ref documents into
        # the same in-memory representation without mutating the submitted data.
        for destination in destinations:
            validated = []
            for route_ref in destination.get("route_refs") or ():
                route = route_refs.get(route_ref)
                if route is None and route_ref in failed_route_refs:
                    # Already reported as that route's own error.
                    continue
                if route is None:
                    errors.append(
                        f"destination {destination['name']}: route reference {route_ref!r} does not exist"
                    )
                    continue
                if (
                    route["owner_id"] != destination["owner_id"]
                    and not destination["shared"]
                ):
                    errors.append(
                        f"destination {destination['name']}: route {route['name']} requires an owned or shared destination"
                    )
                    continue
                if route_ref not in validated:
                    validated.append(route_ref)
            destination["route_refs"] = tuple(validated)

        for route in routes:
            legacy_destination_ref = route.pop("legacy_destination_ref", "")
            if not legacy_destination_ref:
                continue
            destination = destination_refs.get(legacy_destination_ref)
            if destination is None:
                errors.append(
                    f"route {route['name']}: destination reference does not exist"
                )
                continue
            if (
                route["owner_id"] != destination["owner_id"]
                and not destination["shared"]
            ):
                errors.append(
                    f"route {route['name']}: destination must be owned or shared"
                )
                continue
            refs = list(destination.get("route_refs") or ())
            if route["ref"] not in refs:
                refs.append(route["ref"])
            destination["route_refs"] = tuple(refs)

        return ImportPlan(
            "portable",
            fingerprint,
            tuple(destinations),
            tuple(routes),
            tuple(warnings),
            tuple(errors),
        )

    def preview_v1_yaml(self, actor: Actor, source: str) -> ImportPlan:
        self._require_admin(actor)
        raw = str(source or "")
        encoded = raw.encode("utf-8")
        fingerprint = hashlib.sha256(encoded).hexdigest()
        if not encoded or len(encoded) > MAXIMUM_DOCUMENT_BYTES:
            message = "YAML document must contain 1 to 1048576 bytes"
            return ImportPlan("v1_yaml", fingerprint, (), (), (), (message,))
        try:
            decoded = yaml.safe_load(raw)
        except yaml.YAMLError:
            return ImportPlan(
                "v1_yaml", fingerprint, (), (), (), ("YAML document is invalid",)
            )
        if not isinstance(decoded, dict):
            return ImportPlan(
                "v1_yaml", fingerprint, (), (), (), ("YAML root must be an object",)
            )
        users = self._users()
        admin_name = users[actor.user_id]["username"]
        existing_destinations, existing_routes = self._existing_names()
        planned_destination_names = set(existing_destinations)
        planned_route_names = {name for _owner, name in existing_routes}
        errors: list[str] = []
        warnings: list[str] = []
        destinations: list[dict] = []
        routes: list[dict] = []
        references: dict[tuple[str, str], dict] = {}
        outputs = decoded.get("outputs") or {}
        if not isinstance(outputs, dict):
            errors.append("outputs must be an object")
            outputs = {}
        for output_type in ("discord", "teams"):
            group = outputs.get(output_type) or {}
            if not isinstance(group, dict):
                errors.append(f"outputs.{output_type} must be an object")
                continue
            group_enabled = group.get("enabled", True)
            if not isinstance(group_enabled, bool):
                errors.append(f"outputs.{output_type}.enabled must be a boolean")
                group_enabled = False
            for target, settings in group.items():
                if target == "enabled":
                    continue
                if not isinstance(settings, dict):
                    errors.append(f"outputs.{output_type}.{target} must be an object")
                    continue
                value = str(settings.get("webhook") or "").strip()
                if not value or "PASTE_" in value.upper():
                    warnings.append(
                        f"outputs.{output_type}.{target}: placeholder credential skipped"
                    )
                    continue
                try:
                    # The v1 configuration path, as the other errors here.
                    validate_public_https_url(value, f"outputs.{output_type}.{target}.webhook")
                    display, normalized = normalized_name(
                        f"Imported {output_type} {target}",
                        "destination name",
                    )
                    key = (actor.user_id, normalized)
                    if key in planned_destination_names:
                        raise ValueError("destination name already exists")
                    planned_destination_names.add(key)
                    reference = f"{output_type}:{target}"
                    item = {
                        "ref": reference,
                        "owner": admin_name,
                        "owner_id": actor.user_id,
                        "name": display,
                        "name_normalized": normalized,
                        "output_type": output_type,
                        "settings": normalize_output_settings(output_type, {}),
                        "shared": True,
                        "enabled": group_enabled,
                        "secret_required": True,
                        "secret_value": value,
                        "route_refs": [],
                    }
                    references[(output_type, str(target))] = item
                    destinations.append(item)
                except (TypeError, ValueError) as error:
                    errors.append(f"outputs.{output_type}.{target}: {error}")

        routing = decoded.get("routing") or {}
        if not isinstance(routing, dict):
            errors.append("routing must be an object")
            routing = {}
        route_position = 0
        for source_name, raw_route in routing.items():
            if not isinstance(raw_route, dict):
                errors.append(f"routing.{source_name} must be an object")
                continue
            entries = raw_route.get("outputs")
            if entries is None:
                entries = [raw_route]
            if not isinstance(entries, list):
                errors.append(f"routing.{source_name}.outputs must be a list")
                continue
            for position, entry in enumerate(entries, start=1):
                try:
                    if not isinstance(entry, dict):
                        raise ValueError("route must be an object")
                    output_type = str(entry.get("output") or "").casefold()
                    target = str(entry.get("target", "default"))
                    destination = references.get((output_type, target))
                    if destination is None:
                        warnings.append(
                            f"routing.{source_name} entry {position}: target was not "
                            "imported and route was skipped"
                        )
                        continue
                    filters = self._v1_filters(entry.get("match"))
                    display, normalized = normalized_name(
                        f"Imported {source_name} to {output_type} {target} {position}",
                        "route name",
                    )
                    if normalized in planned_route_names:
                        raise ValueError(f"a route named {display} already exists")
                    planned_route_names.add(normalized)
                    source_value = RouteStore._source(source_name)
                    RouteStore._filters(filters)
                    route_position += 1
                    route_ref = f"route-{route_position}"
                    routes.append({
                        "ref": route_ref,
                        "owner": admin_name,
                        "owner_id": actor.user_id,
                        "name": display,
                        "name_normalized": normalized,
                        "source": source_value,
                        "input_type": "",
                        "filters": filters,
                        "priority": min(1000, 100 + position),
                        "enabled": bool(destination["enabled"]),
                    })
                    destination["route_refs"].append(route_ref)
                except (TypeError, ValueError) as error:
                    errors.append(f"routing.{source_name} entry {position}: {error}")
        for destination in destinations:
            destination["route_refs"] = tuple(destination["route_refs"])
        return ImportPlan(
            "v1_yaml",
            fingerprint,
            tuple(destinations),
            tuple(routes),
            tuple(warnings),
            tuple(errors),
        )

    def apply_document(
        self,
        actor: Actor,
        document,
        fingerprint: str,
    ) -> dict:
        with self.database.maintenance():
            plan = self.preview_document(actor, document)
            return self._apply(actor, plan, fingerprint)

    def apply_v1_yaml(
        self,
        actor: Actor,
        source: str,
        fingerprint: str,
    ) -> dict:
        with self.database.maintenance():
            plan = self.preview_v1_yaml(actor, source)
            return self._apply(actor, plan, fingerprint)

    def apply_v1_yaml_with_resources(
        self,
        actor: Actor,
        source: str,
        fingerprint: str,
    ) -> dict:
        """Apply a local migration and retain private rollback handles."""

        with self.database.maintenance():
            plan = self.preview_v1_yaml(actor, source)
            if not plan.valid:
                raise ValueError("import preview contains errors")
            if not fingerprint or not hmac.compare_digest(
                plan.fingerprint,
                str(fingerprint),
            ):
                raise ValueError("import fingerprint does not match the preview")
            return self._apply_plan(actor, plan, include_resources=True)

    def rollback_resources(self, actor: Actor, resources: dict) -> None:
        """Remove only resources created by an interrupted local migration."""

        self._require_admin(actor)
        route_ids = list(resources.get("routes") or ())
        destination_ids = list(resources.get("destinations") or ())
        secret_ids = list(resources.get("secrets") or ())
        with self.database.maintenance():
            self._clear_portable_filter_state(destination_ids)
            for route_id in reversed(route_ids):
                self.routes.delete(actor, route_id)
            for destination_id in reversed(destination_ids):
                self.destinations.delete(
                    self._import_destination_actor(actor, destination_id), destination_id,
                )
            for secret_id in reversed(secret_ids):
                self.secrets.delete(actor, secret_id)

    def _import_destination_actor(self, actor: Actor, destination_id: str) -> Actor:
        self._require_admin(actor)
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT owner_user_id FROM destinations WHERE id = ?", (destination_id,),
            ).fetchone()
        if row is None:
            raise KeyError("destination not found")
        return Actor(str(row["owner_user_id"]), actor.role)

    def _apply(self, actor: Actor, plan: ImportPlan, fingerprint: str) -> dict:
        if not plan.valid:
            raise ValueError("import preview contains errors")
        if not fingerprint or not hmac.compare_digest(
            plan.fingerprint,
            str(fingerprint),
        ):
            raise ValueError("import fingerprint does not match the preview")
        with self.database.maintenance():
            return self._apply_plan(actor, plan)

    def _apply_plan(
        self,
        actor: Actor,
        plan: ImportPlan,
        *,
        include_resources: bool = False,
    ) -> dict:
        self._require_admin(actor)
        created_routes: list[str] = []
        created_destinations: list[str] = []
        created_secrets: list[str] = []
        destination_ids: dict[str, str] = {}
        route_ids: dict[str, str] = {}
        try:
            for item in plan.destinations:
                secret_id = None
                if item.get("secret_value"):
                    metadata = self.secrets.create(
                        actor,
                        item["owner_id"],
                        f"{item['name']} credential",
                        f"{item['output_type']}_credential",
                        item["secret_value"],
                    )
                    secret_id = metadata.id
                    created_secrets.append(metadata.id)
                enabled = bool(
                    item["enabled"]
                    and not (item.get("secret_required") and not secret_id)
                    and not item.get("settings_reentry")
                )
                destination = self.destinations.create(
                    # Trusted admin import keeps its capabilities under the destination owner identity.
                    Actor(item["owner_id"], actor.role),
                    item["owner_id"],
                    item["name"],
                    item["output_type"],
                    secret_id=secret_id,
                    settings=item["settings"],
                    shared=item["shared"],
                    enabled=enabled,
                )
                created_destinations.append(destination.id)
                destination_ids[item["ref"]] = destination.id
            routes_matched = 0
            for item in plan.routes:
                if item.get("existing_id"):
                    route_ids[item["ref"]] = item["existing_id"]
                    routes_matched += 1
                    continue
                route = self.routes.create(
                    actor,
                    item["owner_id"],
                    item["name"],
                    item["source"],
                    input_type=item.get("input_type", ""),
                    filters=item["filters"],
                    priority=item["priority"],
                    enabled=item["enabled"],
                )
                created_routes.append(route.id)
                route_ids[item["ref"]] = route.id
            filters_created = 0
            for item in plan.destinations:
                destination_id = destination_ids[item["ref"]]
                selected = [route_ids[ref] for ref in item.get("route_refs") or ()]
                self.relationships.replace_for_destination(
                    self._import_destination_actor(actor, destination_id),
                    destination_id,
                    selected,
                )
                filters_created += self._install_portable_filters(
                    destination_id,
                    item.get("filters") or (),
                    filtering_enabled=bool(item.get("filtering_enabled", True)),
                )
        except Exception:
            self._clear_portable_filter_state(created_destinations)
            for route_id in reversed(created_routes):
                try:
                    self.routes.delete(actor, route_id)
                except Exception:
                    pass
            for destination_id in reversed(created_destinations):
                try:
                    self.destinations.delete(
                        self._import_destination_actor(actor, destination_id), destination_id,
                    )
                except Exception:
                    pass
            for secret_id in reversed(created_secrets):
                try:
                    self.secrets.delete(actor, secret_id)
                except Exception:
                    pass
            self._audit(actor, f"portability.{plan.kind}.apply", "failed")
            raise
        result = {
            "kind": plan.kind,
            "destinations_created": len(created_destinations),
            "routes_created": len(created_routes),
            "routes_matched": routes_matched,
            "filters_created": filters_created,
            "warnings": list(plan.warnings),
        }
        # The audit event keeps its usual fields; how many built-in routes
        # were reused is in the answer.
        self._audit(actor, f"portability.{plan.kind}.apply", "success", {
            key: value for key, value in result.items() if key != "routes_matched"
        })
        if include_resources:
            return {
                "public": result,
                "resources": {
                    "routes": tuple(created_routes),
                    "destinations": tuple(created_destinations),
                    "secrets": tuple(created_secrets),
                },
            }
        return result

    def _portable_destination(self, raw, users, *, allow_filters: bool = False, owner_record=None) -> dict:
        if not isinstance(raw, dict):
            raise ValueError("must be an object")
        allowed = {
            "ref", "owner", "name", "output_type", "settings", "shared",
            "enabled", "secret_required", "route_refs", "settings_redacted",
        }
        if allow_filters:
            allowed.update({"filters", "filtering_enabled"})
        unknown = set(raw) - allowed
        if unknown:
            raise ValueError(f"unsupported field: {sorted(unknown)[0]}")
        reference = str(raw.get("ref") or "").strip()
        if not reference or len(reference) > 128:
            raise ValueError("reference must contain 1 to 128 characters")
        owner_record = owner_record or self._exported_owner(raw, users)
        display, normalized = normalized_name(raw.get("name"), "destination name")
        output_type = str(raw.get("output_type") or "").strip().casefold()
        raw_settings, reentry = self._redacted_settings(raw)
        settings = normalize_output_settings(output_type, raw_settings)
        # An imported generic webhook's custom transport (method, headers,
        # template, timeout, signing) is never honoured at once: it stays
        # pending review until the owner saves the destination.
        settings.pop(CUSTOM_TRANSPORT_KEY, None)
        shared = self._boolean(raw, "shared", False)
        enabled = self._boolean(raw, "enabled", True)
        required = self._boolean(raw, "secret_required", False)
        raw_route_refs = raw.get("route_refs", [])
        if not isinstance(raw_route_refs, list):
            raise ValueError("route_refs must be a list")
        route_refs = []
        for value in raw_route_refs:
            route_ref = str(value or "").strip()
            if not route_ref or len(route_ref) > 128:
                raise ValueError("route reference must contain 1 to 128 characters")
            if route_ref not in route_refs:
                route_refs.append(route_ref)
        filters = self._portable_filters(raw.get("filters", [])) if allow_filters else ()
        filtering_enabled = raw.get("filtering_enabled", True) if allow_filters else True
        if not isinstance(filtering_enabled, bool):
            raise ValueError("filtering_enabled must be a boolean")
        return {
            "ref": reference,
            "owner": owner_record["username"],
            "owner_id": owner_record["id"],
            "name": display,
            "name_normalized": normalized,
            "output_type": output_type,
            "settings": settings,
            "shared": shared,
            "enabled": enabled,
            "secret_required": required,
            "settings_reentry": reentry,
            "route_refs": tuple(route_refs),
            "filtering_enabled": filtering_enabled,
            "filters": filters,
        }

    @staticmethod
    def _reentry_groups(paths) -> tuple[str, str]:
        """Split re-entry paths into API-only webhook settings and the rest."""

        def listed(values):
            shown = ", ".join(values[:8])
            return shown + ("…" if len(values) > 8 else "")

        api_only = [
            path for path in paths
            if path in {"headers", "body_template"} or path.startswith("headers.")
        ]
        editable = [path for path in paths if path not in api_only]
        return listed(api_only), listed(editable)

    @staticmethod
    def _redacted_settings(raw) -> tuple[dict, tuple[str, ...]]:
        """Drop values a safe export blanked and list them for re-entry.

        A safe export keeps webhook header names with empty values and removes
        ``body_template``. Empty header values cannot be delivered, so they are
        dropped here; the destination is imported disabled until an owner
        re-enters every listed setting.
        """

        settings = raw.get("settings") or {}
        if not isinstance(settings, dict):
            raise ValueError("destination settings must be an object")
        listed = raw.get("settings_redacted", [])
        paths = (
            [str(value or "").strip() for value in listed]
            if isinstance(listed, list) else None
        )
        if (
            paths is None
            or len(paths) > MAXIMUM_REDACTED_SETTINGS
            or any(not path or len(path) > 256 for path in paths)
        ):
            raise ValueError(
                "settings_redacted must be a list of at most 128 setting paths "
                "of 1 to 256 characters"
            )
        reentry: list[str] = []
        for path in paths:
            if path not in reentry:
                reentry.append(path)
        headers = settings.get("headers")
        if isinstance(headers, dict):
            kept = {}
            for name, value in headers.items():
                if isinstance(value, str) and not value.strip():
                    path = f"headers.{name}"
                    if path not in reentry:
                        reentry.append(path)
                else:
                    kept[name] = value
            settings = {**settings, "headers": kept}
        return settings, tuple(reentry)

    def _portable_filters(self, raw_filters) -> tuple[dict, ...]:
        if not isinstance(raw_filters, list):
            raise ValueError("filters must be a list")
        if len(raw_filters) > MAXIMUM_FILTERS:
            raise ValueError(f"filters must not exceed {MAXIMUM_FILTERS}")
        result = []
        seen = set()
        for position, raw in enumerate(raw_filters, start=1):
            if not isinstance(raw, dict):
                raise ValueError(f"filter {position} must be an object")
            unknown = set(raw) - {"source", "policy", "enabled"}
            if unknown:
                raise ValueError(
                    f"filter {position} unsupported field: {sorted(unknown)[0]}"
                )
            source = canonical_source(raw.get("source"))
            if not _FILTER_SOURCE.fullmatch(source):
                raise ValueError(f"filter {position} source is invalid")
            if source in seen:
                raise ValueError(f"filter {position} source is duplicated")
            seen.add(source)
            policy = raw.get("policy")
            if not isinstance(policy, (list, dict)):
                raise ValueError(f"filter {position} policy must be an object or list")
            encoded = json.dumps(
                policy,
                sort_keys=True,
                separators=(",", ":"),
                allow_nan=False,
            )
            if not encoded or len(encoded.encode("utf-8")) > 64 * 1024:
                raise ValueError(f"filter {position} policy is too large")
            enabled = raw.get("enabled", True)
            if not isinstance(enabled, bool):
                raise ValueError(f"filter {position} enabled must be a boolean")
            result.append(
                {"source": source, "policy": policy, "enabled": enabled}
            )
        return tuple(result)

    def _install_portable_filters(
        self,
        destination_id: str,
        filters,
        *,
        filtering_enabled: bool = True,
    ) -> int:
        now = int(self.clock())
        with self.database.transaction() as connection:
            if filtering_enabled:
                connection.execute(
                    """
                    DELETE FROM settings_records
                    WHERE namespace = 'destination_filter_master_enabled'
                      AND setting_key = ?
                    """,
                    (destination_id,),
                )
            else:
                connection.execute(
                    """
                    INSERT INTO settings_records(
                        namespace, setting_key, value_json, updated_at
                    ) VALUES ('destination_filter_master_enabled', ?, 'false', ?)
                    ON CONFLICT(namespace, setting_key) DO UPDATE SET
                        value_json = excluded.value_json,
                        updated_at = excluded.updated_at
                    """,
                    (destination_id, now),
                )
            for item in filters:
                source = str(item["source"])
                encoded = json.dumps(
                    item["policy"],
                    sort_keys=True,
                    separators=(",", ":"),
                    allow_nan=False,
                )
                connection.execute(
                    """
                    INSERT INTO destination_filters(
                        destination_id, source, clauses_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(destination_id, source) DO UPDATE SET
                        clauses_json = excluded.clauses_json,
                        updated_at = excluded.updated_at
                    """,
                    (destination_id, source, encoded, now, now),
                )
                key = f"{destination_id}:{source}"
                if item["enabled"]:
                    connection.execute(
                        """
                        DELETE FROM settings_records
                        WHERE namespace = 'destination_filter_enabled'
                          AND setting_key = ?
                        """,
                        (key,),
                    )
                else:
                    connection.execute(
                        """
                        INSERT INTO settings_records(
                            namespace, setting_key, value_json, updated_at
                        ) VALUES ('destination_filter_enabled', ?, 'false', ?)
                        ON CONFLICT(namespace, setting_key) DO UPDATE SET
                            value_json = excluded.value_json,
                            updated_at = excluded.updated_at
                        """,
                        (key, now),
                    )
        return len(filters)

    def _clear_portable_filter_state(self, destination_ids) -> None:
        if not destination_ids:
            return
        with self.database.transaction() as connection:
            for destination_id in destination_ids:
                connection.execute(
                    """
                    DELETE FROM settings_records
                    WHERE namespace = 'destination_filter_enabled'
                      AND setting_key LIKE ?
                    """,
                    (f"{destination_id}:%",),
                )
                connection.execute(
                    """
                    DELETE FROM settings_records
                    WHERE namespace = 'destination_filter_master_enabled'
                      AND setting_key = ?
                    """,
                    (destination_id,),
                )

    def _portable_route(self, raw, users, destination_refs, *, index: int, owner_record=None) -> dict:
        if not isinstance(raw, dict):
            raise ValueError("must be an object")
        allowed = {
            "ref", "owner", "name", "source", "input_type", "destination_ref",
            "filters", "priority", "enabled",
        }
        unknown = set(raw) - allowed
        if unknown:
            raise ValueError(f"unsupported field: {sorted(unknown)[0]}")
        owner_record = owner_record or self._exported_owner(raw, users)
        display, normalized = normalized_name(raw.get("name"), "route name")
        reference = str(raw.get("ref") or f"legacy-route-{index}").strip()
        if not reference or len(reference) > 128:
            raise ValueError("route reference must contain 1 to 128 characters")
        source = RouteStore._source(raw.get("source"))
        input_type = RouteStore._input_type(raw.get("input_type", ""))
        filters = raw.get("filters") or {}
        RouteStore._filters(filters)
        priority = int(raw.get("priority", 100))
        if not 0 <= priority <= 1000:
            raise ValueError("route priority must be between 0 and 1000")
        legacy_destination_ref = str(raw.get("destination_ref") or "").strip()
        if legacy_destination_ref and legacy_destination_ref not in destination_refs:
            raise KeyError(legacy_destination_ref)
        return {
            "ref": reference,
            "owner": owner_record["username"],
            "owner_id": owner_record["id"],
            "name": display,
            "name_normalized": normalized,
            "source": source,
            "input_type": input_type,
            "legacy_destination_ref": legacy_destination_ref,
            "filters": filters,
            "priority": priority,
            "enabled": self._boolean(raw, "enabled", True),
        }

    def _matching_built_in_route(self, item) -> dict | None:
        """The importer's own copy of the same built-in route, when the
        imported route is a built-in one: same source and input, no filters,
        the built-in name (perhaps numbered)."""

        if not is_built_in_route(item["name"], item["source"], item.get("input_type", ""), item["filters"]):
            return None
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT id, name, filters_json FROM routes
                WHERE owner_user_id = ? AND source = ? AND input_type = ?
                ORDER BY created_at, id
                """,
                (item["owner_id"], item["source"], item.get("input_type", "")),
            ).fetchall()
        for row in rows:
            try:
                filters = json.loads(str(row["filters_json"] or "{}"))
            except (TypeError, ValueError):
                continue
            if not filters and is_built_in_route(row["name"], item["source"], item.get("input_type", ""), filters):
                return {"id": str(row["id"]), "name": str(row["name"])}
        return None

    def _matching_owned_route(self, item) -> dict | None:
        """The importer's own route with the same name (ignoring case),
        source, input, filters and enabled state, or None. A route of that
        name that differs in any of these, or belongs to another account, is
        no match (the same-name error reports it)."""

        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT id, name, source, input_type, filters_json, enabled FROM routes
                WHERE owner_user_id = ? AND name_normalized = ?
                """,
                (item["owner_id"], item["name_normalized"]),
            ).fetchone()
        if row is None:
            return None
        if str(row["source"]) != item["source"]:
            return None
        if str(row["input_type"] or "") != item.get("input_type", ""):
            return None
        if bool(row["enabled"]) != bool(item.get("enabled", True)):
            return None
        try:
            # Both sides in the stored form (lists, values normalized).
            stored = json.loads(str(row["filters_json"] or "{}")) or {}
            imported = json.loads(RouteStore._filters(item["filters"] or {}))
        except (TypeError, ValueError):
            return None
        if stored != imported:
            return None
        return {"id": str(row["id"]), "name": str(row["name"])}

    def _users(self) -> dict[str, dict]:
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT id, username, username_normalized FROM users"
            ).fetchall()
        return {
            str(row["id"]): {
                "id": str(row["id"]),
                "username": str(row["username"]),
                "normalized": str(row["username_normalized"]),
            }
            for row in rows
        }

    def _existing_names(self):
        with self.database.connect() as connection:
            destinations = {
                (str(row["owner_user_id"]), str(row["name_normalized"]))
                for row in connection.execute(
                    "SELECT owner_user_id, name_normalized FROM destinations"
                )
            }
            routes = {
                (str(row["owner_user_id"]), str(row["name_normalized"]))
                for row in connection.execute(
                    "SELECT owner_user_id, name_normalized FROM routes"
                )
            }
        return destinations, routes

    @staticmethod
    def _json_document(document):
        try:
            encoded = json.dumps(
                document,
                sort_keys=True,
                separators=(",", ":"),
                allow_nan=False,
            ).encode("utf-8")
        except (TypeError, ValueError):
            return "", None, "document must contain JSON values"
        fingerprint = hashlib.sha256(encoded).hexdigest()
        if not encoded or len(encoded) > MAXIMUM_DOCUMENT_BYTES:
            return fingerprint, None, "document must not exceed 1048576 bytes"
        return fingerprint, document, None

    @staticmethod
    def _boolean(value, key, default):
        item = value.get(key, default)
        if not isinstance(item, bool):
            raise ValueError(f"{key} must be a boolean")
        return item

    @staticmethod
    def _v1_filters(value) -> dict:
        if value is None:
            return {}
        if not isinstance(value, dict):
            raise ValueError("match must be an object")
        unknown = set(value) - {"hosts"}
        if unknown:
            raise ValueError(f"unsupported v1 match field: {sorted(unknown)[0]}")
        hosts = value.get("hosts")
        if hosts is None:
            return {}
        return {"hosts": hosts if isinstance(hosts, list) else [hosts]}

    @staticmethod
    def _normalized_username(value: str) -> str:
        return unicodedata.normalize("NFKC", str(value or "")).strip().casefold()

    @staticmethod
    def _unique_import_name(name, exported_owner, owner_id, taken) -> tuple[str, str]:
        # "<name> (<exported owner>)", then " (2)", " (3)" and so on, the
        # first one free among the existing and the planned names. The same
        # document over the same installation always gives the same names.
        base = f"{name} ({exported_owner})" if exported_owner else name
        for number in range(1, 10000):
            candidate = base if number == 1 and base != name else f"{base} ({number})"
            if number == 1 and base == name:
                continue
            try:
                display, normalized = normalized_name(candidate, "destination name")
            except ValueError:
                # Too long for a name: shorten the original part only.
                suffix = candidate[len(name):]
                display, normalized = normalized_name(name[: 128 - len(suffix)].rstrip() + suffix, "destination name")
            if (owner_id, normalized) not in taken:
                return display, normalized
        raise ValueError("destination name already exists for this owner")

    def _exported_owner(self, raw, users) -> dict:
        owner = str(raw.get("owner") or "").strip()
        owner_normalized = self._normalized_username(owner)
        owner_record = next(
            (value for value in users.values() if value["normalized"] == owner_normalized),
            None,
        )
        if owner_record is None:
            raise ValueError("owner does not exist on this instance")
        return owner_record

    @staticmethod
    def _require_admin(actor: Actor) -> None:
        if not actor.is_admin:
            raise PermissionError("administrator role is required")

    def _audit(self, actor, action, outcome, details=None):
        if self.audit is not None:
            self.audit.write(actor, action, "platform_state", None, outcome, details)
