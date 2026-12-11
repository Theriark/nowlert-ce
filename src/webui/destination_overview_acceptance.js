"use strict";

(() => {
  const privateDestinations = new Map();
  let refreshTimer = 0;
  document.addEventListener("nowlert:account-reset", () => {
    privateDestinations.clear();
    window.clearTimeout(refreshTimer);
    refreshTimer = 0;
  });

  function privateItem(id) {
    const key = String(id || "");
    const cached = privateDestinations.get(key);
    if (cached) return cached;
    return (state.privateDestinations || []).find(
      (item) => String(item?.id || "") === key,
    ) || null;
  }

  function syncPrivateDestinationCards(resources) {
    const list = document.getElementById("destination-list");
    if (!list) return;
    const items = Array.isArray(resources) ? resources : [];
    privateDestinations.clear();
    items.forEach((item) => privateDestinations.set(String(item.id), item));
    const cards = [...list.querySelectorAll(".acceptance-private-destination")];
    cards.forEach((card, index) => decoratePrivateCard(card, items[index]));
  }

  function schedulePrivateDestinationRefresh() {
    window.clearTimeout(refreshTimer);
    syncPrivateDestinationCards(state.privateDestinations);
    refreshTimer = window.setTimeout(refreshPrivateDestinationCards, 80);
  }

  function decoratePrivateCard(card, item) {
    if (!card || !item) return;
    card.dataset.privateDestinationId = item.id;
    card.dataset.privateDestinationOutputType = item.output_type || "";

    card.querySelector(".field-help")?.remove();

    let actions = card.querySelector(".acceptance-private-actions");
    if (!actions) {
      actions = element("div", {
        className: "resource-actions acceptance-private-actions",
      }, [
        actionButton(t("Send test"), "test-private-destination-card", item.id, "primary"),
        actionButton(t("Preview"), "preview-private-destination", item.id),
      ]);
      card.append(actions);
    }
    syncPrivateNetworkControls(card, item);
  }

  // Private-network approval of another account's destination (product
  // decision after the Gate 2 walk, Test Engineer Q-1): an administrator
  // approves or withdraws it from the card with the dedicated API action
  // (PUT /destinations/{id}/private-network, audited as
  // destination.approve_private_network / withdraw_private_network). The
  // admin's destination list says, per destination and without the target
  // itself, whether delivery is approved (allow_private_network) and whether
  // the target is on a private network (private_network_target: true, false
  // or null when not known). Approve is
  // offered only for a private target that is not approved, Withdraw for an
  // approved one; a server without these fields gets no button. The target
  // (host:port) an approval has to send back is read only when Approve is
  // confirmed, and kept in that function's scope: it never reaches the page,
  // a tooltip, an attribute or the console.
  const PRIVATE_NETWORK_TYPES = new Set(["webhook", "email"]);

  function privateNetworkItem(id) {
    const key = String(id || "");
    return privateItem(key)
      || (state.destinations || []).find((item) => String(item.id) === key)
      || null;
  }

  function privateNetworkEligible(item) {
    return Boolean(item && isAdmin() && PRIVATE_NETWORK_TYPES.has(item.output_type) && !ownResource(item));
  }

  // "withdraw", "approve" or "" (no action) for an administrator.
  function privateNetworkAction(item) {
    if (!privateNetworkEligible(item) || typeof item.allow_private_network !== "boolean") return "";
    if (item.allow_private_network) return "withdraw";
    // private_network_target is true, false or null (not known yet): only a
    // target known to be private is offered for approval.
    return item.private_network_target === true ? "approve" : "";
  }

  function syncPrivateNetworkControls(card, item) {
    if (!card || !item) return;
    const id = String(item.id);
    const actions = card.querySelector(".acceptance-private-actions, .resource-actions");
    const meta = card.querySelector(".resource-meta");
    let button = card.querySelector("[data-private-network-action]");
    let stateBadge = card.querySelector(".private-network-state");
    let pendingBadge = card.querySelector(".private-network-pending");
    const offered = privateNetworkAction(item);
    // The approved state: from the list for an administrator, from the
    // owner's own settings for the owner (who gets no action).
    const approved = privateNetworkEligible(item)
      ? item.allow_private_network === true
      : ownResource(item) && PRIVATE_NETWORK_TYPES.has(item.output_type) && item.settings?.allow_private_network === true;
    if (!offered) {
      button?.remove();
    } else {
      const name = item.name || t("Private destination");
      const action = `${offered}-private-network`;
      if (!button || button.dataset.action !== action) {
        button?.remove();
        button = actionButton(
          offered === "withdraw" ? t("Withdraw private network") : t("Approve private network"),
          action,
          id,
          // Approve is secondary: it must not compete with Send test
          // (Gate 2 re-walk RW-EN-02).
          offered === "withdraw" ? "danger" : "secondary",
        );
        button.dataset.privateNetworkAction = offered;
        button.setAttribute("aria-label", offered === "withdraw"
          ? t("Withdraw private-network approval for {0}", name)
          : t("Approve private-network delivery for {0}", name));
        actions?.append(button);
      }
    }
    if (approved && meta) {
      if (!stateBadge) {
        stateBadge = badge(t("Private network approved"), "success private-network-state");
        meta.append(stateBadge);
      }
    } else {
      stateBadge?.remove();
    }
    // A private target waiting for approval says so, like the approved
    // card's badge, so the Approve button is not the only clue (RW-EN-02).
    if (offered === "approve" && meta) {
      if (!pendingBadge) {
        pendingBadge = badge(t("Private-network target · approval needed"), "warning private-network-pending");
        meta.append(pendingBadge);
      }
    } else {
      pendingBadge?.remove();
    }
  }

  function syncAllPrivateNetworkControls() {
    const list = document.getElementById("destination-list");
    if (!list) return;
    for (const card of list.querySelectorAll(".acceptance-private-destination[data-private-destination-id], .resource-card[data-destination-id]")) {
      const id = card.dataset.privateDestinationId || card.dataset.destinationId;
      syncPrivateNetworkControls(card, privateNetworkItem(id));
    }
  }

  async function changePrivateNetwork(item, approve, button) {
    const name = item.name || t("Private destination");
    // The owner's username (text, not a number).
    const username = String(item.owner_username || "").trim() || t("another user");
    const accepted = approve
      ? await confirmAction(
        t("Approve private-network delivery?"),
        t("“{0}” (owner: {1}) may then deliver to its current target on a private network. If the owner changes the target, the approval is withdrawn.", name, username),
        t("Approve"),
      )
      : await confirmAction(
        t("Withdraw private-network approval?"),
        t("“{0}” (owner: {1}) will no longer deliver to a private network until an administrator approves it again.", name, username),
        t("Withdraw"),
      );
    if (!accepted) return;
    if (button) button.disabled = true;
    try {
      const body = { allow_private_network: approve };
      if (approve) {
        // 1. Read the target first: the approval names it, and the server
        //    refuses the PUT (409) if the target changes before the write.
        const current = await request(`/destinations/${encodeURIComponent(item.id)}/private-network`);
        body.expected_target = String(current?.target || "");
        // 2. Then read the list again. The list read when the page loaded may
        //    be out of date, and the server judges the target current at this
        //    read: a target changed since step 1 (or since the page loaded) is
        //    null until it is judged again. Approve only if this destination's
        //    current target is still judged private and not yet approved
        //    (#743 review L1, rounds 1 and 2).
        const list = await request("/destinations");
        const fresh = [...(list?.private_resources || []), ...(list?.destinations || [])]
          .find((entry) => String(entry?.id) === String(item.id));
        if (!fresh || fresh.allow_private_network !== false) {
          // Approved by another administrator, or deleted, meanwhile.
          toast(t("This destination's private-network approval changed meanwhile."), "warning");
          return;
        }
        if (fresh.private_network_target !== true) {
          toast(t("The destination's target changed; it is being checked again."), "warning");
          return;
        }
      }
      const response = await request(`/destinations/${encodeURIComponent(item.id)}/private-network`, { method: "PUT", body });
      item.allow_private_network = response?.allow_private_network === true;
      toast(approve
        ? t("Private-network delivery approved for “{0}”.", name)
        : t("Private-network approval withdrawn for “{0}”.", name), "success");
    } catch (error) {
      toast(uiErrorMessage(error, t("Private-network delivery could not be changed.")), "error");
    } finally {
      if (button) button.disabled = false;
      syncAllPrivateNetworkControls();
      // Read the list again: another administrator, or the owner, may have
      // changed the state or the target meanwhile.
      void refreshPrivateDestinationCards();
    }
  }

  async function refreshPrivateDestinationCards() {
    const list = document.getElementById("destination-list");
    if (!list || state.currentView !== "destinations" || !isAdmin()) return;

    try {
      const payload = await request("/destinations");
      const resources = Array.isArray(payload.private_resources)
        ? payload.private_resources
        : [];
      state.privateDestinations = resources;
      // The private-network state of shared destinations, too.
      for (const fresh of Array.isArray(payload.destinations) ? payload.destinations : []) {
        const current = (state.destinations || []).find((item) => item.id === fresh.id);
        if (!current) continue;
        for (const key of ["allow_private_network", "private_network_target"]) {
          if (key in fresh) current[key] = fresh[key];
          else delete current[key];
        }
      }
      syncPrivateDestinationCards(resources);
      syncAllPrivateNetworkControls();
    } catch (_error) {
      // Keep the ordinary Destinations view usable if metadata refresh fails.
    }
  }

  function openPrivatePreview(item) {
    if (!item) return;
    byId("preview-form").reset();
    byId("preview-destination-id").value = item.id;
    byId("preview-title").textContent = t("Preview {0}", item.name || t("Private destination"));
    byId("preview-source").value = "home_assistant";
    byId("preview-result").hidden = true;
    byId("test-button").hidden = false;
    clearError("preview-error");
    byId("preview-dialog").showModal();
  }

  async function testPrivateDestination(item, button) {
    if (!item) return;
    if (button) button.disabled = true;
    try {
      const response = await request(`/destinations/${item.id}/test`, {
        method: "POST",
        body: { event: cardSampleEvent(item) },
      });
      const delivery = response.result || {};
      if (delivery.success) {
        toast(t("Destination test delivered successfully."), "success");
      } else {
        toast(
          deliveryErrorText(delivery, t("Destination test failed.")),
          "error",
        );
      }
    } catch (error) {
      toast(uiErrorMessage(error, t("Destination test failed.")), "error");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function runPrivatePreview(event) {
    const id = byId("preview-destination-id")?.value || "";
    const item = privateItem(id);
    if (!item) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    const action = event.submitter && event.submitter.value;
    if (action === "cancel") {
      byId("preview-dialog").close();
      return;
    }
    if (!action) return;

    clearError("preview-error");
    try {
      const response = await request(`/destinations/${id}/${action}`, {
        method: "POST",
        body: { event: sampleEvent() },
      });
      const result = byId("preview-result");
      const outputType = response.preview
        ? response.preview.output_type
        : item.output_type;
      result.textContent = `${t("{0} preview", OUTPUT_NAMES[outputType] || friendlyName(outputType))}\n\n${JSON.stringify(response, null, 2)}`;
      result.hidden = false;

      if (action === "test") {
        const delivery = response.result || {};
        if (delivery.success) {
          toast(t("Destination test delivered successfully."), "success");
        } else {
          toast(
            deliveryErrorText(delivery, t("Destination test failed.")),
            "error",
          );
        }
      }
    } catch (error) {
      showError("preview-error", error);
    }
  }

  document.addEventListener("click", (event) => {
    // A click can target the document itself (Gate 2 re-walk RW-EN-07, #745 test).
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    if (action === "approve-private-network" || action === "withdraw-private-network") {
      event.preventDefault();
      event.stopImmediatePropagation();
      const candidate = privateNetworkItem(target.dataset.id);
      if (privateNetworkEligible(candidate)) void changePrivateNetwork(candidate, action === "approve-private-network", target);
      return;
    }
    const item = privateItem(target.dataset.id);
    if (!item) return;

    if (action === "preview-private-destination") {
      event.preventDefault();
      openPrivatePreview(item);
    } else if (action === "test-private-destination-card") {
      event.preventDefault();
      testPrivateDestination(item, target);
    }
  }, true);

  document.addEventListener("DOMContentLoaded", () => {
    const form = byId("preview-form");
    if (form) form.addEventListener("submit", runPrivatePreview, true);

    const list = document.getElementById("destination-list");
    if (list) {
      new MutationObserver((mutations) => {
        const privateCardChanged = mutations.some((mutation) => (
          [...mutation.addedNodes, ...mutation.removedNodes].some((node) => (
            node.nodeType === Node.ELEMENT_NODE
            && (
              node.matches?.(".acceptance-private-destination")
              || node.querySelector?.(".acceptance-private-destination")
            )
          ))
        ));
        if (privateCardChanged) schedulePrivateDestinationRefresh();
        // Cards are redrawn in place; put the approval controls back.
        if (mutations.some((mutation) => mutation.addedNodes.length)) syncAllPrivateNetworkControls();
      }).observe(list, { childList: true, subtree: true });
    }

    schedulePrivateDestinationRefresh();
  });
})();

/* Selected Delivery History workbench acceptance. */
(() => {
  let selectedDeliveryId = "";
  let filtersBound = false;
  const filters = {
    source: "",
    severity: "",
    outcome: "",
    range: "7d",
    sort: "newest",
  };
  const DEFAULT_RANGE = "7d";
  // Another account starts with no delivery selected and the default filters.
  document.addEventListener("nowlert:account-reset", () => {
    selectedDeliveryId = "";
    Object.assign(filters, {source: "", severity: "", outcome: "", range: DEFAULT_RANGE, sort: "newest"});
    const search = byId("delivery-search");
    if (search) search.value = "";
  });
  window.nowlertDeliveryQuery = () => {
    const search = String(byId("delivery-search")?.value || "").trim();
    const options = state.deliveryFilterOptions || {};
    // The labels each row and its details show (SRCH-I18N-1).
    return {
      ...filters,
      search,
      ...labelSearchQuery(search, [
        ["label_source", options.sources, sourceName],
        ["label_severity", options.severity_values, severityLabel],
        ["label_outcome", options.outcomes, capitalize],
        ["label_status", options.statuses, severityLabel],
        ["label_output_type", Object.keys(OUTPUT_NAMES), outputTypeName],
        // The message of an error code (Test Engineer L-1 on #740).
        ["label_error_code", Object.keys(ERROR_CODE_MESSAGES), (code) => ERROR_CODE_MESSAGES[code]],
      ]),
      // The stored error message each row shows, translated (#740 L-1 to L-3).
      ...deliveryErrorSearchQuery(search, options.error_templates),
    };
  };
  let searchTimer;

  function refreshHistory() {
    selectedDeliveryId = "";
    clearTimeout(searchTimer);
    if (typeof qaLoadDeliveryPage === "function") void qaLoadDeliveryPage(1);
  }

  const originalRenderDeliveries = renderDeliveries;
  const originalLoadDeliveryPage =
    typeof qaLoadDeliveryPage === "function" ? qaLoadDeliveryPage : null;

  function deliveryId(item) {
    return String(item?.id || item?.delivery_id || "");
  }

  function deliveryTimestamp(item) {
    const value = item?.completed_at || item?.created_at || 0;
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return 0;
    return number < 10_000_000_000 ? number * 1000 : number;
  }

  function deliveryTitle(item) {
    const event = item?.event_name || item?.title || t("Untitled event");
    if (item?.device_name) return `${item.device_name} | ${event}`;
    return event;
  }

  function deliveryDescription(item) {
    return String(
      item?.event_description
      || deliveryErrorText(item)
      || item?.title
      || t("No message was recorded for this delivery attempt."),
    );
  }

  function deliveryTone(value) {
    const normalized = String(value || "").toLowerCase();
    if (["failure", "failed", "error", "critical", "severe", "high"].includes(normalized)) {
      return "danger";
    }
    if (["warning", "warn", "pending", "retrying"].includes(normalized)) {
      return "warning";
    }
    if (["success", "delivered", "ok", "healthy"].includes(normalized)) {
      return "success";
    }
    return "information";
  }

  // One name for one severity on this page (Gate 2 UI-EN-21): sources send
  // "info", "informational" or "information" for the same level, and the
  // list, the inspector and the filter all call it "Information".
  function severityLabel(value) {
    const normalized = String(value || "").trim().toLowerCase();
    return capitalize(["info", "informational"].includes(normalized) ? "information" : value || "unknown");
  }

  // The number of filters that differ from the default view (search aside),
  // shown on the phone Filters button (Gate 2 UI-EN-52).
  function activeFilterCount() {
    return ["source", "severity", "outcome"].filter((key) => filters[key]).length
      + (filters.range !== DEFAULT_RANGE ? 1 : 0);
  }

  function syncFilterToggle() {
    const toggle = byId("delivery-history-filter-toggle");
    if (!toggle) return;
    const count = activeFilterCount();
    const badgeNode = toggle.querySelector(".delivery-history-filter-count");
    badgeNode.textContent = count ? formatNumber(count) : "";
    badgeNode.hidden = !count;
    toggle.setAttribute("aria-label", count ? t("Filters, {0} active", formatNumber(count)) : t("Filters"));
  }

  function setFiltersExpanded(expanded) {
    const controls = byId("delivery-history-filters");
    const toggle = byId("delivery-history-filter-toggle");
    if (!controls || !toggle) return;
    controls.classList.toggle("is-collapsed", !expanded);
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
  }

  function selectControl(id, label, options) {
    const wrapper = element("label", { className: "delivery-history-select" });
    wrapper.append(element("span", { className: "sr-only", text: label }));
    const select = element("select", { attributes: { id, "aria-label": label } });
    for (const [value, text] of options) {
      select.append(element("option", { value, text }));
    }
    wrapper.append(select);
    return wrapper;
  }

  // label gives each value's text: sources keep their names, severities and
  // outcomes read as Nowlert's translated labels.
  function setSelectOptions(select, values, emptyLabel, label = sourceName) {
    if (!select) return;
    const current = select.value;
    const normalized = [...new Set(values.filter(Boolean).map((value) => String(value)))];
    normalized.sort((left, right) => left.localeCompare(right));
    if (current && !normalized.includes(current)) normalized.unshift(current);
    select.replaceChildren(element("option", { value: "", text: emptyLabel }));
    // The server filters by one stored value, so values with the same label
    // ("warn" and "warning" are both "Warning") stay separate options and
    // show their value to tell them apart.
    const labels = normalized.map((value) => label(value));
    normalized.forEach((value, index) => {
      const shown = labels[index];
      const shared = labels.filter((other) => other === shown).length > 1;
      select.append(element("option", { value, text: shared ? `${shown} (${value})` : shown }));
    });
    select.value = current;
  }

  function ensureLayout() {
    const view = byId("view-deliveries");
    if (!view || byId("delivery-history-workbench")) return;

    const search = byId("delivery-search");
    const searchField = search?.closest(".search-field") || null;
    const legacyPanel = view.querySelector(":scope > .professional-timeline-panel");
    const list = byId("delivery-list");
    if (!search || !searchField || !legacyPanel || !list) return;

    view.classList.add("delivery-history-revamp");
    // On phones the search shares its row with Filters: a short placeholder
    // that fits in every language, and the fields it searches in the tooltip
    // (Gate 2 re-walk RW-FR-01 / RW-PL-02).
    const phone = window.matchMedia("(max-width: 560px)");
    const syncSearchPlaceholder = () => {
      search.placeholder = phone.matches ? t("Search deliveries") : t("Search source, title, message...");
    };
    search.title = t("Search source, title, message...");
    syncSearchPlaceholder();
    phone.addEventListener?.("change", syncSearchPlaceholder);

    // On phones the selects fold away behind a Filters button so the list
    // starts on the first screen; the search stays visible (UI-EN-52).
    const controls = element("div", {
      className: "delivery-history-filters is-collapsed",
      attributes: { id: "delivery-history-filters", role: "group", "aria-label": t("Delivery history filters") },
    });
    const filterToggle = element("button", {
      className: "button secondary delivery-history-filter-toggle",
      type: "button",
      attributes: {
        id: "delivery-history-filter-toggle",
        "aria-expanded": "false",
        "aria-controls": "delivery-history-filters",
      },
    }, [
      element("span", { text: t("Filters") }),
      element("span", { className: "delivery-history-filter-count", attributes: { "aria-hidden": "true" } }),
    ]);
    filterToggle.addEventListener("click", () => {
      setFiltersExpanded(filterToggle.getAttribute("aria-expanded") !== "true");
    });
    controls.append(searchField, filterToggle);
    controls.append(
      selectControl("delivery-history-source-filter", t("Filter by source"), [["", t("All sources")]]),
      selectControl("delivery-history-severity-filter", t("Filter by severity"), [["", t("All severities")]]),
      selectControl("delivery-history-outcome-filter", t("Filter by outcome"), [["", t("All outcomes")]]),
      selectControl("delivery-history-range-filter", t("Filter by date range"), [
        ["all", t("All dates")],
        ["1d", t("Last 24 hours")],
        ["7d", t("Last 7 days")],
        ["30d", t("Last 30 days")],
      ]),
    );

    const clear = element("button", {
      className: "button secondary delivery-history-clear",
      text: t("Clear filters"),
      type: "button",
      attributes: { id: "delivery-history-clear-filters" },
    });
    controls.append(clear);

    const workbench = element("div", {
      className: "delivery-history-workbench",
      attributes: { id: "delivery-history-workbench" },
    });

    const listPanel = element("section", {
      className: "delivery-history-list-panel",
      attributes: { "aria-label": t("Delivery events") },
    });
    const listHeader = element("div", { className: "delivery-history-list-heading" });
    const listTitle = element("div", {}, [
      element("strong", { text: t("Delivery events") }),
      element("span", { attributes: { id: "delivery-history-total" }, text: t("0 events") }),
    ]);
    const sort = selectControl("delivery-history-sort", t("Sort deliveries"), [
      ["newest", t("Newest first")],
      ["oldest", t("Oldest first")],
    ]);
    listHeader.append(listTitle, sort);

    const columns = element("div", { className: "delivery-history-columns", attributes: { "aria-hidden": "true" } }, [
      element("span", { text: t("Source") }),
      element("span", { text: t("Title") }),
      element("span", { text: t("Severity") }),
      element("span", { text: t("Outcome") }),
      element("span", { text: t("Time") }),
      element("span", { text: "" }),
    ]);
    const listScroll = element("div", { className: "delivery-history-list-scroll" });
    list.className = "delivery-history-list";
    listScroll.append(list);
    const listFooter = element("div", {
      className: "delivery-history-list-footer",
      attributes: { id: "delivery-history-list-footer" },
    });
    listPanel.append(listHeader, columns, listScroll, listFooter);

    const detail = element("aside", {
      className: "delivery-history-detail",
      attributes: { id: "delivery-history-detail", "aria-label": t("Selected delivery details"), tabindex: "-1" },
    });
    workbench.append(listPanel, detail);

    legacyPanel.remove();
    view.append(controls, workbench);

    byId("delivery-history-range-filter").value = filters.range;
    byId("delivery-history-sort").value = filters.sort;
    bindControls();
    syncFilterToggle();
    syncPagination();
  }

  function bindControls() {
    if (filtersBound) return;
    filtersBound = true;

    const search = byId("delivery-search");
    if (search) search.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(refreshHistory, 200);
    });

    for (const [id, key] of [
      ["delivery-history-source-filter", "source"],
      ["delivery-history-severity-filter", "severity"],
      ["delivery-history-outcome-filter", "outcome"],
      ["delivery-history-range-filter", "range"],
      ["delivery-history-sort", "sort"],
    ]) {
      byId(id)?.addEventListener("change", (event) => {
        filters[key] = event.target.value;
        syncFilterToggle();
        refreshHistory();
      });
    }

    byId("delivery-history-clear-filters")?.addEventListener("click", () => {
      filters.source = "";
      filters.severity = "";
      filters.outcome = "";
      filters.range = DEFAULT_RANGE;
      filters.sort = "newest";
      if (search) search.value = "";
      byId("delivery-history-source-filter").value = "";
      byId("delivery-history-severity-filter").value = "";
      byId("delivery-history-outcome-filter").value = "";
      byId("delivery-history-range-filter").value = DEFAULT_RANGE;
      byId("delivery-history-sort").value = "newest";
      selectedDeliveryId = "";
      syncFilterToggle();
      refreshHistory();
    });

  }

  // Show all dates: the one-click way out of an empty date range (UI-EN-51).
  async function showAllDates() {
    filters.range = "all";
    const range = byId("delivery-history-range-filter");
    if (range) range.value = "all";
    syncFilterToggle();
    selectedDeliveryId = "";
    clearTimeout(searchTimer);
    if (typeof qaLoadDeliveryPage === "function") await qaLoadDeliveryPage(1);
    const first = document.querySelector("#view-deliveries .delivery-history-row");
    (first || range)?.focus({ preventScroll: true });
  }

  function filteredDeliveries() {
    return state.deliveries || [];
  }

  function refreshFilterOptions() {
    const items = state.deliveries || [];
    setSelectOptions(
      byId("delivery-history-source-filter"),
      state.deliveryFilterOptions?.sources || items.map((item) => item.source),
      t("All sources"),
    );
    setSelectOptions(
      byId("delivery-history-severity-filter"),
      state.deliveryFilterOptions?.severities || items.map((item) => item.severity),
      t("All severities"),
      severityLabel,
    );
    setSelectOptions(
      byId("delivery-history-outcome-filter"),
      state.deliveryFilterOptions?.outcomes || items.map((item) => item.outcome),
      t("All outcomes"),
      capitalize,
    );
  }

  function sourceCell(item) {
    const wrapper = element("span", { className: "delivery-history-source" });
    wrapper.append(sourceIcon(item.source));
    wrapper.append(element("strong", { text: sourceName(item.source) }));
    return wrapper;
  }

  function renderRows(items) {
    const list = byId("delivery-list");
    if (!list) return;
    list.replaceChildren();

    if (!items.length) {
      // The default range is the last 7 days: when it is a date range that
      // leaves the list empty, say so and offer all dates (UI-EN-51).
      if (filters.range !== "all") {
        const showAll = element("button", {
          className: "button secondary small",
          text: t("Show all dates"),
          type: "button",
          attributes: { id: "delivery-history-show-all-dates" },
        });
        showAll.addEventListener("click", () => { void showAllDates(); });
        list.append(element("div", { className: "delivery-history-empty is-date-range" }, [
          element("strong", { text: t("No delivery events in this date range") }),
          element("span", { text: t("Older delivery events are not shown. Show all dates, or change the search or filters.") }),
          showAll,
        ]));
        return;
      }
      list.append(element("div", { className: "delivery-history-empty" }, [
        element("strong", { text: t("No matching delivery events") }),
        element("span", { text: t("Change the search or filters to show delivery attempts.") }),
      ]));
      return;
    }

    for (const item of items) {
      const id = deliveryId(item);
      const row = element("button", {
        className: `delivery-history-row${id === selectedDeliveryId ? " selected" : ""}`,
        type: "button",
        attributes: { "data-delivery-history-id": id, "aria-pressed": id === selectedDeliveryId ? "true" : "false" },
      });
      row.append(
        sourceCell(item),
        element("span", { className: "delivery-history-title-cell" }, [
          element("strong", { text: deliveryTitle(item) }),
          element("small", { text: deliveryDescription(item) }),
        ]),
        // Severity, outcome and time: three columns of the one-line row, or
        // the second line of the two-line row when the list is narrow.
        element("span", { className: "delivery-history-meta" }, [
          badge(severityLabel(item.severity), deliveryTone(item.severity)),
          badge(capitalize(item.outcome || "unknown"), deliveryTone(item.outcome)),
          element("span", { className: "delivery-history-time", text: formatTime(item.completed_at || item.created_at) }),
        ]),
        element("span", { className: "delivery-history-chevron", text: "›", attributes: { "aria-hidden": "true" } }),
      );
      row.addEventListener("click", () => {
        selectedDeliveryId = id;
        renderWorkbench();
        if (!revealStackedDetail()) focusDeliveryRow(id);
      });
      // Up and Down move between rows, so the list can be triaged from the
      // keyboard one event after another.
      row.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        // Leave browser and system shortcuts (Alt+Up, Shift+Down...) alone.
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const rows = [...list.querySelectorAll(".delivery-history-row")];
        const next = rows[rows.indexOf(row) + (event.key === "ArrowDown" ? 1 : -1)];
        if (!next) return;
        event.preventDefault();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: "nearest" });
      });
      list.append(row);
    }
  }

  // When the inspector is under the list (narrow windows), a selected row's
  // details would stay off screen: scroll them into view and move focus to
  // the panel, which screen readers announce as "Selected delivery details".
  // Returns false when the inspector is beside the list and nothing moved.
  function revealStackedDetail() {
    const panel = byId("delivery-history-detail");
    const list = document.querySelector("#view-deliveries .delivery-history-list-panel");
    if (!panel || !list) return false;
    if (panel.getBoundingClientRect().top < list.getBoundingClientRect().bottom - 1) return false;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    panel.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    panel.focus({ preventScroll: true });
    return true;
  }

  // Rendering the list replaces its rows, so the focused row button is gone:
  // focus the new button of the same delivery to keep the keyboard's place.
  function focusDeliveryRow(id) {
    if (!id) return;
    const selector = `#view-deliveries .delivery-history-row[data-delivery-history-id="${CSS.escape(id)}"]`;
    document.querySelector(selector)?.focus({ preventScroll: true });
  }

  // Back to list (stacked layout, UI-EN-23): the selected row comes back
  // into view with keyboard focus, where the reader left the list.
  function backToList(id) {
    const selector = `#view-deliveries .delivery-history-row[data-delivery-history-id="${CSS.escape(id)}"]`;
    const row = document.querySelector(selector);
    if (!row) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    row.focus({ preventScroll: true });
  }

  function detailItem(label, value) {
    return element("div", { className: "delivery-history-detail-item" }, [
      element("span", { text: label }),
      element("strong", { text: value || "—" }),
    ]);
  }

  function shortId(value) {
    const text = String(value || "");
    return text ? text.slice(0, 12) : "—";
  }

  async function copyMessage(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const helper = document.createElement("textarea");
        helper.value = text;
        helper.style.position = "fixed";
        helper.style.opacity = "0";
        document.body.append(helper);
        helper.select();
        document.execCommand("copy");
        helper.remove();
      }
      toast(t("Delivery message copied."), "success");
    } catch (_error) {
      toast(t("Delivery message could not be copied."), "error");
    }
  }

  function deliveryTagIcon(kind) {
    const wrapper = element("span", {
      className: `delivery-history-tag-icon is-${kind}`,
      attributes: { "aria-hidden": "true" },
    });
    const icons = {
      tag: '<svg viewBox="0 0 24 24"><path d="M3.5 5.5v7.2L11.8 21l8.2-8.2-8.3-8.3H5.5a2 2 0 0 0-2 2Z"></path><circle cx="8" cy="9" r="1.4"></circle></svg>',
      source: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="7" ry="3"></ellipse><path d="M5 5v6c0 1.7 3.1 3 7 3s7-1.3 7-3V5M5 11v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"></path></svg>',
      severity: '<svg viewBox="0 0 24 24"><path d="M12 3 21 20H3L12 3Z"></path><path d="M12 9v5M12 17h.01"></path></svg>',
      status: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"></circle><path d="M12 7v5l3 2"></path></svg>',
      input: '<svg viewBox="0 0 24 24"><circle cx="6" cy="5" r="2"></circle><circle cx="18" cy="12" r="2"></circle><circle cx="6" cy="19" r="2"></circle><path d="m8 6 7.8 5M8 18l7.8-5"></path></svg>',
      response: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"></circle><path d="m8.5 12 2.2 2.2 4.8-5"></path></svg>',
      route: '<svg viewBox="0 0 24 24"><circle cx="7" cy="5" r="2"></circle><circle cx="17" cy="7" r="2"></circle><circle cx="17" cy="18" r="2"></circle><path d="M7 7v7a4 4 0 0 0 4 4h4M9 6h4a4 4 0 0 1 4 4v6"></path></svg>',
    };
    wrapper.innerHTML = icons[kind] || icons.tag;
    return wrapper;
  }

  // The label comes with its colon, as each language writes it ("Route :", "路由：").
  function deliveryTag(label, value, kind, tone = "") {
    const tag = element("span", {
      className: `delivery-history-tag-pill${tone ? ` is-${tone}` : ""}`,
    });
    const copy = element("span", { className: "delivery-history-tag-copy" }, [
      element("span", { text: label }),
      element("strong", { text: String(value || "—") }),
    ]);
    tag.append(deliveryTagIcon(kind), copy);
    return tag;
  }

  function renderDetail(item) {
    const panel = byId("delivery-history-detail");
    if (!panel) return;
    panel.replaceChildren();

    if (!item) {
      panel.append(element("div", { className: "delivery-history-detail-empty" }, [
        element("strong", { text: t("Select a delivery event") }),
        element("span", { text: t("Choose an event in the list to inspect its message and transport outcome.") }),
      ]));
      return;
    }

    const destination = (state.destinations || []).find((candidate) => candidate.id === item.destination_id);
    const message = deliveryDescription(item);
    const heading = element("div", { className: "delivery-history-detail-heading" });
    const identity = element("div", { className: "delivery-history-detail-identity" });
    identity.append(sourceIcon(item.source));
    identity.append(element("div", {}, [
      element("strong", { text: deliveryTitle(item) }),
      // The title wraps and the time is never cut (UI-EN-22).
      element("small", {}, [
        sourceName(item.source), " • ", capitalize(item.outcome || "unknown"), " • ",
        element("span", { className: "delivery-history-detail-time", text: formatTime(item.completed_at || item.created_at) }),
      ]),
    ]));
    const close = element("button", {
      className: "icon-button delivery-history-detail-close",
      text: "×",
      type: "button",
      attributes: { "aria-label": t("Clear selected delivery") },
    });
    close.addEventListener("click", () => {
      const previous = selectedDeliveryId;
      selectedDeliveryId = "";
      renderWorkbench();
      focusDeliveryRow(previous);
    });
    const back = element("button", {
      className: "button secondary small delivery-history-back",
      text: t("Back to list"),
      type: "button",
      attributes: { id: "delivery-history-back" },
    });
    const shownId = deliveryId(item);
    back.addEventListener("click", () => backToList(shownId));
    heading.append(back, identity, badge(severityLabel(item.severity), deliveryTone(item.severity)), close);

    const messageCard = element("section", { className: "delivery-history-detail-card" });
    const messageHeader = element("div", { className: "delivery-history-card-heading" }, [
      element("strong", { text: t("Message") }),
    ]);
    const copy = element("button", {
      className: "button secondary small",
      text: t("Copy"),
      type: "button",
      attributes: { id: "delivery-history-copy" },
    });
    copy.addEventListener("click", () => copyMessage(message));
    messageHeader.append(copy);
    messageCard.append(messageHeader, element("pre", { className: "delivery-history-message", text: message }));

    const statusCard = element("section", { className: "delivery-history-detail-card" }, [
      element("strong", { text: t("Status & outcome") }),
      element("div", { className: "delivery-history-status-row" }, [
        badge(capitalize(item.outcome || "unknown"), deliveryTone(item.outcome)),
        badge(severityLabel(item.event_status || item.severity), deliveryTone(item.event_status || item.severity)),
        badge(t("Attempt {0}", formatNumber(item.attempt_number || 1))),
        item.retryable ? badge(t("Retryable"), "warning") : null,
      ]),
    ]);

    const transport = element("section", { className: "delivery-history-detail-card delivery-history-transport" }, [
      element("strong", { text: t("Transport information") }),
      detailItem(t("Input"), String(item.input_type || sourceInputType(item.source) || "—").toUpperCase()),
      detailItem(t("Destination"), destination?.name || shortId(item.destination_id)),
      detailItem(t("Destination type"), destination ? outputTypeName(destination.output_type) : t("Configured destination")),
      detailItem(t("Response"), item.response_status ? t("HTTP {0}", item.response_status) : "—"),
      detailItem(t("Error"), deliveryErrorText(item, t("None"))),
    ]);

    const timeline = element("section", { className: "delivery-history-detail-card delivery-history-detail-timeline" }, [
      element("strong", { text: t("Timeline") }),
      element("div", { className: "delivery-history-timeline-step success" }, [
        element("span", { className: "delivery-history-timeline-dot" }),
        element("div", {}, [element("strong", { text: t("Delivery attempt created") }), element("small", { text: formatTime(item.created_at) })]),
      ]),
      element("div", { className: `delivery-history-timeline-step ${deliveryTone(item.outcome)}` }, [
        element("span", { className: "delivery-history-timeline-dot" }),
        element("div", {}, [element("strong", { text: capitalize(item.outcome || t("Completed")) }), element("small", { text: formatTime(item.completed_at || item.created_at) })]),
      ]),
    ]);

    const lower = element("div", { className: "delivery-history-detail-grid" }, [transport, timeline]);

    const inputType = item.input_type || sourceInputType(item.source) || "";
    const route = item.route_id
      ? (state.routes || []).find((candidate) => String(candidate.id) === String(item.route_id))
      : null;
    const responseStatus = Number(item.response_status || 0);
    const responseTone = responseStatus >= 200 && responseStatus < 300
      ? "success"
      : responseStatus >= 400
        ? "danger"
        : "";
    const tagBadges = [
      deliveryTag(t("Source:"), item.source ? sourceName(item.source) : t("Unknown"), "source"),
      item.severity
        ? deliveryTag(t("Severity:"), severityLabel(item.severity), "severity", deliveryTone(item.severity))
        : null,
      item.event_status
        ? deliveryTag(t("Status:"), severityLabel(item.event_status), "status", deliveryTone(item.event_status))
        : null,
      inputType ? deliveryTag(t("Input:"), inputLabel(inputType), "input") : null,
      item.response_status
        ? deliveryTag(t("HTTP:"), item.response_status, "response", responseTone)
        : null,
      item.route_id
        ? deliveryTag(t("Route:"), item.route_name || route?.name || shortId(item.route_id), "route")
        : null,
    ].filter(Boolean);
    const tagCard = element("section", {
      className: "delivery-history-detail-card delivery-history-tags-card",
    }, [
      element("div", { className: "delivery-history-tags-heading" }, [
        deliveryTagIcon("tag"),
        element("strong", { text: t("Tags") }),
      ]),
      element("div", { className: "delivery-history-tags" }, tagBadges),
    ]);

    panel.append(heading, messageCard, statusCard, lower, tagCard);
  }

  function syncPagination() {
    const view = byId("view-deliveries");
    const target = byId("delivery-history-list-footer");
    if (!view || !target) return;
    const row = view.querySelector('.qa-pagination-row[data-qa-pager="delivery-pagination"]');
    if (row && row.parentElement !== target) target.append(row);
  }

  function renderWorkbench() {
    ensureLayout();
    if (!byId("delivery-history-workbench")) return;

    refreshFilterOptions();
    filters.source = byId("delivery-history-source-filter")?.value || filters.source;
    filters.severity = byId("delivery-history-severity-filter")?.value || filters.severity;
    filters.outcome = byId("delivery-history-outcome-filter")?.value || filters.outcome;
    filters.range = byId("delivery-history-range-filter")?.value || filters.range;
    filters.sort = byId("delivery-history-sort")?.value || filters.sort;

    const items = filteredDeliveries();
    if (!items.some((item) => deliveryId(item) === selectedDeliveryId)) {
      selectedDeliveryId = items.length ? deliveryId(items[0]) : "";
    }

    const total = typeof qaDeliveryPagination !== "undefined"
      ? Number(qaDeliveryPagination.total ?? state.deliveries.length)
      : state.deliveries.length;
    const totalLabel = byId("delivery-history-total");
    if (totalLabel) totalLabel.textContent = countText("{0} event|{0} events", total);
    // No pager under an empty list (UI-EN-51).
    const footer = byId("delivery-history-list-footer");
    if (footer) footer.hidden = !items.length;
    // Nor a "Bottom" jump to it (Gate 2 re-walk RW-EN-03).
    const bottom = document.querySelector('[data-qa-bottom="delivery-pagination"]');
    if (bottom) bottom.hidden = !items.length;
    syncFilterToggle();

    renderRows(items);
    renderDetail(items.find((item) => deliveryId(item) === selectedDeliveryId));
    syncPagination();
  }

  renderDeliveries = function renderDeliveriesWithDeliveryHistoryWorkbench() {
    originalRenderDeliveries();
    renderWorkbench();
  };

  if (originalLoadDeliveryPage) {
    qaLoadDeliveryPage = async function qaLoadDeliveryPageWithDeliveryHistoryWorkbench(page) {
      const result = await originalLoadDeliveryPage(page);
      renderWorkbench();
      return result;
    };
  }

  document.addEventListener("DOMContentLoaded", () => {
    ensureLayout();
    renderWorkbench();
  });
})();
