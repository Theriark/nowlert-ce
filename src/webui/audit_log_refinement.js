"use strict";

/* Audit Log fidelity, real metrics, persistent health summary, and semantic detail tabs. */
(() => {
  const REQUEST_KEYS = new Set([
    "request_method",
    "request_path",
    "request_client",
    "request_user_agent",
    "method",
    "path",
    "endpoint",
    "client",
    "client_ip",
    "remote_ip",
    "ip",
    "user_agent",
    "url",
  ]);
  const RESPONSE_KEYS = new Set([
    "response_status",
    "status_code",
    "error_code",
    "retryable",
    "safe_error",
    "result",
    "status",
  ]);
  const SUMMARY_KEYS = new Set([
    "safe_error",
    "message",
    "description",
    "detail",
    "note",
  ]);
  const SUCCESS_OUTCOMES = new Set([
    "success",
    "ok",
    "healthy",
    "delivered",
    "accepted",
    "completed",
  ]);
  const WARNING_OUTCOMES = new Set([
    "warning",
    "warn",
    "pending",
    "retrying",
  ]);
  const FAILED_OUTCOMES = new Set([
    "failed",
    "failure",
    "error",
    "denied",
    "invalid",
  ]);
  const ANALYTICS_TTL_MS = 60_000;
  const AUDIT_ANALYTICS_STORAGE_VERSION = "v2";
  const HEALTH_STORAGE_VERSION = "v1";

  const previousRenderAudit = renderAudit;
  const previousLoadAuditPage =
    typeof qaLoadAuditPage === "function" ? qaLoadAuditPage : null;
  const previousNavigate = navigate;
  const previousResourceAction =
    typeof resourceAction === "function" ? resourceAction : null;

  let auditAnalytics = null;
  let analyticsPromise = null;
  let healthPromise = null;
  let initialHealthAttempted = false;
  // "fresh": the checks were loaded from the server on this page load;
  // "stored": only the run saved in browser storage is shown, while the
  // current checks load; "failed": loading them failed.
  let healthFreshness = "stored";
  // Another account: its audit totals and health run are loaded afresh.
  document.addEventListener("nowlert:account-reset", () => {
    auditAnalytics = null;
    analyticsPromise = null;
    healthPromise = null;
    initialHealthAttempted = false;
    healthFreshness = "stored";
  });

  function make(tag, className = "", text = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== "") node.textContent = String(text);
    return node;
  }

  function auditKey(item, index = 0) {
    return String(
      item?.id
      || item?.audit_id
      || `${item?.created_at || 0}:${item?.action || "unknown"}:${item?.resource_id || "none"}:${item?.actor_user_id || index}`,
    );
  }

  function selectedAuditItem() {
    const selected = document.querySelector(
      "#view-audit .audit-log-row.selected[data-audit-log-key]",
    );
    const key = selected?.dataset.auditLogKey || "";
    const items = Array.isArray(state?.audit) ? state.audit : [];
    if (!key) return items[0] || null;
    return items.find((item, index) => auditKey(item, index) === key) || null;
  }

  function detailEntries(item) {
    if (!item?.details || typeof item.details !== "object" || Array.isArray(item.details)) {
      return [];
    }
    // The kept actor is the event's user (Overview), not one of its details.
    return Object.entries(item.details).filter(([key, value]) => (
      value !== undefined && value !== null && value !== "" && !AUDIT_ACTOR_DETAIL_KEYS.has(key)
    ));
  }

  function normalizedDetailKey(key) {
    return String(key || "").toLowerCase();
  }

  function isRequestKey(key) {
    const normalized = normalizedDetailKey(key);
    return REQUEST_KEYS.has(normalized) || normalized.startsWith("request_");
  }

  function isResponseKey(key) {
    const normalized = normalizedDetailKey(key);
    return RESPONSE_KEYS.has(normalized)
      || normalized.startsWith("response_")
      || normalized.startsWith("error_");
  }

  function requestEntries(item) {
    return detailEntries(item).filter(([key]) => isRequestKey(key));
  }

  function responseEntries(item) {
    return detailEntries(item).filter(([key]) => isResponseKey(key));
  }

  function generalEntries(item) {
    return detailEntries(item).filter(([key]) => (
      !isRequestKey(key)
      && !isResponseKey(key)
      && !SUMMARY_KEYS.has(normalizedDetailKey(key))
      && !["duration", "duration_ms"].includes(normalizedDetailKey(key))
    ));
  }

  // The catalogued label of a detail key.
  function displayKey(key) {
    return auditDetailLabel(String(key || ""));
  }

  function displayValue(value) {
    if (value === null || value === undefined || value === "") return "—";
    if (typeof value === "boolean") return value ? t("Yes") : t("No");
    if (typeof value === "object") {
      try {
        return JSON.stringify(value);
      } catch (_error) {
        return String(value);
      }
    }
    return String(value);
  }

  function actorLabel(item) {
    if (typeof auditActorLabel === "function") return auditActorLabel(item);
    return item?.actor_username || item?.actor_user_id || t("System");
  }

  // A readable label, never the raw action code.
  function actionLabel(item) {
    return auditActionLabel(item?.action);
  }

  function outcomeTone(item) {
    const outcome = normalizedDetailKey(item?.outcome);
    // A housekeeping run that goes on in the next run; any
    // other "partial" (a restore stopped partway) is a warning (r8 L3).
    if (outcome === "partial") return item?.action === "housekeeping.run" ? "partial" : "warning";
    if (FAILED_OUTCOMES.has(outcome)) return "danger";
    if (WARNING_OUTCOMES.has(outcome)) return "warning";
    if (SUCCESS_OUTCOMES.has(outcome)) return "success";
    return "information";
  }

  async function copyValue(value, label) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(String(value || ""));
      } else {
        const helper = document.createElement("textarea");
        helper.value = String(value || "");
        helper.style.position = "fixed";
        helper.style.opacity = "0";
        document.body.append(helper);
        helper.select();
        document.execCommand("copy");
        helper.remove();
      }
      toast(t("{0} copied.", label), "success");
    } catch (_error) {
      toast(t("{0} could not be copied.", label), "error");
    }
  }

  function detailRow(label, value, options = {}) {
    const row = make("div", "audit-refine-row");
    const labelNode = make("span", "audit-refine-label", label);
    const valueNode = make("span", "audit-refine-value");
    const primary = make(
      "strong",
      options.tone ? `audit-refine-tone ${options.tone}` : "",
      displayValue(value),
    );
    valueNode.append(primary);
    if (options.secondary) valueNode.append(make("small", "", options.secondary));
    // The entries behind a counted detail (route or destination IDs, import
    // warnings), opened on request.
    if (options.list?.length) {
      const list = make("details", "audit-refine-list-items");
      const items = make("ul");
      options.list.forEach((text) => items.append(make("li", "", text)));
      list.append(make("summary", "", t("Show list")), items);
      valueNode.append(list);
    }
    row.append(labelNode, valueNode);
    if (options.copyValue) {
      const copy = make("button", "audit-refine-copy", "⧉");
      copy.type = "button";
      copy.setAttribute("aria-label", t("Copy {0}", label));
      copy.addEventListener("click", () => copyValue(options.copyValue, label));
      row.append(copy);
    }
    return row;
  }

  function emptyState(title, text) {
    const empty = make("div", "audit-refine-empty");
    empty.append(make("strong", "", title), make("span", "", text));
    return empty;
  }

  function listCard(rows, emptyTitle, emptyText) {
    if (!rows.length) return emptyState(emptyTitle, emptyText);
    const card = make("section", "audit-refine-list");
    rows.forEach((row) => card.append(row));
    return card;
  }

  function detailRows(entries, item = null) {
    return entries.map(([key, value]) => detailRow(displayKey(key), auditDetailShown(key, value), {
      list: auditDetailItems(key, value, item),
    }));
  }

  function summaryDetail(item) {
    const details = item?.details && typeof item.details === "object" ? item.details : {};
    const isFailure = outcomeTone(item) === "danger";
    const order = isFailure
      ? ["safe_error", "message", "description", "detail", "note"]
      : ["message", "description", "detail", "note"];
    for (const key of order) {
      if (details[key] !== undefined && details[key] !== null && details[key] !== "") {
        return [key, details[key]];
      }
    }
    return null;
  }

  function overviewBody(item) {
    // The account's internal ID, shortened as in the list.
    const shown = String(item.actor_user_id || "").length > 12 ? `${String(item.actor_user_id).slice(0, 12)}…` : String(item.actor_user_id || "");
    const details = item?.details && typeof item.details === "object" ? item.details : {};
    const duration = details.duration_ms ?? details.duration ?? item?.duration_ms ?? "";
    const summary = summaryDetail(item);
    const rows = [
      detailRow(t("Timestamp"), formatTime(item.created_at)),
      detailRow(t("Action"), actionLabel(item)),
      detailRow(t("User"), actorLabel(item), {
        secondary: item.actor_user_id ? t("ID: {0}", shown) : "",
      }),
      detailRow(t("Resource type"), auditResourceTitle(item)),
      // An action on the platform as a whole has no resource ID.
      detailRow(t("Resource ID"), item.resource_id || "—", {
        copyValue: item.resource_id || "",
      }),
      detailRow(t("Outcome"), capitalize(item.outcome || "unknown"), {
        tone: outcomeTone(item),
      }),
    ];
    if (duration !== "") {
      const suffix = /^\d+(\.\d+)?$/.test(String(duration)) ? " ms" : "";
      rows.push(detailRow(t("Duration"), `${displayValue(duration)}${suffix}`));
    }
    if (summary) {
      // A server message: translated, or a general message where there is none.
      const text = auditDetailShown(summary[0], summary[1]);
      rows.push(detailRow(outcomeTone(item) === "danger" ? t("Failure") : t("Summary"), text));
    }
    return listCard(rows, t("No event details"), t("No audit details were recorded."));
  }

  function detailsBody(item) {
    return listCard(
      detailRows(generalEntries(item), item),
      t("No event-specific metadata"),
      t("This event has no additional safe metadata outside its request, response, and correlation context."),
    );
  }

  function requestBody(item) {
    return listCard(
      detailRows(requestEntries(item), item),
      t("No request metadata"),
      t("No safe request context was recorded for this event. Historical events are not backfilled."),
    );
  }

  function responseBody(item) {
    return listCard(
      detailRows(responseEntries(item), item),
      t("No response metadata"),
      t("No safe response context was recorded for this event."),
    );
  }

  function relatedBody(item) {
    const rows = [
      detailRow(t("Event ID"), item?.id ?? item?.audit_id ?? "—"),
      // A deleted user's event kept its actor's ID: shown with "Deleted user
      // (name)" under it, as the Overview names them.
      detailRow(t("Actor ID"), item.actor_user_id || item.details?.actor_user_id || "—", {
        secondary: !item.actor_user_id && item.details?.actor_user_id ? auditActorLabel(item) : "",
      }),
      detailRow(t("Resource type"), auditResourceTitle(item)),
      detailRow(t("Resource ID"), item.resource_id || "—", {
        copyValue: item.resource_id || "",
      }),
    ];
    return listCard(rows, t("No related context"), t("No related identifiers were recorded."));
  }

  function activeTab() {
    // The tab's key (data-tab, page_headers.js), not its translated label.
    return document.querySelector("#view-audit .audit-log-detail-tabs button.active")?.dataset.tab || "overview";
  }

  // The body of one detail tab; the only renderer of the tabs (page_headers.js
  // calls it too).
  function detailBody(item, tab) {
    if (tab === "details") return detailsBody(item);
    if (tab === "request") return requestBody(item);
    if (tab === "response") return responseBody(item);
    if (tab === "related") return relatedBody(item);
    return overviewBody(item);
  }
  window.nowlertAuditDetailBody = detailBody;

  function refineDetailBody() {
    const body = document.getElementById("audit-log-detail-body");
    const item = selectedAuditItem();
    if (!body || !item) return;
    body.replaceChildren(detailBody(item, activeTab()));
  }

  function refineRows() {
    document.querySelectorAll("#view-audit .audit-log-row-more").forEach((node) => node.remove());
    const columns = document.querySelector("#view-audit .audit-log-columns");
    const last = columns?.lastElementChild;
    if (last && !String(last.textContent || "").trim()) last.remove();
  }

  function refineRunChecks() {
    const button = document.querySelector('[data-action="run-health-checks"]');
    if (!button || button.dataset.auditRunChecks === "ready") return;
    button.dataset.auditRunChecks = "ready";
    button.className = "button primary audit-run-checks";
    button.replaceChildren();

    const icon = make("span", "audit-run-checks-icon", "▶");
    icon.setAttribute("aria-hidden", "true");
    const copy = make("span", "audit-run-checks-copy");
    copy.append(
      make("strong", "", t("Run checks")),
      make("small", "", t("Execute all health checks")),
    );
    button.append(icon, copy);
  }

  function summaryCards() {
    return {
      success: document.getElementById("audit-log-success-count")?.closest(".audit-log-summary-card"),
      warning: document.getElementById("audit-log-warning-count")?.closest(".audit-log-summary-card"),
      failed: document.getElementById("audit-log-failed-count")?.closest(".audit-log-summary-card"),
      total: document.getElementById("audit-log-total-count")?.closest(".audit-log-summary-card"),
    };
  }

  function ensureSummaryMetricChrome() {
    const cards = summaryCards();
    for (const [key, card] of Object.entries(cards)) {
      if (!card) continue;
      const copy = card.querySelector(".audit-log-summary-copy");
      const note = copy?.querySelector("small");
      if (note) note.textContent = key === "total" ? t("All pages") : t("Last 7 days");
      if (key === "total") continue;
      if (!auditAnalytics) {
        const value = copy?.querySelector("strong");
        if (value) value.textContent = "—";
      }
      if (!card.querySelector(".audit-refine-trend")) {
        const trend = make("span", "audit-refine-trend is-neutral");
        trend.append(make("strong", "", "—"), make("small", "", t("vs. previous 7 days")));
        card.append(trend);
      }
    }
    if (!auditAnalytics) {
      const knownTotal = typeof qaAuditPagination !== "undefined"
        ? Number(qaAuditPagination.total || 0)
        : 0;
      const total = document.getElementById("audit-log-total-count");
      if (total && knownTotal) total.textContent = formatNumber(knownTotal);
    }
  }

  function trendQuality(key, tone) {
    if (tone !== "up" && tone !== "down") return "neutral";
    return (key === "success") === (tone === "up") ? "good" : "bad";
  }

  function trendData(current, previous) {
    if (previous === 0 && current === 0) return { text: `→ ${formatPercent(0, 0)}`, tone: "neutral" };
    if (previous === 0) return { text: t("↑ New"), tone: "up" };
    const percent = Math.round(((current - previous) / previous) * 100);
    if (percent > 0) return { text: `↑ ${formatPercent(percent, 0)}`, tone: "up" };
    if (percent < 0) return { text: `↓ ${formatPercent(Math.abs(percent), 0)}`, tone: "down" };
    return { text: `→ ${formatPercent(0, 0)}`, tone: "neutral" };
  }

  function auditAnalyticsStorageKey() {
    const identity = state?.user?.id || state?.user?.username || "";
    return identity
      ? `nowlert:audit-analytics:${AUDIT_ANALYTICS_STORAGE_VERSION}:${encodeURIComponent(String(identity))}`
      : "";
  }

  function normalizedAuditAnalytics(value) {
    if (!value || typeof value !== "object") return null;
    const current = value.current;
    const previous = value.previous;
    if (!current || !previous) return null;
    const number = (candidate) => {
      const parsed = Number(candidate);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    };
    const loadedAt = Number(value.loadedAt || 0);
    if (!Number.isFinite(loadedAt) || loadedAt <= 0) return null;
    return {
      loadedAt,
      // The newest event ID the summary counted; null
      // when unknown (a copy saved before it was recorded).
      newestId: value.newestId == null ? null : number(value.newestId),
      total: number(value.total),
      current: {
        success: number(current.success),
        warning: number(current.warning),
        failed: number(current.failed),
        other: number(current.other),
      },
      previous: {
        success: number(previous.success),
        warning: number(previous.warning),
        failed: number(previous.failed),
        other: number(previous.other),
      },
    };
  }

  function readAuditAnalytics() {
    const key = auditAnalyticsStorageKey();
    if (!key) return null;
    try {
      return normalizedAuditAnalytics(
        JSON.parse(window.sessionStorage.getItem(key) || "null"),
      );
    } catch (_error) {
      return null;
    }
  }

  function persistAuditAnalytics(value) {
    const key = auditAnalyticsStorageKey();
    const normalized = normalizedAuditAnalytics(value);
    if (!key || !normalized) return;
    try {
      window.sessionStorage.setItem(key, JSON.stringify(normalized));
    } catch (_error) {
      // Analytics first-paint cache is optional.
    }
  }

  // The cached summary and its sessionStorage copy go when a change is saved
  // (any successful request other than a read) or when the list shows an
  // event newer than the summary counted.
  function forgetAuditAnalytics() {
    auditAnalytics = null;
    const key = auditAnalyticsStorageKey();
    if (!key) return;
    try {
      window.sessionStorage.removeItem(key);
    } catch (_error) {
      // Analytics first-paint cache is optional.
    }
  }
  window.addEventListener("nowlert:changed", forgetAuditAnalytics);

  function newestListedAuditId() {
    const ids = (Array.isArray(state?.audit) ? state.audit : []).map((item) => Number(item?.id || 0));
    return ids.length ? Math.max(...ids) : 0;
  }

  function restoreAuditAnalytics() {
    if (auditAnalytics) return auditAnalytics;
    const cached = readAuditAnalytics();
    if (!cached) return null;
    auditAnalytics = cached;
    return auditAnalytics;
  }

  function applyAuditAnalytics() {
    ensureSummaryMetricChrome();
    if (!auditAnalytics) return;
    const values = {
      success: auditAnalytics.current.success,
      warning: auditAnalytics.current.warning,
      failed: auditAnalytics.current.failed,
      total: auditAnalytics.total,
    };
    for (const [key, value] of Object.entries(values)) {
      const id = key === "failed" ? "audit-log-failed-count" : `audit-log-${key}-count`;
      const node = document.getElementById(id);
      if (node) node.textContent = formatNumber(value || 0);
    }
    // The seven-day total of every outcome, as the server counts it for the
    // list's window (the three tiles leave out the other outcomes).
    const note = summaryCards().total?.querySelector(".audit-log-summary-copy small");
    const events = Number(auditAnalytics.window?.events);
    if (note) {
      note.textContent = Number.isFinite(events) && auditAnalytics.window?.events != null
        ? countText("All pages · {0} event in the last 7 days|All pages · {0} events in the last 7 days", events)
        : t("All pages");
    }
    for (const key of ["success", "warning", "failed"]) {
      const card = summaryCards()[key];
      const trend = card?.querySelector(".audit-refine-trend");
      if (!trend) continue;
      const data = trendData(auditAnalytics.current[key], auditAnalytics.previous[key]);
      trend.className = `audit-refine-trend is-${key} direction-${data.tone} trend-${trendQuality(key, data.tone)}`;
      const value = trend.querySelector("strong");
      if (value) value.textContent = data.text;
    }
  }

  async function fetchAuditAnalytics(force = false) {
    if (analyticsPromise) {
      const inflight = analyticsPromise;
      await inflight;
      if (!force) return auditAnalytics;
    }
    // The summary is the all-time and seven-day totals; the page's total is
    // its own range (seven days by default), so the two never match and
    // were refetched on every render (3 summaries on open). The
    // summary is kept for ANALYTICS_TTL_MS, or refreshed with force after
    // Run checks; a request in flight is shared (above).
    const now = Date.now();
    const until = listWindowUntil();
    if (
      !force
      && auditAnalytics
      && (until == null || Number(auditAnalytics.window?.until) === until)
      && now - auditAnalytics.loadedAt < ANALYTICS_TTL_MS
      && (auditAnalytics.newestId == null || newestListedAuditId() <= auditAnalytics.newestId)
    ) {
      applyAuditAnalytics();
      return auditAnalytics;
    }

    analyticsPromise = (async () => {
      // Shared with the Dashboard (loadAuditSummary in app.js).
      const summary = await loadAuditSummary({ force, newestListedId: newestListedAuditId(), until });
      const metrics = [summary?.total, ...["current", "previous"].flatMap(period =>
        ["success", "warning", "failed", "other"].map(key => summary?.[period]?.[key]))];
      if (!metrics.every(value => typeof value === "number" && Number.isFinite(value) && value >= 0)) {
        throw new Error("Audit summary is unavailable");
      }
      auditAnalytics = {
        loadedAt: Date.now(),
        newestId: summary.newest_id == null ? null : Number(summary.newest_id),
        total: summary.total,
        current: summary.current,
        previous: summary.previous,
        window: summary.window || null,
      };
      persistAuditAnalytics(auditAnalytics);
      applyAuditAnalytics();
      return auditAnalytics;
    })().catch((_error) => {
      // Without a summary, the total shown is the page's own.
      const knownTotal = typeof qaAuditPagination !== "undefined"
        ? Number(qaAuditPagination.total || 0)
        : 0;
      const totalNode = document.getElementById("audit-log-total-count");
      if (totalNode && knownTotal) totalNode.textContent = formatNumber(knownTotal);
      return null;
    }).finally(() => {
      analyticsPromise = null;
    });
    return analyticsPromise;
  }

  // The until of the list's seven-day window, when the server sent one and
  // the list shows the last seven days; otherwise null (no until is sent).
  function listWindowUntil() {
    const listWindow = typeof state === "object" && state ? state.auditWindow : null;
    const until = Number(listWindow?.until);
    return listWindow && listWindow.range === "7d" && Number.isFinite(until) && until > 0 ? until : null;
  }

  function healthStorageKey() {
    const identity = state?.user?.id || state?.user?.username || "anonymous";
    return `nowlert:audit-health:${HEALTH_STORAGE_VERSION}:${encodeURIComponent(String(identity))}`;
  }

  function healthCounts(checks) {
    const counts = { healthy: 0, warning: 0, error: 0 };
    for (const check of checks || []) {
      const status = normalizedDetailKey(check?.status);
      if (status === "healthy") counts.healthy += 1;
      else if (status === "warning") counts.warning += 1;
      else counts.error += 1;
    }
    return counts;
  }

  function makeHealthSnapshot(checks, durationMs, completedAt = Date.now()) {
    const safeChecks = (Array.isArray(checks) ? checks : []).map((check) => ({
      key: String(check?.key || "unknown"),
      name: String(check?.name || friendlyName(check?.key || t("Health check"))),
      status: ["healthy", "warning", "error"].includes(normalizedDetailKey(check?.status))
        ? normalizedDetailKey(check.status)
        : "error",
      detail: String(check?.detail || t("No detail reported")),
      // What an administrator can do from the card; only a known
      // action is kept.
      ...(check?.action === "acknowledge_uncertain_restore" ? { action: check.action } : {}),
      // The parts of the detail as the server sent them (a message and the
      // names in it), so a name holding "; " stays whole.
      ...(Array.isArray(check?.detail_parts) ? {
        detail_parts: check.detail_parts
          .filter((part) => part && typeof part.message === "string")
          .map((part) => ({
            message: part.message,
            values: (Array.isArray(part.values) ? part.values : []).map((value) => String(value ?? "")),
          })),
      } : {}),
    }));
    return {
      completedAt: Number(completedAt || Date.now()),
      durationMs: Math.max(0, Number(durationMs || 0)),
      checks: safeChecks,
      counts: healthCounts(safeChecks),
    };
  }

  function readHealthSnapshot() {
    try {
      const raw = window.sessionStorage.getItem(healthStorageKey());
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.checks) || !parsed.checks.length) return null;
      // A saved run is only a placeholder until the current checks answer:
      // it never offers an action (Acknowledge), which may be stale.
      const checks = parsed.checks.map((check) => {
        if (!check || typeof check !== "object") return check;
        const { action: _stale, ...rest } = check;
        return rest;
      });
      return makeHealthSnapshot(checks, parsed.durationMs, parsed.completedAt);
    } catch (_error) {
      return null;
    }
  }

  // The saved run is only a placeholder for the Audit cards: it is never
  // handed to other pages as the current checks.
  function restoreHealthSnapshot() {
    const snapshot = state.auditHealthSnapshot || readHealthSnapshot();
    if (!snapshot) return null;
    state.auditHealthSnapshot = snapshot;
    return snapshot;
  }

  function persistHealthSnapshot(snapshot) {
    if (!snapshot) return;
    state.auditHealthSnapshot = snapshot;
    try {
      window.sessionStorage.setItem(healthStorageKey(), JSON.stringify(snapshot));
    } catch (_error) {
      // Safe health snapshot persistence is optional; current-session state still works.
    }
  }

  // The saved runs are API data: they live in this tab's sessionStorage only
  // and go on sign-out and when the session expires. Copies an older version
  // kept in localStorage are removed too.
  function clearStoredHealthSnapshots() {
    for (const storage of ["sessionStorage", "localStorage"]) {
      try {
        const store = window[storage];
        for (const key of Object.keys(store)) {
          if (key.startsWith("nowlert:audit-health:")) store.removeItem(key);
        }
      } catch (_error) {
        // Storage can be unavailable in restricted browser contexts.
      }
    }
  }

  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith("nowlert:audit-health:")) window.localStorage.removeItem(key);
    }
  } catch (_error) {
    // Storage can be unavailable in restricted browser contexts.
  }

  const previousHealthExpireSession = expireSession;
  expireSession = function auditHealthExpireSession(options = {}) {
    clearStoredHealthSnapshots();
    return previousHealthExpireSession(options);
  };

  const previousHealthReauthentication = requireReauthentication;
  requireReauthentication = function auditHealthReauthentication(...args) {
    clearStoredHealthSnapshots();
    return previousHealthReauthentication(...args);
  };

  function healthStatusCopy(snapshot) {
    if (!snapshot) return { label: t("Loading latest health"), tone: "loading" };
    if (snapshot.counts.error > 0) return { label: t("Completed with failures"), tone: "error" };
    if (snapshot.counts.warning > 0) return { label: t("Completed with warnings"), tone: "warning" };
    return { label: t("Completed successfully"), tone: "healthy" };
  }

  function healthDurationText(durationMs) {
    const value = Math.max(0, Number(durationMs || 0));
    if (value < 1000) return `${Math.round(value)}ms`;
    if (value < 10_000) return `${formatNumber(value / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}s`;
    return `${Math.round(value / 1000)}s`;
  }

  function healthCheckIcon(status) {
    if (status === "healthy") return "✓";
    if (status === "warning") return "!";
    return "×";
  }

  // A health detail cut short by its two-line clamp is a button that opens
  // it in full, with the whole text as its tooltip; one that fits is plain
  // text: no Tab stop, no "collapsed" state, no tooltip repeating it.
  // An opened detail stays a button until closed.
  function syncClampedHealthDetails() {
    for (const detail of document.querySelectorAll("#view-audit .audit-health-card-detail")) {
      if (detail.getAttribute("aria-expanded") === "true") continue;
      if (detail.scrollHeight > detail.clientHeight + 1) {
        detail.setAttribute("role", "button");
        detail.tabIndex = 0;
        detail.setAttribute("aria-expanded", "false");
        detail.title = detail.textContent.trim();
      } else {
        detail.removeAttribute("role");
        detail.removeAttribute("tabindex");
        detail.removeAttribute("aria-expanded");
        detail.removeAttribute("title");
      }
    }
  }
  let healthDetailResizeQueued = false;
  window.addEventListener("resize", () => {
    if (healthDetailResizeQueued) return;
    healthDetailResizeQueued = true;
    window.requestAnimationFrame(() => {
      healthDetailResizeQueued = false;
      syncClampedHealthDetails();
    });
  });

  function renderHealthDashboard() {
    const strip = document.getElementById("audit-log-health-strip");
    if (!strip) return;
    strip.hidden = false;
    strip.removeAttribute("hidden");
    strip.classList.add("audit-health-dashboard-host");

    const snapshot = restoreHealthSnapshot();

    const legacyHealthList = document.getElementById("health-check-list");
    const dashboard = make("div", "audit-health-dashboard");
    const checksPanel = make("section", "audit-health-checks-panel");
    const checksHeading = make("div", "audit-health-panel-heading");
    const headingCopy = make("span", "audit-health-heading-copy");
    headingCopy.append(
      make("strong", "", t("Health checks")),
      make("small", "", t("Latest real operational checks across Nowlert.")),
    );
    const headingIcon = make("span", "audit-health-heading-icon", "⌁");
    headingIcon.setAttribute("aria-hidden", "true");
    // Run checks next to the cards, so it is in view wherever the page is
    // scrolled. It is the page's one Run checks: the page header's copy of
    // the action is hidden on the Audit log (laptop_layout.css).
    const run = make("button", "button small primary audit-health-run", t("Run checks"));
    run.type = "button";
    run.dataset.auditHealthRun = "true";
    run.disabled = Boolean(healthPromise);
    checksHeading.append(headingIcon, headingCopy, run);
    checksPanel.append(checksHeading);
    if (snapshot && healthFreshness !== "fresh") {
      checksPanel.append(make(
        "p",
        `audit-health-stale-note is-${healthFreshness}`,
        healthFreshness === "failed"
          ? t("The latest checks could not be loaded; showing the saved run of {0}.", formatTime(snapshot.completedAt))
          : t("Showing the saved run of {0} while the latest checks load.", formatTime(snapshot.completedAt)),
      ));
    }

    const checks = snapshot?.checks || [];
    const cards = make("div", "audit-health-cards");
    if (checks.length) {
      for (const check of checks) {
        const card = make("article", `audit-health-card is-${check.status}`);
        const icon = make("span", "audit-health-card-icon", healthCheckIcon(check.status));
        const copy = make("span", "audit-health-card-copy");
        copy.append(
          make("strong", "", healthCheckName(check)),
          make("small"),
          make("span", "audit-health-card-status", capitalize(check.status)),
        );
        const detail = copy.querySelector("small");
        detail.append(...healthDetailParts(check));
        // The detail is clamped to two lines. Only a detail that is cut
        // short becomes a button:
        // syncClampedHealthDetails decides after layout and on resize.
        detail.classList.add("audit-health-card-detail");
        const toggleDetail = () => {
          if (detail.getAttribute("role") !== "button") return;
          detail.setAttribute("aria-expanded", String(detail.getAttribute("aria-expanded") !== "true"));
        };
        detail.addEventListener("click", toggleDetail);
        detail.addEventListener("keydown", (event) => {
          if (detail.getAttribute("role") === "button" && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            toggleDetail();
          }
        });
        card.append(icon, copy);
        // Acknowledge an interrupted restore here, administrators only.
        const settle = healthCheckActionButton(check);
        if (settle) {
          // Under the status line, at its own width.
          settle.classList.add("audit-health-card-action");
          card.append(settle);
        }
        cards.append(card);
      }
    } else {
      const loading = make("div", "audit-health-loading");
      loading.append(
        make("strong", "", t("Preparing health checks")),
        make("span", "", t("Nowlert is loading the latest operational health state.")),
      );
      cards.append(loading);
    }
    checksPanel.append(cards);
    window.requestAnimationFrame(syncClampedHealthDetails);

    const latest = make("section", "audit-health-latest-panel");
    latest.append(make("strong", "audit-health-latest-title", t("Latest health check run")));
    if (snapshot) {
      const status = healthStatusCopy(snapshot);
      const statusRow = make("div", `audit-health-latest-status is-${status.tone}`);
      statusRow.append(
        make("span", "audit-health-latest-status-icon", healthCheckIcon(
          status.tone === "healthy" ? "healthy" : status.tone === "warning" ? "warning" : "error",
        )),
        make("span", "audit-health-latest-status-copy"),
      );
      statusRow.lastElementChild.append(
        make("strong", "", status.label),
        make("small", "", formatTime(snapshot.completedAt)),
      );
      latest.append(statusRow);

      const stats = make("div", "audit-health-latest-stats");
      const statItems = [
        ["◷", healthDurationText(snapshot.durationMs), t("Duration"), "neutral"],
        ["✓", snapshot.counts.healthy, t("Passed"), "healthy"],
        ["!", snapshot.counts.warning, t("Warnings"), "warning"],
        ["×", snapshot.counts.error, t("Failed"), "error"],
      ];
      for (const [icon, value, label, tone] of statItems) {
        const stat = make("div", `audit-health-stat is-${tone}`);
        stat.append(
          make("span", "audit-health-stat-icon", icon),
          make("strong", "", value),
          make("small", "", label),
        );
        stats.append(stat);
      }
      latest.append(stats);
    } else {
      latest.append(emptyState(
        t("No saved health run yet"),
        t("A safe initial health run is being performed so this summary can stay visible."),
      ));
    }

    // What users see when Nowlert is busy or cannot start (administrators).
    const previews = diagnosticsPreviewSection();
    if (previews) latest.append(previews);

    dashboard.append(checksPanel, latest);
    strip.replaceChildren();
    if (legacyHealthList) {
      legacyHealthList.hidden = true;
      legacyHealthList.classList.add("audit-health-legacy-list");
      strip.append(legacyHealthList);
    }
    strip.append(dashboard);
  }

  async function refreshAuditPageAfterHealth() {
    if (typeof qaLoadAuditPage === "function") {
      const page = typeof qaAuditPage !== "undefined" ? qaAuditPage : 1;
      await qaLoadAuditPage(page);
    } else {
      const audit = await request("/audit-events");
      state.audit = audit?.audit_events || [];
      renderAudit();
    }
  }

  // The Audit cards always load the current checks once per page load; the
  // run saved in browser storage is shown, marked with its time, only until
  // they arrive (or if they cannot be loaded).
  async function ensureHealthSnapshot() {
    if (healthPromise) return healthPromise;
    if (healthFreshness === "fresh" || initialHealthAttempted) {
      return restoreHealthSnapshot();
    }

    initialHealthAttempted = true;
    const started = performance.now();
    healthPromise = request("/health-checks").then(async (response) => {
      state.healthChecks = Array.isArray(response?.checks) ? response.checks : [];
      state.healthChecksLoaded = true;
      const snapshot = makeHealthSnapshot(
        state.healthChecks,
        performance.now() - started,
        Date.now(),
      );
      healthFreshness = "fresh";
      persistHealthSnapshot(snapshot);
      healthPromise = null;
      renderHealthDashboard();
      // The automatic run when the page opens does not load the page and
      // the summary again (they were requested twice and three times on
      // open); its "Health · Check" event shows with the next
      // refresh. Run checks still reloads both (resourceAction below).
      return snapshot;
    }).catch((_error) => {
      healthFreshness = "failed";
      healthPromise = null;
      renderHealthDashboard();
      return null;
    }).finally(() => {
      healthPromise = null;
    });
    renderHealthDashboard();
    return healthPromise;
  }

  window.nowlertEnsureHealthSnapshot = ensureHealthSnapshot;
  window.nowlertReadHealthSnapshot = restoreHealthSnapshot;
  // "fresh", "stored" (the saved run is shown while the checks load) or
  // "failed", for other pages that show the saved run as a placeholder.
  window.nowlertHealthFreshness = () => healthFreshness;

  function refineAudit() {
    refineRunChecks();
    refineRows();
    refineDetailBody();
    restoreAuditAnalytics();
    ensureSummaryMetricChrome();
    applyAuditAnalytics();
    renderHealthDashboard();
    if (state?.user && state.currentView === "audit") {
      void fetchAuditAnalytics();
      void ensureHealthSnapshot();
    }
  }

  function scheduleRefine() {
    window.requestAnimationFrame(refineAudit);
  }

  renderAudit = function renderAuditWithFinalRefinement(...args) {
    const result = previousRenderAudit(...args);
    scheduleRefine();
    return result;
  };

  if (previousLoadAuditPage) {
    qaLoadAuditPage = async function qaLoadAuditPageWithFinalRefinement(page) {
      const result = await previousLoadAuditPage(page);
      scheduleRefine();
      return result;
    };
  }

  navigate = function navigateWithFinalAuditRefinement(...args) {
    const result = previousNavigate(...args);
    scheduleRefine();
    return result;
  };

  if (previousResourceAction) {
    resourceAction = async function resourceActionWithAuditHealth(action, id) {
      if (action !== "run-health-checks") {
        return previousResourceAction(action, id);
      }
      const started = performance.now();
      const result = await previousResourceAction(action, id);
      if (Array.isArray(state.healthChecks) && state.healthChecks.length) {
        healthFreshness = "fresh";
        persistHealthSnapshot(makeHealthSnapshot(
          state.healthChecks,
          performance.now() - started,
          Date.now(),
        ));
      }
      renderHealthDashboard();
      await refreshAuditPageAfterHealth();
      await fetchAuditAnalytics(true);
      scheduleRefine();
      return result;
    };
  }

  document.addEventListener("click", (event) => {
    const run = event.target instanceof Element ? event.target.closest("[data-audit-health-run]") : null;
    if (run && !run.disabled) {
      run.disabled = true;
      Promise.resolve(resourceAction("run-health-checks", ""))
        .catch((error) => toast(uiErrorMessage(error), "error"))
        .finally(() => { run.disabled = false; });
      return;
    }
    if (event.target instanceof Element && event.target.closest(
      "#view-audit .audit-log-row, #view-audit .audit-log-detail-tabs button, #view-audit #audit-log-time-sort, #view-audit #audit-log-clear-filters, #view-audit .audit-log-detail-close, [data-action='run-health-checks']",
    )) {
      scheduleRefine();
    }
  }, true);

  document.addEventListener("keydown", (event) => {
    // A key event can target the document itself (no closest()), for
    // example a scripted Escape.
    if (
      event.target instanceof Element
      && event.target.closest("#view-audit .audit-log-row")
      && (event.key === "Enter" || event.key === " ")
    ) {
      scheduleRefine();
    }
  }, true);

  document.addEventListener("change", (event) => {
    if (event.target instanceof Element && event.target.closest("#view-audit .audit-log-filters")) scheduleRefine();
  }, true);

  document.addEventListener("input", (event) => {
    if (event.target.id === "audit-search") scheduleRefine();
  }, true);

  document.addEventListener("DOMContentLoaded", scheduleRefine);
})();
