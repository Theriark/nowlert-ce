"use strict";

/* Unified page command headers for the accepted CE management surfaces. */
(() => {
  const ADMIN_VIEWS = new Set(["users", "settings", "updates", "data"]);
  const DATA_TOOLBAR_VIEWS = new Set(["audit"]);
  const PAGE_COPY = {
    dashboard: t("Monitor your alert delivery pipeline and system health."),
    "routing-flow": t("Visualize active routes, filters, and destinations."),
    destinations: t("Configure delivery targets for Discord, Microsoft Teams, Slack, and generic webhooks."),
    filtering: t("Control which notifications can reach each destination."),
    deliveries: t("Review final delivery outcomes, retries, response status, and safe transport errors for routed events."),
    "email-alerts": t("Connect mailboxes, organise alert groups, classify messages with rules, and review email processing activity."),
    audit: t("Review security-relevant actions, health checks, outcomes, and operational details."),
    backups: t("Configure backup destinations, schedules, snapshots, restore operations, and portable configuration."),
    tokens: t("Allow external applications to submit events to /api/v2/events."),
    account: t("Manage your profile information and account access."),
  };
  const ADMIN_COPY = t("Manage Nowlert users, settings, updates, and portable configuration.");
  const homes = new Map();
  const moved = new Set();
  let scheduled = false;
  let observer = null;

  function activeView() {
    return String(state?.currentView || "dashboard");
  }

  function viewSection(view) {
    return document.getElementById(`view-${view}`);
  }

  function directToolbar(section) {
    if (!section) return null;
    return section.querySelector(":scope > .section-toolbar");
  }

  function ensureTopbar() {
    const topbar = document.querySelector(".topbar");
    const title = document.getElementById("page-title");
    const actions = topbar?.querySelector(".topbar-actions");
    if (!topbar || !title || !actions) return null;

    topbar.classList.add("page-command-bar");
    actions.classList.add("page-command-actions");

    let copy = topbar.querySelector(":scope > .page-command-copy");
    if (!copy) {
      copy = document.createElement("div");
      copy.className = "page-command-copy";
      const mobile = document.getElementById("mobile-menu");
      if (mobile?.nextSibling) topbar.insertBefore(copy, mobile.nextSibling);
      else topbar.insertBefore(copy, actions);
      copy.append(title);
    } else if (title.parentElement !== copy) {
      copy.prepend(title);
    }

    let subtitle = document.getElementById("page-subtitle");
    if (!subtitle) {
      subtitle = document.createElement("p");
      subtitle.id = "page-subtitle";
      copy.append(subtitle);
    }

    return { topbar, title, subtitle, actions };
  }

  function rememberHome(node) {
    if (!node || homes.has(node)) return;
    homes.set(node, {
      parent: node.parentElement,
      next: node.nextSibling,
    });
  }

  function restoreNode(node) {
    const home = homes.get(node);
    if (!home?.parent) return;
    const reference = home.next && home.next.parentElement === home.parent
      ? home.next
      : null;
    home.parent.insertBefore(node, reference);
  }

  function reconcileMoved(desired, actions) {
    for (const node of [...moved]) {
      if (desired.has(node)) continue;
      restoreNode(node);
      moved.delete(node);
    }

    for (const node of desired) {
      if (!node) continue;
      rememberHome(node);
      if (node.parentElement !== actions) actions.append(node);
      moved.add(node);
    }
  }

  function toolbarCopy(toolbar) {
    const paragraph = toolbar?.querySelector(":scope > div > p, :scope > p");
    return String(paragraph?.textContent || "").trim();
  }

  function expectedTitle(view) {
    if (ADMIN_VIEWS.has(view)) return t("Administration");
    if (view === "tokens") return t("API access");
    if (view === "account") return t("Security");
    return VIEW_TITLES?.[view] || document.getElementById("page-title")?.textContent || t("Nowlert");
  }

  function expectedSubtitle(view, toolbar) {
    if (ADMIN_VIEWS.has(view)) return ADMIN_COPY;
    return PAGE_COPY[view] || toolbarCopy(toolbar);
  }

  function setDataToolbar(toolbar, enabled) {
    if (!toolbar) return;
    toolbar.classList.toggle("page-data-toolbar", enabled);
    if (enabled) {
      toolbar.hidden = false;
      toolbar.removeAttribute("aria-hidden");
      const copy = toolbar.querySelector(":scope > div");
      if (copy) copy.hidden = true;
      return;
    }
    const copy = toolbar.querySelector(":scope > div");
    if (copy) copy.hidden = false;
  }

  function syncDeliveryPanelControls(section) {
    if (!section) return;
    const panelHeader = section.querySelector('[data-panel-header="deliveries"]');
    if (!panelHeader) return;

    let controls = panelHeader.querySelector(":scope > .delivery-panel-controls");
    if (!controls) {
      controls = document.createElement("div");
      controls.className = "delivery-panel-controls";
      panelHeader.append(controls);
    }

    const search = section.querySelector("#delivery-search")?.closest(".search-field");
    const bottom = section.querySelector('[data-qa-bottom="delivery-pagination"]');
    if (search && search.parentElement !== controls) controls.append(search);
    if (bottom && bottom.parentElement !== controls) controls.append(bottom);
  }

  function syncAuditHealthResults(section) {
    const healthPanel = section?.querySelector(".health-panel");
    if (!healthPanel) return;
    healthPanel.hidden = false;
    healthPanel.removeAttribute("aria-hidden");
    healthPanel.classList.add("audit-health-results");
    const heading = healthPanel.querySelector(":scope > .panel-heading");
    if (heading) heading.hidden = true;
  }

  function syncBackupAction(section) {
    if (!section) return;
    const action = section.querySelector('[data-action="new-backup-target"]');
    const panelHeading = section.querySelector(".backup-targets-card > .panel-heading");
    if (!action || !panelHeading || action.parentElement === panelHeading) return;
    action.className = "button primary";
    panelHeading.append(action);
  }

  function syncAdministration(section, toolbar) {
    if (!section || !toolbar) return;
    toolbar.hidden = false;
    toolbar.removeAttribute("aria-hidden");
    toolbar.classList.remove("page-data-toolbar");
    toolbar.classList.add("administration-section-header");

    const tabs = section.querySelector(":scope > .administration-tabs");
    if (tabs && tabs.nextElementSibling !== toolbar) {
      section.insertBefore(tabs, toolbar);
    }
  }

  function normalActionNodes(view, section) {
    const nodes = [];
    if (view === "dashboard") {
      nodes.push(document.getElementById("ops-dashboard-top-actions"));
    } else if (view === "routing-flow") {
      nodes.push(
        document.getElementById("rf-live-status"),
        document.getElementById("rf-range")?.closest(".rf-range"),
      );
    } else if (view === "destinations") {
      nodes.push(document.getElementById("add-destination-button"));
    } else if (view === "filtering") {
      nodes.push(document.getElementById("add-filter-button"));
    } else if (view === "email-alerts") {
      nodes.push(document.getElementById("email-primary-action"));
    } else if (view === "audit") {
      nodes.push(section?.querySelector('[data-action="run-health-checks"]'));
    } else if (view === "tokens") {
      nodes.push(section?.querySelector('[data-action="new-token"]'));
    }
    if (view === "deliveries" || view === "audit") {
      const pagerId = view === "deliveries" ? "delivery-pagination" : "audit-pagination";
      nodes.push(document.querySelector(`[data-qa-bottom="${pagerId}"]`));
    }
    return nodes.filter(Boolean);
  }

  function syncPageHeader() {
    scheduled = false;
    const chrome = ensureTopbar();
    if (!chrome) return;

    const view = activeView();
    const section = viewSection(view);
    const toolbar = directToolbar(section);
    const desired = new Set();

    if (view === "account") delete chrome.title.dataset.i18nSource;
    else if (view === "email-alerts") chrome.title.dataset.i18nSource = "Email Alerts";
    chrome.title.textContent = expectedTitle(view);
    chrome.subtitle.textContent = expectedSubtitle(view, toolbar);
    chrome.subtitle.hidden = !chrome.subtitle.textContent;
    chrome.topbar.dataset.pageView = view;

    document.querySelectorAll(".administration-section-header").forEach((node) => {
      if (node !== toolbar) node.classList.remove("administration-section-header");
    });

    if (view === "deliveries") syncDeliveryPanelControls(section);
    if (view === "audit") syncAuditHealthResults(section);
    if (view === "backups") syncBackupAction(section);

    if (ADMIN_VIEWS.has(view)) {
      syncAdministration(section, toolbar);
    } else {
      if (toolbar) toolbar.classList.remove("administration-section-header");
      if (DATA_TOOLBAR_VIEWS.has(view)) {
        setDataToolbar(toolbar, true);
      } else if (toolbar) {
        setDataToolbar(toolbar, false);
        toolbar.hidden = true;
        toolbar.setAttribute("aria-hidden", "true");
      }

      for (const node of normalActionNodes(view, section)) desired.add(node);
    }

    if (view === "backups") {
      const status = section?.querySelector(".backup-heading-status");
      if (status) desired.add(status);
    }

    reconcileMoved(desired, chrome.actions);

    const platformMenu = document.getElementById("platform-menu");
    if (platformMenu) {
      platformMenu.hidden = true;
      platformMenu.style.display = "none";
    }
  }

  function scheduleSync() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(syncPageHeader);
  }

  function bindObserver() {
    observer?.disconnect();
    observer = new MutationObserver((mutations) => {
      const watchedIds = new Set([
        "ops-dashboard-top-actions",
        "rf-live-status",
        "rf-range",
        "platform-restart",
        "platform-check-updates",
      ]);
      const relevant = mutations.some((mutation) => (
        [...mutation.addedNodes, ...mutation.removedNodes].some((node) => {
          if (node.nodeType !== Node.ELEMENT_NODE) return false;
          if (watchedIds.has(node.id)) return true;
          if (node.matches?.("[data-qa-bottom]")) return true;
          return [...node.querySelectorAll("[id], [data-qa-bottom]")].some((child) => (
            watchedIds.has(child.id) || child.matches("[data-qa-bottom]")
          ));
        })
      ));
      if (relevant) syncPageHeader();
    });
    const shell = document.getElementById("app-shell");
    if (shell) observer.observe(shell, { childList: true, subtree: true });
  }

  const previousNavigate = navigate;
  navigate = function navigateWithUnifiedPageHeader(view, historyMode = "push") {
    const result = previousNavigate(view, historyMode);
    syncPageHeader();
    return result;
  };

  const previousShowApp = showApp;
  showApp = function showAppWithUnifiedPageHeader(session) {
    const result = previousShowApp(session);
    syncPageHeader();
    return result;
  };

  document.addEventListener("DOMContentLoaded", () => {
    bindObserver();
    syncPageHeader();
  });
})();

/* Selected Audit Log workbench acceptance. */
(() => {
  let selectedAuditKey = "";
  let activeAuditTab = "overview";
  let controlsBound = false;
  let auditSearchTimer;
  const filters = {
    action: "",
    outcome: "",
    range: "7d",
    sort: "newest",
  };
  // The route sources a detail can name: every known integration and "*".
  function auditSearchSources() {
    const sources = new Set(["*", ...Object.keys(KNOWN_SOURCE_NAMES)]);
    for (const item of state.integrations || []) {
      for (const source of [item.id, ...(item.sources || [])]) if (source) sources.add(String(source).toLowerCase());
    }
    return [...sources];
  }
  window.nowlertAuditQuery = () => {
    const search = String(byId("audit-search")?.value || "").trim();
    const options = state.auditFilterOptions || {};
    const reasons = options.reason_texts || {};
    // The labels each row and its details show (SRCH-I18N-1).
    return {
      ...filters,
      search,
      ...labelSearchQuery(search, [
        ["label_action", options.actions, auditActionLabel],
        ["label_outcome", options.outcomes, capitalize],
        ["label_resource_type", options.resource_types, auditResourceLabel],
        ["label_resource_id", Object.keys(AUDIT_SETTINGS_RESOURCE_LABELS), (id) => AUDIT_SETTINGS_RESOURCE_LABELS[id]],
        // A private-network reason is shown as the server's sentence; the
        // other reasons by their names (#742 review r7 L2).
        ["label_reason", [...new Set([...Object.keys(reasons), ...Object.keys(AUDIT_VALUE_LABELS.reason)])],
          (code) => (Object.hasOwn(reasons, code) ? t(reasons[code]) : AUDIT_VALUE_LABELS.reason[code])],
        ["label_output_type", Object.keys(OUTPUT_NAMES), outputTypeName],
        ...["role", "kind", "type", "namespace"].map((key) => [
          `label_${key}`, Object.keys(AUDIT_VALUE_LABELS[key]), (value) => auditDetailShown(key, value),
        ]),
        ["label_key", [...Object.keys(AUDIT_VALUE_LABELS.key), ...Object.keys(INTEGRATION_SETTING_LABELS)],
          (value) => auditDetailShown("key", value)],
        ["label_code", [...Object.keys(MAILBOX_ERROR_MESSAGES), ...Object.keys(ERROR_CODE_MESSAGES)], auditCodeMessage],
        ["label_source", auditSearchSources(), (value) => auditDetailShown("source", value)],
      ]),
    };
  };

  const originalRenderAudit = renderAudit;
  const originalRenderHealthChecks =
    typeof renderHealthChecks === "function" ? renderHealthChecks : null;
  const originalLoadAuditPage =
    typeof qaLoadAuditPage === "function" ? qaLoadAuditPage : null;

  function auditTimestamp(item) {
    const value = item?.created_at || 0;
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return 0;
    return number < 10_000_000_000 ? number * 1000 : number;
  }

  function auditKey(item, index = 0) {
    return String(
      item?.id
      || item?.audit_id
      || `${item?.created_at || 0}:${item?.action || "unknown"}:${item?.resource_id || "none"}:${item?.actor_user_id || index}`,
    );
  }

  function auditTone(value) {
    const normalized = String(value || "").toLowerCase();
    if (["failure", "failed", "error", "danger", "critical"].includes(normalized)) return "danger";
    if (["warning", "warn", "pending", "retrying"].includes(normalized)) return "warning";
    if (["success", "ok", "healthy", "delivered"].includes(normalized)) return "success";
    return "information";
  }

  function auditIcon(action) {
    const value = String(action || "").toLowerCase();
    if (value.startsWith("destination.")) return "▣";
    if (value.startsWith("session.")) return "♙";
    if (value.startsWith("health.")) return "♡";
    if (value.startsWith("user.")) return "♙";
    if (value.includes("config") || value.includes("settings")) return "⚙";
    if (value.includes("route")) return "↗";
    if (value.includes("backup")) return "▤";
    return "◇";
  }

  function shortAuditId(value, length = 16) {
    const text = String(value || "");
    if (!text) return "—";
    return text.length > length ? `${text.slice(0, length)}…` : text;
  }

  function auditActor(item) {
    if (typeof auditActorLabel === "function") return auditActorLabel(item);
    return item?.actor_username || item?.actor_user_id || t("System");
  }

  function auditDetails(item) {
    if (typeof auditDetailsText === "function") return auditDetailsText(item?.details);
    if (!item?.details) return t("No additional details");
    if (typeof item.details === "string") return item.details;
    return Object.entries(item.details)
      .map(([key, value]) => t("{0}: {1}", auditDetailLabel(key), detailValue(auditDetailShown(key, value))))
      .join(" · ");
  }

  function detailValue(value) {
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

  function selectControl(id, label, options) {
    const wrapper = element("label", { className: "audit-log-select" });
    wrapper.append(element("span", { className: "sr-only", text: label }));
    const select = element("select", { attributes: { id, "aria-label": label } });
    for (const [value, text] of options) {
      select.append(element("option", { value, text }));
    }
    wrapper.append(select);
    return wrapper;
  }

  function setSelectOptions(select, values, emptyLabel) {
    if (!select) return;
    const current = select.value;
    const normalized = [...new Set(values.filter(Boolean).map((value) => String(value)))];
    normalized.sort((left, right) => left.localeCompare(right));
    if (current && !normalized.includes(current)) normalized.unshift(current);
    select.replaceChildren(element("option", { value: "", text: emptyLabel }));
    for (const value of normalized) {
      const text = select.id === "audit-log-action-filter"
        ? auditActionLabel(value)
        : capitalize(value);
      select.append(element("option", { value, text }));
    }
    select.value = current;
  }

  function summaryCard(id, icon, label, tone, note) {
    return element("article", { className: `audit-log-summary-card ${tone}` }, [
      element("span", { className: "audit-log-summary-icon", text: icon, attributes: { "aria-hidden": "true" } }),
      element("div", { className: "audit-log-summary-copy" }, [
        element("strong", { attributes: { id }, text: "0" }),
        element("span", { text: label }),
        element("small", { text: note }),
      ]),
    ]);
  }

  function ensureAuditLayout() {
    const view = byId("view-audit");
    if (!view || byId("audit-log-workbench")) return;

    const search = byId("audit-search");
    const searchField = search?.closest(".search-field") || null;
    const legacyTablePanel = view.querySelector(":scope > .table-panel");
    const legacyHealthPanel = view.querySelector(":scope > .health-panel");
    const healthList = byId("health-check-list");
    const auditFooter = view.querySelector(".audit-footer");
    if (!search || !searchField || !legacyTablePanel || !auditFooter) return;

    view.classList.add("audit-log-revamp");
    search.placeholder = t("Search action, outcome, user, resource, or details...");

    const summary = element("section", {
      className: "audit-log-summary",
      attributes: { id: "audit-log-summary", "aria-label": t("Audit event summary") },
    }, [
      summaryCard("audit-log-success-count", "✓", t("Successful events"), "success", t("Loaded page")),
      summaryCard("audit-log-warning-count", "!", t("Warning events"), "warning", t("Loaded page")),
      summaryCard("audit-log-failed-count", "×", t("Failed events"), "danger", t("Loaded page")),
      summaryCard("audit-log-total-count", "▥", t("Total events"), "total", t("All pages")),
    ]);

    const healthStrip = element("section", {
      className: "audit-log-health-strip",
      hidden: true,
      attributes: { id: "audit-log-health-strip", "aria-label": t("Latest Nowlert health checks") },
    });
    const healthHeading = element("div", { className: "audit-log-health-heading" }, [
      element("strong", { text: t("Health checks") }),
      element("span", { attributes: { id: "audit-log-health-count" }, text: t("0 checks") }),
    ]);
    healthStrip.append(healthHeading);
    if (healthList) healthStrip.append(healthList);

    if (legacyHealthPanel) {
      legacyHealthPanel.classList.add("audit-log-legacy-health");
      legacyHealthPanel.setAttribute("aria-hidden", "true");
    }

    const controls = element("div", {
      className: "audit-log-filters",
      attributes: { id: "audit-log-filters", "aria-label": t("Audit log filters") },
    });
    controls.append(searchField);
    controls.append(
      selectControl("audit-log-action-filter", t("Filter by action"), [["", t("All actions")]]),
      selectControl("audit-log-outcome-filter", t("Filter by outcome"), [["", t("All outcomes")]]),
      selectControl("audit-log-range-filter", t("Filter by date range"), [
        ["all", t("All dates")],
        ["1d", t("Last 24 hours")],
        ["7d", t("Last 7 days")],
        ["30d", t("Last 30 days")],
      ]),
    );
    const clear = element("button", {
      className: "button secondary audit-log-clear",
      text: t("Clear filters"),
      type: "button",
      attributes: { id: "audit-log-clear-filters" },
    });
    controls.append(clear);

    const workbench = element("div", {
      className: "audit-log-workbench",
      attributes: { id: "audit-log-workbench" },
    });

    const listPanel = element("section", {
      className: "audit-log-list-panel",
      attributes: { "aria-label": t("Audit events") },
    });
    const columns = element("div", { className: "audit-log-columns", attributes: { "aria-hidden": "true" } }, [
      element("button", { className: "audit-log-sort-time", text: t("Time ↓"), type: "button", attributes: { id: "audit-log-time-sort", tabindex: "-1" } }),
      element("span", { text: t("Action") }),
      element("span", { text: t("User") }),
      element("span", { text: t("Resource") }),
      element("span", { text: t("Outcome") }),
      element("span", { text: "" }),
    ]);
    const listScroll = element("div", { className: "audit-log-list-scroll" });
    const list = element("div", { className: "audit-log-list", attributes: { id: "audit-log-list" } });
    listScroll.append(list);
    const listFooter = element("div", {
      className: "audit-log-list-footer",
      attributes: { id: "audit-log-list-footer" },
    });
    listFooter.append(auditFooter);
    listPanel.append(columns, listScroll, listFooter);

    const detail = element("aside", {
      className: "audit-log-detail",
      attributes: { id: "audit-log-detail", "aria-label": t("Selected audit event details") },
    });
    workbench.append(listPanel, detail);

    legacyTablePanel.hidden = true;
    legacyTablePanel.setAttribute("aria-hidden", "true");
    view.append(summary, healthStrip, controls, workbench);

    byId("audit-log-range-filter").value = filters.range;
    bindAuditControls();
    syncAuditPagination();
    syncHealthStrip();
  }

  function bindAuditControls() {
    if (controlsBound) return;
    controlsBound = true;

    const search = byId("audit-search");
    if (search) {
      search.addEventListener("input", () => {
        clearTimeout(auditSearchTimer);
        auditSearchTimer = setTimeout(refreshAuditPage, 300);
      });
    }

    for (const [id, key] of [
      ["audit-log-action-filter", "action"],
      ["audit-log-outcome-filter", "outcome"],
      ["audit-log-range-filter", "range"],
    ]) {
      byId(id)?.addEventListener("change", (event) => {
        filters[key] = event.target.value;
        selectedAuditKey = "";
        refreshAuditPage();
      });
    }

    byId("audit-log-clear-filters")?.addEventListener("click", () => {
      filters.action = "";
      filters.outcome = "";
      filters.range = "7d";
      if (search) search.value = "";
      byId("audit-log-action-filter").value = "";
      byId("audit-log-outcome-filter").value = "";
      byId("audit-log-range-filter").value = "7d";
      selectedAuditKey = "";
      refreshAuditPage();
    });

    byId("audit-log-time-sort")?.addEventListener("click", () => {
      filters.sort = filters.sort === "newest" ? "oldest" : "newest";
      refreshAuditPage();
    });
  }

  function refreshAuditFilterOptions() {
    const items = state.audit || [];
    setSelectOptions(
      byId("audit-log-action-filter"),
      state.auditFilterOptions?.actions || items.map((item) => item.action),
      t("All actions"),
    );
    setSelectOptions(
      byId("audit-log-outcome-filter"),
      state.auditFilterOptions?.outcomes || items.map((item) => item.outcome),
      t("All outcomes"),
    );
  }

  function refreshAuditPage() {
    clearTimeout(auditSearchTimer);
    if (typeof qaLoadAuditPage === "function") void qaLoadAuditPage(1);
  }

  function filteredAuditItems() {
    return state.audit || [];
  }

  function updateAuditSummary() {
    const items = state.audit || [];
    const counts = { success: 0, warning: 0, danger: 0 };
    for (const item of items) {
      const tone = auditTone(item.outcome);
      if (tone in counts) counts[tone] += 1;
    }
    const total = typeof qaAuditPagination !== "undefined"
      ? Number(qaAuditPagination.total || items.length)
      : items.length;
    const values = {
      "audit-log-success-count": counts.success,
      "audit-log-warning-count": counts.warning,
      "audit-log-failed-count": counts.danger,
      "audit-log-total-count": total,
    };
    for (const [id, value] of Object.entries(values)) {
      const node = byId(id);
      if (node) node.textContent = formatNumber(value || 0);
    }
  }

  function auditActionCell(item) {
    const cell = element("span", { className: "audit-log-action-cell" });
    cell.append(element("span", { className: "audit-log-action-icon", text: auditIcon(item.action), attributes: { "aria-hidden": "true" } }));
    // The readable label only, never the raw action code (UI walk UI-EN-11).
    cell.append(element("span", { className: "audit-log-action-copy" }, [
      element("strong", { text: auditActionLabel(item.action) }),
    ]));
    return cell;
  }

  function renderAuditRows(items) {
    const list = byId("audit-log-list");
    if (!list) return;
    list.replaceChildren();

    if (!items.length) {
      list.append(element("div", { className: "audit-log-empty" }, [
        element("strong", { text: t("No matching audit events") }),
        element("span", { text: t("Change the search or filters to show audit activity.") }),
      ]));
      return;
    }

    items.forEach((item, index) => {
      const key = auditKey(item, index);
      const row = element("div", {
        className: `audit-log-row${key === selectedAuditKey ? " selected" : ""}`,
        attributes: {
          role: "button",
          tabindex: "0",
          "aria-pressed": key === selectedAuditKey ? "true" : "false",
          "data-audit-log-key": key,
        },
      });
      const user = auditActor(item);
      row.append(
        element("span", { className: "audit-log-time", text: formatTime(item.created_at) }),
        auditActionCell(item),
        element("span", { className: "audit-log-user-cell" }, [
          element("strong", { text: user }),
          item.actor_user_id ? element("small", { text: t("ID {0}", shortAuditId(item.actor_user_id, 10)) }) : null,
        ]),
        element("span", { className: "audit-log-resource-cell" }, [
          element("strong", { text: typeof auditResourceTitle === "function" ? auditResourceTitle(item) : auditResourceLabel(item.resource_type) }),
          // A destination's name when the event carries it (private-network
          // approvals, AUD-PN-1 / Test Engineer O-13); otherwise the ID. A
          // settings ID ("platform:housekeeping") is shown whole under its label.
          element("small", {
            text: typeof item.details?.destination === "string" && item.details.destination
              ? item.details.destination
              : item.resource_id ? shortAuditId(item.resource_id, String(item.resource_id).startsWith("platform:") ? 32 : 16) : t("Platform-level action"),
          }),
        ]),
        badge(capitalize(item.outcome || "unknown"), auditTone(item.outcome)),
      );
      const more = element("button", {
        className: "audit-log-row-more",
        text: "⋮",
        type: "button",
        attributes: { "aria-label": t("Inspect {0} audit event", auditActionLabel(item.action)) },
      });
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        selectedAuditKey = key;
        activeAuditTab = "overview";
        renderAuditWorkbench();
      });
      row.append(more);
      const select = () => {
        selectedAuditKey = key;
        activeAuditTab = "overview";
        renderAuditWorkbench();
      };
      row.addEventListener("click", select);
      row.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          select();
        }
      });
      list.append(row);
    });
  }

  // Route IDs and import warnings are shown as a count; the list itself
  // opens under it (#742 review r7 note 2).
  function auditDetailList(key, value) {
    const items = auditDetailItems(key, value);
    if (!items.length) return null;
    return element("details", { className: "audit-log-detail-list" }, [
      element("summary", { text: t("Show list") }),
      element("ul", {}, items.map((text) => element("li", { text }))),
    ]);
  }

  function detailRow(label, value, extra = null) {
    const row = element("div", { className: "audit-log-detail-row" }, [
      element("span", { text: label }),
      element("strong", { text: value || "—" }),
    ]);
    if (extra) row.append(extra);
    return row;
  }

  async function copyAuditValue(value, label) {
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

  function detailEntries(item) {
    if (!item?.details || typeof item.details !== "object" || Array.isArray(item.details)) return [];
    return Object.entries(item.details);
  }

  function renderKeyValueTab(item, predicate, emptyCopy) {
    const entries = detailEntries(item).filter(([key]) => predicate(key));
    if (!entries.length) {
      return element("div", { className: "audit-log-detail-empty-card" }, [
        element("strong", { text: t("No additional data") }),
        element("span", { text: emptyCopy }),
      ]);
    }
    return element("section", { className: "audit-log-detail-card audit-log-detail-kv" }, [
      ...entries.map(([key, value]) => detailRow(auditDetailLabel(key), detailValue(auditDetailShown(key, value)), auditDetailList(key, value))),
    ]);
  }

  function renderOverviewTab(item) {
    const resourceCopy = item.resource_id
      ? element("button", { className: "audit-log-copy-icon", text: "⧉", type: "button", attributes: { "aria-label": t("Copy resource ID") } })
      : null;
    if (resourceCopy) resourceCopy.addEventListener("click", () => copyAuditValue(item.resource_id, t("Resource ID")));

    const details = item.details && typeof item.details === "object" ? item.details : {};
    const duration = details.duration_ms ?? details.duration ?? item.duration_ms ?? "";
    return element("div", { className: "audit-log-overview" }, [
      element("section", { className: "audit-log-detail-card audit-log-detail-kv" }, [
        detailRow(t("Timestamp"), formatTime(item.created_at)),
        detailRow(t("Action"), auditActionLabel(item.action)),
        detailRow(t("User"), auditActor(item)),
        detailRow(t("Resource type"), auditResourceTitle(item)),
        detailRow(t("Resource ID"), item.resource_id || t("Platform-level action"), resourceCopy),
        detailRow(t("Outcome"), capitalize(item.outcome || "unknown")),
        duration !== "" ? detailRow(t("Duration"), `${detailValue(duration)}${String(duration).match(/^\d+(\.\d+)?$/) ? " ms" : ""}`) : null,
        detailRow(t("Details"), auditDetails(item)),
      ]),
      element("section", { className: "audit-log-detail-card audit-log-additional" }, [
        element("strong", { text: t("Additional information") }),
        element("div", { className: "audit-log-detail-empty-card compact" }, [
          element("span", { text: detailEntries(item).length ? t("Use the Details, Request, and Response tabs to inspect recorded safe metadata.") : t("No additional details were recorded for this event.") }),
        ]),
      ]),
    ]);
  }

  function renderDetailsTab(item) {
    const entries = detailEntries(item);
    if (!entries.length) {
      return element("div", { className: "audit-log-detail-empty-card" }, [
        element("strong", { text: t("No structured details") }),
        element("span", { text: auditDetails(item) }),
      ]);
    }
    return element("section", { className: "audit-log-detail-card audit-log-detail-kv" }, [
      ...entries.map(([key, value]) => detailRow(auditDetailLabel(key), detailValue(auditDetailShown(key, value)), auditDetailList(key, value))),
    ]);
  }

  function renderRelatedTab(item) {
    const card = element("section", { className: "audit-log-detail-card audit-log-detail-kv" }, [
      detailRow(t("Action"), auditActionLabel(item.action)),
      detailRow(t("Actor ID"), item.actor_user_id || "—"),
      detailRow(t("Resource type"), auditResourceTitle(item)),
      detailRow(t("Resource ID"), item.resource_id || "—"),
    ]);
    if (item.resource_id) {
      const copy = element("button", {
        className: "button secondary small audit-log-related-copy",
        text: t("Copy resource ID"),
        type: "button",
      });
      copy.addEventListener("click", () => copyAuditValue(item.resource_id, t("Resource ID")));
      card.append(copy);
    }
    return card;
  }

  function renderActiveTab(item, container) {
    container.replaceChildren();
    if (activeAuditTab === "details") {
      container.append(renderDetailsTab(item));
      return;
    }
    if (activeAuditTab === "request") {
      container.append(renderKeyValueTab(
        item,
        (key) => /request|method|path|endpoint|ip|user_agent|client|source|url/i.test(key),
        t("This event did not record safe request context."),
      ));
      return;
    }
    if (activeAuditTab === "response") {
      container.append(renderKeyValueTab(
        item,
        (key) => /response|status|error|retry|safe|code|result/i.test(key),
        t("This event did not record safe response context."),
      ));
      return;
    }
    if (activeAuditTab === "related") {
      container.append(renderRelatedTab(item));
      return;
    }
    container.append(renderOverviewTab(item));
  }

  function renderAuditDetail(item) {
    const panel = byId("audit-log-detail");
    if (!panel) return;
    panel.replaceChildren();

    if (!item) {
      panel.append(element("div", { className: "audit-log-detail-empty" }, [
        element("strong", { text: t("Select an audit event") }),
        element("span", { text: t("Choose an event in the list to inspect the recorded security and operational context.") }),
      ]));
      return;
    }

    const header = element("div", { className: "audit-log-detail-heading" }, [
      element("div", {}, [
        element("strong", { text: t("Event details") }),
        element("small", { text: t("Detailed information about the selected audit event.") }),
      ]),
    ]);
    const close = element("button", {
      className: "icon-button audit-log-detail-close",
      text: "×",
      type: "button",
      attributes: { "aria-label": t("Clear selected audit event") },
    });
    close.addEventListener("click", () => {
      selectedAuditKey = "";
      renderAuditWorkbench();
    });
    header.append(badge(capitalize(item.outcome || "unknown"), auditTone(item.outcome)), close);

    const identity = element("section", { className: "audit-log-detail-identity" }, [
      element("span", { className: "audit-log-detail-icon", text: auditIcon(item.action), attributes: { "aria-hidden": "true" } }),
      element("div", {}, [
        element("strong", { text: auditActionLabel(item.action) }),
      ]),
      element("div", { className: "audit-log-detail-time" }, [
        element("strong", { text: formatTime(item.created_at) }),
      ]),
    ]);

    const tabs = element("div", {
      className: "audit-log-detail-tabs",
      attributes: { id: "audit-log-detail-tabs", role: "tablist", "aria-label": t("Audit event detail sections") },
    });
    for (const [key, label] of [
      ["overview", t("Overview")],
      ["details", t("Details")],
      ["request", t("Request")],
      ["response", t("Response")],
      ["related", t("Related")],
    ]) {
      const tab = element("button", {
        className: key === activeAuditTab ? "active" : "",
        text: label,
        type: "button",
        dataset: { tab: key },
        attributes: { role: "tab", "aria-selected": key === activeAuditTab ? "true" : "false" },
      });
      tab.addEventListener("click", () => {
        activeAuditTab = key;
        renderAuditDetail(item);
      });
      tabs.append(tab);
    }

    const body = element("div", { className: "audit-log-detail-body", attributes: { id: "audit-log-detail-body" } });
    renderActiveTab(item, body);
    panel.append(header, identity, tabs, body);
  }

  function syncAuditPagination() {
    const view = byId("view-audit");
    const target = byId("audit-log-list-footer");
    if (!view || !target) return;
    const row = view.querySelector('.qa-pagination-row[data-qa-pager="audit-pagination"]');
    if (row && row.parentElement !== target) target.prepend(row);
  }

  function syncHealthStrip() {
    const strip = byId("audit-log-health-strip");
    if (!strip) return;
    const checks = Array.isArray(state.healthChecks) ? state.healthChecks : [];
    strip.hidden = checks.length === 0;
    const count = byId("audit-log-health-count");
    if (count) count.textContent = countText("{0} check|{0} checks", checks.length);
  }

  function renderAuditWorkbench() {
    ensureAuditLayout();
    if (!byId("audit-log-workbench")) return;

    refreshAuditFilterOptions();
    filters.action = byId("audit-log-action-filter")?.value || filters.action;
    filters.outcome = byId("audit-log-outcome-filter")?.value || filters.outcome;
    filters.range = byId("audit-log-range-filter")?.value || filters.range;

    const sortButton = byId("audit-log-time-sort");
    if (sortButton) sortButton.textContent = filters.sort === "newest" ? t("Time ↓") : t("Time ↑");

    const items = filteredAuditItems();
    const keyed = items.map((item, index) => [auditKey(item, index), item]);
    if (!keyed.some(([key]) => key === selectedAuditKey)) {
      selectedAuditKey = keyed.length ? keyed[0][0] : "";
      activeAuditTab = "overview";
    }

    updateAuditSummary();
    renderAuditRows(items);
    renderAuditDetail(keyed.find(([key]) => key === selectedAuditKey)?.[1] || null);
    syncAuditPagination();
    syncHealthStrip();
  }

  renderAudit = function renderAuditWithSelectedWorkbench() {
    originalRenderAudit();
    renderAuditWorkbench();
  };

  if (originalLoadAuditPage) {
    qaLoadAuditPage = async function qaLoadAuditPageWithSelectedWorkbench(page) {
      const result = await originalLoadAuditPage(page);
      renderAuditWorkbench();
      return result;
    };
  }

  if (originalRenderHealthChecks) {
    renderHealthChecks = function renderHealthChecksWithSelectedAuditWorkbench() {
      originalRenderHealthChecks();
      syncHealthStrip();
    };
  }

  document.addEventListener("DOMContentLoaded", () => {
    ensureAuditLayout();
    renderAuditWorkbench();
  });
})();
