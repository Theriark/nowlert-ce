"use strict";

(() => {
  const WEBHOOK_ICON = `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="none" stroke="#f6c344" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="6" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M7.5 6h9M6.3 8.2l4.4 7.5M17.7 8.2l-4.4 7.5"/></g></svg>',
  )}`;
  if (typeof OUTPUT_ICONS === "object" && OUTPUT_ICONS) {
    OUTPUT_ICONS.webhook = WEBHOOK_ICON;
  }

  let filterRefreshTimer = 0;
  let integrationOrder = [];
  let reorderingIntegrations = false;
  let privateDestinationMetadata = [];
  let privateDestinationMetadataSignature = "";
  document.addEventListener("nowlert:account-reset", () => {
    privateDestinationMetadata = [];
    privateDestinationMetadataSignature = "";
  });

  function sourceFromRow(row) {
    return row.querySelector('input[data-filter-toggle]')?.dataset.filterToggle || "";
  }

  function stabilizeIntegrationOrder() {
    if (reorderingIntegrations) return;
    const list = document.getElementById("filter-integration-list");
    if (!list) return;
    const rows = [...list.querySelectorAll(":scope > .filtering-integration-row")];
    if (rows.length < 2) return;
    const sources = rows.map(sourceFromRow).filter(Boolean);
    if (!integrationOrder.length) {
      integrationOrder = [...sources];
      return;
    }
    for (const source of sources) {
      if (!integrationOrder.includes(source)) integrationOrder.push(source);
    }
    const position = new Map(integrationOrder.map((source, index) => [source, index]));
    const sorted = [...rows].sort((left, right) => (
      (position.get(sourceFromRow(left)) ?? Number.MAX_SAFE_INTEGER)
      - (position.get(sourceFromRow(right)) ?? Number.MAX_SAFE_INTEGER)
    ));
    if (sorted.every((row, index) => row === rows[index])) return;
    reorderingIntegrations = true;
    sorted.forEach((row) => list.append(row));
    reorderingIntegrations = false;
  }

  function resetIntegrationOrder() {
    integrationOrder = [];
  }

  function cleanupDestinationCards() {
    document.querySelectorAll(".destination-read-only").forEach((node) => node.remove());
  }

  function privateDestinationSignature(items) {
    return JSON.stringify((items || []).map((item) => [
      item.id || "",
      item.name || "",
      item.output_type || "",
      item.owner_username || "",
      item.enabled === true,
      // The last Send test result, so the card is drawn again when it changes.
      item.last_test_at || 0,
      item.last_test_outcome || "",
      item.last_test_response_status || 0,
      item.last_test_error_code || "",
      item.last_test_safe_error || "",
      // A generic webhook's custom transport state (PR #729).
      item.webhook_transport_state || "",
    ]));
  }

  function syncPrivateDestinationMetadataFromState() {
    const resources = Array.isArray(state.privateDestinations)
      ? state.privateDestinations
      : [];
    privateDestinationMetadata = resources;
    privateDestinationMetadataSignature = privateDestinationSignature(resources);
    return resources;
  }

  function appendPrivateDestinationMetadata(items) {
    const list = document.getElementById("destination-list");
    if (!list) return;
    const resources = Array.isArray(items) ? items : [];
    // Other users' private cards are listed, so the list is not empty: drop
    // the "No destinations" placeholder that renderDestinations paints for an
    // administrator without destinations of their own. It contradicted the
    // cards, and professional.css turns a list holding it into a single
    // full-width column (Gate 2, #725 screenshots, issues 1 and 2).
    if (resources.length) list.querySelectorAll(":scope > .empty-state").forEach((node) => node.remove());
    const signature = privateDestinationSignature(resources);
    const existing = [...list.querySelectorAll(".acceptance-private-destination")];
    if (
      list.dataset.privateDestinationSignature === signature
      && existing.length === resources.length
    ) {
      return;
    }
    existing.forEach((node) => node.remove());
    for (const item of resources) {
      const icon = outputIcon(item.output_type);
      // The same last-test badge and failure detail as an owner's card
      // (app.js renderDestinations): result fields only, never the address.
      const testResult = destinationTestResult(item);
      const testBadge = testResult
        ? badge(
          testResult.success ? t("Last test passed") : t("Last test failed"),
          testResult.success ? "success" : "danger",
        )
        : null;
      if (testBadge) {
        testBadge.title = destinationTestDetail(testResult);
        testBadge.dataset.testResult = testResult.success ? "passed" : "failed";
      }
      const testFailure = testResult && !testResult.success
        ? element("small", {
          className: "destination-test-detail",
          text: destinationTestDetail(testResult),
        })
        : null;
      // The state only, never the settings or URL: the owner reviews it.
      const transportBadge = item.webhook_transport_state === "pending_review"
        ? badge(t("Review needed"), "warning")
        : null;
      const transportExplanation = t("The owner has custom transport settings from an earlier release to review and save; until then they are not used.");
      if (transportBadge) {
        transportBadge.title = transportExplanation;
        transportBadge.dataset.webhookTransport = "pending_review";
      }
      // Visible text too, not only the tooltip (screen readers, touch).
      const transportNote = transportBadge
        ? element("small", { className: "destination-transport-note", text: transportExplanation })
        : null;
      const card = element("article", { className: "resource-card acceptance-private-destination" }, [
        element("div", { className: "resource-heading" }, [
          element("div", { className: "resource-identity" }, [
            element("span", { className: "resource-icon" }, [icon]),
            element("div", {}, [
              element("strong", { text: item.name || t("Private destination") }),
              element("small", { text: outputTypeName(item.output_type) }),
            ]),
          ]),
        ]),
        element("div", { className: "resource-meta" }, [
          badge(t("Private"), "warning destination-private-badge"),
          badge(item.owner_username, "destination-owner-badge"),
          badge(t("View only"), "destination-view-only-badge"),
          testBadge,
          transportBadge,
        ].filter(Boolean)),
        testFailure,
        transportNote,
        element("p", {
          className: "field-help",
          text: t("Configuration, credentials, integrations and filtering remain private to the owner."),
        }),
      ]);
      list.append(card);
    }
    list.dataset.privateDestinationSignature = signature;
  }

  async function refreshDestinationMetadata() {
    cleanupDestinationCards();
    if (!isAdmin()) {
      privateDestinationMetadata = [];
      privateDestinationMetadataSignature = privateDestinationSignature([]);
      appendPrivateDestinationMetadata([]);
      return;
    }
    try {
      const payload = await request("/destinations");
      const resources = Array.isArray(payload.private_resources)
        ? payload.private_resources
        : [];
      const signature = privateDestinationSignature(resources);
      if (signature === privateDestinationMetadataSignature) return;
      privateDestinationMetadata = resources;
      privateDestinationMetadataSignature = signature;
      state.privateDestinations = resources;
      appendPrivateDestinationMetadata(privateDestinationMetadata);
    } catch (_error) {
      // The normal Destination view remains usable if metadata refresh fails.
    }
  }

  function normalFilterRows(payload) {
    return (Array.isArray(payload.filters) ? payload.filters : [])
      .filter((policy) => Array.isArray(policy.integrations) && policy.integrations.length > 0);
  }

  function relocateLegacyVisibilityBadges() {
    for (const row of document.querySelectorAll("#filter-table > tr.filtering-policy-row")) {
      row.querySelectorAll(".filtering-access-badge, .acceptance-visibility-badge")
        .forEach((node) => node.remove());
    }
  }

  function decorateConfiguredFilters(row, policy) {
    const integrations = Array.isArray(policy.integrations) ? policy.integrations : [];
    const activeCount = integrations.filter((item) => item.filter_enabled !== false).length;
    const configuredCount = integrations.length;
    const summary = row.querySelector(".filtering-overview-header strong");
    // filterSummaryLabel (app.js): the words of the integration list. Its
    // third argument is destination filtering itself, not "some integration
    // filter is on": a new filter saved off read "filtering disabled" beside
    // an Active status (Gate 2 final walk L-3); it reads "filter off".
    if (summary) summary.textContent = filterSummaryLabel(configuredCount, activeCount, policy.filtering_enabled !== false);
    const detailRow = row.nextElementSibling?.matches(".filtering-expanded-row")
      && row.nextElementSibling.dataset.filterDetailId === String(policy.destination_id)
      ? row.nextElementSibling
      : null;
    const cards = [...(detailRow || row).querySelectorAll(".filtering-overview-integration")];
    cards.forEach((card, index) => {
      const marker = card.querySelector(".filtering-card-check");
      const integration = integrations[index];
      if (!marker || !integration) return;
      if (integration.filter_enabled === false) {
        marker.textContent = "○";
        marker.setAttribute("aria-label", t("Filter disabled"));
        card.classList.add("acceptance-filter-disabled");
      } else {
        marker.textContent = "✓";
        marker.setAttribute("aria-label", t("Filter enabled"));
        card.classList.remove("acceptance-filter-disabled");
      }
    });
    relocateLegacyVisibilityBadges();
  }

  function appendPrivateFilterMetadata(items) {
    const body = document.getElementById("filter-table");
    if (!body) return;
    body.querySelectorAll(".acceptance-private-filter").forEach((node) => node.remove());
    for (const item of items || []) {
      const icon = outputIcon(item.output_type);
      const destination = element("div", { className: "filtering-destination-summary" }, [
        icon,
        element("div", {}, [
          element("strong", { text: item.destination_name || t("Private destination") }),
          element("small", { text: outputTypeName(item.output_type) }),
        ]),
      ]);
      const row = element("tr", { className: "acceptance-private-filter" }, [
        element("td", {}, [destination]),
        element("td", {}, [
          element("strong", { text: t("Private filtering configuration") }),
          element("small", { text: t("Rules and integration assignments are hidden from administrators.") }),
        ]),
        element("td", {}, [
          badge(t("Private"), "warning"),
          badge(item.owner_username, ""),
        ]),
        element("td", {}, [badge(t("Metadata only"), "destination-metadata-only-badge")]),
      ]);
      body.append(row);
    }
  }

  function applyFilteringAcceptance(payload) {
    if (!payload || state.currentView !== "filtering") return;
    const policies = normalFilterRows(payload);
    const rows = [...document.querySelectorAll("#filter-table > tr.filtering-policy-row")];
    policies.forEach((policy, index) => {
      const row = rows[index];
      if (row) decorateConfiguredFilters(row, policy);
    });
    if (isAdmin()) appendPrivateFilterMetadata(payload.private_resources || []);
    else document.querySelectorAll(".acceptance-private-filter").forEach((node) => node.remove());
    relocateLegacyVisibilityBadges();
  }

  async function refreshFilteringAcceptance() {
    // Nothing to decorate before sign-in, and the request would only answer
    // 401 (Gate 2 UI-EN-47).
    if (!state.user) return;
    try {
      const payload = await request("/filters");
      applyFilteringAcceptance(payload);
    } catch (_error) {
      // Core Filtering rendering remains available if decoration fails.
    }
  }

  function scheduleFilteringAcceptance() {
    window.clearTimeout(filterRefreshTimer);
    filterRefreshTimer = window.setTimeout(refreshFilteringAcceptance, 140);
  }

  function removeRetiredPermissionControls() {
    document.querySelectorAll('[data-action="destination-access"]').forEach((node) => node.remove());
    const dialog = document.getElementById("destination-access-dialog");
    if (dialog?.open) dialog.close();
    dialog?.remove();
  }

  // Only "Check for updates" moves into the Updates toolbar. Restart
  // Nowlert lives in the profile menu (index.html) and is never parked in the
  // Security toolbar, which the unified page header hides.
  function movePlatformActionsIntoContext() {
    const platformMenu = document.getElementById("platform-menu");
    const updateButton = document.getElementById("platform-check-updates");
    const updateToolbar = document.querySelector("#view-updates .section-toolbar");

    if (platformMenu) {
      platformMenu.hidden = true;
      platformMenu.style.display = "none";
      platformMenu.setAttribute("aria-hidden", "true");
    }
    if (updateButton && updateToolbar && updateButton.parentElement !== updateToolbar) {
      updateButton.removeAttribute("role");
      updateButton.className = "button secondary";
      updateToolbar.append(updateButton);
    }
  }

  function moveAuditHealthChecksIntoToolbar() {
    const auditView = document.getElementById("view-audit");
    if (!auditView) return;
    const toolbar = auditView.querySelector(".section-toolbar");
    const runChecks = auditView.querySelector('[data-action="run-health-checks"]');
    const healthPanel = auditView.querySelector(".health-panel");

    if (runChecks && toolbar && runChecks.parentElement !== toolbar) {
      runChecks.className = "button secondary";
      toolbar.append(runChecks);
    }
    if (healthPanel) {
      healthPanel.hidden = true;
      healthPanel.setAttribute("aria-hidden", "true");
    }
  }

  function suppressProgrammaticMainFocusOutline() {
    const main = document.getElementById("main-content");
    if (!main) return;
    main.style.outline = "none";
  }

  const previousRenderFlow = typeof renderFlow === "function" ? renderFlow : null;
  if (previousRenderFlow) {
    renderFlow = function renderFlowAcceptance() {
      if (!byId("dashboard-flow")) return;
      return previousRenderFlow();
    };
  }

  const previousRenderDestinations = renderDestinations;
  renderDestinations = function renderDestinationsAcceptance() {
    const list = document.getElementById("destination-list");
    const firstPaint = Boolean(list && list.dataset.destinationFirstPaint !== "1");
    if (firstPaint) list.classList.add("acceptance-destination-first-paint");

    syncPrivateDestinationMetadataFromState();
    const result = previousRenderDestinations();
    cleanupDestinationCards();
    if (isAdmin()) appendPrivateDestinationMetadata(privateDestinationMetadata);
    else appendPrivateDestinationMetadata([]);
    refreshDestinationMetadata();

    if (firstPaint) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          list.classList.remove("acceptance-destination-first-paint");
          list.dataset.destinationFirstPaint = "1";
        });
      });
    }
    return result;
  };

  const previousRenderUsers = renderUsers;
  renderUsers = function renderUsersAcceptance() {
    const result = previousRenderUsers();
    removeRetiredPermissionControls();
    return result;
  };

  const previousNavigate = navigate;
  navigate = function navigateAcceptance(view, historyMode = "push") {
    const result = previousNavigate(view, historyMode);
    if (state.currentView === "destinations") refreshDestinationMetadata();
    if (state.currentView === "filtering") scheduleFilteringAcceptance();
    if (state.currentView === "users") removeRetiredPermissionControls();
    if (state.currentView === "audit") moveAuditHealthChecksIntoToolbar();
    return result;
  };

  document.addEventListener("click", (event) => {
    // A click can target the document itself (Gate 2 re-walk RW-EN-07, #745 test).
    if (!(event.target instanceof Element)) return;
    const action = event.target.closest("[data-filter-action]")?.dataset.filterAction;
    if (["new-filter", "manage-destination", "continue-destination"].includes(action)) {
      resetIntegrationOrder();
    }
  }, true);

  document.addEventListener("nowlert:filtering-rendered", event => {
    applyFilteringAcceptance(event.detail);
  });

  document.addEventListener("DOMContentLoaded", () => {
    cleanupDestinationCards();
    removeRetiredPermissionControls();
    movePlatformActionsIntoContext();
    moveAuditHealthChecksIntoToolbar();
    suppressProgrammaticMainFocusOutline();
    refreshDestinationMetadata();
    scheduleFilteringAcceptance();

    const integrationList = document.getElementById("filter-integration-list");
    if (integrationList) {
      new MutationObserver(stabilizeIntegrationOrder).observe(integrationList, {
        childList: true,
        subtree: false,
      });
    }
    const filterTable = document.getElementById("filter-table");
    if (filterTable) {
      new MutationObserver((mutations) => {
        const normalRowAdded = mutations.some((mutation) => (
          [...mutation.addedNodes].some((node) => (
            node.nodeType === Node.ELEMENT_NODE
            && node.classList.contains("filtering-policy-row")
          ))
        ));
        if (normalRowAdded) scheduleFilteringAcceptance();
      }).observe(filterTable, { childList: true, subtree: false });
      new MutationObserver(relocateLegacyVisibilityBadges).observe(filterTable, {
        childList: true,
        subtree: true,
      });
    }
    const userTable = document.getElementById("user-table");
    if (userTable) {
      new MutationObserver(removeRetiredPermissionControls).observe(userTable, {
        childList: true,
        subtree: true,
      });
    }
  });
})();