"use strict";

const EMAIL_ACTIVITY_REFRESH_MS = 30_000;

function emailProviderLink(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch (_error) {
    return "";
  }
}

function emailInitialTab() {
  const requested = new URLSearchParams(window.location.search).get("emailTab");
  return ["rules", "groups", "mailboxes", "activity"].includes(requested) ? requested : "rules";
}

const emailAlertsState = {
  tab: emailInitialTab(),
  loading: false,
  loadingTabs: new Set(),
  loadedTabs: new Set(),
  pendingResources: new Map(),
  loaded: false,
  activityRefreshing: false,
  activityNeedsRender: false,
  activityFilter: "all",
  activitySearch: "",
  // How many Activity cards show; "Show more" adds a page.
  activityLimit: 50,
  overview: null,
  groups: [],
  rules: [],
  mailboxes: [],
  providers: {},
  activity: { messages: [], processing: [] },
  // Raised when the account changes: a load started before it is dropped.
  generation: 0,
};

// Sign-out and sign-in: nothing of the previous account's rules, groups,
// mailboxes or activity stays, and the next visit loads them again.
function emailResetAccount() {
  Object.assign(emailAlertsState, {
    // The tab the address asks for (none after a sign-out).
    tab: emailInitialTab(),
    loading: false,
    loadingTabs: new Set(),
    loadedTabs: new Set(),
    pendingResources: new Map(),
    loaded: false,
    activityRefreshing: false,
    activityNeedsRender: false,
    activityFilter: "all",
    activitySearch: "",
    activityLimit: 50,
    overview: null,
    groups: [],
    rules: [],
    mailboxes: [],
    providers: {},
    activity: { messages: [], processing: [] },
    generation: emailAlertsState.generation + 1,
  });
  byId("email-alerts-root")?.replaceChildren();
}
document.addEventListener("nowlert:account-reset", emailResetAccount);

const EMAIL_CLASSIFICATIONS = [
  ["urgent", t("Urgent")],
  ["warning", t("Warning")],
  ["information", t("Information")],
  ["ignore", t("Ignore")],
];

const EMAIL_RULE_FIELDS = [
  ["sender", t("Sender")],
  ["sender_domain", t("Sender domain")],
  ["recipient", t("Recipient")],
  ["subject", t("Subject")],
  ["body", t("Body")],
  ["mailbox", t("Mailbox")],
];

const EMAIL_RULE_OPERATORS = [
  ["equals", t("Equals")],
  ["contains", t("Contains")],
  ["starts_with", t("Starts with")],
  ["ends_with", t("Ends with")],
];

function emailOption(value, label) {
  return element("option", { value, text: label });
}

function emailInvalidateOtherTabs() {
  for (const tab of emailAlertsState.loadedTabs) {
    if (tab !== emailAlertsState.tab) emailAlertsState.loadedTabs.delete(tab);
  }
}

function emailBadge(label, tone = "") {
  return element("span", {
    className: `email-badge ${tone}`.trim(),
    text: label,
  });
}

function emailGroupStatus(enabled) {
  const status = element("span", {
    className: `ops-config-status ${enabled ? "is-healthy" : "is-neutral"} email-group-card-status`,
  });
  status.append(
    element("i", { className: "ops-config-status-dot", attributes: { "aria-hidden": "true" } }),
    document.createTextNode(enabled ? t("Active") : t("Disabled")),
  );
  return status;
}

function emailGroupsTitleIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "email-groups-title-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
    "M22 21v-2a4 4 0 0 0-3-3.87",
    "M16 3.13a4 4 0 0 1 0 7.75",
  ]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function emailGroupContentIcon(name, className = "email-group-stat-icon") {
  const paths = {
    rules: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6", "M8 13h8", "M8 17h8"],
    mailboxes: ["M3 6.5h18v11H3z", "m3.5 7 8.5 6.5L20.5 7"],
    activity: ["M22 12h-4l-3 9L9 3l-3 9H2"],
    active: ["M5 4v16l14-8z"],
    quiet: ["M12 8v4l3 2", "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z"],
    edit: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"],
    disable: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z", "m4.9 4.9 14.2 14.2"],
    enable: ["M5 4v16l14-8z"],
    delete: ["M3 6h18", "M8 6V4h8v2", "m19 6-1 14H6L5 6", "M10 11v5", "M14 11v5"],
  };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of paths[name] || []) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function emailGroupDetail(icon, label, value) {
  return element("div", { className: "email-group-detail" }, [
    emailGroupContentIcon(icon),
    element("span", { className: "email-group-detail-label", text: label }),
    element("span", { className: "email-group-detail-value", text: value }),
  ]);
}

function emailGroupActionButton(label, icon, action, id, style = "secondary") {
  return element("button", {
    className: `button small ${style} email-group-action`,
    type: "button",
    dataset: { emailAction: action, id },
  }, [
    emailGroupContentIcon(icon, "email-group-action-icon"),
    element("span", { text: label }),
  ]);
}

function emailClassificationBadge(value) {
  return emailBadge(emailClassificationLabel(value), `classification-${value || "none"}`);
}

function emailClassificationLabel(value) {
  return EMAIL_CLASSIFICATIONS.find(([key]) => key === value)?.[1]
    || t("Unclassified");
}

function emailConnectionBadge(value, enabled = true) {
  if (!enabled) return emailBadge(t("Disabled"), "state-disabled");
  const labels = {
    healthy: t("Healthy"),
    connecting: t("Connecting"),
    degraded: t("Degraded"),
    error: t("Error"),
    disconnected: t("Disconnected"),
  };
  return emailBadge(labels[value] || t("Disconnected"), `state-${value || "disconnected"}`);
}

function emailGroupName(id) {
  return emailAlertsState.groups.find((item) => item.id === id)?.name || t("Unknown group");
}

function emailMailboxName(id) {
  const item = emailAlertsState.mailboxes.find((mailbox) => mailbox.id === id);
  return item ? (item.name || item.address) : t("Unknown mailbox");
}

function emailRuleName(id) {
  return emailAlertsState.rules.find((item) => item.id === id)?.name || t("Unknown rule");
}

function emailSetTab(tab) {
  if (!["rules", "groups", "mailboxes", "activity"].includes(tab)) {
    tab = "rules";
  }
  emailAlertsState.tab = tab;
  const currentUrl = new URL(window.location.href);
  currentUrl.searchParams.set("emailTab", tab);
  window.history.replaceState({ ...window.history.state, nowlertEmailTab: tab }, "", currentUrl);
  for (const button of document.querySelectorAll("[data-email-tab]")) {
    const active = button.dataset.emailTab === tab;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  emailRender();
  void emailLoad();
  if (tab === "activity") void emailRefreshActivity();
}

function emailSyncNavigation(view) {
  const group = byId("email-alerts-nav-group");
  const toggle = byId("email-alerts-nav");
  const submenu = byId("email-alerts-subnav");
  if (!group || !toggle || !submenu) return;
  const active = view === "email-alerts";
  group.classList.toggle("expanded", active);
  submenu.hidden = !active;
  toggle.setAttribute("aria-expanded", String(active));
  toggle.classList.toggle("active", active);
  if (active) toggle.setAttribute("aria-current", "page");
  else toggle.removeAttribute("aria-current");
  for (const item of submenu.querySelectorAll("[data-email-tab]")) {
    const selected = active && item.dataset.emailTab === emailAlertsState.tab;
    item.classList.toggle("active", selected);
    if (selected) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
}

function emailToggleNavigation() {
  const toggle = byId("email-alerts-nav");
  const group = byId("email-alerts-nav-group");
  const submenu = byId("email-alerts-subnav");
  if (!toggle || !group || !submenu) return;
  const expanded = toggle.getAttribute("aria-expanded") !== "true";
  if (expanded && byId("app-shell")?.classList.contains("sidebar-collapsed")) {
    setSidebarCollapsed(false);
  }
  toggle.setAttribute("aria-expanded", String(expanded));
  group.classList.toggle("expanded", expanded);
  submenu.hidden = !expanded;
}

async function emailLoad(force = false) {
  const tab = emailAlertsState.tab;
  if (emailAlertsState.loadingTabs.has(tab)) return;
  if (force) emailInvalidateOtherTabs();
  if (emailAlertsState.loadedTabs.has(tab) && !force) {
    emailRender();
    return;
  }
  const resourcesByTab = {
    rules: ["overview", "groups", "rules"],
    groups: ["groups", "rules"],
    mailboxes: ["mailboxes", "providers"],
    activity: ["groups", "rules", "mailboxes", "activity"],
  };
  const resources = {
    overview: ["/email-overview", (value) => { emailAlertsState.overview = value.overview || {}; }],
    groups: ["/email-groups", (value) => { emailAlertsState.groups = value.groups || []; }],
    rules: ["/email-rules", (value) => { emailAlertsState.rules = value.rules || []; }],
    mailboxes: ["/email-mailboxes", (value) => { emailAlertsState.mailboxes = value.mailboxes || []; }],
    providers: ["/email-mailbox-providers", (value) => { emailAlertsState.providers = value.providers || {}; }],
    activity: ["/email-activity", (value) => { emailAlertsState.activity = value || { messages: [], processing: [] }; }],
  };
  const generation = emailAlertsState.generation;
  const loadResource = (name) => {
    if (!emailAlertsState.pendingResources.has(name)) {
      const [path] = resources[name];
      const pending = (name === "providers"
        ? request("/email-mailbox-providers")
        : request(path)).finally(() => {
        if (emailAlertsState.pendingResources.get(name) === pending) emailAlertsState.pendingResources.delete(name);
      });
      emailAlertsState.pendingResources.set(name, pending);
    }
    return emailAlertsState.pendingResources.get(name);
  };

  emailAlertsState.loadingTabs.add(tab);
  emailAlertsState.loading = true;
  emailRender();
  byId("email-alerts-loading").hidden = false;
  byId("email-alerts-error").hidden = true;
  try {
    const names = resourcesByTab[tab] || resourcesByTab.rules;
    const values = await Promise.all(names.map(loadResource));
    // Another account signed in meanwhile: these are not its data.
    if (generation !== emailAlertsState.generation) return;
    names.forEach((name, index) => resources[name][1](values[index]));
    emailAlertsState.loadedTabs.add(tab);
    emailAlertsState.loaded = true;
    if (emailAlertsState.tab === tab) emailRender();
  } catch (error) {
    if (generation !== emailAlertsState.generation) return;
    const box = byId("email-alerts-error");
    box.textContent = error instanceof APIError && error.status === 429
      ? t("Email Alerts is temporarily rate limited after repeated refreshes. Wait up to one minute, then refresh once.")
      : uiErrorMessage(error, t("Email Alerts could not be loaded."));
    box.hidden = false;
  } finally {
    if (generation === emailAlertsState.generation) {
      emailAlertsState.loadingTabs.delete(tab);
      emailAlertsState.loading = emailAlertsState.loadingTabs.size > 0;
      byId("email-alerts-loading").hidden = !emailAlertsState.loading;
    }
  }
}

async function emailRefreshActivity() {
  if (
    !emailAlertsState.loadedTabs.has("activity")
    || emailAlertsState.loadingTabs.has("activity")
    || emailAlertsState.activityRefreshing
    || state.currentView !== "email-alerts"
    || emailAlertsState.tab !== "activity"
    || document.hidden
  ) return;

  emailAlertsState.activityRefreshing = true;
  const generation = emailAlertsState.generation;
  try {
    const activity = await request("/email-activity");
    if (generation !== emailAlertsState.generation) return;
    const latestActivity = activity || { messages: [], processing: [] };
    const changed = JSON.stringify(latestActivity) !== JSON.stringify(emailAlertsState.activity);
    emailAlertsState.activity = latestActivity;
    const root = byId("email-alerts-root");
    const userIsInteractingWithActivity = root?.contains(document.activeElement);
    if (userIsInteractingWithActivity) {
      if (changed) emailAlertsState.activityNeedsRender = true;
    } else if (changed || emailAlertsState.activityNeedsRender) {
      emailAlertsState.activityNeedsRender = false;
      emailRender();
    }
  } catch (_error) {
    // Keep the last successful Activity data visible during transient API errors.
  } finally {
    if (generation === emailAlertsState.generation) emailAlertsState.activityRefreshing = false;
  }
}

function emailRender() {
  emailSyncRulesHeader();
  const root = byId("email-alerts-root");
  if (!root) return;
  if (!emailAlertsState.loadedTabs.has(emailAlertsState.tab)) {
    const labels = {
      rules: t("Loading Email Alert rules…"),
      groups: t("Loading Email Alert groups…"),
      mailboxes: t("Loading mailboxes…"),
      activity: t("Loading Email Alert activity…"),
    };
    root.replaceChildren(element("div", {
      className: "email-tab-loading",
      attributes: { role: "status" },
      text: labels[emailAlertsState.tab] || t("Loading Email Alerts…"),
    }));
    return;
  }
  const renderers = {
    rules: emailRenderRules,
    groups: emailRenderGroupsSection,
    mailboxes: emailRenderMailboxes,
    activity: emailRenderActivity,
  };
  root.replaceChildren(renderers[emailAlertsState.tab]());
  if (emailAlertsState.tab === "rules") {
    window.requestAnimationFrame(emailAlignRulesActionsHeading);
  }
}

function emailAlignRulesActionsHeading() {
  const table = document.querySelector("#view-email-alerts .email-rules-table");
  const heading = table?.querySelector(".email-rule-actions-heading");
  const edit = table?.querySelector(".email-rule-action-edit");
  const cell = heading?.closest("th");
  if (!heading || !edit || !cell) return;

  const cellRect = cell.getBoundingClientRect();
  const headingRect = heading.getBoundingClientRect();
  const editRect = edit.getBoundingClientRect();
  if (!cellRect.width || !editRect.width) return;
  const left = editRect.left + editRect.width / 2 - cellRect.left - headingRect.width / 2;
  heading.style.setProperty("--email-rule-actions-heading-left", `${Math.max(0, left)}px`);
}

window.addEventListener("resize", () => {
  if (emailAlertsState.tab === "rules") {
    window.requestAnimationFrame(emailAlignRulesActionsHeading);
  }
});

function emailSyncRulesHeader() {
  const primaryAction = byId("email-primary-action");
  const subtitle = byId("email-alerts-subtitle");
  const rulesActive = emailAlertsState.tab === "rules";
  const groupsActive = emailAlertsState.tab === "groups";
  const mailboxesActive = emailAlertsState.tab === "mailboxes";
  if (primaryAction) {
    primaryAction.hidden = !rulesActive && !groupsActive && !mailboxesActive;
    primaryAction.disabled = rulesActive && emailAlertsState.groups.length === 0;
    primaryAction.dataset.emailAction = mailboxesActive
      ? "new-mailbox"
      : groupsActive
        ? "new-group"
        : "new-rule";
    primaryAction.textContent = mailboxesActive
      ? t("+ Connect mailbox")
      : groupsActive
        ? t("+ Add group")
        : t("+ Add rule");
    primaryAction.title = mailboxesActive
      ? t("Connect Email Alert mailbox")
      : groupsActive
        ? t("Add Email Alert group")
        : emailAlertsState.groups.length
          ? t("Add Email Alert rule")
          : t("Add a group before creating a rule");
  }
  if (subtitle) subtitle.hidden = rulesActive;
}

function emailMetric(label, value, copy) {
  return element("article", { className: "email-metric-card" }, [
    element("span", { text: label }),
    element("strong", { text: value }),
    element("small", { text: copy }),
  ]);
}

function emailRenderGroups() {
  const container = element("div", { className: "email-card-grid email-groups-grid" });
  if (!emailAlertsState.groups.length) {
    empty(container, t("No Email Alert groups"), t("Groups organise related rules and control the quiet window for repeated email alerts."));
    return container;
  }
  for (const group of emailAlertsState.groups) {
    const rules = emailAlertsState.rules.filter((rule) => rule.group_id === group.id);
    const enabledRules = rules.filter((rule) => rule.enabled).length;
    const quietWindow = group.quiet_window_seconds
      ? t("{0} min", formatNumber(Math.round(group.quiet_window_seconds / 60)))
      : t("Off");
    const actions = element("div", { className: "email-card-actions email-group-card-actions" }, [
      emailGroupActionButton(t("Edit"), "edit", "edit-group", group.id),
      emailGroupActionButton(group.enabled ? t("Disable") : t("Enable"), group.enabled ? "disable" : "enable", "toggle-group", group.id),
      emailGroupActionButton(t("Delete"), "delete", "delete-group", group.id, "danger"),
    ]);
    container.append(
      element("article", { className: "panel email-resource-card email-group-card" }, [
        element("div", { className: "email-group-card-heading" }, [
          element("h3", { text: group.name }),
          emailGroupStatus(group.enabled),
        ]),
        element("div", { className: "email-group-card-divider", attributes: { "aria-hidden": "true" } }),
        element("div", { className: "email-group-details" }, [
          emailGroupDetail("rules", t("Rules"), rules.length),
          emailGroupDetail("active", t("Active"), enabledRules),
          emailGroupDetail("quiet", t("Quiet window"), quietWindow),
        ]),
        actions,
      ]),
    );
  }
  return container;
}

// Each condition reads as one whole sentence, so every language can order
// the words its own way; the value is the user's text and stays as typed.
const EMAIL_CONDITION_SENTENCES = {
  "sender:equals": (value) => t("Sender equals “{0}”", value),
  "sender:contains": (value) => t("Sender contains “{0}”", value),
  "sender:starts_with": (value) => t("Sender starts with “{0}”", value),
  "sender:ends_with": (value) => t("Sender ends with “{0}”", value),
  "sender_domain:equals": (value) => t("Sender domain equals “{0}”", value),
  "sender_domain:contains": (value) => t("Sender domain contains “{0}”", value),
  "sender_domain:starts_with": (value) => t("Sender domain starts with “{0}”", value),
  "sender_domain:ends_with": (value) => t("Sender domain ends with “{0}”", value),
  "recipient:equals": (value) => t("Recipient equals “{0}”", value),
  "recipient:contains": (value) => t("Recipient contains “{0}”", value),
  "recipient:starts_with": (value) => t("Recipient starts with “{0}”", value),
  "recipient:ends_with": (value) => t("Recipient ends with “{0}”", value),
  "subject:equals": (value) => t("Subject equals “{0}”", value),
  "subject:contains": (value) => t("Subject contains “{0}”", value),
  "subject:starts_with": (value) => t("Subject starts with “{0}”", value),
  "subject:ends_with": (value) => t("Subject ends with “{0}”", value),
  "body:equals": (value) => t("Body equals “{0}”", value),
  "body:contains": (value) => t("Body contains “{0}”", value),
  "body:starts_with": (value) => t("Body starts with “{0}”", value),
  "body:ends_with": (value) => t("Body ends with “{0}”", value),
  "mailbox:equals": (value) => t("Mailbox equals “{0}”", value),
  "mailbox:contains": (value) => t("Mailbox contains “{0}”", value),
  "mailbox:starts_with": (value) => t("Mailbox starts with “{0}”", value),
  "mailbox:ends_with": (value) => t("Mailbox ends with “{0}”", value),
};

function emailConditionSummary(condition) {
  const value = String(condition.value ?? "");
  const sentence = EMAIL_CONDITION_SENTENCES[`${condition.field}:${condition.operator}`];
  if (sentence) return sentence(value);
  return `${condition.field} ${condition.operator} “${value}”`;
}

function emailRenderRuleTable() {
  const panel = element("div", { className: "table-panel email-table-panel email-rules-panel" });
  if (!emailAlertsState.rules.length) {
    // Add rule stays disabled until a group exists; the empty state says why
    // and offers the step that comes first.
    if (!emailAlertsState.groups.length) {
      empty(panel, t("No Email Alert rules"), t("Every rule belongs to a group. Add a group first, then add rules to it."));
      const groups = element("button", { className: "button primary small email-empty-add-group", type: "button", text: t("+ Add group") });
      groups.addEventListener("click", () => emailOpenGroup());
      panel.querySelector(".empty-state")?.append(groups);
      return panel;
    }
    empty(panel, t("No Email Alert rules"), t("Create a rule to classify mailbox messages as Urgent, Warning, Information, or Ignore."));
    return panel;
  }
  const table = element("table", { className: "email-rules-table" });
  const head = element("thead");
  const headRow = element("tr");
  const columns = [["rule", t("RULE")], ["group", t("GROUP")], ["classification", t("CLASSIFICATION")], ["match", t("MATCH")], ["conditions", t("CONDITIONS")], ["priority", t("PRIORITY")], ["status", t("STATUS")], ["actions", t("ACTIONS")]];
  for (const [key, label] of columns) {
    headRow.append(element("th", {}, [
      key === "actions"
        ? element("span", { className: "email-rule-actions-heading", text: label })
        : element("span", { text: label }),
    ]));
  }
  head.append(headRow);
  const body = element("tbody");
  for (const rule of emailAlertsState.rules) {
    const row = element("tr", { dataset: { emailRuleId: rule.id } });
    row.append(
      element("td", {}, [element("strong", { text: rule.name })]),
      element("td", { text: emailGroupName(rule.group_id) }),
      element("td", {}, [emailClassificationBadge(rule.classification)]),
      element("td", { text: rule.match_mode === "all" ? t("All (AND)") : t("Any (OR)") }),
      element("td", {}, [
        element("div", { className: "email-condition-summary" },
          rule.conditions.map((condition) => element("span", { text: emailConditionSummary(condition) })),
        ),
      ]),
      element("td", { text: rule.priority }),
      element("td", {}, [emailBadge(rule.enabled ? t("Active") : t("Disabled"), `${rule.enabled ? "state-healthy" : "state-disabled"} email-rule-status`)]),
      element("td", {}, [
        element("div", { className: "row-actions email-row-actions email-rule-actions" }, [
          element("button", { className: "button small primary email-rule-action email-rule-action-edit", text: t("Edit"), type: "button", dataset: { emailAction: "edit-rule", id: rule.id } }),
          element("button", { className: "button small secondary email-rule-action email-rule-action-toggle", text: rule.enabled ? t("Disable") : t("Enable"), type: "button", dataset: { emailAction: "toggle-rule", id: rule.id } }),
          element("button", { className: "button small danger email-rule-action email-rule-action-delete", text: t("Delete"), type: "button", dataset: { emailAction: "delete-rule", id: rule.id } }),
        ]),
      ]),
    );
    body.append(row);
  }
  table.append(head, body);
  panel.append(element("div", { className: "table-scroll" }, [table]));
  return panel;
}

function emailUpdateRuleRow(id, enabled) {
  const row = [...document.querySelectorAll("[data-email-rule-id]")]
    .find((candidate) => candidate.dataset.emailRuleId === id);
  if (!row) return;
  const status = row.querySelector(".email-rule-status");
  if (status) {
    status.replaceWith(emailBadge(
      enabled ? t("Active") : t("Disabled"),
      `${enabled ? "state-healthy" : "state-disabled"} email-rule-status`,
    ));
  }
  const toggle = row.querySelector(".email-rule-action-toggle");
  if (toggle) toggle.textContent = enabled ? t("Disable") : t("Enable");
}

function emailRenderGroupsSection() {
  return element("div", { className: "email-workspace-stack" }, [
    element("article", { className: "panel email-panel email-config-panel email-groups-panel" }, [
      element("div", { className: "panel-heading" }, [
        element("div", {}, [
          element("div", { className: "email-groups-title" }, [
            emailGroupsTitleIcon(),
            element("h3", { text: t("Groups") }),
          ]),
        ]),
      ]),
      emailRenderGroups(),
    ]),
  ]);
}

// The cards above the rules table count the enabled rules of each
// classification, so they agree with the table below them.
function emailEnabledRuleCounts(rules) {
  const counts = {};
  for (const rule of Array.isArray(rules) ? rules : []) {
    if (!rule || !rule.enabled) continue;
    counts[rule.classification] = (counts[rule.classification] || 0) + 1;
  }
  return counts;
}

// Whole sentences: a rule name or a severity may be missing, and an inserted
// fragment such as "the new severity" cannot take the right grammar in
// every language.
// Readable labels of the processing actions the server records
// (email_alert_pipeline.py); an action is never shown as its raw code.
const EMAIL_ACTION_LABELS = {
  delivered: t("Delivered"),
  duplicate: t("Duplicate"),
  error: t("Error"),
  ignored: t("Ignored"),
  promoted: t("Promoted"),
  reprocessed: t("Reprocessed"),
  routed: t("Routed"),
  suppressed: t("Suppressed"),
};

// Readable labels of the processing reasons the server records.
const EMAIL_REASON_LABELS = {
  already_processed: t("Already processed"),
  classification_ignore: t("Matched an Ignore rule"),
  destination_disabled: t("Destination disabled"),
  message_content_unavailable: t("Message content unavailable"),
  no_matching_route: t("No route to a destination"),
  no_matching_rule: t("No matching rule"),
  processing_exception: t("Processing error"),
  quiet_window: t("Suppressed by the quiet window"),
};

function emailSeverityChangedMessage(name, classification) {
  const severity = classification ? capitalize(classification) : "";
  if (name && severity) return t("Rule “{0}” updated. Future matches use {1}.", name, severity);
  if (name) return t("Rule “{0}” updated. Future matches use the new severity.", name);
  if (severity) return t("Rule updated. Future matches use {0}.", severity);
  return t("Rule updated. Future matches use the new severity.");
}

function emailEnabledRuleCaption(count) {
  return tPlural("enabled rule|enabled rules", Number(count));
}

function emailRefreshRuleCounts() {
  const counts = emailEnabledRuleCounts(emailAlertsState.rules);
  for (const card of document.querySelectorAll("[data-email-rule-count]")) {
    const count = counts[card.dataset.emailRuleCount] || 0;
    const value = card.querySelector("strong");
    const caption = card.querySelector(".email-classification-caption");
    if (value) value.textContent = formatNumber(count);
    if (caption) caption.textContent = emailEnabledRuleCaption(count);
  }
}

function emailRenderRules() {
  const counts = emailEnabledRuleCounts(emailAlertsState.rules);
  const classificationRows = element("div", { className: "email-classification-grid" });
  for (const [key] of EMAIL_CLASSIFICATIONS) {
    classificationRows.append(
      element("div", { className: "email-classification-card", dataset: { emailRuleCount: key } }, [
        element("span", {
          className: `email-classification-indicator classification-${key}`,
          attributes: { "aria-hidden": "true" },
        }),
        element("div", { className: "email-classification-copy" }, [
          element("strong", { text: counts[key] || 0 }),
          element("span", { className: "email-classification-label", text: emailClassificationLabel(key) }),
          element("small", { className: "email-classification-caption", text: emailEnabledRuleCaption(counts[key] || 0) }),
        ]),
      ]),
    );
  }

  return element("div", { className: "email-workspace-stack" }, [
    classificationRows,
    emailRenderRuleTable(),
  ]);
}

function emailProviderLabel(provider) {
  return {
    gmail: t("Gmail"),
    microsoft_365: t("Microsoft 365"),
    imap: t("IMAP / IMAPS"),
  }[provider] || provider;
}

function emailProviderConfigured(provider) {
  if (provider === "imap") return true;
  return emailAlertsState.providers?.[provider]?.configured === true;
}

// Why an OAuth provider is off: the deployment named a credential file that
// Nowlert could not read (the server never sends the path or contents).
function emailProviderCredentialUnreadable(provider) {
  return emailAlertsState.providers?.[provider]?.issue === "credential_file_unreadable";
}

function emailProviderUnavailableText(provider) {
  return emailProviderCredentialUnreadable(provider)
    ? t("{0} OAuth is off because its credential file could not be read on this Nowlert instance. An administrator must fix the deployment.", emailProviderLabel(provider))
    : t("{0} OAuth is not configured on this Nowlert instance", emailProviderLabel(provider));
}

function emailDefaultMailboxProvider() {
  if (emailProviderConfigured("gmail")) return "gmail";
  if (emailProviderConfigured("microsoft_365")) return "microsoft_365";
  return "imap";
}

function emailMailboxConnectButton(provider, label, primary = false) {
  const configured = emailProviderConfigured(provider);
  return element("button", {
    className: `button ${primary ? "primary" : "secondary"}`,
    text: label,
    type: "button",
    dataset: {
      emailAction: "new-mailbox",
      provider,
    },
    disabled: !configured,
    attributes: {
      title: configured
        ? t("Connect {0}", emailProviderLabel(provider))
        : emailProviderUnavailableText(provider),
    },
  });
}

function emailMailboxEmptyState(compact = false) {
  return element("div", {
    className: `empty-state email-mailbox-connect-empty${compact ? " compact" : ""}`,
  }, [
    element("strong", { text: t("No mailboxes connected") }),
    element("span", {
      text: t("Connect a mailbox so Nowlert can synchronize alert metadata and classify incoming messages."),
    }),
    element("div", { className: "email-mailbox-connect-actions" }, [
      emailMailboxConnectButton("gmail", t("Connect Gmail"), true),
      emailMailboxConnectButton("microsoft_365", t("Connect Microsoft 365")),
      emailMailboxConnectButton("imap", t("Connect IMAP / IMAPS")),
    ]),
    (
      emailProviderConfigured("gmail") && emailProviderConfigured("microsoft_365")
        ? null
        : element("small", {
            className: "email-mailbox-provider-status",
            text: t("OAuth providers are enabled once the Nowlert administrator configures the instance application credentials."),
          })
    ),
  ]);
}

function emailMailboxSharingIcon() {
  const wrapper = element("span", {
    className: "destination-share-icon",
    attributes: { "aria-hidden": "true" },
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("aria-hidden", "true");
  for (const [cx, cy] of [[18, 5], [6, 12], [18, 19]]) {
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", cx);
    circle.setAttribute("cy", cy);
    circle.setAttribute("r", "2");
    svg.append(circle);
  }
  const links = document.createElementNS("http://www.w3.org/2000/svg", "path");
  links.setAttribute("d", "m8 11 8-5M8 13l8 5");
  svg.append(links);
  wrapper.append(svg);
  return wrapper;
}

function emailMailboxProviderIcon(provider) {
  const normalized = ["gmail", "imap", "microsoft_365"].includes(provider) ? provider : "imap";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "email-mailbox-provider-svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  if (normalized === "gmail") {
    const segments = [
      ["M4 7v11", "#4285f4"],
      ["M4 7l8 6", "#ea4335"],
      ["M12 13l8-6", "#fbbc04"],
      ["M20 7v11", "#34a853"],
    ];
    for (const [d, color] of segments) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", "2.8");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      svg.append(path);
    }
  } else if (normalized === "microsoft_365") {
    const colors = ["#f35325", "#81bc06", "#05a6f0", "#ffba08"];
    [[3, 3], [13, 3], [3, 13], [13, 13]].forEach(([x, y], index) => {
      const tile = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      tile.setAttribute("x", String(x));
      tile.setAttribute("y", String(y));
      tile.setAttribute("width", "8");
      tile.setAttribute("height", "8");
      tile.setAttribute("fill", colors[index]);
      svg.append(tile);
    });
  } else {
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const paths = ["M3 6.5h18v11H3z", "m3.5 7 8.5 6.5L20.5 7"];
    for (const d of paths) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
  }
  return element("span", {
    className: `email-mailbox-provider-icon is-${normalized}`,
    attributes: { "aria-label": emailProviderLabel(normalized), role: "img" },
  }, [svg]);
}

function emailMailboxMetricIcon(type) {
  const shapes = {
    mailboxes: ["M3 6.5h18v11H3z", "m3.5 7 8.5 6.5L20.5 7"],
    healthy: ["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z", "m8 12 2.5 2.5L16.5 9"],
    attention: ["M12 3 22 20H2L12 3Z", "M12 9v4", "M12 16.5h.01"],
    shared: ["M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20", "M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z", "M17 4.3a3.5 3.5 0 0 1 0 6.8", "M20 20v-1.5a3.5 3.5 0 0 0-2.5-3.35"],
  };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "email-mailbox-metric-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of shapes[type] || []) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return element("span", { className: `email-mailbox-metric-icon-wrap is-${type}` }, [svg]);
}

function emailRenderMailboxCards() {
  const container = element("div", { className: "email-card-grid email-mailboxes-grid" });
  if (!emailAlertsState.mailboxes.length) {
    container.classList.add("email-mailbox-connect-grid");
    container.replaceChildren(emailMailboxEmptyState(false));
    return container;
  }
  for (const mailbox of emailAlertsState.mailboxes) {
    const owned = String(mailbox.owner_user_id || "") === String(state.user?.id || "");
    const editable = owned || state.user?.role === "admin";
    const oauthProvider = ["gmail", "microsoft_365"].includes(mailbox.provider);
    const syncReady = editable && mailbox.enabled && (
      !oauthProvider
      || ["healthy", "degraded"].includes(mailbox.connection_state)
    );
    const actions = [];
    if (editable) {
      actions.push(
        element("button", {
          className: "button small secondary",
          text: t("Edit"),
          type: "button",
          dataset: { emailAction: "edit-mailbox", id: mailbox.id },
        }),
        element("button", {
          className: "button small secondary",
          text: t("Sync now"),
          type: "button",
          dataset: { emailAction: "sync-mailbox", id: mailbox.id },
          disabled: !syncReady,
          attributes: {
            title: syncReady
              ? t("Synchronize mailbox metadata now")
              : (
                oauthProvider
                  ? t("Connect and authorize this mailbox before synchronizing it")
                  : t("Enable this mailbox before synchronizing it")
              ),
          },
        }),
      );
      if (oauthProvider) {
        actions.push(
          element("button", {
            className: "button small secondary",
            text: mailbox.connection_state === "healthy" ? t("Reconnect") : t("Connect"),
            type: "button",
            dataset: { emailAction: "connect-mailbox", id: mailbox.id },
          }),
        );
      }
      actions.push(
        element("button", {
          className: "button small secondary",
          text: mailbox.enabled ? t("Disable") : t("Enable"),
          type: "button",
          dataset: { emailAction: "toggle-mailbox", id: mailbox.id },
        }),
        element("button", {
          className: "button small danger",
          text: t("Delete"),
          type: "button",
          dataset: { emailAction: "delete-mailbox", id: mailbox.id },
        }),
      );
    }

    const error = mailbox.last_error_safe
      ? element("p", {
        className: "email-safe-error",
        text: emailMailboxErrorReason(
          String(mailbox.last_error_code || ""),
          mailbox.provider,
          serverText(mailbox.last_error_safe, t("This mailbox cannot synchronize.")),
        ),
      })
      : null;

    container.append(
      element("article", { className: "panel email-resource-card email-mailbox-card" }, [
        element("div", { className: "email-resource-heading email-mailbox-card-heading" }, [
          element("div", { className: "email-mailbox-main" }, [
            emailMailboxProviderIcon(mailbox.provider),
            element("div", { className: "email-mailbox-card-identity" }, [
              element("p", { className: "eyebrow", text: emailProviderLabel(mailbox.provider) }),
              element("h3", { text: mailbox.name || mailbox.address }),
              element("div", { className: "email-mailbox-details" }, [
                editable
                  ? element("span", { text: mailbox.secret_configured ? t("Credentials configured") : t("Credentials missing") })
                  : null,
                element("span", { text: mailbox.last_sync_at ? t("Last sync {0}", relativeTime(mailbox.last_sync_at)) : t("Never synchronized") }),
              ]),
            ]),
          ]),
          element("div", { className: "email-mailbox-status-column" }, [
            emailConnectionBadge(mailbox.connection_state, mailbox.enabled),
            element("button", {
            className: `button small destination-sharing-control email-mailbox-sharing-control is-${mailbox.shared ? "shared" : "private"}`,
            type: "button",
            disabled: !owned,
            attributes: {
              "aria-label": mailbox.shared
                ? (owned ? t("Shared mailbox. Click to make private.") : t("Shared mailbox. View only."))
                : (owned ? t("Private mailbox. Click to share.") : t("Private mailbox. View only.")),
              title: owned
                ? (mailbox.shared ? t("Make this mailbox private") : t("Share this mailbox with other users"))
                : t("Only the mailbox owner can change visibility"),
            },
            dataset: owned
              ? { emailAction: "toggle-mailbox-shared", id: mailbox.id }
              : {},
            }, [
              emailMailboxSharingIcon(),
              element("span", { className: "destination-sharing-label", text: mailbox.shared ? t("Shared") : t("Private") }),
            ]),
            !editable ? emailBadge(t("View only"), "state-disabled") : null,
          ]),
        ]),
        error,
        element("div", { className: "email-card-actions email-mailbox-card-actions" }, actions),
      ]),
    );
  }
  return container;
}

function emailRenderMailboxes() {
  const mailboxes = emailAlertsState.mailboxes;
  const healthy = mailboxes.filter(
    (mailbox) => mailbox.enabled && mailbox.connection_state === "healthy",
  ).length;
  const attention = mailboxes.filter(
    (mailbox) => mailbox.enabled && mailbox.connection_state !== "healthy",
  ).length;
  const shared = mailboxes.filter((mailbox) => mailbox.shared).length;

  const metrics = element("div", { className: "email-classification-grid email-mailbox-metric-grid" });
  for (const [key, label, value, detail] of [
    ["mailboxes", t("Mailboxes"), mailboxes.length, t("Available to this account")],
    ["healthy", t("Healthy"), healthy, t("Connections operating normally")],
    ["attention", t("Needs attention"), attention, t("Enabled mailboxes needing a check")],
    ["shared", t("Shared"), shared, t("Visible to other Nowlert users")],
  ]) {
    metrics.append(
      element("article", { className: `email-classification-card email-mailbox-metric-card is-${key}` }, [
        emailMailboxMetricIcon(key),
        element("div", { className: "email-classification-copy email-mailbox-metric-copy" }, [
          element("span", { className: "email-classification-label", text: label }),
          element("strong", { text: value }),
          element("small", { text: detail }),
        ]),
      ]),
    );
  }

  return element("div", { className: "email-workspace-stack" }, [
    metrics,
    element("article", { className: "panel email-panel email-config-panel email-mailboxes-panel" }, [
      element("div", { className: "panel-heading" }, [
        element("div", {}, [
          element("div", { className: "email-groups-title" }, [
            emailGroupContentIcon("mailboxes", "email-mailbox-title-icon"),
            element("h3", { text: t("Mailboxes") }),
          ]),
        ]),
      ]),
      emailRenderMailboxCards(),
    ]),
  ]);
}

function emailWhyExplanation(processing) {
  if (!processing) {
    return element("span", { className: "muted", text: t("No processing record") });
  }
  const details = processing.details || {};
  const matched = Array.isArray(details.matched_conditions)
    ? details.matched_conditions
    : [];
  const items = [];
  if (processing.group_id) {
    items.push(
      element("strong", {
        text: `${emailGroupName(processing.group_id)} · ${processing.rule_id ? emailRuleName(processing.rule_id) : t("No rule")}`,
      }),
    );
  }
  if (matched.length) {
    const conditions = matched
      .filter((item) => item && item.matched !== false)
      .slice(0, 3);
    if (conditions.length) {
      // One node per condition, so each sentence is translated on its own.
      const parts = [];
      conditions.forEach((item, index) => {
        if (index) parts.push(" · ");
        parts.push(element("span", { text: emailConditionSummary(item) }));
      });
      items.push(element("span", {}, parts));
    }
  } else if (details.reason) {
    items.push(
      element("span", {
        text: EMAIL_REASON_LABELS[details.reason] || capitalize(details.reason),
      }),
    );
  }
  if (details.resulting_severity) {
    items.push(
      element("small", {
        text: t("Resulting severity: {0}", capitalize(details.resulting_severity)),
      }),
    );
  }
  if (!items.length) {
    items.push(element("span", { text: EMAIL_ACTION_LABELS[processing.action] || t("Processed") }));
  }
  return element("div", { className: "email-why" }, items);
}

function emailActivityMessage(id) {
  return (emailAlertsState.activity.messages || [])
    .find((item) => item.id === id);
}

function emailOpenRuleFromActivity(message) {
  if (!message) return;
  const processing = message.processing || {};
  let field = "subject";
  let operator = "contains";
  let value = message.subject || "";
  if (message.sender_domain) {
    field = "sender_domain";
    operator = "equals";
    value = message.sender_domain;
  } else if (message.sender) {
    field = "sender";
    operator = "equals";
    value = message.sender;
  }
  const classification = ["urgent", "warning", "information"].includes(processing.classification)
    ? processing.classification
    : "warning";
  const groupId = emailAlertsState.groups.some((item) => item.id === processing.group_id)
    ? processing.group_id
    : (emailAlertsState.groups[0]?.id || "");
  emailOpenRule({
    id: "",
    group_id: groupId,
    name: t("Alert like: {0}", (message.subject || message.sender || "email").slice(0, 120)),
    classification,
    match_mode: "all",
    priority: 100,
    enabled: true,
    conditions: [{ field, operator, value }],
  });
}

function emailFilterActivityMessages() {
  const filter = emailAlertsState.activityFilter;
  const search = emailAlertsState.activitySearch.trim().toLocaleLowerCase();
  return (emailAlertsState.activity.messages || []).filter((message) => {
    const processing = message.processing || {};
    if (filter !== "all" && processing.classification !== filter) return false;
    if (!search) return true;
    const details = processing.details || {};
    const conditions = Array.isArray(details.matched_conditions) ? details.matched_conditions : [];
    const searchable = [
      message.sender,
      message.subject,
      emailMailboxName(message.mailbox_id),
      processing.group_name,
      processing.rule_name,
      processing.reason,
      processing.classification,
      // The labels the row shows, in the user's language (SRCH-I18N-1):
      // its severity badge, why it matched and the resulting severity.
      emailClassificationLabel(processing.classification || "none"),
      processing.group_id ? emailGroupName(processing.group_id) : "",
      processing.rule_id ? emailRuleName(processing.rule_id) : "",
      details.reason ? EMAIL_REASON_LABELS[details.reason] || capitalize(details.reason) : "",
      details.resulting_severity ? capitalize(details.resulting_severity) : "",
      ...conditions.filter((item) => item && item.matched !== false).slice(0, 3).map(emailConditionSummary),
    ].filter(Boolean).join(" ").toLocaleLowerCase();
    return searchable.includes(search);
  });
}

function emailActivityTime(value) {
  const number = Number(value);
  const date = value === null || value === undefined || value === ""
    ? null
    : new Date(Number.isNaN(number) ? value : number < 10_000_000_000 ? number * 1000 : number);
  if (!date || Number.isNaN(date.getTime())) return { time: t("Time unavailable"), date: "" };
  const language = state.preferences.language || "en-GB";
  const timeZone = state.preferences.timezone || "Europe/Lisbon";
  const time = new Intl.DateTimeFormat(language, {
    hour: "2-digit", minute: "2-digit", hour12: state.preferences.time_format === "12", timeZone,
  }).format(date);
  const today = new Date();
  const calendar = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
  const sameDay = calendar.format(date) === calendar.format(today);
  const year = new Intl.DateTimeFormat("en", { year: "numeric", timeZone });
  const day = sameDay
    ? t("Today")
    : englishMonthAbbreviation(new Intl.DateTimeFormat(language, {
      day: "numeric", month: "short", timeZone,
      ...(year.format(date) === year.format(today) ? {} : { year: "numeric" }),
    }).format(date));
  return { time, date: day };
}

function emailRenderActivityItems() {
  const list = element("div", { className: "email-activity-timeline" });
  const messages = emailFilterActivityMessages();
  if (!messages.length) {
    const isFiltered = (emailAlertsState.activity.messages || []).length > 0;
    empty(
      list,
      isFiltered ? t("No matching activity") : t("No Email Alert activity"),
      isFiltered ? t("Try another severity or search term.") : t("Only email evaluated by Nowlert appears here."),
    );
    return list;
  }

  for (const message of messages.slice(0, emailAlertsState.activityLimit)) {
    const processing = message.processing || {};
    const classification = processing.classification || "none";
    const time = emailActivityTime(message.received_at);
    const event = element("article", { className: `email-activity-card classification-${classification}` });
    const actions = [
      [t("Preview"), "preview-message"],
      ...(processing.rule_id ? [[t("Edit rule"), "edit-activity-rule"]] : []),
      [t("Alert me like this"), "alert-like-this"],
      [t("Mute similar"), "mute-similar"],
      ...(message.sender ? [[t("Ignore sender"), "ignore-sender"]] : []),
      ...(processing.rule_id ? [[t("Change severity"), "change-severity"]] : []),
      [t("Reprocess"), "reprocess-message"],
      [t("Force replay"), "force-reprocess-message"],
    ].map(([label, action]) => element("button", {
      className: "text-button email-activity-menu-action",
      type: "button",
      text: label,
      dataset: { emailAction: action, id: message.id },
    }));
    const providerLink = emailProviderLink(message.provider_deep_link);
    if (providerLink) {
      actions.unshift(element("a", {
        className: "text-button email-activity-menu-action",
        text: t("Open original email"),
        attributes: { href: providerLink, target: "_blank", rel: "noopener noreferrer" },
      }));
    }

    const menu = element("details", { className: "email-activity-overflow" }, [
      element("summary", { text: "…", attributes: { "aria-label": t("Activity actions") } }),
      element("div", { className: "email-activity-menu" }, actions),
    ]);
    const timeColumn = element("div", { className: "email-activity-time" }, [
      element("strong", { text: time.time }),
      time.date ? element("span", { text: time.date }) : null,
      element("span", { className: "email-activity-mailbox" }, [
        emailGroupContentIcon("mailboxes", "email-activity-mailbox-icon"),
        element("span", { text: emailMailboxName(message.mailbox_id) }),
      ]),
    ]);
    const content = element("div", { className: "email-activity-card-content" }, [
      element("span", { className: "email-activity-sender", text: message.sender || t("Unknown sender") }),
      element("strong", { className: "email-activity-subject", text: message.subject || t("(No subject)") }),
      element("div", { className: "email-activity-context" }, [
        emailClassificationBadge(classification),
        // Unmatched email already says "no matching rule" below; no "Matched: Unknown group".
        processing?.group_id ? element("span", { className: "email-activity-matched" }, [
          element("span", { text: t("Matched:") }),
          element("strong", { text: processing.group_name || emailGroupName(processing.group_id) }),
          element("span", { text: "·" }),
          element("span", { text: processing.rule_name || t("Alert rule") }),
        ]) : null,
      ]),
      emailWhyExplanation(processing),
    ]);
    event.append(
      element("span", { className: "email-activity-timeline-marker", attributes: { "aria-hidden": "true" } }),
      timeColumn,
      content,
      menu,
    );
    list.append(event);
  }
  const hidden = messages.length - emailAlertsState.activityLimit;
  if (hidden > 0) {
    list.append(element("div", { className: "email-activity-more" }, [
      element("span", { text: t("Showing {0} of {1}", formatNumber(emailAlertsState.activityLimit), formatNumber(messages.length)) }),
      element("button", {
        className: "button secondary",
        type: "button",
        text: t("Show {0} more", formatNumber(Math.min(50, hidden))),
        dataset: { activityMore: "true" },
      }),
    ]));
  }
  return list;
}

function emailRenderActivityTable() {
  const panel = element("div", { className: "email-activity-table-panel" });
  const filters = element("div", { className: "email-activity-filters", attributes: { "aria-label": t("Filter activity by severity") } });
  for (const [value, label] of [["all", t("All")], ...EMAIL_CLASSIFICATIONS]) {
    const selected = emailAlertsState.activityFilter === value;
    filters.append(element("button", {
      className: `email-activity-filter${selected ? " is-selected" : ""}${value === "all" ? " is-all" : ` is-${value}`}`,
      type: "button",
      text: label,
      attributes: { "aria-pressed": String(selected) },
      dataset: { activityFilter: value },
    }));
  }
  const search = element("input", {
    className: "email-activity-search",
    type: "search",
    value: emailAlertsState.activitySearch,
    attributes: { "aria-label": t("Search activity"), placeholder: t("Search activity..."), "data-activity-search": "true" },
  });
  panel.append(
    element("div", { className: "email-activity-toolbar" }, [filters, search]),
    emailRenderActivityItems(),
    element("p", {
      className: "email-activity-scope-note",
      text: t("Activity contains only messages that participated in Nowlert processing. Message previews are sanitized and attachments are never retained. This is not a mailbox replica."),
    }),
  );
  return panel;
}

function emailRenderActivity() {
  return element("article", { className: "panel email-panel email-config-panel email-activity-config-panel" }, [
    element("div", { className: "panel-heading" }, [
      element("div", {}, [
        element("div", { className: "email-groups-title" }, [
          emailGroupContentIcon("activity", "email-activity-title-icon"),
          element("h3", { text: t("Activity") }),
        ]),
      ]),
    ]),
    emailRenderActivityTable(),
  ]);
}

function emailDialogHeading(title, copy, dialogId) {
  return element("div", { className: "modal-heading" }, [
    element("div", {}, [
      element("h2", { text: title, attributes: { id: `${dialogId}-title` } }),
      element("p", { text: copy }),
    ]),
    element("button", {
      className: "icon-button",
      text: "×",
      type: "button",
      attributes: { "aria-label": t("Close") },
      dataset: { emailAction: "close-dialog", dialog: dialogId },
    }),
  ]);
}

function emailLabel(label, control) {
  return element("label", {}, [
    element("span", { text: label }),
    control,
  ]);
}

function emailShowEditor(dialog) {
  // Bitwarden's inline popover conflicts with native showModal() top-layer dialogs.
  // Keep native validation/close semantics, with our own backdrop and focus boundary.
  if (dialog.open) return;
  const returnFocus = document.activeElement;
  const shell = byId("app-shell");
  const wasInert = shell?.inert || false;
  if (!dialog.emailOverlay) {
    const overlay = element("div", { className: "email-editor-overlay", hidden: true });
    overlay.append(dialog);
    document.body.append(overlay);
    dialog.emailOverlay = overlay;
    dialog.setAttribute("aria-modal", "true");
    dialog.addEventListener("close", () => {
      overlay.hidden = true;
      const reauth = byId("reauth-dialog");
      const reauthOpen = reauth && !reauth.hidden;
      if (shell) shell.inert = dialog.emailPreviousInert || Boolean(reauthOpen);
      if (!reauthOpen && dialog.emailReturnFocus?.isConnected) dialog.emailReturnFocus.focus({ preventScroll: true });
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        dialog.close();
      } else if (event.key === "Tab") {
        const controls = [...dialog.querySelectorAll("button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), a[href]")]
          .filter((control) => control.getClientRects().length);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first.focus();
        }
      }
    });
  }
  dialog.emailReturnFocus = returnFocus;
  dialog.emailPreviousInert = wasInert;
  dialog.emailOverlay.hidden = false;
  if (shell) shell.inert = true;
  dialog.show();
}

function emailEnsureDialogs() {
  if (!byId("email-group-dialog")) {
    const dialog = element("dialog", {
      className: "modal email-dialog",
      attributes: { id: "email-group-dialog", "aria-labelledby": "email-group-dialog-title" },
    });
    const form = element("form", { className: "stack", attributes: { id: "email-group-form", autocomplete: "off" } }, [
      emailDialogHeading(t("Add Email Alert group"), t("Organise related classification rules and optionally suppress repeats for a quiet window."), "email-group-dialog"),
      emailLabel(t("Name"), element("input", { attributes: { id: "email-group-name", autocomplete: "off", "data-bwignore": "true", required: "", maxlength: "160" } })),
      emailLabel(t("Description"), element("textarea", { attributes: { id: "email-group-description", rows: "3", maxlength: "1000", "data-bwignore": "true" } })),
      emailLabel(t("Quiet window (minutes)"), element("input", { type: "number", value: "0", attributes: { id: "email-group-quiet", min: "0", max: "10080", step: "1", "data-bwignore": "true" } })),
      emailLabel(t("Status"), (() => {
        const select = element("select", { attributes: { id: "email-group-enabled", "data-bwignore": "true" } });
        select.append(emailOption("true", t("Enabled")), emailOption("false", t("Disabled")));
        return select;
      })()),
      element("p", { className: "form-error", attributes: { id: "email-group-error", role: "alert" }, hidden: true }),
      element("div", { className: "modal-actions" }, [
        element("button", { className: "button secondary", text: t("Cancel"), type: "button", dataset: { emailAction: "close-dialog", dialog: "email-group-dialog" } }),
        element("button", { className: "button primary", text: t("Save group"), type: "submit" }),
      ]),
    ]);
    dialog.append(form);
    document.body.append(dialog);
  }

  if (!byId("email-rule-dialog")) {
    const dialog = element("dialog", {
      className: "modal email-dialog email-rule-dialog",
      attributes: { id: "email-rule-dialog", "aria-labelledby": "email-rule-dialog-title" },
    });
    const groupSelect = element("select", { attributes: { id: "email-rule-group", required: "", "data-bwignore": "true" } });
    const classification = element("select", { attributes: { id: "email-rule-classification", "data-bwignore": "true" } });
    for (const [key, label] of EMAIL_CLASSIFICATIONS) classification.append(emailOption(key, label));
    const matchMode = element("select", { attributes: { id: "email-rule-match-mode", "data-bwignore": "true" } }, [
      emailOption("all", t("All conditions (AND)")),
      emailOption("any", t("Any condition (OR)")),
    ]);
    const form = element("form", { className: "stack", attributes: { id: "email-rule-form", autocomplete: "off" } }, [
      emailDialogHeading(t("Add Email Alert rule"), t("Classify matching email metadata with simple, deterministic conditions."), "email-rule-dialog"),
      element("div", { className: "form-grid email-rule-grid" }, [
        emailLabel(t("Name"), element("input", { attributes: { id: "email-rule-name", "data-bwignore": "true", required: "", maxlength: "160" } })),
        emailLabel(t("Group"), groupSelect),
        emailLabel(t("Classification"), classification),
        emailLabel(t("Match mode"), matchMode),
        emailLabel(t("Priority"), element("input", { type: "number", value: "100", attributes: { id: "email-rule-priority", min: "0", max: "100000", step: "1", "data-bwignore": "true" } })),
        emailLabel(t("Status"), (() => {
          const select = element("select", { attributes: { id: "email-rule-enabled", "data-bwignore": "true" } });
          select.append(emailOption("true", t("Enabled")), emailOption("false", t("Disabled")));
          return select;
        })()),
      ]),
      element("div", { className: "email-condition-editor" }, [
        element("div", { className: "email-condition-heading" }, [
          element("div", {}, [
            element("strong", { text: t("Conditions") }),
            element("small", { text: t("Sender, domain, recipient, subject, body, or mailbox.") }),
          ]),
          element("button", { className: "button small secondary", text: t("Add condition"), type: "button", dataset: { emailAction: "add-condition" } }),
        ]),
        element("div", { attributes: { id: "email-rule-conditions" } }),
        element("small", { className: "email-body-rule-note", text: t("Body conditions retrieve message content only when an enabled body rule requires it. Attachments are never used for matching.") }),
      ]),
      element("p", { className: "form-error", attributes: { id: "email-rule-error", role: "alert" }, hidden: true }),
      element("div", { className: "modal-actions" }, [
        element("button", { className: "button secondary", text: t("Cancel"), type: "button", dataset: { emailAction: "close-dialog", dialog: "email-rule-dialog" } }),
        element("button", { className: "button primary", text: t("Save rule"), type: "submit" }),
      ]),
    ]);
    dialog.append(form);
    document.body.append(dialog);
  }

  if (!byId("email-mailbox-dialog")) {
    const dialog = element("dialog", {
      className: "modal email-dialog email-mailbox-dialog",
      attributes: { id: "email-mailbox-dialog", "aria-labelledby": "email-mailbox-dialog-title" },
    });
    const provider = element("select", { attributes: { id: "email-mailbox-provider" } }, [
      emailOption("gmail", t("Gmail")),
      emailOption("microsoft_365", t("Microsoft 365 / Outlook")),
      emailOption("imap", t("IMAP / IMAPS")),
    ]);
    const form = element("form", { className: "stack", attributes: { id: "email-mailbox-form" } }, [
      emailDialogHeading(t("Connect mailbox"), t("Nowlert reads message details (sender, subject, date) first and stores the mailbox credentials encrypted."), "email-mailbox-dialog"),
      element("div", { className: "form-grid" }, [
        emailLabel(t("Provider"), provider),
        emailLabel(t("Mailbox name"), element("input", { attributes: { id: "email-mailbox-name", required: "", maxlength: "160", placeholder: t("Operations inbox") } })),
        emailLabel(t("Email address"), element("input", { type: "email", attributes: { id: "email-mailbox-address", required: "", maxlength: "320", placeholder: "alerts@example.com" } })),
        emailLabel(t("Visibility"), element("select", { attributes: { id: "email-mailbox-shared" } }, [
          emailOption("false", t("Private")),
          emailOption("true", t("Shared")),
        ])),
      ]),
      element("div", { className: "form-grid", attributes: { id: "email-imap-fields" }, hidden: true }, [
        emailLabel(t("IMAP host"), element("input", { attributes: { id: "email-imap-host", maxlength: "253", placeholder: "imap.example.com" } })),
        emailLabel(t("Port"), element("input", { type: "number", value: "993", attributes: { id: "email-imap-port", min: "1", max: "65535" } })),
        emailLabel(t("Security"), element("select", { attributes: { id: "email-imap-security" } }, [
          emailOption("ssl", t("SSL / TLS")),
          emailOption("starttls", t("STARTTLS")),
        ])),
        emailLabel(t("Username"), element("input", { attributes: { id: "email-imap-username", autocomplete: "username" } })),
        emailLabel(t("Password / app password"), element("input", { type: "password", attributes: { id: "email-imap-password", autocomplete: "new-password" } })),
      ]),
      element("div", {
        className: "email-mailbox-folder-editor",
        attributes: { id: "email-mailbox-folder-editor" },
        hidden: true,
      }, [
        emailLabel(t("Folder"), element("select", {
          attributes: { id: "email-mailbox-folder" },
        })),
        element("div", { className: "email-mailbox-folder-actions" }, [
          element("button", {
            className: "button small secondary",
            text: t("Scan folders"),
            type: "button",
            dataset: { emailAction: "scan-mailbox-folders" },
            attributes: { id: "email-mailbox-folder-scan" },
          }),
          element("small", {
            className: "muted",
            text: t("Folders are read directly from the connected mailbox and are never guessed."),
            attributes: { id: "email-mailbox-folder-help" },
          }),
        ]),
      ]),
      element("p", {
        className: "email-mailbox-provider-hint",
        attributes: { id: "email-mailbox-provider-hint" },
        text: t("After saving this connection, Nowlert redirects you to Google to sign in and grant read-only Gmail access."),
      }),
      element("p", { className: "email-mailbox-security-note", attributes: { id: "email-mailbox-security-note" }, text: t("For Gmail and Microsoft 365, Nowlert keeps only the mailbox sign-in tokens, encrypted. The Google or Microsoft app connection is set up once by the Nowlert administrator, so mailbox users are never asked for it. IMAP passwords are stored encrypted in the same way.") }),
      element("p", { className: "form-error", attributes: { id: "email-mailbox-error", role: "alert" }, hidden: true }),
      element("div", { className: "modal-actions" }, [
        element("button", { className: "button secondary", text: t("Cancel"), type: "button", dataset: { emailAction: "close-dialog", dialog: "email-mailbox-dialog" } }),
        element("button", {
          className: "button primary",
          text: t("Continue to Google"),
          type: "submit",
          attributes: { id: "email-mailbox-submit" },
        }),
      ]),
    ]);
    dialog.append(form);
    document.body.append(dialog);
    provider.addEventListener("change", emailMailboxProviderFields);
  }
}

function emailEnsurePhase9Dialogs() {
  if (!byId("email-preview-dialog")) {
    const dialog = element("dialog", {
      className: "modal email-dialog email-preview-dialog",
      attributes: { id: "email-preview-dialog", "aria-labelledby": "email-preview-dialog-title" },
    });
    const frame = element("iframe", {
      className: "email-preview-frame",
      attributes: {
        id: "email-preview-frame",
        title: t("Sanitized email preview"),
        sandbox: "",
        referrerpolicy: "no-referrer",
      },
    });
    dialog.append(
      emailDialogHeading(
        t("Sanitized email preview"),
        t("Active content, remote images and attachment payloads are blocked before this preview reaches your browser."),
        "email-preview-dialog",
      ),
      element("div", {
        className: "email-preview-security",
        attributes: { id: "email-preview-security" },
      }),
      frame,
      element("div", { className: "email-preview-attachments" }, [
        element("strong", { text: t("Attachments") }),
        element("div", { attributes: { id: "email-preview-attachments" } }),
      ]),
      element("div", { className: "modal-actions" }, [
        element("button", {
          className: "button secondary",
          text: t("Close"),
          type: "button",
          dataset: { emailAction: "close-dialog", dialog: "email-preview-dialog" },
        }),
      ]),
    );
    document.body.append(dialog);
  }

  if (!byId("email-severity-dialog")) {
    const dialog = element("dialog", {
      className: "modal email-dialog email-severity-dialog",
      attributes: { id: "email-severity-dialog", "aria-labelledby": "email-severity-dialog-title" },
    });
    const select = element("select", {
      attributes: { id: "email-severity-value" },
    }, [
      emailOption("urgent", t("Urgent")),
      emailOption("warning", t("Warning")),
      emailOption("information", t("Information")),
    ]);
    const form = element("form", {
      className: "stack",
      attributes: { id: "email-severity-form" },
    }, [
      emailDialogHeading(
        t("Change rule severity"),
        t("This updates the matched rule for future email. Reprocess the current Activity item separately if you need to apply the new severity now."),
        "email-severity-dialog",
      ),
      emailLabel(t("Severity"), select),
      element("p", {
        className: "form-error",
        attributes: { id: "email-severity-error", role: "alert" },
        hidden: true,
      }),
      element("div", { className: "modal-actions" }, [
        element("button", {
          className: "button secondary",
          text: t("Cancel"),
          type: "button",
          dataset: { emailAction: "close-dialog", dialog: "email-severity-dialog" },
        }),
        element("button", {
          className: "button primary",
          text: t("Change severity"),
          type: "submit",
        }),
      ]),
    ]);
    dialog.append(form);
    document.body.append(dialog);
  }
}

async function emailOpenPreview(messageId) {
  emailEnsurePhase9Dialogs();
  const dialog = byId("email-preview-dialog");
  const frame = byId("email-preview-frame");
  const security = byId("email-preview-security");
  const attachments = byId("email-preview-attachments");
  frame.srcdoc = tHtml("<p>Loading sanitized preview…</p>");
  security.replaceChildren();
  attachments.replaceChildren();
  dialog.showModal();
  try {
    const response = await request(`/email-messages/${messageId}/preview`);
    const preview = response.preview || {};
    frame.srcdoc = preview.html || tHtml("<p>No previewable message body.</p>");
    security.replaceChildren(
      emailBadge(
        countText("{0} active-content item blocked|{0} active-content items blocked", preview.active_content_blocked),
        "state-healthy",
      ),
      emailBadge(
        countText("{0} remote-content item blocked|{0} remote-content items blocked", preview.remote_content_blocked),
        "state-healthy",
      ),
      element("span", {
        text: t("Sandboxed · no scripts · no remote images · no attachment payloads"),
      }),
    );
    const items = Array.isArray(preview.attachments) ? preview.attachments : [];
    if (!items.length) {
      attachments.append(
        element("span", { className: "muted", text: t("No attachments reported.") }),
      );
    } else {
      for (const item of items) {
        attachments.append(
          element("div", { className: "email-preview-attachment" }, [
            element("div", {}, [
              element("strong", { text: item.name || t("Unnamed attachment") }),
              element("small", {
              }, [item.content_type || t("unknown type"), " · ", formatBytes(Number(item.size_bytes || 0))]),
            ]),
            emailBadge(
              item.within_policy ? t("Within policy · not retained") : t("Blocked by policy · not retained"),
              item.within_policy ? "state-healthy" : "state-error",
            ),
          ]),
        );
      }
    }
  } catch (error) {
    frame.srcdoc = tHtml("<p>Preview unavailable.</p>");
    security.replaceChildren(
      element("span", {
        className: "email-safe-error",
        text: uiErrorMessage(error, t("The message preview could not be loaded.")),
      }),
    );
  }
}

function emailOpenSeverity(message) {
  if (!message?.processing?.rule_id) {
    toast(t("This Activity item does not have a matched rule."), "warning");
    return;
  }
  emailEnsurePhase9Dialogs();
  const form = byId("email-severity-form");
  form.dataset.messageId = message.id;
  const current = message.processing.classification;
  byId("email-severity-value").value = ["urgent", "warning", "information"].includes(current)
    ? current
    : "warning";
  byId("email-severity-error").hidden = true;
  byId("email-severity-dialog").showModal();
}

async function emailSaveSeverity(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const error = byId("email-severity-error");
  error.hidden = true;
  try {
    const response = await request(
      `/email-messages/${form.dataset.messageId}/change-severity`,
      {
        method: "POST",
        body: { classification: byId("email-severity-value").value },
      },
    );
    byId("email-severity-dialog").close();
    toast(
      emailSeverityChangedMessage(response.rule?.name, response.rule?.classification),
      "success",
    );
    await emailLoad(true);
  } catch (requestError) {
    error.textContent = uiErrorMessage(requestError, t("The severity could not be changed."));
    error.hidden = false;
  }
}

function emailMailboxProviderFields() {
  const form = byId("email-mailbox-form");
  const provider = byId("email-mailbox-provider")?.value || "gmail";
  const editing = Boolean(form?.dataset.mailboxId);
  const oauth = provider !== "imap";
  const configured = emailProviderConfigured(provider);

  byId("email-imap-fields").hidden = provider !== "imap";
  byId("email-mailbox-folder-editor").hidden = !editing;

  byId("email-mailbox-provider").disabled = editing;
  byId("email-mailbox-address").disabled = editing;
  byId("email-mailbox-shared").disabled = (
    editing
    && form?.dataset.ownerId
    && String(form.dataset.ownerId) !== String(state.user?.id || "")
  );

  for (const id of ["email-imap-host", "email-imap-username"]) {
    const input = byId(id);
    if (!input) continue;
    input.disabled = provider !== "imap";
    input.required = provider === "imap" && !(editing && id === "email-imap-username");
  }
  const username = byId("email-imap-username");
  if (username) {
    username.placeholder = editing
      ? t("Leave blank to keep the current username")
      : "";
  }
  const password = byId("email-imap-password");
  if (password) {
    password.disabled = provider !== "imap";
    password.required = provider === "imap" && !editing;
    password.placeholder = editing
      ? t("Leave blank to keep the current password")
      : "";
  }

  // The storage note names only the chosen provider's credentials: an IMAP
  // mailbox no longer reads about Gmail and Microsoft 365.
  const securityNote = byId("email-mailbox-security-note");
  if (securityNote) {
    securityNote.textContent = provider === "imap"
      ? t("Nowlert stores the IMAP password or app password encrypted and never shows it again.")
      : t("For Gmail and Microsoft 365, Nowlert keeps only the mailbox sign-in tokens, encrypted. The Google or Microsoft app connection is set up once by the Nowlert administrator, so mailbox users are never asked for it. IMAP passwords are stored encrypted in the same way.");
  }

  const hint = byId("email-mailbox-provider-hint");
  if (hint) {
    if (editing) {
      hint.textContent = provider === "gmail"
        ? t("Edit the mailbox name, visibility, and scanned Gmail label. OAuth authorization remains unchanged.")
        : provider === "microsoft_365"
          ? t("Edit the mailbox name, visibility, and scanned Microsoft 365 folder. OAuth authorization remains unchanged.")
          : t("Edit the IMAP connection safely. Leave the password blank to keep the stored password. Name and visibility changes save without a folder scan; a changed server, username, password, or folder is verified against the server before it is saved.");
    } else if (oauth && !configured) {
      hint.textContent = emailProviderCredentialUnreadable(provider)
        ? emailProviderUnavailableText(provider)
        : t("{0} connections are not configured on this Nowlert instance. An administrator must configure the OAuth application once at deployment level.", emailProviderLabel(provider));
    } else {
      hint.textContent = provider === "gmail"
        ? t("Continue to Google to sign in and grant Nowlert read-only Gmail access. Folder selection is available after the mailbox is connected.")
        : provider === "microsoft_365"
          ? t("Continue to Microsoft to sign in and grant Nowlert read-only Mail access. Folder selection is available after the mailbox is connected.")
          : t("Nowlert connects directly to the IMAP/IMAPS server with the username and password or app password below. Folder selection is available after the mailbox is connected.");
    }
  }

  const folderEditor = byId("email-mailbox-folder-editor");
  const folderLabel = folderEditor?.querySelector("label > span");
  if (folderLabel && editing) {
    folderLabel.textContent = provider === "gmail"
      ? t("Inbox label")
      : provider === "microsoft_365"
        ? t("Inbox folder")
        : t("Folder");
  }

  const folderHelp = byId("email-mailbox-folder-help");
  if (folderHelp && editing) {
    folderHelp.textContent = provider === "gmail"
      ? t("Choose a top-level Gmail label scanned from this account.")
      : provider === "microsoft_365"
        ? t("Choose a top-level Microsoft 365 mail folder scanned from this account.")
        : t("Choose a top-level IMAP folder scanned from the configured server.");
  }

  const submit = byId("email-mailbox-submit");
  if (submit) {
    submit.textContent = editing
      ? t("Save changes")
      : provider === "gmail"
        ? t("Continue to Google")
        : provider === "microsoft_365"
          ? t("Continue to Microsoft")
          : t("Connect mailbox");
    submit.disabled = !editing && !configured;
  }

  if (provider === "imap" && !editing && !form?.dataset.portTouched) {
    const security = byId("email-imap-security").value;
    byId("email-imap-port").value = security === "ssl" ? "993" : "143";
  }
}

function emailOpenGroup(group = null) {
  emailEnsureDialogs();
  const form = byId("email-group-form");
  form.dataset.groupId = group?.id || "";
  byId("email-group-name").value = group?.name || "";
  byId("email-group-description").value = group?.description || "";
  byId("email-group-quiet").value = String(Math.round((group?.quiet_window_seconds || 0) / 60));
  byId("email-group-enabled").value = String(group?.enabled !== false);
  byId("email-group-error").hidden = true;
  // "Add …" or "Edit <name>", like the destination editor.
  byId("email-group-dialog-title").textContent = group ? t("Edit {0}", group.name) : t("Add Email Alert group");
  emailShowEditor(byId("email-group-dialog"));
  byId("email-group-name").focus();
}

// A rule can only use a group with the same owner (the server refuses
// anything else), so the editor offers only those: an administrator sees
// every user's groups on the Groups tab, but a rule of their own can use
// only their own groups.
function emailRuleGroups(ownerId) {
  return emailAlertsState.groups.filter((group) => String(group.owner_user_id || "") === String(ownerId || ""));
}

function emailRefreshRuleGroupOptions(selected = "", ownerId = state.user?.id) {
  const select = byId("email-rule-group");
  select.replaceChildren();
  const groups = emailRuleGroups(ownerId);
  for (const group of groups) {
    select.append(emailOption(group.id, group.name));
  }
  select.value = groups.some((group) => group.id === selected) ? selected : (groups[0]?.id || "");
}

function emailAddCondition(condition = null) {
  const container = byId("email-rule-conditions");
  const row = element("div", { className: "email-condition-row" });
  // Each control of a condition row has a name.
  const field = element("select", { dataset: { emailCondition: "field" }, attributes: { "data-bwignore": "true", "aria-label": t("Condition field") } });
  for (const [key, label] of EMAIL_RULE_FIELDS) field.append(emailOption(key, label));
  const operator = element("select", { dataset: { emailCondition: "operator" }, attributes: { "data-bwignore": "true", "aria-label": t("Condition operator") } });
  for (const [key, label] of EMAIL_RULE_OPERATORS) operator.append(emailOption(key, label));
  const value = element("input", {
    dataset: { emailCondition: "value" },
    attributes: { required: "", maxlength: "2000", placeholder: t("Value"), "data-bwignore": "true", "aria-label": t("Condition value") },
  });
  const remove = element("button", {
    className: "icon-button",
    text: "×",
    type: "button",
    title: t("Remove condition"),
    attributes: { "aria-label": t("Remove condition") },
    dataset: { emailAction: "remove-condition" },
  });
  row.append(field, operator, value, remove);
  container.append(row);
  field.value = condition?.field || "sender";
  operator.value = condition?.operator || "contains";
  value.value = condition?.value || "";
}

function emailOpenRule(rule = null) {
  emailEnsureDialogs();
  const ownerId = rule?.owner_user_id || state.user?.id;
  if (!emailAlertsState.groups.length) {
    toast(t("Add an Email Alert group before creating a rule."), "warning");
    return;
  }
  if (!emailRuleGroups(ownerId).length) {
    toast(t("A rule can only use a group you own. Add an Email Alert group of your own first."), "warning");
    return;
  }
  const form = byId("email-rule-form");
  form.dataset.ruleId = rule?.id || "";
  emailRefreshRuleGroupOptions(rule?.group_id || "", ownerId);
  byId("email-rule-name").value = rule?.name || "";
  byId("email-rule-classification").value = rule?.classification || "warning";
  byId("email-rule-match-mode").value = rule?.match_mode || "all";
  byId("email-rule-priority").value = String(rule?.priority ?? 100);
  byId("email-rule-enabled").value = String(rule?.enabled !== false);
  byId("email-rule-conditions").replaceChildren();
  const conditions = rule?.conditions?.length ? rule.conditions : [null];
  for (const condition of conditions) emailAddCondition(condition);
  byId("email-rule-error").hidden = true;
  byId("email-rule-dialog-title").textContent = rule ? t("Edit {0}", rule.name) : t("Add Email Alert rule");
  emailShowEditor(byId("email-rule-dialog"));
  byId("email-rule-name").focus();
}

function emailResetMailboxFolderOptions(text = t("Scan folders to choose")) {
  const select = byId("email-mailbox-folder");
  select.replaceChildren(emailOption("", text));
  select.value = "";
  select.disabled = true;
}

function emailOpenMailbox(provider = "") {
  emailEnsureDialogs();
  const form = byId("email-mailbox-form");
  const selectedProvider = ["gmail", "microsoft_365", "imap"].includes(provider)
    ? provider
    : emailDefaultMailboxProvider();
  form.reset();
  form.dataset.mailboxId = "";
  form.dataset.ownerId = "";
  form.dataset.portTouched = "";
  byId("email-mailbox-provider").value = selectedProvider;
  byId("email-imap-port").value = "993";
  byId("email-imap-security").value = "ssl";
  byId("email-mailbox-shared").value = "false";
  byId("email-mailbox-error").hidden = true;
  emailResetMailboxFolderOptions();
  byId("email-mailbox-dialog").querySelector("h2").textContent = t("Connect mailbox");
  emailMailboxProviderFields();
  emailShowEditor(byId("email-mailbox-dialog"));
  // Focus starts on the first field, Provider.
  byId("email-mailbox-provider")?.focus();
}

function emailPopulateMailboxFolders(result) {
  const select = byId("email-mailbox-folder");
  const folders = Array.isArray(result?.folders) ? result.folders : [];
  select.replaceChildren();
  for (const folder of folders) {
    if (!folder?.id) continue;
    select.append(emailOption(String(folder.id), String(folder.name || folder.id)));
  }
  const selected = String(result?.selected || "");
  if (
    selected
    && ![...select.options].some((option) => option.value === selected)
  ) {
    select.append(emailOption(selected, selected));
  }
  if (!select.options.length) {
    select.append(emailOption("", t("No selectable folders found")));
  }
  select.value = selected || select.options[0]?.value || "";
  select.disabled = !folders.length;
}

function emailMailboxImapScanPayload() {
  const body = {
    settings: {
      host: byId("email-imap-host").value.trim(),
      port: Number(byId("email-imap-port").value),
      security: byId("email-imap-security").value,
    },
    credential: {},
  };
  const username = byId("email-imap-username").value.trim();
  const password = byId("email-imap-password").value;
  if (username) body.credential.username = username;
  if (password) body.credential.password = password;
  return body;
}

// Why a mailbox cannot connect, by the code the server reports. An IMAP
// server refusing the sign-in wants the password, not a new authorization;
// The card and the folder scan say the same.
function emailMailboxErrorReason(code, provider, fallback) {
  if (code === "authentication_required" && provider === "imap") {
    return t("The mail server rejected the IMAP username or password.");
  }
  return Object.hasOwn(MAILBOX_ERROR_MESSAGES, code) ? MAILBOX_ERROR_MESSAGES[code] : fallback;
}

// What to do after a refused folder scan, by the code the server reports.
const EMAIL_FOLDER_SCAN_NEXT_STEPS = {
  authentication_required: t("Reconnect the mailbox, then scan the folders again."),
  imap_authentication_required: t("Enter the IMAP username and password again, then scan the folders again."),
  credentials_invalid: t("Enter the mailbox credentials again or reconnect the mailbox, then scan the folders again."),
  credentials_missing: t("Enter the mailbox credentials again or reconnect the mailbox, then scan the folders again."),
  tls_failed: t("Check the security setting and the port, then scan the folders again."),
  provider_unreachable: t("Check the server name and the port, and that Nowlert can reach the server, then scan the folders again."),
};

// A refused folder scan: the catalogued reason for its code and the next
// step; the mailbox keeps synchronizing its saved folder.
function emailFolderScanErrorText(error, provider = "") {
  const code = error instanceof APIError ? String(error.code || "") : "";
  // The reason, then the next step.
  const message = emailMailboxErrorReason(code, provider, uiErrorMessage(error, t("Mailbox folders could not be scanned.")));
  const step = code === "authentication_required" && provider === "imap" ? "imap_authentication_required" : code;
  const detail = EMAIL_FOLDER_SCAN_NEXT_STEPS[step]
    || t("Check the connection settings, then scan the folders again. Until then the mailbox keeps its saved folder.");
  return t("{0} {1}", message, detail);
}

async function emailRefreshMailboxCards() {
  const generation = emailAlertsState.generation;
  try {
    const value = await request("/email-mailboxes");
    if (generation !== emailAlertsState.generation) return;
    emailAlertsState.mailboxes = value.mailboxes || [];
    emailRenderMailboxes();
  } catch (_error) {
    // The cards refresh with the next load.
  }
}

async function emailScanMailboxFolders({ manual = true } = {}) {
  const form = byId("email-mailbox-form");
  const mailboxId = form?.dataset.mailboxId || "";
  if (!mailboxId) return;

  const scan = byId("email-mailbox-folder-scan");
  const select = byId("email-mailbox-folder");
  const provider = byId("email-mailbox-provider").value;
  if (scan) scan.disabled = true;
  select.disabled = true;
  if (manual) {
    select.replaceChildren(emailOption("", t("Scanning mailbox folders…")));
  }
  try {
    const response = provider === "imap" && manual
      ? await request(`/email-mailboxes/${mailboxId}/folders`, {
          method: "POST",
          body: emailMailboxImapScanPayload(),
        })
      : await request(`/email-mailboxes/${mailboxId}/folders`);

    const result = response.folders || {};
    if (provider === "imap" && result.username) {
      const usernameInput = byId("email-imap-username");
      if (!usernameInput.value) usernameInput.value = result.username;
      if (!manual && !form.dataset.originalUsername) {
        form.dataset.originalUsername = result.username;
      }
    }
    emailPopulateMailboxFolders(result);
  } catch (error) {
    emailResetMailboxFolderOptions(t("Folder scan unavailable"));
    const formError = byId("email-mailbox-error");
    formError.textContent = emailFolderScanErrorText(error, provider);
    formError.hidden = false;
    // A scan of the saved connection records its failure on the mailbox:
    // its card shows it now, not after the next reload.
    if (!(provider === "imap" && manual)) void emailRefreshMailboxCards();
  } finally {
    if (scan) scan.disabled = false;
  }
}

function emailOpenMailboxEdit(mailbox) {
  if (!mailbox) return;
  emailEnsureDialogs();
  const form = byId("email-mailbox-form");
  form.reset();
  form.dataset.mailboxId = mailbox.id;
  form.dataset.ownerId = mailbox.owner_user_id || "";
  form.dataset.portTouched = "";
  form.dataset.originalUsername = "";
  form.dataset.originalFolder = emailMailboxOriginalFolder(mailbox);

  byId("email-mailbox-provider").value = mailbox.provider;
  byId("email-mailbox-name").value = mailbox.name || "";
  byId("email-mailbox-address").value = mailbox.address || "";
  byId("email-mailbox-shared").value = String(Boolean(mailbox.shared));
  byId("email-mailbox-error").hidden = true;
  emailResetMailboxFolderOptions(t("Loading mailbox folders…"));

  if (mailbox.provider === "imap") {
    byId("email-imap-host").value = mailbox.settings?.host || "";
    byId("email-imap-port").value = String(mailbox.settings?.port || 993);
    byId("email-imap-security").value = mailbox.settings?.security || "ssl";
    byId("email-imap-username").value = "";
    byId("email-imap-password").value = "";
    form.dataset.originalHost = mailbox.settings?.host || "";
    form.dataset.originalPort = String(mailbox.settings?.port || 993);
    form.dataset.originalSecurity = mailbox.settings?.security || "ssl";
  }

  byId("email-mailbox-dialog").querySelector("h2").textContent = t("Edit mailbox");
  emailMailboxProviderFields();
  emailShowEditor(byId("email-mailbox-dialog"));
  byId("email-mailbox-name")?.focus();
  void emailScanMailboxFolders({ manual: false });
}

function emailMailboxOriginalFolder(mailbox) {
  if (mailbox.provider === "gmail") return String(mailbox.settings?.label || "INBOX");
  if (mailbox.provider === "microsoft_365") return String(mailbox.settings?.folder || "inbox");
  return String(mailbox.settings?.folder || "INBOX");
}

// Builds the PATCH body for an edit. Connection settings and credentials are
// sent only when the user changed them, so unrelated edits (name, visibility)
// save without a folder scan, while any changed host, port, security,
// username, password, or folder is still verified by the server on save.
function emailMailboxEditBody({ provider, original, current, ownerCanShare }) {
  const body = { name: current.name };
  if (ownerCanShare) body.shared = current.shared;
  const same = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();
  const folderChanged = Boolean(current.folder) && !same(current.folder, original.folder);

  if (provider === "gmail") {
    if (folderChanged) body.settings = { label: current.folder };
    return body;
  }
  if (provider === "microsoft_365") {
    if (folderChanged) body.settings = { folder: current.folder };
    return body;
  }

  const username = String(current.username || "");
  const usernameChanged = Boolean(username) && username !== String(original.username || "");
  const credentialChanged = usernameChanged || Boolean(current.password);
  const connectionChanged = (
    String(current.host) !== String(original.host)
    || String(current.port) !== String(original.port)
    || String(current.security) !== String(original.security)
  );
  if (connectionChanged || credentialChanged || folderChanged) {
    body.settings = {
      host: current.host,
      port: current.port,
      security: current.security,
      folder: current.folder || original.folder,
    };
  }
  if (credentialChanged) {
    body.credential = { username: username || String(original.username || "") };
    if (current.password) body.credential.password = current.password;
  }
  return body;
}

function emailReadConditions() {
  const rows = [...byId("email-rule-conditions").querySelectorAll(".email-condition-row")];
  if (!rows.length) throw new APIError(400, "At least one condition is required.");
  return rows.map((row) => ({
    field: row.querySelector('[data-email-condition="field"]').value,
    operator: row.querySelector('[data-email-condition="operator"]').value,
    value: row.querySelector('[data-email-condition="value"]').value.trim(),
  }));
}

async function emailSaveGroup(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const id = form.dataset.groupId || "";
  const error = byId("email-group-error");
  error.hidden = true;
  const body = {
    name: byId("email-group-name").value.trim(),
    description: byId("email-group-description").value.trim(),
    quiet_window_seconds: Number(byId("email-group-quiet").value || 0) * 60,
    enabled: byId("email-group-enabled").value === "true",
  };
  try {
    await request(id ? `/email-groups/${id}` : "/email-groups", {
      method: id ? "PATCH" : "POST",
      body,
    });
    byId("email-group-dialog").close();
    toast(id ? t("Email Alert group updated.") : t("Email Alert group created."), "success");
    await emailLoad(true);
  } catch (requestError) {
    error.textContent = uiErrorMessage(requestError, t("The group could not be saved."));
    error.hidden = false;
  }
}

async function emailSaveRule(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const id = form.dataset.ruleId || "";
  const error = byId("email-rule-error");
  error.hidden = true;
  try {
    const body = {
      name: byId("email-rule-name").value.trim(),
      group_id: byId("email-rule-group").value,
      classification: byId("email-rule-classification").value,
      match_mode: byId("email-rule-match-mode").value,
      priority: Number(byId("email-rule-priority").value || 100),
      enabled: byId("email-rule-enabled").value === "true",
      conditions: emailReadConditions(),
    };
    await request(id ? `/email-rules/${id}` : "/email-rules", {
      method: id ? "PATCH" : "POST",
      body,
    });
    byId("email-rule-dialog").close();
    toast(id ? t("Email Alert rule updated.") : t("Email Alert rule created."), "success");
    await emailLoad(true);
  } catch (requestError) {
    error.textContent = uiErrorMessage(requestError, t("The rule could not be saved."));
    error.hidden = false;
  }
}

async function emailSaveMailbox(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const mailboxId = form.dataset.mailboxId || "";
  const editing = Boolean(mailboxId);
  const error = byId("email-mailbox-error");
  error.hidden = true;
  const provider = byId("email-mailbox-provider").value;

  try {
    if (editing) {
      const body = emailMailboxEditBody({
        provider,
        original: {
          folder: form.dataset.originalFolder || "",
          username: form.dataset.originalUsername || "",
          host: form.dataset.originalHost || "",
          port: form.dataset.originalPort || "",
          security: form.dataset.originalSecurity || "",
        },
        current: {
          name: byId("email-mailbox-name").value.trim(),
          shared: byId("email-mailbox-shared").value === "true",
          folder: byId("email-mailbox-folder").value,
          host: byId("email-imap-host").value.trim(),
          port: Number(byId("email-imap-port").value),
          security: byId("email-imap-security").value,
          username: byId("email-imap-username").value.trim(),
          password: byId("email-imap-password").value,
        },
        ownerCanShare: String(form.dataset.ownerId || "") === String(state.user?.id || ""),
      });
      await request(`/email-mailboxes/${mailboxId}`, {
        method: "PATCH",
        body,
      });
      byId("email-mailbox-dialog").close();
      toast(t("Mailbox updated."), "success");
      await emailLoad(true);
      return;
    }

    const body = {
      provider,
      name: byId("email-mailbox-name").value.trim(),
      address: byId("email-mailbox-address").value.trim(),
      enabled: true,
      shared: byId("email-mailbox-shared").value === "true",
    };
    if (provider === "imap") {
      body.settings = {
        host: byId("email-imap-host").value.trim(),
        port: Number(byId("email-imap-port").value),
        security: byId("email-imap-security").value,
      };
      body.credential = {
        username: byId("email-imap-username").value.trim(),
        password: byId("email-imap-password").value,
      };
    }

    const response = await request("/email-mailboxes", {
      method: "POST",
      body,
    });
    byId("email-mailbox-dialog").close();
    toast(t("Mailbox added."), "success");
    await emailLoad(true);
    if (["gmail", "microsoft_365"].includes(response.mailbox.provider)) {
      const connect = await request(
        `/email-mailboxes/${response.mailbox.id}/oauth-start`,
        { method: "POST", body: {} },
      );
      window.location.assign(connect.oauth.authorization_url);
    }
  } catch (requestError) {
    error.textContent = uiErrorMessage(requestError,
      editing
        ? t("The mailbox could not be updated.")
        : t("The mailbox could not be added.")
    );
    error.hidden = false;
  }
}

async function emailAction(action, id, node) {
  try {
    if (action === "new-group") return emailOpenGroup();
    if (action === "new-rule") return emailOpenRule();
    if (action === "new-mailbox") return emailOpenMailbox(node?.dataset.provider || "");
    if (action === "edit-mailbox") {
      return emailOpenMailboxEdit(
        emailAlertsState.mailboxes.find((mailbox) => mailbox.id === id),
      );
    }
    if (action === "scan-mailbox-folders") {
      await emailScanMailboxFolders({ manual: true });
      return;
    }
    if (action === "close-dialog") {
      byId(node.dataset.dialog)?.close();
      return;
    }
    if (action === "add-condition") {
      emailAddCondition();
      return;
    }
    if (action === "remove-condition") {
      const row = node.closest(".email-condition-row");
      if (byId("email-rule-conditions").children.length > 1) row?.remove();
      return;
    }

    if (action === "edit-group") {
      return emailOpenGroup(emailAlertsState.groups.find((item) => item.id === id));
    }
    if (action === "toggle-group") {
      const item = emailAlertsState.groups.find((group) => group.id === id);
      await request(`/email-groups/${id}`, { method: "PATCH", body: { enabled: !item.enabled } });
      toast(item.enabled ? t("Group “{0}” disabled.", item.name) : t("Group “{0}” enabled.", item.name), "success");
      await emailLoad(true);
      return;
    }
    if (action === "delete-group") {
      const item = emailAlertsState.groups.find((group) => group.id === id);
      if (!(await confirmAction(t("Delete Email Alert group"), item?.name ? t("Delete “{0}” and all rules in it?", item.name) : t("Delete this group and all rules in it?"), t("Delete group")))) return;
      await request(`/email-groups/${id}`, { method: "DELETE" });
      toast(t("Email Alert group deleted."), "success");
      await emailLoad(true);
      return;
    }

    if (action === "edit-rule") {
      return emailOpenRule(emailAlertsState.rules.find((item) => item.id === id));
    }
    if (action === "toggle-rule") {
      const item = emailAlertsState.rules.find((rule) => rule.id === id);
      const response = await request(`/email-rules/${id}`, { method: "PATCH", body: { enabled: !item.enabled } });
      item.enabled = response.rule?.enabled ?? !item.enabled;
      emailInvalidateOtherTabs();
      emailUpdateRuleRow(id, item.enabled);
      emailRefreshRuleCounts();
      toast(item.enabled ? t("Rule “{0}” enabled.", item.name) : t("Rule “{0}” disabled.", item.name), "success");
      return;
    }
    if (action === "delete-rule") {
      const item = emailAlertsState.rules.find((rule) => rule.id === id);
      if (!(await confirmAction(t("Delete Email Alert rule"), item?.name ? t("Delete rule “{0}”?", item.name) : t("Delete this rule?"), t("Delete rule")))) return;
      await request(`/email-rules/${id}`, { method: "DELETE" });
      toast(t("Email Alert rule deleted."), "success");
      await emailLoad(true);
      return;
    }

    if (action === "preview-message") {
      await emailOpenPreview(id);
      return;
    }
    if (action === "edit-activity-rule") {
      const message = emailActivityMessage(id);
      const rule = emailAlertsState.rules.find(
        (item) => item.id === message?.processing?.rule_id,
      );
      if (!rule) {
        toast(t("The matched rule is no longer available."), "warning");
        return;
      }
      emailOpenRule(rule);
      return;
    }
    if (action === "alert-like-this") {
      emailOpenRuleFromActivity(emailActivityMessage(id));
      return;
    }
    if (action === "mute-similar" || action === "ignore-sender") {
      const label = action === "mute-similar" ? t("Mute similar") : t("Ignore sender");
      if (!(await confirmAction(t("Create Ignore rule"), t("{0} will create a high-priority Ignore rule. Continue?", label), t("Create rule")))) return;
      const response = await request(
        `/email-messages/${id}/${action}`,
        { method: "POST", body: {} },
      );
      toast(t("Ignore rule “{0}” created.", response.rule?.name || label), "success");
      await emailLoad(true);
      return;
    }
    if (action === "change-severity") {
      emailOpenSeverity(emailActivityMessage(id));
      return;
    }

    if (action === "sync-mailbox") {
      node.disabled = true;
      const response = await request(`/email-mailboxes/${id}/sync`, { method: "POST", body: {} });
      toast(t("Mailbox synchronized: {0} new, {1} duplicate.", formatNumber(response.sync.created), formatNumber(response.sync.duplicates)), "success");
      await emailLoad(true);
      return;
    }
    if (action === "connect-mailbox") {
      const response = await request(`/email-mailboxes/${id}/oauth-start`, { method: "POST", body: {} });
      window.location.assign(response.oauth.authorization_url);
      return;
    }
    if (action === "toggle-mailbox") {
      const item = emailAlertsState.mailboxes.find((mailbox) => mailbox.id === id);
      await request(`/email-mailboxes/${id}`, { method: "PATCH", body: { enabled: !item.enabled } });
      toast(item.enabled ? t("Mailbox “{0}” disabled.", item.name) : t("Mailbox “{0}” enabled.", item.name), "success");
      await emailLoad(true);
      return;
    }
    if (action === "toggle-mailbox-shared") {
      const item = emailAlertsState.mailboxes.find((mailbox) => mailbox.id === id);
      if (!item || String(item.owner_user_id || "") !== String(state.user?.id || "")) return;
      await request(`/email-mailboxes/${id}`, { method: "PATCH", body: { shared: !item.shared } });
      toast(item.shared ? t("Mailbox is now private.") : t("Mailbox is now shared."), "success");
      await emailLoad(true);
      return;
    }
    if (action === "delete-mailbox") {
      const item = emailAlertsState.mailboxes.find((mailbox) => mailbox.id === id);
      if (!(await confirmAction(t("Delete mailbox"), item?.name || item?.address ? t("Delete mailbox “{0}” and its retained Email Alert data?", item.name || item.address) : t("Delete this mailbox and its retained Email Alert data?"), t("Delete mailbox")))) return;
      await request(`/email-mailboxes/${id}`, { method: "DELETE" });
      toast(t("Mailbox deleted."), "success");
      await emailLoad(true);
    }
    if (action === "reprocess-message" || action === "force-reprocess-message") {
      const force = action === "force-reprocess-message";
      if (
        force
        && !(await confirmAction(
          t("Force replay"),
          t("Force replay bypasses the Email Alert group quiet window. Continue?"),
          t("Replay now"),
        ))
      ) return;
      node.disabled = true;
      const response = await request(`/email-messages/${id}/reprocess`, {
        method: "POST",
        body: { bypass_quiet_window: force },
      });
      const result = response.result || {};
      const summary = result.reason === "routed"
        ? countText("Routed to {0} destination.|Routed to {0} destinations.", result.delivered)
        : result.reason === "quiet_window"
          ? t("Reprocessing matched a rule but was suppressed by the group quiet window.")
          : result.reason === "classification_ignore"
            ? t("Reprocessing matched an Ignore rule.")
            : result.reason === "no_matching_rule"
              ? t("No enabled Email Alert rule matched this message.")
              : result.reason === "no_matching_route"
                ? t("The email was promoted, but no Email Alerts route is assigned to a destination.")
                : result.reason === "delivery_failed"
                  ? t("The email was promoted, but destination delivery failed.")
                  : t("Email Alert reprocessing completed.");
      toast(summary, result.failed ? "danger" : "success");
      await emailLoad(true);
      return;
    }

  } catch (error) {
    toast(uiErrorMessage(error, t("Email Alerts action failed.")), "danger");
  } finally {
    if (node && action === "sync-mailbox") node.disabled = false;
  }
}

async function emailHandleOAuthReturn() {
  if (!state.user) return;
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const oauthState = params.get("state");
  const providerError = params.get("error");
  if (!code && !providerError) return;
  try {
    if (providerError) {
      if (oauthState) {
        const failed = await request("/email-mailboxes/oauth-failed", {
          method: "POST",
          body: { state: oauthState, error: providerError },
        });
        toast(
          serverText(failed.mailbox?.last_error_safe, t("Mailbox authorization failed.")),
          "danger",
        );
      } else {
        toast(t("Mailbox authorization was cancelled or denied."), "danger");
      }
    } else if (oauthState) {
      await request("/email-mailboxes/oauth-complete", {
        method: "POST",
        body: { code, state: oauthState },
      });
      toast(t("Mailbox authorization completed."), "success");
    }
  } catch (error) {
    toast(uiErrorMessage(error, t("Mailbox authorization failed.")), "danger");
  } finally {
    emailAlertsState.tab = "mailboxes";
    for (const key of ["code", "state", "scope", "authuser", "prompt", "error", "error_description", "session_state"]) {
      params.delete(key);
    }
    const query = params.toString();
    const url = `${window.location.pathname}${query ? `?${query}` : ""}#email-alerts`;
    window.history.replaceState({ nowlertView: "email-alerts" }, "", url);
    navigate("email-alerts", "replace");
    await emailLoad(true);
  }
}

// Escape closes an open Activity "…" menu and puts focus back on its button.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const menu = document.activeElement?.closest?.(".email-activity-overflow[open]")
    || document.querySelector(".email-activity-overflow[open]");
  if (!menu) return;
  event.preventDefault();
  menu.open = false;
  menu.querySelector("summary")?.focus();
});

document.addEventListener("click", (event) => {
  // A click can target the document itself.
  if (!(event.target instanceof Element)) return;
  document.querySelectorAll(".email-activity-overflow[open]").forEach((menu) => {
    if (!menu.contains(event.target)) menu.open = false;
  });

  const more = event.target.closest("[data-activity-more]");
  if (more) {
    emailAlertsState.activityLimit += 50;
    const timeline = more.closest(".email-activity-timeline");
    const index = timeline ? timeline.querySelectorAll(".email-activity-card").length : 0;
    timeline?.replaceWith(emailRenderActivityItems());
    // Focus moves to the first new card's menu, so keyboard users carry on.
    document.querySelectorAll(".email-activity-timeline .email-activity-card")[index]?.querySelector("summary")?.focus();
    return;
  }
  const activityFilter = event.target.closest("[data-activity-filter]");
  if (activityFilter) {
    emailAlertsState.activityLimit = 50;
    emailAlertsState.activityFilter = activityFilter.dataset.activityFilter;
    const panel = activityFilter.closest(".email-activity-table-panel");
    panel?.querySelectorAll("[data-activity-filter]").forEach((button) => {
      const selected = button.dataset.activityFilter === emailAlertsState.activityFilter;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    panel?.querySelector(".email-activity-timeline")?.replaceWith(emailRenderActivityItems());
    return;
  }
  const navToggle = event.target.closest("[data-email-nav-toggle]");
  if (navToggle) {
    event.preventDefault();
    emailToggleNavigation();
    return;
  }
  const tab = event.target.closest("[data-email-tab]");
  if (tab) {
    emailSetTab(tab.dataset.emailTab);
    return;
  }
  const action = event.target.closest("[data-email-action]");
  if (action) {
    event.preventDefault();
    action.closest(".email-activity-overflow")?.removeAttribute("open");
    void emailAction(action.dataset.emailAction, action.dataset.id || "", action);
  }
});

emailEnsureDialogs();
window.setInterval(emailRefreshActivity, EMAIL_ACTIVITY_REFRESH_MS);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void emailRefreshActivity();
});

document.addEventListener("input", (event) => {
  if (!(event.target instanceof Element)) return;
  const search = event.target.closest("[data-activity-search]");
  if (!search) return;
  emailAlertsState.activitySearch = search.value;
  emailAlertsState.activityLimit = 50;
  search.closest(".email-activity-table-panel")
    ?.querySelector(".email-activity-timeline")
    ?.replaceWith(emailRenderActivityItems());
});
byId("email-group-form")?.addEventListener("submit", emailSaveGroup);
byId("email-rule-form")?.addEventListener("submit", emailSaveRule);
byId("email-mailbox-form")?.addEventListener("submit", emailSaveMailbox);
byId("email-severity-form")?.addEventListener("submit", emailSaveSeverity);
byId("email-imap-security")?.addEventListener("change", () => {
  const form = byId("email-mailbox-form");
  if (form) form.dataset.portTouched = "";
  emailMailboxProviderFields();
});
byId("email-imap-port")?.addEventListener("input", () => {
  const form = byId("email-mailbox-form");
  if (form) form.dataset.portTouched = "true";
});

const emailOriginalNavigate = navigate;
navigate = function navigateEmailAlerts(view, historyMode = "push") {
  const result = emailOriginalNavigate(view, historyMode);
  emailSyncNavigation(state.currentView);
  if (state.currentView === "email-alerts") {
    void emailLoad();
    if (emailAlertsState.tab === "activity") void emailRefreshActivity();
  }
  return result;
};

const emailOriginalShowApp = showApp;
showApp = function showAppWithEmailOAuth(session) {
  const result = emailOriginalShowApp(session);
  window.setTimeout(() => void emailHandleOAuthReturn(), 0);
  return result;
};
