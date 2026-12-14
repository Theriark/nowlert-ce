"use strict";

/* Reference-screen acceptance layer. API behavior remains owned by the existing WebUI. */
(() => {
  const USER_PAGE_SIZE = 20;
  const TOKEN_PAGE_SIZE = 6;
  const PREVIEW_DEFAULT_SEVERITIES = ["critical", "warning", "info"];
  const PREVIEW_MAX_CONCURRENT_REQUESTS = 4;
  let userFilter = "all";
  let userQuery = "";
  let userPage = 1;
  // Account events come from their own audit query; the general audit list is
  // usually all mailbox syncs and health checks.
  let userActivity = null;
  let userActivityOwner = null;
  let userActivityLoadedAt = 0;
  let userActivityLoading = false;
  // Recent activity was read once and then only every
  // 30 s, so a user created, disabled, enabled, reset or deleted on this page
  // did not show. It is read again whenever the Users page opens and
  // whenever the user list changes; a change during a read reads once more.
  let userActivityReloadQueued = false;
  let userListSignature = "";
  let tokenQuery = "";
  let tokenPage = 1;
  let previewDestinationId = "";
  let previewScenarioDestinationId = "";
  let previewAssignedRouteIds = new Set();
  let previewRouteSelection = new Set();
  let previewRouteMoreOpen = false;
  // Another account: the Users and API access lists, their searches, pages
  // and activity, and the Preview choices start again.
  document.addEventListener("nowlert:account-reset", () => {
    userFilter = "all";
    userQuery = "";
    userPage = 1;
    userActivity = null;
    userActivityOwner = null;
    userActivityLoadedAt = 0;
    userActivityLoading = false;
    userActivityReloadQueued = false;
    userListSignature = "";
    tokenQuery = "";
    tokenPage = 1;
    previewDestinationId = "";
    previewScenarioDestinationId = "";
    previewAssignedRouteIds = new Set();
    previewRouteSelection = new Set();
    previewRouteMoreOpen = false;
    accountHealthRequest = null;
    accountHealthFailed = false;
  });
  let syncQueued = false;

  const ref = (tag, className = "", text = "") => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== "") node.textContent = text;
    if (typeof ensureFormFieldIdentity === "function") ensureFormFieldIdentity(node);
    return node;
  };

  function forceSecurityTitle() {
    if (state.currentView !== "account") return;
    const title = byId("page-title");
    if (!title) return;
    setUiText(title, t("Security"));
    title.removeAttribute("data-i18n-source");
  }

  function destinationForPreview() {
    const id = byId("preview-destination-id")?.value || previewDestinationId;
    return (state.destinations || []).find((item) => item.id === id) || null;
  }

  function previewProvider(destination) {
    const type = destination?.output_type || "";
    return (typeof OUTPUT_NAMES === "object" && OUTPUT_NAMES[type])
      || (typeof friendlyName === "function" ? friendlyName(type) : type)
      || t("Destination");
  }

  function assignedRouteIds(destinationId) {
    const selected = new Set();
    const destination = (state.destinations || []).find((item) => item.id === destinationId);
    for (const id of destination?.route_ids || []) selected.add(id);
    for (const route of state.routes || []) {
      if (!route?.id) continue;
      if (String(route.destination_id || "") === String(destinationId || "")) selected.add(route.id);
      if (Array.isArray(route.destination_ids) && route.destination_ids.includes(destinationId)) selected.add(route.id);
    }
    return selected;
  }

  function routeLabel(route) {
    if (typeof routeSourceDescriptor === "function") {
      return routeSourceDescriptor(route.source, route.input_type).integration;
    }
    return typeof sourceName === "function" ? sourceName(route.source) : String(route.source || t("Route"));
  }

  function assignedPreviewRoutes() {
    return (state.routes || []).filter((route) => previewAssignedRouteIds.has(route.id));
  }

  function selectedPreviewRoutes() {
    return (state.routes || []).filter((route) => previewRouteSelection.has(route.id));
  }

  function previewDeclaredSeverities(route) {
    if (typeof routeFilterValuesForSource === "function") {
      return routeFilterValuesForSource(route.source, "severities")
        .map((value) => String(value || "").trim())
        .filter(Boolean);
    }
    const integration = (state.integrations || []).find(
      (item) => item.id === route.source || item.source === route.source,
    );
    const values = integration?.route_filters?.severities;
    return Array.isArray(values)
      ? values.map((value) => String(value || "").trim()).filter(Boolean)
      : [];
  }

  function previewAvailableSeverities() {
    const values = [];
    const seen = new Set();
    const routes = selectedPreviewRoutes();
    for (const route of routes) {
      for (const severity of previewDeclaredSeverities(route)) {
        const key = severity.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        values.push(severity);
      }
    }
    // Sources without a severity vocabulary (for example Xen Orchestra) add
    // nothing above; offer the defaults only when no route declares any.
    return values.length || !routes.length ? values : PREVIEW_DEFAULT_SEVERITIES.slice();
  }

  function refreshPreviewSeverityOptions() {
    const select = byId("preview-severity");
    if (!select) return;
    const current = String(select.value || "").toLowerCase();
    const values = previewAvailableSeverities();
    select.replaceChildren();
    if (!values.length) {
      select.append(new Option(t("No severities available"), ""));
      select.disabled = true;
      return;
    }
    select.disabled = false;
    for (const severity of values) {
      select.append(new Option(
        typeof capitalize === "function" ? capitalize(severity) : severity,
        severity,
      ));
    }
    const preserved = values.find((value) => value.toLowerCase() === current);
    select.value = preserved || values[0];
  }

  function previewRouteSupportsSeverity(route, severity) {
    const wanted = String(severity || "").trim().toLowerCase();
    if (!wanted || !route) return false;
    const declared = previewDeclaredSeverities(route);
    // A source that declares no severities applies to every severity; it must
    // not drop out of the preview because another route chose the selection.
    if (!declared.length) return true;
    return declared.some((value) => value.toLowerCase() === wanted);
  }

  function previewRequestFailure(error) {
    const status = Number(error?.status) || 0;
    if (status < 500) return uiErrorMessage(error, t("Preview request failed."));
    const reference = typeof error.reference === "string"
      && /^[a-z0-9]{6,32}$/i.test(error.reference) ? t(", reference {0}", error.reference) : "";
    return t("Preview request failed (HTTP {0}{1}).", status, reference);
  }

  async function previewRunLimited(items, limit, worker) {
    const results = new Array(items.length);
    let next = 0;
    const lanes = Array.from(
      { length: Math.max(1, Math.min(limit, items.length)) },
      async () => {
        while (next < items.length) {
          const index = next;
          next += 1;
          results[index] = await worker(items[index], index);
        }
      },
    );
    await Promise.all(lanes);
    return results;
  }

  function beginPreviewScenario(destinationId) {
    previewScenarioDestinationId = String(destinationId || "");
    previewAssignedRouteIds = assignedRouteIds(previewScenarioDestinationId);
    // An assignment can name a route this account can no longer see (a stale
    // route_ids entry). Such an id resolves to no row, so it must not count:
    // the summary, the drawer counter and the option list all agree on the
    // resolved routes.
    const resolvable = new Set((state.routes || []).map((route) => route?.id).filter(Boolean));
    previewAssignedRouteIds = new Set([...previewAssignedRouteIds].filter((id) => resolvable.has(id)));
    previewRouteSelection = new Set(previewAssignedRouteIds);
    previewRouteMoreOpen = false;
    renderPreviewRouteSummary();
    renderPreviewRouteOptions();
    refreshPreviewSeverityOptions();
  }

  function previewScenarioEvent(route, severity, destination) {
    const source = route.source === "*" ? "nowlert" : route.source;
    const sampleFactory = window.nowlertSourceTestSample;
    const fallback = typeof sampleEvent === "function"
      ? sampleEvent()
      : {
          schema: "nowlert.event.v1",
          title: t("Synthetic Nowlert preview"),
          message: "",
          status: "active",
          metadata: {},
        };
    const event = typeof sampleFactory === "function"
      ? sampleFactory(source, destination)
      : { ...fallback, source };
    const message = String(byId("preview-message")?.value || "").trim();
    return {
      ...event,
      schema: "nowlert.event.v1",
      source,
      message: message || event.message,
      severity,
      status: "active",
      metadata: {
        ...(event.metadata || {}),
        severity,
        route_id: route.id,
        route_name: route.name || routeLabel(route),
      },
    };
  }

  // The message styles Preview offers: exactly those the editor offers for
  // the destination's type, in the editor's order, starting on the saved
  // style. A
  // type whose preview has no style choice (email, MQTT, ntfy, Nowlert
  // Mobile, whose preview always uses the saved style) shows no field.
  const PREVIEW_STYLE_TYPES = new Set(["discord", "webhook", "teams", "slack"]);

  function previewStyleChoices(destination) {
    if (!destination || !PREVIEW_STYLE_TYPES.has(destination.output_type)) return null;
    const field = typeof destinationDefinition === "function"
      ? (destinationDefinition(destination.output_type)?.settings || []).find((item) => item.key === "message_style")
      : null;
    const choices = field?.choices?.length
      ? field.choices
      : [["modern", t("Modern Card")], ["classic", t("Classic Card")]];
    const settings = destination.settings || {};
    const saved = destination.output_type === "discord"
      ? (settings.message_style === "classic" || settings.components_v2 === false ? "classic" : "modern")
      : settings.message_style;
    const values = choices.map(([value]) => value);
    return { choices, selected: values.includes(saved) ? saved : (field?.default || values[0]) };
  }

  function previewMessageStyle(destination) {
    const select = byId("reference-preview-message-style");
    if (!previewStyleChoices(destination) || !select) return null;
    return select.value === "classic" ? "classic" : "modern";
  }

  function syncPreviewMessageStyle(destination) {
    const select = byId("reference-preview-message-style");
    if (!select || !destination) return;
    const styles = previewStyleChoices(destination);
    const field = select.closest("label");
    select.replaceChildren();
    if (!styles) {
      select.disabled = true;
      if (field) field.hidden = true;
      return;
    }
    if (field) field.hidden = false;
    select.append(...styles.choices.map(([value, label]) => new Option(label, value)));
    select.disabled = false;
    select.value = styles.selected;
  }

  function previewScenarioLabel(route) {
    const descriptor = typeof routeSourceDescriptor === "function"
      ? routeSourceDescriptor(route.source, route.input_type)
      : { integration: routeLabel(route), input: route.input_type || t("Input") };
    return {
      id: route.id,
      name: route.name || routeLabel(route),
      integration: descriptor.integration,
      input: descriptor.input,
    };
  }

  async function runReferencePreview(event) {
    event.preventDefault();
    const action = event.submitter?.value;
    if (action === "cancel") {
      byId("preview-dialog")?.close();
      return;
    }
    if (!["preview", "test"].includes(action)) return;

    clearError("preview-error");
    const destination = destinationForPreview();
    const resultNode = byId("preview-result");
    if (!destination || !resultNode) return;

    const selected = selectedPreviewRoutes();
    const severity = String(byId("preview-severity")?.value || "").trim();
    const applicable = selected.filter(
      (route) => previewRouteSupportsSeverity(route, severity),
    );
    const skipped = selected.filter(
      (route) => !previewRouteSupportsSeverity(route, severity),
    );
    const messageStyle = previewMessageStyle(destination);

    const renderResult = (outputs) => {
      resultNode.hidden = false;
      if (!outputs.length) {
        resultNode.textContent = "";
        return;
      }
      const payload = outputs.length === 1
        ? outputs[0]
        : {
            severity,
            ...(messageStyle ? { message_style: messageStyle } : {}),
            outputs,
          };
      // A generic webhook's notes (app.js): a Discord URL delivered
      // natively, or a delivery that would fail closed.
      const notes = webhookPreviewNotes(outputs.map((item) => item.preview));
      const json = JSON.stringify(payload, null, 2);
      resultNode.textContent = notes.length ? `${notes.join("\n")}\n\n${json}` : json;
    };

    if (!selected.length || !severity || !applicable.length) {
      renderResult([]);
      // The dialog is modal, so a toast can sit behind it; explain inside it.
      const message = !previewAssignedRouteIds.size
        ? t("This destination has no routes yet, so there is nothing to preview. Assign one with Manage routes, then try again.")
        : !selected.length
          ? t("Select at least one assigned route for this preview.")
          : t("No selected route supports this severity.");
      resultNode.hidden = true;
      if (typeof showValidationError === "function") showValidationError("preview-error", message);
      if (typeof toast === "function") toast(message, "error");
      return;
    }

    const destinationId = destination.id;
    // Each preview renders a card on the server; a bounded number run at a time.
    const responses = await previewRunLimited(
      applicable,
      PREVIEW_MAX_CONCURRENT_REQUESTS,
      async (route) => {
        const body = {
          event: previewScenarioEvent(route, severity, destination),
        };
        if (messageStyle) body.message_style = messageStyle;
        try {
          const response = await request(
            `/destinations/${destinationId}/${action}`,
            { method: "POST", body },
          );
          return {
            route: previewScenarioLabel(route),
            output: action === "preview" ? response.preview : response.result,
            destination: response.destination || null,
          };
        } catch (error) {
          return {
            route: previewScenarioLabel(route),
            error: previewRequestFailure(error),
            destination: null,
          };
        }
      },
    );

    renderResult(
      responses.map(({ route, output, error }) => ({
        route,
        ...(error
          ? { error }
          : action === "preview"
            ? { preview: output }
            : { result: output }),
      })),
    );

    if (action === "test") {
      const latestDestination = [...responses]
        .reverse()
        .find((item) => item.destination)?.destination;
      if (latestDestination) {
        const index = (state.destinations || []).findIndex(
          (item) => item.id === latestDestination.id,
        );
        if (index >= 0) state.destinations[index] = latestDestination;
        if (typeof renderDestinations === "function") renderDestinations();
        if (typeof renderFlow === "function") renderFlow();
      }
      const lastDelivery = [...responses]
        .reverse()
        .find((item) => item.output)?.output;
      if (lastDelivery) {
        state.destinationTestResults[destinationId] = {
          success: lastDelivery.success === true,
          response_status: lastDelivery.response_status || null,
          error_code: lastDelivery.error_code || "",
          safe_error: lastDelivery.safe_error || "",
          tested_at: Date.now(),
        };
        if (typeof renderDestinations === "function") renderDestinations();
        if (typeof renderFlow === "function") renderFlow();
      }
      const successes = responses.filter(
        (item) => item.output?.success === true,
      ).length;
      if (typeof toast === "function") {
        toast(
          tPlural("Test delivery: {0} of {1} route template succeeded.|Test delivery: {0} of {1} route templates succeeded.", responses.length, formatNumber(successes), formatNumber(responses.length)),
          successes === responses.length ? "success" : "error",
        );
      }
    }
  }

  function previewRouteSummaryChip(route) {
    const chip = ref("span", "reference-preview-route-chip");
    if (typeof sourceIcon === "function") chip.append(sourceIcon(route.source));
    chip.append(ref("strong", "", routeLabel(route)));
    const status = ref(
      "span",
      `reference-preview-route-state ${route.enabled === false ? "is-disabled" : "is-active"}`,
    );
    if (route.enabled === false) status.textContent = t("Disabled");
    else status.append(
      ref("span", "destination-status-dot"),
      ref("span", "destination-status-label", t("Active")),
    );
    chip.append(status);
    return chip;
  }

  function closePreviewRouteMore() {
    previewRouteMoreOpen = false;
    const menu = byId("reference-preview-route-more-menu");
    const toggle = byId("reference-preview-route-more-toggle");
    if (menu) menu.hidden = true;
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  }

  function renderPreviewRouteSummary() {
    const count = byId("reference-preview-route-summary");
    const chips = byId("reference-preview-route-chips");
    if (!count || !chips) return;
    const selected = selectedPreviewRoutes();
    count.textContent = previewAssignedRouteIds.size
      ? tPlural("{0} of {1} route selected|{0} of {1} routes selected", previewAssignedRouteIds.size, formatNumber(selected.length), formatNumber(previewAssignedRouteIds.size))
      : t("No routes are assigned to this destination");
    chips.replaceChildren();
    for (const route of selected.slice(0, 3)) {
      chips.append(previewRouteSummaryChip(route));
    }
    if (selected.length <= 3) {
      previewRouteMoreOpen = false;
      return;
    }

    const wrapper = ref("span", "reference-preview-route-more-wrap");
    const toggle = ref("button", "reference-preview-route-more", t("+{0} more", formatNumber(selected.length - 3)));
    toggle.type = "button";
    toggle.id = "reference-preview-route-more-toggle";
    toggle.setAttribute("aria-expanded", previewRouteMoreOpen ? "true" : "false");
    toggle.setAttribute("aria-controls", "reference-preview-route-more-menu");

    const menu = ref("div", "reference-preview-route-more-menu");
    menu.id = "reference-preview-route-more-menu";
    menu.hidden = !previewRouteMoreOpen;
    for (const route of selected.slice(3)) {
      menu.append(previewRouteSummaryChip(route));
    }

    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      previewRouteMoreOpen = !previewRouteMoreOpen;
      menu.hidden = !previewRouteMoreOpen;
      toggle.setAttribute("aria-expanded", previewRouteMoreOpen ? "true" : "false");
    });
    wrapper.append(toggle, menu);
    chips.append(wrapper);
  }

  function renderPreviewRouteOptions() {
    const list = byId("reference-preview-route-options");
    const counter = byId("reference-preview-routes-count");
    if (!list || !counter) return;
    const query = String(byId("reference-preview-route-search")?.value || "").trim().toLowerCase();
    const assigned = assignedPreviewRoutes();
    const visible = assigned.filter((route) => !query || `${route.name || ""} ${routeLabel(route)} ${route.input_type || ""}`.toLowerCase().includes(query));
    counter.textContent = t("{0} of {1} selected", formatNumber(previewRouteSelection.size), formatNumber(assigned.length));
    list.replaceChildren();
    if (!visible.length) {
      list.append(ref("div", "route-assignment-empty reference-preview-route-empty", assigned.length ? t("No assigned routes match.") : t("No routes are assigned to this destination.")));
      return;
    }
    for (const route of visible) {
      const descriptor = typeof routeSourceDescriptor === "function"
        ? routeSourceDescriptor(route.source, route.input_type)
        : { integration: routeLabel(route), input: route.input_type || t("Input") };
      // The same name and owner rules as the editor's Manage routes drawer:
      // the display name (without the own-copy number), and the owner.
      const label = typeof routeDisplayName === "function"
        ? (routeDisplayName(route) || routeLabel(route))
        : (route.name || routeLabel(route));
      const owner = typeof routeOwnerLabel === "function" ? routeOwnerLabel(route, state.user) : "";
      const row = ref("label", "route-assignment-option reference-preview-route-option");
      const leading = ref("span", "route-assignment-option-leading reference-preview-route-leading");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = previewRouteSelection.has(route.id);
      check.setAttribute("aria-label", t("Include {0} in preview", label));
      leading.append(check);
      if (typeof sourceIcon === "function") leading.append(sourceIcon(route.source));
      const copy = ref("span", "route-assignment-option-copy");
      copy.append(
        ref("strong", "", label),
        ref("small", "", `${descriptor.integration} · ${descriptor.input}`),
        owner ? ref("small", "route-assignment-option-owner", owner) : null,
      );
      const status = ref(
        "small",
        `route-assignment-option-state ${route.enabled === false ? "disabled" : "enabled"}`,
      );
      if (route.enabled === false) status.textContent = t("Disabled");
      else status.append(
        ref("span", "destination-status-dot"),
        ref("span", "destination-status-label", t("Active")),
      );
      check.addEventListener("change", () => {
        if (check.checked) previewRouteSelection.add(route.id);
        else previewRouteSelection.delete(route.id);
        renderPreviewRouteSummary();
        refreshPreviewSeverityOptions();
        renderPreviewRouteOptions();
      });
      row.append(leading, copy, status);
      list.append(row);
    }
  }

  function closePreviewRoutes() {
    byId("reference-preview-route-drawer")?.setAttribute("hidden", "");
    byId("preview-form")?.classList.remove("reference-preview-routes-open");
    byId("preview-dialog")?.classList.remove("reference-preview-routes-open");
  }

  function openPreviewRoutes() {
    const destination = destinationForPreview();
    if (!destination) return;
    if (previewScenarioDestinationId !== String(destination.id)) {
      beginPreviewScenario(destination.id);
    }
    renderPreviewRouteSummary();
    renderPreviewRouteOptions();
    const drawer = byId("reference-preview-route-drawer");
    if (!drawer) return;
    drawer.hidden = false;
    byId("preview-form")?.classList.add("reference-preview-routes-open");
    byId("preview-dialog")?.classList.add("reference-preview-routes-open");
    requestAnimationFrame(() => byId("reference-preview-route-search")?.focus({ preventScroll: true }));
  }

  function ensurePreviewDrawer(form) {
    if (byId("reference-preview-route-drawer")) return;
    const drawer = ref("aside", "route-assignment-drawer reference-preview-route-drawer");
    drawer.id = "reference-preview-route-drawer";
    drawer.hidden = true;

    const heading = ref("div", "route-assignment-drawer-heading reference-preview-route-drawer-heading");
    const headingCopy = ref("div");
    headingCopy.append(ref("strong", "", t("Assigned routes")));
    const close = ref("button", "icon-button route-assignment-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", t("Close assigned routes"));
    close.addEventListener("click", closePreviewRoutes);
    heading.append(headingCopy, close);

    const counter = ref("strong", "route-assignment-count reference-preview-routes-count", t("0 assigned routes"));
    counter.id = "reference-preview-routes-count";

    const picker = ref("div", "route-assignment-picker");
    const popover = ref("div", "route-assignment-popover");
    const toolbar = ref("div", "route-assignment-toolbar");
    const search = document.createElement("input");
    search.id = "reference-preview-route-search";
    search.className = "reference-preview-route-search";
    search.type = "search";
    search.placeholder = t("Search assigned routes...");
    search.setAttribute("aria-label", t("Search assigned routes"));
    search.addEventListener("input", renderPreviewRouteOptions);
    toolbar.append(search);

    const actions = ref("div", "route-assignment-actions reference-preview-route-actions");
    const selectAll = ref("button", "text-button", t("Select all"));
    selectAll.type = "button";
    selectAll.addEventListener("click", () => {
      previewRouteSelection = new Set(previewAssignedRouteIds);
      renderPreviewRouteSummary();
      refreshPreviewSeverityOptions();
      renderPreviewRouteOptions();
    });
    const clear = ref("button", "text-button", t("Clear"));
    clear.type = "button";
    clear.addEventListener("click", () => {
      previewRouteSelection.clear();
      renderPreviewRouteSummary();
      refreshPreviewSeverityOptions();
      renderPreviewRouteOptions();
    });
    actions.append(selectAll, clear);

    const options = ref("div", "route-assignment-options reference-preview-route-options");
    options.id = "reference-preview-route-options";
    popover.append(toolbar, actions, options);
    picker.append(popover);

    const footer = ref("div", "route-assignment-footer");
    const done = ref("button", "button primary full reference-preview-route-done", t("Done"));
    done.type = "button";
    done.addEventListener("click", closePreviewRoutes);
    footer.append(done);

    drawer.append(heading, counter, picker, footer);
    form.append(drawer);
  }

function ensurePreviewReferenceLayout() {
    const dialog = byId("preview-dialog");
    const form = byId("preview-form");
    if (!dialog || !form) return;
    dialog.classList.add("reference-preview-dialog");
    form.classList.add("reference-preview-form");
    ensurePreviewDrawer(form);
    if (form.dataset.referencePreviewSubmit !== "1") {
      if (typeof runPreview === "function") form.removeEventListener("submit", runPreview);
      form.addEventListener("submit", runReferencePreview);
      form.dataset.referencePreviewSubmit = "1";
    }
    if (form.dataset.referencePreview === "1") return;
    form.dataset.referencePreview = "1";

    const heading = form.querySelector(":scope > .modal-heading");
    heading?.classList.add("reference-preview-heading");
    heading?.querySelector(".eyebrow")?.remove();
    const grid = form.querySelector(":scope > .form-grid");
    const sourceField = byId("preview-source")?.closest("label");
    const severityField = byId("preview-severity")?.closest("label");
    const titleField = byId("preview-event-title")?.closest("label");
    const messageField = byId("preview-message")?.closest("label");
    const result = byId("preview-result");
    const error = byId("preview-error");
    const oldActions = form.querySelector(":scope > .preview-actions");
    const oldHelp = form.querySelector(":scope > .field-help");
    const drawer = byId("reference-preview-route-drawer");

    const fields = ref("div", "reference-preview-fields");
    const simpleField = (label, id, element) => {
      const field = ref("label", "reference-preview-field");
      field.append(ref("span", "", label), element);
      element.id = id;
      return field;
    };
    const style = document.createElement("select");
    style.append(new Option(t("Modern Card"), "modern"), new Option(t("Classic Card"), "classic"));
    if (severityField) severityField.className = "reference-preview-field";
    fields.append(
      severityField || ref("div"),
      simpleField(t("Message style"), "reference-preview-message-style", style),
    );

    const routing = ref("section", "reference-preview-routing");
    routing.append(ref("span", "reference-preview-routing-icon", "⌘"));
    const routingCopy = ref("div", "reference-preview-routing-copy");
    routingCopy.append(ref("strong", "", t("Routing")));
    const routeCount = ref("span", "", t("0 routes assigned")); routeCount.id = "reference-preview-route-summary";
    const chips = ref("div", "reference-preview-route-chips"); chips.id = "reference-preview-route-chips";
    routingCopy.append(routeCount, chips);
    const manage = ref("button", "button primary reference-preview-manage-routes", t("Manage routes"));
    manage.type = "button";
    manage.addEventListener("click", openPreviewRoutes);
    routing.append(routingCopy, manage);

    if (messageField) messageField.className = "reference-preview-message";

    const output = ref("section", "reference-preview-output");
    const outputHeading = ref("div", "reference-preview-output-heading");
    const outputTitle = ref("div", "reference-preview-output-title");
    outputTitle.append(ref("span", "reference-preview-code-icon", "</>"), ref("strong", "", t("Preview output")));
    const outputTools = ref("div", "reference-preview-output-actions");
    outputTools.append(ref("span", "reference-preview-json-label", t("JSON")));
    const copy = ref("button", "button secondary", t("Copy"));
    copy.type = "button";
    copy.addEventListener("click", async () => {
      const text = result?.textContent || "";
      if (!text) return;
      try { await navigator.clipboard.writeText(text); if (typeof toast === "function") toast(t("Preview copied.")); }
      catch (_error) { if (typeof toast === "function") toast(t("Preview could not be copied."), "error"); }
    });
    outputTools.append(copy);
    outputHeading.append(outputTitle, outputTools);
    output.append(outputHeading);
    if (result) { result.classList.add("reference-preview-result"); output.append(result); }

    const native = ref("div", "reference-preview-native-fields");
    if (sourceField) native.append(sourceField);
    if (titleField) native.append(titleField);
    grid?.remove();
    oldHelp?.setAttribute("hidden", "");
    if (oldActions) {
      oldActions.classList.add("reference-preview-actions");
      const test = byId("test-button");
      const preview = byId("preview-button");
      if (test && preview) oldActions.replaceChildren(test, preview);
    }
    for (const node of [fields, routing, messageField, output, error, native, oldActions, oldHelp]) {
      if (node) form.insertBefore(node, drawer);
    }
  }

  function syncPreviewReference() {
    ensurePreviewReferenceLayout();
    const destination = destinationForPreview();
    if (!destination) return;
    previewDestinationId = destination.id;
    if (previewScenarioDestinationId !== String(destination.id)) {
      beginPreviewScenario(destination.id);
    }
    if (byId("preview-title")) byId("preview-title").textContent = t("Preview {0}", destination.name);
    syncPreviewMessageStyle(destination);
    renderPreviewRouteSummary();
    renderPreviewRouteOptions();
    refreshPreviewSeverityOptions();
  }

  function metric(label, id, detail, icon) {
    const card = ref("article", "reference-user-metric");
    card.append(ref("span", "reference-user-metric-icon", icon));
    const copy = ref("div", "reference-user-metric-copy");
    copy.append(ref("span", "", label));
    const value = ref("strong", "", "0"); value.id = id;
    const small = ref("small", "", detail); small.id = `${id}-detail`;
    copy.append(value, small); card.append(copy); return card;
  }

  function ensureUsersReferenceLayout() {
    const section = byId("view-users");
    const panel = section?.querySelector(":scope > .table-panel");
    if (!section || !panel) return;
    section.classList.add("reference-users-page");
    const add = section.querySelector('[data-action="new-user"]') || document.querySelector('[data-action="new-user"]');
    if (add) add.textContent = t("+ New user");
    if (section.dataset.referenceUsers === "1") return;
    section.dataset.referenceUsers = "1";

    const overview = ref("div", "reference-users-overview");
    const metrics = ref("div", "reference-users-metrics");
    metrics.append(
      metric(t("Total users"), "reference-users-total", t("All local accounts"), "◎"),
      metric(t("Active users"), "reference-users-active", t("0% enabled"), "●"),
      metric(t("Admins"), "reference-users-admins", t("0% of users"), "◇"),
      metric(t("Never logged in"), "reference-users-never", t("Haven't signed in yet"), "◷"),
    );
    const recent = ref("aside", "reference-users-recent");
    const recentHead = ref("div", "reference-users-recent-heading");
    const recentToggle = ref("button", "reference-users-recent-toggle", t("View all ›"));
    recentToggle.type = "button";
    recentToggle.setAttribute("aria-haspopup", "dialog");
    recentToggle.setAttribute("aria-controls", "reference-users-activity-dialog");
    recentToggle.addEventListener("click", openUserActivityDialog);
    recentHead.append(ref("strong", "", t("⚡ Recent activity")), recentToggle);
    const recentList = ref("div", "reference-users-recent-list"); recentList.id = "reference-users-recent-list";
    recent.append(recentHead, recentList); overview.append(metrics, recent); panel.before(overview);

    const controls = ref("div", "reference-users-controls");
    const search = document.createElement("input");
    search.type = "search"; search.id = "reference-user-search"; search.placeholder = t("Search users by name or ID..."); search.setAttribute("aria-label", t("Search users"));
    search.addEventListener("input", () => { userQuery = search.value.trim().toLowerCase(); userPage = 1; syncUsersReference(); });
    const tabs = ref("div", "reference-users-filter-tabs");
    for (const [value, label] of [["all", t("All users")], ["admin", t("Admins")], ["user", t("Standard users")]]) {
      const button = ref("button", "reference-user-filter", label); button.type = "button"; button.dataset.userFilter = value;
      button.addEventListener("click", () => { userFilter = value; userPage = 1; syncUsersReference(); }); tabs.append(button);
    }
    controls.append(search, tabs); panel.prepend(controls);
    const footer = ref("div", "reference-users-footer");
    footer.innerHTML = tHtml('<span id="reference-users-range">Showing 0 users</span><div class="reference-users-pager"><button type="button" data-reference-user-page="previous" aria-label="Previous page">‹</button><span id="reference-users-pages"></span><button type="button" data-reference-user-page="next" aria-label="Next page">›</button></div>');
    footer.querySelector('[data-reference-user-page="previous"]')?.addEventListener("click", () => { userPage = Math.max(1, userPage - 1); syncUsersReference(); });
    footer.querySelector('[data-reference-user-page="next"]')?.addEventListener("click", () => { userPage += 1; syncUsersReference(); });
    panel.append(footer);
  }

  function decorateUsers() {
    const head = document.querySelector("#view-users table thead tr");
    const rows = [...document.querySelectorAll("#user-table > tr")];
    if (!head) return rows;
    if (head.dataset.referenceUsers !== "1") {
      head.dataset.referenceUsers = "1";
      head.innerHTML = tHtml('<th class="reference-user-check"><input type="checkbox" aria-label="Select all visible users"></th><th>User</th><th>Role</th><th>Last login</th><th>Status</th><th>Actions</th>');
      head.querySelector("input")?.addEventListener("change", (event) => {
        document.querySelectorAll('#user-table tr:not([hidden]) .reference-user-row-check input').forEach((input) => { input.checked = event.target.checked; });
      });
    }
    rows.forEach((row, index) => {
      const item = (state.users || [])[index]; if (!item) return;
      row.dataset.userId = item.id; row.dataset.userRole = item.role || "user";
      if (!row.querySelector(".reference-user-row-check")) {
        const cell = document.createElement("td"); cell.className = "reference-user-row-check";
        const check = document.createElement("input"); check.type = "checkbox"; check.setAttribute("aria-label", t("Select {0}", item.username)); cell.append(check); row.prepend(cell);
      }
      const self = item.id === state.user?.id;
      const name = row.querySelector(".user-cell strong");
      if (name) {
        name.textContent = item.username;
        if (self) name.append(ref("span", "reference-current-crown", "♛"));
      }
      const actions = row.querySelector(".row-actions");
      if (self && actions && !actions.children.length) {
        const reset = ref("button", "button small secondary", t("Reset password")); reset.type = "button"; reset.disabled = true;
        const remove = ref("button", "button small danger", t("Delete")); remove.type = "button"; remove.disabled = true;
        actions.append(reset, remove);
      }
    });
    return rows;
  }

  function invalidateUserActivity() {
    userActivityLoadedAt = 0;
    if (userActivityLoading) userActivityReloadQueued = true;
  }

  function loadUserActivity() {
    if (typeof request !== "function" || userActivityLoading) return;
    if (userActivityOwner !== state.user?.id) { userActivity = null; userActivityLoadedAt = 0; }
    if (Date.now() - userActivityLoadedAt < 30_000) return;
    userActivityLoading = true;
    const owner = state.user?.id;
    request("/audit-events/page/1/size/50?category=account")
      .then((value) => {
        userActivity = value?.audit_events || [];
        userActivityOwner = owner;
        userActivityLoadedAt = Date.now();
        syncRecentActivity();
      })
      .catch(() => {})
      .finally(() => {
        userActivityLoading = false;
        if (userActivityReloadQueued) {
          userActivityReloadQueued = false;
          userActivityLoadedAt = 0;
          syncRecentActivity();
        }
      });
  }

  function userActivityEvents() {
    if (userActivity && userActivityOwner === state.user?.id) return userActivity;
    return (state.audit || []).filter((item) => /user|session|login|account/.test(`${item.action || ""} ${item.resource_type || ""} ${item.resource || ""}`.toLowerCase()));
  }

  function appendUserActivityRows(list, events, emptyText) {
    list.replaceChildren();
    if (!events.length) {
      list.append(ref("small", "reference-users-recent-empty", emptyText));
      return;
    }
    for (const item of events) {
      const row = ref("div", "reference-users-recent-row");
      row.append(ref("span", "reference-users-recent-dot"));
      // The actor as the Audit list names it: the username, the short user
      // ID, "Unauthenticated" or "System".
      // One line, cut with an ellipsis; the whole name is the tooltip.
      const actor = item.username || auditActorLabel(item);
      const actorNode = ref("strong", "reference-users-recent-actor", actor);
      actorNode.title = actor;
      row.append(actorNode);
      row.append(ref("span", "", item.action && typeof auditActionLabel === "function" ? auditActionLabel(item.action) : String(item.action || t("Activity")).replaceAll(".", " · ")));
      row.append(ref("time", "", typeof formatTime === "function" ? formatTime(item.created_at || item.timestamp || item.time) : ""));
      list.append(row);
    }
  }

  function ensureUserActivityDialog() {
    let dialog = byId("reference-users-activity-dialog");
    if (dialog) return dialog;

    dialog = ref("dialog", "modal reference-users-activity-dialog");
    dialog.id = "reference-users-activity-dialog";
    dialog.setAttribute("aria-labelledby", "reference-users-activity-title");

    const heading = ref("div", "reference-users-activity-heading");
    const copy = ref("div");
    copy.append(
      ref("h2", "", t("Recent activity")),
      ref("p", "", t("Account, user, and session activity.")),
    );
    copy.firstElementChild.id = "reference-users-activity-title";
    const close = ref("button", "icon-button", "×");
    close.type = "button";
    close.setAttribute("aria-label", t("Close recent activity"));
    close.addEventListener("click", () => dialog.close());
    heading.append(copy, close);

    const list = ref("div", "reference-users-activity-list");
    list.id = "reference-users-activity-list";
    dialog.append(heading, list);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      dialog.close();
    });
    document.body.append(dialog);
    return dialog;
  }

  function openUserActivityDialog() {
    const dialog = ensureUserActivityDialog();
    const list = byId("reference-users-activity-list");
    if (list) appendUserActivityRows(list, userActivityEvents(), t("No account activity is available."));
    if (!dialog.open) dialog.showModal();
  }

  document.addEventListener("nowlert:view-changed", (event) => {
    if (event.detail?.view !== "users") return;
    invalidateUserActivity();
    syncRecentActivity();
  });

  function syncRecentActivity() {
    const list = byId("reference-users-recent-list");
    if (!list) return;
    loadUserActivity();
    const allEvents = userActivityEvents();
    appendUserActivityRows(list, allEvents.slice(0, 2), t("No recent account activity."));
    const fullList = byId("reference-users-activity-list");
    if (fullList && byId("reference-users-activity-dialog")?.open) {
      appendUserActivityRows(fullList, allEvents, t("No account activity is available."));
    }
  }

  function syncUsersReference() {
    ensureUsersReferenceLayout();
    if (typeof isAdmin !== "function" || !isAdmin()) return;
    const users = state.users || [];
    const signature = JSON.stringify(users.map((item) => [item.id, item.username, item.role, item.enabled, item.updated_at, item.locked_until]));
    if (userListSignature && signature !== userListSignature) invalidateUserActivity();
    userListSignature = signature;
    const active = users.filter((item) => item.enabled !== false).length;
    const admins = users.filter((item) => item.role === "admin").length;
    const never = users.filter((item) => !item.last_login && !item.last_login_at).length;
    const values = { "reference-users-total": users.length, "reference-users-active": active, "reference-users-admins": admins, "reference-users-never": never };
    Object.entries(values).forEach(([id, value]) => { if (byId(id)) byId(id).textContent = value; });
    // The percentage carries the language's own sign and spacing ("50 %",
    // "%50"), so the strings take a formatted percent.
    if (byId("reference-users-active-detail")) byId("reference-users-active-detail").textContent = users.length ? t("{0} enabled", formatPercent(active / users.length * 100, 0)) : t("No accounts");
    if (byId("reference-users-admins-detail")) byId("reference-users-admins-detail").textContent = users.length ? t("{0} of users", formatPercent(admins / users.length * 100, 0)) : t("No accounts");
    const counts = { all: users.length, admin: admins, user: users.length - admins };
    document.querySelectorAll(".reference-user-filter").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.userFilter === userFilter);
      const label = button.dataset.userFilter === "admin" ? t("Admins") : button.dataset.userFilter === "user" ? t("Standard users") : t("All users");
      button.replaceChildren(document.createTextNode(label), ref("span", "", String(counts[button.dataset.userFilter])));
    });
    const rows = decorateUsers();
    const matching = users.filter((item) => (userFilter === "all" || (userFilter === "admin" ? item.role === "admin" : item.role !== "admin")) && (!userQuery || `${item.username || ""} ${item.id || ""}`.toLowerCase().includes(userQuery)));
    const pages = Math.max(1, Math.ceil(matching.length / USER_PAGE_SIZE)); userPage = Math.min(Math.max(1, userPage), pages);
    const visible = new Set(matching.slice((userPage - 1) * USER_PAGE_SIZE, userPage * USER_PAGE_SIZE).map((item) => item.id));
    const lastVisibleUserId = visible.size ? [...visible].at(-1) : null;
    rows.forEach((row) => {
      const isVisible = visible.has(row.dataset.userId);
      row.hidden = !isVisible;
      row.classList.toggle("reference-user-row-last-visible", isVisible && row.dataset.userId === lastVisibleUserId);
    });
    const start = matching.length ? (userPage - 1) * USER_PAGE_SIZE + 1 : 0; const end = matching.length ? Math.min(userPage * USER_PAGE_SIZE, matching.length) : 0;
    if (byId("reference-users-range")) byId("reference-users-range").textContent = tPlural("Showing {0}–{1} of {2} user|Showing {0}–{1} of {2} users", matching.length, formatNumber(start), formatNumber(end), formatNumber(matching.length));
    const pageBox = byId("reference-users-pages");
    if (pageBox) {
      pageBox.replaceChildren();
      for (let page = 1; page <= Math.min(5, pages); page += 1) {
        const button = ref("button", page === userPage ? "is-current" : "", String(page)); button.type = "button"; button.addEventListener("click", () => { userPage = page; syncUsersReference(); }); pageBox.append(button);
      }
    }
    const previous = document.querySelector('[data-reference-user-page="previous"]'); const next = document.querySelector('[data-reference-user-page="next"]');
    if (previous) previous.disabled = userPage <= 1; if (next) next.disabled = userPage >= pages;
    syncRecentActivity();
  }

  function ensureSettingsReferenceLayout() {
    const section = byId("view-settings");
    const form = byId("preferences-form");
    const regional = form?.closest("article.settings-card");
    const updates = byId("settings-updates");
    if (!section || !regional || !updates) return;
    section.classList.add("reference-settings-page");
    if (!section.querySelector(":scope > .reference-settings-brand")) {
      const brand = ref("div", "reference-settings-brand"); brand.innerHTML = tHtml('<strong><span></span> NOWLERT</strong><small>STAY INFORMED</small>'); section.prepend(brand);
    }
    let grid = section.querySelector(":scope > .reference-settings-grid");
    if (!grid) { grid = ref("div", "reference-settings-grid"); regional.before(grid); }
    if (regional.parentElement !== grid) grid.append(regional); if (updates.parentElement !== grid) grid.append(updates);
    regional.classList.add("reference-regional-card");
    const heading = regional.querySelector(":scope > .panel-heading");
    if (heading && heading.dataset.referenceSettings !== "1") {
      heading.dataset.referenceSettings = "1"; heading.innerHTML = tHtml('<span class="reference-settings-card-icon">◎</span><div><h2>Regional settings</h2><p>Language, timezone, and clock</p></div>');
      regional.querySelectorAll(":scope > .reference-regional-info").forEach((node) => node.remove());
      const help = { "preference-language": t("Select the language used in Nowlert."), "preference-timezone": t("Set your local timezone for timestamps."), "preference-time-format": t("Choose how timestamps are displayed.") };
      Object.entries(help).forEach(([id, text]) => { const label = byId(id)?.closest("label"); if (label && !label.querySelector(".reference-preference-help")) label.querySelector(":scope > span")?.after(ref("small", "reference-preference-help", text)); });
      const submit = form.querySelector('button[type="submit"]');
      // The same save icon as Save on Backups (a drawn disk, not a text glyph).
      if (submit) {
        submit.classList.add("backup-icon-button");
        submit.innerHTML = '<span class="backup-action-icon" aria-hidden="true"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 3h12l2 2v16H5z"></path><path d="M8 3v6h8V3M8 15h8v6H8z"></path></svg></span>';
        submit.append(ref("span", "", t("Save settings")));
        submit.parentElement?.append(ref("span", "reference-preference-save-note", t("Changes take effect as soon as you save.")));
      }
    }
    updates.classList.add("reference-updates-card");
    const toolbar = updates.querySelector(":scope > .section-toolbar"); const panel = updates.querySelector(":scope > .update-panel");
    if (toolbar && toolbar.dataset.referenceUpdates !== "1") {
      toolbar.dataset.referenceUpdates = "1"; const button = byId("platform-check-updates"); toolbar.replaceChildren();
      const copy = ref("div", "reference-update-heading-copy"); copy.innerHTML = tHtml('<span class="reference-settings-card-icon">⇩</span><div><h2>Updates</h2><p>Review the running version and any advertised Nowlert update.</p></div>'); toolbar.append(copy);
      if (button) { button.textContent = t("Check for updates"); button.className = "button secondary reference-check-updates"; toolbar.append(button); }
    }
    if (panel && panel.dataset.referenceUpdates !== "1") {
      panel.dataset.referenceUpdates = "1"; const running = byId("running-version"); const available = byId("available-version"); const status = byId("update-status");
      const statusCard = ref("section", "reference-update-status-card"); statusCard.innerHTML = tHtml('<span class="reference-update-status-icon">✓</span><div><strong id="reference-update-headline">Nowlert is up to date</strong></div>');
      if (status) statusCard.lastElementChild.append(status);
      const versions = ref("div", "reference-update-version-grid");
      for (const [label, value, note, icon] of [[t("Running version"), running, t("Currently installed version."), "↓"], [t("Available version"), available, t("Latest available version."), "↑"]]) {
        const card = ref("article", "reference-update-version-card"); card.append(ref("span", "reference-version-icon", icon)); const box = ref("div"); box.append(ref("strong", "", label)); if (value) box.append(value); box.append(ref("small", "", note)); card.append(box); versions.append(card);
      }
      const checked = ref("div", "reference-update-checked"); checked.innerHTML = tHtml('<span class="reference-update-checked-icon">◷</span><div><span id="reference-update-last-checked">Last checked —</span><small>Automatic check every 6 hours</small></div>');
      panel.replaceChildren(statusCard, versions, checked);
    }
  }

  function alignSettingsReferenceCards() {
    const form = byId("preferences-form");
    const regional = form?.closest("article.settings-card");
    const updates = byId("settings-updates");
    if (!regional || !updates) return;

    // CSS grid owns the shared row height. Do not force a measured inline
    // height: it can clip the nested Updates cards while fonts/layout settle.
    updates.style.height = "";
  }

  function syncSettingsUpdateState() {
    ensureSettingsReferenceLayout();
    const status = state.versionStatus || {}; const headline = byId("reference-update-headline"); const card = document.querySelector(".reference-update-status-card");
    // Only a completed check that found nothing newer earns the green tick.
    const unchecked = !status.check_error && !status.update_available && !status.checked_at && !status.available;
    if (headline) headline.textContent = status.check_error ? t("Update status unavailable") : status.update_available ? t("A Nowlert update is available") : unchecked ? t("Update status not checked yet") : t("Nowlert is up to date");
    const icon = card?.querySelector(".reference-update-status-icon");
    if (icon) icon.textContent = status.check_error ? "!" : status.update_available ? "↑" : unchecked ? "?" : "✓";
    if (card) { card.classList.toggle("is-update-available", Boolean(status.update_available)); card.classList.toggle("is-error", Boolean(status.check_error)); card.classList.toggle("is-unchecked", unchecked); }
    // After a failed check the time is the failed attempt, never a success.
    const time = status.checked_at ? (typeof formatTime === "function" ? formatTime(status.checked_at) : String(status.checked_at)) : "";
    if (byId("reference-update-last-checked")) {
      byId("reference-update-last-checked").textContent = status.check_error
        ? (time ? t("Last attempt {0} failed", time) : t("Last attempt failed"))
        : time ? t("Last checked {0}", time) : t("Last checked —");
    }
    document.querySelector(".reference-update-checked")?.classList.toggle("is-error", Boolean(status.check_error));
    requestAnimationFrame(alignSettingsReferenceCards);
  }

  function memberSince(user) {
    const value = user?.created_at || user?.created || user?.member_since; if (!value) return t("Unavailable");
    const number = Number(value); const date = new Date(Number.isFinite(number) ? (number < 10000000000 ? number * 1000 : number) : value); if (Number.isNaN(date.getTime())) return t("Unavailable");
    return englishMonthAbbreviation(new Intl.DateTimeFormat(state.preferences?.language || "en-GB", { year: "numeric", month: "short", day: "2-digit", timeZone: state.preferences?.timezone || "UTC" }).format(date));
  }

  function setReferenceMfaStatusIcon(icon, enabled) {
    if (!icon) return;
    icon.replaceChildren();
    icon.innerHTML = enabled
      ? '<svg data-mfa-glyph="check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.5 10 17l8.5-10"></path></svg>'
      : '<svg data-mfa-glyph="pause" viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="3.5" height="14" rx="1.2"></rect><rect x="14" y="5" width="3.5" height="14" rx="1.2"></rect></svg>';
  }

  function ensureAccountReferenceLayout() {
    const section = byId("view-account");
    const grid = section?.querySelector(":scope > .account-grid");
    const identity = grid?.querySelector(".identity-card");
    const password = grid ? [...grid.children].find((item) => item !== identity) : null;
    if (!section || !grid || !identity || !password) return;

    section.classList.add("reference-account-page");
    grid.classList.add("reference-account-grid");

    if (identity.dataset.referenceAccount !== "4") {
      identity.dataset.referenceAccount = "4";
      identity.classList.add("reference-profile-card");

      const original = [...identity.children];
      const body = ref("div", "reference-profile-body");
      original.forEach((child) => body.append(child));
      body.querySelector(":scope > div")?.classList.add("reference-profile-copy");

      const heading = ref("div", "reference-account-card-heading");
      heading.innerHTML = tHtml('<span></span><div><h2>Profile</h2><p>Manage your profile information and account access.</p></div>');

      const status = ref("aside", "reference-access-status");
      status.innerHTML = tHtml('<span class="reference-access-status-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"></path><circle cx="12" cy="10" r="2"></circle><path d="M8.5 16c.8-2 2-3 3.5-3s2.7 1 3.5 3"></path></svg></span><div class="reference-access-status-copy"><small>Access status</small><strong id="reference-access-status-value">Active</strong><p>Your account is in good standing.</p><a id="reference-system-status" class="reference-system-status" href="#audit" hidden><i></i><span class="reference-system-status-caption">System notice</span><b>All systems operational</b></a></div>');

      const meta = ref("div", "reference-account-meta");
      for (const [label, id, value, kind] of [
        [t("Account role"), "reference-account-role-value", t("Administrator"), "role"],
        [t("Member since"), "reference-account-member-value", t("Unavailable"), "member"],
        [t("MFA status"), "reference-account-mfa-value", t("Disabled"), "mfa"],
      ]) {
        const item = ref(kind === "mfa" ? "button" : "div", `reference-account-meta-item reference-account-meta-${kind}`);
        const icon = ref("span", "reference-account-meta-icon", kind === "mfa" ? "" : "◇");
        const copy = ref("div", "reference-account-meta-copy");
        copy.append(ref("small", "", label), ref("strong", "", value));
        copy.querySelector("strong").id = id;
        if (kind === "mfa") {
          item.type = "button";
          item.dataset.action = "account-mfa";
          item.setAttribute("aria-label", t("Manage multi-factor authentication. Current status: Disabled"));
          icon.classList.add("reference-account-meta-mfa-icon");
          setReferenceMfaStatusIcon(icon, false);
        }
        item.append(icon, copy);
        meta.append(item);
      }

      identity.replaceChildren(heading, body, status, meta);
    }

    if (password.dataset.referenceAccount !== "1") {
      password.dataset.referenceAccount = "1";
      password.classList.add("reference-password-card");
      const oldHeading = password.querySelector(":scope > .panel-heading");
      const form = byId("password-form");
      if (oldHeading) {
        oldHeading.classList.add("reference-password-heading");
        oldHeading.innerHTML = tHtml('<div><h2>Password & sessions</h2><p>Change your password and view your active session information.</p></div>');
      }
      const main = ref("div", "reference-password-main");
      if (form) main.append(form);
      const posture = ref("aside", "reference-security-posture");
      posture.innerHTML = tHtml('<div class="reference-posture-block"><span class="reference-posture-icon">▣</span><div><small>Active sessions</small><strong id="reference-active-sessions">1</strong></div></div><div class="reference-posture-divider"></div><div class="reference-posture-block"><span class="reference-posture-icon">◇</span><div><small>Security posture</small><strong id="reference-security-posture-value" class="reference-good">Good</strong></div></div><div class="reference-posture-divider"></div><ul><li>Password is set</li><li>Account is active</li><li id="reference-mfa-posture">MFA can be enabled</li></ul>');
      password.replaceChildren(...(oldHeading ? [oldHeading] : []), main, posture);
    }

    const tokens = byId("account-api-tokens");
    if (tokens) {
      tokens.classList.add("reference-api-tokens");
      const toolbar = tokens.querySelector(":scope > .section-toolbar, :scope > .table-panel > .section-toolbar");
      const title = toolbar?.querySelector("h2");
      if (title) title.textContent = t("Event API tokens");
      const add = toolbar?.querySelector('[data-action="new-token"]');
      if (add) add.textContent = t("+ New token");
      ensureApiTokenReferenceLayout();
    }
  }

  function ensureApiTokenReferenceLayout() {
    const tokens = byId("account-api-tokens");
    const panel = tokens?.querySelector(":scope > .table-panel");
    const table = panel?.querySelector("table");
    if (!tokens || !panel || !table) return;

    const actionHeading = table.querySelector("thead th:last-child");
    setUiText(actionHeading, t("Actions"));

    // The heading and New token sit inside the panel, as on the other
    // Security panels.
    const toolbar = tokens.querySelector(":scope > .section-toolbar");
    if (toolbar) {
      toolbar.classList.add("reference-token-panel-heading");
      panel.prepend(toolbar);
    }

    let searchBar = panel.querySelector(":scope > .reference-token-search-bar");
    if (!searchBar) {
      searchBar = ref("div", "reference-token-search-bar");
      const input = ref("input", "reference-token-search");
      input.id = "reference-token-search";
      input.type = "search";
      input.placeholder = t("Search tokens by name or ID...");
      input.setAttribute("aria-label", t("Search API tokens by name or ID"));
      input.addEventListener("input", () => {
        tokenQuery = input.value.trim().toLowerCase();
        tokenPage = 1;
        syncApiTokensReference();
      });
      searchBar.append(input);
      panel.prepend(searchBar);
    }
    // The heading stays above the search.
    const heading = panel.querySelector(":scope > .reference-token-panel-heading");
    if (heading && panel.firstElementChild !== heading) panel.prepend(heading);

    let footer = panel.querySelector(":scope > .reference-token-footer");
    if (!footer) {
      footer = ref("div", "reference-token-footer");
      const range = ref("span", "reference-token-range", t("Showing 0 API tokens"));
      range.id = "reference-token-range";
      const pager = ref("div", "reference-token-pager");
      const previous = ref("button", "", "‹");
      previous.type = "button";
      previous.dataset.referenceTokenPage = "previous";
      previous.setAttribute("aria-label", t("Previous API token page"));
      previous.addEventListener("click", () => {
        tokenPage = Math.max(1, tokenPage - 1);
        syncApiTokensReference();
      });
      const pages = ref("span", "reference-token-pages");
      pages.id = "reference-token-pages";
      const next = ref("button", "", "›");
      next.type = "button";
      next.dataset.referenceTokenPage = "next";
      next.setAttribute("aria-label", t("Next API token page"));
      next.addEventListener("click", () => {
        tokenPage += 1;
        syncApiTokensReference();
      });
      pager.append(previous, pages, next);
      footer.append(range, pager);
      panel.append(footer);
    }
  }

  function syncApiTokensReference() {
    ensureApiTokenReferenceLayout();
    const body = byId("token-table");
    if (!body) return;

    const tokens = state.tokens || [];
    const rows = [...body.children];
    const matching = [];
    rows.forEach((row, index) => {
      const item = tokens[index];
      if (!item) {
        row.hidden = true;
        return;
      }
      row.dataset.tokenId = String(item.id || "");
      const haystack = `${item.name || ""} ${item.id || ""}`.toLowerCase();
      if (!tokenQuery || haystack.includes(tokenQuery)) matching.push({ row, item });
    });

    const pages = Math.max(1, Math.ceil(matching.length / TOKEN_PAGE_SIZE));
    tokenPage = Math.min(Math.max(1, tokenPage), pages);
    const startIndex = (tokenPage - 1) * TOKEN_PAGE_SIZE;
    const visible = new Set(matching.slice(startIndex, startIndex + TOKEN_PAGE_SIZE).map((entry) => entry.row));
    rows.forEach((row) => { row.hidden = !visible.has(row); });

    const start = matching.length ? startIndex + 1 : 0;
    const end = matching.length ? Math.min(startIndex + TOKEN_PAGE_SIZE, matching.length) : 0;
    const range = byId("reference-token-range");
    if (range) range.textContent = matching.length
      ? tPlural("Showing {0}–{1} of {2} API token|Showing {0}–{1} of {2} API tokens", matching.length, formatNumber(start), formatNumber(end), formatNumber(matching.length))
      : t("Showing 0 API tokens");

    const pageBox = byId("reference-token-pages");
    if (pageBox) {
      pageBox.replaceChildren();
      for (let page = 1; page <= pages; page += 1) {
        const button = ref("button", page === tokenPage ? "is-current" : "", String(page));
        button.type = "button";
        button.setAttribute("aria-label", t("API token page {0}", formatNumber(page)));
        button.addEventListener("click", () => {
          tokenPage = page;
          syncApiTokensReference();
        });
        pageBox.append(button);
      }
    }

    const previous = document.querySelector('[data-reference-token-page="previous"]');
    const next = document.querySelector('[data-reference-token-page="next"]');
    if (previous) previous.disabled = tokenPage <= 1;
    if (next) next.disabled = tokenPage >= pages;

    const empty = byId("token-empty");
    if (empty && tokenQuery) {
      empty.hidden = matching.length > 0;
      if (!matching.length) {
        empty.replaceChildren(
          ref("strong", "", t("No matching API tokens")),
          ref("span", "", t("Try a different token name or ID.")),
        );
      }
    } else if (empty) {
      empty.hidden = tokens.length > 0;
    }
  }

  function forceProfileTitle() {
    if (state.currentView !== "account") return;
    const title = byId("page-title");
    if (title) {
      delete title.dataset.i18nSource;
      setUiText(title, t("Security"));
    }
    const toolbar = byId("view-account")?.querySelector(":scope > .section-toolbar");
    const localTitle = toolbar?.querySelector("h2");
    const localCopy = toolbar?.querySelector("p");
    if (localTitle) {
      delete localTitle.dataset.i18nSource;
      localTitle.textContent = t("Security");
    }
    if (localCopy) localCopy.textContent = t("Manage your profile information and account access.");
  }

  // The health checks behind the Account system badge, read once when
  // Account is open and nothing else has read them yet.
  let accountHealthRequest = null;
  let accountHealthFailed = false;
  document.addEventListener("nowlert:view-changed", (event) => {
    // A failed read is tried again the next time Account opens.
    if (event.detail?.view === "account") accountHealthFailed = false;
  });
  function systemHealthState() {
    if (state.workspaceErrors?.length) return "warning";
    if (!state.healthChecksLoaded) {
      if (state.currentView === "account" && !accountHealthRequest && !accountHealthFailed) {
        accountHealthRequest = request("/health-checks")
          .then((response) => {
            state.healthChecks = Array.isArray(response?.checks) ? response.checks : [];
            state.healthChecksLoaded = true;
          })
          .catch(() => { accountHealthFailed = true; })
          .finally(() => { accountHealthRequest = null; syncAccountReference(); });
      }
      return accountHealthFailed ? "unknown" : "checking";
    }
    const checks = Array.isArray(state.healthChecks) ? state.healthChecks : [];
    return checks.every((check) => check.status === "healthy") ? "healthy" : "warning";
  }

  function syncAccountReference() {
    if (!state.user) return;
    ensureAccountReferenceLayout();
    forceProfileTitle();
    const user = state.user;
    const admin = typeof isAdmin === "function" && isAdmin();
    const roleValue = byId("reference-account-role-value");
    if (roleValue) {
      delete roleValue.dataset.i18nSource;
      roleValue.textContent = admin ? t("Administrator") : t("User");
    }
    if (byId("reference-account-member-value")) {
      byId("reference-account-member-value").textContent = memberSince(user);
    }
    const enabled = Boolean(user.mfa_enabled);
    const mfaValue = byId("reference-account-mfa-value");
    const mfaItem = document.querySelector(".reference-account-meta-mfa");
    const mfaIcon = mfaItem?.querySelector(".reference-account-meta-icon");
    if (mfaValue) mfaValue.textContent = enabled ? t("Enabled") : t("Disabled");
    if (mfaItem) {
      mfaItem.classList.toggle("is-enabled", enabled);
      mfaItem.classList.toggle("is-disabled", !enabled);
      mfaItem.setAttribute(
        "aria-label",
        (enabled ? t("Manage multi-factor authentication. Current status: Enabled") : t("Manage multi-factor authentication. Current status: Disabled")),
      );
    }
    if (mfaIcon) setReferenceMfaStatusIcon(mfaIcon, enabled);
    const posture = byId("reference-mfa-posture");
    if (posture) {
      posture.textContent = enabled ? t("MFA is enabled") : t("MFA can be enabled");
      // A recommendation, not a met check: no tick.
      posture.classList.toggle("is-recommendation", !enabled);
    }
    const postureValue = byId("reference-security-posture-value");
    if (postureValue) {
      postureValue.textContent = enabled ? t("Good") : t("Fair");
      postureValue.classList.toggle("reference-good", enabled);
      postureValue.classList.toggle("reference-fair", !enabled);
      postureValue.title = enabled
        ? t("Password set, account active and MFA enabled")
        : t("Enable MFA to raise the security posture to Good");
    }
    const accessValue = byId("reference-access-status-value");
    if (accessValue) accessValue.textContent = user.enabled === false ? t("Disabled") : t("Active");
    const systemStatus = byId("reference-system-status");
    // System health is not part of a personal account's status. A regular
    // user cannot open or act on the health checks, so the card leaves it
    // out; an administrator gets it as a separate system notice that opens
    // the Audit log, where the checks are.
    if (systemStatus) systemStatus.hidden = !isAdmin();
    if (systemStatus && isAdmin()) {
      // The badge is about Nowlert's health checks, not the account, so it
      // says so instead of "Attention required" under "Your account is in
      // good standing". It never claims health without
      // data: opened directly, Account loads the checks itself and says
      // "Checking…" until they arrive, or that the status is unavailable.
      const health = systemHealthState();
      systemStatus.classList.toggle("is-warning", health === "warning");
      systemStatus.classList.toggle("is-neutral", health === "checking" || health === "unknown");
      systemStatus.setAttribute("aria-busy", String(health === "checking"));
      const label = systemStatus.querySelector("b");
      if (label) {
        label.textContent = {
          healthy: t("All systems operational"),
          warning: t("A health check needs attention"),
          checking: t("Checking…"),
          unknown: t("Health status unavailable"),
        }[health];
      }
    }
    if (byId("reference-active-sessions")) {
      byId("reference-active-sessions").textContent = Number(user.active_sessions || 1);
    }
  }

  function syncAll() {
    syncQueued = false;
    ensurePreviewReferenceLayout();
    syncUsersReference();
    syncSettingsUpdateState();
    syncAccountReference();
  }

  function scheduleSync() {
    if (syncQueued) return;
    syncQueued = true;
    window.queueMicrotask(syncAll);
  }

  if (typeof openPreview === "function") {
    const base = openPreview;
    openPreview = function openPreviewWithReferenceLayout(id) { const result = base(id); previewDestinationId = id || ""; beginPreviewScenario(previewDestinationId); syncPreviewReference(); requestAnimationFrame(syncPreviewReference); closePreviewRoutes(); return result; };
  }
  if (typeof renderUsers === "function") { const base = renderUsers; renderUsers = function renderUsersWithReferenceLayout() { const result = base(); syncUsersReference(); return result; }; }
  if (typeof renderUpdates === "function") { const base = renderUpdates; renderUpdates = function renderUpdatesWithReferenceLayout() { const result = base(); syncSettingsUpdateState(); return result; }; }
  if (typeof renderTokens === "function") { const base = renderTokens; renderTokens = function renderTokensWithReferenceLayout() { const result = base(); ensureAccountReferenceLayout(); syncApiTokensReference(); return result; }; }
  if (typeof navigate === "function") { const base = navigate; navigate = function navigateWithReferenceAcceptance(view, mode = "push") { const result = base(view, mode); syncAll(); scheduleSync(); return result; }; }
  if (typeof showApp === "function") { const base = showApp; showApp = function showAppWithReferenceAcceptance(session) { const result = base(session); syncAll(); scheduleSync(); return result; }; }

  const pageTitle = byId("page-title");
  if (pageTitle && typeof MutationObserver === "function") {
    const titleObserver = new MutationObserver(() => {
      if (state.currentView === "account") requestAnimationFrame(forceSecurityTitle);
    });
    titleObserver.observe(pageTitle, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-i18n-source"] });
  }

  const previewDialog = byId("preview-dialog");
  previewDialog?.addEventListener("close", closePreviewRoutes);
  if (previewDialog && typeof MutationObserver === "function") {
    const previewObserver = new MutationObserver(() => {
      if (previewDialog.open) requestAnimationFrame(syncPreviewReference);
    });
    previewObserver.observe(previewDialog, { attributes: true, attributeFilter: ["open"] });
  }
  document.addEventListener("click", (event) => {
    if (!previewRouteMoreOpen) return;
    const wrapper = event.target.closest?.(".reference-preview-route-more-wrap");
    if (!wrapper) closePreviewRouteMore();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && previewRouteMoreOpen) closePreviewRouteMore();
  });
  window.addEventListener("resize", () => {
    if (state.currentView === "settings") requestAnimationFrame(alignSettingsReferenceCards);
  });
  document.addEventListener("DOMContentLoaded", scheduleSync, { once: true });
  scheduleSync();
  document.addEventListener("nowlert:account-updated", syncAccountReference);
  // Member since is formatted with the regional settings, which arrive with
  // the workspace, after the first sync.
  document.addEventListener("nowlert:workspace-loaded", syncAccountReference);
})();
