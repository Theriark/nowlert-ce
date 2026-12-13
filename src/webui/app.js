"use strict";

/* Interface translation. Only text the code passes to t() is translated
 * (and the static page text marked data-i18n, see i18n.js); nothing else on
 * the page ever is, so the user's own data stays exactly as typed. The server
 * puts the catalogue of the installation's language on the page before this
 * script (window.nowlertCatalogue, src/webui/service.py); without one every
 * string stays English. Strings with {0}, {1}, ... are patterns:
 * t("User {0} created.", name) inserts the name as it is. */
const I18N_CATALOGUE = (() => {
  const data = typeof window !== "undefined" && window.nowlertCatalogue && typeof window.nowlertCatalogue === "object"
    ? window.nowlertCatalogue
    : null;
  if (!data) return null;
  const exact = new Map();
  const patterns = [];
  for (const [source, target] of Object.entries(data)) {
    if (typeof target !== "string") continue;
    if (!/\{\d+\}/.test(source)) {
      exact.set(source, target);
      continue;
    }
    // A pattern made only of placeholders and punctuation ("{0} {1}") would
    // match anything; it is used only through t(pattern, values). So is a
    // plural message ("{0} route|{0} routes").
    exact.set(source, target);
    if (isPluralKey(source)) continue;
    if ((source.replace(/\{\d+\}/g, "").match(/\p{L}/gu) || []).length < 2) continue;
    const slots = [];
    const expression = source.split(/(\{\d+\})/).map((part) => {
      const slot = part.match(/^\{(\d+)\}$/);
      if (slot) {
        slots.push(slot[1]);
        return "([\\s\\S]*?)";
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }).join("");
    patterns.push({ regex: new RegExp(`^${expression}$`), slots, target, weight: source.length });
  }
  patterns.sort((left, right) => right.weight - left.weight);
  return { exact, patterns };
})();

// Plural messages. The key holds the
// English forms for one and for other counts, "{0} route|{0} routes"; each
// catalogue holds its language's forms, separated by "|", in the order of
// PLURAL_FORMS (tools/i18n_check.mjs checks the same table). A count whose
// category a language does not list takes its last form.
const PLURAL_FORMS = {
  en: ["one", "other"], cs: ["one", "few", "other"], da: ["one", "other"], de: ["one", "other"],
  el: ["one", "other"], es: ["one", "other"], fi: ["one", "other"], fr: ["one", "other"],
  it: ["one", "other"], ja: ["other"], nb: ["one", "other"], nl: ["one", "other"],
  pl: ["one", "few", "many"], pt: ["one", "other"], ro: ["one", "few", "other"], ru: ["one", "few", "many"],
  sv: ["one", "other"], tr: ["one", "other"], uk: ["one", "few", "many"], zh: ["other"],
};

// One "|" with no space beside it ("{0} route|{0} routes", or a caption
// shown under its number, "enabled rule|enabled rules").
// The locale whose plural rules a catalogue follows, where its code alone
// would pick another variety: the Portuguese catalogue is European
// Portuguese, where 0 takes the "other" form.
const PLURAL_LOCALES = { pt: "pt-PT" };

function isPluralKey(text) {
  return /^[^|]*[^\s|]\|[^\s|][^|]*$/.test(String(text ?? ""));
}

// The form of a plural message for count, filled with values.
function pluralText(key, count, values) {
  const english = i18nKey(key);
  const target = I18N_CATALOGUE ? I18N_CATALOGUE.exact.get(english) : undefined;
  const language = target === undefined
    ? "en"
    : String((typeof window !== "undefined" && window.nowlertCatalogueLanguage) || "en");
  const forms = (target === undefined ? english : target).split("|");
  const categories = PLURAL_FORMS[language] || PLURAL_FORMS.en;
  let category = "other";
  try {
    category = new Intl.PluralRules(PLURAL_LOCALES[language] || language).select(Number(count));
  } catch (_error) {
    category = Number(count) === 1 ? "one" : "other";
  }
  const index = categories.indexOf(category);
  return i18nFill(forms[index >= 0 && index < forms.length ? index : forms.length - 1].trim(), values);
}

// tPlural("{0} route|{0} routes", 3, formatNumber(3)) -> "3 routes"; count
// chooses the form, values fill it.
function tPlural(key, count, ...values) {
  return pluralText(key, count, values);
}

// A counted noun ("1 destination", "3 routes"), its number formatted.
function countText(key, count) {
  const number = Number(count || 0);
  return tPlural(key, number, formatNumber(number));
}

function i18nKey(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

function i18nFill(target, values) {
  return target.replace(/\{(\d+)\}/g, (whole, slot) => (slot in values ? String(values[slot] ?? "") : whole));
}

// The translation of a known message, or null. A message the server sent
// with values in it ("missing: Discord") matches its pattern; the values are
// kept as they are.
function i18nLookup(key) {
  if (!I18N_CATALOGUE) return key;
  const exact = I18N_CATALOGUE.exact.get(key);
  if (exact !== undefined) return exact;
  if (key.length > 600) return null;
  for (const pattern of I18N_CATALOGUE.patterns) {
    const match = key.match(pattern.regex);
    if (!match) continue;
    const values = {};
    pattern.slots.forEach((slot, index) => { values[slot] = match[index + 1]; });
    return i18nFill(pattern.target, values);
  }
  return null;
}

// t("Save") -> "Speichern"; t("Rule “{0}” updated.", name). Spaces around the
// text are kept; an unknown text comes back unchanged.
function t(english, ...values) {
  const text = String(english ?? "");
  const key = i18nKey(text);
  if (!key) return text;
  // A plural message with its count as the first value (the server's
  // health details send it so).
  if (values.length && isPluralKey(key)) return pluralText(key, Number(String(values[0]).trim()), values);
  let target;
  if (values.length) {
    const pattern = I18N_CATALOGUE ? I18N_CATALOGUE.exact.get(key) : undefined;
    target = i18nFill(pattern ?? key, values);
  } else {
    target = i18nLookup(key) ?? key;
  }
  const leading = text.match(/^\s*/)[0];
  const trailing = text.length > leading.length ? text.match(/\s*$/)[0] : "";
  return `${leading}${target}${trailing}`;
}

// Interface markup written by the code itself (a static template, never one
// holding the user's data): the text between its tags and its placeholder,
// title, aria-label and alt attributes go through t().
const HTML_ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&nbsp;": " " };
function tHtml(markup) {
  const text = String(markup ?? "");
  if (!I18N_CATALOGUE) return text;
  const decode = (value) => value.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (entity) => HTML_ENTITIES[entity]);
  const encode = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return text
    .replace(/>([^<>]+)</g, (whole, part) => (/\p{L}/u.test(part) ? `>${encode(t(decode(part)))}<` : whole))
    .replace(/(\s(?:placeholder|title|aria-label|alt)=")([^"]*)"/g, (whole, start, value) => `${start}${encode(t(decode(value)))}"`);
}

// Whether the chosen language has a translation for this text (always true
// in English).
function translatable(text) {
  return !I18N_CATALOGUE || i18nLookup(i18nKey(text)) !== null;
}

// The languages with a catalogue; English needs none.
const CATALOGUE_CODES = new Set([
  "cs", "da", "de", "el", "es", "fi", "fr", "it", "ja", "nb",
  "nl", "pl", "pt", "ro", "ru", "sv", "tr", "uk", "zh",
]);
function catalogueCodeFor(language) {
  const base = String(language || "en-GB").split("-")[0].toLowerCase();
  return CATALOGUE_CODES.has(base) ? base : "";
}
// Whether the page was sent with the catalogue of this language.
function pageLanguageMatches(language) {
  const loaded = typeof window !== "undefined" ? String(window.nowlertCatalogueLanguage || "") : "";
  return catalogueCodeFor(language) === loaded;
}

// The static page text: an element marked data-i18n has its own text
// translated, and data-i18n-attrs names its attributes to translate
// ("placeholder title"). This runs once, before the scripts draw anything.
function translateStaticPage(root) {
  if (!I18N_CATALOGUE || !root) return;
  for (const element of root.querySelectorAll("[data-i18n]")) {
    for (const node of element.childNodes) {
      if (node.nodeType === 3 && /\p{L}/u.test(node.data)) node.data = t(node.data);
    }
  }
  for (const element of root.querySelectorAll("[data-i18n-attrs]")) {
    for (const name of element.dataset.i18nAttrs.split(/\s+/).filter(Boolean)) {
      if (element.hasAttribute(name)) element.setAttribute(name, t(element.getAttribute(name)));
    }
  }
}
if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
  translateStaticPage(document);
}

const API = "/api/v2";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const VIEW_TITLES = {
  dashboard: t("Dashboard"),
  filtering: t("Filtering"),
  sources: t("Sources"),
  destinations: t("Destinations"),
  routes: t("Routes"),
  tokens: t("API access"),
  deliveries: t("Delivery history"),
  "email-alerts": t("Email Alerts"),
  audit: t("Audit log"),
  users: t("Users"),
  settings: t("Settings"),
  updates: t("Updates"),
  inputs: t("Inputs"),
  backups: t("Backups"),
  data: t("Data tools"),
  account: t("Security"),
};
const OUTPUT_NAMES = {
  nowlert_mobile: t("Nowlert Mobile"),
  discord: t("Discord"),
  teams: t("Microsoft Teams"),
  slack: t("Slack"),
  webhook: t("Generic webhook"),
  email: t("Email"),
  mqtt: t("MQTT"),
  ntfy: "ntfy",
};
const OUTPUT_ICONS = {
  nowlert_mobile: "/ui/source-icons/nowlert.png",
  discord: "/ui/icons/discord.svg",
  email: "/ui/icons/email.svg",
  mqtt: "/ui/icons/mqtt.svg",
  ntfy: "/ui/icons/ntfy.svg",
};
const SOURCE_ICONS = {
  xen_orchestra: "/ui/source-icons/xen-orchestra.png",
  xo: "/ui/source-icons/xen-orchestra.png",
  xenorchestra: "/ui/source-icons/xen-orchestra.png",
  redfish: "/ui/source-icons/redfish.jpg",
  restful: "/ui/source-icons/rest-api.svg",
  rest_api: "/ui/source-icons/rest-api.svg",
  grafana: "/ui/source-icons/grafana.png",
  prometheus: "/ui/source-icons/prometheus.png",
  portainer: "/ui/source-icons/portainer.png",
  checkmk: "/ui/source-icons/checkmk.png",
  semaphore: "/ui/source-icons/semaphore.png",
  sonarr: "/ui/source-icons/sonarr.png",
  radarr: "/ui/source-icons/radarr.png",
  metabase: "/ui/source-icons/metabase.png",
  github_actions: "/ui/source-icons/github-actions-white.png",

  proxmox: "/ui/source-icons/proxmox.png",
  qnap: "/ui/source-icons/qnap-white.png",
  synology: "/ui/source-icons/synology-white.png",
  truenas: "/ui/source-icons/truenas.png",
  // The UniFi and Dell artwork is a small wordmark on a large canvas; the
  // WebUI uses the brand mark cropped from it, so it is readable in a small
  // square icon box in every browser.
  unifi_network: "/ui/source-icons/unifi-network-mark.png",
  unifi_protect: "/ui/source-icons/unifi-protect-mark.png",
  unifi_drive: "/ui/source-icons/unifi-drive-mark.png",
  zabbix: "/ui/source-icons/zabbix.png",
  supermicro: "/ui/source-icons/supermicro-white-fill.png",
  hpe_ilo: "/ui/source-icons/hpe-ilo.png",
  dell_idrac: "/ui/source-icons/dell-idrac-mark.png",
  home_assistant: "/ui/source-icons/home-assistant.png",
};
const GENERIC_SOURCE_ICON = "/ui/brand/nowlert-owl-v3.1.0.png";
const PRIORITIES = [
  ["critical", t("Critical")],
  ["high", t("High")],
  ["normal", t("Normal")],
  ["low", t("Low")],
  ["lowest", t("Lowest")],
];
const SOURCE_CATEGORIES = {
  virtualization: { key: "virtualization", label: t("Virtualization") },
  monitoring: { key: "monitoring", label: t("Monitoring") },
  storage: { key: "storage", label: t("Storage") },
  networking: { key: "networking", label: t("Networking") },
  hardware: { key: "hardware", label: t("Hardware") },
  automation: { key: "automation", label: t("Automation") },
  containers: { key: "containers", label: t("Containers") },
  security: { key: "security", label: t("Security") },
  generic: { key: "generic", label: t("Generic") },
};
const state = {
  sessionGeneration: 0,
  user: null,
  csrf: "",
  currentView: "dashboard",
  destinations: [],
  privateDestinations: [],
  destinationErrors: [],
  destinationTestResults: {},
  routes: [],
  routeErrors: [],
  tokens: [],
  deliveries: [],
  audit: [],
  users: [],
  backups: [],
  incompleteBackups: [],
  backupTargets: [],
  externalBackups: [],
  externalBackupErrors: [],
  externalBackupsLoading: false,
  showAllBackups: false,
  showAllStoredBackups: false,
  housekeepingSettings: null,
  housekeepingStatus: null,
  sourceCategories: {},
  removedSources: [],
  integrations: [],
  integrationSettings: {},
  integrationSettingsErrors: [],
  routeSourceOptions: [],
  filteringOverview: null,
  routingFlowSnapshots: {},
  versionStatus: null,
  managedMounts: false,
  configuration: null,
  metrics: null,
  healthChecks: [],
  backupSettings: null,
  backupLastRun: null,
  workspaceErrors: [],
  workspaceLoadedAt: 0,
  historyRange: "1h",
  auditPageSize: 25,
  avatarEditor: { image: null, scale: 1, x: 0, y: 0, dragging: false, pointerX: 0, pointerY: 0 },
  preferences: { timezone: "Europe/Lisbon", language: "en-GB", time_format: "24" },
  pendingImport: null,
  sessionExpiresAt: null,
  sessionIdleExpiresAt: null,
  lastSessionKeepaliveAt: 0,
  // GET /session's deployment_environment: "development", "stage",
  // "production" or null (not set on the server).
  deploymentEnvironment: null,
  confirmResolve: null,
  integrationSettingsBaseline: "",
};

// The per-account fields of state and their values before anyone signed
// in. resetAccountState() puts them back on sign-out and before a sign-in,
// so one account never sees another's data in the same tab. The view, the
// interface preferences and the delivery range are the browser's, not the
// account's, and stay.
const ACCOUNT_STATE_KEEP = new Set([
  "sessionGeneration", "currentView", "historyRange", "auditPageSize", "preferences", "confirmResolve",
]);
const INITIAL_ACCOUNT_STATE = structuredClone(Object.fromEntries(
  Object.entries(state).filter(([key]) => !ACCOUNT_STATE_KEEP.has(key) && key !== "avatarEditor"),
));
// Set later by the pages that load them; not in the initializer above.
const ACCOUNT_STATE_EXTRA = [
  "actualRoutes", "deliveryFilterOptions", "preferencesLoaded", "healthChecksLoaded", "auditFilterOptions",
  "auditHealthSnapshot",
];

function resetAccountState() {
  for (const [key, value] of Object.entries(INITIAL_ACCOUNT_STATE)) state[key] = structuredClone(value);
  for (const key of ACCOUNT_STATE_EXTRA) delete state[key];
  state.actualRoutes = [];
  state.deliveryFilterOptions = {};
  state.avatarEditor = { image: null, scale: 1, x: 0, y: 0, dragging: false, pointerX: 0, pointerY: 0 };
  // Reads still in flight answer their old callers only.
  inflightGets.clear();
  Object.assign(auditSummaryShared, { user: null, loadedAt: 0, value: null, pending: null, pendingUser: null });
  destinationTestsPending.clear();
  destinationStateSyncPromise = null;
  // Each page drops what it keeps of the account (its cached lists, loaded
  // flags, selections, filters and in-flight loads).
  if (typeof document !== "undefined" && typeof document.dispatchEvent === "function") {
    document.dispatchEvent(new CustomEvent("nowlert:account-reset"));
  }
}

const SESSION_IDLE_WARNING_MS = 5 * 60 * 1000;
const SESSION_KEEPALIVE_MIN_INTERVAL_MS = 5 * 60 * 1000;
const SESSION_ACTIVITY_DEBOUNCE_MS = 750;
const DESTINATION_STATE_SYNC_INTERVAL_MS = 5 * 1000;
let sessionActivityTimer = null;
let reauthPromise = null;
let reauthResolve = null;
let reauthUserId = "";
let destinationStateSyncPromise = null;

const byId = (id) => document.getElementById(id);
let generatedFormFieldId = 0;
let formFieldIdentityObserver = null;

function ensureFormFieldIdentity(item) {
  if (!item || !["INPUT", "SELECT", "TEXTAREA"].includes(item.tagName)) return item;
  if (!item.id && !item.getAttribute("name")) {
    generatedFormFieldId += 1;
    item.id = `nowlert-form-field-${generatedFormFieldId}`;
  }
  return item;
}

function ensureFormFieldIdentities(root = document) {
  if (!root) return;
  if (root.nodeType === Node.ELEMENT_NODE) ensureFormFieldIdentity(root);
  root.querySelectorAll?.("input, select, textarea").forEach(ensureFormFieldIdentity);
}

function observeFormFieldIdentities() {
  ensureFormFieldIdentities(document.body);
  if (formFieldIdentityObserver || !document.body) return;
  formFieldIdentityObserver = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) ensureFormFieldIdentities(node);
    }
  });
  formFieldIdentityObserver.observe(document.body, { childList: true, subtree: true });
}

document.addEventListener("DOMContentLoaded", observeFormFieldIdentities, { once: true });
if (document.readyState !== "loading") observeFormFieldIdentities();

// Puts a text on a node only when it shows something else, so a layer that
// re-applies its labels does not rewrite the page on every pass. Logic never
// reads state from what a node shows: it reads the API objects, data-*
// attributes, ids and classes.
function setUiText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

// Older name of t(), kept for the extension scripts.
function uiText(english) {
  return t(english);
}

// The browser's own validation bubble speaks the browser's language; the
// field gets the message in the chosen interface language instead.
const translatedValidityFields = new WeakSet();
function validityMessage(field) {
  const validity = field.validity;
  if (validity.valueMissing) {
    if (field.type === "checkbox") return t("Check this box to continue.");
    return field.tagName === "SELECT" ? t("Select an option.") : t("Fill in this field.");
  }
  if (validity.typeMismatch) {
    if (field.type === "email") return t("Enter a valid email address.");
    return field.type === "url" ? t("Enter a valid URL.") : t("Enter a valid value.");
  }
  if (validity.badInput) return t("Enter a number.");
  if (validity.tooShort) return countText("Use at least {0} character.|Use at least {0} characters.", field.minLength);
  if (validity.tooLong) return countText("Use at most {0} character.|Use at most {0} characters.", field.maxLength);
  if (validity.rangeUnderflow) return t("Enter a value of at least {0}.", field.min);
  if (validity.rangeOverflow) return t("Enter a value of at most {0}.", field.max);
  if (validity.patternMismatch) return field.title || t("Match the requested format.");
  if (validity.stepMismatch) return t("Enter a valid value.");
  return "";
}
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("invalid", (event) => {
    const field = event.target;
    if (!field || typeof field.setCustomValidity !== "function") return;
    // A message the page set itself stays.
    if (field.validity.customError && !translatedValidityFields.has(field)) return;
    field.setCustomValidity("");
    const message = validityMessage(field);
    if (!message) return;
    field.setCustomValidity(t(message));
    translatedValidityFields.add(field);
  }, true);
  const clearTranslatedValidity = (event) => {
    const field = event.target;
    if (!field || !translatedValidityFields.has(field)) return;
    translatedValidityFields.delete(field);
    field.setCustomValidity("");
  };
  document.addEventListener("input", clearTranslatedValidity, true);
  document.addEventListener("change", clearTranslatedValidity, true);
}

// An element showing the user's own data (a name, a title, an address).
function userDataText(tag, value, className = "") {
  return element(tag, { className, text: value ?? "" });
}

// A health detail is shown one part per line. Each part is a server message:
// shown translated, or replaced by a general message when it has no
// translation (serverText). values are the names and counts the server put
// into the message; they are inserted as they are, never translated.
function serverDetailPart(text, values = []) {
  const fallback = t("This detail has no translation; it is written to the browser console.");
  // A detail part is one line of a list, not a sentence: translated as it
  // is, without serverText's capital and full stop.
  if (serverText(text, null) === null) return fallback;
  return values.length ? t(text, ...values.map((value) => String(value ?? ""))) : t(text);
}

// The translated parts of a health check's detail. The server sends
// detail_parts (a fixed message and its values); a server without them sends
// only detail, its parts joined with "; ".
// The advice of the restore checks that only an administrator can follow
// (src/storage/health.py). Anyone else sees that an administrator needs to
// check it instead.
const RESTORE_ADMIN_ADVICE = new Set([
  "check it, or restore the latest safety snapshot {0}",
  "check it, or restore the latest safety snapshot",
  "restore the latest safety snapshot {0}",
  "restore the latest safety snapshot",
  "check the permissions of the state folder",
]);

function healthDetailTexts(check) {
  if (Array.isArray(check?.detail_parts)) {
    const parts = check.detail_parts.filter((part) => part && typeof part.message === "string" && part.message);
    const forAdmin = typeof isAdmin !== "function" || isAdmin();
    const shown = forAdmin ? parts : parts.filter((part) => !RESTORE_ADMIN_ADVICE.has(part.message));
    const texts = shown.map((part) => serverDetailPart(part.message, Array.isArray(part.values) ? part.values : []));
    return shown.length < parts.length ? [...texts, t("An administrator needs to check this.")] : texts;
  }
  return String(check?.detail ?? "").split("; ").filter(Boolean).map((text) => serverDetailPart(text));
}

// The names of the restore checks, by their key: the server sends a fixed
// English name, and the page shows the catalogued one whatever it says.
const HEALTH_CHECK_NAMES = {
  interrupted_restore: t("Interrupted restore"),
  restore_leftovers: t("Restore leftovers"),
};

// A health check's name in the page's language: by key for the checks
// above, otherwise the server's catalogued name.
function healthCheckName(check) {
  const key = String(check?.key || "");
  if (Object.hasOwn(HEALTH_CHECK_NAMES, key)) return HEALTH_CHECK_NAMES[key];
  return check?.name ? t(check.name) : friendlyName(key);
}

// A health check's detail, one translated part per line.
function healthDetailParts(check) {
  return uiDetailParts(healthDetailTexts(check));
}

// A detail the page wrote itself (already translated), one part per line:
// a list of parts, or one text with its parts joined with "; ".
function uiDetailParts(detail) {
  const parts = Array.isArray(detail) ? detail : String(detail ?? "").split("; ");
  // data-ends marks a part that already ends a sentence, so a page that shows
  // the parts as sentences (the Audit log health cards) adds no full stop.
  return parts.filter(Boolean).map((text) => {
    const part = element("span", { className: "ui-detail-part", text });
    if (/[.!?。！？…:]$/u.test(String(text).trim())) part.dataset.ends = "true";
    return part;
  });
}

// Labels for the status, outcome, severity and priority values the server
// sends; capitalize() turns a value into one of these, so each is translated.
const STATUS_LABELS = [
  t("Accepted"), t("Acknowledgement"), t("Active"), t("Already processed"), t("Average"), t("Cancelled"), t("Completed"), t("Connecting"),
  t("Critical"), t("Degraded"), t("Delivered"), t("Denied"), t("Disabled"), t("Disaster"), t("Disconnected"), t("Duplicate"), t("Enabled"),
  t("Error"), t("Expired"), t("Failed"), t("Failure"), t("Filtered"), t("Firing"), t("Healthy"), t("High"), t("Ignore"), t("Ignored"), t("Info"),
  t("Information"), t("Invalid"), t("Low"), t("Lowest"), t("Normal"), t("Ok"), t("Pending"), t("Processed"), t("Promoted"), t("Queued"),
  t("Rate limited"), t("Reprocessed"), t("Resolved"), t("Retry scheduled"), t("Running"), t("Skipped"), t("Success"), t("Suppressed"),
  t("Unauthorized"), t("Unknown"), t("Unspecified"), t("Urgent"), t("Warning"), t("Partial"),
  // The rest of the integration catalogue's severity and status vocabulary
  // (src/integrations/catalog.py route_filters); a test checks every value.
  t("Action required"), t("Alert"), t("Alert handler"), t("Caution"), t("Cleared"), t("Confirmed"), t("Debug"),
  t("Downtime cancelled"), t("Downtime ended"), t("Downtime started"), t("Emergency"), t("Fatal"), t("Flapping started"),
  t("Flapping stopped"), t("In progress"), t("Informational"), t("Neutral"), t("No data"), t("Not classified"),
  t("Not resolved"), t("Notice"), t("Recovered"), t("Rejected"), t("Restored"), t("Starting"), t("Startup failure"),
  t("Stopped"), t("Stopping"), t("Test"), t("Timed out"), t("Waiting"), t("Waiting for confirmation"),
];

function element(tag, options = {}, children = []) {
  const item = document.createElement(tag);
  if (options.className) item.className = options.className;
  if (options.text !== undefined) item.textContent = String(options.text);
  if (options.title) item.title = options.title;
  if (options.type) item.type = options.type;
  if (options.value !== undefined) item.value = String(options.value);
  if (options.disabled) item.disabled = true;
  if (options.hidden) item.hidden = true;
  for (const [name, value] of Object.entries(options.attributes || {})) {
    item.setAttribute(name, String(value));
  }
  ensureFormFieldIdentity(item);
  for (const [name, value] of Object.entries(options.dataset || {})) {
    item.dataset[name] = String(value);
  }
  const values = Array.isArray(children) ? children : [children];
  for (const child of values) {
    if (child === null || child === undefined) continue;
    item.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return item;
}

// The browser writes a file picker's button and "No file chosen" in the
// browser's own language; the picker shows them in the interface language.
// The native control stays on top, invisible, and still opens the dialog.
function enhanceFilePicker(input) {
  const label = typeof input?.closest === "function" ? input.closest("label") : null;
  if (!label || label.querySelector(".file-picker-face")) return;
  label.classList.add("file-picker");
  const name = element("span", { className: "file-picker-name", text: t("No file chosen") });
  input.after(element("span", { className: "file-picker-face", attributes: { "aria-hidden": "true" } }, [
    element("span", { className: "file-picker-button", text: t("Choose file") }),
    name,
  ]));
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) {
      name.dataset.i18nSkip = "";
      name.textContent = file.name;
    } else {
      delete name.dataset.i18nSkip;
      name.textContent = t("No file chosen");
    }
  });
}

function clearFilePicker(input) {
  if (!input) return;
  input.value = "";
  if (typeof input.dispatchEvent === "function") input.dispatchEvent(new Event("change"));
}

// A badge that names the value it shows (data-badge-key), so a layer can find
// duplicates by value instead of by the translated words.
function keyedBadge(text, tone, key) {
  const item = badge(text, tone);
  item.dataset.badgeKey = key;
  return item;
}

function actionButton(label, action, id, style = "secondary") {
  return element("button", {
    className: `button small ${style}`,
    text: label,
    type: "button",
    dataset: { action, id },
  });
}

function backupSvgIcon(name, className = "backup-action-icon") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", className);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("stroke-width", "1.9");

  const definitions = {
    play: ["M8 5l11 7-11 7z"],
    edit: ["M4 20l4.5-1 10-10-3.5-3.5-10 10z", "M14 6l3.5 3.5"],
    trash: ["M5 7h14", "M9 7V4h6v3", "M8 10v7", "M12 10v7", "M16 10v7", "M6 7l1 14h10l1-14"],
    check: ["M5 12l4 4L19 6"],
    pause: ["M9 6v12", "M15 6v12"],
    clock: ["M12 7v5l3 2", "M12 3a9 9 0 1 1-9 9"],
    restore: ["M9 7H5V3", "M5 7a8 8 0 1 1-1 7"],
  };

  for (const pathData of definitions[name] || []) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", pathData);
    svg.append(path);
  }
  return svg;
}

function backupIconAction(action, id, label, icon, style = "secondary", iconOnly = false) {
  return element("button", {
    className: `button small ${style} backup-table-action${iconOnly ? " icon-only" : ""}`,
    type: "button",
    title: label,
    attributes: { "aria-label": label },
    dataset: { action, id },
  }, [
    backupSvgIcon(icon),
    iconOnly ? null : element("span", { text: label }),
  ]);
}

// A row's action button whose accessible name and tooltip say which snapshot
// or stored copy it acts on (the label alone is all that shows, or only the
// icon at tablet widths).
function backupRowAction(action, id, label, icon, style, accessibleName, iconOnly = false) {
  const button = backupIconAction(action, id, label, icon, style, iconOnly);
  button.setAttribute("aria-label", accessibleName);
  button.title = accessibleName;
  return button;
}

function backupTargetLastTest(item) {
  // Editing a destination clears its outcome; an old time without an outcome
  // describes the previous configuration, not this one.
  if (!item.last_test_at || !item.last_test_outcome) {
    return element("span", { className: "backup-test-result muted", text: t("Never") });
  }
  const children = [];
  if (item.last_test_outcome === "success") {
    children.push(backupSvgIcon("check", "backup-test-check"));
  } else if (item.last_test_outcome === "failed") {
    children.push(element("span", { className: "backup-test-failed", text: "!" }));
  }
  children.push(element("span", { text: formatTime(item.last_test_at) }));
  return element("span", { className: "backup-test-result" }, children);
}

function badge(label, style = "") {
  return element("span", { className: `badge ${style}`.trim(), text: label });
}

function initials(name) {
  return String(name || "N").trim().slice(0, 1).toUpperCase() || "N";
}

function avatarElement(user, large = false) {
  if (user && user.avatar_data) {
    return element("img", {
      className: `avatar avatar-image${large ? " large" : ""}`,
      attributes: { src: user.avatar_data, alt: t("{0} profile picture", user.username) },
    });
  }
  return element("span", {
    className: `avatar${large ? " large" : ""}`,
    text: initials(user && user.username),
    attributes: { "aria-hidden": "true" },
  });
}

function applyAvatar(id, user) {
  const current = byId(id);
  const replacement = avatarElement(user, current.classList.contains("large"));
  replacement.id = id;
  current.replaceWith(replacement);
  if (id === "account-avatar") {
    // Offer Remove only when there is a picture to remove.
    const remove = document.querySelector('[data-action="remove-avatar"]');
    if (remove) remove.hidden = !(user && user.avatar_data);
  }
}

class APIError extends Error {
  constructor(status, message, path = "", code = "", reference = "") {
    // Only the API's public client-error contract may supply validation feedback.
    const publicMessage = Number.isInteger(status) && status >= 400 && status < 500
      && typeof message === "string" && message.length <= 1024
      && !/[\x00-\x1f\x7f]/.test(message) ? message.trim()
        .replace(/\bbearer\s+[a-z0-9._~+/=-]+/gi, "Bearer <redacted>")
        .replace(/\b(authorization|api[_ -]?key|password|secret|session[_ -]?id|token)\b(["']?\s*[:=]\s*)(?:"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|[^\s,;)}\]]+)/gi, "$1$2<redacted>")
        .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1<redacted>@")
        .replace(/(https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/)[^\s/]+\/[^\s)\]}]+/gi, "$1<redacted>") : "";
    super(publicMessage || t("Request failed"));
    this.publicMessage = friendlyClientMessage(publicMessage);
    this.status = status;
    this.path = path;
    this.code = code;
    this.reference = reference;
  }
}

// A few server validation messages are short lower-case phrases; show them as
// sentences that say what to do. Every other message is shown unchanged.
const FRIENDLY_CLIENT_MESSAGES = [
  [/^invalid credentials$/i, () => t("The username or password is not correct. Check both and try again.")],
  [/^password must contain at least (\d+) characters$/i, (match) => t("The password must contain at least {0} characters. Choose a longer password.", formatNumber(match[1]))],
  [/^username is already configured$/i, () => t("That username is already in use. Choose another username.")],
  [/^(token|destination|secret|email group|email mailbox|backup target) name (?:is already configured|already exists)(?: for this owner)?$/i, (match) => ({
    token: t("An Event API token with this name already exists. Choose another name."),
    destination: t("A destination with this name already exists. Choose another name."),
    secret: t("A secret with this name already exists. Choose another name."),
    "email group": t("An Email Alerts group with this name already exists. Choose another name."),
    "email mailbox": t("A mailbox with this name already exists. Choose another name."),
    "backup target": t("A backup destination with this name already exists. Choose another name."),
  }[match[1].toLowerCase()])],
  [/^email rule name is already configured in this group$/i, () => t("A rule with this name already exists in this group. Choose another name.")],
  // The rule and its group belong to different users.
  [/^email rule and group must have the same owner$/i, () => t("A rule can only use a group you own. Add an Email Alert group of your own first.")],
];

// The sentences friendlyClientMessage has produced, already in the reader's
// language. APIError keeps one as its public message, and serverText sees it
// again: it is shown as it is, not taken for an untranslated server text
// (a wrong password once read "Die Anfrage konnte nicht abgeschlossen
// werden." in German).
const FRIENDLY_RESULTS = new Set();

function friendlyClientMessage(message) {
  const text = typeof message === "string" ? message : "";
  for (const [pattern, render] of FRIENDLY_CLIENT_MESSAGES) {
    const match = text.match(pattern);
    if (match) {
      const friendly = render(match);
      if (typeof friendly === "string" && friendly) FRIENDLY_RESULTS.add(friendly);
      return friendly;
    }
  }
  return text;
}

// Many server messages are short lower-case phrases ("destination name
// already exists for this owner"). Shown to the user, each reads as a
// sentence: a first word of lower-case letters gets a capital, and a closing
// full stop is added when there is none.
// A first word that is an identifier ("webui.public_url", "message_id")
// stays as it is.
function serverSentence(message) {
  const text = String(message ?? "").trim();
  if (!text) return text;
  const first = text.match(/^\p{Ll}[\p{Ll}'’-]*(?=[\s,:;]|$)/u);
  const capitalized = first ? text[0].toLocaleUpperCase() + text.slice(1) : text;
  if (/[.!?…。！？]["'”’»)]*$/u.test(capitalized)) return capitalized;
  const wide = typeof window !== "undefined" && ["ja", "zh"].includes(String(window.nowlertCatalogueLanguage || ""));
  return `${capitalized}${wide ? "。" : "."}`;
}

// A server message is shown translated, as a sentence; one with no
// translation in the chosen language is replaced by the caller's translated
// general message, and the original text goes to the browser console for
// diagnosis.
function serverText(message, fallback) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) return fallback;
  const friendly = friendlyClientMessage(text);
  if (friendly !== text) return friendly;
  if (FRIENDLY_RESULTS.has(text)) return text;
  if (!translatable(text)) {
    // i18n-extract: skip-start (console diagnostics)
    if (typeof console !== "undefined") console.warn("Nowlert: untranslated server message:", text);
    // i18n-extract: skip-end
    return fallback;
  }
  return serverSentence(t(text));
}

function uiErrorMessage(error, fallback = t("The request could not be completed.")) {
  // No answer at all: APIError keeps a public message only for a 4xx
  // answer, so these two are named by their code.
  if (error instanceof APIError && error.code === "timeout") return t("Nowlert did not answer in time. Try again.");
  if (error instanceof APIError && error.code === "network_error") return t("Nowlert is not reachable.");
  const message = error instanceof APIError && error.publicMessage ? error.publicMessage : "";
  return serverText(message, fallback);
}

function resourceErrorMessage(error) {
  const label = {
    destination_record_invalid: t("Destination"),
    route_record_invalid: t("Route"),
    integration_settings_unavailable: t("Integration settings"),
  }[error?.code] || t("This resource");
  const name = typeof error?.resource === "string" && error.resource.length <= 256
    && !/[\x00-\x1f\x7f]/.test(error.resource) ? ` "${error.resource}"` : "";
  return t("{0}{1} could not be loaded.", label, name);
}

const inflightGets = new Map();

const REQUEST_TIMEOUT_MS = 60_000;

// The Audit summary (/audit-events/summary), shared by the Audit log and the
// Dashboard: one request in flight at a time, kept for
// AUDIT_SUMMARY_TTL_MS, dropped when a change is saved (nowlert:changed) and
// fetched again when a listed event is newer than the summary counted.
const AUDIT_SUMMARY_TTL_MS = 60_000;
const auditSummaryShared = { user: null, loadedAt: 0, value: null, pending: null, pendingUser: null };
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("nowlert:changed", () => { auditSummaryShared.value = null; });
}
// until (whole Unix seconds) asks for the seven days that end then, the
// window of the Audit log list, so the tiles count the same events; the
// answer's window ({range, since, until, events}) comes with the summary.
function loadAuditSummary({ force = false, newestListedId = 0, until = null } = {}) {
  const user = state.user?.id || null;
  const cached = auditSummaryShared.value;
  const fresh = cached
    && auditSummaryShared.user === user
    && Date.now() - auditSummaryShared.loadedAt < AUDIT_SUMMARY_TTL_MS
    && (until == null || Number(cached.window?.until) === Number(until))
    && (cached.newest_id == null || Number(newestListedId || 0) <= Number(cached.newest_id));
  if (!force && fresh) return Promise.resolve(structuredClone(cached));
  if (!force && auditSummaryShared.pending && auditSummaryShared.pendingUser === user) {
    return auditSummaryShared.pending.then((value) => (value ? structuredClone(value) : value));
  }
  const path = until == null ? "/audit-events/summary" : `/audit-events/summary?until=${encodeURIComponent(String(Math.floor(Number(until))))}`;
  const pending = request(path).then((response) => {
    const value = response?.summary ? { ...response.summary, window: response.window || null } : null;
    if (auditSummaryShared.pending === pending && value) {
      Object.assign(auditSummaryShared, { user, loadedAt: Date.now(), value });
    }
    return value;
  }).finally(() => {
    if (auditSummaryShared.pending === pending) {
      auditSummaryShared.pending = null;
      auditSummaryShared.pendingUser = null;
    }
  });
  auditSummaryShared.pending = pending;
  auditSummaryShared.pendingUser = user;
  return pending.then((value) => (value ? structuredClone(value) : value));
}

async function request(path, options = {}) {
  // Several panels load the same data when a page opens; plain GETs that are
  // already in flight share one call and each caller gets its own copy.
  const plainGet = Object.keys(options).every((key) => key === "method")
    && String(options.method || "GET").toUpperCase() === "GET";
  if (!plainGet) return sendRequest(path, options);
  let pending = inflightGets.get(path);
  if (!pending) {
    pending = sendRequest(path, options).finally(() => {
      // An account change may have dropped it and started another.
      if (inflightGets.get(path) === pending) inflightGets.delete(path);
    });
    inflightGets.set(path, pending);
  }
  const payload = await pending;
  return payload === null ? null : structuredClone(payload);
}

async function sendRequest(path, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const headers = { Accept: "application/json" };
  let body;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  if (!SAFE_METHODS.has(method)) {
    const csrf = state.csrf;
    if (csrf) headers["X-CSRF-Token"] = csrf;
  }
  // A read gives up after REQUEST_TIMEOUT_MS, so a request that never
  // answers cannot leave every later identical read (they share one call,
  // request() above) waiting with it. It is far above any read's
  // normal time, an all-time Audit search on a very large log included.
  // Changes (backups, restores) have no limit.
  const abort = method === "GET" && typeof AbortController === "function" ? new AbortController() : null;
  const timer = abort ? setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS) : null;
  let response;
  try {
    response = await fetch(`${API}${path}`, {
      method,
      headers,
      body,
      credentials: "same-origin",
      cache: "no-store",
      ...(abort ? { signal: abort.signal } : {}),
    });
  } catch (_error) {
    if (abort?.signal.aborted) {
      throw new APIError(0, t("Nowlert did not answer in time. Try again."), path, "timeout");
    }
    throw new APIError(0, "Nowlert is not reachable.", path, "network_error");
  } finally {
    if (timer) clearTimeout(timer);
  }
  const raw = await response.text();
  let payload = null;
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch (_error) {
      throw new APIError(response.status, "The server returned an invalid response.", path, "invalid_response");
    }
  }
  if (!response.ok) {
    const error = new APIError(
      response.status,
      payload && payload.error,
      path,
      payload && payload.code,
      payload && payload.reference,
    );
    if (response.status === 503 && error.code === "database_busy") {
      // The database stayed locked past the server's wait (heavy disk I/O).
      // A read is tried once more after Retry-After; otherwise, and if
      // it is still busy, say so: APIError carries no text of a 5xx answer.
      if (method === "GET" && options._busyRetry !== true) {
        const seconds = Math.min(5, Math.max(1, Number(response.headers.get("Retry-After")) || 5));
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
        return sendRequest(path, { ...options, _busyRetry: true });
      }
      error.publicMessage = "Nowlert is busy right now. Try again in a moment.";
    }
    if (
      response.status === 401
      && state.user
      && path !== "/session"
      && options.reauthenticate !== false
      && options._reauthRetry !== true
    ) {
      const restored = await requireReauthentication();
      if (restored) {
        return request(path, { ...options, _reauthRetry: true });
      }
    }
    throw error;
  }
  // A change went through: pages that keep a short-lived copy of server
  // totals (the Audit summary) drop it.
  if (!SAFE_METHODS.has(method) && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent("nowlert:changed", { detail: { path, method } }));
  }
  return payload;
}

function showError(id, error) {
  const item = byId(id);
  item.textContent = uiErrorMessage(error);
  item.hidden = false;
}

function showValidationError(id, message) {
  const item = byId(id);
  item.textContent = message;
  item.hidden = false;
}

function clearError(id) {
  const item = byId(id);
  item.textContent = "";
  item.hidden = true;
}

// duration: how long the message stays, in milliseconds.
function toast(message, style = "", duration = 4200) {
  const item = element("div", { className: `toast ${style}`.trim(), text: message });
  const dialog = document.querySelector("dialog[open]");
  item.setAttribute("role", style === "error" ? "alert" : "status");
  (dialog || byId("toast-region")).append(item);
  window.setTimeout(() => item.remove(), duration);
}

// A destination save that changed the delivery target (a webhook URL, an
// email server, port or security) turns off an administrator's
// private-network approval; the answer then has
// private_network_approval_withdrawn: true and a notice. Returns the notice
// translated, or "" when nothing was withdrawn.
function destinationSaveNotice(response) {
  if (response?.private_network_approval_withdrawn !== true) return "";
  const general = t("Private-network delivery was turned off because the delivery target changed; an administrator must approve it again.");
  return serverText(response.notice, general);
}

// The confirmation after a destination save, followed by the withdrawal
// notice when there is one; the notice stays longer and is announced.
function toastDestinationSave(response, message, style = "") {
  toast(message, style);
  const notice = destinationSaveNotice(response);
  if (notice) toast(notice, "warning private-network-withdrawn", 12000);
}

function empty(container, title, copy) {
  container.replaceChildren(
    element("div", { className: "empty-state" }, [
      element("strong", { text: title }),
      element("span", { text: copy }),
    ]),
  );
}

// A number in the installation language ("3.402" in German, "3 402" in
// Russian), like dates and times; toLocaleString() without a locale used the
// browser's language instead.
function formatNumber(value, options = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value ?? "");
  return new Intl.NumberFormat(state.preferences?.language || "en-GB", options).format(number);
}

// A percentage (0-100) in the installation language, with the language's
// sign and spacing: "97,5 %" in French or German, "%97,5" in Turkish,
// "97.5%" in English.
function formatPercent(value, digits = 1) {
  const number = Number(value);
  if (value === null || value === undefined || !Number.isFinite(number)) return "—";
  return formatNumber(number / 100, { style: "percent", maximumFractionDigits: digits });
}

function formatTime(value) {
  if (value === null || value === undefined || value === "") return t("Never");
  const number = Number(value);
  const date = new Date(number < 10_000_000_000 ? number * 1000 : number);
  if (Number.isNaN(date.getTime())) return t("Unknown");
  return englishMonthAbbreviation(new Intl.DateTimeFormat(state.preferences.language || "en-GB", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: state.preferences.time_format === "12",
    timeZone: state.preferences.timezone || "Europe/Lisbon",
  }).format(date));
}

// British English abbreviates September as "Sept" but every other month in
// three letters; Nowlert uses "Sep" so dates line up.
function englishMonthAbbreviation(text) {
  return /^en/i.test(state.preferences?.language || "en-GB") ? String(text).replace(/\bSept\b/g, "Sep") : text;
}

// The title of a delivered event: the device or host, then the event name.
// Some integrations already start the event name with the device ("api |
// Deploy passed"), and some repeat a part ("api | api | Deploy passed"): the
// title shows each part once.
function deliveryEventTitle(item, separator = " | ", fallback = t("Untitled event")) {
  const parts = [];
  const device = String(item?.device_name || "").trim();
  if (device) parts.push(device);
  for (const part of String(item?.event_name || item?.title || "").split(/\s+\|\s+/)) {
    const text = part.trim();
    if (text && text !== parts[parts.length - 1]) parts.push(text);
  }
  if (!parts.length) return fallback;
  if (!device || parts.length === 1) return parts.join(" | ");
  return `${parts[0]}${separator}${parts.slice(1).join(" | ")}`;
}

// The destination a delivery went to, by name when this account can see it.
function deliveryDestinationName(item) {
  const id = String(item?.destination_id || "");
  if (!id) return "";
  const destination = (state.destinations || []).find((candidate) => candidate.id === id);
  return String(destination?.name || item?.destination_name || "");
}

function relativeTime(value) {
  if (!value) return t("Never");
  const seconds = Number(value) < 10_000_000_000 ? Number(value) : Number(value) / 1000;
  const delta = Math.round(seconds - Date.now() / 1000);
  const formatter = new Intl.RelativeTimeFormat(state.preferences.language || "en-GB", { numeric: "auto" });
  const absolute = Math.abs(delta);
  if (absolute < 60) return formatter.format(delta, "second");
  if (absolute < 3600) return formatter.format(Math.round(delta / 60), "minute");
  if (absolute < 86400) return formatter.format(Math.round(delta / 3600), "hour");
  return formatter.format(Math.round(delta / 86400), "day");
}

function isAdmin() {
  return state.user && state.user.role === "admin";
}

function ownResource(item) {
  if (!item || !state.user) return false;
  if (typeof item.owned === "boolean") return item.owned;
  return String(item.owner_user_id || "") === String(state.user.id || "");
}

function canManageRoutingDestination(item) {
  return isAdmin() || ownResource(item) || item?.can_edit_destination === true;
}

function ensureSessionResilienceUi() {
  if (byId("session-warning") && byId("reauth-dialog")) return;

  const warning = element("div", {
    className: "session-warning",
    attributes: { id: "session-warning", role: "status", "aria-live": "polite" },
    hidden: true,
  }, [
    element("span", { attributes: { id: "session-warning-copy" }, text: t("Session expires soon.") }),
    element("button", {
      className: "button small primary",
      text: t("Stay signed in"),
      type: "button",
      attributes: { id: "session-stay-signed-in" },
    }),
  ]);

  // Keep the password field out of the browser top layer. Password-manager
  // inline menus use their own popover/top-layer UI and Chromium can disable
  // them when they are nested inside a native <dialog>.
  const dialog = element("div", {
    className: "session-reauth-overlay",
    attributes: {
      id: "reauth-dialog",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "reauth-title",
    },
    hidden: true,
  });
  const panel = element("div", {
    className: "modal small-modal session-reauth-modal",
  });
  const form = element("form", { attributes: { id: "reauth-form" } }, [
    element("div", { className: "modal-heading" }, [
      element("div", {}, [
        element("h2", { attributes: { id: "reauth-title" }, text: t("Session expired") }),
        element("p", {
          className: "session-reauth-copy",
          attributes: { id: "reauth-copy" },
          text: t("Your work is still here. Sign in again to continue."),
        }),
      ]),
    ]),
    element("label", {}, [
      element("span", { text: t("Account") }),
      element("input", {
        type: "text",
        disabled: true,
        attributes: { id: "reauth-username", autocomplete: "username" },
      }),
    ]),
    element("label", {}, [
      element("span", { text: t("Password") }),
      element("input", {
        type: "password",
        attributes: {
          id: "reauth-password",
          autocomplete: "current-password",
          required: "",
        },
      }),
    ]),
    element("label", {
      attributes: { id: "reauth-otp-field" },
      hidden: true,
    }, [
      element("span", { text: t("Authenticator or recovery code") }),
      element("input", {
        type: "text",
        attributes: {
          id: "reauth-otp",
          autocomplete: "one-time-code",
          maxlength: "39",
        },
      }),
    ]),
    element("p", {
      className: "form-error",
      attributes: { id: "reauth-error", role: "alert" },
      hidden: true,
    }),
    element("div", { className: "modal-actions" }, [
      element("button", {
        className: "button secondary",
        text: t("Sign out"),
        type: "button",
        attributes: { id: "reauth-signout" },
      }),
      element("button", {
        className: "button primary",
        text: t("Continue"),
        type: "submit",
        attributes: { id: "reauth-submit" },
      }),
    ]),
  ]);
  panel.append(form);
  dialog.append(panel);
  document.body.append(warning, dialog);
}

function effectiveSessionExpiry() {
  const idle = Number(state.sessionIdleExpiresAt || 0);
  const absolute = Number(state.sessionExpiresAt || 0);
  if (idle && absolute) return Math.min(idle, absolute);
  return idle || absolute || 0;
}

function renderSessionExpiryLabel() {
  const label = byId("account-session");
  if (!label) return;
  const idle = state.sessionIdleExpiresAt || state.sessionExpiresAt;
  if (!idle) {
    label.textContent = t("Session inactive");
    return;
  }
  if (state.sessionExpiresAt && Number(state.sessionExpiresAt) !== Number(idle)) {
    label.textContent = t("Idle timeout {0} · maximum {1}", formatTime(idle), formatTime(state.sessionExpiresAt));
    return;
  }
  label.textContent = t("Session expires {0}", formatTime(idle));
}

function applySessionMetadata(session) {
  if (!session) return;
  if (session.user) state.user = session.user;
  if (session.expires_at) state.sessionExpiresAt = session.expires_at;
  if (Object.hasOwn(session, "deployment_environment")) state.deploymentEnvironment = session.deployment_environment;
  state.sessionIdleExpiresAt = session.idle_expires_at || session.expires_at || state.sessionIdleExpiresAt;
  if (session.csrf_token) {
    state.csrf = session.csrf_token;
  }
  state.lastSessionKeepaliveAt = Date.now();
  renderSessionExpiryLabel();
  updateSessionWarning();
}

function finishReauthentication(result) {
  const dialog = byId("reauth-dialog");
  if (dialog) dialog.hidden = true;
  if (!document.querySelector(".email-editor-overlay:not([hidden])")) {
    byId("app-shell")?.removeAttribute("inert");
  }
  document.body.classList.remove("session-reauth-open");
  const resolve = reauthResolve;
  reauthResolve = null;
  reauthPromise = null;
  reauthUserId = "";
  resolve?.(result);
}

async function submitReauthentication(event) {
  event.preventDefault();
  if (!state.user || !reauthPromise) return;
  const submit = byId("reauth-submit");
  const error = byId("reauth-error");
  const otpField = byId("reauth-otp-field");
  const expectedUserId = reauthUserId;
  submit.disabled = true;
  error.hidden = true;
  error.textContent = "";
  try {
    const body = {
      username: state.user.username,
      password: byId("reauth-password").value,
    };
    if (!otpField.hidden) body.otp = byId("reauth-otp").value.trim();
    const session = await request("/session", {
      method: "POST",
      body,
      reauthenticate: false,
    });
    if (String(session.user?.id || "") !== String(expectedUserId || "")) {
      try {
        await request("/session", { method: "DELETE", reauthenticate: false });
      } catch (_error) {
      }
      throw new APIError(400, "The signed-in account changed. Sign out and sign in again.");
    }
    applySessionMetadata(session);
    finishReauthentication(true);
  } catch (reauthError) {
    if (reauthError instanceof APIError && ["mfa_required", "mfa_invalid"].includes(reauthError.code)) {
      otpField.hidden = false;
      error.textContent = reauthError.code === "mfa_required"
        ? t("Enter your authenticator or recovery code to continue.")
        : t("The authenticator or recovery code is invalid.");
      error.hidden = false;
      byId("reauth-otp").focus();
      return;
    }
    error.textContent = uiErrorMessage(reauthError, t("Sign-in failed."));
    error.hidden = false;
  } finally {
    submit.disabled = false;
  }
}

function requireReauthentication(message = t("Your session expired. Sign in again to continue without losing your work.")) {
  if (!state.user) return Promise.resolve(false);
  if (reauthPromise) return reauthPromise;
  ensureSessionResilienceUi();
  reauthUserId = String(state.user.id || "");
  byId("reauth-title").textContent = t("Session expired");
  byId("reauth-copy").textContent = message;
  byId("reauth-username").value = state.user.username || "";
  byId("reauth-password").value = "";
  byId("reauth-otp").value = "";
  byId("reauth-otp-field").hidden = true;
  byId("reauth-error").hidden = true;
  byId("session-warning").hidden = true;
  reauthPromise = new Promise((resolve) => {
    reauthResolve = resolve;
  });
  const dialog = byId("reauth-dialog");
  dialog.hidden = false;
  byId("app-shell")?.setAttribute("inert", "");
  document.body.classList.add("session-reauth-open");
  window.setTimeout(() => byId("reauth-password")?.focus(), 0);
  return reauthPromise;
}

async function refreshSession({ promptOnExpiry = true } = {}) {
  if (!state.user) return false;
  try {
    const session = await request("/session", { reauthenticate: false });
    applySessionMetadata(session);
    return true;
  } catch (error) {
    if (error instanceof APIError && error.status === 401 && state.user && promptOnExpiry) {
      return requireReauthentication();
    }
    return false;
  }
}

function updateSessionWarning() {
  ensureSessionResilienceUi();
  const warning = byId("session-warning");
  if (!state.user || document.visibilityState === "hidden") {
    warning.hidden = true;
    return;
  }
  const expiry = effectiveSessionExpiry();
  if (!expiry) {
    warning.hidden = true;
    return;
  }
  const remaining = expiry * 1000 - Date.now();
  if (remaining <= 0) {
    warning.hidden = true;
    void requireReauthentication();
    return;
  }
  if (remaining <= SESSION_IDLE_WARNING_MS) {
    const minutes = Math.max(1, Math.ceil(remaining / 60000));
    byId("session-warning-copy").textContent = countText("Session expires in about {0} minute.|Session expires in about {0} minutes.", minutes);
    warning.hidden = false;
    return;
  }
  warning.hidden = true;
}

function noteSessionActivity() {
  if (!state.user || document.visibilityState === "hidden" || reauthPromise) return;
  if (Date.now() - Number(state.lastSessionKeepaliveAt || 0) < SESSION_KEEPALIVE_MIN_INTERVAL_MS) return;
  if (sessionActivityTimer !== null) return;
  sessionActivityTimer = window.setTimeout(() => {
    sessionActivityTimer = null;
    void refreshSession();
  }, SESSION_ACTIVITY_DEBOUNCE_MS);
}

function expireSession(options = {}) {
  state.sessionGeneration += 1;
  closeMfaDialog();
  // Every account's data goes with the session (user, csrf, the session
  // times, the loaded lists), here and in each page.
  resetAccountState();
  window.clearTimeout(sessionActivityTimer);
  sessionActivityTimer = null;
  const warning = byId("session-warning");
  if (warning) warning.hidden = true;
  if (reauthPromise) finishReauthentication(false);
  byId("app-shell").hidden = true;
  byId("bootstrap-view").hidden = true;
  byId("login-view").hidden = false;
  byId("login-password").value = "";
  byId("login-password").type = "password";
  const mfaField = byId("login-mfa-field");
  if (mfaField) mfaField.hidden = true;
  if (byId("login-otp")) byId("login-otp").value = "";
  const passwordToggle = byId("login-password-toggle");
  if (passwordToggle) {
    passwordToggle.setAttribute("aria-pressed", "false");
    passwordToggle.setAttribute("aria-label", t("Show password"));
    passwordToggle.title = t("Show password");
    passwordToggle.classList.remove("is-visible");
  }
  byId("login-error").hidden = true;
  byId("login-username").focus();
  return options;
}

function showBootstrap(status) {
  state.user = null;
  state.csrf = "";
  byId("app-shell").hidden = true;
  byId("login-view").hidden = true;
  byId("bootstrap-view").hidden = false;
  const fragment = window.location.hash.slice(1);
  if (fragment.startsWith("setup=")) {
    byId("bootstrap-token").value = decodeURIComponent(fragment.slice(6));
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  byId("bootstrap-expiry").textContent = status.expires_at
    ? t("This setup token expires {0}.", formatTime(status.expires_at))
    : t("The setup token has expired. Restart Nowlert to rotate it, then check the new container output.");
  (byId("bootstrap-token").value ? byId("bootstrap-username") : byId("bootstrap-token")).focus();
}

function requestedAppView() {
  const requested = window.location.hash.slice(1);
  if (
    VIEW_TITLES[requested]
    && (!["users", "inputs", "backups", "data", "audit"].includes(requested) || isAdmin())
  ) {
    return requested;
  }
  return VIEW_TITLES[state.currentView] ? state.currentView : "dashboard";
}

function showApp(session) {
  state.sessionGeneration += 1;
  state.user = session.user;
  applySessionMetadata(session);
  byId("login-view").hidden = true;
  if (byId("audit-nav")) byId("audit-nav").hidden = !isAdmin();
  if (byId("users-nav")) byId("users-nav").hidden = !isAdmin();
  if (byId("filtering-nav")) byId("filtering-nav").hidden = false;
  if (byId("settings-nav")) byId("settings-nav").hidden = false;
  if (byId("inputs-nav")) byId("inputs-nav").hidden = !isAdmin();
  if (byId("backups-nav")) byId("backups-nav").hidden = !isAdmin();
  if (byId("data-nav")) byId("data-nav").hidden = !isAdmin();
  byId("add-destination-button").hidden = !isAdmin();
  const name = state.user.username;
  const admin = isAdmin();
  for (const id of ["profile-avatar", "account-avatar"]) applyAvatar(id, state.user);
  for (const id of ["profile-name", "account-name"]) byId(id).textContent = name;

  const profileRole = byId("profile-role");
  profileRole.textContent = admin ? t("Administrator") : t("User");
  delete profileRole.dataset.i18nSource;

  const accountRole = byId("account-role");
  accountRole.textContent = admin ? t("Administrator") : t("User");
  delete accountRole.dataset.i18nSource;
  renderSessionExpiryLabel();

  // Restore the requested page before the authenticated shell is revealed.
  // Routing Flow and Filtering wrappers synchronously hydrate their cached
  // snapshots during navigate(), so F5 never paints an empty Dashboard first.
  navigate(requestedAppView(), "replace");
  if (
    state.backupSettings
    || state.backups.length
    || state.externalBackups.length
  ) {
    renderAll();
  }
  byId("app-shell").hidden = false;
}

// The start-up requests could not be answered (Nowlert unreachable, or the
// database locked for longer than the server and a retry wait): a screen
// with the reason and a Reload button.
function showBootError(error) {
  for (const id of ["app-shell", "bootstrap-view", "login-view"]) {
    const view = byId(id);
    if (view) view.hidden = true;
  }
  let screen = byId("boot-error-view");
  if (!screen) {
    const reload = element("button", { className: "button primary", type: "button", text: t("Reload") });
    reload.addEventListener("click", () => window.location.reload());
    screen = element("section", {
      className: "login-view boot-error-view",
      attributes: { id: "boot-error-view", "aria-labelledby": "boot-error-title" },
    }, [
      element("div", { className: "login-card boot-error-card" }, [
        element("h1", { text: t("Nowlert could not start"), attributes: { id: "boot-error-title" } }),
        element("p", { className: "boot-error-message", attributes: { role: "alert" } }),
        element("p", { className: "field-help boot-error-help" }),
        reload,
      ]),
    ]);
    document.body.append(screen);
  }
  // Couldn't reach Nowlert, or Nowlert answered with an error: different
  // causes, different words.
  const unreachable = !(error instanceof APIError) || error.status === 0;
  let message;
  if (unreachable) {
    message = t("Nowlert is not reachable.");
  } else if (error.code === "database_busy") {
    message = uiErrorMessage(error);
  } else if (error.reference) {
    message = t("Nowlert answered with an error while starting. Try again, or check the server log (reference {0}).", error.reference);
  } else {
    message = t("Nowlert answered with an error while starting. Try again, or check the server log.");
  }
  screen.querySelector(".boot-error-message").textContent = message;
  screen.querySelector(".boot-error-help").textContent = unreachable
    ? t("Check that Nowlert is running, then reload the page.")
    : "";
  screen.querySelector(".boot-error-help").hidden = !unreachable;
  screen.hidden = false;
}

// Administrators can see what everyone sees when the database stays busy or
// the start-up requests fail. The server's previews (GET, administrators
// only, recorded in the Audit log) answer exactly like a busy database (503
// database_busy, Retry-After: 1) but hold no lock, so nobody else is
// affected. The answer goes through request() like any other read: one
// retry, then the busy message or the "could not start" screen.
const DIAGNOSTICS_PREVIEW_PATHS = {
  busy: "/diagnostics/busy-preview",
  startup: "/diagnostics/startup-preview",
};

// Runs one preview; button (optional) is disabled while it waits. The
// result says what was shown: "busy", "startup" or "error".
async function runDiagnosticsPreview(kind, button = null) {
  const path = DIAGNOSTICS_PREVIEW_PATHS[kind];
  if (!path) return "error";
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  }
  try {
    await request(path);
    // Any other answer is not the preview (a server without it).
    toast(t("The preview could not be shown."), "error");
    return "error";
  } catch (error) {
    if (error instanceof APIError && error.status === 503 && error.code === "database_busy") {
      if (kind === "startup") {
        showBootError(error);
        byId("boot-error-view")?.querySelector("button")?.focus();
        return "startup";
      }
      toast(uiErrorMessage(error), "error");
      return "busy";
    }
    toast(error instanceof APIError && error.status === 403
      ? t("Only an administrator can open these previews.")
      : uiErrorMessage(error, t("The preview could not be shown.")), "error");
    return "error";
  } finally {
    if (button) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  }
}

// The Message previews block of the Audit log's health panel, for an
// administrator only (null for anyone else).
function diagnosticsPreviewSection() {
  if (!isAdmin()) return null;
  const button = (kind, label) => {
    const item = element("button", {
      className: "button small secondary diagnostics-preview-button",
      type: "button",
      text: label,
      dataset: { diagnosticsPreview: kind },
    });
    item.addEventListener("click", () => runDiagnosticsPreview(kind, item));
    return item;
  };
  return element("section", {
    className: "diagnostics-preview",
    attributes: { "aria-labelledby": "diagnostics-preview-title" },
  }, [
    element("strong", { className: "diagnostics-preview-title", text: t("Message previews"), attributes: { id: "diagnostics-preview-title" } }),
    element("small", {
      className: "diagnostics-preview-help",
      text: t("See what people see when Nowlert is busy or cannot start. Nothing changes, and each preview is recorded in the Audit log. The start-up screen stays until you press Reload."),
    }),
    element("div", { className: "diagnostics-preview-actions" }, [
      button("busy", t("Busy message")),
      button("startup", t("Start-up screen")),
    ]),
  ]);
}

async function restoreSession(prefetchedSession = null) {
  let session;
  try {
    if (prefetchedSession) session = await prefetchedSession;
    else session = await request("/session");
  } catch (error) {
    if (error instanceof APIError && error.status === 401) {
      expireSession({ preserveCache: true });
      return;
    }
    if (error instanceof APIError && error.status === 429) {
      byId("login-error").textContent = t("Nowlert is temporarily rate limited. Retrying…");
      byId("login-error").hidden = false;
      window.setTimeout(() => restoreSession(), 1500);
      return;
    }
    if (!(error instanceof APIError) || error.status !== 404) {
      // Neither the sign-in screen nor the workspace is shown yet: say so on
      // a screen of its own, never a blank page.
      showBootError(error);
    }
    return;
  }
  showApp(session);
  try {
    await loadWorkspace();
  } catch (error) {
    if (!(error instanceof APIError) || error.status !== 401) {
      state.workspaceErrors = [{
        component: t("Workspace"),
        message: uiErrorMessage(error, t("Request failed")),
      }];
      renderWorkspaceErrors();
    }
  }
}

function toggleLoginPasswordVisibility() {
  const input = byId("login-password");
  const button = byId("login-password-toggle");
  if (!input || !button) return;
  const visible = input.type === "password";
  input.type = visible ? "text" : "password";
  button.setAttribute("aria-pressed", String(visible));
  button.setAttribute("aria-label", visible ? t("Hide password") : t("Show password"));
  button.title = visible ? t("Hide password") : t("Show password");
  button.classList.toggle("is-visible", visible);
}

async function login(event) {
  event.preventDefault();
  clearError("login-error");
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    const mfaField = byId("login-mfa-field");
    const body = {
      username: byId("login-username").value.trim(),
      password: byId("login-password").value,
    };
    if (mfaField && !mfaField.hidden) body.otp = byId("login-otp").value.trim();
    const session = await request("/session", {
      method: "POST",
      body,
    });
    if (mfaField) mfaField.hidden = true;
    if (byId("login-otp")) byId("login-otp").value = "";
    // Nothing of an earlier account in this tab is shown to this one.
    resetAccountState();
    showApp(session);
    await loadWorkspace();
    // The first sign-in of an account: its password may be one an
    // administrator chose, which Nowlert never asks to change.
    const user = session?.user || {};
    if (user.first_login_at && user.first_login_at === user.last_login_at) {
      toast(t("Welcome to Nowlert. If an administrator chose your password, change it now under Security → Change password."), "first-sign-in-notice", 20000);
    }
  } catch (error) {
    if (error instanceof APIError && error.code === "mfa_required") {
      const mfaField = byId("login-mfa-field");
      if (mfaField) mfaField.hidden = false;
      clearError("login-error");
      byId("login-otp")?.focus();
      return;
    }
    showError("login-error", error);
  } finally {
    if (submit) submit.disabled = false;
  }
}

function mfaDigitInputs() {
  return [...document.querySelectorAll("[data-mfa-digit]")];
}

let mfaDialogVersion = 0;

function syncMfaCodeDigits() {
  const code = mfaDigitInputs().map((input) => input.value).join("");
  const hidden = byId("mfa-enable-code");
  if (hidden) hidden.value = code;
  return code;
}

function resetMfaCodeDigits() {
  for (const input of mfaDigitInputs()) input.value = "";
  const hidden = byId("mfa-enable-code");
  if (hidden) hidden.value = "";
}

function handleMfaDigitInput(event) {
  const input = event.currentTarget;
  const digits = mfaDigitInputs();
  const index = digits.indexOf(input);
  const value = String(input.value || "").replace(/\D/g, "");
  if (value.length > 1 && index >= 0) {
    value.slice(0, digits.length - index).split("").forEach((digit, offset) => {
      digits[index + offset].value = digit;
    });
    syncMfaCodeDigits();
    digits[Math.min(digits.length - 1, index + value.length - 1)]?.focus();
    return;
  }
  input.value = value.slice(-1);
  syncMfaCodeDigits();
  if (input.value && index >= 0 && index < digits.length - 1) {
    digits[index + 1].focus();
    digits[index + 1].select();
  }
}

function handleMfaDigitKeydown(event) {
  const input = event.currentTarget;
  const digits = mfaDigitInputs();
  const index = digits.indexOf(input);
  if (event.key === "Backspace" && !input.value && index > 0) {
    digits[index - 1].focus();
    digits[index - 1].select();
  } else if (event.key === "ArrowLeft" && index > 0) {
    event.preventDefault();
    digits[index - 1].focus();
  } else if (event.key === "ArrowRight" && index >= 0 && index < digits.length - 1) {
    event.preventDefault();
    digits[index + 1].focus();
  }
}

function handleMfaDigitPaste(event) {
  const value = String(event.clipboardData?.getData("text") || "").replace(/\D/g, "").slice(0, 6);
  if (!value) return;
  event.preventDefault();
  const digits = mfaDigitInputs();
  digits.forEach((input, index) => { input.value = value[index] || ""; });
  syncMfaCodeDigits();
  const target = digits[Math.min(value.length, digits.length) - 1];
  target?.focus();
}

async function startMfaSetup() {
  const version = mfaDialogVersion;
  const userId = state.user?.id;
  clearError("mfa-enable-error");
  const response = await request("/account/mfa/setup", {
    method: "POST",
    body: {},
  });
  if (version !== mfaDialogVersion || !byId("mfa-dialog")?.open || state.user?.id !== userId) return response;
  byId("mfa-secret-value").textContent = response.secret || "";
  const qr = byId("mfa-qr-code");
  if (qr) {
    qr.src = response.qr_code || "";
    qr.hidden = !response.qr_code;
  }
  resetMfaCodeDigits();
  return response;
}

async function openMfaDialog() {
  const dialog = byId("mfa-dialog");
  const setup = byId("mfa-setup-panel");
  const disable = byId("mfa-disable-panel");
  const summary = byId("mfa-dialog-summary");
  const detail = byId("mfa-dialog-detail");
  if (!dialog || !setup || !disable) return;
  mfaDialogVersion += 1;
  clearMfaCredentials();
  clearError("mfa-enable-error");
  clearError("mfa-disable-error");
  clearError("mfa-recovery-error");

  const enabled = Boolean(state.user?.mfa_enabled);
  setup.hidden = enabled;
  disable.hidden = !enabled;
  dialog.classList.toggle("is-disable-mode", enabled);

  if (summary) {
    summary.textContent = enabled
      ? t("Confirm your current password and authenticator code to disable MFA.")
      : t("Set up an authenticator app to add an extra layer of security to your account.");
  }
  if (detail) {
    detail.hidden = enabled;
    detail.textContent = t("Scan the QR code or use the setup key below, then enter the 6-digit code from your app.");
  }

  if (enabled) {
    byId("mfa-disable-password").value = "";
    byId("mfa-disable-code").value = "";
    if (!dialog.open) dialog.showModal();
    byId("mfa-disable-password").focus();
    return;
  }

  if (!dialog.open) dialog.showModal();
  try {
    await startMfaSetup();
    mfaDigitInputs()[0]?.focus();
  } catch (error) {
    showError("mfa-enable-error", error);
  }
}

function clearMfaCredentials() {
  resetMfaCodeDigits();
  for (const id of ["mfa-disable-password", "mfa-disable-code", "mfa-recovery-password", "mfa-recovery-code", "mfa-recovery-codes"]) {
    if (byId(id)) byId(id).value = "";
  }
  const recoveryPanel = byId("mfa-recovery-panel");
  if (recoveryPanel) recoveryPanel.hidden = true;
  const secret = byId("mfa-secret-value");
  if (secret) secret.textContent = "";
  const qr = byId("mfa-qr-code");
  if (qr) {
    qr.removeAttribute("src");
    qr.hidden = true;
  }
}

function closeMfaDialog() {
  mfaDialogVersion += 1;
  const dialog = byId("mfa-dialog");
  if (dialog) dialog.classList.remove("is-disable-mode");
  clearMfaCredentials();
  if (dialog?.open) dialog.close();
}

function showMfaRecoveryCodes(codes, version) {
  const dialog = byId("mfa-dialog");
  if (version !== mfaDialogVersion || !dialog?.open) return;
  clearMfaCredentials();
  byId("mfa-setup-panel").hidden = true;
  byId("mfa-disable-panel").hidden = true;
  dialog.classList.remove("is-disable-mode");
  byId("mfa-dialog-summary").textContent = t("Multi-factor authentication is enabled. Save your recovery codes now.");
  byId("mfa-dialog-detail").hidden = true;
  byId("mfa-recovery-codes").value = codes.join("\n");
  byId("mfa-recovery-panel").hidden = false;
  byId("mfa-recovery-codes").focus();
}

async function regenerateMfaRecoveryCodes(event) {
  event.preventDefault();
  clearError("mfa-recovery-error");
  const version = mfaDialogVersion;
  const userId = state.user?.id;
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    const response = await request("/account/mfa/recovery-codes", {
      method: "POST",
      body: {
        password: byId("mfa-recovery-password").value,
        code: byId("mfa-recovery-code").value.trim(),
      },
    });
    if (state.user?.id !== userId) return;
    showMfaRecoveryCodes(response.recovery_codes, version);
  } catch (error) {
    if (version === mfaDialogVersion) showError("mfa-recovery-error", error);
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function confirmMfaSetup(event) {
  event.preventDefault();
  clearError("mfa-enable-error");
  const code = syncMfaCodeDigits();
  if (!/^\d{6}$/.test(code)) {
    showValidationError("mfa-enable-error", t("Enter the complete six-digit authenticator code."));
    mfaDigitInputs().find((input) => !input.value)?.focus();
    return;
  }
  const submit = event.submitter;
  const version = mfaDialogVersion;
  const userId = state.user?.id;
  if (submit) submit.disabled = true;
  try {
    const response = await request("/account/mfa", {
      method: "PUT",
      body: { code },
    });
    if (state.user?.id !== userId) return;
    state.user = response.user;
    showMfaRecoveryCodes(response.recovery_codes, version);
    document.dispatchEvent(new Event("nowlert:account-updated"));
    toast(t("Multi-factor authentication enabled."));
  } catch (error) {
    showError("mfa-enable-error", error);
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function disableMfa(event) {
  event.preventDefault();
  clearError("mfa-disable-error");
  const requestedUser = state.user?.id;
  const requestedSession = state.sessionGeneration;
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    const response = await request("/account/mfa", {
      method: "DELETE",
      body: {
        password: byId("mfa-disable-password").value,
        code: byId("mfa-disable-code").value.trim(),
      },
    });
    if (requestedUser !== state.user?.id || requestedSession !== state.sessionGeneration) return;
    state.user = response.user;
    closeMfaDialog();
    document.dispatchEvent(new Event("nowlert:account-updated"));
    toast(t("Multi-factor authentication disabled."));
  } catch (error) {
    if (requestedUser === state.user?.id && requestedSession === state.sessionGeneration) showError("mfa-disable-error", error);
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function copyMfaSecret() {
  const value = byId("mfa-secret-value")?.textContent || "";
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    toast(t("MFA setup key copied."));
  } catch (_error) {
    toast(t("MFA setup key could not be copied."), "error");
  }
}

async function bootstrapAdministrator(event) {
  event.preventDefault();
  clearError("bootstrap-error");
  const submit = event.submitter;
  const password = byId("bootstrap-password").value;
  if (password !== byId("bootstrap-confirm").value) {
    showValidationError("bootstrap-error", t("The passwords do not match."));
    return;
  }
  if (submit) submit.disabled = true;
  try {
    const session = await request("/bootstrap", {
      method: "POST",
      body: {
        token: byId("bootstrap-token").value.trim(),
        username: byId("bootstrap-username").value.trim(),
        password,
      },
    });
    byId("bootstrap-token").value = "";
    byId("bootstrap-password").value = "";
    byId("bootstrap-confirm").value = "";
    byId("bootstrap-view").hidden = true;
    showApp(session);
    await loadWorkspace();
  } catch (error) {
    showError("bootstrap-error", error);
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function initialize(startupRequests = {}) {
  // Start authentication/bootstrap requests as soon as app.js executes, but
  // consume them only after every deferred WebUI layer has finished loading.
  // This keeps F5 fast without revealing the base shell before extensions exist.
  const sessionRequest = startupRequests.session || request("/session");
  void sessionRequest.catch(() => {});

  try {
    const status = await (startupRequests.bootstrap || request("/bootstrap"));
    if (status.required) {
      showBootstrap(status);
      return;
    }
  } catch (error) {
    if (!(error instanceof APIError) || error.status !== 404) {
      byId("login-error").textContent = uiErrorMessage(error, t("Nowlert is not reachable."));
      byId("login-error").hidden = false;
    }
  }
  await restoreSession(sessionRequest);
}

async function loadWorkspace() {
  const requestedUser = state.user?.id;
  const requestedSession = state.sessionGeneration;
  const requestedRange = state.historyRange;
  const pagedDeliveries = typeof window.nowlertInitialDeliveryRequest === "function";
  const initialDeliveryRequest = typeof window.nowlertInitialDeliveryRequest === "function"
    ? window.nowlertInitialDeliveryRequest()
    : request("/deliveries");
  const initialAuditRequest = typeof window.nowlertInitialAuditRequest === "function"
    ? window.nowlertInitialAuditRequest()
    : request("/audit-events");

  const tasks = {
    integrations: [t("Integrations"), request("/integrations"), (value) => {
      state.integrations = value.integrations || [];
      state.routeSourceOptions = value.route_options || [];
    }],
    integrationSettings: [t("Integration settings"), request("/integration-settings"), (value) => {
      state.integrationSettings = value.settings || {};
      state.integrationSettingsErrors = value.errors || [];
    }],
    destinations: [t("Destinations"), request("/destinations"), (value) => {
      state.destinations = value.destinations || [];
      state.privateDestinations = Array.isArray(value.private_resources)
        ? value.private_resources
        : [];
      state.destinationErrors = value.errors || [];
    }],
    routes: [t("Routes"), request("/routes"), (value) => {
      state.routes = value.routes || [];
      state.actualRoutes = value.actual_routes || state.routes;
      state.routeErrors = value.errors || [];
    }],
    filters: [t("Filtering"), request("/filters"), (value) => {
      state.filteringOverview = value;
    }],
    tokens: [t("Event API tokens"), request("/tokens"), (value) => { state.tokens = value.tokens; }],
    deliveries: [t("Delivery history"), initialDeliveryRequest, (value) => {
      if (!pagedDeliveries) state.deliveries = value.deliveries || [];
    }],
    audit: [t("Audit log"), initialAuditRequest, (value) => {
      if (typeof window.nowlertInitialAuditRequest !== "function") state.audit = value.audit_events || [];
    }],
    preferences: [t("Regional settings"), request("/preferences"), (value) => { state.preferences = value.preferences; state.preferencesLoaded = true; showToastAfterReload(); }],
    metrics: [t("Overview metrics"), request(`/metrics/${requestedRange}`), (value) => {
      if (requestedRange === state.historyRange) state.metrics = value.metrics;
    }],
    version: [t("Version status"), request("/version"), (value) => { state.versionStatus = value.version; }],
  };
  if (isAdmin()) {
    tasks.users = [t("Users"), request("/users"), (value) => { state.users = value.users; }];
    tasks.backups = [t("Backups"), request("/backups"), (value) => {
      state.backups = value.backups;
      state.incompleteBackups = Array.isArray(value.incomplete_backups) ? value.incomplete_backups : [];
    }];
    tasks.backupTargets = [t("Backup destinations"), request("/backup-targets"), (value) => {
      state.backupTargets = value.targets;
      state.managedMounts = value.managed_mounts;
    }];
    tasks.configuration = [t("Configuration inventory"), request("/configuration/inventory"), (value) => { state.configuration = value.configuration; }];
    tasks.backupSettings = [t("Backup settings"), request("/backup-settings"), (value) => {
      state.backupSettings = value.settings;
      state.backupLastRun = value.last_run;
    }];
    tasks.housekeeping = [t("Housekeeping"), request("/housekeeping"), (value) => {
      state.housekeepingSettings = value.settings;
      state.housekeepingStatus = value.status;
    }];
  }
  const keys = Object.keys(tasks);
  const entries = Object.values(tasks);
  const settled = await Promise.allSettled(entries.map(([, promise]) => promise));
  if (requestedUser !== state.user?.id || requestedSession !== state.sessionGeneration) return;
  state.workspaceErrors = [];
  for (let index = 0; index < settled.length; index += 1) {
    const result = settled[index];
    const [label, , apply] = entries[index];
    if (result.status === "fulfilled") {
      apply(result.value);
      continue;
    }
    if (result.reason instanceof APIError && result.reason.status === 401) {
      throw result.reason;
    }
    state.workspaceErrors.push({
      key: keys[index],
      component: label,
      message: uiErrorMessage(result.reason, t("Request failed")),
      status: result.reason?.status || 0,
    });
  }
  if (!isAdmin()) {
    state.users = [];
    state.backups = [];
    state.incompleteBackups = [];
    state.backupTargets = [];
    state.managedMounts = false;
    state.configuration = null;
    state.backupSettings = null;
    state.backupLastRun = null;
    state.housekeepingSettings = null;
    state.housekeepingStatus = null;
    state.externalBackups = [];
    state.externalBackupErrors = [];
  }
  state.workspaceLoadedAt = Date.now();
  // The session line was drawn at sign-in, before the regional settings
  // arrived; draw it again in the installation's language and time zone.
  renderSessionExpiryLabel();
  document.dispatchEvent(new CustomEvent("nowlert:workspace-loaded", {
    detail: {
      loadedAt: state.workspaceLoadedAt,
      failures: state.workspaceErrors.map((item) => item.component),
    },
  }));
  const requestedView = requestedAppView();
  if (state.currentView !== requestedView) {
    navigate(requestedView, "replace");
  } else {
    renderCurrentView();
  }
  if (state.currentView === "backups" && isAdmin()) {
    void loadExternalBackups({ silent: true });
  }
}

function renderAll() {
  renderWorkspaceErrors();
  renderDashboard();
  renderSources();
  renderDestinations();
  renderTokens();
  renderDeliveries();
  renderAudit();
  renderUsers();
  renderBackups();
  renderBackupTargets();
  renderConfiguration();
  renderHealthChecks();
  renderBackupSettings();
  renderHousekeepingSettings();
  renderUpdates();
  renderPreferences();
  renderIntegrationSettings();
  applyLanguage();
}

function renderCurrentView(view = state.currentView) {
  renderWorkspaceErrors();
  switch (view) {
    case "dashboard":
      renderDashboard();
      break;
    case "sources":
      renderSources();
      break;
    case "destinations":
      renderDestinations();
      break;
    case "tokens":
    case "account":
      renderTokens();
      break;
    case "deliveries":
      renderDeliveries();
      break;
    case "audit":
      renderHealthChecks();
      renderAudit();
      break;
    case "users":
      renderUsers();
      break;
    case "settings":
      renderPreferences();
      renderIntegrationSettings();
      renderHousekeepingSettings();
      break;
    case "inputs":
      renderConfiguration();
      break;
    case "backups":
      renderBackupTargets();
      renderBackupSettings();
      renderHousekeepingSettings();
      renderBackups();
      break;
    case "updates":
      renderUpdates();
      break;
    default:
      break;
  }
  const page = document.querySelector(`.view[data-page="${view}"]`);
  applyLanguage(page || document.body);
}

function renderWorkspaceErrors() {
  const alert = byId("workspace-alert");
  const list = byId("workspace-alert-list");
  list.replaceChildren();
  const failures = [
    ...state.workspaceErrors,
    ...state.destinationErrors.map((item) => ({ component: t("Destinations"), message: resourceErrorMessage(item) })),
    ...state.routeErrors.map((item) => ({ component: t("Routes"), message: resourceErrorMessage(item) })),
  ];
  const isRateLimited = failures.some((failure) => failure.status === 429);
  for (const failure of failures.filter((item) => item.status !== 429)) {
    list.append(element("li", {
      text: t("{0}: {1}", t(failure.component), failure.message),
    }));
  }
  if (isRateLimited) {
    list.append(element("li", {
      text: t("Nowlert is temporarily rate limited after repeated refreshes. Wait up to one minute, then refresh once."),
    }));
  }
  alert.hidden = failures.length === 0;
}

// The page is drawn in the installation's language from the start (the
// server sends its catalogue with the page); i18n.js reloads the page when
// the language changes.
function applyLanguage() {
  document.documentElement.lang = state.preferences.language || "en-GB";
}

function navigate(view, historyMode = "push") {
  if (!VIEW_TITLES[view] || (["users", "inputs", "backups", "data", "audit"].includes(view) && !isAdmin())) view = "dashboard";
  state.currentView = view;
  for (const section of document.querySelectorAll(".view")) {
    section.hidden = section.dataset.page !== view;
  }
  if (state.user) renderCurrentView(view);
  for (const button of document.querySelectorAll("[data-view]")) {
    const active = button.dataset.view === view && button.classList.contains("nav-item");
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  byId("page-title").textContent = VIEW_TITLES[view];
  byId("page-title").dataset.i18nSource = VIEW_TITLES[view];
  closeProfileMenu();
  const targetHash = `#${view}`;
  const targetUrl = new URL(window.location.href);
  targetUrl.hash = targetHash;
  // The Email Alerts tab belongs to that page only; drop it elsewhere.
  if (view !== "email-alerts") targetUrl.searchParams.delete("emailTab");
  const queryChanged = targetUrl.search !== window.location.search;
  if (
    historyMode === "replace"
    || (historyMode === "none" && (window.location.hash !== targetHash || queryChanged))
  ) {
    window.history.replaceState({ ...window.history.state, nowlertView: view }, "", targetUrl);
  } else if (historyMode === "push" && (window.location.hash !== targetHash || queryChanged)) {
    window.history.pushState({ nowlertView: view }, "", targetUrl);
  }
  setNavDrawer(false, false);
  byId("main-content").focus({ preventScroll: true });
  document.dispatchEvent(new CustomEvent("nowlert:view-changed", { detail: { view } }));
  if (view === "backups" && isAdmin()) {
    queueMicrotask(() => {
      loadExternalBackups({ silent: true }).catch((error) => {
        if (state.currentView === "backups") {
          toast(uiErrorMessage(error, t("Stored snapshots could not be refreshed.")), "error");
        }
      });
    });
  }
  if (state.user && view === "destinations") {
    queueMicrotask(() => {
      refreshDestinationState().catch(() => {});
    });
  }
}

function renderDashboard() {
  const metrics = state.metrics || {};
  byId("metric-sources").textContent = metrics.sources ?? "—";
  byId("metric-destinations").textContent = metrics.destinations ?? "—";
  byId("metric-routes").textContent = metrics.routes ?? "—";
  byId("metric-tokens").textContent = metrics.applications ?? "—";
  byId("metric-requests").textContent = metrics.requests ?? "—";
  byId("history-range").value = state.historyRange;
  renderFlow();
  const container = byId("dashboard-deliveries");
  container.replaceChildren();
  if (!state.deliveries.length) {
    empty(container, t("No deliveries yet"), t("Submitted events will appear here after a route matches."));
    return;
  }
  for (const item of state.deliveries.slice(0, 6)) {
    const delivered = ["delivered", "success"].includes(item.outcome);
    const outcome = delivered ? "success" : item.retryable ? "warning" : "danger";
    container.append(element("div", { className: "activity-item" }, [
      element("span", { className: "event-indicator", text: delivered ? "✓" : "!" }),
      element("div", {}, [
        element("strong", { text: deliveryEventTitle(item, " · ") }),
        element("small", { text: t("{0} · {1} · attempt {2}", sourceName(item.source), t(capitalize(item.severity)), formatNumber(item.attempt_number)) }),
      ]),
      element("div", {}, [badge(capitalize(item.outcome || "unknown"), outcome), element("small", { text: relativeTime(item.completed_at || item.created_at) })]),
    ]));
  }
}

// Values written as one word or abbreviated by the integration, with the
// label they are shown with.
const VOCABULARY_LABELS = {
  alerthandler: "Alert handler",
  downtimecancelled: "Downtime cancelled",
  downtimeend: "Downtime ended",
  downtimestart: "Downtime started",
  flappingstart: "Flapping started",
  flappingstop: "Flapping stopped",
  waiting_confirmation: "Waiting for confirmation",
  warn: "Warning",
};

// The English label of a status, outcome, severity or priority value the
// server sends ("retry_scheduled" -> "Retry scheduled").
function capitalizeText(value) {
  const key = String(value || "").trim().toLowerCase();
  if (Object.hasOwn(VOCABULARY_LABELS, key)) return VOCABULARY_LABELS[key];
  const text = String(value || "").replaceAll("_", " ");
  return text ? text[0].toUpperCase() + text.slice(1) : "—";
}

// The same label, translated (one of STATUS_LABELS).
// A destination filter's summary in Filtering, in the words the filter's
// integration list uses ("Filter on", "Filter off"), so the row and View
// filter count alike. enabled: the destination's filtering
// switch.
function filterSummaryLabel(configured, active, enabled = true) {
  const count = Number(configured || 0);
  if (!enabled) return countText("{0} integration · filtering disabled|{0} integrations · filtering disabled", count);
  return active
    ? tPlural("{0} integration · filter on for {1}|{0} integrations · filter on for {1}", count, formatNumber(count), formatNumber(active))
    : countText("{0} integration · filter off|{0} integrations · filters off", count);
}

function capitalize(value) {
  // The stored value "test" is also a button's verb in English ("Test"); as
  // a value it reads "Test event", so a status chip does not say "Testen"
  // in German.
  if (String(value ?? "").trim().toLowerCase() === "test") return t("Test event");
  return t(capitalizeText(value));
}

// The labels of a rule's saved values for an enum field (severity, status),
// given all of the field's values. Values with the same label show once. A
// label whose saved values cover only some of the field's values with that
// label names them, as the Delivery history filter does: a rule with only
// "warn" shows "Warning (warn)", so it is not mistaken for one that also
// matches "warning".
function enumValueLabels(fieldValues, savedValues) {
  const counts = new Map();
  for (const value of fieldValues || []) {
    const key = capitalize(value).toLocaleLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const groups = new Map();
  for (const value of savedValues || []) {
    const label = capitalize(value);
    const key = label.toLocaleLowerCase();
    if (!groups.has(key)) groups.set(key, { label, values: [] });
    const raw = String(value).trim().toLowerCase();
    if (!groups.get(key).values.includes(raw)) groups.get(key).values.push(raw);
  }
  return [...groups].map(([key, group]) => (
    (counts.get(key) || 0) > group.values.length ? `${group.label} (${group.values.join(", ")})` : group.label
  ));
}

function integrationBySource(value) {
  const key = String(value || "").toLowerCase();
  return state.integrations.find((item) => item.id === key || (item.sources || []).includes(key)) || null;
}

function inputLabel(value) {
  const labels = {
    smtp: t("SMTP"),
    http: t("HTTP"),
    redfish: t("Redfish"),
    email: t("Email Alerts"),
  };
  return labels[String(value || "").toLowerCase()] || String(value || t("Any input")).toUpperCase();
}

function routeSourceDescriptor(source, inputType = "") {
  if (source === "*") {
    const input = inputLabel(inputType || "http");
    return { integration: t("Fallback"), input, label: t("Fallback ({0})", input) };
  }
  const item = integrationBySource(source);
  const integration = item ? t(item.name) : sourceName(source);
  const input = inputLabel(inputType || "");
  return { integration, input, label: inputType ? `${integration} (${input})` : integration };
}

// The names of the integrations and sources Nowlert knows.
const KNOWN_SOURCE_NAMES = { semaphore: t("Semaphore"), sonarr: t("Sonarr"), radarr: t("Radarr"), metabase: t("Metabase"), github_actions: t("GitHub Actions"), home_assistant: t("Home Assistant"), hpe_ilo: t("HPE iLO"), dell_idrac: t("Dell iDRAC"), xen_orchestra: t("Xen Orchestra"), xo: t("Xen Orchestra"), xenorchestra: t("Xen Orchestra"), redfish: t("Redfish"), restful: t("RESTful API"), rest_api: t("REST API"), unifi_network: t("UniFi Network"), unifi_protect: t("UniFi Protect"), unifi_drive: t("UniFi Drive"), email: t("Email Alerts"), generic: t("Generic SMTP"), generic_http: t("Generic HTTP"), "*": t("Fallback") };

// The readable label of a code Nowlert itself defines (an output type, a
// detail key): "retry_scheduled" -> "Retry scheduled" style, translated.
function friendlyName(value) {
  const item = integrationBySource(value);
  // Integration names are the server's interface text ("Email Alerts").
  if (item) return t(item.name);
  const key = String(value || "").toLowerCase();
  return KNOWN_SOURCE_NAMES[key] || t(String(value || "Unknown").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()));
}

// The name of a destination type, the same everywhere: the name the
// Destinations page gives it ("Generic webhook"), otherwise a readable label.
function outputTypeName(type) {
  return (Object.hasOwn(OUTPUT_NAMES, String(type || "")) && OUTPUT_NAMES[type]) || friendlyName(type);
}

// The name of an event source: a known integration's name, otherwise the
// source ID exactly as the sender or the user wrote it (never title-cased or
// translated, so a custom source "dashboard" stays "dashboard").
function sourceName(value) {
  const item = integrationBySource(value);
  if (item) return t(item.name);
  const key = String(value || "").toLowerCase();
  return KNOWN_SOURCE_NAMES[key] || String(value || t("Unknown"));
}

function outputIcon(type) {
  if (OUTPUT_ICONS[type]) return element("img", { className: "output-icon-image", attributes: { src: OUTPUT_ICONS[type], alt: "" } });
  const labels = { teams: "T", slack: "S", webhook: "↗", email: "@" };
  return element("span", { className: `output-icon-fallback ${type}`, text: labels[type] || String(type || "?").slice(0, 1).toUpperCase(), attributes: { "aria-hidden": "true" } });
}

function sourceIcon(source) {
  const key = String(source || "").toLowerCase();
  return element("img", {
    className: "source-product-icon",
    attributes: {
      src: SOURCE_ICONS[key] || GENERIC_SOURCE_ICON,
      alt: "",
      loading: "lazy",
    },
    dataset: { sourceKey: key },
  });
}

function sourceInputType(source, routeInput = "") {
  if (routeInput) return inputLabel(routeInput);
  const observed = state.deliveries.find((item) => item.source === source && item.input_type);
  if (observed && observed.input_type) return inputLabel(observed.input_type);
  const integration = integrationBySource(source);
  if (integration && integration.inputs.length === 1) return integration.inputs[0].name;
  return integration ? integration.inputs.map((item) => item.name).join(", ") : t("HTTP");
}

function sourceCategory(source) {
  const item = integrationBySource(source);
  const key = item ? item.category : "generic";
  return SOURCE_CATEGORIES[key] || SOURCE_CATEGORIES.generic;
}

function sourceIsActive(source) {
  return state.routes.some((route) =>
    route.enabled && (route.source === source || route.source === "*"));
}

const CREDENTIAL_OUTPUTS = new Set(["discord", "teams", "slack", "webhook", "nowlert_mobile", "nowlert_mobile"]);

function inputFlowState(inputType) {
  const key = String(inputType || "http").toLowerCase();
  const inventory = state.configuration && Array.isArray(state.configuration.inputs)
    ? state.configuration.inputs
    : null;
  if (!inventory) return { state: "active", detail: t("{0} status unavailable", inputLabel(key)) };
  const item = inventory.find((candidate) => candidate.name === key);
  if (!item || item.configured === false) {
    return { state: "error", detail: t("{0} is not configured", inputLabel(key)) };
  }
  if (!item.enabled) return { state: "disabled", detail: t("{0} is disabled", inputLabel(key)) };
  const sync = state.configuration.sync || {};
  if (sync.ready === false) return { state: "error", detail: t("{0} configuration requires repair", inputLabel(key)) };
  return { state: "active", detail: t("{0} is enabled", inputLabel(key)) };
}

function routeFlowState(route) {
  if (!route) return { state: "error", detail: t("Route is unavailable") };
  if (!route.enabled) return { state: "disabled", detail: t("Route is disabled") };
  return { state: "active", detail: t("Route is enabled") };
}

function destinationTestResult(destination) {
  if (!destination) return null;
  const transient = state.destinationTestResults[destination.id] || null;
  const persisted = destination.last_test_at
    ? {
        success: destination.last_test_outcome === "success",
        response_status: destination.last_test_response_status || null,
        error_code: destination.last_test_error_code || "",
        safe_error: destination.last_test_safe_error || "",
        tested_at: Number(destination.last_test_at) < 10_000_000_000
          ? Number(destination.last_test_at) * 1000
          : Number(destination.last_test_at),
      }
    : null;
  if (!persisted) return transient;
  if (!transient) return persisted;
  return Number(transient.tested_at || 0) >= Number(persisted.tested_at || 0)
    ? transient
    : persisted;
}

function destinationTestDetail(result) {
  if (!result) return "";
  if (result.error_code && CODE_MESSAGE_FIRST.has(result.error_code)) return ERROR_CODE_MESSAGES[result.error_code];
  // The server's English text starts in lower case ("destination returned
  // HTTP 404"); the card shows it as a sentence.
  if (result.safe_error) {
    const text = deliveryErrorText(result);
    return text ? text.charAt(0).toLocaleUpperCase() + text.slice(1) : text;
  }
  if (result.response_status === 202) {
    return t("Destination accepted the request with HTTP 202; delivery is not confirmed");
  }
  if (result.response_status) return t("Destination returned HTTP {0}", result.response_status);
  if (result.error_code) return errorCodeMessage(result.error_code);
  return result.success ? t("Destination test passed") : t("Destination test failed");
}

// Readable messages for the delivery error codes the server reports; a code
// is never shown raw. For the two Modern Card image codes this message is
// shown even when the server also sent its own (longer, technical) text.
const ERROR_CODE_MESSAGES = {
  adapter_unavailable: t("The destination type is not available in this installation."),
  delivery_exception: t("The delivery failed because of an unexpected error."),
  // A host name that does not resolve (the server sends this code once it
  // tells it apart from an invalid configuration).
  destination_host_not_found: t("The destination host could not be found. Check its address."),
  destination_unavailable: t("The destination could not be reached."),
  discord_attachment_unverified: t("Discord did not confirm the notification image."),
  discord_icon_unavailable: t("The packaged Discord notification icon is unavailable."),
  invalid_adapter_result: t("The destination returned a result Nowlert could not read."),
  invalid_blocks: t("Slack rejected the message layout."),
  invalid_destination: t("The destination configuration is invalid."),
  invalid_payload: t("The destination rejected the message format."),
  invalid_token: t("The destination rejected the token."),
  posting_to_general_channel_denied: t("Slack does not allow posting to this channel."),
  rate_limited: t("The destination is rate limiting requests; Nowlert will try again later."),
  secret_unavailable: t("The destination's stored credential is unavailable."),
  slack_modern_image_unavailable: t("The Slack Modern Card image is not available: Nowlert must publish it from its public media address."),
  smtp_authentication_failed: t("SMTP authentication failed."),
  smtp_credentials_missing: t("SMTP authentication is configured but the password is missing."),
  smtp_delivery_exception: t("The Email destination could not complete delivery."),
  smtp_error: t("The SMTP server rejected the delivery."),
  smtp_partial_recipient_rejection: t("SMTP accepted only some recipients. Nowlert will not retry automatically to avoid duplicate email."),
  smtp_recipient_rejected: t("The SMTP server rejected every recipient."),
  smtp_rejected: t("The SMTP server rejected the message."),
  smtp_temporary_failure: t("The SMTP server returned a temporary failure."),
  smtp_temporary_recipient_failure: t("The SMTP server temporarily rejected every recipient."),
  smtp_tls_failed: t("SMTP TLS negotiation or certificate validation failed."),
  smtp_tls_unavailable: t("The SMTP server does not support the configured TLS mode."),
  smtp_transport_error: t("The SMTP server could not be reached or disconnected."),
  teams_modern_image_unavailable: t("The Microsoft Teams Modern Card image is not available: Nowlert must publish it from a credential-free HTTPS address."),
  teams_payload_too_large: t("The message is too large for Microsoft Teams."),
  transport_error: t("The destination could not be reached."),
  transport_unavailable: t("The destination could not be reached."),
  unexpected_mobile_response: t("Mobile did not return the expected HTTP 202 acceptance."),
  upstream_rejected: t("The destination rejected the delivery."),
  upstream_unavailable: t("The destination service is unavailable."),
};
const CODE_MESSAGE_FIRST = new Set(["slack_modern_image_unavailable", "teams_modern_image_unavailable"]);
function errorCodeMessage(code) {
  return ERROR_CODE_MESSAGES[code] || t("The delivery failed (code {0}).", code);
}
// The error text of a delivery or test result: the readable code message for
// the Modern Card image codes, otherwise the server's message, otherwise the
// readable code message, otherwise the fallback.
function deliveryErrorText(item, fallback = "") {
  const code = item?.error_code || "";
  if (code && CODE_MESSAGE_FIRST.has(code)) return ERROR_CODE_MESSAGES[code];
  if (item?.safe_error) {
    // The server's message, translated; one without a translation gives way
    // to the readable code message. A Slack API error token added to the
    // message ("(Slack: invalid_auth)") is kept as it is.
    const general = code ? errorCodeMessage(code) : (fallback || t("The delivery failed."));
    const slack = item.safe_error.match(/^(.*) \(Slack: ([^()]*)\)$/);
    return slack ? t("{0} (Slack: {1})", serverText(slack[1], general), slack[2]) : serverText(item.safe_error, general);
  }
  if (code) return errorCodeMessage(code);
  return fallback;
}

// The ways a search can lie across a translated message template when it
// covers an inserted value ("HTTP 418 zurückgegeben" in "Das Ziel hat HTTP
// {0} zurückgegeben"): each is a list of [slot, text, mode], the part of
// each value the search holds and whether that is all of it ("whole"), its
// start or its end. Only spans that also cover some of the template's own
// words; a search inside one value is matched as stored.
function templateValueSpans(target, needle) {
  const tokens = String(target).split(/(\{\d+\})/).filter((part) => part !== "").map((part) => {
    const slot = part.match(/^\{(\d+)\}$/);
    return slot ? { slot: Number(slot[1]) } : { text: part.toLocaleLowerCase() };
  });
  const spans = [];
  const finish = (values, words) => { if (words && values.length) spans.push(values); };
  // From token index on, every token so far covered; the search goes on at pos.
  const walk = (index, pos, values, words) => {
    if (spans.length >= 100 || index >= tokens.length) return;
    const rest = needle.slice(pos);
    const token = tokens[index];
    if (token.text !== undefined) {
      if (token.text.startsWith(rest)) finish(values, true);
      else if (rest.startsWith(token.text)) walk(index + 1, pos + token.text.length, values, true);
      return;
    }
    if (values.some(([slot]) => slot === token.slot)) return;
    finish([...values, [token.slot, rest, "start"]], words);
    for (let length = 1; length < rest.length; length += 1) {
      walk(index + 1, pos + length, [...values, [token.slot, rest.slice(0, length), "whole"]], words);
    }
  };
  tokens.forEach((token, index) => {
    for (let length = 1; length < needle.length; length += 1) {
      const head = needle.slice(0, length);
      if (token.text !== undefined) {
        if (token.text.endsWith(head)) walk(index + 1, length, [], true);
      } else {
        walk(index + 1, length, [[token.slot, head, "end"]], false);
      }
    }
  });
  return spans;
}

// The label parameters of a delivery search for the error each row shows.
// Templates are the delivery error
// messages the server can store, as catalogue keys
// (filter_options.error_templates). A template whose translation has the
// search in its own words is sent as it is ("zurückgegeben" -> "destination
// returned HTTP {0}"), and the server matches it with any value; a search
// that covers a value too is sent with that value ("HTTP 418 zurückgegeben"
// -> the template with {0} = 418). Either way every row is found, however
// old. A message without a translation reads as stored, which the plain
// search matches.
function deliveryErrorSearchQuery(search, templates) {
  const needle = String(search || "").trim().toLocaleLowerCase();
  const whole = new Set();
  const valued = new Set();
  if (needle && I18N_CATALOGUE) {
    for (const template of templates || []) {
      const target = I18N_CATALOGUE.exact.get(String(template));
      if (target === undefined) continue;
      if (target.split(/\{\d+\}/).some((part) => part.toLocaleLowerCase().includes(needle))) {
        whole.add(String(template));
        continue;
      }
      for (const values of templateValueSpans(target, needle)) {
        const value = JSON.stringify([String(template), values]);
        // The server takes values of up to 500 characters.
        if (value.length <= 500) valued.add(value);
      }
    }
  }
  const query = {};
  // The server takes at most 100 values per label.
  if (whole.size) query.label_error_template = [...whole].slice(0, 100);
  // At most 50 template values, which can be long, keep the address short.
  if (valued.size) query.label_error_template_value = [...valued].slice(0, 50);
  return query;
}

function destinationFlowState(destination) {
  if (!destination) return { state: "error", detail: t("Destination is missing") };
  if (!destination.enabled) return { state: "disabled", detail: t("Destination is disabled") };
  if (
    (CREDENTIAL_OUTPUTS.has(destination.output_type)
      || (destination.output_type === "email" && destination.settings?.username))
    && !destination.secret_configured
  ) {
    return { state: "error", detail: t("Destination credentials are unavailable") };
  }
  const testResult = destinationTestResult(destination);
  if (testResult && !testResult.success) {
    return {
      state: "error",
      detail: t("Last destination test failed: {0}", destinationTestDetail(testResult)),
    };
  }
  if (testResult && testResult.success) {
    if (destination.output_type === "nowlert_mobile" && testResult.response_status === 202) {
      return { state: "active", detail: t("Nowlert Mobile accepted the test; confirm it in your app") };
    }
    if (destination.output_type === "teams" && testResult.response_status === 202) {
      return {
        state: "active",
        detail: t("Last Microsoft Teams test was accepted with HTTP 202; confirm it appeared in the channel"),
      };
    }
    return {
      state: "active",
      detail: testResult.response_status ? t("Last destination test passed with HTTP {0}", testResult.response_status) : t("Last destination test passed"),
    };
  }
  return { state: "active", detail: t("Destination is enabled and configured") };
}

function destinationTestToast(delivery, outputType) {
  const detail = delivery.response_status
    ? t("HTTP {0}", delivery.response_status)
    : deliveryErrorText(delivery, t("No status returned"));
  if (!delivery.success) {
    return {
      message: t("Test delivery failed ({0}).", detail),
      style: "error",
    };
  }
  if (outputType === "email" && delivery.success) {
    return {
      message: t("Email test sent successfully through SMTP."),
      style: "success",
    };
  }
  if (outputType === "nowlert_mobile" && delivery.response_status === 202) {
    return { message: t("Nowlert Mobile accepted the test. Open the app to confirm receipt."), style: "" };
  }
  if (outputType === "teams" && delivery.response_status === 202) {
    return {
      message: t("Microsoft Teams accepted the test (HTTP 202). Delivery is not confirmed; check the channel."),
      style: "",
    };
  }
  return {
    message: t("Test delivery sent successfully ({0}).", detail),
    style: "success",
  };
}

function updateDestinationState(updated) {
  if (!updated || !updated.id) return false;
  const index = state.destinations.findIndex((item) => item.id === updated.id);
  if (index < 0) return false;
  state.destinations[index] = {
    ...state.destinations[index],
    ...updated,
  };
  renderDestinations();
  renderFlow();
  return true;
}

async function refreshDestinationState() {
  if (!state.user || document.visibilityState === "hidden") return false;
  if (destinationStateSyncPromise) return destinationStateSyncPromise;

  const previous = JSON.stringify({
    destinations: state.destinations,
    privateResources: state.privateDestinations,
    errors: state.destinationErrors,
  });

  destinationStateSyncPromise = request("/destinations", {
    reauthenticate: false,
  }).then((value) => {
    const nextDestinations = value.destinations || [];
    const nextPrivateResources = Array.isArray(value.private_resources)
      ? value.private_resources
      : [];
    const nextErrors = value.errors || [];
    const current = JSON.stringify({
      destinations: nextDestinations,
      privateResources: nextPrivateResources,
      errors: nextErrors,
    });
    if (current === previous) return false;

    state.destinations = nextDestinations;
    state.privateDestinations = nextPrivateResources;
    state.destinationErrors = nextErrors;
    renderWorkspaceErrors();
    renderDestinations();
    renderFlow();
    document.dispatchEvent(new CustomEvent("nowlert:filtering-state-invalidated"));
    document.dispatchEvent(new CustomEvent("nowlert:routing-topology-changed"));
    return true;
  }).catch((error) => {
    if (error instanceof APIError && error.status === 401) return false;
    throw error;
  }).finally(() => {
    destinationStateSyncPromise = null;
  });

  return destinationStateSyncPromise;
}

function destinationFlowLabels(destination) {
  if (!destination) return { name: t("Missing destination"), detail: t("Configuration error") };
  const platform = OUTPUT_NAMES[destination.output_type] || friendlyName(destination.output_type);
  const settings = destination.settings || {};
  const channel = String(settings.channel_name || settings.channel || "").trim();
  return {
    name: destination.name,
    detail: channel ? `${platform} · ${channel}` : platform,
  };
}

function combinedFlowState(...states) {
  if (states.some((item) => item.state === "error")) return "error";
  if (states.some((item) => item.state === "disabled")) return "disabled";
  return "active";
}

function flowSignal(status, detail, delayed = false) {
  const symbols = { active: "➜", disabled: "⊘︎", error: "✕" };
  return element("span", {
    className: `flow-arrow flow-${status}${delayed ? " delayed" : ""}`,
    text: symbols[status] || symbols.error,
    title: detail,
    attributes: { "aria-label": detail, role: "img" },
  });
}

function renderFlow() {
  const container = byId("dashboard-flow");
  container.replaceChildren();
  for (const route of state.routes) {
    const destination = state.destinations.find((item) => item.id === route.destination_id);
    const inputStatus = inputFlowState(route.input_type || "http");
    const routeStatus = routeFlowState(route);
    const destinationStatus = destinationFlowState(destination);
    const destinationLabels = destinationFlowLabels(destination);
    const firstStatus = combinedFlowState(inputStatus, routeStatus);
    const descriptor = routeSourceDescriptor(route.source, route.input_type);
    const integration = integrationBySource(route.source);
    const iconKey = route.source === "*" ? "generic" : integration ? integration.icon_key : route.source;
    const category = route.source === "*" ? SOURCE_CATEGORIES.generic : sourceCategory(route.source);
    container.append(element("div", { className: `flow-row source-${inputStatus.state}` }, [
      element("div", {
        className: `flow-node source-node category-${category.key} state-${inputStatus.state}`,
        title: inputStatus.detail,
      }, [sourceIcon(iconKey), element("div", {}, [element("strong", { text: descriptor.integration }), element("small", { text: descriptor.input })])]),
      element("div", {
        className: `flow-route state-${routeStatus.state}`,
        title: routeStatus.detail,
      }, [
        flowSignal(firstStatus, `${inputStatus.detail}; ${routeStatus.detail}`),
        element("div", {}, [element("strong", { text: route.name }), element("small", { text: filterSummary(route.filters, route.source) })]),
        flowSignal(destinationStatus.state, destinationStatus.detail, true),
      ]),
      element("div", {
        className: `flow-node destination-node state-${destinationStatus.state}`,
        title: destinationStatus.detail,
      }, [outputIcon(destination && destination.output_type), element("div", {}, [element("strong", { text: destinationLabels.name }), element("small", { text: destinationLabels.detail })])]),
    ]));
  }
  if (!container.children.length) empty(container, t("No routing flow"), t("Create a destination and route to display it here."));
}

function discoveredSources() {
  return state.integrations.map((item) => item.id);
}

// Xen Orchestra job/run IDs and Zabbix problem IDs are always left out of
// notifications and have no setting here; the server refuses to show them.
// Dell iDRAC trusted management clients are set per destination in the
// Filtering editor (policy_simplification.js), not here.
const INTEGRATION_SETTING_LABELS = {
  unifi_protect: t("UniFi Protect"),
  home_assistant: t("Home Assistant"),
  redfish: t("Redfish transport"),
};

const INTEGRATION_SETTING_HELP = {
  unifi_protect: t("Map camera or console MAC addresses to readable names. Use one ‘MAC = Alias’ entry per line."),
  home_assistant: t("Map Home Assistant endpoints and components to readable device names."),
  redfish: t("Set the shared duplicate-event window for Dell iDRAC, HPE iLO, Supermicro, and generic Redfish."),
};

function renderIntegrationSettings() {
  const container = byId("integration-settings-list");
  if (!container) return;
  container.replaceChildren();
  for (const source of Object.keys(INTEGRATION_SETTING_LABELS)) {
    const failure = state.integrationSettingsErrors.find((item) => item.resource === source);
    const summary = integrationSettingSummary(source, state.integrationSettings[source] || {});
    container.append(element("article", { className: "resource-card compact-resource-card" }, [
      element("div", { className: "resource-card-heading" }, [
        element("div", {}, [
          element("strong", { text: INTEGRATION_SETTING_LABELS[source] }),
          element("small", { text: failure ? resourceErrorMessage(failure) : summary }),
        ]),
        failure ? badge(t("Needs repair"), "danger") : badge(t("Configured"), "success"),
      ]),
      isAdmin()
        ? element("div", { className: "resource-actions" }, [
          actionButton(t("Edit"), "edit-integration-settings", source),
        ])
        : element("small", { className: "settings-card-admin-note", text: t("Only an administrator can change this.") }),
    ]));
  }
}

function integrationSettingSummary(source, settings) {
  if (source === "unifi_protect") return countText("{0} device alias|{0} device aliases", Object.keys(settings.device_aliases || {}).length);
  if (source === "home_assistant") {
    const aliases = settings.aliases || {};
    return t(
      "{0} and {1}",
      countText("{0} endpoint alias|{0} endpoint aliases", Object.keys(aliases.endpoints || {}).length),
      countText("{0} component alias|{0} component aliases", Object.keys(aliases.components || {}).length)
    );
  }
  return t("{0} second deduplication window", formatNumber(Number(settings.deduplication_window_seconds || 0)));
}

function settingTextarea(id, label, value, placeholder, rows = 7) {
  const input = element("textarea", { attributes: { rows, placeholder } });
  input.id = id;
  input.value = value;
  return element("label", { className: "wide" }, [element("span", { text: label }), input]);
}

function integrationSettingsSnapshot() {
  const fields = byId("integration-settings-fields");
  if (!fields) return "";
  return JSON.stringify(
    [...fields.querySelectorAll("input, select, textarea")].map((field) => ({
      id: field.id,
      type: field.type,
      value: ["checkbox", "radio"].includes(field.type) ? field.checked : field.value,
    })),
  );
}

function integrationSettingsChanged() {
  return integrationSettingsSnapshot() !== state.integrationSettingsBaseline;
}

async function closeIntegrationSettings() {
  const dialog = byId("integration-settings-dialog");
  if (!dialog || !dialog.open) return;
  if (integrationSettingsChanged()) {
    const discard = await confirmAction(
      t("Discard unsaved changes?"),
      t("The integration settings were changed. Exit without saving them?"),
      t("Discard changes"),
    );
    if (!discard) return;
  }
  state.integrationSettingsBaseline = "";
  dialog.close("cancel");
}

function formatMac(value) {
  return String(value || "").replace(/[^0-9a-f]/gi, "").toUpperCase().match(/.{1,2}/g)?.join(":") || String(value || "");
}

function openIntegrationSettings(source) {
  const settings = state.integrationSettings[source];
  if (!settings || !Object.hasOwn(INTEGRATION_SETTING_LABELS, source)) {
    toast(t("Integration settings are unavailable."), "error");
    return;
  }
  byId("integration-settings-source").value = source;
  byId("integration-settings-title").textContent = INTEGRATION_SETTING_LABELS[source];
  byId("integration-settings-help").textContent = INTEGRATION_SETTING_HELP[source] || "";
  clearError("integration-settings-error");
  const fields = byId("integration-settings-fields");
  fields.replaceChildren();
  if (source === "unifi_protect") {
    const lines = Object.entries(settings.device_aliases || {}).map(([key, value]) => `${formatMac(key)} = ${value}`);
    fields.append(settingTextarea(
      "integration-unifi-aliases",
      t("Device aliases"),
      lines.join("\n"),
      t("AC:8B:A9:0D:D8:AD = CAM-01 | Hall Out"),
      10,
    ));
  } else if (source === "home_assistant") {
    const aliases = settings.aliases || {};
    const endpoints = Object.entries(aliases.endpoints || {}).map(([key, value]) => `${key} = ${value.device || ""}`);
    const components = Object.entries(aliases.components || {}).map(([key, value]) => `${key} = ${value.device || ""}${value.endpoint ? ` => ${value.endpoint}` : ""}`);
    fields.append(
      settingTextarea("integration-ha-endpoints", t("Endpoint aliases"), endpoints.join("\n"), t("192.0.2.35 = HUB-01 | Hall Floor 1")),
      settingTextarea("integration-ha-components", t("Component aliases"), components.join("\n"), "homeassistant.components.ipp.coordinator = PRT-01 | Floor 1 => 192.0.2.157", 9),
    );
  } else if (source === "redfish") {
    const input = element("input", { type: "number", value: settings.deduplication_window_seconds, attributes: { min: 0, max: 86400, step: 1, required: "" } });
    input.id = "integration-redfish-window";
    fields.append(element("label", {}, [element("span", { text: t("Deduplication window (seconds)") }), input]));
  }
  state.integrationSettingsBaseline = integrationSettingsSnapshot();
  byId("integration-settings-dialog").showModal();
}

function parseMappingLines(value, label, component = false) {
  const result = {};
  for (const rawLine of String(value || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const position = line.indexOf("=");
    if (position < 1) throw new APIError(400, `${label} entries must use “key = value”.`);
    const key = line.slice(0, position).trim();
    const rawValue = line.slice(position + 1).trim();
    if (!key || !rawValue) throw new APIError(400, `${label} entries require both a key and value.`);
    if (component) {
      const separator = rawValue.lastIndexOf("=>");
      const device = (separator >= 0 ? rawValue.slice(0, separator) : rawValue).trim();
      const endpoint = separator >= 0 ? rawValue.slice(separator + 2).trim() : "";
      if (!device) throw new APIError(400, `${label} entries require a device name.`);
      if (separator >= 0 && !endpoint) throw new APIError(400, `${label} entries require an endpoint after “=>”.`);
      result[key] = { device };
      if (endpoint) result[key].endpoint = endpoint;
    } else {
      result[key] = rawValue;
    }
  }
  return result;
}

async function saveIntegrationSettings(event) {
  event.preventDefault();
  if (event.submitter && event.submitter.value === "cancel") {
    await closeIntegrationSettings();
    return;
  }
  const source = byId("integration-settings-source").value;
  let body;
  try {
    if (source === "unifi_protect") {
      body = { device_aliases: parseMappingLines(byId("integration-unifi-aliases").value, t("Device alias")) };
    } else if (source === "home_assistant") {
      const endpoints = parseMappingLines(byId("integration-ha-endpoints").value, t("Endpoint alias"));
      body = {
        aliases: {
          endpoints: Object.fromEntries(Object.entries(endpoints).map(([key, device]) => [key, { device }])),
          components: parseMappingLines(byId("integration-ha-components").value, t("Component alias"), true),
        },
      };
    } else if (source === "redfish") {
      body = { deduplication_window_seconds: Number(byId("integration-redfish-window").value) };
    } else {
      throw new APIError(400, "Integration settings are not supported.");
    }
    const response = await request(`/integration-settings/${encodeURIComponent(source)}`, { method: "PUT", body });
    state.integrationSettings[source] = response.settings;
    state.integrationSettingsErrors = state.integrationSettingsErrors.filter((item) => item.resource !== source);
    state.integrationSettingsBaseline = "";
    byId("integration-settings-dialog").close();
    renderIntegrationSettings();
    toast(t("{0} settings saved.", INTEGRATION_SETTING_LABELS[source]));
  } catch (error) {
    showError("integration-settings-error", error);
  }
}

function renderSources() {
  const body = byId("source-table");
  body.replaceChildren();
  byId("source-empty").hidden = state.integrations.length > 0;
  if (!state.integrations.length) {
    byId("source-empty").replaceChildren(
      element("strong", { text: t("No integrations available") }),
      element("span", { text: t("The built-in integration catalogue could not be loaded.") }),
    );
    return;
  }
  for (const integration of state.integrations) {
    const category = SOURCE_CATEGORIES[integration.category] || SOURCE_CATEGORIES.generic;
    const select = element("select", {
      dataset: { integrationCategory: integration.id },
      disabled: !isAdmin(),
      attributes: { "aria-label": t("Category for {0}", t(integration.name)) },
    });
    for (const item of Object.values(SOURCE_CATEGORIES)) {
      select.append(element("option", { value: item.key, text: item.label }));
    }
    select.value = category.key;
    const details = element(
      "div",
      { className: "integration-input-chips" },
      integration.inputs.map((item) => badge(item.name, "input")),
    );
    body.append(element("tr", {}, [
      element("td", {}, [element("div", { className: "source-identity" }, [sourceIcon(integration.icon_key || integration.id), element("div", {}, [element("strong", { text: t(integration.name) }), element("small", { text: t("Built-in integration") })])])]),
      element("td", {}, details),
      element("td", {}, select),
    ]));
  }
}

async function saveSourceCategory(event) {
  const select = event.target.closest("[data-integration-category]");
  if (!select || !isAdmin()) return;
  const integrationId = select.dataset.integrationCategory;
  select.disabled = true;
  try {
    const response = await request("/integrations", {
      method: "PUT",
      body: { source: integrationId, category: select.value },
    });
    state.integrations = response.integrations || [];
    state.routeSourceOptions = response.route_options || [];
    renderSources();
    renderFlow();
    const integration = integrationBySource(integrationId);
    toast(t("{0} moved to {1}.", integration ? t(integration.name) : friendlyName(integrationId), SOURCE_CATEGORIES[select.value].label));
  } catch (error) {
    renderSources();
    toast(uiErrorMessage(error, t("Integration category could not be saved.")), "error");
  }
}

const destinationCardSignatures = new WeakMap();

function renderDestinations() {
  const container = byId("destination-list");
  const nextCards = [];
  const existingCards = new Map(
    [...container.querySelectorAll(":scope > .resource-card[data-destination-id]")]
      .map(card => [card.dataset.destinationId, card]),
  );
  if (!state.destinations.length) {
    container.replaceChildren();
    empty(container, t("No destinations"), t("Add an output to preview payloads and receive routed events."));
    return;
  }
  // The card reconciliation below only tracks destination cards, so a placeholder
  // painted while the workspace was still loading (or after a failed first
  // /destinations request) has to go before the cards are placed; otherwise it
  // survives between the cards and the admin private metadata cards and the
  // stylesheet collapses the grid to one column.
  for (const placeholder of container.querySelectorAll(":scope > .empty-state")) placeholder.remove();
  for (const item of state.destinations) {
    const editable = ownResource(item);
    // Only the owner or an administrator may send a test (the API refuses others).
    const canTest = editable || isAdmin();
    const assignedSources = destinationRouteSourcesForItem(
      item,
      state.routes || [],
      (source) => integrationBySource(source)?.id || source,
    );
    const routeIcons = element("div", {
      className: "destination-assigned-route-icons",
      attributes: { "aria-label": t("Assigned integrations"), role: "group" },
    }, assignedSources.map(({ source }) => {
      const icon = sourceIcon(source);
      const label = routeSourceDescriptor(source).integration;
      icon.alt = label;
      icon.title = label;
      return icon;
    }));
    // Some logos are wordmarks too small to read at this size: the count
    // says how many integrations send here, and its tooltip names them.
    if (assignedSources.length) {
      const names = assignedSources.map(({ source }) => routeSourceDescriptor(source).integration).join(", ");
      routeIcons.append(element("small", {
        className: "destination-assigned-route-count",
        text: countText("{0} integration|{0} integrations", assignedSources.length),
        title: names,
      }));
    }
    const actions = element("div", { className: "resource-actions" });
    if (editable) {
      actions.append(
        actionButton(t("Edit"), "edit-destination", item.id),
        actionButton(t("Send test"), "test-destination-card", item.id, "primary"),
        actionButton(t("Preview"), "preview-destination", item.id),
        actionButton(t("Delete"), "delete-destination", item.id, "danger"),
      );
    } else {
      actions.append(actionButton(t("Preview"), "preview-destination", item.id));
      if (canTest) {
        actions.append(actionButton(t("Send test"), "test-destination-card", item.id, "primary"));
      }
    }
    const testResult = destinationTestResult(item);
    const metaItems = [
      element("button", {
        className: `badge status-button ${item.enabled ? "success" : "danger"}`,
        text: item.enabled ? t("Enabled") : t("Disabled"),
        type: "button",
        disabled: !editable,
        dataset: { action: "toggle-destination", id: item.id, enabled: String(item.enabled === true) },
      }),
      element("button", {
        className: `badge status-button ${item.shared ? "success" : "warning"}`,
        text: item.shared ? t("Shared") : t("Private"),
        type: "button",
        disabled: !editable,
        dataset: { action: "toggle-destination-shared", id: item.id, shared: String(item.shared === true) },
      }),
    ];
    const ownerUsername = String(
      item.owner_username || (ownResource(item) ? state.user?.username : "") || "",
    ).trim();
    if (ownerUsername) {
      metaItems.push(element("span", {
        className: "badge destination-owner-badge",
        text: ownerUsername,
        dataset: { owner: ownerUsername },
      }));
    }
    if (!editable) {
      metaItems.push(element("span", {
        className: "badge destination-view-only-badge",
        text: t("View only"),
      }));
    }
    if (!item.secret_configured && ["discord", "teams", "slack", "webhook", "nowlert_mobile"].includes(item.output_type)) {
      metaItems.push(badge(t("Credentials required"), "danger"));
    }
    if (testResult) {
      const resultBadge = badge(
        testResult.success ? t("Last test passed") : t("Last test failed"),
        testResult.success ? "success" : "danger",
      );
      resultBadge.title = destinationTestDetail(testResult);
      resultBadge.dataset.testResult = testResult.success ? "passed" : "failed";
      metaItems.push(resultBadge);
    }
    const transportParts = webhookTransportCardParts(item);
    metaItems.push(...transportParts.badges);
    const meta = element("div", { className: "resource-meta" }, metaItems);
    const testFailure = testResult && !testResult.success
      ? element("small", {
          className: "destination-test-detail",
          text: destinationTestDetail(testResult),
        })
      : null;
    const card = element("article", {
      className: "resource-card",
      dataset: { destinationId: item.id },
    }, [
      element("div", { className: "resource-heading" }, [
        element("div", { className: "resource-identity" }, [
          element("span", { className: "resource-icon" }, outputIcon(item.output_type)),
          element("div", {}, [userDataText("strong", item.name), element("small", {}, [OUTPUT_NAMES[item.output_type] || friendlyName(item.output_type), " · ", item.settings.channel_name ? userDataText("span", item.settings.channel_name) : t("Channel not labelled")])]),
        ]),
        routeIcons,
      ]),
      meta,
      testFailure,
      ...transportParts.notes,
      actions,
    ]);
    // The icon row above comes from state.routes, so the signature has to follow the
    // assigned sources too: a card painted before /routes answered (or after it
    // failed) otherwise keeps an empty row through every later render.
    const signature = JSON.stringify({
      item,
      testResult,
      editable,
      canTest,
      ownerUsername,
      assignedSources: assignedSources.map(({ key }) => key),
    });
    const existing = existingCards.get(item.id);
    if (existing) {
      if (destinationCardSignatures.get(existing) !== signature) {
        existing.replaceChildren(...card.childNodes);
        destinationCardSignatures.set(existing, signature);
      }
      existingCards.delete(item.id);
      nextCards.push(existing);
    } else {
      destinationCardSignatures.set(card, signature);
      nextCards.push(card);
    }
  }
  for (const obsolete of existingCards.values()) obsolete.remove();
  nextCards.forEach((card, index) => {
    const current = container.children[index];
    if (current !== card) container.insertBefore(card, current || null);
  });
}

function destinationName(id) {
  const item = state.destinations.find((candidate) => candidate.id === id);
  return item ? item.name : t("Unavailable destination");
}

function destinationTypeName(id) {
  const item = state.destinations.find((candidate) => candidate.id === id);
  return item ? (OUTPUT_NAMES[item.output_type] || friendlyName(item.output_type)) : t("Unavailable destination");
}

const ROUTE_ALL_EVENT_FILTERS = {
  severities: new Set([
    "debug",
    "information",
    "warning",
    "error",
    "critical",
    "failure",
  ]),
  statuses: new Set([
    "active",
    "resolved",
    "firing",
    "recovered",
    "success",
    "skipped",
    "failure",
  ]),
};

function routeFilterValuesForSource(source = "", key) {
  const fallback = ROUTE_ALL_EVENT_FILTERS[key];

  if (source === "*") {
    return fallback ? [...fallback] : [];
  }

  const integration = integrationBySource(source);

  if (!integration || !integration.route_filters) {
    return fallback ? [...fallback] : [];
  }

  const configured = integration.route_filters[key];

  if (!Array.isArray(configured)) return [];

  return [
    ...new Set(
      configured
        .map((value) => String(value || "").trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function routeFilterHasAllEvents(key, values, source = "") {
  const availableValues = routeFilterValuesForSource(source, key);
  const available = new Set(availableValues);

  if (
    !available.size
    || !Array.isArray(values)
    || values.length !== available.size
  ) {
    return false;
  }

  const selected = new Set(
    values.map((value) => String(value || "").toLowerCase()),
  );

  return (
    selected.size === available.size
    && [...available].every((value) => selected.has(value))
  );
}

function filterSummary(filters, source = "") {
  const parts = [];

  const labels = {
    severities: t("Include severity"),
    statuses: t("Include status"),
    hosts: t("Include host"),
    events: t("Include event"),
    exclude_severities: t("Exclude severity"),
    exclude_statuses: t("Exclude status"),
    exclude_hosts: t("Exclude host"),
    exclude_events: t("Exclude event"),
  };

  const fullLabels = {
    severities: t("All Severities"),
    statuses: t("All Statuses"),
  };

  for (const key of Object.keys(labels)) {
    const values = filters && filters[key];
    if (!Array.isArray(values) || !values.length) continue;

    const enumeratedKey = key.startsWith("exclude_")
      ? key.slice("exclude_".length)
      : key;

    if (
      ["severities", "statuses"].includes(enumeratedKey)
      && !routeFilterValuesForSource(source, enumeratedKey).length
    ) {
      continue;
    }

    if (
      (key === "severities" || key === "statuses")
      && routeFilterHasAllEvents(key, values, source)
    ) {
      parts.push(fullLabels[key]);
      continue;
    }

    if (
      key === "exclude_severities"
      && routeFilterHasAllEvents(
        "severities",
        values,
        source,
      )
    ) {
      parts.push(t("{0}: All Events", labels[key]));
      continue;
    }

    if (
      key === "exclude_statuses"
      && routeFilterHasAllEvents(
        "statuses",
        values,
        source,
      )
    ) {
      parts.push(t("{0}: All Events", labels[key]));
      continue;
    }

    const shown = enumeratedKey === "severities" || enumeratedKey === "statuses"
      ? values.map(capitalize)
      : values.map((value) => String(value));
    parts.push(t("{0}: {1}", labels[key], shown.join(", ")));
  }

  const fullOnly = new Set(
    Object.values(fullLabels),
  );

  if (
    parts.length
    && parts.every((part) => fullOnly.has(part))
  ) {
    return t("All Events");
  }

  if (
    parts.length === 1
    && filters
    && filters.severities
    && filters.severities.length === 1
    && filters.severities[0] === "critical"
  ) {
    return t("Just Critical");
  }

  return parts.join(" · ") || t("All Events");
}

function renderTokens() {
  const body = byId("token-table");
  body.replaceChildren();
  byId("token-empty").hidden = state.tokens.length > 0;
  if (!state.tokens.length) {
    byId("token-empty").replaceChildren(element("strong", { text: t("No Event API tokens") }), element("span", { text: t("Issue a source-scoped token for an external application that posts to /api/v2/events, or for an HTTP integration webhook or Redfish subscription.") }));
    return;
  }
  for (const item of state.tokens) {
    const yamlManaged = item.management === "yaml";
    const unavailable = yamlManaged && item.credential_available === false;
    const revoked = Boolean(item.revoked_at);
    const inactive = item.enabled === false || unavailable;
    const actions = element("div", { className: "row-actions" });
    if (!revoked) {
      actions.append(
        actionButton(t("Delete"), "delete-token", item.id, "danger"),
      );
      if (!yamlManaged) actions.prepend(actionButton(t("Rotate"), "rotate-token", item.id));
    }
    body.append(element("tr", {}, [
      element("td", {}, [element("strong", { text: item.name }), element("small", { text: yamlManaged ? t("Configured credential · {0}", item.credential_source) : t("Issued credential · version {0}", item.version) })]),
      element("td", { text: item.source_scopes.map(sourceName).join(", ") || t("None") }),
      element("td", { text: t("{0}/min", formatNumber(item.rate_limit_per_minute)) }),
      element("td", { text: item.last_used_at ? relativeTime(item.last_used_at) : t("Never used") }),
      element("td", {}, element("button", {
        className: `badge status-button ${unavailable || revoked ? "danger" : inactive ? "warning" : "success"}`,
        text: unavailable ? t("Credential unavailable") : revoked ? t("Revoked") : inactive ? t("Inactive") : t("Active"),
        type: "button",
        disabled: unavailable || revoked,
        dataset: { action: "toggle-token", id: item.id },
      })),
      element("td", {}, actions),
    ]));
  }
}

function renderDeliveries() {
  const query = byId("delivery-search").value.trim().toLowerCase();
  const items = state.deliveries.filter((item) => JSON.stringify([item.source, item.device_name, item.event_name, item.title, item.outcome, item.safe_error, item.error_code]).toLowerCase().includes(query));
  const container = byId("delivery-list");
  container.replaceChildren();
  if (!items.length) {
    empty(container, query ? t("No matching deliveries") : t("No delivery history"), query ? t("Try a different search.") : t("Delivery attempts appear after matched events are submitted."));
    return;
  }
  for (const item of items) {
    const delivered = ["delivered", "success"].includes(item.outcome);
    const semantic = String(item.event_status || item.severity || item.outcome || "").toLowerCase();
    const semanticFailure = ["error", "failure", "failed", "critical", "severe"].includes(semantic);
    const semanticInformation = ["information", "info", "informational"].includes(semantic);
    const style = semanticFailure ? "danger" : semanticInformation ? "information" : delivered ? "success" : item.retryable ? "warning" : "danger";
    const error = deliveryErrorText(item, delivered ? t("Delivery completed") : t("No transport error reported"));
    const title = item.event_name || item.title;
    const heading = [
      item.device_name ? userDataText("span", item.device_name) : sourceName(item.source),
      " • ",
      title ? userDataText("span", title) : (item.device_name ? t("Event") : t("Untitled event")),
    ];
    const statusText = capitalize(item.event_status || item.severity || item.outcome);
    container.append(element("article", { className: `timeline-item ${style}` }, [
      element("span", { className: "event-indicator", text: semanticFailure ? "!" : semanticInformation ? "i" : delivered ? "✓" : "!" }),
      element("div", {}, [
        element("strong", {}, heading),
        element("small", { className: "delivery-context" }, [
          sourceName(item.source), ` • ${semanticFailure ? "🚨" : "✓"} `, statusText,
          ...(item.device_name ? [" • 📍 ", userDataText("span", item.device_name)] : []),
        ]),
        element("p", { className: "event-description", text: item.event_description || error }),
        element("div", { className: "resource-meta" }, [keyedBadge(item.delivery_status === "accepted" ? t("Accepted") : delivered ? t("Delivered") : capitalize(item.outcome), delivered ? "success" : "danger", `outcome:${item.delivery_status === "accepted" ? "accepted" : item.outcome || ""}`), keyedBadge(capitalize(item.severity), style, `level:${String(item.severity || "").toLowerCase()}`), keyedBadge(statusText, style, `level:${String(item.event_status || item.severity || item.outcome || "").toLowerCase()}`), badge(t("Attempt {0}", formatNumber(item.attempt_number))), badge(t("Input {0}", item.input_type || sourceInputType(item.source))), item.response_status ? badge(t("Destination HTTP {0}", item.response_status)) : null]),
      ]),
      element("div", { className: "timeline-meta" }, [element("span", { text: formatTime(item.completed_at || item.created_at) }), item.retryable ? element("small", { text: t("Retryable") }) : null]),
    ]));
  }
}

// The stored values whose label, as this page shows it in the user's
// language, contains the search text: a search for "Fehlgeschlagen" finds
// outcome "failed". Paged lists send them with the search, so the server
// matches labels on pages the browser has not loaded (SRCH-I18N-1).
function labelSearchValues(search, values, label) {
  const needle = String(search || "").trim().toLocaleLowerCase();
  if (!needle) return [];
  const matches = new Set();
  for (const value of values || []) {
    const raw = String(value ?? "");
    if (raw && String(label(raw) ?? "").toLocaleLowerCase().includes(needle)) matches.add(raw);
  }
  // The server takes at most 100 values per label.
  return [...matches].slice(0, 100);
}

// The label parameters of a paged list's search: { key: [values] }, only
// the keys with a match.
function labelSearchQuery(search, sources) {
  const query = {};
  for (const [key, values, label] of sources) {
    const matches = labelSearchValues(search, values, label);
    if (matches.length) query[key] = matches;
  }
  return query;
}

// Action words read as the WebUI names the thing elsewhere: a destination's
// "secret" is its credential. tools/i18n_extract.mjs
// catalogues the labels with the same words.
const AUDIT_ACTION_PARTS = { secret: "Credential", oauth: "OAuth" };

function auditActionLabel(value) {
  const parts = String(value || "")
    .split(".")
    .filter(Boolean)
    .map((part) => AUDIT_ACTION_PARTS[part] || capitalizeText(part));

  if (!parts.length) return t("Unknown action");
  // An action without a catalogued label (from an older or newer release)
  // shows its parts translated; tools/i18n_extract.mjs catalogues each part.
  // Only an exact entry counts: a pattern such as "Destination · {0}" would
  // fill in the untranslated part.
  const label = parts.join(" · ");
  const catalogue = typeof I18N_CATALOGUE === "undefined" ? null : I18N_CATALOGUE;
  const catalogued = !catalogue || catalogue.exact.has(i18nKey(label));
  return catalogued ? t(label) : parts.map((part) => t(part)).join(" · ");
}

// Readable, translated names of the resource types the Audit log records.
const AUDIT_RESOURCE_LABELS = {
  api_token: t("Event API token"),
  application: t("Application"),
  backup: t("Backup"),
  backup_target: t("Backup destination"),
  configuration: t("Configuration"),
  destination: t("Destination"),
  destination_filter: t("Destination filter"),
  email_group: t("Email Alerts group"),
  email_mailbox: t("Mailbox"),
  email_message: t("Email message"),
  email_rule: t("Email Alerts rule"),
  event: t("Event"),
  filter: t("Filter"),
  input: t("Input"),
  integration: t("Integration"),
  platform: t("Platform"),
  platform_state: t("Platform state"),
  route: t("Route"),
  secret: t("Secret"),
  session: t("Session"),
  settings: t("Settings"),
  state_backup: t("Recovery snapshot"),
  token: t("Event API token"),
  user: t("User"),
};
function auditResourceLabel(value) {
  const key = String(value || "platform").toLowerCase();
  return AUDIT_RESOURCE_LABELS[key] || friendlyName(value);
}

// The platform settings the server can change (SettingsStore.validate in
// src/storage/settings.py); the audit log writes them as "platform:<key>".
const AUDIT_SETTINGS_RESOURCE_LABELS = {
  "platform:regional": t("Regional settings"),
  "platform:backups": t("Scheduled backups"),
  "platform:housekeeping": t("Housekeeping"),
};
// The readable name of an audit event's resource; the raw ID is shown under it.
function auditResourceTitle(item) {
  return AUDIT_SETTINGS_RESOURCE_LABELS[String(item?.resource_id || "")] || auditResourceLabel(item?.resource_type);
}

function auditActorLabel(item) {
  if (item.actor_username) return item.actor_username;

  if (item.actor_user_id) {
    return t("User {0}", String(item.actor_user_id).slice(0, 8));
  }

  if (item.action === "session.login" && item.outcome !== "success") {
    return t("Unauthenticated");
  }

  // Deleting a user clears the actor of their events (ON DELETE SET NULL).
  // An event keeps its actor's name: "Deleted user (name)". An
  // older one is a user's when it is a sign-in, sign-out or MFA step: it is
  // not a system event.
  const details = item.details && typeof item.details === "object" ? item.details : {};
  if (details.actor_username) {
    const username = String(details.actor_username);
    return t("Deleted user ({0})", username);
  }
  if (String(item.action || "").startsWith("session.") || details.actor_user_id) {
    return t("Deleted user");
  }

  return t("System");
}

// An audit detail as shown: the server's delivery error (safe_error) is
// translated or replaced by a general message; every other value, which can
// be the sender's or the user's own text, is shown as it is.
// The label of every detail key the server records in the Audit log, in
// the user's language; tests/test_audit_detail_labels.py
// fails when the server records a key that is missing here.
const AUDIT_DETAIL_LABELS = {
  active_content_blocked: t("Active content blocked"),
  added_route_ids: t("Added routes"),
  allow_rules: t("Allow rules"),
  application_version: t("Application version"),
  archived: t("Archived"),
  attachments: t("Attachments"),
  attempts: t("Attempts"),
  audit_deleted: t("Audit events deleted"),
  authority: t("Configuration authority"),
  backup_id: t("Backup"),
  backup_runs_deleted: t("Backup runs deleted"),
  block_rules: t("Block rules"),
  bypass_quiet_window: t("Quiet window bypassed"),
  can_edit_destination: t("Can edit destination"),
  can_manage_filters: t("Can manage filters"),
  category: t("Category"),
  changed: t("Changed"),
  checks: t("Checks"),
  classification: t("Classification"),
  code: t("Code"),
  completed_at: t("Completed"),
  condition_field: t("Condition field"),
  config_included: t("Configuration included"),
  config_restored: t("Configuration restored"),
  configuration_backup: t("Configuration backup"),
  configured: t("Credential set"),
  connection_updated: t("Connection updated"),
  created: t("New messages"),
  created_at: t("Created"),
  cursor_changed: t("Sync position changed"),
  delivered: t("Delivered"),
  deliveries_deleted: t("Deliveries deleted"),
  destination: t("Destination"),
  destination_ids: t("Destinations"),
  destination_name: t("Destination"),
  destinations: t("Destinations"),
  destinations_created: t("Destinations created"),
  duplicates: t("Duplicates"),
  duration_ms: t("Duration"),
  email_messages_deleted: t("Email messages deleted"),
  email_processing_deleted: t("Email processing records deleted"),
  email_raw_content_deleted: t("Raw email content deleted"),
  steps_given_way: t("Steps redone after giving way to readers"),
  enabled: t("Enabled"),
  error_code: t("Error code"),
  external_path: t("External path"),
  failed: t("Failed"),
  filters: t("Filters"),
  filters_created: t("Filters created"),
  group_id: t("Group"),
  id: t("ID"),
  input: t("Input"),
  key: t("Key"),
  kind: t("Kind"),
  last_sync_at: t("Last synchronization"),
  mailbox_id: t("Mailbox"),
  match_mode: t("Match mode"),
  matched: t("Matched"),
  matched_conditions: t("Matched conditions"),
  matched_routes: t("Matched routes"),
  message_id: t("Message"),
  name: t("Name"),
  namespace: t("Namespace"),
  observed: t("Messages seen"),
  outcome: t("Outcome"),
  output_type: t("Destination type"),
  owner: t("Owner"),
  owner_user_id: t("Owner"),
  period: t("Period"),
  previous: t("Previous value"),
  previous_action: t("Previous action"),
  private_operation: t("Private operation"),
  provider: t("Provider"),
  quiet_window_seconds: t("Quiet window (seconds)"),
  reason: t("Reason"),
  remaining: t("Remaining"),
  remote_content_blocked: t("Remote content blocked"),
  removed: t("Credential removed"),
  removed_route_ids: t("Removed routes"),
  replay: t("Replay"),
  request_client: t("Client address"),
  request_method: t("Request method"),
  request_path: t("Request path"),
  request_user_agent: t("Browser"),
  response_status: t("HTTP status"),
  restart_required: t("Restart required"),
  result_recorded: t("Result recorded"),
  resulting_classification: t("Resulting classification"),
  resulting_severity: t("Resulting severity"),
  retryable: t("Retryable"),
  role: t("Role"),
  rotated: t("Credential replaced"),
  routes: t("Routes"),
  routes_created: t("Routes created"),
  rule_id: t("Rule"),
  safe_error: t("Error"),
  safety_backup_id: t("Safety backup"),
  schema_version: t("Schema version"),
  secret_files: t("Secret files"),
  secrets_exported: t("Secrets exported"),
  sessions_deleted: t("Sessions deleted"),
  sessions_revoked: t("Sessions revoked"),
  settings_imported: t("Settings imported"),
  settings_redacted: t("Settings redacted"),
  shared: t("Shared"),
  size_bytes: t("Size"),
  source: t("Source"),
  state_backup: t("State backup"),
  status: t("Status"),
  target: t("Target"),
  // A backup run's or backup settings' target_id is a backup destination,
  // not a delivery target.
  target_id: t("Backup destination"),
  tokens_imported: t("Tokens imported"),
  transport: t("Transport"),
  type: t("Type"),
  user_id: t("User"),
  username: t("Username"),
  // The actor kept in each event (AUDIT_ACTOR_KEYS in audit_events.py).
  actor_user_id: t("User"),
  actor_username: t("Username"),
  version: t("Version"),
  warnings: t("Warnings"),
  xo_routes_migrated: t("Xen Orchestra routes migrated"),
};

function auditDetailLabel(key) {
  return Object.hasOwn(AUDIT_DETAIL_LABELS, String(key)) ? AUDIT_DETAIL_LABELS[key] : friendlyName(key);
}

// Detail values that are words of Nowlert's vocabulary, not the user's data.
const AUDIT_VOCABULARY_KEYS = new Set(["outcome", "status", "classification", "previous_action", "resulting_classification", "resulting_severity"]);

// Readable names of the fixed values some details record: a raw value is never shown when Nowlert has a name for it.
const AUDIT_VALUE_LABELS = {
  // Event API token roles (src/storage/api_tokens.py) and user roles.
  role: { admin: t("Administrator"), application: t("Application"), user: t("User") },
  // The import formats (ImportPlan.kind in src/storage/portability.py).
  kind: { portable: t("Portable configuration"), v1_yaml: t("YAML configuration (version 1)") },
  // Backup destination types: "Local" is a word, NFS and SMB protocol names.
  type: { local: t("Local"), nfs: "NFS", smb: "SMB" },
  // Why an email was not delivered or a destination was not used.
  reason: {
    already_processed: t("Already processed"),
    classification_ignore: t("Matched an Ignore rule"),
    destination_disabled: t("Destination disabled"),
    message_content_unavailable: t("Message content unavailable"),
    no_matching_route: t("No route to a destination"),
    no_matching_rule: t("No matching rule"),
    processing_exception: t("Processing error"),
    quiet_window: t("Suppressed by the quiet window"),
    // A private-network approval withdrawn because the target moved.
    target_changed: t("Delivery target changed"),
  },
  // A changed setting (SettingsStore.validate in src/storage/settings.py).
  namespace: { platform: t("Platform"), integration: t("Integration settings") },
  key: { regional: t("Regional settings"), backups: t("Scheduled backups"), housekeeping: t("Housekeeping") },
  // Mailbox providers, as the Email Alerts page names them.
  provider: { gmail: t("Gmail"), microsoft_365: t("Microsoft 365"), imap: t("IMAP / IMAPS") },
};

// A housekeeping run's period (HousekeepingService.run): the scheduler's
// "daily:YYYY-MM-DD" or a manual run's "manual:<id>".
function auditPeriodText(value) {
  const daily = String(value).match(/^daily:(\d{4})-(\d{2})-(\d{2})$/);
  if (daily) {
    // The run's day as a formatted date.
    const shown = new Intl.DateTimeFormat(state.preferences.language || "en-GB", {
      year: "numeric", month: "short", day: "2-digit", timeZone: "UTC",
    }).format(Date.UTC(Number(daily[1]), Number(daily[2]) - 1, Number(daily[3])));
    return t("Daily run on {0}", shown);
  }
  // A run that goes on removing a large backlog: its day.
  const continued = String(value).match(/^continue:(\d{4})-(\d{2})-(\d{2})T\d{2}:\d$/);
  if (continued) {
    const shown = new Intl.DateTimeFormat(state.preferences.language || "en-GB", {
      year: "numeric", month: "short", day: "2-digit", timeZone: "UTC",
    }).format(Date.UTC(Number(continued[1]), Number(continued[2]) - 1, Number(continued[3])));
    return t("Continued run on {0}", shown);
  }
  if (String(value).startsWith("manual:")) return t("Manual run");
  return value;
}

// Readable messages for the mailbox connection codes the server records
// (MailboxConnectionError in src/inputs/email_mailboxes.py).
const MAILBOX_ERROR_MESSAGES = {
  authentication_required: t("The mailbox must be authorized again."),
  credentials_invalid: t("The mail provider rejected the mailbox credentials."),
  credentials_missing: t("The mailbox credentials are missing."),
  mailbox_sync_failed: t("The mailbox could not synchronize."),
  mailbox_unavailable: t("The mailbox is not available."),
  provider_message_missing: t("The mail provider no longer has the message."),
  provider_not_configured: t("The mail provider is not configured."),
  provider_request_failed: t("The mail provider rejected the request."),
  provider_response_invalid: t("The mail provider returned a response Nowlert could not read."),
  provider_unreachable: t("The mail provider could not be reached."),
  sync_cursor_expired: t("The mailbox synchronization position expired."),
  sync_cursor_invalid: t("The mailbox synchronization position is invalid."),
  tls_failed: t("The secure connection to the mail provider failed."),
};

// The message of an error code a detail records: a delivery code, a mailbox
// code, or a failed mailbox authorization ("oauth_<provider code>").
function auditCodeMessage(code) {
  if (Object.hasOwn(MAILBOX_ERROR_MESSAGES, code)) return MAILBOX_ERROR_MESSAGES[code];
  if (code.startsWith("oauth_")) return t("Mailbox authorization failed.");
  return errorCodeMessage(code);
}

function auditDetailShown(key, value) {
  // A value the audit log withheld when it was written.
  if (value === "<redacted>") return t("Withheld");
  if (AUDIT_VOCABULARY_KEYS.has(key) && typeof value === "string" && value) return capitalize(value);
  // A time the server records (created_at, completed_at, last_sync_at).
  if (/_at$/.test(String(key)) && Number(value) > 0) return formatTime(value);
  if (key === "size_bytes" && typeof value === "number") return formatBytes(value);
  // How many credential files a recovery snapshot holds (an older snapshot
  // without the count records -1).
  if (key === "secret_files" && typeof value === "number") return value < 0 ? t("Unknown") : formatNumber(value);
  if (key === "safe_error" && typeof value === "string" && value) {
    return serverText(value, t("This detail has no translation; it is written to the browser console."));
  }
  if (typeof value === "string" && Object.hasOwn(AUDIT_VALUE_LABELS, key) && Object.hasOwn(AUDIT_VALUE_LABELS[key], value)) {
    return AUDIT_VALUE_LABELS[key][value];
  }
  if (key === "key" && typeof value === "string" && Object.hasOwn(INTEGRATION_SETTING_LABELS, value)) {
    return INTEGRATION_SETTING_LABELS[value];
  }
  // A reason the server words (catalogued), for example why a private-
  // network approval was withdrawn.
  if (key === "reason" && typeof value === "string" && translatable(value)) {
    return t(value);
  }
  if ((key === "code" || key === "error_code") && typeof value === "string" && value) return auditCodeMessage(value);
  // A route's source by its integration name; "*" is every source.
  if (key === "source" && typeof value === "string" && value) return value === "*" ? t("All sources") : sourceName(value);
  if (key === "period" && typeof value === "string" && value) return auditPeriodText(value);
  // Destination IDs (a route's destinations) as a count; the names open
  // under it.
  if (key === "destination_ids" && Array.isArray(value)) return countText("{0} destination|{0} destinations", value.length);
  // Route IDs mean nothing to a reader: how many routes changed.
  if (/^(added|removed)_route_ids$/.test(String(key)) && Array.isArray(value)) return countText("{0} route|{0} routes", value.length);
  // Import warnings are long sentences cut short when recorded: their number.
  if (key === "warnings" && Array.isArray(value)) return countText("{0} warning|{0} warnings", value.length);
  // A destination type by its name, as Delivery history shows it, so a
  // search for the name finds it (SRCH-I18N-1).
  if (key === "output_type" && typeof value === "string" && Object.hasOwn(OUTPUT_NAMES, value)) {
    return outputTypeName(value);
  }
  return value;
}

// The entries behind a counted detail: a route or destination by its name
// (its ID once it is gone), an import warning as a translated sentence where one
// exists, otherwise as the server wrote it. IDs and warnings name things,
// never credentials.
// The server names the routes that still exist (route_names on the event);
// the stored (actual) routes and the route picker's routes are the fallback.
function auditDetailItems(key, value, item = null) {
  if (!Array.isArray(value)) return [];
  if (/^(added|removed)_route_ids$/.test(String(key))) {
    const routes = [...(state.actualRoutes || []), ...(state.routes || [])];
    return value.map((id) => {
      const named = item?.route_names && Object.hasOwn(item.route_names, String(id)) ? item.route_names[String(id)] : "";
      return named || routes.find((route) => String(route.id) === String(id))?.name || String(id);
    });
  }
  if (key === "destination_ids") {
    return value.map((id) => (state.destinations || []).find((item) => String(item.id) === String(id))?.name || String(id));
  }
  if (key === "warnings") return value.map((text) => auditWarningText(String(text)));
  return [];
}

function auditWarningText(text) {
  const shown = importIssueText({ kind: "warning", text });
  const untranslated = [
    t("This item has a warning that has no translation; it is written to the browser console."),
    t("The import has a warning that has no translation; it is written to the browser console."),
  ];
  return untranslated.some((message) => shown.includes(message)) ? text : shown;
}

function auditDetailValue(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? t("Yes") : t("No");
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

// The actor kept in an event's details is shown as its user, not again
// among the details.
const AUDIT_ACTOR_DETAIL_KEYS = new Set(["actor_user_id", "actor_username"]);

function auditDetailsText(details) {
  if (!details || typeof details !== "object") return t("No additional details");

  const entries = Object.entries(details).filter(([key]) => !AUDIT_ACTOR_DETAIL_KEYS.has(key));
  if (!entries.length) return t("No additional details");

  return entries
    .map(([key, value]) => t("{0}: {1}", auditDetailLabel(key), auditDetailValue(auditDetailShown(key, value))))
    .join(" · ");
}

function renderAudit() {
  const query = byId("audit-search").value.trim().toLowerCase();

  const items = state.audit
    .filter((item) => JSON.stringify([
      item.action,
      item.actor_username,
      item.actor_user_id,
      item.resource_type,
      item.resource_id,
      item.outcome,
      item.details,
    ]).toLowerCase().includes(query))
    .slice(0, state.auditPageSize);

  const body = byId("audit-table");
  body.replaceChildren();
  byId("audit-empty").hidden = items.length > 0;

  if (!items.length) {
    byId("audit-empty").replaceChildren(
      element("strong", {
        text: query ? t("No matching audit events") : t("No audit events"),
      }),
      element("span", {
        text: query
          ? t("Try a different search.")
          : t("Security-relevant activity appears here."),
      }),
    );
    return;
  }

  for (const item of items) {
    const actor = auditActorLabel(item);
    const resource = auditResourceTitle(item);
    // A destination's name when the event carries it, otherwise its ID.
    const resourceId = typeof item.details?.destination === "string" && item.details.destination
      ? item.details.destination
      : String(item.resource_id || "");

    body.append(element("tr", {}, [
      element("td", { text: formatTime(item.created_at) }),
      element("td", {}, [
        element("strong", { text: auditActionLabel(item.action) }),
      ]),
      element("td", {}, [
        element("strong", { text: actor }),
        item.actor_user_id
          ? element("small", {
              text: t("ID {0}", String(item.actor_user_id).slice(0, 8)),
              title: String(item.actor_user_id),
            })
          : element("small", { text: t("No authenticated user") }),
      ]),
      element("td", {}, [
        element("strong", { text: resource }),
        resourceId
          ? element("code", { text: resourceId, title: resourceId })
          : element("small", { text: t("Platform-level action") }),
      ]),
      element(
        "td",
        {},
        badge(
          capitalize(item.outcome || "unknown"),
          // A housekeeping run that goes on in the next run;
          // any other "partial" (a restore stopped partway) is a warning, as
          // in the Audit workbench.
          item.outcome === "success" ? "success"
            : item.outcome === "partial" ? (item.action === "housekeeping.run" ? "partial" : "warning") : "danger",
        ),
      ),
      element(
        "td",
        {},
        element("small", { text: auditDetailsText(item.details) }),
      ),
    ]));
  }
}

function renderUsers() {
  const body = byId("user-table");
  body.replaceChildren();
  if (!isAdmin()) return;
  for (const item of state.users) {
    const self = item.id === state.user.id;
    const enabled = item.enabled !== false;
    const actions = element("div", { className: "row-actions" });
    if (!self) {
      actions.append(
        actionButton(t("Reset password"), "reset-user", item.id),
        actionButton(t("Delete"), "delete-user", item.id, "danger"),
      );
    }
    body.append(element("tr", {}, [
      element("td", {}, element("div", { className: "user-cell" }, [avatarElement(item), element("div", {}, [element("strong", { text: item.username }), element("small", { text: self ? t("Current account") : item.id.slice(0, 8) })])])),
      element("td", { text: item.role === "admin" ? t("Administrator") : t("User") }),
      element("td", { text: formatTime(item.last_login_at) }),
      // A switch: it shows
      // only its knob and colour, and its name is fixed ("Account enabled:
      // alice") while aria-checked carries the state. The state word beside
      // it ("Enabled" / "Disabled") is plain text for sighted users only; it
      // is never the switch's label, and it is hidden from screen readers,
      // which already hear on or off. One expression drives all of it.
      element("td", {}, element("div", { className: "user-status-cell" }, [
        element("button", {
          className: `badge status-button user-status-switch ${enabled ? "success" : "danger"}`,
          type: "button",
          disabled: self,
          attributes: {
            role: "switch",
            "aria-checked": String(enabled),
            "aria-label": t("Account enabled: {0}", item.username),
          },
          dataset: { action: "toggle-user", id: item.id },
        }),
        element("span", {
          className: `user-status-text ${enabled ? "is-enabled" : "is-disabled"}`,
          text: enabled ? t("Enabled") : t("Disabled"),
          attributes: { "aria-hidden": "true" },
        }),
      ])),
      element("td", {}, actions),
    ]));
  }
}

function formatBytes(value) {
  const bytes = Number(value || 0);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return t("{0} KiB", formatNumber(bytes / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
  return t("{0} MiB", formatNumber(bytes / (1024 * 1024), { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
}

function formatClockValue(value) {
  const [rawHour, rawMinute] = String(value || "00:00").split(":");
  const hour = Number(rawHour);
  const minute = String(rawMinute || "00").padStart(2, "0");
  if (state.preferences.time_format === "12") {
    return `${hour % 12 || 12}:${minute} ${hour < 12 ? t("AM") : t("PM")}`;
  }
  return `${String(hour).padStart(2, "0")}:${minute}`;
}

function renderClockOptions(select, selected) {
  if (!select) return;
  const current = String(selected || "00:00");
  const values = [];
  for (let hour = 0; hour < 24; hour += 1) {
    for (const minute of [0, 15, 30, 45]) {
      values.push(`${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
    }
  }
  if (!values.includes(current)) values.push(current);
  values.sort();
  select.replaceChildren(...values.map((value) =>
    element("option", { value, text: formatClockValue(value) })
  ));
  select.value = current;
}

function renderHousekeepingTimeOptions() {
  const value = state.housekeepingSettings?.time || "03:15";
  renderClockOptions(byId("housekeeping-time"), value);
}

function renderBackupTimeOptions() {
  const value = state.backupSettings?.time || "02:00";
  renderClockOptions(byId("backup-time"), value);
}

// The parts of a snapshot's detail line, each its own text node so that each
// is translated.
// "Local" is a word (translated); NFS and SMB are protocol names.
function backupTargetTypeLabel(type) {
  const value = String(type || "").toLowerCase();
  return value === "local" ? t("Local") : value.toUpperCase();
}

function backupSnapshotDetail(item) {
  const parts = [
    item.config_included ? t("Full snapshot") : t("Legacy state-only"),
    countText("{0} file|{0} files", item.secret_files),
    t("DB schema {0}", item.schema_version),
  ];
  if (item.application_version) parts.push(`v${String(item.application_version).replace(/^v/i, "")}`);
  return parts.flatMap((part, index) => (index ? [" · ", part] : [part]));
}

function backupScheduleSummary() {
  const settings = state.backupSettings || {};
  const schedule = String(settings.schedule || "disabled");
  if (schedule === "disabled") {
    return { count: "0", detail: t("Disabled") };
  }
  const time = formatClockValue(settings.time || "02:00");
  if (schedule === "daily") {
    return { count: "1", detail: t("Daily · {0}", time) };
  }
  if (schedule === "weekly") {
    const days = [t("Monday"), t("Tuesday"), t("Wednesday"), t("Thursday"), t("Friday"), t("Saturday"), t("Sunday")];
    return { count: "1", detail: t("Weekly · {0}, {1}", t(days[Number(settings.weekday || 0)]), time) };
  }
  return { count: "1", detail: t("Monthly · day {0}, {1}", formatNumber(Number(settings.day || 1)), time) };
}

function backupNextRunLabel(settings) {
  const schedule = String(settings?.schedule || "disabled");
  const time = formatClockValue(settings?.time || "02:00");
  if (schedule === "disabled") return t("Next run: Disabled");
  if (schedule === "daily") return t("Next run: Daily at {0}", time);
  if (schedule === "weekly") {
    const days = [t("Monday"), t("Tuesday"), t("Wednesday"), t("Thursday"), t("Friday"), t("Saturday"), t("Sunday")];
    return t("Next run: {0} at {1}", t(days[Number(settings?.weekday || 0)]), time);
  }
  return t("Next run: Day {0} at {1}", formatNumber(Number(settings?.day || 1)), time);
}

function backupSystemHealth() {
  const incomplete = Array.isArray(state.incompleteBackups) ? state.incompleteBackups.length : 0;
  if (incomplete) {
    // An incomplete or damaged local snapshot needs the administrator.
    return {
      label: t("Attention"),
      note: countText("{0} incomplete or damaged snapshot|{0} incomplete or damaged snapshots", incomplete),
      healthy: false,
    };
  }
  const enabled = state.backupTargets.filter((item) => item.enabled);
  if (!enabled.length) {
    // Only the local recovery snapshots protect the installation: amber,
    // never "Ready" or "All systems healthy".
    return { label: t("Local only"), note: t("No external destinations enabled"), healthy: false, noDestination: true };
  }
  const writable = enabled.filter((item) => item.last_test_outcome === "success").length;
  const healthy = writable === enabled.length && state.externalBackupErrors.length === 0;
  return healthy
    ? { label: t("Healthy"), note: t("All destinations writable"), healthy: true }
    : { label: t("Attention"), note: tPlural("{0} of {1} destination verified writable|{0} of {1} destinations verified writable", enabled.length, formatNumber(writable), formatNumber(enabled.length)), healthy: false };
}

function renderBackupOverview() {
  if (!isAdmin()) return;
  const counts = { local: 0, nfs: 0, smb: 0 };
  for (const item of state.backupTargets) {
    if (Object.hasOwn(counts, item.type)) counts[item.type] += 1;
  }
  const destinationTotal = state.backupTargets.length;
  const destinationNote = destinationTotal
    ? t("{0} local · {1} NFS · {2} SMB", formatNumber(counts.local), formatNumber(counts.nfs), formatNumber(counts.smb))
    : t("No destinations configured");
  const snapshotIds = new Set([
    ...state.backups.map((item) => item.id),
    ...state.externalBackups.map((item) => item.id),
  ]);
  const schedule = backupScheduleSummary();
  const health = backupSystemHealth();
  const allSnapshots = [...state.backups, ...state.externalBackups]
    .sort((left, right) => Number(right.created_at || 0) - Number(left.created_at || 0));
  const latest = allSnapshots[0];

  byId("backup-summary-destinations").textContent = formatNumber(destinationTotal);
  byId("backup-summary-destinations-note").textContent = destinationNote;
  byId("backup-summary-snapshots").textContent = formatNumber(snapshotIds.size);
  byId("backup-summary-snapshots-note").textContent = t("Across all destinations");
  byId("backup-summary-schedule").textContent = schedule.count;
  byId("backup-summary-schedule-note").textContent = schedule.detail;
  byId("backup-summary-health").textContent = health.label;
  byId("backup-summary-health-note").textContent = health.note;
  // The shield follows the status: green when healthy, amber (the default
  // icon style) on Attention.
  const healthIcon = byId("backup-summary-health")?.closest(".backup-summary-item")?.querySelector(".backup-summary-icon");
  if (healthIcon) {
    healthIcon.classList.toggle("success", health.healthy);
    healthIcon.classList.toggle("warning", !health.healthy);
  }
  byId("backup-last-backup").textContent = latest ? formatTime(latest.created_at) : t("No backup yet");
  byId("backup-system-status").textContent = health.healthy
    ? t("● All systems healthy")
    : health.noDestination ? t("● No backup destination enabled") : t("● Needs attention");
  byId("backup-system-status").classList.toggle("warning", !health.healthy);
  // Create remote needs an enabled destination; without one it says why.
  const remote = byId("backup-create-remote");
  if (remote) {
    remote.disabled = Boolean(health.noDestination);
    remote.title = health.noDestination ? t("Enable a backup destination first.") : "";
  }
}

function renderBackupRecoveryTable() {
  const body = byId("backup-recovery-table");
  if (!body) return;
  body.replaceChildren();
  const rows = state.showAllBackups ? state.backups : state.backups.slice(0, 4);
  const incomplete = Array.isArray(state.incompleteBackups) ? state.incompleteBackups : [];
  if (!rows.length && !incomplete.length) {
    body.append(element("tr", {}, element("td", {
      text: t("No local recovery snapshots yet."),
      attributes: { colspan: "5" },
    })));
  }
  for (const item of rows) {
    const type = String(item.backup_type || "manual").toUpperCase();
    const typeLabel = backupTypeLabel(item);
    body.append(element("tr", {}, [
      element("td", {}, [element("span", { className: "backup-row-dot", text: "●" }), formatTime(item.created_at)]),
      element("td", {}, badge(typeLabel, type === "SCHEDULED" ? "info" : type === "SAFETY" ? "warning backup-safety-badge" : "")),
      element("td", {}, [element("strong", { text: item.config_included ? t("Full snapshot") : t("Legacy state-only") }), element("small", {}, backupSnapshotDetail(item))]),
      element("td", { text: formatBytes(item.size_bytes) }),
      element("td", {}, element("div", { className: "row-actions backup-row-actions" }, [
        backupRowAction("restore-backup", item.id, t("Restore"), "restore", "secondary", t("Restore snapshot {0}", formatTime(item.created_at))),
        backupRowAction("delete-backup", item.id, t("Delete"), "trash", "danger", t("Delete snapshot {0}", formatTime(item.created_at))),
      ])),
    ]));
  }
  // Backup folders that no longer validate (half removed by a failed delete,
  // or damaged): always listed, with Delete only.
  for (const item of incomplete) {
    const time = item.created_at ? formatTime(item.created_at) : item.id;
    // With verified rows above, an invisible copy of the Restore button keeps
    // Delete in the same place as on those rows, in every language. Without
    // them there is nothing to line up with, and it would only leave a gap.
    let placeholder = null;
    if (rows.length) {
      placeholder = backupIconAction("restore-backup", item.id, t("Restore"), "restore");
      placeholder.classList.add("backup-action-placeholder");
      delete placeholder.dataset.action;
      placeholder.disabled = true;
      placeholder.setAttribute("aria-hidden", "true");
      placeholder.setAttribute("tabindex", "-1");
    }
    body.append(element("tr", { dataset: { incompleteBackup: item.id } }, [
      element("td", {}, [element("span", { className: "backup-row-dot warning", text: "●" }), item.created_at ? formatTime(item.created_at) : "—"]),
      element("td", {}, badge(t("Incomplete"), "warning")),
      element("td", {}, [
        element("strong", { text: t("Incomplete or damaged snapshot") }),
        element("small", { text: t("It cannot be restored. Delete it to remove what is left.") }),
      ]),
      element("td", { text: "—" }),
      element("td", {}, element("div", { className: "row-actions backup-row-actions" }, [
        placeholder,
        backupRowAction("delete-backup", item.id, t("Delete"), "trash", "danger", t("Delete incomplete snapshot {0}", time)),
      ])),
    ]));
  }
  const button = byId("backup-view-all");
  if (button) {
    button.hidden = state.backups.length <= 4;
    const label = button.querySelector("span:last-child");
    if (label) label.textContent = state.showAllBackups ? t("Show latest 4") : t("View all snapshots");
  }
  const status = byId("backup-view-all-status");
  if (status) {
    const visible = rows.length;
    // Incomplete rows are always shown, after the verified ones.
    const incompleteNote = incomplete.length ? `${t("+{0} incomplete", formatNumber(incomplete.length))} ` : "";
    status.replaceChildren(
      document.createTextNode(`${tPlural("{0} of {1} snapshot shown|{0} of {1} snapshots shown", state.backups.length, formatNumber(visible), formatNumber(state.backups.length))} ${incompleteNote}`),
      element("span", { text: "›", attributes: { "aria-hidden": "true" } }),
    );
  }
}

function renderStoredBackupTable() {
  const body = byId("backup-stored-table");
  if (!body) return;
  body.replaceChildren();
  const rows = state.showAllStoredBackups ? state.externalBackups : state.externalBackups.slice(0, 4);
  if (state.externalBackupsLoading && !state.externalBackups.length) {
    body.append(element("tr", {}, element("td", {
      text: t("Checking configured backup destinations…"),
      attributes: { colspan: "5" },
    })));
  } else if (!rows.length) {
    body.append(element("tr", {}, element("td", {
      text: t("No stored copies discovered on configured destinations."),
      attributes: { colspan: "5" },
    })));
  }
  for (const item of rows) {
    const restoreId = `${item.target_id}:${item.id}`;
    const type = String(item.backup_type || "manual").toUpperCase();
    const typeLabel = backupTypeLabel(item);
    body.append(element("tr", {}, [
      element("td", {}, [element("span", { className: "backup-row-dot", text: "●" }), formatTime(item.created_at)]),
      element("td", {}, [badge(backupTargetTypeLabel(item.target_type), "info"), element("span", { className: "backup-target-name", text: ` ${item.target_name}` })]),
      element("td", {}, badge(typeLabel, type === "SCHEDULED" ? "info" : type === "SAFETY" ? "warning backup-safety-badge" : "")),
      element("td", { text: formatBytes(item.size_bytes) }),
      element("td", {}, backupRowAction("restore-external-backup", restoreId, t("Restore"), "restore", "secondary", t("Restore copy {0} from {1}", formatTime(item.created_at), item.target_name))),
    ]));
  }
  const button = byId("backup-stored-view-all");
  if (button) {
    button.hidden = state.externalBackups.length <= 4;
    const label = button.querySelector("span:last-child");
    if (label) label.textContent = state.showAllStoredBackups ? t("Show latest 4") : t("View all stored copies");
  }
  const status = byId("backup-stored-view-all-status");
  if (status) {
    const visible = rows.length;
    status.replaceChildren(
      document.createTextNode(`${tPlural("{0} of {1} copy shown|{0} of {1} copies shown", state.externalBackups.length, formatNumber(visible), formatNumber(state.externalBackups.length))} `),
      element("span", { text: "›", attributes: { "aria-hidden": "true" } }),
    );
  }

  const errors = byId("external-backup-list");
  if (errors) {
    errors.replaceChildren();
    errors.hidden = state.externalBackupErrors.length === 0;
    for (const failure of state.externalBackupErrors) {
      errors.append(element("div", { className: "backup-item external-backup-error" }, [
        element("div", {}, [
          element("strong", { text: failure.target_name }),
          element("small", { text: failure.message }),
        ]),
        badge(t("Unavailable"), "warning"),
      ]));
    }
  }
}

function renderBackups() {
  if (!isAdmin()) return;
  renderBackupOverview();
  renderBackupRecoveryTable();
  renderStoredBackupTable();
}

function renderExternalBackups() {
  renderBackupOverview();
  renderStoredBackupTable();
}

function deduplicateExternalBackups(backups) {
  const preferredTarget = String(state.backupSettings?.target_id || "");
  const byBackupId = new Map();
  for (const item of backups) {
    const key = String(item.id || "");
    if (!key) continue;
    const current = byBackupId.get(key);
    if (
      !current
      || (
        preferredTarget
        && item.target_id === preferredTarget
        && current.target_id !== preferredTarget
      )
    ) {
      byBackupId.set(key, item);
    }
  }
  return [...byBackupId.values()].sort(
    (left, right) => Number(right.created_at || 0) - Number(left.created_at || 0),
  );
}

async function loadExternalBackups({ silent = false } = {}) {
  if (!isAdmin() || state.externalBackupsLoading) return;
  const targets = state.backupTargets.filter((item) => item.enabled);
  state.externalBackupsLoading = true;
  renderStoredBackupTable();
  try {
    const results = await Promise.allSettled(
      targets.map(async (target) => {
        const response = await request(`/backup-targets/${target.id}/backups`);
        return {
          target,
          backups: Array.isArray(response.backups) ? response.backups : [],
        };
      }),
    );
    const backups = [];
    const errors = [];
    results.forEach((result, index) => {
      const target = targets[index];
      if (result.status === "fulfilled") {
        for (const item of result.value.backups) {
          backups.push({
            ...item,
            target_id: target.id,
            target_name: target.name,
            target_type: target.type,
          });
        }
      } else {
        errors.push({
          target_id: target.id,
          target_name: target.name,
          message: uiErrorMessage(result.reason, t("Backup destination is unavailable.")),
        });
      }
    });
    state.externalBackups = deduplicateExternalBackups(backups);
    state.externalBackupErrors = errors;
    if (typeof qaSaveWorkspaceCache === "function") qaSaveWorkspaceCache();
    if (!silent && errors.length) {
      toast(
        countText("{0} backup destination could not be inspected.|{0} backup destinations could not be inspected.", errors.length),
        "error",
      );
    }
  } finally {
    state.externalBackupsLoading = false;
    renderExternalBackups();
  }
}

// The path a person recognises: the NFS export or the SMB share and folder,
// as entered, rather than the internal mount point (a hashed folder under
// the state directory). A local destination shows its own path; the mount
// point stays in the tooltip.
function backupTargetLocation(item) {
  const remote = String(item?.remote_path || "").trim();
  if (item?.type === "nfs" && remote) return remote;
  if (item?.type === "smb") {
    const share = String(item?.share_name || "").trim().replace(/^[\\/]+|[\\/]+$/g, "");
    const parts = [share, remote.replace(/^[\\/]+/, "")].filter(Boolean);
    if (parts.length) return `/${parts.join("/")}`;
  }
  return String(item?.local_path || "");
}

function renderBackupTargets() {
  const body = byId("backup-target-table");
  if (!body) return;
  body.replaceChildren();
  for (const item of state.backupTargets) {
    const outcome = item.last_test_outcome;
    const missingMount = item.type !== "local" && !item.mounted;
    const status = !item.enabled ? t("Disabled") : missingMount ? t("Mount unavailable") : outcome === "success" ? t("Writable") : outcome === "failed" ? t("Test failed") : t("Not tested");
    const style = !item.enabled ? "warning" : missingMount ? "danger" : outcome === "success" ? "success" : outcome === "failed" ? "danger" : "warning";
    const location = backupTargetLocation(item);
    const actions = element("div", { className: "row-actions backup-row-actions" }, [
      // Names that say which destination each button acts on.
      backupRowAction("test-backup-target", item.id, t("Test"), "play", "secondary", t("Test {0}", item.name)),
      backupRowAction("edit-backup-target", item.id, t("Edit"), "edit", "secondary", t("Edit {0}", item.name), true),
      backupRowAction("delete-backup-target", item.id, t("Delete"), "trash", "danger", t("Delete {0}", item.name), true),
    ]);
    body.append(element("tr", {}, [
      element("td", {}, badge(backupTargetTypeLabel(item.type), "info")),
      element("td", {}, [element("strong", { text: item.name }), item.last_error ? element("small", { text: serverText(item.last_error, t("The last test of this backup destination failed.")) }) : null]),
      element("td", { text: item.host || "—" }),
      element("td", {}, element("code", {
        className: "backup-target-path",
        text: location,
        title: location === item.local_path ? location : `${location} · ${item.local_path}`,
      })),
      element("td", {}, badge(status, style)),
      element("td", {}, backupTargetLastTest(item)),
      element("td", {}, actions),
    ]));
  }
  if (!state.backupTargets.length) {
    body.append(element("tr", {}, element("td", { text: t("No backup destinations configured"), attributes: { colspan: "7" } })));
  }
  renderBackupOverview();
}

function renderConfiguration() {
  if (!isAdmin() || !state.configuration) {
    return;
  }
  const configuration = state.configuration;
  const summary = configuration.summary;
  const sync = configuration.sync || { ready: true, errors: [] };
  byId("configuration-card-title").textContent = sync.ready ? t("Configured inputs") : t("Inputs require configuration repair");
  byId("configuration-card-copy").textContent = t("SMTP, HTTP, and Redfish are managed independently. Click a status to change it, then restart Nowlert.");
  const badges = byId("configuration-summary");
  badges.replaceChildren(
    badge(countText("{0} input|{0} inputs", summary.inputs)),
    badge(countText("{0} destination|{0} destinations", summary.outputs)),
    badge(countText("{0} route|{0} routes", summary.routes)),
    badge(sync.ready ? t("Synchronized") : t("Repair required"), sync.ready ? "success" : "danger"),
  );
  const inputs = byId("configuration-inputs");
  inputs.replaceChildren();
  if (!configuration.inputs.length) {
    inputs.append(element("small", { text: t("No recognized YAML input sections were detected.") }));
  } else {
    for (const item of configuration.inputs) {
      const detail = Object.entries(item.details || {}).map(([key, value]) => t("{0}: {1}", friendlyName(key), value)).join(" · ");
      inputs.append(element("div", { className: "configuration-input" }, [
        element("div", {}, [element("strong", { text: item.label }), element("small", { text: detail || item.name })]),
        element("button", {
          className: `badge status-button ${item.enabled ? "success" : "warning"}`,
          text: item.enabled ? t("Enabled") : t("Disabled"),
          type: "button",
          dataset: { action: "toggle-input", id: item.name },
        }),
      ]));
    }
  }
  const error = byId("configuration-errors");
  // Each configuration error translated when it can be, and as a sentence.
  error.textContent = (sync.errors || [])
    .map((item) => serverSentence(translatable(String(item)) ? t(String(item)) : String(item)))
    .join(" · ");
  error.hidden = !(sync.errors || []).length;
}

// A health check the administrator can settle from the card: an
// interrupted restore whose end was not recorded. Null otherwise.
function healthCheckActionButton(check) {
  if (check?.action !== "acknowledge_uncertain_restore" || !isAdmin()) return null;
  return actionButton(t("Acknowledge"), "acknowledge-uncertain-restore", "");
}

function renderHealthChecks() {
  const container = byId("health-check-list");
  container.replaceChildren();
  for (const item of state.healthChecks) {
    container.append(element("div", { className: "health-check" }, [
      element("span", { className: `health-indicator ${item.status}`, text: item.status === "healthy" ? "✓" : "!" }),
      element("div", {}, [element("strong", { text: healthCheckName(item) }), element("small", {}, healthDetailParts(item))]),
      badge(capitalize(item.status), item.status === "healthy" ? "success" : item.status === "warning" ? "warning" : "danger"),
      healthCheckActionButton(item),
    ]));
  }
}


// Day of week applies only to a weekly schedule and Day of month only to a
// monthly one; a field that does not apply is hidden, not just ignored.
function syncBackupScheduleFields() {
  const schedule = byId("backup-schedule")?.value || "";
  const weekday = byId("backup-weekday")?.closest("label");
  const day = byId("backup-day")?.closest("label");
  if (weekday) weekday.hidden = schedule !== "weekly";
  if (day) day.hidden = schedule !== "monthly";
}

function renderBackupSettings() {
  if (!isAdmin() || !state.backupSettings) return;
  const settings = state.backupSettings;
  const scheduleSelect = byId("backup-schedule");
  scheduleSelect.value = settings.schedule;
  if (scheduleSelect.dataset.fieldSyncBound !== "1") {
    scheduleSelect.dataset.fieldSyncBound = "1";
    scheduleSelect.addEventListener("change", syncBackupScheduleFields);
  }
  renderBackupTimeOptions();
  byId("backup-weekday").value = String(settings.weekday);
  byId("backup-day").value = String(settings.day);
  syncBackupScheduleFields();
  const target = byId("backup-target");
  target.replaceChildren(element("option", { value: "", text: t("Local state only") }));
  for (const item of state.backupTargets) {
    // A disabled destination says so: the saved schedule may still name it.
    const label = `${item.name} (${t(backupTargetTypeLabel(item.type))})`;
    target.append(element("option", { value: item.id, text: item.enabled ? label : `${label} · ${t("Disabled")}` }));
  }
  target.value = settings.target_id || "";
  byId("backup-time-display").textContent = backupNextRunLabel(settings);
  renderBackupOverview();
}
function housekeepingRunDuration(run) {
  const started = Number(run?.started_at || 0);
  const completed = Number(run?.completed_at || 0);
  if (!started || !completed || completed < started) return "—";
  const seconds = Math.max(0, completed - started);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}m ${String(remainder).padStart(2, "0")}s`;
}

function renderHousekeepingRecentRuns(status) {
  const container = byId("housekeeping-recent-runs");
  if (!container) return;
  const recentRuns = Array.isArray(status.recent_runs) ? status.recent_runs : [];
  container.replaceChildren();

  if (!recentRuns.length) {
    container.append(element("div", { className: "housekeeping-runs-empty" }, [
      element("strong", { text: t("No automatic housekeeping runs yet") }),
      element("small", { text: t("Completed daily runs will appear here.") }),
    ]));
    return;
  }

  for (const run of recentRuns) {
    const success = String(run.outcome || "").toLowerCase() === "success";
    const partial = String(run.outcome || "").toLowerCase() === "partial";
    const outcome = success
      ? t("Completed successfully")
      : partial ? t("Partly done: continues in the next run") : capitalize(run.outcome || "completed");
    const removed = t(
      "Removed {0}, {1} and {2}.",
      countText("{0} delivery record|{0} delivery records", run.deliveries_deleted),
      countText("{0} audit record|{0} audit records", run.audit_deleted),
      countText("{0} backup run record|{0} backup run records", run.backup_runs_deleted)
    );
    container.append(element("div", {
      className: `housekeeping-run-item ${success ? "is-success" : partial ? "is-partial" : "is-warning"}`,
    }, [
      element("span", {
        className: "housekeeping-run-icon",
        text: success ? "✓" : partial ? "…" : "!",
        attributes: { "aria-hidden": "true" },
      }),
      element("span", { className: "housekeeping-run-copy" }, [
        element("strong", { text: formatTime(run.completed_at || run.started_at) }),
        element("span", { className: "housekeeping-run-outcome", text: outcome }),
        element("small", { text: removed }),
      ]),
      element("span", { className: "housekeeping-run-duration", text: housekeepingRunDuration(run) }),
    ]));
  }
}

function renderHousekeepingSettings() {
  if (!isAdmin() || !state.housekeepingSettings) return;
  const settings = state.housekeepingSettings;
  const enabled = settings.enabled === true;
  const status = state.housekeepingStatus || {};

  renderHousekeepingTimeOptions();
  byId("housekeeping-delivery-days").value = String(settings.delivery_history_days ?? 90);
  byId("housekeeping-audit-days").value = String(settings.audit_history_days ?? 365);
  byId("housekeeping-backup-run-days").value = String(settings.backup_run_history_days ?? 180);
  byId("housekeeping-email-metadata-days").value = String(settings.email_message_metadata_days ?? 90);
  byId("housekeeping-email-content-days").value = String(settings.email_raw_content_days ?? 7);
  byId("housekeeping-email-processing-days").value = String(settings.email_processing_history_days ?? 90);

  const emailMetadataStatus = status.email_message_metadata || {};
  const emailContentStatus = status.email_raw_content || {};
  const emailProcessingStatus = status.email_processing_history || {};
  byId("housekeeping-email-metadata-count").textContent =
    countText("{0} retained metadata record; separate from ordinary event history.|{0} retained metadata records; separate from ordinary event history.", emailMetadataStatus.rows);
  byId("housekeeping-email-content-count").textContent =
    countText("{0} retained sanitized preview record; attachment payloads are never retained.|{0} retained sanitized preview records; attachment payloads are never retained.", emailContentStatus.rows);
  byId("housekeeping-email-processing-count").textContent =
    countText("{0} retained email processing record.|{0} retained email processing records.", emailProcessingStatus.rows);

  const timeSelect = byId("housekeeping-time");
  timeSelect.disabled = !enabled;
  const timeHelp = byId("housekeeping-time-help");
  if (timeHelp) {
    timeHelp.textContent = enabled
      ? t("Displayed using your Regional Settings clock format.")
      : t("Disabled while housekeeping is turned off.");
  }

  const toggle = byId("housekeeping-toggle");
  toggle.classList.toggle("is-enabled", enabled);
  toggle.classList.toggle("is-disabled", !enabled);
  toggle.setAttribute("aria-pressed", String(enabled));
  toggle.setAttribute("aria-label", enabled ? t("Disable housekeeping") : t("Enable housekeeping"));
  toggle.title = enabled ? t("Click to disable housekeeping") : t("Click to enable housekeeping");

  byId("housekeeping-status-icon").replaceChildren(
    backupSvgIcon(enabled ? "check" : "pause", "housekeeping-symbol"),
  );
  // A shortened retention on a large installation is removed over several
  // runs: say so, with how many old records are left, so it does not
  // look as if retention were not applied.
  const catchingUp = enabled && status.cleanup?.in_progress === true;
  byId("housekeeping-status-title").textContent = catchingUp
    ? t("Housekeeping is removing old records")
    : enabled ? t("Housekeeping is enabled") : t("Housekeeping is disabled");
  byId("housekeeping-status-description").textContent = catchingUp
    ? countText(
      "{0} record is older than your retention periods and is still being removed. To keep Nowlert responsive this happens in short steps over the next runs, which can take hours or days after a retention period is shortened.|{0} records are older than your retention periods and are still being removed. To keep Nowlert responsive this happens in short steps over the next runs, which can take hours or days after a retention period is shortened.",
      status.cleanup.rows_left,
    )
    : enabled
      ? t("Automatic clean-up will run daily and remove records older than your configured retention periods.")
      : t("Automatic clean-up is turned off. Existing records will be kept until housekeeping is enabled again.");

  const nextRun = enabled && status.next_run_at
    ? formatTime(status.next_run_at)
    : t("Not scheduled");
  byId("housekeeping-next-run").textContent = nextRun;

  const scheduleNote = byId("housekeeping-schedule-note");
  scheduleNote.classList.toggle("is-enabled", enabled);
  scheduleNote.classList.toggle("is-disabled", !enabled);
  byId("housekeeping-schedule-note-icon").replaceChildren(
    backupSvgIcon("clock", "housekeeping-symbol"),
  );
  byId("housekeeping-schedule-note-title").textContent = enabled
    ? t("Housekeeping runs once per day.")
    : t("Housekeeping is currently disabled.");
  byId("housekeeping-schedule-note-copy").textContent = enabled
    ? t("Next run: {0}.", nextRun)
    : t("Enable housekeeping to resume daily clean-up.");

  renderHousekeepingRecentRuns(status);
}
function renderUpdates() {
  const version = state.versionStatus || {};
  byId("running-version").textContent = version.running || "—";
  byId("available-version").textContent = version.available || t("Unknown");
  byId("available-version").classList.toggle("is-unknown", !version.available);
  byId("update-status").textContent = version.update_available
    ? t("Version {0} is available. Review the release notes and deploy the versioned image.", version.available)
    : t("Nowlert is up to date with the advertised version.");
}

function renderPreferences() {
  renderSessionExpiryLabel();
  if (!isAdmin()) return;
  byId("preference-language").value = state.preferences.language || "en-GB";
  byId("preference-timezone").value = state.preferences.timezone || "Europe/Lisbon";
  byId("preference-time-format").value = state.preferences.time_format || "24";
  document.documentElement.lang = state.preferences.language || "en-GB";
}

// Loads the page again in a newly saved language. The address carries the
// language (and, after a save, that it was saved) for one load, so a server
// that still sends the old language cannot make the page reload again and
// again; the marks are removed once the page has read them.
function reloadInLanguage(language, saved = false) {
  const url = new URL(window.location.href);
  if (url.searchParams.get("language") === language) return false;
  url.searchParams.set("language", language);
  if (saved) url.searchParams.set("saved", "regional");
  window.location.replace(url.toString());
  return true;
}

function showToastAfterReload() {
  const url = new URL(window.location.href);
  const saved = url.searchParams.get("saved") === "regional";
  if (!url.searchParams.has("language") && !saved) return;
  url.searchParams.delete("language");
  url.searchParams.delete("saved");
  window.history.replaceState(window.history.state, "", url.toString());
  if (saved) setTimeout(() => toast(t("Regional settings saved.")), 0);
}

async function savePreferences(event) {
  event.preventDefault();
  try {
    const response = await request("/preferences", {
      method: "PUT",
      body: {
        language: byId("preference-language").value,
        timezone: byId("preference-timezone").value,
        time_format: byId("preference-time-format").value,
      },
    });
    state.preferences = response.preferences;
    // The page is drawn again in the new language.
    if (!pageLanguageMatches(state.preferences.language) && reloadInLanguage(state.preferences.language, true)) return;
    renderHousekeepingTimeOptions();
    renderBackupTimeOptions();
    await loadWorkspace();
    toast(t("Regional settings saved."));
  } catch (error) {
    toast(uiErrorMessage(error, t("Settings could not be saved.")), "error");
  }
}

async function changeHistoryRange() {
  state.historyRange = byId("history-range").value;
  const requestedRange = state.historyRange;
  const requestedUser = state.user?.id;
  const requestedSession = state.sessionGeneration;
  try {
    const response = await request(`/metrics/${requestedRange}`);
    if (requestedRange !== state.historyRange || requestedUser !== state.user?.id || requestedSession !== state.sessionGeneration) return;
    state.metrics = response.metrics;
    renderDashboard();
  } catch (error) {
    toast(uiErrorMessage(error, t("History could not be loaded.")), "error");
  }
}


async function saveBackupSettings(event) {
  event.preventDefault();
  try {
    const response = await request("/backup-settings", {
      method: "PUT",
      body: {
        schedule: byId("backup-schedule").value,
        time: byId("backup-time").value,
        weekday: Number(byId("backup-weekday").value),
        day: Number(byId("backup-day").value),
        target_id: byId("backup-target").value,
        managed_mounts: false,
        external_enabled: false,
        external_type: "nfs",
        external_path: "",
      },
    });
    state.backupSettings = response.settings;
    renderBackupSettings();
    if (typeof qaSaveWorkspaceCache === "function") qaSaveWorkspaceCache();
    toast(t("Backup settings saved."));
  } catch (error) {
    toast(uiErrorMessage(error, t("Backup settings could not be saved.")), "error");
  }
}
async function saveHousekeepingSettings(event) {
  event.preventDefault();
  try {
    const response = await request("/housekeeping", {
      method: "PUT",
      body: {
        enabled: state.housekeepingSettings.enabled === true,
        time: byId("housekeeping-time").value,
        delivery_history_days: Number(byId("housekeeping-delivery-days").value),
        audit_history_days: Number(byId("housekeeping-audit-days").value),
        backup_run_history_days: Number(byId("housekeeping-backup-run-days").value),
        email_message_metadata_days: Number(byId("housekeeping-email-metadata-days").value),
        email_raw_content_days: Number(byId("housekeeping-email-content-days").value),
        email_processing_history_days: Number(byId("housekeeping-email-processing-days").value),
      },
    });
    state.housekeepingSettings = response.settings;
    state.housekeepingStatus = response.status;
    renderHousekeepingSettings();
    toast(t("Housekeeping settings saved."));
  } catch (error) {
    toast(uiErrorMessage(error, t("Housekeeping settings could not be saved.")), "error");
  }
}

async function toggleHousekeeping() {
  if (!isAdmin() || !state.housekeepingSettings) return;
  const toggle = byId("housekeeping-toggle");
  const enabled = state.housekeepingSettings.enabled !== true;
  toggle.disabled = true;
  try {
    const response = await request("/housekeeping", {
      method: "PUT",
      body: {
        ...state.housekeepingSettings,
        enabled,
      },
    });
    state.housekeepingSettings = response.settings;
    state.housekeepingStatus = response.status;
    renderHousekeepingSettings();
    toast(enabled ? t("Housekeeping enabled.") : t("Housekeeping disabled."));
  } catch (error) {
    toast(uiErrorMessage(error, t("Housekeeping state could not be changed.")), "error");
  } finally {
    toggle.disabled = false;
  }
}
function openBackupTarget(id = "") {
  const item = state.backupTargets.find((candidate) => candidate.id === id);
  byId("backup-target-form").reset();
  clearError("backup-target-error");
  byId("backup-target-id").value = item ? item.id : "";
  byId("backup-target-name").value = item ? item.name : "";
  byId("backup-target-type").value = item ? item.type : "local";
  byId("backup-target-enabled").checked = item ? item.enabled : true;
  byId("backup-target-local-path").value = item ? item.local_path : "";
  byId("backup-target-dialog-title").textContent = item ? t("Edit {0}", item.name) : t("Add backup destination");
  byId("backup-target-dialog").showModal();
}

async function saveBackupTarget(event) {
  event.preventDefault();
  if (event.submitter && event.submitter.value === "cancel") {
    byId("backup-target-dialog").close();
    return;
  }
  clearError("backup-target-error");
  const id = byId("backup-target-id").value;
  const type = byId("backup-target-type").value;
  try {
    await request(id ? `/backup-targets/${id}` : "/backup-targets", {
      method: id ? "PATCH" : "POST",
      body: {
        name: byId("backup-target-name").value.trim(),
        type,
        local_path: byId("backup-target-local-path").value.trim(),
        enabled: byId("backup-target-enabled").checked,
      },
    });
    byId("backup-target-dialog").close();
    await loadWorkspace();
    if (state.currentView === "backups") {
      await loadExternalBackups({ silent: true });
    }
    toast(id ? t("Backup destination updated.") : t("Backup destination added."));
  } catch (error) {
    showError("backup-target-error", error);
  }
}


async function createRemoteBackup() {
  const targetId = byId("backup-target").value;
  if (!targetId) {
    toast(t("Select a remote backup destination first."), "error");
    return;
  }
  const response = await request("/backups/run", {
    method: "POST",
    body: { target_id: targetId },
  });
  await refreshBackupPanels();
  toast(
    response.run.outcome === "success" ? t("Remote backup created.") : t("Remote backup failed."),
    response.run.outcome === "success" ? "success" : "error",
  );
}
// The instance named in Restart Nowlert, from the server's
// deployment_environment (never guessed from the address): an unknown or
// missing value is "This instance".
const RESTART_ENVIRONMENT_LABELS = {
  development: t("CE Development"),
  stage: t("CE Stage"),
  production: t("CE Production"),
};

function restartEnvironmentLabel() {
  const key = typeof state.deploymentEnvironment === "string" ? state.deploymentEnvironment : "";
  return Object.hasOwn(RESTART_ENVIRONMENT_LABELS, key) ? RESTART_ENVIRONMENT_LABELS[key] : t("This instance");
}

function updateRestartDialogContext() {
  const reason = byId("restart-reason");
  const count = byId("restart-reason-count");
  const actor = byId("restart-triggered-by");
  const environment = byId("restart-environment");
  if (count) count.textContent = `${String(reason?.value || "").length}/500`;
  if (actor) {
    actor.textContent = state.user?.role === "admin"
      ? t("Administrator")
      : (state.user?.username || t("User"));
  }
  if (environment) environment.textContent = restartEnvironmentLabel();
}

async function restartPlatform(event) {
  event.preventDefault();
  if (event.submitter && event.submitter.value === "cancel") {
    byId("restart-dialog").close();
    return;
  }
  clearError("restart-error");
  const before = await readHealthMarker();
  try {
    await request("/reboot", {
      method: "POST",
      body: { reason: byId("restart-reason").value.trim() },
    });
  } catch (error) {
    showError("restart-error", error);
    return;
  }
  byId("restart-dialog").close();
  // The session survives a restart: the page comes back signed in.
  await waitForRestart(before, t("Restart accepted. Nowlert will be briefly unavailable."));
}

function updateAvatarSaveState(available) {
  const save = byId("avatar-save");
  if (!save) return;
  const enabled = Boolean(available);
  save.hidden = !enabled;
  save.disabled = !enabled;
}

async function saveAvatar(event) {
  event.preventDefault();
  if (!state.avatarEditor.image) {
    toast(t("Choose a picture first."), "error");
    return;
  }
  try {
    updateAvatarSaveState(false);
    const imageData = byId("avatar-canvas").toDataURL("image/png");
    const response = await request("/account/avatar", { method: "PUT", body: { image_data: imageData } });
    state.user = response.user;
    applyAvatar("profile-avatar", state.user);
    applyAvatar("account-avatar", state.user);
    byId("avatar-file").value = "";
    byId("avatar-editor").hidden = true;
    if (state.avatarEditor.image && typeof state.avatarEditor.image.close === "function") {
      state.avatarEditor.image.close();
    }
    state.avatarEditor.image = null;
    updateAvatarSaveState(false);
    toast(t("Profile picture updated."));
  } catch (error) {
    updateAvatarSaveState(Boolean(state.avatarEditor.image));
    toast(uiErrorMessage(error, t("Profile picture could not be saved.")), "error");
  }
}

async function loadAvatarEditor() {
  const file = byId("avatar-file").files && byId("avatar-file").files[0];
  if (!file) return;
  const supportedType = ["image/png", "image/jpeg", "image/webp"].includes(file.type);
  const supportedExtension = !file.type && /\.(?:png|jpe?g|webp)$/i.test(file.name);
  if ((!supportedType && !supportedExtension) || file.size > 10 * 1024 * 1024) {
    toast(t("Choose a PNG, JPEG, or WebP image up to 10 MiB."), "error");
    byId("avatar-file").value = "";
    updateAvatarSaveState(false);
    return;
  }
  let image;
  if (state.avatarEditor.image && typeof state.avatarEditor.image.close === "function") {
    state.avatarEditor.image.close();
  }
  if ("createImageBitmap" in window) {
    try {
      image = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (_error) {
      image = null;
    }
  }
  if (!image) {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("The picture could not be read."));
      reader.readAsDataURL(file);
    });
    image = new Image();
    image.decoding = "async";
    image.src = dataUrl;
    try {
      await image.decode();
    } catch (_error) {
      await new Promise((resolve, reject) => {
        if (image.complete && image.naturalWidth) {
          resolve();
          return;
        }
        image.onload = resolve;
        image.onerror = () => reject(new Error("The picture could not be decoded as PNG, JPEG, or WebP."));
      });
    }
  }
  state.avatarEditor.image = image;
  state.avatarEditor.scale = 1;
  byId("avatar-zoom").value = "1";
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const base = Math.max(256 / width, 256 / height);
  state.avatarEditor.x = (256 - width * base) / 2;
  state.avatarEditor.y = (256 - height * base) / 2;
  byId("avatar-editor").hidden = false;
  drawAvatarEditor();
  updateAvatarSaveState(true);
}

function drawAvatarEditor() {
  const image = state.avatarEditor.image;
  if (!image) return;
  const canvas = byId("avatar-canvas");
  const context = canvas.getContext("2d");
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const base = Math.max(canvas.width / width, canvas.height / height);
  const scale = base * state.avatarEditor.scale;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.save();
  context.beginPath();
  context.arc(canvas.width / 2, canvas.height / 2, canvas.width / 2, 0, Math.PI * 2);
  context.clip();
  context.drawImage(image, state.avatarEditor.x, state.avatarEditor.y, width * scale, height * scale);
  context.restore();
}

function zoomAvatarEditor() {
  const image = state.avatarEditor.image;
  if (!image) return;
  const previous = state.avatarEditor.scale;
  const next = Number(byId("avatar-zoom").value);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const base = Math.max(256 / width, 256 / height);
  const centerX = (128 - state.avatarEditor.x) / (base * previous);
  const centerY = (128 - state.avatarEditor.y) / (base * previous);
  state.avatarEditor.scale = next;
  state.avatarEditor.x = 128 - centerX * base * next;
  state.avatarEditor.y = 128 - centerY * base * next;
  drawAvatarEditor();
}

function moveAvatarEditor(event) {
  if (!state.avatarEditor.dragging) return;
  state.avatarEditor.x += event.clientX - state.avatarEditor.pointerX;
  state.avatarEditor.y += event.clientY - state.avatarEditor.pointerY;
  state.avatarEditor.pointerX = event.clientX;
  state.avatarEditor.pointerY = event.clientY;
  drawAvatarEditor();
}

function downloadDocument(documentValue) {
  const content = `${JSON.stringify(documentValue, null, 2)}\n`;
  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = element("a", {
    attributes: {
      href: url,
      download: `nowlert-platform-${new Date().toISOString().slice(0, 10)}.json`,
    },
  });
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers start the download after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function exportPlatform() {
  const response = await request("/portability/export");
  const documentValue = response?.document;
  // A response without the export must not save a file or report success.
  if (!documentValue || typeof documentValue !== "object" || Array.isArray(documentValue)) {
    throw new APIError(0, "The server returned an invalid response.", "/portability/export", "invalid_response");
  }
  downloadDocument(documentValue);
  toast(t("Safe platform export downloaded."));
}

async function selectedFile(id) {
  const input = byId(id);
  const file = input.files && input.files[0];
  if (!file) throw new APIError(400, "Choose a file first.");
  if (file.size < 1 || file.size > 1024 * 1024) {
    throw new APIError(400, "Import files must contain 1 to 1048576 bytes.");
  }
  return file.text();
}

// What an import creates. summary.routes counts only the routes it creates:
// a built-in route that already exists here is marked existing: true, is
// used as it is and counted in summary.routes_existing.
function importPreviewCount(preview, key) {
  const summaryValue = Number(preview?.summary?.[key]);
  if (Number.isFinite(summaryValue)) return summaryValue;
  const items = preview?.[key];
  return Array.isArray(items) ? items.filter((item) => item?.existing !== true).length : 0;
}

// The routes of an import that already exist here (0 for a server that does
// not report them).
function importPreviewExistingRoutes(preview) {
  const summaryValue = Number(preview?.summary?.routes_existing);
  if (Number.isFinite(summaryValue)) return Math.max(0, summaryValue);
  const items = preview?.routes;
  return Array.isArray(items) ? items.filter((item) => item?.existing === true).length : 0;
}

// " N routes already exist here …" after the preview summary, or "".
function importExistingRoutesNote(count) {
  return count > 0
    ? ` ${countText("{0} route already exists here and is used, not copied.|{0} routes already exist here and are used, not copied.", count)}`
    : "";
}

// The server's warning for each built-in route the account already has
// ("<name>: a built-in route that already exists here as <name>; …").
const IMPORT_BUILT_IN_ROUTE_WARNING = /^(.+): a built-in route that already exists here as .+; the import uses it and creates no copy$/;

// The preview's errors and warnings as issue rows. The warnings about
// built-in routes that already exist (one per route, often dozens) become
// one row that counts them and lists their names; every other warning
// stays as it is.
function importPreviewIssues(preview) {
  const normalize = (value) => String(
    value && typeof value === "object" ? (value.message || value.error || JSON.stringify(value)) : (value || ""),
  ).trim();
  const warnings = [];
  let builtIn = null;
  for (const value of Array.isArray(preview?.warnings) ? preview.warnings : []) {
    const text = normalize(value);
    const match = text.match(IMPORT_BUILT_IN_ROUTE_WARNING);
    if (!match) {
      warnings.push({ kind: "warning", text });
    } else if (builtIn) {
      builtIn.builtInRoutes.push(match[1]);
    } else {
      builtIn = { kind: "warning", text, builtInRoutes: [match[1]] };
      warnings.push(builtIn);
    }
  }
  return [
    ...(Array.isArray(preview?.errors) ? preview.errors : []).map((value) => ({
      kind: "error",
      text: normalize(value),
    })),
    ...warnings,
  ].filter((item) => item.text);
}

// The one row of the built-in routes an import reuses: the count, and their
// names behind a disclosure.
function importBuiltInRoutesIssue(names) {
  const details = element("details", { className: "reference-import-issue-details" }, [
    element("summary", {
      text: countText("{0} built-in route already exists and will be reused.|{0} built-in routes already exist and will be reused.", names.length),
    }),
    element("small", { className: "reference-import-issue-names", text: names.join(", ") }),
  ]);
  return element("span", { className: "reference-import-issue-text" }, [details]);
}

// An import preview message from the server, translated. A message about one
// item ("destination 2: …", "route 1: …", "NAME: …") keeps the item it names
// and shows the item's own message translated, or a general message for the
// item when that message has no translation (the original goes to the
// browser console).
function importIssueText(issue) {
  const text = String(issue.text || "");
  const error = issue.kind === "error";
  // "destination 1: …" always shows its item translated and its own message
  // as a sentence, in English too.
  const numberedItem = text.match(/^(destination|route) (\d+): (.+)$/);
  if (!numberedItem && translatable(text)) return serverSentence(t(text));
  const item = numberedItem ? [text, `${numberedItem[1]} ${numberedItem[2]}`, numberedItem[3]] : text.match(/^(.{1,160}?): (.+)$/);
  if (!item) {
    return serverText(text, error
      ? t("The import has a problem that has no translation; it is written to the browser console.")
      : t("The import has a warning that has no translation; it is written to the browser console."));
  }
  const [, rawLabel, message] = item;
  const numbered = rawLabel.match(/^(destination|route) (\d+)$/);
  const label = numbered
    ? (numbered[1] === "destination" ? t("Destination {0}", numbered[2]) : t("Route {0}", numbered[2]))
    : rawLabel;
  return t("{0}: {1}", label, serverText(message, error
    ? t("This item has a problem that has no translation; it is written to the browser console.")
    : t("This item has a warning that has no translation; it is written to the browser console.")));
}

function renderImportIssues(preview) {
  const list = byId("import-issue-list");
  const more = byId("import-issues-more");
  const count = byId("import-issue-count");
  if (!list || !more || !count) return;

  const all = importPreviewIssues(preview);
  count.textContent = formatNumber(all.length);
  const filter = byId("import-issue-filter")?.value || "all";
  const visible = filter === "all" ? all : all.filter((item) => item.kind === filter);
  list.replaceChildren();

  for (const [index, issue] of visible.entries()) {
    const row = element("div", { className: `reference-import-issue is-${issue.kind}` });
    row.append(
      element("span", { className: "reference-import-issue-index", text: String(index + 1) }),
      element("span", { className: "reference-import-issue-icon", text: issue.kind === "error" ? "!" : "△" }),
      issue.builtInRoutes
        ? importBuiltInRoutesIssue(issue.builtInRoutes)
        : element("span", { className: "reference-import-issue-text", text: importIssueText(issue) }),
      element("small", { text: issue.kind === "error" ? t("Error") : t("Warning") }),
    );
    list.append(row);
  }

  list.scrollTop = 0;
  more.hidden = true;
  more.textContent = "";
}

function renderImportPreview(preview) {
  const fingerprint = String(preview?.fingerprint || "");
  const valid = preview?.valid === true;
  const errors = Array.isArray(preview?.errors) ? preview.errors.length : 0;
  // As listed below: the reused built-in routes are one warning.
  const warnings = importPreviewIssues(preview).filter((item) => item.kind === "warning").length;

  const fingerprintValue = byId("import-metric-fingerprint");
  const fingerprintState = byId("import-metric-fingerprint-state");
  if (fingerprintValue) {
    fingerprintValue.textContent = fingerprint
      ? `${fingerprint.slice(0, 12)}${fingerprint.length > 12 ? "…" : ""}`
      : "—";
    fingerprintValue.title = fingerprint;
  }
  if (fingerprintState) {
    fingerprintState.textContent = fingerprint ? t("Present") : t("Missing");
    fingerprintState.className = fingerprint ? "is-present" : "is-missing";
  }

  const validValue = byId("import-metric-valid");
  const validState = byId("import-metric-valid-state");
  // Yes or No in the user's language, never a raw "true".
  if (validValue) validValue.textContent = valid ? t("Yes") : t("No");
  if (validState) {
    validState.textContent = valid ? t("Valid") : t("Invalid");
    validState.className = valid ? "is-valid" : "is-invalid";
  }

  if (byId("import-metric-errors")) byId("import-metric-errors").textContent = formatNumber(errors);
  if (byId("import-metric-warnings")) byId("import-metric-warnings").textContent = formatNumber(warnings);
  if (byId("import-metric-destinations")) {
    byId("import-metric-destinations").textContent = formatNumber(importPreviewCount(preview, "destinations"));
  }
  if (byId("import-metric-routes")) {
    byId("import-metric-routes").textContent = formatNumber(importPreviewCount(preview, "routes"));
  }

  byId("import-result").textContent = JSON.stringify(preview || {}, null, 2);
  renderImportIssues(preview || {});
}

async function copyImportPreview() {
  const value = byId("import-result")?.textContent || "";
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    toast(t("Configuration preview copied."));
  } catch (_error) {
    toast(t("Configuration preview could not be copied."), "error");
  }
}

async function previewImport(kind, portableFileId = "portable-file") {
  clearError("import-error");
  const portable = kind === "portable";
  const local = kind === "local_yaml";
  try {
    let body = {};
    if (!local) {
      const content = await selectedFile(portable ? portableFileId : "migration-file");
      if (portable) {
        let documentValue;
        try {
          documentValue = JSON.parse(content);
        } catch (_error) {
          throw new APIError(400, "The selected JSON document is invalid.");
        }
        body = { document: documentValue };
      } else {
        body = { yaml: content };
      }
    }
    const endpoint = local
      ? "/configuration/migration/preview"
      : portable ? "/portability/preview" : "/migrations/v1/preview";
    const response = await request(endpoint, { method: "POST", body });
    state.pendingImport = { kind, body, preview: response.preview, portableFileId };
    byId("import-title").textContent = local
      ? t("Mounted configuration takeover")
      : portable ? t("Import user configuration") : t("v1.x YAML migration preview");
    const destinationCount = importPreviewCount(response.preview, "destinations");
    const routeCount = importPreviewCount(response.preview, "routes");
    const existingRoutes = importExistingRoutesNote(importPreviewExistingRoutes(response.preview));
    // The existing routes, then for a takeover what applying it does.
    const detail = existingRoutes + (local ? t(" Applying this creates state and configuration backups, imports credentials server-side, and activates WebUI routing.") : "");
    byId("import-summary").textContent = response.preview.valid
      ? portable
        ? t("Validated Nowlert export: {0} and {1} are ready to import.", countText("{0} destination|{0} destinations", destinationCount), countText("{0} route|{0} routes", routeCount)) + existingRoutes
        : t("{0} and {1} are ready.{2}", countText("{0} destination|{0} destinations", destinationCount), countText("{0} route|{0} routes", routeCount), detail)
      : countText(
        "Preview completed. {0} issue must be resolved before this document can be applied.|Preview completed. {0} issues must be resolved before this document can be applied.",
        Array.isArray(response.preview.errors) ? response.preview.errors.length : 0,
      );
    renderImportPreview(response.preview);
    byId("import-apply").disabled = !response.preview.valid;
    byId("import-dialog").showModal();
  } catch (error) {
    state.pendingImport = null;
    toast(uiErrorMessage(error, t("Import preview failed.")), "error");
  }
}

async function applyImport() {
  const pending = state.pendingImport;
  if (!pending || !pending.preview.valid) return;
  const accepted = await confirmAction(
    t("Apply the previewed import?"),
    t("Only the unchanged, fingerprinted document will be accepted. This creates new resources and never overwrites existing names."),
    t("Apply import"),
  );
  if (!accepted) return;
  try {
    const endpoint = pending.kind === "local_yaml"
      ? "/configuration/migration/apply"
      : pending.kind === "portable" ? "/portability/import" : "/migrations/v1/import";
    const body = {
      ...pending.body,
      fingerprint: pending.preview.fingerprint,
      confirm: true,
    };
    const response = await request(endpoint, { method: "POST", body });
    const result = response.migration || response.import;
    state.pendingImport = null;
    byId("import-dialog").close();
    clearFilePicker(byId("portable-file"));
    clearFilePicker(byId("backup-portable-file"));
    const migrationFile = byId("migration-file");
    if (migrationFile) migrationFile.value = "";
    await loadWorkspace();
    // routes_created counts only new routes; routes_matched the built-in
    // routes that already existed and were used as they are.
    const matched = Math.max(0, Number(result.routes_matched) || 0);
    const matchedNote = matched ? ` ${countText("{0} existing route was used, not copied.|{0} existing routes were used, not copied.", matched)}` : "";
    toast((pending.kind === "local_yaml"
      ? t("Activated {0} and {1}.", countText("{0} destination|{0} destinations", result.destinations_created), countText("{0} route|{0} routes", result.routes_created))
      : t("Imported {0} and {1}.", countText("{0} destination|{0} destinations", result.destinations_created), countText("{0} route|{0} routes", result.routes_created))) + matchedNote);
  } catch (error) {
    showError("import-error", error);
  }
}


async function refreshBackupPanels() {
  await loadWorkspace();
  await loadExternalBackups({ silent: true });
  renderBackupRecoveryTable();
  renderStoredBackupTable();
}

async function createBackup() {
  await request("/backups", { method: "POST", body: {} });
  await refreshBackupPanels();
  toast(t("Recovery snapshot created."));
}
// A snapshot named by its date in confirmations, not by its internal ID;
// The ID only when the date is unknown.
function recoverySnapshotTime(id) {
  const item = (state.backups || []).find((candidate) => candidate.id === id || candidate.backup_id === id);
  return item?.created_at ? formatTime(item.created_at) : "";
}

// The last part of a snapshot ID ("0baefa0d" of
// state-20261209T151959Z-0baefa0d): two snapshots in the same minute (a
// restore's safety backup next to the snapshot it restored) are told apart
// by it.
function backupShortId(id) {
  const value = String(id || "");
  return value.slice(value.lastIndexOf("-") + 1) || value;
}

function backupIsSafety(item) {
  return String(item?.backup_type || "").toLowerCase() === "safety";
}

// Scheduled, Manual, or Automatic (before restore): the safety snapshot a
// restore takes first is never Manual.
function backupTypeLabel(item) {
  const type = String(item?.backup_type || "manual").toLowerCase();
  if (type === "scheduled") return t("Scheduled");
  if (type === "safety") return t("Automatic (before restore)");
  return t("Manual");
}

function backupSnapshotName(id, items) {
  const item = (items || []).find((candidate) => candidate.id === id || candidate.backup_id === id);
  if (!item?.created_at) return id;
  return backupIsSafety(item)
    ? t("the safety backup of {0} ({1})", formatTime(item.created_at), backupShortId(item.id || id))
    : t("the snapshot of {0} ({1})", formatTime(item.created_at), backupShortId(item.id || id));
}

// After a restore or a restart, Nowlert stops and starts again. The page
// shows a Restarting screen and reloads only once GET /api/health answers
// from the new process: never on a 5xx page of the proxy in front of it.
const RESTART_POLL_INTERVAL_MS = 1000;
const RESTART_WAIT_LIMIT_MS = 120_000;

// GET /api/health as { status, body }: status 0 when Nowlert could not be
// reached, body null when the answer is not JSON.
async function fetchHealth() {
  try {
    const response = await fetch("/api/health", {
      headers: { Accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    });
    let body = null;
    try {
      body = await response.json();
    } catch (_error) {
      body = null;
    }
    return { status: response.status, body };
  } catch (_error) {
    return { status: 0, body: null };
  }
}

// What the running process says about itself before the restart is asked
// for: its boot_id (new on every start) and its uptime. Null when it did not
// answer.
async function readHealthMarker() {
  const { status, body } = await fetchHealth();
  if (status !== 200 || !body || typeof body !== "object") return null;
  const uptime = Number(body.uptime_seconds);
  return {
    bootId: typeof body.boot_id === "string" ? body.boot_id : "",
    uptime: body.uptime_seconds !== undefined && Number.isFinite(uptime) ? uptime : null,
  };
}

// The one check of whether a health answer comes from the new process: a
// 200 with status "ok" and another boot_id than before. Without a boot_id
// (an older server), an uptime below the one read before. Anything else
// (502, 503, 504, a 404 while the v1 API is off, a network error, the same
// boot_id) means: not yet. Without a marker (the health check did not
// answer 200 just before, for example 503 while the database was busy),
// the first 200 with status "ok" after Nowlert was seen away (sawDown: a
// non-200 answer or a network error since the request) is the new process.
function healthShowsNewProcess(before, status, body, sawDown = false) {
  if (status !== 200 || !body || typeof body !== "object" || body.status !== "ok") return false;
  if (!before || (!before.bootId && before.uptime === null)) return sawDown === true;
  const bootId = typeof body.boot_id === "string" ? body.boot_id : "";
  if (bootId && before.bootId) return bootId !== before.bootId;
  const uptime = Number(body.uptime_seconds);
  return before.uptime !== null && body.uptime_seconds !== undefined && Number.isFinite(uptime) && uptime < before.uptime;
}

// The Restarting screen over everything else: announced as a status, the
// rest of the page inert, so nothing else can be done while Nowlert is away.
function showRestartScreen(message) {
  for (const id of ["app-shell", "bootstrap-view", "login-view", "boot-error-view"]) {
    const view = byId(id);
    if (view) {
      view.hidden = true;
      view.inert = true;
    }
  }
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  let screen = byId("restart-view");
  if (!screen) {
    const reload = element("button", {
      className: "button primary restart-reload",
      type: "button",
      text: t("Reload"),
    });
    reload.hidden = true;
    reload.addEventListener("click", () => window.location.reload());
    screen = element("section", {
      className: "login-view boot-error-view restart-view",
      attributes: { id: "restart-view", "aria-labelledby": "restart-title" },
    }, [
      element("div", { className: "login-card boot-error-card restart-card" }, [
        element("h1", { text: t("Restarting…"), attributes: { id: "restart-title" } }),
        element("p", { className: "restart-message", attributes: { role: "status", "aria-live": "polite" } }),
        element("p", { className: "restart-failure", attributes: { role: "alert" } }),
        reload,
      ]),
    ]);
    document.body.append(screen);
  }
  screen.querySelector(".restart-message").textContent = message
    ? `${message} ${t("This page reloads by itself as soon as Nowlert answers again.")}`
    : t("This page reloads by itself as soon as Nowlert answers again.");
  screen.querySelector(".restart-message").hidden = false;
  screen.querySelector(".restart-failure").textContent = "";
  screen.querySelector(".restart-failure").hidden = true;
  screen.querySelector(".restart-reload").hidden = true;
  screen.setAttribute("aria-busy", "true");
  screen.hidden = false;
  return screen;
}

// Nowlert did not come back in time: say so, and offer Reload.
function showRestartTimeout() {
  const screen = byId("restart-view") || showRestartScreen("");
  screen.setAttribute("aria-busy", "false");
  // It no longer reloads by itself.
  screen.querySelector(".restart-message").hidden = true;
  const failure = screen.querySelector(".restart-failure");
  failure.textContent = t("Nowlert has not answered for 2 minutes. Check that the service is running, then reload the page.");
  failure.hidden = false;
  const reload = screen.querySelector(".restart-reload");
  reload.hidden = false;
  reload.focus();
}

// Shows the Restarting screen, asks GET /api/health about once a second and
// reloads the page once it answers from the new process (true). After about
// two minutes it stops and offers Reload (false). options lets a test pass
// its own clock, wait and reload.
async function waitForRestart(before, message, options = {}) {
  const now = options.now || (() => Date.now());
  const wait = options.wait || ((ms) => new Promise((resolve) => window.setTimeout(resolve, ms)));
  const reload = options.reload || (() => window.location.reload());
  const interval = options.interval ?? RESTART_POLL_INTERVAL_MS;
  const limit = options.limit ?? RESTART_WAIT_LIMIT_MS;
  showRestartScreen(message);
  const started = now();
  let sawDown = false;
  while (now() - started < limit) {
    await wait(interval);
    const { status, body } = await fetchHealth();
    if (status !== 200) sawDown = true;
    if (healthShowsNewProcess(before, status, body, sawDown)) {
      reload();
      return true;
    }
  }
  showRestartTimeout();
  return false;
}

async function restoreBackup(id) {
  const accepted = await confirmAction(
    t("Restore this recovery snapshot?"),
    t("Restore {0}. Nowlert verifies the snapshot, creates a safety backup first, restores the complete state, signs out every browser session, and restarts the service.", backupSnapshotName(id, state.backups)),
    t("Restore and restart"),
  );
  if (!accepted) return;
  const before = await readHealthMarker();
  await request(`/backups/${id}/restore`, {
    method: "POST",
    body: { confirmation: id },
  });
  expireSession();
  await waitForRestart(before, t("Recovery snapshot restored. Nowlert is restarting."));
}

async function restoreExternalBackup(targetId, backupId) {
  const target = state.backupTargets.find((item) => item.id === targetId);
  const accepted = await confirmAction(
    t("Restore this stored recovery snapshot?"),
    target
      ? t("Restore {0} from {1}. The snapshot is copied to local staging and verified first. Nowlert then creates a safety backup, restores the complete state, signs out every browser session, and restarts.", backupSnapshotName(backupId, state.externalBackups), target.name)
      : t("Restore {0}. The snapshot is copied to local staging and verified first. Nowlert then creates a safety backup, restores the complete state, signs out every browser session, and restarts.", backupSnapshotName(backupId, state.externalBackups)),
    t("Restore and restart"),
  );
  if (!accepted) return;
  const before = await readHealthMarker();
  await request(`/backup-targets/${targetId}/backups/${backupId}/restore`, {
    method: "POST",
    body: { confirmation: backupId },
  });
  expireSession();
  await waitForRestart(before, t("Stored recovery snapshot restored. Nowlert is restarting."));
}

async function setRoutingAuthority(authority) {
  const database = authority === "database";
  const accepted = await confirmAction(
    database ? t("Use WebUI routing?") : t("Use YAML fallback routing?"),
    database
      ? t("Legacy SMTP and webhook events will use the destinations and routes managed in this WebUI. A configuration backup is created first.")
      : t("Legacy SMTP and webhook events will immediately use the original destinations and routes retained in config.yaml. A configuration backup is created first."),
    database ? t("Use WebUI routing") : t("Use YAML routing"),
  );
  if (!accepted) return;
  await request("/configuration/routing-authority", {
    method: "PUT",
    body: {
      authority,
      confirmation: t("USE {0} ROUTING", authority.toUpperCase()),
    },
  });
  await loadWorkspace();
  toast(t("{0} routing is now authoritative.", database ? t("WebUI") : t("YAML")));
}

function formField(definition, value) {
  const label = element("label", { className: definition.wide ? "wide" : "" });
  label.append(element("span", { text: definition.label }));
  let input;
  if (definition.kind === "select") {
    input = element("select", { dataset: { field: definition.key, valueType: definition.valueType || "string" } });
    for (const choice of definition.choices) input.append(element("option", { value: choice[0], text: choice[1] }));
  } else if (definition.kind === "textarea") {
    input = element("textarea", { dataset: { field: definition.key, valueType: definition.valueType || "string" }, attributes: { rows: definition.rows || 3 } });
  } else {
    input = element("input", {
      type: definition.kind === "password" ? "password" : definition.kind === "number" ? "number" : "text",
      dataset: { field: definition.key, valueType: definition.valueType || "string" },
      attributes: {
        ...(definition.attributes || {}),
        ...(definition.kind === "password" ? { autocomplete: "off", "data-bwignore": "true" } : {}),
      },
    });
  }
  if (definition.kind === "checkbox") {
    label.className = "switch-field";
    label.replaceChildren();
    input = element("input", { type: "checkbox", dataset: { field: definition.key, valueType: "boolean" } });
    input.checked = Boolean(value === undefined ? definition.default : value);
    label.append(input, element("span", { text: definition.label }));
    if (definition.help) label.append(element("small", { text: definition.help }));
    return label;
  } else if (value !== undefined && value !== null) {
    input.value = definition.valueType === "json" ? JSON.stringify(value, null, 2) : definition.valueType === "list" && Array.isArray(value) ? value.join(", ") : String(value);
  } else if (definition.default !== undefined) {
    input.value = String(definition.default);
  }
  if (definition.required) input.required = true;
  label.append(input);
  if (definition.help) label.append(element("small", { text: definition.help }));
  return label;
}

function destinationDefinition(type) {
  const adminPrivate = isAdmin() ? [{ key: "allow_private_network", label: t("Allow private-network target"), kind: "checkbox", default: false }] : [];
  const presentation = { key: "channel_name", label: t("Channel / destination") };
  const definitions = {
    nowlert_mobile: {
      help: t("Connect your mobile app, then choose the routes that should deliver alerts."),
      settings: [{ key: "message_style", label: t("Message style"), kind: "select",
        choices: [["modern", t("Modern Card")], ["classic", t("Classic Card")]], default: "modern" }],
      secrets: [],
    },
    discord: {
      help: t("Discord components-v2 formatting with source-aware fallback."),
      settings: [presentation, { key: "components_v2", label: t("Use Components v2"), kind: "checkbox", default: true }],
      secrets: [{ key: "url", label: t("Webhook URL"), kind: "password", required: true, wide: true }],
    },
    teams: {
      help: t("Microsoft Teams workflow or incoming webhook delivery."),
      settings: [
        presentation,
        {
          key: "message_style",
          label: t("Message style"),
          kind: "select",
          choices: [["modern", t("Modern Card")], ["classic", t("Classic Card")]],
          default: "modern",
        },
      ],
      secrets: [{ key: "url", label: t("Webhook URL"), kind: "password", required: true, wide: true }],
    },
    slack: {
      help: t("Slack delivery with preserved Classic Cards and shared Modern image cards."),
      settings: [
        presentation,
        {
          key: "message_style",
          label: t("Message style"),
          kind: "select",
          choices: [["classic", t("Classic Card")], ["modern", t("Modern Card")]],
          default: "classic",
        },
        {
          key: "include_metadata",
          label: t("Include event metadata"),
          kind: "checkbox",
          default: true,
        },
      ],
      secrets: [{ key: "url", label: t("Slack webhook URL"), kind: "password", required: true, wide: true }],
    },
    email: {
      help: t("SMTP email delivery with TLS and optional authentication."),
      settings: [
        { key: "server", label: t("SMTP server"), required: true, wide: true },
        { key: "port", label: t("Port"), kind: "number", valueType: "number", default: 587, attributes: { min: 1, max: 65535 } },
        {
          key: "security",
          label: t("Security"),
          kind: "select",
          choices: [["starttls", t("STARTTLS")], ["tls", t("TLS / SMTPS")]],
          default: "starttls",
        },
        { key: "username", label: t("Username"), help: t("Leave blank for an SMTP relay that does not require authentication.") },
        { key: "from_address", label: t("From"), required: true, wide: true },
        { key: "to", label: t("To"), required: true, wide: true, valueType: "list", help: t("Comma-separated email addresses") },
        { key: "cc", label: t("CC"), wide: true, valueType: "list", help: t("Optional comma-separated email addresses") },
        { key: "reply_to", label: t("Reply-To"), wide: true },
        ...adminPrivate,
      ],
      secrets: [
        { key: "password", label: t("SMTP password"), kind: "password", wide: true },
      ],
    },
    webhook: {
      help: t("Bounded JSON delivery with backend-owned Modern or Classic presentation."),
      settings: [
        presentation,
        {
          key: "message_style",
          label: t("Message style"),
          kind: "select",
          choices: [["modern", t("Modern Card")], ["classic", t("Classic Card")]],
          default: "modern",
        },
      ],
      secrets: [
        { key: "url", label: t("Destination URL"), kind: "password", required: true, wide: true },
      ],
    },
    mqtt: {
      help: t("Publish the stable event envelope to a bounded MQTT topic."),
      settings: [
        presentation,
        { key: "host", label: t("Broker host"), required: true },
        { key: "port", label: t("Port"), kind: "number", valueType: "number", default: 8883, attributes: { min: 1, max: 65535 } },
        { key: "topic", label: t("Topic"), required: true, wide: true },
        { key: "qos", label: t("QoS"), kind: "select", valueType: "number", choices: [["0", "0"], ["1", "1"], ["2", "2"]], default: 1 },
        { key: "keepalive_seconds", label: t("Keepalive (seconds)"), kind: "number", valueType: "number", default: 60, attributes: { min: 10, max: 300 } },
        { key: "client_id", label: t("Client ID") },
        { key: "tls", label: t("Use TLS"), kind: "checkbox", default: true },
        { key: "retain", label: t("Retain messages"), kind: "checkbox", default: false },
        ...adminPrivate,
      ],
      secrets: [{ key: "username", label: t("Username"), kind: "password" }, { key: "password", label: t("Password"), kind: "password" }],
    },
    ntfy: {
      help: t("Publish to a hosted or self-hosted ntfy server."),
      settings: [
        presentation,
        { key: "server", label: t("Server URL"), required: true, wide: true },
        { key: "topic", label: t("Topic"), required: true },
        { key: "priority", label: t("Priority"), kind: "select", choices: [["min", t("Minimum")], ["low", t("Low")], ["default", t("Default")], ["high", t("High")], ["max", t("Maximum")]], default: "default" },
        { key: "tags", label: t("Tags"), valueType: "list", help: t("Comma-separated") },
        { key: "title", label: t("Title template"), default: "${title}" },
        { key: "timeout_seconds", label: t("Timeout (seconds)"), kind: "number", valueType: "number", default: 15, attributes: { min: 1, max: 30 } },
        { key: "include_action", label: t("Include safe action link"), kind: "checkbox", default: true },
        ...adminPrivate,
      ],
      secrets: [{ key: "token", label: t("Access token"), kind: "password", wide: true }, { key: "username", label: t("Username"), kind: "password" }, { key: "password", label: t("Password"), kind: "password" }],
    },
  };
  return definitions[type];
}

let mobileConnection = null;
let mobileConnectionTimer = null;
let mobileConnectionGeneration = 0;

function mobileDestinationValidationMessage() {
  if (byId("destination-type").value !== "nowlert_mobile") return "";
  if (mobileConnection) return mobileConnection.approved && mobileConnection.id ? "" : t("Approve the connection in Nowlert Mobile before saving.");
  const existing = state.destinations.find((item) => item.id === byId("destination-id").value);
  return existing?.output_type === "nowlert_mobile" && existing.secret_configured ? "" : t("Connect Nowlert Mobile before saving.");
}

function updateMobileDestinationSaveAvailability() {
  byId("destination-submit").disabled = Boolean(mobileDestinationValidationMessage());
}

function resetMobileConnection() {
  mobileConnectionGeneration += 1;
  clearTimeout(mobileConnectionTimer);
  mobileConnection = null;
}

function renderMobileConnection(settings = {}) {
  const container = byId("destination-settings");
  const item = state.destinations.find((candidate) => candidate.id === byId("destination-id").value);
  const connected = item?.output_type === "nowlert_mobile" && item.secret_configured;
  // Help-text size like the editor's other help.
  const status = element("p", { className: "wide field-help mobile-connection-status", text: connected ? (settings.topic_name ? t("Connected to {0}", settings.topic_name) : t("Connected to Nowlert Mobile")) : t("Connect Nowlert Mobile to receive your routed alerts."), attributes: { role: "status", "aria-live": "polite" } });
  const code = element("strong", { className: "mobile-connection-code wide" });
  const instructions = element("p", { className: "wide field-help mobile-connection-instructions", text: t("Open Nowlert Mobile → Integrations → Connect Nowlert CE. Enter the code and approve the connection.") });
  instructions.hidden = true;
  const connect = element("button", { type: "button", className: "button primary", text: connected ? t("Reconnect Nowlert Mobile") : t("Connect Nowlert Mobile") });
  container.append(status, code, instructions, connect);
  byId("destination-secrets").closest("fieldset").hidden = true;
  connect.addEventListener("click", async () => {
    resetMobileConnection();
    mobileConnection = { approved: false };
    updateMobileDestinationSaveAvailability();
    const generation = mobileConnectionGeneration;
    const current = () => generation === mobileConnectionGeneration && byId("destination-dialog").open && byId("destination-type").value === "nowlert_mobile";
    connect.disabled = true;
    code.textContent = "";
    instructions.hidden = true;
    status.textContent = t("Starting connection…");
    try {
      const result = await request("/mobile-connections", { method: "POST", body: { name: byId("destination-name").value.trim() || "Nowlert Mobile" } });
      if (!current()) return;
      mobileConnection = { id: result.connection_id, approved: false };
      code.textContent = result.user_code;
      instructions.hidden = false;
      status.textContent = t("Waiting for approval in Nowlert Mobile…");
      const expires = Date.now() + result.expires_in * 1000;
      let failures = 0;
      const poll = async () => {
        if (!current()) return;
        if (Date.now() >= expires) {
          status.textContent = t("This code has expired. Connect again for a new code.");
          connect.disabled = false;
          mobileConnection = null;
          updateMobileDestinationSaveAvailability();
          return;
        }
        try {
          const approval = await request(`/mobile-connections/${result.connection_id}`, { method: "POST", body: {} });
          if (!current()) return;
          if (approval.status === "approved") {
            mobileConnection.approved = true;
            updateMobileDestinationSaveAvailability();
            status.textContent = t("Connected to {0}. Choose routes and save this destination.", approval.topic_name || t("Nowlert CE"));
            instructions.hidden = true;
            code.textContent = "";
            connect.textContent = t("Connect again");
            connect.disabled = false;
            return;
          }
          failures = 0;
          status.textContent = t("Waiting for approval in Nowlert Mobile…");
        } catch (error) {
          if (!current()) return;
          failures += 1;
          status.textContent = t("{0} Checking again…", uiErrorMessage(error, t("Connection interrupted.")));
          connect.disabled = false;
        }
        mobileConnectionTimer = setTimeout(poll, Math.min(15000, 3000 * (failures + 1)));
      };
      mobileConnectionTimer = setTimeout(poll, 3000);
    } catch (error) {
      if (!current()) return;
      status.textContent = uiErrorMessage(error, t("Could not start the connection. Please try again."));
      connect.disabled = false;
      mobileConnection = null;
      updateMobileDestinationSaveAvailability();
    }
  });
}

function prepareMobileDestinationPayload(payload, id) {
  if (payload.output_type !== "nowlert_mobile") return;
  payload.message_style = payload.settings?.message_style;
  delete payload.settings;
  if (mobileConnection) {
    if (!mobileConnection.approved) throw new Error("Approve the connection in Nowlert Mobile before saving.");
    payload.mobile_connection_id = mobileConnection.id;
  } else {
    const existing = state.destinations.find((item) => item.id === id);
    if (!existing?.secret_configured || existing.output_type !== "nowlert_mobile") throw new Error("Connect Nowlert Mobile before saving.");
  }
}

function renderDestinationFields(settings = {}) {
  resetMobileConnection();
  const type = byId("destination-type").value;
  // A name the editor filled in for a type is cleared when another type is
  // chosen; a name the user typed stays.
  const nameInput = byId("destination-name");
  if (nameInput.dataset.autoName && nameInput.value === nameInput.dataset.autoName && type !== "nowlert_mobile") {
    nameInput.value = "";
    delete nameInput.dataset.autoName;
  }
  if (type === "nowlert_mobile" && !nameInput.value.trim()) {
    nameInput.value = "Nowlert Mobile";
    nameInput.dataset.autoName = nameInput.value;
  }
  const definition = destinationDefinition(type);
  if (type === "nowlert_mobile" && byId("destination-id").value && !settings.message_style) {
    settings = { ...settings, message_style: "classic" };
  }
  byId("destination-help").textContent = definition.help;
  const settingsContainer = byId("destination-settings");
  const secretsContainer = byId("destination-secrets");
  settingsContainer.replaceChildren(...definition.settings.map((field) => formField(field, settings[field.key])));
  secretsContainer.replaceChildren(...definition.secrets.map((field) => formField(field)));
  secretsContainer.closest("fieldset").hidden = type === "nowlert_mobile";
  if (type === "nowlert_mobile") renderMobileConnection(settings);
  const editing = Boolean(byId("destination-id").value);
  const originalType = byId("destination-original-type").value;
  const typeChanged = editing && originalType && originalType !== type;
  for (const input of secretsContainer.querySelectorAll("[required]")) input.required = !editing || typeChanged;
  if (typeChanged) byId("destination-help").textContent += t(" New credentials are required because the destination type changed.");
  const editedItem = editing ? state.destinations.find((candidate) => candidate.id === byId("destination-id").value) : null;
  renderWebhookTransportSection(editedItem);
  updateMobileDestinationSaveAvailability();
}

// Generic webhook custom transport (method, headers, body template, timeout,
// signing). The API reports webhook_transport: standard,
// pending_review (saved but not used yet: kept from an earlier release, or
// saved with the box left unticked) or custom (in
// use), and owner-only warnings. The owner reviews it in the editor; saving
// the review sends custom_transport: true, which turns ALL its values on.
const WEBHOOK_TRANSPORT_METHODS = ["POST", "PUT", "PATCH"];

function webhookTransportWarningText(code) {
  if (code === "hmac_secret_missing") {
    return t("Signing is on, but no signing key is stored, so nothing is sent. Add a signing key or switch signing off, then save.");
  }
  if (code === "discord_url") {
    return t("This Discord URL is delivered as a native Discord message. Its custom transport settings are not used.");
  }
  return "";
}

// A webhook's transport state as the page may present it: "standard",
// "pending_review" or "custom". Only "custom" is in use, and only while the
// server's marker is not custom_transport: false (values kept but turned
// off); a standard webhook reports false and is never called custom.
function webhookTransportState(item) {
  const reported = String(item?.webhook_transport?.state || item?.webhook_transport_state || "standard");
  const markerOff = item?.webhook_transport?.custom_transport === false || item?.settings?.custom_transport === false;
  if (reported === "custom") return markerOff ? "pending_review" : "custom";
  return reported === "pending_review" ? "pending_review" : "standard";
}

function webhookTransportCardParts(item) {
  // The owner reviews it: view-only users of a shared destination see none.
  const transport = item?.output_type === "webhook" && ownResource(item) ? item.webhook_transport : null;
  if (!transport) return { badges: [], notes: [] };
  const badges = [];
  const transportState = webhookTransportState(item);
  if (transportState === "pending_review") {
    const pending = badge(t("Review needed"), "warning");
    pending.title = t("Custom transport settings from an earlier release are kept but not used until the owner reviews and saves this destination.");
    pending.dataset.webhookTransport = "pending_review";
    badges.push(pending);
  } else if (transportState === "custom") {
    const custom = badge(t("Custom transport"));
    custom.dataset.webhookTransport = "custom";
    badges.push(custom);
  }
  const notes = (Array.isArray(transport.warnings) ? transport.warnings : [])
    .map((code) => webhookTransportWarningText(code))
    .filter(Boolean)
    .map((text) => element("small", { className: "destination-transport-note", text }));
  return { badges, notes };
}

function webhookTransportTextarea(key, label, value, help) {
  const input = element("textarea", {
    attributes: { rows: 4, spellcheck: "false" },
    dataset: { transportField: key },
  });
  input.value = value === undefined || value === null || (typeof value === "object" && !Object.keys(value).length)
    ? ""
    : JSON.stringify(value, null, 2);
  return element("label", { className: "wide" }, [
    element("span", { text: label }),
    input,
    element("small", { className: "field-help", text: help }),
  ]);
}

function renderWebhookTransportSection(item) {
  byId("destination-transport")?.remove();
  byId("destination-url-hidden-note")?.remove();
  const type = byId("destination-type").value;
  const secrets = byId("destination-secrets");
  if (item && item.output_type === type && item.secret_configured && secrets?.parentElement) {
    // The stored URL or password is never sent back to the browser: a
    // security feature, not a problem. Every type with a stored
    // credential says so, not only generic webhooks. Its
    // own element, so the compact editor's rules that hide secondary copy
    // do not hide it.
    const text = type === "email"
      ? t("The saved password is hidden for security. Nothing is missing and no action is needed: leave this field empty to keep it, or enter a new password to replace it.")
      : ["webhook", "discord", "slack", "teams"].includes(type)
        ? t("The saved URL is hidden for security. Nothing is missing and no action is needed: leave this field empty to keep it, or enter a new URL to replace it.")
        : "";
    if (text) {
      secrets.after(element("small", {
        className: "destination-url-hidden-note",
        attributes: { id: "destination-url-hidden-note" },
        text,
      }));
    }
  }
  // A new generic webhook offers the section with the standard values and
  // Turn on unticked: values changed and saved unticked are kept for review
  // (Review needed, custom_transport: false), the one way an owner sets up
  // custom values without the API.
  const isNew = !item && type === "webhook";
  if (!isNew && (!item || item.output_type !== "webhook" || type !== "webhook")) return;
  const transport = isNew ? { state: "new", warnings: [], signing_key_stored: false } : item.webhook_transport;
  // A standard webhook (custom_transport: false, nothing custom stored) has
  // no Custom transport section.
  const transportState = isNew ? "new" : webhookTransportState(item);
  if (!isNew && (!ownResource(item) || !transport || transportState === "standard")) return;
  const settings = isNew ? {} : item.settings || {};
  const warnings = Array.isArray(transport.warnings) ? transport.warnings : [];
  // A card like Routing and Credentials (destination_routes.js).
  const children = [
    element("legend", { text: t("Custom transport") }),
    element("div", { className: "destination-section-heading" }, [
      element("span", { className: "destination-section-icon", text: "⇄", attributes: { "aria-hidden": "true" } }),
      element("div", { className: "destination-section-copy" }, [
        element("strong", { text: t("Custom transport") }),
        element("small", { text: t("Method, headers, body template, timeout and signing for this webhook.") }),
      ]),
    ]),
  ];
  if (warnings.includes("discord_url")) {
    const clear = element("input", { type: "checkbox", dataset: { transportField: "clear" } });
    children.push(
      element("p", { className: "field-help destination-transport-note", text: webhookTransportWarningText("discord_url") }),
      element("label", { className: "switch-field" }, [clear, element("span", { text: t("Remove these unused settings when saving") })]),
    );
  } else {
    const pending = transportState === "pending_review";
    children.push(element("p", {
      className: "field-help",
      text: pending
        ? t("Review needed: these settings are saved but not used yet. Tick “Turn on these settings when saving” to use all of them: method, headers, body template, timeout and signing. Other changes, such as a new name, are saved without turning them on.")
        : transportState === "new"
          ? t("Optional. Left as they are, this webhook sends a standard POST of the event envelope. Changed settings are saved with the webhook: tick “Turn on these settings when saving” to use them, or leave it unticked to keep them for review (Review needed).")
          : t("These settings are in use. Saving keeps all of them on."),
    }));
    if (warnings.includes("hmac_secret_missing")) {
      children.push(element("p", { className: "field-help destination-transport-note", text: webhookTransportWarningText("hmac_secret_missing") }));
    }
    const method = element("select", { dataset: { transportField: "method" } },
      WEBHOOK_TRANSPORT_METHODS.map((name) => element("option", { value: name, text: name })));
    method.value = WEBHOOK_TRANSPORT_METHODS.includes(String(settings.method || "").toUpperCase())
      ? String(settings.method).toUpperCase()
      : "POST";
    const timeout = element("input", {
      type: "number",
      attributes: { min: 1, max: 30, step: 1, required: "required" },
      dataset: { transportField: "timeout_seconds" },
    });
    timeout.value = String(settings.timeout_seconds ?? 15);
    const sign = element("input", { type: "checkbox", dataset: { transportField: "sign_hmac" } });
    sign.checked = settings.sign_hmac === true;
    const key = element("input", {
      type: "password",
      attributes: { autocomplete: "off", "data-bwignore": "true", minlength: 16, maxlength: 4096 },
      dataset: { transportField: "hmac_secret" },
    });
    children.push(element("div", { className: "form-grid" }, [
      element("label", {}, [element("span", { text: t("Method") }), method]),
      element("label", {}, [element("span", { text: t("Timeout (seconds)") }), timeout]),
      webhookTransportTextarea("headers", t("Headers (JSON object)"), settings.headers, t("Header names and values, for example {\"X-Team\": \"ops\"}. Credentials such as Authorization belong in the API credential, not here.")),
      webhookTransportTextarea("body_template", t("Body template (JSON object)"), settings.body_template, t("Placeholders such as ${title}, ${body} and ${severity} are filled in; leave empty to send the event envelope.")),
      element("label", { className: "switch-field wide transport-signing" }, [
        sign,
        element("span", { text: t("Sign requests") }),
        element("small", {}, textWithHeaderName(t("Adds the X-Nowlert-Signature header."), "X-Nowlert-Signature")),
      ]),
      element("label", { className: "wide" }, [
        element("span", { text: t("Signing key") }),
        key,
        element("small", {
          className: "field-help",
          text: transport.signing_key_stored
            ? t("A signing key is stored (hidden). Leave this empty to keep it, or enter a new one to replace it.")
            : t("No signing key is stored. Enter one of 16 to 4096 bytes."),
        }),
        // Pending: a key alone is saved as the credential and turns
        // nothing on, so the box is not ticked by it.
        transportState === "pending_review"
          ? element("small", { className: "field-help", text: t("Entering a key only saves it; it does not turn these settings on.") })
          : null,
      ]),
    ]));
  }
  if (!warnings.includes("discord_url") && transportState === "new") {
    // Unticked by default and never ticked by a change: the owner decides.
    // The timeout is always required here (it defaults to 15).
    children.push(element("label", { className: "switch-field" }, [
      element("input", { type: "checkbox", dataset: { transportField: "activate" } }),
      element("span", { text: t("Turn on these settings when saving") }),
    ]));
  }
  if (!warnings.includes("discord_url") && transportState === "pending_review") {
    // Unticked by default: a rename or another edit of a pending destination
    // must not turn its custom settings on. Changing one of these
    // settings ticks it; the owner can still untick it.
    const activate = element("input", { type: "checkbox", dataset: { transportField: "activate" } });
    const fields = children.flatMap((node) => node.querySelectorAll ? [...node.querySelectorAll("[data-transport-field]")] : []);
    // The timeout is required only when these settings are turned on, so a
    // rename of a pending destination is never blocked by it.
    const timeoutField = fields.find((field) => field.dataset.transportField === "timeout_seconds");
    const followActivate = () => {
      if (timeoutField) timeoutField.required = activate.checked;
    };
    activate.addEventListener("change", followActivate);
    for (const field of fields) {
      if (field.dataset.transportField === "hmac_secret") continue;
      for (const eventName of ["input", "change"]) {
        field.addEventListener(eventName, () => {
          activate.checked = true;
          followActivate();
        });
      }
    }
    followActivate();
    children.push(element("label", { className: "switch-field" }, [
      activate,
      element("span", { text: t("Turn on these settings when saving") }),
    ]));
  }
  const fieldset = element("fieldset", {
    className: "destination-transport-card",
    attributes: { id: "destination-transport" },
    dataset: { transportMode: transportState },
  }, children);
  const anchor = byId("destination-settings")?.closest("fieldset");
  if (anchor) anchor.after(fieldset);
}

// A translated help text with a header name that must not break at its
// hyphens (X-Nowlert-|Signature at narrow widths): the name becomes a code
// element (nowrap in destination_routes.css), the text stays one message.
function textWithHeaderName(text, name) {
  const nodes = [];
  String(text).split(name).forEach((part, index) => {
    if (index) nodes.push(element("code", { className: "header-name", text: name }));
    if (part) nodes.push(part);
  });
  return nodes;
}

// The review section's values for the save request: settings with
// custom_transport: true (or, for a Discord URL, the cleared values), and a
// new signing key when one was entered.
function webhookTransportSaveParts() {
  const section = byId("destination-transport");
  if (!section) return null;
  const field = (key) => section.querySelector(`[data-transport-field="${key}"]`);
  if (field("clear")) {
    if (!field("clear").checked) return { settings: {}, hmacSecret: "" };
    // Defaults and clear values, so nothing custom is requested for Discord.
    return { settings: { method: "POST", headers: {}, body_template: "", timeout_seconds: 15, sign_hmac: false }, hmacSecret: "" };
  }
  // A new webhook: nothing changed and unticked is a standard webhook;
  // otherwise its values go with custom_transport true (ticked) or false
  // (kept for review).
  if (section.dataset.transportMode === "new") {
    const values = webhookTransportFieldValues(field);
    const changed = values.method !== "POST" || values.timeout_seconds !== 15 || Object.keys(values.headers || {}).length > 0
      || (values.body_template !== "" && values.body_template !== null) || values.sign_hmac;
    const on = field("activate").checked;
    if (!changed && !on) return { settings: {}, hmacSecret: field("hmac_secret").value };
    // A create refuses an empty body template ("" means "remove" only when
    // an existing destination is saved), so an empty one is left out.
    if (values.body_template === "" || values.body_template === null) delete values.body_template;
    return { settings: { ...values, custom_transport: on }, hmacSecret: field("hmac_secret").value };
  }
  // A pending destination's values are sent only when the owner ticked
  // "Turn on these settings when saving"; a new signing key is still saved.
  if (field("activate") && !field("activate").checked) {
    return { settings: {}, hmacSecret: field("hmac_secret")?.value || "" };
  }
  return {
    settings: { ...webhookTransportFieldValues(field), custom_transport: true },
    hmacSecret: field("hmac_secret").value,
  };
}

// The section's method, timeout, headers, body template and signing as save
// settings; invalid JSON is refused before anything is sent.
function webhookTransportFieldValues(field) {
  const json = (key, label) => {
    const text = field(key).value.trim();
    if (!text) return key === "headers" ? {} : "";
    try {
      return JSON.parse(text);
    } catch (_error) {
      throw new APIError(400, t("{0} must contain valid JSON.", label));
    }
  };
  return {
    method: field("method").value,
    timeout_seconds: Number(field("timeout_seconds").value),
    headers: json("headers", t("Headers (JSON object)")),
    body_template: json("body_template", t("Body template (JSON object)")),
    sign_hmac: field("sign_hmac").checked,
  };
}

function openDestination(id = "") {
  const item = state.destinations.find((candidate) => candidate.id === id);
  byId("destination-form").reset();
  clearError("destination-error");
  byId("destination-id").value = item ? item.id : "";
  byId("destination-original-type").value = item ? item.output_type : "";
  byId("destination-name").value = item ? item.name : "";
  delete byId("destination-name").dataset.autoName;
  byId("destination-type").value = item ? item.output_type : "discord";
  byId("destination-name").disabled = false;
  byId("destination-type").disabled = false;
  byId("destination-enabled").checked = item ? item.enabled : true;
  byId("destination-shared").checked = item ? item.shared : false;
  byId("destination-shared-field").hidden = item ? !ownResource(item) : false;
  byId("destination-dialog-title").textContent = item ? t("Edit {0}", item.name) : t("Add destination");
  byId("destination-submit").textContent = item ? t("Save changes") : t("Add destination");
  renderDestinationFields(item ? item.settings : {});
  byId("destination-dialog").showModal();
}

function collectFields(container) {
  const result = {};
  for (const input of container.querySelectorAll("[data-field]")) {
    const key = input.dataset.field;
    const type = input.dataset.valueType;
    if (type === "boolean") {
      result[key] = input.checked;
    } else if (type === "number") {
      result[key] = Number(input.value);
    } else if (type === "list") {
      result[key] = splitList(input.value);
    } else if (type === "json" || type === "optional-json") {
      if (!input.value.trim() && type === "optional-json") continue;
      try {
        result[key] = JSON.parse(input.value || "{}");
      } catch (_error) {
        throw new APIError(400, `${input.previousElementSibling.textContent} must contain valid JSON.`);
      }
    } else if (input.value.trim()) {
      result[key] = input.value.trim();
    }
  }
  return result;
}

async function saveDestination(event) {
  event.preventDefault();
  if (event.submitter && event.submitter.value === "cancel") {
    byId("destination-dialog").close();
    return;
  }
  clearError("destination-error");
  const id = byId("destination-id").value;
  const submit = byId("destination-submit");
  const connectionGuidance = mobileDestinationValidationMessage();
  if (connectionGuidance) {
    showValidationError("destination-error", connectionGuidance);
    updateMobileDestinationSaveAvailability();
    return;
  }
  const name = byId("destination-name").value.trim();
  submit.disabled = true;
  try {
    const settings = collectFields(byId("destination-settings"));
    const secret = collectFields(byId("destination-secrets"));
    const payload = {
      name,
      output_type: byId("destination-type").value,
      settings,
      enabled: byId("destination-enabled").checked,
    };
    if (!byId("destination-shared-field").hidden) {
      payload.shared = byId("destination-shared").checked;
    }
    prepareMobileDestinationPayload(payload, id);
    const hmacSecret = applyWebhookTransportToPayload(payload);
    if (Object.keys(secret).length) payload.secret = secret;
    if (typeof window.nowlertDestinationRouteIds === "function") {
      payload.route_ids = window.nowlertDestinationRouteIds();
    }
    const response = await sendDestinationSave(id, payload, hmacSecret);
    byId("destination-dialog").close();
    await loadWorkspace();
    toastDestinationSave(response, id ? t("Destination updated.") : t("Destination added."));
  } catch (error) {
    showError("destination-error", error);
  } finally {
    updateMobileDestinationSaveAvailability();
  }
}

// Adds the editor's Custom transport section to a save payload and returns
// a new signing key to store ("" when none). Used by every save path
// (saveDestination here and saveDestinationWithRoutes in dashboard.js).
function applyWebhookTransportToPayload(payload) {
  const transport = webhookTransportSaveParts();
  if (!transport) return "";
  payload.settings = { ...(payload.settings || {}), ...transport.settings };
  return transport.hmacSecret || "";
}

// Lines shown above a Preview's JSON: a Discord URL delivered natively, and
// a delivery that would fail closed. Used by every Preview path (runPreview
// here and runReferencePreview in reference_acceptance.js).
function webhookPreviewNotes(previews) {
  const notes = [];
  for (const preview of previews || []) {
    const metadata = preview?.metadata || {};
    if (metadata.delivered_as === "discord") {
      notes.push(t("Delivered as a native Discord message: the generic webhook envelope, method, timeout and custom transport settings are not used for a Discord URL."));
    }
    if (metadata.error) notes.push(serverText(metadata.error, t("Nothing would be sent.")));
  }
  return [...new Set(notes)];
}

// The save request(s). A new webhook signing key goes with the credential;
// when the request also carries a URL, a url with another key would replace
// the whole credential and drop stored credential headers, so the key is
// stored first on its own (a partial update) and the save follows only if
// that succeeded.
async function sendDestinationSave(id, payload, hmacSecret) {
  if (hmacSecret) {
    if (!id) {
      // A new webhook: the key is part of its first credential.
      payload.secret = { ...(payload.secret || {}), hmac_secret: hmacSecret };
    } else if (payload.secret && Object.keys(payload.secret).length) {
      await request(`/destinations/${id}`, { method: "PATCH", body: { secret: { hmac_secret: hmacSecret } } });
    } else {
      payload.secret = { hmac_secret: hmacSecret };
    }
  }
  return request(id ? `/destinations/${id}` : "/destinations", { method: id ? "PATCH" : "POST", body: payload });
}

function splitList(value) {
  return [...new Set(String(value || "").split(",").map((item) => item.trim()).filter(Boolean))];
}

function openToken() {
  byId("token-form").reset();
  byId("token-rate").value = 60;
  const select = byId("token-sources");
  select.replaceChildren();
  if (isAdmin()) {
    select.append(element("option", { value: "*", text: t("All sources (administrator only)") }));
  }
  for (const integration of state.integrations) {
    select.append(element("option", { value: integration.source || integration.id, text: t(integration.name) }));
  }
  renderTokenSourceChoices();
  clearError("token-error");
  byId("token-dialog").showModal();
}

// Allowed integrations as a list of checkboxes with a selected count: Tab reaches the list, Space ticks an integration. The hidden
// multiple select keeps the choice for saveToken.
function renderTokenSourceChoices() {
  const select = byId("token-sources");
  const container = byId("token-source-choices");
  if (!select || !container) return;
  const count = byId("token-sources-count");
  const updateCount = () => {
    if (count) count.textContent = t("{0} selected", formatNumber(select.selectedOptions.length));
  };
  container.replaceChildren(...[...select.options].map((option) => {
    const box = element("input", { type: "checkbox", value: option.value });
    box.checked = option.selected;
    box.addEventListener("change", () => {
      option.selected = box.checked;
      updateCount();
    });
    return element("label", { className: "token-source-choice" }, [box, element("span", { text: option.textContent })]);
  }));
  updateCount();
}

async function saveToken(event) {
  event.preventDefault();
  if (event.submitter && event.submitter.value === "cancel") {
    byId("token-dialog").close();
    return;
  }
  clearError("token-error");
  const sourceScopes = [
    ...new Set([
      ...[...byId("token-sources").selectedOptions].map((option) => option.value),
      ...splitList(byId("token-custom-sources").value),
    ]),
  ];
  if (!sourceScopes.length) {
    showValidationError("token-error", t("Select at least one integration or enter a custom source identifier."));
    return;
  }
  try {
    const response = await request("/tokens", {
      method: "POST",
      body: {
        name: byId("token-name").value.trim(),
        source_scopes: sourceScopes,
        rate_limit_per_minute: Number(byId("token-rate").value),
      },
    });
    byId("token-dialog").close();
    revealSecret(response.value, response.token.name);
    await loadWorkspace();
  } catch (error) {
    showError("token-error", error);
  }
}

function revealSecret(value, name) {
  // Token names often already say "token"; show the name as given.
  byId("secret-title").textContent = t("Event API token: {0}", name);
  byId("secret-value").textContent = value;
  byId("secret-dialog").showModal();
}

function openUser(id = "") {
  const item = state.users.find((candidate) => candidate.id === id);
  const dialog = byId("user-dialog");
  const form = byId("user-form");
  form.reset();
  clearError("user-error");
  form.dataset.mode = item ? "reset" : "create";
  form.dataset.id = item ? item.id : "";
  byId("user-name").value = item ? item.username : "";
  byId("user-name").disabled = Boolean(item);
  byId("user-role").closest("label").hidden = Boolean(item);
  // The administrator chooses the password and passes it on; Nowlert does
  // not make the user change it, so the help says who should.
  byId("user-password-label").textContent = item ? t("New password") : t("Initial password");
  dialog.querySelector("h2").textContent = item ? t("Reset {0}", item.username) : t("Add user");
  form.querySelector(".button.primary").textContent = item ? t("Reset password") : t("Create user");
  dialog.showModal();
}

async function saveUser(event) {
  event.preventDefault();
  if (event.submitter && event.submitter.value === "cancel") {
    byId("user-dialog").close();
    return;
  }
  clearError("user-error");
  const form = byId("user-form");
  try {
    let message;
    if (form.dataset.mode === "reset") {
      await request(`/users/${form.dataset.id}/password`, { method: "PUT", body: { password: byId("user-password").value } });
      message = t("Password reset and active sessions revoked.");
    } else {
      const username = byId("user-name").value.trim();
      await request("/users", { method: "POST", body: { username, password: byId("user-password").value, role: byId("user-role").value } });
      message = t("User {0} created.", username);
    }
    // Close the dialog first: a toast shown while it is open is placed inside
    // it and disappears with it.
    byId("user-dialog").close();
    toast(message);
    await loadWorkspace();
  } catch (error) {
    showError("user-error", error);
  }
}

function openPreview(id) {
  const item = state.destinations.find((candidate) => candidate.id === id);
  if (!item) return;
  byId("preview-form").reset();
  byId("preview-destination-id").value = id;
  byId("preview-title").textContent = t("Preview {0}", item.name);
  const route = state.routes.find((candidate) => candidate.destination_id === id && candidate.source !== "*");
  byId("preview-source").value = route ? route.source : "home_assistant";
  byId("preview-result").hidden = true;
  byId("test-button").hidden = !isAdmin();
  clearError("preview-error");
  byId("preview-dialog").showModal();
}

function sampleEvent() {
  return {
    schema: "nowlert.event.v1",
    source: byId("preview-source").value.trim(),
    title: byId("preview-event-title").value.trim(),
    message: byId("preview-message").value.trim(),
    severity: byId("preview-severity").value,
    status: "active",
    metadata: { host: "webui-safe-preview" },
  };
}

function cardSampleEvent(destination) {
  const outputName =
    OUTPUT_NAMES[destination.output_type]
    || friendlyName(destination.output_type);
  return {
    schema: "nowlert.event.v1",
    source: "nowlert",
    title: t("{0} test delivery", destination.name),
    message: t("This is a safe Nowlert test for the {0} destination \"{1}\".", outputName, destination.name),
    severity: "information",
    status: "active",
    category: "event",
    provider: t("Nowlert"),
    host: destination.name,
    metadata: {
      component: t("Destination test"),
      destination: destination.name,
      output: destination.output_type,
    },
  };
}

async function runPreview(event) {
  event.preventDefault();
  const action = event.submitter && event.submitter.value;
  if (action === "cancel") {
    byId("preview-dialog").close();
    return;
  }
  if (!action) return;
  clearError("preview-error");
  const destinationId = byId("preview-destination-id").value;
  try {
    const response = await request(`/destinations/${destinationId}/${action}`, { method: "POST", body: { event: sampleEvent() } });
    const result = byId("preview-result");
    const selectedDestination = state.destinations.find((candidate) => candidate.id === destinationId);
    const outputType = response.preview ? response.preview.output_type : selectedDestination && selectedDestination.output_type;
    const previewNotes = webhookPreviewNotes([response.preview]);
    const previewHeading = [t("{0} preview", OUTPUT_NAMES[outputType] || friendlyName(outputType)), ...previewNotes].join("\n");
    result.textContent = `${previewHeading}\n\n${JSON.stringify(response, null, 2)}`;
    result.hidden = false;
    if (action === "test") {
      const delivery = response.result || {};
      state.destinationTestResults[destinationId] = {
        success: delivery.success === true,
        response_status: delivery.response_status || null,
        error_code: delivery.error_code || "",
        safe_error: delivery.safe_error || "",
        tested_at: Date.now(),
      };
      if (response.destination) {
        updateDestinationState(response.destination);
      } else {
        renderDestinations();
        renderFlow();
      }
      const notification = destinationTestToast(delivery, outputType);
      toast(notification.message, notification.style);
    }
  } catch (error) {
    showError("preview-error", error);
  }
}

function confirmAction(title, message, acceptLabel = t("Confirm")) {
  byId("confirm-title").textContent = title;
  byId("confirm-message").textContent = message;
  byId("confirm-accept").textContent = acceptLabel;
  byId("confirm-dialog").showModal();
  return new Promise((resolve) => {
    state.confirmResolve = resolve;
  });
}

function resolveConfirm(value) {
  byId("confirm-dialog").close();
  if (state.confirmResolve) state.confirmResolve(value);
  state.confirmResolve = null;
}

// Send test can take many seconds (an unreachable SMTP server answers after
// its timeout): while it runs, the card's button is disabled and says
// "Sending…". Cards are redrawn while it waits, so every redraw gets the
// state again.
const destinationTestsPending = new Set();
let destinationTestObserver = null;

function syncDestinationTestButtons() {
  for (const button of document.querySelectorAll('[data-action="test-destination-card"]')) {
    const pending = destinationTestsPending.has(button.dataset.id || "");
    if (pending && button.dataset.testPending !== "true") {
      button.dataset.testPending = "true";
      button.dataset.idleLabel = button.textContent;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      button.textContent = t("Sending…");
    } else if (!pending && button.dataset.testPending === "true") {
      delete button.dataset.testPending;
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.textContent = button.dataset.idleLabel || t("Send test");
      delete button.dataset.idleLabel;
    }
  }
}

function setDestinationTestPending(id, pending) {
  if (pending) destinationTestsPending.add(id);
  else destinationTestsPending.delete(id);
  syncDestinationTestButtons();
  const list = byId("destination-list");
  if (destinationTestsPending.size && list && !destinationTestObserver) {
    destinationTestObserver = new MutationObserver(syncDestinationTestButtons);
    destinationTestObserver.observe(list, { childList: true, subtree: true });
  } else if (!destinationTestsPending.size && destinationTestObserver) {
    destinationTestObserver.disconnect();
    destinationTestObserver = null;
  }
}

async function resourceAction(action, id) {
  try {
    if (action === "logout") {
      await logout();
      return;
    } else if (action === "run-health-checks") {
      const response = await request("/health-checks");
      state.healthChecks = response.checks;
      state.healthChecksLoaded = true;
      renderHealthChecks();
      // The Dashboard rows follow the new checks even if the audit events
      // below cannot be loaded.
      document.dispatchEvent(new CustomEvent("nowlert:health-checks-updated"));
      const audit = await request("/audit-events");
      state.audit = audit.audit_events;
      renderAudit();
      toast(t("Health checks completed."));
      return;
    } else if (action === "acknowledge-uncertain-restore") {
      const accepted = await confirmAction(
        t("Acknowledge the interrupted restore?"),
        t("Do this after you have checked the destinations, secrets and configuration, or restored the latest safety snapshot. The warning is removed and the restore journal is archived for inspection."),
        t("Acknowledge"),
      );
      if (!accepted) return;
      try {
        await request("/backups/uncertain-restore/acknowledge", { method: "POST", body: {} });
        toast(t("Interrupted restore acknowledged."));
      } catch (error) {
        if (!(error instanceof APIError)) throw error;
        if (error.status === 404) {
          // Already acknowledged (another tab or administrator): say so and
          // refresh, so the stale button goes.
          toast(uiErrorMessage(error), "warning");
        } else if (error.code === "acknowledge_incomplete") {
          // Stopped partway (a server error, so APIError does not carry its
          // text): say what happened and refresh; a retry finishes it.
          toast(t("Not every interrupted restore could be acknowledged. Try again."), "error");
        } else {
          throw error;
        }
      }
      await resourceAction("run-health-checks", "");
      return;
    } else if (action === "remove-avatar") {
      const response = await request("/account/avatar", { method: "DELETE" });
      state.user = response.user;
      applyAvatar("profile-avatar", state.user);
      applyAvatar("account-avatar", state.user);
      byId("avatar-file").value = "";
      byId("avatar-editor").hidden = true;
      byId("avatar-zoom").value = "1";
      if (state.avatarEditor.image && typeof state.avatarEditor.image.close === "function") {
        state.avatarEditor.image.close();
      }
      state.avatarEditor.image = null;
      const avatarSave = byId("avatar-save");
      if (avatarSave) {
        avatarSave.hidden = true;
        avatarSave.disabled = true;
      }
      toast(t("Profile picture removed."));
      return;
    } else if (action === "export-platform") {
      await exportPlatform();
      return;
    } else if (action === "preview-backup-portable-import") {
      await previewImport("portable", "backup-portable-file");
      return;
    } else if (action === "preview-migration") {
      await previewImport("v1_yaml");
      return;
    } else if (action === "preview-local-migration") {
      await previewImport("local_yaml");
      return;
    } else if (action === "use-yaml-routing") {
      await setRoutingAuthority("yaml");
      return;
    } else if (action === "use-database-routing") {
      await setRoutingAuthority("database");
      return;
    } else if (action === "apply-import") {
      await applyImport();
      return;
    } else if (action === "toggle-housekeeping") {
      await toggleHousekeeping();
      return;
    } else if (action === "create-backup") {
      await createBackup();
      return;
    } else if (action === "create-remote-backup") {
      await createRemoteBackup();
      return;
    } else if (action === "refresh-external-backups") {
      await refreshBackupPanels();
      return;
    } else if (action === "view-all-backups") {
      state.showAllBackups = !state.showAllBackups;
      renderBackupRecoveryTable();
      return;
    } else if (action === "view-all-stored-backups") {
      state.showAllStoredBackups = !state.showAllStoredBackups;
      renderStoredBackupTable();
      return;
    } else if (action === "test-backup-target") {
      const response = await request(`/backup-targets/${id}/test`, { method: "POST", body: {} });
      const index = state.backupTargets.findIndex((item) => item.id === id);
      if (index >= 0) state.backupTargets[index] = response.target;
      renderBackupTargets();
      toast(response.target.last_test_outcome === "success" ? t("Backup destination is writable.") : serverText(response.target.last_error, t("Backup destination test failed.")), response.target.last_test_outcome === "success" ? "success" : "error");
      return;
    } else if (action === "delete-backup-target") {
      // Named, and the credential is mentioned only for SMB, the one type
      // that stores one.
      const target = state.backupTargets.find((item) => item.id === id);
      const accepted = await confirmAction(
        target ? t("Delete backup destination “{0}”?", target.name) : t("Delete backup destination?"),
        target?.type === "smb" || target?.credentials_configured
          ? t("The destination record and stored credential are removed. Existing backup files are not deleted.")
          : t("The destination record is removed. Existing backup files are not deleted."),
        t("Delete"),
      );
      if (!accepted) return;
      await request(`/backup-targets/${id}`, { method: "DELETE" });
      state.externalBackups = state.externalBackups.filter((item) => item.target_id !== id);
      state.externalBackupErrors = state.externalBackupErrors.filter((item) => item.target_id !== id);
      await loadWorkspace();
      if (state.currentView === "backups") renderExternalBackups();
      toast(t("Backup destination removed."));
      return;
    } else if (action === "restart-platform") {
      byId("restart-form").reset();
      clearError("restart-error");
      updateRestartDialogContext();
      byId("restart-dialog").showModal();
      return;
    } else if (action === "restore-backup") {
      await restoreBackup(id);
      return;
    } else if (action === "restore-external-backup") {
      const separator = id.indexOf(":");
      if (separator < 1) throw new Error("Stored backup identifier is invalid.");
      await restoreExternalBackup(id.slice(0, separator), id.slice(separator + 1));
      return;
    } else if (action === "delete-backup") {
      const incompleteSnapshot = (state.incompleteBackups || []).some((item) => item.id === id);
      const accepted = incompleteSnapshot
        ? await confirmAction(
          t("Delete incomplete snapshot {0}?", id),
          t("This removes what is left of this incomplete or damaged snapshot."),
          t("Delete snapshot"),
        )
        : await confirmAction(
          // By its date, like Restore.
          recoverySnapshotTime(id)
            ? (backupIsSafety((state.backups || []).find((item) => item.id === id))
              ? t("Delete the safety backup of {0} ({1})?", recoverySnapshotTime(id), backupShortId(id))
              : t("Delete the recovery snapshot of {0} ({1})?", recoverySnapshotTime(id), backupShortId(id)))
            : t("Delete recovery snapshot {0}?", id),
          // The message names the snapshot as well, by date and short ID.
          recoverySnapshotTime(id)
            ? t("This permanently deletes the local recovery snapshot of {0} ({1}). It cannot be restored after deletion.", recoverySnapshotTime(id), backupShortId(id))
            : t("This permanently deletes this local recovery snapshot. It cannot be restored after deletion."),
          t("Delete snapshot"),
        );
      if (!accepted) return;
      await request(`/backups/${id}`, { method: "DELETE" });
      state.backups = state.backups.filter((item) => item.id !== id);
      state.incompleteBackups = (state.incompleteBackups || []).filter((item) => item.id !== id);
      renderBackups();
      toast(incompleteSnapshot ? t("Incomplete snapshot deleted.") : t("Recovery snapshot deleted."));
    } else if (action === "toggle-destination") {
      const item = state.destinations.find((candidate) => candidate.id === id);
      const response = await request(`/destinations/${id}`, {
        method: "PATCH",
        body: { enabled: !item.enabled },
      });
      const updated = response.destination || { ...item, enabled: !item.enabled };
      updateDestinationState(updated);
      document.dispatchEvent(new CustomEvent("nowlert:filtering-state-invalidated"));
      document.dispatchEvent(new CustomEvent("nowlert:routing-topology-changed"));
      toastDestinationSave(response, updated.enabled ? t("Destination enabled.") : t("Destination disabled."));
      return;
    } else if (action === "toggle-destination-shared") {
      const item = state.destinations.find((candidate) => candidate.id === id);
      const response = await request(`/destinations/${id}`, {
        method: "PATCH",
        body: { shared: !item.shared },
      });
      const updated = response.destination || { ...item, shared: !item.shared };
      updateDestinationState(updated);
      toastDestinationSave(response, updated.shared ? t("Destination changed to shared.") : t("Destination changed to private."));
      return;
    } else if (action === "test-destination-card") {
      const destination = state.destinations.find((candidate) => candidate.id === id);
      if (!destination || destinationTestsPending.has(id)) return;
      let response;
      setDestinationTestPending(id, true);
      try {
        response = await request(`/destinations/${id}/test`, {
          method: "POST",
          body: { event: cardSampleEvent(destination) },
        });
      } finally {
        setDestinationTestPending(id, false);
      }
      const delivery = response.result || {};
      state.destinationTestResults[id] = {
        success: delivery.success === true,
        response_status: delivery.response_status || null,
        error_code: delivery.error_code || "",
        safe_error: delivery.safe_error || "",
        tested_at: Date.now(),
      };
      if (response.destination) {
        const index = state.destinations.findIndex(
          (item) => item.id === response.destination.id,
        );
        if (index >= 0) {
          state.destinations[index] = response.destination;
        }
      }
      renderDestinations();
      renderFlow();
      const notification = destinationTestToast(
        delivery,
        destination.output_type,
      );
      toast(notification.message, notification.style);
      return;
    } else if (action === "delete-destination") {
      // Delete and rotate confirmations name their item.
      const destination = [...(state.destinations || []), ...(state.privateDestinations || [])].find((item) => item.id === id);
      const accepted = await confirmAction(destination?.name ? t("Delete destination “{0}”?", destination.name) : t("Delete destination?"), t("Deletion is permanent. Routes that use this destination stop delivering to it; its delivery history is kept."), t("Delete"));
      if (!accepted) return;
      await request(`/destinations/${id}`, { method: "DELETE" });
      toast(t("Destination deleted."));
    } else if (action === "rotate-token") {
      const token = (state.tokens || []).find((item) => item.id === id);
      const accepted = await confirmAction(token?.name ? t("Rotate Event API token “{0}”?", token.name) : t("Rotate Event API token?"), t("The current value stops working immediately."), t("Rotate"));
      if (!accepted) return;
      const response = await request(`/tokens/${id}/rotate`, { method: "POST", body: {} });
      revealSecret(response.value, response.token.name);
    } else if (action === "revoke-token") {
      const token = (state.tokens || []).find((item) => item.id === id);
      const accepted = await confirmAction(token?.name ? t("Revoke Event API token “{0}”?", token.name) : t("Revoke Event API token?"), t("Revocation is immediate and cannot be undone."), t("Revoke"));
      if (!accepted) return;
      await request(`/tokens/${id}/revoke`, { method: "POST", body: {} });
      toast(t("Token revoked."));
    } else if (action === "toggle-token") {
      const item = state.tokens.find((candidate) => candidate.id === id);
      await request(`/tokens/${id}`, { method: "PATCH", body: { enabled: item.enabled === false } });
      toast(item.enabled === false ? t("Event API token enabled.") : t("Event API token disabled."));
    } else if (action === "delete-token") {
      const token = (state.tokens || []).find((item) => item.id === id);
      const accepted = await confirmAction(token?.name ? t("Delete Event API token “{0}”?", token.name) : t("Delete Event API token?"), token?.name ? t("The token “{0}” stops working immediately and cannot be recovered.", token.name) : t("The token stops working immediately and cannot be recovered."), t("Delete"));
      if (!accepted) return;
      await request(`/tokens/${id}`, { method: "DELETE" });
      toast(t("Event API token deleted."));
    } else if (action === "toggle-input") {
      const item = state.configuration.inputs.find((candidate) => candidate.name === id);
      await request(`/configuration/inputs/${id}`, { method: "PATCH", body: { enabled: !item.enabled } });
      toast(item.enabled ? t("Input disabled. Restart Nowlert to apply listener changes.") : t("Input enabled. Restart Nowlert to apply listener changes."));
    } else if (action === "toggle-user") {
      const item = state.users.find((candidate) => candidate.id === id);
      const accepted = await confirmAction(item.enabled ? t("Disable {0}?", item.username) : t("Enable {0}?", item.username), item.enabled ? t("Disabling the account revokes every active session.") : t("The user will be able to sign in again."), item.enabled ? t("Disable") : t("Enable"));
      if (!accepted) return;
      await request(`/users/${id}`, { method: "PATCH", body: { enabled: !item.enabled } });
      toast(item.enabled ? t("User disabled.") : t("User enabled."));
    } else if (action === "delete-user") {
      const item = state.users.find((candidate) => candidate.id === id);
      if (!item) return;

      const accepted = await confirmAction(
        t("Delete {0}?", item.username),
        t("This permanently removes the account and its sessions, API tokens, routes, and delivery history. Deletion is blocked while the user still owns destinations, secrets, or backup destinations."),
        t("Delete user"),
      );
      if (!accepted) return;

      await request(`/users/${id}`, { method: "DELETE" });
      toast(t("User {0} deleted.", item.username));
    }
    await loadWorkspace();
  } catch (error) {
    toast(uiErrorMessage(error, t("The action failed.")), "error");
  }
}

async function changePassword(event) {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const currentField = formElement.elements.namedItem("current_password");
  if (currentField) currentField.setCustomValidity("");
  if (form.get("new_password") !== form.get("confirm_password")) {
    toast(t("New password confirmation does not match."), "error");
    return;
  }
  const accepted = await confirmAction(t("Change password and sign out?"), t("Every active session for this account will be revoked."), t("Change password"));
  if (!accepted) return;
  try {
    await request("/account/password", { method: "PUT", body: { current_password: form.get("current_password"), new_password: form.get("new_password") } });
    expireSession({ preserveCache: false });
    toast(t("Password changed. Sign in again."));
  } catch (error) {
    const message = uiErrorMessage(error, t("Password change failed."));
    if (error instanceof APIError && error.code === "password_invalid" && currentField) {
      // Show the reason on the field that caused it, not only in a toast.
      currentField.setCustomValidity(message);
      currentField.addEventListener("input", () => currentField.setCustomValidity(""), { once: true });
      currentField.focus();
      currentField.reportValidity();
    }
    toast(message, "error");
  }
}

async function logout() {
  try {
    await request("/session", { method: "DELETE" });
  } catch (_error) {
  }
  // A sign-out leaves the sign-in page, not the last view: the address no
  // longer ends in #account. A session that expires keeps
  // the view, so signing in again returns to it. The address is cleared
  // first, so the pages' reset does not read the old view or tab from it.
  if (window.location.hash || window.location.search) {
    window.history.replaceState(null, "", window.location.pathname);
  }
  expireSession({ preserveCache: false });
  state.currentView = "dashboard";
}

function toggleProfileMenu() {
  const menu = byId("profile-menu-popover");
  const open = menu.hidden;
  menu.hidden = !open;
  byId("profile-menu-button").setAttribute("aria-expanded", String(open));
  if (open) menu.querySelector("button").focus();
}

// The navigation drawer on narrow screens is a modal
// panel: opening it moves focus into it, the page behind it is inert (so Tab
// stays in the drawer), and Escape, its × button or a click beside it close
// it and give focus back to ☰.
function navDrawerAvailable() {
  const button = byId("mobile-menu");
  return Boolean(button && button.getClientRects().length);
}

function setNavDrawer(open, restoreFocus = true) {
  const shell = byId("app-shell");
  const sidebar = shell?.querySelector(".sidebar");
  const button = byId("mobile-menu");
  if (!shell || !sidebar || !button) return;
  const wasOpen = shell.classList.contains("nav-open");
  const opening = Boolean(open) && navDrawerAvailable();
  shell.classList.toggle("nav-open", opening);
  button.setAttribute("aria-expanded", String(opening));
  const workspace = shell.querySelector(".workspace");
  if (workspace) workspace.inert = opening;
  // The skip link sits before the shell; it is out of reach too.
  for (const link of document.querySelectorAll('a[href="#main-content"]')) link.inert = opening;
  const close = byId("mobile-menu-close");
  if (close) close.hidden = !opening;
  // Collapsing the sidebar does nothing in the drawer: the owl stays as the
  // logo, but it is no "Collapse navigation" control there.
  const collapse = byId("sidebar-collapse-button");
  if (collapse) collapse.inert = opening;
  if (opening) {
    sidebar.setAttribute("role", "dialog");
    sidebar.setAttribute("aria-modal", "true");
    const first = sidebar.querySelector("#primary-nav .nav-item[aria-current='page']")
      || sidebar.querySelector("#primary-nav button:not([hidden])");
    first?.focus();
  } else {
    sidebar.removeAttribute("role");
    sidebar.removeAttribute("aria-modal");
    if (wasOpen && restoreFocus) button.focus();
  }
}

// A dialog gives focus back to the element that opened it. When that element
// is gone or hidden (a profile-menu item, hidden again once the menu closes),
// focus would land on the page body, where Tab does not bring it back.
// Focus a visible fallback instead: in the open
// navigation drawer, the profile button there (else the drawer's × or its
// first control); else the opener's menu button; else ☰ or the page title.
function focusIsVisible(element) {
  // A disabled control cannot take focus (Approve is disabled right after its
  // confirmation closes), so the next candidate does.
  return Boolean(element && element.isConnected && element !== document.body
    && !element.disabled && !element.closest("[hidden], [inert]") && element.getClientRects().length);
}

function dialogFocusFallback(opener) {
  const shell = byId("app-shell");
  const sidebar = shell?.querySelector(".sidebar");
  const candidates = [];
  if (focusIsVisible(opener)) candidates.push(opener);
  if (shell?.classList.contains("nav-open") && sidebar) {
    candidates.push(
      sidebar.querySelector("#profile-menu-button"),
      byId("mobile-menu-close"),
      sidebar.querySelector("button:not([hidden]), a[href], [tabindex]:not([tabindex='-1'])"),
    );
  } else {
    const menu = opener?.closest?.("[role='menu']");
    if (menu?.id === "profile-menu-popover") candidates.push(byId("profile-menu-button"));
    candidates.push(byId("profile-menu-button"), byId("mobile-menu"), document.querySelector("#main-content h1, main h1"));
  }
  return candidates.find((element) => focusIsVisible(element)) || null;
}

function restoreDialogFocus(dialog) {
  const opener = dialog.focusOpener;
  delete dialog.focusOpener;
  // After the browser's own focus restoration.
  window.setTimeout(() => {
    const active = document.activeElement;
    if (document.querySelector("dialog[open]:modal")) return;
    if (focusIsVisible(active) && !dialog.contains(active)) return;
    const target = dialogFocusFallback(opener);
    if (!target) return;
    if (target.matches("h1") && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus();
  }, 0);
}

function closeProfileMenu() {
  const menu = byId("profile-menu-popover");
  if (!menu) return;
  menu.hidden = true;
  byId("profile-menu-button").setAttribute("aria-expanded", "false");
}

async function copySecret() {
  try {
    await navigator.clipboard.writeText(byId("secret-value").textContent);
    toast(t("Token copied."));
  } catch (_error) {
    toast(t("Copy was blocked. Select the token and copy it manually."), "error");
  }
}

async function handleClick(event) {
  // A click can target the document itself; it is outside every menu.
  if (!(event.target instanceof Element)) {
    closeProfileMenu();
    return;
  }
  const target = event.target.closest("button");
  if (!target) {
    if (!event.target.closest(".profile-menu")) closeProfileMenu();
    return;
  }
  if (target.dataset.view) {
    navigate(target.dataset.view);
    return;
  }
  if (target.dataset.closeDialog) {
    byId(target.dataset.closeDialog).close();
    return;
  }
  const action = target.dataset.action;
  const id = target.dataset.id || "";
  if (action === "toggle-profile-menu") toggleProfileMenu();
  else if (action === "edit-integration-settings") openIntegrationSettings(id);
  else if (action === "new-destination") openDestination();
  else if (action === "edit-destination") openDestination(id);
  else if (action === "preview-destination") openPreview(id);
  else if (action === "new-token") openToken();
  else if (action === "new-user") openUser();
  else if (action === "reset-user") openUser(id);
  else if (action === "account-mfa") void openMfaDialog();
  else if (action === "new-backup-target") openBackupTarget();
  else if (action === "edit-backup-target") openBackupTarget(id);
  else if (action) await resourceAction(action, id);
}

function setSidebarCollapsed(collapsed) {
  const shell = byId("app-shell");
  const button = byId("sidebar-collapse-button");
  if (!shell || !button) return;
  shell.classList.toggle("sidebar-collapsed", Boolean(collapsed));
  button.setAttribute("aria-expanded", String(!collapsed));
  button.setAttribute(
    "aria-label",
    collapsed ? t("Expand navigation") : t("Collapse navigation"),
  );
  button.title = collapsed ? t("Expand navigation") : t("Collapse navigation");
}

function bindEvents() {
  byId("destination-dialog").addEventListener("close", resetMobileConnection);
  ensureSessionResilienceUi();
  window.setInterval(() => {
    if (
      !state.user
      || state.currentView !== "destinations"
      || document.visibilityState === "hidden"
    ) return;
    refreshDestinationState().catch(() => {});
  }, DESTINATION_STATE_SYNC_INTERVAL_MS);
  window.addEventListener("focus", () => {
    if (!state.user || state.currentView !== "destinations") return;
    refreshDestinationState().catch(() => {});
  });
  document.addEventListener("visibilitychange", () => {
    if (
      !state.user
      || state.currentView !== "destinations"
      || document.visibilityState !== "visible"
    ) return;
    refreshDestinationState().catch(() => {});
  });
  byId("bootstrap-form").addEventListener("submit", bootstrapAdministrator);
  byId("login-form").addEventListener("submit", login);
  byId("login-password-toggle")?.addEventListener("click", toggleLoginPasswordVisibility);
  // Through the global, so the version dashboard.js installs (the server's
  // duplicate-name rule) is the one that runs.
  byId("destination-form").addEventListener("submit", (event) => saveDestination(event));
  byId("destination-type").addEventListener("change", () => renderDestinationFields());
  byId("token-form").addEventListener("submit", saveToken);
  byId("user-form").addEventListener("submit", saveUser);
  byId("preview-form").addEventListener("submit", runPreview);
  byId("password-form").addEventListener("submit", changePassword);
  byId("mfa-enable-form")?.addEventListener("submit", confirmMfaSetup);
  byId("mfa-disable-form")?.addEventListener("submit", disableMfa);
  byId("mfa-recovery-form")?.addEventListener("submit", regenerateMfaRecoveryCodes);
  byId("mfa-recovery-saved")?.addEventListener("click", closeMfaDialog);
  byId("mfa-dialog")?.addEventListener("close", closeMfaDialog);
  byId("mfa-close")?.addEventListener("click", closeMfaDialog);
  byId("mfa-copy-secret")?.addEventListener("click", copyMfaSecret);
  for (const input of mfaDigitInputs()) {
    input.addEventListener("input", handleMfaDigitInput);
    input.addEventListener("keydown", handleMfaDigitKeydown);
    input.addEventListener("paste", handleMfaDigitPaste);
  }
  byId("import-copy-preview")?.addEventListener("click", copyImportPreview);
  byId("import-issue-filter")?.addEventListener("change", () => {
    renderImportIssues(state.pendingImport?.preview || {});
  });
  byId("preferences-form").addEventListener("submit", savePreferences);
  byId("integration-settings-form").addEventListener("submit", saveIntegrationSettings);
  byId("integration-settings-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    closeIntegrationSettings();
  });
  byId("backup-settings-form").addEventListener("submit", saveBackupSettings);
  byId("housekeeping-form")?.addEventListener("submit", saveHousekeepingSettings);
  byId("backup-target-form").addEventListener("submit", saveBackupTarget);
  byId("restart-form").addEventListener("submit", restartPlatform);
  byId("restart-reason").addEventListener("input", updateRestartDialogContext);
  byId("avatar-form").addEventListener("submit", saveAvatar);
  byId("avatar-file").addEventListener("change", () => loadAvatarEditor().catch((error) => {
    updateAvatarSaveState(false);
    toast(uiErrorMessage(error, t("The image could not be loaded.")), "error");
  }));
  byId("avatar-zoom").addEventListener("input", zoomAvatarEditor);
  byId("avatar-canvas").addEventListener("pointerdown", (event) => {
    state.avatarEditor.dragging = true;
    state.avatarEditor.pointerX = event.clientX;
    state.avatarEditor.pointerY = event.clientY;
    byId("avatar-canvas").setPointerCapture(event.pointerId);
  });
  byId("avatar-canvas").addEventListener("pointermove", moveAvatarEditor);
  byId("avatar-canvas").addEventListener("pointerup", () => { state.avatarEditor.dragging = false; });
  byId("avatar-canvas").addEventListener("pointercancel", () => { state.avatarEditor.dragging = false; });
  enhanceFilePicker(byId("portable-file"));
  enhanceFilePicker(byId("backup-portable-file"));
  byId("history-range").addEventListener("change", changeHistoryRange);
  byId("copy-secret").addEventListener("click", copySecret);
  byId("source-table").addEventListener("change", saveSourceCategory);
  byId("delivery-search").addEventListener("input", renderDeliveries);
  byId("audit-search").addEventListener("input", renderAudit);
  byId("audit-page-size").addEventListener("change", () => {
    state.auditPageSize = Number(byId("audit-page-size").value);
    renderAudit();
  });
  byId("confirm-cancel").addEventListener("click", () => resolveConfirm(false));
  byId("confirm-accept").addEventListener("click", () => resolveConfirm(true));
  byId("confirm-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    resolveConfirm(false);
  });
  byId("secret-dialog").addEventListener("close", () => {
    byId("secret-value").textContent = "";
  });
  byId("import-dialog").addEventListener("close", () => {
    state.pendingImport = null;
    byId("import-result").textContent = "";
    clearFilePicker(byId("portable-file"));
    clearFilePicker(byId("backup-portable-file"));
    const migrationFile = byId("migration-file");
    if (migrationFile) migrationFile.value = "";
    clearError("import-error");
  });
  byId("mobile-menu").addEventListener("click", () => {
    setNavDrawer(!byId("app-shell").classList.contains("nav-open"));
  });
  byId("mobile-menu-close")?.addEventListener("click", () => setNavDrawer(false));
  // Tab wraps inside the open drawer: the page behind it is inert, so Tab
  // from its last control (the profile button) would leave the document.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    const shell = byId("app-shell");
    if (!shell?.classList.contains("nav-open") || document.querySelector("dialog[open]:modal")) return;
    const sidebar = shell.querySelector(".sidebar");
    const controls = [...sidebar.querySelectorAll("a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])")]
      .filter((element) => !element.disabled && focusIsVisible(element));
    if (!controls.length) return;
    const first = controls[0];
    const last = controls[controls.length - 1];
    const active = document.activeElement;
    if (!sidebar.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    }
  });
  // Remember which control had focus when focus moved into a dialog, and give
  // focus back to a visible control when the dialog closes.
  document.addEventListener("focusin", (event) => {
    const dialog = event.target.closest?.("dialog[open]");
    if (!dialog || dialog.focusOpener !== undefined) return;
    const from = event.relatedTarget;
    dialog.focusOpener = from && !dialog.contains(from) ? from : null;
  });
  document.addEventListener("close", (event) => {
    if (event.target instanceof HTMLDialogElement) restoreDialogFocus(event.target);
  }, true);
  // A click beside the open drawer (on the inert page) closes it.
  byId("app-shell").addEventListener("click", (event) => {
    if (byId("app-shell").classList.contains("nav-open") && !event.target.closest(".sidebar, #mobile-menu")) setNavDrawer(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || !byId("app-shell").classList.contains("nav-open")) return;
    // The profile menu inside the drawer closes first.
    if (byId("profile-menu-popover") && !byId("profile-menu-popover").hidden) return;
    // So does a modal dialog opened over the drawer (Restart Nowlert from
    // the profile menu): one Escape closes it.
    const sidebar = byId("app-shell").querySelector(".sidebar");
    const modal = [...document.querySelectorAll('dialog[open], [aria-modal="true"]')]
      .some((node) => node !== sidebar && !node.hidden && node.getClientRects().length);
    if (modal) return;
    event.preventDefault();
    setNavDrawer(false);
  });
  window.addEventListener("resize", () => {
    if (byId("app-shell").classList.contains("nav-open") && !navDrawerAvailable()) setNavDrawer(false, false);
  });
  byId("sidebar-collapse-button")?.addEventListener("click", () => {
    setSidebarCollapsed(!byId("app-shell").classList.contains("sidebar-collapsed"));
  });
  byId("session-stay-signed-in")?.addEventListener("click", () => {
    void refreshSession();
  });
  byId("reauth-form")?.addEventListener("submit", submitReauthentication);
  byId("reauth-signout")?.addEventListener("click", () => {
    finishReauthentication(false);
    void logout();
  });
  byId("reauth-dialog")?.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    byId("reauth-password")?.focus();
  });
  for (const eventName of ["pointerdown", "keydown", "input"]) {
    document.addEventListener(eventName, noteSessionActivity, true);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") updateSessionWarning();
  });
  window.setInterval(updateSessionWarning, 15_000);
  document.addEventListener("click", handleClick);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !byId("profile-menu-popover").hidden) {
      closeProfileMenu();
      byId("profile-menu-button").focus();
    }
  });
  // Up, Down, Home and End move between the profile menu's items, as for
  // any role="menu".
  byId("profile-menu-popover").addEventListener("keydown", (event) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const items = [...byId("profile-menu-popover").querySelectorAll('[role="menuitem"]')]
      .filter((item) => !item.hidden && item.getClientRects().length);
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    let next = 0;
    if (event.key === "End") next = items.length - 1;
    else if (event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    items[next].focus();
  });
  const navigateFromHistory = () => {
    const view = window.location.hash.slice(1);
    if (state.user && VIEW_TITLES[view] && state.currentView !== view) {
      navigate(view, "none");
    }
  };
  window.addEventListener("popstate", navigateFromHistory);
  window.addEventListener("hashchange", navigateFromHistory);
}

// Prefetch both startup requests during app.js execution. The authenticated
// shell remains gated below until DOMContentLoaded, after every deferred WebUI
// extension has executed, so cached pages can hydrate immediately without an
// old-interface flash.
const startupRequests = {
  session: request("/session"),
  bootstrap: request("/bootstrap"),
};
void startupRequests.session.catch(() => {});
void startupRequests.bootstrap.catch(() => {});

bindEvents();

let applicationStarted = false;
function startApplication() {
  if (applicationStarted) return;
  applicationStarted = true;
  void initialize(startupRequests);
}

// app.js is the first deferred script, while the production WebUI injects the
// Routing Flow, Filtering, ownership, header, and acceptance layers after it.
// DOMContentLoaded still gates the first authenticated paint; only the network
// requests are prefetched while those layers execute.
document.addEventListener("DOMContentLoaded", startApplication, { once: true });
window.addEventListener("load", startApplication, { once: true });
if (document.readyState === "complete") startApplication();
