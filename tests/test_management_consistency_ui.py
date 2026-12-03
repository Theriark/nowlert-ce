from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JS = ROOT / "src/webui/management_consistency.js"
CSS = ROOT / "src/webui/management_consistency.css"
SERVICE = ROOT / "src/webui/service.py"


def test_management_consistency_assets_are_registered_and_loaded_last():
    service = SERVICE.read_text(encoding="utf-8")

    assert '"/ui/management_consistency.js"' in service
    assert '"src/webui/management_consistency.js"' in service
    assert '"/ui/management_consistency.css"' in service
    assert '"src/webui/management_consistency.css"' in service
    assert 'management_consistency.css{version}' in service
    assert 'management_consistency.js{version}' in service
    assert service.rfind("management_consistency.css") > service.rfind("audit_log_refinement.css")
    assert service.rfind("management_consistency.js") > service.rfind("audit_log_refinement.js")


def test_management_consistency_runtime_matches_selected_ui_contract():
    script = JS.read_text(encoding="utf-8")

    assert 'setUiText(add, t("+ New destination"))' in script
    assert 'setUiText(button, t("+ New user"))' in script
    assert 'span("destination-status-dot")' in script
    assert 'shareIcon()' in script
    assert 'span("destination-status-label", enabled ? t("Active") : t("Disabled"))' in script
    assert 'span("destination-sharing-label", shared ? t("Shared") : t("Private"))' in script
    assert 'acceptance-private-destination' in script
    assert 'privateBadge.className = privateClass' in script
    assert 'const privateReady = (' in script
    assert 'const statusReady = (' in script
    assert 'if (!privateReady) {' in script
    assert 'if (!statusReady) {' in script
    assert '"Owner: User"' not in script
    assert "item?.owner_username" in script
    assert 'existing?.dataset.owner' in script
    assert '"View only"' in script
    assert 'destination-reference-card' in script
    assert '"/ui/icons/discord.svg"' in script
    assert '"/ui/icons/routing-slack.svg"' in script
    assert '"/ui/icons/routing-teams.svg"' in script
    assert 'destination-webhook-icon' in script
    assert '`${provider} - ${channel}`' in script
    assert 'TRANSIENT_DESTINATION_TEST_ERRORS' in script
    assert '"destination_unavailable"' in script
    assert 'syncDestinationTransientFailure(card)' in script
    assert 'syncDestinationTestBadge(card)' in script
    assert 'syncDestinationActionOrder(card)' in script
    assert '"edit-destination",' in script
    assert '"test-destination-card",' in script
    assert '"preview-destination",' in script
    assert '"delete-destination",' in script
    assert 'actions.dataset.consistencyOrder = "edit-test-preview-delete"' in script
    assert '.route-assignment-drawer-heading small.route-assignment-drawer-help' in script
    assert 'installAssignedRoutesHelpRemoval()' in script
    assert 'if (dashboard.dataset.age) setUiText(dashboard, t("Updated {0}", dashboard.dataset.age));' in script
    assert 'if (flow.dataset.age) setUiText(flow, t("Updated {0}", flow.dataset.age));' in script
    assert '"#view-deliveries .delivery-history-detail-close"' in script
    assert '[data-delivery-workbench-action="close-detail"]' not in script
    assert '"#view-audit .audit-log-detail-close"' in script
    assert '"#view-users .private-resource-count"' in script
    assert "syncFilteringTableHeading" not in script
    assert 'element("h3", { text: t("Integration behavior") })' in script
    assert 'Configure how each integration handles and maps incoming data.' in script
    assert 'integration-behavior-count' in script
    assert 'database-stack' in script
    assert 'CHANNEL_DESTINATION_TYPES' in script
    assert 'destination-channel-prefix' in script
    assert 'result.channel_name = channel ? `#${channel}` : "";' in script
    # Use the shared accessible pager, rather than replacing its current-page input.
    assert 'installReferencePagination' not in script
    assert 'text: "Go"' not in script
    assert 'reference-pagination-go' not in script


def test_management_consistency_styles_cover_workbench_layout_regressions():
    styles = CSS.read_text(encoding="utf-8")

    assert "grid-template-columns: repeat(3, minmax(0, 1fr));" in styles
    assert "min-height: 196px;" in styles
    assert ".destination-reference-card .resource-icon" in styles
    assert "flex: 0 0 52px;" not in styles
    assert ".destination-reference-card .resource-meta .destination-test-state" in styles
    assert "min-height: 54px;" in styles
    assert "flex: 0 0 auto;" in styles
    assert "flex: 1 1 max-content;" in styles
    assert "height: 2.35rem;" in styles
    shared_actions = styles[
        styles.index(".destination-reference-card:has(.destination-view-only-badge):has(.destination-sharing-control.is-shared) .resource-actions"):
        styles.index("#view-destinations .destination-status-control,")
    ]
    assert "grid-template-columns: repeat(2, minmax(0, 1fr));" in shared_actions
    assert ".destination-channel-input" in styles
    assert ".destination-channel-prefix" in styles
    assert "#view-deliveries .delivery-history-status-row" in styles
    assert ".delivery-detail-status .delivery-detail-badges" not in styles
    assert "grid-template-columns: repeat(auto-fit, minmax(7.5rem, 1fr));" in styles
    assert "#view-deliveries .delivery-history-status-row > .badge" in styles
    assert "width: 100%;" in styles
    assert "#view-deliveries .delivery-history-detail-close," in styles
    assert "#view-audit .audit-log-detail-close" in styles
    assert "grid-template-columns: minmax(0, 1fr) auto;" in styles
    # F4: the delivery Source column keeps a minimum wide enough for
    # the longest single-word source name, which wraps only between words.
    # Source 164px: 108px for the longest single word of a source name.
    assert "minmax(164px, 0.9fr)" in styles
    assert "minmax(116px, 0.8fr)" not in styles
    assert "minmax(126px, 0.82fr)" not in styles
    assert "overflow: visible;" in styles
    assert '#view-deliveries .qa-pagination-row[data-qa-pager="delivery-pagination"]' in styles
    assert '#view-audit .qa-pagination-row[data-qa-pager="audit-pagination"]' in styles
    assert "grid-template-columns: minmax(110px, 0.72fr) minmax(310px, 1.6fr) 96px 96px;" in styles
    assert "display: contents;" in styles
    assert "reference-pagination-range" in styles
    assert "reference-pagination-pages" in styles
    assert "reference-pagination-jump" in styles
    assert "reference-pagination-page.is-current" in styles
    assert "background: #eeb824;" in styles
    assert ".reference-pagination-go" not in styles
    assert "#view-filtering .filtering-overview-details > summary" in styles
    assert "summary::-webkit-details-marker" in styles
    assert "#filtering-deterministic-processing {" in styles
    assert "padding: 0;" in styles
    assert "#filtering-deterministic-processing > .panel-heading" in styles
    assert ".integration-behavior-heading-main" in styles
    assert ".integration-behavior-count" in styles
    assert "fill: currentColor;" in styles
    assert "margin-top: 0 !important;" in styles
    assert "min-height: 142px;" in styles
    assert "@media (max-width: 980px)" in styles
