from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _read(path):
    return (ROOT / path).read_text(encoding="utf-8")


def test_operations_dashboard_matches_approved_information_architecture():
    script = _read("src/webui/operations_dashboard.js")
    for text in (
        "Monitor your alert delivery pipeline and system health",
        "Integrations",
        "Destinations",
        "Routes",
        "Success Rate",
        "Failures",
        "Delivery Performance",
        "Recent Activity",
        "Top Integrations",
        "Top Destinations",
        "System Health",
        "Configuration",
        "API Tokens",
        "Active Filters",
        "Shared Destinations",
        "Audit Issues",
    ):
        assert text in script
    assert "Do not call the legacy renderer" in script
    assert "renderFlow();" not in script


def test_operations_dashboard_has_two_synchronized_dashboard_range_controls():
    script = _read("src/webui/operations_dashboard.js")
    assert 'id="history-range"' not in script
    assert 'id="ops-dashboard-range"' in script
    assert 'state.historyRange = value;' in script
    assert 'syncRangeControls();' in script


def test_dashboard_audit_health_uses_the_same_recent_page_as_workspace_load():
    dashboard = _read("src/webui/operations_dashboard.js")
    acceptance = _read("src/webui/operations_acceptance.js")

    assert 'request("/audit-events/page/1/size/25", { dashboardFeed: true })' in dashboard
    assert 'if (value === "/audit-events" || value.startsWith("/audit-events/page/")) return "audit";' in acceptance


def test_dashboard_does_not_report_storage_warning_before_health_data_exists():
    dashboard = _read("src/webui/operations_dashboard.js")

    # A saved run from the browser is a placeholder with no status (round 11
    # PR-G); only checks loaded on this page give the Storage status.
    assert 'status: storageCheck && !storagePlaceholder ? normalizedHealthStatus(storageCheck.status) : "unknown"' in dashboard
    assert 'item.status === "unknown" ? t("Checking")' in dashboard
    assert "function ensureDashboardHealthSnapshot()" in dashboard
    assert "ensureDashboardHealthSnapshot();" in dashboard


def test_dashboard_can_load_a_health_snapshot_without_entering_audit_view():
    audit = _read("src/webui/audit_log_refinement.js")

    assert "window.nowlertEnsureHealthSnapshot = ensureHealthSnapshot;" in audit
    assert "window.nowlertReadHealthSnapshot = restoreHealthSnapshot;" in audit


def test_dashboard_restores_cached_health_before_first_paint():
    dashboard = _read("src/webui/operations_dashboard.js")
    health = dashboard[
        dashboard.index("function currentHealth(attempts)"):
        dashboard.index("function renderHealth(attempts)")
    ]

    assert "window.nowlertReadHealthSnapshot?.()" in health
    assert "savedHealthSnapshot?.checks" in health


def test_routing_flow_keeps_backend_3h_6h_but_ui_owns_supported_windows():
    api = _read("src/api/routing_flow.py")
    dashboard = _read("src/webui/operations_dashboard.js")
    flow = _read("src/webui/routing_flow.js")
    assert '"3h": 10800' in api
    assert '"6h": 21600' in api
    assert '["3h", "Last 3 hours"]' not in dashboard
    assert '["6h", "Last 6 hours"]' not in dashboard
    assert "installRoutingFlowRanges" not in dashboard
    for label in (
        "Last 10 minutes",
        "Last 1 hour",
        "Last 24 hours",
        "Last 1 month",
        "Last 1 year",
    ):
        assert label in flow


def test_dashboard_visually_retires_legacy_dashboard_routing_flow():
    script = _read("src/webui/operations_dashboard.js")
    css = _read("src/webui/operations_dashboard.css")
    assert 'section.innerHTML = dashboardMarkup();' in script
    assert ".dashboard-flow-panel" in css
    assert "#dashboard-flow" in css
    assert "display: none !important" in css


def test_operations_dashboard_assets_are_packaged_after_existing_extensions():
    service = _read("src/webui/service.py")
    assert '"/ui/operations_dashboard.js"' in service
    assert '"src/webui/operations_dashboard.js"' in service
    assert '"/ui/operations_dashboard.css"' in service
    assert '"src/webui/operations_dashboard.css"' in service
    assert '<link rel="stylesheet" href="/ui/operations_dashboard.css{version}">' in service
    assert '<script src="/ui/operations_dashboard.js{version}" defer></script>' in service
    assert service.index('/ui/filtering_ownership_sync.js') < service.index('/ui/operations_dashboard.js')


def test_selected_visual_reference_layout_is_encoded_in_css():
    css = _read("src/webui/operations_dashboard.css")
    assert "grid-template-columns: repeat(5, minmax(0, 1fr));" in css
    assert "grid-template-columns: minmax(0, 1.56fr) minmax(430px, .94fr);" in css
    assert "grid-template-columns: repeat(3, minmax(0, 1fr));" in css
    assert "grid-template-columns: 180px repeat(4, minmax(0, 1fr));" in css
    assert ".ops-chart-outcome-line" in css
    assert ".ops-chart-delivery-pulse" in css
    assert "ops-chart-line-core 2s ease-in-out infinite" in css
    assert "@media (prefers-reduced-motion: reduce)" in css


def test_dashboard_delivery_chart_shows_per_slot_columns_not_a_running_total():
    script = _read("src/webui/operations_dashboard.js")
    css = _read("src/webui/operations_dashboard.css")
    assert "window.NowlertDeliveryChart" in script
    assert "chartModel.buildColumns(buckets)" in script
    assert 't("Deliveries per {0}", unit)' in script
    assert "buildCumulativeSeries" not in script
    assert "Cumulative outcome" not in script
    assert "preserveAspectRatio" not in script
    assert "ops-chart-replay" not in script
    assert ".ops-chart-col-delivered" in css
    assert "prefers-reduced-motion: reduce" in css
