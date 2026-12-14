"use strict";

(() => {
  const filteringState = {
    overview: null,
    destinationView: null,
    integration: null,
    activeTextFields: new Set(),
    operators: new Map(),
  };

  const LEGACY_FILTER_LABELS = {
    hosts: t("Host / device"),
    events: t("Event"),
    severities: t("Severity"),
    statuses: t("Status"),
    exclude_hosts: t("Exclude host / device"),
    exclude_events: t("Exclude event"),
    exclude_severities: t("Exclude severity"),
    exclude_statuses: t("Exclude status"),
  };

  function policyCanManage(policy) {
    return Boolean(policy && policy.can_manage_filters === true);
  }

  function currentDestinationCanManage() {
    return Boolean(
      filteringState.destinationView
      && filteringState.destinationView.destination
      && filteringState.destinationView.destination.can_manage_filters === true
    );
  }

  function canCreateFilter() {
    const destinations = filteringState.overview && Array.isArray(filteringState.overview.destinations)
      ? filteringState.overview.destinations : [];
    return destinations.some((item) => (
      item.can_manage_filters === true
      && Number(item.available_integration_count || 0) > 0
    ));
  }

  function overviewPolicy(destinationId) {
    const policies = filteringState.overview && Array.isArray(filteringState.overview.filters)
      ? filteringState.overview.filters : [];
    return policies.find((policy) => policy.destination_id === destinationId) || null;
  }

  function installNavigation() {
    VIEW_TITLES.filtering = t("Filtering");
    delete VIEW_TITLES.routes;
    const destinationsNav = document.querySelector('#primary-nav [data-view="destinations"]');
    const legacyRoutesNav = document.querySelector('#primary-nav [data-view="routes"]');
    if (legacyRoutesNav) legacyRoutesNav.remove();
    if (!destinationsNav || document.querySelector('#primary-nav [data-view="filtering"]')) return;
    const button = element("button", {
      className: "nav-item",
      type: "button",
      attributes: { id: "filtering-nav" },
      dataset: { view: "filtering" },
    }, [
      element("span", { className: "nav-icon", text: "⊙", attributes: { "aria-hidden": "true" } }),
      element("span", { text: t("Filtering") }),
    ]);
    destinationsNav.after(button);
  }

  function installView() {
    if (byId("view-filtering")) return;
    const destinationsView = byId("view-destinations");
    if (!destinationsView) return;
    const section = element("section", {
      className: "view",
      hidden: true,
      attributes: { id: "view-filtering", "data-page": "filtering" },
    });
    section.innerHTML = tHtml(`
      <div class="section-toolbar filtering-toolbar">
        <div>
          <h2>Filtering</h2>
          <p>Control which notifications can reach each destination.</p>
        </div>
        <button id="add-filter-button" class="button primary" type="button" data-filter-action="new-filter">+ New filter</button>
      </div>
      <div class="table-panel filtering-table-panel">
        <div class="table-scroll">
          <table class="filtering-table">
            <thead><tr><th>Destination</th><th>Name</th><th>Filters</th><th>Status</th><th data-filter-sync-column="sharing">Sharing</th><th>Actions</th></tr></thead>
            <tbody id="filter-table"></tbody>
          </table>
        </div>
        <div id="filter-empty" class="empty-state" hidden></div>
      </div>
    `);
    destinationsView.after(section);
  }

  function installDialog() {
    if (byId("filtering-dialog")) return;
    const dialog = element("dialog", {
      className: "modal filtering-modal",
      attributes: { id: "filtering-dialog", "aria-labelledby": "filtering-dialog-title" },
    });
    dialog.innerHTML = tHtml(`
      <div class="modal-heading filtering-modal-heading">
        <div><p class="eyebrow">Destination filtering</p><h2 id="filtering-dialog-title">New filter</h2></div>
        <button class="icon-button" type="button" data-filter-action="close" aria-label="Close">×</button>
      </div>

      <section id="filter-destination-step">
        <p class="field-help">Choose the destination to filter. Nowlert will detect the integrations currently enabled for it.</p>
        <label class="filtering-destination-field">
          <span>Destination</span>
          <select id="filter-destination-select"></select>
        </label>
        <p id="filter-destination-help" class="field-help"></p>
        <div class="modal-actions">
          <button class="button secondary" type="button" data-filter-action="close">Cancel</button>
          <button id="filter-destination-continue" class="button primary" type="button" data-filter-action="continue-destination">Continue</button>
        </div>
      </section>

      <section id="filter-integration-step" hidden>
        <div id="filtering-context" class="filtering-context"></div>
        <label class="filtering-filter-name">
          <span>Filter name</span>
          <input id="filter-name-input" maxlength="120" placeholder="e.g. Operations warnings" autocomplete="off">
        </label>
        <p class="filtering-available-note">Only integrations currently enabled for this destination are shown.</p>
        <div id="filter-integration-list" class="filtering-integration-list"></div>
        <div class="modal-actions">
          <button class="button secondary" type="button" data-filter-action="close">Cancel</button>
          <button class="button primary" type="button" data-filter-action="finish">Save and close</button>
        </div>
      </section>

      <section id="filter-editor-step" hidden>
        <div id="filter-editor-identity" class="filtering-editor-identity"></div>
        <p id="filter-legacy-warning" class="filtering-warning" hidden></p>
        <div id="filter-enum-fields" class="filtering-enum-fields"></div>
        <div id="filter-text-fields" class="filtering-text-fields"></div>
        <div id="filter-add-field-row" class="filtering-add-field-row" hidden>
          <select id="filter-add-field-select" aria-label="Additional filter field"></select>
          <button class="button secondary small" type="button" data-filter-action="add-field">Add field</button>
        </div>
        <div class="modal-actions filtering-editor-actions">
          <button id="filter-remove-button" class="button danger" type="button" data-filter-action="remove-integration-filter">Remove filter</button>
          <span class="filtering-action-spacer"></span>
          <button class="button secondary" type="button" data-filter-action="back-integrations">Cancel</button>
          <button class="button primary" type="button" data-filter-action="save-integration">Save filter</button>
        </div>
      </section>
    `);
    document.body.append(dialog);
  }

  function normalizeRoutingFlowCopy() {
    const updateFlowCopy = () => {
      const flow = byId("dashboard-flow");
      if (!flow) return;
      for (const detail of flow.querySelectorAll(".flow-route small")) {
        setUiText(detail, t("Routing only"));
      }
    };
    updateFlowCopy();
    const flow = byId("dashboard-flow");
    if (flow) new MutationObserver(updateFlowCopy).observe(flow, { childList: true, subtree: true });
  }

  function resetDialogSteps() {
    byId("filter-destination-step").hidden = true;
    byId("filter-integration-step").hidden = true;
    byId("filter-editor-step").hidden = true;
  }

  function applyFilteringOverview(payload, { render = true, persist = true } = {}) {
    if (!payload || typeof payload !== "object") return filteringState.overview;
    filteringState.overview = payload;
    state.filteringOverview = payload;
    if (render && state.currentView === "filtering") renderOverview();
    if (persist && typeof qaSaveWorkspaceCache === "function") qaSaveWorkspaceCache();
    return filteringState.overview;
  }

  function invalidateFilteringOverview() {
    filteringState.overview = null;
    state.filteringOverview = null;
    if (typeof qaSaveWorkspaceCache === "function") qaSaveWorkspaceCache();
  }

  async function loadOverview() {
    const cached = filteringState.overview || state.filteringOverview;
    if (cached) applyFilteringOverview(cached, { persist: false });

    const next = await request("/filters");
    return applyFilteringOverview(next);
  }

  document.addEventListener("nowlert:filtering-overview-updated", event => {
    const payload = event.detail;
    applyFilteringOverview(payload);
  });

  document.addEventListener("nowlert:filtering-state-invalidated", () => {
    invalidateFilteringOverview();
  });

  function filterFieldDescriptor(integration, key) {
    const nativeKey = key.startsWith("exclude_") ? key.slice("exclude_".length) : key;
    const aliases = { severities: "severity", statuses: "status" };
    const lookup = aliases[nativeKey] || nativeKey;
    return (integration.fields || []).find((field) => field.key === lookup) || null;
  }

  function filterFieldLabel(integration, key) {
    if (LEGACY_FILTER_LABELS[key]) return LEGACY_FILTER_LABELS[key];
    const descriptor = filterFieldDescriptor(integration, key);
    // Field labels are the server's interface text (src/integrations/filtering.py).
    return descriptor ? t(descriptor.label) : friendlyName(key);
  }

  function filterSummaryClauses(integration) {
    const rules = integration.rules && typeof integration.rules === "object" ? integration.rules : {};
    if (Object.keys(rules).length) return [rules];
    return Array.isArray(integration.legacy_clauses) ? integration.legacy_clauses : [];
  }

  // A rule value as shown: a value of an enum field (severity, status) is
  // Nowlert's vocabulary and is translated; a typed value stays as typed.
  function ruleValueText(integration, key, value) {
    const descriptor = filterFieldDescriptor(integration, key);
    return descriptor && descriptor.kind === "enum" ? capitalize(value) : value;
  }

  function compactRuleChips(integration) {
    const chips = element("div", { className: "filtering-overview-chips" });
    const seenValues = new Set();
    for (const clause of filterSummaryClauses(integration)) {
      for (const [key, values] of Object.entries(clause || {})) {
        if (!Array.isArray(values) || !values.length) continue;
        const descriptor = filterFieldDescriptor(integration, key);
        if (descriptor && descriptor.kind === "enum") {
          // One chip per label; a partly saved label names its values
          // ("Warning (warn)") in the text, title and aria label.
          const labels = enumValueLabels(descriptor.values, values);
          for (const shown of labels) {
            const token = shown.toLocaleLowerCase();
            if (seenValues.has(token)) continue;
            seenValues.add(token);
            chips.append(element("span", {
              className: "filtering-overview-chip filtering-overview-rule-value",
              text: shown,
              title: labels.join(", "),
              attributes: { "aria-label": t("{0}: {1}", filterFieldLabel(integration, key), shown) },
            }));
          }
          continue;
        }
        for (const value of values) {
          const text = String(value).trim();
          if (!text) continue;
          // Values with the same label ("warn" and "warning" are both
          // "Warning") show one chip.
          const shown = ruleValueText(integration, key, text);
          const token = shown.toLocaleLowerCase();
          if (seenValues.has(token)) continue;
          seenValues.add(token);
          chips.append(element("span", {
            className: "filtering-overview-chip filtering-overview-rule-value",
            text: shown,
            title: [...new Set(values.map((item) => ruleValueText(integration, key, String(item))))].join(", "),
            attributes: { "aria-label": t("{0}: {1}", filterFieldLabel(integration, key), shown) },
          }));
        }
      }
    }
    return chips;
  }

  function filterOverviewIntegration(integration) {
    const icon = sourceIcon(integration.source);
    icon.classList.add("filtering-source-icon");
    return element("article", { className: "filtering-overview-integration" }, [
      icon,
      element("div", { className: "filtering-overview-copy" }, [
        element("strong", { text: (integration.name ? t(integration.name) : sourceName(integration.source)) }),
        compactRuleChips(integration),
      ]),
      element("span", { className: "filtering-card-check", text: "✓", attributes: { "aria-label": t("Filter enabled") } }),
    ]);
  }

  function filterDetailDomId(destinationId) {
    return `filtering-details-${String(destinationId || "").replace(/[^A-Za-z0-9_-]/g, "-")}`;
  }

  function policyFilterSummary(policy) {
    const integrations = Array.isArray(policy.integrations) ? policy.integrations : [];
    const configured = Number.isFinite(Number(policy.configured_count))
      ? Number(policy.configured_count)
      : integrations.filter(integration => integration.configured).length;
    const active = Number.isFinite(Number(policy.active_count))
      ? Number(policy.active_count)
      : integrations.filter(integration => integration.filter_enabled).length;
    const label = filterSummaryLabel(configured, active, policy.filtering_enabled !== false);
    const control = element("button", {
      className: "filtering-overview-list filtering-overview-header",
      type: "button",
      dataset: { filterOverviewToggle: policy.destination_id },
      attributes: {
        "aria-expanded": "false",
        "aria-controls": filterDetailDomId(policy.destination_id),
      },
    }, [
      // A tick only when an integration filter is on; otherwise a plain
      // circle, so "filters off" never carries a green tick.
      element("span", {
        className: `filtering-overview-header-check${active > 0 && policy.filtering_enabled !== false ? "" : " is-off"}`,
        text: active > 0 && policy.filtering_enabled !== false ? "✓" : "○",
        attributes: { "aria-hidden": "true" },
      }),
      element("strong", { text: label }),
    ]);
    return control;
  }

  function policyFilterDetailRow(policy) {
    const integrations = Array.isArray(policy.integrations) ? policy.integrations : [];
    const grid = element("div", { className: "filtering-overview-grid" });
    integrations.forEach((integration) => grid.append(filterOverviewIntegration(integration)));
    return element("tr", {
      className: "filtering-expanded-row",
      hidden: true,
      attributes: {
        id: filterDetailDomId(policy.destination_id),
        "data-filter-detail-id": policy.destination_id,
      },
    }, [
      element("td", {
        className: "filtering-expanded-cell",
        attributes: { colspan: "6" },
      }, [grid]),
    ]);
  }

  function togglePolicyFilterDetail(control) {
    const targetId = control.getAttribute("aria-controls");
    const detailRow = targetId ? document.getElementById(targetId) : null;
    if (!detailRow) return;
    const expanded = control.getAttribute("aria-expanded") !== "true";
    control.setAttribute("aria-expanded", String(expanded));
    detailRow.hidden = !expanded;
  }

  function destinationSummary(policy) {
    const icon = outputIcon(policy.output_type);
    icon.classList.add("filtering-destination-icon");
    return element("div", { className: "filtering-destination-summary" }, [
      icon,
      element("div", {}, [
        element("strong", { text: policy.destination_name || t("Destination") }),
        element("small", { text: outputTypeName(policy.output_type) }),
      ]),
    ]);
  }

  function policyStatusBadge(policy) {
    return policy.filtering_enabled === false
      ? badge(t("Disabled"), "warning")
      : badge(t("Active"), "success");
  }

  function renderOverview() {
    const payload = filteringState.overview || { filters: [], destinations: [] };
    const body = byId("filter-table");
    const emptyState = byId("filter-empty");
    if (!body || !emptyState) return;
    body.replaceChildren();
    const policies = (Array.isArray(payload.filters) ? payload.filters : [])
      // A named filter without integration filters stays listed (it can be
      // configured again or deleted).
      .filter((policy) => Array.isArray(policy.integrations) && (policy.integrations.length > 0 || String(policy.filter_name || "").trim()));
    emptyState.hidden = policies.length > 0;
    if (!policies.length) {
      emptyState.replaceChildren(
        element("strong", { text: t("No active filters") }),
        element("span", { text: canCreateFilter() ? t("Use New filter to configure one destination.") : t("No destination filters are currently enabled.") }),
      );
    }
    for (const policy of policies) {
      const actions = element("div", { className: "table-actions filtering-table-actions" });
      if (policyCanManage(policy)) {
        actions.append(
          actionButtonForFilter(t("✎ Configure"), "manage-destination", policy.destination_id, "primary"),
          actionButtonForFilter(t("Delete"), "delete-destination-filter", policy.destination_id, "danger"),
        );
      } else if (policy.managed_by_admin) {
        actions.append(
          actionButtonForFilter(t("View"), "view-destination-filter", policy.destination_id),
          badge(t("Read only"), "warning"),
        );
      }
      body.append(
        element("tr", {
          className: "filtering-policy-row",
          attributes: { "data-filter-policy-id": policy.destination_id },
        }, [
          element("td", { className: "filtering-destination-cell" }, [destinationSummary(policy)]),
          element("td", { className: "filtering-name-cell" }, [
            element("strong", { text: String(policy.filter_name || "").trim() || "—" }),
          ]),
          element("td", { className: "filtering-configuration-cell" }, [policyFilterSummary(policy)]),
          element("td", { className: "filtering-status-cell" }, [policyStatusBadge(policy)]),
          element("td", { className: "filtering-sharing-cell", attributes: { "data-filter-sync-column": "sharing" } }),
          element("td", { className: "filtering-actions-cell" }, [actions]),
        ]),
        policyFilterDetailRow(policy),
      );
    }
    const addButton = byId("add-filter-button");
    if (addButton) addButton.hidden = !canCreateFilter();
    document.dispatchEvent(new CustomEvent("nowlert:filtering-rendered", { detail: payload }));
  }

  function actionButtonForFilter(label, action, id = "", style = "secondary") {
    return element("button", {
      className: `button small ${style}`,
      text: label,
      type: "button",
      dataset: { filterAction: action, filterId: id },
    });
  }

  function makeSwitch(checked, source, disabled = false, context = "list") {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(checked);
    input.disabled = Boolean(disabled);
    input.dataset.filterToggle = source;
    input.dataset.filterToggleContext = context;
    input.setAttribute("aria-label", t("Enable filtering for {0}", source));
    return element("label", { className: "filtering-switch" }, [input, element("span", { className: "filtering-switch-track" })]);
  }

  function fillDestinationSelect(selectedId = "") {
    const select = byId("filter-destination-select");
    select.replaceChildren();
    const destinations = filteringState.overview && Array.isArray(filteringState.overview.destinations)
      ? filteringState.overview.destinations : [];
    const available = destinations.filter((item) => (
      item.can_manage_filters === true
      && Number(item.available_integration_count || 0) > 0
    ));
    if (!available.length) {
      select.append(element("option", { text: t("No destination has an enabled integration"), value: "" }));
      select.disabled = true;
      byId("filter-destination-continue").disabled = true;
      byId("filter-destination-help").textContent = t("Assign at least one integration to a destination before creating a filter.");
      return;
    }
    select.disabled = false;
    byId("filter-destination-continue").disabled = false;
    for (const item of available) {
      const count = Number(item.available_integration_count || 0);
      const option = element("option", { value: item.id, text: tPlural("{0} · {1} integration|{0} · {1} integrations", count, item.name, formatNumber(count)) });
      if (item.id === selectedId) option.selected = true;
      select.append(option);
    }
    byId("filter-destination-help").textContent = t("Only destinations with at least one enabled integration are listed.");
  }

  async function openNewFilter() {
    if (!filteringState.overview) await loadOverview();
    if (!canCreateFilter()) return;
    filteringState.destinationView = null;
    filteringState.integration = null;
    byId("filtering-dialog-title").textContent = t("New filter");
    fillDestinationSelect();
    resetDialogSteps();
    byId("filter-destination-step").hidden = false;
    byId("filtering-dialog").showModal();
  }

  async function openDestinationFilter(destinationId) {
    if (!filteringState.overview) await loadOverview();
    filteringState.destinationView = await request(`/filters/destinations/${destinationId}`);
    filteringState.integration = null;
    byId("filtering-dialog-title").textContent = t("Configure filter");
    renderIntegrationStep();
    if (!byId("filtering-dialog").open) byId("filtering-dialog").showModal();
  }

  async function openReadOnlyDestinationFilter(destinationId) {
    if (!filteringState.overview) await loadOverview();
    const policy = overviewPolicy(destinationId);
    if (!policy || policyCanManage(policy) || !policy.managed_by_admin) return;
    filteringState.destinationView = {
      destination: {
        id: policy.destination_id,
        name: policy.destination_name,
        output_type: policy.output_type,
        shared: Boolean(policy.shared),
        can_manage_filters: false,
        managed_by_admin: true,
      },
      filter_name: String(policy.filter_name || ""),
      integrations: Array.isArray(policy.integrations) ? policy.integrations : [],
    };
    filteringState.integration = null;
    renderIntegrationStep();
    if (!byId("filtering-dialog").open) byId("filtering-dialog").showModal();
  }

  async function continueDestination() {
    const destinationId = byId("filter-destination-select").value;
    if (!destinationId) return;
    filteringState.destinationView = await request(`/filters/destinations/${destinationId}`);
    renderIntegrationStep();
  }

  async function saveFilterName() {
    const view = filteringState.destinationView;
    const input = byId("filter-name-input");
    if (!view || !input || !currentDestinationCanManage()) return;
    const next = String(input.value || "").trim();
    const current = String(view.filter_name || "").trim();
    if (next === current) return;
    const response = await request(
      `/filters/destinations/${view.destination.id}`,
      { method: "PUT", body: { name: next } },
    );
    view.filter_name = String(response.filter_name || "");
    input.value = view.filter_name;
  }

  function renderIntegrationStep() {
    const view = filteringState.destinationView;
    if (!view) return;
    const canManage = currentDestinationCanManage();
    resetDialogSteps();
    byId("filter-integration-step").hidden = false;
    byId("filtering-dialog-title").textContent = canManage ? t("Configure filter") : t("View filter");
    const context = byId("filtering-context");
    context.replaceChildren();
    const destinationIcon = outputIcon(view.destination.output_type);
    destinationIcon.classList.add("filtering-context-icon");
    context.append(
      element("span", { className: "filtering-context-label", text: t("Destination") }),
      destinationIcon,
      element("strong", { text: view.destination.name }),
    );
    const nameInput = byId("filter-name-input");
    if (nameInput) {
      nameInput.value = String(view.filter_name || "");
      nameInput.disabled = !canManage;
    }
    const note = document.querySelector(".filtering-available-note");
    if (note) {
      note.textContent = canManage
        ? t("Only integrations currently enabled for this destination are shown.")
        : t("Read-only view. Filter rules remain private to the destination owner.");
    }
    const list = byId("filter-integration-list");
    list.replaceChildren();
    const integrations = Array.isArray(view.integrations) ? view.integrations : [];
    if (!integrations.length) {
      list.append(element("div", { className: "empty-state" }, [
        element("strong", { text: t("No enabled integrations") }),
        element("span", { text: t("This destination currently has no enabled integration.") }),
      ]));
      return;
    }
    for (const integration of integrations) {
      const fallback = integration.fallback === true;
      const enabled = fallback ? true : Boolean(integration.filter_enabled);
      const configured = Boolean(integration.configured);
      const status = fallback
        ? t("Fallback / All notifications")
        : enabled ? t("Filter on") : configured ? t("Filter off") : t("No filter / All notifications");
      const icon = sourceIcon(integration.source);
      icon.classList.add("filtering-source-icon");
      const control = makeSwitch(enabled, integration.source, fallback || !canManage, "list");
      if (fallback) {
        control.querySelector("input")?.setAttribute(
          "aria-label",
          t("Fallback route enabled by destination routing"),
        );
      }
      list.append(element("article", { className: "filtering-integration-row" }, [
        control,
        element("div", { className: "filtering-integration-identity" }, [
          icon,
          element("div", {}, [
            element("strong", { text: (integration.name ? t(integration.name) : sourceName(integration.source)) }),
            element("small", { text: (integration.inputs || []).map((item) => item.name).join(" · ") || t("Integration") }),
          ]),
        ]),
        element("div", { className: "filtering-integration-actions" }, [
          badge(status, fallback || enabled ? "success" : configured ? "warning" : ""),
          canManage
            ? (fallback ? null : actionButtonForFilter(t("Configure"), "configure-integration", integration.source))
            : null,
        ]),
      ]));
    }
  }

  function normalizedSet(values) {
    return new Set((values || []).map((value) => String(value).trim().toLowerCase()));
  }

  function inferOperator(values) {
    const list = (values || []).map(String);
    if (list.length && list.every((value) => value.length >= 2 && value.startsWith("*") && value.endsWith("*") && !/[?\[]/.test(value.slice(1, -1)))) return "contains";
    if (list.some((value) => /[*?\[]/.test(value))) return "wildcard";
    return "equals";
  }

  function displayTextValues(values, operator) {
    if (operator !== "contains") return (values || []).join(", ");
    return (values || []).map((value) => {
      const text = String(value);
      return text.startsWith("*") && text.endsWith("*") ? text.slice(1, -1) : text;
    }).join(", ");
  }

  async function openIntegrationEditor(source) {
    const view = filteringState.destinationView;
    if (!view || !currentDestinationCanManage()) return;
    await saveFilterName();
    const integration = view.integrations.find((item) => item.source === source);
    if (!integration) return;
    filteringState.integration = integration;
    filteringState.activeTextFields = new Set(
      (integration.fields || []).filter((item) => item.kind === "text").map((item) => item.key),
    );
    filteringState.operators = new Map();
    for (const field of (integration.fields || []).filter((item) => item.kind === "text")) {
      filteringState.operators.set(field.key, inferOperator((integration.rules || {})[field.key] || []));
    }
    renderEditor();
  }

  function renderEditor() {
    const integration = filteringState.integration;
    if (!integration || !currentDestinationCanManage()) return;
    resetDialogSteps();
    byId("filter-editor-step").hidden = false;
    byId("filtering-dialog-title").textContent = t("Configure filter — {0}", (integration.name ? t(integration.name) : sourceName(integration.source)));
    const identity = byId("filter-editor-identity");
    identity.replaceChildren();
    const icon = sourceIcon(integration.source);
    icon.classList.add("filtering-source-icon");
    const enabled = integration.configured ? Boolean(integration.filter_enabled) : true;
    identity.append(
      element("div", { className: "filtering-editor-source" }, [
        element("span", { className: "filtering-editor-source-label", text: t("Integration") }),
        icon,
        element("div", {}, [
          element("strong", { text: (integration.name ? t(integration.name) : sourceName(integration.source)) }),
          element("small", { text: (integration.inputs || []).map((item) => item.name).join(" · ") || t("Integration") }),
        ]),
      ]),
      element("div", { className: "filtering-editor-toggle" }, [
        element("span", { text: t("Enable filtering") }),
        makeSwitch(enabled, integration.source, false, "editor"),
      ]),
    );
    const legacy = Array.isArray(integration.legacy_clauses) ? integration.legacy_clauses : [];
    const warning = byId("filter-legacy-warning");
    warning.hidden = legacy.length === 0;
    warning.textContent = legacy.length
      ? t("This integration contains migrated route-filter clauses. Saving here replaces those clauses with this destination filter configuration.")
      : "";
    byId("filter-remove-button").hidden = !integration.configured;
    renderEnumFields();
    renderTextFields();
    renderAddFieldChoices();
  }

  // Values of an enum field with the same label are one choice: Prometheus,
  // Proxmox, Synology and Home Assistant send both "warn" and "warning", which
  // are both "Warning".
  function enumChoices(values) {
    const choices = new Map();
    for (const value of values || []) {
      const label = capitalize(value);
      const key = label.toLocaleLowerCase();
      if (!choices.has(key)) choices.set(key, { label, values: [] });
      choices.get(key).values.push(String(value));
    }
    return [...choices.values()];
  }

  // The values of a choice that the saved rule holds (lower-cased set).
  function storedChoiceValues(choice, current) {
    return choice.values.filter((value) => current.has(value.toLowerCase()));
  }

  // The values a choice saves. A partly saved choice (a rule with only
  // "warn") stays indeterminate until it is clicked and keeps exactly the
  // values it held, so an unchanged rule matches the same events; a checked
  // choice saves all of its values.
  function enumChoiceValues(input) {
    if (input.indeterminate) return JSON.parse(input.dataset.filterStored || "[]");
    return JSON.parse(input.dataset.filterValues || "[]");
  }

  // A choice whose saved rule holds some but not all of its values.
  function enumChoicePartial(choice, stored) {
    return stored.length > 0 && stored.length < choice.values.length;
  }

  function renderEnumFields() {
    const integration = filteringState.integration;
    const container = byId("filter-enum-fields");
    container.replaceChildren();
    const rules = integration.rules || {};
    for (const field of integration.fields.filter((item) => item.kind === "enum")) {
      const current = normalizedSet(rules[field.key]);
      const group = element("fieldset", { className: "filtering-enum-group" });
      group.append(element("legend", { text: t(field.label) }));
      const choices = element("div", { className: "filtering-choice-grid" });
      const hints = [];
      for (const choice of enumChoices(field.values)) {
        // The checkbox keeps the values; its label is the translated vocabulary.
        const stored = storedChoiceValues(choice, current);
        const input = element("input", { type: "checkbox", value: choice.values[0] });
        input.dataset.filterEnum = field.key;
        input.dataset.filterValues = JSON.stringify(choice.values);
        input.dataset.filterStored = JSON.stringify(stored);
        const partial = enumChoicePartial(choice, stored);
        input.checked = stored.length > 0 && !partial;
        input.indeterminate = partial;
        if (partial) {
          // The saved rule matches only these values; checking the box covers
          // all of the choice's values. The hint is a full-width line under
          // the choices, so the chip grid keeps its widths, and it describes the checkbox for screen readers.
          const id = `filtering-choice-hint-${field.key}-${choice.values[0]}`.replace(/[^\w-]/g, "-");
          const hint = element("small", {
            className: "filtering-choice-hint",
            text: t("{0}: {1}", choice.label, t("Matches {0} only", stored.join(", "))),
            attributes: { id },
          });
          input.setAttribute("aria-describedby", id);
          input.addEventListener("change", () => {
            hint.remove();
            input.removeAttribute("aria-describedby");
          }, { once: true });
          hints.push(hint);
        }
        choices.append(element("label", { className: "filtering-choice" }, [input, element("span", { text: choice.label })]));
      }
      group.append(choices, ...hints);
      container.append(group);
    }
  }

  // Example values for the text fields' placeholders: values as the integrations send them, so they are the same in
  // every language; only "e.g. {0}" is translated.
  const FIELD_EXAMPLES = {
    action: "completed", actor: "octocat", address: "192.0.2.10", alarm_id: "64f1c2a9e1",
    alarm_name: "Motion detected", alert_id: "42", alert_name: "HighCPUUsage", alert_rule: "CPU above 90%",
    alert_source: "docker", application: "Hybrid Backup Sync", area: "Garage",
    authentication_method: "internal", backup_task: "Daily backup", branch: "main", category: "Storage",
    classification: "urgent", client: "laptop-01", client_ip: "192.0.2.25", client_mac: "aa:bb:cc:dd:ee:ff",
    commit: "3f2c1ab", component: "sensor", condition_operator: "greater than", condition_source: "Camera 1",
    controller: "Default", created_by: "admin", creator: "analyst", dashboard: "Infrastructure",
    datasource: "Prometheus", description: "Disk usage is above 90%", device: "Living room sensor",
    disk: "Drive 2", download_client: "qBittorrent", endpoint: "/api/states", entity_id: "sensor.garage_door",
    error_code: "503", event_id: "SEL-0042", event_name: "Client connected", event_state: "triggered",
    event_title: "Pool degraded", event_type: "Download", fingerprint: "5ad3f0c1e2b4", folder: "Production",
    group: "Operations", group_key: "{}:{alertname=\"HighCPUUsage\"}", guest: "vm-web-01", health_type: "IndexerStatusCheck",
    host: "web-01", host_alias: "Web server 01", instance: "web-01:9100", job: "node", job_id: "42",
    job_name: "Nightly backup", labels: "team=ops", last_device_name: "AP-Office", mailbox: "alerts@example.com",
    media_title: "The Expanse", message: "Disk usage is above 90%", message_id: "PSU0003", metric: "cpu",
    mode: "delta", model: "DS920+", namespace: "monitoring", nas_name: "nas-01", native_state: "CRIT",
    network_name: "Office LAN", network_subnet: "192.0.2.0/24", network_vlan: "20", node: "pve-01",
    notification_type: "PROBLEM", object_type: "SERVICE", operational_data: "CPU 97%", organization: "Main Org.",
    origin: "System", package: "Hyper Backup", panel: "CPU usage", pod: "api-7d9f8", previous_state: "OK",
    problem_id: "12345", problem_name: "High CPU load", provider: "imap", question: "Daily sales",
    question_id: "17", receiver: "ops-team", recipient: "ops@example.com", registry: "Base.1.12",
    repository: "acme/web", retry_seconds: "60", rule: "Backup failures", run_id: "12345", sender: "noreply@example.com",
    sender_domain: "example.com", sensor: "CPU1 Temp", service: "HTTP", site: "main", source_ip: "192.0.2.50",
    source_label: "docker-host-01", storage: "local-lvm", storage_pool: "Pool 1", subject: "Backup failed",
    summary: "Disk usage is above 90%", system: "server-01", tags: "critical", task: "Daily backup",
    template: "Deploy web", title: "Disk failure", trigger_device: "Camera 1", trigger_key: "motion",
    username: "admin", version: "1.4.2", vm: "vm-web-01", vmid: "101", volume: "volume1",
    wifi_band: "5 GHz", wifi_channel: "36", wifi_name: "Office", workflow: "CI",
  };

  function fieldPlaceholder(field) {
    if (field.placeholder) return t(field.placeholder);
    // A name the user gives (a host alias) is an example in the reader's
    // language ("z. B. Webserver 01"); values an integration sends stay as
    // they are sent.
    const value = field.key === "host_alias" ? t("Web server 01") : FIELD_EXAMPLES[field.key];
    return value ? t("e.g. {0}", value) : "";
  }

  function operatorSelect(field) {
    const select = element("select", {
      className: "filtering-operator",
      dataset: { filterOperator: field.key },
      // Named after the visible field label.
      attributes: { "aria-label": t("How {0} matches", t(field.label)) },
    });
    const options = [
      ["equals", t("equals")],
      ["wildcard", t("matches wildcard")],
      ["contains", t("contains")],
    ];
    const current = filteringState.operators.get(field.key) || "equals";
    for (const [value, label] of options) {
      const option = element("option", { value, text: label });
      if (value === current) option.selected = true;
      select.append(option);
    }
    return select;
  }

  function renderTextFields() {
    const integration = filteringState.integration;
    const container = byId("filter-text-fields");
    container.replaceChildren();
    const rules = integration.rules || {};
    for (const field of integration.fields.filter((item) => item.kind === "text" && filteringState.activeTextFields.has(item.key))) {
      const values = Array.isArray(rules[field.key]) ? rules[field.key] : [];
      const operator = filteringState.operators.get(field.key) || inferOperator(values);
      const input = element("input", {
        value: displayTextValues(values, operator),
        attributes: { "data-filter-text": field.key, placeholder: fieldPlaceholder(field), autocomplete: "off", "aria-label": t(field.label) },
      });
      const clear = actionButtonForFilter("×", "remove-field", field.key, "secondary");
      clear.classList.add("filtering-field-remove");
      clear.setAttribute("aria-label", t("Remove {0}", t(field.label)));
      container.append(element("div", { className: "filtering-text-field" }, [
        element("strong", { text: t(field.label) }),
        operatorSelect(field),
        input,
        clear,
      ]));
    }
  }

  function renderAddFieldChoices() {
    const integration = filteringState.integration;
    const select = byId("filter-add-field-select");
    const row = byId("filter-add-field-row");
    select.replaceChildren();
    const fields = integration.fields.filter((item) => item.kind === "text" && !filteringState.activeTextFields.has(item.key));
    row.hidden = fields.length === 0;
    if (!fields.length) return;
    select.append(element("option", { text: t("Add another field…"), value: "" }));
    fields.forEach((field) => select.append(element("option", { text: t(field.label), value: field.key })));
  }

  function addTextField() {
    const key = byId("filter-add-field-select").value;
    if (!key) return;
    filteringState.activeTextFields.add(key);
    filteringState.operators.set(key, "equals");
    renderTextFields();
    renderAddFieldChoices();
  }

  function removeTextField(key) {
    filteringState.activeTextFields.delete(key);
    if (filteringState.integration && filteringState.integration.rules) delete filteringState.integration.rules[key];
    renderTextFields();
    renderAddFieldChoices();
  }

  function editorRules() {
    const integration = filteringState.integration;
    const rules = {};
    for (const field of integration.fields.filter((item) => item.kind === "enum")) {
      const inputs = [...document.querySelectorAll(`[data-filter-enum="${CSS.escape(field.key)}"]`)];
      const selected = inputs.filter((input) => input.checked || input.indeterminate).flatMap(enumChoiceValues);
      if (selected.length > 0) rules[field.key] = selected;
    }
    for (const field of integration.fields.filter((item) => item.kind === "text")) {
      const input = document.querySelector(`[data-filter-text="${CSS.escape(field.key)}"]`);
      if (!input) continue;
      const operatorNode = document.querySelector(`[data-filter-operator="${CSS.escape(field.key)}"]`);
      const operator = operatorNode ? operatorNode.value : "equals";
      let values = String(input.value || "").split(",").map((value) => value.trim()).filter(Boolean);
      if (operator === "contains") values = values.map((value) => `*${value.replace(/^\*|\*$/g, "")}*`);
      if (values.length) rules[field.key] = values;
    }
    return rules;
  }

  // The toast after saving an integration filter, from the saved state.
  function filterSavedMessage(saved, destinationFiltering) {
    if (saved?.filter_enabled) {
      return destinationFiltering
        ? t("Filter saved and enabled.")
        : t("Filter saved. It takes effect when destination filtering is enabled.");
    }
    return saved?.configured ? t("Filter saved but disabled.") : t("No filter configured; all notifications are allowed.");
  }

  async function saveIntegration() {
    const integration = filteringState.integration;
    const destination = filteringState.destinationView && filteringState.destinationView.destination;
    if (!integration || !destination || !currentDestinationCanManage()) return;
    await saveFilterName();
    const conditions = editorRules();
    const policy = Object.keys(conditions).length
      ? { policy: [{ action: "block", conditions }] }
      : { policy: [] };
    const toggle = document.querySelector('[data-filter-toggle-context="editor"]');
    const enabled = Boolean(toggle && toggle.checked && Object.keys(conditions).length);
    const response = await request(
      `/filters/destinations/${destination.id}/sources/${encodeURIComponent(integration.source)}`,
      { method: "PUT", body: { rules: policy, enabled } },
    );
    const index = filteringState.destinationView.integrations.findIndex((item) => item.source === integration.source);
    if (index >= 0) filteringState.destinationView.integrations[index] = response.integration;
    filteringState.integration = null;
    renderIntegrationStep();
    await loadOverview();
    document.dispatchEvent(new CustomEvent("nowlert:routing-topology-changed"));
    // The message follows the saved state the list shows: an integration
    // filter switched on stays without effect while destination filtering is
    // off.
    const listed = (filteringState.overview?.filters || []).find((item) => item.destination_id === destination.id);
    const destinationFiltering = (listed || destination).filtering_enabled !== false;
    toast(filterSavedMessage(response.integration, destinationFiltering), "success");
  }

  async function toggleIntegration(source, enabled) {
    const view = filteringState.destinationView;
    if (!view || !currentDestinationCanManage()) return;
    const integration = view.integrations.find((item) => item.source === source);
    if (!integration) return;
    if (!integration.configured && enabled) {
      openIntegrationEditor(source);
      return;
    }
    const response = await request(
      `/filters/destinations/${view.destination.id}/sources/${encodeURIComponent(source)}`,
      { method: "PUT", body: { enabled } },
    );
    const index = view.integrations.findIndex((item) => item.source === source);
    if (index >= 0) view.integrations[index] = response.integration;
    renderIntegrationStep();
    await loadOverview();
    document.dispatchEvent(new CustomEvent("nowlert:routing-topology-changed"));
    toast(enabled ? t("Filter enabled.") : t("Filter disabled; saved rules were kept."), "success");
  }

  async function removeIntegrationFilter() {
    const integration = filteringState.integration;
    const view = filteringState.destinationView;
    if (!integration || !view || !currentDestinationCanManage()) return;
    const accepted = await confirmAction(
      t("Remove integration filter?"),
      t("The saved {0} filter rules will be deleted.", (integration.name ? t(integration.name) : sourceName(integration.source))),
      t("Remove filter"),
    );
    if (!accepted) return;
    await request(`/filters/destinations/${view.destination.id}/sources/${encodeURIComponent(integration.source)}`, { method: "DELETE" });
    filteringState.destinationView = await request(`/filters/destinations/${view.destination.id}`);
    filteringState.integration = null;
    renderIntegrationStep();
    await loadOverview();
    document.dispatchEvent(new CustomEvent("nowlert:routing-topology-changed"));
    toast(t("Integration filter removed."));
  }

  async function deleteDestinationFilter(destinationId) {
    const policy = overviewPolicy(destinationId);
    if (!policyCanManage(policy)) return;
    // Named, like the other delete confirmations.
    const name = policy?.destination_name || "";
    const accepted = await confirmAction(
      name ? t("Delete the filter for “{0}”?", name) : t("Delete destination filter?"),
      t("Every saved integration filter for this destination will be cleared. Routing is not changed."),
      t("Delete filter"),
    );
    if (!accepted) return;
    await request(`/filters/destinations/${destinationId}`, { method: "DELETE" });
    await loadOverview();
    document.dispatchEvent(new CustomEvent("nowlert:routing-topology-changed"));
    toast(t("Destination filter deleted."));
  }

  function closeDialog() {
    const dialog = byId("filtering-dialog");
    if (dialog && dialog.open) dialog.close();
    filteringState.destinationView = null;
    filteringState.integration = null;
  }

  async function handleFilterAction(button) {
    const action = button.dataset.filterAction;
    const id = button.dataset.filterId || "";
    if (action === "new-filter") return openNewFilter();
    if (action === "close") {
      closeDialog();
      await loadOverview();
      return;
    }
    if (action === "finish") {
      await saveFilterName();
      closeDialog();
      await loadOverview();
      return;
    }
    if (action === "continue-destination") return continueDestination();
    if (action === "view-destination-filter") return openReadOnlyDestinationFilter(id);
    if (action === "manage-destination") return openDestinationFilter(id);
    if (action === "configure-integration") return openIntegrationEditor(id);
    if (action === "back-integrations") return renderIntegrationStep();
    if (action === "add-field") return addTextField();
    if (action === "remove-field") return removeTextField(id);
    if (action === "save-integration") return saveIntegration();
    if (action === "remove-integration-filter") return removeIntegrationFilter();
    if (action === "delete-destination-filter") return deleteDestinationFilter(id);
  }

  function bindFilteringEvents() {
    document.addEventListener("click", (event) => {
      // A click can target the document itself.
      if (!(event.target instanceof Element)) return;
      const overviewToggle = event.target.closest("button[data-filter-overview-toggle]");
      if (overviewToggle) {
        event.preventDefault();
        togglePolicyFilterDetail(overviewToggle);
        return;
      }
      const button = event.target.closest("button[data-filter-action]");
      if (!button) return;
      event.preventDefault();
      handleFilterAction(button).catch((error) => toast(uiErrorMessage(error, t("The filtering action failed.")), "error"));
    });
    document.addEventListener("change", (event) => {
      // A change event can target the document itself.
      if (!(event.target instanceof Element)) return;
      const operator = event.target.closest("select[data-filter-operator]");
      if (operator) filteringState.operators.set(operator.dataset.filterOperator, operator.value);
      const toggle = event.target.closest("input[data-filter-toggle]");
      if (!toggle || toggle.dataset.filterToggleContext === "editor") return;
      toggleIntegration(toggle.dataset.filterToggle, toggle.checked).catch((error) => {
        toggle.checked = !toggle.checked;
        toast(uiErrorMessage(error, t("The filter state could not be changed.")), "error");
      });
    });
    const dialog = byId("filtering-dialog");
    // Escape in an integration's editor goes back to the integration list
    // first, like its Cancel, and closes the wizard only
    // from the other steps. The key is handled before the dialog's close
    // request, which a browser may not let a page cancel.
    dialog.addEventListener("keydown", (event) => {
      // Escape that ends an IME composition stays in the field.
      if (event.key !== "Escape" || event.isComposing || byId("filter-editor-step")?.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      renderIntegrationStep();
    });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      if (!byId("filter-editor-step")?.hidden) {
        renderIntegrationStep();
        return;
      }
      closeDialog();
    });
  }

  function wrapNavigation() {
    const previousNavigate = navigate;
    navigate = function filteringNavigate(view, historyMode = "push") {
      if (view === "routes") view = "destinations";
      if (view === "filtering") {
        const title = byId("page-title");
        if (title) delete title.dataset.i18nSource;
      }
      const result = previousNavigate(view, historyMode);
      if (state.currentView === "filtering") {
        const pageTitle = byId("page-title");
        if (pageTitle) byId("page-title").textContent = VIEW_TITLES.filtering;
        loadOverview().catch((error) => toast(uiErrorMessage(error, t("Filtering could not be loaded.")), "error"));
      }
      return result;
    };
  }

  const previousExpireSession = expireSession;
  expireSession = function filteringExpireSession(options = {}) {
    filteringState.overview = null;
    filteringState.destinationView = null;
    filteringState.integration = null;
    if (options.preserveCache !== true) state.filteringOverview = null;
    return previousExpireSession(options);
  };

  installNavigation();
  installView();
  installDialog();
  normalizeRoutingFlowCopy();
  bindFilteringEvents();
  wrapNavigation();
  if (state.currentView === "filtering") navigate("filtering", "replace");
  if (state.currentView === "routes") navigate("destinations", "replace");
})();
