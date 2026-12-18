"use strict";

const DESTINATION_ROUTE_SUMMARY_PILL_LIMIT = 3;

function destinationRouteSummaryLabel(selectedCount, totalCount) {
  const selected = Math.max(0, Number(selectedCount) || 0);
  const total = Math.max(0, Number(totalCount) || 0);
  if (selected === 0) return t("No routes assigned");
  if (total > 0 && selected === total) return t("All routes assigned");
  return countText("{0} route assigned|{0} routes assigned", selected);
}

function destinationRouteSelectedItems(routes, selectedIds) {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  return (Array.isArray(routes) ? routes : []).filter((route) => selected.has(route.id));
}

function destinationRouteVisibleItems(selectedRoutes, limit = DESTINATION_ROUTE_SUMMARY_PILL_LIMIT) {
  const items = Array.isArray(selectedRoutes) ? selectedRoutes : [];
  const safeLimit = Math.max(0, Number(limit) || 0);
  return {
    visible: items.slice(0, safeLimit),
    overflow: items.slice(safeLimit),
    remainder: Math.max(0, items.length - safeLimit),
  };
}

function destinationRouteSelectionForItem(item, routes) {
  const ids = item?.actual_route_ids ?? item?.route_ids;
  const selected = new Set(Array.isArray(ids) ? ids : []);
  const destinationId = item && item.id ? String(item.id) : "";
  if (destinationId) {
    for (const route of Array.isArray(routes) ? routes : []) {
      if (
        route
        && route.id
        && Array.isArray(route.destination_ids)
        && route.destination_ids.includes(destinationId)
      ) {
        selected.add(route.id);
      }
    }
  }
  return selected;
}

function destinationRouteSourcesForItem(item, routes, canonicalizeSource = (source) => source) {
  const destinationId = String(item && item.id ? item.id : "");
  const assignedRouteIds = new Set(
    item && Array.isArray(item.route_ids) ? item.route_ids.map(String) : [],
  );
  const sources = new Map();
  for (const route of Array.isArray(routes) ? routes : []) {
    if (!route || !route.id) continue;
    const routeDestinationIds = [
      ...(Array.isArray(route.destination_ids) ? route.destination_ids : []),
      route.destination_id,
    ].filter((id) => id !== undefined && id !== null).map(String);
    if (!assignedRouteIds.has(String(route.id)) && !routeDestinationIds.includes(destinationId)) continue;
    const source = String(route.source || "*").toLowerCase();
    const key = String(canonicalizeSource(source) || source);
    if (!sources.has(key)) sources.set(key, { source, key });
  }
  return [...sources.values()];
}

// Each account owns its own copy of the built-in routes, and later copies get
// numbered names ("Checkmk HTTP (2)"). The server sends display_name, the
// name to show (an own built-in route without that number), and owned; an
// older server sends neither, and the stored name is shown. The built-in
// Email Alerts route is named after a Nowlert feature, so it is shown in the
// interface language ("E-Mail-Alarme (2)"); the stored name stays as it is.
// The other built-in routes are product and protocol names.
function routeDisplayName(route) {
  const name = String(route?.display_name || route?.name || "");
  const filters = route?.filters;
  const unfiltered = !filters || (typeof filters === "object" && !Object.keys(filters).length);
  if (route?.source === "email" && route?.input_type === "email" && unfiltered) {
    const match = name.match(/^Email Alerts( \(\d+\))?$/i);
    if (match) return t("Email Alerts") + (match[1] || "");
  }
  return name;
}

// Name the owner so a user can tell their own copy from another account's;
// the picker shows it on its own line, so a long name is never cut off. A
// regular user is not told another account's username ("Another account").
function routeOwnerLabel(route, user) {
  const name = String(route?.owner_username || "").trim();
  if (route?.owned === true) return t("Owner: you");
  if (route?.owned === false) return name ? t("Owner: {0}", name) : t("Another account");
  const ownerId = String(route?.owner_user_id || "");
  if (!ownerId) return "";
  if (user && ownerId === String(user.id || "")) return t("Owner: you");
  return name ? t("Owner: {0}", name) : "";
}

function destinationRouteSummaryModel(routes, selectedIds, limit = DESTINATION_ROUTE_SUMMARY_PILL_LIMIT) {
  const allRoutes = Array.isArray(routes) ? routes : [];
  const selectedRoutes = destinationRouteSelectedItems(allRoutes, selectedIds);
  const compact = destinationRouteVisibleItems(selectedRoutes, limit);
  return {
    label: destinationRouteSummaryLabel(selectedRoutes.length, allRoutes.length),
    selectedRoutes,
    visible: compact.visible,
    overflow: compact.overflow,
    remainder: compact.remainder,
    showPills: selectedRoutes.length > 0 && selectedRoutes.length < allRoutes.length,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    destinationRouteSummaryLabel,
    destinationRouteSelectedItems,
    destinationRouteVisibleItems,
    destinationRouteSelectionForItem,
    destinationRouteSourcesForItem,
    destinationRouteSummaryModel,
    routeDisplayName,
    routeOwnerLabel,
  };
}

(() => {
  if (typeof routeAssignmentRenderOptions !== "function") return;

  const DESTINATION_EDITOR_META = {
    nowlert_mobile: {
      label: t("Nowlert Mobile"),
      description: t("Send alerts to a subscribed topic in the native mobile app"),
      presentation: t("Destination label"),
    },
    discord: {
      label: t("Discord"),
      description: t("Send alerts to a Discord channel"),
      presentation: t("Channel"),
    },
    teams: {
      label: t("Microsoft Teams"),
      description: t("Send alerts to a Microsoft Teams channel"),
      presentation: t("Channel / workflow"),
    },
    slack: {
      label: t("Slack"),
      description: t("Send alerts to a Slack channel"),
      presentation: t("Channel"),
    },
    webhook: {
      label: t("Generic webhook"),
      description: t("Send structured events to a webhook endpoint"),
      presentation: t("Destination label"),
    },
    email: {
      label: t("Email"),
      description: t("Send routed alerts through an SMTP server"),
      presentation: t("Recipients"),
    },
    mqtt: {
      label: t("MQTT"),
      description: t("Publish alerts to a bounded MQTT topic"),
      presentation: t("Destination label"),
    },
    ntfy: {
      label: "ntfy",
      description: t("Publish alerts to an ntfy topic"),
      presentation: t("Destination label"),
    },
  };

  const REQUIRED_CREDENTIAL_TYPES = new Set(["discord", "teams", "slack", "webhook", "nowlert_mobile"]);
  let routeAssignmentMoreMenuOpen = false;
  // The routes ticked when the drawer opened, put back by Cancel.
  let routeAssignmentDrawerSnapshot = null;
  let routeAssignmentMoreMenuDismissalBound = false;
  // Another account: no route stays ticked from the previous one.
  document.addEventListener("nowlert:account-reset", () => {
    routeAssignmentSelection = new Set();
    routeAssignmentDrawerSnapshot = null;
    routeAssignmentMoreMenuOpen = false;
  });
  window.nowlertDestinationRouteIds = () => [...routeAssignmentSelection];

  function routeAssignmentBindCurrentSubmit(formId, submitHandler) {
    const form = byId(formId);
    if (!form || form.dataset.routeAssignmentSubmitBound === "true") return;

    form.dataset.routeAssignmentSubmitBound = "true";
    form.addEventListener(
      "submit",
      (event) => {
        event.stopImmediatePropagation();
        submitHandler(event);
      },
      true,
    );
  }

  function destinationEditorMeta() {
    const type = byId("destination-type")?.value || "discord";
    return DESTINATION_EDITOR_META[type] || {
      label: outputTypeName(type),
      description: t("Deliver routed alerts to this destination"),
      presentation: t("Channel / destination"),
    };
  }

  function destinationEditorCurrentItem() {
    const id = byId("destination-id")?.value || "";
    return (state.destinations || []).find((item) => item.id === id) || null;
  }

  function destinationEditorSetTitle() {
    const title = byId("destination-dialog-title");
    if (!title) return;
    const meta = destinationEditorMeta();
    const name = byId("destination-name")?.value.trim() || "destination";
    title.textContent = byId("destination-id")?.value
      ? t("Edit {0} - {1}", name, meta.label)
      : t("Add destination - {0}", meta.label);
  }

  function destinationEditorRefreshProvider() {
    const meta = destinationEditorMeta();
    const icon = byId("destination-provider-icon");
    const description = byId("destination-provider-description");
    const typeSelect = byId("destination-type");
    const enabled = byId("destination-enabled");
    const status = byId("destination-provider-status");
    if (icon) {
      icon.replaceChildren(outputIcon(typeSelect?.value || "discord"));
    }
    if (description) description.textContent = meta.description;
    if (status && enabled) {
      status.className = "button small destination-provider-status";
      status.classList.toggle("is-active", enabled.checked);
      status.classList.toggle("is-disabled", !enabled.checked);
      const label = enabled.checked ? t("Active") : t("Disabled");
      status.replaceChildren(
        element("span", { className: "destination-status-dot", attributes: { "aria-hidden": "true" } }),
        element("span", { className: "destination-status-label", text: label }),
      );
      status.setAttribute("aria-pressed", enabled.checked ? "true" : "false");
      status.title = enabled.checked ? t("Disable this destination") : t("Enable this destination");
    }
    destinationEditorSetTitle();
  }

  function destinationEditorRefreshCredentialState() {
    const credentialCard = byId("destination-secrets")?.closest("fieldset");
    if (credentialCard) credentialCard.hidden = byId("destination-type")?.value === "nowlert_mobile";
    const item = destinationEditorCurrentItem();
    const status = byId("destination-credential-status");
    if (!status) return;
    const type = byId("destination-type")?.value || "discord";
    const originalType = byId("destination-original-type")?.value || "";
    const typeChanged = Boolean(item && originalType && originalType !== type);
    if (item && item.secret_configured && !typeChanged) {
      status.textContent = t("Configured");
      status.className = "destination-credential-status configured";
    } else if (
      REQUIRED_CREDENTIAL_TYPES.has(type)
      || (
        type === "email"
        && Boolean(
          byId("destination-settings")
            ?.querySelector('[data-field="username"]')
            ?.value.trim()
        )
      )
    ) {
      status.textContent = t("Required");
      status.className = "destination-credential-status required";
    } else {
      status.textContent = t("Optional");
      status.className = "destination-credential-status optional";
    }
  }

  function destinationEditorInstallDiscordStyleControl() {
    const settings = byId("destination-settings");
    if (!settings || byId("destination-type")?.value !== "discord") return;
    if (settings.querySelector("#destination-discord-style")) return;
    const native = settings.querySelector('[data-field="components_v2"]');
    if (!native) return;
    const nativeLabel = native.closest("label");
    if (nativeLabel) nativeLabel.classList.add("destination-native-control-hidden");

    const wrapper = element("label", { className: "destination-message-style" });
    const caption = element("span", { text: t("Message style") });
    const select = element("select", {
      attributes: { id: "destination-discord-style", "aria-label": t("Discord message style") },
    });
    select.append(
      element("option", { value: "modern", text: t("Modern Card") }),
      element("option", { value: "classic", text: t("Classic Card") }),
    );
    select.value = native.checked ? "modern" : "classic";
    select.addEventListener("change", () => {
      native.checked = select.value === "modern";
      native.dispatchEvent(new Event("change", { bubbles: true }));
    });
    wrapper.append(caption, select);
    settings.append(wrapper);
  }

  function destinationEditorRefreshDynamicFields() {
    const settings = byId("destination-settings");
    if (!settings) return;
    const presentation = settings.querySelector('[data-field="channel_name"]');
    const presentationLabel = presentation?.closest("label")?.querySelector(":scope > span");
    if (presentationLabel) presentationLabel.textContent = destinationEditorMeta().presentation;
    destinationEditorInstallDiscordStyleControl();
    const username = settings.querySelector('[data-field="username"]');
    if (
      byId("destination-type")?.value === "email"
      && username
      && username.dataset.destinationCredentialStateBound !== "true"
    ) {
      username.dataset.destinationCredentialStateBound = "true";
      username.addEventListener("input", destinationEditorRefreshCredentialState);
    }
    destinationEditorRefreshCredentialState();
    destinationEditorRefreshProvider();
  }

  function destinationEditorEnsureLayout() {
    const dialog = byId("destination-dialog");
    const form = byId("destination-form");
    if (!dialog || !form) return;
    if (byId("destination-editor-main")) return;

    dialog.classList.add("destination-editor-dialog");
    form.classList.add("destination-editor-form");

    const main = element("div", { className: "destination-editor-main" });
    main.id = "destination-editor-main";

    const hiddenIds = new Set(["destination-id", "destination-original-type"]);
    for (const child of [...form.children]) {
      if (hiddenIds.has(child.id)) continue;
      main.append(child);
    }
    form.append(main);

    const heading = main.querySelector(".modal-heading");
    if (heading) heading.classList.add("destination-editor-heading");

    const primaryFields = byId("destination-name")?.closest(".form-grid");
    if (primaryFields) primaryFields.classList.add("destination-primary-fields");

    const typeSelect = byId("destination-type");
    const typeField = typeSelect?.closest("label");
    if (typeField) typeField.classList.add("destination-type-field");

    const enabled = byId("destination-enabled");
    const enabledField = enabled?.closest("label");
    if (enabledField) enabledField.classList.add("destination-enabled-native");

    const provider = element("section", { className: "destination-provider-card" });
    provider.id = "destination-provider-card";
    const providerIcon = element("span", { className: "destination-provider-icon" });
    providerIcon.id = "destination-provider-icon";
    const providerCopy = element("div", { className: "destination-provider-copy" });
    const providerType = element("label", { className: "destination-provider-type" });
    providerType.append(element("span", { className: "sr-only", text: t("Destination type") }));
    if (typeSelect) providerType.append(typeSelect);
    const providerDescription = element("small", { text: "" });
    providerDescription.id = "destination-provider-description";
    providerCopy.append(providerType, providerDescription);
    const providerStatus = element("button", {
      className: "destination-provider-status",
      text: t("Enabled"),
      type: "button",
      attributes: { id: "destination-provider-status", "aria-pressed": "true" },
    });
    providerStatus.addEventListener("click", () => {
      if (!enabled) return;
      enabled.checked = !enabled.checked;
      enabled.dispatchEvent(new Event("change", { bubbles: true }));
      destinationEditorRefreshProvider();
    });
    provider.append(providerIcon, providerCopy, providerStatus);
    if (heading) heading.after(provider);
    else main.prepend(provider);

    if (typeField && !typeField.querySelector("select")) typeField.remove();

    const settings = byId("destination-settings");
    const connection = settings?.closest("fieldset");
    if (connection) connection.classList.add("destination-connection-card");

    const secrets = byId("destination-secrets");
    const credentials = secrets && secrets.closest("fieldset");
    if (credentials) {
      credentials.classList.add("destination-credentials-card");
      const credentialHeading = element("div", { className: "destination-section-heading" });
      credentialHeading.id = "destination-credentials-heading";
      credentialHeading.append(
        element("span", { className: "destination-section-icon", text: "⌕", attributes: { "aria-hidden": "true" } }),
        element("div", { className: "destination-section-copy" }, [
          element("strong", { text: t("Credentials") }),
          element("small", { text: t("Stored securely and never returned to this browser.") }),
        ]),
      );
      const credentialStatus = element("span", { className: "destination-credential-status", text: t("Required") });
      credentialStatus.id = "destination-credential-status";
      credentialHeading.append(credentialStatus);
      credentials.querySelector("legend")?.after(credentialHeading);
    }

    const routing = element("section", { className: "destination-routing-summary" });
    routing.id = "destination-routing-summary";
    const routingIcon = element("span", { className: "destination-section-icon", text: "⌘", attributes: { "aria-hidden": "true" } });
    const routingCopy = element("div", { className: "destination-section-copy" }, [
      element("strong", { text: t("Routing") }),
      element("span", { text: t("No routes assigned"), attributes: { id: "destination-route-summary-count" } }),
      element("small", { text: t("Choose routes that may deliver to this destination."), attributes: { id: "destination-route-summary-detail" } }),
    ]);
    const manage = element("button", {
      className: "button primary destination-manage-routes",
      text: t("Manage routes"),
      type: "button",
      attributes: { id: "destination-routes-toggle", "aria-expanded": "false" },
    });
    manage.addEventListener("click", routeAssignmentOpenDrawer);
    routing.append(routingIcon, routingCopy, manage);
    if (credentials) credentials.before(routing);
    else main.append(routing);

    const shared = byId("destination-shared-field");
    if (shared) {
      shared.classList.add("destination-share-row");
      const copy = shared.querySelector(":scope > span");
      if (copy) copy.textContent = t("Shared with users");
      if (!shared.querySelector("small")) {
        shared.append(element("small", { text: t("Make this destination available to other team members.") }));
      }
      const error = byId("destination-error");
      if (error) error.before(shared);
      else main.append(shared);
    }

    const actions = main.querySelector(".modal-actions");
    if (actions) actions.classList.add("destination-editor-actions");

    typeSelect?.addEventListener("change", () => {
      window.requestAnimationFrame(destinationEditorRefreshDynamicFields);
    });
    byId("destination-name")?.addEventListener("input", destinationEditorSetTitle);
    enabled?.addEventListener("change", destinationEditorRefreshProvider);

    destinationEditorRefreshDynamicFields();
  }

  function routeAssignmentCloseDrawer() {
    const drawer = byId("destination-routes-fieldset");
    const form = byId("destination-form");
    const toggle = byId("destination-routes-toggle");
    if (drawer) drawer.hidden = true;
    if (form) form.classList.remove("routes-open");
    if (toggle) toggle.setAttribute("aria-expanded", "false");
    routeAssignmentDrawerSnapshot = null;
  }

  function routeAssignmentDrawerOpen() {
    const drawer = byId("destination-routes-fieldset");
    return Boolean(drawer && !drawer.hidden);
  }

  // Done keeps the drawer's changes for the editor's Save; Cancel, × and
  // Escape put back the routes ticked when the drawer opened. Either way focus returns to Manage routes.
  function routeAssignmentFinishDrawer(keep) {
    if (!keep && routeAssignmentDrawerSnapshot) {
      routeAssignmentSelection = new Set(routeAssignmentDrawerSnapshot);
      routeAssignmentRenderOptions();
    }
    routeAssignmentCloseDrawer();
    routeAssignmentRefreshSummary();
    byId("destination-routes-toggle")?.focus();
  }

  function routeAssignmentOpenDrawer() {
    routeAssignmentEnsureDestinationPicker();
    const drawer = byId("destination-routes-fieldset");
    const popover = byId("destination-routes-popover");
    const form = byId("destination-form");
    const toggle = byId("destination-routes-toggle");
    if (!drawer || !form) return;
    drawer.hidden = false;
    if (popover) popover.hidden = false;
    form.classList.add("routes-open");
    if (toggle) toggle.setAttribute("aria-expanded", "true");
    routeAssignmentDrawerSnapshot = new Set(routeAssignmentSelection);
    routeAssignmentRenderOptions();
    window.requestAnimationFrame(() => byId("destination-route-search")?.focus());
  }

  function routeAssignmentIntegrationName(route) {
    return routeSourceDescriptor(route.source, route.input_type).integration;
  }

  function routeAssignmentCloseMoreMenu(restoreFocus = false) {
    routeAssignmentMoreMenuOpen = false;
    const menu = byId("destination-route-more-menu");
    const toggle = byId("destination-route-more-toggle");
    if (menu) menu.hidden = true;
    if (toggle) {
      toggle.setAttribute("aria-expanded", "false");
      if (restoreFocus) toggle.focus();
    }
  }

  function routeAssignmentBindMoreMenuDismissal() {
    if (routeAssignmentMoreMenuDismissalBound) return;
    routeAssignmentMoreMenuDismissalBound = true;
    document.addEventListener("click", (event) => {
      if (!routeAssignmentMoreMenuOpen) return;
      const wrapper = byId("destination-route-more-menu")?.closest(".destination-route-more-wrap");
      if (wrapper && !wrapper.contains(event.target)) routeAssignmentCloseMoreMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && routeAssignmentMoreMenuOpen) {
        routeAssignmentCloseMoreMenu(true);
      }
    });
  }

  function routeAssignmentSummaryPillsContainer(summary) {
    let pills = byId("destination-route-summary-pills");
    if (pills) return pills;
    pills = element("div", { className: "destination-route-summary-pills" });
    pills.id = "destination-route-summary-pills";
    summary.after(pills);
    return pills;
  }

  function routeAssignmentSummaryPill(route, extraClass = "") {
    const label = routeDisplayName(route) || routeAssignmentIntegrationName(route);
    const button = element("button", {
      className: `destination-route-pill${extraClass ? ` ${extraClass}` : ""}`,
      type: "button",
      attributes: {
        "aria-label": t("Remove {0} from this destination", label),
        title: t("Remove {0} from this destination", label),
      },
      dataset: { routeId: route.id },
    });
    const icon = element("span", { className: "destination-route-pill-icon" }, sourceIcon(route.source));
    const name = element("span", { className: "destination-route-pill-name", text: label });
    const status = element("span", {
      className: `destination-route-pill-status ${route.enabled === false ? "disabled" : "enabled"}`,
    });
    if (route.enabled === false) status.textContent = t("Disabled");
    else status.append(
      element("span", { className: "destination-status-dot", attributes: { "aria-hidden": "true" } }),
      element("span", { className: "destination-status-label", text: t("Active") }),
    );
    button.append(icon, name, status);
    button.addEventListener("click", () => {
      routeAssignmentSelection.delete(route.id);
      routeAssignmentRenderOptions();
    });
    return button;
  }

  function routeAssignmentSummaryMoreMenu(model) {
    routeAssignmentBindMoreMenuDismissal();

    const wrapper = element("span", { className: "destination-route-more-wrap" });
    const trigger = element("button", {
      className: "destination-route-pill-more",
      text: t("+{0} more", formatNumber(model.remainder)),
      type: "button",
      attributes: {
        id: "destination-route-more-toggle",
        "aria-controls": "destination-route-more-menu",
        "aria-expanded": routeAssignmentMoreMenuOpen ? "true" : "false",
        "aria-haspopup": "menu",
      },
    });
    const menu = element("div", {
      className: "destination-route-more-menu",
      hidden: !routeAssignmentMoreMenuOpen,
      attributes: { id: "destination-route-more-menu", role: "menu" },
    });

    for (const route of model.overflow) {
      const item = routeAssignmentSummaryPill(route, "destination-route-more-item");
      item.setAttribute("role", "menuitem");
      menu.append(item);
    }

    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      routeAssignmentMoreMenuOpen = !routeAssignmentMoreMenuOpen;
      menu.hidden = !routeAssignmentMoreMenuOpen;
      trigger.setAttribute("aria-expanded", routeAssignmentMoreMenuOpen ? "true" : "false");
    });

    wrapper.append(trigger, menu);
    return wrapper;
  }

  function routeAssignmentRefreshSummary() {
    const allRoutes = state.actualRoutes || state.routes || [];
    const model = destinationRouteSummaryModel(
      allRoutes,
      routeAssignmentSelection,
      DESTINATION_ROUTE_SUMMARY_PILL_LIMIT,
    );
    const count = byId("destination-routes-count");
    const summary = byId("destination-route-summary-count");
    const detail = byId("destination-route-summary-detail");
    const toggle = byId("destination-routes-toggle");

    if (!model.showPills || model.remainder === 0) routeAssignmentMoreMenuOpen = false;
    if (count) count.textContent = t("{0} of {1} selected", formatNumber(model.selectedRoutes.length), formatNumber(allRoutes.length));
    if (summary) {
      summary.textContent = model.label;
      const pills = routeAssignmentSummaryPillsContainer(summary);
      pills.replaceChildren();
      pills.hidden = !model.showPills;
      if (model.showPills) {
        for (const route of model.visible) pills.append(routeAssignmentSummaryPill(route));
        if (model.remainder > 0) pills.append(routeAssignmentSummaryMoreMenu(model));
      }
    }
    if (detail) detail.textContent = "";
  }

  routeAssignmentEnsureDestinationPicker = function routeAssignmentEnsureDestinationPickerStable() {
    const form = byId("destination-form");
    if (!form) return;
    destinationEditorEnsureLayout();

    let picker = byId("destination-routes");
    if (!picker) {
      const secrets = byId("destination-secrets");
      const credentials = secrets && secrets.closest("fieldset");
      if (!credentials) return;

      const fieldset = element("fieldset", { className: "route-assignment-drawer", hidden: true });
      fieldset.id = "destination-routes-fieldset";
      const legend = element("legend", { className: "sr-only", text: t("Assigned routes") });

      const drawerHeading = element("div", { className: "route-assignment-drawer-heading" });
      const drawerCopy = element("div");
      drawerCopy.append(
        element("strong", { text: t("Assigned routes") }),
        element("small", { className: "route-assignment-drawer-help", text: t("Select which routes send alerts to this destination.") }),
      );
      const close = element("button", {
        className: "icon-button route-assignment-close",
        text: "×",
        type: "button",
        attributes: { id: "destination-routes-close", "aria-label": t("Close assigned routes") },
      });
      close.addEventListener("click", () => routeAssignmentFinishDrawer(false));
      drawerHeading.append(drawerCopy, close);
      const count = element("strong", { className: "route-assignment-count", text: t("0 of 0 selected") });
      count.id = "destination-routes-count";

      picker = element("div", { className: "route-assignment-picker" });
      picker.id = "destination-routes";
      const popover = element("div", {
        className: "route-assignment-popover",
        hidden: false,
        attributes: { id: "destination-routes-popover" },
      });
      const toolbar = element("div", { className: "route-assignment-toolbar" });
      const search = element("input", {
        type: "search",
        attributes: { id: "destination-route-search", placeholder: t("Search routes..."), "aria-label": t("Search routes") },
      });
      const actions = element("div", { className: "route-assignment-actions" });
      const selectAll = element("button", {
        className: "text-button",
        text: t("Select all"),
        type: "button",
        attributes: { id: "destination-routes-select-all" },
      });
      const clear = element("button", {
        className: "text-button",
        text: t("Clear"),
        type: "button",
        attributes: { id: "destination-routes-clear" },
      });
      const options = element("div", { className: "route-assignment-options" });
      options.id = "destination-route-options";
      const footer = element("div", { className: "route-assignment-footer" });
      const cancel = element("button", {
        className: "button secondary",
        text: t("Cancel"),
        type: "button",
        // Not the editor's own Cancel.
        attributes: { id: "destination-routes-cancel", "aria-label": t("Cancel route changes") },
      });
      cancel.addEventListener("click", () => routeAssignmentFinishDrawer(false));
      const done = element("button", {
        className: "button primary",
        text: t("Done"),
        type: "button",
        attributes: { id: "destination-routes-done" },
      });
      done.addEventListener("click", () => routeAssignmentFinishDrawer(true));

      actions.append(selectAll, clear);
      toolbar.append(search);
      popover.append(toolbar, actions, options);
      picker.append(popover);
      footer.append(cancel, done);
      fieldset.append(legend, drawerHeading, count, picker, footer);
      form.append(fieldset);
    }

    if (picker.dataset.routeAssignmentBound === "true") return;
    const search = byId("destination-route-search");
    const selectAll = byId("destination-routes-select-all");
    const clear = byId("destination-routes-clear");
    if (!search || !selectAll || !clear) return;

    picker.dataset.routeAssignmentBound = "true";
    search.addEventListener("input", routeAssignmentRenderOptions);
    selectAll.addEventListener("click", () => {
      routeAssignmentSelection = new Set((state.actualRoutes || state.routes || []).map((item) => item.id));
      routeAssignmentRenderOptions();
    });
    clear.addEventListener("click", () => {
      routeAssignmentSelection.clear();
      routeAssignmentRenderOptions();
    });
  };

  routeAssignmentRenderOptions = function routeAssignmentRenderDrawerOptions() {
    routeAssignmentEnsureDestinationPicker();
    const options = byId("destination-route-options");
    if (!options) return;
    const query = String(byId("destination-route-search")?.value || "").trim().toLowerCase();
    const routes = (state.actualRoutes || state.routes || []).filter((item) => {
      if (!query) return true;
      const descriptor = routeSourceDescriptor(item.source, item.input_type);
      return `${item.name} ${item.display_name || ""} ${descriptor.integration} ${descriptor.input} ${item.priority_name || ""}`.toLowerCase().includes(query);
    });

    options.replaceChildren();
    if (!routes.length) {
      const emptyMessage = !(state.actualRoutes || state.routes)?.length
        ? t("No routes are available to this account. Every account gets the built-in routes when it is created; ask an administrator if they are missing.")
        : t("No matching routes.");
      options.append(element("div", {
        className: "route-assignment-empty",
        text: emptyMessage,
      }));
    }

    for (const route of routes) {
      const descriptor = routeSourceDescriptor(route.source, route.input_type);
      const checkbox = element("input", { type: "checkbox", value: route.id });
      checkbox.checked = routeAssignmentSelection.has(route.id);
      const label = routeDisplayName(route);
      checkbox.setAttribute("aria-label", t("Assign {0}", label));
      const icon = element("span", { className: "route-assignment-source-icon" }, sourceIcon(route.source));
      const status = element("small", {
        className: `route-assignment-option-state ${route.enabled ? "enabled" : "disabled"}`,
      });
      if (route.enabled) status.append(
        element("span", { className: "destination-status-dot", attributes: { "aria-hidden": "true" } }),
        element("span", { className: "destination-status-label", text: t("Active") }),
      );
      else status.textContent = t("Disabled");
      const leading = element("span", { className: "route-assignment-option-leading" }, [checkbox, icon]);
      const meta = `${descriptor.integration} · ${descriptor.input} · ${capitalize(route.priority_name || "normal")}`;
      const owner = routeOwnerLabel(route, state.user);
      const row = element("label", {
        className: "route-assignment-option",
        title: [label, meta, owner].filter(Boolean).join("\n"),
      }, [
        leading,
        element("span", { className: "route-assignment-option-copy" }, [
          userDataText("strong", label),
          element("small", { text: meta }),
          owner ? element("small", { className: "route-assignment-option-owner", text: owner }) : null,
        ]),
        status,
      ]);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) routeAssignmentSelection.add(route.id);
        else routeAssignmentSelection.delete(route.id);
        routeAssignmentRefreshSummary();
      });
      options.append(row);
    }
    routeAssignmentRefreshSummary();
  };

  const destinationEditorBaseRenderDestinationFields = renderDestinationFields;
  renderDestinationFields = function renderDestinationFieldsWithEditor(settings = {}) {
    destinationEditorBaseRenderDestinationFields(settings);
    destinationEditorRefreshDynamicFields();
  };

  const destinationEditorBaseOpenDestination = openDestination;
  openDestination = function openDestinationWithEditor(id = "") {
    const item = (state.destinations || []).find((candidate) => candidate.id === id) || null;
    destinationEditorBaseOpenDestination(id);
    destinationEditorEnsureLayout();
    routeAssignmentEnsureDestinationPicker();
    routeAssignmentSelection = destinationRouteSelectionForItem(item, state.actualRoutes || state.routes || []);
    routeAssignmentMoreMenuOpen = false;
    routeAssignmentRenderOptions();
    routeAssignmentCloseDrawer();
    destinationEditorRefreshDynamicFields();
    routeAssignmentRefreshSummary();
    // Focus starts on the editor's first field, not on a scroll container.
    const firstField = [...(byId("destination-form")?.querySelectorAll("input:not([type='hidden']), select, textarea") || [])]
      .find((field) => !field.disabled && field.getClientRects().length);
    firstField?.focus();
  };

  // Escape in the editor closes an open Manage routes drawer first (and puts
  // back its routes), instead of the whole editor. The key
  // is handled before the dialog's close request, which a browser may not
  // let a page cancel; the cancel event is the fallback.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || !routeAssignmentDrawerOpen()) return;
    if (!byId("destination-dialog")?.contains(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // A route search with text is cleared first, as a search field does.
    if (event.target?.id === "destination-route-search" && event.target.value) {
      event.target.value = "";
      routeAssignmentRenderOptions();
      return;
    }
    routeAssignmentFinishDrawer(false);
  }, true);
  document.addEventListener("cancel", (event) => {
    if (event.target?.id !== "destination-dialog" || !routeAssignmentDrawerOpen()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    routeAssignmentFinishDrawer(false);
  }, true);

  document.addEventListener("DOMContentLoaded", () => {
    destinationEditorEnsureLayout();
    routeAssignmentEnsureDestinationPicker();
    routeAssignmentBindMoreMenuDismissal();
    routeAssignmentBindCurrentSubmit(
      "destination-form",
      (event) => saveDestination(event),
    );
  });
})();
