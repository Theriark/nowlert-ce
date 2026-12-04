"""Previewable v2 platform adapters for every supported output type."""

from __future__ import annotations

import hashlib
import hmac
import json
import socket

from dataclasses import dataclass, replace
from urllib.parse import urlsplit

import requests

from config import config
from formatters.classic_card_v1 import classic_card_v1_from_discord_payload
from formatters.slack import SlackFormatter
from formatters.nowlert_mobile import mobile_payload
from models import Notification
from outputs.discord import DiscordOutput
from outputs.email import EmailOutput
from outputs.outbound_http import OutboundPolicy, OutboundRefused, outbound_request
from outputs.platform_common import (
    decode_secret,
    event_identifier,
    http_delivery_result,
    refused_delivery_result,
    render_template,
    request_failure,
    safe_event_envelope,
    secret_url,
    validate_outbound_url,
)
from outputs.settings import (
    SLACK_WEBHOOK_HOSTS,
    WEBHOOK_BODY_LIMIT,
    WEBHOOK_TRANSPORT_CUSTOM,
    check_custom_transport,
    credential_headers,
    hmac_secret_bytes,
    is_discord_webhook_url,
    normalize_output_settings,
    validate_mobile_publish_key,
    webhook_transport_state,
)
from outputs.teams import TeamsModernImageUnavailable, TeamsOutput
from outputs.teams_modern_image import (
    publish_teams_modern_image as publish_modern_card_image,
)
from storage.delivery import DeliveryResult
from storage.destinations import Destination


@dataclass(frozen=True)
class OutputPreview:
    output_type: str
    content_type: str
    payload: dict
    metadata: dict


class PlatformOutputAdapter:
    output_type = ""

    def preview(
        self,
        destination: Destination,
        notification: Notification,
    ) -> OutputPreview:
        raise NotImplementedError

    def deliver(
        self,
        destination: Destination,
        secret_value: bytes | None,
        notification: Notification,
    ) -> DeliveryResult:
        raise NotImplementedError

    def __call__(self, destination, secret_value, notification):
        return self.deliver(destination, secret_value, notification)


class _HTTPAdapter(PlatformOutputAdapter):
    def __init__(self, *, http_client=requests, resolver=socket.getaddrinfo):
        self.http_client = http_client
        self.resolver = resolver

    def _url(self, value, settings) -> str:
        return validate_outbound_url(
            value,
            allow_private_network=bool(settings.get("allow_private_network")),
            resolver=self.resolver,
        )

    def _policy(self, settings, *, allowed_hosts=None) -> OutboundPolicy:
        """The rules every hop of this destination's delivery must satisfy."""

        return OutboundPolicy(
            allow_private_network=bool((settings or {}).get("allow_private_network")),
            allowed_hosts=allowed_hosts,
            resolver=self.resolver,
        )

    def _post(self, url, *, payload, timeout, policy, headers=None):
        try:
            response = outbound_request(
                self.http_client,
                url,
                policy=policy,
                json=payload,
                headers=headers,
                timeout=timeout,
            )
        except OutboundRefused as error:
            return refused_delivery_result(error.code)
        except requests.RequestException as error:
            return request_failure(error)
        except Exception:
            return DeliveryResult(False, error_code="transport_error")
        return self._response_result(response)

    def _response_result(self, response):
        return http_delivery_result(response)


class DiscordPlatformAdapter(_HTTPAdapter):
    output_type = "discord"

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.output = DiscordOutput()

    def preview(self, destination, notification):
        settings = normalize_output_settings("discord", destination.settings)
        source = str(notification.source or "").casefold()
        formatter = self.output.source_formatters.get(
            source,
            self.output.default_formatter,
        )
        if settings["components_v2"] and hasattr(formatter, "format_components_v2"):
            payload = formatter.format_components_v2(notification)
        elif (
            source == "prometheus"
            and hasattr(formatter, "format_discord_classic")
        ):
            payload = formatter.format_discord_classic(notification)
        else:
            payload = formatter.format(notification)
        payload = formatter._sanitize_payload(payload)
        return OutputPreview(
            "discord",
            "application/json",
            payload,
            {"formatter": formatter.__class__.__name__},
        )

    def deliver(self, destination, secret_value, notification):
        try:
            settings = normalize_output_settings("discord", destination.settings)
            source = str(notification.source or "").casefold()
            url = self._url(
                secret_url(secret_value),
                destination.settings,
            )

            if settings["components_v2"]:
                formatter = self.output.source_formatters.get(
                    source,
                    self.output.default_formatter,
                )
                image = self.output.render_modern_image(
                    notification,
                    formatter,
                )
                if image is not None:
                    filename = (
                        self.output.modern_image_filename(
                            source
                        )
                    )
                    url = self.output._delivery_webhook(
                        url,
                        {},
                        wait=True,
                    )
                    try:
                        response = outbound_request(
                            self.http_client,
                            url,
                            policy=self._policy(destination.settings),
                            data={
                                "payload_json": json.dumps(
                                    self.output.modern_image_payload(
                                        source,
                                        filename,
                                    ),
                                    separators=(",", ":"),
                                    ensure_ascii=False,
                                ),
                            },
                            files={
                                "files[0]": (
                                    filename,
                                    image,
                                    "image/png",
                                )
                            },
                            timeout=15,
                        )
                    except OutboundRefused as error:
                        return refused_delivery_result(error.code)
                    except requests.RequestException as error:
                        return request_failure(error)
                    except Exception:
                        return DeliveryResult(
                            False,
                            error_code="transport_error",
                        )
                    result = http_delivery_result(response)
                    if not result.success:
                        return result
                    if not self.output._image_attachment_verified(
                        response,
                        filename,
                    ):
                        return DeliveryResult(
                            False,
                            response_status=int(
                                response.status_code
                            ),
                            error_code=(
                                "discord_attachment_unverified"
                            ),
                            safe_error=(
                                "Discord accepted the message "
                                "but did not retain the "
                                "rendered image attachment."
                            ),
                        )
                    return result

            preview = self.preview(destination, notification)
            url = self._url(
                secret_url(secret_value),
                destination.settings,
            )
            formatter = self.output.source_formatters.get(
                str(notification.source or "").casefold(),
                self.output.default_formatter,
            )
            thumbnail = self.output._thumbnail_media(preview.payload)
            local_reference = (
                isinstance(thumbnail, dict)
                and str(thumbnail.get("url") or "").startswith(
                    "nowlert-asset://"
                )
            )
            icon = self.output._local_icon(
                preview.payload,
                formatter,
            )
            if local_reference and icon is None:
                return DeliveryResult(
                    False,
                    error_code="discord_icon_unavailable",
                    safe_error=(
                        "The packaged Discord notification icon "
                        "is unavailable."
                    ),
                )
            url = self.output._delivery_webhook(
                url,
                preview.payload,
                wait=icon is not None,
            )
        except ValueError:
            return DeliveryResult(
                False,
                error_code="invalid_destination",
            )

        if icon is None:
            return self._post(
                url,
                payload=preview.payload,
                timeout=15,
                policy=self._policy(destination.settings),
            )

        filename, path, thumbnail = icon
        thumbnail["url"] = f"attachment://{filename}"
        preview.payload["attachments"] = [
            {
                "id": 0,
                "filename": filename,
            }
        ]

        try:
            with path.open("rb") as stream:
                response = outbound_request(
                    self.http_client,
                    url,
                    policy=self._policy(destination.settings),
                    data={
                        "payload_json": json.dumps(
                            preview.payload,
                            separators=(",", ":"),
                            ensure_ascii=False,
                        ),
                    },
                    files={
                        "files[0]": (
                            filename,
                            stream,
                            "image/png",
                        )
                    },
                    timeout=15,
                )
        except OutboundRefused as error:
            return refused_delivery_result(error.code)
        except requests.RequestException as error:
            return request_failure(error)
        except OSError:
            return DeliveryResult(
                False,
                error_code="discord_icon_unavailable",
                safe_error=(
                    "The packaged Discord notification icon "
                    "could not be opened."
                ),
            )
        except Exception:
            return DeliveryResult(
                False,
                error_code="transport_error",
            )

        result = http_delivery_result(response)
        if not result.success:
            return result

        if settings["components_v2"] and not self.output._attachment_verified(
            response,
            filename,
        ):
            return DeliveryResult(
                False,
                response_status=int(response.status_code),
                error_code="discord_attachment_unverified",
                safe_error=(
                    "Discord accepted the message but did not "
                    "retain the packaged image attachment."
                ),
            )

        return result


class TeamsPlatformAdapter(_HTTPAdapter):
    output_type = "teams"

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.output = TeamsOutput()

    def preview(self, destination, notification):
        settings = normalize_output_settings(
            "teams",
            destination.settings,
        )
        source = str(notification.source or "").casefold()
        modern_formatter = self.output.source_formatters.get(
            source,
            self.output.default_formatter,
        )

        requested_style = settings["message_style"]
        formatter = modern_formatter
        rendered_style = "modern"
        modern_image = False
        formatter_name = formatter.__class__.__name__

        if requested_style == "classic":
            formatter = self.output.classic_source_formatters.get(
                source,
                self.output.classic_formatter,
            )
            formatter_name = formatter.__class__.__name__
            rendered_style = "classic"
            payload = formatter._sanitize_payload(
                formatter.format(notification)
            )
        else:
            try:
                payload, modern_image = self.output.modern_payload(
                    notification,
                    formatter,
                )
                formatter_name = "DiscordModernImageRenderer"
            except TeamsModernImageUnavailable as error:
                payload = {
                    "error": "teams_modern_image_unavailable",
                    "message": str(error),
                }
                payload_bytes = self.output.payload_size(payload)
                return OutputPreview(
                    "teams",
                    "application/json",
                    payload,
                    {
                        "formatter": "DiscordModernImageRenderer",
                        "message_style": requested_style,
                        "modern_image": False,
                        "rendered_style": rendered_style,
                        "payload_bytes": payload_bytes,
                        "payload_limit_bytes": self.output.MAX_PAYLOAD_BYTES,
                        "error_code": "teams_modern_image_unavailable",
                        "safe_error": str(error),
                    },
                )

        payload_bytes = self.output.payload_size(payload)
        return OutputPreview(
            "teams",
            "application/json",
            payload,
            {
                "formatter": formatter_name,
                "message_style": requested_style,
                "modern_image": modern_image,
                "rendered_style": rendered_style,
                "payload_bytes": payload_bytes,
                "payload_limit_bytes": self.output.MAX_PAYLOAD_BYTES,
            },
        )

    def deliver(self, destination, secret_value, notification):
        try:
            preview = self.preview(destination, notification)
        except ValueError:
            return DeliveryResult(False, error_code="invalid_destination")

        error_code = str(preview.metadata.get("error_code") or "")
        if error_code:
            return DeliveryResult(
                False,
                error_code=error_code,
                safe_error=str(preview.metadata.get("safe_error") or ""),
            )

        try:
            url = self._url(secret_url(secret_value), destination.settings)
        except ValueError:
            return DeliveryResult(False, error_code="invalid_destination")

        payload_bytes = self.output.payload_size(preview.payload)
        if payload_bytes > self.output.MAX_PAYLOAD_BYTES:
            return DeliveryResult(
                False,
                error_code="teams_payload_too_large",
                safe_error=(
                    f"Microsoft Teams payload is {payload_bytes} bytes and "
                    f"exceeds the {self.output.MAX_PAYLOAD_BYTES}-byte limit."
                ),
            )
        return self._post(
            url,
            payload=preview.payload,
            timeout=15,
            policy=self._policy(destination.settings),
        )


class SlackPlatformAdapter(_HTTPAdapter):
    output_type = "slack"

    # Exact provider tokens only: response bodies can contain credentials or URLs.
    _SAFE_ERROR_TOKENS = frozenset({
        "invalid_blocks", "invalid_payload", "no_text", "too_many_attachments",
        "action_prohibited", "channel_is_archived", "channel_not_found",
        "invalid_token", "no_active_hooks", "no_service", "no_service_id",
        "no_team", "posting_to_general_channel_denied", "team_disabled",
        "user_not_found",
    })

    def _response_result(self, response):
        result = super()._response_result(response)
        if not result.success:
            token = str(getattr(response, "text", "") or "").strip()
            if token in self._SAFE_ERROR_TOKENS:
                return replace(result, safe_error=f"{result.safe_error} (Slack: {token})")
        return result

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.formatter = SlackFormatter()
        self.discord_modern_output = DiscordOutput()

    def _modern_image_payload(self, notification):
        """Reuse the exact Discord Modern rendered card in Slack."""

        try:
            image = self.discord_modern_output.render_modern_image(
                notification
            )
        except Exception:
            return None
        if image is None:
            return None

        image_url = publish_modern_card_image(config, image)
        if not image_url:
            return None

        title = (
            notification.title
            or notification.subject
            or notification.job_name
            or "Nowlert notification"
        )
        alt_text = self.formatter._truncate(
            f"{notification.source or 'Nowlert'}: {title}",
            200,
        )
        return self.formatter._sanitize_payload(
            {
                "text": alt_text,
                "blocks": [
                    {
                        "type": "image",
                        "image_url": image_url,
                        "alt_text": alt_text,
                    }
                ],
            }
        )

    def preview(self, destination, notification):
        settings = normalize_output_settings(
            "slack",
            destination.settings,
        )
        requested_style = settings["message_style"]

        if requested_style == "classic":
            payload = self.formatter.format(
                notification,
                include_metadata=settings["include_metadata"],
            )
            return OutputPreview(
                "slack",
                "application/json",
                payload,
                {
                    "formatter": self.formatter.__class__.__name__,
                    "message_style": "classic",
                    "modern_image": False,
                    "rendered_style": "classic",
                },
            )

        payload = self._modern_image_payload(notification)
        if payload is None:
            safe_error = (
                "Slack Modern Card requires the shared rendered image "
                "to be published from the public Nowlert media endpoint."
            )
            return OutputPreview(
                "slack",
                "application/json",
                {
                    "error": "slack_modern_image_unavailable",
                    "message": safe_error,
                },
                {
                    "formatter": "DiscordModernImageRenderer",
                    "message_style": "modern",
                    "modern_image": False,
                    "rendered_style": "modern",
                    "error_code": "slack_modern_image_unavailable",
                    "safe_error": safe_error,
                },
            )

        return OutputPreview(
            "slack",
            "application/json",
            payload,
            {
                "formatter": "DiscordModernImageRenderer",
                "message_style": "modern",
                "modern_image": True,
                "rendered_style": "modern",
            },
        )

    def deliver(self, destination, secret_value, notification):
        try:
            preview = self.preview(destination, notification)
        except ValueError:
            return DeliveryResult(False, error_code="invalid_destination")

        error_code = str(preview.metadata.get("error_code") or "")
        if error_code:
            return DeliveryResult(
                False,
                error_code=error_code,
                safe_error=str(preview.metadata.get("safe_error") or ""),
            )

        try:
            url = self._url(secret_url(secret_value), destination.settings)
            parsed_host = str(urlsplit(url).hostname or "")
            if parsed_host.casefold() not in SLACK_WEBHOOK_HOSTS:
                raise ValueError("Slack webhook host is invalid")
        except ValueError:
            return DeliveryResult(False, error_code="invalid_destination")
        return self._post(
            url,
            payload=preview.payload,
            timeout=15,
            # Every redirect hop must stay on Slack's own webhook hosts.
            policy=self._policy(
                destination.settings,
                allowed_hosts=SLACK_WEBHOOK_HOSTS,
            ),
        )


class WebhookPlatformAdapter(_HTTPAdapter):
    output_type = "webhook"
    # Preview takes the credential (PlatformOutputService.preview).
    previews_credential = True

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.discord = DiscordPlatformAdapter(
            http_client=self.http_client,
            resolver=self.resolver,
        )
        self.discord_preview = self.discord

    @staticmethod
    def _presentation(payload: dict, style: str) -> dict:
        if style == "classic":
            return {
                "style": "classic_embed",
                "title": payload["title"],
                "description": payload["body"],
                "fields": {
                    "severity": payload["severity"],
                    "status": payload["status"],
                    "source": payload["source"],
                    "category": payload["category"],
                },
            }
        return {
            "style": "modern_card",
            "title": payload["title"],
            "message": payload["body"],
            "facts": [
                {"label": "Severity", "value": payload["severity"]},
                {"label": "Status", "value": payload["status"]},
                {"label": "Source", "value": payload["source"]},
                {"label": "Category", "value": payload["category"]},
            ],
        }

    @staticmethod
    def _modern_accent(color) -> tuple[str, str]:
        try:
            value = int(color) & 0xFFFFFF
        except (TypeError, ValueError):
            value = 0x3498DB
        tone = {
            0xE74C3C: "failure",
            0xED4245: "failure",
            0xF1C40F: "warning",
            0xF39C12: "warning",
            0x2ECC71: "success",
            0x57F287: "success",
        }.get(value, "information")
        return tone, f"#{value:06X}"

    @staticmethod
    def _modern_section(title: str, icon: str, fields: list[dict]) -> dict | None:
        items = [
            {
                "title": str(field.get("title") or ""),
                "value": str(field.get("value") or ""),
            }
            for field in fields
            if str(field.get("title") or "").strip()
            or str(field.get("value") or "").strip()
        ]
        if not items:
            return None
        return {
            "title": title,
            "icon": icon,
            "items": items,
        }

    @classmethod
    def _prometheus_modern_presentation(
        cls,
        payload: dict,
        classic: dict,
    ) -> dict:
        """Expose the standardized Prometheus card hierarchy to webhooks."""

        presentation = cls._presentation(payload, "modern")
        metadata = payload.get("metadata")
        if not isinstance(metadata, dict):
            metadata = {}

        tone, accent = cls._modern_accent(classic.get("color"))
        state = str(
            metadata.get("state")
            or payload.get("status")
            or "information"
        ).replace("_", " ").strip()
        badge_label = state.title() or "Information"
        event_time = (
            payload.get("end_time")
            if state.casefold() in {"resolved", "recovered", "success"}
            and payload.get("end_time")
            else payload.get("start_time")
        )

        grouped = {
            "target": [],
            "prometheus": [],
            "timing": [],
            "alerts": [],
            "other": [],
        }
        for field in classic.get("fields", []):
            if not isinstance(field, dict):
                continue
            title = str(field.get("title") or "")
            normalized = title.casefold()
            if "alert" in normalized and "alerts" not in normalized:
                # Severity already has a dedicated summary cell.
                continue
            if "target" in normalized:
                grouped["target"].append(field)
            elif "prometheus" in normalized or "labels" in normalized:
                grouped["prometheus"].append(field)
            elif "timing" in normalized or "links" in normalized:
                grouped["timing"].append(field)
            elif "alerts" in normalized:
                grouped["alerts"].append(field)
            else:
                grouped["other"].append(field)

        sections = []
        for key, title, icon in (
            ("target", "Target", "target"),
            ("prometheus", "Prometheus", "chart"),
            ("timing", "Timing & Links", "clock"),
            ("alerts", "Alert details", "alert"),
            ("other", "Additional details", "list"),
        ):
            section = cls._modern_section(
                title,
                icon,
                grouped[key],
            )
            if section is not None:
                if key == "alerts":
                    section["accent"] = accent
                    section["tone"] = tone
                sections.append(section)

        description = str(classic.get("description") or payload.get("body") or "")
        if description:
            sections.append(
                {
                    "title": "Event Details",
                    "icon": "alert",
                    "accent": accent,
                    "tone": tone,
                    "items": [{"title": "", "value": description}],
                }
            )

        presentation.update(
            {
                "visual_system": "nowlert_standard_v1",
                "integration": "Prometheus",
                "accent": accent,
                "badge": {
                    "label": badge_label,
                    "tone": tone,
                    "icon": "status",
                },
                "summary": [
                    {
                        "label": "Severity",
                        "value": payload.get("severity") or "information",
                        "icon": "status",
                    },
                    {
                        "label": "Category",
                        "value": payload.get("category") or "monitoring",
                        "icon": "sync",
                    },
                    {
                        "label": "Event time",
                        "value": event_time or "",
                        "icon": "clock",
                    },
                ],
                "sections": sections,
                "footer": "Nowlert CE • Modern Card",
            }
        )
        return presentation

    @staticmethod
    def _classic_card_from_discord_payload(payload: dict) -> dict:
        return classic_card_v1_from_discord_payload(payload)

    def _classic_presentation(self, destination, notification) -> dict:
        source = str(notification.source or "").strip().casefold()
        if source == "prometheus":
            # Discord Classic has a destination-only compact Prometheus layout.
            # Generic Webhook Classic deliberately keeps the existing neutral
            # Prometheus Classic Card v1 contract unchanged.
            formatter = self.discord.output.source_formatters.get(
                source,
                self.discord.output.default_formatter,
            )
            payload = formatter._sanitize_payload(
                formatter.format(notification)
            )
            return self._classic_card_from_discord_payload(payload)

        discord_destination = self._discord_destination(
            destination,
            "classic",
        )
        preview = self.discord_preview.preview(
            discord_destination,
            notification,
        )
        return self._classic_card_from_discord_payload(
            preview.payload
        )

    @staticmethod
    def _is_discord_webhook(url: str) -> bool:
        return is_discord_webhook_url(url)

    @staticmethod
    def _discord_destination(destination: Destination, style: str) -> Destination:
        return replace(
            destination,
            output_type="discord",
            settings={"components_v2": style == "modern"},
        )

    def _standard_payload(self, destination, notification, style):
        payload = safe_event_envelope(notification)
        if style == "classic":
            payload["presentation"] = self._classic_presentation(
                destination,
                notification,
            )
        elif str(notification.source or "").strip().casefold() == "prometheus":
            classic = self._classic_presentation(
                destination,
                notification,
            )
            payload["presentation"] = self._prometheus_modern_presentation(
                payload,
                classic,
            )
        else:
            payload["presentation"] = self._presentation(payload, style)
        return payload

    @staticmethod
    def _body(payload) -> bytes:
        """The exact request body of a custom transport (and the bytes its
        signature covers)."""

        return json.dumps(
            payload,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode("utf-8")

    def preview(self, destination, notification, secret_value=None, *, credential_known=False):
        """What delivery sends. ``credential_known`` (with ``secret_value``)
        adds what the credential decides: signed or failing closed, and how
        many credential headers are sent (never their names or values)."""

        settings = normalize_output_settings(
            "webhook",
            destination.settings,
            require_complete=True,
        )
        state = webhook_transport_state(settings)
        if credential_known and self._discord_secret(secret_value):
            # Delivery sends a Discord URL as a native Discord message
            # (deliver checks it first), so Preview shows that message.
            native = self.discord_preview.preview(
                self._discord_destination(destination, settings["message_style"]),
                notification,
            )
            return OutputPreview(
                "discord",
                native.content_type,
                native.payload,
                {**native.metadata, "delivered_as": "discord", "transport": state},
            )
        if state != WEBHOOK_TRANSPORT_CUSTOM:
            payload = self._standard_payload(
                destination, notification, settings["message_style"]
            )
            metadata = {
                "method": "POST",
                "signed": False,
                "message_style": settings["message_style"],
                "transport": state,
                "timeout_seconds": 15,
            }
            if credential_known and self._pending_without_key(settings, secret_value):
                metadata["error_code"] = _HMAC_SECRET_MISSING.error_code
                metadata["error"] = _PREVIEW_ERRORS[_HMAC_SECRET_MISSING.error_code]
            return OutputPreview("webhook", "application/json", payload, metadata)
        template = settings.get("body_template")
        if template not in (None, "", {}):
            payload = render_template(template, notification)
        else:
            payload = self._standard_payload(
                destination, notification, settings["message_style"]
            )
        metadata = {
            "method": settings["method"],
            "signed": bool(settings["sign_hmac"]),
            "message_style": settings["message_style"],
            "transport": state,
            "timeout_seconds": settings["timeout_seconds"],
            "header_names": sorted(settings.get("headers") or {}),
            "body_template": template not in (None, "", {}),
        }
        failure = None
        try:
            check_custom_transport(settings)
        except ValueError:
            failure = _WEBHOOK_SETTINGS_INVALID
        if failure is None and len(self._body(payload)) > WEBHOOK_BODY_LIMIT:
            failure = _WEBHOOK_BODY_TOO_LARGE
        if credential_known:
            try:
                credentials = decode_secret(secret_value)
                metadata["credential_header_count"] = len(credential_headers(credentials))
            except ValueError:
                credentials = {}
                failure = failure or _WEBHOOK_CREDENTIAL_INVALID
            if failure is None and settings["sign_hmac"] and not hmac_secret_bytes(credentials):
                failure = _HMAC_SECRET_MISSING
        if failure is not None:
            metadata["error_code"] = failure.error_code
            metadata["error"] = _PREVIEW_ERRORS[failure.error_code]
        return OutputPreview("webhook", "application/json", payload, metadata)

    @staticmethod
    def _discord_secret(secret_value) -> bool:
        try:
            credentials = decode_secret(secret_value)
        except ValueError:
            return False
        return is_discord_webhook_url(credentials.get("url") or credentials.get("value"))

    @staticmethod
    def _pending_without_key(settings, secret_value) -> bool:
        """A pending row that asks for signing but has no key (fails closed
        while PENDING_SIGNING_WITHOUT_KEY_FAILS_CLOSED is on)."""

        if not PENDING_SIGNING_WITHOUT_KEY_FAILS_CLOSED or settings.get("sign_hmac") is not True:
            return False
        try:
            return not hmac_secret_bytes(decode_secret(secret_value))
        except ValueError:
            return True

    def deliver(self, destination, secret_value, notification):
        try:
            settings = normalize_output_settings(
                "webhook",
                destination.settings,
                require_complete=True,
            )
            credentials = decode_secret(secret_value)
            url = self._url(
                credentials.get("url") or credentials.get("value"),
                settings,
            )
        except ValueError:
            return DeliveryResult(False, error_code="invalid_destination")

        if self._is_discord_webhook(url):
            # Always native Discord delivery; custom transport settings are
            # not used for a Discord URL (the destination shows a warning).
            discord_destination = self._discord_destination(
                destination,
                settings["message_style"],
            )
            return self.discord.deliver(
                discord_destination,
                secret_value,
                notification,
            )

        if webhook_transport_state(settings) == WEBHOOK_TRANSPORT_CUSTOM:
            return self._deliver_custom(
                destination, settings, credentials, url, notification
            )

        if self._pending_without_key(settings, secret_value):
            # A pending row that asks for signing but has no key is never
            # sent unsigned (Ruben, item 221).
            return _HMAC_SECRET_MISSING
        # Standard (and pending review): unchanged, a plain POST of the
        # event envelope.
        try:
            preview = self.preview(destination, notification)
        except ValueError:
            return DeliveryResult(False, error_code="invalid_destination")
        return self._post(
            url,
            payload=preview.payload,
            timeout=15,
            policy=self._policy(settings),
            headers={
                "Content-Type": "application/json",
                "X-Nowlert-Idempotency-Key": event_identifier(notification),
            },
        )

    def _deliver_custom(self, destination, settings, credentials, url, notification):
        """The owner-saved transport: method, headers, template, timeout and
        an HMAC signature over the exact body. Every refusal fails closed
        with its own error code; nothing is sent unsigned or half-built."""

        try:
            check_custom_transport(settings)
        except ValueError:
            return _WEBHOOK_SETTINGS_INVALID
        try:
            secret_headers = credential_headers(credentials)
        except ValueError:
            return _WEBHOOK_CREDENTIAL_INVALID
        signing_key = hmac_secret_bytes(credentials)
        if settings["sign_hmac"] and not signing_key:
            return _HMAC_SECRET_MISSING
        try:
            preview = self.preview(destination, notification)
        except ValueError:
            return DeliveryResult(False, error_code="invalid_destination")
        body = self._body(preview.payload)
        if len(body) > WEBHOOK_BODY_LIMIT:
            return _WEBHOOK_BODY_TOO_LARGE
        # Settings headers, then the credential's, then Nowlert's own, so
        # nothing replaces the body type, idempotency key or signature.
        headers = {**(settings.get("headers") or {}), **secret_headers}
        headers["Content-Type"] = "application/json"
        headers["X-Nowlert-Idempotency-Key"] = event_identifier(notification)
        if settings["sign_hmac"]:
            digest = hmac.new(signing_key, body, hashlib.sha256).hexdigest()
            headers["X-Nowlert-Signature"] = f"sha256={digest}"
        try:
            response = outbound_request(
                self.http_client,
                url,
                policy=self._policy(settings),
                method=settings["method"],
                data=body,
                headers=headers,
                timeout=settings["timeout_seconds"],
                # Headers, body and signature stay with the owner's origin.
                same_origin_only=True,
            )
        except OutboundRefused as error:
            return refused_delivery_result(error.code)
        except requests.RequestException as error:
            return request_failure(error)
        except Exception:
            return DeliveryResult(False, error_code="transport_error")
        return self._response_result(response)


# A pending-review row with sign_hmac on and no hmac_secret fails closed like
# an active row (hmac_secret_missing): Ruben, 3 Dec 2026 (item 221). False
# would keep the older plain unsigned POST for such rows.
PENDING_SIGNING_WITHOUT_KEY_FAILS_CLOSED = True

# Custom transport refusals (catalogued in src/webui/i18n). Never retried:
# the same settings would be refused again.
_HMAC_SECRET_MISSING = DeliveryResult(
    False,
    retryable=False,
    error_code="hmac_secret_missing",
    safe_error="Signing is on, but the webhook credential has no signing key; nothing was sent. Add a signing key or switch signing off, then save.",
)
_WEBHOOK_SETTINGS_INVALID = DeliveryResult(
    False,
    retryable=False,
    error_code="webhook_settings_invalid",
    safe_error="The webhook's method, headers or template are not allowed; nothing was sent. Review and save the destination.",
)
_WEBHOOK_CREDENTIAL_INVALID = DeliveryResult(
    False,
    retryable=False,
    error_code="webhook_credential_invalid",
    safe_error="The webhook credential's headers are not allowed; nothing was sent.",
)
_WEBHOOK_BODY_TOO_LARGE = DeliveryResult(
    False,
    retryable=False,
    error_code="webhook_body_too_large",
    safe_error="The webhook body is larger than 64 KiB; nothing was sent.",
)


# The same refusals as Preview says them: nothing is sent by a Preview, so
# "nothing would be sent" (Test Engineer I-2; catalogued in src/webui/i18n).
_PREVIEW_ERRORS = {
    _HMAC_SECRET_MISSING.error_code: "Signing is on, but the webhook credential has no signing key; nothing would be sent. Add a signing key or switch signing off, then save.",
    _WEBHOOK_SETTINGS_INVALID.error_code: "The webhook's method, headers or template are not allowed; nothing would be sent. Review and save the destination.",
    _WEBHOOK_CREDENTIAL_INVALID.error_code: "The webhook credential's headers are not allowed; nothing would be sent.",
    _WEBHOOK_BODY_TOO_LARGE.error_code: "The webhook body is larger than 64 KiB; nothing would be sent.",
}


class EmailPlatformAdapter(PlatformOutputAdapter):
    output_type = "email"

    def __init__(self, **kwargs):
        self.output = EmailOutput(**kwargs)

    def preview(self, destination, notification):
        settings = normalize_output_settings("email", destination.settings)
        payload = self.output.preview(settings, notification)
        return OutputPreview("email", "message/rfc822", payload, {
            "transport": "smtp", "security": settings["security"],
        })

    def deliver(self, destination, secret_value, notification):
        return self.output.deliver(destination.settings, secret_value, notification)


class NowlertMobilePlatformAdapter(_HTTPAdapter):
    output_type = "nowlert_mobile"

    def preview(self, destination, notification):
        settings = normalize_output_settings(self.output_type, destination.settings)
        return OutputPreview(self.output_type, "application/json",
                             mobile_payload(destination, notification, settings),
                             {"transport": "native_mobile", "success_means": "accepted"})

    def deliver(self, destination, secret_value, notification):
        try:
            settings = normalize_output_settings(self.output_type, destination.settings)
            token = validate_mobile_publish_key(decode_secret(secret_value))
            url = self._url(settings["base_url"] + "/api/v1/notifications", settings)
            payload = self.preview(destination, notification).payload
        except (ValueError, TypeError):
            return DeliveryResult(False, error_code="invalid_destination",
                                  safe_error="Check the Mobile URL, topic ID and publish key.")
        try:
            response = self.http_client.post(url, json=payload, timeout=15,
                allow_redirects=False, headers={"Authorization": "Bearer " + token,
                    "Content-Type": "application/json", "User-Agent": "Nowlert-CE/1.0"})
        except requests.RequestException as error:
            return request_failure(error)
        except Exception:
            return DeliveryResult(False, error_code="transport_error")
        if int(response.status_code) == 202:
            return DeliveryResult(True, response_status=202,
                safe_error="Accepted by Nowlert Mobile; device delivery, read and acknowledgement are separate.")
        result = http_delivery_result(response)
        if result.success:
            return DeliveryResult(False, response_status=int(response.status_code),
                                  error_code="unexpected_mobile_response",
                                  safe_error="Mobile did not return the expected HTTP 202 acceptance.")
        return result


class PlatformOutputRegistry:
    def __init__(self, adapters: list[PlatformOutputAdapter] | None = None):
        configured = (
            adapters
            if adapters is not None
            else [
                DiscordPlatformAdapter(),
                TeamsPlatformAdapter(),
                SlackPlatformAdapter(),
                WebhookPlatformAdapter(),
                EmailPlatformAdapter(),
                NowlertMobilePlatformAdapter(),
            ]
        )
        self.adapters = {adapter.output_type: adapter for adapter in configured}

    def get(self, output_type: str) -> PlatformOutputAdapter:
        try:
            return self.adapters[str(output_type).casefold()]
        except KeyError as error:
            raise KeyError("output adapter is unavailable") from error

    def delivery_adapters(self) -> dict[str, PlatformOutputAdapter]:
        return dict(self.adapters)
