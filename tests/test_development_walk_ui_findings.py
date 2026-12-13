"""Development walk fix-and-recheck round: F2 mailbox cards and the
trivial low UI findings F3-F7."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LAYER_MARKER = "/* Layout fixes. This layer loads after the page"


def _read(name: str) -> str:
    return (ROOT / "src" / "webui" / name).read_text(encoding="utf-8")


def _block(stylesheet: str, selector: str) -> str:
    start = stylesheet.index(selector)
    return stylesheet[start:stylesheet.index("}", start) + 1]


def _layer() -> str:
    css = _read("management_consistency.css")
    return css[css.index(LAYER_MARKER):]


def test_consistency_layer_loads_after_the_page_stylesheets_it_overrides():
    service = _read("service.py")
    for earlier in ("email_alerts.css", "qa_patch.css", "audit_log_refinement.css"):
        assert service.rfind("management_consistency.css") > service.rfind(earlier)


def test_f2_mailbox_cards_size_to_the_available_width_instead_of_four_fixed_columns():
    grid = _block(_layer(), ".email-card-grid.email-mailboxes-grid {")
    assert "grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));" in grid


def test_f2_mailbox_action_row_and_heading_never_overflow_the_card():
    layer = _layer()

    actions = _block(layer, ".email-mailbox-card-actions {")
    assert "flex-wrap: wrap;" in actions

    buttons = _block(layer, ".email-mailbox-card-actions .button {")
    assert "flex: 1 1 auto;" in buttons

    heading = _block(layer, ".email-mailbox-card-heading {")
    assert "min-width: 0;" in heading
    assert "flex-wrap: wrap;" in heading

    identity = _block(layer, ".email-mailbox-card-identity {")
    assert "grid-template-columns: minmax(0, 1fr);" in identity

    wrap = _block(layer, ".email-mailbox-card-identity h3,")
    assert ".email-mailbox-card .email-safe-error" in wrap
    assert "overflow-wrap: anywhere;" in wrap


def test_f3_filtering_status_column_has_room_for_the_disabled_badge():
    # Measured on CE Development at 1440px (1185px table): the Status cell
    # grows from 106.7px to 142.2px, so the 119.3px DISABLED badge fits with
    # 7px spare and sits 23px from the SHARED chip instead of overlapping it
    # by 12.5px. Sharing keeps its original 11% (the 111.4px chip has 3.1px
    # spare) and Actions keeps the 24% that the Development live check pins.
    css = _read("filtering.css")
    widths = {1: "16%", 2: "17%", 3: "20%", 4: "12%", 5: "11%", 6: "24%"}
    for column, width in widths.items():
        assert f".filtering-table th:nth-child({column}) {{ width: {width}; }}" in css
    assert sum(int(value.rstrip("%")) for value in widths.values()) == 100


def test_f3_filtering_actions_width_matches_the_development_live_check():
    # The deploy-development job verifies the served filtering.css against this
    # exact declaration after the image is deployed; changing the Actions
    # width without that pin would fail the Development deployment.
    workflow = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    pin = ".filtering-table th:nth-child(6) { width: 24%; }"
    assert f'require_contains "Filtering Actions width" "{pin}"' in workflow
    assert pin in _read("filtering.css")


def test_f3_backup_destination_actions_and_last_test_columns_fit_their_content():
    layer = _layer()
    widths = {2: "20%", 3: "13%", 4: "22%", 5: "10%", 6: "14%", 7: "14%"}
    for column, width in widths.items():
        assert f".backup-destination-table th:nth-child({column}) {{ width: {width}; }}" in layer
    # The Type column keeps the 7% declared in qa_patch.css. Only the narrow desktop
    # block for 1181-1399px (tests/test_narrow_desktop_layout.py) sets
    # all seven columns, so the earlier Development walk rules before it leave Type alone.
    assert ".backup-destination-table th:nth-child(1) { width: 7%; }" in _read("qa_patch.css")
    earlier = layer[: layer.index("/* Narrow desktop widths")]
    assert ".backup-destination-table th:nth-child(1)" not in earlier
    assert 7 + sum(int(value.rstrip("%")) for value in widths.values()) == 100


def test_f4_delivery_history_list_keeps_source_and_time_readable_at_1440():
    css = _read("management_consistency.css")
    desktop = css[css.index("@media (min-width: 821px) {"):]
    columns = _block(desktop, "#view-deliveries .delivery-history-columns,")
    # The one-line row for every language (Gate 2 G-2, #724 reviews F1, R1):
    # Source 164px (108px for "Prometheus"), Severity 164px
    # ("НЕ КЛАССИФИЦИРОВАНО" 161px, "ACKNOWLEDGEMENT" 148px on Development),
    # Outcome 152px ("ΠΡΟΓΡΑΜΜΑΤΙΣΤΗΚΕ" 149px), Time 136px
    # ("28. Sept. 2026, 16:06") and Title at least 140px.
    assert (
        "grid-template-columns: minmax(164px, 0.9fr) minmax(140px, 1.5fr) "
        "minmax(164px, 0.6fr) minmax(152px, 0.6fr) minmax(136px, 0.8fr) 16px;"
    ) in columns

    # The Source name wraps onto a second line between words instead of
    # truncating to "Email A..." or breaking mid-word ("destina / tion").
    source = _block(desktop, "#view-deliveries .delivery-history-row .delivery-history-source strong {")
    assert "white-space: normal;" in source
    assert "overflow-wrap: break-word;" in source
    assert "word-break: normal;" in source
    assert "overflow-wrap: anywhere;" not in source

    # From 1400px the inspector stays beside the list (1181-1399px stacks in
    # the narrow desktop block below), with its cards in one column up to
    # 1799px.
    mid = css[css.index("@media (min-width: 1181px) and (max-width: 1799px) {"):]
    assert "grid-template-columns: minmax(0, 1.3fr) minmax(400px, 0.7fr);" in _block(mid, "#view-deliveries .delivery-history-workbench {")
    assert "grid-template-columns: minmax(0, 1fr);" in _block(mid, "#view-deliveries .delivery-history-detail-grid {")
    wide = css[css.index("@media (min-width: 1800px) {"):]
    assert "grid-template-columns: minmax(0, 1.3fr) minmax(400px, 0.7fr);" in _block(wide, "#view-deliveries .delivery-history-workbench {")


def test_g2_r1_delivery_history_rows_take_two_lines_when_the_list_is_narrow():
    # Gate 2 G-2 and #724 review R1: the list panel is a container. When it is
    # narrower than the 874px the one-line row needs, a row has two lines
    # (source, title and chevron; then severity, outcome and time, wrapping),
    # so every value stays visible and no column is squeezed.
    css = _read("management_consistency.css")
    assert "container: delivery-history-list / inline-size;" in _block(css, "#view-deliveries .delivery-history-list-panel {")
    assert "display: contents;" in _block(css, "#view-deliveries .delivery-history-meta {")
    assert 164 + 140 + 164 + 152 + 136 + 16 + 5 * 12 + 32 + 10 == 874

    narrow = css[css.index("@container delivery-history-list (max-width: 873.98px) {"):]
    row = _block(narrow, "#view-deliveries .delivery-history-row {")
    assert '"source title chevron"' in row and '"source meta chevron"' in row
    assert "grid-template-columns: 164px minmax(0, 1fr) 16px;" in row
    meta = _block(narrow, "#view-deliveries .delivery-history-row > .delivery-history-meta {")
    assert "display: flex;" in meta and "flex-wrap: wrap;" in meta

    script = _read("destination_overview_acceptance.js")
    assert 'element("span", { className: "delivery-history-meta" }' in script
    # A selection scrolls the stacked inspector into view and focuses it.
    assert "if (!revealStackedDetail()) focusDeliveryRow(id);" in script
    assert "panel.focus({ preventScroll: true });" in script
    # The focus target is the labelled panel (#724 review A2).
    assert '"aria-label": t("Selected delivery details"), tabindex: "-1"' in script
    assert "scroll-margin-top: 112px;" in _block(css, "#view-deliveries .delivery-history-detail {")

    # No language-specific Delivery history grid and no hidden values.
    laptop = _read("laptop_layout.css")
    assert 'html:not([lang^="en"]) #view-deliveries .delivery-history-row {' not in laptop
    assert "@container delivery-history-list" not in laptop


def test_f5_audit_log_outcome_column_is_not_clipped_at_1440():
    layer = _layer()
    mid = layer[layer.index("@media (min-width: 1181px) and (max-width: 1500px) {"):]
    workbench = _block(mid, "#view-audit .audit-log-workbench {")
    assert "grid-template-columns: minmax(0, 1.3fr) minmax(400px, 0.7fr);" in workbench

    # The effective desktop column minimums come from the last audit list rule
    # in audit_log_refinement.css; with four 10px gaps and 28px padding they
    # fit the 744px list panel that the 1.3fr share yields at 1440px.
    audit = _read("audit_log_refinement.css")
    final_rule = audit[audit.rindex("#view-audit .audit-log-columns,\n#view-audit .audit-log-row {\n  gap: 10px !important;"):]
    for minimum in ("minmax(104px, 0.78fr)", "minmax(170px, 1.28fr)", "minmax(136px, 1fr)", "minmax(78px, 0.58fr)"):
        assert minimum in final_rule
    assert 104 + 170 + 104 + 136 + 78 + 4 * 10 + 28 <= 744


def test_f6_update_status_copy_matches_the_check_result():
    script = _read("enhancements.js")
    message = script[script.index("function updateStatusMessage(version) {"):]
    message = message[: message.index("\n  }") + 4]
    assert "if (version.check_error) {" in message
    assert "could not be completed" in message
    assert "if (version.update_available) {" in message
    assert "if (!version.available) {" in message
    assert "No newer version is advertised" in message
    assert "Nowlert is up to date with the advertised version." in message

    render = script[script.index("renderUpdates = function enhancedRenderUpdates() {"):]
    render = render[: render.index("\n  };") + 5]
    assert "originalRenderUpdates();" in render
    assert 'if (status) status.textContent = updateStatusMessage(state.versionStatus || {});' in render
    assert "updateCheckMetadata();" in render


def test_f6_housekeeping_heading_matches_sibling_section_titles():
    heading = _block(_layer(), ".housekeeping-page-heading h2 {")
    assert "font-size: 1.08rem;" in heading
    assert "clamp(" not in heading


def test_f7_button_glyph_and_fair_posture_styles_exist_for_the_script_fixes():
    layer = _layer()
    glyph = _block(layer, ".button .button-glyph {")
    assert "stroke: currentColor;" in glyph
    assert "height: 1em;" in glyph
    assert ".reference-fair { color: #f4c542; }" in layer


def test_f7_buttons_use_ascii_or_inline_svg_instead_of_symbol_glyphs():
    markup = _read("index.html")
    filtering = _read("filtering.js")
    reference = _read("reference_acceptance.js")

    assert 'data-action="new-token">+ New token</button>' in markup
    assert "+ New filter</button>" in filtering
    assert 'add.textContent = t("+ New token");' in reference
    assert 'button.textContent = t("Check for updates");' in reference
    for glyph in ("＋", "⟳", "⏻"):
        assert glyph not in markup
        assert glyph not in filtering
        assert glyph not in reference
    # The Restart dialog button draws the glyph with an inline SVG that
    # inherits the button colour (the Security-header duplicate was removed).
    assert '<button data-i18n class="button danger" value="default"><svg class="button-glyph"' in markup
    assert "restart-header-button" not in reference


def test_f7_security_posture_follows_the_mfa_state():
    reference = _read("reference_acceptance.js")
    assert 'id="reference-security-posture-value"' in reference
    assert 'postureValue.textContent = enabled ? t("Good") : t("Fair");' in reference
    assert 'postureValue.classList.toggle("reference-good", enabled);' in reference
    assert 'postureValue.classList.toggle("reference-fair", !enabled);' in reference


def test_f7_email_alert_destructive_actions_use_the_app_confirm_dialog():
    script = _read("email_alerts.js")
    assert "window.confirm" not in script
    for title in (
        '"Delete Email Alert group"',
        '"Delete Email Alert rule"',
        '"Create Ignore rule"',
        '"Delete mailbox"',
    ):
        assert f"await confirmAction(t({title})," in script
    assert 'await confirmAction(\n          t("Force replay"),' in script
