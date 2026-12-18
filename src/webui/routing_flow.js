"use strict";

/* Destination-aware routing canvas. No routing mutation or demo data. */
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const PAGE = "routing-flow";
  const POLL_MS = 5000;
  const PARTICLE_LAUNCH_INTERVAL_MS = 500;
  const OUTPUT_LOGOS = {
    teams: "/ui/icons/routing-teams.svg",
    slack: "/ui/icons/routing-slack.svg",
    email: "/ui/icons/email.svg",
  };
  const ICONS = {
    flow: "M4 4h5v5H4z M15 15h5v5h-5z M6.5 9v8.5H15 M17.5 15V6.5H9",
    filter: "M3 4h18l-7 8v7l-4 2v-9z",
    pulse: "M2 12h5l3-8 4 16 3-8h5",
    clock: "M12 8v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
    fit: "M8 3H3v5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M8 8h8v8H8z",
  };
  let data = null, signature = "", timer = null, controller = null;
  let generation = 0, range = "1d", zoom = 1, busy = false;
  let owner = null, selected = null, seen = new Set(), allHistory = false;
  let pulseFrame = null, pulses = [], pendingParticleAttempts = [], lastParticleLaunch = null, edgePaths = new Map(), resizeFrame = null;
  let graphModel = null, pendingRefreshOptions = null;
  let warmTimer = null, warmController = null;

  function el(tag, cls = "", text = "") {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== "") n.textContent = String(text);
    return n;
  }
  function svg(tag, attrs = {}) {
    const n = document.createElementNS(NS, tag);
    Object.entries(attrs).forEach(([key, value]) => n.setAttribute(key, String(value)));
    return n;
  }
  function icon(name) {
    const n = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", class: "rf-icon" });
    n.append(svg("path", { d: ICONS[name] || ICONS.flow, fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" }));
    return n;
  }
  function button(text, action, cls = "rf-control") {
    const n = el("button", cls, text);
    n.type = "button";
    n.addEventListener("click", action);
    return n;
  }
  function dot(kind = "") { return el("span", `rf-dot ${kind}`); }
  // The user's own names are shown as they are; only t() text is translated.
  function userData(node) { return node; }
  // A metric in the installation language (formatNumber).
  function metricText(value) { return value === null || value === undefined ? "—" : formatNumber(value); }
  function active() { return Boolean(state.user && state.currentView === PAGE && !document.hidden); }
  function linkKey(route, destination) { return JSON.stringify([route, destination]); }
  function destinationLogo(destination) {
    const path = OUTPUT_LOGOS[destination.output_type];
    if (!path) return outputIcon(destination.output_type);
    const image = el("img", "rf-brand-icon");
    image.src = path;
    image.alt = "";
    return image;
  }

  VIEW_TITLES[PAGE] = t("Routing Flow");
  let nav = document.querySelector('#primary-nav [data-view="routing-flow"]');
  if (!nav) {
    nav = button("", () => {}, "nav-item");
    nav.dataset.view = PAGE;
    nav.append(icon("flow"), el("span", "", t("Routing Flow")));
    document.querySelector('#primary-nav [data-view="dashboard"]').after(nav);
  }
  const section = el("section", "view rf-page");
  section.id = "view-routing-flow";
  section.dataset.page = PAGE;
  section.hidden = true;
  section.innerHTML = tHtml(`
    <div class="section-toolbar rf-toolbar">
      <div><h2>Routing Flow</h2><p>Visualize active routes, filters, and destinations.</p></div>
      <label class="rf-range ops-dashboard-range-control"><span class="sr-only">History window</span><select id="rf-range"><option value="10m">Last 10 minutes</option><option value="1h">Last 1 hour</option><option value="1d" selected>Last 24 hours</option><option value="1m">Last 1 month</option><option value="1y">Last 1 year</option></select></label>
    </div>
    <div id="rf-error" class="rf-error" role="alert" hidden></div>
    <div id="rf-metrics" class="rf-metrics"></div>
    <div class="rf-canvas">
      <div id="rf-empty" class="rf-empty" hidden></div>
      <div id="rf-graph" class="rf-graph"><svg id="rf-edges" class="rf-edges" aria-hidden="true"><g id="rf-edge-layer"></g><g id="rf-particle-layer"></g></svg></div>
      <div class="rf-canvas-footer"><div class="rf-controls"><div class="rf-zoom"><button id="rf-minus" type="button" aria-label="Zoom out">−</button><span id="rf-zoom-value"></span><button id="rf-plus" type="button" aria-label="Zoom in">+</button></div><button id="rf-fit" class="rf-control" type="button">Fit to view</button></div><svg id="rf-minimap" class="rf-minimap" viewBox="0 0 130 46" role="img" aria-label="Routing overview minimap"></svg></div>
    </div>
    <div class="rf-history"><div class="rf-history-heading"><h3>Recent Deliveries</h3><button id="rf-history-toggle" class="rf-control" type="button">View all</button></div><div class="rf-table-scroll"><table><thead><tr><th>Time</th><th>Integration</th><th>Destination</th><th>Status</th><th>Attempt</th></tr></thead><tbody id="rf-history-body"></tbody></table></div><p id="rf-history-empty" class="rf-empty" hidden>No deliveries recorded in this window.</p></div>
  `);
  byId("view-dashboard").after(section);
  const routingRangeSelect = section.querySelector("#rf-range");
  const $ = id => id === "rf-range" ? routingRangeSelect : section.querySelector(`#${id}`);
  const ROUTING_RANGE_KEYS = new Set(["10m", "1h", "1d", "1m", "1y"]);

  function selectedRoutingRange() {
    const value = String($("rf-range")?.value || range || "1d").trim();
    return ROUTING_RANGE_KEYS.has(value) ? value : "1d";
  }

  $("rf-fit").prepend(icon("fit"));
  const dialog = el("dialog", "rf-dialog");
  dialog.setAttribute("aria-labelledby", "rf-details-title");
  const dialogTop = el("div", "rf-dialog-top"), dialogTitle = el("h2");
  dialogTitle.id = "rf-details-title";
  const dialogBody = el("div", "rf-dialog-body");
  const close = button("×", () => dialog.close());
  close.setAttribute("aria-label", t("Close routing details"));
  dialogTop.append(dialogTitle, close);
  dialog.append(dialogTop, dialogBody);
  document.body.append(dialog);
  dialog.addEventListener("close", () => { selected = null; drawEdges(); });

  function setDialogTitle(text, visual = null) {
    dialogTitle.replaceChildren();
    if (visual) {
      visual.classList.add("rf-dialog-title-icon");
      dialogTitle.append(visual);
    }
    dialogTitle.append(el("span", "", text));
  }
  function detailRow(label, value) {
    const row = el("div", "rf-detail-row");
    row.append(el("span", "", label), el("strong", "", value));
    return row;
  }
  function detailIdentityRow(label, visual, value) {
    const row = el("div", "rf-detail-row");
    const identity = el("strong", "rf-detail-identity");
    if (visual) {
      visual.classList.add("rf-detail-icon");
      identity.append(visual);
    }
    identity.append(document.createTextNode(value));
    row.append(el("span", "", label), identity);
    return row;
  }
  function appendMetricRows(target, metrics) {
    [[t("Delivered"), "delivered"], [t("Retry scheduled"), "pending"], [t("Failed"), "failed"]].forEach(([label, key]) => {
      target.append(detailRow(label, metricText((metrics || {})[key])));
    });
  }
  // A filter field's name: the server's label, translated when the catalogue
  // has it, otherwise with a capital first letter.
  function fieldLabelText(label) {
    const text = String(label || "").trim();
    if (!text) return "";
    return translatable(text) ? t(text) : text[0].toUpperCase() + text.slice(1);
  }
  // A filter field's name before translation, as the filter editor shows it:
  // the legacy rule labels, then the field's label from the integration's
  // filter vocabulary (policy.fields), then the server's policy.labels, then
  // the key itself.
  const LEGACY_FIELD_LABELS = {
    hosts: "Host / device",
    events: "Event",
    severities: "Severity",
    statuses: "Status",
    exclude_hosts: "Exclude host / device",
    exclude_events: "Exclude event",
    exclude_severities: "Exclude severity",
    exclude_statuses: "Exclude status",
  };
  function policyFieldName(p, field) {
    const key = String(field);
    if (LEGACY_FIELD_LABELS[key]) return LEGACY_FIELD_LABELS[key];
    const nativeKey = key.startsWith("exclude_") ? key.slice("exclude_".length) : key;
    const lookup = { severities: "severity", statuses: "status" }[nativeKey] || nativeKey;
    const descriptor = (Array.isArray(p?.fields) ? p.fields : []).find(item => item && item.key === lookup);
    return descriptor?.label || p?.labels?.[key] || key.replaceAll("_", " ");
  }
  // A rule value as shown: a value of an enum field (severity, status) is
  // Nowlert's vocabulary and is translated; a typed value stays as typed.
  function policyValueText(p, field, value) {
    const key = String(field);
    const nativeKey = key.startsWith("exclude_") ? key.slice("exclude_".length) : key;
    const lookup = { severities: "severity", statuses: "status" }[nativeKey] || nativeKey;
    const descriptor = (Array.isArray(p?.fields) ? p.fields : []).find(item => item && item.key === lookup);
    return descriptor?.kind === "enum" ? capitalize(value) : String(value);
  }
  // All of a rule's values for one field as shown: an enum field's values
  // with one label show once, and a partly saved label names its values
  // ("Warning (warn)"); typed values stay as typed.
  function policyValueTexts(p, field, values) {
    const key = String(field);
    const nativeKey = key.startsWith("exclude_") ? key.slice("exclude_".length) : key;
    const lookup = { severities: "severity", statuses: "status" }[nativeKey] || nativeKey;
    const descriptor = (Array.isArray(p?.fields) ? p.fields : []).find(item => item && item.key === lookup);
    const list = Array.isArray(values) ? values : [values];
    if (descriptor?.kind === "enum") return enumValueLabels(descriptor.values, list);
    return [...new Set(list.map((value) => policyValueText(p, field, value)))];
  }
  function policyFieldLabel(p, field) {
    return fieldLabelText(policyFieldName(p, field));
  }
  // A policy's rules in words, built from the structured rules (allow/block,
  // field, values), so every word but the values is translated.
  function policySummary(p) {
    if (p.restricted) return t("Filter details private");
    if (p.managed) return t("Managed by administrator");
    const rules = Array.isArray(p.policy_rules) ? p.policy_rules : [];
    const and = ` ${t("AND")} `;
    if (rules.length) {
      return rules.map((rule) => {
        const parts = Object.entries(rule.conditions || {}).map(([field, values]) => (
          t("{0}: {1}", policyFieldLabel(p, field), policyValueTexts(p, field, values).join(", "))
        ));
        if (!parts.length) return "";
        const action = String(rule.action || "allow").toLowerCase() === "block" ? t("Block") : t("Allow");
        return t("{0}: {1}", action, parts.join(and));
      }).filter(Boolean).join(` ${t("OR")} `);
    }
    const clauses = p.legacy_clauses.length ? p.legacy_clauses : [p.rules];
    return clauses.map(c => Object.entries(c).map(([key, values]) => t("{0}: {1}", policyFieldLabel(p, key), values.join(", "))).join(and)).join(` ${t("OR")} `);
  }
  function policyLines(link) {
    const entries = [];
    for (const p of link.policies) {
      if (!p.configured) { if (!link.fallback) entries.push(t("All notifications")); continue; }
      const text = p.enabled ? policySummary(p) : t("Filter disabled · all notifications");
      entries.push(link.fallback ? t("{0}: {1}", t(p.name), text) : text);
    }
    return entries.length ? entries : [t("All notifications")];
  }
  function activePolicies(link) {
    return (link.policies || []).filter(p => !p.restricted && p.configured && p.enabled);
  }
  function activePolicyLines(link) {
    const policies = activePolicies(link);
    return policies.length ? policyLines({ ...link, policies }) : [];
  }
  function policyDetailRows(link) {
    const policies = activePolicies(link);
    return policies.map((policy, index) => {
      const summary = policySummary(policy) || t("All notifications");
      const label = link.fallback ? t(policy.name) : (policies.length > 1 ? t("Rule {0}", formatNumber(index + 1)) : t("Rules"));
      return detailRow(label, summary);
    });
  }
  function rangeLabel(value = range) {
    return {
      "10m": t("Last 10 minutes"),
      "15m": t("Last 15 minutes"),
      "1h": t("Last 1 hour"),
      "1d": t("Last 24 hours"),
      "1m": t("Last 1 month"),
      "1y": t("Last 1 year"),
    }[value] || value;
  }
  function filterMetricText(value) {
    return Number.isFinite(value) ? String(value) : "—";
  }
  function filterReductionText(metrics = {}) {
    const received = metrics.received;
    const filtered = metrics.filtered;
    if (!Number.isFinite(received) || !Number.isFinite(filtered) || received <= 0) return "—";
    return formatPercent((filtered / received) * 100, 0);
  }
  function filterTagTone(value) {
    const normalized = String(value || "").trim().toLowerCase();
    if (normalized.includes("disaster") || normalized.includes("critical") || normalized.includes("emergency")) return "red";
    if (normalized === "high" || normalized.includes("major")) return "high";
    if (normalized.includes("average") || normalized.includes("medium")) return "orange";
    if (normalized.includes("warning") || normalized === "warn") return "yellow";
    if (normalized.includes("not classified") || normalized.includes("unclassified") || normalized === "unknown") return "neutral";
    return "blue";
  }

  function filterCardDescriptor(filter) {
    const policies = Array.isArray(filter?.policies)
      ? filter.policies.filter(policy => {
          const enabled = Object.prototype.hasOwnProperty.call(policy, "filter_enabled")
            ? policy.filter_enabled
            : policy.enabled;
          return !policy.restricted && policy.configured && enabled !== false;
        })
      : [];
    const groups = new Map();

    const addValue = (label, value) => {
      const cleanLabel = String(label || t("Filter")).trim();
      const cleanValue = String(value || "").trim();
      if (!cleanValue) return;
      const key = cleanLabel.toLowerCase();
      if (!groups.has(key)) groups.set(key, { label: cleanLabel, values: [] });
      const group = groups.get(key);
      if (!group.values.includes(cleanValue)) group.values.push(cleanValue);
    };

    for (const policy of policies) {
      const policyRules = Array.isArray(policy.policy_rules) ? policy.policy_rules : [];
      if (policyRules.length) {
        for (const rule of policyRules) {
          for (const [field, rawValues] of Object.entries(rule.conditions || {})) {
            const label = policyFieldName(policy, field);
            policyValueTexts(policy, field, rawValues).forEach(value => addValue(label, value));
          }
        }
        continue;
      }

      const clauses = policy.legacy_clauses?.length ? policy.legacy_clauses : [policy.rules || {}];
      const knownLabels = new Set([
        ...Object.values(policy.labels || {}),
        ...(Array.isArray(policy.fields) ? policy.fields : []).map(item => item?.label),
      ].filter(Boolean).map(label => String(label).trim().toLowerCase()));
      for (const clause of clauses) {
        for (const [key, rawValues] of Object.entries(clause || {})) {
          const values = Array.isArray(rawValues) ? rawValues : [rawValues];
          for (const rawValue of values) {
            for (const rawPart of String(rawValue ?? "").split(" AND ")) {
              const part = rawPart.trim();
              if (!part) continue;
              // "Label: value" only when the label is one of this policy's
              // field labels; a typed value that holds ": " stays a value.
              const [rawLabel, ...rest] = part.split(": ");
              if (rest.length && knownLabels.has(rawLabel.trim().toLowerCase())) {
                addValue(rawLabel, rest.join(": "));
              } else if (!key.startsWith("__")) {
                addValue(policyFieldName(policy, key), part);
              }
            }
          }
        }
      }
    }

    const items = [...groups.values()];
    const title = items.map(group => {
      return `${fieldLabelText(group.label)} (${group.values.length})`;
    }).join(" · ");
    return {
      title,
      groups: items,
    };
  }

  function filterCardValues(filter) {
    const values = [];
    const seen = new Set();
    for (const group of filterCardDescriptor(filter).groups) {
      for (const rawValue of group.values || []) {
        const value = String(rawValue || "").trim();
        const key = value.toLowerCase();
        if (!value || seen.has(key)) continue;
        seen.add(key);
        values.push(value);
      }
    }
    return values;
  }

  function renderFilterCard(node, filter, routes, destination) {
    node.classList.add("rf-filter-card");
    const descriptor = filterCardDescriptor(filter);

    const header = el("div", "rf-filter-card-header");
    const visual = el("span", "rf-filter-card-icon");
    visual.append(icon("filter"));
    const headingCopy = el("span", "rf-filter-card-heading-copy");
    const configuredName = String(filter?.filter_name || filter?.name || "").trim();
    const title = el("strong", "rf-filter-card-title", configuredName || descriptor.title || t("Filter"));
    // The title may be cut with an ellipsis on a narrow card; hovering shows it whole.
    title.title = title.textContent;
    headingCopy.append(title);
    if (configuredName && descriptor.title) {
      headingCopy.append(el("small", "rf-filter-card-summary", descriptor.title));
    }
    header.append(visual, headingCopy);

    const tags = el("div", "rf-filter-card-tags");
    const filterValues = filterCardValues(filter);
    let valueMenuOpen = false;
    let valueFitFrame = null;

    const fitCollapsedFilterValues = () => {
      valueFitFrame = null;
      if (!tags.isConnected) return;
      const width = tags.clientWidth;
      if (!width) return;

      const valueNodes = [...tags.querySelectorAll("[data-filter-value]")];
      const overflowWrap = tags.querySelector(".rf-filter-value-overflow-wrap");
      const toggle = overflowWrap?.querySelector(".rf-filter-value-overflow");
      const popover = overflowWrap?.querySelector(".rf-filter-value-popover");
      if (!overflowWrap || !toggle || !popover) return;

      for (const item of valueNodes) item.hidden = false;
      valueMenuOpen = false;
      overflowWrap.classList.remove("is-open");
      if (typeof popover.hidePopover === "function" && popover.matches(":popover-open")) {
        popover.hidePopover();
      }
      popover.hidden = true;
      toggle.setAttribute("aria-expanded", "false");

      const gap = Number.parseFloat(
        getComputedStyle(tags).columnGap
        || getComputedStyle(tags).gap
        || "0",
      ) || 0;
      const visibleNodes = valueNodes;
      const visibleWidth = visibleNodes.reduce(
        (sum, item, index) => sum + item.getBoundingClientRect().width + (index ? gap : 0),
        0,
      );

      let hiddenValues = valueNodes
        .filter(item => item.hidden)
        .map(item => item.dataset.filterValueText);
      if (!hiddenValues.length && visibleWidth <= width) {
        overflowWrap.hidden = true;
        return;
      }

      overflowWrap.hidden = false;
      toggle.textContent = "+99";
      const overflowWidth = overflowWrap.getBoundingClientRect().width;
      const available = Math.max(0, width - overflowWidth - gap);
      let used = 0;

      for (const item of visibleNodes) {
        const itemWidth = item.getBoundingClientRect().width;
        const next = used + (used ? gap : 0) + itemWidth;
        if (next <= available) {
          item.hidden = false;
          used = next;
        } else {
          item.hidden = true;
        }
      }

      hiddenValues = valueNodes
        .filter(item => item.hidden)
        .map(item => item.dataset.filterValueText)
        .filter(Boolean);

      if (!hiddenValues.length) {
        overflowWrap.hidden = true;
        return;
      }

      toggle.textContent = `+${hiddenValues.length}`;
      toggle.setAttribute("aria-label", countText("Show {0} more filter value|Show {0} more filter values", hiddenValues.length));
      popover.replaceChildren();
      for (const value of hiddenValues) {
        const item = el("span", "rf-filter-value-popover-item");
        const label = el("span", "rf-filter-value-popover-label", String(value));
        item.setAttribute("role", "menuitem");
        item.append(label);
        popover.append(item);
      }
    };

    const scheduleValueFit = () => {
      if (valueFitFrame !== null) cancelAnimationFrame(valueFitFrame);
      valueFitFrame = requestAnimationFrame(fitCollapsedFilterValues);
    };

    for (const value of filterValues) {
      const chip = el("span", "rf-filter-rule-tag rf-filter-rule-tag-muted", String(value));
      chip.dataset.filterValue = "1";
      chip.dataset.filterValueText = value;
      chip.title = value;
      tags.append(chip);
    }

    const valueOverflowWrap = el("span", "rf-filter-value-overflow-wrap");
    valueOverflowWrap.hidden = true;
    const valueToggle = el("button", "rf-filter-value-overflow rf-filter-source-overflow", "+0");
    valueToggle.type = "button";
    valueToggle.setAttribute("aria-expanded", "false");
    valueToggle.setAttribute("aria-haspopup", "menu");
    valueToggle.setAttribute("aria-label", t("Show more filter values"));
    const valuePopover = el("span", "rf-filter-value-popover");
    valuePopover.id = `rf-filter-values-${filter.id}`;
    valuePopover.hidden = true;
    valuePopover.setAttribute("role", "menu");
    valuePopover.setAttribute("popover", "auto");
    valueToggle.setAttribute("aria-controls", valuePopover.id);

    function positionValuePopover() {
      if (valuePopover.hidden) return;
      const toggleRect = valueToggle.getBoundingClientRect();
      const menuRect = valuePopover.getBoundingClientRect();
      const menuWidth = Math.max(150, menuRect.width || 150);
      const menuHeight = Math.max(24, menuRect.height || 24);
      const left = Math.max(
        8,
        Math.min(toggleRect.right - menuWidth, window.innerWidth - menuWidth - 8),
      );
      const above = toggleRect.top - menuHeight - 6;
      const below = Math.min(
        toggleRect.bottom + 6,
        window.innerHeight - menuHeight - 8,
      );
      valuePopover.style.left = `${Math.round(left)}px`;
      valuePopover.style.top = `${Math.round(above >= 8 ? above : Math.max(8, below))}px`;
    }

    function closeValuePopover() {
      if (typeof valuePopover.hidePopover === "function" && valuePopover.matches(":popover-open")) {
        valuePopover.hidePopover();
      }
      valuePopover.hidden = true;
      valueMenuOpen = false;
      valueOverflowWrap.classList.remove("is-open");
      valueToggle.setAttribute("aria-expanded", "false");
    }

    function openValuePopover() {
      valuePopover.hidden = false;
      valuePopover.style.visibility = "hidden";
      if (typeof valuePopover.showPopover === "function") {
        if (!valuePopover.matches(":popover-open")) valuePopover.showPopover();
      }
      positionValuePopover();
      valuePopover.style.visibility = "";
      valueMenuOpen = true;
      valueOverflowWrap.classList.add("is-open");
      valueToggle.setAttribute("aria-expanded", "true");
    }

    valueToggle.addEventListener("click", event => {
      event.stopPropagation();
      if (valueMenuOpen || valuePopover.matches(":popover-open")) closeValuePopover();
      else openValuePopover();
    });
    valuePopover.addEventListener("toggle", event => {
      if (event.newState === "closed") {
        valuePopover.hidden = true;
        valueMenuOpen = false;
        valueOverflowWrap.classList.remove("is-open");
        valueToggle.setAttribute("aria-expanded", "false");
      }
    });
    valuePopover.addEventListener("click", event => event.stopPropagation());
    valueOverflowWrap.append(valueToggle, valuePopover);
    tags.append(valueOverflowWrap);
    scheduleValueFit();

    const stats = el("div", "rf-filter-card-stats");
    stats.setAttribute("aria-label", t("Filter metrics for {0}", rangeLabel()));
    [
      [t("Events in"), filterMetricText(filter.metrics?.received), "yellow"],
      [t("Filtered out"), filterMetricText(filter.metrics?.filtered), "cyan"],
      [t("Reduction"), filterReductionText(filter.metrics), "green"],
    ].forEach(([label, value, tone]) => {
      const metric = el("span", `rf-filter-card-stat rf-filter-card-stat-${tone}`);
      metric.append(el("small", "", label), el("strong", "", value));
      stats.append(metric);
    });

    const footer = el("div", "rf-filter-card-footer");
    const sourceGroup = el("span", "rf-filter-card-source-group");
    sourceGroup.append(el("b", "", t("Sources")));
    const sourceSummary = el("span", "rf-filter-card-sources");
    const configuredSources = [...new Set((filter.sources || []).filter(Boolean))];
    let sourceMenuOpen = false;
    let sourceFitFrame = null;

    const fitCollapsedSources = () => {
      sourceFitFrame = null;
      if (!sourceSummary.isConnected) return;
      const width = sourceSummary.clientWidth;
      if (!width) return;

      const sourceNodes = [...sourceSummary.querySelectorAll("[data-filter-source]")];
      const overflowWrap = sourceSummary.querySelector(".rf-filter-source-overflow-wrap");
      const toggle = overflowWrap?.querySelector(".rf-filter-source-overflow");
      const popover = overflowWrap?.querySelector(".rf-filter-source-popover");
      if (!overflowWrap || !toggle || !popover) return;

      for (const item of sourceNodes) item.hidden = false;
      sourceMenuOpen = false;
      popover.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      overflowWrap.hidden = true;

      const gap = Number.parseFloat(
        getComputedStyle(sourceSummary).columnGap
        || getComputedStyle(sourceSummary).gap
        || "0",
      ) || 0;
      const totalWidth = sourceNodes.reduce(
        (sum, item, index) => sum + item.getBoundingClientRect().width + (index ? gap : 0),
        0,
      );
      if (totalWidth <= width) return;

      overflowWrap.hidden = false;
      toggle.textContent = "+99";
      const overflowWidth = overflowWrap.getBoundingClientRect().width;
      const available = Math.max(0, width - overflowWidth - gap);
      let used = 0;
      const hiddenSources = [];

      for (const item of sourceNodes) {
        const itemWidth = item.getBoundingClientRect().width;
        const next = used + (used ? gap : 0) + itemWidth;
        if (next <= available) {
          used = next;
        } else {
          item.hidden = true;
          hiddenSources.push(item.dataset.filterSourceKey);
        }
      }

      if (!hiddenSources.length) {
        overflowWrap.hidden = true;
        return;
      }

      toggle.textContent = `+${hiddenSources.length}`;
      toggle.setAttribute("aria-label", countText("Show {0} more filter source|Show {0} more filter sources", hiddenSources.length));
      popover.replaceChildren();
      for (const source of hiddenSources) {
        const item = el("span", "rf-filter-source-popover-item");
        item.setAttribute("role", "menuitem");
        item.append(sourceIcon(source), el("span", "", sourceName(source)));
        popover.append(item);
      }
    };

    const scheduleSourceFit = () => {
      if (sourceFitFrame !== null) cancelAnimationFrame(sourceFitFrame);
      sourceFitFrame = requestAnimationFrame(fitCollapsedSources);
    };

    const renderSources = () => {
      sourceSummary.replaceChildren();
      sourceMenuOpen = false;

      for (const source of configuredSources) {
        const sourceNode = sourceIcon(source);
        sourceNode.dataset.filterSource = "1";
        sourceNode.dataset.filterSourceKey = source;
        sourceSummary.append(sourceNode);
      }

      const overflowWrap = el("span", "rf-filter-source-overflow-wrap");
      overflowWrap.hidden = true;
      const toggle = el("button", "rf-filter-source-overflow", "+0");
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-haspopup", "menu");
      toggle.setAttribute("aria-label", t("Show more filter sources"));

      const popover = el("span", "rf-filter-source-popover");
      popover.hidden = true;
      popover.setAttribute("role", "menu");

      toggle.addEventListener("click", event => {
        event.stopPropagation();
        sourceMenuOpen = !sourceMenuOpen;
        popover.hidden = !sourceMenuOpen;
        toggle.setAttribute("aria-expanded", String(sourceMenuOpen));
      });
      popover.addEventListener("click", event => event.stopPropagation());

      overflowWrap.append(toggle, popover);
      sourceSummary.append(overflowWrap);
      sourceSummary.setAttribute(
        "aria-label",
        countText("{0} configured filter source|{0} configured filter sources", configuredSources.length),
      );
      scheduleSourceFit();
    };
    renderSources();
    sourceGroup.append(sourceSummary);

    const destinationGroup = el("span", "rf-filter-card-destination-group");
    destinationGroup.append(el("b", "", t("Destination")));
    const destinationSummary = el("span", "rf-filter-card-destination");
    // The whole name stays readable: it wraps, and the tooltip names it.
    destinationSummary.title = destination.name;
    destinationSummary.append(destinationLogo(destination), el("span", "rf-filter-card-destination-name", destination.name));
    destinationGroup.append(destinationSummary);

    footer.append(sourceGroup, destinationGroup);
    node.append(header, tags, stats, footer);
    scheduleValueFit();
    scheduleSourceFit();
  }
  // A route's name on its node. Fallback routes all have the source "*", so
  // they are told apart by their input ("Fallback (HTTP)"); their dialog
  // names the input in its "Input / protocol" row.
  function routeTitle(route) {
    return route.source === "*" ? routeSourceDescriptor("*", route.input_type).label : sourceName(route.source);
  }
  // The titles on the route nodes. Routes of one integration on different
  // inputs read the same by name alone ("Zabbix" twice), so a title shared
  // by several nodes names the input too ("Zabbix (HTTP)", like Fallback);
  // if that still repeats (one integration and input on several routes),
  // the route's own name follows it ("Zabbix (HTTP): Operations"). An input
  // named like its integration ("Email Alerts" on the Email Alerts input) is
  // not added, and neither is a route name that reads the same as the title;
  // if titles still repeat, the owner tells them apart.
  function routeTitles(routes) {
    const same = (a, b) => String(a || "").trim().toLocaleLowerCase() === String(b || "").trim().toLocaleLowerCase();
    const titles = new Map(routes.map(route => [route.id, routeTitle(route)]));
    const repeated = values => {
      const counts = new Map();
      for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
      return value => counts.get(value) > 1;
    };
    const sharedTitle = repeated(titles.values());
    for (const route of routes) {
      if (route.source !== "*" && sharedTitle(titles.get(route.id))) {
        const descriptor = routeSourceDescriptor(route.source, route.input_type || "");
        titles.set(route.id, route.input_type && !same(descriptor.input, descriptor.integration) ? descriptor.label : descriptor.integration);
      }
    }
    // Each entry is the title shown on the node, the title without the
    // route's name ("plain") and whether the node needs no separate name
    // line ("named": the title holds the name, or the name reads as the title).
    const sharedLabel = repeated(titles.values());
    const entries = new Map(routes.map(route => {
      const label = titles.get(route.id);
      const name = (typeof routeDisplayName === "function" ? routeDisplayName(route) : route.name);
      if (sharedLabel(label) && name && !same(name, label)) {
        return [route.id, { label: t("{0}: {1}", label, name), plain: { label }, named: true }];
      }
      return [route.id, { label, plain: { label }, named: Boolean(name) && same(name, label) }];
    }));
    const stillShared = repeated([...entries.values()].map(entry => entry.label));
    for (const route of routes) {
      const entry = entries.get(route.id);
      if (stillShared(entry.label)) entry.label = ownerTitle(route, entry.label);
    }
    return entries;
  }
  // A title with its owner in brackets: "Email Alerts (you)",
  // "Email Alerts (operations)"; a regular user is not told another
  // account's username ("Email Alerts (another account)").
  function ownerTitle(route, label) {
    const ownerId = String(route.owner_user_id || "");
    const mine = route.owned === true || (route.owned === undefined && ownerId !== "" && ownerId === String(state.user?.id || ""));
    if (mine) return t("{0} (you)", label);
    const username = String(route.owner_username || "").trim();
    if (username) return t("{0} ({1})", label, username);
    return route.owned === false ? t("{0} (another account)", label) : label;
  }
  function activeFlowGraph() {
    if (!data) return { routes: [], destinations: [], filters: [], links: [] };
    const enabledRoutes = data.routes.filter(route => route.enabled);
    const enabledDestinations = data.destinations.filter(destination => destination.enabled);
    const routeIds = new Set(enabledRoutes.map(route => route.id));
    const destinationIds = new Set(enabledDestinations.map(destination => destination.id));
    const links = data.links.filter(link => link.enabled && routeIds.has(link.route_id) && destinationIds.has(link.destination_id));
    const connectedRouteIds = new Set(links.map(link => link.route_id));
    const filterHasActiveIntegration = filter => {
      const activeSources = Array.isArray(filter?.active_sources)
        ? filter.active_sources.filter(Boolean)
        : [];
      const activeCount = Number(filter?.active_count);
      if (activeSources.length > 0) return true;
      if (Number.isFinite(activeCount)) return activeCount > 0;
      return (filter?.policies || []).some(policy => {
        const enabled = Object.prototype.hasOwnProperty.call(policy || {}, "filter_enabled")
          ? policy.filter_enabled
          : policy?.enabled;
        return !policy?.restricted && policy?.configured && enabled !== false;
      });
    };
    const filters = (data.filters || [])
      .filter(filter => destinationIds.has(filter.destination_id) && filterHasActiveIntegration(filter))
      .map(filter => ({
        ...filter,
        route_ids: (filter.route_ids || []).filter(routeId => routeIds.has(routeId)),
      }))
      .filter(filter => filter.route_ids.length > 0);
    const filterIds = new Set(filters.map(filter => filter.id));
    return {
      routes: enabledRoutes.filter(route => connectedRouteIds.has(route.id)),
      destinations: enabledDestinations,
      filters,
      links: links.map(link => ({
        ...link,
        filter_ids: (link.filter_ids || []).filter(filterId => filterIds.has(filterId)),
      })),
    };
  }
  function showDetails(kind, identity) {
    const current = graphModel || activeFlowGraph();
    if (!data) return;
    selected = { kind, identity };
    dialogBody.replaceChildren();
    if (kind === "route") {
      const route = current.routes.find(r => r.id === identity);
      if (!route) return;
      const targets = current.links.filter(l => l.route_id === identity);
      const destinationNames = targets.map(link => current.destinations.find(d => d.id === link.destination_id)?.name).filter(Boolean);
      setDialogTitle(sourceName(route.source), sourceIcon(route.source));
      dialogBody.append(
        detailRow(t("Route"), (typeof routeDisplayName === "function" ? routeDisplayName(route) : route.name)),
        detailRow(t("Integration"), sourceName(route.source)),
        detailRow(t("Input / protocol"), route.input_type || t("Any input")),
        detailRow(t("Active destinations"), destinationNames.join(", ") || t("None")),
      );
      appendMetricRows(dialogBody, route.metrics);
    } else if (kind === "destination") {
      const d = current.destinations.find(d => d.id === identity);
      if (!d) return;
      const targets = current.links.filter(l => l.destination_id === identity);
      setDialogTitle(d.name, destinationLogo(d));
      dialogBody.append(
        detailRow(t("Platform"), outputTypeName(d.output_type)),
        detailRow(t("Channel"), d.channel || t("Not labelled")),
        detailRow(t("Visibility"), d.shared ? t("Shared") : t("Private")),
        detailRow(t("Active routes"), String(targets.length)),
      );
      appendMetricRows(dialogBody, d.metrics);
    } else {
      const filter = current.filters.find(item => item.id === identity);
      if (!filter) return;
      const d = current.destinations.find(item => item.id === filter.destination_id);
      if (!d) return;
      const sourceNames = (filter.sources || []).map(source => sourceName(source));
      const descriptor = filterCardDescriptor(filter);
      setDialogTitle(String(filter.filter_name || filter.name || "").trim() || t("Active filter"), icon("filter"));
      const detailRows = [
        detailRow(t("Sources"), sourceNames.join(", ") || t("Managed")),
        detailIdentityRow(t("Destination"), destinationLogo(d), d.name),
      ];
      for (const group of descriptor.groups) {
        detailRows.push(detailRow(fieldLabelText(group.label), group.values.join(", ")));
      }
      detailRows.push(
        detailRow(t("Total events"), filterMetricText(filter.metrics?.received)),
        detailRow(t("Filtered out"), filterMetricText(filter.metrics?.filtered)),
        detailRow(t("Reduction"), filterReductionText(filter.metrics)),
      );
      dialogBody.append(...detailRows);
      if (!descriptor.groups.length) {
        policyDetailRows({ policies: filter.policies || [], fallback: true }).forEach(row => dialogBody.append(row));
      }
    }
    drawEdges();
    if (!dialog.open) dialog.showModal();
  }
  function createNode(kind, identity, label) {
    const node = el("div", `rf-node rf-${kind}`);
    const openDetails = event => {
      if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea")) return;
      showDetails(kind, identity);
    };
    node.setAttribute("role", "button");
    node.tabIndex = 0;
    node.addEventListener("click", openDetails);
    node.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        if (event.target !== node) return;
        event.preventDefault();
        showDetails(kind, identity);
      }
    });
    node.dataset.kind = kind;
    node.dataset.identity = identity;
    node.dataset.focusKey = `${kind}:${identity}`;
    node.setAttribute("aria-label", label);
    const leftSocket = el("span", "rf-socket rf-socket-left");
    const rightSocket = el("span", "rf-socket rf-socket-right");
    leftSocket.setAttribute("aria-hidden", "true");
    rightSocket.setAttribute("aria-hidden", "true");
    node.append(leftSocket, rightSocket);
    node.style.gridColumn = String({ route: 1, filter: 2, destination: 3 }[kind]);
    $("rf-graph").append(node);
    return node;
  }
  function renderMetrics() {
    $("rf-metrics").replaceChildren();
    const spec = [["received", t("Received"), t("Source events"), "pulse"], ["delivered", t("Delivered"), t("Destination deliveries"), "green"], ["filtered", t("Filtered out"), t("Destination decisions"), "filter"], ["pending", t("Retry scheduled"), t("Latest recorded status"), "amber"], ["failed", t("Failed"), t("Terminal failures"), "red"]];
    for (const [key, label, note, symbol] of spec) {
      const box = el("div", "rf-metric"), content = el("div");
      if (key === "received" && data.metrics.received === null) box.title = t("Source event counts were not recorded for part of this period. Choose a period after the source receipt upgrade for exact counts.");
      box.append(["pulse", "filter"].includes(symbol) ? icon(symbol) : dot(symbol));
      content.append(el("strong", "", metricText(data.metrics[key])), el("span", "", label), el("small", "", data.metrics[key] === null ? t("Not recorded") : note));
      box.append(content);
      $("rf-metrics").append(box);
    }
  }

  function average(values) {
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  }
  function barycentricOrder(items, neighbors, neighborRanks) {
    const fallback = new Map(items.map((item, index) => [item.id, index]));
    const score = item => {
      const ranks = neighbors(item).map(id => neighborRanks.get(id)).filter(Number.isFinite);
      return average(ranks);
    };
    return [...items].sort((a, b) => {
      const aScore = score(a), bScore = score(b);
      if (aScore === null && bScore !== null) return 1;
      if (aScore !== null && bScore === null) return -1;
      if (aScore !== null && bScore !== null && aScore !== bScore) return aScore - bScore;
      return fallback.get(a.id) - fallback.get(b.id);
    });
  }
  function orderFlowGraph(current) {
    const linksByRoute = new Map(current.routes.map(route => [route.id, current.links.filter(link => link.route_id === route.id)]));
    const linksByDestination = new Map(current.destinations.map(destination => [destination.id, current.links.filter(link => link.destination_id === destination.id)]));
    let routeOrder = [...current.routes], destinationOrder = [...current.destinations];
    for (let pass = 0; pass < 6; pass++) {
      const destinationRanks = new Map(destinationOrder.map((destination, index) => [destination.id, index]));
      routeOrder = barycentricOrder(routeOrder, route => (linksByRoute.get(route.id) || []).map(link => link.destination_id), destinationRanks);
      const routeRanks = new Map(routeOrder.map((route, index) => [route.id, index]));
      destinationOrder = barycentricOrder(destinationOrder, destination => (linksByDestination.get(destination.id) || []).map(link => link.route_id), routeRanks);
    }
    return { routeOrder, destinationOrder, linksByRoute, linksByDestination };
  }
  function resolveCenters(items, desired, heights, gap, minimumTop) {
    const centers = new Map();
    if (!items.length) return centers;

    // Connection targets influence ordering and position, but no single target
    // may drag every following node hundreds of pixels down the canvas.
    const maxSlack = Math.max(24, Math.min(48, gap * 3));
    let cursor = minimumTop;
    for (const item of items) {
      const height = heights.get(item.id) || 80;
      const baseCenter = cursor + height / 2;
      const target = desired.get(item.id);
      const localShift = Number.isFinite(target)
        ? Math.max(0, Math.min(maxSlack, target - baseCenter))
        : 0;
      const center = baseCenter + localShift;
      centers.set(item.id, center);
      cursor = center + height / 2 + gap;
    }

    const wanted = items.map(item => desired.get(item.id)).filter(Number.isFinite);
    if (wanted.length) {
      const actualMean = average(items.map(item => centers.get(item.id)));
      const wantedMean = average(wanted);
      const requestedShift = wantedMean - actualMean;
      const availableUp = Math.min(...items.map(
        item => centers.get(item.id) - (heights.get(item.id) || 80) / 2 - minimumTop,
      ));
      const layerShift = requestedShift < 0
        ? Math.max(requestedShift, -Math.max(0, availableUp))
        : Math.min(requestedShift, maxSlack);
      if (layerShift) {
        for (const item of items) centers.set(item.id, centers.get(item.id) + layerShift);
      }
    }
    return centers;
  }
  function packCentersFromTop(items, heights, gap, minimumTop) {
    const centers = new Map();
    let cursor = minimumTop;
    for (const item of items) {
      const height = heights.get(item.id) || 80;
      const center = cursor + height / 2;
      centers.set(item.id, center);
      cursor += height + gap;
    }
    return centers;
  }
  function sortLayerByDesired(items, desired) {
    const fallback = new Map(items.map((item, index) => [item.id, index]));
    return [...items].sort((a, b) => {
      const aTarget = desired.get(a.id);
      const bTarget = desired.get(b.id);
      const aFinite = Number.isFinite(aTarget);
      const bFinite = Number.isFinite(bTarget);
      if (aFinite && bFinite && aTarget !== bTarget) return aTarget - bTarget;
      if (aFinite !== bFinite) return aFinite ? -1 : 1;
      return fallback.get(a.id) - fallback.get(b.id);
    });
  }
  function computeFlowLayout(current, ordered, headerBottom) {
    let routeItems = [...ordered.routeOrder];
    let destinationItems = [...ordered.destinationOrder];
    let filterItems = current.filters.map(filter => ({ id: filter.id, filter }));
    const routeHeights = new Map(routeItems.map(route => [route.id, nodeFor("route", route.id)?.offsetHeight || 80]));
    const destinationHeights = new Map(destinationItems.map(destination => [destination.id, nodeFor("destination", destination.id)?.offsetHeight || 150]));
    const filterHeights = new Map(filterItems.map(item => [item.id, nodeFor("filter", item.id)?.offsetHeight || 168]));

    let routeCenters = packCentersFromTop(routeItems, routeHeights, 12, headerBottom);
    let destinationCenters = packCentersFromTop(destinationItems, destinationHeights, 24, headerBottom);
    let filterCenters = packCentersFromTop(filterItems, filterHeights, 12, headerBottom);

    for (let pass = 0; pass < 10; pass++) {
      const filterDesired = new Map(filterItems.map(item => [
        item.id,
        average([
          ...item.filter.route_ids.map(routeId => routeCenters.get(routeId)),
          destinationCenters.get(item.filter.destination_id),
        ].filter(Number.isFinite)),
      ]));
      filterItems = sortLayerByDesired(filterItems, filterDesired);
      filterCenters = resolveCenters(filterItems, filterDesired, filterHeights, 12, headerBottom);

      const routeDesired = new Map(routeItems.map(route => [
        route.id,
        average((ordered.linksByRoute.get(route.id) || []).flatMap(link => {
          const targets = (link.filter_ids || [])
            .map(filterId => filterCenters.get(filterId))
            .filter(Number.isFinite);
          if (link.direct || !targets.length) {
            const destinationCenter = destinationCenters.get(link.destination_id);
            if (Number.isFinite(destinationCenter)) targets.push(destinationCenter);
          }
          return targets;
        }).filter(Number.isFinite)),
      ]));
      routeItems = sortLayerByDesired(routeItems, routeDesired);
      routeCenters = resolveCenters(routeItems, routeDesired, routeHeights, 12, headerBottom);

      const destinationDesired = new Map(destinationItems.map(destination => [
        destination.id,
        average((ordered.linksByDestination.get(destination.id) || []).flatMap(link => {
          const targets = (link.filter_ids || [])
            .map(filterId => filterCenters.get(filterId))
            .filter(Number.isFinite);
          if (link.direct || !targets.length) {
            const routeCenter = routeCenters.get(link.route_id);
            if (Number.isFinite(routeCenter)) targets.push(routeCenter);
          }
          return targets;
        }).filter(Number.isFinite)),
      ]));
      destinationItems = sortLayerByDesired(destinationItems, destinationDesired);
      destinationCenters = resolveCenters(destinationItems, destinationDesired, destinationHeights, 24, headerBottom);
    }

    const finalFilterDesired = new Map(filterItems.map(item => [
      item.id,
      average([
        ...item.filter.route_ids.map(routeId => routeCenters.get(routeId)),
        destinationCenters.get(item.filter.destination_id),
      ].filter(Number.isFinite)),
    ]));
    filterItems = sortLayerByDesired(filterItems, finalFilterDesired);
    filterCenters = resolveCenters(filterItems, finalFilterDesired, filterHeights, 12, headerBottom);

    const finalRouteDesired = new Map(routeItems.map(route => [
      route.id,
      average((ordered.linksByRoute.get(route.id) || []).flatMap(link => {
        const targets = (link.filter_ids || [])
          .map(filterId => filterCenters.get(filterId))
          .filter(Number.isFinite);
        if (link.direct || !targets.length) {
          const destinationCenter = destinationCenters.get(link.destination_id);
          if (Number.isFinite(destinationCenter)) targets.push(destinationCenter);
        }
        return targets;
      }).filter(Number.isFinite)),
    ]));
    routeItems = sortLayerByDesired(routeItems, finalRouteDesired);
    routeCenters = resolveCenters(routeItems, finalRouteDesired, routeHeights, 12, headerBottom);

    const finalDestinationDesired = new Map(destinationItems.map(destination => [
      destination.id,
      average((ordered.linksByDestination.get(destination.id) || []).flatMap(link => {
        const targets = (link.filter_ids || [])
          .map(filterId => filterCenters.get(filterId))
          .filter(Number.isFinite);
        if (link.direct || !targets.length) {
          const routeCenter = routeCenters.get(link.route_id);
          if (Number.isFinite(routeCenter)) targets.push(routeCenter);
        }
        return targets;
      }).filter(Number.isFinite)),
    ]));
    destinationItems = sortLayerByDesired(destinationItems, finalDestinationDesired);
    destinationCenters = resolveCenters(destinationItems, finalDestinationDesired, destinationHeights, 24, headerBottom);

    const bottoms = [headerBottom];
    for (const route of routeItems) bottoms.push(routeCenters.get(route.id) + (routeHeights.get(route.id) || 80) / 2);
    for (const destination of destinationItems) bottoms.push(destinationCenters.get(destination.id) + (destinationHeights.get(destination.id) || 150) / 2);
    for (const item of filterItems) bottoms.push(filterCenters.get(item.id) + (filterHeights.get(item.id) || 168) / 2);
    return {
      ...ordered,
      routeOrder: routeItems,
      destinationOrder: destinationItems,
      routeCenters,
      destinationCenters,
      filterCenters,
      filterItems,
      height: Math.max(...bottoms) + 20,
    };
  }
  function positionNode(node, column, center, headerBottom) {
    if (!node || !column || !Number.isFinite(center)) return;
    node.style.position = "absolute";
    node.style.left = `${column.left}px`;
    node.style.width = `${column.width}px`;
    node.style.top = `${Math.max(headerBottom, center - node.offsetHeight / 2)}px`;
    node.style.gridColumn = "auto";
    node.style.gridRow = "auto";
    node.dataset.layoutY = String(Math.round(center));
  }
  function syncAnimationPhases() {
    const animationPhaseDelay = window.NowlertRoutingPulseModel?.animationPhaseDelay;
    if (typeof animationPhaseDelay !== "function") return;
    const now = Date.now();
    for (const period of [1800, 2200, 4000]) {
      section.style.setProperty(`--rf-motion-phase-${period}`, animationPhaseDelay(period, now));
    }
  }
  function renderGraph() {
    const graph = $("rf-graph");
    syncAnimationPhases();
    graph.querySelectorAll(":scope > :not(svg)").forEach(n => n.remove());
    graphModel = activeFlowGraph();
    const current = graphModel;
    const ordered = orderFlowGraph(current);
    const headingNodes = new Map();
    [["route", t("Integration routes")], ["filter", t("Active filters")], ["destination", t("Destinations")]].forEach(([kind, label]) => {
      const head = el("div", "rf-column-heading", label); head.dataset.kind = kind; graph.append(head); headingNodes.set(kind, head);
    });

    const titles = routeTitles(ordered.routeOrder);
    for (const r of ordered.routeOrder) {
      const { label, plain, named } = titles.get(r.id);
      // A title that already holds the route's name ("Grafana (HTTP): Operations")
      // gives it once: in the label, and not again in the small line.
      const name = (typeof routeDisplayName === "function" ? routeDisplayName(r) : r.name);
      const node = createNode("route", r.id, t("{0}: {1}. View details", plain.label, name));
      node.append(sourceIcon(r.source));
      const text = el("div", "rf-node-copy");
      text.append(el("strong", "", label));
      if (!named) text.append(userData(el("small", "", name)));
      text.append(el("span", "rf-green", t("Enabled · {0}", r.input_type || t("Any input"))));
      node.append(text);
    }

    for (const filter of current.filters) {
      const destination = current.destinations.find(item => item.id === filter.destination_id);
      if (!destination) continue;
      const routes = filter.route_ids.map(routeId => current.routes.find(route => route.id === routeId)).filter(Boolean);
      const node = createNode("filter", filter.id, t("Active filter for {0}", destination.name));
      renderFilterCard(node, filter, routes, destination);
    }

    for (const d of ordered.destinationOrder) {
      const node = createNode("destination", d.id, t("{0}. View destination details", d.name));
      const top = el("div", "rf-destination-top"), copy = el("div", "rf-node-copy");
      copy.append(userData(el("strong", "", d.name)), el("small", "", d.channel || outputTypeName(d.output_type)));
      top.append(destinationLogo(d), copy);
      const counts = el("div", "rf-destination-metrics");
      // Plural messages, so each language words every count correctly.
      const counted = {
        delivered: (count, shown) => tPlural("{0} delivered|{0} delivered", count, shown),
        pending: (count, shown) => tPlural("{0} retry scheduled|{0} retries scheduled", count, shown),
        failed: (count, shown) => tPlural("{0} failed|{0} failed", count, shown),
      };
      [["delivered", "green"], ["pending", "amber"], ["failed", "red"]].forEach(([k, color]) => {
        const n = el("span", `rf-${color}`); n.append(dot(color), document.createTextNode(counted[k](Number(d.metrics[k]) || 0, metricText(d.metrics[k])))); counts.append(n);
      });
      // Route assignments to this destination: a route that sends to two
      // destinations counts on both cards, while the Dashboard counts each
      // enabled route once, so the wording says which is which.
      const assigned = current.links.filter(link => link.destination_id === d.id).length;
      node.append(top, counts, el("small", "rf-last", countText("Enabled · {0} route assigned|Enabled · {0} routes assigned", assigned)));
    }

    const hasGraph = current.routes.length > 0 || current.destinations.length > 0;
    // No filter node: the Filters column says why it is empty instead of
    // leaving a gap that the lines cross.
    const filterNote = hasGraph && !graph.querySelector(".rf-node.rf-filter, .rf-filter-card")
      ? el("p", "rf-filter-empty", t("No integration filter is on, so events go straight to their destinations."))
      : null;
    if (filterNote) graph.append(filterNote);
    $("rf-empty").hidden = hasGraph;
    $("rf-empty").textContent = t("No enabled routes or destinations.");
    graph.hidden = !hasGraph;

    if (hasGraph && window.innerWidth > 640) {
      const columns = new Map([...headingNodes].map(([kind, head]) => [kind, { left: head.offsetLeft, width: head.offsetWidth }]));
      const headerBottom = Math.max(...[...headingNodes.values()].map(head => head.offsetTop + head.offsetHeight)) + 18;
      const layout = computeFlowLayout(current, ordered, headerBottom);
      graph.style.height = `${Math.ceil(layout.height)}px`;
      graph.dataset.layoutMode = "connected-compact-auto";
      for (const route of layout.routeOrder) positionNode(nodeFor("route", route.id), columns.get("route"), layout.routeCenters.get(route.id), headerBottom);
      for (const item of layout.filterItems) positionNode(nodeFor("filter", item.id), columns.get("filter"), layout.filterCenters.get(item.id), headerBottom);
      for (const destination of layout.destinationOrder) positionNode(nodeFor("destination", destination.id), columns.get("destination"), layout.destinationCenters.get(destination.id), headerBottom);
      if (filterNote) {
        const column = columns.get("filter");
        Object.assign(filterNote.style, { position: "absolute", left: `${column.left}px`, width: `${column.width}px`, top: `${headerBottom}px` });
      }
    } else {
      graph.style.height = "";
      graph.dataset.layoutMode = "stacked";
    }
    drawEdges();
  }
  function renderHistory() {
    const body = $("rf-history-body"); body.replaceChildren();
    const items = allHistory ? data.history : data.history.slice(0, 4);
    for (const item of items) {
      const row = el("tr"), time = el("td", "", formatTime(item.completed_at || item.created_at));
      const source = el("td"), sourceWrap = el("span", "rf-history-identity"); sourceWrap.append(sourceIcon(item.source), document.createTextNode(sourceName(item.source))); source.append(sourceWrap);
      const target = el("td"), dest = data.destinations.find(d => d.id === item.destination_id);
      if (dest) { const wrap = el("span", "rf-history-identity"); wrap.append(destinationLogo(dest), userData(el("span", "", dest.name))); target.append(wrap); }
      else target.textContent = t("Removed or unavailable");
      const label = capitalize(item.outcome);
      const status = el("td", {delivered:"rf-green", retry_scheduled:"rf-amber", failed:"rf-red"}[item.outcome] || "");
      if (item.outcome === "delivered") status.append(el("span", "ops-outcome delivered", label));
      else status.textContent = label;
      row.append(time, source, target, status, el("td", "", item.attempt_number)); body.append(row);
    }
    $("rf-history-empty").hidden = Boolean(items.length);
    $("rf-history-toggle").textContent = allHistory ? t("Show less") : t("View all ({0})", formatNumber(data.history.length));
    $("rf-history-toggle").disabled = data.history.length <= 4;
  }
  function render() {
    const focusKey = document.activeElement?.dataset?.focusKey;
    renderMetrics(); renderGraph(); renderHistory();
    if (focusKey) Array.from(section.querySelectorAll("[data-focus-key]")).find(n => n.dataset.focusKey === focusKey)?.focus({ preventScroll: true });
    if (dialog.open && selected) {
      const current = graphModel || activeFlowGraph();
      const found = selected.kind === "route"
        ? current.routes.some(r => r.id === selected.identity)
        : selected.kind === "destination"
          ? current.destinations.some(d => d.id === selected.identity)
          : current.filters.some(filter => filter.id === selected.identity);
      if (found) showDetails(selected.kind, selected.identity); else dialog.close();
    }
  }

  function nodeFor(kind, id) { return Array.from($("rf-graph").querySelectorAll(`.rf-${kind}`)).find(n => n.dataset.identity === id); }
  function relevant(link, filterId = null) {
    return !selected
      || (selected.kind === "route" && selected.identity === link.route_id)
      || (selected.kind === "destination" && selected.identity === link.destination_id)
      || (selected.kind === "filter" && selected.identity === filterId);
  }
  function edgeCurve(a, b) {
    const x = a.offsetLeft + a.offsetWidth, y = a.offsetTop + a.offsetHeight / 2;
    const xx = b.offsetLeft, yy = b.offsetTop + b.offsetHeight / 2, gap = xx - x, bend = Math.max(20, Math.min(gap * .2, 80));
    return `M${x} ${y} C${x+bend} ${y} ${xx-bend} ${yy} ${xx} ${yy}`;
  }
  function drawEdges() {
    if (!data || section.hidden) return;
    const graph = $("rf-graph"), edges = $("rf-edges");
    const edgeLayer = $("rf-edge-layer"); edgeLayer.replaceChildren(); edgePaths = new Map();
    const current = graphModel || activeFlowGraph();
    graph.querySelectorAll(".rf-node").forEach(node => node.classList.remove("rf-pulse-single", "rf-pulse-dual", "rf-pulse-mixed", "rf-filter-connected"));
    for (const item of window.NowlertRoutingPulseModel?.resolveNodeModes(current) || []) {
      nodeFor(item.kind, item.id)?.classList.add(`rf-pulse-${item.mode}`);
    }
    graph.querySelectorAll(".rf-node.rf-has-incoming, .rf-node.rf-has-outgoing").forEach(node => {
      node.classList.remove("rf-has-incoming");
      node.classList.remove("rf-has-outgoing");
    });
    if (graph.hidden || graph.clientWidth === 0 || window.innerWidth <= 640) return;
    edges.setAttribute("viewBox", `0 0 ${graph.clientWidth} ${graph.clientHeight}`);

    for (const link of current.links) {
      const key = linkKey(link.route_id, link.destination_id);
      const route = nodeFor("route", link.route_id);
      const destination = nodeFor("destination", link.destination_id);
      if (!route || !destination) continue;
      const bundle = { direct: [], filters: new Map() };
      const filterRecords = (link.filter_ids || [])
        .map(filterId => current.filters.find(filter => filter.id === filterId))
        .filter(Boolean);

      if (link.direct || !filterRecords.length) {
        route.classList.add("rf-has-outgoing");
        destination.classList.add("rf-has-incoming");
        const path = svg("path", {
          d: edgeCurve(route, destination),
          class: `rf-edge${relevant(link) ? "" : " rf-dim"}`,
        });
        edgeLayer.append(path);
        bundle.direct.push(path);
      }

      for (const filter of filterRecords) {
        const filterNode = nodeFor("filter", filter.id);
        if (!filterNode) continue;
        const paths = [];
        for (const [a, b] of [[route, filterNode], [filterNode, destination]]) {
          a.classList.add("rf-has-outgoing");
          b.classList.add("rf-has-incoming");
          a.classList.add("rf-filter-connected");
          b.classList.add("rf-filter-connected");
          const path = svg("path", {
            d: edgeCurve(a, b),
            class: `rf-edge rf-edge-filter-connected${relevant(link, filter.id) ? "" : " rf-dim"}`,
          });
          edgeLayer.append(path);
          paths.push(path);
        }
        for (const source of filter.sources || []) {
          bundle.filters.set(source, paths);
        }
      }
      edgePaths.set(key, bundle);
    }

    const mini = $("rf-minimap"); mini.replaceChildren();
    for (const bundle of edgePaths.values()) {
      const all = [...new Set([...bundle.direct, ...[...bundle.filters.values()].flat()])];
      for (const p of all) {
        const copy = p.cloneNode();
        copy.setAttribute("transform", `scale(${130/graph.clientWidth} ${46/graph.clientHeight})`);
        mini.append(copy);
      }
    }
    graph.querySelectorAll(".rf-node").forEach(n=>mini.append(svg("rect", {x:n.offsetLeft/graph.clientWidth*130,y:n.offsetTop/graph.clientHeight*46,width:n.offsetWidth/graph.clientWidth*130,height:Math.max(2,n.offsetHeight/graph.clientHeight*46),rx:1})));
  }
  function stopPulses() {
    if (pulseFrame !== null) cancelAnimationFrame(pulseFrame);
    pulseFrame = null; pulses.forEach(p=>p.dot.remove()); pulses=[]; pendingParticleAttempts=[]; lastParticleLaunch=null;
  }
  function animateAttempts(items) {
    if (!active() || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    pendingParticleAttempts.push(...items);
    function createParticle(item, now) {
      const key = linkKey(item.route_id,item.destination_id);
      const bundle = edgePaths.get(key);
      const source = String(item.source || "");
      const filterPaths = bundle?.filters?.get(source);
      const paths = filterPaths?.length ? filterPaths : bundle?.direct;
      if (!paths?.length) return null;
      const usesFilter = Boolean(filterPaths?.length);
      const filtered = item.outcome === "filtered";
      const circle = svg("circle", {
        r: 5,
        class: `rf-particle${usesFilter ? " rf-filter-flow-particle" : ""}${item.outcome === "failed" ? " rf-failed-particle" : filtered ? " rf-filtered-particle" : ""}`,
      });
      $("rf-particle-layer").append(circle);
      return {dot: circle, key, source, filtered, started: now};
    }
    function frame(now) {
      if (!active()) { stopPulses(); return; }
      if (pendingParticleAttempts.length && (lastParticleLaunch === null || now - lastParticleLaunch >= PARTICLE_LAUNCH_INTERVAL_MS)) {
        let particle = null;
        while (!particle && pendingParticleAttempts.length) particle = createParticle(pendingParticleAttempts.shift(), now);
        if (particle) {
          pulses.push(particle);
          lastParticleLaunch = now;
        }
      }
      pulses = pulses.filter(p => {
        const elapsed = (now - p.started) / 2800;
        if (elapsed >= 1) { p.dot.remove(); return false; }
        const bundle = edgePaths.get(p.key);
        if (!bundle) { p.dot.remove(); return false; }
        const filterPaths = bundle.filters?.get(p.source);
        const paths = filterPaths?.length ? filterPaths : bundle.direct;
        if (!paths?.length) { p.dot.remove(); return false; }
        const activePaths = p.filtered && filterPaths?.length ? filterPaths.slice(0, 1) : paths;
        const scaled = elapsed * activePaths.length;
        const index = Math.min(activePaths.length - 1, Math.floor(scaled));
        const progress = scaled - index;
        const path = activePaths[index];
        const pt = path.getPointAtLength(path.getTotalLength() * progress);
        p.dot.setAttribute("cx", pt.x);
        p.dot.setAttribute("cy", pt.y);
        return true;
      });
      pulseFrame = pulses.length || pendingParticleAttempts.length ? requestAnimationFrame(frame) : null;
    }
    if ((pulses.length || pendingParticleAttempts.length) && pulseFrame===null) pulseFrame=requestAnimationFrame(frame);
  }
  function invalidate() {
    generation++; clearTimeout(timer); timer=null;
    if (controller) controller.abort(); controller=null;
    stopPulses();
  }
  async function warmRoutingFlowSnapshot() {
    if (!state.user) return;
    const requestRange = selectedRoutingRange();
    const userId = state.user.id;
    const token = generation;
    const abort = new AbortController();
    if (warmController) warmController.abort();
    warmController = abort;
    const timeout = setTimeout(() => abort.abort(), 20000);
    try {
      const response = await fetch(`${API}/routing-flow/${requestRange}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: abort.signal,
      });
      if (response.status === 401) {
        if (state.user) await requireReauthentication();
        return;
      }
      if (!response.ok) return;
      const next = await response.json();
      if (
        token !== generation
        || state.user?.id !== userId
        || String(next.range || "") !== requestRange
        || !Array.isArray(next.routes)
        || !Array.isArray(next.destinations)
        || !Array.isArray(next.filters)
        || !Array.isArray(next.links)
        || !Array.isArray(next.history)
        || !next.metrics
      ) return;
      state.routingFlowSnapshots = {
        ...(state.routingFlowSnapshots || {}),
        [requestRange]: next,
      };
      if (typeof qaSaveWorkspaceCache === "function") qaSaveWorkspaceCache();
      if (active()) {
        data = next;
        owner = userId;
        seen = new Set(next.history.map(item => item.id));
        signature = JSON.stringify({ ...next, generated_at: 0, since: 0 });
        render();
        $("rf-error").hidden = !next.errors?.length;
        $("rf-error").textContent = (next.errors || [])
          .map(() => t("A route could not be loaded."))
          .join(" · ");
      }
    } catch (error) {
      if (error.name !== "AbortError" && active()) {
        $("rf-error").hidden = false;
        $("rf-error").textContent = t("Routing Flow could not be refreshed.");
      }
    } finally {
      clearTimeout(timeout);
      if (warmController === abort) warmController = null;
    }
  }

  function scheduleRoutingFlowWarmup(delay = 180) {
    window.clearTimeout(warmTimer);
    warmTimer = window.setTimeout(() => {
      warmTimer = null;
      void warmRoutingFlowSnapshot();
    }, delay);
  }

  function cachedRoutingFlowSnapshot() {
    range = selectedRoutingRange();
    const snapshots = state.routingFlowSnapshots && typeof state.routingFlowSnapshots === "object"
      ? state.routingFlowSnapshots
      : {};
    const cached = snapshots[range];
    if (
      !cached
      || String(cached.range || "") !== range
      || !Array.isArray(cached.routes)
      || !Array.isArray(cached.destinations)
      || !Array.isArray(cached.filters)
      || !Array.isArray(cached.links)
      || !Array.isArray(cached.history)
      || !cached.metrics
    ) return null;
    return cached;
  }

  function hydrateCachedRoutingFlow() {
    if (data) return false;
    const cached = cachedRoutingFlowSnapshot();
    if (!cached) return false;
    data = cached;
    seen = new Set(cached.history.map(item => item.id));
    signature = JSON.stringify({ ...cached, generated_at: 0, since: 0 });
    render();
    return true;
  }

  function clearPrivateData() {
    stopPulses();
    data=null; signature=""; owner=null; seen=new Set(); graphModel=null;
    $("rf-metrics").replaceChildren(); $("rf-history-body").replaceChildren();
    $("rf-graph").querySelectorAll(":scope > :not(svg)").forEach(n=>n.remove());
    $("rf-edge-layer").replaceChildren(); $("rf-particle-layer").replaceChildren(); edgePaths = new Map(); $("rf-minimap").replaceChildren();
    $("rf-error").hidden=true;
    if(dialog.open) dialog.close();
  }
  async function refresh(options = {}) {
    const allowCache = options.allowCache !== false;
    const forceRender = options.forceRender === true;
    if (!active()) return;
    range = selectedRoutingRange();
    if(owner!==state.user.id){clearPrivateData();owner=state.user.id;}
    if (allowCache) hydrateCachedRoutingFlow();
    if (busy) {
      const previous = pendingRefreshOptions || { allowCache: true, forceRender: false };
      pendingRefreshOptions = {
        allowCache: previous.allowCache && allowCache,
        forceRender: previous.forceRender || forceRender,
      };
      return;
    }
    busy=true;
    const requestRange = selectedRoutingRange();
    range = requestRange;
    const token=generation, userId=state.user.id;
    const abort=new AbortController(); controller=abort;
    const timeout=setTimeout(()=>abort.abort(),20000);
    try {
      const response=await fetch(`${API}/routing-flow/${requestRange}`,{method:"GET",credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"},signal:abort.signal});
      if(response.status===401){
        const restored = state.user ? await requireReauthentication() : false;
        if (restored) {
          pendingRefreshOptions = { allowCache: true, forceRender: true };
        }
        return;
      }
      if(!response.ok) throw new Error(`Overview request failed (${response.status}).`);
      const next=await response.json();
      if(token!==generation || !active() || state.user?.id!==userId || requestRange!==selectedRoutingRange()) return;
      if (String(next.range || "") !== requestRange) throw new Error(`Overview response range mismatch (requested ${requestRange}, received ${next.range || "missing"}).`);
      if(!Array.isArray(next.routes)||!Array.isArray(next.destinations)||!Array.isArray(next.filters)||!Array.isArray(next.links)||!Array.isArray(next.history)||!next.metrics) throw new Error("The overview response is invalid.");
      const fresh=data?next.history.filter(h=>!seen.has(h.id)):[];
      seen=new Set(next.history.map(h=>h.id));
      const nextSignature=JSON.stringify({...next,generated_at:0,since:0});data=next;
      state.routingFlowSnapshots = {
        ...(state.routingFlowSnapshots || {}),
        [requestRange]: next,
      };
      if (typeof qaSaveWorkspaceCache === "function") qaSaveWorkspaceCache();
      if (forceRender || nextSignature !== signature) {
        signature=nextSignature;
        render();
      }
      $("rf-error").hidden=!next.errors?.length;
      $("rf-error").textContent=(next.errors||[]).map(()=>t("A route could not be loaded.")).join(" · ");
      animateAttempts(fresh);
    } catch(error) {
      if(token!==generation || !active()) return;
      $("rf-error").hidden=false;
      $("rf-error").textContent=t("{0} {1} Retrying automatically.", error.name==='AbortError'?t('Overview request timed out.'):uiErrorMessage(error, t('Overview could not be loaded.')), data?t('Showing the last successful snapshot.'):t('No overview loaded.'));
    } finally {
      clearTimeout(timeout);
      if(controller===abort)controller=null;
      busy=false;
      const pending = pendingRefreshOptions;
      pendingRefreshOptions = null;
      if(active()) {
        timer=setTimeout(
          () => pending ? refresh(pending) : refresh(),
          pending || token!==generation ? 0 : POLL_MS,
        );
      }
    }
  }
  function sync() {
    invalidate();
    if (warmTimer !== null) {
      window.clearTimeout(warmTimer);
      warmTimer = null;
    }
    if (warmController) {
      warmController.abort();
      warmController = null;
    }
    if(!state.user){clearPrivateData();return;}
    if(!active())return;
    requestAnimationFrame(drawEdges);refresh();
  }
  const previousNavigate=navigate;
  navigate=function routingFlowNavigate(view,historyMode="push") {
    // The regional catalog caches Dashboard on the shared title element. A new
    // view outside that catalog must not inherit its previous translation key.
    if(view===PAGE) delete byId("page-title").dataset.i18nSource;
    const result=previousNavigate(view,historyMode);sync();return result;
  };
  const previousExpire=expireSession;
  expireSession=function routingFlowExpireSession(options = {}){
    invalidate();
    clearPrivateData();
    if (options.preserveCache !== true) state.routingFlowSnapshots = {};
    return previousExpire(options);
  };
  // The installation language and time zone arrive with the workspace. A
  // Routing Flow drawn before then (a direct #routing-flow load) is drawn
  // again from the data it has, so its numbers and times use them.
  document.addEventListener("nowlert:workspace-loaded", () => {
    setZoom(zoom);
    if (data && !section.hidden) render();
  });
  document.addEventListener("nowlert:routing-topology-changed", () => {
    invalidate();
    if (warmController) {
      warmController.abort();
      warmController = null;
    }
    state.routingFlowSnapshots = {};
    clearPrivateData();
    if (typeof qaSaveWorkspaceCache === "function") qaSaveWorkspaceCache();
    scheduleRoutingFlowWarmup();
  });
  document.addEventListener("visibilitychange",sync);
  function changeRoutingRange(nextRange) {
    const requested = String(nextRange || "").trim();
    range = ROUTING_RANGE_KEYS.has(requested) ? requested : selectedRoutingRange();
    signature = "";
    invalidate();
    clearPrivateData();
    refresh({ allowCache: true, forceRender: true });
  }
  $("rf-range").addEventListener("change",()=>changeRoutingRange($("rf-range").value));
  function setZoom(value){zoom=Math.min(1,Math.max(.7,Math.round(value*10)/10));$("rf-graph").style.transform=`scale(${zoom})`;$("rf-zoom-value").textContent=formatPercent(zoom*100,0);$("rf-plus").disabled=zoom===1;$("rf-minus").disabled=zoom===.7;}
  $("rf-minus").addEventListener("click",()=>setZoom(zoom-.1));$("rf-plus").addEventListener("click",()=>setZoom(zoom+.1));$("rf-fit").addEventListener("click",()=>setZoom(1));
  $("rf-history-toggle").addEventListener("click",()=>{allHistory=!allHistory;if(data)renderHistory();});
  new ResizeObserver(()=>{if(resizeFrame!==null)cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(()=>{resizeFrame=null;if(data&&active())renderGraph();else drawEdges();});}).observe($("rf-graph"));
  setZoom(1);sync();
})();
