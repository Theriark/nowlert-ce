"use strict";

/* Nowlert WebUI final polish: persistent views, header actions, source-aware
 * tests, scheduled update checks, regional backup time, and reliable
 * inactive-source removal.
 */
(() => {
  const VIEW_STORAGE_KEY = "nowlert.active-view";
  const UPDATE_CACHE_KEY = "nowlert.update-status";
  const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
  const GITHUB_RELEASE_URL = "https://api.github.com/repos/Theriark/nowlert-ce/releases/latest";

  function storageRead(storage, key) {
    try {
      return storage.getItem(key) || "";
    } catch (_error) {
      return "";
    }
  }

  function storageWrite(storage, key, value) {
    try {
      storage.setItem(key, value);
    } catch (_error) {
      // Some privacy-restricted browser contexts can disable storage.
    }
  }

  function normaliseVersion(value) {
    return String(value || "").trim().replace(/^v/i, "");
  }

  function versionKey(value) {
    const match = normaliseVersion(value).match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
    return match ? match.slice(1).map(Number) : null;
  }

  function newerVersion(candidate, running) {
    const left = versionKey(candidate);
    const right = versionKey(running);
    if (!left || !right) return false;
    for (let index = 0; index < 3; index += 1) {
      if (left[index] !== right[index]) return left[index] > right[index];
    }
    return false;
  }

  function parseCanonicalTime(value, format) {
    const text = String(value || "").trim();
    if (format === "12") {
      const match = text.match(/^(0?[1-9]|1[0-2]):([0-5][0-9])\s*(AM|PM)$/i);
      if (!match) throw new APIError(400, "Use the time format HH:MM AM or HH:MM PM.");
      let hour = Number(match[1]) % 12;
      if (match[3].toUpperCase() === "PM") hour += 12;
      return `${String(hour).padStart(2, "0")}:${match[2]}`;
    }
    const match = text.match(/^([01]?[0-9]|2[0-3]):([0-5][0-9])$/);
    if (!match) throw new APIError(400, "Use the 24-hour format HH:MM, for example 14:20.");
    return `${String(Number(match[1])).padStart(2, "0")}:${match[2]}`;
  }

  function displayClockTime(value, format) {
    const match = String(value || "02:00").match(/^([01][0-9]|2[0-3]):([0-5][0-9])$/);
    if (!match) return String(value || "02:00");
    const hour = Number(match[1]);
    if (format !== "12") return `${match[1]}:${match[2]}`;
    return `${String(hour % 12 || 12).padStart(2, "0")}:${match[2]} ${hour < 12 ? t("AM") : t("PM")}`;
  }

  function routeForDestination(destinationId) {
    return state.routes
      .filter((route) => route.destination_id === destinationId && route.source && route.source !== "*")
      .sort((left, right) => {
        if (Boolean(left.enabled) !== Boolean(right.enabled)) return left.enabled ? -1 : 1;
        return (Number(left.priority) || 100) - (Number(right.priority) || 100);
      })[0] || null;
  }

  function sourceTestSample(source, destination) {
    const systemName = destination.name || sourceName(source);
    const baseMetadata = {
      host: systemName,
      component: t("Destination test"),
      severity: "information",
      synthetic: true,
    };
    // i18n-extract: skip-start (test event content sent to the destination, not interface text)
    const samples = {
      supermicro: {
        title: t("Supermicro test alert"),
        message: t("Safe WebUI test: Supermicro hardware monitoring is routed to this destination."),
        category: "hardware",
        metadata: {
          provider: t("Supermicro BMC"),
          system: systemName,
          sensor: t("Power Supply 1"),
          registry: "Nowlert.Test.1.0",
          message_id: "Nowlert.1.0.Test",
          recommended_action: t("No action is required. This is a safe destination test."),
        },
      },
      hpe_ilo: {
        title: t("HPE iLO test alert"),
        message: t("Safe WebUI test: HPE iLO hardware monitoring is routed to this destination."),
        category: "hardware",
        metadata: { provider: t("HPE iLO"), system: systemName, sensor: t("System Health") },
      },
      dell_idrac: {
        title: t("Dell iDRAC test alert"),
        message: t("Safe WebUI test: Dell iDRAC hardware monitoring is routed to this destination."),
        category: "hardware",
        metadata: { provider: t("Dell iDRAC"), system: systemName, sensor: t("System Board") },
      },
      home_assistant: {
        title: t("Home Assistant test alert"),
        message: t("Safe WebUI test: Home Assistant events are routed to this destination."),
        category: "automation",
        metadata: { device: systemName, entity_id: "sensor.nowlert_test" },
      },
      grafana: {
        title: t("Grafana test alert"),
        message: t("Safe WebUI test: Grafana alerts are routed to this destination."),
        category: "monitoring",
        metadata: { rule: t("Nowlert destination test"), dashboard: t("WebUI validation") },
      },
      portainer: {
        title: t("Portainer test alert"),
        message: t("Safe WebUI test: Portainer events are routed to this destination."),
        category: "containers",
        metadata: { environment: systemName, resource: "nowlert-test" },
      },
      proxmox: {
        title: t("Proxmox test alert"),
        message: t("Safe WebUI test: Proxmox events are routed to this destination."),
        category: "virtualization",
        metadata: { node: systemName, resource: "vm/nowlert-test" },
      },
      unifi_drive: {
        title: t("UniFi Drive test alert"),
        message: t("Safe WebUI test: UniFi Drive events are routed to this destination."),
        category: "storage",
        metadata: { device: systemName, event_type: "destination_test" },
      },
      unifi_network: {
        title: t("UniFi Network test alert"),
        message: t("Safe WebUI test: UniFi Network events are routed to this destination."),
        category: "networking",
        metadata: { device: systemName, event_type: "destination_test" },
      },
      unifi_protect: {
        title: t("UniFi Protect test alert"),
        message: t("Safe WebUI test: UniFi Protect events are routed to this destination."),
        category: "security",
        metadata: { camera: systemName, event_type: "destination_test" },
      },
      zabbix: {
        title: t("Zabbix test alert"),
        message: t("Safe WebUI test: Zabbix monitoring events are routed to this destination."),
        category: "monitoring",
        metadata: { host: systemName, trigger: t("Nowlert destination test") },
      },
    };
    const sample = samples[source] || {
      title: t("{0} test alert", sourceName(source)),
      message: t("Safe WebUI test: {0} events are routed to this destination.", sourceName(source)),
      category: sourceCategory(source).key,
      metadata: {},
    };
    // i18n-extract: skip-end
    return {
      schema: "nowlert.event.v1",
      source,
      title: sample.title,
      message: sample.message,
      severity: "information",
      status: "active",
      category: sample.category,
      provider: sample.metadata.provider || sourceName(source),
      metadata: { ...baseMetadata, ...sample.metadata },
    };
  }

  window.nowlertSourceTestSample = sourceTestSample;

  function cachedUpdateStatus() {
    const raw = storageRead(window.sessionStorage, UPDATE_CACHE_KEY);
    if (!raw) return null;
    try {
      const value = JSON.parse(raw);
      return value && typeof value === "object" ? value : null;
    } catch (_error) {
      return null;
    }
  }

  function saveUpdateStatus(value) {
    storageWrite(window.sessionStorage, UPDATE_CACHE_KEY, JSON.stringify(value));
  }

  // The update status is kept in this tab's sessionStorage only and goes on
  // sign-out and when the session expires; an older version's localStorage
  // copy is removed.
  function clearUpdateStatus() {
    for (const storage of ["sessionStorage", "localStorage"]) {
      try {
        window[storage].removeItem(UPDATE_CACHE_KEY);
      } catch (_error) {
        // Some privacy-restricted browser contexts can disable storage.
      }
    }
  }

  try {
    window.localStorage.removeItem(UPDATE_CACHE_KEY);
  } catch (_error) {
    // Some privacy-restricted browser contexts can disable storage.
  }

  const previousUpdateExpireSession = expireSession;
  expireSession = function updateStatusExpireSession(options = {}) {
    clearUpdateStatus();
    return previousUpdateExpireSession(options);
  };

  const previousUpdateReauthentication = requireReauthentication;
  requireReauthentication = function updateStatusReauthentication(...args) {
    clearUpdateStatus();
    return previousUpdateReauthentication(...args);
  };

  // Settings "Update status" copy: a
  // failed GitHub check or a missing advertised version must never read as
  // "up to date" beside the "Update status unavailable" headline.
  function updateStatusMessage(version) {
    if (version.check_error) {
      return t("The last update check could not be completed, so Nowlert cannot confirm whether a newer version exists. Check the GitHub releases page or try again later.");
    }
    if (version.update_available) {
      return t("Version {0} is available. Review the release notes and deploy the versioned image.", version.available);
    }
    if (!version.available) {
      return t("No newer version is advertised for this installation. The automatic check runs every 6 hours.");
    }
    return t("Nowlert is up to date with the advertised version.");
  }

  function updateCheckMetadata() {
    const status = state.versionStatus || {};
    const updatePanel = byId("update-status") && byId("update-status").closest(".update-panel");
    if (!updatePanel) return;
    let metadata = byId("update-check-metadata");
    if (!metadata) {
      metadata = document.createElement("p");
      metadata.id = "update-check-metadata";
      metadata.className = "update-check-metadata";
      updatePanel.append(metadata);
    }
    if (status.check_error) {
      metadata.textContent = t("Last update check failed: {0}", status.check_error);
      metadata.classList.add("error");
    } else if (status.checked_at) {
      metadata.textContent = t("Last checked {0} · automatic check every 6 hours", formatTime(status.checked_at));
      metadata.classList.remove("error");
    } else {
      metadata.textContent = t("Update status has not been checked against GitHub yet.");
      metadata.classList.remove("error");
    }
  }

  async function checkForUpdates({ manual = false } = {}) {
    const button = byId("platform-check-updates");
    if (button) button.disabled = true;
    try {
      const response = await fetch(GITHUB_RELEASE_URL, {
        method: "GET",
        headers: { Accept: "application/vnd.github+json" },
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
      const payload = await response.json();
      const available = normaliseVersion(payload.tag_name || payload.name);
      if (!versionKey(available)) throw new Error("GitHub returned an invalid release version");
      const running = normaliseVersion((state.versionStatus || {}).running);
      state.versionStatus = {
        ...(state.versionStatus || {}),
        running,
        available,
        update_available: newerVersion(available, running),
        checked_at: Date.now(),
        check_source: "github",
        check_error: "",
        release_url: payload.html_url || "",
      };
      saveUpdateStatus(state.versionStatus);
      renderUpdates();
      if (manual) {
        toast(
          state.versionStatus.update_available
            ? t("Nowlert {0} is available.", available)
            : t("Nowlert {0} is up to date.", running || ""),
          state.versionStatus.update_available ? "warning" : "success",
        );
      }
      return state.versionStatus;
    } catch (error) {
      state.versionStatus = {
        ...(state.versionStatus || {}),
        checked_at: Date.now(),
        check_error: uiErrorMessage(error, t("Update check failed")),
      };
      // Remember a failed check too, so a browser that cannot reach GitHub
      // waits for the next 6-hour check instead of retrying on every load.
      saveUpdateStatus(state.versionStatus);
      renderUpdates();
      if (manual) toast(state.versionStatus.check_error, "error");
      return state.versionStatus;
    } finally {
      if (button) button.disabled = false;
    }
  }

  function installHeaderMenu() {
    const actions = document.querySelector(".topbar-actions");
    if (!actions || byId("platform-menu")) return;
    const wrapper = document.createElement("div");
    wrapper.id = "platform-menu";
    wrapper.className = "platform-menu";
    wrapper.hidden = true;
    const menuButton = element("button", {
      className: "icon-button platform-menu-button",
      text: "⋮",
      type: "button",
      attributes: {
        "aria-label": t("Open system menu"),
        "aria-haspopup": "menu",
        "aria-expanded": "false",
      },
    });
    menuButton.id = "platform-menu-button";
    const menu = element("div", {
      className: "platform-menu-popover",
      hidden: true,
      attributes: { role: "menu" },
    });
    menu.id = "platform-menu-popover";
    const updateButton = element("button", {
      type: "button",
      attributes: { role: "menuitem" },
    }, [
      element("span", { text: "↻", attributes: { "aria-hidden": "true" } }),
      element("span", { text: t("Check for updates") }),
    ]);
    updateButton.id = "platform-check-updates";
    // Restart Nowlert is not created here any more. The only restart
    // control is the admin-only item in the profile menu (index.html), see
    // installProfileRestart below.
    menu.append(updateButton);
    wrapper.append(menuButton, menu);
    actions.append(wrapper);

    const closeMenu = () => {
      menu.hidden = true;
      menuButton.setAttribute("aria-expanded", "false");
    };
    menuButton.addEventListener("click", (event) => {
      event.stopPropagation();
      const open = menu.hidden;
      menu.hidden = !open;
      menuButton.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector("button").focus();
    });
    byId("platform-check-updates").addEventListener("click", async (event) => {
      event.stopPropagation();
      closeMenu();
      await checkForUpdates({ manual: true });
    });
    document.addEventListener("click", (event) => {
      // A click can target the document itself.
      if (!(event.target instanceof Element)) return;
      if (!event.target.closest("#platform-menu")) closeMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !menu.hidden) {
        closeMenu();
        menuButton.focus();
      }
    });
  }

  // Restart Nowlert is one admin-only item in the profile (user icon)
  // menu. The item is static markup in index.html (#platform-restart); the
  // app.js click dispatcher opens the existing restart confirmation dialog
  // through its data-action, so this binding only closes the profile menu on
  // selection, like navigating to Profile does.
  function installProfileRestart() {
    const restart = byId("platform-restart");
    if (!restart || restart.dataset.profileRestartBound === "1") return;
    restart.dataset.profileRestartBound = "1";
    restart.addEventListener("click", () => {
      if (typeof closeProfileMenu === "function") closeProfileMenu();
    });
  }

  function syncHeaderMenu() {
    installHeaderMenu();
    installProfileRestart();
    const menu = byId("platform-menu");
    if (menu) menu.hidden = !state.user;
    const restart = byId("platform-restart");
    if (restart) restart.hidden = !isAdmin();
  }

  function desiredView() {
    const requested = window.location.hash.slice(1);
    if (VIEW_TITLES[requested]) return requested;
    const stored = storageRead(window.sessionStorage, VIEW_STORAGE_KEY);
    return VIEW_TITLES[stored] ? stored : "";
  }

  function persistDesiredView(view) {
    if (!view || !VIEW_TITLES[view]) return;
    storageWrite(window.sessionStorage, VIEW_STORAGE_KEY, view);
    if (window.location.hash !== `#${view}`) {
      window.history.replaceState(null, "", `#${view}`);
    }
  }

  function restorePersistedView() {
    // This file loads before later views (Routing Flow, Filtering) register
    // in VIEW_TITLES. A hash that names such a page must survive until
    // showApp, where ensureRequestedView resolves it against every installed
    // view; replacing it here with the last page of the session opened the
    // previous page for a deep link such as /#routing-flow after a full load.
    if (window.location.hash.slice(1)) return;
    const view = desiredView();
    if (view) persistDesiredView(view);
  }

  let originalNavigate = navigate;

  function ensureRequestedView() {
    const view = desiredView();
    if (!view || !VIEW_TITLES[view]) return;
    // Use the current navigation chain, not the early captured base function.
    // Later-installed views (Routing Flow, Filtering, unified headers) must
    // receive the initial F5 navigation before the first paint.
    if (state.currentView !== view && typeof navigate === "function") {
      navigate(view, "replace");
    }
    persistDesiredView(view);
  }

  restorePersistedView();
  installHeaderMenu();
  installProfileRestart();

  navigate = function enhancedNavigate(view, historyMode = "push") {
    const result = originalNavigate(view, historyMode);
    persistDesiredView(state.currentView || view);
    return result;
  };

  const originalShowApp = showApp;
  showApp = function enhancedShowApp(session) {
    const result = originalShowApp(session);
    syncHeaderMenu();
    ensureRequestedView();
    return result;
  };

  const originalLoadWorkspace = loadWorkspace;
  loadWorkspace = async function enhancedLoadWorkspace() {
    const result = await originalLoadWorkspace();
    syncHeaderMenu();
    const cached = cachedUpdateStatus();
    const running = normaliseVersion((state.versionStatus || {}).running);
    if (cached && normaliseVersion(cached.running) === running) {
      state.versionStatus = { ...(state.versionStatus || {}), ...cached, running };
      renderUpdates();
    }
    const checkedAt = Number((state.versionStatus || {}).checked_at || 0);
    // Only administrators can act on a new version, so only their browsers
    // ask GitHub automatically; anyone can still use Check for updates.
    if (isAdmin() && (!checkedAt || Date.now() - checkedAt >= UPDATE_INTERVAL_MS)) {
      window.setTimeout(() => checkForUpdates(), 250);
    }
    ensureRequestedView();
    return result;
  };

  const originalRenderUpdates = renderUpdates;
  renderUpdates = function enhancedRenderUpdates() {
    originalRenderUpdates();
    const status = byId("update-status");
    if (status) status.textContent = updateStatusMessage(state.versionStatus || {});
    updateCheckMetadata();
  };

  sourceIsActive = function exactRouteSourceIsActive(source) {
    return state.routes.some((route) => route.enabled && route.source === source);
  };

  window.addEventListener("pageshow", () => {
    window.setTimeout(() => ensureRequestedView(), 0);
  });

  window.setInterval(() => {
    if (state.user && isAdmin() && document.visibilityState !== "hidden") checkForUpdates();
  }, UPDATE_INTERVAL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !state.user || !isAdmin()) return;
    const checkedAt = Number((state.versionStatus || {}).checked_at || 0);
    if (!checkedAt || Date.now() - checkedAt >= UPDATE_INTERVAL_MS) checkForUpdates();
  });
})();
