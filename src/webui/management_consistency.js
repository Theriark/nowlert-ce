"use strict";

/* Cross-page UI consistency corrections layered after the accepted WebUI modules. */
(() => {
  const CHANNEL_DESTINATION_TYPES = new Set(["discord", "slack", "teams"]);
  const DESTINATION_ICON_PATHS = {
    nowlert_mobile: "/ui/source-icons/nowlert.png",
    discord: "/ui/icons/discord.svg",
    slack: "/ui/icons/routing-slack.svg",
    teams: "/ui/icons/routing-teams.svg",
  };
  const DESTINATION_SUBTITLE_NAMES = {
    nowlert_mobile: t("Nowlert Mobile"),
    discord: t("Discord"),
    slack: t("Slack"),
    teams: t("Teams"),
    webhook: t("Webhook"),
  };
  const TRANSIENT_DESTINATION_TEST_ERRORS = new Set(["destination_unavailable"]);
  const privateDestinationMetadata = new Map();
  let privateMetadataLoaded = false;
  let privateMetadataLoading = false;
  let scheduled = false;
  let userActionHome = null;

  function span(className = "", text = "") {
    const node = document.createElement("span");
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function shareIcon() {
    const wrapper = span("destination-share-icon");
    wrapper.setAttribute("aria-hidden", "true");
    wrapper.innerHTML = `
      <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        <circle cx="18" cy="5" r="2"></circle>
        <circle cx="6" cy="12" r="2"></circle>
        <circle cx="18" cy="19" r="2"></circle>
        <path d="m8 11 8-5M8 13l8 5"></path>
      </svg>
    `;
    return wrapper;
  }

  function eyeIcon() {
    const wrapper = span("destination-view-icon");
    wrapper.setAttribute("aria-hidden", "true");
    wrapper.innerHTML = `
      <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        <path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z"></path>
        <circle cx="12" cy="12" r="2.5"></circle>
      </svg>
    `;
    return wrapper;
  }

  function databaseIcon(className = "integration-behavior-database-icon") {
    const wrapper = span(className);
    wrapper.setAttribute("aria-hidden", "true");
    wrapper.innerHTML = `
      <svg class="database-stack" viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        <path d="M12 3C7.58 3 4 4.34 4 6s3.58 3 8 3 8-1.34 8-3-3.58-3-8-3Zm-8 6v3c0 1.66 3.58 3 8 3s8-1.34 8-3V9c-1.7 1.3-4.65 2-8 2S5.7 10.3 4 9Zm0 6v3c0 1.66 3.58 3 8 3s8-1.34 8-3v-3c-1.7 1.3-4.65 2-8 2s-6.3-.7-8-2Z"></path>
      </svg>
    `;
    return wrapper;
  }

  function webhookIcon() {
    const wrapper = span("output-icon-fallback webhook destination-webhook-icon");
    wrapper.setAttribute("aria-hidden", "true");
    wrapper.innerHTML = `
      <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        <circle cx="6" cy="6" r="2"></circle>
        <circle cx="18" cy="6" r="2"></circle>
        <circle cx="12" cy="18" r="2"></circle>
        <path d="M8 6h8M7.5 7.7l3.4 7.1M16.5 7.7l-3.4 7.1"></path>
      </svg>
    `;
    return wrapper;
  }

  function destinationProviderIcon(type) {
    const path = DESTINATION_ICON_PATHS[type];
    if (path) {
      return element("img", {
        className: "output-icon-image destination-provider-image",
        attributes: { src: path, alt: "" },
      });
    }
    if (type === "webhook") return webhookIcon();
    return null;
  }

  function syncDestinationStatusButton(button) {
    if (!button) return;
    const current = String(button.textContent || "").trim().toLowerCase();
    const enabled = current === "enabled" || current === "active";
    const stateName = enabled ? "active" : "disabled";
    if (
      button.dataset.consistencyState === stateName
      && button.querySelector(".destination-status-dot")
    ) return;

    button.dataset.consistencyState = stateName;
    button.className = `button small destination-status-control is-${stateName}`;
    button.setAttribute(
      "aria-label",
      enabled ? t("Active destination. Click to disable.") : t("Disabled destination. Click to enable."),
    );
    button.replaceChildren(
      span("destination-status-dot"),
      span("destination-status-label", enabled ? t("Active") : t("Disabled")),
    );
  }

  function syncDestinationSharingButton(button) {
    if (!button) return;
    const current = String(button.textContent || "").trim().toLowerCase();
    const shared = current === "shared";
    const stateName = shared ? "shared" : "private";
    const card = button.closest(".resource-card");
    const item = destinationItemForCard(card);
    const owned = item ? ownResource(item) : !button.disabled;
    button.disabled = !owned;
    if (
      button.dataset.consistencySharing === stateName
      && button.querySelector(".destination-share-icon")
      && button.dataset.consistencyOwned === String(owned)
    ) return;

    button.dataset.consistencySharing = stateName;
    button.dataset.consistencyOwned = String(owned);
    button.className = `button small destination-sharing-control is-${stateName}`;
    button.setAttribute(
      "aria-label",
      owned
        ? (shared ? t("Shared destination. Click to make private.") : t("Private destination. Click to share."))
        : (shared ? t("Shared destination. View only.") : t("Private destination. View only.")),
    );
    button.replaceChildren(
      shareIcon(),
      span("destination-sharing-label", shared ? t("Shared") : t("Private")),
    );
  }

  function readOnlyStatus(label, className, icon = null) {
    const item = span(`badge ${className}`);
    if (icon) item.append(icon);
    item.append(span("destination-readonly-label", label));
    return item;
  }

  function syncMetadataPrivateSharing(card) {
    if (!card?.classList.contains("acceptance-private-destination")) return;
    const meta = card.querySelector(".resource-meta");
    if (!meta) return;

    const item = destinationItemForCard(card);
    const enabled = item?.enabled === true;
    const statusLabel = enabled ? t("Active") : t("Disabled");
    const statusState = enabled ? "active" : "disabled";

    const privateClass = "badge destination-sharing-control is-private destination-control-readonly";
    const privateLabel = t("Private destination. View only.");
    let privateBadge = [...meta.children].find((candidate) => (
      uiTextIs(candidate.textContent, "Private", { ignoreCase: true })
    ));
    if (!privateBadge) {
      privateBadge = readOnlyStatus(
        t("Private"),
        "destination-sharing-control is-private destination-control-readonly",
        shareIcon(),
      );
      privateBadge.setAttribute("aria-label", privateLabel);
      meta.prepend(privateBadge);
    } else {
      const privateReady = (
        privateBadge.className === privateClass
        && uiTextIs(privateBadge.getAttribute("aria-label"), privateLabel)
        && privateBadge.querySelector(".destination-share-icon")
        && uiTextIs(privateBadge.querySelector(".destination-sharing-label")?.textContent, t("Private"))
        && privateBadge.children.length === 2
      );
      if (!privateReady) {
        privateBadge.className = privateClass;
        privateBadge.setAttribute("aria-label", privateLabel);
        privateBadge.replaceChildren(
          shareIcon(),
          span("destination-sharing-label", t("Private")),
        );
      }
    }

    const statusClass = `badge destination-status-control destination-private-status is-${statusState} destination-control-readonly`;
    const statusAria = enabled ? t("Active destination. View only.") : t("Disabled destination. View only.");
    let status = meta.querySelector(".destination-private-status")
      || meta.querySelector(".destination-private-active");
    if (!status) {
      status = readOnlyStatus(
        statusLabel,
        `destination-status-control destination-private-status is-${statusState} destination-control-readonly`,
      );
      status.setAttribute("aria-label", statusAria);
      status.prepend(span("destination-status-dot"));
      meta.prepend(status);
    } else {
      const statusReady = (
        status.className === statusClass
        && uiTextIs(status.getAttribute("aria-label"), statusAria)
        && status.querySelector(".destination-status-dot")
        && uiTextIs(status.querySelector(".destination-readonly-label")?.textContent, statusLabel)
        && status.children.length === 2
      );
      if (!statusReady) {
        status.className = statusClass;
        status.setAttribute("aria-label", statusAria);
        status.replaceChildren(
          span("destination-status-dot"),
          span("destination-readonly-label", statusLabel),
        );
      }
    }

    const owner = meta.querySelector(".destination-owner-badge")
      || [...meta.children].find((candidate) => (
        ownerBadgeText(candidate.textContent)
      ));
    if (owner) owner.classList.add("destination-owner-badge");

    const viewOnly = [...meta.children].find((candidate) => {
      return uiTextIs(candidate.textContent, "metadata only", { ignoreCase: true })
        || uiTextIs(candidate.textContent, "view only", { ignoreCase: true });
    });
    if (viewOnly && !viewOnly.classList.contains("destination-view-only-badge")) {
      viewOnly.className = "badge destination-view-only-badge";
      viewOnly.replaceChildren(eyeIcon(), span("destination-readonly-label", t("View only")));
    }
  }

  function destinationCardId(card) {
    const action = card.querySelector("[data-id]");
    return String(action?.dataset.id || card.dataset.privateDestinationId || "");
  }

  function destinationItemForCard(card) {
    const id = destinationCardId(card);
    if (!id) return null;
    if (typeof state !== "undefined" && Array.isArray(state.destinations)) {
      const owned = state.destinations.find((item) => String(item.id || "") === id);
      if (owned) return owned;
    }
    if (typeof state !== "undefined" && Array.isArray(state.privateDestinations)) {
      const privateItem = state.privateDestinations.find((item) => String(item.id || "") === id);
      if (privateItem) return privateItem;
    }
    return privateDestinationMetadata.get(id) || null;
  }

  function destinationOwnerName(item) {
    const ownerId = String(item?.owner_user_id || "");
    const knownOwner = Array.isArray(state?.users)
      ? state.users.find((user) => String(user?.id || "") === ownerId)
      : null;
    const ownUsername = ownerId && ownerId === String(state?.user?.id || "")
      ? state.user?.username
      : "";
    return String(item?.owner_username || knownOwner?.username || ownUsername || "").trim();
  }

  // An older owner badge ("Owner: NAME").
  function ownerBadgeText(text) {
    return String(text || "").trim().toLowerCase().startsWith("owner:");
  }

  function syncDestinationOwnerBadge(card) {
    const meta = card?.querySelector(".resource-meta");
    if (!meta) return;
    const existing = meta.querySelector(".destination-owner-badge")
      || [...meta.children].find((item) => (
        ownerBadgeText(item.textContent)
      ));
    const item = destinationItemForCard(card);
    if (!item && !existing) return;

    const fallback = String(existing?.textContent || "")
      .replace(/^owner:\s*/i, "")
      .trim();
    const label = item ? (destinationOwnerName(item) || fallback) : fallback;
    if (!label) return;
    const owner = existing || readOnlyStatus(label, "destination-owner-badge");
    const sharing = meta.querySelector('[data-action="toggle-destination-shared"]')
      || meta.querySelector(".destination-sharing-control");
    const ownerLabel = owner.querySelector(".destination-readonly-label");
    const contentReady = (
      owner.className === "badge destination-owner-badge"
      && uiTextIs(ownerLabel?.textContent, label)
    );
    const positionReady = !sharing || sharing.nextElementSibling === owner;
    if (contentReady && positionReady) return;

    owner.className = "badge destination-owner-badge";
    if (!ownerLabel || !uiTextIs(ownerLabel.textContent, label) || owner.children.length !== 1) {
      owner.replaceChildren(span("destination-readonly-label", label));
    }

    if (sharing && sharing.nextElementSibling !== owner) {
      sharing.after(owner);
    } else if (!sharing && !owner.parentElement) {
      meta.append(owner);
    }
  }

  function destinationTypeForCard(card) {
    const item = destinationItemForCard(card);
    return String(item?.output_type || card.dataset.privateDestinationOutputType || "");
  }

  function syncDestinationProviderIcon(card) {
    const holder = card.querySelector(".resource-icon");
    const type = destinationTypeForCard(card);
    if (!holder || !type || holder.dataset.referenceProviderIcon === type) return;
    const icon = destinationProviderIcon(type);
    if (!icon) return;
    holder.replaceChildren(icon);
    holder.dataset.referenceProviderIcon = type;
  }

  function destinationChannel(item) {
    const settings = item?.settings || {};
    return String(
      settings.channel_name
      || settings.channel
      || item?.channel_name
      || item?.channel
      || "",
    ).trim();
  }

  function syncDestinationSubtitle(card) {
    const item = destinationItemForCard(card);
    const type = destinationTypeForCard(card);
    if (!type) return;
    const heading = card.querySelector(".resource-heading");
    const subtitle = heading?.querySelector("small");
    if (!subtitle) return;

    const provider = DESTINATION_SUBTITLE_NAMES[type]
      || (typeof OUTPUT_NAMES === "object" && OUTPUT_NAMES[type])
      || String(type || t("Destination"));
    const rawChannel = destinationChannel(item).replace(/^#+/, "");
    let channel = rawChannel;
    if (rawChannel && CHANNEL_DESTINATION_TYPES.has(type)) channel = `#${rawChannel}`;
    const desired = channel ? `${provider} - ${channel}` : provider;
    if (!uiTextIs(subtitle.textContent, desired)) subtitle.textContent = desired;
  }

  function syncDestinationTransientFailure(card) {
    const item = destinationItemForCard(card);
    if (!item) return;
    const stateResult = typeof state !== "undefined"
      ? state.destinationTestResults?.[item.id]
      : null;
    const errorCode = String(
      stateResult?.error_code
      || item.last_test_error_code
      || "",
    );
    if (!TRANSIENT_DESTINATION_TEST_ERRORS.has(errorCode)) return;

    card.querySelector(".destination-test-detail")?.remove();
    const meta = card.querySelector(".resource-meta");
    if (!meta) return;
    for (const child of [...meta.children]) {
      if (uiTextIs(child.textContent, "Last test failed", { ignoreCase: true })) {
        child.remove();
      }
    }
  }

  function syncDestinationTestBadge(card) {
    const meta = card.querySelector(".resource-meta");
    if (!meta) return;
    for (const child of [...meta.children]) {
      if (uiTextIs(child.textContent, "Last test passed", { ignoreCase: true }) || uiTextIs(child.textContent, "Last test failed", { ignoreCase: true })) {
        child.classList.add("destination-test-state");
      }
    }
  }

  function syncDestinationViewOnlyBadge(card) {
    const viewOnly = card?.querySelector(".destination-view-only-badge");
    if (!viewOnly) return;
    const label = viewOnly.querySelector(".destination-readonly-label");
    if (viewOnly.querySelector(".destination-view-icon") && uiTextIs(label?.textContent, "View only")) {
      return;
    }
    viewOnly.className = "badge destination-view-only-badge";
    viewOnly.replaceChildren(
      eyeIcon(),
      span("destination-readonly-label", t("View only")),
    );
  }

  function syncDestinationActionOrder(card) {
    if (card.classList.contains("acceptance-private-destination")) return;
    const actions = card.querySelector(".resource-actions");
    if (!actions || actions.dataset.consistencyOrder === "edit-test-preview-delete") return;
    for (const action of [
      "edit-destination",
      "test-destination-card",
      "preview-destination",
      "delete-destination",
    ]) {
      const button = actions.querySelector(`[data-action="${action}"]`);
      if (button) actions.append(button);
    }
    actions.dataset.consistencyOrder = "edit-test-preview-delete";
  }

  function loadPrivateDestinationMetadata() {
    if (
      privateMetadataLoaded
      || privateMetadataLoading
      || typeof request !== "function"
      || typeof state === "undefined"
      || state.currentView !== "destinations"
      || !document.querySelector("#destination-list .acceptance-private-destination")
    ) return;

    if (Array.isArray(state.privateDestinations)) {
      privateDestinationMetadata.clear();
      for (const item of state.privateDestinations) {
        if (item?.id) privateDestinationMetadata.set(String(item.id), item);
      }
      privateMetadataLoaded = true;
      return;
    }

    privateMetadataLoading = true;
    Promise.resolve(request("/destinations"))
      .then((payload) => {
        const resources = Array.isArray(payload?.private_resources) ? payload.private_resources : [];
        privateDestinationMetadata.clear();
        for (const item of resources) {
          if (item?.id) privateDestinationMetadata.set(String(item.id), item);
        }
        privateMetadataLoaded = true;
        scheduleSync();
      })
      .catch(() => {
        privateMetadataLoaded = true;
      })
      .finally(() => {
        privateMetadataLoading = false;
      });
  }

  function syncDestinations() {
    const add = document.getElementById("add-destination-button");
    if (add && !uiTextIs(add.textContent, "+ New destination")) {
      add.textContent = t("+ New destination");
    }

    for (const card of document.querySelectorAll("#view-destinations #destination-list > .resource-card")) {
      card.classList.add("destination-reference-card");
      syncDestinationStatusButton(card.querySelector('[data-action="toggle-destination"]'));
      syncDestinationSharingButton(card.querySelector('[data-action="toggle-destination-shared"]'));
      syncMetadataPrivateSharing(card);
      syncDestinationOwnerBadge(card);
      syncDestinationViewOnlyBadge(card);
      syncDestinationProviderIcon(card);
      syncDestinationSubtitle(card);
      syncDestinationTransientFailure(card);
      syncDestinationTestBadge(card);
      syncDestinationActionOrder(card);
    }
    loadPrivateDestinationMetadata();
  }

  function channelValue(value) {
    return String(value || "").replace(/^#+/, "");
  }

  function syncDestinationChannelField() {
    const type = document.getElementById("destination-type")?.value || "";
    const settings = document.getElementById("destination-settings");
    const input = settings?.querySelector('[data-field="channel_name"]');
    if (!settings || !input) return;

    const existingWrapper = input.closest(".destination-channel-input");
    if (!CHANNEL_DESTINATION_TYPES.has(type)) {
      if (existingWrapper) existingWrapper.replaceWith(input);
      input.closest("label")?.classList.remove("destination-channel-field");
      return;
    }

    const label = input.closest("label");
    if (!label) return;
    label.classList.add("destination-channel-field");

    if (!existingWrapper) {
      const wrapper = document.createElement("div");
      wrapper.className = "destination-channel-input";
      const prefix = span("destination-channel-prefix", "#");
      input.before(wrapper);
      wrapper.append(prefix, input);
    }

    const normalized = channelValue(input.value);
    if (input.value !== normalized) input.value = normalized;
    if (input.dataset.channelPrefixBound !== "1") {
      input.dataset.channelPrefixBound = "1";
      input.addEventListener("input", () => {
        const value = channelValue(input.value);
        if (value !== input.value) input.value = value;
      });
    }
  }

  function installChannelCollection() {
    if (typeof collectFields !== "function" || collectFields.referenceChannelPrefix) return;
    const previousCollectFields = collectFields;
    const replacement = function collectFieldsWithChannelPrefix(container) {
      const result = previousCollectFields(container);
      if (container?.id !== "destination-settings") return result;
      const type = document.getElementById("destination-type")?.value || "";
      if (!CHANNEL_DESTINATION_TYPES.has(type) || !("channel_name" in result)) return result;
      const channel = channelValue(result.channel_name);
      result.channel_name = channel ? `#${channel}` : "";
      return result;
    };
    replacement.referenceChannelPrefix = true;
    collectFields = replacement;
  }

  function installDestinationFieldHook() {
    if (typeof renderDestinationFields !== "function" || renderDestinationFields.referenceChannelPrefix) return;
    const previousRenderDestinationFields = renderDestinationFields;
    const replacement = function renderDestinationFieldsWithChannelPrefix(...args) {
      const result = previousRenderDestinationFields(...args);
      syncDestinationChannelField();
      return result;
    };
    replacement.referenceChannelPrefix = true;
    renderDestinationFields = replacement;
  }

  function rememberUserActionHome(button) {
    if (!button || userActionHome) return;
    userActionHome = {
      parent: button.parentElement,
      next: button.nextSibling,
    };
  }

  function restoreUserAction(button) {
    if (!button || !userActionHome?.parent) return;
    const reference = userActionHome.next?.parentElement === userActionHome.parent
      ? userActionHome.next
      : null;
    userActionHome.parent.insertBefore(button, reference);
  }

  function syncUsers() {
    const section = document.getElementById("view-users");
    if (!section) return;
    section.querySelectorAll("#view-users .private-resource-count")
      .forEach((node) => node.remove());

    const toolbar = section.querySelector(":scope > .section-toolbar");
    const topbarActions = document.querySelector(".topbar-actions");
    const button = section?.querySelector('[data-action="new-user"]')
      || topbarActions?.querySelector('[data-action="new-user"]');
    if (!toolbar || !button) return;

    rememberUserActionHome(button);
    if (!uiTextIs(button.textContent, "+ New user")) button.textContent = t("+ New user");

    const active = typeof state !== "undefined" && String(state.currentView || "") === "users";
    if (toolbar.hidden !== active) toolbar.hidden = active;
    if (active) {
      if (toolbar.getAttribute("aria-hidden") !== "true") toolbar.setAttribute("aria-hidden", "true");
    } else if (toolbar.hasAttribute("aria-hidden")) {
      toolbar.removeAttribute("aria-hidden");
    }

    if (active && topbarActions && button.parentElement !== topbarActions) {
      topbarActions.append(button);
    } else if (!active && button.parentElement === topbarActions) {
      restoreUserAction(button);
    }
  }

  function syncLiveCopy() {
    const dashboard = document.getElementById("ops-feed-age");
    if (dashboard) {
      const detail = String(dashboard.textContent || "");
      const prefix = t("Data updated {0}", "");
      if (prefix && detail.startsWith(prefix)) {
        dashboard.textContent = t("Updated {0}", detail.slice(prefix.length));
      }
    }

    const flow = document.getElementById("rf-live-age");
    if (flow) {
      const detail = String(flow.textContent || "");
      const prefix = t("Snapshot {0}", "");
      if (prefix && detail.startsWith(prefix)) {
        flow.textContent = t("Updated {0}", detail.slice(prefix.length));
      }
    }
  }

  function syncDeliveryHistory() {
    document.querySelectorAll("#view-deliveries .delivery-history-detail-close")
      .forEach((node) => node.remove());
  }

  function syncAuditLog() {
    document.querySelectorAll("#view-audit .audit-log-detail-close")
      .forEach((node) => node.remove());
  }

  function syncAssignedRoutesHelp() {
    const expected = t("Select which routes send alerts to this destination.");
    document.querySelectorAll(".route-assignment-drawer-heading small").forEach((node) => {
      if (uiTextIs(node.textContent, expected)) node.remove();
    });
  }

  function installAssignedRoutesHelpRemoval() {
    if (
      typeof routeAssignmentEnsureDestinationPicker !== "function"
      || routeAssignmentEnsureDestinationPicker.referenceHelpRemoval
    ) return;
    const previousEnsureDestinationPicker = routeAssignmentEnsureDestinationPicker;
    const replacement = function routeAssignmentEnsureDestinationPickerWithoutHelp(...args) {
      const result = previousEnsureDestinationPicker(...args);
      syncAssignedRoutesHelp();
      return result;
    };
    replacement.referenceHelpRemoval = true;
    routeAssignmentEnsureDestinationPicker = replacement;
  }

  function syncIntegrationBehaviorHeading() {
    const panel = document.getElementById("filtering-deterministic-processing");
    const heading = panel?.querySelector(":scope > .panel-heading");
    if (!heading) return;

    const count = panel.querySelectorAll(".settings-resource-card").length;
    const signature = String(count);
    const expectedCount = (count === 1 ? t("1 integration") : t("{0} integrations", count));
    const currentTitle = heading.querySelector(".integration-behavior-heading-copy h3")?.textContent || "";
    const currentDescription = heading.querySelector(".integration-behavior-heading-copy p")?.textContent || "";
    const currentCount = heading.querySelector(".integration-behavior-count-label")?.textContent || "";
    if (
      heading.dataset.referenceHeading === signature
      && uiTextIs(currentTitle, "Integration behavior")
      && uiTextIs(currentDescription, "Configure how each integration handles and maps incoming data.")
      && uiTextIs(currentCount, expectedCount)
    ) return;

    const main = document.createElement("div");
    main.className = "integration-behavior-heading-main";
    main.append(databaseIcon());
    const copy = document.createElement("div");
    copy.className = "integration-behavior-heading-copy";
    copy.append(
      element("h3", { text: t("Integration behavior") }),
      element("p", { text: t("Configure how each integration handles and maps incoming data.") }),
    );
    main.append(copy);

    const countBadge = span("integration-behavior-count");
    countBadge.append(
      databaseIcon("integration-behavior-count-icon"),
      span("integration-behavior-count-label", expectedCount),
    );

    heading.replaceChildren(main, countBadge);
    heading.dataset.referenceHeading = signature;
  }

  function syncConsistency() {
    scheduled = false;
    syncDestinations();
    syncUsers();
    syncLiveCopy();
    syncDeliveryHistory();
    syncAuditLog();
    syncAssignedRoutesHelp();
    syncIntegrationBehaviorHeading();
    syncDestinationChannelField();
  }

  function scheduleSync() {
    if (scheduled) return;
    scheduled = true;
    window.queueMicrotask(syncConsistency);
  }

  // Users actions (create, enable/disable, delete) showed their toast while the
  // table still listed the old accounts: app.js refreshes state.users only
  // through the full workspace reload (about twenty requests), so a slow or
  // rate-limited /users request left the list and the counts stale until the
  // next reload (Development walk finding N2). Apply each Users API result to
  // the local list and re-render at once; the workspace reload then reconciles.
  function applyUserRecord(user) {
    if (!user || !user.id) return;
    const users = Array.isArray(state.users) ? state.users : [];
    const exists = users.some((candidate) => candidate.id === user.id);
    state.users = exists
      ? users.map((candidate) => (candidate.id === user.id ? user : candidate))
      : [...users, user];
    if (state.currentView === "users") renderUsers();
  }

  function removeUserRecord(id) {
    const users = Array.isArray(state.users) ? state.users : [];
    state.users = users.filter((candidate) => candidate.id !== id);
    if (state.currentView === "users") renderUsers();
  }

  function userRecordIdFromPath(path) {
    const match = /^\/users\/([^/]+)$/.exec(String(path || ""));
    return match ? match[1] : "";
  }

  const previousRequest = request;
  request = async function requestWithUserRecordSync(path, options = {}) {
    const response = await previousRequest(path, options);
    const method = String(options?.method || "GET").toUpperCase();
    const userId = userRecordIdFromPath(path);
    if (path === "/users" && method === "POST") applyUserRecord(response?.user);
    else if (userId && method === "PATCH") applyUserRecord(response?.user);
    else if (userId && method === "DELETE") removeUserRecord(userId);
    return response;
  };

  installChannelCollection();
  installDestinationFieldHook();
  installAssignedRoutesHelpRemoval();

  const previousRenderDestinations = renderDestinations;
  renderDestinations = function renderDestinationsWithManagementConsistency() {
    const result = previousRenderDestinations();
    syncDestinations();
    return result;
  };

  const previousRenderUsers = renderUsers;
  renderUsers = function renderUsersWithManagementConsistency() {
    const result = previousRenderUsers();
    syncUsers();
    return result;
  };

  const previousNavigate = navigate;
  navigate = function navigateWithManagementConsistency(view, historyMode = "push") {
    const previousView = state.currentView;
    const result = previousNavigate(view, historyMode);
    if (view === "destinations" && previousView !== "destinations") {
      privateMetadataLoaded = false;
      privateDestinationMetadata.clear();
    }
    syncConsistency();
    scheduleSync();
    return result;
  };

  const previousShowApp = showApp;
  showApp = function showAppWithManagementConsistency(session) {
    const result = previousShowApp(session);
    syncConsistency();
    scheduleSync();
    return result;
  };

  document.addEventListener("change", (event) => {
    if (event.target?.id === "destination-type") window.requestAnimationFrame(syncDestinationChannelField);
  });
  document.addEventListener("nowlert:integration-behavior-updated", scheduleSync);

  const observer = new MutationObserver(scheduleSync);
  const shell = document.getElementById("app-shell");
  if (shell) {
    observer.observe(shell, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  document.addEventListener("DOMContentLoaded", scheduleSync, { once: true });
  scheduleSync();
})();
