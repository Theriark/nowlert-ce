"use strict";

/* Approved Operations Dashboard presentation layered over the existing CE data model. */
(() => {
  const DASHBOARD_VIEW = "dashboard";
  const REFRESH_MS = 30_000;
  const RANGE_SECONDS = {
    "10m": 600,
    "1h": 3_600,
    "1d": 86_400,
    "1m": 31 * 86_400,
    "1y": 366 * 86_400,
  };
  const RANGE_LABELS = {
    "10m": t("Last 10 minutes"),
    "1h": t("Last 1 hour"),
    "1d": t("Last 24 hours"),
    "1m": t("Last 1 month"),
    "1y": t("Last 1 year"),
  };
  const DASHBOARD_SNAPSHOT_SCHEMA = 2;
  const DASHBOARD_SNAPSHOT_MAX_AGE_MS = 10 * 60_000;
  const DASHBOARD_SNAPSHOT_PREFIX = "nowlert.dashboard-first-paint";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICON_PATHS = {
    integrations: "M8 3v6M16 3v6M5 9h14v3a7 7 0 0 1-7 7v2M9 21h6",
    destinations: t("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-4a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0-3a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"),
    routes: "M4 7h13M14 4l3 3-3 3M20 17H7M10 14l-3 3 3 3",
    success: "M20 6 9 17l-5-5",
    failure: "M12 9v4M12 17h.01M10.3 3.8 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L14.7 3.8a2 2 0 0 0-4.4 0Z",
    key: "M21 2 13.6 9.4a5 5 0 1 0 1 1L17 13h2v2h2v-2l2-2V7l-2-2Z",
    filter: "M3 4h18l-7 8v7l-4 2v-9Z",
    share: "M18 8a3 3 0 1 0-2.8-4M6 15a3 3 0 1 0 0 6M18 14a3 3 0 1 0 0 6M8.7 16.4l6.6-3.2M8.7 19.6l6.6-3.2",
    audit: t("M6 3h9l3 3v15H6Zm8 0v4h4M9 12h6M9 16h6"),
    api: t("M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM19 12h2M3 12h2M12 3v2M12 19v2M18.4 5.6l-1.4 1.4M7 17l-1.4 1.4M18.4 18.4 17 17M7 7 5.6 5.6"),
    delivery: "m3 11 18-8-8 18-2-7Z",
    storage: t("M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6m-16 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"),
    retry: "M20 7h-6a7 7 0 1 0 5.5 11.3M20 7l-3-3M20 7l-3 3",
  };

  let filterSnapshot = null;
  let dashboardDeliveries = [];
  // The Audit log's seven-day totals (/audit-events/summary), so the
  // dashboard counts the same issues as the Audit log.
  let auditSummary = null;
  // The account the summary belongs to: never show another account's counts.
  let auditSummaryUser = null;
  // A saved change makes the Dashboard's copy old: it is dropped, so the
  // next paint asks the shared loader (app.js), whose copy was dropped too,
  // and never shows the old totals.
  window.addEventListener("nowlert:changed", () => {
    auditSummary = null;
    auditSummaryUser = null;
  });
  let auditSummaryRequest = null;
  // Another account: none of the previous account's counts stay.
  document.addEventListener("nowlert:account-reset", () => {
    auditSummary = null;
    auditSummaryUser = null;
    auditSummaryRequest = null;
    filterSnapshot = null;
    dashboardDeliveries = [];
    lastChartAttempts = null;
  });
  let refreshTimer = null;
  let clockTimer = null;
  let refreshBusy = false;
  let refreshPending = false;
  let lastUpdatedAt = 0;
  let deliveryChartSignature = "";
  let animateChartNextRender = true;
  const DELIVERY_CHART_ANIMATION_MS = 2_800;
  // Slots per range when the metrics endpoint is unavailable; matches the server.
  const CHART_SLOTS = { "10m": 10, "1h": 12, "1d": 24, "1m": 31, "1y": 12 };
  let lastChartAttempts = null;
  let chartWidthObserver = null;
  let chartObservedWidth = 0;

  // Whole titles, so each language can word the time unit its own way.
  function deliveriesPerTitle(unit) {
    const single = {
      second: t("Deliveries per second"), minute: t("Deliveries per minute"), hour: t("Deliveries per hour"),
      day: t("Deliveries per day"), week: t("Deliveries per week"), month: t("Deliveries per month"),
    };
    if (single[unit]) return single[unit];
    const [count, word] = String(unit).split(" ");
    const many = {
      seconds: countText("Deliveries per {0} second|Deliveries per {0} seconds", count),
      minutes: countText("Deliveries per {0} minute|Deliveries per {0} minutes", count),
      hours: countText("Deliveries per {0} hour|Deliveries per {0} hours", count),
      days: countText("Deliveries per {0} day|Deliveries per {0} days", count),
      weeks: countText("Deliveries per {0} week|Deliveries per {0} weeks", count),
      months: countText("Deliveries per {0} month|Deliveries per {0} months", count),
    };
    return many[word] || t("Deliveries per {0}", unit);
  }

  function node(tag, className = "", text = "") {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (text !== "") item.textContent = String(text);
    return item;
  }

  function dashboardSnapshotIdentity(session) {
    const user = session?.user || state.user;
    const value = user?.id ?? user?.username ?? "";
    return String(value || "").trim();
  }

  function dashboardSnapshotKey(session, range) {
    const identity = dashboardSnapshotIdentity(session);
    if (!identity || !Object.hasOwn(RANGE_LABELS, range)) return "";
    return `${DASHBOARD_SNAPSHOT_PREFIX}:v${DASHBOARD_SNAPSHOT_SCHEMA}:${encodeURIComponent(identity)}:${range}`;
  }

  function restoreDashboardSnapshot(session, range) {
    const key = dashboardSnapshotKey(session, range);
    if (!key) return false;

    let snapshot;
    try {
      snapshot = JSON.parse(window.sessionStorage.getItem(key) || "null");
    } catch (_error) {
      return false;
    }

    const savedAt = Number(snapshot?.saved_at || 0);
    if (
      !snapshot
      || snapshot.schema !== DASHBOARD_SNAPSHOT_SCHEMA
      || snapshot.range !== range
      || dashboardSnapshotIdentity(session) !== String(snapshot.user_id || "")
      || !Number.isFinite(savedAt)
      || savedAt <= 0
      || Date.now() - savedAt > DASHBOARD_SNAPSHOT_MAX_AGE_MS
      || !Array.isArray(snapshot.deliveries)
      || !Array.isArray(snapshot.audit)
      || !snapshot.metrics
      || typeof snapshot.metrics !== "object"
    ) {
      return false;
    }

    dashboardDeliveries = snapshot.deliveries;
    state.metrics = snapshot.metrics;
    state.audit = snapshot.audit;
    filterSnapshot = snapshot.filters && typeof snapshot.filters === "object"
      ? snapshot.filters
      : null;
    lastUpdatedAt = savedAt;
    return true;
  }

  function saveDashboardSnapshot(range) {
    const session = { user: state.user };
    const key = dashboardSnapshotKey(session, range);
    if (!key) return;

    try {
      window.sessionStorage.setItem(key, JSON.stringify({
        schema: DASHBOARD_SNAPSHOT_SCHEMA,
        user_id: dashboardSnapshotIdentity(session),
        range,
        saved_at: Date.now(),
        deliveries: Array.isArray(dashboardDeliveries) ? dashboardDeliveries : [],
        metrics: state.metrics && typeof state.metrics === "object" ? state.metrics : {},
        audit: Array.isArray(state.audit) ? state.audit : [],
        filters: filterSnapshot,
      }));
    } catch (_error) {
      // A live refresh remains authoritative if browser storage is unavailable.
    }
  }

  function clearDashboardSnapshots(user = state.user) {
    const session = { user };
    for (const range of Object.keys(RANGE_LABELS)) {
      const key = dashboardSnapshotKey(session, range);
      if (!key) continue;
      try {
        window.sessionStorage.removeItem(key);
      } catch (_error) {
        return;
      }
    }
  }

  // "No deliveries in this period" is one line centred on the plot. Where it
  // is wider than the plot (Greek at 390px) it is centred on the chart, and
  // where it is wider than the chart it takes two lines, broken at the space
  // nearest its middle.
  function fitEmptyNote(note, width, middle) {
    const room = width - 24;
    const measure = () => (typeof note.getComputedTextLength === "function" ? note.getComputedTextLength() : 0);
    const plot = Number(note.getAttribute("x")) || width / 2;
    const half = measure() / 2;
    if (plot - half >= 12 && plot + half <= width - 12) return;
    note.setAttribute("x", width / 2);
    if (measure() <= room) return;
    const text = note.textContent;
    const spaces = [...text.matchAll(/ /g)].map((match) => match.index);
    if (!spaces.length) return;
    const split = spaces.reduce((best, index) => (Math.abs(index - text.length / 2) < Math.abs(best - text.length / 2) ? index : best));
    note.textContent = "";
    [text.slice(0, split), text.slice(split + 1)].forEach((line, index) => {
      const part = document.createElementNS(SVG_NS, "tspan");
      part.setAttribute("x", width / 2);
      part.setAttribute("dy", index ? "1.3em" : "-0.65em");
      part.textContent = line;
      note.append(part);
    });
    note.setAttribute("y", middle);
  }

  function svgIcon(name, className = "") {
    const item = document.createElementNS(SVG_NS, "svg");
    item.setAttribute("viewBox", "0 0 24 24");
    item.setAttribute("aria-hidden", "true");
    if (className) item.setAttribute("class", className);
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", ICON_PATHS[name] || ICON_PATHS.integrations);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.8");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    item.append(path);
    return item;
  }

  function dashboardMarkup() {
    return tHtml(`
      <div class="ops-kpi-grid" aria-label="Operations summary">
        <article class="ops-kpi-card ops-kpi-config" data-kpi="integrations">
          <div class="ops-kpi-icon">${iconMarkup("integrations")}</div>
          <div class="ops-kpi-copy"><span>Integrations</span><strong id="ops-kpi-integrations">—</strong><small>Connected sources</small></div>
          <div class="ops-kpi-delta"><strong>LIVE</strong><small>current state</small></div>
        </article>
        <article class="ops-kpi-card ops-kpi-config" data-kpi="destinations">
          <div class="ops-kpi-icon">${iconMarkup("destinations")}</div>
          <div class="ops-kpi-copy"><span>Destinations</span><strong id="ops-kpi-destinations">—</strong><small>Active destinations</small></div>
          <div class="ops-kpi-delta"><strong>LIVE</strong><small>current state</small></div>
        </article>
        <article class="ops-kpi-card ops-kpi-config" data-kpi="routes">
          <div class="ops-kpi-icon">${iconMarkup("routes")}</div>
          <div class="ops-kpi-copy"><span>Routes</span><strong id="ops-kpi-routes">—</strong><small>Enabled routes, each counted once</small></div>
          <div class="ops-kpi-delta"><strong>LIVE</strong><small>current state</small></div>
        </article>
        <article class="ops-kpi-card ops-kpi-success" data-kpi="success">
          <div class="ops-kpi-icon">${iconMarkup("success")}</div>
          <div class="ops-kpi-copy"><span>Success Rate</span><strong id="ops-kpi-success">—</strong><small id="ops-kpi-success-note">No deliveries in range</small></div>
          <div class="ops-kpi-delta" id="ops-success-delta"><strong>—</strong><small>vs. previous window</small></div>
        </article>
        <article class="ops-kpi-card ops-kpi-failure" data-kpi="failures">
          <div class="ops-kpi-icon">${iconMarkup("failure")}</div>
          <div class="ops-kpi-copy"><span>Failures</span><strong id="ops-kpi-failures">—</strong><small id="ops-kpi-failures-note">No failed deliveries</small></div>
          <div class="ops-kpi-delta" id="ops-failure-delta"><strong>—</strong><small>vs. previous window</small></div>
        </article>
      </div>

      <section class="ops-main-grid" aria-label="Delivery operations">
        <article class="panel ops-delivery-panel">
          <div class="ops-panel-heading">
            <div><h2>Delivery Performance</h2></div>
          </div>
          <div id="dashboard-delivery-chart" class="ops-delivery-chart" role="img" aria-label="Delivery performance chart"></div>
          <div id="dashboard-chart-summary" class="ops-chart-summary" aria-live="polite"></div>
        </article>

        <article class="panel ops-activity-panel">
          <div class="ops-panel-heading"><div><h2>Recent Activity</h2><p>Latest alert delivery events</p></div><button id="ops-activity-view-all" class="text-button" type="button">View all</button></div>
          <div id="dashboard-deliveries" class="ops-activity-list"></div>
        </article>
      </section>

      <section class="ops-insights-grid" aria-label="Operations insights">
        <article class="panel ops-insight-panel">
          <div class="ops-panel-heading"><div><h2>Top Integrations</h2><p>Most active alert sources</p></div><button id="ops-integrations-view-all" class="text-button" type="button">View all</button></div>
          <div id="dashboard-top-sources" class="ops-ranking"></div>
        </article>
        <article class="panel ops-insight-panel">
          <div class="ops-panel-heading"><div><h2>Top Destinations</h2><p>Most used notification targets</p></div><button id="ops-destinations-view-all" class="text-button" type="button">View all</button></div>
          <div id="dashboard-top-destinations" class="ops-ranking"></div>
        </article>
        <article class="panel ops-health-panel">
          <div class="ops-panel-heading"><div><h2>System Health</h2><p>Current system status</p></div><button id="ops-health-details" class="text-button" type="button">Details</button></div>
          <div id="dashboard-system-health" class="ops-health-list"></div>
        </article>
      </section>

      <section class="panel ops-configuration" aria-label="Configuration summary">
        <div class="ops-config-heading"><h2>Configuration</h2><p>Key configuration items</p></div>
        <div class="ops-config-item"><span class="ops-config-icon">${iconMarkup("key")}</span><div><span>API Tokens</span><strong id="ops-config-tokens">—</strong><small>Active API tokens</small></div></div>
        <div class="ops-config-item"><span class="ops-config-icon">${iconMarkup("filter")}</span><div><span>Integration Filters</span><strong id="ops-config-filters">—</strong><small>Turned on for an integration</small></div></div>
        <div class="ops-config-item"><span class="ops-config-icon">${iconMarkup("share")}</span><div><span>Shared Destinations</span><strong id="ops-config-shared">—</strong><small>Shared with other users</small></div></div>
        <div class="ops-config-item"><span class="ops-config-icon">${iconMarkup("audit")}</span><div><span>Audit Issues</span><strong id="ops-config-audit">—</strong><small>Requires attention</small></div></div>
      </section>
    `);
  }

  function iconMarkup(name) {
    const path = ICON_PATHS[name] || ICON_PATHS.integrations;
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></path></svg>`;
  }

  function rangeOptions() {
    return Object.entries(RANGE_LABELS)
      .map(([value, label]) => `<option value="${value}">${label}</option>`)
      .join("");
  }

  function installDashboard() {
    const section = byId("view-dashboard");
    if (!section || section.dataset.operationsDashboard === "1") return;
    section.dataset.operationsDashboard = "1";
    section.classList.add("ops-dashboard");
    section.innerHTML = dashboardMarkup();

    const pageTitle = byId("page-title");
    if (pageTitle) {
      pageTitle.dataset.dashboardSubtitle = t("Monitor your alert delivery pipeline and system health");
    }

    const topbarActions = document.querySelector(".topbar-actions");
    if (topbarActions && !byId("ops-dashboard-top-actions")) {
      const controls = node("div", "ops-dashboard-top-actions");
      controls.id = "ops-dashboard-top-actions";
      controls.innerHTML = tHtml(`
        <label class="ops-global-range"><span class="sr-only">Dashboard range</span><span class="ops-calendar" aria-hidden="true">▣</span><select id="ops-dashboard-range">${rangeOptions()}</select></label>
        <span class="ops-live" data-live-contract="data-feed" aria-live="polite"><span class="ops-live-dot" aria-hidden="true"></span><span><strong id="ops-feed-state">Connecting</strong><small id="ops-feed-age">Waiting for dashboard data</small></span></span>
      `);
      topbarActions.prepend(controls);
    }

    byId("history-range")?.addEventListener("change", event => setRange(event.currentTarget.value));
    byId("ops-dashboard-range")?.addEventListener("change", event => setRange(event.currentTarget.value));
    byId("ops-activity-view-all")?.addEventListener("click", () => navigate("deliveries"));
    byId("ops-integrations-view-all")?.addEventListener("click", () => navigate("routing-flow"));
    byId("ops-destinations-view-all")?.addEventListener("click", () => navigate("destinations"));
    byId("ops-health-details")?.addEventListener("click", () => navigate("audit"));

    syncDashboardChrome();
  }

  function syncDashboardChrome() {
    const active = state.currentView === DASHBOARD_VIEW;
    document.querySelector(".topbar")?.classList.toggle("ops-dashboard-topbar", active);
    const controls = byId("ops-dashboard-top-actions");
    if (controls) controls.hidden = !active;
    if (active) syncRangeControls();
  }

  function syncRangeControls() {
    const value = Object.hasOwn(RANGE_LABELS, state.historyRange) ? state.historyRange : "1h";
    const chart = byId("history-range");
    const global = byId("ops-dashboard-range");
    if (chart) chart.value = value;
    if (global) global.value = value;
  }

  async function setRange(value) {
    if (!Object.hasOwn(RANGE_LABELS, value)) return;
    state.historyRange = value;
    syncRangeControls();
    await refreshDashboardData(true);
  }

  function attemptTime(item) {
    const value = Number(item.completed_at || item.created_at || 0);
    return value < 10_000_000_000 ? value : Math.floor(value / 1000);
  }

  function latestAttempts() {
    const latest = new Map();
    for (const item of dashboardDeliveries) {
      const key = item.delivery_id || item.id;
      const current = latest.get(key);
      if (!current || Number(item.attempt_number || 0) >= Number(current.attempt_number || 0)) {
        latest.set(key, item);
      }
    }
    return [...latest.values()];
  }

  function attemptsBetween(start, end) {
    return latestAttempts().filter(item => {
      const timestamp = attemptTime(item);
      return timestamp >= start && timestamp < end;
    });
  }

  function attemptsForRange() {
    const seconds = RANGE_SECONDS[state.historyRange] || RANGE_SECONDS["1h"];
    const end = Math.floor(Date.now() / 1000) + 1;
    return attemptsBetween(end - seconds, end);
  }

  function classifyAttempt(item) {
    const outcome = String(item.outcome || "").toLowerCase();
    if (["delivered", "success"].includes(outcome)) return "delivered";
    if (item.retryable || ["retry", "retrying", "retry_scheduled", "pending"].includes(outcome)) return "retry";
    return "failed";
  }

  function routeDestinationIds(route) {
    if (Array.isArray(route.destination_ids)) return route.destination_ids;
    return route.destination_id ? [route.destination_id] : [];
  }

  function activeTopology() {
    const destinations = (state.destinations || []).filter(item => item.enabled !== false);
    const destinationIds = new Set(destinations.map(item => item.id));
    const routes = (state.routes || []).filter(route => (
      route.enabled !== false
      && routeDestinationIds(route).some(id => destinationIds.has(id))
    ));
    const integrations = new Set(routes.map(route => String(route.source || "").trim()).filter(Boolean));
    return { integrations: integrations.size, destinations: destinations.length, routes: routes.length };
  }

  // The server's counts of what this account can see (metrics.topology,
  // scope "visible"); an older server sends none, and the page counts the
  // enabled routes and destinations it has loaded.
  function kpiTopology() {
    const topology = state.metrics?.topology;
    const keys = ["integrations", "destinations", "routes"];
    if (topology && typeof topology === "object" && keys.every(key => Number.isFinite(Number(topology[key])) && topology[key] !== null && topology[key] !== "")) {
      return Object.fromEntries(keys.map(key => [key, Number(topology[key])]));
    }
    return activeTopology();
  }

  function successStats(attempts) {
    if (state.metrics?.history) return state.metrics.history;
    const delivered = attempts.filter(item => classifyAttempt(item) === "delivered").length;
    const retry = attempts.filter(item => classifyAttempt(item) === "retry").length;
    const failed = attempts.filter(item => classifyAttempt(item) === "failed").length;
    const total = attempts.length;
    const successRate = total ? (delivered / total) * 100 : null;
    return { delivered, retry, failed, total, successRate };
  }

  // A regular account's visible topology counts shared destinations it can
  // only view, while its routes and integrations are its own (routes that
  // only feed someone else's destination are left out). The tiles then say
  // so, so "3 destinations" next to routes for 2 reads correctly. An
  // administrator's tiles and an older server's counts keep their labels.
  function kpiLabels(scoped) {
    return scoped
      ? {
        integrations: [t("Your integrations"), t("Sources of your routes")],
        destinations: [t("Destinations you can see"), t("Yours and shared with you")],
        routes: [t("Your routes"), t("Your enabled routes, each counted once")],
      }
      : {
        // The usual notes, as operations_acceptance.js writes them.
        integrations: [t("Integrations"), t("Used by active routes")],
        destinations: [t("Destinations"), t("Enabled destinations")],
        routes: [t("Routes"), t("Enabled routes, each counted once")],
      };
  }

  // data-kpi-scope="visible" tells operations_acceptance.js to leave these
  // notes alone.
  function renderKpiLabels() {
    const scoped = state.metrics?.topology?.scope === "visible" && !isAdmin();
    for (const [key, [label, hint]] of Object.entries(kpiLabels(scoped))) {
      const card = document.querySelector(`#view-dashboard .ops-kpi-card[data-kpi="${key}"]`);
      if (card) {
        if (scoped) card.dataset.kpiScope = "visible";
        else delete card.dataset.kpiScope;
      }
      const copy = card?.querySelector(".ops-kpi-copy");
      const labelNode = copy?.querySelector(":scope > span");
      const hintNode = copy?.querySelector(":scope > small");
      setUiText(labelNode, label);
      setUiText(hintNode, hint);
    }
  }

  function renderKpis(attempts) {
    const topology = kpiTopology();
    const stats = successStats(attempts);
    renderKpiLabels();
    byId("ops-kpi-integrations").textContent = formatNumber(topology.integrations);
    byId("ops-kpi-destinations").textContent = formatNumber(topology.destinations);
    byId("ops-kpi-routes").textContent = formatNumber(topology.routes);
    byId("ops-kpi-success").textContent = formatPercent(stats.successRate);
    byId("ops-kpi-success-note").textContent = stats.total ? countText("{0} delivered|{0} delivered", stats.delivered) : t("No deliveries in range");
    byId("ops-kpi-failures").textContent = formatNumber(stats.failed);
    byId("ops-kpi-failures-note").textContent = countText("{0} failed delivery|{0} failed deliveries", stats.failed);

    const previous = state.metrics?.history_previous;
    renderDelta("ops-success-delta", stats.successRate, previous?.successRate, true);
    renderDelta("ops-failure-delta", stats.failed, previous?.failed, false);
  }

  function renderDelta(id, current, previous, percentage) {
    const container = byId(id);
    if (!container) return;
    const strong = container.querySelector("strong");
    const note = container.querySelector("small");
    container.classList.remove("negative", "positive");
    if (current === null || previous === null || previous === undefined || !Number.isFinite(Number(previous))) {
      strong.textContent = "—";
      note.textContent = t("vs. previous window");
      return;
    }
    const delta = Number(current) - Number(previous);
    strong.textContent = `${delta > 0 ? "▲ +" : delta < 0 ? "▼ " : "±"}${percentage ? formatPercent(Math.abs(delta)) : formatNumber(Math.abs(delta))}`;
    container.classList.toggle("negative", percentage ? delta < 0 : delta > 0);
    container.classList.toggle("positive", percentage ? delta > 0 : delta < 0);
    note.textContent = t("vs. previous window");
  }

  function bucketLabel(timestamp) {
    const range = state.historyRange;
    const date = new Date(timestamp * 1000);
    const options = range === "1y"
      ? { month: "short" }
      : range === "1m"
        ? { day: "2-digit", month: "short" }
        : { hour: "2-digit", minute: "2-digit" };
    return new Intl.DateTimeFormat(state.preferences.language || "en-GB", {
      ...options,
      hour12: state.preferences.time_format === "12",
      timeZone: state.preferences.timezone || "UTC",
    }).format(date);
  }

  function observeChartWidth(container) {
    if (chartWidthObserver || typeof ResizeObserver !== "function") return;
    chartObservedWidth = container.clientWidth;
    // The chart is drawn at its real width so text keeps its shape; redraw when the card resizes.
    chartWidthObserver = new ResizeObserver(() => {
      const width = container.clientWidth;
      if (!lastChartAttempts || !width || Math.abs(width - chartObservedWidth) < 2) return;
      chartObservedWidth = width;
      renderDeliveryChart(lastChartAttempts);
    });
    chartWidthObserver.observe(container);
  }

  function renderDeliveryChart(attempts) {
    const container = byId("dashboard-delivery-chart");
    const summary = byId("dashboard-chart-summary");
    if (!container || !summary) return;
    lastChartAttempts = attempts;
    observeChartWidth(container);
    container.replaceChildren();
    summary.replaceChildren();

    const seconds = RANGE_SECONDS[state.historyRange] || RANGE_SECONDS["1h"];
    const bucketCount = state.metrics?.buckets?.length || CHART_SLOTS[state.historyRange] || 12;
    const now = Math.floor(Date.now() / 1000);
    const start = Number(state.metrics?.buckets?.[0]?.start ?? now - seconds);
    const bucketSeconds = seconds / bucketCount;
    const buckets = state.metrics?.buckets || Array.from({ length: bucketCount }, (_, index) => ({
      start: start + index * bucketSeconds,
      delivered: 0,
      failed: 0,
      retry: 0,
    }));
    for (const item of state.metrics?.buckets ? [] : attempts) {
      const index = Math.min(bucketCount - 1, Math.max(0, Math.floor((attemptTime(item) - start) / bucketSeconds)));
      buckets[index][classifyAttempt(item)] += 1;
    }

    const chartSignature = `${state.historyRange}|${JSON.stringify(buckets)}`;
    const chartModel = window.NowlertDeliveryChart;
    const shouldAnimate = chartModel.shouldAnimateRender(
      deliveryChartSignature,
      chartSignature,
      animateChartNextRender,
    );
    deliveryChartSignature = chartSignature;
    animateChartNextRender = false;

    // Drawn at the card's real width: a fixed viewBox stretched to fit distorted the text.
    const width = Math.max(240, Math.round(container.clientWidth || 980));
    const height = 330;
    const padding = { top: 40, right: 16, bottom: 38, left: 48 };
    const plotWidth = width - padding.left - padding.right;
    const plotHeight = height - padding.top - padding.bottom;
    const { columns, peak } = chartModel.buildColumns(buckets);
    const axis = chartModel.niceAxis(peak);
    const unit = chartModel.slotLabel(bucketSeconds);
    let deliveredTotal = 0, failedTotal = 0, retryTotal = 0;
    for (const column of columns) {
      deliveredTotal += column.delivered;
      failedTotal += column.failed;
      retryTotal += column.retry;
    }

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", t("{0}. Selected window: {1}. Delivered: {2}, failed: {3}, retry: {4}. Busiest slot: {5}.", t(deliveriesPerTitle(unit)), t(RANGE_LABELS[state.historyRange] || state.historyRange), formatNumber(deliveredTotal), formatNumber(failedTotal), formatNumber(retryTotal), formatNumber(peak)));
    svg.dataset.animation = shouldAnimate ? "play" : "static";

    const defs = document.createElementNS(SVG_NS, "defs");
    const revealClip = document.createElementNS(SVG_NS, "clipPath");
    revealClip.id = "ops-delivery-reveal-clip";
    const revealRect = document.createElementNS(SVG_NS, "rect");
    revealRect.setAttribute("x", padding.left); revealRect.setAttribute("y", padding.top);
    revealRect.setAttribute("width", shouldAnimate ? 0 : plotWidth); revealRect.setAttribute("height", plotHeight);
    revealRect.setAttribute("class", "ops-chart-reveal-mask");
    revealClip.append(revealRect);
    defs.append(revealClip);
    svg.append(defs);

    const plot = document.createElementNS(SVG_NS, "rect");
    plot.setAttribute("x", padding.left); plot.setAttribute("y", padding.top);
    plot.setAttribute("width", plotWidth); plot.setAttribute("height", plotHeight);
    plot.setAttribute("rx", "8"); plot.setAttribute("class", "ops-chart-plot");
    svg.append(plot);

    const yAt = (value) => padding.top + plotHeight - (value / axis.maximum) * plotHeight;
    for (let line = 0; line <= axis.intervals; line += 1) {
      const value = axis.maximum - line * axis.tickStep;
      const y = yAt(value);
      const grid = document.createElementNS(SVG_NS, "line");
      grid.setAttribute("x1", padding.left); grid.setAttribute("x2", width - padding.right);
      grid.setAttribute("y1", y); grid.setAttribute("y2", y); grid.setAttribute("class", "ops-chart-grid");
      svg.append(grid);
      const label = document.createElementNS(SVG_NS, "text");
      label.setAttribute("x", padding.left - 10); label.setAttribute("y", y + 4); label.setAttribute("text-anchor", "end"); label.setAttribute("class", "ops-chart-axis");
      label.textContent = formatNumber(value);
      svg.append(label);
    }

    const axisTitle = document.createElementNS(SVG_NS, "text");
    axisTitle.setAttribute("x", padding.left); axisTitle.setAttribute("y", 18);
    axisTitle.setAttribute("text-anchor", "start"); axisTitle.setAttribute("class", "ops-chart-axis-title");
    axisTitle.textContent = deliveriesPerTitle(unit);
    svg.append(axisTitle);
    let emptyNote = null;
    if (!peak) {
      emptyNote = document.createElementNS(SVG_NS, "text");
      emptyNote.setAttribute("x", padding.left + plotWidth / 2); emptyNote.setAttribute("y", padding.top + plotHeight / 2);
      emptyNote.setAttribute("text-anchor", "middle"); emptyNote.setAttribute("class", "ops-chart-axis ops-chart-empty-note");
      emptyNote.textContent = t("No deliveries in this period");
      svg.append(emptyNote);
    }

    const slotWidth = plotWidth / bucketCount;
    const barWidth = Math.max(3, Math.min(34, slotWidth * 0.68));
    const chartDrawing = document.createElementNS(SVG_NS, "g");
    chartDrawing.setAttribute("clip-path", "url(#ops-delivery-reveal-clip)");
    columns.forEach((column, index) => {
      if (!column.total) return;
      const slot = document.createElementNS(SVG_NS, "g");
      slot.setAttribute("class", "ops-chart-slot");
      const description = t("{0}–{1}: {2} delivered, {3} failed, {4} retry", bucketLabel(column.start), bucketLabel(column.start + bucketSeconds), formatNumber(column.delivered), formatNumber(column.failed), formatNumber(column.retry));
      slot.setAttribute("data-tooltip", description);
      const title = document.createElementNS(SVG_NS, "title");
      title.textContent = description;
      slot.append(title);
      const hit = document.createElementNS(SVG_NS, "rect");
      hit.setAttribute("x", padding.left + index * slotWidth); hit.setAttribute("y", padding.top);
      hit.setAttribute("width", slotWidth); hit.setAttribute("height", plotHeight);
      hit.setAttribute("class", "ops-chart-slot-hit");
      slot.append(hit);
      const x = padding.left + index * slotWidth + (slotWidth - barWidth) / 2;
      let stacked = 0;
      for (const kind of ["delivered", "retry", "failed"]) {
        const value = column[kind];
        if (!value) continue;
        const bar = document.createElementNS(SVG_NS, "rect");
        const top = yAt(stacked + value);
        bar.setAttribute("x", x); bar.setAttribute("y", top);
        bar.setAttribute("width", barWidth); bar.setAttribute("height", Math.max(1, yAt(stacked) - top));
        bar.setAttribute("class", `ops-chart-col ops-chart-col-${kind}`);
        slot.append(bar);
        stacked += value;
      }
      chartDrawing.append(slot);
    });
    svg.append(chartDrawing);

    // 10 minutes splits into even 2-minute ticks; other ranges into 6 (3 when narrow).
    const timeTicks = state.historyRange === "10m" ? 5 : width < 560 ? 3 : 6;
    for (let index = 0; index <= timeTicks; index += 1) {
      const x = padding.left + (plotWidth * index) / timeTicks;
      const label = document.createElementNS(SVG_NS, "text");
      label.setAttribute("x", x); label.setAttribute("y", height - 12);
      label.setAttribute("text-anchor", index === 0 ? "start" : index === timeTicks ? "end" : "middle");
      label.setAttribute("class", "ops-chart-axis ops-chart-time");
      label.textContent = bucketLabel(start + seconds * index / timeTicks);
      svg.append(label);
    }
    container.append(svg);
    if (emptyNote) fitEmptyNote(emptyNote, width, padding.top + plotHeight / 2);

    const reducedMotion = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (shouldAnimate && !reducedMotion && typeof revealRect.animate === "function") {
      revealRect.animate(
        [{ width: "0px" }, { width: `${plotWidth}px` }],
        { duration: DELIVERY_CHART_ANIMATION_MS, easing: "cubic-bezier(.16, 1, .3, 1)", fill: "forwards" },
      );
    } else {
      revealRect.setAttribute("width", plotWidth);
    }

    const stats = successStats(attempts);
    summary.append(
      summaryMetric("delivered", t("Delivered"), stats.delivered),
      summaryMetric("failed", t("Failed"), stats.failed),
      // The state of these attempts, as in Routing Flow (a noun, not the
      // "Retry" button verb some languages use).
      summaryMetric("retry", t("Retry scheduled"), stats.retry),
      summaryMetric("success", t("Success rate"), formatPercent(stats.successRate)),
      summaryMetric("attempts", t("Total attempts"), stats.total),
    );
  }

  // "info" and "informational" are one severity, named "Information" as in
  // Delivery history.
  function severityLabel(value) {
    const key = String(value || "info").trim().toLowerCase();
    return capitalize(["info", "informational"].includes(key) ? "information" : key);
  }

  function summaryMetric(kind, label, value) {
    const item = node("div", `ops-summary-metric ${kind}`);
    const labelRow = node("span", "ops-summary-label");
    if (["delivered", "failed", "retry"].includes(kind)) labelRow.append(node("i", `ops-summary-dot ${kind}`));
    labelRow.append(document.createTextNode(label));
    item.append(labelRow, node("strong", "", typeof value === "number" ? formatNumber(value) : value));
    return item;
  }

  function renderRecentActivity() {
    const container = byId("dashboard-deliveries");
    if (!container) return;
    container.replaceChildren();
    const items = latestAttempts().sort((a, b) => attemptTime(b) - attemptTime(a)).slice(0, 5);
    if (!items.length) {
      container.append(emptyState(t("No recent activity"), t("Delivered notifications will appear here.")));
      return;
    }
    for (const item of items) {
      const row = node("div", "ops-activity-row");
      const visual = sourceIcon(item.source);
      visual.classList.add("ops-activity-icon");
      const copy = node("div", "ops-activity-copy");
      const title = deliveryEventTitle(item, " · ", t("Notification"));
      const titleNode = node("strong", "", title);
      // The source, the destination and the date: Recent Activity lists the
      // latest events whatever range the cards above show, so each row says
      // when it happened.
      const destination = deliveryDestinationName(item);
      const when = item.completed_at || item.created_at;
      const meta = [destination ? `${sourceName(item.source)} → ${destination}` : sourceName(item.source), when ? formatTime(when) : ""].filter(Boolean).join(" · ");
      copy.append(titleNode, node("small", "ops-activity-meta", meta));
      const severity = node("span", `ops-severity severity-${String(item.severity || "info").toLowerCase()}`, severityLabel(item.severity));
      const attempt = node("span", "ops-attempt", t("Attempt {0}", formatNumber(item.attempt_number || 1)));
      const outcomeClass = classifyAttempt(item);
      const outcome = node("span", `ops-outcome ${outcomeClass}`, capitalize(String(item.outcome || outcomeClass).toLowerCase()));
      const time = node("small", "ops-activity-time", relativeTime(item.completed_at || item.created_at));
      row.append(visual, copy, severity, attempt, outcome, time);
      container.append(row);
    }
  }

  function renderRankings(attempts) {
    const sourceCounts = new Map();
    const destinationCounts = new Map();
    for (const item of attempts) {
      const source = String(item.source || "*");
      sourceCounts.set(source, (sourceCounts.get(source) || 0) + 1);
      const destination = item.destination_id || "";
      if (destination) destinationCounts.set(destination, (destinationCounts.get(destination) || 0) + 1);
    }
    const sources = state.metrics?.top_sources?.map(item => [item.source, item.count])
      || [...sourceCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const destinations = state.metrics?.top_destinations?.map(item => [item.destination_id, item.count])
      || [...destinationCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    renderSourceRanking(byId("dashboard-top-sources"), sources);
    renderDestinationRanking(byId("dashboard-top-destinations"), destinations);
  }

  function renderSourceRanking(container, entries) {
    if (!container) return;
    container.replaceChildren();
    if (!entries.length) { container.append(emptyState(t("No top integrations"), t("Activity will appear after events are delivered."))); return; }
    const total = state.metrics?.history?.total || entries.reduce((sum, [, count]) => sum + count, 0) || 1;
    entries.forEach(([source, count], index) => {
      const row = node("div", "ops-ranking-row");
      const rank = node("span", "ops-rank", index + 1);
      const visual = sourceIcon(source); visual.classList.add("ops-ranking-icon");
      const name = node("strong", "ops-ranking-name", sourceName(source));
      const track = node("span", "ops-ranking-track");
      const fill = node("i", "ops-ranking-fill"); fill.style.width = `${Math.max(4, (count / total) * 100)}%`; track.append(fill);
      const countNode = node("span", "ops-ranking-count", formatNumber(count));
      const percent = node("span", "ops-ranking-percent", formatPercent((count / total) * 100, 0));
      row.append(rank, visual, name, track, countNode, percent);
      container.append(row);
    });
  }

  function renderDestinationRanking(container, entries) {
    if (!container) return;
    container.replaceChildren();
    if (!entries.length) { container.append(emptyState(t("No top destinations"), t("Destination activity will appear after events are delivered."))); return; }
    const destinationMap = new Map((state.destinations || []).map(item => [item.id, item]));
    const total = state.metrics?.history?.total || entries.reduce((sum, [, count]) => sum + count, 0) || 1;
    entries.forEach(([id, count], index) => {
      const destination = destinationMap.get(id);
      const row = node("div", "ops-ranking-row");
      const rank = node("span", "ops-rank", index + 1);
      const visual = destination ? outputIcon(destination.output_type) : svgIcon("destinations", "ops-ranking-icon");
      visual.classList.add("ops-ranking-icon");
      const name = node("strong", "ops-ranking-name", destination?.name || t("Unresolved destination"));
      const track = node("span", "ops-ranking-track");
      const fill = node("i", "ops-ranking-fill"); fill.style.width = `${Math.max(4, (count / total) * 100)}%`; track.append(fill);
      const countNode = node("span", "ops-ranking-count", formatNumber(count));
      const percent = node("span", "ops-ranking-percent", formatPercent((count / total) * 100, 0));
      row.append(rank, visual, name, track, countNode, percent);
      container.append(row);
    });
  }

  function emptyState(title, copy) {
    const wrapper = node("div", "ops-empty");
    wrapper.append(node("strong", "", title), node("span", "", copy));
    return wrapper;
  }

  const RESTORE_CHECK_KEYS = new Set(["interrupted_restore", "restore_leftovers"]);

  function normalizedHealthStatus(value) {
    const status = String(value || "").toLowerCase();
    if (["healthy", "ok", "success", "passed", "pass"].includes(status)) return "healthy";
    if (["error", "failed", "failure", "critical"].includes(status)) return "error";
    return "warning";
  }

  function currentHealth(attempts) {
    // state.healthChecks holds checks loaded on this page load. Until they
    // arrive, the run saved in the browser is shown only as a placeholder,
    // marked with its time and without a status.
    const freshChecks = Array.isArray(state.healthChecks) && state.healthChecks.length ? state.healthChecks : null;
    const savedHealthSnapshot = freshChecks ? null : window.nowlertReadHealthSnapshot?.();
    const healthChecks = freshChecks || savedHealthSnapshot?.checks || [];
    const failures = successStats(attempts).failed;
    const workspaceIssues = (state.workspaceErrors || []).length;
    const auditIssues = auditIssueCount();
    const storageCheck = healthChecks.find(item => /storage|disk|database/i.test(`${item.key || ""} ${item.name || ""}`));
    const storageDetail = storageCheck ? healthDetailTexts(storageCheck) : [];
    const storagePlaceholder = Boolean(storageCheck && savedHealthSnapshot);
    if (storagePlaceholder) {
      const savedAt = formatTime(savedHealthSnapshot.completedAt);
      storageDetail.unshift(window.nowlertHealthFreshness?.() === "failed"
        ? t("The latest checks could not be loaded; showing the saved run of {0}.", savedAt)
        : t("Showing the saved run of {0} while the latest checks load.", savedAt));
    }
    // An interrupted restore and restore leftovers are shown first, to every
    // signed-in user, as the server reports them: name, status and every
    // detail part. Only the current checks, never a saved run.
    const restoreRows = (freshChecks || [])
      .filter(check => RESTORE_CHECK_KEYS.has(String(check?.key || "")))
      .map(check => ({
        icon: "retry",
        name: healthCheckName(check),
        detail: healthDetailTexts(check),
        status: normalizedHealthStatus(check.status),
        check,
      }));
    return [
      ...restoreRows,
      { icon: "api", name: t("API"), detail: workspaceIssues ? countText("{0} workspace request issue|{0} workspace request issues", workspaceIssues) : t("API service is running normally"), status: workspaceIssues ? "warning" : "healthy" },
      { icon: "delivery", name: t("Deliveries"), detail: failures ? countText("{0} terminal failure in range|{0} terminal failures in range", failures) : t("Alert delivery pipeline is operational"), status: failures ? "warning" : "healthy" },
      // null: the summary is loading, so the status is unknown.
      auditIssues === null
        ? { icon: "audit", name: t("Audit"), detail: t("Loading…"), status: "unknown" }
        : { icon: "audit", name: t("Audit"), detail: auditIssues ? countText("{0} recorded issue in the last 7 days|{0} recorded issues in the last 7 days", auditIssues) : t("No recorded audit issues in the last 7 days"), status: auditIssues ? "warning" : "healthy" },
      { icon: "storage", name: t("Storage"), detail: (storageDetail.length && storageDetail) || (storageCheck ? t("Storage check completed") : t("Waiting for the latest health check")), status: storageCheck && !storagePlaceholder ? normalizedHealthStatus(storageCheck.status) : "unknown", placeholder: storagePlaceholder },
    ];
  }

  // Failed and warning audit events in the last seven days, as the Audit
  // log's summary cards count them; the latest page when the summary is not
  // available.
  function auditIssueCount() {
    const current = auditSummaryUser === state.user?.id ? auditSummary?.current : null;
    if (current && Number.isFinite(Number(current.failed)) && Number.isFinite(Number(current.warning))) {
      return Number(current.failed) + Number(current.warning);
    }
    // The summary is loading (after a change it was dropped): unknown for a
    // moment, never an estimate that could look like the old total.
    if (auditSummaryRequest) return null;
    return (state.audit || []).filter(item => {
      const outcome = String(item.outcome || item.status || "").toLowerCase();
      return ["error", "failed", "failure", "warning"].includes(outcome);
    }).length;
  }

  function renderHealth(attempts) {
    const container = byId("dashboard-system-health");
    if (!container) return;
    // Details opens the Audit log's health checks, which only an
    // administrator can open; every row shows its whole detail here.
    const details = byId("ops-health-details");
    if (details) details.hidden = !isAdmin();
    container.replaceChildren();
    for (const item of currentHealth(attempts)) {
      const row = node("div", item.placeholder ? "ops-health-row is-saved-run" : "ops-health-row");
      const visual = node("span", "ops-health-icon"); visual.append(svgIcon(item.icon));
      const copy = node("div", "ops-health-copy"); const detail = node("small"); detail.append(...uiDetailParts(item.detail)); copy.append(node("strong", "", item.name), detail);
      if (item.check) {
        row.classList.add("is-restore-check");
        row.dataset.healthKey = String(item.check.key || "");
        // Acknowledge, for an administrator and the uncertain outcome only.
        const settle = healthCheckActionButton(item.check);
        if (settle) {
          settle.classList.add("ops-health-action");
          copy.append(settle);
        }
      }
      const status = node("span", `ops-health-status ${item.status}`, item.status === "healthy" ? t("Healthy") : item.status === "error" ? t("Error") : item.status === "unknown" ? t("Checking") : t("Warning"));
      status.prepend(node("i", "ops-health-dot"));
      row.append(visual, copy, status);
      container.append(row);
    }
  }

  function activeTokenCount() {
    return (state.tokens || []).filter(item => item.enabled !== false && !item.revoked_at && String(item.status || "").toLowerCase() !== "revoked").length;
  }

  function activeFilterCount() {
    const policies = Array.isArray(filterSnapshot?.filters) ? filterSnapshot.filters : [];
    return policies.reduce((sum, policy) => {
      if (Number.isFinite(Number(policy.active_count))) return sum + Number(policy.active_count);
      const integrations = Array.isArray(policy.integrations) ? policy.integrations : [];
      return sum + integrations.filter(item => item.filter_enabled).length;
    }, 0);
  }

  function renderConfiguration(attempts) {
    const counts = {
      "ops-config-tokens": activeTokenCount(),
      "ops-config-filters": activeFilterCount(),
      "ops-config-shared": (state.destinations || []).filter(item => item.shared).length,
      // The same count as the Audit row of System Health and the Audit log.
      "ops-config-audit": auditIssueCount(),
    };
    for (const [id, count] of Object.entries(counts)) {
      byId(id).textContent = count === null ? "—" : formatNumber(count);
      byId(id).dataset.count = count === null ? "" : String(count);
    }
  }

  // The first render comes from the workspace load, before any dashboard
  // refresh: fetch the audit summary once and draw again with it.
  function ensureAuditSummary() {
    // Only for the Dashboard itself, through the summary the Audit log
    // shares (loadAuditSummary in app.js).
    if (state.currentView !== DASHBOARD_VIEW) return;
    if ((auditSummary && auditSummaryUser === state.user?.id) || auditSummaryRequest || !state.user) return;
    const requestedUser = state.user.id;
    auditSummaryRequest = loadAuditSummary()
      .then((summary) => {
        if (requestedUser !== state.user?.id) return;
        auditSummary = summary || null;
        auditSummaryUser = requestedUser;
        if (auditSummary && state.currentView === DASHBOARD_VIEW) renderOperationsDashboard();
      })
      .catch(() => {})
      .finally(() => { auditSummaryRequest = null; });
  }

  function renderOperationsDashboard() {
    installDashboard();
    ensureAuditSummary();
    syncDashboardChrome();
    syncRangeControls();
    const attempts = attemptsForRange();
    renderKpis(attempts);
    renderDeliveryChart(attempts);
    renderRecentActivity();
    renderRankings(attempts);
    renderHealth(attempts);
    renderConfiguration(attempts);
    updateLiveAge();
  }

  function ensureDashboardHealthSnapshot() {
    const ensureHealthSnapshot = window.nowlertEnsureHealthSnapshot;
    if (typeof ensureHealthSnapshot !== "function") return;
    void ensureHealthSnapshot().then(() => {
      if (state.currentView === DASHBOARD_VIEW) renderOperationsDashboard();
    });
  }

  async function refreshDashboardData(force = false) {
    if (!state.user || (!force && state.currentView !== DASHBOARD_VIEW)) return;
    if (refreshBusy) {
      if (force) refreshPending = true;
      return;
    }

    refreshBusy = true;
    const requestedRange = state.historyRange;
    const requestedUser = state.user?.id;
    const generation = state.sessionGeneration;
    try {
      const jobs = await Promise.allSettled([
        request(`/metrics/${requestedRange}`, { dashboardFeed: true }),
        request("/deliveries", { dashboardFeed: true }),
        request("/filters", { dashboardFeed: true }),
        request("/audit-events/page/1/size/25", { dashboardFeed: true }),
        loadAuditSummary().then((summary) => ({ summary })),
      ]);

      if (generation !== state.sessionGeneration || requestedUser !== state.user?.id) return;
      // A range change can happen while this batch is in flight. Never paint
      // the old batch over the newly selected window.
      if (requestedRange !== state.historyRange) {
        refreshPending = true;
        return;
      }

      if (jobs[0].status === "fulfilled") state.metrics = jobs[0].value.metrics;
      if (jobs[1].status === "fulfilled") dashboardDeliveries = jobs[1].value.deliveries || [];
      if (jobs[2].status === "fulfilled") filterSnapshot = jobs[2].value;
      if (jobs[3].status === "fulfilled") state.audit = jobs[3].value.audit_events || [];
      if (jobs[4]?.status === "fulfilled") {
        auditSummary = jobs[4].value?.summary || null;
        auditSummaryUser = requestedUser;
      }
      lastUpdatedAt = Date.now();
      if (jobs[0].status === "fulfilled" && jobs[1].status === "fulfilled") {
        saveDashboardSnapshot(requestedRange);
      }
      renderOperationsDashboard();
    } finally {
      refreshBusy = false;
      if (refreshPending && state.user && state.currentView === DASHBOARD_VIEW) {
        refreshPending = false;
        window.queueMicrotask(() => refreshDashboardData(true));
      }
    }
  }

  function updateLiveAge() {
    const item = byId("ops-live-age");
    if (!item) return;
    if (!lastUpdatedAt) { item.textContent = t("Waiting for data"); return; }
    const seconds = Math.max(0, Math.floor((Date.now() - lastUpdatedAt) / 1000));
    item.textContent = seconds < 5 ? t("Updated just now") : t("Updated {0}s ago", formatNumber(seconds));
  }

  const previousRenderDashboard = renderDashboard;
  renderDashboard = function operationsDashboardRender() {
    // Do not call the legacy renderer: this intentionally retires the old Dashboard Routing Flow.
    animateChartNextRender = true;
    renderOperationsDashboard();
  };

  const previousNavigate = navigate;
  navigate = function operationsDashboardNavigate(view, historyMode = "push") {
    const enteringDashboard = view === DASHBOARD_VIEW && state.currentView !== DASHBOARD_VIEW;
    const result = previousNavigate(view, historyMode);
    if (enteringDashboard) animateChartNextRender = true;
    syncDashboardChrome();
    if (view === DASHBOARD_VIEW && Number(state.workspaceLoadedAt || 0) > 0) {
      refreshDashboardData(false);
      ensureDashboardHealthSnapshot();
    }
    return result;
  };

  // Run checks and Acknowledge load the checks again: the rows follow.
  document.addEventListener("nowlert:health-checks-updated", () => {
    if (state.user && state.currentView === DASHBOARD_VIEW) renderHealth(attemptsForRange());
  });

  const previousShowApp = showApp;
  showApp = function operationsDashboardShowApp(session) {
    animateChartNextRender = true;
    restoreDashboardSnapshot(session, state.historyRange);
    renderOperationsDashboard();
    return previousShowApp(session);
  };

  document.addEventListener("nowlert:workspace-loaded", (event) => {
    if (!state.user) return;
    dashboardDeliveries = Array.isArray(state.deliveries) ? state.deliveries : [];
    filterSnapshot = state.filteringOverview && typeof state.filteringOverview === "object"
      ? state.filteringOverview
      : null;
    lastUpdatedAt = Number(event.detail?.loadedAt || state.workspaceLoadedAt || Date.now());
    if (state.metrics && typeof state.metrics === "object") {
      saveDashboardSnapshot(state.historyRange);
    }
    if (state.currentView === DASHBOARD_VIEW) {
      renderOperationsDashboard();
      ensureDashboardHealthSnapshot();
    }
  });

  const previousExpireSession = expireSession;
  expireSession = function operationsDashboardExpireSession(options = {}) {
    if (options.preserveCache !== true) clearDashboardSnapshots(state.user);
    filterSnapshot = null;
    dashboardDeliveries = [];
    refreshPending = false;
    lastUpdatedAt = 0;
    deliveryChartSignature = "";
    animateChartNextRender = true;
    return previousExpireSession(options);
  };

  installDashboard();
  // The base renderer is retained only as a diagnostic reference for future removals.
  void previousRenderDashboard;
  refreshTimer = window.setInterval(() => refreshDashboardData(false), REFRESH_MS);
  clockTimer = window.setInterval(updateLiveAge, 1_000);
  window.addEventListener("beforeunload", () => {
    window.clearInterval(refreshTimer);
    window.clearInterval(clockTimer);
  });
})();
