"use strict";

if (window.history) window.history.scrollRestoration = "manual";

const QA_PAGE_SIZE = 25;
let qaRoutePage = 1;
let qaDeliveryPage = 1;
let qaAuditPage = 1;
const QA_AUDIT_PAGE_SIZE_KEY = "nowlert.audit.pageSize";
const QA_AUDIT_PAGE_SIZES = [25, 50, 100, 150, 250, 500];
const QA_DELIVERY_PAGE_SIZE_KEY = "nowlert.delivery.pageSize";
const QA_DELIVERY_PAGE_SIZES = [25, 50, 100, 150, 250, 500];

function qaReadAuditPageSize() {
  let stored = 25;
  try {
    stored = Number(window.localStorage.getItem(QA_AUDIT_PAGE_SIZE_KEY));
  } catch (error) {
    stored = 25;
  }
  return QA_AUDIT_PAGE_SIZES.includes(stored) ? stored : 25;
}

function qaWriteAuditPageSize(value) {
  try {
    window.localStorage.setItem(QA_AUDIT_PAGE_SIZE_KEY, String(value));
  } catch (error) {
    /* storage unavailable; selection stays in-session only */
  }
}

function qaReadDeliveryPageSize() {
  let stored = 25;
  try {
    stored = Number(window.localStorage.getItem(QA_DELIVERY_PAGE_SIZE_KEY));
  } catch (error) {
    stored = 25;
  }
  return QA_DELIVERY_PAGE_SIZES.includes(stored) ? stored : 25;
}

function qaWriteDeliveryPageSize(value) {
  try {
    window.localStorage.setItem(QA_DELIVERY_PAGE_SIZE_KEY, String(value));
  } catch (error) {
    /* storage unavailable; selection stays in-session only */
  }
}

function qaScrollPageBottom() {
  const scroll = () => {
    const pageHeight = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0,
    );
    window.scrollTo({
      top: pageHeight,
      left: 0,
      behavior: "auto",
    });
    const workspace = document.querySelector("#app-shell .workspace");
    if (workspace) workspace.scrollTo({ top: workspace.scrollHeight, left: 0, behavior: "auto" });
  };

  // Apply immediately and again after layout settles so async table
  // replacement and browser scroll anchoring cannot leave us above bottom.
  scroll();
  window.requestAnimationFrame(() => {
    scroll();
    window.requestAnimationFrame(scroll);
  });
}

function qaScrollPageTop() {
  const scroll = () => {
    window.scrollTo({
      top: 0,
      left: 0,
      behavior: "auto",
    });
    const workspace = document.querySelector("#app-shell .workspace");
    if (workspace) workspace.scrollTo({ top: 0, left: 0, behavior: "auto" });
  };

  scroll();
  window.requestAnimationFrame(() => {
    scroll();
    window.requestAnimationFrame(scroll);
  });
}

const qaOriginalNavigate = navigate;
navigate = function navigateWithPagedViewTop(view, historyMode = "push") {
  const previousView = state.currentView;

  qaOriginalNavigate(view, historyMode);

  const currentView = state.currentView;
  if (
    previousView !== currentView
    && (currentView === "deliveries" || currentView === "audit")
  ) {
    qaScrollPageTop();
  }
};

let qaAuditPageSize = qaReadAuditPageSize();
let qaDeliveryPageSize = qaReadDeliveryPageSize();
let qaDeliveryRequestId = 0;
let qaAuditRequestId = 0;
let qaDeliveryPagination = { page: 1, page_size: qaDeliveryPageSize, total: 0, total_pages: 1 };
let qaAuditPagination = { page: 1, page_size: QA_PAGE_SIZE, total: 0, total_pages: 1 };

const QA_WORKSPACE_CACHE_KEY = "nowlert.workspace-cache.v2";
const QA_BACKUP_OVERVIEW_CACHE_KEY = "nowlert.backup-overview.v1";
const QA_BACKUP_OVERVIEW_IDS = [
  "backup-last-backup",
  "backup-system-status",
  "backup-summary-destinations",
  "backup-summary-destinations-note",
  "backup-summary-snapshots",
  "backup-summary-snapshots-note",
  "backup-summary-schedule",
  "backup-summary-schedule-note",
  "backup-summary-health",
  "backup-summary-health-note",
];
// sessionStorage is already scoped to the current tab/session. Keep the latest
// snapshot for first paint regardless of age; loadWorkspace() refreshes it from
// the authoritative API immediately after the shell is shown.
const QA_WORKSPACE_CACHE_FIELDS = [
  "integrations",
  "routeSourceOptions",
  "integrationSettings",
  "integrationSettingsErrors",
  "filteringOverview",
  "routingFlowSnapshots",
  "destinations",
  "privateDestinations",
  "destinationErrors",
  "destinationTestResults",
  "routes",
  "actualRoutes",
  "deliveryFilterOptions",
  "routeErrors",
  "tokens",
  "preferences",
  "versionStatus",
  "users",
  "backups",
  "externalBackups",
  "externalBackupErrors",
  "backupTargets",
  "managedMounts",
  "configuration",
  "backupSettings",
  "backupLastRun",
  "housekeepingSettings",
  "housekeepingStatus",
  "sourceCategories",
  "removedSources",
];

function qaWorkspaceCacheKey(userId) {
  return `${QA_WORKSPACE_CACHE_KEY}:${String(userId || "")}`;
}

function qaBackupOverviewCacheKey(userId) {
  return `${QA_BACKUP_OVERVIEW_CACHE_KEY}:${String(userId || "")}`;
}

// The language of the page's catalogue ("" for English).
function qaBackupOverviewLanguage() {
  return String(window.nowlertCatalogueLanguage || "");
}

function qaBackupOverviewSnapshot() {
  const values = {};
  for (const id of QA_BACKUP_OVERVIEW_IDS) {
    const node = byId(id);
    if (node) values[id] = node.textContent;
  }
  return {
    schema: 1,
    saved_at: Date.now(),
    // The texts are in the page's language; another language must not reuse them.
    language: qaBackupOverviewLanguage(),
    values,
    system_warning: Boolean(byId("backup-system-status")?.classList.contains("warning")),
  };
}

function qaSaveBackupOverviewCache() {
  if (
    !state.user
    || !state.user.id
    || !isAdmin()
    || Number(state.workspaceLoadedAt || 0) <= 0
  ) return;
  try {
    window.sessionStorage.setItem(
      qaBackupOverviewCacheKey(state.user.id),
      JSON.stringify(qaBackupOverviewSnapshot()),
    );
  } catch (_error) {
    // First-paint cache is optional; authoritative backup state still renders.
  }
}

function qaRestoreBackupOverviewCache(session) {
  const userId = session?.user?.id;
  if (!userId || session?.user?.role !== "admin") return false;
  let cached;
  try {
    cached = JSON.parse(
      window.sessionStorage.getItem(qaBackupOverviewCacheKey(userId)) || "null",
    );
  } catch (_error) {
    return false;
  }
  if (
    !cached
    || cached.schema !== 1
    || !cached.values
    || typeof cached.values !== "object"
    || cached.language !== qaBackupOverviewLanguage()
  ) return false;

  for (const id of QA_BACKUP_OVERVIEW_IDS) {
    if (!Object.hasOwn(cached.values, id)) continue;
    const node = byId(id);
    if (node) node.textContent = String(cached.values[id] ?? "");
  }
  byId("backup-system-status")?.classList.toggle(
    "warning",
    cached.system_warning === true,
  );
  return true;
}

function qaWorkspaceCacheSnapshot() {
  const snapshot = {};
  for (const field of QA_WORKSPACE_CACHE_FIELDS) {
    snapshot[field] = state[field];
  }
  return snapshot;
}

function qaSaveWorkspaceCache() {
  if (!state.user || !state.user.id) return;
  try {
    window.sessionStorage.setItem(
      qaWorkspaceCacheKey(state.user.id),
      JSON.stringify({
        schema: 1,
        user_id: String(state.user.id),
        saved_at: Date.now(),
        state: qaWorkspaceCacheSnapshot(),
        delivery: {
          page: qaDeliveryPage,
          page_size: qaDeliveryPageSize,
          pagination: qaDeliveryPagination,
          rows: state.deliveries,
        },
        audit: {
          page: qaAuditPage,
          page_size: qaAuditPageSize,
          pagination: qaAuditPagination,
          rows: state.audit,
        },
      }),
    );
  } catch (_error) {
    // Storage can be unavailable or full. Network refresh remains authoritative.
  }
}

function qaHydrateWorkspaceCache(session, { render = true } = {}) {
  const userId = session && session.user && session.user.id;
  if (!userId) return false;

  let cached;
  try {
    cached = JSON.parse(
      window.sessionStorage.getItem(qaWorkspaceCacheKey(userId)) || "null",
    );
  } catch (_error) {
    return false;
  }

  if (
    !cached
    || cached.schema !== 1
    || String(cached.user_id || "") !== String(userId)
    || !Number.isFinite(Number(cached.saved_at))
    || !cached.state
    || typeof cached.state !== "object"
  ) {
    return false;
  }

  for (const field of QA_WORKSPACE_CACHE_FIELDS) {
    if (Object.hasOwn(cached.state, field)) state[field] = cached.state[field];
  }

  const requestedView = window.location.hash.slice(1);

  if (cached.delivery && typeof cached.delivery === "object") {
    const size = Number(cached.delivery.page_size || qaDeliveryPageSize);
    if (QA_DELIVERY_PAGE_SIZES.includes(size)) qaDeliveryPageSize = size;
    const savedPage = Math.max(1, Number(cached.delivery.page || 1));
    qaDeliveryPage = 1;
    if (cached.delivery.pagination) {
      qaDeliveryPagination = {
        ...cached.delivery.pagination,
        page: 1,
        page_size: qaDeliveryPageSize,
      };
    }
    if (
      savedPage === 1
      && requestedView === "deliveries"
      && Array.isArray(cached.delivery.rows)
    ) {
      state.deliveries = cached.delivery.rows;
    }
  }

  if (cached.audit && typeof cached.audit === "object") {
    const size = Number(cached.audit.page_size || qaAuditPageSize);
    if (QA_AUDIT_PAGE_SIZES.includes(size)) qaAuditPageSize = size;
    qaAuditPage = Math.max(1, Number(cached.audit.page || 1));
    if (cached.audit.pagination) qaAuditPagination = cached.audit.pagination;
    if (requestedView === "audit" && Array.isArray(cached.audit.rows)) {
      state.audit = cached.audit.rows;
    }
    if (typeof state.auditPageSize === "number") state.auditPageSize = qaAuditPageSize;
  }

  state.workspaceErrors = [];
  if (render) renderAll();
  return true;
}

function qaClearWorkspaceCache() {
  if (state.user && state.user.id) {
    try {
      window.sessionStorage.removeItem(qaWorkspaceCacheKey(state.user.id));
      window.sessionStorage.removeItem(qaBackupOverviewCacheKey(state.user.id));
    } catch (_error) {
      // Storage unavailable.
    }
  }
  state.filteringOverview = null;
  state.routingFlowSnapshots = {};
}

const qaOriginalShowApp = showApp;
showApp = function showAppWithWorkspaceCache(session) {
  const hydrated = qaHydrateWorkspaceCache(session, { render: false });
  const result = qaOriginalShowApp(session);
  if (hydrated) renderAll();
  if (state.currentView === "backups") qaRestoreBackupOverviewCache(session);
  return result;
};

const qaOriginalRenderBackupOverview = renderBackupOverview;
renderBackupOverview = function renderBackupOverviewWithFirstPaintCache(...args) {
  const result = qaOriginalRenderBackupOverview(...args);
  qaSaveBackupOverviewCache();
  return result;
};

const qaOriginalExpireSession = expireSession;
expireSession = function expireSessionWithWorkspaceCacheClear(options = {}) {
  qaDeliveryRequestId += 1;
  if (options.preserveCache !== true) qaClearWorkspaceCache();
  return qaOriginalExpireSession(options);
};

function qaPager(containerId, pagination, onPage) {
  let container = byId(containerId);
  if (!container) {
    container = element("div", {
      className: "qa-pagination",
      attributes: { id: containerId, "aria-label": t("Pagination") },
    });
    return container;
  }

  container.replaceChildren();

  const page = Number(pagination.page || 1);
  const totalPages = Math.max(1, Number(pagination.total_pages || 1));
  const total = Number(pagination.total || 0);
  const directNavigation =
    containerId === "delivery-pagination" ||
    containerId === "audit-pagination";

  const previous = element("button", {
    className: "button secondary small",
    text: t("Previous"),
    type: "button",
    disabled: page <= 1,
  });
  const next = element("button", {
    className: "button secondary small",
    text: t("Next"),
    type: "button",
    disabled: page >= totalPages,
  });

  const navigatePage = (targetPage) => {
    if (!directNavigation) {
      onPage(targetPage);
      return;
    }

    let result;
    try {
      result = onPage(targetPage);
    } catch (error) {
      qaScrollPageBottom();
      throw error;
    }

    Promise.resolve(result).then(
      qaScrollPageBottom,
      qaScrollPageBottom,
    );
  };

  previous.addEventListener("click", () => navigatePage(page - 1));
  next.addEventListener("click", () => navigatePage(page + 1));

  // Routes retain the compact pager.
  if (!directNavigation) {
    const status = element("span", {
      text: (total === 1 ? t("Page {0} of {1} · 1 item", page, totalPages) : t("Page {0} of {1} · {2} items", page, totalPages, Number(total).toLocaleString())),
    });
    container.append(previous, status, next);
    return container;
  }

  const first = element("button", {
    className: "button secondary small",
    text: t("First"),
    type: "button",
    disabled: page <= 1,
    attributes: { "aria-label": t("First page") },
  });
  const last = element("button", {
    className: "button secondary small",
    text: t("Last"),
    type: "button",
    disabled: page >= totalPages,
    attributes: { "aria-label": t("Last page") },
  });

  const pageInput = element("input", {
    className: "qa-page-number",
    type: "number",
    value: page,
    attributes: {
      min: "1",
      max: String(totalPages),
      step: "1",
      inputmode: "numeric",
      "aria-label": t("Page number, 1 to {0}", totalPages),
    },
  });

  const pageStatus = element(
    "span",
    { className: "qa-page-status" },
    [
      t("Page "),
      pageInput,
      (total === 1 ? t(" of {0} · 1 item", totalPages) : t(" of {0} · {1} items", totalPages, Number(total).toLocaleString())),
    ],
  );

  const requestedPage = () => {
    const value = Number(pageInput.value);
    if (!Number.isInteger(value) || value < 1 || value > totalPages) {
      return null;
    }
    return value;
  };

  const updateJumpState = () => {
    pageInput.setAttribute(
      "aria-invalid",
      requestedPage() === null ? "true" : "false",
    );
  };

  const jumpToRequestedPage = () => {
    const requested = requestedPage();

    if (requested === null) {
      pageInput.value = String(page);
      updateJumpState();
      return;
    }

    if (requested !== page) navigatePage(requested);
  };

  first.addEventListener("click", () => navigatePage(1));
  last.addEventListener("click", () => navigatePage(totalPages));

  pageInput.addEventListener("input", updateJumpState);
  pageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      jumpToRequestedPage();
    }
  });

  updateJumpState();

  container.append(
    first,
    previous,
    pageStatus,
    next,
    last,
  );

  return container;
}

function qaMountPager(viewId, containerId, pagination, onPage) {
  const view = byId(viewId);
  if (!view) return;
  let pager = byId(containerId);
  if (!pager) {
    pager = element("div", { className: "qa-pagination", attributes: { id: containerId, "aria-label": t("Pagination") } });
    view.append(pager);
  }
  qaPager(containerId, pagination, onPage);

  if (
    containerId === "delivery-pagination"
    || containerId === "audit-pagination"
  ) {
    qaArrangePaginationFooter(viewId, containerId);
  }
}

const qaOriginalRenderRoutes = renderRoutes;
renderRoutes = function renderRoutesWithPagination() {
  qaOriginalRenderRoutes();
  const rows = [...byId("route-table").children];
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / QA_PAGE_SIZE));
  qaRoutePage = Math.min(Math.max(1, qaRoutePage), totalPages);
  const start = (qaRoutePage - 1) * QA_PAGE_SIZE;
  rows.forEach((row, index) => { row.hidden = index < start || index >= start + QA_PAGE_SIZE; });
  qaMountPager("view-routes", "route-pagination", {
    page: qaRoutePage,
    page_size: QA_PAGE_SIZE,
    total,
    total_pages: totalPages,
  }, (page) => {
    qaRoutePage = page;
    renderRoutes();
  });
};

const qaOriginalRenderDestinationFields = renderDestinationFields;
renderDestinationFields = function renderDestinationFieldsWithCredentialState(settings = {}) {
  qaOriginalRenderDestinationFields(settings);
  const id = byId("destination-id").value;
  const destination = state.destinations.find((item) => item.id === id);
  if (!destination || !destination.secret_configured) return;
  const urlInput = byId("destination-secrets").querySelector('[data-field="url"]');
  if (!urlInput) return;
  urlInput.placeholder = t("Configured (hidden) - enter a new URL to replace it");
  urlInput.setAttribute("aria-label", t("Configured URL is hidden; enter a new URL to replace it"));
  const help = element("small", { className: "qa-credential-state", text: t("A URL is already configured. It is hidden for security; leave this field empty to keep it, or enter a new URL to replace it.") });
  urlInput.parentElement.append(help);
};

function qaApplyDeliveryPage(response) {
  state.deliveries = response.deliveries || [];
  state.deliveryFilterOptions = response.filter_options || {};
  qaDeliveryPagination = response.pagination || qaDeliveryPagination;
  qaDeliveryPage = qaDeliveryPagination.page || 1;
  return response;
}

async function qaFetchDeliveryPage(page) {
  const requestId = ++qaDeliveryRequestId;
  const requestedUser = state.user?.id;
  const requestedSession = state.sessionGeneration;
  const query = new URLSearchParams(window.nowlertDeliveryQuery?.() || {}).toString();
  const response = await request(
    `/deliveries/page/${Math.max(1, Number(page || 1))}/size/${qaDeliveryPageSize}${query ? `?${query}` : ""}`,
  );
  return requestId === qaDeliveryRequestId && requestedUser === state.user?.id && requestedSession === state.sessionGeneration
    ? qaApplyDeliveryPage(response) : null;
}

function qaApplyAuditPage(response) {
  state.audit = response.audit_events || [];
  state.auditFilterOptions = response.filter_options || {};
  if (typeof state.auditPageSize === "number") state.auditPageSize = qaAuditPageSize;
  qaAuditPagination = response.pagination || qaAuditPagination;
  qaAuditPage = qaAuditPagination.page || 1;
  return response;
}

async function qaFetchAuditPage(page) {
  const requestId = ++qaAuditRequestId;
  const requestedUser = state.user?.id;
  const requestedSession = state.sessionGeneration;
  const query = new URLSearchParams(window.nowlertAuditQuery?.() || {}).toString();
  const response = await request(
    `/audit-events/page/${Math.max(1, Number(page || 1))}/size/${qaAuditPageSize}${query ? `?${query}` : ""}`,
  );
  return requestId === qaAuditRequestId && requestedUser === state.user?.id && requestedSession === state.sessionGeneration
    ? qaApplyAuditPage(response) : null;
}

window.nowlertInitialDeliveryRequest = () => qaFetchDeliveryPage(qaDeliveryPage);
window.nowlertInitialAuditRequest = () => qaFetchAuditPage(qaAuditPage);

async function qaLoadDeliveryPage(page) {
  try {
    await qaFetchDeliveryPage(page);
    qaOriginalRenderDeliveries();
    qaMountPager("view-deliveries", "delivery-pagination", qaDeliveryPagination, qaLoadDeliveryPage);
    qaSaveWorkspaceCache();
  } catch {
    toast(t("Delivery history page could not be loaded."), "error");
  }
}

async function qaLoadAuditPage(page) {
  try {
    await qaFetchAuditPage(page);
    qaOriginalRenderAudit();
    qaMountPager("view-audit", "audit-pagination", qaAuditPagination, qaLoadAuditPage);
    qaSaveWorkspaceCache();
  } catch {
    toast(t("Audit page could not be loaded."), "error");
  }
}

const qaOriginalRenderDeliveries = renderDeliveries;
renderDeliveries = function renderDeliveriesWithPagination() {
  qaOriginalRenderDeliveries();
  qaMountPager("view-deliveries", "delivery-pagination", qaDeliveryPagination, qaLoadDeliveryPage);
};

const qaOriginalRenderAudit = renderAudit;
renderAudit = function renderAuditWithPagination() {
  qaOriginalRenderAudit();
  qaMountPager("view-audit", "audit-pagination", qaAuditPagination, qaLoadAuditPage);
};

const qaOriginalLoadWorkspace = loadWorkspace;
loadWorkspace = async function loadWorkspaceWithPagination() {
  const result = await qaOriginalLoadWorkspace();
  qaSaveWorkspaceCache();
  return result;
};

function qaCreateTopShortcut() {
  const button = element("button", {
    className: "button secondary small qa-top-shortcut",
    text: t("Top"),
    type: "button",
    attributes: { "aria-label": t("Go to top") },
  });

  button.addEventListener("click", () => {
    qaScrollPageTop();
  });

  return button;
}

function qaArrangePaginationFooter(viewId, containerId) {
  const view = byId(viewId);
  const pager = byId(containerId);
  if (!view || !pager) return;

  let row = view.querySelector(
    `.qa-pagination-row[data-qa-pager="${containerId}"]`,
  );

  if (!row) {
    row = element("div", {
      className: "qa-pagination-row",
      attributes: { "data-qa-pager": containerId },
    });

    const left = element("div", {
      className: "qa-pagination-left",
    });
    left.append(qaCreateTopShortcut());

    row.append(left);
    view.append(row);
  }

  if (pager.parentElement !== row) {
    row.append(pager);
  }

  const footer = view.querySelector(".audit-footer");
  if (!footer) return;

  footer.classList.add("qa-pagination-footer");

  // Remove the old location if this page was rendered before the
  // unified pagination layout was applied.
  for (const shortcut of footer.querySelectorAll(".qa-top-shortcut")) {
    shortcut.remove();
  }

  if (footer.parentElement !== row) {
    row.append(footer);
  }
  footer.hidden = false;
}

function qaBindAuditPageSize() {
  const select = byId("audit-page-size");
  if (!select || select.dataset.qaPageSize === "1") return;
  select.dataset.qaPageSize = "1";
  qaAuditPageSize = qaReadAuditPageSize();
  select.value = String(qaAuditPageSize);
  if (typeof state.auditPageSize === "number") state.auditPageSize = qaAuditPageSize;
  select.addEventListener("change", () => {
    const chosen = Number(select.value);
    qaAuditPageSize = QA_AUDIT_PAGE_SIZES.includes(chosen) ? chosen : 25;
    qaWriteAuditPageSize(qaAuditPageSize);
    if (typeof state.auditPageSize === "number") state.auditPageSize = qaAuditPageSize;
    qaAuditPage = 1;
    qaLoadAuditPage(1).then(qaScrollPageBottom);
  });
}

function qaBindDeliveryPageSize() {
  const view = byId("view-deliveries");
  if (!view) return;

  if (byId("delivery-page-size")) {
    qaArrangePaginationFooter(
      "view-deliveries",
      "delivery-pagination",
    );
    return;
  }

  const footer = element("div", {
    className: "audit-footer qa-delivery-footer qa-pagination-footer",
    hidden: true,
  });
  const label = element("label");
  const caption = element("span", { text: t("Entries") });
  const select = element("select", {
    attributes: {
      id: "delivery-page-size",
      "aria-label": t("Delivery History entries per page"),
    },
  });

  for (const size of QA_DELIVERY_PAGE_SIZES) {
    select.append(
      element("option", {
        text: String(size),
        value: String(size),
      }),
    );
  }

  qaDeliveryPageSize = qaReadDeliveryPageSize();
  select.value = String(qaDeliveryPageSize);

  select.addEventListener("change", () => {
    const chosen = Number(select.value);
    qaDeliveryPageSize =
      QA_DELIVERY_PAGE_SIZES.includes(chosen) ? chosen : 25;
    qaWriteDeliveryPageSize(qaDeliveryPageSize);
    qaDeliveryPage = 1;
    qaLoadDeliveryPage(1).then(qaScrollPageBottom);
  });

  label.append(caption, select);
  footer.append(label);
  view.append(footer);

  qaArrangePaginationFooter(
    "view-deliveries",
    "delivery-pagination",
  );
}

function qaBindFooterTopShortcuts() {
  qaArrangePaginationFooter(
    "view-deliveries",
    "delivery-pagination",
  );
  qaArrangePaginationFooter(
    "view-audit",
    "audit-pagination",
  );
}

function qaBindBottomShortcuts() {
  for (const [viewId, pagerId] of [
    ["view-deliveries", "delivery-pagination"],
    ["view-audit", "audit-pagination"],
  ]) {
    const view = byId(viewId);
    const toolbar = view && view.querySelector(".section-toolbar");
    if (!toolbar || toolbar.querySelector(`[data-qa-bottom="${pagerId}"]`)) continue;

    const button = element("button", {
      className: "button secondary small",
      text: t("Bottom"),
      type: "button",
      attributes: {
        "data-qa-bottom": pagerId,
        "aria-label": t("Go to bottom pagination controls"),
      },
    });

    button.addEventListener("click", () => {
      qaScrollPageBottom();
    });

    toolbar.append(button);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  qaBindAuditPageSize();
  qaBindDeliveryPageSize();
  qaBindFooterTopShortcuts();
  qaBindBottomShortcuts();
});

window.addEventListener("pagehide", qaSaveWorkspaceCache);

function qaRefreshRouteChoiceAccessibility(select) {
  if (!select) return;

  for (const option of select.options) {
    option.setAttribute(
      "aria-label",
      option.selected ? t("{0}: included", option.textContent.trim()) : t("{0}: not included", option.textContent.trim()),
    );
  }
}

function qaRouteChoiceValues(select) {
  return new Set(
    [...select.selectedOptions].map(
      (option) => option.value,
    ),
  );
}

function qaApplyRouteChoiceValues(select, values) {
  for (const option of select.options) {
    option.selected = values.has(option.value);
  }

  qaRefreshRouteChoiceAccessibility(select);
}

function qaRouteChoiceOption(event) {
  return (
    event.target
    && event.target.tagName === "OPTION"
  )
    ? event.target
    : null;
}

function qaBindRouteChoiceList(selectId) {
  const select = byId(selectId);
  if (!select || select.dataset.qaSingleClick === "1") return;

  select.dataset.qaSingleClick = "1";

  let pointer = null;
  let suppressClick = false;

  select.addEventListener("mousedown", (event) => {
    const option = qaRouteChoiceOption(event);

    if (!option || event.button !== 0) {
      pointer = null;
      return;
    }

    /*
     * Keep the browser's normal modifier-assisted behavior.
     */
    if (
      event.ctrlKey
      || event.metaKey
      || event.shiftKey
    ) {
      pointer = null;
      suppressClick = false;
      return;
    }

    /*
     * Own the ordinary mouse path before the browser can collapse
     * the multiple selection to the option under the pointer.
     */
    event.preventDefault();

    suppressClick = true;
    select.focus({ preventScroll: true });

    const values = qaRouteChoiceValues(select);
    const options = [...select.options];
    const startIndex = options.indexOf(option);

    pointer = {
      option,
      startIndex,
      lastIndex: startIndex,
      selected: option.selected,
      values,
      dragged: false,
    };

    /*
     * When adding an option, show it immediately while the mouse
     * button is held. Existing selections remain untouched.
     *
     * A selected option remains selected until mouseup, when a
     * normal click removes only that option.
     */
    if (!option.selected) {
      const preview = new Set(values);
      preview.add(option.value);
      qaApplyRouteChoiceValues(select, preview);
    }
  });

  select.addEventListener("mousemove", (event) => {
    if (!pointer || !(event.buttons & 1)) return;

    const option = qaRouteChoiceOption(event);
    if (!option) return;

    const options = [...select.options];
    const currentIndex = options.indexOf(option);

    if (
      currentIndex < 0
      || currentIndex === pointer.lastIndex
    ) {
      return;
    }

    pointer.lastIndex = currentIndex;

    if (currentIndex !== pointer.startIndex) {
      pointer.dragged = true;
    }

    if (!pointer.dragged) return;

    /*
     * Dragging adds the complete range to the selection that existed
     * when the drag started. It never clears previously selected
     * options.
     */
    const values = new Set(pointer.values);
    const first = Math.min(
      pointer.startIndex,
      currentIndex,
    );
    const last = Math.max(
      pointer.startIndex,
      currentIndex,
    );

    for (let index = first; index <= last; index += 1) {
      const candidate = select.options[index];

      if (!candidate.disabled) {
        values.add(candidate.value);
      }
    }

    qaApplyRouteChoiceValues(select, values);
  });

  document.addEventListener("mouseup", (event) => {
    if (!pointer || event.button !== 0) return;

    const snapshot = pointer;
    pointer = null;

    if (!snapshot.dragged) {
      const values = new Set(snapshot.values);

      if (snapshot.selected) {
        values.delete(snapshot.option.value);
      } else {
        values.add(snapshot.option.value);
      }

      qaApplyRouteChoiceValues(select, values);
    } else {
      qaRefreshRouteChoiceAccessibility(select);
    }

    select.dispatchEvent(
      new Event("change", { bubbles: true }),
    );

    /*
     * A click follows mouseup. Keep suppression alive through that
     * click, then clear it on the next task.
     */
    window.setTimeout(() => {
      suppressClick = false;
    }, 0);
  });

  select.addEventListener("click", (event) => {
    if (!suppressClick) return;

    /*
     * Prevent a browser click default from changing the selection
     * after our mouseup handler finalized it.
     */
    event.preventDefault();
  });

  window.addEventListener("blur", () => {
    pointer = null;
    suppressClick = false;
  });

  select.addEventListener("change", () => {
    qaRefreshRouteChoiceAccessibility(select);
  });

  qaRefreshRouteChoiceAccessibility(select);
}

function qaAddSelectActions(selectId) {
  const select = byId(selectId);
  if (!select || select.dataset.qaActions === "1") return;
  select.dataset.qaActions = "1";

  const actions = element("div", { className: "qa-select-actions" });
  const all = element("button", {
    className: "text-button",
    text: t("Select all"),
    type: "button",
  });
  const clear = element("button", {
    className: "text-button",
    text: t("Clear"),
    type: "button",
  });

  all.addEventListener("click", () => {
    for (const option of select.options) {
      if (!option.disabled) option.selected = true;
    }
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

  clear.addEventListener("click", () => {
    for (const option of select.options) option.selected = false;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

  actions.append(all, clear);
  select.parentElement.append(actions);
}

function qaAddCounter(inputId, maximum) {
  const input = byId(inputId);
  if (!input || input.dataset.qaCounter === "1") return;
  input.dataset.qaCounter = "1";
  input.maxLength = maximum;
  const counter = element("small", { className: "qa-char-count" });
  const update = () => {
    const length = input.value.length;
    counter.textContent = `${length}/${maximum}`;
    input.setCustomValidity(length > maximum ? t(`Maximum ${maximum} characters.`) : "");
  };
  input.addEventListener("input", update);
  input.parentElement.append(counter);
  update();
}

const qaOriginalOpenRoute = openRoute;
openRoute = function openRouteWithChoiceState(id = "") {
  qaOriginalOpenRoute(id);

  qaRefreshRouteChoiceAccessibility(
    byId("route-severities"),
  );
  qaRefreshRouteChoiceAccessibility(
    byId("route-statuses"),
  );
};

document.addEventListener("DOMContentLoaded", () => {
  qaAddCounter("preview-event-title", 256);
  qaAddCounter("preview-message", 4000);
  qaAddCounter("user-name", 64);

  for (const id of [
    "route-severities",
    "route-statuses",
  ]) {
    qaAddSelectActions(id);
    qaBindRouteChoiceList(id);
  }
  // Same click-to-toggle list for Event API token integrations (no Ctrl+click).
  qaBindRouteChoiceList("token-sources");
});

const qaOriginalOpenToken = openToken;
openToken = function openTokenWithChoiceState() {
  qaOriginalOpenToken();
  qaRefreshRouteChoiceAccessibility(byId("token-sources"));
};

/* Nowlert 3.1.0 empty-state icon restoration */
(() => {
  const ICON_PATH = "/ui/brand/nowlert-owl-v3.1.0.png";

  function restoreEmptyStateIcons(root = document) {
    const candidates = root.querySelectorAll('.empty-state, .empty-panel, .fallback-product-mark');
    candidates.forEach((node) => {
      if (node.querySelector('.empty-state-icon')) return;
      const icon = document.createElement('div');
      icon.className = 'empty-state-icon';
      const img = document.createElement('img');
      img.src = ICON_PATH;
      img.alt = t('Nowlert');
      icon.appendChild(img);
      node.insertBefore(icon, node.firstChild);
    });
  }

  function run() {
    restoreEmptyStateIcons(document);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run, { once: true });
  } else {
    run();
  }

  let pending = false;
  const observer = new MutationObserver(() => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      run();
    });
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();



/* Preserve the Stage-approved Delivery History badge cleanup. */
function qaNormalizeDeliveryBadges() {
  for (
    const meta
    of document.querySelectorAll("#delivery-list .resource-meta")
  ) {
    const seen = new Set();

    // Duplicates are found by the value each badge shows (data-badge-key),
    // never by its translated words; an empty value ("level:") is dropped.
    for (const item of [...meta.querySelectorAll(".badge[data-badge-key]")]) {
      const key = item.dataset.badgeKey;
      if (key.endsWith(":") || seen.has(key)) {
        item.remove();
        continue;
      }
      seen.add(key);
    }
  }
}

const qaBadgeOriginalRenderDeliveries = renderDeliveries;
renderDeliveries = function renderDeliveriesWithoutDuplicateBadges() {
  qaBadgeOriginalRenderDeliveries();
  qaNormalizeDeliveryBadges();
};

const qaBadgeOriginalLoadDeliveryPage = qaLoadDeliveryPage;
qaLoadDeliveryPage = async function qaLoadDeliveryPageWithoutDuplicateBadges(
  page,
) {
  await qaBadgeOriginalLoadDeliveryPage(page);
  qaNormalizeDeliveryBadges();
};

/* Discord destination presentation selector. */
function qaApplyDiscordMessageStyle() {
  const settings = byId("destination-settings");
  const checkbox = settings && settings.querySelector(
    'input[data-field="components_v2"]',
  );
  if (!checkbox) return;

  const field = checkbox.closest("label");
  if (!field) return;

  const select = element("select", {
    attributes: {
      "aria-label": t("Message style"),
    },
  });
  select.append(
    element("option", { value: "modern", text: t("Modern Card") }),
    element("option", { value: "classic", text: t("Classic Card") }),
  );
  select.value = checkbox.checked ? "modern" : "classic";
  select.addEventListener("change", () => {
    checkbox.checked = select.value === "modern";
  });

  checkbox.hidden = true;
  checkbox.setAttribute("aria-hidden", "true");
  field.className = "";
  field.replaceChildren(
    element("span", { text: t("Message style") }),
    select,
    element("small", {
      text: t("Modern Card uses responsive structured sections; Classic Card uses the traditional Discord embed layout."),
    }),
    checkbox,
  );

  const help = byId("destination-help");
  if (help) {
    help.textContent = t("Choose how Nowlert notifications are presented in Discord.");
  }
}

const qaMessageStyleOriginalRenderDestinationFields = renderDestinationFields;
renderDestinationFields = function renderDestinationFieldsWithMessageStyle(settings = {}) {
  qaMessageStyleOriginalRenderDestinationFields(settings);
  qaApplyDiscordMessageStyle();
};
