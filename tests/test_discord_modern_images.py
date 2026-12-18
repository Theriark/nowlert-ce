"""Discord Modern image-card coverage for all integrations."""

from __future__ import annotations

from io import BytesIO
import json
import socket

import pytest
from PIL import Image, ImageDraw

from formatters.discord_modern_image import (
    DiscordModernImageRenderer,
    GenericFallbackDiscordModernImageRenderer,
    GrafanaDiscordModernImageRenderer,
    HardwareDiscordModernImageRenderer,
    HomeAssistantDiscordModernImageRenderer,
    PortainerDiscordModernImageRenderer,
    PrometheusDiscordModernImageRenderer,
    ProxmoxDiscordModernImageRenderer,
    QNAPDiscordModernImageRenderer,
    RedfishDiscordModernImageRenderer,
    SynologyDiscordModernImageRenderer,
    TrueNASDiscordModernImageRenderer,
    UniFiDriveDiscordModernImageRenderer,
    UniFiNetworkDiscordModernImageRenderer,
    UniFiProtectDiscordModernImageRenderer,
    ZabbixDiscordModernImageRenderer,
)
from formatters.discord_xo_image import XenOrchestraDiscordImageRenderer
from models import Notification
from outputs.discord import DiscordOutput
from outputs.platform import DiscordPlatformAdapter
from storage.destinations import Destination


PUBLIC_ADDRESS = "93.184.216.34"

SOURCES = (
    "zabbix",
    "grafana",
    "prometheus",
    "portainer",
    "proxmox",
    "qnap",
    "synology",
    "truenas",
    "unifi_network",
    "unifi_protect",
    "unifi_drive",
    "supermicro",
    "hpe_ilo",
    "dell_idrac",
    "home_assistant",
    "redfish",
    "nowlert",
    "unknown_product",
)


def public_resolver(host, port, **_kwargs):
    return [
        (
            socket.AF_INET,
            socket.SOCK_STREAM,
            6,
            "",
            (PUBLIC_ADDRESS, port),
        )
    ]


def destination(modern=True):
    return Destination(
        id="discord-modern",
        owner_user_id="owner",
        name="Discord Modern",
        output_type="discord",
        settings={"components_v2": modern},
        shared=False,
        enabled=True,
        secret_configured=True,
        created_at=1,
        updated_at=1,
    )


def notification(source):
    metadata = {
        "severity": "warning",
        "event_time": "2026-09-21 22:30:00 UTC",
        "host": "LAB-01",
        "hostname": "LAB-01",
        "system": "LAB-01",
        "device": "LAB-01",
        "provider": "Synthetic provider",
        "instance": "LAB-01",
        "node": "NODE-01",
        "nas_name": "NAS-01",
        "controller": "UDM-01",
        "area": "Server room",
        "entity_id": "sensor.lab",
        "rule_name": "Synthetic rule",
        "alert_rule": "Synthetic rule",
        "storage_pool": "pool-01",
        "volume": "volume-01",
        "disk": "disk-01",
        "service": "automation.turn_on",
        "sensor": "Temp 1",
        "message_id": "Synthetic.Message.1",
        "source_ip": "192.0.2.10",
        "recommended_action": "Inspect the affected component.",
    }
    return Notification(
        source=source,
        category="monitoring",
        status="warning",
        title="Synthetic integration event",
        subject="Synthetic integration event",
        body=(
            "Synthetic operational message containing enough context "
            "to exercise the Modern card renderer."
        ),
        start_time="2026-09-21 22:29:00 UTC",
        end_time="2026-09-21 22:30:00 UTC",
        duration="1 min",
        metadata=metadata,
    )


@pytest.mark.parametrize("source", SOURCES)
def test_every_non_xo_modern_source_renders_png_from_classic_content(
    tmp_path,
    source,
):
    output = DiscordOutput()
    output.ICON_DIR = tmp_path
    output.modern_image_renderer.icon_dir = tmp_path
    output.zabbix_modern_image_renderer.icon_dir = tmp_path
    output.grafana_modern_image_renderer.icon_dir = tmp_path
    output.prometheus_modern_image_renderer.icon_dir = tmp_path
    output.portainer_modern_image_renderer.icon_dir = tmp_path
    output.proxmox_modern_image_renderer.icon_dir = tmp_path
    output.qnap_modern_image_renderer.icon_dir = tmp_path
    output.synology_modern_image_renderer.icon_dir = tmp_path
    output.truenas_modern_image_renderer.icon_dir = tmp_path
    output.unifi_network_modern_image_renderer.icon_dir = tmp_path
    output.unifi_protect_modern_image_renderer.icon_dir = tmp_path
    output.unifi_drive_modern_image_renderer.icon_dir = tmp_path
    output.hardware_modern_image_renderer.icon_dir = tmp_path
    output.home_assistant_modern_image_renderer.icon_dir = tmp_path
    output.redfish_modern_image_renderer.icon_dir = tmp_path
    output.generic_fallback_modern_image_renderer.icon_dir = tmp_path
    item = notification(source)
    formatter = output.source_formatters.get(
        source,
        output.default_formatter,
    )

    image = output.render_modern_image(
        item,
        formatter,
    )

    assert image is not None
    assert image.startswith(b"\x89PNG\r\n\x1a\n")
    with Image.open(BytesIO(image)) as rendered:
        expected_width = (
            2400
            if source == "redfish"
            else 2064
            if source in {
                "zabbix",
                "grafana",
                "prometheus",
                "portainer",
                "proxmox",
                "qnap",
                "synology",
                "truenas",
                "unifi_network",
                "unifi_protect",
                "unifi_drive",
                "supermicro",
                "hpe_ilo",
                "dell_idrac",
                "home_assistant",
                "redfish",
                "nowlert",
                "unknown_product",
            }
            else 1448
        )
        dedicated_renderers = {
            "zabbix": output.zabbix_modern_image_renderer,
            "grafana": output.grafana_modern_image_renderer,
            "prometheus": output.prometheus_modern_image_renderer,
            "portainer": output.portainer_modern_image_renderer,
            "proxmox": output.proxmox_modern_image_renderer,
            "qnap": output.qnap_modern_image_renderer,
            "synology": output.synology_modern_image_renderer,
            "truenas": output.truenas_modern_image_renderer,
            "unifi_network": output.unifi_network_modern_image_renderer,
            "unifi_protect": output.unifi_protect_modern_image_renderer,
            "unifi_drive": output.unifi_drive_modern_image_renderer,
            "supermicro": output.hardware_modern_image_renderer,
            "hpe_ilo": output.hardware_modern_image_renderer,
            "dell_idrac": output.hardware_modern_image_renderer,
            "home_assistant": output.home_assistant_modern_image_renderer,
            "redfish": output.redfish_modern_image_renderer,
            "nowlert": output.generic_fallback_modern_image_renderer,
            "unknown_product": output.generic_fallback_modern_image_renderer,
        }
        expected_min_height = (
            dedicated_renderers[source].MIN_HEIGHT
            if source in dedicated_renderers
            else output.modern_image_renderer.MIN_HEIGHT
        )
        assert rendered.width == expected_width
        assert rendered.height >= expected_min_height
    assert len(image) < 8 * 1024 * 1024


def test_modern_renderer_uses_classic_embed_as_source_of_truth(tmp_path):
    output = DiscordOutput()
    output.ICON_DIR = tmp_path
    output.modern_image_renderer.icon_dir = tmp_path
    output.grafana_modern_image_renderer.icon_dir = tmp_path
    item = notification("grafana")
    formatter = output.source_formatters["grafana"]
    classic = formatter.format(item)

    captured = {}

    def render(_notification, classic_payload):
        captured["classic"] = classic_payload
        return b"\x89PNG\r\n\x1a\nsynthetic"

    output.grafana_modern_image_renderer.render = render

    image = output.render_modern_image(
        item,
        formatter,
    )

    assert image.startswith(b"\x89PNG")
    assert captured["classic"] == formatter._sanitize_payload(
        classic
    )
    assert "embeds" in captured["classic"]


def test_modern_readability_baseline_matches_xo_quality(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)

    assert renderer.font_section.size >= 35
    assert renderer.font_message.size >= 31
    assert renderer.font_field.size >= 28
    assert renderer.font_value.size >= 30
    assert renderer.font_header_context.size >= 28
    assert renderer.font_summary.size >= 27
    assert renderer.HEADER_ICON_WIDTH >= 150
    assert renderer.HEADER_ICON_HEIGHT >= 112
    assert renderer.MIN_HEIGHT <= 760
    assert renderer.HEADER_LOGO_WIDTHS["qnap"] >= 230
    assert renderer.HEADER_LOGO_WIDTHS["synology"] >= 220
    assert renderer.HEADER_LOGO_WIDTHS["unifi_network"] >= 240


def test_zabbix_profile_groups_fields_and_removes_redundant_alert(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    fields = [
        {"name": "📊 Alert", "value": "Severity: critical"},
        {"name": "🟩 Problem", "value": "Host: srv-08\nSeverity: High"},
        {
            "name": "Operational Data",
            "value": "replication_lag=187s",
        },
        {"name": "Trigger", "value": "replication_lag > 120"},
        {"name": "Problem ID", "value": "10436555"},
        {"name": "Timing", "value": "Started: 2026-09-21T22:38:30Z"},
        {"name": "Runbook", "value": "DB-RUNBOOK-REPLICATION-01"},
    ]

    sections = renderer._build_sections("zabbix", fields)

    assert [section["title"] for section in sections] == [
        "Problem",
        "Trigger",
        "Response",
    ]
    rendered_names = {
        field["normalized"]
        for section in sections
        for field in section["fields"]
    }
    assert "alert" not in rendered_names
    assert "operational data" in rendered_names
    assert "problem id" in rendered_names
    assert "runbook" in rendered_names


def test_grafana_grouped_alerts_expand_as_full_width_section(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    fields = [
        {"name": "Alert", "value": "Severity: critical"},
        {"name": "Rule", "value": "Rule: Synthetic Grouped Rule"},
        {"name": "Location", "value": "Dashboard: Shared"},
        {
            "name": "Alerts • 4",
            "value": (
                "Synthetic Cache Saturation — Firing — A=95\n"
                "Synthetic Worker Failure — Firing — B=1\n"
                "Synthetic Queue Depth — Pending — C=30\n"
                "Synthetic API Latency — Firing — D=2.7"
            ),
        },
        {"name": "Timing", "value": "Started: 2026-07-12T11:30:00Z"},
    ]

    sections = renderer._build_sections("grafana", fields)
    grouped = next(
        section
        for section in sections
        if section["title"] == "Alert details"
    )

    assert grouped["full_width"] is True

    image = Image.new("RGB", (renderer.WIDTH, 1))
    draw = ImageDraw.Draw(image)
    layout, height = renderer._section_layout(
        draw,
        sections,
        renderer.WIDTH - renderer.CARD_PADDING * 2,
    )
    grouped_layout = next(
        section
        for section in layout
        if section["title"] == "Alert details"
    )
    assert grouped_layout["width"] == (
        renderer.WIDTH - renderer.CARD_PADDING * 2
    )
    assert grouped_layout["height"] > 160
    assert height > grouped_layout["height"]


def test_unifi_protect_epoch_milliseconds_are_formatted(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    item = notification("unifi_protect")
    item.metadata["event_time"] = "1767323045000"

    value = renderer._summary_time(item, [])

    assert value == "2026-01-02 03:04:05 UTC"


def test_summary_time_falls_back_to_classic_timing_field(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    item = Notification(
        source="truenas",
        category="power",
        status="warning",
        title="UPS power alert",
        subject="UPS power alert",
        body="UPS is on battery.",
        metadata={"severity": "warning"},
    )
    fields = [
        {
            "name": "Timing",
            "value": "Started: 2026-07-12T10:09:00Z",
        }
    ]

    value = renderer._summary_time(item, fields)

    assert value == "2026-07-12 10:09:00 UTC"


def test_semantic_event_detail_title_uses_actual_qnap_domain(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    fields = [
        {"name": "QNAP NAS", "value": "NAS: LAB-QNAP"},
        {
            "name": "Power",
            "value": "UPS: LAB-UPS\nCause: Utility power loss",
        },
    ]

    sections = renderer._build_sections("qnap", fields)

    assert [section["title"] for section in sections] == [
        "QNAP NAS",
        "Power",
    ]


def test_timing_values_are_normalized_for_section_rendering(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)

    value = renderer._normalize_timing_block(
        "Started: 2026-07-15T01:30:00Z\n"
        "Resolved: 2026-07-15T01:45:00+00:00\n"
        "Duration: 15 min"
    )

    assert value == (
        "Started: 2026-07-15 01:30:00 UTC\n"
        "Resolved: 2026-07-15 01:45:00 UTC\n"
        "Duration: 15 min"
    )


def test_warning_firing_uses_non_failure_status_icon(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)

    status_kind = renderer._status_kind(
        "Firing",
        (244, 193, 49),
    )

    assert status_kind == "skipped"


def test_critical_firing_still_uses_failure_status_icon(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)

    status_kind = renderer._status_kind(
        "Firing",
        (255, 64, 72),
    )

    assert status_kind == "failure"


def test_metric_names_do_not_trigger_failure_coloring(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)

    assert (
        renderer._line_color(
            "Metric: authentication_failures_total",
            renderer.BRAND_GOLD,
        )
        == renderer.TEXT
    )
    assert (
        renderer._line_color(
            "Error: synthetic checksum error",
            renderer.FAILURE,
        )
        == renderer.FAILURE
    )


def test_event_title_removes_status_emoji_and_suffix(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    item = notification("zabbix")
    embed = {
        "title": "⚠️ PostgreSQL replication lag exceeds 120 seconds — Updated"
    }

    title = renderer._event_title(
        embed,
        item,
        "Updated",
    )

    assert title == "PostgreSQL replication lag exceeds 120 seconds"


def test_long_sections_grow_instead_of_clipping(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    fields = [
        {
            "name": "Grouped Alerts • 20",
            "value": "\n".join(
                f"Alert {index}: synthetic grouped detail with a long value"
                for index in range(1, 21)
            ),
        }
    ]
    sections = renderer._build_sections(
        "truenas",
        fields,
    )

    image = Image.new("RGB", (renderer.WIDTH, 1))
    draw = ImageDraw.Draw(image)
    layout, height = renderer._section_layout(
        draw,
        sections,
        renderer.WIDTH - renderer.CARD_PADDING * 2,
    )

    assert len(layout) == 1
    assert layout[0]["height"] > 600
    assert height == layout[0]["height"]


class Response:
    status_code = 200
    text = ""

    def __init__(self, filename):
        self.filename = filename

    def json(self):
        return {
            "attachments": [
                {
                    "id": "2",
                    "filename": self.filename,
                    "content_type": "image/png",
                    "url": (
                        "https://cdn.discordapp.com/"
                        "attachments/1/2/"
                        + self.filename
                    ),
                    "proxy_url": (
                        "https://media.discordapp.net/"
                        "attachments/1/2/"
                        + self.filename
                    ),
                }
            ]
        }


class Client:
    def __init__(self):
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        filename = kwargs["files"]["files[0]"][0]
        return Response(filename)


def test_non_xo_modern_platform_delivery_is_image_only(monkeypatch):
    client = Client()
    adapter = DiscordPlatformAdapter(
        http_client=client,
        resolver=public_resolver,
    )
    item = notification("qnap")
    image = b"\x89PNG\r\n\x1a\nsynthetic"
    monkeypatch.setattr(
        adapter.output,
        "render_modern_image",
        lambda _notification, _formatter=None: image,
    )

    result = adapter.deliver(
        destination(True),
        b"https://discord.com/api/webhooks/123/token",
        item,
    )

    assert result.success is True
    assert len(client.calls) == 1
    url, kwargs = client.calls[0]
    assert url.endswith("?wait=true")
    assert "json" not in kwargs
    filename, content, content_type = (
        kwargs["files"]["files[0]"]
    )
    assert filename == "nowlert-qnap-modern.png"
    assert content == image
    assert content_type == "image/png"
    payload = json.loads(
        kwargs["data"]["payload_json"]
    )
    assert payload["attachments"][0]["filename"] == filename
    assert payload["allowed_mentions"] == {
        "parse": [],
    }


def test_modern_filename_is_source_specific_and_safe():
    assert (
        DiscordOutput.modern_image_filename(
            "dell_idrac"
        )
        == "nowlert-dell_idrac-modern.png"
    )
    assert (
        DiscordOutput.modern_image_filename(
            "unknown product / webhook"
        )
        == "nowlert-unknown-product---webhook-modern.png"
    )


def test_modern_payload_uses_integration_identity():
    payload = DiscordOutput.modern_image_payload(
        "home_assistant",
        "card.png",
    )
    assert payload["attachments"] == [
        {
            "id": 0,
            "filename": "card.png",
            "description": (
                "Home Assistant notification"
            ),
        }
    ]



def test_xo_readability_baseline_is_immediately_legible(tmp_path):
    renderer = XenOrchestraDiscordImageRenderer(tmp_path)

    assert renderer.font_detail.size >= 29
    assert renderer.font_body.size >= 30
    assert renderer.font_label.size >= 29
    assert renderer.font_small.size >= 25
    assert renderer.font_vm.size >= 30
    assert renderer.font_heading.size >= 48
    assert renderer.OUTER_GLOW_GOLD_ALPHA >= 130
    assert renderer.OUTER_GLOW_ACCENT_ALPHA >= 115
    assert renderer.STATUS_GLOW_ALPHA >= 110


def test_footer_position_is_fixed_from_bottom_for_all_modern_cards(tmp_path):
    xo = XenOrchestraDiscordImageRenderer(tmp_path)
    modern = DiscordModernImageRenderer(tmp_path)

    assert xo._footer_y(1400) == 1400 - xo.FOOTER_RESERVE
    assert modern._footer_y(1400) == 1400 - modern.FOOTER_RESERVE


def test_dense_sections_promote_to_full_width_instead_of_shrinking(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    dense_value = "\n".join(
        f"Field {index}: synthetic operational value {index}"
        for index in range(1, 8)
    )
    sections = [
        {
            "title": "Dense A",
            "fields": [
                {
                    "name": "Dense A",
                    "normalized": "dense a",
                    "value": dense_value,
                }
            ],
            "full_width": False,
        },
        {
            "title": "Dense B",
            "fields": [
                {
                    "name": "Dense B",
                    "normalized": "dense b",
                    "value": dense_value,
                }
            ],
            "full_width": False,
        },
    ]
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    content_width = renderer.WIDTH - renderer.CARD_PADDING * 2

    layout, _height = renderer._section_layout(
        draw,
        sections,
        content_width,
    )

    assert len(layout) == 2
    assert layout[0]["width"] == content_width
    assert layout[1]["width"] == content_width
    assert layout[1]["y"] > layout[0]["y"]


def test_short_sections_can_still_share_a_row(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    sections = [
        {
            "title": "System",
            "fields": [
                {
                    "name": "System",
                    "normalized": "system",
                    "value": "Host: SRV-01\nState: Healthy",
                }
            ],
            "full_width": False,
        },
        {
            "title": "Hardware Event",
            "fields": [
                {
                    "name": "Hardware Event",
                    "normalized": "hardware event",
                    "value": "Registry: SMC\nMessage ID: Normal",
                }
            ],
            "full_width": False,
        },
    ]
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    content_width = renderer.WIDTH - renderer.CARD_PADDING * 2

    layout, _height = renderer._section_layout(
        draw,
        sections,
        content_width,
    )

    assert len(layout) == 2
    assert layout[0]["y"] == layout[1]["y"]
    assert layout[0]["width"] < content_width
    assert layout[1]["width"] < content_width


def test_long_unbroken_values_wrap_without_truncating(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    token = (
        "https://synthetic.example.invalid/redfish/v1/Systems/"
        + "GENERIC-SENSOR-" * 16
    )

    lines = renderer._wrapped_lines(
        draw,
        token,
        320,
        renderer.font_value,
    )

    assert len(lines) > 2
    assert "".join(lines) == token
    assert all(
        draw.textlength(line, font=renderer.font_value) <= 320
        for line in lines
    )


def test_rfc2822_event_time_is_normalized_for_readable_summary(tmp_path):
    renderer = DiscordModernImageRenderer(tmp_path)

    assert renderer._format_time(
        "Fri, 04 Sep 2026 00:20:00 +0100"
    ) == "2026-09-03 23:20:00 UTC"


def test_xo_failure_reason_wraps_beyond_two_lines(tmp_path):
    renderer = XenOrchestraDiscordImageRenderer(tmp_path)
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    reason = (
        "Synthetic backup failure reason with operational context "
        * 14
    )

    lines = renderer._wrapped_text_lines(
        draw,
        reason,
        360,
        renderer.font_reason,
    )

    assert len(lines) > 2
    assert all(
        draw.textlength(line, font=renderer.font_reason) <= 360
        for line in lines
    )


def test_xo_failure_panel_height_grows_for_long_reason(tmp_path):
    renderer = XenOrchestraDiscordImageRenderer(tmp_path)
    item = Notification(
        source="xo",
        vm_details={
            "srv-01": {
                "error": (
                    "Synthetic backup failure reason with detailed "
                    "operational context " * 16
                )
            }
        },
    )
    style = renderer._vm_style(1)

    height = renderer._vm_entry_height(
        item,
        "srv-01",
        include_reason=True,
        vm_count=1,
        entry_width=480,
    )

    assert height > style["reason_height"]



def test_zabbix_modern_matches_frozen_xo_typography_and_scale(tmp_path):
    zabbix = ZabbixDiscordModernImageRenderer(tmp_path)
    xo = XenOrchestraDiscordImageRenderer(tmp_path)
    fonts = zabbix._modern_fonts_for("xo_match")

    assert zabbix.WIDTH == 2064
    assert zabbix.MODERN_MIN_HEIGHT == 1600
    assert fonts["heading"].size == xo.font_heading.size
    assert fonts["title"].size == xo.font_title.size
    assert fonts["badge"].size == xo.font_bold.size
    assert fonts["label"].size == xo.font_label.size
    assert fonts["body"].size == xo.font_detail.size
    assert fonts["context"].size == xo.font_small.size
    assert fonts["footer"].size == xo.font_small.size


def test_zabbix_badge_fills_header_vertically(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    plan = renderer._standard_card_plan(
        integration="Zabbix",
        context="srv-08 | Zabbix Server",
        badge="Resolved",
        title="PostgreSQL replication lag exceeds 120 seconds",
        severity="High",
        category="Monitoring",
        event_time="2026-09-22 07:44:57 UTC",
        details=[],
        outcomes=[],
        font_profile=renderer.MODERN_FONT_PROFILE,
    )

    assert plan["header"]["badge_width"] >= 560
    assert (
        plan["header"]["badge_height"]
        == plan["header"]["header_height"]
    )


def test_zabbix_uses_xo_icon_scale_without_changing_generic_renderer(tmp_path):
    zabbix = ZabbixDiscordModernImageRenderer(tmp_path)
    generic = DiscordModernImageRenderer(tmp_path)

    assert zabbix.MODERN_XO_ICON_STYLE is True
    assert generic.MODERN_XO_ICON_STYLE is False
    assert generic.WIDTH == 1448


def test_discord_output_routes_standardized_sources_to_xo_scaled_renderers(tmp_path):
    output = DiscordOutput()
    output.ICON_DIR = tmp_path
    output.modern_image_renderer.icon_dir = tmp_path
    output.zabbix_modern_image_renderer.icon_dir = tmp_path
    output.grafana_modern_image_renderer.icon_dir = tmp_path
    output.portainer_modern_image_renderer.icon_dir = tmp_path
    output.proxmox_modern_image_renderer.icon_dir = tmp_path
    output.qnap_modern_image_renderer.icon_dir = tmp_path
    output.synology_modern_image_renderer.icon_dir = tmp_path
    output.truenas_modern_image_renderer.icon_dir = tmp_path
    output.unifi_network_modern_image_renderer.icon_dir = tmp_path
    output.unifi_protect_modern_image_renderer.icon_dir = tmp_path
    output.unifi_drive_modern_image_renderer.icon_dir = tmp_path
    output.hardware_modern_image_renderer.icon_dir = tmp_path
    output.home_assistant_modern_image_renderer.icon_dir = tmp_path
    output.redfish_modern_image_renderer.icon_dir = tmp_path
    output.generic_fallback_modern_image_renderer.icon_dir = tmp_path

    for source in (
        "zabbix",
        "grafana",
        "portainer",
        "proxmox",
        "qnap",
        "synology",
        "truenas",
        "unifi_network",
        "unifi_protect",
        "unifi_drive",
        "supermicro",
        "hpe_ilo",
        "dell_idrac",
        "home_assistant",
        "redfish",
        "nowlert",
        "unknown_product",
    ):
        item = notification(source)
        image_bytes = output.render_modern_image(
            item,
            output.source_formatters.get(
                source,
                output.default_formatter,
            ),
        )
        with Image.open(BytesIO(image_bytes)) as image:
            assert image.width == (
                2400
                if source == "redfish"
                else 2064
            )
            assert image.height >= 1600



@pytest.mark.parametrize(
    ("status", "event_type"),
    (
        ("error", "problem"),
        ("warning", "problem"),
        ("resolved", "recovery"),
    ),
)
def test_zabbix_standard_cards_match_xo_canvas_size(
    tmp_path,
    status,
    event_type,
):
    output = DiscordOutput()
    output.ICON_DIR = tmp_path
    output.zabbix_modern_image_renderer.icon_dir = tmp_path
    item = notification("zabbix")
    item.status = status
    item.duration = "4m 37s"
    item.metadata.update(
        {
            "event_type": event_type,
            "host": "srv-08 | Zabbix Server",
            "problem_name": "PostgreSQL replication lag exceeds 120 seconds",
            "severity": "High",
            "operational_data": (
                "replication_lag=146s; "
                "wal_receiver=connected; primary=DB-01"
            ),
            "problem_id": "3056974557",
            "event_time": "2026-09-22 08:33:31 UTC",
        }
    )

    formatter = output.source_formatters["zabbix"]
    image = output.render_modern_image(item, formatter)

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.size == (2064, 1600)


def test_zabbix_uses_exact_xo_visual_metrics(tmp_path):
    zabbix = ZabbixDiscordModernImageRenderer(tmp_path)
    xo = XenOrchestraDiscordImageRenderer(tmp_path)

    assert xo.WIDTH == 2000
    assert zabbix.DISCORD_WIDTH_COMPENSATION == 64
    assert zabbix.WIDTH == xo.WIDTH + 64 == 2064
    assert zabbix.BASE_HEIGHT == xo.SUCCESS_BASE_HEIGHT == 1600
    assert zabbix.CARD_SIDE_PADDING == xo.CARD_SIDE_PADDING == 78
    assert zabbix.FOOTER_RESERVE == xo.FOOTER_RESERVE == 180
    assert zabbix.FOOTER_ICON_SIZE == xo.FOOTER_ICON_SIZE == 96
    assert zabbix.STATUS_BADGE_WIDTH == xo.STATUS_BADGE_WIDTH == 560
    assert zabbix.STATUS_BADGE_HEIGHT == xo.STATUS_BADGE_HEIGHT == 128
    assert xo.SUMMARY_CELL_GAP == 48
    assert zabbix.SUMMARY_CELL_GAP == 72
    assert zabbix.SUMMARY_FIRST_CELL_RATIO == 0.28
    assert zabbix.SUMMARY_SECOND_CELL_RATIO == 0.32
    assert zabbix.SUMMARY_LABEL_OFFSET == 78
    assert zabbix.SUMMARY_VALUE_GAP == 20
    assert zabbix.HEADER_ICON_SIZE == xo.XO_HEADER_ICON_SIZE == 144
    assert zabbix.BADGE_ICON_SIZE == 64
    assert zabbix.SUMMARY_ICON_SIZE == 54
    assert zabbix.DETAIL_ICON_SIZE == 44


def test_zabbix_uses_exact_xo_fonts(tmp_path):
    zabbix = ZabbixDiscordModernImageRenderer(tmp_path)
    xo = XenOrchestraDiscordImageRenderer(tmp_path)

    for name in (
        "font_heading",
        "font_title",
        "font_bold",
        "font_label",
        "font_detail",
        "font_body",
        "font_small",
    ):
        assert getattr(zabbix, name).size == getattr(xo, name).size


def test_zabbix_footer_uses_xo_right_alignment_and_size(tmp_path, monkeypatch):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    item = notification("zabbix")
    output = DiscordOutput()
    output.ICON_DIR = tmp_path
    output.zabbix_modern_image_renderer = renderer
    formatter = output.source_formatters["zabbix"]
    classic = formatter._sanitize_payload(formatter.format(item))
    captured = {}

    def capture(_image, x, y, size):
        captured.update({"x": x, "y": y, "size": size})

    monkeypatch.setattr(renderer, "_draw_nowlert_icon", capture)

    image = renderer.render(item, classic)
    with Image.open(BytesIO(image)) as rendered:
        draw = ImageDraw.Draw(rendered)
        right = renderer.WIDTH - renderer.CARD_SIDE_PADDING
        expected_x = renderer._footer_identity_x(draw, right)

    assert captured["x"] == expected_x
    assert captured["size"] == 96
    assert captured["x"] > renderer.WIDTH // 2


def test_zabbix_summary_uses_xo_time_only_format(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)

    assert renderer._event_time_only(
        "2026-09-22 08:33:31 UTC"
    ) == "08:33:31 UTC"



def _zabbix_live_reference_panels():
    details = [
        {
            "title": "Problem",
            "rows": [
                {"label": "Host:", "value": "srv-08 | Zabbix Server", "icon": "server"},
                {"label": "Severity:", "value": "High", "icon": "status"},
                {
                    "value": "Operational Data",
                    "role": "label",
                    "color": (166, 192, 208),
                },
                {
                    "value": "replication_lag=187s; wal_receiver=connected; primary=DB-01",
                    "icon": "cube",
                },
                {"label": "Problem ID:", "value": "3012248682", "icon": "list"},
            ],
        },
        {
            "title": "Trigger",
            "rows": [
                {
                    "value": "max(/DB-REPLICA/pgsql.replication.lag,5m)>120",
                    "icon": "chart",
                },
            ],
        },
        {
            "title": "Response",
            "rows": [
                {"value": "Timing", "role": "label", "color": (166, 192, 208)},
                {"label": "Started:", "value": "2026-09-22 08:52:03 UTC", "icon": "clock"},
                {"label": "Duration:", "value": "4m 37s", "icon": "clock"},
                {"value": "Runbook", "role": "label", "color": (166, 192, 208)},
                {"value": "DB-RUNBOOK-REPLICATION-01", "icon": "list"},
            ],
        },
    ]
    outcomes = [
        {
            "title": "EVENT DETAILS",
            "accent": (255, 64, 72),
            "status": "failure",
            "rows": [
                {
                    "value": "High severity problem detected on srv-08 | Zabbix Server.",
                    "icon": "cube",
                },
            ],
        }
    ]
    return details, outcomes


def test_zabbix_standard_live_layout_stays_inside_xo_baseline(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    details, outcomes = _zabbix_live_reference_panels()

    panels, content_bottom = renderer._zabbix_content_plan(
        draw,
        details,
        outcomes,
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        500,
    )

    response = next(panel for panel in panels if panel["title"] == "Response")
    result = next(panel for panel in panels if panel["title"] == "EVENT DETAILS")

    assert response["y"] == result["y"]
    assert response["width"] == result["width"]
    assert content_bottom + renderer.FOOTER_GAP <= (
        renderer.BASE_HEIGHT - renderer.FOOTER_RESERVE
    )


def test_zabbix_live_reference_renders_exact_xo_display_size(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    details, outcomes = _zabbix_live_reference_panels()

    image = renderer._render_standard_card(
        source="zabbix",
        integration="Zabbix",
        context="srv-08 | Zabbix Server",
        badge="Failure",
        title="PostgreSQL replication lag exceeds 120 seconds",
        severity="High",
        category="Monitoring",
        event_time="2026-09-22 08:52:03 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.size == (2064, 1600)


def test_zabbix_long_extra_content_can_still_expand(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    details, outcomes = _zabbix_live_reference_panels()
    outcomes.append(
        {
            "title": "Additional details",
            "rows": [
                {
                    "value": " ".join(["extended"] * 300),
                    "icon": "info",
                }
            ],
        }
    )

    image = renderer._render_standard_card(
        source="zabbix",
        integration="Zabbix",
        context="srv-08 | Zabbix Server",
        badge="Failure",
        title="PostgreSQL replication lag exceeds 120 seconds",
        severity="High",
        category="Monitoring",
        event_time="2026-09-22 08:52:03 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.width == 2064
        assert rendered.height > 1600



def test_zabbix_standard_panels_fill_xo_content_area(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    details, outcomes = _zabbix_live_reference_panels()
    content_y = 500

    panels, _content_bottom = renderer._zabbix_content_plan(
        draw,
        details,
        outcomes,
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        content_y,
    )
    target_bottom = (
        renderer.BASE_HEIGHT
        - renderer.FOOTER_RESERVE
        - renderer.FOOTER_GAP
    )
    stretched, filled_bottom = renderer._zabbix_fill_standard_rows(
        panels,
        content_y,
        target_bottom,
    )

    row_ys = sorted({panel["y"] for panel in stretched})
    assert filled_bottom == target_bottom
    assert len(row_ys) == 2
    assert max(
        panel["y"] + panel["height"]
        for panel in stretched
    ) == target_bottom


def test_zabbix_uses_only_xo_icon_vocabulary_for_reference_fields(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)

    assert renderer._zabbix_xo_section_icon("Problem") == "list"
    assert renderer._zabbix_xo_section_icon("Trigger") == "chart"
    assert renderer._zabbix_xo_section_icon("Response") == "clock"

    assert renderer._zabbix_xo_field_icon(
        "Problem", "Host:", "srv-08 | Zabbix Server", "server"
    ) == "repository"
    assert renderer._zabbix_xo_field_icon(
        "Problem", "Severity:", "High", "status"
    ) == "status"
    assert renderer._zabbix_xo_field_icon(
        "Response", "Started:", "2026-09-22 09:23:28", "clock"
    ) == "play"
    assert renderer._zabbix_xo_field_icon(
        "Response", "Resolved:", "2026-09-22 09:23:28", "list"
    ) == "flag"
    assert renderer._zabbix_xo_field_icon(
        "Response", "Duration:", "4m 37s", "clock"
    ) == "clock"


def test_zabbix_standard_live_card_still_matches_xo_outer_size_after_polish(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    details, outcomes = _zabbix_live_reference_panels()

    image = renderer._render_standard_card(
        source="zabbix",
        integration="Zabbix",
        context="srv-08 | Zabbix Server",
        badge="Failure",
        title="PostgreSQL replication lag exceeds 120 seconds",
        severity="High",
        category="Monitoring",
        event_time="2026-09-22 09:23:28 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.size == (2064, 1600)



def test_zabbix_summary_cells_keep_xo_icons_with_more_breathing_room(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    cells = renderer._summary_cells(
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
    )

    # XO renders this summary icon at a hard-coded 54px.
    assert renderer.SUMMARY_ICON_SIZE == 54
    assert cells[1][0] - cells[0][1] == 72
    assert cells[2][0] - cells[1][1] == 72
    assert cells[1][1] - cells[1][0] >= 540
    assert renderer.SUMMARY_LABEL_OFFSET == 78
    assert renderer.SUMMARY_VALUE_GAP == 20


def test_zabbix_four_standard_boxes_expand_for_long_information(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    details, outcomes = _zabbix_live_reference_panels()

    long_problem = " ".join(["replication_diagnostic"] * 90)
    long_trigger = " ".join(["trigger_expression"] * 70)
    long_response = " ".join(["runbook_context"] * 70)
    long_event = " ".join(["event_detail"] * 90)

    details[0]["rows"][3]["value"] = long_problem
    details[1]["rows"][0]["value"] = long_trigger
    details[2]["rows"].append(
        {
            "label": "Context:",
            "value": long_response,
            "icon": "list",
        }
    )
    outcomes[0]["rows"][0]["value"] = long_event

    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    content_y = 500
    panels, content_bottom = renderer._zabbix_content_plan(
        draw,
        details,
        outcomes,
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        content_y,
    )
    target_bottom = (
        renderer.BASE_HEIGHT
        - renderer.FOOTER_RESERVE
        - renderer.FOOTER_GAP
    )
    unchanged, filled_bottom = renderer._zabbix_fill_standard_rows(
        panels,
        content_y,
        target_bottom,
    )

    assert filled_bottom is None
    assert unchanged == panels
    assert content_bottom > target_bottom
    assert all(panel["height"] > 120 for panel in panels)

    image = renderer._render_standard_card(
        source="zabbix",
        integration="Zabbix",
        context="srv-08 | Zabbix Server",
        badge="Failure",
        title="PostgreSQL replication lag exceeds 120 seconds",
        severity="High",
        category="Monitoring",
        event_time="2026-09-22 09:47:18 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.width == 2064
        assert rendered.height > 1600



def test_zabbix_summary_strip_has_more_breathing_room(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)
    cells = renderer._summary_cells(
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
    )

    assert cells[1][0] - cells[0][1] >= 72
    assert cells[2][0] - cells[1][1] >= 72
    assert cells[1][1] - cells[1][0] >= 540


def test_zabbix_failed_started_timestamp_uses_failure_color(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)

    assert renderer._line_color(
        "Started: 2026-09-22 11:00:29",
        renderer.FAILURE,
    ) == renderer.FAILURE


def test_zabbix_updated_and_resolved_timing_colors_stay_unchanged(tmp_path):
    renderer = ZabbixDiscordModernImageRenderer(tmp_path)

    assert renderer._line_color(
        "Updated: 2026-09-22 11:00:29",
        renderer.BRAND_GOLD,
    ) == renderer.BRAND_GOLD
    assert renderer._line_color(
        "Resolved: 2026-09-22 11:00:29",
        renderer.SUCCESS,
    ) == renderer.SUCCESS



def _grafana_reference_panels():
    details = [
        {
            "title": "Rule & Location",
            "rows": [
                {"value": "Rule", "role": "label", "color": (166, 192, 208)},
                {"label": "Rule:", "value": "Synthetic API Latency Rule", "icon": "chart"},
                {"label": "Folder:", "value": "Synthetic Platform", "icon": "repository"},
                {"value": "Location", "role": "label", "color": (166, 192, 208)},
                {"label": "Dashboard:", "value": "Synthetic Service Overview", "icon": "chart"},
                {"label": "Panel:", "value": "Synthetic Latency Panel", "icon": "chart"},
            ],
        },
        {
            "title": "Data",
            "rows": [
                {"label": "Datasource:", "value": "Synthetic Metrics Source", "icon": "repository"},
                {"label": "Labels:", "value": "service=synthetic-api, environment=synthetic-lab", "icon": "list"},
                {"label": "Values:", "value": "A=2.75, threshold=1.5", "icon": "chart"},
            ],
        },
        {
            "title": "Timing & Links",
            "rows": [
                {"value": "Timing", "role": "label", "color": (166, 192, 208)},
                {"label": "Started:", "value": "2026-07-12 10:15:00", "icon": "play"},
                {"value": "Links", "role": "label", "color": (166, 192, 208)},
                {"value": "Dashboard · Panel · Rule · Silence", "icon": "list"},
            ],
        },
    ]
    outcomes = [
        {
            "title": "EVENT DETAILS",
            "accent": (255, 64, 72),
            "status": "failure",
            "rows": [
                {
                    "value": "Synthetic API latency exceeded the test threshold.",
                    "icon": "alert",
                }
            ],
        }
    ]
    return details, outcomes


def test_grafana_standard_card_uses_zabbix_xo_display_scale(tmp_path):
    output = DiscordOutput()
    output.ICON_DIR = tmp_path
    output.modern_image_renderer.icon_dir = tmp_path
    output.grafana_modern_image_renderer.icon_dir = tmp_path

    item = notification("grafana")
    formatter = output.source_formatters["grafana"]
    image = output.render_modern_image(item, formatter)

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.size == (2064, 1600)


def test_grafana_uses_frozen_zabbix_visual_metrics(tmp_path):
    grafana = GrafanaDiscordModernImageRenderer(tmp_path)
    zabbix = ZabbixDiscordModernImageRenderer(tmp_path)

    assert grafana.WIDTH == zabbix.WIDTH == 2064
    assert grafana.BASE_HEIGHT == zabbix.BASE_HEIGHT == 1600
    assert grafana.CARD_SIDE_PADDING == zabbix.CARD_SIDE_PADDING
    assert grafana.STATUS_BADGE_WIDTH == 640
    assert zabbix.STATUS_BADGE_WIDTH == 560
    assert grafana.STATUS_BADGE_HEIGHT == zabbix.STATUS_BADGE_HEIGHT
    assert grafana.SUMMARY_ICON_SIZE == zabbix.SUMMARY_ICON_SIZE == 54
    assert grafana.FOOTER_ICON_SIZE == zabbix.FOOTER_ICON_SIZE == 96
    assert grafana.SUMMARY_CELL_GAP == zabbix.SUMMARY_CELL_GAP
    assert grafana.SUMMARY_LABEL_OFFSET == zabbix.SUMMARY_LABEL_OFFSET
    assert grafana.SUMMARY_VALUE_GAP == zabbix.SUMMARY_VALUE_GAP
    for name in (
        "font_heading",
        "font_title",
        "font_bold",
        "font_label",
        "font_detail",
        "font_body",
        "font_small",
    ):
        assert getattr(grafana, name).size == getattr(zabbix, name).size


def test_grafana_standard_four_panels_fill_baseline(tmp_path):
    renderer = GrafanaDiscordModernImageRenderer(tmp_path)
    details, outcomes = _grafana_reference_panels()
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    content_y = 500

    panels, _ = renderer._zabbix_content_plan(
        draw,
        details,
        outcomes,
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        content_y,
    )
    target_bottom = (
        renderer.BASE_HEIGHT
        - renderer.FOOTER_RESERVE
        - renderer.FOOTER_GAP
    )
    stretched, filled_bottom = renderer._zabbix_fill_standard_rows(
        panels,
        content_y,
        target_bottom,
    )

    assert len(stretched) == 4
    assert filled_bottom == target_bottom
    assert max(
        panel["y"] + panel["height"]
        for panel in stretched
    ) == target_bottom


def test_grafana_long_content_expands_panels_and_card(tmp_path):
    renderer = GrafanaDiscordModernImageRenderer(tmp_path)
    details, outcomes = _grafana_reference_panels()

    details[0]["rows"][1]["value"] = " ".join(["synthetic_rule"] * 90)
    details[1]["rows"][1]["value"] = " ".join(["label=value"] * 100)
    details[2]["rows"].append(
        {
            "label": "Links:",
            "value": " ".join(["https://grafana.synthetic.invalid/panel"] * 70),
            "icon": "list",
        }
    )
    outcomes[0]["rows"][0]["value"] = " ".join(["alert_detail"] * 100)

    image = renderer._render_standard_card(
        source="grafana",
        integration="Grafana",
        context="Synthetic API Latency Rule",
        badge="Alerting Firing",
        title="Synthetic API Latency",
        severity="Critical",
        category="Alerting",
        event_time="10:15:00 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.width == 2064
        assert rendered.height > 1600


def test_grafana_extra_alert_details_remain_dynamic(tmp_path):
    renderer = GrafanaDiscordModernImageRenderer(tmp_path)
    details, outcomes = _grafana_reference_panels()
    outcomes.append(
        {
            "title": "Alert details",
            "accent": renderer.FAILURE,
            "status": "failure",
            "rows": [
                {
                    "label": "Alerts:",
                    "value": " ".join(["Synthetic Worker Failure"] * 80),
                    "icon": "alert",
                }
            ],
        }
    )

    image = renderer._render_standard_card(
        source="grafana",
        integration="Grafana",
        context="Synthetic Grouped Rule",
        badge="Alerting Firing",
        title="Synthetic Grouped Alerts (2 alerts)",
        severity="Critical",
        category="Alerting",
        event_time="11:30:00 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.width == 2064
        assert rendered.height > 1600


def test_grafana_uses_xo_icon_vocabulary(tmp_path):
    renderer = GrafanaDiscordModernImageRenderer(tmp_path)

    assert renderer._zabbix_xo_section_icon("Rule & Location") == "chart"
    assert renderer._zabbix_xo_section_icon("Data") == "repository"
    assert renderer._zabbix_xo_section_icon("Timing & Links") == "clock"
    assert renderer._zabbix_xo_field_icon(
        "Data", "Datasource:", "Synthetic Metrics Source", "server"
    ) == "repository"
    assert renderer._zabbix_xo_field_icon(
        "Timing & Links", "Started:", "2026-07-12 10:15:00", "clock"
    ) == "play"



def test_grafana_badges_expand_left_for_long_lifecycle_labels(tmp_path):
    renderer = GrafanaDiscordModernImageRenderer(tmp_path)
    right = renderer.WIDTH - renderer.CARD_SIDE_PADDING

    warning_box = renderer._status_badge_box(
        right,
        renderer.HEADER_Y,
        renderer.HEADER_MIN_HEIGHT,
        status="warning",
    )
    info_box = renderer._status_badge_box(
        right,
        renderer.HEADER_Y,
        renderer.HEADER_MIN_HEIGHT,
        status="skipped",
    )

    assert warning_box[2] == right
    assert info_box[2] == right
    assert warning_box[2] - warning_box[0] >= 640
    assert info_box[2] - info_box[0] >= 640


def test_grafana_started_timing_uses_warning_and_information_colors(tmp_path):
    renderer = GrafanaDiscordModernImageRenderer(tmp_path)

    assert renderer._line_color(
        "Started: 2026-07-12 10:30:00",
        renderer.BRAND_GOLD,
    ) == renderer.BRAND_GOLD
    assert renderer._line_color(
        "Started: 2026-07-12 10:00:00",
        renderer.SKIPPED,
    ) == renderer.SKIPPED


def test_grafana_short_grouped_alert_stays_at_standard_card_height(tmp_path):
    renderer = GrafanaDiscordModernImageRenderer(tmp_path)
    details, outcomes = _grafana_reference_panels()
    outcomes.append(
        {
            "title": "Alert details",
            "accent": renderer.FAILURE,
            "status": "failure",
            "rows": [
                {
                    "label": "Alerts:",
                    "value": (
                        "Synthetic Cache Saturation · Firing · A=95\n"
                        "Synthetic Worker Failure · Firing · B=1"
                    ),
                    "icon": "alert",
                }
            ],
        }
    )

    image = renderer._render_standard_card(
        source="grafana",
        integration="Grafana",
        context="Synthetic Grouped Rule",
        badge="Alerting Firing",
        title="Synthetic Grouped Alerts (2 alerts)",
        severity="Critical",
        category="Alerting",
        event_time="11:30:00 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.size == (2064, 1600)



@pytest.mark.parametrize(
    ("source", "renderer_name"),
    (
        ("portainer", "portainer_modern_image_renderer"),
        ("proxmox", "proxmox_modern_image_renderer"),
    ),
)
def test_portainer_and_proxmox_use_grafana_xo_display_scale(
    tmp_path,
    source,
    renderer_name,
):
    output = DiscordOutput()
    output.ICON_DIR = tmp_path
    renderer = getattr(output, renderer_name)
    renderer.icon_dir = tmp_path
    item = notification(source)
    formatter = output.source_formatters[source]

    image = output.render_modern_image(item, formatter)

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.size == (2064, 1600)


@pytest.mark.parametrize(
    "renderer_class",
    (
        PortainerDiscordModernImageRenderer,
        ProxmoxDiscordModernImageRenderer,
    ),
)
def test_portainer_and_proxmox_use_frozen_grafana_metrics(
    tmp_path,
    renderer_class,
):
    renderer = renderer_class(tmp_path)
    grafana = GrafanaDiscordModernImageRenderer(tmp_path)

    assert renderer.WIDTH == grafana.WIDTH == 2064
    assert renderer.BASE_HEIGHT == grafana.BASE_HEIGHT == 1600
    assert renderer.STATUS_BADGE_WIDTH == grafana.STATUS_BADGE_WIDTH == 640
    assert renderer.STATUS_BADGE_HEIGHT == grafana.STATUS_BADGE_HEIGHT
    assert renderer.SUMMARY_ICON_SIZE == grafana.SUMMARY_ICON_SIZE == 54
    assert renderer.FOOTER_ICON_SIZE == grafana.FOOTER_ICON_SIZE == 96
    assert renderer.SUMMARY_CELL_GAP == grafana.SUMMARY_CELL_GAP
    for name in (
        "font_heading",
        "font_title",
        "font_bold",
        "font_label",
        "font_detail",
        "font_body",
        "font_small",
    ):
        assert getattr(renderer, name).size == getattr(grafana, name).size


@pytest.mark.parametrize(
    ("renderer_class", "source", "integration", "left_title", "right_title"),
    (
        (
            PortainerDiscordModernImageRenderer,
            "portainer",
            "Portainer",
            "Environment",
            "Signal",
        ),
        (
            ProxmoxDiscordModernImageRenderer,
            "proxmox",
            "Proxmox",
            "Proxmox VE",
            "Job & Storage",
        ),
    ),
)
def test_portainer_and_proxmox_long_content_grows_card(
    tmp_path,
    renderer_class,
    source,
    integration,
    left_title,
    right_title,
):
    renderer = renderer_class(tmp_path)
    details = [
        {
            "title": left_title,
            "rows": [
                {
                    "label": "Instance:",
                    "value": " ".join(["synthetic-platform-instance"] * 110),
                    "icon": "repository",
                }
            ],
        },
        {
            "title": right_title,
            "rows": [
                {
                    "label": "Metric:",
                    "value": " ".join(["synthetic_metric_value"] * 90),
                    "icon": "chart",
                }
            ],
        },
        {
            "title": "Timing",
            "rows": [
                {
                    "label": "Started:",
                    "value": "2026-07-15 01:15:00 UTC",
                    "icon": "play",
                }
            ],
        },
    ]
    outcomes = [
        {
            "title": "EVENT DETAILS",
            "accent": renderer.FAILURE,
            "status": "failure",
            "rows": [
                {
                    "value": " ".join(["synthetic failure detail"] * 110),
                    "icon": "alert",
                }
            ],
        }
    ]

    image = renderer._render_standard_card(
        source=source,
        integration=integration,
        context="Synthetic test platform",
        badge="Environment Firing" if source == "portainer" else "Backup Failure",
        title="Synthetic infrastructure event",
        severity="Critical",
        category="Environment" if source == "portainer" else "Backup",
        event_time="01:15:00 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.width == 2064
        assert rendered.height > 1600


def test_portainer_uses_xo_icon_vocabulary(tmp_path):
    renderer = PortainerDiscordModernImageRenderer(tmp_path)

    assert renderer._zabbix_xo_section_icon("Environment") == "repository"
    assert renderer._zabbix_xo_section_icon("Signal") == "chart"
    assert renderer._zabbix_xo_field_icon(
        "Environment", "Instance:", "synthetic-portainer-edge", "server"
    ) == "repository"
    assert renderer._zabbix_xo_field_icon(
        "Signal", "Metric:", "endpoint_health", "list"
    ) == "chart"


def test_proxmox_uses_xo_icon_vocabulary(tmp_path):
    renderer = ProxmoxDiscordModernImageRenderer(tmp_path)

    assert renderer._zabbix_xo_section_icon("Proxmox VE") == "repository"
    assert renderer._zabbix_xo_section_icon("Job & Storage") == "disk"
    assert renderer._zabbix_xo_field_icon(
        "Proxmox VE", "Guest:", "synthetic-db", "server"
    ) == "cube"
    assert renderer._zabbix_xo_field_icon(
        "Job & Storage", "Storage:", "synthetic-backup-store", "list"
    ) == "disk"


@pytest.mark.parametrize(
    "renderer_class",
    (
        PortainerDiscordModernImageRenderer,
        ProxmoxDiscordModernImageRenderer,
    ),
)
def test_portainer_and_proxmox_started_timing_follows_lifecycle_color(
    tmp_path,
    renderer_class,
):
    renderer = renderer_class(tmp_path)

    assert renderer._line_color(
        "Started: 2026-07-15 01:15:00 UTC",
        renderer.FAILURE,
    ) == renderer.FAILURE
    assert renderer._line_color(
        "Started: 2026-07-15 01:15:00 UTC",
        renderer.BRAND_GOLD,
    ) == renderer.BRAND_GOLD



def test_portainer_summary_strip_allocates_more_space_to_category(tmp_path):
    portainer = PortainerDiscordModernImageRenderer(tmp_path)
    grafana = GrafanaDiscordModernImageRenderer(tmp_path)

    cells = portainer._summary_cells(
        portainer.CARD_SIDE_PADDING,
        portainer.WIDTH - portainer.CARD_SIDE_PADDING,
    )

    assert portainer.SUMMARY_FIRST_CELL_RATIO == 0.27
    assert portainer.SUMMARY_SECOND_CELL_RATIO == 0.36
    assert cells[1][1] - cells[1][0] >= 610
    assert cells[1][0] - cells[0][1] == 72
    assert cells[2][0] - cells[1][1] == 72

    # Keep the frozen Grafana strip untouched.
    assert grafana.SUMMARY_FIRST_CELL_RATIO == 0.28
    assert grafana.SUMMARY_SECOND_CELL_RATIO == 0.32



@pytest.mark.parametrize(
    ("source", "renderer_name"),
    (
        ("qnap", "qnap_modern_image_renderer"),
        ("synology", "synology_modern_image_renderer"),
    ),
)
def test_qnap_and_synology_use_standardized_xo_display_scale(
    tmp_path,
    source,
    renderer_name,
):
    output = DiscordOutput()
    output.ICON_DIR = tmp_path
    renderer = getattr(output, renderer_name)
    renderer.icon_dir = tmp_path
    item = notification(source)
    formatter = output.source_formatters[source]

    image = output.render_modern_image(item, formatter)

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.size == (2064, 1600)


@pytest.mark.parametrize(
    "renderer_class",
    (
        QNAPDiscordModernImageRenderer,
        SynologyDiscordModernImageRenderer,
    ),
)
def test_qnap_and_synology_use_frozen_grafana_metrics(
    tmp_path,
    renderer_class,
):
    renderer = renderer_class(tmp_path)
    grafana = GrafanaDiscordModernImageRenderer(tmp_path)

    assert renderer.WIDTH == grafana.WIDTH == 2064
    assert renderer.BASE_HEIGHT == grafana.BASE_HEIGHT == 1600
    assert renderer.STATUS_BADGE_WIDTH == grafana.STATUS_BADGE_WIDTH == 640
    assert renderer.STATUS_BADGE_HEIGHT == grafana.STATUS_BADGE_HEIGHT
    assert renderer.SUMMARY_ICON_SIZE == grafana.SUMMARY_ICON_SIZE == 54
    assert renderer.FOOTER_ICON_SIZE == grafana.FOOTER_ICON_SIZE == 96
    assert renderer.SUMMARY_CELL_GAP == grafana.SUMMARY_CELL_GAP
    for name in (
        "font_heading",
        "font_title",
        "font_bold",
        "font_label",
        "font_detail",
        "font_body",
        "font_small",
    ):
        assert getattr(renderer, name).size == getattr(grafana, name).size


@pytest.mark.parametrize(
    (
        "renderer_class",
        "source",
        "integration",
        "left_title",
        "right_title",
    ),
    (
        (
            QNAPDiscordModernImageRenderer,
            "qnap",
            "QNAP",
            "QNAP NAS",
            "Event details",
        ),
        (
            SynologyDiscordModernImageRenderer,
            "synology",
            "Synology",
            "Synology NAS",
            "Event details",
        ),
    ),
)
def test_qnap_and_synology_long_content_grows_card(
    tmp_path,
    renderer_class,
    source,
    integration,
    left_title,
    right_title,
):
    renderer = renderer_class(tmp_path)
    details = [
        {
            "title": left_title,
            "rows": [
                {
                    "label": "Storage pool:",
                    "value": " ".join(["synthetic-storage-pool"] * 110),
                    "icon": "disk",
                }
            ],
        },
        {
            "title": right_title,
            "rows": [
                {
                    "label": "Details:",
                    "value": " ".join(["synthetic_event_detail"] * 100),
                    "icon": "list",
                }
            ],
        },
        {
            "title": "Timing",
            "rows": [
                {
                    "label": "Started:",
                    "value": "2026-07-15 12:30:00 UTC",
                    "icon": "play",
                }
            ],
        },
    ]
    outcomes = [
        {
            "title": "EVENT DETAILS",
            "accent": renderer.FAILURE,
            "status": "failure",
            "rows": [
                {
                    "value": " ".join(["synthetic storage failure"] * 110),
                    "icon": "alert",
                }
            ],
        }
    ]

    image = renderer._render_standard_card(
        source=source,
        integration=integration,
        context="SYNTHETIC-NAS",
        badge="Failed",
        title="Synthetic storage event",
        severity="Critical",
        category="Storage",
        event_time="12:30:00 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.width == 2064
        assert rendered.height > 1600


def test_qnap_uses_xo_icon_vocabulary(tmp_path):
    renderer = QNAPDiscordModernImageRenderer(tmp_path)

    assert renderer._zabbix_xo_section_icon("QNAP NAS") == "repository"
    assert renderer._zabbix_xo_section_icon("Event details") == "list"
    assert renderer._zabbix_xo_field_icon(
        "QNAP NAS", "Storage pool:", "Storage Pool 1", "server"
    ) == "disk"
    assert renderer._zabbix_xo_field_icon(
        "Event details", "UPS:", "SYNTHETIC-UPS", "list"
    ) == "alert"


def test_synology_uses_xo_icon_vocabulary(tmp_path):
    renderer = SynologyDiscordModernImageRenderer(tmp_path)

    assert renderer._zabbix_xo_section_icon("Synology NAS") == "repository"
    assert renderer._zabbix_xo_section_icon("Event details") == "list"
    assert renderer._zabbix_xo_field_icon(
        "Synology NAS", "Storage pool:", "Storage Pool 1", "server"
    ) == "disk"
    assert renderer._zabbix_xo_field_icon(
        "Event details", "Package:", "Hyper Backup", "list"
    ) == "list"


@pytest.mark.parametrize(
    "renderer_class",
    (
        QNAPDiscordModernImageRenderer,
        SynologyDiscordModernImageRenderer,
    ),
)
def test_qnap_and_synology_started_timing_follows_lifecycle_color(
    tmp_path,
    renderer_class,
):
    renderer = renderer_class(tmp_path)

    assert renderer._line_color(
        "Started: 2026-07-15 12:30:00 UTC",
        renderer.FAILURE,
    ) == renderer.FAILURE
    assert renderer._line_color(
        "Started: 2026-07-15 12:30:00 UTC",
        renderer.BRAND_GOLD,
    ) == renderer.BRAND_GOLD
    assert renderer._line_color(
        "Started: 2026-07-15 12:30:00 UTC",
        renderer.SKIPPED,
    ) == renderer.SKIPPED



@pytest.mark.parametrize(
    "renderer_class",
    (
        TrueNASDiscordModernImageRenderer,
        UniFiNetworkDiscordModernImageRenderer,
        UniFiProtectDiscordModernImageRenderer,
        UniFiDriveDiscordModernImageRenderer,
    ),
)
def test_truenas_and_unifi_use_frozen_standard_metrics(
    tmp_path,
    renderer_class,
):
    renderer = renderer_class(tmp_path)
    grafana = GrafanaDiscordModernImageRenderer(tmp_path)

    assert renderer.WIDTH == grafana.WIDTH == 2064
    assert renderer.BASE_HEIGHT == grafana.BASE_HEIGHT == 1600
    assert renderer.STATUS_BADGE_WIDTH == grafana.STATUS_BADGE_WIDTH == 640
    assert renderer.FOOTER_ICON_SIZE == grafana.FOOTER_ICON_SIZE == 96
    assert renderer.SUMMARY_ICON_SIZE == grafana.SUMMARY_ICON_SIZE == 54
    for name in (
        "font_heading",
        "font_title",
        "font_bold",
        "font_label",
        "font_detail",
        "font_body",
        "font_small",
    ):
        assert getattr(renderer, name).size == getattr(grafana, name).size


@pytest.mark.parametrize(
    ("renderer_class", "source", "integration", "left_title", "right_title"),
    (
        (
            TrueNASDiscordModernImageRenderer,
            "truenas",
            "TrueNAS",
            "TrueNAS System",
            "Storage",
        ),
        (
            UniFiNetworkDiscordModernImageRenderer,
            "unifi_network",
            "UniFi Network",
            "Controller & Network",
            "Client / Access Point",
        ),
        (
            UniFiProtectDiscordModernImageRenderer,
            "unifi_protect",
            "UniFi Protect",
            "Trigger",
            "Alarm Rule",
        ),
        (
            UniFiDriveDiscordModernImageRenderer,
            "unifi_drive",
            "UniFi Drive",
            "Drive Event",
            "Timing",
        ),
    ),
)
def test_truenas_and_unifi_long_content_grows_card(
    tmp_path,
    renderer_class,
    source,
    integration,
    left_title,
    right_title,
):
    renderer = renderer_class(tmp_path)
    details = [
        {
            "title": left_title,
            "rows": [
                {
                    "label": "Host:",
                    "value": " ".join(["synthetic-source"] * 110),
                    "icon": "repository",
                }
            ],
        },
        {
            "title": right_title,
            "rows": [
                {
                    "label": "Details:",
                    "value": " ".join(["synthetic-detail"] * 100),
                    "icon": "list",
                }
            ],
        },
    ]
    outcomes = [
        {
            "title": "EVENT DETAILS",
            "accent": renderer.FAILURE,
            "status": "failure",
            "rows": [
                {
                    "value": " ".join(["synthetic failure detail"] * 110),
                    "icon": "alert",
                }
            ],
        }
    ]

    image = renderer._render_standard_card(
        source=source,
        integration=integration,
        context="SYNTHETIC-SOURCE",
        badge="Storage Failure",
        title="Synthetic event",
        severity="Critical",
        category="Storage",
        event_time="12:30:00 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.width == 2064
        assert rendered.height > 1600


def test_truenas_and_unifi_use_source_specific_xo_icons(tmp_path):
    truenas = TrueNASDiscordModernImageRenderer(tmp_path)
    network = UniFiNetworkDiscordModernImageRenderer(tmp_path)
    protect = UniFiProtectDiscordModernImageRenderer(tmp_path)
    drive = UniFiDriveDiscordModernImageRenderer(tmp_path)

    assert truenas._zabbix_xo_section_icon("TrueNAS System") == "repository"
    assert truenas._zabbix_xo_field_icon(
        "Storage", "Pool:", "SYNTHETIC-POOL", "list"
    ) == "disk"
    assert network._zabbix_xo_section_icon("Client / Access Point") == "cube"
    assert network._zabbix_xo_field_icon(
        "Controller & Network", "VLAN:", "101", "list"
    ) == "list"
    assert protect._zabbix_xo_section_icon("Alarm Rule") == "alert"
    assert protect._zabbix_xo_field_icon(
        "Trigger", "Device:", "CAMERA-02", "list"
    ) == "cube"
    assert drive._zabbix_xo_section_icon("Drive Event") == "disk"
    assert drive._zabbix_xo_field_icon(
        "Drive Event", "Alarm ID:", "00000000", "list"
    ) == "list"


@pytest.mark.parametrize(
    ("renderer_class", "severity", "category"),
    (
        (TrueNASDiscordModernImageRenderer, "information", "Generic"),
        (UniFiNetworkDiscordModernImageRenderer, "information", "Device"),
        (UniFiProtectDiscordModernImageRenderer, "information", "Security"),
        (UniFiDriveDiscordModernImageRenderer, "information", "Administration"),
    ),
)
def test_truenas_and_unifi_summary_text_does_not_collide(
    tmp_path,
    renderer_class,
    severity,
    category,
):
    renderer = renderer_class(tmp_path)
    metrics = [
        ("status", "Severity", severity, renderer.SKIPPED),
        ("sync", "Category", category, renderer.ICON_BLUE),
        ("clock", "Event time", "03:07:05", renderer.TEXT),
    ]
    cells = renderer._summary_cells_for_metrics(
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        metrics,
    )
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))

    for (cell_left, cell_right), (_icon, label, value, _color) in zip(
        cells,
        metrics,
    ):
        required = (
            renderer.SUMMARY_LABEL_OFFSET
            + draw.textlength(f"{label}:", font=renderer.font_label)
            + renderer.SUMMARY_VALUE_GAP
            + draw.textlength(value, font=renderer.font_detail)
        )
        assert cell_right - cell_left >= required



def test_truenas_grouped_alert_card_uses_wider_readable_canvas(tmp_path):
    renderer = TrueNASDiscordModernImageRenderer(tmp_path)
    details = [
        {
            "title": "TrueNAS System",
            "rows": [
                {
                    "label": "Host:",
                    "value": "SYNTHETIC-TRUENAS",
                    "icon": "repository",
                }
            ],
        },
        {
            "title": "Additional details",
            "rows": [
                {
                    "label": "Alerts:",
                    "value": "4",
                    "icon": "list",
                }
            ],
        },
    ]
    outcomes = [
        {
            "title": "EVENT DETAILS",
            "accent": renderer.FAILURE,
            "status": "failure",
            "rows": [
                {
                    "value": "4 TrueNAS alerts were reported in one notification.",
                    "icon": "alert",
                }
            ],
        },
        {
            "title": "Grouped Alerts",
            "accent": renderer.FAILURE,
            "status": "failure",
            "rows": [
                {
                    "value": "Pool health alert — Warning",
                    "icon": "alert",
                },
                {
                    "value": "Replication alert — Failed",
                    "icon": "alert",
                },
                {
                    "value": "UPS power alert — Success",
                    "icon": "alert",
                },
                {
                    "value": "SMART alert — Warning",
                    "icon": "alert",
                },
            ],
        },
    ]

    image = renderer._render_standard_card(
        source="truenas",
        integration="TrueNAS",
        context="SYNTHETIC-TRUENAS",
        badge="Backup Failure",
        title="TrueNAS alerts (4)",
        severity="Critical",
        category="Backup",
        event_time="03:06:05 UTC",
        details=details,
        outcomes=outcomes,
        accent=renderer.FAILURE,
        status="failure",
    )

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.width == renderer.GROUPED_ALERT_WIDTH
        assert rendered.height >= 1600


def test_truenas_normal_card_keeps_frozen_canvas_width(tmp_path):
    renderer = TrueNASDiscordModernImageRenderer(tmp_path)

    assert renderer._standard_canvas_width(
        {
            "details": [{"title": "TrueNAS System"}],
            "outcomes": [{"title": "EVENT DETAILS"}],
        }
    ) == 2064


@pytest.mark.parametrize(
    "renderer_class",
    (
        TrueNASDiscordModernImageRenderer,
        UniFiNetworkDiscordModernImageRenderer,
        UniFiProtectDiscordModernImageRenderer,
        UniFiDriveDiscordModernImageRenderer,
    ),
)
def test_standardized_source_panels_grow_vertically_with_content(
    tmp_path,
    renderer_class,
):
    renderer = renderer_class(tmp_path)
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    width = 900

    short = renderer._zabbix_measure_panel(
        draw,
        {
            "title": "EVENT DETAILS",
            "rows": [
                {
                    "value": "Short event detail.",
                    "icon": "alert",
                }
            ],
        },
        width,
    )
    long = renderer._zabbix_measure_panel(
        draw,
        {
            "title": "EVENT DETAILS",
            "rows": [
                {
                    "value": " ".join(["long-event-detail"] * 80),
                    "icon": "alert",
                }
            ],
        },
        width,
    )

    assert long["height"] > short["height"]



@pytest.mark.parametrize(
    "renderer_class",
    (
        PrometheusDiscordModernImageRenderer,
        HardwareDiscordModernImageRenderer,
        HomeAssistantDiscordModernImageRenderer,
        RedfishDiscordModernImageRenderer,
        GenericFallbackDiscordModernImageRenderer,
    ),
)
def test_final_modern_renderers_use_frozen_standard_metrics(
    tmp_path,
    renderer_class,
):
    renderer = renderer_class(tmp_path)
    grafana = GrafanaDiscordModernImageRenderer(tmp_path)

    assert renderer.WIDTH == grafana.WIDTH == 2064
    assert renderer.BASE_HEIGHT == grafana.BASE_HEIGHT == 1600
    assert renderer.STATUS_BADGE_WIDTH == grafana.STATUS_BADGE_WIDTH == 640
    assert renderer.FOOTER_ICON_SIZE == grafana.FOOTER_ICON_SIZE == 96
    assert renderer.SUMMARY_ICON_SIZE == grafana.SUMMARY_ICON_SIZE == 54
    for name in (
        "font_heading",
        "font_title",
        "font_bold",
        "font_label",
        "font_detail",
        "font_body",
        "font_small",
    ):
        assert getattr(renderer, name).size == getattr(grafana, name).size


@pytest.mark.parametrize(
    ("source", "renderer_name", "expected_width"),
    (
        ("prometheus", "prometheus_modern_image_renderer", 2064),
        ("supermicro", "hardware_modern_image_renderer", 2064),
        ("hpe_ilo", "hardware_modern_image_renderer", 2064),
        ("dell_idrac", "hardware_modern_image_renderer", 2064),
        ("home_assistant", "home_assistant_modern_image_renderer", 2064),
        ("redfish", "redfish_modern_image_renderer", 2400),
        ("nowlert", "generic_fallback_modern_image_renderer", 2064),
        ("unknown_product", "generic_fallback_modern_image_renderer", 2064),
    ),
)
def test_final_sources_render_on_standard_2064x1600_baseline(
    tmp_path,
    source,
    renderer_name,
    expected_width,
):
    output = DiscordOutput()
    output.ICON_DIR = tmp_path
    renderer = getattr(output, renderer_name)
    renderer.icon_dir = tmp_path
    item = notification(source)
    formatter = output.source_formatters.get(
        source,
        output.default_formatter,
    )

    image = output.render_modern_image(item, formatter)

    with Image.open(BytesIO(image)) as rendered:
        assert rendered.width == expected_width
        assert rendered.height >= 1600


@pytest.mark.parametrize(
    "renderer_class",
    (
        PrometheusDiscordModernImageRenderer,
        HardwareDiscordModernImageRenderer,
        HomeAssistantDiscordModernImageRenderer,
        RedfishDiscordModernImageRenderer,
        GenericFallbackDiscordModernImageRenderer,
    ),
)
def test_final_source_panels_grow_vertically_with_wrapped_content(
    tmp_path,
    renderer_class,
):
    renderer = renderer_class(tmp_path)
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))

    short = renderer._zabbix_measure_panel(
        draw,
        {
            "title": "EVENT DETAILS",
            "rows": [
                {
                    "value": "Short event detail.",
                    "icon": "alert",
                }
            ],
        },
        900,
    )
    long = renderer._zabbix_measure_panel(
        draw,
        {
            "title": "EVENT DETAILS",
            "rows": [
                {
                    "value": " ".join(["long-event-detail"] * 100),
                    "icon": "alert",
                }
            ],
        },
        900,
    )

    assert long["height"] > short["height"]


def test_shared_modern_template_enriches_semantic_field_icons(tmp_path):
    renderer = GenericFallbackDiscordModernImageRenderer(tmp_path)
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))

    measured = renderer._zabbix_measure_panel(
        draw,
        {
            "title": "Source & Context",
            "rows": [
                {"label": "Classification:", "value": "Urgent", "icon": "list"},
                {"label": "Rule:", "value": "Nowlert CE Mock Platform", "icon": "list"},
                {"label": "Group:", "value": "Nowlert CE Dev", "icon": "list"},
                {"label": "Sender:", "value": "sender@example.com", "icon": "list"},
                {"label": "Mailbox:", "value": "alerts@example.com", "icon": "list"},
                {"label": "Message ID:", "value": "abc-123", "icon": "list"},
                {"label": "Runbook:", "value": "https://example.invalid/runbook", "icon": "list"},
            ],
        },
        1200,
    )

    icons = [
        row.get("icon")
        for row in measured["paint"]
        if row.get("kind") in {"inline", "stacked", "value"}
    ]
    assert icons == [
        "tag",
        "filter",
        "tag",
        "mail",
        "mail",
        "id",
        "link",
    ]


@pytest.mark.parametrize(
    "renderer_class",
    (
        ZabbixDiscordModernImageRenderer,
        GrafanaDiscordModernImageRenderer,
        PrometheusDiscordModernImageRenderer,
        PortainerDiscordModernImageRenderer,
        ProxmoxDiscordModernImageRenderer,
        QNAPDiscordModernImageRenderer,
        SynologyDiscordModernImageRenderer,
        TrueNASDiscordModernImageRenderer,
        UniFiNetworkDiscordModernImageRenderer,
        UniFiProtectDiscordModernImageRenderer,
        UniFiDriveDiscordModernImageRenderer,
        HardwareDiscordModernImageRenderer,
        HomeAssistantDiscordModernImageRenderer,
        RedfishDiscordModernImageRenderer,
        GenericFallbackDiscordModernImageRenderer,
    ),
)
def test_shared_modern_semantic_icons_apply_without_layout_changes(
    tmp_path,
    renderer_class,
):
    renderer = renderer_class(tmp_path)
    draw = ImageDraw.Draw(Image.new("RGB", (renderer.WIDTH, 1)))
    measured = renderer._zabbix_measure_panel(
        draw,
        {
            "title": "Additional details",
            "rows": [
                {"label": "Message ID:", "value": "evt-123", "icon": "list"},
                {"label": "Labels:", "value": "environment=dev", "icon": "list"},
                {"label": "Runbook:", "value": "https://example.invalid", "icon": "list"},
            ],
        },
        1000,
    )

    paint = [
        row
        for row in measured["paint"]
        if row.get("kind") in {"inline", "stacked", "value"}
    ]
    assert [row.get("icon") for row in paint] == ["id", "tag", "link"]
    assert measured["width"] == 1000
    assert measured["height"] >= 120


def test_final_source_xo_icon_vocabulary(tmp_path):
    prometheus = PrometheusDiscordModernImageRenderer(tmp_path)
    hardware = HardwareDiscordModernImageRenderer(tmp_path)
    home_assistant = HomeAssistantDiscordModernImageRenderer(tmp_path)
    redfish = RedfishDiscordModernImageRenderer(tmp_path)
    fallback = GenericFallbackDiscordModernImageRenderer(tmp_path)

    assert prometheus._zabbix_xo_section_icon("Target") == "repository"
    assert prometheus._zabbix_xo_section_icon("Prometheus") == "chart"
    assert prometheus._zabbix_xo_section_icon("Timing & Links") == "clock"
    assert prometheus._zabbix_xo_section_icon("EVENT DETAILS") == "alert"
    assert prometheus._zabbix_xo_field_icon(
        "Target", "Instance:", "api-01:9090", "list"
    ) == "repository"
    assert prometheus._zabbix_xo_field_icon(
        "Prometheus", "Receiver:", "nowlert-critical", "list"
    ) == "list"
    assert hardware._zabbix_xo_section_icon("Hardware Event") == "alert"
    assert hardware._zabbix_xo_field_icon(
        "Hardware Event", "Registry:", "SMC", "list"
    ) == "list"
    assert home_assistant._zabbix_xo_section_icon("Source Details") == "list"
    assert home_assistant._zabbix_xo_field_icon(
        "Home Assistant", "Device:", "Living room lights", "list"
    ) == "cube"
    assert redfish._zabbix_xo_section_icon("Recommended Action") == "alert"
    assert redfish._zabbix_xo_field_icon(
        "Source & Event", "Message ID:", "Resource.1.0", "list"
    ) == "list"
    assert fallback._zabbix_xo_section_icon("Source & Context") == "repository"
    assert fallback._zabbix_xo_field_icon(
        "Source & Context", "Provider:", "Synthetic HTTP Monitor", "list"
    ) == "repository"



@pytest.mark.parametrize(
    ("renderer_class", "category"),
    (
        (HardwareDiscordModernImageRenderer, "Firmware"),
        (HomeAssistantDiscordModernImageRenderer, "Automation"),
    ),
)
def test_problem_information_rows_match_accepted_qnap_geometry(
    tmp_path,
    renderer_class,
    category,
):
    renderer = renderer_class(tmp_path)
    qnap = QNAPDiscordModernImageRenderer(tmp_path)

    actual_metrics = [
        ("status", "Severity", "informational", renderer.ICON_BLUE),
        ("sync", "Category", category, renderer.ICON_BLUE),
        ("clock", "Event time", "19:04:58 UTC", renderer.TEXT),
    ]
    qnap_metrics = [
        ("status", "Severity", "information", qnap.ICON_BLUE),
        ("sync", "Category", "System", qnap.ICON_BLUE),
        ("clock", "Event time", "19:04:58 UTC", qnap.TEXT),
    ]

    actual_cells = renderer._summary_cells_for_metrics(
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        actual_metrics,
    )
    expected_cells = qnap._summary_cells_for_metrics(
        qnap.CARD_SIDE_PADDING,
        qnap.WIDTH - qnap.CARD_SIDE_PADDING,
        qnap_metrics,
    )

    assert actual_cells == expected_cells
    assert renderer._summary_fonts_for_metrics(actual_metrics) == (
        renderer.font_label,
        renderer.font_detail,
    )


def test_hardware_informational_firmware_uses_fixed_information_geometry(tmp_path):
    renderer = HardwareDiscordModernImageRenderer(tmp_path)
    metrics = [
        ("status", "Severity", "informational", renderer.ICON_BLUE),
        ("sync", "Category", "Firmware", renderer.ICON_BLUE),
        ("clock", "Event time", "20:09:11 UTC", renderer.TEXT),
    ]

    actual = renderer._summary_cells_for_metrics(
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        metrics,
    )
    shared = super(
        HardwareDiscordModernImageRenderer,
        renderer,
    )._summary_cells_for_metrics(
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        metrics,
    )

    assert actual != shared
    assert actual[1][0] > shared[1][0]


def test_hardware_non_firmware_information_keeps_shared_layout(tmp_path):
    renderer = HardwareDiscordModernImageRenderer(tmp_path)
    metrics = [
        ("status", "Severity", "information", renderer.ICON_BLUE),
        ("sync", "Category", "Storage", renderer.ICON_BLUE),
        ("clock", "Event time", "19:04:58 UTC", renderer.TEXT),
    ]

    assert renderer._summary_cells_for_metrics(
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        metrics,
    ) == super(
        HardwareDiscordModernImageRenderer,
        renderer,
    )._summary_cells_for_metrics(
        renderer.CARD_SIDE_PADDING,
        renderer.WIDTH - renderer.CARD_SIDE_PADDING,
        metrics,
    )

def test_generic_webhook_fallback_uses_larger_canvas_only_for_webhook(tmp_path):
    renderer = GenericFallbackDiscordModernImageRenderer(tmp_path)

    assert renderer._standard_canvas_width(
        {"integration": "Generic Webhook"}
    ) == 2400
    assert renderer._standard_canvas_width(
        {"integration": "Generic Http"}
    ) == 2064


def test_redfish_fallback_uses_larger_canvas_and_nowlert_identity(tmp_path):
    renderer = RedfishDiscordModernImageRenderer(tmp_path)

    assert renderer._standard_canvas_width({}) == 2400
    assert renderer._standard_product_icon_source(
        "redfish",
        {},
    ) == "nowlert"
