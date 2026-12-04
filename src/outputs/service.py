"""Ownership-safe preview and single-attempt test-delivery service."""

from __future__ import annotations

from dataclasses import replace
import uuid

from logger import log
from models import Notification
from outputs.platform import OutputPreview, PlatformOutputRegistry
from storage.audit_events import AuditEventStore
from storage.delivery import DeliveryResult
from storage.destinations import Destination, DestinationStore
from storage.ownership import Actor
from storage.secrets import SecretStore


class PlatformOutputService:
    _TEST_OUTPUT_NAMES = {
        "discord": "Discord",
        "teams": "Microsoft Teams",
        "slack": "Slack",
        "webhook": "Generic webhook",
        "email": "Email",
        "nowlert_mobile": "Nowlert Mobile",
        "mqtt": "MQTT",
        "ntfy": "ntfy",
    }

    def __init__(
        self,
        destinations: DestinationStore,
        secrets: SecretStore,
        registry: PlatformOutputRegistry,
        *,
        audit: AuditEventStore | None = None,
    ):
        self.destinations = destinations
        self.secrets = secrets
        self.registry = registry
        self.audit = audit

    @staticmethod
    def _with_message_style(
        destination: Destination,
        message_style: str | None,
    ) -> Destination:
        if message_style is None:
            return destination
        style = str(message_style or "").strip().casefold()
        if style not in {"modern", "classic"}:
            raise ValueError("message style must be modern or classic")
        settings = dict(destination.settings or {})
        if destination.output_type == "discord":
            settings["components_v2"] = style == "modern"
        elif destination.output_type in {"teams", "slack", "webhook"}:
            settings["message_style"] = style
        else:
            return destination
        return replace(destination, settings=settings)

    def preview(
        self,
        actor: Actor,
        destination_id: str,
        notification: Notification,
        *,
        message_style: str | None = None,
    ) -> OutputPreview:
        try:
            destination = self.destinations.get(actor, destination_id)
            destination = self._with_message_style(destination, message_style)
            adapter = self.registry.get(destination.output_type)
            if getattr(adapter, "previews_credential", False):
                # A custom transport's Preview shows what the credential
                # decides (signed, failing closed, or a Discord URL delivered
                # natively), never the credential itself; and only to the
                # owner, since even "a Discord URL" says something about it.
                known, secret_value = (
                    self._webhook_secret(actor, destination_id)
                    if actor.user_id == destination.owner_user_id
                    else (False, None)
                )
                preview = adapter.preview(
                    destination,
                    notification,
                    secret_value,
                    credential_known=known,
                )
            else:
                preview = adapter.preview(destination, notification)
        except PermissionError:
            self._audit(actor, "destination.preview", destination_id, "denied")
            raise PermissionError("destination is not available") from None
        except (KeyError, TypeError, ValueError):
            self._audit(actor, "destination.preview", destination_id, "invalid")
            raise ValueError("destination cannot preview this notification") from None
        self._audit(
            actor,
            "destination.preview",
            destination_id,
            "success",
            {"output_type": destination.output_type},
        )
        return preview

    def _webhook_secret(self, actor, destination_id):
        """(known, credential bytes) of the owner's webhook; (False, None)
        when it cannot be read. A disabled row counts too: its Preview shows
        the same fail-closed line as its card and editor (Test Engineer I-1),
        so the read checks apply but not "enabled"."""

        try:
            target = self.destinations.for_delivery_metadata(actor, destination_id)
            if target.secret_id is None:
                return True, None
            return True, self.secrets.resolve(
                Actor(target.destination.owner_user_id, "user"), target.secret_id
            )
        except (KeyError, PermissionError, RuntimeError, ValueError):
            return False, None

    @classmethod
    def _canonical_destination_test(
        cls,
        destination: Destination,
        notification: Notification,
    ) -> Notification:
        metadata = (
            notification.metadata
            if isinstance(notification.metadata, dict)
            else {}
        )
        component = str(metadata.get("component") or "").strip().casefold()
        if component != "destination test":
            return notification

        name = str(destination.name or "Destination").strip()
        output_name = cls._TEST_OUTPUT_NAMES.get(
            destination.output_type,
            destination.output_type.replace("_", " ").title(),
        )
        return Notification(
            source="nowlert",
            category="event",
            status="information",
            title=f"{name} test delivery",
            body=(
                "This is a safe Nowlert test for the "
                f'{output_name} destination "{name}".'
            ),
            metadata={
                "provider": "Nowlert",
                "severity": "information",
                "host": name,
                "component": "Destination test",
                "format": "event-api-v1",
                "output": destination.output_type,
                "synthetic": True,
                **({"event_id": uuid.uuid4().hex} if destination.output_type == "nowlert_mobile" else {}),
            },
        )

    def test_delivery(
        self,
        actor: Actor,
        destination_id: str,
        notification: Notification,
        *,
        message_style: str | None = None,
    ) -> DeliveryResult:
        try:
            target = self.destinations.for_delivery(actor, destination_id)
        except (KeyError, PermissionError):
            result = DeliveryResult(False, error_code="destination_unavailable")
            self._audit_result(actor, destination_id, result)
            return result
        try:
            destination = self._with_message_style(
                target.destination,
                message_style,
            )
            adapter = self.registry.get(destination.output_type)
            notification = self._canonical_destination_test(
                destination,
                notification,
            )
        except (KeyError, ValueError):
            result = DeliveryResult(False, error_code="adapter_unavailable")
            self._audit_result(actor, destination_id, result)
            return result

        secret_value = None
        if target.secret_id is not None:
            try:
                secret_owner = Actor(target.destination.owner_user_id, "user")
                secret_value = self.secrets.resolve(secret_owner, target.secret_id)
            except (KeyError, PermissionError, RuntimeError, ValueError):
                result = DeliveryResult(False, error_code="secret_unavailable")
                self._audit_result(actor, destination_id, result)
                return result
        try:
            result = adapter.deliver(destination, secret_value, notification)
        except Exception:
            result = DeliveryResult(False, error_code="delivery_exception")
        if not isinstance(result, DeliveryResult):
            result = DeliveryResult(False, error_code="invalid_adapter_result")
        self._audit_result(actor, destination_id, result)
        return result

    def _audit_result(self, actor, destination_id, result):
        recorded = True
        try:
            self.destinations.record_test_result(
                actor,
                destination_id,
                result,
            )
        except (KeyError, PermissionError) as error:
            # Never silent: the card would keep showing an older result.
            recorded = False
            log.warning(
                "Send test result for destination %s was not stored: %s",
                destination_id,
                type(error).__name__,
            )

        self._audit(
            actor,
            "destination.test",
            destination_id,
            "success" if result.success else "failed",
            {
                "error_code": result.error_code,
                "response_status": result.response_status,
                "retryable": result.retryable,
                "safe_error": str(result.safe_error or "")[:500],
                "result_recorded": recorded,
            },
        )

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
