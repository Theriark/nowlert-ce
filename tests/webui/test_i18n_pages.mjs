// Renders every main page in headless Chrome against stub API data
// (tests/webui/fixtures/i18n-stub.json: neutral, sanitized responses) and
// fails when a page:
// - shows English interface text: a source string that the catalogue
//   translates, or runtime-built text made of English interface words
//   (checked with neutral names for the user's data);
// - translates the user's own data: every name, title, channel and similar
//   value in the stub is renamed to a catalogue key ("Monitoring",
//   "Offline", "Test", "Backups", "Settings", "Delete", "User", "Critical",
//   then the other short catalogue keys in turn), and no page may show the
//   translation of one of those names where the same page with neutral names
//   does not;
// - contains an invisible marker character (U+200B to U+200F, U+2060 to
//   U+2064, U+FEFF) in its text, its attributes or a field value;
// - lets a badge run into the next column;
// - throws a script error.
//
// Portuguese is checked by default; I18N_PAGES_LANGUAGES=de-DE,el-GR,ru-RU,ja-JP
// checks other languages too. Chrome is found through CHROME_BIN or the usual
// install paths; without it the test is skipped locally and fails in CI.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {extname, join} from "node:path";
import {fileURLToPath} from "node:url";

import {auditActions} from "../../tools/i18n_extract.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WEBUI = join(ROOT, "src", "webui");
const STUB = JSON.parse(readFileSync(join(ROOT, "tests", "webui", "fixtures", "i18n-stub.json"), "utf8"));
const SOURCE = JSON.parse(readFileSync(join(WEBUI, "i18n", "source.json"), "utf8"));
const LANGUAGES = (process.env.I18N_PAGES_LANGUAGES || "pt-PT").split(",").map((item) => item.trim()).filter(Boolean);
const VIEWS = [
  "dashboard", "routing-flow", "destinations", "filtering", "email-alerts", "email-alerts?groups",
  "email-alerts?mailboxes", "email-alerts?activity", "deliveries", "audit", "backups", "users", "settings", "account",
];
// The fields of the API that hold the user's own data, and the objects whose
// values are settings or secrets the test leaves alone.
const USER_DATA_KEYS = new Set([
  "name", "username", "actor_username", "owner_username", "display_name", "title", "event_name",
  "device_name", "subject", "sender", "filter_name", "destination_name", "route_name", "group_name",
  "mailbox_name", "channel_name", "topic_name", "description", "channel", "event_description",
]);
const USER_DATA_SKIP_KEYS = new Set(["settings", "credentials", "payload"]);
// Responses whose names are interface text the server sends (health check
// names, integration and provider names, the version, the bootstrap state).
const USER_DATA_SKIP_PATHS = [/^\/api\/v2\/health-checks/, /^\/api\/v2\/integrations/, /^\/api\/v2\/integration-settings/, /^\/api\/v2\/email-mailbox-providers/, /^\/api\/v2\/version/, /^\/api\/v2\/bootstrap/, /^\/api\/v2\/preferences/];
// The names the user's data gets: the words of earlier findings first, then
// every other catalogue key of up to 32 characters without a placeholder.
const PRIORITY_NAMES = ["Monitoring", "Offline", "Test", "Backups", "Settings", "Delete", "User", "Critical"];
const KEY_NAMES = [...new Set([...PRIORITY_NAMES, ...SOURCE.filter((key) => key.length <= 32 && !/\{\d+\}/.test(key) && /^\p{L}/u.test(key))])];
const INVISIBLE = /[\u200B-\u200F\u2060-\u2064\uFEFF]/;
const MISSING = new Set();

function chromePath() {
  const candidates = [
    process.env.CHROME_BIN,
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  return candidates.find((path) => path && existsSync(path));
}

// The WebUI service adds the extension layers to index.html when it serves the
// page and puts the catalogue of the installation's language before the
// scripts (src/webui/service.py); the stub server does the same.
const EXTENSION = [...readFileSync(join(WEBUI, "service.py"), "utf8").matchAll(/^\s*f'(\s*<(?:link|script)[^']*?)(?:\\n)?'/gm)]
  .map((match) => match[1].replace(/\{[^}]*\}/g, "")).join("\n");
// omit lists scripts to leave out ("destination_routes.js").
function indexPage(language, omit = []) {
  const code = language.split("-")[0];
  const extension = EXTENSION.split("\n").filter((line) => !omit.some((name) => line.includes(`/ui/${name}`))).join("\n");
  // English needs no catalogue.
  const catalogue = existsSync(join(WEBUI, "i18n", `${code}.json`))
    ? `  <script src="/ui/i18n/${code}.js" defer></script>\n` : "";
  return readFileSync(join(WEBUI, "index.html"), "utf8")
    .replace('<html lang="en">', `<html lang="${language}">`)
    .replace('  <script src="/ui/app.js', `${catalogue}  <script src="/ui/app.js`)
    .replace("</head>", `${extension}\n</head>`);
}
function catalogueScript(code) {
  const data = readFileSync(join(WEBUI, "i18n", `${code}.json`), "utf8").trim();
  return `window.nowlertCatalogueLanguage = ${JSON.stringify(code)};\nwindow.nowlertCatalogue = ${data};\n`;
}

const TYPES = {".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".html": "text/html", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg"};
function staticFile(pathname) {
  if (pathname.startsWith("/ui/source-icons/") || pathname.startsWith("/ui/icons/")) return join(ROOT, "assets", "icons", pathname.split("/").pop());
  if (pathname.startsWith("/ui/brand/") || pathname === "/ui/icon.png") return join(ROOT, "assets", "icons", "nowlert.png");
  if (pathname.startsWith("/ui/")) return join(WEBUI, ...pathname.slice(4).split("/").filter((part) => part && part !== ".."));
  return null;
}

// Gives every user-data value either an interface string ("keys") or a
// neutral token ("neutral"), the same replacement for the same value.
function renameUserData(value, mode, names, key = "") {
  if (typeof value === "string") {
    if (!USER_DATA_KEYS.has(key) || !value || value === "nowlert-admin") return value;
    if (!names.has(value)) {
      // Neutral names keep the same order as the interface-string names, so
      // sorted lists show the same rows in both runs.
      const name = KEY_NAMES[names.size % KEY_NAMES.length];
      names.set(value, mode === "keys" ? name : `${name} Zq`);
    }
    return names.get(value);
  }
  if (Array.isArray(value)) return value.map((item) => renameUserData(item, mode, names, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => {
      // Email rule condition values are the user's text too ("Subject
      // contains “Critical”").
      if ((childKey === "conditions" || childKey === "matched_conditions") && Array.isArray(child)) {
        return [childKey, child.map((condition) => (condition && typeof condition.value === "string"
          ? {...condition, value: renameUserData(condition.value, mode, names, "name")}
          : condition))];
      }
      return [childKey, USER_DATA_SKIP_KEYS.has(childKey) ? child : renameUserData(child, mode, names, childKey)];
    }));
  }
  return value;
}

function stubResponse(method, url, setup) {
  if (method !== "GET") return {status: 200, body: {}};
  const record = STUB[`${url.pathname}${url.search}`] || STUB[url.pathname]
    || Object.entries(STUB).find(([key]) => key.split("?")[0] === url.pathname)?.[1];
  if (!record) {
    MISSING.add(url.pathname);
    return {status: 404, body: {error: "not found"}};
  }
  let body = structuredClone(record.body);
  if (!USER_DATA_SKIP_PATHS.some((pattern) => pattern.test(url.pathname))) body = renameUserData(body, setup.mode, setup.names);
  if (setup.transform) body = setup.transform(url.pathname, body) ?? body;
  if (url.pathname === "/api/v2/preferences") body.preferences.language = setup.language;
  if (url.pathname === "/api/v2/session") {
    // The recorded session would already have expired.
    const now = Math.floor(Date.now() / 1000);
    Object.assign(body, {expires_at: now + 86400, idle_expires_at: now + 3600});
  }
  return {status: record.status, body};
}

function startServer(setup) {
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    // A test may answer some requests itself (setup.handle returns true).
    if (setup.handle && setup.handle(request, url, response)) return;
    // The destination toggle test keeps destination records and applies
    // PATCH requests to them.
    const record = setup.destinations && url.pathname.match(/^\/api\/v2\/destinations\/([0-9a-f]+)$/);
    if (record && request.method === "PATCH") {
      let raw = "";
      request.on("data", (chunk) => { raw += chunk; });
      request.on("end", () => {
        const item = setup.destinations.find((candidate) => candidate.id === record[1]);
        Object.assign(item, JSON.parse(raw || "{}"));
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify({destination: item}));
      });
      return;
    }
    if (setup.exportDocument && url.pathname === "/api/v2/portability/export") {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({document: setup.exportDocument}));
      return;
    }
    if (setup.destinations && url.pathname === "/api/v2/destinations" && request.method === "GET") {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({...STUB["/api/v2/destinations"].body, destinations: setup.destinations}));
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      const {status, body} = stubResponse(request.method, url, setup);
      response.writeHead(status, {"Content-Type": "application/json"});
      response.end(JSON.stringify(body));
      return;
    }
    if (["/", "/ui", "/ui/"].includes(url.pathname)) {
      response.writeHead(200, {"Content-Type": "text/html"});
      response.end(indexPage(setup.language, setup.omitScripts));
      return;
    }
    const catalogue = url.pathname.match(/^\/ui\/i18n\/([a-z]{2})\.js$/);
    if (catalogue) {
      response.writeHead(200, {"Content-Type": "text/javascript"});
      response.end(catalogueScript(catalogue[1]));
      return;
    }
    const file = staticFile(url.pathname);
    if (!file || !existsSync(file)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {"Content-Type": TYPES[extname(file)] || "application/octet-stream"});
    response.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "localhost", () => resolve(server)));
}

async function startChrome(binary) {
  const profile = mkdtempSync(join(tmpdir(), "nowlert-i18n-"));
  const child = spawn(binary, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
    "--no-default-browser-check", "--disable-gpu", "--window-size=1440,900", "--lang=en-GB",
    ...(process.platform === "linux" ? ["--no-sandbox"] : []), "about:blank",
  ], {stdio: ["ignore", "ignore", "pipe"]});
  const endpoint = await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Chrome did not start")), 30000);
    child.stderr.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.on("exit", () => reject(new Error(`Chrome exited: ${output.slice(-500)}`)));
  });
  return {child, profile, endpoint};
}

function cdp(url) {
  const socket = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  const listeners = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const {resolve, reject} = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    } else if (message.method) {
      for (const listener of listeners) listener(message);
    }
  });
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, {once: true});
    socket.addEventListener("error", reject, {once: true});
  });
  return {
    ready,
    send(method, params = {}, sessionId) {
      id += 1;
      const message = {id, method, params};
      if (sessionId) message.sessionId = sessionId;
      socket.send(JSON.stringify(message));
      return new Promise((resolve, reject) => pending.set(id, {resolve, reject}));
    },
    on(listener) { listeners.push(listener); },
    close() { socket.close(); },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The page's visible text (every text node and the aria-label, title and
// placeholder attributes), where each text is, invisible marker characters
// anywhere in the page, its fields or attributes, and badges that overlap the
// next cell.
function collectPage() {
  const hidden = "script, style, code, pre, textarea, #preference-language, [hidden]";
  const invisible = /[\u200B-\u200F\u2060-\u2064\uFEFF]/;
  const root = document.querySelector("#app-shell") || document.body;
  const all = [];
  const places = [];
  const markers = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (invisible.test(node.data)) markers.push(`text "${node.data.trim().slice(0, 60)}"`);
    const element = node.parentElement;
    if (!root.contains(node) || !element || element.closest(hidden) || !element.getClientRects().length) continue;
    const text = node.data.replace(/\s+/g, " ").trim();
    if (!/\p{L}{2}/u.test(text)) continue;
    all.push(text);
    places.push(`${text} @ ${element.tagName.toLowerCase()}.${String(element.className).split(" ")[0]} in ${element.closest("[id]")?.id || "page"}`);
  }
  for (const element of document.querySelectorAll("*")) {
    for (const attribute of element.attributes) {
      if (invisible.test(attribute.value)) markers.push(`${attribute.name} of ${element.tagName.toLowerCase()} "${attribute.value.slice(0, 60)}"`);
    }
    if ("value" in element && typeof element.value === "string" && invisible.test(element.value)) markers.push(`value of ${element.tagName.toLowerCase()}#${element.id} "${element.value.slice(0, 60)}"`);
  }
  for (const element of root.querySelectorAll("[aria-label], [title], [placeholder]")) {
    if (element.closest(hidden) || !element.getClientRects().length) continue;
    for (const name of ["aria-label", "title", "placeholder"]) {
      const text = (element.getAttribute(name) || "").replace(/\s+/g, " ").trim();
      if (/\p{L}{2}/u.test(text)) {
        all.push(text);
        places.push(`${text} @ [${name}] in ${element.closest("[id]")?.id || "page"}`);
      }
    }
  }
  const overlaps = [];
  for (const badge of root.querySelectorAll(".badge, .ops-outcome, .filtering-status-control")) {
    if (!badge.getClientRects().length) continue;
    const box = badge.getBoundingClientRect();
    const cell = badge.closest("td, th") || badge.parentElement;
    const next = cell?.nextElementSibling;
    if (badge.scrollWidth > badge.clientWidth + 1) overlaps.push(`cut: ${badge.textContent.trim()}`);
    if (next && next.getClientRects().length) {
      const other = next.getBoundingClientRect();
      if (box.right > other.left + 1 && box.left < other.left && box.bottom > other.top && box.top < other.bottom) {
        overlaps.push(`overlaps the next column: ${badge.textContent.trim()}`);
      }
    }
  }
  return {all, places, markers, overlaps};
}

async function renderPages(binary, language, mode) {
  const setup = {language, mode, names: new Map()};
  const server = await startServer(setup);
  const base = `http://localhost:${server.address().port}`;
  const chrome = await startChrome(binary);
  const browser = cdp(chrome.endpoint);
  const pages = {};
  const errors = [];
  try {
    await browser.ready;
    const {targetId} = await browser.send("Target.createTarget", {url: "about:blank"});
    const {sessionId} = await browser.send("Target.attachToTarget", {targetId, flatten: true});
    browser.on((message) => {
      if (message.sessionId !== sessionId) return;
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
    });
    await browser.send("Runtime.enable", {}, sessionId);
    const evaluate = async (expression) => (await browser.send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}, sessionId)).result.value;
    for (const entry of VIEWS) {
      const [view, tab] = entry.split("?");
      // A new query string makes every page a full load, like opening the link.
      const query = `?load=${VIEWS.indexOf(entry)}${tab ? `&emailTab=${tab}` : ""}`;
      await browser.send("Page.navigate", {url: `${base}/${query}#${view}`}, sessionId);
      for (let tries = 0; tries < 60; tries += 1) {
        await sleep(250);
        const ready = await evaluate(`Boolean(document.querySelector('#app-shell:not([hidden])') && document.documentElement.lang === ${JSON.stringify(language)} && typeof state === 'object' && state.workspaceLoadedAt && typeof t === 'function' && t('Settings') !== 'Settings')`).catch(() => false);
        if (ready) break;
      }
      // Wait until the page stops changing (late panels, translation).
      let last = "";
      for (let tries = 0; tries < 16; tries += 1) {
        await sleep(500);
        const now = await evaluate("document.body.innerText.length + ':' + document.querySelectorAll('*').length").catch(() => "");
        if (now === last && tries >= 4) break;
        last = now;
      }
      pages[entry] = await evaluate(`(${collectPage})()`);
      if (process.env.I18N_PAGES_SHOTS && mode === "keys") {
        // Optional screenshots for a visual check: I18N_PAGES_SHOTS=<folder>.
        const shot = await browser.send("Page.captureScreenshot", {format: "png"}, sessionId);
        writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-${entry.replace("?", "-")}.png`), Buffer.from(shot.data, "base64"));
      }
    }
  } finally {
    browser.close();
    chrome.child.kill();
    server.close();
    await sleep(500);
    try { rmSync(chrome.profile, {recursive: true, force: true}); } catch {}
  }
  return {pages, errors, names: [...new Set(setup.names.values())].filter((name) => !name.endsWith(" Zq"))};
}

// A destination's status and sharing chips and toggles follow the record in
// other languages too: each click changes the API state once and the chip
// shows the new state in the page's language.
async function toggleDestination(binary, language) {
  const destinations = structuredClone(STUB["/api/v2/destinations"].body.destinations);
  Object.assign(destinations[0], {owned: true, can_edit_destination: true, enabled: true, shared: true});
  const setup = {language, mode: "neutral", names: new Map(), destinations};
  const server = await startServer(setup);
  const base = `http://localhost:${server.address().port}`;
  const chrome = await startChrome(binary);
  const browser = cdp(chrome.endpoint);
  const steps = [];
  try {
    await browser.ready;
    const {targetId} = await browser.send("Target.createTarget", {url: "about:blank"});
    const {sessionId} = await browser.send("Target.attachToTarget", {targetId, flatten: true});
    await browser.send("Runtime.enable", {}, sessionId);
    const evaluate = async (expression) => (await browser.send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}, sessionId)).result.value;
    await browser.send("Page.navigate", {url: base + "/?toggle=1#destinations"}, sessionId);
    const id = destinations[0].id;
    const card = "document.querySelector('#destination-list [data-action=\"toggle-destination\"][data-id=\"" + id + "\"]')?.closest('.resource-card')";
    const chips = "(() => { const card = " + card + "; return card ? [card.querySelector('.destination-status-control')?.textContent.trim(), card.querySelector('.destination-sharing-control')?.textContent.trim()] : null; })()";
    for (let tries = 0; tries < 60; tries += 1) {
      await sleep(250);
      const ready = await evaluate("Boolean(" + card + " && " + card + ".querySelector('.destination-status-control .destination-status-label'))").catch(() => false);
      if (ready) break;
    }
    await sleep(1000);
    const current = () => destinations[0];
    steps.push({action: "load", enabled: current().enabled, shared: current().shared, chips: await evaluate(chips)});
    for (const [action, field] of [["toggle-destination", "enabled"], ["toggle-destination", "enabled"], ["toggle-destination-shared", "shared"], ["toggle-destination-shared", "shared"]]) {
      const before = current()[field];
      await evaluate(card + ".querySelector('[data-action=\"" + action + "\"]').click()");
      for (let tries = 0; tries < 40 && current()[field] === before; tries += 1) await sleep(100);
      await sleep(1500);
      steps.push({action, enabled: current().enabled, shared: current().shared, chips: await evaluate(chips)});
    }
  } finally {
    browser.close();
    chrome.child.kill();
    server.close();
    await sleep(500);
    try { rmSync(chrome.profile, {recursive: true, force: true}); } catch {}
  }
  return steps;
}

// Backups → Data tools → "Download JSON" saves a file with the export.
async function exportDownload(binary, language) {
  const exportDocument = {schema: "nowlert.portable", version: 1, destinations: [{name: "Backups"}]};
  const setup = {language, mode: "neutral", names: new Map(), exportDocument};
  const server = await startServer(setup);
  const base = "http://localhost:" + server.address().port;
  const chrome = await startChrome(binary);
  const browser = cdp(chrome.endpoint);
  const errors = [];
  try {
    await browser.ready;
    const {targetId} = await browser.send("Target.createTarget", {url: "about:blank"});
    const {sessionId} = await browser.send("Target.attachToTarget", {targetId, flatten: true});
    browser.on((message) => {
      if (message.sessionId === sessionId && message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
    });
    await browser.send("Runtime.enable", {}, sessionId);
    const evaluate = async (expression) => (await browser.send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}, sessionId)).result.value;
    await browser.send("Page.navigate", {url: base + "/?export=1#backups"}, sessionId);
    const button = "document.querySelector('#backup-data-tools-panel [data-action=\"export-platform\"]')";
    for (let tries = 0; tries < 60; tries += 1) {
      await sleep(250);
      if (await evaluate("Boolean(" + button + " && typeof state === 'object' && state.workspaceLoadedAt)").catch(() => false)) break;
    }
    // Record the file the page hands to the browser instead of saving it.
    await evaluate(String.raw`(() => {
      window.__downloads = [];
      const blobs = new Map();
      const create = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => { const url = create(blob); blobs.set(url, blob); return url; };
      HTMLAnchorElement.prototype.click = function () {
        const blob = blobs.get(this.href);
        window.__downloads.push({name: this.download, pending: blob ? blob.text() : Promise.resolve("")});
      };
      return true;
    })()`);
    await evaluate(button + ".click()");
    await sleep(2000);
    const result = await evaluate("Promise.all((window.__downloads || []).map(async (item) => ({name: item.name, text: await item.pending})))");
    const toasts = await evaluate("[...document.querySelectorAll('#toast-region *')].map((node) => node.textContent.trim()).filter(Boolean)");
    return {result, toasts, errors, exportDocument};
  } finally {
    browser.close();
    chrome.child.kill();
    server.close();
    await sleep(500);
    try { rmSync(chrome.profile, {recursive: true, force: true}); } catch {}
  }
}

// Routing Flow with a route from a custom source ID ("warning", typed by the
// user) and a filter saved before per-rule policies, and a health check for a
// destination whose name holds "; ". The source ID and the name must be shown
// as they are; the legacy filter must draw its card without a script error.
const CUSTOM_SOURCE = "warning";
const SEMICOLON_NAME = "Ops; Critical";
function routingAndHealthData(pathname, body) {
  if (pathname.startsWith("/api/v2/routing-flow/")) {
    const route = body.routes[0];
    Object.assign(route, {source: CUSTOM_SOURCE, integration_name: "Warning"});
    const link = body.links.find((item) => item.route_id === route.id);
    const filter = body.filters[0];
    const policy = {
      source: CUSTOM_SOURCE, name: filter.filter_name, configured: true, enabled: true, filter_enabled: true, restricted: false,
      rules: {}, policy_rules: [],
      legacy_clauses: [{message: ["error: disk", "Severity: high"]}],
      // Like the server's Routing Flow payload: the field vocabulary, no labels.
      fields: [{key: "severity", label: "Severity", kind: "enum", values: []}, {key: "message", label: "Message", kind: "text", values: []}],
    };
    Object.assign(filter, {
      destination_id: link.destination_id, sources: [CUSTOM_SOURCE], active_sources: [CUSTOM_SOURCE],
      route_ids: [route.id], configured_count: 1, active_count: 1, policies: [policy],
    });
    Object.assign(link, {policies: [policy], filter_ids: [filter.id], direct: false});
    return body;
  }
  if (pathname === "/api/v2/health-checks") {
    const credentials = body.checks.find((check) => check.key === "destination_credentials");
    Object.assign(credentials, {
      status: "error",
      detail: `missing: ${SEMICOLON_NAME}`,
      detail_parts: [{message: "missing: {0}", values: [SEMICOLON_NAME]}],
    });
    const database = body.checks.find((check) => check.key === "database");
    database.detail_parts = [{message: "Integrity check passed", values: []}];
    return body;
  }
  return body;
}

async function routingAndHealth(binary, language) {
  const setup = {language, mode: "neutral", names: new Map(), transform: routingAndHealthData};
  const server = await startServer(setup);
  const base = "http://localhost:" + server.address().port;
  const chrome = await startChrome(binary);
  const browser = cdp(chrome.endpoint);
  const errors = [];
  const result = {};
  try {
    await browser.ready;
    const {targetId} = await browser.send("Target.createTarget", {url: "about:blank"});
    const {sessionId} = await browser.send("Target.attachToTarget", {targetId, flatten: true});
    browser.on((message) => {
      if (message.sessionId === sessionId && message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
    });
    await browser.send("Runtime.enable", {}, sessionId);
    const evaluate = async (expression) => (await browser.send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}, sessionId)).result.value;
    const waitFor = async (expression) => {
      for (let tries = 0; tries < 80; tries += 1) {
        await sleep(250);
        if (await evaluate(`Boolean(${expression})`).catch(() => false)) break;
      }
      await sleep(1000);
    };
    // Optional screenshots at three widths: I18N_PAGES_SHOTS=<folder>.
    const shots = async (name, prepare = "") => {
      if (!process.env.I18N_PAGES_SHOTS) return;
      for (const width of [1440, 768, 390]) {
        await browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, sessionId);
        await sleep(1200);
        if (prepare) await evaluate(prepare).catch(() => {});
        await sleep(300);
        const shot = await browser.send("Page.captureScreenshot", {format: "png"}, sessionId);
        writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-${name}-${width}.png`), Buffer.from(shot.data, "base64"));
      }
      await browser.send("Emulation.clearDeviceMetricsOverride", {}, sessionId);
    };

    await browser.send("Page.navigate", {url: base + "/?routing=1#routing-flow"}, sessionId);
    await waitFor("document.querySelector('.rf-node.rf-route strong') && document.querySelector('.rf-filter-card-tags')");
    result.routeNodes = await evaluate("[...document.querySelectorAll('.rf-node.rf-route')].map((node) => [node.querySelector('strong')?.textContent.trim(), node.getAttribute('aria-label')])");
    result.filterTags = await evaluate("[...document.querySelectorAll('.rf-filter-card')].map((card) => card.textContent.replace(/\\s+/g, ' ').trim())");
    await shots("routing-flow");
    await evaluate("document.querySelector('.rf-node.rf-route').click()");
    await sleep(500);
    result.routeDialog = await evaluate("(() => { const dialog = document.querySelector('dialog.rf-dialog[open]'); return dialog ? {title: dialog.querySelector('#rf-details-title').textContent.trim(), rows: [...dialog.querySelectorAll('.rf-detail-row')].map((row) => [...row.children].map((cell) => cell.textContent.trim()))} : null; })()");
    await shots("routing-flow-route-dialog");
    await evaluate("document.querySelector('dialog.rf-dialog[open]')?.close()");
    await evaluate("document.querySelector('.rf-filter-card').click()");
    await sleep(500);
    result.filterDialog = await evaluate("document.querySelector('dialog.rf-dialog[open]')?.textContent.replace(/\\s+/g, ' ').trim() || null");
    await shots("routing-flow-filter-dialog");
    await evaluate("document.querySelector('dialog.rf-dialog[open]')?.close()");

    await browser.send("Page.navigate", {url: base + "/?health=1#audit"}, sessionId);
    await waitFor("document.querySelector('.audit-health-card.is-error small .ui-detail-part')");
    result.healthCard = await evaluate("[...document.querySelectorAll('.audit-health-card.is-error small .ui-detail-part')].map((part) => part.textContent)");
    result.healthText = await evaluate("document.querySelector('#audit-log-health-strip')?.textContent || ''");
    await shots("audit-health", "document.querySelector('.audit-health-card.is-error')?.scrollIntoView({block: 'center'})");

    await browser.send("Page.navigate", {url: base + "/?health=2#dashboard"}, sessionId);
    await waitFor("document.querySelector('#dashboard-system-health .ui-detail-part')");
    result.dashboardHealth = await evaluate("document.querySelector('#dashboard-system-health')?.textContent || ''");
    await shots("dashboard-health", "document.querySelector('#dashboard-system-health')?.scrollIntoView({block: 'center'})");
  } finally {
    browser.close();
    chrome.child.kill();
    server.close();
    await sleep(500);
    try { rmSync(chrome.profile, {recursive: true, force: true}); } catch {}
  }
  return {...result, errors};
}

for (const language of ["en-GB", "de-DE"]) {
test(`custom source IDs, filter field names and health detail names in ${language}`, {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const code = language.split("-")[0];
  const translations = code === "en" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", `${code}.json`), "utf8"));
  const catalogue = new Proxy(translations, {get: (target, key) => target[key] ?? key});
  const result = await routingAndHealth(binary, language);
  assert.deepEqual(result.errors, [], "no script errors");
  // Routing Flow: the route node and its dialog show the source ID itself.
  assert.equal(result.routeNodes[0][0], CUSTOM_SOURCE);
  assert.ok(result.routeNodes[0][1].startsWith(`${CUSTOM_SOURCE}: `), result.routeNodes[0][1]);
  assert.ok(!result.routeNodes.some(([name]) => name === catalogue.Warning), JSON.stringify(result.routeNodes));
  assert.equal(result.routeDialog.title, CUSTOM_SOURCE);
  assert.deepEqual(result.routeDialog.rows.find(([label]) => label === catalogue.Integration), [catalogue.Integration, CUSTOM_SOURCE]);
  // The legacy filter draws its card and dialog, grouped by field.
  assert.ok(result.filterTags.some((text) => text.includes("error: disk") && text.includes("high")), JSON.stringify(result.filterTags));
  assert.ok(result.filterDialog && result.filterDialog.includes("error: disk"), String(result.filterDialog));
  // The filter card names its fields with the field vocabulary, translated.
  assert.ok(result.filterTags.some((text) => text.includes(`${catalogue.Message} (1) · ${catalogue.Severity} (1)`)), JSON.stringify(result.filterTags));
  // Health: the destination name is one value, unchanged, in the translated message.
  const noTranslation = catalogue["This detail has no translation; it is written to the browser console."];
  assert.deepEqual(result.healthCard, [catalogue["missing: {0}"].replace("{0}", SEMICOLON_NAME)]);
  assert.ok(!result.healthText.includes(noTranslation), result.healthText);
  assert.ok(!result.dashboardHealth.includes(noTranslation), result.dashboardHealth);
});
}

// The Dashboard layout in long languages, the route editor's
// source list, the destination name check, Send test while it waits, and an
// export response without a document.
const LAYOUT_WIDTHS = [1440, 768, 390];
function dashboardLayout() {
  const problems = [];
  const title = document.querySelector("#view-dashboard .ops-workspace-summary-copy strong");
  const summary = title?.closest(".ops-workspace-summary");
  const tile = summary?.parentElement?.querySelector(".ops-config-item");
  if (title && tile && title.getClientRects().length) {
    const box = title.getBoundingClientRect();
    const next = tile.getBoundingClientRect();
    const sameRow = box.top < next.bottom && box.bottom > next.top;
    if (sameRow && box.right > next.left + 1) problems.push(`summary title runs into the first tile by ${Math.round(box.right - next.left)}px`);
    const band = summary.getBoundingClientRect();
    if (!sameRow && band.bottom > next.top + 1) problems.push(`the first tile starts ${Math.round(band.bottom - next.top)}px inside the summary heading`);
    if (title.scrollWidth > title.clientWidth + 1) problems.push("summary title is cut off");
  }
  // Each workspace summary pill stays inside its own tile.
  for (const pill of document.querySelectorAll("#view-dashboard .ops-config-item > .ops-config-status")) {
    if (!pill.getClientRects().length) continue;
    const box = pill.getBoundingClientRect();
    const tileBox = pill.closest(".ops-config-item").getBoundingClientRect();
    const outside = Math.max(box.right - tileBox.right, tileBox.left - box.left);
    if (outside > 1) problems.push(`summary pill "${pill.textContent.trim()}" is ${Math.round(outside)}px outside its tile`);
    if (pill.scrollWidth > pill.clientWidth + 1) problems.push(`summary pill "${pill.textContent.trim()}" is cut off`);
  }
  for (const small of document.querySelectorAll("#dashboard-system-health .ops-health-copy small")) {
    if (!small.getClientRects().length) continue;
    if (small.scrollWidth > small.clientWidth + 1) problems.push(`health detail cut off: ${small.textContent.trim()}`);
  }
  return problems;
}

async function webuiLows(binary, language, {omitScripts = [], handle = null, transform = null} = {}) {
  const setup = {language, mode: "neutral", names: new Map(), omitScripts, handle, transform};
  const server = await startServer(setup);
  const base = "http://localhost:" + server.address().port;
  const chrome = await startChrome(binary);
  const browser = cdp(chrome.endpoint);
  const errors = [];
  const close = async () => {
    browser.close();
    chrome.child.kill();
    server.close();
    await sleep(500);
    try { rmSync(chrome.profile, {recursive: true, force: true}); } catch {}
  };
  try {
    await browser.ready;
    const {targetId} = await browser.send("Target.createTarget", {url: "about:blank"});
    const {sessionId} = await browser.send("Target.attachToTarget", {targetId, flatten: true});
    browser.on((message) => {
      if (message.sessionId === sessionId && message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
    });
    await browser.send("Runtime.enable", {}, sessionId);
    const evaluate = async (expression) => (await browser.send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}, sessionId)).result.value;
    const open = async (view, ready) => {
      await browser.send("Page.navigate", {url: `${base}/?lows=${Date.now()}#${view}`}, sessionId);
      for (let tries = 0; tries < 80; tries += 1) {
        await sleep(250);
        if (await evaluate(`Boolean(typeof state === 'object' && state.workspaceLoadedAt && (${ready}))`).catch(() => false)) break;
      }
      await sleep(1200);
    };
    return {evaluate, open, errors, browser, sessionId, close};
  } catch (error) {
    await close();
    throw error;
  }
}

// Every test here that renders pages starts with needChrome(t). Without
// Chrome the test is reported as skipped (not as passed) locally, and fails
// in CI, where Chrome is always installed.
function needChrome(t) {
  const binary = chromePath();
  if (!binary) {
    if (process.env.CI) assert.fail("Chrome is needed for the WebUI page tests (set CHROME_BIN)");
    t.skip("no Chrome found");
  }
  return binary;
}

// Delivery history: with the longest severity, outcome and source values of
// every language ("ACKNOWLEDGEMENT", "НЕ КЛАССИФИЦИРОВАНО", "ΠΡΟΓΡΑΜΜΑΤΙΣΤΗΚΕ
// ΕΠΑΝΑΛΗΨΗ", "ZEITÜBERSCHREITUNG", "Home Assistant", "Sample destination"),
// at every width the list never scrolls sideways, no word of a pill or a
// source name breaks, no pill is cut off or runs into the next value, every
// chevron is in view, and from 821px severity, outcome and time are shown in
// every row. From 1400px the inspector is beside the list.
const LONG_SEVERITIES = ["acknowledgement", "informational", "not_classified", "timed_out", "waiting_confirmation", "unspecified", "alerthandler", "critical", "warning"];
const LONG_OUTCOMES = ["retry_scheduled", "failed", "filtered", "delivered"];
const LONG_SOURCES = ["home_assistant", "github_actions", "xo", "unifi_network", "supermicro", "prometheus", "dell_idrac"];
const DELIVERY_LAYOUT_WIDTHS = [821, 900, 1024, 1181, 1400, 1440, 1536, 1800, 1920, 768, 390];
const DELIVERY_SHOT_WIDTHS = [1440, 1024, 821, 768, 390];
function longLabelDeliveries(pathname, body) {
  if (!pathname.startsWith("/api/v2/deliveries") || !Array.isArray(body.deliveries)) return body;
  const template = body.deliveries[0];
  // At least one row per severity, so every long value is on the page.
  while (template && body.deliveries.length < LONG_SEVERITIES.length + 3) body.deliveries.push({...template, id: `${template.id}-long-${body.deliveries.length}`});
  body.deliveries.forEach((item, index) => {
    item.severity = LONG_SEVERITIES[index % LONG_SEVERITIES.length];
    item.outcome = LONG_OUTCOMES[index % LONG_OUTCOMES.length];
    // Every other row keeps its own source ("Sample destination 154").
    if (index % 2 === 1) item.source = LONG_SOURCES[Math.floor(index / 2) % LONG_SOURCES.length];
  });
  return body;
}
function deliveryRowLayout() {
  const problems = [];
  const visible = (node) => Boolean(node && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
  // Every word of a text cell stays on one line (only whole words wrap).
  const brokenWords = (cell) => {
    const broken = [];
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const word of node.data.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
        if (tops.size > 1) broken.push(word[0]);
      }
    }
    return broken;
  };
  // The page itself never scrolls sideways (the filter
  // bar was 884px wide at 821px).
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) problems.push(`the page scrolls sideways (scrollWidth ${root.scrollWidth} > clientWidth ${root.clientWidth})`);
  for (const node of document.querySelectorAll("#view-deliveries, #view-deliveries .delivery-history-filters, #view-deliveries .delivery-history-filters > *")) {
    const box = node.getBoundingClientRect();
    if (visible(node) && box.right > root.clientWidth + 0.5) problems.push(`${node.id || node.className.split(" ").pop()} ends ${Math.round(box.right - root.clientWidth)}px past the page`);
  }
  const list = document.querySelector("#view-deliveries .delivery-history-list-scroll");
  if (!visible(list)) return ["the Delivery history list is not shown"];
  if (list.scrollWidth > list.clientWidth) problems.push(`the list scrolls sideways (scrollWidth ${list.scrollWidth} > clientWidth ${list.clientWidth})`);
  const header = document.querySelector("#view-deliveries .delivery-history-columns");
  if (visible(header) && header.scrollWidth > header.clientWidth) problems.push(`the column header overflows (${header.scrollWidth} > ${header.clientWidth})`);
  const listBox = list.getBoundingClientRect();
  const visibleRight = listBox.left + list.clientLeft + list.clientWidth;
  for (const row of document.querySelectorAll("#view-deliveries .delivery-history-row")) {
    if (!visible(row)) continue;
    if (row.scrollWidth > row.clientWidth + 1) problems.push(`a row overflows (${row.scrollWidth} > ${row.clientWidth})`);
    const chevron = row.querySelector(".delivery-history-chevron");
    const mark = chevron?.getBoundingClientRect();
    if (!visible(chevron) || mark.width < 1) problems.push("a row has no chevron");
    else if (mark.right > visibleRight + 0.5 || mark.left < listBox.left) problems.push(`a chevron is out of view (${Math.round(mark.right - visibleRight)}px past the list)`);
    const title = row.querySelector(".delivery-history-title-cell");
    if (window.innerWidth >= 821 && visible(title) && title.getBoundingClientRect().width < 139.5) problems.push(`Title is only ${Math.round(title.getBoundingClientRect().width)}px wide`);
    const source = row.querySelector(".delivery-history-source strong");
    if (visible(source)) for (const word of brokenWords(source)) problems.push(`the source "${source.textContent.trim()}" breaks inside "${word}"`);
    const values = [...row.querySelectorAll(".badge, .delivery-history-time")];
    if (values.length !== 3) problems.push(`a row has ${values.length} of severity, outcome and time`);
    if (window.innerWidth >= 821 && values.some((value) => !visible(value))) problems.push("severity, outcome or time is hidden");
    values.filter(visible).forEach((cell, index) => {
      const label = cell.textContent.trim();
      const box = cell.getBoundingClientRect();
      if (cell.scrollWidth > cell.clientWidth + 1) problems.push(`"${label}" is cut off`);
      if (box.right > visibleRight + 0.5) problems.push(`"${label}" is out of view`);
      for (const word of brokenWords(cell)) problems.push(`"${label}" breaks inside "${word}"`);
      const next = values[index + 1];
      if (!visible(next)) return;
      const other = next.getBoundingClientRect();
      const sameLine = box.top < other.bottom && box.bottom > other.top;
      if (sameLine && box.right > other.left + 1) problems.push(`"${label}" runs ${Math.round(box.right - other.left)}px into "${next.textContent.trim()}"`);
    });
  }
  // From 1400px the inspector is beside the list, not under it.
  const detail = document.querySelector("#view-deliveries .delivery-history-detail");
  const panel = document.querySelector("#view-deliveries .delivery-history-list-panel");
  if (window.innerWidth >= 1400 && visible(detail) && detail.getBoundingClientRect().left < panel.getBoundingClientRect().right) problems.push("the inspector is not beside the list");
  return [...new Set(problems)];
}

for (const language of ["en-GB", "de-DE", "el-GR", "fi-FI", "ru-RU"]) {
  test(`Delivery history labels fit their columns and the list never scrolls sideways in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language, {transform: longLabelDeliveries});
    const problems = [];
    try {
      await page.open("deliveries", "document.querySelector('#view-deliveries .delivery-history-row')");
      for (const width of DELIVERY_LAYOUT_WIDTHS) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(1000);
        for (const problem of await page.evaluate(`(${deliveryRowLayout})()`)) problems.push(`${width}px: ${problem}`);
        if (process.env.I18N_PAGES_SHOTS && DELIVERY_SHOT_WIDTHS.includes(width)) {
          await page.evaluate(`(() => {
            const panel = document.querySelector("#view-deliveries .delivery-history-list-panel");
            panel?.scrollIntoView({block: "start"});
            let scroller = panel?.parentElement;
            while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
            (scroller || document.scrollingElement).scrollBy(0, -120);
          })()`);
          await sleep(300);
          const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
          writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-delivery-history-${width}.png`), Buffer.from(shot.data, "base64"));
        }
      }
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
    assert.deepEqual(page.errors, [], "no script errors");
  });
}

// No Delivery history select cuts its text.
// Every option of the filter, sort and Entries selects must fit the select's
// text box (its width less padding and, for a native control, the arrow) at
// every width, so "Alle Schweregrade", "Newest first" and "100" stay whole.
const SELECT_WIDTHS = [390, 520, 768, 821, 900, 960, 1024, 1100, 1181, 1440, 1600, 1920];
function deliverySelectProblems() {
  const problems = [];
  const canvas = document.createElement("canvas").getContext("2d");
  for (const select of document.querySelectorAll("#view-deliveries select")) {
    if (!select.getClientRects().length) continue;
    const style = getComputedStyle(select);
    canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const arrow = style.appearance === "none" ? 0 : 20;
    const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - arrow;
    for (const option of select.options) {
      const width = canvas.measureText(option.text).width;
      if (width > room + 1) problems.push(`#${select.id || select.className}: "${option.text}" needs ${Math.ceil(width)}px, has ${Math.floor(room)}px`);
    }
  }
  return problems;
}

for (const language of ["en-GB", "de-DE", "el-GR", "ru-RU"]) {
  test(`Delivery history selects show their whole text in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language, {transform: longLabelDeliveries});
    const problems = [];
    try {
      await page.open("deliveries", "document.querySelector('#view-deliveries .delivery-history-row') && document.getElementById('delivery-page-size')");
      for (const width of SELECT_WIDTHS) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(900);
        for (const problem of await page.evaluate(`(${deliverySelectProblems})()`)) problems.push(`${width}px: ${problem}`);
        const root = await page.evaluate("[document.documentElement.scrollWidth, document.documentElement.clientWidth]");
        if (root[0] > root[1]) problems.push(`${width}px: the page scrolls sideways (${root[0]} > ${root[1]})`);
        if (process.env.I18N_PAGES_SHOTS && DELIVERY_SHOT_WIDTHS.includes(width)) {
          // The filter bar and the list heading with its sort select.
          await page.evaluate(`(() => {
            const bar = document.querySelector("#view-deliveries .delivery-history-filters");
            bar?.scrollIntoView({block: "start"});
            let scroller = bar?.parentElement;
            while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
            (scroller || document.scrollingElement).scrollBy(0, -110);
          })()`);
          await sleep(300);
          const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
          writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-delivery-filters-${width}.png`), Buffer.from(shot.data, "base64"));
        }
      }
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
    assert.deepEqual(page.errors, [], "no script errors");
  });
}

// An administrator's Destinations
// list with other users' private view-only cards shows no "No destinations"
// placeholder, and those cards sit in the same card grid as owner cards,
// one grid track wide, instead of a single full-width column.
function adminPrivateDestinations(withOwnCards) {
  return (pathname, body) => {
    if (pathname !== "/api/v2/destinations" || !Array.isArray(body.private_resources)) return body;
    if (!withOwnCards) body.destinations = [];
    Object.assign(body.private_resources[0], {
      last_test_at: 1764770000, last_test_outcome: "failed", last_test_response_status: 0,
      last_test_error_code: "invalid_destination", last_test_safe_error: "The destination configuration is invalid.",
    });
    return body;
  };
}
function destinationGridProblems() {
  const problems = [];
  const list = document.getElementById("destination-list");
  const cards = [...list.querySelectorAll(":scope > .resource-card")].filter((card) => card.getClientRects().length);
  const privateCards = cards.filter((card) => card.classList.contains("acceptance-private-destination"));
  const ownCards = cards.filter((card) => card.dataset.destinationId);
  if (!privateCards.length) return ["no private view-only card is listed"];
  const placeholder = [...list.querySelectorAll(".empty-state")].filter((node) => node.getClientRects().length);
  if (placeholder.length) problems.push(`"${placeholder[0].textContent.trim().slice(0, 40)}" is shown above ${privateCards.length} listed cards`);
  const style = getComputedStyle(list);
  if (style.display !== "grid") problems.push(`the list is display: ${style.display}, not a card grid`);
  const tracks = style.gridTemplateColumns.split(" ").map(parseFloat).filter(Number.isFinite);
  const track = tracks[0] || 0;
  for (const card of privateCards) {
    const width = card.getBoundingClientRect().width;
    if (Math.abs(width - track) > 1.5) problems.push(`a private card is ${Math.round(width)}px wide, the grid track ${Math.round(track)}px (${tracks.length} tracks)`);
  }
  if (ownCards.length && Math.abs(ownCards[0].getBoundingClientRect().width - privateCards[0].getBoundingClientRect().width) > 1.5) {
    problems.push(`a private card is ${Math.round(privateCards[0].getBoundingClientRect().width)}px wide, an owner card ${Math.round(ownCards[0].getBoundingClientRect().width)}px`);
  }
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) problems.push(`the page scrolls sideways (${root.scrollWidth} > ${root.clientWidth})`);
  return [...new Set(problems)];
}

for (const language of ["en-GB", "de-DE"]) {
  for (const withOwnCards of [false, true]) {
    test(`an administrator's private view-only destination cards use the card grid in ${language} (${withOwnCards ? "with" : "without"} own destinations)`, {timeout: 180000}, async (t) => {
      const binary = needChrome(t);
      if (!binary) return;
      const page = await webuiLows(binary, language, {transform: adminPrivateDestinations(withOwnCards)});
      const problems = [];
      try {
        await page.open("destinations", "document.querySelector('#destination-list .acceptance-private-destination')");
        for (const width of [1440, 1024, 768, 390]) {
          await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
          await sleep(900);
          for (const problem of await page.evaluate(`(${destinationGridProblems})()`)) problems.push(`${width}px: ${problem}`);
          if (process.env.I18N_PAGES_SHOTS && !withOwnCards) {
            await page.evaluate(`document.querySelector("#destination-list .acceptance-private-destination")?.scrollIntoView({block: "center"})`);
            await sleep(300);
            const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
            writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-admin-private-destinations-${width}.png`), Buffer.from(shot.data, "base64"));
          }
        }
      } finally {
        await page.close();
      }
      assert.deepEqual(problems, []);
      assert.deepEqual(page.errors, [], "no script errors");
    });
  }
}

// In the Filtering editor, the partial-choice hint
// ("Warning: Matches warn only") sits on its own line under the choices, so
// the "Warning" chip is as wide as its text and the gap to the next chip is
// the grid's gap; the hint describes the checkbox for screen readers.
const PROMETHEUS_SEVERITIES = ["critical", "warning", "warn", "info", "information", "unknown"];
function partialFilterView(pathname) {
  if (pathname !== "/api/v2/filters/destinations/l2-dest") return null;
  return {
    destination: {id: "l2-dest", name: "Ops webhook", output_type: "webhook", shared: false, owned: true, can_manage_filters: true},
    filter_name: "",
    integrations: [{
      source: "prometheus", name: "Prometheus", configured: true, filter_enabled: true, inputs: [{id: "http", name: "HTTP"}],
      fields: [{key: "severity", label: "Severity", kind: "enum", values: PROMETHEUS_SEVERITIES}],
      rules: {severity: ["warn"]}, legacy_clauses: [],
    }],
  };
}
function choiceGridProblems() {
  const problems = [];
  const grid = document.querySelector("#filter-enum-fields .filtering-choice-grid");
  if (!grid) return ["the Severity choices are not shown"];
  const labels = [...grid.querySelectorAll(".filtering-choice")];
  const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
  for (const [index, label] of labels.entries()) {
    const chip = label.querySelector("span").getBoundingClientRect();
    const box = label.getBoundingClientRect();
    if (box.width > chip.width + 1) problems.push(`"${label.textContent.trim()}" is ${Math.round(box.width - chip.width)}px wider than its chip`);
    const next = labels[index + 1]?.getBoundingClientRect();
    if (next && Math.abs(next.top - box.top) < 2 && next.left - box.right > gap + 1) problems.push(`${Math.round(next.left - box.right - gap)}px extra gap after "${label.textContent.trim()}"`);
  }
  const input = grid.querySelector("input:indeterminate");
  if (!input) problems.push("no partial (indeterminate) choice");
  const hint = input && document.getElementById(input.getAttribute("aria-describedby") || "");
  if (!hint) problems.push("the partial choice is not described by a hint");
  else {
    if (grid.contains(hint)) problems.push("the hint is inside the chip grid");
    if (hint.getBoundingClientRect().top < grid.getBoundingClientRect().bottom - 1) problems.push("the hint is not under the choices");
    if (!/warn/.test(hint.textContent)) problems.push(`the hint "${hint.textContent}" does not name warn`);
  }
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) problems.push("the page scrolls sideways");
  return problems;
}
for (const language of ["en-GB", "de-DE"]) {
  test(`the partial-choice hint leaves the Filtering chip grid unchanged in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const handle = (request, url, response) => {
      const view = request.method === "GET" && partialFilterView(url.pathname);
      if (!view) return false;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(view));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    const problems = [];
    try {
      await page.open("filtering", "document.getElementById('filtering-dialog')");
      await page.evaluate(`(async () => {
        const open = document.createElement("button");
        open.dataset.filterAction = "manage-destination";
        open.dataset.filterId = "l2-dest";
        document.body.append(open);
        open.click();
        open.remove();
        for (let i = 0; i < 50 && !document.querySelector('[data-filter-action="configure-integration"]'); i += 1) await new Promise((r) => setTimeout(r, 100));
        document.querySelector('[data-filter-action="configure-integration"]').click();
        for (let i = 0; i < 50 && !document.querySelector("#filter-enum-fields .filtering-choice"); i += 1) await new Promise((r) => setTimeout(r, 100));
      })()`);
      for (const width of [1440, 768, 390]) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(700);
        for (const problem of await page.evaluate(`(${choiceGridProblems})()`)) problems.push(`${width}px: ${problem}`);
        if (process.env.I18N_PAGES_SHOTS) {
          await page.evaluate(`document.querySelector("#filter-enum-fields")?.scrollIntoView({block: "center"})`);
          await sleep(300);
          const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
          writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-filtering-partial-hint-${width}.png`), Buffer.from(shot.data, "base64"));
        }
      }
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
    assert.deepEqual(page.errors, [], "no script errors");
  });
}

// The Delivery history pager counts in the
// installation language ("3.402" in German, "3 402" in Russian, "3,402" in
// Japanese), not in the browser's language.
function largeDeliveryTotal(pathname, body) {
  if (pathname.startsWith("/api/v2/deliveries/page") && body.pagination) Object.assign(body.pagination, {total: 3402, total_pages: 137});
  return body;
}
for (const [language, expected] of [["de-DE", "3.402"], ["ru-RU", "3 402"], ["ja-JP", "3,402"]]) {
  test(`the Delivery history pager count uses the installation language in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language, {transform: largeDeliveryTotal});
    let status;
    try {
      await page.open("deliveries", "document.querySelector('#view-deliveries .qa-page-status')?.textContent.includes('137')");
      status = await page.evaluate(`document.querySelector('#view-deliveries .qa-page-status').textContent`);
    } finally {
      await page.close();
    }
    assert.ok(status.includes(expected), `"${status}" shows ${expected}`);
    assert.deepEqual(page.errors, [], "no script errors");
  });
}

// The Routing Flow metrics count in the installation
// language too ("12.345" in German).
function largeRoutingMetrics(pathname, body) {
  if (pathname.startsWith("/api/v2/routing-flow/") && body.metrics) Object.assign(body.metrics, {received: 12345, delivered: 11800, filtered: 520, pending: 15, failed: 10});
  return body;
}
test("the Routing Flow metrics use the installation language in de-DE", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "de-DE", {transform: largeRoutingMetrics});
  let metrics;
  let percents;
  try {
    await page.open("routing-flow", "document.querySelector('#rf-metrics .rf-metric strong')");
    metrics = await page.evaluate(`[...document.querySelectorAll('#rf-metrics .rf-metric strong')].map((node) => node.textContent)`);
    // The zoom label uses the German percent format ("100 %").
    percents = await page.evaluate(`({zoom: document.getElementById("rf-zoom-value").textContent})`);
    if (process.env.I18N_PAGES_SHOTS) {
      for (const width of [1440, 768, 390]) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(700);
        await page.evaluate(`document.getElementById("rf-metrics")?.scrollIntoView({block: "center"})`);
        await sleep(300);
        const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
        writeFileSync(join(process.env.I18N_PAGES_SHOTS, `de-DE-routing-flow-metrics-${width}.png`), Buffer.from(shot.data, "base64"));
      }
    }
  } finally {
    await page.close();
  }
  assert.deepEqual([...metrics], ["12.345", "11.800", "520", "15", "10"]);
  assert.equal(percents.zoom, "100\u00a0%");
  assert.deepEqual(page.errors, [], "no script errors");
});

// The legacy Dashboard "Success" card (#metric-success), no longer
// filled since its renderer was retired, is not on the page; the operations
// Dashboard replaces that markup.
test("the legacy Dashboard Success card is not shown", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "de-DE");
  let shown;
  try {
    await page.open("dashboard", "document.querySelector('#view-dashboard.ops-dashboard')");
    shown = await page.evaluate(`["metric-success", "metric-success-note"].filter((id) => document.getElementById(id)?.getClientRects().length)`);
  } finally {
    await page.close();
  }
  assert.deepEqual([...shown], []);
  assert.deepEqual(page.errors, [], "no script errors");
});

// The sidebar edition name stays in English
// in every language, Chinese included.
test("the sidebar keeps COMMUNITY EDITION in English in zh-CN", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "zh-CN");
  const shown = [];
  try {
    await page.open("dashboard", "document.querySelector('.sidebar-edition-expanded')");
    for (const width of [1440, 768, 390]) {
      await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
      await sleep(700);
      // Below 821px the navigation opens from the menu button.
      await page.evaluate(`(() => {
        const shell = document.getElementById("app-shell");
        const menu = document.getElementById("mobile-menu");
        if (menu && menu.getClientRects().length && !shell.classList.contains("nav-open")) menu.click();
      })()`);
      await sleep(400);
      shown.push(await page.evaluate(`document.querySelector(".sidebar-edition-expanded").textContent.trim()`));
      if (process.env.I18N_PAGES_SHOTS) {
        const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
        writeFileSync(join(process.env.I18N_PAGES_SHOTS, `zh-CN-sidebar-edition-${width}.png`), Buffer.from(shot.data, "base64"));
      }
    }
  } finally {
    await page.close();
  }
  assert.deepEqual([...shown], ["COMMUNITY EDITION", "COMMUNITY EDITION", "COMMUNITY EDITION"]);
  assert.deepEqual(page.errors, [], "no script errors");
});

// The first-run setup brand keeps "Community Edition" in English in zh-CN
// too. The setup view is part of the page
// and translated with it, even while it is hidden after sign-in.
test("the first-run setup brand keeps Community Edition in English in zh-CN", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "zh-CN");
  let brand;
  try {
    await page.open("dashboard", "document.querySelector('.sidebar-edition-expanded')");
    brand = await page.evaluate(`[document.documentElement.lang, document.querySelector("#bootstrap-view .bootstrap-brand small").textContent.trim(), document.querySelector("#bootstrap-view .bootstrap-brand strong").textContent.trim()]`);
  } finally {
    await page.close();
  }
  assert.equal(brand[0].slice(0, 2), "zh");
  assert.equal(brand[1], "Community Edition");
  assert.equal(brand[2], "Nowlert");
  assert.deepEqual(page.errors, [], "no script errors");
});

// An administrator's private view-only cards, and
// read-only shared cards, have two actions (Send test, Preview) that fill the
// row, like an owner card's four.
function privateActionProblems() {
  const problems = [];
  if (!document.querySelector("#destination-list .acceptance-private-destination .acceptance-private-actions")) return ["no private card actions are shown"];
  const rows = [...document.querySelectorAll("#destination-list .resource-actions")].filter((row) => row.getClientRects().length);
  if (!rows.length) return ["no private card actions are shown"];
  for (const row of rows) {
    const style = getComputedStyle(row);
    const inner = row.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const buttons = [...row.querySelectorAll(".button")].filter((button) => button.getClientRects().length);
    const used = buttons.reduce((sum, button) => sum + button.getBoundingClientRect().width, 0) + (buttons.length - 1) * (parseFloat(style.columnGap) || 0);
    if (used < inner - 2) problems.push(`the ${buttons.length} actions fill ${Math.round(used)} of ${Math.round(inner)}px`);
    const tops = new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
    if (tops.size > 1) problems.push("the actions wrap onto two lines");
  }
  return [...new Set(problems)];
}
for (const language of ["en-GB", "de-DE"]) {
  test(`an administrator's private-card actions fill the row in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("destinations", "document.querySelector('#destination-list .acceptance-private-actions')");
      for (const width of [1440, 768, 390]) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(700);
        for (const problem of await page.evaluate(`(${privateActionProblems})()`)) problems.push(`${width}px: ${problem}`);
        if (process.env.I18N_PAGES_SHOTS) {
          await page.evaluate(`document.querySelector("#destination-list .acceptance-private-destination")?.scrollIntoView({block: "center"})`);
          await sleep(300);
          const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
          writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-private-card-actions-${width}.png`), Buffer.from(shot.data, "base64"));
        }
      }
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
    assert.deepEqual(page.errors, [], "no script errors");
  });
}

// Where the inspector is under the list,
// selecting a row scrolls the inspector into view and focuses the labelled
// panel ("Selected delivery details"); beside the list nothing scrolls and
// focus stays on the selected row, so Tab and the arrow keys carry on from
// there.
const KEYS = {Tab: 9, ArrowDown: 40, ArrowUp: 38};
// CDP modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8.
const MODIFIERS = {Alt: 1, Ctrl: 2, Meta: 4, Shift: 8};
async function pressKey(page, key, modifiers = 0) {
  for (const type of ["keyDown", "keyUp"]) {
    await page.browser.send("Input.dispatchKeyEvent", {type, key, code: key, windowsVirtualKeyCode: KEYS[key], modifiers}, page.sessionId);
  }
  await sleep(150);
}
const FOCUS_STATE = `(() => {
  const active = document.activeElement;
  const row = active?.closest?.(".delivery-history-row");
  const rows = [...document.querySelectorAll("#view-deliveries .delivery-history-row")];
  const detail = document.querySelector("#view-deliveries .delivery-history-detail");
  const panel = document.querySelector("#view-deliveries .delivery-history-list-panel");
  const box = detail.getBoundingClientRect();
  return {
    tag: active?.tagName || "",
    id: active?.id || "",
    label: active?.getAttribute?.("aria-label") || "",
    rowIndex: row === active ? rows.indexOf(row) : -1,
    inDetail: Boolean(active && detail.contains(active) && active !== detail),
    stacked: box.top >= panel.getBoundingClientRect().bottom - 1,
    detailInView: box.top < window.innerHeight && box.top >= 0,
  };
})()`;
test("selecting a Delivery history row keeps keyboard focus in place", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB", {transform: longLabelDeliveries});
  const problems = [];
  const clickRow = (index) => page.evaluate(`(async () => {
    const row = document.querySelectorAll("#view-deliveries .delivery-history-row")[${index}];
    row.scrollIntoView({block: "center"});
    await new Promise((resolve) => setTimeout(resolve, 150));
    window.__rowTop = row.getBoundingClientRect().top;
    row.focus();
    row.click();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    return row.dataset.deliveryHistoryId;
  })()`);
  // The inspector's close button is removed (management_consistency.js) and
  // hidden (management_consistency.css), so there is no close path to test;
  // assert that it stays unreachable.
  const closeButtonShown = () => page.evaluate(`[...document.querySelectorAll("#view-deliveries .delivery-history-detail-close")].some((node) => node.getClientRects().length > 0)`);
  try {
    await page.open("deliveries", "document.querySelector('#view-deliveries .delivery-history-row')");
    for (const width of [1440, 1800, 1181, 1024, 768, 390]) {
      const at = (text) => problems.push(`${width}px: ${text}`);
      await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
      await sleep(1000);
      await clickRow(3);
      let state = await page.evaluate(FOCUS_STATE);
      if (width >= 1400) {
        if (state.stacked) at("the inspector is under the list");
        if (state.rowIndex !== 3) at(`focus is on ${state.tag || "nothing"} after selecting row 4, not on that row`);
        const moved = await page.evaluate(`Math.round(Math.abs(document.querySelectorAll("#view-deliveries .delivery-history-row")[3].getBoundingClientRect().top - window.__rowTop))`);
        if (moved > 2) at(`the list scrolled by ${moved}px`);
        await pressKey(page, "ArrowDown");
        state = await page.evaluate(FOCUS_STATE);
        if (state.rowIndex !== 4) at(`ArrowDown moved focus to ${state.tag} (row ${state.rowIndex + 1}), not row 5`);
        await pressKey(page, "ArrowUp");
        await pressKey(page, "ArrowUp");
        state = await page.evaluate(FOCUS_STATE);
        if (state.rowIndex !== 2) at(`ArrowUp moved focus to row ${state.rowIndex + 1}, not row 3`);
        await pressKey(page, "Tab");
        state = await page.evaluate(FOCUS_STATE);
        if (state.rowIndex !== 3) at(`Tab moved focus to ${state.tag} (row ${state.rowIndex + 1}), not row 4`);
        // With Alt, Ctrl, Meta or Shift held, Up and Down are left to the
        // browser and the system: focus stays on row 4.
        for (const [name, bit] of Object.entries(MODIFIERS)) {
          for (const key of ["ArrowDown", "ArrowUp"]) {
            await pressKey(page, key, bit);
            state = await page.evaluate(FOCUS_STATE);
            if (state.rowIndex !== 3) at(`${name}+${key} moved focus to row ${state.rowIndex + 1}`);
            await page.evaluate(`document.querySelectorAll("#view-deliveries .delivery-history-row")[3].focus()`);
          }
        }
      } else {
        if (!state.stacked) at("the inspector is expected under the list");
        if (!state.detailInView) at("the inspector is not in view after the click");
        if (state.id !== "delivery-history-detail" || state.tag !== "ASIDE" || state.label !== "Selected delivery details") at(`focus is on ${state.tag}#${state.id} "${state.label}", not the labelled inspector`);
        await pressKey(page, "Tab");
        state = await page.evaluate(FOCUS_STATE);
        if (!state.inDetail) at(`Tab from the inspector moved focus to ${state.tag}#${state.id}, outside its controls`);
      }
      if (await closeButtonShown()) at("a Clear selected delivery button is shown");
      // Selecting another row again: focus follows the same rule.
      await clickRow(1);
      state = await page.evaluate(FOCUS_STATE);
      if (width >= 1400 ? state.rowIndex !== 1 : state.id !== "delivery-history-detail") at(`after selecting row 2, focus is on ${state.tag}#${state.id} (row ${state.rowIndex + 1})`);
    }
  } finally {
    await page.close();
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(page.errors, [], "no script errors");
});

for (const language of ["de-DE", "el-GR", "ru-RU", "fi-FI"]) {
  test(`the Dashboard summary title, pills and health details fit in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("dashboard", "document.querySelector('#dashboard-system-health .ops-health-copy small') && document.querySelector('.ops-workspace-summary-copy strong')");
      for (const width of LAYOUT_WIDTHS) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(1200);
        for (const problem of await page.evaluate(`(${dashboardLayout})()`)) problems.push(`${width}px: ${problem}`);
        if (process.env.I18N_PAGES_SHOTS) {
          for (const [name, selector] of [["summary", ".ops-workspace-summary"], ["health", "#dashboard-system-health"]]) {
            await page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block: "center"})`);
            await sleep(400);
            const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
            writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-dashboard-${name}-${width}.png`), Buffer.from(shot.data, "base64"));
          }
        }
      }
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
    assert.deepEqual(page.errors, [], "no script errors");
  });
}

// There is no Routes page. An old #routes link opens another
// page (the Dashboard, as before), the page has no route form, and routes are
// still assigned in the destination editor's Manage routes drawer.
test("the legacy Routes view is gone and Manage routes still works", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  let result;
  try {
    await page.open("routes", "state.currentView !== 'routes' && state.destinations.length > 0");
    result = await page.evaluate(`(async () => {
      const removed = ["view-routes", "route-form", "route-dialog", "add-route-button", "route-table"]
        .filter((id) => document.getElementById(id));
      const view = state.currentView;
      const hash = location.hash;
      openDestination(state.destinations.find((item) => item.owned !== false)?.id || state.destinations[0].id);
      await new Promise((resolve) => setTimeout(resolve, 300));
      document.getElementById("destination-routes-toggle")?.click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const drawer = document.getElementById("destination-routes-fieldset");
      const rows = drawer ? drawer.querySelectorAll('input[type="checkbox"]').length : 0;
      return {removed, view, hash, drawerShown: Boolean(drawer && !drawer.hidden), rows};
    })()`);
  } finally {
    await page.close();
  }
  assert.deepEqual(result.removed, [], "no element of the Routes view is left");
  assert.notEqual(result.view, "routes");
  assert.notEqual(result.hash, "#routes");
  assert.equal(result.drawerShown, true, "the Manage routes drawer opens");
  assert.ok(result.rows > 0, "the drawer lists routes");
  assert.deepEqual(page.errors, [], "no script errors");
});

test("an administrator may reuse another owner's destination name without destination_routes.js", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const posts = [];
  const handle = (request, url, response) => {
    if (request.method !== "POST" || url.pathname !== "/api/v2/destinations") return false;
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      posts.push(JSON.parse(raw || "{}"));
      response.writeHead(201, {"Content-Type": "application/json"});
      response.end(JSON.stringify({destination: {}}));
    });
    return true;
  };
  const page = await webuiLows(binary, "de-DE", {omitScripts: ["destination_routes.js"], handle});
  let result;
  try {
    await page.open("destinations", "state.destinations.length > 0");
    result = await page.evaluate(`(async () => {
      const other = state.destinations.find((item) => String(item.owner_user_id || "") !== String(state.user.id));
      openDestination();
      document.getElementById("destination-name").value = other.name.toLowerCase();
      document.getElementById("destination-type").value = "webhook";
      document.getElementById("destination-form").dispatchEvent(new SubmitEvent("submit", {cancelable: true}));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const error = document.getElementById("destination-error");
      return {name: other.name.toLowerCase(), error: error.hidden ? "" : error.textContent.trim(), loaded: typeof window.nowlertDestinationRouteIds === "function"};
    })()`);
  } finally {
    await page.close();
  }
  const catalogue = JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
  const duplicate = catalogue['A destination named "{0}" already exists. Choose another name.'].replace("{0}", result.name);
  assert.equal(result.loaded, false, "destination_routes.js is not loaded");
  // The stub server's answer is not a full destination, so the page may show
  // a general error after saving; it must not be the local duplicate check.
  assert.notEqual(result.error, duplicate, "no local duplicate-name error");
  assert.deepEqual(posts.map((item) => item.name), [result.name], "the destination is sent to the server");
});

test("Send test shows a pending state while the server answers", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const catalogue = JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
  const handle = (request, url, response) => {
    if (request.method !== "POST" || !/^\/api\/v2\/destinations\/[^/]+\/test$/.test(url.pathname)) return false;
    request.resume();
    setTimeout(() => {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({result: {success: false, error_code: "smtp_unreachable", safe_error: ""}}));
    }, 2500);
    return true;
  };
  const page = await webuiLows(binary, "de-DE", {handle});
  const button = "document.querySelector('#destination-list [data-action=\"test-destination-card\"]')";
  const read = `(() => { const button = ${button}; return button ? {text: button.textContent.trim(), disabled: button.disabled, busy: button.getAttribute("aria-busy")} : null; })()`;
  let before;
  let during;
  let after;
  try {
    await page.open("destinations", button);
    before = await page.evaluate(read);
    await page.evaluate(`${button}.click()`);
    await sleep(800);
    during = await page.evaluate(read);
    await sleep(3500);
    after = await page.evaluate(read);
  } finally {
    await page.close();
  }
  assert.deepEqual(before, {text: catalogue["Send test"], disabled: false, busy: null});
  assert.deepEqual(during, {text: catalogue["Sending…"], disabled: true, busy: "true"});
  assert.deepEqual(after, before);
  assert.deepEqual(page.errors, [], "no script errors");
});

// A health check detail is a button (Tab stop,
// aria-expanded, tooltip) only when its two-line clamp cuts it short; a short
// detail is plain text. Checked after layout and again after a resize.
test("only a clamped health detail is a button", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const long = "missing: " + Array.from({length: 40}, (_value, index) => `Destination ${index + 1}`).join(", ");
  const handle = (request, url, response) => {
    if (request.method !== "GET" || url.pathname !== "/api/v2/health-checks") return false;
    const body = structuredClone(STUB["/api/v2/health-checks"].body);
    body.checks[0].detail = "available";
    delete body.checks[0].detail_parts;
    const credentials = body.checks.find((check) => check.key === "destination_credentials");
    Object.assign(credentials, {status: "error", detail: long, detail_parts: [{message: "missing: {0}", values: [long.slice(9)]}]});
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify(body));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const read = `[...document.querySelectorAll("#view-audit .audit-health-card-detail")].map((node) => ({
    text: node.textContent.trim().slice(0, 40), role: node.getAttribute("role"), tabindex: node.getAttribute("tabindex"),
    expanded: node.getAttribute("aria-expanded"), title: node.getAttribute("title"),
  }))`;
  let first;
  let opened;
  let resized;
  try {
    await page.open("audit", "document.querySelector('.audit-health-card.is-error')");
    await sleep(600);
    first = await page.evaluate(read);
    opened = await page.evaluate(`(() => {
      const detail = document.querySelector("#view-audit .audit-health-card.is-error .audit-health-card-detail");
      detail.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
      const short = [...document.querySelectorAll("#view-audit .audit-health-card-detail")].find((node) => node.textContent.trim() === "available");
      short.click();
      return {long: detail.getAttribute("aria-expanded"), short: short.getAttribute("aria-expanded")};
    })()`);
    await page.browser.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 900, deviceScaleFactor: 1, mobile: true}, page.sessionId);
    await sleep(800);
    resized = await page.evaluate(read);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  const short = first.find((item) => item.text === "available");
  const clamped = first.find((item) => item.text.startsWith("missing"));
  assert.deepEqual(short, {text: "available", role: null, tabindex: null, expanded: null, title: null});
  assert.equal(clamped.role, "button");
  assert.equal(clamped.tabindex, "0");
  assert.equal(clamped.expanded, "false");
  assert.ok(clamped.title.startsWith("missing"), clamped.title);
  assert.deepEqual(opened, {long: "true", short: null});
  // Still a short plain detail after the resize; the opened one stays open.
  assert.equal(resized.find((item) => item.text === "available").role, null);
  assert.equal(resized.find((item) => item.text.startsWith("missing")).expanded, "true");
});

// The guide says the WebUI keeps no API data in localStorage. The saved
// health run and the update status stay in the tab's sessionStorage, older
// localStorage copies are removed when the page loads, and both go on Sign
// out and when the session expires.
test("health results and the update status never stay in localStorage and go on sign-out and session expiry", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  const kept = `(() => {
    const ours = (store) => Object.keys(store).filter((key) => key.startsWith("nowlert:audit-health:") || key === "nowlert.update-status").sort();
    return {local: ours(localStorage), session: ours(sessionStorage)};
  })()`;
  const seed = `(() => {
    const run = JSON.stringify({completedAt: Date.now(), durationMs: 1, checks: [{key: "storage", status: "healthy"}]});
    for (const store of [localStorage, sessionStorage]) {
      store.setItem("nowlert:audit-health:v1:1", run);
      store.setItem("nowlert.update-status", JSON.stringify({running: "27.0.0", checked_at: Date.now()}));
    }
    return true;
  })()`;
  const results = {};
  try {
    await page.open("audit", "document.querySelector('.audit-health-card')");
    for (let tries = 0; tries < 40; tries += 1) {
      results.loaded = await page.evaluate(kept);
      if (results.loaded.session.length === 2) break;
      await sleep(250);
    }
    // An older version's localStorage copies go when the page loads.
    await page.evaluate(seed);
    await page.open("audit", "document.querySelector('.audit-health-card')");
    results.reloaded = await page.evaluate(kept);
    // Session expiry: the re-authentication dialog opens.
    await page.evaluate(seed);
    await page.evaluate("void requireReauthentication(); true");
    await sleep(300);
    results.expired = await page.evaluate(kept);
    results.dialog = await page.evaluate("!document.getElementById('reauth-dialog').hidden");
    await page.evaluate("finishReauthentication(false); true");
    // Sign out.
    await page.evaluate(seed);
    await page.evaluate("logout().then(() => true)");
    await sleep(300);
    results.signedOut = await page.evaluate(kept);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.deepEqual(results.loaded.local, [], JSON.stringify(results.loaded));
  assert.equal(results.loaded.session.length, 2, JSON.stringify(results.loaded));
  assert.equal(results.loaded.session[0], "nowlert.update-status");
  assert.ok(results.loaded.session[1].startsWith("nowlert:audit-health:"), JSON.stringify(results.loaded));
  assert.deepEqual(results.reloaded.local, []);
  assert.equal(results.dialog, true);
  assert.deepEqual(results.expired, {local: [], session: []});
  assert.deepEqual(results.signedOut, {local: [], session: []});
});

// The Audit page showed a health snapshot
// from browser storage and never asked the server again, and Run checks was
// not visible at 1440 px.
test("the Audit page loads fresh health checks over a stored snapshot and shows Run checks", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  let healthRequests = 0;
  let delay = 0;
  const handle = (request, url, response) => {
    if (request.method !== "GET" || url.pathname !== "/api/v2/health-checks") return false;
    healthRequests += 1;
    setTimeout(() => answerHealth(response), delay);
    return true;
  };
  const answerHealth = (response) => {
    const body = structuredClone(STUB["/api/v2/health-checks"].body);
    const credentials = body.checks.find((check) => check.key === "destination_credentials");
    Object.assign(credentials, {status: "error", detail: "missing: Fresh", detail_parts: [{message: "missing: {0}", values: ["Fresh"]}]});
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify(body));
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const results = {};
  try {
    // A run of this page stores its snapshot; make it a stale healthy run.
    await page.open("audit", "document.querySelector('.audit-health-card')");
    // Store a stale healthy run under the page's own key, then reload.
    await page.evaluate(`(() => {
      const key = Object.keys(sessionStorage).find((name) => name.startsWith("nowlert:audit-health:"));
      const stale = JSON.parse(sessionStorage.getItem(key));
      stale.completedAt = Date.now() - 3600 * 1000;
      for (const check of stale.checks) { check.status = "healthy"; check.detail = "available"; delete check.detail_parts; }
      sessionStorage.setItem(key, JSON.stringify(stale));
      return key;
    })()`);
    healthRequests = 0;
    delay = 5000;
    await page.open("audit", "document.querySelector('.audit-health-card')");
    // While the current checks load, the stored run is marked with its time.
    results.whileLoading = await page.evaluate("document.querySelector('.audit-health-stale-note')?.textContent.trim() || ''");
    await sleep(5000);
    results.afterLoading = await page.evaluate("document.querySelector('.audit-health-stale-note')?.textContent.trim() || ''");
    results.requests = healthRequests;
    results.errorCards = await page.evaluate("[...document.querySelectorAll('.audit-health-card.is-error small')].map((node) => node.textContent.trim())");
    for (const width of [1440, 768, 390]) {
      await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
      await sleep(1000);
      results[width] = await page.evaluate(`(() => {
        // With the health cards in view, a Run checks control is visible too.
        document.querySelector(".audit-health-checks-panel")?.scrollIntoView({block: "start"});
        const buttons = [...document.querySelectorAll('[data-action="run-health-checks"], [data-audit-health-run]')];
        return buttons.filter((button) => {
          const box = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none"
            && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight && Number(style.opacity) > 0;
        }).length;
      })()`);
      if (process.env.I18N_PAGES_SHOTS) {
        await sleep(300);
        const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
        writeFileSync(join(process.env.I18N_PAGES_SHOTS, `en-GB-audit-health-${width}.png`), Buffer.from(shot.data, "base64"));
      }
    }
  } finally {
    await page.close();
  }
  assert.ok(results.requests >= 1, "the page asks the server for the current checks");
  assert.match(results.whileLoading, /^Showing the saved run of .+ while the latest checks load\.$/);
  assert.equal(results.afterLoading, "", "the note goes once the current checks are shown");
  assert.deepEqual(results.errorCards, ["missing: Fresh"], "the fresh result replaces the stored one");
  for (const width of [1440, 768, 390]) assert.ok(results[width] >= 1, `Run checks is visible next to the health cards at ${width}px`);
  assert.deepEqual(page.errors, [], "no script errors");
});

// The run saved in the browser is only a dated placeholder: on the Dashboard
// Storage line and on the Audit page it is marked with its time while the
// current checks load (or when they fail), and the current checks replace it.
test("the saved health run is a dated placeholder on the Dashboard and the Audit page", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  let delay = 0;
  let fail = false;
  const handle = (request, url, response) => {
    if (request.method !== "GET" || url.pathname !== "/api/v2/health-checks") return false;
    setTimeout(() => {
      if (fail) {
        response.writeHead(500, {"Content-Type": "application/json"});
        response.end(JSON.stringify({error: "internal error"}));
        return;
      }
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(STUB["/api/v2/health-checks"].body));
    }, delay);
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const storage = `(() => {
    // Storage is the last System health row.
    const row = document.querySelector("#dashboard-system-health .ops-health-row:last-child");
    return row ? {saved: row.classList.contains("is-saved-run"), parts: [...row.querySelectorAll(".ui-detail-part")].map((part) => part.textContent.trim()), status: row.querySelector(".ops-health-status")?.textContent.trim()} : null;
  })()`;
  const auditNote = "document.querySelector('.audit-health-stale-note')?.textContent.trim() || ''";
  const results = {};
  try {
    // A load of the Audit page stores a run; make it an hour old.
    await page.open("audit", "document.querySelector('.audit-health-card')");
    await page.evaluate(`(() => {
      const key = Object.keys(sessionStorage).find((name) => name.startsWith("nowlert:audit-health:"));
      const saved = JSON.parse(sessionStorage.getItem(key));
      saved.completedAt = Date.now() - 3600 * 1000;
      sessionStorage.setItem(key, JSON.stringify(saved));
    })()`);

    delay = 5000;
    await page.open("dashboard", "document.querySelector('#dashboard-system-health .ops-health-row')");
    results.dashboardLoading = await page.evaluate(storage);
    await sleep(5500);
    results.dashboardFresh = await page.evaluate(storage);

    await page.open("audit", "document.querySelector('.audit-health-card')");
    results.auditLoading = await page.evaluate(auditNote);
    await sleep(5500);
    results.auditFresh = await page.evaluate(auditNote);

    fail = true;
    delay = 0;
    await page.open("audit", "document.querySelector('.audit-health-card')");
    await sleep(1000);
    results.auditFailed = await page.evaluate(auditNote);
    await page.open("dashboard", "document.querySelector('#dashboard-system-health .ops-health-row')");
    await sleep(1000);
    results.dashboardFailed = await page.evaluate(storage);
  } finally {
    await page.close();
  }
  const loading = /^Showing the saved run of .+ while the latest checks load\.$/;
  const failed = /^The latest checks could not be loaded; showing the saved run of .+\.$/;
  assert.equal(results.dashboardLoading.saved, true, JSON.stringify(results.dashboardLoading));
  assert.match(results.dashboardLoading.parts[0], loading);
  assert.equal(results.dashboardLoading.status, "Checking", "a saved run shows no status of its own");
  assert.deepEqual(results.dashboardFresh, {saved: false, parts: ["Integrity check passed"], status: "Healthy"});
  assert.match(results.auditLoading, loading);
  assert.equal(results.auditFresh, "");
  assert.match(results.auditFailed, failed);
  assert.equal(results.dashboardFailed.saved, true);
  assert.match(results.dashboardFailed.parts[0], failed);
});

// A destination save that changes the delivery target (a
// webhook URL, an email server or port) answers
// private_network_approval_withdrawn: true with a notice; the page shows it,
// translated, after the confirmation. A save that withdraws nothing shows
// only the confirmation.
const WITHDRAWN_NOTICE = "Private-network delivery was turned off because the delivery target changed; an administrator must approve it again.";
for (const language of ["en-GB", "de-DE"]) {
  test(`a destination save that withdraws private-network delivery shows the notice in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const session = STUB["/api/v2/session"].body.user;
    const base = structuredClone(STUB["/api/v2/destinations"].body.destinations.find((item) => item.output_type === "webhook"));
    const owned = {...base, owner_user_id: session.id, owner_username: session.username, owned: true, can_edit_destination: true, enabled: true, shared: false};
    const destinations = [
      {...owned, id: "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1", name: "Ops webhook", output_type: "webhook", settings: {message_style: "plain"}},
      {...owned, id: "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2", name: "Ops mail", output_type: "email", settings: {server: "mail.example.test", port: 587, security: "starttls", from_address: "nowlert@example.test", to_addresses: ["ops@example.test"]}},
    ];
    const saves = [];
    const handle = (request, url, response) => {
      if (url.pathname === "/api/v2/destinations" && request.method === "GET") {
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify({...STUB["/api/v2/destinations"].body, destinations}));
        return true;
      }
      const match = url.pathname.match(/^\/api\/v2\/destinations\/([0-9a-f]+)$/);
      if (!match || request.method !== "PATCH") return false;
      let raw = "";
      request.on("data", (chunk) => { raw += chunk; });
      request.on("end", () => {
        const body = JSON.parse(raw || "{}");
        const item = destinations.find((candidate) => candidate.id === match[1]);
        // The server's rule: a new webhook URL, or a new email server, port
        // or security, withdraws the approval.
        const withdrawn = Boolean(body.secret?.url)
          || (item.output_type === "email" && ["server", "port", "security"].some((key) => body.settings?.[key] !== item.settings[key]));
        saves.push({id: item.id, withdrawn, settings: body.settings, secret: Boolean(body.secret)});
        Object.assign(item, {name: body.name ?? item.name, settings: {...item.settings, ...(body.settings || {})}});
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify(withdrawn
          ? {destination: item, private_network_approval_withdrawn: true, notice: WITHDRAWN_NOTICE}
          : {destination: item, private_network_approval_withdrawn: false}));
      });
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    const code = language.split("-")[0];
    const catalogue = code === "en" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", `${code}.json`), "utf8"));
    const tr = (text) => catalogue[text] ?? text;
    const results = {};
    const save = (id, change) => `(async () => {
      document.querySelectorAll("#toast-region .toast").forEach((node) => node.remove());
      openDestination(${JSON.stringify(id)});
      await new Promise((resolve) => setTimeout(resolve, 400));
      const field = (key) => document.querySelector('#destination-dialog [data-field="' + key + '"]');
      ${change}
      document.getElementById("destination-form").dispatchEvent(new SubmitEvent("submit", {cancelable: true}));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return [...document.querySelectorAll("#toast-region .toast")].map((node) => ({text: node.textContent.trim(), warning: node.classList.contains("warning"), role: node.getAttribute("role")}));
    })()`;
    try {
      await page.open("destinations", "state.destinations.some((item) => item.id === 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2')");
      results.webhook = await page.evaluate(save(destinations[0].id, `field("url").value = "https://hooks.example.test/new";`));
      if (process.env.I18N_PAGES_SHOTS) {
        for (const width of [1440, 768, 390]) {
          await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
          await page.evaluate(`(() => { document.querySelectorAll("#toast-region .toast").forEach((node) => node.remove()); toastDestinationSave({private_network_approval_withdrawn: true, notice: ${JSON.stringify(WITHDRAWN_NOTICE)}}, t("Destination updated.")); })()`);
          await sleep(600);
          const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
          writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-withdrawal-notice-${width}.png`), Buffer.from(shot.data, "base64"));
        }
        await page.browser.send("Emulation.clearDeviceMetricsOverride", {}, page.sessionId);
      }
      results.emailServer = await page.evaluate(save(destinations[1].id, `field("server").value = "relay.example.test";`));
      results.emailPort = await page.evaluate(save(destinations[1].id, `field("port").value = "465";`));
      results.nameOnly = await page.evaluate(save(destinations[1].id, `document.getElementById("destination-name").value = "Ops mail renamed";`));
    } finally {
      await page.close();
    }
    const updated = {text: tr("Destination updated."), warning: false, role: "status"};
    const notice = {text: tr(WITHDRAWN_NOTICE), warning: true, role: "status"};
    assert.deepEqual(saves.map((item) => item.withdrawn), [true, true, true, false], JSON.stringify(saves));
    assert.deepEqual(results.webhook, [updated, notice], "webhook URL change");
    assert.deepEqual(results.emailServer, [updated, notice], "email server change");
    assert.deepEqual(results.emailPort, [updated, notice], "email port change");
    assert.deepEqual(results.nameOnly, [updated], "a save that withdraws nothing");
    assert.deepEqual(page.errors, [], "no script errors");
  });
}

test("an export response without a document saves no file and reports no success", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const handle = (request, url, response) => {
    if (url.pathname !== "/api/v2/portability/export") return false;
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify({}));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  let result;
  try {
    const button = "document.querySelector('#backup-data-tools-panel [data-action=\"export-platform\"]')";
    await page.open("backups", button);
    result = await page.evaluate(`(async () => {
      let saved = 0;
      HTMLAnchorElement.prototype.click = function () { saved += 1; };
      ${button}.click();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return {saved, toasts: [...document.querySelectorAll("#toast-region *")].map((node) => node.textContent.trim()).filter(Boolean)};
    })()`);
  } finally {
    await page.close();
  }
  assert.equal(result.saved, 0, "no file is saved");
  assert.ok(!result.toasts.some((text) => text.includes("Safe platform export downloaded.")), result.toasts.join(" | "));
});

for (const language of ["en-GB", "de-DE"]) {
  test("the safe JSON export downloads a file in " + language, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const {result, toasts, errors, exportDocument} = await exportDownload(binary, language);
    assert.deepEqual(errors, [], "no script errors");
    assert.equal(result.length, 1, "one file is saved");
    assert.match(result[0].name, /^nowlert-platform-\d{4}-\d{2}-\d{2}\.json$/);
    assert.deepEqual(JSON.parse(result[0].text), exportDocument);
    const failed = language.startsWith("en") ? "The action failed." : JSON.parse(readFileSync(join(WEBUI, "i18n", language.split("-")[0] + ".json"), "utf8"))["The action failed."];
    assert.ok(!toasts.some((text) => text.includes(failed)), toasts.join(" | "));
  });
}

for (const language of ["de-DE", "el-GR"]) {
  test("destination toggles follow the record in " + language, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = JSON.parse(readFileSync(join(WEBUI, "i18n", language.split("-")[0] + ".json"), "utf8"));
    const chip = (enabled, shared) => [catalogue[enabled ? "Active" : "Disabled"], catalogue[shared ? "Shared" : "Private"]];
    const steps = await toggleDestination(binary, language);
    assert.deepEqual(steps, [
      {action: "load", enabled: true, shared: true, chips: chip(true, true)},
      {action: "toggle-destination", enabled: false, shared: true, chips: chip(false, true)},
      {action: "toggle-destination", enabled: true, shared: true, chips: chip(true, true)},
      {action: "toggle-destination-shared", enabled: true, shared: false, chips: chip(true, false)},
      {action: "toggle-destination-shared", enabled: true, shared: true, chips: chip(true, true)},
    ]);
  });
}

for (const language of LANGUAGES) {
  test(`every main page is translated in ${language}, and user data is not`, {timeout: 600000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = JSON.parse(readFileSync(join(WEBUI, "i18n", `${language.split("-")[0]}.json`), "utf8"));
    // Words of the English interface that the catalogue never keeps; a text
    // that contains one was built at run time from untranslated parts.
    const words = (text) => String(text).toLowerCase().match(/\p{L}{3,}/gu) || [];
    const kept = new Set(Object.values(catalogue).flatMap(words));
    const englishWords = new Set(SOURCE.flatMap(words).filter((word) => !kept.has(word)));
    const englishWord = (text) => words(text).find((word) => englishWords.has(word));
    // Identifiers and stub values that are not interface text: action codes
    // ("session.login"), versions, sample addresses and hosts, and anything
    // holding a neutral name.
    const data = /^[a-z_]+(\.[a-z_-]+)+$|^v\d+\.\d|nowlert-admin|person\d|example\.test|192\.0\.2|^#|^\/|sample-|Sample|state-\d| Zq/;
    const english = new Set(SOURCE.filter((key) => !/\{\d+\}/.test(key) && catalogue[key] !== key));

    const neutral = await renderPages(binary, language, "neutral");
    const keyed = await renderPages(binary, language, "keys");
    const problems = [];
    for (const entry of VIEWS) {
      // Interface text, with neutral names for the user's data.
      for (const text of neutral.pages[entry].all) {
        if (data.test(text)) continue;
        if (english.has(text)) problems.push(`${entry}: untranslated "${text}"`);
        else if (englishWord(text)) problems.push(`${entry}: English word "${englishWord(text)}" in "${text}"`);
      }
      for (const run of [neutral, keyed]) {
        for (const marker of run.pages[entry].markers) problems.push(`${entry}: invisible marker in ${marker}`);
      }
      for (const overlap of keyed.pages[entry].overlaps) problems.push(`${entry}: badge ${overlap}`);
      // The user's data named like catalogue keys must never come out
      // translated: the translation of a name may appear only where the
      // same page with neutral names shows it too (the same kind of element in
      // the same section), whole or quoted in a sentence.
      const usualPlaces = new Set(neutral.pages[entry].places);
      const usualTexts = new Set(neutral.pages[entry].all);
      for (const name of keyed.names) {
        const translated = catalogue[name];
        if (!translated || translated === name) continue;
        const extra = keyed.pages[entry].places.filter((place) => place.startsWith(`${translated} @`) && !usualPlaces.has(place) && !/ @ h[12]\./.test(place));
        if (extra.length) problems.push(`${entry}: user data "${name}" is shown translated as "${translated}" (${extra.join("; ")})`);
        const escaped = translated.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const quoted = new RegExp(`[“„«「”"]\\s?${escaped}\\s?[”“»」"]`);
        const inSentence = keyed.pages[entry].all.filter((text) => quoted.test(text) && !usualTexts.has(text));
        if (inSentence.length) problems.push(`${entry}: quoted user data "${name}" is shown translated (${inSentence.join("; ")})`);
      }
    }
    if (MISSING.size) console.log(`stub data has no response for: ${[...MISSING].join(", ")}`);
    if (problems.length) console.log([`${language}:`, ...new Set(problems)].join("\n"));
    assert.deepEqual([...new Set(problems)], []);
    assert.deepEqual([...new Set([...neutral.errors, ...keyed.errors])], [], "no script errors");
  });
}

// The composed page (every script, the real Edit, submit and
// Preview paths) for a webhook whose custom transport is pending review.
// Unticked "Turn on these settings when saving": a rename sends no
// transport keys, even with the timeout emptied (its "required" follows the
// checkbox). Ticked: the save sends custom_transport: true with the
// settings and the new signing key. The hidden-URL note is visible and a
// Discord URL's Preview shows the native-Discord note.
test("a pending webhook's custom transport is turned on only by the checkbox on the real page", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const session = STUB["/api/v2/session"].body.user;
  const base = structuredClone(STUB["/api/v2/destinations"].body.destinations.find((item) => item.output_type === "webhook"));
  const legacy = {message_style: "modern", method: "PUT", headers: {"X-Team": "ops"}, body_template: {text: "${title}"}, timeout_seconds: 7, sign_hmac: true};
  const owned = {...base, owner_user_id: session.id, owner_username: session.username, owned: true, can_edit_destination: true, enabled: true, shared: false, secret_configured: true, settings: legacy};
  const pending = {...owned, id: "c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3", name: "Pending webhook",
    webhook_transport: {state: "pending_review", warnings: ["hmac_secret_missing"], signing_key_stored: false}};
  const discord = {...owned, id: "d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4", name: "Discord webhook",
    webhook_transport: {state: "pending_review", warnings: ["discord_url"], signing_key_stored: false}};
  const destinations = [pending, discord];
  const writes = [];
  const handle = (request, url, response) => {
    if (url.pathname === "/api/v2/destinations" && request.method === "GET") {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({...STUB["/api/v2/destinations"].body, destinations}));
      return true;
    }
    if (!url.pathname.startsWith("/api/v2/destinations/") || request.method === "GET") return false;
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      const body = JSON.parse(raw || "{}");
      writes.push({method: request.method, path: url.pathname, body});
      const answer = url.pathname.endsWith("/preview")
        ? {preview: {output_type: "discord", content_type: "application/json", payload: {content: "Grafana alert"}, metadata: {delivered_as: "discord", transport: "pending_review"}}}
        : {destination: destinations.find((item) => url.pathname.endsWith(item.id)) || pending};
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(answer));
    });
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const edit = (id) => `(async () => {
    document.querySelector('.resource-card[data-destination-id="${id}"] [data-action="edit-destination"]').click();
    for (let tries = 0; tries < 40 && !document.getElementById("destination-transport"); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  })()`;
  const submit = `(async () => {
    document.getElementById("destination-submit").click();
    for (let tries = 0; tries < 40 && document.getElementById("destination-dialog").open; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return !document.getElementById("destination-dialog").open;
  })()`;
  const seen = {};
  try {
    await page.open("destinations", `state.destinations.some((item) => item.id === "${discord.id}")`);
    // Not ticked: a rename with the timeout emptied saves, without transport keys.
    await page.evaluate(edit(pending.id));
    seen.editor = await page.evaluate(`(() => {
      const note = document.getElementById("destination-url-hidden-note");
      const section = document.getElementById("destination-transport");
      const box = (node) => node && node.getBoundingClientRect();
      return {
        noteVisible: Boolean(note && !note.hidden && box(note).height > 0 && getComputedStyle(note).visibility !== "hidden"),
        noteText: note ? note.textContent : "",
        sectionVisible: Boolean(section && box(section).height > 0),
        ticked: section.querySelector('[data-transport-field="activate"]').checked,
        timeoutRequired: section.querySelector('[data-transport-field="timeout_seconds"]').required,
      };
    })()`);
    await page.evaluate(`(() => {
      document.getElementById("destination-name").value = "Pending webhook renamed";
      const timeout = document.querySelector('#destination-transport [data-transport-field="timeout_seconds"]');
      timeout.value = "";
      // Clearing the field ticks the box (a change of a setting); the owner unticks it again.
      timeout.dispatchEvent(new Event("input", {bubbles: true}));
      const activate = document.querySelector('#destination-transport [data-transport-field="activate"]');
      activate.checked = false;
      activate.dispatchEvent(new Event("change", {bubbles: true}));
    })()`);
    seen.renameClosed = await page.evaluate(submit);
    seen.renameWrites = writes.splice(0);
    // Ticked, with a new signing key: custom_transport: true.
    await page.evaluate(edit(pending.id));
    await page.evaluate(`(() => {
      const section = document.getElementById("destination-transport");
      section.querySelector('[data-transport-field="activate"]').click();
      section.querySelector('[data-transport-field="hmac_secret"]').value = "throwaway-test-signing-key";
    })()`);
    seen.tickedRequired = await page.evaluate(`document.querySelector('#destination-transport [data-transport-field="timeout_seconds"]').required`);
    seen.turnOnClosed = await page.evaluate(submit);
    seen.turnOnWrites = writes.splice(0);
    // The real Preview path for a Discord URL.
    await page.evaluate(`document.querySelector('.resource-card[data-destination-id="${discord.id}"] [data-action="preview-destination"]').click()`);
    await sleep(600);
    seen.preview = await page.evaluate(`(async () => {
      const severity = document.getElementById("preview-severity");
      const option = severity && [...severity.options].find((item) => item.value);
      if (option) severity.value = option.value;
      document.querySelector('#preview-form button[value="preview"]').click();
      for (let tries = 0; tries < 50; tries += 1) {
        const text = document.getElementById("preview-result")?.textContent || "";
        if (text) return text;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return "";
    })()`);
  } finally {
    await page.close();
  }

  assert.equal(seen.editor.sectionVisible, true, "the custom transport section is shown");
  assert.equal(seen.editor.noteVisible, true, "the hidden-URL note is visible");
  assert.match(seen.editor.noteText, /hidden for security\. Nothing is missing and no action is needed/);
  assert.equal(seen.editor.ticked, false, "Turn on is unticked by default");
  assert.equal(seen.editor.timeoutRequired, false, "the timeout is required only when ticked");

  assert.equal(seen.renameClosed, true, "the rename with an empty timeout was not blocked");
  const rename = seen.renameWrites.filter((item) => item.method === "PATCH");
  assert.equal(rename.length, 1, JSON.stringify(seen.renameWrites));
  assert.equal(rename[0].body.name, "Pending webhook renamed");
  for (const key of ["custom_transport", "method", "headers", "body_template", "timeout_seconds", "sign_hmac"]) {
    assert.equal(key in (rename[0].body.settings || {}), false, `no ${key} without the tick`);
  }
  assert.equal(rename[0].body.secret, undefined, "no credential change");

  assert.equal(seen.tickedRequired, true, "ticked: the timeout is required");
  assert.equal(seen.turnOnClosed, true);
  const turnOn = seen.turnOnWrites.filter((item) => item.method === "PATCH" && item.body.settings?.custom_transport === true);
  assert.equal(turnOn.length, 1, JSON.stringify(seen.turnOnWrites));
  assert.equal(turnOn[0].body.settings.method, "PUT");
  assert.equal(turnOn[0].body.settings.timeout_seconds, 7);
  assert.equal(turnOn[0].body.settings.sign_hmac, true);
  assert.ok(
    seen.turnOnWrites.some((item) => item.method === "PATCH" && item.body.secret?.hmac_secret === "throwaway-test-signing-key"),
    "the new signing key is saved",
  );

  assert.match(seen.preview, /Delivered as a native Discord message/);
  assert.deepEqual(page.errors, [], "no script errors");
});

// A user (not an administrator) sets up custom transport values without
// turning them on, in the WebUI alone: Destinations > + New destination >
// Generic webhook, name and URL, Custom transport: Method PUT and a header,
// "Turn on these settings when saving" left unticked, Save destination. The
// POST sends the values with custom_transport: false; the card then shows
// Review needed and Edit shows the section with Turn on unticked.
// I18N_PAGES_SHOTS saves the new-webhook section and the card at 1440, 768
// and 390.
for (const language of ["en-GB", "de-DE"]) {
  test(`a user creates a webhook whose custom transport is kept for review in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const tr = backlogCatalogue(language);
    const user = {...STUB["/api/v2/session"].body.user, role: "user"};
    const created = [];
    const posts = [];
    const handle = (request, url, response) => {
      if (url.pathname === "/api/v2/destinations" && request.method === "GET") {
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify({...STUB["/api/v2/destinations"].body, destinations: created}));
        return true;
      }
      if (url.pathname !== "/api/v2/destinations" || request.method !== "POST") return false;
      let raw = "";
      request.on("data", (chunk) => { raw += chunk; });
      request.on("end", () => {
        const body = JSON.parse(raw || "{}");
        posts.push(body);
        const {custom_transport: marker, ...settings} = body.settings || {};
        const destination = {
          id: "e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5", name: body.name, output_type: "webhook", enabled: true, shared: false,
          owner_user_id: user.id, owner_username: user.username, owned: true, can_edit_destination: true, secret_configured: true,
          settings: {...settings, custom_transport: marker}, route_ids: [], actual_route_ids: [],
          webhook_transport: {state: marker === false ? "pending_review" : "custom", warnings: [], signing_key_stored: false},
        };
        created.splice(0, created.length, destination);
        response.writeHead(201, {"Content-Type": "application/json"});
        response.end(JSON.stringify({destination}));
      });
      return true;
    };
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/session" && body?.user) body.user.role = "user";
      return body;
    };
    const page = await webuiLows(binary, language, {handle, transform});
    const seen = {};
    try {
      await page.open("destinations", "!document.getElementById('add-destination-button').hidden");
      seen.role = await page.evaluate("state.user.role");
      await page.evaluate(`(async () => {
        document.getElementById("add-destination-button").click();
        await new Promise((resolve) => setTimeout(resolve, 300));
        const type = document.getElementById("destination-type");
        type.value = "webhook";
        type.dispatchEvent(new Event("change", {bubbles: true}));
        await new Promise((resolve) => setTimeout(resolve, 300));
        document.getElementById("destination-name").value = "Operations webhook";
        document.querySelector('#destination-secrets [data-field="url"]').value = "https://hooks.example.test/operations";
        const section = document.getElementById("destination-transport");
        const method = section.querySelector('[data-transport-field="method"]');
        method.value = "PUT";
        method.dispatchEvent(new Event("change", {bubbles: true}));
        section.querySelector('[data-transport-field="headers"]').value = '{"X-Team": "ops"}';
      })()`);
      seen.form = await page.evaluate(`(() => {
        const section = document.getElementById("destination-transport");
        const box = section.getBoundingClientRect();
        return {visible: box.height > 0 && getComputedStyle(section).display !== "none", ticked: section.querySelector('[data-transport-field="activate"]').checked};
      })()`);
      for (const width of BACKLOG_SHOT_WIDTHS) {
        await backlogWidth(page, width);
        await page.evaluate(`document.querySelector('#destination-transport [data-transport-field="activate"]').scrollIntoView({block: "center"})`);
        await backlogShot(page, `new-webhook-kept-off-${language}-${width}`);
      }
      await backlogWidth(page, 1440);
      seen.closed = await page.evaluate(`(async () => {
        document.getElementById("destination-submit").click();
        for (let tries = 0; tries < 50 && document.getElementById("destination-dialog").open; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await new Promise((resolve) => setTimeout(resolve, 600));
        return !document.getElementById("destination-dialog").open;
      })()`);
      seen.card = await page.evaluate(`(() => {
        const card = document.querySelector('.resource-card[data-destination-id="e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"]');
        return card ? [...card.querySelectorAll('[data-webhook-transport]')].map((node) => node.textContent.trim()) : null;
      })()`);
      for (const width of BACKLOG_SHOT_WIDTHS) {
        await backlogWidth(page, width);
        await page.evaluate(`document.querySelector('.resource-card[data-destination-id="e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"]')?.scrollIntoView({block: "center"})`);
        await backlogShot(page, `kept-off-card-${language}-${width}`);
      }
      await backlogWidth(page, 1440);
      seen.edit = await page.evaluate(`(async () => {
        document.querySelector('.resource-card[data-destination-id="e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"] [data-action="edit-destination"]').click();
        for (let tries = 0; tries < 40 && !document.getElementById("destination-transport"); tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const section = document.getElementById("destination-transport");
        return {mode: section?.dataset.transportMode, ticked: section?.querySelector('[data-transport-field="activate"]').checked, method: section?.querySelector('[data-transport-field="method"]').value};
      })()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.equal(seen.role, "user");
    assert.deepEqual(seen.form, {visible: true, ticked: false});
    assert.equal(seen.closed, true, "the dialog closed after the save");
    assert.equal(posts.length, 1, JSON.stringify(posts));
    assert.equal(posts[0].output_type, "webhook");
    assert.equal(posts[0].settings.custom_transport, false);
    assert.equal(posts[0].settings.method, "PUT");
    assert.deepEqual(posts[0].settings.headers, {"X-Team": "ops"});
    assert.equal(posts[0].secret.url, "https://hooks.example.test/operations");
    assert.deepEqual(seen.card, [tr["Review needed"]]);
    assert.deepEqual(seen.edit, {mode: "pending_review", ticked: false, method: "PUT"});
  });
}

// The custom transport card is boxed like
// Credentials, its subtitle wraps, the editor heading does not overflow, and
// the signing help keeps X-Nowlert-Signature unbroken (stacked under its
// label at narrow widths), in English and German at 1440, 768 and 390.
test("the custom transport card's layout holds at every width in en-GB and de-DE", {timeout: 300000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const session = STUB["/api/v2/session"].body.user;
  const base = structuredClone(STUB["/api/v2/destinations"].body.destinations.find((item) => item.output_type === "webhook"));
  const legacy = {message_style: "modern", method: "PUT", headers: {"X-Team": "ops"}, body_template: {text: "${title}"}, timeout_seconds: 7, sign_hmac: true};
  const pending = {...base, owner_user_id: session.id, owner_username: session.username, owned: true, can_edit_destination: true, enabled: true, shared: false, secret_configured: true, settings: legacy, id: "e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5",
    // Long enough that "Edit …" wraps at 390 (the close button must keep 38px).
    name: "Pending webhook for the on-call rota in the north data centre",
    webhook_transport: {state: "pending_review", warnings: ["hmac_secret_missing"], signing_key_stored: false}};
  const handle = (request, url, response) => {
    if (url.pathname !== "/api/v2/destinations" || request.method !== "GET") return false;
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify({...STUB["/api/v2/destinations"].body, destinations: [pending]}));
    return true;
  };
  const results = [];
  for (const language of ["en-GB", "de-DE"]) {
    const page = await webuiLows(binary, language, {handle});
    try {
      await page.open("destinations", `state.destinations.some((item) => item.id === "${pending.id}")`);
      for (const width of [1440, 768, 390]) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(300);
        results.push({language, width, ...await page.evaluate(`(async () => {
          if (!document.getElementById("destination-dialog").open) {
            document.querySelector('.resource-card[data-destination-id="${pending.id}"] [data-action="edit-destination"]').click();
            for (let tries = 0; tries < 40 && !document.getElementById("destination-transport"); tries += 1) {
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          }
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const heading = document.querySelector("#destination-dialog .modal-heading");
          const card = document.getElementById("destination-transport");
          const style = getComputedStyle(card);
          const subtitle = card.querySelector(".destination-section-copy small");
          const sign = card.querySelector('[data-transport-field="sign_hmac"]').closest("label");
          const help = sign.querySelector("small");
          const name = help.querySelector("code.header-name");
          const activate = card.querySelector('[data-transport-field="activate"]');
          const activateText = activate.closest("label").querySelector("span");
          const close = heading.querySelector(".icon-button");
          const title = document.getElementById("destination-dialog-title");
          // line-height is "normal": count lines against the font size.
          const titleLines = Math.round(title.getBoundingClientRect().height / (parseFloat(getComputedStyle(title).fontSize) * 1.2));
          const credentials = document.querySelector("#destination-dialog fieldset.destination-credentials-card");
          return {
            activateBeside: activateText.getBoundingClientRect().top < activate.getBoundingClientRect().bottom,
            closeWidth: Math.round(close.getBoundingClientRect().width),
            titleLines,
            background: style.backgroundColor,
            credentialsBackground: credentials ? getComputedStyle(credentials).backgroundColor : "",
            headingOverflow: heading.scrollWidth - heading.clientWidth,
            border: style.borderTopWidth + " " + style.borderTopStyle,
            radius: style.borderTopLeftRadius,
            subtitleCut: subtitle.scrollWidth - subtitle.clientWidth,
            nameText: name ? name.textContent : "",
            nameLines: name ? name.getClientRects().length : 0,
            helpBelowLabel: help.getBoundingClientRect().top >= sign.querySelector("span").getBoundingClientRect().bottom - 1,
          };
        })()`)});
      }
      assert.deepEqual(page.errors, [], `no script errors in ${language}`);
    } finally {
      await page.close();
    }
  }
  for (const result of results) {
    const where = `${result.language} ${result.width}`;
    assert.ok(result.headingOverflow <= 0, `${where}: the editor heading overflows by ${result.headingOverflow}px`);
    assert.equal(result.border, "1px solid", where);
    assert.equal(result.radius, "9px", where);
    assert.ok(result.subtitleCut <= 0, `${where}: the subtitle is cut`);
    assert.equal(result.nameText, "X-Nowlert-Signature", where);
    assert.equal(result.nameLines, 1, `${where}: X-Nowlert-Signature breaks`);
    if (result.width === 390) assert.equal(result.helpBelowLabel, true, `${where}: the help is not stacked under its label`);
    assert.equal(result.activateBeside, true, `${where}: "Turn on these settings" drops below its checkbox`);
    if (result.width === 390) assert.ok(result.titleLines >= 2, `${where}: the long title did not wrap`);
    assert.equal(result.closeWidth, 38, `${where}: close button width (title on ${result.titleLines} line(s))`);
    assert.notEqual(result.background, "rgba(0, 0, 0, 0)", `${where}: the card is transparent`);
    assert.equal(result.background, result.credentialsBackground, `${where}: card background differs from Credentials`);
  }
});

// An interrupted restore whose end was not recorded stays in
// Health until an administrator acknowledges it from its card (Audit page).
// Acknowledge asks first, then archives the journal (POST) and the card
// goes on the next run. A non-administrator gets no button.
test("an administrator acknowledges an interrupted restore from its Health card", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const interrupted = {
    key: "interrupted_restore", name: "Interrupted restore", status: "warning",
    detail: "a restore was interrupted; the state may have changed since; check it, or restore the latest safety snapshot state-20261204T000001Z-bbbbbbbb",
    detail_parts: [
      {message: "a restore was interrupted", values: []},
      {message: "the state may have changed since", values: []},
      {message: "check it, or restore the latest safety snapshot {0}", values: ["state-20261204T000001Z-bbbbbbbb"]},
    ],
    action: "acknowledge_uncertain_restore",
  };
  const run = async (role) => {
    let acknowledged = false;
    const posts = [];
    const handle = (request, url, response) => {
      if (url.pathname === "/api/v2/backups/uncertain-restore/acknowledge" && request.method === "POST") {
        acknowledged = true;
        posts.push(url.pathname);
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify({acknowledgement: {acknowledged: true, safety_backup_id: "state-20261204T000001Z-bbbbbbbb"}}));
        return true;
      }
      if (request.method !== "GET" || url.pathname !== "/api/v2/health-checks") return false;
      const body = structuredClone(STUB["/api/v2/health-checks"].body);
      if (!acknowledged) body.checks.push(interrupted);
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(body));
      return true;
    };
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/session" && body?.user) body.user.role = role;
      return body;
    };
    const page = await webuiLows(binary, "en-GB", {handle, transform});
    try {
      await page.open("audit", "document.querySelector('.audit-health-card.is-warning')");
      const before = await page.evaluate(`(() => {
        const card = [...document.querySelectorAll(".audit-health-card")].find((node) => /Interrupted restore/.test(node.textContent));
        const button = card && card.querySelector('[data-action="acknowledge-uncertain-restore"]');
        return {card: Boolean(card), button: button ? button.textContent.trim() : null, text: card ? card.textContent : ""};
      })()`);
      if (!before.button) return {before, posts, errors: page.errors};
      const after = await page.evaluate(`(async () => {
        document.querySelector('.audit-health-card [data-action="acknowledge-uncertain-restore"]').click();
        await new Promise((resolve) => setTimeout(resolve, 300));
        const dialog = document.getElementById("confirm-dialog");
        const asked = dialog.open ? document.getElementById("confirm-title").textContent : "";
        document.getElementById("confirm-accept").click();
        for (let tries = 0; tries < 50; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          const still = [...document.querySelectorAll(".audit-health-card")].some((node) => /Interrupted restore/.test(node.textContent));
          if (!still) break;
        }
        return {
          asked,
          cardGone: ![...document.querySelectorAll(".audit-health-card")].some((node) => /Interrupted restore/.test(node.textContent)),
          toasts: [...document.querySelectorAll("#toast-region .toast")].map((node) => node.textContent.trim()),
        };
      })()`);
      return {before, after, posts, errors: page.errors};
    } finally {
      await page.close();
    }
  };

  const admin = await run("admin");
  assert.equal(admin.before.card, true, "the warning card is shown");
  assert.match(admin.before.text, /the state may have changed since/);
  assert.equal(admin.before.button, "Acknowledge");
  assert.equal(admin.after.asked, "Acknowledge the interrupted restore?");
  assert.deepEqual(admin.posts, ["/api/v2/backups/uncertain-restore/acknowledge"]);
  assert.equal(admin.after.cardGone, true, "the card goes after acknowledging");
  assert.ok(admin.after.toasts.includes("Interrupted restore acknowledged."), JSON.stringify(admin.after.toasts));
  assert.deepEqual(admin.errors, []);

  const user = await run("user");
  assert.equal(user.before.card, true, "everyone still sees the warning");
  assert.equal(user.before.button, null, "no Acknowledge for a non-administrator");
  assert.deepEqual(user.posts, []);
});

// Xen Orchestra
// job/run IDs and Zabbix problem IDs are always hidden and the server refuses
// to show them. Dell iDRAC trusted clients are set per destination in the
// Filtering editor. The WebUI has no setting for these three: Settings lists
// UniFi Protect, Home Assistant and Redfish only, and even a direct
// openIntegrationSettings("xo"), ("zabbix") or ("dell_idrac") opens no
// dialog and sends nothing, while the listed ones still open.
test("Xen Orchestra, Zabbix and Dell iDRAC have no integration settings dialog", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const puts = [];
  const handle = (request, url, response) => {
    if (request.method !== "PUT" || !url.pathname.startsWith("/api/v2/integration-settings/")) return false;
    puts.push(url.pathname);
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end("{}");
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const seen = {};
  try {
    await page.open("settings", "Boolean(state.integrationSettings && state.integrationSettings.xo) && document.querySelector('#integration-settings-list .settings-resource-card')");
    seen.cards = await page.evaluate(`[...document.querySelectorAll("#integration-settings-list .settings-resource-card strong")].map((node) => node.textContent.trim())`);
    for (const source of ["xo", "zabbix", "dell_idrac", "redfish"]) {
      seen[source] = await page.evaluate(`(async () => {
        document.querySelectorAll(".toast").forEach((node) => node.remove());
        openIntegrationSettings("${source}");
        await new Promise((resolve) => setTimeout(resolve, 300));
        const dialog = document.getElementById("integration-settings-dialog");
        const result = {
          open: dialog.open,
          title: document.getElementById("integration-settings-title").textContent,
          fields: [...document.querySelectorAll("#integration-settings-fields :is(input, textarea)")].map((input) => input.id),
          toasts: [...document.querySelectorAll(".toast")].map((node) => node.textContent),
        };
        if (dialog.open) dialog.close();
        return result;
      })()`);
    }
  } finally {
    await page.close();
  }
  assert.deepEqual(seen.cards, ["UniFi Protect", "Home Assistant", "Redfish transport"]);
  for (const source of ["xo", "zabbix", "dell_idrac"]) {
    assert.equal(seen[source].open, false, `${source}: no dialog`);
    assert.deepEqual(seen[source].toasts, ["Integration settings are unavailable."], source);
    assert.ok(!seen[source].fields.some((id) => /show-ids|dell-trusted/.test(id)), `${source}: no field of its own`);
  }
  assert.equal(seen.redfish.open, true, "a listed integration still opens");
  assert.equal(seen.redfish.title, "Redfish transport");
  assert.deepEqual(seen.redfish.fields, ["integration-redfish-window"]);
  assert.deepEqual(puts, [], "nothing is saved");
  assert.deepEqual(page.errors, []);
});

// The Acknowledge button on the Audit Health card
// fits its label and stays inside the card, in English and German at 1440,
// 768 and 390 (I18N_PAGES_SHOTS saves the card at each width).
test("the Acknowledge button fits its label on the Health card at every width in en-GB and de-DE", {timeout: 300000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const interrupted = {
    key: "interrupted_restore", name: "Interrupted restore", status: "warning",
    detail: "a restore was interrupted",
    detail_parts: [
      {message: "a restore was interrupted", values: []},
      {message: "the state may have changed since", values: []},
      {message: "check it, or restore the latest safety snapshot {0}", values: ["state-20261204T000001Z-bbbbbbbb"]},
    ],
    action: "acknowledge_uncertain_restore",
  };
  const handle = (request, url, response) => {
    if (request.method !== "GET" || url.pathname !== "/api/v2/health-checks") return false;
    const body = structuredClone(STUB["/api/v2/health-checks"].body);
    body.checks.push(interrupted);
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify(body));
    return true;
  };
  const results = [];
  for (const language of ["en-GB", "de-DE"]) {
    const page = await webuiLows(binary, language, {handle});
    try {
      await page.open("audit", "document.querySelector('.audit-health-card [data-action=\"acknowledge-uncertain-restore\"]')");
      for (const width of [1440, 768, 390]) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 1000, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(400);
        const measured = await page.evaluate(`(() => {
          const button = document.querySelector('.audit-health-card [data-action="acknowledge-uncertain-restore"]');
          const card = button.closest(".audit-health-card");
          card.scrollIntoView({block: "center"});
          const b = button.getBoundingClientRect();
          const c = card.getBoundingClientRect();
          return {
            label: button.textContent.trim(),
            overflow: button.scrollWidth - button.clientWidth,
            buttonWidth: Math.round(b.width),
            inside: b.left >= c.left - 0.5 && b.right <= c.right + 0.5 && b.bottom <= c.bottom + 0.5,
          };
        })()`);
        results.push({language, width, ...measured});
        if (process.env.I18N_PAGES_SHOTS) {
          await sleep(200);
          const again = await page.evaluate(`(() => { const c = document.querySelector('.audit-health-card [data-action="acknowledge-uncertain-restore"]').closest(".audit-health-card").getBoundingClientRect(); return {x: Math.max(0, c.left + window.scrollX - 8), y: Math.max(0, c.top + window.scrollY - 8), width: c.width + 16, height: c.height + 16, scale: 1}; })()`);
          const shot = await page.browser.send("Page.captureScreenshot", {format: "png", clip: again}, page.sessionId);
          writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-acknowledge-card-${width}.png`), Buffer.from(shot.data, "base64"));
        }
      }
      assert.deepEqual(page.errors, [], `no script errors in ${language}`);
    } finally {
      await page.close();
    }
  }
  for (const result of results) {
    const where = `${result.language} ${result.width}`;
    assert.equal(result.label, result.language === "de-DE" ? "Bestätigen" : "Acknowledge", where);
    assert.ok(result.overflow <= 0, `${where}: the label overflows the button by ${result.overflow}px`);
    assert.ok(result.buttonWidth > 60, `${where}: the button is only ${result.buttonWidth}px wide`);
    assert.equal(result.inside, true, `${where}: the button spills out of the card`);
  }
});

// A stale Acknowledge never stays. A saved run is only a
// placeholder and never offers it; and an Acknowledge answered 404
// (acknowledged elsewhere) says so and refreshes the checks, so the card goes.
test("a stale Acknowledge is never offered from a saved run and a 404 refreshes the checks", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const interrupted = {
    key: "interrupted_restore", name: "Interrupted restore", status: "warning", detail: "a restore was interrupted",
    detail_parts: [{message: "a restore was interrupted", values: []}, {message: "the state may have changed since", values: []}],
    action: "acknowledge_uncertain_restore",
  };
  let acknowledgedElsewhere = false;
  let delay = 0;
  const handle = (request, url, response) => {
    if (url.pathname === "/api/v2/backups/uncertain-restore/acknowledge" && request.method === "POST") {
      response.writeHead(404, {"Content-Type": "application/json"});
      response.end(JSON.stringify({error: "There is no interrupted restore to acknowledge.", code: "resource_not_found"}));
      return true;
    }
    if (request.method !== "GET" || url.pathname !== "/api/v2/health-checks") return false;
    const body = structuredClone(STUB["/api/v2/health-checks"].body);
    if (!acknowledgedElsewhere) body.checks.push(interrupted);
    setTimeout(() => {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(body));
    }, delay);
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const card = `[...document.querySelectorAll(".audit-health-card")].find((node) => /Interrupted restore/.test(node.textContent))`;
  const seen = {};
  try {
    // A fresh run shows the card with Acknowledge, and is saved.
    await page.open("audit", `Boolean(${card} && ${card}.querySelector('[data-action="acknowledge-uncertain-restore"]'))`);
    // Acknowledged elsewhere; this page reloads while the checks are slow.
    acknowledgedElsewhere = true;
    delay = 4000;
    await page.open("audit", `Boolean(${card})`);
    seen.placeholder = await page.evaluate(`(() => { const node = ${card}; return {card: Boolean(node), button: Boolean(node && node.querySelector('[data-action="acknowledge-uncertain-restore"]'))}; })()`);
    await sleep(4500);
    seen.afterFresh = await page.evaluate(`Boolean(${card})`);
    // Pressed anyway on a page whose run still showed it: 404, then refresh.
    acknowledgedElsewhere = false;
    delay = 0;
    await page.evaluate(`resourceAction("run-health-checks", "")`);
    await sleep(800);
    acknowledgedElsewhere = true;
    seen.pressed = await page.evaluate(`(async () => {
      document.querySelectorAll("#toast-region .toast").forEach((node) => node.remove());
      ${card}.querySelector('[data-action="acknowledge-uncertain-restore"]').click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      document.getElementById("confirm-accept").click();
      for (let tries = 0; tries < 50 && ${card}; tries += 1) await new Promise((resolve) => setTimeout(resolve, 100));
      return {cardGone: !${card}, toasts: [...document.querySelectorAll("#toast-region .toast")].map((node) => node.textContent.trim())};
    })()`);
  } finally {
    await page.close();
  }
  assert.deepEqual(seen.placeholder, {card: true, button: false}, "the saved run shows the warning without Acknowledge");
  assert.equal(seen.afterFresh, false, "the fresh run no longer has the card");
  assert.equal(seen.pressed.cardGone, true, "a 404 refreshes the checks");
  assert.ok(seen.pressed.toasts.includes("There is no interrupted restore to acknowledge."), JSON.stringify(seen.pressed.toasts));
  assert.deepEqual(page.errors, []);
});

// An acknowledgement that stopped partway answers
// 500 acknowledge_incomplete; APIError does not carry a 5xx text, so the
// page shows the catalogued message itself and reruns the checks (the
// warning stays until a retry finishes).
test("an acknowledgement that stopped partway says so and reruns the checks", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const interrupted = {
    key: "interrupted_restore", name: "Interrupted restore", status: "warning", detail: "2 interrupted restores",
    detail_parts: [{message: "{0} interrupted restores", values: ["2"]}, {message: "the state may have changed since", values: []}],
    action: "acknowledge_uncertain_restore",
  };
  let healthRuns = 0;
  const handle = (request, url, response) => {
    if (url.pathname === "/api/v2/backups/uncertain-restore/acknowledge" && request.method === "POST") {
      response.writeHead(500, {"Content-Type": "application/json"});
      response.end(JSON.stringify({error: "Not every interrupted restore could be acknowledged. Try again.", code: "acknowledge_incomplete"}));
      return true;
    }
    if (request.method !== "GET" || url.pathname !== "/api/v2/health-checks") return false;
    healthRuns += 1;
    const body = structuredClone(STUB["/api/v2/health-checks"].body);
    body.checks.push(interrupted);
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify(body));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  let seen;
  let before;
  try {
    await page.open("audit", `document.querySelector('.audit-health-card [data-action="acknowledge-uncertain-restore"]')`);
    before = healthRuns;
    seen = await page.evaluate(`(async () => {
      document.querySelectorAll("#toast-region .toast").forEach((node) => node.remove());
      document.querySelector('.audit-health-card [data-action="acknowledge-uncertain-restore"]').click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      document.getElementById("confirm-accept").click();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return {
        toasts: [...document.querySelectorAll("#toast-region .toast")].map((node) => node.textContent.trim()),
        cardStays: Boolean(document.querySelector('.audit-health-card [data-action="acknowledge-uncertain-restore"]')),
      };
    })()`);
  } finally {
    await page.close();
  }
  assert.ok(seen.toasts.includes("Not every interrupted restore could be acknowledged. Try again."), JSON.stringify(seen.toasts));
  assert.ok(!seen.toasts.includes("The action failed."), "not the generic failure");
  assert.ok(healthRuns > before, "the checks were run again");
  assert.equal(seen.cardStays, true, "the warning stays until a retry finishes");
  assert.deepEqual(page.errors, []);
});

// A 503 database_busy is retried once
// for a read after Retry-After, and if the database is still busy the page
// says so in the catalogued words instead of a generic failure.
test("a busy database is retried once for a read and otherwise explained", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  let busyAnswers = 0;
  let requests = 0;
  const handle = (request, url, response) => {
    if (request.method !== "GET" || url.pathname !== "/api/v2/health-checks") return false;
    requests += 1;
    if (busyAnswers > 0) {
      busyAnswers -= 1;
      response.writeHead(503, {"Content-Type": "application/json", "Retry-After": "1"});
      response.end(JSON.stringify({error: "Nowlert is busy right now. Try again in a moment.", code: "database_busy"}));
      return true;
    }
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify(STUB["/api/v2/health-checks"].body));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const run = `(async () => {
    document.querySelectorAll("#toast-region .toast").forEach((node) => node.remove());
    try {
      await resourceAction("run-health-checks", "");
    } catch (_error) {
      // resourceAction shows its own toast.
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    return [...document.querySelectorAll("#toast-region .toast")].map((node) => node.textContent.trim());
  })()`;
  const seen = {};
  try {
    await page.open("audit", "document.querySelector('.audit-health-card')");
    // Busy once: retried after Retry-After, then the checks complete.
    busyAnswers = 1;
    requests = 0;
    seen.onceToasts = await page.evaluate(run);
    seen.onceRequests = requests;
    // Busy both times: the page says so.
    busyAnswers = 2;
    requests = 0;
    seen.twiceToasts = await page.evaluate(run);
    seen.twiceRequests = requests;
  } finally {
    await page.close();
  }
  assert.equal(seen.onceRequests, 2, "one retry");
  // (The stub server has no audit events, which Run checks loads next; only
  // the busy message matters here.)
  assert.ok(!seen.onceToasts.includes("Nowlert is busy right now. Try again in a moment."), JSON.stringify(seen.onceToasts));
  assert.equal(seen.twiceRequests, 2, "never more than one retry");
  assert.ok(seen.twiceToasts.includes("Nowlert is busy right now. Try again in a moment."), JSON.stringify(seen.twiceToasts));
  assert.deepEqual(page.errors, []);
});

// Message previews on the Audit log, administrators only: Busy message shows
// the busy text after the one retry; Start-up screen shows the "could not
// start" screen with Reload in focus; a 403 and an unreachable server say
// so. The buttons fit at 1440, 768 and 390 in English and German
// (I18N_PAGES_SHOTS saves the panel and the start-up screen at each width).
test("an administrator previews the busy message and the start-up screen from the Audit log", {timeout: 300000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const catalogues = {"de-DE": JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"))};
  const tr = (language, text) => catalogues[language]?.[text] ?? text;
  let answer = "busy";
  const calls = [];
  const handle = (request, url, response) => {
    if (!url.pathname.startsWith("/api/v2/diagnostics/")) return false;
    calls.push(`${request.method} ${url.pathname}`);
    if (answer === "network") {
      response.socket.destroy();
      return true;
    }
    if (answer === "forbidden") {
      response.writeHead(403, {"Content-Type": "application/json"});
      response.end(JSON.stringify({error: "administrator access is required", code: "operation_not_permitted"}));
      return true;
    }
    response.writeHead(503, {"Content-Type": "application/json", "Retry-After": "1"});
    response.end(JSON.stringify({error: "Nowlert is busy right now. Try again in a moment.", code: "database_busy", path: url.pathname}));
    return true;
  };
  const press = (kind) => `(async () => {
    document.querySelectorAll("#toast-region .toast").forEach((node) => node.remove());
    const button = document.querySelector('.diagnostics-preview [data-diagnostics-preview="${kind}"]');
    button.click();
    const waiting = button.disabled && button.getAttribute("aria-busy") === "true";
    for (let tries = 0; tries < 40 && button.disabled; tries += 1) await new Promise((resolve) => setTimeout(resolve, 150));
    await new Promise((resolve) => setTimeout(resolve, 200));
    return {waiting, toasts: [...document.querySelectorAll("#toast-region .toast")].map((node) => node.textContent.trim())};
  })()`;
  const results = [];
  for (const language of ["en-GB", "de-DE"]) {
    const page = await webuiLows(binary, language, {handle});
    try {
      await page.open("audit", "document.querySelector('.diagnostics-preview')");
      for (const width of [1440, 768, 390]) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 1000, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(400);
        const layout = await page.evaluate(`(() => {
          const section = document.querySelector(".diagnostics-preview");
          const panel = section.closest(".audit-health-latest-panel");
          section.scrollIntoView({block: "center"});
          const p = panel.getBoundingClientRect();
          return {
            title: section.querySelector(".diagnostics-preview-title").textContent.trim(),
            labelledBy: document.getElementById(section.getAttribute("aria-labelledby"))?.textContent.trim(),
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            buttons: [...section.querySelectorAll("button")].map((button) => {
              const b = button.getBoundingClientRect();
              return {
                label: button.textContent.trim(), type: button.type,
                overflow: button.scrollWidth - button.clientWidth,
                inside: b.left >= p.left - 0.5 && b.right <= p.right + 0.5,
              };
            }),
          };
        })()`);
        results.push({language, width, layout});
        if (process.env.I18N_PAGES_SHOTS) {
          const clip = await page.evaluate(`(() => { const c = document.querySelector(".diagnostics-preview").closest(".audit-health-latest-panel").getBoundingClientRect(); return {x: Math.max(0, c.left + window.scrollX - 8), y: Math.max(0, c.top + window.scrollY - 8), width: c.width + 16, height: c.height + 16, scale: 1}; })()`);
          const shot = await page.browser.send("Page.captureScreenshot", {format: "png", clip}, page.sessionId);
          writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-message-previews-${width}.png`), Buffer.from(shot.data, "base64"));
        }
      }
      await page.browser.send("Emulation.setDeviceMetricsOverride", {width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false}, page.sessionId);
      const seen = {language};
      answer = "busy";
      calls.length = 0;
      seen.busy = await page.evaluate(press("busy"));
      seen.busyCalls = [...calls];
      answer = "forbidden";
      seen.forbidden = await page.evaluate(press("busy"));
      answer = "network";
      seen.network = await page.evaluate(press("startup"));
      seen.networkScreen = await page.evaluate(`Boolean(document.getElementById("boot-error-view") && !document.getElementById("boot-error-view").hidden)`);
      answer = "busy";
      calls.length = 0;
      await page.evaluate(press("startup"));
      seen.startupCalls = [...calls];
      seen.screen = await page.evaluate(`(() => {
        const screen = document.getElementById("boot-error-view");
        return {
          shown: Boolean(screen && !screen.hidden),
          shellHidden: document.getElementById("app-shell").hidden,
          title: screen?.querySelector("h1")?.textContent.trim(),
          message: screen?.querySelector(".boot-error-message")?.textContent.trim(),
          focused: document.activeElement === screen?.querySelector("button"),
        };
      })()`);
      if (process.env.I18N_PAGES_SHOTS) {
        for (const width of [1440, 768, 390]) {
          await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
          await sleep(300);
          const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
          writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-start-up-preview-${width}.png`), Buffer.from(shot.data, "base64"));
        }
      }
      results.push(seen);
      assert.deepEqual(page.errors, [], `no script errors in ${language}`);
    } finally {
      await page.close();
    }
  }
  for (const result of results.filter((item) => item.layout)) {
    const where = `${result.language} ${result.width}`;
    const {layout} = result;
    assert.equal(layout.title, tr(result.language, "Message previews"), where);
    assert.equal(layout.labelledBy, layout.title, `${where}: the section is named by its title`);
    assert.deepEqual(layout.buttons.map((button) => button.label), [tr(result.language, "Busy message"), tr(result.language, "Start-up screen")], where);
    for (const button of layout.buttons) {
      assert.equal(button.type, "button", where);
      assert.ok(button.overflow <= 0, `${where}: "${button.label}" overflows by ${button.overflow}px`);
      assert.equal(button.inside, true, `${where}: "${button.label}" spills out of the panel`);
    }
    assert.ok(layout.pageOverflow <= 0, `${where}: the page scrolls sideways`);
  }
  for (const seen of results.filter((item) => item.busy)) {
    const {language} = seen;
    assert.equal(seen.busy.waiting, true, `${language}: the button waits while the server answers`);
    assert.deepEqual(seen.busyCalls, ["GET /api/v2/diagnostics/busy-preview", "GET /api/v2/diagnostics/busy-preview"], `${language}: one GET and its one retry`);
    assert.ok(seen.busy.toasts.includes(tr(language, "Nowlert is busy right now. Try again in a moment.")), JSON.stringify(seen.busy));
    assert.ok(seen.forbidden.toasts.includes(tr(language, "Only an administrator can open these previews.")), JSON.stringify(seen.forbidden));
    assert.ok(seen.network.toasts.includes(tr(language, "Nowlert is not reachable.")), JSON.stringify(seen.network));
    assert.equal(seen.networkScreen, false, `${language}: an unreachable preview leaves the page as it is`);
    assert.deepEqual(seen.startupCalls, ["GET /api/v2/diagnostics/startup-preview", "GET /api/v2/diagnostics/startup-preview"], language);
    assert.deepEqual(seen.screen, {
      shown: true, shellHidden: true,
      title: tr(language, "Nowlert could not start"),
      message: tr(language, "Nowlert is busy right now. Try again in a moment."),
      focused: true,
    }, language);
  }
});

// A user has no Audit log and no Message previews.
test("Message previews are not offered to a user", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB", {transform: (pathname, body) => {
    if (pathname === "/api/v2/session" && body?.user) body.user.role = "user";
    return body;
  }});
  let seen;
  try {
    await page.open("dashboard", "document.querySelector('#dashboard-system-health')");
    seen = await page.evaluate(`({
      role: state.user.role,
      section: diagnosticsPreviewSection(),
      onPage: document.querySelectorAll(".diagnostics-preview, [data-diagnostics-preview]").length,
    })`);
  } finally {
    await page.close();
  }
  assert.deepEqual(seen, {role: "user", section: null, onPage: 0});
  assert.deepEqual(page.errors, []);
});

// The private-network events' detail labels read in the user's
// language (German here); their values are what the API sends, never a URL.
test("private-network audit details are labelled in de-DE", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "de-DE", {});
  let text;
  try {
    await page.open("dashboard", "true");
    text = await page.evaluate(`auditDetailsText({
      destination: "Ops webhook", owner: "owner-user", changed: true,
      reason: "The owner changed the delivery target, so the approval was withdrawn.",
    })`);
  } finally {
    await page.close();
  }
  const catalogue = JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
  for (const label of ["Destination", "Owner", "Changed", "Reason"]) {
    assert.ok(text.includes(catalogue[label]), `${label} -> ${catalogue[label]} in ${text}`);
  }
  // The reason is a catalogued sentence, shown translated.
  const reason = catalogue["The owner changed the delivery target, so the approval was withdrawn."];
  assert.ok(text.includes(reason), `${reason} in ${text}`);
  assert.ok(text.includes("Ops webhook") && text.includes("owner-user"));
  assert.ok(!text.includes("http://") && !text.includes("https://"), "no URL");
});

// Only reads are tried again; a POST answered 503
// database_busy is sent exactly once and reports the catalogued message.
test("a write answered database_busy is sent once and never retried", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  let posts = 0;
  const handle = (request, url, response) => {
    if (request.method !== "POST" || url.pathname !== "/api/v2/tokens") return false;
    posts += 1;
    response.writeHead(503, {"Content-Type": "application/json", "Retry-After": "1"});
    response.end(JSON.stringify({error: "Nowlert is busy right now. Try again in a moment.", code: "database_busy"}));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  let seen;
  try {
    await page.open("dashboard", "true");
    seen = await page.evaluate(`(async () => {
      try {
        await request("/tokens", { method: "POST", body: { name: "busy" } });
        return { thrown: false };
      } catch (error) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        return { thrown: true, status: error.status, code: error.code, message: uiErrorMessage(error) };
      }
    })()`);
  } finally {
    await page.close();
  }
  assert.equal(posts, 1, "sent once, never retried");
  assert.deepEqual(seen, {thrown: true, status: 503, code: "database_busy", message: "Nowlert is busy right now. Try again in a moment."});
});

// When the start-up requests cannot be answered (here the
// database stays busy past the server's wait and the page's one retry), the
// page shows a screen with the reason and a Reload button, never a blank page.
for (const language of ["en-GB", "de-DE"]) {
  test(`a start-up that cannot reach the server shows a reload screen in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const busy = (response) => {
      response.writeHead(503, {"Content-Type": "application/json", "Retry-After": "1"});
      response.end(JSON.stringify({error: "Nowlert is busy right now. Try again in a moment.", code: "database_busy"}));
    };
    const handle = (request, url, response) => {
      if (request.method === "GET" && ["/api/v2/session", "/api/v2/bootstrap"].includes(url.pathname)) {
        busy(response);
        return true;
      }
      return false;
    };
    const page = await webuiLows(binary, language, {handle});
    let seen;
    try {
      await page.open("dashboard", `Boolean(document.getElementById("boot-error-view") && !document.getElementById("boot-error-view").hidden)`);
      seen = await page.evaluate(`(() => {
        const screen = document.getElementById("boot-error-view");
        const visible = (id) => { const node = document.getElementById(id); return Boolean(node && !node.hidden); };
        return {
          shown: Boolean(screen && !screen.hidden && screen.getBoundingClientRect().height > 0),
          title: screen ? screen.querySelector("h1").textContent : "",
          message: screen ? screen.querySelector(".boot-error-message").textContent : "",
          reload: screen ? screen.querySelector("button").textContent : "",
          others: ["app-shell", "login-view", "bootstrap-view"].filter(visible),
        };
      })()`);
    } finally {
      await page.close();
    }
    const code = language.split("-")[0];
    const catalogue = code === "en" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", `${code}.json`), "utf8"));
    const tr = (text) => catalogue[text] ?? text;
    assert.equal(seen.shown, true, "the reload screen is shown");
    assert.equal(seen.title, tr("Nowlert could not start"));
    assert.equal(seen.message, tr("Nowlert is busy right now. Try again in a moment."));
    assert.equal(seen.reload, tr("Reload"));
    assert.deepEqual(seen.others, [], "nothing else is shown");
    assert.deepEqual(page.errors, []);
  });
}

// The start-up screen tells "could not reach Nowlert" (a
// network error) apart from "Nowlert answered with an error" (with the
// server's reference when it has one).
test("the start-up screen tells an unreachable server from a server error", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const run = async (mode) => {
    const handle = (request, url, response) => {
      if (request.method !== "GET" || url.pathname !== "/api/v2/session") return false;
      if (mode === "unreachable") {
        request.socket.destroy();
        return true;
      }
      response.writeHead(500, {"Content-Type": "application/json"});
      response.end(JSON.stringify({error: "Nowlert could not complete this request.", code: "internal_error", reference: "a1b2c3d4e5f6"}));
      return true;
    };
    const page = await webuiLows(binary, "en-GB", {handle});
    try {
      await page.open("dashboard", `Boolean(document.getElementById("boot-error-view") && !document.getElementById("boot-error-view").hidden)`);
      return await page.evaluate(`(() => {
        const screen = document.getElementById("boot-error-view");
        const help = screen.querySelector(".boot-error-help");
        return {
          message: screen.querySelector(".boot-error-message").textContent,
          help: help.hidden ? "" : help.textContent,
        };
      })()`);
    } finally {
      await page.close();
    }
  };
  const unreachable = await run("unreachable");
  assert.equal(unreachable.message, "Nowlert is not reachable.");
  assert.equal(unreachable.help, "Check that Nowlert is running, then reload the page.");
  const failed = await run("error");
  assert.equal(failed.message, "Nowlert answered with an error while starting. Try again, or check the server log (reference a1b2c3d4e5f6).");
  assert.equal(failed.help, "", "no 'check that Nowlert is running' when it answered");
});

// The Audit list row of a private-network event shows the
// destination's name, as its details do, not its ID.
test("an audit row shows the destination name it carries", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const event = {
    id: 901, actor_user_id: "a".repeat(32), actor_username: "administrator",
    action: "destination.approve_private_network", resource_type: "destination", resource_id: "d".repeat(32),
    outcome: "success", created_at: Math.floor(Date.now() / 1000),
    details: {changed: true, destination: "Ops webhook", owner: "owner-user"},
  };
  const handle = (request, url, response) => {
    if (request.method !== "GET" || !url.pathname.startsWith("/api/v2/audit-events")) return false;
    if (url.pathname.endsWith("/summary")) return false;
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify({
      audit_events: [event],
      pagination: {page: 1, page_size: 25, total: 1, total_pages: 1},
      filter_options: {actions: [event.action], outcomes: ["success"]},
    }));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  let row;
  try {
    await page.open("audit", `Boolean(document.querySelector(".audit-log-row"))`);
    row = await page.evaluate(`document.querySelector(".audit-log-row .audit-log-resource-cell")?.textContent || ""`);
  } finally {
    await page.close();
  }
  assert.ok(row.includes("Ops webhook"), row);
  assert.ok(!row.includes("dddddddd"), "not the ID: " + row);
});

// SRCH-I18N-1: search in Delivery history, the Audit log and Email activity
// also finds the labels the rows show in the user's language. The two paged
// lists send the stored values whose label matches (label_* parameters) and
// the stub answers like the server: a row matches the raw search or one of
// those values. Raw values keep matching.
const SEARCH_LANGUAGES = ["en-GB", "de-DE"];
const REASON = "The owner changed the delivery target, so the approval was withdrawn.";

function searchCatalogue(language) {
  const code = language.split("-")[0];
  if (code === "en") return {};
  return JSON.parse(readFileSync(join(WEBUI, "i18n", `${code}.json`), "utf8"));
}

function pagedSearchHandle(requests) {
  const now = Math.floor(Date.now() / 1000);
  const deliveries = [
    {id: "d1", delivery_id: "d1", source: "home_assistant", title: "Disk A", event_name: "Disk A", severity: "warning", event_status: "warning", outcome: "failed", created_at: now, attempt_number: 1, error_code: "http_error", safe_error: "destination returned HTTP 500"},
    {id: "d3", delivery_id: "d3", source: "home_assistant", title: "Link C", event_name: "Link C", severity: "information", event_status: "information", outcome: "retry_scheduled", created_at: now - 30, attempt_number: 1, error_code: "transport_error", retryable: true},
    {id: "d2", delivery_id: "d2", source: "home_assistant", title: "Backup B", event_name: "Backup B", severity: "information", event_status: "information", outcome: "delivered", created_at: now - 60, attempt_number: 1},
    // 24 more messages of one template.
    ...Array.from({length: 24}, (_, index) => ({
      id: `e${index}`, delivery_id: `e${index}`, source: "home_assistant", title: `Err ${index}`, event_name: `Err ${index}`,
      severity: "information", event_status: "information", outcome: "retry_scheduled", created_at: now - 100 - index,
      attempt_number: 1, error_code: "http_error", safe_error: `destination returned HTTP ${400 + index}`,
    })),
  ];
  // The server's LIKE on a template: {n} matches any value, or the part of
  // a value the search covers (all of it, its start or its end).
  const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const template = (key, values = []) => new RegExp(`^${key.split(/(\{\d+\})/).map((part) => {
    const slot = part.match(/^\{(\d+)\}$/);
    if (!slot) return escapeRegex(part);
    const [, text, mode] = values.find(([number]) => number === Number(slot[1])) || [];
    if (mode === "whole") return escapeRegex(text);
    if (mode === "start") return `${escapeRegex(text)}[\\s\\S]*`;
    if (mode === "end") return `[\\s\\S]*${escapeRegex(text)}`;
    return "[\\s\\S]*";
  }).join("")}$`, "i");
  const audit = [
    {id: 11, actor_username: "owner-user", action: "destination.withdraw_private_network", resource_type: "destination", resource_id: "e".repeat(32), outcome: "success", created_at: now, details: {destination: "Ops webhook", owner: "owner-user", reason: REASON}, stored_reason: "target_changed"},
    {id: 12, actor_username: "administrator", action: "backup.run", resource_type: "backup", resource_id: "f".repeat(32), outcome: "success", created_at: now - 60, details: {}},
  ];
  const raw = (item, search) => !search || JSON.stringify({...item, details: undefined}).toLowerCase().includes(search.toLowerCase());
  const has = (url, key, value) => url.searchParams.getAll(key).includes(String(value).toLowerCase()) || url.searchParams.getAll(key).includes(String(value));
  const answer = (response, body) => {
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify(body));
    return true;
  };
  return (request, url, response) => {
    if (request.method !== "GET") return false;
    if (url.pathname.startsWith("/api/v2/deliveries/page")) {
      requests.push(url);
      const search = url.searchParams.get("search") || "";
      const rows = deliveries.filter((item) => raw(item, search) || (search && (
        has(url, "label_outcome", item.outcome) || has(url, "label_severity", item.severity)
        || has(url, "label_status", item.event_status) || has(url, "label_source", item.source)
        || (item.safe_error && url.searchParams.getAll("label_error_template").some((key) => template(key).test(item.safe_error)))
        || (item.safe_error && url.searchParams.getAll("label_error_template_value").some((value) => template(...JSON.parse(value)).test(item.safe_error)))
        || (item.error_code && has(url, "label_error_code", item.error_code)))));
      return answer(response, {
        deliveries: rows,
        pagination: {page: 1, page_size: 25, total: rows.length, total_pages: 1},
        filter_options: {sources: ["home_assistant"], severities: ["information", "warning"], outcomes: ["delivered", "failed", "retry_scheduled"], severity_values: ["information", "warning"], statuses: ["information", "warning"], error_templates: ["destination returned HTTP {0}", "SMTP authentication failed."]},
      });
    }
    if (url.pathname.startsWith("/api/v2/audit-events/page")) {
      requests.push(url);
      const search = url.searchParams.get("search") || "";
      const rows = audit.filter((item) => raw(item, search) || (search && (
        has(url, "label_action", item.action) || has(url, "label_outcome", item.outcome)
        || has(url, "label_resource_type", item.resource_type)
        || (item.stored_reason && has(url, "label_reason", item.stored_reason)))));
      return answer(response, {
        audit_events: rows.map(({stored_reason, ...item}) => item),
        pagination: {page: 1, page_size: 25, total: rows.length, total_pages: 1},
        filter_options: {actions: audit.map((item) => item.action), outcomes: ["success"], resource_types: ["backup", "destination"], reason_texts: {target_changed: REASON}},
      });
    }
    return false;
  };
}

// Types into a search box and waits until the list shows the given number
// of rows (or the time runs out), then returns the rows' text.
function searchAndRead(input, rows, count) {
  return `(async () => {
    const box = document.querySelector(${JSON.stringify(input)});
    box.value = ${JSON.stringify("__TERM__")};
    box.dispatchEvent(new Event("input", {bubbles: true}));
    for (let tries = 0; tries < 40; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (document.querySelectorAll(${JSON.stringify(rows)}).length === ${count}) break;
    }
    return [...document.querySelectorAll(${JSON.stringify(rows)})].map((row) => row.textContent);
  })()`;
}

for (const language of SEARCH_LANGUAGES) {
  test(`Delivery history and the Audit log find translated labels on the server in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const label = (text) => catalogue[text] || text;
    const requests = [];
    const page = await webuiLows(binary, language, {handle: pagedSearchHandle(requests)});
    let failed, raw, warning, withdrawal, httpError, unreachable, templated, http418;
    try {
      await page.open("deliveries", `document.querySelectorAll(".delivery-history-row").length === 27`);
      const deliverySearch = (term, count) => page.evaluate(searchAndRead("#delivery-search", "#view-deliveries .delivery-history-row", count).replace(JSON.stringify("__TERM__"), JSON.stringify(term)));
      failed = await deliverySearch(label("Failed"), 1);
      const failedRequest = requests.at(-1);
      assert.deepEqual(failedRequest.searchParams.getAll("label_outcome"), ["failed"], failedRequest.search);
      warning = await deliverySearch(label("Warning"), 1);
      assert.ok(requests.at(-1).searchParams.getAll("label_severity").includes("warning"), requests.at(-1).search);
      raw = await deliverySearch("Backup B", 1);
      assert.equal(requests.at(-1).searchParams.get("search"), "Backup B");
      // The error text each row shows: the
      // stored message translated with its value, and a code's message.
      // The template's own words find all 25 messages made from it:
      // de sends the template, en matches the stored English text.
      const words = label("destination returned HTTP {0}").split("{0}").map((part) => part.trim()).sort((a, b) => b.length - a.length)[0];
      templated = await deliverySearch(words, 25);
      const templateRequest = requests.at(-1);
      assert.deepEqual(templateRequest.searchParams.getAll("label_error_template"), language.startsWith("en") ? [] : ["destination returned HTTP {0}"], templateRequest.search);
      assert.deepEqual(templateRequest.searchParams.getAll("label_error_template_value"), [], templateRequest.search);
      // A search that covers the value sends the template with it, so
      // de finds what en finds raw, without any list of stored messages.
      const valued = (value) => requests.at(-1).searchParams.getAll("label_error_template_value").map((item) => JSON.parse(item))
        .some(([key, values]) => key === "destination returned HTTP {0}" && JSON.stringify(values) === JSON.stringify([[0, value, "whole"]]));
      const httpText = label("destination returned HTTP {0}").replace("{0}", "500");
      httpError = await deliverySearch(httpText, 1);
      assert.equal(valued("500"), !language.startsWith("en"), requests.at(-1).search);
      // HTTP 418 among many other messages.
      const words418 = label("destination returned HTTP {0}").replace("{0}", "418").split(" ").slice(-3).join(" ");
      http418 = await deliverySearch(words418, 1);
      assert.equal(valued("418"), !language.startsWith("en"), `${words418}: ${requests.at(-1).search}`);
      const reached = label("The destination could not be reached.");
      unreachable = await deliverySearch(reached.slice(0, -1), 1);
      assert.ok(requests.at(-1).searchParams.getAll("label_error_code").includes("transport_error"), requests.at(-1).search);

      await page.open("audit", `document.querySelectorAll(".audit-log-row").length === 2`);
      // Part of the translated reason sentence the withdrawal shows.
      const sentence = label(REASON);
      const term = sentence.slice(Math.floor(sentence.length / 3), Math.floor(sentence.length / 3) + 18);
      withdrawal = await page.evaluate(searchAndRead("#audit-search", "#view-audit .audit-log-row", 1).replace(JSON.stringify("__TERM__"), JSON.stringify(term)));
      assert.deepEqual(requests.at(-1).searchParams.getAll("label_reason"), ["target_changed"], `${term}: ${requests.at(-1).search}`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.equal(failed.length, 1, failed.join(" | "));
    assert.ok(failed[0].includes("Disk A") && failed[0].includes(label("Failed")), failed[0]);
    assert.equal(warning.length, 1, warning.join(" | "));
    assert.ok(warning[0].includes("Disk A"), warning[0]);
    assert.equal(raw.length, 1, raw.join(" | "));
    assert.ok(raw[0].includes("Backup B"), raw[0]);
    assert.equal(templated.length, 25, templated.join(" | "));
    assert.equal(httpError.length, 1, httpError.join(" | "));
    assert.equal(http418.length, 1, http418.join(" | "));
    assert.ok(http418[0].includes("Err 18"), http418[0]);
    assert.ok(httpError[0].includes("Disk A"), httpError[0]);
    assert.equal(unreachable.length, 1, unreachable.join(" | "));
    assert.ok(unreachable[0].includes("Link C"), unreachable[0]);
    assert.equal(withdrawal.length, 1, withdrawal.join(" | "));
    assert.ok(withdrawal[0].includes("Ops webhook"), withdrawal[0]);
  });

  test(`Email activity finds translated labels in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const label = (text) => catalogue[text] || text;
    const now = Math.floor(Date.now() / 1000);
    const message = (id, subject, processing) => ({
      id, mailbox_id: "", sender: `${id}@example.test`, subject, received_at: now,
      processing: {id: `p-${id}`, message_id: id, group_id: null, rule_id: null, action: "processed", created_at: now, ...processing},
    });
    const transform = (pathname, body) => pathname === "/api/v2/email-activity" ? {
      ...body,
      messages: [
        message("m1", "Disk A", {classification: "urgent", details: {resulting_severity: "critical"}}),
        message("m2", "Backup B", {classification: "", action: "ignored", details: {reason: "no_matching_rule"}}),
      ],
    } : body;
    const page = await webuiLows(binary, language, {transform});
    const results = {};
    try {
      await page.open("email-alerts", "true");
      await page.evaluate(`(async () => {
        document.querySelector('[data-email-tab="activity"]').click();
        for (let tries = 0; tries < 40 && document.querySelectorAll(".email-activity-card").length !== 2; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      })()`);
      for (const [name, term] of [["urgent", label("Urgent")], ["reason", label("No matching rule")], ["raw", "Backup B"]]) {
        results[name] = await page.evaluate(searchAndRead("[data-activity-search]", ".email-activity-card", 1).replace(JSON.stringify("__TERM__"), JSON.stringify(term)));
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.equal(results.urgent.length, 1, results.urgent.join(" | "));
    assert.ok(results.urgent[0].includes("Disk A"), results.urgent[0]);
    assert.equal(results.reason.length, 1, results.reason.join(" | "));
    assert.ok(results.reason[0].includes("Backup B"), results.reason[0]);
    assert.equal(results.raw.length, 1, results.raw.join(" | "));
    assert.ok(results.raw[0].includes("Backup B"), results.raw[0]);
  });
}

// Older layout findings (items 1-6): in English and German at 1440, 768 and
// 390 px nothing runs past its box.
// 1. The Preview dialog's output heading: "Vorschauausgabe", JSON and
//    Kopieren stay inside it (the actions move to their own row).
// 2. The destination editor's Routing card shows each route's whole name.
// 3. A recovery snapshot's detail line wraps in the Details column and does
//    not widen the table.
// 4. The Data tools card titles ("Benutzerkonfiguration exportieren") stay
//    inside their cards.
// 5. The pinned Actions column of Recovery snapshots covers no other column.
// 6. The Audit page's "Zustandsprüfungen" heading and Run checks do not
//    overlap.
// 7. The pinned Actions column of Stored copies covers no other column, and
//    its icon-only Restore keeps its name.
// I18N_PAGES_SHOTS=<folder> saves <language>-older-layout-<item>-<width>.png.
const OLDER_LAYOUT_ROUTES = {checkmk: "Grafana Homelab", email: "Grafana Homelab storage and memory pressure alerts"};
function olderLayoutData(pathname, body) {
  if (pathname === "/api/v2/routes") {
    for (const route of [...(body.routes || []), ...(body.actual_routes || [])]) {
      if (OLDER_LAYOUT_ROUTES[route.source]) route.name = OLDER_LAYOUT_ROUTES[route.source];
    }
  }
  if (pathname === "/api/v2/backups") {
    // One verified snapshot and one incomplete one.
    body.backups = body.backups.slice(0, 1);
    body.incomplete_backups = [{id: "state-20261120T070000Z-aaaa1111", created_at: body.backups[0].created_at - 86400}];
  }
  return body;
}

// Shared by the checks below (runs in the page).
const LAYOUT_HELPERS = `
  window.layoutBox = (node) => node.getBoundingClientRect();
  window.layoutName = (node) => (node.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 40);
  window.layoutCut = (node, problems, what) => {
    if (node.scrollWidth > node.clientWidth + 1) problems.push(what + " is cut off: " + layoutName(node) + " (" + node.scrollWidth + " > " + node.clientWidth + ")");
  };
  window.layoutInside = (node, outer, problems, what) => {
    const a = layoutBox(node), b = layoutBox(outer);
    const out = Math.max(a.right - b.right, b.left - a.left);
    if (out > 1) problems.push(what + " runs " + Math.round(out) + "px out of its box: " + layoutName(node));
  };
  window.layoutOverlap = (one, two, problems, what) => {
    const a = layoutBox(one), b = layoutBox(two);
    const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (x > 1 && y > 1) problems.push(what + " overlap by " + Math.round(x) + "x" + Math.round(y) + "px");
  };
  // The table is no wider than its own minimum width or its panel, whichever
  // is larger, and its pinned last column covers no other column.
  window.layoutPinnedTable = (table, problems) => {
    const scroller = table.closest(".table-scroll");
    const allowed = Math.max(parseFloat(getComputedStyle(table).minWidth) || 0, scroller.clientWidth);
    if (table.offsetWidth > allowed + 1) problems.push("the table is " + table.offsetWidth + "px wide, more than " + Math.round(allowed) + "px");
    for (const row of table.querySelectorAll("tr")) {
      const cells = [...row.children];
      const last = cells.at(-1);
      if (cells.length < 2 || getComputedStyle(last).position !== "sticky") continue;
      for (const cell of cells.slice(0, -1)) {
        const covered = layoutBox(cell).right - layoutBox(last).left;
        if (covered > 1) problems.push("the Actions column covers " + Math.round(covered) + "px of " + (layoutName(cell) || "a cell"));
      }
    }
  };
  // Scrolls a panel into view below the sticky page header.
  window.layoutReveal = (node) => {
    node.scrollIntoView({block: "start"});
    const offset = innerWidth < 800 ? 230 : 110;
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const overflow = getComputedStyle(parent).overflowY;
      if (parent.scrollHeight > parent.clientHeight && (overflow === "auto" || overflow === "scroll")) {
        parent.scrollTop -= offset;
        return;
      }
    }
    window.scrollBy(0, -offset);
  };
`;

const OLDER_LAYOUT_CHECKS = {
  // 1. The Preview dialog's output heading.
  preview: `(async () => {
    if (!document.getElementById("preview-dialog").open) {
      openPreview(state.destinations[0].id);
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    const heading = document.querySelector("#preview-dialog .reference-preview-output-heading");
    heading.scrollIntoView({block: "center"});
    const problems = [];
    const title = heading.querySelector(".reference-preview-output-title");
    const actions = heading.querySelector(".reference-preview-output-actions");
    layoutCut(heading, problems, "the output heading");
    for (const node of [title, actions, ...actions.children]) layoutInside(node, heading, problems, "a heading part");
    layoutInside(heading, document.getElementById("preview-dialog"), problems, "the output heading");
    layoutOverlap(title, actions, problems, "the output title and its actions");
    for (const button of actions.querySelectorAll("button")) layoutCut(button, problems, "a heading button");
    return problems;
  })()`,
  // 2. The destination editor's Routing card.
  routing: `(async () => {
    if (!document.getElementById("destination-dialog").open) {
      openDestination(state.destinations[0].id);
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    const pills = [...document.querySelectorAll("#destination-route-summary-pills .destination-route-pill")];
    pills[0]?.scrollIntoView({block: "center"});
    const problems = [];
    if (pills.length < 2) problems.push("expected two route pills, found " + pills.length);
    for (const pill of pills) {
      const name = pill.querySelector(".destination-route-pill-name");
      layoutCut(name, problems, "a route name");
      layoutCut(pill, problems, "a route pill");
      layoutInside(pill, pill.parentElement, problems, "a route pill");
      layoutOverlap(name, pill.querySelector(".destination-route-pill-status"), problems, "a route name and its status");
    }
    return problems;
  })()`,
  // 3. and 5. Recovery snapshots.
  recovery: `(() => {
    const panel = document.getElementById("backup-recovery-panel");
    layoutReveal(panel);
    const problems = [];
    const table = panel.querySelector("table.backup-recovery-table");
    // 3. The detail lines wrap (the table keeps its width) and 5. the pinned
    // Actions column covers no other column.
    layoutPinnedTable(table, problems);
    for (const small of table.querySelectorAll("tbody td:nth-child(3) small")) {
      layoutCut(small, problems, "a detail line");
      layoutInside(small, small.closest("td"), problems, "a detail line");
    }
    return problems;
  })()`,
  // 7. Stored copies.
  stored: `(() => {
    const table = document.querySelector("table.backup-stored-table");
    layoutReveal(table.closest(".panel"));
    const problems = [];
    const buttons = [...table.querySelectorAll("tbody td:last-child button")];
    if (!buttons.length) problems.push("no stored copy is listed");
    layoutPinnedTable(table, problems);
    for (const button of buttons) {
      layoutCut(button, problems, "a Restore button");
      // Its name and tooltip say which copy, from which destination.
      const row = button.closest("tr");
      const expected = ${JSON.stringify("__RESTORE_COPY__")}
        .replace("{0}", row.cells[0].textContent.replace("●", "").trim())
        .replace("{1}", row.querySelector(".backup-target-name").textContent.trim());
      if (button.getAttribute("aria-label") !== expected) problems.push("Restore is named " + JSON.stringify(button.getAttribute("aria-label")) + ", not " + JSON.stringify(expected));
      if (button.title !== expected) problems.push("Restore's tooltip is " + JSON.stringify(button.title) + ", not " + JSON.stringify(expected));
    }
    return problems;
  })()`,
  // 4. Data tools.
  data: `(() => {
    const panel = document.getElementById("backup-data-tools-panel");
    layoutReveal(panel);
    const problems = [];
    for (const card of panel.querySelectorAll(".data-tools-reference-card")) {
      const heading = card.querySelector(".backup-tool-heading");
      const title = heading.querySelector("strong");
      layoutCut(card, problems, "a Data tools card");
      layoutCut(heading, problems, "a Data tools heading");
      layoutCut(title, problems, "a Data tools title");
      layoutInside(title, heading, problems, "a Data tools title");
      layoutInside(heading, card, problems, "a Data tools heading");
    }
    return problems;
  })()`,
  // 6. The Audit page's health checks heading.
  audit: `(() => {
    const heading = document.querySelector("#view-audit .audit-health-panel-heading");
    layoutReveal(heading);
    const problems = [];
    const title = heading.querySelector(".audit-health-heading-copy strong");
    const run = heading.querySelector(".audit-health-run");
    layoutOverlap(title, run, problems, "the health checks heading and Run checks");
    layoutCut(title, problems, "the health checks heading");
    layoutCut(run, problems, "Run checks");
    layoutInside(run, heading, problems, "Run checks");
    layoutInside(heading.querySelector(".audit-health-heading-copy"), heading, problems, "the health checks heading");
    return problems;
  })()`,
};
const OLDER_LAYOUT_VIEWS = [
  ["destinations", "state.destinations.length > 0", ["preview", "routing"]],
  ["backups", "document.querySelector('#backup-recovery-table tr') && document.querySelector('#backup-data-tools-panel') && document.querySelector('#backup-stored-table td:last-child button')", ["recovery", "data", "stored"]],
  ["audit", "document.querySelector('.audit-health-card')", ["audit"]],
];

for (const language of ["en-GB", "de-DE"]) {
  test(`the older layout findings fit at 1440, 768 and 390 px in ${language}`, {timeout: 300000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const problems = [];
    const page = await webuiLows(binary, language, {transform: olderLayoutData});
    try {
      for (const [view, ready, checks] of OLDER_LAYOUT_VIEWS) {
        for (const check of checks) {
          await page.open(view, ready);
          await page.evaluate(LAYOUT_HELPERS);
          for (const width of LAYOUT_WIDTHS) {
            await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
            await sleep(500);
            const restoreCopy = language.startsWith("en") ? "Restore copy {0} from {1}" : searchCatalogue(language)["Restore copy {0} from {1}"];
            const found = await page.evaluate(OLDER_LAYOUT_CHECKS[check].replace(JSON.stringify("__RESTORE_COPY__"), JSON.stringify(restoreCopy || "")));
            for (const problem of found) problems.push(`${check} at ${width}px: ${problem}`);
            if (process.env.I18N_PAGES_SHOTS) {
              await sleep(300);
              const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
              writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${language}-older-layout-${check}-${width}.png`), Buffer.from(shot.data, "base64"));
            }
          }
        }
      }
      assert.deepEqual(page.errors, [], "no script errors");
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
  });
}

// A destination type has the name the
// Destinations page gives it everywhere (Delivery history details, Filtering,
// Audit details, search), and the generic fallback sources read as plain
// labels, in every language.
for (const language of SEARCH_LANGUAGES) {
  test(`destination types and generic sources have one name in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const label = (text) => catalogue[text] || text;
    const page = await webuiLows(binary, language, {});
    let result;
    try {
      await page.open("dashboard", "true");
      result = await page.evaluate(`(() => {
        byId("delivery-search").value = ${JSON.stringify(label("Generic webhook"))};
        const query = window.nowlertDeliveryQuery();
        return {
          type: outputTypeName("webhook"),
          audit: auditDetailShown("output_type", "webhook"),
          smtp: sourceName("generic"),
          http: sourceName("generic_http"),
          labels: query.label_output_type || [],
        };
      })()`);
    } finally {
      await page.close();
    }
    assert.equal(result.type, label("Generic webhook"));
    assert.equal(result.audit, label("Generic webhook"));
    assert.equal(result.smtp, label("Generic SMTP"));
    assert.equal(result.http, label("Generic HTTP"));
    assert.ok(result.labels.includes("webhook"), JSON.stringify(result.labels));
  });
}

// An Audit detail never shows a raw
// value: times, sizes and counts are formatted, fixed values have their
// translated names, route IDs and warnings are counted.
for (const language of SEARCH_LANGUAGES) {
  test(`audit detail values are readable in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const label = (text) => catalogue[text] || text;
    const page = await webuiLows(binary, language, {});
    let shown;
    try {
      await page.open("dashboard", "true");
      shown = await page.evaluate(`(() => Object.fromEntries([
        ["role", "application"], ["role", "admin"], ["reason", "destination_disabled"], ["reason", "target_changed"],
        ["code", "provider_unreachable"], ["code", "oauth_access_denied"], ["type", "local"], ["kind", "portable"],
        ["kind", "v1_yaml"], ["key", "regional"], ["key", "home_assistant"], ["namespace", "integration"],
        ["source", "*"], ["source", "home_assistant"], ["added_route_ids", ["r-1", "r-2"]], ["warnings", ["w"]],
        ["secret_files", 2], ["secret_files", "<redacted>"], ["size_bytes", 2048], ["completed_at", 1767225600],
      ].map(([key, value]) => [key + "=" + JSON.stringify(value), String(auditDetailShown(key, value))])))()`);
    } finally {
      await page.close();
    }
    assert.equal(shown['role="application"'], label("Application"));
    assert.equal(shown['role="admin"'], label("Administrator"));
    assert.equal(shown['reason="destination_disabled"'], label("Destination disabled"));
    assert.equal(shown['reason="target_changed"'], label("Delivery target changed"));
    assert.equal(shown['code="provider_unreachable"'], label("The mail provider could not be reached."));
    assert.equal(shown['code="oauth_access_denied"'], label("Mailbox authorization failed."));
    assert.equal(shown['type="local"'], label("Local"));
    assert.equal(shown['kind="portable"'], label("Portable configuration"));
    assert.equal(shown['kind="v1_yaml"'], label("YAML configuration (version 1)"));
    assert.equal(shown['key="regional"'], label("Regional settings"));
    assert.equal(shown['key="home_assistant"'], label("Home Assistant"));
    assert.equal(shown['namespace="integration"'], label("Integration settings"));
    assert.equal(shown['source="*"'], label("All sources"));
    assert.equal(shown['secret_files="<redacted>"'], label("Withheld"));
    assert.equal(shown["secret_files=2"], "2");
    for (const [entry, text] of Object.entries(shown)) {
      assert.doesNotMatch(text, /[a-z]+_[a-z_]+|<redacted>|^\d{6,}$|^\[|^r-1/, `${entry} shows ${text}`);
    }
    assert.match(shown['added_route_ids=["r-1","r-2"]'], /2/);
    assert.match(shown['warnings=["w"]'], /1/);
    assert.match(shown["size_bytes=2048"], /2[.,]0/);
    assert.notEqual(shown["completed_at=1767225600"], "1767225600");
  });
}

// The Audit search sends each fixed value
// whose shown name contains the search, under its own key; the values behind
// a count open as a list (route names, warning texts).
for (const language of SEARCH_LANGUAGES) {
  test(`audit value names are searchable and counted lists open in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const label = (text) => catalogue[text] || text;
    const page = await webuiLows(binary, language, {});
    let result;
    const searches = {
      reason: label("Destination disabled"),
      role: label("Application"),
      code: label("The mail provider could not be reached."),
      type: label("Local"),
      kind: label("YAML configuration (version 1)"),
      key: label("Regional settings"),
      source: label("All sources"),
      oauth: language.startsWith("de") ? "Autorisierung" : "authorization failed",
    };
    try {
      await page.open("dashboard", "true");
      result = await page.evaluate(`(() => {
        const queries = {};
        for (const [name, text] of Object.entries(${JSON.stringify(searches)})) {
          byId("audit-search").value = text;
          queries[name] = window.nowlertAuditQuery();
        }
        state.routes = [{ id: "r-1", name: "Disk alerts" }];
        return {
          queries,
          routes: auditDetailItems("added_route_ids", ["r-1", "r-gone"]),
          warnings: auditDetailItems("warnings", ["Lab: credential was intentionally not exported; destination will be imported disabled", "something new"]),
          none: auditDetailItems("usernames", ["d-1"]),
        };
      })()`);
    } finally {
      await page.close();
    }
    const {queries} = result;
    assert.ok(queries.reason.label_reason?.includes("destination_disabled"), JSON.stringify(queries.reason));
    assert.ok(queries.role.label_role?.includes("application"), JSON.stringify(queries.role));
    assert.ok(queries.code.label_code?.includes("provider_unreachable"), JSON.stringify(queries.code));
    assert.ok(queries.type.label_type?.includes("local"), JSON.stringify(queries.type));
    assert.ok(queries.kind.label_kind?.includes("v1_yaml"), JSON.stringify(queries.kind));
    assert.ok(queries.key.label_key?.includes("regional"), JSON.stringify(queries.key));
    assert.ok(queries.source.label_source?.includes("*"), JSON.stringify(queries.source));
    // A failed mailbox authorization is sent as the oauth_* marker only.
    assert.deepEqual(queries.oauth.label_code, ["oauth_*"], JSON.stringify(queries.oauth));
    // A role name does not send another key's value.
    assert.equal(queries.role.label_type, undefined, JSON.stringify(queries.role));
    assert.deepEqual(result.routes, ["Disk alerts", "r-gone"]);
    // The warning is one catalogued template, shown as a sentence.
    const warning = label("{0}: credential was intentionally not exported; destination will be imported disabled").replace("{0}", "Lab");
    assert.equal(result.warnings[0].replace(/[.。]$/u, ""), warning.replace(/[.。]$/u, ""));
    // A warning with no translation shows as the server wrote it.
    assert.equal(result.warnings[1].replace(/\.$/, "").toLowerCase(), "something new");
    assert.deepEqual(result.none, []);
  });
}

// A server message is shown as a
// translated sentence, never as the raw lower-case phrase; an import error
// keeps its numbered item, translated, and its own message as a sentence.
for (const language of SEARCH_LANGUAGES) {
  test(`server messages and import errors read as sentences in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const label = (text) => catalogue[text] || text;
    const page = await webuiLows(binary, language, {});
    let result;
    try {
      await page.open("dashboard", "true");
      result = await page.evaluate(`({
        duplicate: importIssueText({kind: "error", text: "destination 1: destination name already exists for this owner"}),
        reference: importIssueText({kind: "error", text: "destination 2: destination reference is duplicated"}),
        range: serverText("history range is invalid", "fallback"),
        identifier: serverText("webui.public_url must be an HTTPS URL", "fallback"),
        api: uiErrorMessage(new APIError(400, "history range is invalid"), "fallback"),
      })`);
    } finally {
      await page.close();
    }
    const sentence = (text) => {
      const capitalized = text[0].toLocaleUpperCase() + text.slice(1);
      return /[.!?…。！？]$/u.test(capitalized) ? capitalized : `${capitalized}.`;
    };
    const item = (number, text) => label("{0}: {1}").replace("{0}", label("Destination {0}").replace("{0}", number)).replace("{1}", text);
    assert.equal(result.duplicate, item("1", label("A destination with this name already exists. Choose another name.")));
    assert.equal(result.reference, item("2", sentence(label("destination reference is duplicated"))));
    assert.equal(result.range, sentence(label("history range is invalid")));
    assert.equal(result.api, result.range);
    if (language.startsWith("en")) {
      assert.equal(result.range, "History range is invalid.");
      assert.equal(result.reference, "Destination 2: Destination reference is duplicated.");
      // An identifier keeps its spelling.
      assert.equal(result.identifier, "webui.public_url must be an HTTPS URL.");
    }
  });
}

// Counted messages use the language's
// plural forms ("1 destination", "2 Ziele", "5 miejsc docelowych"), never
// "1 destinations" or "(s)".
for (const language of ["en-GB", "de-DE", "pl-PL"]) {
  test(`counted messages use plural forms in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const page = await webuiLows(binary, language, {});
    let result;
    try {
      await page.open("dashboard", "true");
      result = await page.evaluate(`({
        destinations: [1, 2, 5].map((count) => countText("{0} destination|{0} destinations", count)),
        health: ["1", "3", "5"].map((count) => serverDetailPart("{0} failed attempt in the last 24 hours|{0} failed attempts in the last 24 hours", [count])),
        imported: t("Imported {0} and {1}.", countText("{0} destination|{0} destinations", 1), countText("{0} route|{0} routes", 0)),
        removed: t("Removed {0}, {1} and {2}.", countText("{0} delivery record|{0} delivery records", 1), countText("{0} audit record|{0} audit records", 2), countText("{0} backup run record|{0} backup run records", 5)),
      })`);
    } finally {
      await page.close();
    }
    const forms = (key) => (catalogue[key] || key).split("|");
    const [one, other, third] = forms("{0} destination|{0} destinations");
    assert.deepEqual(result.destinations, [one.replace("{0}", "1"), other.replace("{0}", "2"), (third || other).replace("{0}", "5")]);
    const attempts = forms("{0} failed attempt in the last 24 hours|{0} failed attempts in the last 24 hours");
    // A health detail part is one line of a list, not a sentence.
    assert.equal(result.health[0], attempts[0].replace("{0}", "1"));
    assert.equal(result.health[1], attempts[1].replace("{0}", "3"));
    for (const text of [...result.destinations, ...result.health, result.imported, result.removed]) {
      assert.ok(!/\((?:s|es)\)/.test(text) && !text.includes("|"), text);
    }
    if (language === "en-GB") {
      assert.deepEqual(result.destinations, ["1 destination", "2 destinations", "5 destinations"]);
      assert.equal(result.imported, "Imported 1 destination and 0 routes.");
      assert.equal(result.removed, "Removed 1 delivery record, 2 audit records and 5 backup run records.");
    }
    if (language === "pl-PL") assert.equal(result.destinations[2], "5 miejsc docelowych");
  });
}

// The Audit log never shows a raw action code
// (destination.update, health.check): each row and its details show the
// catalogued, translated label.
for (const language of SEARCH_LANGUAGES) {
  test(`the Audit log shows action labels, never raw codes, in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const now = Math.floor(Date.now() / 1000);
    const events = ["destination.update", "health.check", "filter.destination.disable"].map((action, index) => ({
      id: 700 + index, actor_username: "administrator", action, resource_type: "destination",
      resource_id: "d".repeat(32), outcome: "success", created_at: now - index, details: {},
    }));
    const handle = (request, url, response) => {
      if (request.method !== "GET" || !url.pathname.startsWith("/api/v2/audit-events/page")) return false;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({audit_events: events, pagination: {page: 1, page_size: 25, total: 3, total_pages: 1},
        filter_options: {actions: events.map((item) => item.action), outcomes: ["success"]}}));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    let text;
    try {
      await page.open("audit", `document.querySelectorAll(".audit-log-row").length === 3`);
      await page.evaluate(`document.querySelector(".audit-log-row").click()`);
      await new Promise((resolve) => setTimeout(resolve, 600));
      text = await page.evaluate(`document.querySelector("#view-audit").innerText`);
    } finally {
      await page.close();
    }
    for (const code of ["destination.update", "health.check", "filter.destination.disable"]) {
      assert.ok(!text.includes(code), `${code} shown`);
    }
    const label = catalogue["Destination · Update"] || "Destination · Update";
    assert.ok(text.includes(label), label);
  });
}

// On the real Audit page the Related tab names the
// resource type, and the Details tab shows a route's destinations as a count
// with their list, the mailbox provider by name and the housekeeping period
// as a translated date, never a raw value.
for (const language of SEARCH_LANGUAGES) {
  test(`the Audit detail tabs show no raw value on the page in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const label = (text) => catalogue[text] || text;
    const now = Math.floor(Date.now() / 1000);
    const events = [
      {action: "route.create", resource_type: "route", details: {source: "home_assistant", destination_ids: ["d-gone-1", "d-gone-2"]}},
      {action: "email.mailbox.sync", resource_type: "email_mailbox", details: {provider: "imap", code: "provider_unreachable"}},
      {action: "housekeeping.run", resource_type: "platform_state", details: {period: "daily:2026-12-06", deliveries_deleted: 3}},
      // Routes that still exist by name (the server
      // names them), a deleted one by its ID.
      {action: "destination.routes_update", resource_type: "destination",
        details: {added_route_ids: ["r-a"], removed_route_ids: ["r-b", "r-gone"]},
        route_names: {"r-a": "Disk alerts", "r-b": "Nightly backups"}},
      // A deleted user's event kept its actor; the Related tab shows
      // the kept ID with the name, as the Overview does.
      {action: "destination.update", resource_type: "destination", actor_username: null, actor_user_id: null,
        details: {actor_user_id: "f".repeat(32), actor_username: "leaver", name: "Lab"}},
    ].map((item, index) => ({
      id: 800 + index, actor_username: "administrator", resource_id: "r".repeat(32), outcome: "success",
      created_at: now - index, ...item,
    }));
    const handle = (request, url, response) => {
      if (request.method !== "GET" || !url.pathname.startsWith("/api/v2/audit-events/page")) return false;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({audit_events: events, pagination: {page: 1, page_size: 25, total: events.length, total_pages: 1},
        filter_options: {actions: events.map((item) => item.action), outcomes: ["success"]}}));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    const shown = [];
    let stored;
    try {
      await page.open("audit", `document.querySelectorAll(".audit-log-row").length === 5`);
      for (let index = 0; index < 5; index += 1) {
        const tabs = {};
        for (const tab of ["related", "details"]) {
          tabs[tab] = await page.evaluate(`(async () => {
            document.querySelectorAll(".audit-log-row")[${index}].click();
            await new Promise((resolve) => setTimeout(resolve, 300));
            document.querySelector('#view-audit .audit-log-detail-tabs button[data-tab="${tab}"]').click();
            await new Promise((resolve) => setTimeout(resolve, 400));
            const body = document.querySelector("#audit-log-detail-body");
            body.querySelectorAll("details").forEach((node) => { node.open = true; });
            return {
              text: body.innerText,
              list: [...body.querySelectorAll("details li")].map((node) => node.textContent),
            };
          })()`);
        }
        shown.push(tabs);
      }
      // Without a server name, a stored (actual) route is still named.
      stored = await page.evaluate(`(() => {
        state.actualRoutes = [{ id: "actual-1", name: "Stored route" }];
        return auditDetailItems("removed_route_ids", ["actual-1", "gone-1"], {});
      })()`);
    } finally {
      await page.close();
    }
    const [route, mailbox, housekeeping, routesUpdate, leaver] = shown;
    assert.ok(leaver.related.text.includes("f".repeat(32)), leaver.related.text);
    assert.ok(leaver.related.text.includes(label("Deleted user ({0})").replace("{0}", "leaver")), leaver.related.text);
    assert.ok(!leaver.details.text.includes("leaver"), leaver.details.text);
    assert.deepEqual(routesUpdate.details.list, ["Disk alerts", "Nightly backups", "r-gone"]);
    assert.deepEqual(stored, ["Stored route", "gone-1"]);
    assert.ok(route.related.text.includes(label("Route")), route.related.text);
    assert.ok(mailbox.related.text.includes(label("Mailbox")), mailbox.related.text);
    assert.ok(housekeeping.related.text.includes(label("Platform state")), housekeeping.related.text);
    for (const raw of ["email_mailbox", "platform_state", "route\n"]) {
      assert.ok(!shown.some((tabs) => tabs.related.text.includes(raw)), raw);
    }
    assert.ok(route.details.text.includes(label("Home Assistant")), route.details.text);
    assert.ok(!route.details.text.includes('["'), route.details.text);
    assert.deepEqual(route.details.list, ["d-gone-1", "d-gone-2"]);
    assert.ok(mailbox.details.text.includes(label("IMAP / IMAPS")), mailbox.details.text);
    assert.ok(!/\bimap\b/.test(mailbox.details.text), mailbox.details.text);
    assert.ok(!housekeeping.details.text.includes("daily:"), housekeeping.details.text);
    assert.ok(housekeeping.details.text.includes(label("Daily run on {0}").split("{0}")[0].trim()), housekeeping.details.text);
  });
}

// Every Audit list cell stays inside its own
// column. All 100 actions and every resource type are shown in all 19
// languages at 1440, 768 and 390px; long words ("Wiederherstellungscodes",
// "Sähköpostihälytykset", "Overdraagbaarheid") wrap inside their cell and
// never run into the next column.
const AUDIT_LIST_LANGUAGES = ["en-GB", "cs-CZ", "da-DK", "de-DE", "el-GR", "es-ES", "fi-FI", "fr-FR", "it-IT", "ja-JP",
  "nb-NO", "nl-NL", "pl-PL", "pt-PT", "ro-RO", "ru-RU", "sv-SE", "tr-TR", "uk-UA", "zh-CN"];
const AUDIT_RESOURCE_TYPES = ["api_token", "application", "backup", "backup_target", "configuration", "destination",
  "destination_filter", "email_group", "email_mailbox", "email_message", "email_rule", "event", "filter", "input",
  "integration", "platform", "platform_state", "route", "secret", "session", "settings", "state_backup", "token", "user"];
for (const language of AUDIT_LIST_LANGUAGES) {
  test(`every Audit list cell stays in its column in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const now = Math.floor(Date.now() / 1000);
    const actions = auditActions().sort();
    const count = Math.max(actions.length, AUDIT_RESOURCE_TYPES.length);
    const events = Array.from({length: count}, (_value, index) => ({
      id: 9000 + index, actor_username: "administrator", action: actions[index % actions.length],
      resource_type: AUDIT_RESOURCE_TYPES[index % AUDIT_RESOURCE_TYPES.length],
      resource_id: "r".repeat(32), outcome: ["success", "failed", "warning", "denied"][index % 4], created_at: now - index, details: {},
    }));
    const handle = (request, url, response) => {
      if (request.method !== "GET" || !url.pathname.startsWith("/api/v2/audit-events/page")) return false;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({audit_events: events, pagination: {page: 1, page_size: 500, total: events.length, total_pages: 1},
        filter_options: {actions, outcomes: ["success", "failed", "warning", "denied"], resource_types: AUDIT_RESOURCE_TYPES}}));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    const problems = [];
    try {
      await page.open("audit", `document.querySelectorAll(".audit-log-row").length === ${events.length}`);
      for (const width of [1440, 768, 390]) {
        await pageSweep(page, width);
        await sleep(300);
        const found = await page.evaluate(`(() => {
          const out = [];
          for (const row of document.querySelectorAll("#view-audit .audit-log-row")) {
            const cells = [...row.children].filter((cell) => cell.getClientRects().length);
            const boxes = cells.map((cell) => cell.getBoundingClientRect());
            // The columns fit the list: no cell is pushed past the row.
            const edge = row.getBoundingClientRect().right;
            cells.forEach((cell, index) => {
              const box = boxes[index];
              if (box.right > edge + 0.5) out.push((cell.textContent.trim() || cell.className) + " is past the list's edge");
              const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
              while (walker.nextNode()) {
                const node = walker.currentNode;
                if (!node.textContent.trim()) continue;
                // Text cut with an ellipsis (an account name) is clipped to
                // its element: that element must stay in the cell.
                const clipped = node.parentElement;
                const style = getComputedStyle(clipped);
                const rects = style.textOverflow === "ellipsis" && style.overflow === "hidden"
                  ? [clipped.getBoundingClientRect()]
                  : (() => { const range = document.createRange(); range.selectNodeContents(node); return [...range.getClientRects()]; })();
                for (const rect of rects) {
                  if (rect.width && (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)) {
                    out.push(node.textContent.trim() + " leaves its cell (" + (cell.className || cell.tagName) + ")");
                  }
                }
              }
              // No two cells on the same line overlap.
              boxes.forEach((other, otherIndex) => {
                if (otherIndex <= index) return;
                const sameLine = other.top < box.bottom - 1 && other.bottom > box.top + 1;
                if (sameLine && other.left < box.right - 0.5 && other.right > box.left + 0.5) {
                  out.push((cell.textContent.trim() || cell.className) + " overlaps " + (cells[otherIndex].textContent.trim() || cells[otherIndex].className));
                }
              });
            });
          }
          return [...new Set(out)];
        })()`);
        for (const item of found) problems.push(`${width}px: ${item}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
  });
}

// While a page of audit events loads, the previous rows stay and a
// "Refreshing…" status says so; it goes when the page arrives. The status is
// always in the page, empty and visually hidden when
// idle, and a load shorter than 300 ms never shows or announces it.
for (const language of ["en-GB", "de-DE"]) {
  test(`the Audit list says it is refreshing while a page loads in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const now = Math.floor(Date.now() / 1000);
    const events = ["destination.update", "health.check"].map((action, index) => ({
      id: 700 + index, actor_username: "administrator", action, resource_type: "destination",
      resource_id: "d".repeat(32), outcome: "success", created_at: now - index, details: {},
    }));
    let delay = 0;
    const handle = (request, url, response) => {
      if (request.method !== "GET" || !url.pathname.startsWith("/api/v2/audit-events/page")) return false;
      setTimeout(() => {
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify({audit_events: events, pagination: {page: 1, page_size: 25, total: 2, total_pages: 1},
          filter_options: {actions: events.map((item) => item.action), outcomes: ["success"]}}));
      }, delay);
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    const read = `(() => { const node = document.getElementById("audit-log-refreshing"); const box = node?.getBoundingClientRect();
      return {
      present: Boolean(node), live: node?.getAttribute("aria-live") || "",
      shown: Boolean(node && box.width > 2 && box.height > 2), text: node?.textContent || "",
      busy: document.getElementById("audit-log-list")?.getAttribute("aria-busy"),
      rows: document.querySelectorAll(".audit-log-row").length }; })()`;
    let idle;
    let quick;
    let loading;
    let after;
    try {
      await page.open("audit", `document.querySelectorAll(".audit-log-row").length === 2`);
      idle = await page.evaluate(read);
      // A load under 300 ms: never shown, never announced.
      delay = 50;
      quick = await page.evaluate(`(async () => {
        const seen = [];
        const node = document.getElementById("audit-log-refreshing");
        const watcher = new MutationObserver(() => seen.push(node.textContent));
        watcher.observe(node, {childList: true, characterData: true, subtree: true});
        await qaLoadAuditPage(1);
        await new Promise((resolve) => setTimeout(resolve, 500));
        watcher.disconnect();
        return seen.filter(Boolean);
      })()`);
      delay = 2500;
      await page.evaluate(`void qaLoadAuditPage(1)`);
      await sleep(800);
      loading = await page.evaluate(read);
      await sleep(3000);
      after = await page.evaluate(read);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    const refreshing = catalogue["Refreshing…"] || "Refreshing…";
    assert.deepEqual(idle, {present: true, live: "polite", shown: false, text: "", busy: "false", rows: 2});
    assert.deepEqual(quick, []);
    assert.deepEqual(loading, {present: true, live: "polite", shown: true, text: refreshing, busy: "true", rows: 2});
    assert.deepEqual(after, {present: true, live: "polite", shown: false, text: "", busy: "false", rows: 2});
  });
}

// A page of audit events that cannot be loaded
// says why when the reason is known (the database stayed busy, Nowlert did
// not answer in time), in the reader's language; any other failure keeps
// "Audit page could not be loaded.".
for (const language of ["en-GB", "de-DE"]) {
  test(`an Audit page error says why in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const say = (text) => catalogue[text] || text;
    let answer = "ok";
    const handle = (request, url, response) => {
      if (request.method !== "GET" || !url.pathname.startsWith("/api/v2/audit-events/page") || answer === "ok") return false;
      if (answer === "busy") {
        response.writeHead(503, {"Content-Type": "application/json", "Retry-After": "1"});
        response.end(JSON.stringify({error: "database is busy", code: "database_busy"}));
      } else {
        response.writeHead(500, {"Content-Type": "application/json"});
        response.end(JSON.stringify({error: "internal detail /srv/state/nowlert.db", code: "internal_error"}));
      }
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    const shown = (setup) => page.evaluate(`(async () => {
      document.querySelectorAll("#toast-region .toast").forEach((node) => node.remove());
      ${setup}
      await qaLoadAuditPage(1);
      return [...document.querySelectorAll("#toast-region .toast")].map((node) => node.textContent.trim());
    })()`);
    let busy;
    let timeout;
    let other;
    try {
      await page.open("audit", `document.getElementById("audit-log-list") !== null`);
      answer = "busy";
      busy = await shown("");
      answer = "other";
      other = await shown("");
      answer = "ok";
      // The 60-second timeout itself, without waiting for it.
      timeout = await shown(`const real = qaFetchAuditPage;
        qaFetchAuditPage = async () => { qaFetchAuditPage = real; throw new APIError(0, "", "/audit-events/page", "timeout"); };`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(busy, [say("Nowlert is busy right now. Try again in a moment.")]);
    assert.deepEqual(timeout, [say("Nowlert did not answer in time. Try again.")]);
    assert.deepEqual(other, [say("Audit page could not be loaded.")]);
    if (language === "de-DE") assert.notEqual(busy[0], "Nowlert is busy right now. Try again in a moment.");
  });
}

// While a shortened retention is removed over
// several runs, Settings › Housekeeping says so with how many old records are
// left, in the reader's language; once none are left it is the usual text.
for (const language of ["en-GB", "de-DE"]) {
  test(`Housekeeping says old records are still being removed in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    let left = 473995;
    const handle = (request, url, response) => {
      if (request.method !== "GET" || url.pathname !== "/api/v2/housekeeping") return false;
      const body = structuredClone(STUB["/api/v2/housekeeping"].body);
      body.status.cleanup = {rows_left: left, in_progress: left > 0};
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(body));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    const read = `({title: byId("housekeeping-status-title").textContent, text: byId("housekeeping-status-description").textContent})`;
    let busy;
    let done;
    try {
      await page.open("settings", `document.getElementById("housekeeping-status-title")?.textContent`);
      busy = await page.evaluate(read);
      left = 0;
      done = await page.evaluate(`(async () => { const response = await request("/housekeeping"); state.housekeepingStatus = response.status; renderHousekeepingSettings(); return ${read}; })()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    const say = (text) => catalogue[text] || text;
    const number = new Intl.NumberFormat(language).format(473995);
    assert.equal(busy.title, say("Housekeeping is removing old records"));
    assert.ok(busy.text.includes(number), busy.text);
    if (language === "de-DE") assert.ok(busy.text.includes("Aufbewahrungsdauer"), busy.text);
    else assert.ok(busy.text.includes("still being removed"), busy.text);
    assert.equal(done.title, say("Housekeeping is enabled"));
    assert.equal(done.text, say("Automatic clean-up will run daily and remove records older than your configured retention periods."));
  });
}

// A housekeeping run that used its budget is
// "partial" in the Audit log, in the list and in the details alike, with its
// own badge, in the reader's language.
for (const language of ["en-GB", "de-DE"]) {
  test(`a partial housekeeping run is shown as partial in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const now = Math.floor(Date.now() / 1000);
    const events = [{
      id: 901, actor_username: null, action: "housekeeping.run", resource_type: "platform", resource_id: null,
      outcome: "partial", created_at: now - 60,
      details: {period: "continue:2026-12-09T03:1", outcome: "partial", audit_deleted: 10021},
    }, {
      // Any other "partial" (a restore stopped partway) is
      // not the neutral housekeeping tone.
      id: 900, actor_username: "administrator", action: "state.backup.restore_acknowledged", resource_type: "platform",
      resource_id: null, outcome: "partial", created_at: now - 120, details: {},
    }];
    const handle = (request, url, response) => {
      if (request.method !== "GET" || !url.pathname.startsWith("/api/v2/audit-events/page")) return false;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({audit_events: events, pagination: {page: 1, page_size: 25, total: 1, total_pages: 1},
        filter_options: {actions: ["housekeeping.run", "state.backup.restore_acknowledged"], outcomes: ["partial"]}}));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    let row;
    let other;
    let detail;
    try {
      await page.open("audit", `document.querySelectorAll(".audit-log-row").length === 2`);
      [row, other] = await page.evaluate(`[...document.querySelectorAll(".audit-log-row .badge")].map((node) =>
        ({text: node.textContent.trim(), partial: node.classList.contains("partial"), warning: node.classList.contains("warning")}))`);
      await page.evaluate(`document.querySelector(".audit-log-row").click()`);
      detail = await page.evaluate(`(async () => {
        for (let tries = 0; tries < 100; tries += 1) {
          const node = document.querySelector("#view-audit .audit-refine-tone.partial");
          if (node) return node.textContent.trim();
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return null;
      })()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    const partial = catalogue["Partial"] || "Partial";
    assert.equal(row.partial, true, JSON.stringify(row));
    assert.deepEqual([other.partial, other.warning], [false, true], JSON.stringify(other));
    assert.equal(row.text.toLowerCase(), partial.toLowerCase());
    assert.equal(detail.toLowerCase(), partial.toLowerCase());
    if (language === "de-DE") assert.equal(partial, "Teilweise");
  });
}

// One event with a 60-character unbroken username and an
// equally long details.destination widens no column at 1440px, and nothing
// leaves its cell or the detail panel.
test("a 60-character username widens no Audit column", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const long = "u".repeat(60);
  const now = Math.floor(Date.now() / 1000);
  const events = [
    {id: 1, actor_username: "administrator", action: "destination.update", details: {}},
    {id: 2, actor_username: long, action: "destination.update", details: {destination: "d".repeat(60)}},
    {id: 3, actor_username: "administrator", action: "health.check", details: {}},
  ].map((item, index) => ({resource_type: "destination", resource_id: "r".repeat(32), outcome: "success", created_at: now - index, ...item}));
  const handle = (request, url, response) => {
    if (request.method !== "GET" || !url.pathname.startsWith("/api/v2/audit-events/page")) return false;
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify({audit_events: events, pagination: {page: 1, page_size: 25, total: 3, total_pages: 1},
      filter_options: {actions: ["destination.update", "health.check"], outcomes: ["success"]}}));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  let found;
  try {
    await page.open("audit", `document.querySelectorAll(".audit-log-row").length === 3`);
    await pageSweep(page, 1440);
    await sleep(300);
    found = await page.evaluate(`(async () => {
      const rows = [...document.querySelectorAll("#view-audit .audit-log-row")];
      const edges = (row) => [...row.children].filter((cell) => cell.getClientRects().length).map((cell) => {
        const box = cell.getBoundingClientRect();
        return [Math.round(box.left), Math.round(box.right)];
      });
      const out = [];
      const longRow = rows.find((row) => row.textContent.includes("${long}"));
      const normal = rows.find((row) => row !== longRow);
      if (JSON.stringify(edges(longRow)) !== JSON.stringify(edges(normal))) out.push("columns differ: " + JSON.stringify(edges(longRow)) + " vs " + JSON.stringify(edges(normal)));
      for (const cell of longRow.children) {
        const box = cell.getBoundingClientRect();
        // A name cut with an ellipsis is clipped to its element.
        const clipped = [...cell.querySelectorAll("*")].filter((node) => getComputedStyle(node).textOverflow === "ellipsis" && getComputedStyle(node).overflow === "hidden");
        const rects = [];
        for (const node of clipped) rects.push(node.getBoundingClientRect());
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          if (clipped.some((node) => node.contains(walker.currentNode))) continue;
          const range = document.createRange();
          range.selectNodeContents(walker.currentNode);
          rects.push(...range.getClientRects());
        }
        for (const rect of rects) if (rect.width && rect.right > box.right + 0.5) out.push("text leaves " + cell.className);
      }
      longRow.click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      document.querySelector('#view-audit .audit-log-detail-tabs button[data-tab="details"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const panel = document.getElementById("audit-log-detail");
      if (panel.scrollWidth > panel.clientWidth + 1) out.push("detail panel scrolls sideways by " + (panel.scrollWidth - panel.clientWidth));
      for (const node of panel.querySelectorAll("strong, span, small")) {
        const box = panel.getBoundingClientRect();
        const rect = node.getBoundingClientRect();
        if (rect.width && rect.right > box.right + 0.5) out.push((node.textContent || "").slice(0, 20) + " leaves the detail panel");
      }
      return {out, showsDestination: panel.textContent.includes("${"d".repeat(60)}")};
    })()`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.deepEqual(found.out, []);
  assert.ok(found.showsDestination);
});

// A search over a very
// large log takes a few seconds. For all of it the page shows "Refreshing…"
// over the previous rows (dimmed), never an empty state or stale rows
// without the status, and the results replace them when they arrive.
for (const language of ["en-GB", "de-DE"]) {
  test(`a slow Audit search keeps the rows and shows Refreshing… until it answers in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const now = Math.floor(Date.now() / 1000);
    const event = (id, action) => ({id, actor_username: "administrator", action, resource_type: "destination",
      resource_id: "d".repeat(32), outcome: "success", created_at: now - id, details: {}});
    const handle = (request, url, response) => {
      if (request.method !== "GET" || !url.pathname.startsWith("/api/v2/audit-events/page")) return false;
      const searching = Boolean(url.searchParams.get("search"));
      const events = searching ? [event(9, "health.check")] : [event(1, "destination.update"), event(2, "destination.create")];
      setTimeout(() => {
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify({audit_events: events, pagination: {page: 1, page_size: 25, total: events.length, total_pages: 1},
          filter_options: {actions: ["destination.update", "destination.create", "health.check"], outcomes: ["success"]}}));
      }, searching ? 4000 : 0);
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    const read = `(() => ({
      rows: document.querySelectorAll("#view-audit .audit-log-row").length,
      empty: Boolean(document.querySelector("#view-audit .audit-log-empty")),
      status: document.getElementById("audit-log-refreshing")?.textContent || "",
      busy: document.getElementById("audit-log-list")?.getAttribute("aria-busy"),
    }))()`;
    const seen = [];
    let after;
    try {
      await page.open("audit", `document.querySelectorAll(".audit-log-row").length === 2`);
      await page.evaluate(`(() => {
        const input = document.getElementById("audit-search");
        input.value = "health";
        input.dispatchEvent(new Event("input", {bubbles: true}));
      })()`);
      // Sampled every 250 ms while the search runs (300 ms debounce + 4 s).
      for (let index = 0; index < 14; index += 1) {
        await sleep(250);
        seen.push(await page.evaluate(read));
      }
      await sleep(1500);
      after = await page.evaluate(read);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    const refreshing = catalogue["Refreshing…"] || "Refreshing…";
    for (const [index, sample] of seen.entries()) {
      assert.equal(sample.empty, false, `sample ${index}: an empty state while searching`);
      assert.equal(sample.rows, 2, `sample ${index}: the previous rows stay until the answer`);
      // After the debounce and the 300 ms delay the status shows, and stays.
      if (index >= 3) assert.deepEqual({status: sample.status, busy: sample.busy}, {status: refreshing, busy: "true"}, `sample ${index}`);
    }
    assert.deepEqual(after, {rows: 1, empty: false, status: "", busy: "false"});
  });
}

// Opening the Audit log asked for the seven-day page twice and
// the summary three times. It asks once each; the automatic health check on
// open does not reload them (Run checks still does).
test("opening the Audit log requests the page and the summary once each", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const seen = [];
  const handle = (request, url) => {
    if (url.pathname.startsWith("/api/v2/audit-events") || url.pathname === "/api/v2/health-checks") seen.push(url.pathname + url.search);
    return false;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  try {
    await page.open("audit", "document.querySelector('.audit-log-row')");
    await sleep(3000);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  const pages = seen.filter((item) => item.startsWith("/api/v2/audit-events/page/") && !item.includes("category=account"));
  const summaries = seen.filter((item) => item === "/api/v2/audit-events/summary");
  assert.equal(pages.length, 1, seen.join("\n"));
  assert.equal(summaries.length, 1, seen.join("\n"));
  assert.ok(seen.filter((item) => item === "/api/v2/health-checks").length <= 1, seen.join("\n"));
});

// The Audit summary is kept briefly, but never past a
// saved change or past a newer event in the list.
test("a saved change and a newer event each refetch the Audit summary once", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const now = Math.floor(Date.now() / 1000);
  let newestInSummary = 802;
  let topEvent = 802;
  const summaries = [];
  const handle = (request, url, response) => {
    if (request.method === "PATCH" && url.pathname.startsWith("/api/v2/destinations/")) {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({destination: {id: "d".repeat(32), name: "Lab"}}));
      return true;
    }
    if (url.pathname === "/api/v2/audit-events/summary") {
      summaries.push(Date.now());
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({summary: {total: 3, current: {success: 3, warning: 0, failed: 0, other: 0},
        previous: {success: 0, warning: 0, failed: 0, other: 0}, newest_id: newestInSummary}}));
      return true;
    }
    if (url.pathname.startsWith("/api/v2/audit-events/page")) {
      const events = [topEvent, 801, 800].map((id) => ({id, actor_username: "administrator", action: "destination.update",
        resource_type: "destination", resource_id: "d".repeat(32), outcome: "success", created_at: now - (900 - id), details: {}}));
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({audit_events: events, pagination: {page: 1, page_size: 25, total: 3, total_pages: 1},
        filter_options: {actions: ["destination.update"], outcomes: ["success"]}}));
      return true;
    }
    return false;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const counts = {};
  try {
    await page.open("audit", "document.querySelector('.audit-log-row')");
    await sleep(1500);
    counts.opened = summaries.length;
    // A saved change elsewhere (the destination editor's PATCH).
    await page.evaluate(`(async () => { navigate("destinations"); await request("/destinations/${"d".repeat(32)}", {method: "PATCH", body: {name: "Lab"}}); })()`);
    await sleep(500);
    await page.evaluate(`navigate("audit")`);
    await sleep(1500);
    counts.afterChange = summaries.length;
    // Back again without a change: the kept summary is used.
    await page.evaluate(`navigate("destinations")`);
    await sleep(300);
    await page.evaluate(`navigate("audit")`);
    await sleep(1500);
    counts.again = summaries.length;
    // Another user's new event: the list shows an event newer than the
    // summary counted, so the summary is fetched once more, then kept.
    topEvent = 803;
    await page.evaluate(`qaLoadAuditPage(1)`);
    await sleep(1500);
    counts.newerEvent = summaries.length;
    newestInSummary = 803;
    await page.evaluate(`navigate("destinations")`);
    await sleep(300);
    await page.evaluate(`navigate("audit")`);
    await sleep(1500);
    counts.settled = summaries.length;
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(counts.opened, 1, JSON.stringify(counts));
  assert.equal(counts.afterChange, 2, JSON.stringify(counts));
  assert.equal(counts.again, 2, JSON.stringify(counts));
  assert.equal(counts.newerEvent, 3, JSON.stringify(counts));
  assert.ok(counts.settled <= 4, JSON.stringify(counts));
});

// The Dashboard feed and the Audit log share one summary
// request. A page that shows no summary asks for none; the Dashboard asks
// once; the Audit log opened after it uses the same summary.
test("the Dashboard and the Audit log share one summary request", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const summaries = [];
  const handle = (request, url) => {
    if (url.pathname === "/api/v2/audit-events/summary") summaries.push(Date.now());
    return false;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const counts = {};
  try {
    await page.open("destinations", "document.querySelector('#view-destinations')");
    await sleep(1500);
    counts.destinations = summaries.length;
    await page.evaluate(`navigate("dashboard")`);
    await sleep(1500);
    counts.dashboard = summaries.length;
    await page.evaluate(`navigate("audit")`);
    await sleep(1500);
    counts.audit = summaries.length;
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.deepEqual(counts, {destinations: 0, dashboard: 1, audit: 1});
});

// After a saved change the Dashboard paints the fresh
// audit totals, never the ones from before the change.
test("the Dashboard never paints audit totals from before a change", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  let failed = 1;
  const handle = (request, url, response) => {
    if (request.method === "PATCH" && url.pathname.startsWith("/api/v2/destinations/")) {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({destination: {id: "d".repeat(32)}}));
      return true;
    }
    if (url.pathname === "/api/v2/audit-events/summary") {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({summary: {total: 9, current: {success: 0, warning: 0, failed, other: 0},
        previous: {success: 0, warning: 0, failed: 0, other: 0}, newest_id: 1}}));
      return true;
    }
    return false;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const read = `document.getElementById("ops-config-audit")?.textContent || ""`;
  const seen = {};
  try {
    await page.open("dashboard", `document.getElementById("ops-config-audit")?.textContent === "1"`);
    seen.before = await page.evaluate(read);
    failed = 5;
    await page.evaluate(`(async () => { navigate("destinations"); await request("/destinations/${"d".repeat(32)}", {method: "PATCH", body: {name: "Lab"}}); navigate("dashboard"); })()`);
    seen.firstPaint = await page.evaluate(read);
    await sleep(1500);
    seen.after = await page.evaluate(read);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(seen.before, "1");
  assert.notEqual(seen.firstPaint, "1", JSON.stringify(seen));
  assert.equal(seen.after, "5", JSON.stringify(seen));
});

// The dashboard counts audit issues as the Audit log does
// (failed and warning events of the last seven days, /audit-events/summary),
// in its System Health row and its Workspace Summary card alike.
for (const language of SEARCH_LANGUAGES) {
  test(`the dashboard's audit counts match the Audit log in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const now = Math.floor(Date.now() / 1000);
    const failed = Array.from({length: 9}, (_, index) => ({id: 800 + index, action: "destination.update", resource_type: "destination", outcome: "failed", created_at: now - index, details: {}}));
    const handle = (request, url, response) => {
      if (request.method !== "GET") return false;
      const answer = (body) => { response.writeHead(200, {"Content-Type": "application/json"}); response.end(JSON.stringify(body)); return true; };
      if (url.pathname === "/api/v2/audit-events/summary") {
        return answer({summary: {total: 40, current: {success: 30, warning: 2, failed: 3, other: 0}, previous: {success: 5, warning: 0, failed: 0, other: 0}}});
      }
      if (url.pathname.startsWith("/api/v2/audit-events/page")) {
        return answer({audit_events: failed, pagination: {page: 1, page_size: 25, total: 9, total_pages: 1}, filter_options: {actions: [], outcomes: []}});
      }
      return false;
    };
    const page = await webuiLows(binary, language, {handle});
    let result;
    try {
      await page.open("dashboard", `Boolean(document.querySelector("#ops-config-audit") && document.querySelector("#ops-config-audit").dataset.count === "5")`);
      result = await page.evaluate(`({
        card: document.querySelector("#ops-config-audit")?.dataset.count,
        health: document.querySelector("#dashboard-system-health")?.innerText || "",
      })`);
    } finally {
      await page.close();
    }
    const forms = (catalogue["{0} recorded issue in the last 7 days|{0} recorded issues in the last 7 days"]
      || "{0} recorded issue in the last 7 days|{0} recorded issues in the last 7 days").split("|");
    assert.equal(result.card, "5");
    assert.ok(result.health.includes(forms[forms.length - 1].replace("{0}", "5")), result.health);
  });
}

// Saving the editor without a change sends back
// exactly what it read: the name, settings and enabled state as they are and
// the routes as stored (actual_route_ids), which the server compares with
// the stored links, so it records nothing (tests/test_destination_save_audit_noise.py).
test("an unchanged editor save sends back what it read", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const session = STUB["/api/v2/session"].body.user;
  const base = structuredClone(STUB["/api/v2/destinations"].body.destinations.find((item) => item.output_type === "webhook"));
  // As the server sends them: the selector's representative routes
  // (route_ids) and the stored ones (actual_route_ids) differ.
  const actual = [...base.actual_route_ids];
  const owned = {...base, id: "e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5", name: "Unchanged webhook", owner_user_id: session.id,
    owner_username: session.username, owned: true, can_edit_destination: true, enabled: true, shared: false,
    secret_configured: true, settings: {message_style: "modern"}, route_ids: [...base.route_ids], actual_route_ids: actual,
    webhook_transport: {state: "standard", warnings: []}};
  const writes = [];
  const handle = (request, url, response) => {
    if (url.pathname === "/api/v2/destinations" && request.method === "GET") {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({...STUB["/api/v2/destinations"].body, destinations: [owned]}));
      return true;
    }
    if (url.pathname !== `/api/v2/destinations/${owned.id}` || request.method === "GET") return false;
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      writes.push({method: request.method, body: JSON.parse(raw || "{}")});
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({destination: owned}));
    });
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  try {
    await page.open("destinations", `state.destinations.some((item) => item.id === "${owned.id}")`);
    await page.evaluate(`(async () => {
      document.querySelector('.resource-card[data-destination-id="${owned.id}"] [data-action="edit-destination"]').click();
      for (let tries = 0; tries < 40 && !document.getElementById("destination-dialog").open; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      document.getElementById("destination-submit").click();
      for (let tries = 0; tries < 40 && document.getElementById("destination-dialog").open; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    })()`);
  } finally {
    await page.close();
  }
  const patches = writes.filter((item) => item.method === "PATCH");
  assert.equal(patches.length, 1, JSON.stringify(writes));
  const body = patches[0].body;
  assert.equal(body.name, owned.name);
  assert.equal(body.enabled ?? true, true);
  assert.equal(body.settings?.message_style, "modern");
  assert.ok(!("secret" in body), "no credential sent when unchanged");
  if ("route_ids" in body) assert.deepEqual([...body.route_ids].sort(), [...actual].sort());
});

// A destination card names its type as the
// rest of the WebUI does ("Generic webhook"), and the import preview shows
// whether the document is valid as Yes or No, never a raw "true".
for (const language of SEARCH_LANGUAGES) {
  test(`destination cards and the import preview use translated names in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = searchCatalogue(language);
    const label = (text) => catalogue[text] || text;
    const webhook = STUB["/api/v2/destinations"].body.destinations.find((item) => item.output_type === "webhook");
    const page = await webuiLows(binary, language, {});
    let result;
    try {
      await page.open("destinations", `Boolean(document.querySelector('.resource-card[data-destination-id="${webhook.id}"] .resource-heading small'))`);
      await new Promise((resolve) => setTimeout(resolve, 800));
      result = await page.evaluate(`(() => {
        const subtitle = document.querySelector('.resource-card[data-destination-id="${webhook.id}"] .resource-heading small')?.textContent || "";
        renderImportPreview({valid: true, destinations: [], routes: [], errors: [], warnings: [], summary: {destinations: 0, routes: 0}});
        const valid = document.getElementById("import-metric-valid")?.textContent || "";
        renderImportPreview({valid: false, destinations: [], routes: [], errors: ["x"], warnings: [], summary: {destinations: 0, routes: 0}});
        const invalid = document.getElementById("import-metric-valid")?.textContent || "";
        return {subtitle, valid, invalid};
      })()`);
    } finally {
      await page.close();
    }
    assert.ok(result.subtitle.startsWith(label("Generic webhook")), result.subtitle);
    assert.equal(result.valid, label("Yes"));
    assert.equal(result.invalid, label("No"));
  });
}

// In German every audit detail key the server
// records reads as its catalogued label, the credential events read as
// credential changes, and outcomes are translated words, never raw values.
test("every audit detail key and outcome is translated in de-DE", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const catalogue = searchCatalogue("de-DE");
  const page = await webuiLows(binary, "de-DE", {});
  let result;
  try {
    await page.open("dashboard", "true");
    result = await page.evaluate(`(() => {
      const keys = Object.keys(AUDIT_DETAIL_LABELS);
      const details = Object.fromEntries(keys.map((key) => [key, "x"]));
      return {
        keys,
        labels: Object.fromEntries(keys.map((key) => [key, auditDetailLabel(key)])),
        english: Object.fromEntries(keys.map((key) => [key, friendlyName(key)])),
        text: auditDetailsText(details),
        outcomes: ["success", "failed", "partial", "denied"].map((value) => capitalize(value)),
        action: auditActionLabel("destination.secret"),
        rotated: auditDetailsText({rotated: true}),
      };
    })()`);
  } finally {
    await page.close();
  }
  const english = JSON.parse(readFileSync(join(WEBUI, "i18n", "source.json"), "utf8"));
  for (const key of result.keys) {
    const label = result.labels[key];
    assert.ok(Object.values(catalogue).includes(label), `${key}: ${label} is not a German catalogue value`);
    assert.ok(result.text.includes(label), `${key}: ${label} missing from ${result.text}`);
    // A raw key with an underscore never shows (a short one such as "code"
    // can be part of a German word, "Fehlercode").
    if (key.includes("_")) assert.ok(!result.text.includes(key), `raw key ${key} shown`);
  }
  assert.ok(!/Request (Client|Method|Path)|Output Type/.test(result.text), result.text);
  for (const [index, value] of ["Success", "Failed", "Partial", "Denied"].entries()) {
    assert.equal(result.outcomes[index], catalogue[value]);
    assert.ok(english.includes(value));
  }
  assert.equal(result.action, catalogue["Destination · Credential"]);
  assert.equal(result.rotated, `${catalogue["Credential replaced"]}: ${catalogue.Yes}`);
});

// ---------------------------------------------------------------------------
// Layout, naming and keyboard checks of every page. I18N_PAGES_SHOTS=<folder> saves screenshots.
// ---------------------------------------------------------------------------

async function pageShot(page, name) {
  if (!process.env.I18N_PAGES_SHOTS) return;
  await sleep(250);
  const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
  writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${name}.png`), Buffer.from(shot.data, "base64"));
}
async function pageWidth(page, width, height = 900) {
  await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
  await sleep(600);
}
const PAGE_KEY_CODES = {Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35};
async function pageKey(page, key, modifiers = 0) {
  for (const type of ["keyDown", "keyUp"]) {
    await page.browser.send("Input.dispatchKeyEvent", {type, key, code: key, windowsVirtualKeyCode: PAGE_KEY_CODES[key], modifiers}, page.sessionId);
  }
  await sleep(200);
}
// The accessible name of a control or dialog as the page gives it
// (aria-labelledby, aria-label, a <label>, title); placeholders do not count.
const PAGE_NAME = `window.pageName = (node) => {
  const byIds = (node.getAttribute("aria-labelledby") || "").split(/\\s+/).filter(Boolean)
    .map((id) => (document.getElementById(id)?.textContent || "").trim()).join(" ").trim();
  if (byIds) return byIds;
  const label = (node.getAttribute("aria-label") || "").trim();
  if (label) return label;
  const labels = node.labels ? [...node.labels].map((item) => item.textContent.trim()).join(" ").trim() : "";
  if (labels) return labels;
  if (node.tagName === "BUTTON" && node.textContent.trim()) return node.textContent.trim();
  return (node.getAttribute("title") || "").trim();
};
window.pageUnnamed = (root) => [...root.querySelectorAll("input:not([type=hidden]), select, textarea, button")]
  .filter((node) => node.getClientRects().length && !node.closest("[hidden], [aria-hidden='true']") && !pageName(node))
  .map((node) => node.outerHTML.slice(0, 120));
window.pageCut = (node) => node.scrollWidth > node.clientWidth + 1;
window.pageInside = (node, outer) => { const a = node.getBoundingClientRect(), b = outer.getBoundingClientRect(); return a.left >= b.left - 1 && a.right <= b.right + 1; };
`;

// The Audit log list fits
// its panel in every language and width; the action takes the free width,
// no title, name or resource is cut off, the time stays visible (under the
// action on narrow screens), and the health card titles wrap.
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL"]) {
  test(`the Audit log list fits and cuts nothing in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("audit", "document.querySelector('#view-audit .audit-log-row') && document.querySelector('#view-audit .audit-health-card')");
      await page.evaluate(PAGE_NAME);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        const found = await page.evaluate(`(() => {
          const problems = [];
          const scroll = document.querySelector("#view-audit .audit-log-list-scroll");
          if (scroll.scrollWidth > scroll.clientWidth + 1) problems.push("the list is " + scroll.scrollWidth + "px wide in a " + scroll.clientWidth + "px box");
          for (const row of document.querySelectorAll("#view-audit .audit-log-row")) {
            const action = row.querySelector(".audit-log-action-cell");
            if (!pageInside(action, scroll)) problems.push("an action runs out of the list");
            if (action.getBoundingClientRect().width < Math.min(150, row.getBoundingClientRect().width * 0.4)) problems.push("the action cell is only " + Math.round(action.getBoundingClientRect().width) + "px");
            for (const node of row.querySelectorAll(".audit-log-action-copy strong, .audit-log-resource-cell strong")) {
              if (node.getClientRects().length && pageCut(node)) problems.push("cut: " + node.textContent.trim());
            }
            // An account name stays on one line; when it is cut, the whole
            // name is its tooltip.
            const userName = row.querySelector(".audit-log-user-cell strong");
            if (userName && userName.getClientRects().length) {
              if (userName.getBoundingClientRect().height > parseFloat(getComputedStyle(userName).fontSize) * 1.9) problems.push("user name wraps: " + userName.textContent.trim());
              if (pageCut(userName) && userName.title !== userName.textContent.trim()) problems.push("user name cut without a tooltip: " + userName.textContent.trim());
            }
            const time = row.querySelector(".audit-log-time");
            if (!time.getClientRects().length || !pageInside(time, row)) problems.push("no time in a row");
          }
          for (const title of document.querySelectorAll("#view-audit .audit-health-card-copy strong")) {
            if (pageCut(title)) problems.push("health title cut: " + title.textContent.trim());
          }
          return problems;
        })()`);
        for (const problem of found) problems.push(`${width}px: ${problem}`);
        if (process.env.I18N_PAGES_SHOTS) {
          await page.evaluate(`document.querySelector("#view-audit .audit-log-list-panel").scrollIntoView({block: "center"})`);
          await pageShot(page, `audit-list-${language}-${width}`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// Every dialog has an accessible name (its heading).
test("every dialog is named after its heading", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  const seen = {};
  try {
    for (const view of ["destinations", "filtering", "email-alerts", "users", "settings"]) {
      await page.open(view, "true");
      await page.evaluate(`typeof emailEnsureDialogs === "function" && emailEnsureDialogs()`);
      await page.evaluate(PAGE_NAME);
      // A heading filled in when the dialog opens (Routing Flow details)
      // still names it: aria-labelledby points at it.
      Object.assign(seen, await page.evaluate(`Object.fromEntries([...document.querySelectorAll("dialog, [role=dialog]")].map((node) => {
        const ids = (node.getAttribute("aria-labelledby") || "").split(/\\s+/).filter(Boolean);
        return [node.id || node.className, pageName(node) || (ids.length && ids.every((id) => document.getElementById(id)) ? "(heading set on open)" : "")];
      }))`));
    }
  } finally {
    await page.close();
  }
  const ids = Object.keys(seen);
  assert.ok(ids.length >= 17, `found ${ids.length} dialogs: ${ids.join(", ")}`);
  assert.deepEqual(ids.filter((id) => !seen[id]), [], "dialogs without a name");
  for (const [id, name] of [["destination-dialog", "Add destination"], ["confirm-dialog", "Confirm action"], ["user-dialog", "Add user"], ["token-dialog", "Issue Event API token"], ["email-rule-dialog", "Add Email Alert rule"]]) {
    assert.equal(seen[id], name, id);
  }
});

// The filter editor's
// operator, value and remove controls are named after the field, the
// placeholders show example values (not "host_alias"), step 2's primary
// button says what it does, and Escape in the editor goes back one step.
const PAGE_FILTER_FIELDS = [["host", "Host"], ["host_alias", "Host Alias"], ["object_type", "Object Type"], ["native_state", "Native State"], ["notification_type", "Notification Type"], ["previous_state", "Previous State"]];
function pageFilterView(pathname) {
  if (pathname !== "/api/v2/filters/destinations/g2-dest") return null;
  return {
    destination: {id: "g2-dest", name: "Ops webhook", output_type: "webhook", shared: false, owned: true, can_manage_filters: true},
    filter_name: "Ops",
    integrations: [{
      source: "checkmk", name: "Checkmk", configured: true, filter_enabled: true, inputs: [{id: "http", name: "HTTP"}],
      fields: PAGE_FILTER_FIELDS.map(([key, label]) => ({key, label, kind: "text", values: []})),
      rules: {host: ["web-01"]}, legacy_clauses: [],
    }],
  };
}
for (const language of ["en-GB", "de-DE"]) {
  test(`the filter editor is named, shows examples and steps back on Escape in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const handle = (request, url, response) => {
      const view = request.method === "GET" && pageFilterView(url.pathname);
      if (!view) return false;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(view));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    let seen;
    try {
      await page.open("filtering", "document.getElementById('filtering-dialog')");
      await page.evaluate(PAGE_NAME);
      seen = await page.evaluate(`(async () => {
        const wait = async (test) => { for (let i = 0; i < 50 && !test(); i += 1) await new Promise((r) => setTimeout(r, 100)); };
        const open = document.createElement("button");
        open.dataset.filterAction = "manage-destination";
        open.dataset.filterId = "g2-dest";
        document.body.append(open);
        open.click();
        open.remove();
        await wait(() => document.querySelector('[data-filter-action="configure-integration"]'));
        const finish = document.querySelector('#filter-integration-step [data-filter-action="finish"]').textContent.trim();
        document.querySelector('[data-filter-action="configure-integration"]').click();
        await wait(() => document.querySelector("#filter-text-fields input"));
        const dialog = document.getElementById("filtering-dialog");
        return {
          finish,
          unnamed: pageUnnamed(dialog),
          operators: [...dialog.querySelectorAll("#filter-text-fields select")].map(pageName),
          placeholders: [...dialog.querySelectorAll("#filter-text-fields input")].map((input) => input.placeholder),
        };
      })()`);
      await pageShot(page, `filter-editor-${language}-1440`);
      await pageKey(page, "Escape");
      seen.afterEscape = await page.evaluate(`({open: document.getElementById("filtering-dialog").open, list: !document.getElementById("filter-integration-step").hidden})`);
      await pageKey(page, "Escape");
      seen.afterSecondEscape = await page.evaluate(`document.getElementById("filtering-dialog").open`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.equal(seen.finish, tr("Save and close"));
    assert.deepEqual(seen.unnamed, []);
    assert.equal(seen.operators.length, PAGE_FILTER_FIELDS.length);
    assert.equal(seen.operators[0], tr("How {0} matches").replace("{0}", tr("Host")));
    for (const placeholder of seen.placeholders) {
      assert.ok(placeholder && !/(e\.g\.|z\. B\.) [a-z]+_[a-z_]+$/.test(placeholder) && !/ (host|address|service|site)$/.test(placeholder), placeholder);
    }
    assert.ok(seen.placeholders.includes(tr("e.g. {0}").replace("{0}", "web-01")), seen.placeholders.join(" | "));
    assert.deepEqual(seen.afterEscape, {open: true, list: true}, "the first Escape goes back to the integrations");
    assert.equal(seen.afterSecondEscape, false, "the second Escape closes the wizard");
  });
}

// A name the editor filled in for Nowlert Mobile is cleared when
// another type is chosen; a typed name stays.
test("an auto-filled destination name follows the type", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  let seen;
  try {
    await page.open("destinations", "state.destinations && state.destinations.length");
    seen = await page.evaluate(`(async () => {
      const pick = async (type) => { const select = document.getElementById("destination-type"); select.value = type; select.dispatchEvent(new Event("change", {bubbles: true})); await new Promise((r) => setTimeout(r, 300)); return document.getElementById("destination-name").value; };
      openDestination();
      await new Promise((r) => setTimeout(r, 500));
      const result = {mobile: await pick("nowlert_mobile"), slack: await pick("slack")};
      document.getElementById("destination-name").value = "Team alerts";
      result.typedMobile = await pick("nowlert_mobile");
      result.typedEmail = await pick("email");
      document.getElementById("destination-dialog").close();
      return result;
    })()`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.deepEqual(seen, {mobile: "Nowlert Mobile", slack: "", typedMobile: "Team alerts", typedEmail: "Team alerts"});
});

// Manage routes
// shows each route's owner on its own line, whole; Cancel, × and Escape put
// back the routes ticked when the drawer opened (Escape closes only the
// drawer), Done keeps them.
for (const language of ["en-GB", "de-DE"]) {
  test(`Manage routes shows the owner and discards on Cancel, × and Escape in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    const seen = {};
    try {
      await page.open("destinations", "state.destinations && state.destinations.length && (state.actualRoutes || state.routes || []).length");
      await page.evaluate(PAGE_NAME);
      const openDrawer = `(async () => {
        if (!document.getElementById("destination-dialog").open) { openDestination(state.destinations[0].id); await new Promise((r) => setTimeout(r, 800)); }
        document.getElementById("destination-routes-toggle").click();
        await new Promise((r) => setTimeout(r, 400));
        return document.getElementById("destination-routes-count").textContent;
      })()`;
      const tick = `(() => { const box = [...document.querySelectorAll("#destination-route-options input[type=checkbox]")].find((input) => !input.checked); box.click(); return document.getElementById("destination-routes-count").textContent; })()`;
      for (const width of [1440, 390]) {
        await pageWidth(page, width);
        await page.evaluate(openDrawer);
        const found = await page.evaluate(`(() => {
          const problems = [];
          const options = [...document.querySelectorAll("#destination-route-options .route-assignment-option")];
          if (!options.length) problems.push("no routes listed");
          for (const option of options) {
            const owner = option.querySelector(".route-assignment-option-owner");
            if (!owner) { problems.push("no owner line"); continue; }
            if (pageCut(owner) || !pageInside(owner, option)) problems.push("owner cut: " + owner.textContent);
            if (!option.title.includes(owner.textContent)) problems.push("the tooltip has no owner");
            for (const small of option.querySelectorAll("small")) if (pageCut(small)) problems.push("cut: " + small.textContent);
          }
          return problems;
        })()`);
        for (const problem of found) problems.push(`${width}px: ${problem}`);
        await pageShot(page, `manage-routes-${language}-${width}`);
        await page.evaluate(`document.getElementById("destination-routes-done").click()`);
      }
      await pageWidth(page, 1440);
      for (const how of ["cancel", "close", "escape", "done"]) {
        const before = await page.evaluate(openDrawer);
        const ticked = await page.evaluate(tick);
        if (how === "escape") await pageKey(page, "Escape");
        else await page.evaluate(`document.getElementById("destination-routes-${how}").click()`);
        seen[how] = await page.evaluate(`({
          dialogOpen: document.getElementById("destination-dialog").open,
          drawerOpen: !document.getElementById("destination-routes-fieldset").hidden,
          focus: document.activeElement?.id || "",
          count: document.getElementById("destination-routes-count").textContent,
        })`);
        seen[how].changed = seen[how].count !== before;
        seen[how].tickChanged = ticked !== before;
      }
      await pageKey(page, "Escape");
      seen.closedBySecondEscape = !(await page.evaluate(`document.getElementById("destination-dialog").open`));
      seen.cancelName = await page.evaluate(`pageName(document.getElementById("destination-routes-cancel"))`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
    for (const how of ["cancel", "close", "escape"]) {
      assert.deepEqual(seen[how], {dialogOpen: true, drawerOpen: false, focus: "destination-routes-toggle", count: seen[how].count, changed: false, tickChanged: true}, how);
    }
    assert.equal(seen.done.changed, true, "Done keeps the change");
    assert.equal(seen.done.drawerOpen, false);
    assert.equal(seen.closedBySecondEscape, true);
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    assert.equal(seen.cancelName, catalogue["Cancel route changes"] || "Cancel route changes", "the drawer's Cancel is told apart from the editor's");
  });
}

// The navigation drawer on narrow screens takes focus, keeps Tab
// inside it, is a named modal dialog, and Escape or × close it and give
// focus back to ☰.
for (const width of [390, 768]) {
  test(`the navigation drawer is a focus-trapped dialog at ${width}px`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, "en-GB");
    const seen = {};
    try {
      await pageWidth(page, width);
      await page.open("dashboard", "true");
      await page.evaluate(PAGE_NAME);
      await page.evaluate(`document.getElementById("mobile-menu").focus(); document.getElementById("mobile-menu").click()`);
      await sleep(400);
      seen.opened = await page.evaluate(`(() => { const sidebar = document.querySelector(".sidebar"); return {inside: sidebar.contains(document.activeElement), role: sidebar.getAttribute("role"), modal: sidebar.getAttribute("aria-modal"), name: pageName(sidebar), close: !document.getElementById("mobile-menu-close").hidden}; })()`);
      await pageShot(page, `mobile-nav-en-GB-${width}`);
      seen.outside = [];
      for (let index = 0; index < 25; index += 1) {
        await pageKey(page, "Tab");
        const where = await page.evaluate(`document.querySelector(".sidebar").contains(document.activeElement) || document.activeElement === document.body ? "" : (document.activeElement.id || document.activeElement.className)`);
        if (where) seen.outside.push(where);
      }
      await pageKey(page, "Escape");
      seen.escape = await page.evaluate(`({open: document.getElementById("app-shell").classList.contains("nav-open"), focus: document.activeElement.id, expanded: document.getElementById("mobile-menu").getAttribute("aria-expanded"), inert: document.querySelector(".workspace").inert})`);
      await page.evaluate(`document.getElementById("mobile-menu").click()`);
      await sleep(300);
      await page.evaluate(`document.getElementById("mobile-menu-close").click()`);
      await sleep(300);
      seen.closeButton = await page.evaluate(`({open: document.getElementById("app-shell").classList.contains("nav-open"), focus: document.activeElement.id})`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(seen.opened, {inside: true, role: "dialog", modal: "true", name: "Primary navigation", close: true});
    assert.deepEqual(seen.outside, [], "Tab left the drawer");
    assert.deepEqual(seen.escape, {open: false, focus: "mobile-menu", expanded: "false", inert: false});
    assert.deepEqual(seen.closeButton, {open: false, focus: "mobile-menu"});
  });
}

// Filtering, Users and Event API tokens fit at 768 and 390: no
// sideways scrolling, every action on screen, no pinned column covering
// another (card rows below 900px).
const PAGE_TOKENS = (pathname, body) => {
  if (pathname === "/api/v2/tokens") {
    body.tokens = [
      {id: "a1", name: "Home Assistant sender", source_scopes: ["home_assistant", "grafana", "checkmk"], rate_limit_per_minute: 60, last_used_at: 1795899825, enabled: true, version: 2, management: "database"},
      {id: "a2", name: "Backup job", source_scopes: ["xo"], rate_limit_per_minute: 120, last_used_at: null, enabled: false, version: 1, management: "database"},
    ];
  }
  return body;
};
for (const language of ["en-GB", "de-DE"]) {
  test(`Filtering, Users and token tables fit at 768 and 390 in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language, {transform: PAGE_TOKENS});
    const problems = [];
    try {
      for (const [view, selector, ready] of [
        ["filtering", "#view-filtering table.filtering-table", "document.querySelector('#view-filtering table.filtering-table tbody tr')"],
        ["users", "#view-users .table-panel table", "document.querySelector('#view-users table tbody tr')"],
        ["account", "#view-account .reference-api-tokens table", "document.querySelector('#token-table tr')"],
      ]) {
        await page.open(view, ready);
        await page.evaluate(PAGE_NAME);
        for (const width of [768, 390]) {
          await pageWidth(page, width);
          const found = await page.evaluate(`(() => {
            const problems = [];
            const table = document.querySelector(${JSON.stringify(selector)});
            const scroller = table.closest(".table-scroll") || table.parentElement;
            if (scroller.scrollWidth > scroller.clientWidth + 1) problems.push("scrolls sideways: " + scroller.scrollWidth + " > " + scroller.clientWidth);
            for (const button of table.querySelectorAll("tbody button")) {
              if (!button.getClientRects().length) continue;
              if (!pageInside(button, scroller)) problems.push("off screen: " + pageName(button));
            }
            for (const row of table.querySelectorAll("tbody > tr:not([hidden])")) {
              const cells = [...row.children].filter((cell) => cell.getClientRects().length);
              for (const cell of cells) for (const other of cells) {
                if (cell === other) continue;
                const a = cell.getBoundingClientRect(), b = other.getBoundingClientRect();
                const x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                if (x > 1 && y > 1) problems.push("cells overlap in a row");
              }
            }
            return problems;
          })()`);
          for (const problem of found) problems.push(`${view} ${width}px: ${problem}`);
          if (process.env.I18N_PAGES_SHOTS) {
            await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block: "start"}); (document.querySelector(".workspace") || document.scrollingElement).scrollBy(0, -140)`);
            await pageShot(page, `${view === "account" ? "tokens" : view}-table-${language}-${width}`);
          }
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// At 768 and 390 every Delivery history row keeps its outcome and
// time (and severity) on a second line.
for (const language of ["en-GB", "de-DE"]) {
  test(`Delivery history rows keep outcome and time at 768 and 390 in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("deliveries", "document.querySelector('#view-deliveries .delivery-history-row')");
      for (const width of [768, 390]) {
        await pageWidth(page, width);
        const found = await page.evaluate(`(() => {
          const problems = [];
          const rows = [...document.querySelectorAll("#view-deliveries .delivery-history-row")];
          if (!rows.length) problems.push("no rows");
          for (const row of rows) {
            const box = row.getBoundingClientRect();
            const badges = [...row.querySelectorAll(".delivery-history-meta > .badge")].filter((node) => node.getClientRects().length);
            const time = row.querySelector(".delivery-history-time");
            if (badges.length < 2) problems.push("severity or outcome missing");
            if (!time || !time.getClientRects().length) problems.push("time missing");
            for (const node of [...badges, time].filter(Boolean)) {
              const r = node.getBoundingClientRect();
              if (r.left < box.left - 1 || r.right > box.right + 1 || r.bottom > box.bottom + 1) problems.push("runs out of its row: " + node.textContent);
            }
          }
          return problems;
        })()`);
        for (const problem of found) problems.push(`${width}px: ${problem}`);
        if (process.env.I18N_PAGES_SHOTS) {
          await page.evaluate(`document.querySelector("#view-deliveries .delivery-history-list-panel").scrollIntoView({block: "start"})`);
          await pageShot(page, `deliveries-${language}-${width}`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// On
// Backups the phone header scrolls away (the status box is one compact
// row), the destination cards show the whole status and last-test time, and
// the file picker shows its whole label at every width.
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL"]) {
  test(`Backups header, destination cards and file picker fit in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("backups", "document.querySelector('#backup-destinations-panel tbody tr') && document.querySelector('#backup-portable-file')");
      await page.evaluate(PAGE_NAME);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        const found = await page.evaluate(`(() => {
          const problems = [];
          const name = document.querySelector("#backup-data-tools-panel .file-picker-name");
          const face = name.closest(".file-picker-face");
          if (pageCut(name) || !pageInside(name, face)) problems.push("file label cut: " + name.textContent);
          if (name.getBoundingClientRect().bottom > name.closest("label").getBoundingClientRect().bottom + 1) problems.push("file label below its box");
          if (innerWidth <= 560) {
            const topbar = document.querySelector("#app-shell .topbar");
            if (["sticky", "fixed"].includes(getComputedStyle(topbar).position)) problems.push("the header is pinned");
            const status = topbar.querySelector(".backup-heading-status");
            if (status.getBoundingClientRect().height > 110) problems.push("the status box is " + Math.round(status.getBoundingClientRect().height) + "px tall");
            for (const row of document.querySelectorAll("#backup-destinations-panel tbody tr")) {
              const cells = row.querySelectorAll("td");
              if (cells.length < 6) continue;
              const badge = cells[4].querySelector(".badge");
              if (badge && (pageCut(badge) || !pageInside(badge, row))) problems.push("status cut: " + badge.textContent);
              if (pageCut(cells[5]) || !pageInside(cells[5], row)) problems.push("last test cut: " + cells[5].textContent.trim());
              for (const node of cells[5].querySelectorAll("*")) if (node.getClientRects().length && !pageInside(node, row)) problems.push("last test runs out: " + cells[5].textContent.trim());
            }
          }
          return problems;
        })()`);
        for (const problem of found) problems.push(`${width}px: ${problem}`);
        if (process.env.I18N_PAGES_SHOTS) {
          await page.evaluate(`document.querySelector("#backup-portable-file").closest("article, section").scrollIntoView({block: "center"})`);
          await pageShot(page, `file-picker-${language}-${width}`);
          if (width === 390) {
            await page.evaluate(`document.querySelector("#backup-destinations-panel").scrollIntoView({block: "start"})`);
            await pageShot(page, `backups-targets-${language}-390`);
            await page.evaluate(`(document.querySelector(".workspace").scrollHeight > document.querySelector(".workspace").clientHeight ? document.querySelector(".workspace") : document.scrollingElement).scrollTop = 700`);
            await pageShot(page, `backups-header-${language}-390`);
          }
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// Groups cards at 390 and Account security stat values at 768: nothing overlaps or runs out of its card.
for (const language of ["en-GB", "de-DE"]) {
  test(`Groups cards and Account security stats fit in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("email-alerts", "document.querySelector('.email-alert-subitem[data-email-tab=\"groups\"]')");
      await page.evaluate(PAGE_NAME);
      await page.evaluate(`document.querySelector('.email-alert-subitem[data-email-tab="groups"]').click()`);
      await sleep(1200);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        const found = await page.evaluate(`(() => {
          const problems = [];
          const details = [...document.querySelectorAll(".email-group-detail")].filter((node) => node.getClientRects().length);
          if (!details.length) problems.push("no group cards");
          for (const detail of details) {
            const label = detail.querySelector(".email-group-detail-label").getBoundingClientRect();
            const value = detail.querySelector(".email-group-detail-value").getBoundingClientRect();
            const labelText = detail.querySelector(".email-group-detail-label");
            const end = Math.max(...[...labelText.getClientRects()].map((r) => r.right));
            if (end > value.left + 1 && label.bottom > value.top && label.top < value.bottom) problems.push("label runs into its value: " + detail.textContent);
            if (labelText.scrollWidth > labelText.clientWidth + 1) problems.push("label overflows: " + labelText.textContent);
            if (!pageInside(detail.querySelector(".email-group-detail-value"), detail.closest(".email-group-card"))) problems.push("value out of the card");
          }
          return problems;
        })()`);
        for (const problem of found) problems.push(`groups ${width}px: ${problem}`);
        if (width === 390 && process.env.I18N_PAGES_SHOTS) {
          await page.evaluate(`document.querySelector(".email-group-card").scrollIntoView({block: "start"})`);
          await pageShot(page, `groups-cards-${language}-390`);
        }
      }
      await page.open("account", "document.querySelector('#view-account .reference-account-meta-item')");
      await page.evaluate(PAGE_NAME);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        const found = await page.evaluate(`[...document.querySelectorAll("#view-account .reference-account-meta-item")].flatMap((card) => {
          const value = card.querySelector("strong");
          const range = document.createRange(); range.selectNodeContents(value);
          const r = range.getBoundingClientRect(), c = card.getBoundingClientRect();
          return r.right > c.right - 1 || r.left < c.left ? ["stat value out of its card: " + value.textContent] : [];
        })`);
        for (const problem of found) problems.push(`account ${width}px: ${problem}`);
        if (width === 768 && process.env.I18N_PAGES_SHOTS) {
          await page.evaluate(`document.querySelector("#view-account .reference-account-meta").scrollIntoView({block: "center"})`);
          await pageShot(page, `account-security-${language}-768`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// Keyboard and screen reader: Activity menu Escape, Connect mailbox focus,
// rule and group titles and condition names, profile menu arrows, user
// search, named backup destination buttons, destination editor focus, and
// Allowed integrations checkboxes with a count.
test("menus, dialogs and lists work with the keyboard and a screen reader", {timeout: 300000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  const seen = {};
  try {
    // Profile menu.
    await page.open("dashboard", "true");
    await page.evaluate(`document.getElementById("profile-menu-button").click()`);
    await sleep(200);
    const focusLabel = `document.activeElement.textContent.replace(/\\s+/g, " ").trim()`;
    seen.profileItems = await page.evaluate(`[...document.querySelectorAll('#profile-menu-popover [role="menuitem"]')].filter((item) => !item.hidden && item.getClientRects().length).map((item) => item.textContent.replace(/\\s+/g, " ").trim())`);
    seen.profile = [await page.evaluate(focusLabel)];
    for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "End", "Home"]) {
      await pageKey(page, key);
      seen.profile.push(await page.evaluate(focusLabel));
    }
    await pageKey(page, "Escape");
    await page.open("email-alerts?activity", "true");
    await page.evaluate(`document.querySelector('.email-alert-subitem[data-email-tab="activity"]').click()`);
    await sleep(1500);
    await page.evaluate(PAGE_NAME);
    seen.menu = await page.evaluate(`(() => { const summary = document.querySelector(".email-activity-overflow summary"); if (!summary) return "no menu"; summary.focus(); summary.click(); return summary.parentElement.open; })()`);
    await pageKey(page, "Escape");
    seen.menuAfterEscape = await page.evaluate(`(() => { const menu = document.querySelector(".email-activity-overflow"); return {open: menu.open, focus: document.activeElement === menu.querySelector("summary")}; })()`);
    seen.email = await page.evaluate(`(async () => {
      const wait = () => new Promise((r) => setTimeout(r, 300));
      emailOpenMailbox();
      await wait();
      const result = {mailboxFocus: document.activeElement.id};
      document.getElementById("email-mailbox-dialog").close();
      emailOpenRule(null);
      await wait();
      result.addRule = document.getElementById("email-rule-dialog-title").textContent;
      result.unnamedRule = pageUnnamed(document.getElementById("email-rule-dialog"));
      document.getElementById("email-rule-dialog").close();
      emailOpenRule({...emailAlertsState.rules[0], name: "Disk alerts"});
      await wait();
      result.editRule = document.getElementById("email-rule-dialog-title").textContent;
      document.getElementById("email-rule-dialog").close();
      emailOpenGroup(null);
      await wait();
      result.addGroup = document.getElementById("email-group-dialog-title").textContent;
      result.unnamedGroup = pageUnnamed(document.getElementById("email-group-dialog"));
      document.getElementById("email-group-dialog").close();
      emailOpenGroup({...emailAlertsState.groups[0], name: "Storage"});
      await wait();
      result.editGroup = document.getElementById("email-group-dialog-title").textContent;
      document.getElementById("email-group-dialog").close();
      return result;
    })()`);
    // User search.
    await page.open("users", "document.getElementById('reference-user-search')");
    await page.evaluate(PAGE_NAME);
    seen.userSearch = await page.evaluate(`pageName(document.getElementById("reference-user-search"))`);
    // Backup destination buttons.
    await page.open("backups", "document.querySelector('#backup-destinations-panel tbody tr [data-action]')");
    await page.evaluate(PAGE_NAME);
    seen.backupButtons = await page.evaluate(`(() => { const row = document.querySelector('#backup-destinations-panel tbody tr'); const name = row.querySelector("strong").textContent.trim(); return [...row.querySelectorAll("button[data-action]")].map((button) => pageName(button).replace(name, "<name>")); })()`);
    // Destination editor focus.
    await page.open("destinations", "state.destinations && state.destinations.length");
    seen.editorFocus = await page.evaluate(`(async () => { openDestination(state.destinations.find((item) => item.output_type === "slack").id); await new Promise((r) => setTimeout(r, 800)); const active = document.activeElement; const result = active.matches("input, select, textarea") && document.getElementById("destination-form").contains(active); document.getElementById("destination-dialog").close(); return result; })()`);
    // Token dialog.
    await page.open("account", "document.querySelector('#view-account')");
    await page.evaluate(PAGE_NAME);
    seen.token = await page.evaluate(`(async () => {
      openToken();
      await new Promise((r) => setTimeout(r, 300));
      const boxes = [...document.querySelectorAll("#token-source-choices input[type=checkbox]")];
      const before = document.getElementById("token-sources-count").textContent;
      boxes[1].click(); boxes[2].click();
      const result = {
        boxes: boxes.length, options: document.getElementById("token-sources").options.length,
        unnamed: pageUnnamed(document.getElementById("token-dialog")),
        group: pageName(document.getElementById("token-source-choices")),
        before, after: document.getElementById("token-sources-count").textContent,
        selected: [...document.getElementById("token-sources").selectedOptions].map((option) => option.value),
        values: [boxes[1].value, boxes[2].value],
        selectHidden: document.getElementById("token-sources").hidden,
      };
      document.getElementById("token-dialog").close();
      return result;
    })()`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(seen.menu, true);
  assert.deepEqual(seen.menuAfterEscape, {open: false, focus: true});
  assert.deepEqual(seen.email, {
    mailboxFocus: "email-mailbox-provider",
    addRule: "Add Email Alert rule", unnamedRule: [], editRule: "Edit Disk alerts",
    addGroup: "Add Email Alert group", unnamedGroup: [], editGroup: "Edit Storage",
  });
  const items = seen.profileItems;
  const n = items.length;
  assert.ok(n >= 2, items.join(", "));
  assert.deepEqual(seen.profile, [items[0], items[1 % n], items[2 % n], items[1 % n], items[n - 1], items[0]]);
  assert.equal(seen.userSearch, "Search users");
  assert.deepEqual(seen.backupButtons, ["Test <name>", "Edit <name>", "Delete <name>"]);
  assert.equal(seen.editorFocus, true);
  assert.equal(seen.token.boxes, seen.token.options);
  assert.ok(seen.token.boxes > 5);
  assert.deepEqual(seen.token.unnamed, []);
  assert.equal(seen.token.group, "Allowed integrations");
  assert.equal(seen.token.before, "0 selected");
  assert.equal(seen.token.after, "2 selected");
  assert.deepEqual(seen.token.selected, seen.token.values);
  assert.equal(seen.token.selectHidden, true);
});

// An administrator
// approves or withdraws another account's private-network target from its
// card, through PUT /destinations/{id}/private-network (audited). The admin's
// destination list carries allow_private_network and private_network_target
// (booleans): Approve only for a private target that is not
// approved, Withdraw for an approved one, nothing for a public target or a
// server without the fields, and no per-card request. The confirmation names
// the destination and its owner; the target's host and port never reach the
// page, its attributes or the console. Normal users, owners included, get no
// action (the owner sees the approved state).
const PRIVATE_NETWORK_TARGET = "198.51.100.49:8443";
const PRIVATE_NETWORK_PENDING = "25b8d5cd086a452fdd0b251dadd7885e"; // private webhook, private target
const PRIVATE_NETWORK_PUBLIC = "f4b29d618226e5edcf9fa305da46eb52"; // private webhook, public target
const PRIVATE_NETWORK_APPROVED = "4e6d3ae90c703ca8d8eb9c12c89e00df"; // another owner's shared webhook
function pagePrivateNetworkServer(server) {
  return (request, url, response) => {
    const match = url.pathname.match(/^\/api\/v2\/destinations\/([0-9a-f]{32})\/private-network$/);
    if (!match) return false;
    server.requests.push(`${request.method} ${match[1]}`);
    if (request.method === "GET") {
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({destination_id: match[1], output_type: "webhook", allow_private_network: Boolean(server.approved[match[1]]), target: PRIVATE_NETWORK_TARGET}));
      // Something changes on the server right after the target was read
      //.
      server.afterGet?.(match[1]);
      return true;
    }
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      const body = JSON.parse(raw || "{}");
      server.puts.push({id: match[1], body});
      server.approved[match[1]] = body.allow_private_network === true;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({destination_id: match[1], allow_private_network: body.allow_private_network, changed: true, target: PRIVATE_NETWORK_TARGET}));
    });
    return true;
  };
}
// The list as the server sends it (fields: false = an older server without them).
// unknownTarget: private_network_target null (not known yet) for every
// destination; an approved one keeps allow_private_network true.
function pagePrivateNetworkList(server, fields = true, unknownTarget = false) {
  return (pathname, body) => {
    if (pathname !== "/api/v2/destinations" || !fields) return body;
    const privateTarget = unknownTarget
      ? {}
      : {[PRIVATE_NETWORK_PENDING]: true, [PRIVATE_NETWORK_PUBLIC]: false, [PRIVATE_NETWORK_APPROVED]: true};
    if (server.removed?.size) {
      for (const key of ["private_resources", "destinations"]) body[key] = (body[key] || []).filter((item) => !server.removed.has(item.id));
    }
    for (const item of [...(body.private_resources || []), ...(body.destinations || [])]) {
      if (!["webhook", "email"].includes(item.output_type)) continue;
      item.private_network_target = unknownTarget || server.unknown?.has(item.id) ? null : server.target?.[item.id] ?? privateTarget[item.id] ?? false;
      item.allow_private_network = Boolean(server.approved[item.id]);
    }
    return body;
  };
}
const PRIVATE_NETWORK_LEAK = `(() => {
  const html = document.documentElement.outerHTML;
  const values = [...document.querySelectorAll("input, textarea, select")].map((node) => node.value).join(" ");
  return ["198.51.100.49", "8443", "198.51.100"].filter((needle) => html.includes(needle) || values.includes(needle) || document.title.includes(needle));
})()`;
const PRIVATE_NETWORK_CARD = (id) => `document.querySelector('[data-private-destination-id="${id}"], .resource-card[data-destination-id="${id}"]')`;
const PRIVATE_NETWORK_STATE = (id) => `(() => { const card = ${PRIVATE_NETWORK_CARD(id)}; return card ? {action: card.querySelector("[data-private-network-action]")?.dataset.privateNetworkAction || "", badge: Boolean(card.querySelector(".private-network-state"))} : null; })()`;
for (const language of ["en-GB", "de-DE"]) {
  test(`an administrator approves and withdraws another user's private-network target in ${language}`, {timeout: 300000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const server = {requests: [], puts: [], approved: {[PRIVATE_NETWORK_APPROVED]: true}};
    const page = await webuiLows(binary, language, {handle: pagePrivateNetworkServer(server), transform: pagePrivateNetworkList(server)});
    const consoleText = [];
    page.browser.on((message) => {
      if (message.sessionId === page.sessionId && message.method === "Runtime.consoleAPICalled") consoleText.push(JSON.stringify(message.params.args));
    });
    const seen = {};
    const card = PRIVATE_NETWORK_CARD(PRIVATE_NETWORK_PENDING);
    try {
      await page.open("destinations", "document.querySelector('[data-private-network-action]') && document.querySelector('[data-private-destination-id]')");
      await sleep(800);
      seen.initial = {
        pending: await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_PENDING)),
        public: await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_PUBLIC)),
        approved: await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_APPROVED)),
        buttons: await page.evaluate(`document.querySelectorAll("[data-private-network-action]").length`),
      };
      seen.requestsBeforeClick = [...server.requests];
      seen.item = await page.evaluate(`(() => { const item = state.privateDestinations.find((entry) => entry.id === ${JSON.stringify(PRIVATE_NETWORK_PENDING)}); return {name: item.name, owner: item.owner_username}; })()`);
      seen.approveLabel = await page.evaluate(`${card}.querySelector("[data-private-network-action]").getAttribute("aria-label")`);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        await page.evaluate(`${card}.scrollIntoView({block: "center"})`);
        await pageShot(page, `pn-approve-card-${language}-${width}`);
      }
      await page.evaluate(`${card}.querySelector("[data-private-network-action]").click()`);
      await sleep(400);
      seen.dialog = await page.evaluate(`({open: document.getElementById("confirm-dialog").open, title: document.getElementById("confirm-title").textContent, message: document.getElementById("confirm-message").textContent, accept: document.getElementById("confirm-accept").textContent})`);
      seen.leakInDialog = await page.evaluate(PRIVATE_NETWORK_LEAK);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        await pageShot(page, `pn-approve-dialog-${language}-${width}`);
      }
      await page.evaluate(`document.getElementById("confirm-accept").click()`);
      for (let tries = 0; tries < 30 && (await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_PENDING)))?.action !== "withdraw"; tries += 1) await sleep(200);
      await sleep(800);
      seen.afterApprove = await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_PENDING));
      seen.toasts = await page.evaluate(`[...document.querySelectorAll(".toast")].map((node) => node.textContent)`);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        await page.evaluate(`${card}.scrollIntoView({block: "center"})`);
        await pageShot(page, `pn-approved-withdraw-${language}-${width}`);
      }
      await pageWidth(page, 1440);
      await page.evaluate(`${PRIVATE_NETWORK_CARD(PRIVATE_NETWORK_APPROVED)}.querySelector("[data-private-network-action]").click()`);
      await sleep(400);
      seen.withdrawDialog = await page.evaluate(`({title: document.getElementById("confirm-title").textContent, message: document.getElementById("confirm-message").textContent})`);
      await page.evaluate(`document.getElementById("confirm-accept").click()`);
      for (let tries = 0; tries < 30 && (await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_APPROVED)))?.action !== "approve"; tries += 1) await sleep(200);
      await sleep(800);
      seen.afterWithdraw = await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_APPROVED));
      seen.leak = await page.evaluate(PRIVATE_NETWORK_LEAK);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(seen.initial.pending, {action: "approve", badge: false}, "a pending private target gets Approve");
    assert.deepEqual(seen.initial.public, {action: "", badge: false}, "a public target gets no button");
    assert.deepEqual(seen.initial.approved, {action: "withdraw", badge: true}, "an approved target gets Withdraw");
    assert.equal(seen.initial.buttons, 2, "only the pending and the approved target have a button");
    assert.deepEqual(seen.requestsBeforeClick, [], "no per-card private-network request");
    assert.equal(seen.approveLabel, tr("Approve private-network delivery for {0}").replace("{0}", seen.item.name));
    assert.equal(seen.dialog.open, true);
    assert.equal(seen.dialog.title, tr("Approve private-network delivery?"));
    assert.ok(seen.dialog.message.includes(seen.item.name) && seen.dialog.message.includes(seen.item.owner), seen.dialog.message);
    assert.equal(seen.dialog.accept, tr("Approve"));
    assert.deepEqual(seen.leakInDialog, []);
    assert.deepEqual(server.requests, [`GET ${PRIVATE_NETWORK_PENDING}`, `PUT ${PRIVATE_NETWORK_PENDING}`, `PUT ${PRIVATE_NETWORK_APPROVED}`], "one GET for the approval's expected target, then the PUTs");
    assert.deepEqual(server.puts, [
      {id: PRIVATE_NETWORK_PENDING, body: {allow_private_network: true, expected_target: PRIVATE_NETWORK_TARGET}},
      {id: PRIVATE_NETWORK_APPROVED, body: {allow_private_network: false}},
    ]);
    assert.deepEqual(seen.afterApprove, {action: "withdraw", badge: true});
    assert.ok(seen.toasts.includes(tr("Private-network delivery approved for “{0}”.").replace("{0}", seen.item.name)), seen.toasts.join(" | "));
    assert.equal(seen.withdrawDialog.title, tr("Withdraw private-network approval?"));
    assert.deepEqual(seen.afterWithdraw, {action: "approve", badge: false}, "withdrawn: the private target is pending again");
    assert.deepEqual(seen.leak, [], "the target never reaches the page");
    assert.deepEqual(consoleText.filter((text) => /10\.254|8443/.test(text)), [], "nor the console");
  });
}

test("a server without the private-network fields gets no approval button", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const server = {requests: [], puts: [], approved: {}};
  const page = await webuiLows(binary, "en-GB", {handle: pagePrivateNetworkServer(server), transform: pagePrivateNetworkList(server, false)});
  let buttons;
  try {
    await page.open("destinations", "document.querySelector('[data-private-destination-id]')");
    await sleep(1500);
    buttons = await page.evaluate(`document.querySelectorAll("[data-private-network-action]").length`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(buttons, 0);
  assert.deepEqual(server.requests, []);
});

test("an unknown private-network target (null) gets no Approve and no request", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const server = {requests: [], puts: [], approved: {[PRIVATE_NETWORK_APPROVED]: true}};
  const page = await webuiLows(binary, "en-GB", {handle: pagePrivateNetworkServer(server), transform: pagePrivateNetworkList(server, true, true)});
  let seen;
  try {
    await page.open("destinations", "document.querySelector('[data-private-destination-id]') && document.querySelector('[data-private-network-action]')");
    await sleep(1500);
    seen = {
      pending: await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_PENDING)),
      approved: await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_APPROVED)),
      approveButtons: await page.evaluate(`document.querySelectorAll('[data-private-network-action="approve"]').length`),
      targets: await page.evaluate(`state.privateDestinations.filter((item) => item.output_type === "webhook").map((item) => item.private_network_target)`),
    };
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.ok(seen.targets.length > 0 && seen.targets.every((value) => value === null), JSON.stringify(seen.targets));
  assert.deepEqual(seen.pending, {action: "", badge: false}, "null: no Approve");
  assert.equal(seen.approveButtons, 0);
  assert.deepEqual(seen.approved, {action: "withdraw", badge: true}, "approved: Withdraw still shows");
  assert.deepEqual(server.requests, [], "no private-network request");
});

// Approve reads the target first, then the
// list again, and sends the PUT only if the list still judges that
// destination's current target private and not approved. Whatever changes
// before or between those two reads stops the approval, with a message that
// says what happened.
const PRIVATE_NETWORK_TARGET_CHANGED = "The destination's target changed; it is being checked again.";
const PRIVATE_NETWORK_APPROVAL_CHANGED = "This destination's private-network approval changed meanwhile.";
const PRIVATE_NETWORK_RACES = [
  // The owner changed the target after the page loaded: null on the re-read.
  {name: "the target changed after the page loaded", before: (server, id) => server.unknown.add(id), message: PRIVATE_NETWORK_TARGET_CHANGED},
  // The owner changes the target between the target GET and the list re-read.
  {name: "the target changes between the two reads (null)", afterGet: (server, id) => server.unknown.add(id), message: PRIVATE_NETWORK_TARGET_CHANGED},
  {name: "the target changes between the two reads (public)", afterGet: (server, id) => { server.target[id] = false; }, message: PRIVATE_NETWORK_TARGET_CHANGED},
  // Another administrator approves it, or the owner deletes it, meanwhile.
  {name: "another administrator approved it meanwhile", afterGet: (server, id) => { server.approved[id] = true; }, message: PRIVATE_NETWORK_APPROVAL_CHANGED, after: {action: "withdraw", badge: true}},
  {name: "it was deleted meanwhile", afterGet: (server, id) => server.removed.add(id), message: PRIVATE_NETWORK_APPROVAL_CHANGED, after: null},
];
for (const race of PRIVATE_NETWORK_RACES) {
  test(`Approve sends no PUT when ${race.name}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const server = {requests: [], puts: [], approved: {}, unknown: new Set(), target: {}, removed: new Set()};
    const page = await webuiLows(binary, "en-GB", {handle: pagePrivateNetworkServer(server), transform: pagePrivateNetworkList(server)});
    const card = PRIVATE_NETWORK_CARD(PRIVATE_NETWORK_PENDING);
    let seen;
    try {
      await page.open("destinations", "document.querySelector('[data-private-network-action=\"approve\"]')");
      await sleep(800);
      seen = {before: await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_PENDING))};
      race.before?.(server, PRIVATE_NETWORK_PENDING);
      if (race.afterGet) server.afterGet = (id) => { if (id === PRIVATE_NETWORK_PENDING) race.afterGet(server, id); };
      await page.evaluate(`document.querySelectorAll(".toast").forEach((node) => node.remove()); ${card}.querySelector("[data-private-network-action]").click()`);
      await sleep(400);
      await page.evaluate(`document.getElementById("confirm-accept").click()`);
      await sleep(1500);
      seen.toasts = await page.evaluate(`[...document.querySelectorAll(".toast")].map((node) => node.textContent)`);
      seen.after = await page.evaluate(PRIVATE_NETWORK_STATE(PRIVATE_NETWORK_PENDING));
      seen.leaks = await page.evaluate(PRIVATE_NETWORK_LEAK);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(seen.before, {action: "approve", badge: false});
    assert.deepEqual(server.puts, [], "no PUT");
    assert.deepEqual(server.requests, [`GET ${PRIVATE_NETWORK_PENDING}`], "only the target read, before the list re-read");
    assert.ok(seen.toasts.includes(race.message), seen.toasts.join(" | "));
    assert.ok(!seen.toasts.includes(race.message === PRIVATE_NETWORK_TARGET_CHANGED ? PRIVATE_NETWORK_APPROVAL_CHANGED : PRIVATE_NETWORK_TARGET_CHANGED), seen.toasts.join(" | "));
    assert.deepEqual(seen.after, race.after === undefined ? {action: "", badge: false} : race.after, "the refreshed list");
    assert.deepEqual(seen.leaks, []);
  });
}

test("a normal user, the owner included, gets no private-network action", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const OWNER = "0d16bed75221c5fbe25c8b6ccec2f2b7";
  const server = {requests: [], puts: [], approved: {[PRIVATE_NETWORK_APPROVED]: true}};
  const list = pagePrivateNetworkList(server);
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/session") body.user = {...body.user, id: OWNER, role: "user"};
    if (pathname === "/api/v2/destinations") {
      body = list(pathname, body);
      for (const item of body.destinations) {
        item.owned = item.owner_user_id === OWNER;
        if (item.output_type === "webhook" && item.owned) item.settings = {...item.settings, allow_private_network: true};
      }
      body.private_resources = [];
    }
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {handle: pagePrivateNetworkServer(server), transform});
  let seen;
  try {
    await page.open("destinations", "document.querySelector('#destination-list .resource-card')");
    await sleep(1500);
    seen = await page.evaluate(`({
      admin: isAdmin(),
      buttons: document.querySelectorAll("[data-private-network-action]").length,
      ownBadges: [...document.querySelectorAll(".resource-card .private-network-state")].map((node) => node.closest(".resource-card").dataset.destinationId),
      ownWebhook: state.destinations.filter((item) => item.output_type === "webhook" && item.owner_user_id === ${JSON.stringify(OWNER)}).map((item) => item.id),
    })`);
    seen.leak = await page.evaluate(PRIVATE_NETWORK_LEAK);
    await pageShot(page, "pn-owner-view-en-GB-1440");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(seen.admin, false);
  assert.equal(seen.buttons, 0);
  assert.deepEqual(server.requests, [], "no private-network request");
  assert.ok(seen.ownWebhook.length > 0);
  assert.deepEqual(seen.ownBadges, seen.ownWebhook, "the owner sees the approved state");
  assert.deepEqual(seen.leak, []);
});

// Preview offers the
// message styles the editor offers for Slack and Teams (no "Native"), in the
// editor's order, starting on the saved style.
test("Slack and Teams Preview offer the editor's message styles", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const ADMIN = "fac6a8c8b707507a724c136584acb7ee";
  const saved = {slack: "modern", teams: "classic"};
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/destinations") {
      for (const item of body.destinations) {
        if (saved[item.output_type]) {
          item.owner_user_id = ADMIN;
          item.settings = {...item.settings, message_style: saved[item.output_type]};
        }
      }
    }
    return body;
  };
  const results = {};
  for (const language of ["en-GB", "de-DE"]) {
    const page = await webuiLows(binary, language, {transform});
    try {
      await page.open("destinations", "state.destinations && state.destinations.length");
      for (const type of ["slack", "teams"]) {
        results[`${language} ${type}`] = await page.evaluate(`(async () => {
          const wait = () => new Promise((r) => setTimeout(r, 700));
          const item = state.destinations.find((entry) => entry.output_type === ${JSON.stringify(type)});
          openDestination(item.id);
          await wait();
          const editor = [...document.querySelectorAll('#destination-settings [data-field="message_style"] option')].map((option) => [option.value, option.textContent]);
          document.getElementById("destination-dialog").close();
          openPreview(item.id);
          await wait();
          const select = document.getElementById("reference-preview-message-style");
          return {editor, preview: [...select.options].map((option) => [option.value, option.textContent]), value: select.value, disabled: select.disabled, shown: Boolean(select.closest("label").getClientRects().length)};
        })()`);
        for (const width of [1440, 390]) {
          await pageWidth(page, width);
          await page.evaluate(`document.getElementById("reference-preview-message-style").scrollIntoView({block: "center"})`);
          await pageShot(page, `preview-styles-${type}-${language}-${width}`);
        }
        await pageWidth(page, 1440);
        await page.evaluate(`document.getElementById("preview-dialog").close()`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  for (const [key, result] of Object.entries(results)) {
    const type = key.split(" ")[1];
    assert.ok(result.editor.length >= 2, key);
    assert.deepEqual(result.preview, result.editor, `${key}: the editor's styles`);
    assert.ok(!result.preview.some(([value]) => value === "native"), `${key}: no Native`);
    assert.equal(result.value, saved[type], `${key}: the saved style`);
    assert.deepEqual([result.disabled, result.shown], [false, true], key);
  }
});

// One Escape closes a modal dialog opened over the
// navigation drawer; an Escape that ends an IME composition leaves the
// drawer, the filter editor and Manage routes as they are.
test("Escape over the drawer and during IME composition", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const handle = (request, url, response) => {
    const view = request.method === "GET" && pageFilterView(url.pathname);
    if (!view) return false;
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify(view));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const seen = {};
  const composingEscape = (selector) => `document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", code: "Escape", isComposing: true, bubbles: true, cancelable: true}))`;
  try {
    await pageWidth(page, 390);
    await page.open("dashboard", "true");
    await page.evaluate(`document.getElementById("mobile-menu").click()`);
    await sleep(300);
    await page.evaluate(composingEscape("#app-shell .sidebar"));
    seen.drawerAfterComposing = await page.evaluate(`document.getElementById("app-shell").classList.contains("nav-open")`);
    await page.evaluate(`document.getElementById("restart-dialog").showModal()`);
    await sleep(300);
    await pageKey(page, "Escape");
    seen.afterOneEscape = await page.evaluate(`({dialog: document.getElementById("restart-dialog").open, drawer: document.getElementById("app-shell").classList.contains("nav-open")})`);
    await pageKey(page, "Escape");
    seen.afterSecondEscape = await page.evaluate(`document.getElementById("app-shell").classList.contains("nav-open")`);
    await pageWidth(page, 1440);
    await page.open("filtering", "document.getElementById('filtering-dialog')");
    await page.evaluate(`(async () => {
      const open = document.createElement("button");
      open.dataset.filterAction = "manage-destination";
      open.dataset.filterId = "g2-dest";
      document.body.append(open);
      open.click();
      open.remove();
      for (let i = 0; i < 50 && !document.querySelector('[data-filter-action="configure-integration"]'); i += 1) await new Promise((r) => setTimeout(r, 100));
      document.querySelector('[data-filter-action="configure-integration"]').click();
      for (let i = 0; i < 50 && !document.querySelector("#filter-text-fields input"); i += 1) await new Promise((r) => setTimeout(r, 100));
    })()`);
    await page.evaluate(composingEscape("#filter-text-fields input"));
    seen.filterEditor = await page.evaluate(`!document.getElementById("filter-editor-step").hidden`);
    await page.evaluate(`document.getElementById("filtering-dialog").close()`);
    await page.open("destinations", "state.destinations && state.destinations.length && (state.actualRoutes || state.routes || []).length");
    await page.evaluate(`(async () => {
      openDestination(state.destinations[0].id);
      await new Promise((r) => setTimeout(r, 800));
      document.getElementById("destination-routes-toggle").click();
      await new Promise((r) => setTimeout(r, 400));
    })()`);
    await page.evaluate(composingEscape("#destination-route-search"));
    seen.routesDrawer = await page.evaluate(`!document.getElementById("destination-routes-fieldset").hidden`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(seen.drawerAfterComposing, true, "the drawer stays open while composing");
  assert.deepEqual(seen.afterOneEscape, {dialog: false, drawer: true}, "one Escape closes the dialog over the drawer");
  assert.equal(seen.afterSecondEscape, false, "the next Escape closes the drawer");
  assert.equal(seen.filterEditor, true, "the filter editor stays while composing");
  assert.equal(seen.routesDrawer, true, "Manage routes stays open while composing");
});

// With many routes (a list taller than its box), no
// Manage routes row runs into the next one; the owner line stays inside its
// row.
function pageManyRoutes(pathname, body) {
  if (pathname !== "/api/v2/routes") return body;
  for (const key of ["routes", "actual_routes"]) {
    const seed = body[key] || [];
    body[key] = Array.from({length: 34}, (_, index) => ({...seed[index % seed.length], id: `r${String(index).padStart(31, "0")}`, name: `${seed[index % seed.length].name} ${index + 1}`}));
  }
  return body;
}
for (const language of ["en-GB", "de-DE"]) {
  test(`Manage routes rows never overlap with many routes in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language, {transform: pageManyRoutes});
    const problems = [];
    try {
      await page.open("destinations", "state.destinations && state.destinations.length && (state.actualRoutes || state.routes || []).length >= 34");
      for (const width of [1440, 390]) {
        await pageWidth(page, width);
        const found = await page.evaluate(`(async () => {
          if (!document.getElementById("destination-dialog").open) { openDestination(state.destinations[0].id); await new Promise((r) => setTimeout(r, 800)); }
          document.getElementById("destination-routes-toggle").click();
          await new Promise((r) => setTimeout(r, 500));
          const problems = [];
          const rows = [...document.querySelectorAll("#destination-route-options .route-assignment-option")];
          if (rows.length < 34) problems.push("only " + rows.length + " rows");
          rows.forEach((row, index) => {
            const box = row.getBoundingClientRect();
            const next = rows[index + 1]?.getBoundingClientRect();
            if (next && next.top < box.bottom - 1) problems.push("row " + index + " overlaps the next by " + Math.round(box.bottom - next.top) + "px");
            for (const node of row.querySelectorAll(".route-assignment-option-copy > *")) {
              const r = node.getBoundingClientRect();
              if (r.top < box.top - 1 || r.bottom > box.bottom + 1) problems.push("row " + index + ": " + node.className + " sticks out of its row");
            }
          });
          return problems;
        })()`);
        for (const problem of found.slice(0, 5)) problems.push(`${width}px: ${problem}`);
        await pageShot(page, `manage-routes-many-${language}-${width}`);
        await page.evaluate(`document.getElementById("destination-routes-done").click()`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
  });
}

// At 390 Recovery snapshots and Stored
// copies are cards: nothing scrolls sideways and every action is on screen,
// with its specific name.
for (const language of ["en-GB", "de-DE"]) {
  test(`Backups snapshot tables are cards at 390 in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    let found;
    try {
      await pageWidth(page, 390, 844);
      await page.open("backups", "document.querySelector('#backup-recovery-panel tbody tr [data-action]') && document.querySelector('#backup-stored-panel tbody tr [data-action]')");
      found = await page.evaluate(`(() => {
        const problems = [];
        let actions = 0;
        for (const selector of ["table.backup-recovery-table", "table.backup-stored-table"]) {
          const table = document.querySelector(selector);
          const scroller = table.closest(".table-scroll") || table.parentElement;
          if (scroller.scrollWidth > scroller.clientWidth + 1) problems.push(selector + " scrolls sideways: " + scroller.scrollWidth + " > " + scroller.clientWidth);
          for (const button of table.querySelectorAll("tbody button[data-action]")) {
            if (!button.getClientRects().length) continue;
            actions += 1;
            const box = button.getBoundingClientRect(), outer = scroller.getBoundingClientRect();
            if (box.left < outer.left - 1 || box.right > outer.right + 1) problems.push("off screen: " + button.getAttribute("aria-label"));
            if (!/\\d/.test(button.getAttribute("aria-label") || "")) problems.push("generic name: " + button.getAttribute("aria-label"));
          }
          for (const cell of table.querySelectorAll("tbody tr:not([hidden]) td")) {
            if (!cell.textContent.trim()) continue;
            const box = cell.getBoundingClientRect();
            if (box.height < 12) problems.push(selector + ": a cell is collapsed to " + Math.round(box.height) + "px (" + cell.textContent.trim().slice(0, 30) + ")");
          }
          for (const button of table.querySelectorAll("tbody button[data-action]")) {
            if (button.getClientRects().length && button.getBoundingClientRect().height < 24) problems.push(selector + ": an action is " + Math.round(button.getBoundingClientRect().height) + "px tall");
          }
          const size = table.querySelector("tbody tr td:nth-child(4)");
          if (size && size.getBoundingClientRect().right > scroller.getBoundingClientRect().right + 1) problems.push(selector + ": Size off screen");
        }
        if (actions < 2) problems.push("only " + actions + " actions");
        return problems;
      })()`);
      await page.evaluate(`document.querySelector("#backup-recovery-panel").scrollIntoView({block: "start"})`);
      await pageShot(page, `backups-snapshots-cards-${language}-390`);
      await page.evaluate(`document.querySelector("#backup-stored-panel").scrollIntoView({block: "start"})`);
      await pageShot(page, `backups-stored-cards-${language}-390`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(found, []);
  });
}

// The Audit search placeholder
// fits its field in en, de, fr and pl at 1440 and 390.
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL"]) {
  test(`the Audit search placeholder fits in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("audit", "document.querySelector('#view-audit .audit-log-row')");
      for (const width of [1440, 390]) {
        await pageWidth(page, width);
        const measured = await page.evaluate(`(() => {
          const input = document.querySelector("#view-audit .audit-log-filters input[type=search], #view-audit input[type=search]");
          const style = getComputedStyle(input);
          const context = document.createElement("canvas").getContext("2d");
          context.font = style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
          const text = context.measureText(input.placeholder).width * 1.08;
          const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return {placeholder: input.placeholder, text: Math.round(text), room: Math.round(room), title: input.title};
        })()`);
        if (measured.text > measured.room) problems.push(`${width}px: "${measured.placeholder}" needs ${measured.text}px in ${measured.room}px`);
        if (!measured.title) problems.push(`${width}px: no tooltip with the full description`);
        await page.evaluate(`document.querySelector("#view-audit input[type=search]").scrollIntoView({block: "center"})`);
        await pageShot(page, `audit-search-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
  });
}

// Closing Restart Nowlert (opened from a
// profile-menu item, hidden once the menu closes) gives focus to a visible
// control: the profile button, or inside the open drawer at 390. Tab then
// moves on within the page or the drawer.
// Restart Nowlert names the instance from GET /session's
// deployment_environment ("stage", never "staging"), translated; null is
// "This instance". The stub serves the page from localhost, so nothing is
// guessed from the address. I18N_PAGES_SHOTS saves the dialog at 1440, 768
// and 390.
test("the restart dialog names the instance from the session in en-GB and de-DE", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const de = JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
  const seen = [];
  for (const [language, environment] of [["en-GB", "stage"], ["de-DE", "production"], ["en-GB", null], ["de-DE", "development"]]) {
    const page = await webuiLows(binary, language, {transform: (pathname, body) => {
      if (pathname === "/api/v2/session") body.deployment_environment = environment;
      return body;
    }});
    try {
      await page.open("dashboard", "!document.getElementById('platform-restart').hidden");
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        await page.evaluate(`(async () => {
          document.getElementById("restart-dialog").open && document.getElementById("restart-dialog").close();
          if (${width} < 900 && !document.getElementById("app-shell").classList.contains("nav-open")) { document.getElementById("mobile-menu").click(); await new Promise((r) => setTimeout(r, 300)); }
          document.getElementById("profile-menu-button").click();
          await new Promise((r) => setTimeout(r, 200));
          document.getElementById("platform-restart").click();
          await new Promise((r) => setTimeout(r, 300));
        })()`);
        const label = await page.evaluate(`(() => {
          const node = document.getElementById("restart-environment");
          return {text: node.textContent.trim(), cut: node.scrollWidth > node.clientWidth + 1, open: document.getElementById("restart-dialog").open};
        })()`);
        seen.push({language, environment, width, ...label});
        if (process.env.I18N_PAGES_SHOTS) {
          await pageShot(page, `restart-dialog-${environment ?? "unset"}-${language}-${width}`);
        }
      }
      assert.deepEqual(page.errors, [], `no script errors in ${language}`);
    } finally {
      await page.close();
    }
  }
  const expected = {stage: "CE Stage", production: "CE Production", development: "CE Development", null: "This instance"};
  for (const item of seen) {
    const english = expected[String(item.environment)];
    const where = `${item.language} ${item.environment} ${item.width}`;
    assert.equal(item.open, true, `${where}: the dialog opened`);
    assert.equal(item.text, item.language === "de-DE" ? (de[english] ?? english) : english, where);
    assert.equal(item.cut, false, `${where}: the label is cut`);
  }
});

test("closing Restart Nowlert gives focus to a visible control", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  const seen = [];
  try {
    await page.open("dashboard", "!document.getElementById('platform-restart').hidden && document.querySelector('#profile-menu-popover .profile-menu-label')");
    for (const width of [1440, 390]) {
      await pageWidth(page, width);
      for (const how of ["Escape", "×"]) {
        await page.evaluate(`(async () => {
          if (${width} < 900 && !document.getElementById("app-shell").classList.contains("nav-open")) { document.getElementById("mobile-menu").click(); await new Promise((r) => setTimeout(r, 300)); }
          document.getElementById("profile-menu-button").click();
          await new Promise((r) => setTimeout(r, 200));
          document.getElementById("platform-restart").focus();
          document.getElementById("platform-restart").click();
        })()`);
        await sleep(400);
        const open = await page.evaluate(`document.getElementById("restart-dialog").open`);
        if (how === "Escape") await pageKey(page, "Escape");
        else await page.evaluate(`document.querySelector("#restart-dialog .restart-reference-close").click()`);
        await sleep(300);
        const after = await page.evaluate(`(() => {
          const active = document.activeElement;
          return {open: document.getElementById("restart-dialog").open, id: active?.id || active?.tagName, visible: Boolean(active && active !== document.body && active.getClientRects().length), drawer: document.getElementById("app-shell").classList.contains("nav-open"), inSidebar: Boolean(active?.closest(".sidebar"))};
        })()`);
        await pageKey(page, "Tab");
        const tab = await page.evaluate(`(() => { const active = document.activeElement; return {tag: active?.tagName, visible: Boolean(active && active !== document.body && active.getClientRects().length), inSidebar: Boolean(active?.closest(".sidebar"))}; })()`);
        seen.push({width, how, opened: open, ...after, tab});
      }
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const item of seen) {
    const where = `${item.width}px, ${item.how}`;
    assert.equal(item.opened, true, `${where}: the dialog opened`);
    assert.equal(item.open, false, `${where}: the dialog closed`);
    assert.equal(item.id, "profile-menu-button", `${where}: focus on ${item.id}`);
    assert.equal(item.visible, true, `${where}: focus is visible`);
    assert.equal(item.tab.visible, true, `${where}: Tab reaches a visible control (${item.tab.tag})`);
    if (item.width === 390) {
      assert.equal(item.drawer, true, `${where}: the drawer stays open`);
      assert.equal(item.inSidebar, true, `${where}: focus is in the drawer`);
      assert.equal(item.tab.inSidebar, true, `${where}: Tab stays in the drawer`);
    }
  }
});

// ---------------------------------------------------------------------------
// More page checks. I18N_PAGES_SHOTS=<folder>
// saves screenshots. Uses the helpers above (pageShot, pageWidth,
// pageKey, PAGE_NAME).
// ---------------------------------------------------------------------------

const SIGNED_OUT_ANSWER = (request, url, response) => {
  if (url.pathname !== "/api/v2/session" || request.method !== "GET") return false;
  response.writeHead(401, {"Content-Type": "application/json"});
  response.end(JSON.stringify({error: "authentication required"}));
  return true;
};

// The sign-in page asks for no authenticated
// data, does not scroll into its decoration on a phone, and a sign-out
// leaves no #view in the address.
test("sign-in sends no Filtering request, fits a phone, and sign-out resets the address", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const seen = {requests: []};
  const record = (request, url) => { if (url.pathname.startsWith("/api/v2/filters")) seen.requests.push(url.pathname); return false; };
  const page = await webuiLows(binary, "en-GB", {handle: (request, url, response) => record(request, url) || SIGNED_OUT_ANSWER(request, url, response)});
  try {
    await pageWidth(page, 390, 844);
    await page.open("account", "!document.getElementById('login-view').hidden");
    seen.login = await page.evaluate(`(() => { const view = document.getElementById("login-view"); return {shown: !view.hidden, extra: view.scrollHeight - view.clientHeight, page: document.documentElement.scrollHeight - innerHeight}; })()`);
    await pageShot(page, "signin-en-GB-390");
  } finally {
    await page.close();
  }
  const signedIn = await webuiLows(binary, "en-GB");
  try {
    await signedIn.open("account", "document.querySelector('[data-action=\"logout\"]')");
    await signedIn.evaluate(`document.querySelector('[data-action="logout"]').click()`);
    await sleep(1500);
    seen.afterSignOut = await signedIn.evaluate(`({hash: location.hash, search: location.search, login: !document.getElementById("login-view").hidden})`);
  } finally {
    await signedIn.close();
  }
  assert.deepEqual(seen.requests, [], "no /api/v2/filters before sign-in");
  assert.equal(seen.login.shown, true);
  assert.ok(seen.login.extra <= 1 && seen.login.page <= 1, JSON.stringify(seen.login));
  assert.deepEqual(seen.afterSignOut, {hash: "", search: "", login: true});
});

// On a phone the header's second row (primary action, range)
// starts at the page's left edge, under the menu button.
for (const language of ["en-GB", "de-DE"]) {
  test(`the phone header's second row starts at the left edge in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const seen = {};
    try {
      await pageWidth(page, 390);
      for (const view of ["destinations", "dashboard"]) {
        await page.open(view, "document.querySelector('.page-command-actions > :not([hidden])')");
        seen[view] = await page.evaluate(`(() => {
          const menu = document.getElementById("mobile-menu").getBoundingClientRect();
          const action = [...document.querySelectorAll(".page-command-actions *")].find((node) => node.getClientRects().length && node.getBoundingClientRect().width > 20).getBoundingClientRect();
          return Math.round(action.left - menu.left);
        })()`);
        await pageShot(page, `header-${view}-${language}-390`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.ok(Math.abs(seen.destinations) <= 2, `destinations: ${seen.destinations}px from the menu button`);
    assert.ok(Math.abs(seen.dashboard) <= 2, `dashboard: ${seen.dashboard}px from the menu button`);
  });
}

// Users > Recent activity shows a change made on the page
// at once (it read the account events once and then at most every 30 s).
test("Users > Recent activity follows changes made on the page", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const base = STUB["/api/v2/audit-events/page/1/size/50?category=account"].body;
  let extra = [];
  const handle = (request, url, response) => {
    if (url.pathname !== "/api/v2/audit-events/page/1/size/50" || url.searchParams.get("category") !== "account") return false;
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify({...base, audit_events: [...extra, ...base.audit_events]}));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const seen = {};
  const recent = `[...document.querySelectorAll("#reference-users-recent-list .reference-users-recent-row")].map((row) => row.textContent)`;
  try {
    await page.open("users", "document.querySelector('#reference-users-recent-list .reference-users-recent-row')");
    seen.before = await page.evaluate(recent);
    extra = [{id: 99, actor_username: "nowlert-admin", action: "user.disable", resource_type: "user", outcome: "success", created_at: Math.floor(Date.now() / 1000)}];
    // The page's own change: the user list is loaded again.
    await page.evaluate(`(() => { state.users = state.users.map((item, index) => index === 1 ? {...item, enabled: false} : item); renderUsers(); })()`);
    await sleep(1500);
    seen.afterChange = await page.evaluate(recent);
    extra = [{id: 100, actor_username: "nowlert-admin", action: "user.delete", resource_type: "user", outcome: "success", created_at: Math.floor(Date.now() / 1000)}, ...extra];
    await page.evaluate(`navigate("dashboard")`);
    await sleep(400);
    await page.evaluate(`navigate("users")`);
    await sleep(1500);
    seen.afterReopen = await page.evaluate(recent);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.ok(!seen.before.some((text) => /User · Disable/.test(text)), seen.before.join(" | "));
  assert.ok(seen.afterChange.some((text) => /User · Disable/.test(text)), seen.afterChange.join(" | "));
  assert.ok(seen.afterReopen.some((text) => /User · Delete/.test(text)), seen.afterReopen.join(" | "));
});

// Users > Recent activity names an actor without a username
// as the Audit list does; the historical Notice actions and an
// action without a catalogued label read translated; a refused
// folder scan gives its reason and a next step.
for (const language of ["en-GB", "de-DE"]) {
  test(`actor names, action labels and folder scan errors in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const base = STUB["/api/v2/audit-events/page/1/size/50?category=account"].body;
    const now = Math.floor(Date.now() / 1000);
    const handle = (request, url, response) => {
      if (url.pathname !== "/api/v2/audit-events/page/1/size/50" || url.searchParams.get("category") !== "account") return false;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({...base, audit_events: [
        {id: 991, action: "session.login", resource_type: "session", outcome: "success", created_at: now},
        {id: 992, actor_user_id: "a1b2c3d4e5f6", action: "session.logout", resource_type: "session", outcome: "success", created_at: now - 1},
      ]}));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    let rows;
    let labels;
    try {
      await page.open("users", "document.querySelector('#reference-users-recent-list .reference-users-recent-row')");
      rows = await page.evaluate(`[...document.querySelectorAll("#reference-users-recent-list .reference-users-recent-row strong")].map((node) => node.textContent)`);
      labels = await page.evaluate(`(() => ({
        imapAuth: emailFolderScanErrorText(new APIError(409, "IMAP authentication failed", "/api/v2/email-mailboxes/x/folders", "authentication_required"), "imap"),
        imapCard: emailMailboxErrorReason("authentication_required", "imap", "fallback"),
        gmailAuth: emailFolderScanErrorText(new APIError(409, "", "/api/v2/email-mailboxes/x/folders", "authentication_required"), "gmail"),
        system: auditActorLabel({action: "housekeeping.run", outcome: "success"}),
        denied: auditActorLabel({action: "session.login", outcome: "denied"}),
        keptActor: auditActorLabel({action: "destination.update", outcome: "success", details: {actor_user_id: "gone"}}),
        keptName: auditActorLabel({action: "destination.update", outcome: "success", details: {actor_user_id: "gone", actor_username: "owner-user"}}),
        detailsText: auditDetailsText({actor_user_id: "gone", actor_username: "owner-user", name: "Lab"}),
        create: auditActionLabel("notice.create"),
        dismiss: auditActionLabel("notice.dismiss"),
        parts: auditActionLabel("destination.dismiss"),
        scan: emailFolderScanErrorText(new APIError(502, "", "/api/v2/email-mailboxes/x/folders", "provider_request_failed")),
        tls: emailFolderScanErrorText(new APIError(502, "", "/api/v2/email-mailboxes/x/folders", "tls_failed")),
      }))()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    // The panel shows the latest two events. A sign-in without an actor was a
    // user deleted since.
    assert.deepEqual(rows, [tr("Deleted user"), tr("User {0}").replace("{0}", "a1b2c3d4")]);
    // A refused IMAP sign-in asks for the password,
    // in the dialog and on the card alike; an OAuth mailbox is reconnected.
    assert.equal(labels.imapCard, tr("The mail server rejected the IMAP username or password."));
    assert.equal(labels.imapAuth, tr("{0} {1}").replace("{0}", labels.imapCard).replace("{1}", tr("Enter the IMAP username and password again, then scan the folders again.")));
    assert.ok(labels.gmailAuth.includes(tr("Reconnect the mailbox, then scan the folders again.")), labels.gmailAuth);
    assert.equal(labels.system, tr("System"));
    assert.equal(labels.denied, tr("Unauthenticated"));
    assert.equal(labels.keptActor, tr("Deleted user"));
    // An event kept its actor's name, shown after the user is deleted;
    // the kept actor is not repeated among the details.
    assert.equal(labels.keptName, tr("Deleted user ({0})").replace("{0}", "owner-user"));
    assert.ok(!labels.detailsText.includes("owner-user") && labels.detailsText.includes("Lab"), labels.detailsText);
    assert.ok(!rows.includes(tr("Account")), rows.join(" | "));
    assert.equal(labels.create, tr("Notice · Create"));
    assert.equal(labels.dismiss, tr("Notice · Dismiss"));
    // No catalogued label for the whole action: its parts, translated.
    assert.equal(labels.parts, `${tr("Destination")} · ${tr("Dismiss")}`);
    assert.equal(labels.scan, tr("{0} {1}").replace("{0}", tr("The mail provider rejected the request.")).replace("{1}", tr("Check the connection settings, then scan the folders again. Until then the mailbox keeps its saved folder.")));
    assert.ok(labels.tls.includes(tr("Check the security setting and the port, then scan the folders again.")), labels.tls);
  });
}

// A Filtering row counts in the words of the filter's integration
// list ("Filter on" / "Filter off").
for (const language of ["en-GB", "de-DE"]) {
  test(`Filtering rows count like View filter in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const page = await webuiLows(binary, language);
    let seen;
    try {
      await page.open("filtering", "document.querySelector('#view-filtering .filtering-overview-header strong')");
      await sleep(800);
      seen = await page.evaluate(`[...document.querySelectorAll("#view-filtering .filtering-overview-header strong")].map((node) => node.textContent.trim())`);
      await pageShot(page, `filtering-rows-${language}-1440`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    const patterns = ["{0} integration · filter on for {1}|{0} integrations · filter on for {1}", "{0} integration · filtering disabled|{0} integrations · filtering disabled", "{0} integration · filter off|{0} integrations · filters off"]
      .flatMap((key) => tr(key).split("|"))
      .map((form) => new RegExp(`^${form.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\d\}/g, "[\\d.,\\s ]+")}$`));
    assert.ok(seen.length > 0);
    for (const text of seen) assert.ok(patterns.some((pattern) => pattern.test(text)), text);
  });
}

// Activity menus use sentence case,
// a long Activity list shows 50 cards and "Show 50 more", and an IMAP
// mailbox's storage note is about IMAP, at the hint's text size.
test("Email Activity pages and words, and the IMAP storage note", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/email-activity" && Array.isArray(body.messages)) {
      const seed = body.messages[0];
      body.messages = Array.from({length: 120}, (_, index) => ({...seed, id: `m${String(index).padStart(4, "0")}`, received_at: seed.received_at - index * 60}));
    }
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {transform});
  const seen = {};
  try {
    await page.open("email-alerts?activity", "true");
    await page.evaluate(`document.querySelector('.email-alert-subitem[data-email-tab="activity"]').click()`);
    await sleep(1500);
    const count = `document.querySelectorAll(".email-activity-timeline .email-activity-card").length`;
    seen.first = await page.evaluate(count);
    seen.more = await page.evaluate(`document.querySelector("[data-activity-more]")?.textContent || ""`);
    seen.menu = await page.evaluate(`[...document.querySelector(".email-activity-card .email-activity-menu").children].map((node) => node.textContent.trim())`);
    await page.evaluate(`document.querySelector("[data-activity-more]").scrollIntoView({block: "center"})`);
    await pageShot(page, "activity-more-en-GB-1440");
    await page.evaluate(`document.querySelector("[data-activity-more]").click()`);
    await sleep(400);
    seen.second = await page.evaluate(count);
    await page.evaluate(`document.querySelector("[data-activity-more]").click()`);
    await sleep(400);
    seen.third = await page.evaluate(count);
    seen.button = await page.evaluate(`Boolean(document.querySelector("[data-activity-more]"))`);
    seen.note = await page.evaluate(`(async () => {
      emailOpenMailbox("imap");
      await new Promise((r) => setTimeout(r, 300));
      const note = document.getElementById("email-mailbox-security-note");
      const hint = document.getElementById("email-mailbox-provider-hint");
      return {text: note.textContent, size: getComputedStyle(note).fontSize === getComputedStyle(hint).fontSize};
    })()`);
    await pageShot(page, "imap-note-en-GB-1440");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(seen.first, 50);
  assert.equal(seen.more, "Show 50 more");
  assert.equal(seen.second, 100);
  assert.equal(seen.third, 120);
  assert.equal(seen.button, false);
  for (const label of seen.menu) assert.ok(!/ [A-Z]/.test(label.replace(/Email|Nowlert/g, "")), `sentence case: ${label}`);
  assert.equal(seen.note.text, "Nowlert stores the IMAP password or app password encrypted and never shows it again.");
  assert.equal(seen.note.size, true);
});

// Settings and
// Security wording and layout.
for (const language of ["en-GB", "de-DE"]) {
  test(`Settings and Security say what they mean and fit in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/health-checks") body.checks = body.checks.map((check, index) => index === 0 ? {...check, status: "warning"} : check);
      return body;
    };
    const page = await webuiLows(binary, language, {transform});
    const problems = [];
    const seen = {};
    try {
      await page.open("settings", "document.querySelector('#integration-settings-list .resource-card, .settings-resource-card')");
      seen.settings = await page.evaluate(`({
        note: [...(document.querySelector(".housekeeping-footer-note")?.childNodes || [])].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join("").trim(),
        badges: [...document.querySelectorAll(".settings-resource-card .badge, #integration-settings-list .badge")].map((node) => node.textContent.trim()),
        eyebrow: document.querySelector("#integration-settings-dialog .eyebrow").textContent.trim(),
      })`);
      await page.open("account", "document.querySelector('#view-account .reference-security-posture')");
      // A health check that needs attention.
      await page.evaluate(`(() => { state.healthChecks = [...(state.healthChecks || []), {key: "routes", name: "Enabled route assignments", status: "warning", detail: ""}]; navigate("dashboard"); navigate("account"); })()`);
      await sleep(800);
      seen.account = await page.evaluate(`({
        status: document.querySelector("#reference-system-status b")?.textContent.trim(),
        mfaMarker: getComputedStyle(document.getElementById("reference-mfa-posture"), "::before").content,
        tokenHeadingInPanel: Boolean(document.querySelector("#account-api-tokens > .table-panel > .section-toolbar:first-child h2")),
      })`);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        const found = await page.evaluate(`(() => {
          const problems = [];
          for (const value of document.querySelectorAll("#view-account .reference-posture-block strong")) {
            const divider = value.closest(".reference-posture-block").nextElementSibling;
            if (divider && divider.classList.contains("reference-posture-divider") && divider.getBoundingClientRect().top - value.getBoundingClientRect().bottom < 6) problems.push("value touches the divider: " + value.textContent);
          }
          const badge = document.getElementById("reference-system-status");
          const card = badge.closest(".reference-access-status");
          if (badge.getBoundingClientRect().right > card.getBoundingClientRect().right + 1) problems.push("status badge runs out of its card");
          return problems;
        })()`);
        for (const problem of found) problems.push(`${width}px: ${problem}`);
        await page.evaluate(`document.querySelector("#view-account .reference-security-posture").scrollIntoView({block: "center"})`);
        await pageShot(page, `security-${language}-${width}`);
      }
      await pageWidth(page, 1440);
      await page.evaluate(`document.querySelector("#account-api-tokens").scrollIntoView({block: "start"})`);
      await pageShot(page, `tokens-${language}-1440`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.equal(seen.settings.note, tr("Saved changes apply from the next scheduled run."));
    assert.ok(!seen.settings.badges.includes(tr("Database")) && !seen.settings.badges.includes("Database"), seen.settings.badges.join(", "));
    assert.equal(seen.settings.eyebrow, tr("Integration behavior"));
    assert.equal(seen.account.status, tr("A health check needs attention"));
    assert.equal(seen.account.mfaMarker, '"○"');
    assert.equal(seen.account.tokenHeadingInPanel, true);
    assert.deepEqual(problems, []);
  });
}

// Backup
// confirmations name the destination and the snapshot's date (not its ID),
// the container path is not cut, and September is "Sep" like the other
// months.
test("Backups confirmations, path and month names", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/backup-targets") body.targets = body.targets.map((target, index) => index === 0 ? {...target, local_path: "/nowlert/state/mounts/fd320c39a1b2c3d4e5f60718293a4b5c/backups"} : target);
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {transform});
  const seen = {};
  try {
    await page.open("backups", "document.querySelector('#backup-destinations-panel tbody tr [data-action=\"delete-backup-target\"]') && document.querySelector('[data-action=\"restore-backup\"]')");
    seen.path = await page.evaluate(`(() => { const code = document.querySelector("#backup-destinations-panel tbody tr td:nth-child(4) code"); return {cut: code.scrollWidth > code.clientWidth + 1, text: code.textContent}; })()`);
    seen.delete = await page.evaluate(`(async () => {
      const button = document.querySelector('#backup-destinations-panel tbody tr [data-action="delete-backup-target"]');
      const name = button.closest("tr").querySelector("strong").textContent.trim();
      button.click();
      await new Promise((r) => setTimeout(r, 300));
      const result = {title: document.getElementById("confirm-title").textContent, name};
      document.getElementById("confirm-cancel").click();
      return result;
    })()`);
    seen.restore = await page.evaluate(`(async () => {
      const button = document.querySelector('[data-action="restore-backup"]');
      const id = button.dataset.id;
      button.click();
      await new Promise((r) => setTimeout(r, 300));
      const result = {message: document.getElementById("confirm-message").textContent, id, date: formatTime(state.backups.find((item) => item.id === id).created_at)};
      await new Promise((r) => setTimeout(r, 100));
      return result;
    })()`);
    await pageShot(page, "restore-confirm-en-GB-1440");
    await page.evaluate(`document.getElementById("confirm-cancel").click()`);
    seen.september = await page.evaluate(`formatTime(Date.UTC(2026, 8, 28, 9, 0) / 1000)`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(seen.path.cut, false, seen.path.text);
  assert.equal(seen.delete.title, `Delete backup destination “${seen.delete.name}”?`);
  assert.ok(!seen.restore.message.includes(seen.restore.id), seen.restore.message);
  assert.ok(seen.restore.message.includes(seen.restore.date), seen.restore.message);
  assert.match(seen.september, /28 Sep 2026/);
});

// The destination cards and editor.
for (const language of ["en-GB", "de-DE"]) {
  test(`destination cards and editor wording in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const ADMIN = "fac6a8c8b707507a724c136584acb7ee";
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/destinations") {
        body.destinations = body.destinations.map((item, index) => ({
          ...item,
          owner_user_id: ADMIN,
          owned: true,
          secret_configured: true,
          ...(index === 0 ? {last_test_at: 1795899825, last_test_outcome: "failed", last_test_response_status: 404, last_test_safe_error: "destination returned HTTP 404"} : {}),
        }));
      }
      return body;
    };
    const page = await webuiLows(binary, language, {transform});
    const seen = {};
    try {
      await page.open("destinations", "document.querySelector('#destination-list .resource-card [data-action=\"delete-destination\"]')");
      seen.detail = await page.evaluate(`document.querySelector("#destination-list .destination-test-detail")?.textContent || ""`);
      seen.actions = await page.evaluate(`[...document.querySelectorAll("#destination-list .resource-card")].filter((card) => card.querySelector('[data-action="delete-destination"]')).map((card) => {
        const tops = [...card.querySelector(".resource-actions").children].map((node) => Math.round(node.getBoundingClientRect().top));
        const widths = [...card.querySelector(".resource-actions").children].map((node) => Math.round(node.getBoundingClientRect().width));
        return {rows: new Set(tops).size, uneven: Math.max(...widths) - Math.min(...widths) > 4};
      })`);
      await pageShot(page, `destination-cards-${language}-1440`);
      seen.editor = await page.evaluate(`(async () => {
        const wait = () => new Promise((r) => setTimeout(r, 500));
        const result = {};
        for (const type of ["discord", "slack", "teams", "webhook", "email"]) {
          const item = state.destinations.find((entry) => entry.output_type === type);
          if (!item) continue;
          openDestination(item.id);
          await wait();
          result[type] = Boolean(document.getElementById("destination-url-hidden-note")?.getClientRects().length);
          document.getElementById("destination-dialog").close();
        }
        openDestination();
        await wait();
        const select = document.getElementById("destination-type");
        select.value = "email"; select.dispatchEvent(new Event("change", {bubbles: true}));
        await wait();
        result.replyTo = document.querySelector('[data-field="reply_to"]').closest("label").querySelector("span").textContent.trim();
        select.value = "nowlert_mobile"; select.dispatchEvent(new Event("change", {bubbles: true}));
        await wait();
        const status = document.querySelector("#destination-settings .mobile-connection-status");
        const help = document.querySelector("#destination-help, #destination-dialog .field-help");
        result.mobileSize = status ? getComputedStyle(status).fontSize : "";
        result.helpSize = getComputedStyle(document.querySelector("#destination-dialog .field-help")).fontSize;
        document.getElementById("destination-dialog").close();
        result.testLabel = capitalize("test");
        return result;
      })()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.match(seen.detail, /^[A-ZÄÖÜ]/, seen.detail);
    for (const card of seen.actions) {
      assert.equal(card.uneven, false, "the four actions have even widths");
      assert.ok(card.rows <= 2, JSON.stringify(card));
    }
    for (const type of ["discord", "slack", "teams", "webhook"]) if (type in seen.editor) assert.equal(seen.editor[type], true, `${type}: saved URL hint`);
    assert.equal(seen.editor.replyTo, tr("Reply-To"));
    if (language === "de-DE") assert.equal(seen.editor.replyTo, "Antwort an");
    assert.equal(seen.editor.mobileSize, seen.editor.helpSize);
    assert.equal(seen.editor.testLabel, tr("Test event"));
    if (language === "de-DE") assert.equal(seen.editor.testLabel, "Testereignis");
  });
}

// ---------------------------------------------------------------------------
// Delivery history, at
// 1440, 768 and 390px in en-GB and de-DE. I18N_PAGES_SHOTS=<folder> saves
// screenshots.
// ---------------------------------------------------------------------------

const PAGE_DELIVERY_READY = "document.querySelector('#view-deliveries .delivery-history-row')";
async function pageDeliveryEnter(page) {
  for (const type of ["keyDown", "keyUp"]) {
    await page.browser.send("Input.dispatchKeyEvent", {type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? {text: "\r"} : {})}, page.sessionId);
  }
  await sleep(900);
}
// Selects a row by a click, as a reader does, and waits for the inspector.
function pageDeliverySelect(index) {
  return `(async () => {
    const row = document.querySelectorAll("#view-deliveries .delivery-history-row")[${index}];
    row.scrollIntoView({block: "center"});
    await new Promise((resolve) => setTimeout(resolve, 150));
    row.focus();
    row.click();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return row.dataset.deliveryHistoryId;
  })()`;
}

// A severity has one name on the page. The stub sends "info" and
// "information" (and an event status "information"); the list pills, the
// inspector's pill, its Status & outcome pill and its Severity and Status
// tags all read the label of "information".
for (const language of ["en-GB", "de-DE"]) {
  test(`one name for the information severity on Delivery history in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("deliveries", PAGE_DELIVERY_READY);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        const index = await page.evaluate(`state.deliveries.findIndex((item) => item.severity === "info" && item.event_status === "information")`);
        if (index < 0) { problems.push("the stub has no info row"); break; }
        await page.evaluate(pageDeliverySelect(index));
        const found = await page.evaluate(`(() => {
          const expected = capitalize("information");
          const problems = [];
          const rows = [...document.querySelectorAll("#view-deliveries .delivery-history-row")];
          state.deliveries.forEach((item, index) => {
            if (!["info", "information", "informational"].includes(String(item.severity).toLowerCase())) return;
            const pill = rows[index]?.querySelector(".badge")?.textContent.trim();
            if (pill !== expected) problems.push("row " + (index + 1) + " (" + item.severity + ") says " + pill);
          });
          const detail = document.getElementById("delivery-history-detail");
          const heading = detail.querySelector(".delivery-history-detail-heading .badge")?.textContent.trim();
          if (heading !== expected) problems.push("the inspector pill says " + heading);
          const status = [...detail.querySelectorAll(".delivery-history-status-row .badge")].map((node) => node.textContent.trim());
          if (!status.includes(expected)) problems.push("Status & outcome says " + status.join(", "));
          for (const label of ["Severity:", "Status:"]) {
            const tag = [...detail.querySelectorAll(".delivery-history-tag-copy")].find((node) => node.firstChild.textContent.trim() === t(label));
            const value = tag?.querySelector("strong")?.textContent.trim();
            if (value !== expected) problems.push(label + " tag says " + value);
          }
          return problems;
        })()`);
        for (const problem of found) problems.push(`${width}px: ${problem}`);
        await page.evaluate(`document.getElementById("delivery-history-detail").scrollIntoView({block: "start"})`);
        await pageShot(page, `deliveries-severity-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// A long title wraps in the inspector heading and the time under
// it is shown whole, on one line, inside the panel.
function pageLongDeliveryTitle(pathname, body) {
  if (pathname.startsWith("/api/v2/deliveries") && Array.isArray(body.deliveries) && body.deliveries[0]) {
    Object.assign(body.deliveries[0], {device_name: "synthetic-drive-01", event_name: "Drive 3 temperature back to normal after the cooling fan restarted"});
  }
  return body;
}
for (const language of ["en-GB", "de-DE"]) {
  test(`the Delivery history inspector wraps its title and keeps the time whole in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language, {transform: pageLongDeliveryTitle});
    const problems = [];
    try {
      await page.open("deliveries", PAGE_DELIVERY_READY);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        await page.evaluate(pageDeliverySelect(0));
        const found = await page.evaluate(`(() => {
          const problems = [];
          const item = state.deliveries[0];
          const identity = document.querySelector("#view-deliveries .delivery-history-detail-identity");
          const title = identity.querySelector("strong");
          const small = identity.querySelector("small");
          if (title.textContent.trim() !== "synthetic-drive-01 | " + item.event_name) problems.push("title text: " + title.textContent);
          for (const node of [title, small]) {
            if (node.scrollWidth > node.clientWidth + 1) problems.push(node.tagName + " is cut (" + node.scrollWidth + " > " + node.clientWidth + ")");
          }
          const time = formatTime(item.completed_at || item.created_at);
          const walker = document.createTreeWalker(small, NodeFilter.SHOW_TEXT);
          let range = null;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.data.indexOf(time);
            if (at >= 0) { range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + time.length); }
          }
          if (!range) return problems.concat("the time " + time + " is not in the heading");
          const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
          if (new Set(rects.map((rect) => Math.round(rect.top))).size > 1) problems.push("the time is split over two lines");
          const panel = document.getElementById("delivery-history-detail").getBoundingClientRect();
          const box = small.getBoundingClientRect();
          if (rects.some((rect) => rect.right > Math.min(panel.right, box.right) + 1)) problems.push("the time runs past the heading");
          return problems;
        })()`);
        for (const problem of found) problems.push(`${width}px: ${problem}`);
        await page.evaluate(`document.getElementById("delivery-history-detail").scrollIntoView({block: "start"})`);
        await pageShot(page, `deliveries-inspector-heading-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// While the inspector is under the list, it starts with a
// translated Back to list button; Enter on it brings the selected row back
// into view with keyboard focus. Beside the list (1440px) it is not shown.
for (const language of ["en-GB", "de-DE"]) {
  test(`Back to list returns from the stacked Delivery history inspector in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("deliveries", PAGE_DELIVERY_READY);
      await page.evaluate(PAGE_NAME);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width, width < 500 ? 844 : 900);
        const id = await page.evaluate(pageDeliverySelect(3));
        const back = await page.evaluate(`(() => {
          const name = t("Back to list");
          const button = [...document.querySelectorAll("#delivery-history-detail button")].find((node) => pageName(node) === name);
          if (!button) return {found: false, name};
          button.setAttribute("data-test-back", "");
          const box = button.getBoundingClientRect();
          return {found: true, name, shown: button.getClientRects().length > 0, inView: box.top >= 0 && box.bottom <= innerHeight};
        })()`);
        if (language !== "en-GB" && back.name === "Back to list") problems.push("Back to list is not translated");
        if (width >= 1400) {
          if (back.found && back.shown) problems.push(`${width}px: Back to list is shown beside the list`);
          continue;
        }
        if (!back.found || !back.shown) { problems.push(`${width}px: no Back to list button in the inspector`); continue; }
        if (!back.inView) problems.push(`${width}px: Back to list is not in view after selecting a row`);
        await page.evaluate(`document.querySelector("[data-test-back]").focus()`);
        await pageShot(page, `deliveries-back-${language}-${width}`);
        await pageDeliveryEnter(page);
        const after = await page.evaluate(`(() => {
          const active = document.activeElement;
          const box = active.getBoundingClientRect();
          return {id: active.dataset?.deliveryHistoryId || "", row: active.classList.contains("delivery-history-row"), inView: box.top >= 0 && box.bottom <= innerHeight};
        })()`);
        if (!after.row || after.id !== id) problems.push(`${width}px: focus is not on the selected row after Back to list`);
        if (!after.inView) problems.push(`${width}px: the selected row is not in view after Back to list`);
        await pageShot(page, `deliveries-back-done-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// The default 7-day range finds nothing while older events exist.
// The list says the date range hides them, offers Show all dates, and shows
// no pager; Show all dates sets the range to All dates and loads the events.
function pageEmptyWeek(request, url, response) {
  if (!url.pathname.startsWith("/api/v2/deliveries/page/") || url.searchParams.get("range") === "all") return false;
  response.writeHead(200, {"Content-Type": "application/json"});
  response.end(JSON.stringify({deliveries: [], pagination: {page: 1, page_size: 25, total: 0, total_pages: 1}, filter_options: {sources: ["checkmk"], severities: ["information"], outcomes: ["delivered"]}}));
  return true;
}
for (const language of ["en-GB", "de-DE"]) {
  test(`an empty date range on Delivery history offers Show all dates and no pager in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language, {handle: pageEmptyWeek});
    const problems = [];
    const pagerShown = `[...document.querySelectorAll("#view-deliveries .qa-pagination-row, #delivery-pagination")].some((node) => node.getClientRects().length > 0)`;
    try {
      await page.open("deliveries", "document.querySelector('#delivery-list .delivery-history-empty')");
      await page.evaluate(PAGE_NAME);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width);
        const before = await page.evaluate(`(() => {
          const empty = document.querySelector("#delivery-list .delivery-history-empty");
          const name = t("Show all dates");
          const button = empty && [...empty.querySelectorAll("button")].find((node) => pageName(node) === name);
          return {
            range: document.getElementById("delivery-history-range-filter").value,
            text: empty?.textContent || "",
            says: (empty?.textContent || "").includes(t("No delivery events in this date range")),
            button: Boolean(button && button.getClientRects().length),
            pager: ${pagerShown},
          };
        })()`);
        if (before.range !== "7d") problems.push(`${width}px: the default range is ${before.range}`);
        if (!before.says) problems.push(`${width}px: the empty list does not name the date range ("${before.text.trim()}")`);
        if (!before.button) problems.push(`${width}px: no Show all dates button`);
        if (before.pager) problems.push(`${width}px: a pager is shown under the empty list`);
        await page.evaluate(`document.querySelector("#view-deliveries .delivery-history-list-panel").scrollIntoView({block: "start"})`);
        await pageShot(page, `deliveries-empty-range-${language}-${width}`);
      }
      await pageWidth(page, 1440);
      const shown = await page.evaluate(`(async () => {
        const name = t("Show all dates");
        const button = [...document.querySelectorAll("#delivery-list .delivery-history-empty button")].find((node) => pageName(node) === name);
        if (!button) return null;
        button.click();
        for (let tries = 0; tries < 20 && !document.querySelector("#view-deliveries .delivery-history-row"); tries += 1) await new Promise((resolve) => setTimeout(resolve, 250));
        await new Promise((resolve) => setTimeout(resolve, 400));
        return {
          range: document.getElementById("delivery-history-range-filter").value,
          rows: document.querySelectorAll("#view-deliveries .delivery-history-row").length,
          pager: ${pagerShown},
          focus: document.activeElement?.classList.contains("delivery-history-row") || false,
        };
      })()`);
      if (!shown) problems.push("Show all dates could not be pressed");
      else {
        if (shown.range !== "all") problems.push(`Show all dates left the range at ${shown.range}`);
        if (!shown.rows) problems.push("Show all dates loaded no events");
        if (!shown.pager) problems.push("the pager is not back with the events");
        if (!shown.focus) problems.push("focus is lost after Show all dates");
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// On phones (up to 560px) the four selects and Clear filters fold
// behind a Filters button beside the search, which says how many filters are
// active; the list starts in the first screen. Wider, every filter is shown
// and there is no Filters button.
for (const language of ["en-GB", "de-DE"]) {
  test(`Delivery history filters fold behind a Filters button on phones in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    const look = `(() => {
      const shown = (node) => Boolean(node && node.getClientRects().length);
      const toggle = [...document.querySelectorAll("#view-deliveries .delivery-history-filters button")].find((node) => node.hasAttribute("aria-expanded"));
      const selects = [...document.querySelectorAll("#view-deliveries .delivery-history-filters select")];
      return {
        toggle: shown(toggle),
        expanded: toggle?.getAttribute("aria-expanded") || "",
        name: toggle ? pageName(toggle) : "",
        count: toggle?.querySelector(".delivery-history-filter-count:not([hidden])")?.textContent.trim() || "",
        selects: selects.filter(shown).length,
        search: shown(document.getElementById("delivery-search")),
        listTop: Math.round(document.querySelector("#view-deliveries .delivery-history-list-panel").getBoundingClientRect().top + scrollY),
      };
    })()`;
    try {
      await page.open("deliveries", PAGE_DELIVERY_READY);
      await page.evaluate(PAGE_NAME);
      for (const width of [1440, 768]) {
        await pageWidth(page, width);
        const state = await page.evaluate(look);
        if (state.toggle) problems.push(`${width}px: a Filters button is shown`);
        if (state.selects !== 4) problems.push(`${width}px: ${state.selects} of 4 filter selects are shown`);
      }
      await pageWidth(page, 390, 844);
      await page.evaluate("window.scrollTo(0, 0)");
      let state = await page.evaluate(look);
      await pageShot(page, `deliveries-filters-${language}-390`);
      if (!state.toggle) problems.push("390px: no Filters button");
      if (state.expanded !== "false") problems.push(`390px: the filters start with aria-expanded="${state.expanded}"`);
      if (state.selects) problems.push(`390px: ${state.selects} filter selects are shown while folded`);
      if (!state.search) problems.push("390px: the search is hidden");
      if (state.listTop > 844 / 2) problems.push(`390px: the list starts at ${state.listTop}px`);
      if (state.toggle) {
        const filtersName = await page.evaluate(`t("Filters")`);
        if (state.name !== filtersName) problems.push(`390px: the button is named "${state.name}"`);
        await page.evaluate(`[...document.querySelectorAll("#view-deliveries .delivery-history-filters button")].find((node) => node.hasAttribute("aria-expanded")).focus()`);
        await pageDeliveryEnter(page);
        state = await page.evaluate(look);
        if (state.expanded !== "true" || state.selects !== 4) problems.push(`390px: Enter on Filters shows ${state.selects} selects (aria-expanded="${state.expanded}")`);
        await page.evaluate(`(() => {
          const select = document.getElementById("delivery-history-outcome-filter");
          select.value = select.options[1].value;
          select.dispatchEvent(new Event("change"));
        })()`);
        await sleep(1200);
        state = await page.evaluate(look);
        const activeName = await page.evaluate(`t("Filters, {0} active", formatNumber(1))`);
        if (state.count !== "1") problems.push(`390px: the button counts "${state.count}" active filters, not 1`);
        if (state.name !== activeName) problems.push(`390px: the button is named "${state.name}", not "${activeName}"`);
        await pageShot(page, `deliveries-filters-open-${language}-390`);
        await page.evaluate(`[...document.querySelectorAll("#view-deliveries .delivery-history-filters button")].find((node) => node.hasAttribute("aria-expanded")).focus()`);
        await pageDeliveryEnter(page);
        state = await page.evaluate(look);
        if (state.expanded !== "false" || state.selects) problems.push("390px: Enter again does not fold the filters");
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// ---------------------------------------------------------------------------
// Routing Flow, Dashboard and Settings.
// ---------------------------------------------------------------------------

// A Routing Flow where the filter's five integrations have
// routes through it, three fallback routes (HTTP, Redfish, SMTP), a Dell
// iDRAC route, and every destination and link enabled.
function pageRoutingFlow(pathname, body) {
  if (!pathname.startsWith("/api/v2/routing-flow/")) return body;
  const zero = {received: 0, filtered: 0, delivered: 0, pending: 0, failed: 0};
  const filter = body.filters[0];
  const names = {grafana: "Grafana", qnap: "QNAP", truenas: "TrueNAS", unifi_network: "UniFi Network", unifi_drive: "UniFi Drive"};
  filter.filter_name = "CE - Discord Filter 1";
  filter.sources.forEach((source, index) => {
    const id = filter.route_ids[index];
    body.routes.push({id, name: `Route ${source}`, source, integration_name: names[source], input_type: "http", enabled: true, destination_ids: [filter.destination_id], metrics: {...zero}});
    body.links.push({route_id: id, destination_id: filter.destination_id, enabled: true, fallback: false, policies: filter.policies.filter((policy) => policy.source === source), filter_ids: [filter.id], direct: false, metrics: {...zero}});
  });
  Object.assign(filter, {active_sources: [...filter.sources], active_count: filter.sources.length});
  for (const destination of body.destinations) destination.enabled = true;
  for (const route of body.routes) {
    if (body.links.some((link) => link.route_id === route.id)) continue;
    body.links.push({route_id: route.id, destination_id: route.destination_ids[0], enabled: true, fallback: route.source === "*", policies: [], filter_ids: [], direct: true, metrics: {...zero}});
  }
  return body;
}
const PAGE_CATALOGUE = (language) => {
  const code = language.split("-")[0];
  const translations = code === "en" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", `${code}.json`), "utf8"));
  return new Proxy(translations, {get: (target, key) => target[key] ?? key});
};
// The lines a text takes on screen.
const PAGE_LINES = `window.pageLines = (node) => {
  const range = document.createRange();
  range.selectNodeContents(node);
  return new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size;
};`;

// The three fallback route nodes are named after their input
// ("Fallback (HTTP)"), not all "Fallback".
for (const language of ["en-GB", "de-DE"]) {
  test(`Routing Flow names each fallback route by its input in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = PAGE_CATALOGUE(language);
    const page = await webuiLows(binary, language, {transform: pageRoutingFlow});
    let nodes;
    try {
      await page.open("routing-flow", "document.querySelector('.rf-filter-card')");
      nodes = await page.evaluate(`[...document.querySelectorAll(".rf-node.rf-route")].map((node) => [node.querySelector("strong").textContent.trim(), node.getAttribute("aria-label")])`);
      for (const width of [1440, 390]) {
        await pageWidth(page, width, 1400);
        await pageShot(page, `routing-flow-nodes-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    const names = nodes.map(([name]) => name);
    const fallback = ["HTTP", "Redfish", "SMTP"].map((input) => catalogue["Fallback ({0})"].replace("{0}", catalogue[input]));
    assert.deepEqual(names.filter((name) => fallback.includes(name)).sort(), [...fallback].sort(), JSON.stringify(names));
    assert.equal(new Set(names).size, names.length, `every route node has its own name: ${JSON.stringify(names)}`);
    for (const [name, label] of nodes) assert.ok(label.startsWith(`${name}: `), label);
  });
}

// No text of the filter card is smaller than 11px, none
// is cut off or runs out of the card, and the card title wraps or ends with
// an ellipsis and has a tooltip with the whole name.
for (const language of ["en-GB", "de-DE"]) {
  test(`the Routing Flow filter card is legible and cuts nothing in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language, {transform: pageRoutingFlow});
    const problems = [];
    try {
      await page.open("routing-flow", "document.querySelector('.rf-filter-card')");
      await page.evaluate(PAGE_NAME);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width, 1400);
        const found = await page.evaluate(`(() => {
          const problems = [];
          const card = document.querySelector(".rf-filter-card");
          const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const node = walker.currentNode.parentElement;
            const text = walker.currentNode.textContent.trim();
            if (!text || !node.getClientRects().length || node.closest("[hidden], [popover]")) continue;
            const size = parseFloat(getComputedStyle(node).fontSize);
            if (size < 11) problems.push(text + " at " + size + "px");
            if (!pageInside(node, card)) problems.push(text + " runs out of the card");
            if (node.matches(".rf-filter-card-title")) continue;
            if (pageCut(node) && getComputedStyle(node).textOverflow !== "ellipsis") problems.push("cut: " + text);
          }
          const title = card.querySelector(".rf-filter-card-title");
          if (title.title !== title.textContent) problems.push("the title has no tooltip");
          const cut = title.scrollHeight > title.clientHeight + 1 || pageCut(title);
          if (cut && getComputedStyle(title).textOverflow !== "ellipsis") problems.push("the title is cut without an ellipsis");
          return problems;
        })()`);
        for (const problem of found) problems.push(`${width}px: ${problem}`);
        await page.evaluate(`document.querySelector(".rf-filter-card").scrollIntoView({block: "center"})`);
        await pageShot(page, `filter-card-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// The stacked Routing Flow (below 641px) has no zoom, Fit to view
// or minimap, which do nothing there, and its sections have their headings
// above them; the connected graph keeps its controls.
test("the stacked Routing Flow has section headings and no zoom controls", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const results = {};
  for (const language of ["en-GB", "de-DE"]) {
    const page = await webuiLows(binary, language, {transform: pageRoutingFlow});
    try {
      await page.open("routing-flow", "document.querySelector('.rf-filter-card')");
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width, 1400);
        results[`${language} ${width}`] = await page.evaluate(`(() => {
          const shown = (node) => Boolean(node && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
          const graph = document.getElementById("rf-graph");
          const order = [];
          for (const kind of ["route", "filter", "destination"]) {
            const heading = graph.querySelector('.rf-column-heading[data-kind="' + kind + '"]');
            const nodes = [...graph.querySelectorAll(".rf-node.rf-" + kind)];
            order.push({kind, heading: shown(heading), top: heading ? heading.getBoundingClientRect().top : null,
              first: Math.min(...nodes.map((node) => node.getBoundingClientRect().top)), last: Math.max(...nodes.map((node) => node.getBoundingClientRect().bottom))});
          }
          return {
            mode: graph.dataset.layoutMode,
            controls: ["rf-minus", "rf-plus", "rf-zoom-value", "rf-fit", "rf-minimap"].filter((id) => shown(document.getElementById(id))),
            order,
          };
        })()`);
        if (width === 390) {
          await page.evaluate(`document.querySelector('.rf-column-heading[data-kind="filter"]').scrollIntoView({block: "start"})`);
          await pageShot(page, `stacked-${language}-${width}`);
          await page.evaluate(`document.getElementById("rf-graph").lastElementChild.scrollIntoView({block: "end"})`);
          await pageShot(page, `stacked-end-${language}-${width}`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  for (const [key, result] of Object.entries(results)) {
    if (key.endsWith(" 390")) {
      assert.equal(result.mode, "stacked", key);
      assert.deepEqual(result.controls, [], `${key}: no graph controls in the stacked list`);
      let previous = -Infinity;
      for (const section of result.order) {
        assert.ok(section.heading, `${key}: the ${section.kind} heading is shown`);
        assert.ok(section.top >= previous && section.top < section.first, `${key}: the ${section.kind} heading is above its nodes ${JSON.stringify(result.order)}`);
        previous = section.last;
      }
    } else {
      assert.deepEqual(result.controls, ["rf-minus", "rf-plus", "rf-zoom-value", "rf-fit", "rf-minimap"], key);
    }
  }
});

// The UniFi and Dell EMC wordmarks fill their icon box instead of
// a thin line in the middle of a square (Routing Flow nodes and filter card,
// Dashboard activity, the Manage routes list), and Dell has no white tile.
// The marks are cropped asset files, so no Chromium-only object-view-box is
// used; the glyph height is read from the loaded image's own pixels.
const PAGE_GLYPHS = `window.pageGlyphShare = (img) => {
  const style = getComputedStyle(img);
  const box = img.getBoundingClientRect();
  const width = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
  const height = box.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
  const context = canvas.getContext("2d");
  context.drawImage(img, 0, 0);
  const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let top = canvas.height, bottom = -1;
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      if (data[(y * canvas.width + x) * 4 + 3] > 24) { top = Math.min(top, y); bottom = Math.max(bottom, y); break; }
    }
  }
  const scale = Math.min(width / img.naturalWidth, height / img.naturalHeight);
  return (bottom - top + 1) * scale / Math.min(width, height);
};
window.pageLogos = (root) => [...root.querySelectorAll('img.source-product-icon[data-source-key="unifi_network"], img.source-product-icon[data-source-key="dell_idrac"]')]
  .filter((img) => img.getClientRects().length && img.complete && img.naturalWidth)
  .map((img) => ({key: img.dataset.sourceKey, where: (img.parentElement.className || img.parentElement.tagName).toString().slice(0, 40), share: Math.round(pageGlyphShare(img) * 100) / 100, background: getComputedStyle(img).backgroundColor, viewBox: getComputedStyle(img).objectViewBox || "none", src: img.getAttribute("src")}));`;
test("UniFi and Dell logos fill their icon box", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const logos = [];
  const page = await webuiLows(binary, "en-GB", {transform: pageRoutingFlow});
  try {
    await page.open("routing-flow", "document.querySelector('.rf-filter-card')");
    await page.evaluate(PAGE_GLYPHS);
    logos.push(...(await page.evaluate(`pageLogos(document.querySelector(".rf-page"))`)).map((item) => ({...item, page: "routing-flow"})));
    await pageWidth(page, 1440, 1400);
    await pageShot(page, "routing-flow-routes-en-GB-1440");
    await page.open("dashboard", "document.querySelector('#view-dashboard .ops-activity-row img.source-product-icon')");
    await page.evaluate(PAGE_GLYPHS);
    logos.push(...(await page.evaluate(`pageLogos(document.getElementById("view-dashboard"))`)).map((item) => ({...item, page: "dashboard"})));
    await page.evaluate(`document.querySelector("#view-dashboard .ops-activity-panel").scrollIntoView({block: "center"})`);
    await pageShot(page, "dashboard-en-GB-1440");
    // Manage routes draws the integration icon in a 22 x 18px box.
    await page.open("destinations", "state.destinations && state.destinations.length && (state.actualRoutes || state.routes || []).length");
    await page.evaluate(PAGE_GLYPHS);
    await page.evaluate(`(async () => {
      openDestination(state.destinations[0].id);
      await new Promise((resolve) => setTimeout(resolve, 800));
      document.getElementById("destination-routes-toggle").click();
      await new Promise((resolve) => setTimeout(resolve, 800));
    })()`);
    logos.push(...(await page.evaluate(`pageLogos(document.getElementById("destination-route-options"))`)).map((item) => ({...item, page: "manage-routes"})));
    await pageShot(page, "manage-routes-en-GB-1440");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const where of ["routing-flow:dell_idrac", "routing-flow:unifi_network", "dashboard:unifi_network", "manage-routes:dell_idrac"]) {
    assert.ok(logos.some((item) => `${item.page}:${item.key}` === where), `${where} is on the page: ${JSON.stringify(logos)}`);
  }
  for (const item of logos) {
    assert.ok(item.share >= 0.25, `the ${item.key} glyph is only ${item.share} of its box (${item.page}, ${item.where})`);
    assert.equal(item.viewBox, "none", `no Chromium-only crop (${item.page}, ${item.where})`);
    assert.match(item.src, /-mark\.png/, `the cropped mark asset (${item.page}, ${item.where})`);
    if (item.key === "dell_idrac") assert.match(item.background, /rgba\(0, 0, 0, 0\)|transparent/, `no tile behind Dell (${item.page}, ${item.where})`);
  }
});

// No Settings or Dashboard panel is
// wider inside than its overflow:hidden box (a heading 4px wider than the
// panel), and "Save settings" stays on one line.
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL"]) {
  test(`Settings and Dashboard panels clip nothing in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      for (const [view, ready] of [["settings", "document.querySelector('#view-settings article.settings-card') && document.querySelector('.reference-preference-save-note')"], ["dashboard", "document.querySelector('#view-dashboard .ops-panel-heading')"]]) {
        await page.open(view, ready);
        await page.evaluate(PAGE_LINES);
        for (const width of [1440, 768, 390]) {
          await pageWidth(page, width);
          const found = await page.evaluate(`(() => {
            const problems = [];
            for (const panel of document.querySelectorAll("#view-${view} :is(article.panel, .housekeeping-retention-panel, .housekeeping-runs-panel)")) {
              if (!panel.getClientRects().length || getComputedStyle(panel).overflowX === "visible") continue;
              if (panel.scrollWidth > panel.clientWidth) problems.push(panel.className + " is " + panel.scrollWidth + "px wide inside a " + panel.clientWidth + "px box");
            }
            const save = document.querySelector("#view-settings #preferences-form button[type=submit]");
            if (save && save.getClientRects().length) {
              // The label beside the save icon is one line.
              const saveLabel = save.querySelector(":scope > span:not(.backup-action-icon)") || save;
              if (pageLines(saveLabel) > 1) problems.push("Save settings takes " + pageLines(saveLabel) + " lines");
              const card = save.closest("article").getBoundingClientRect(), box = save.getBoundingClientRect();
              if (box.left < card.left || box.right > card.right) problems.push("Save settings runs out of its card");
            }
            return problems;
          })()`);
          for (const problem of found) problems.push(`${view} ${width}px: ${problem}`);
          if (language === "en-GB" || language === "de-DE") {
            await page.evaluate(`document.querySelector("#view-${view} article.panel")?.scrollIntoView({block: "start"})`);
            await pageShot(page, `${view}-${language}-${width}`);
          }
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual([...new Set(problems)], []);
  });
}

// The Workspace Summary title takes at most two lines where it
// shares its row with the tiles.
test("the Workspace Summary title takes at most two lines", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const lines = {};
  for (const language of ["en-GB", "de-DE"]) {
    const page = await webuiLows(binary, language);
    try {
      await page.open("dashboard", "document.querySelector('.ops-workspace-summary-copy strong')");
      await page.evaluate(PAGE_LINES);
      for (const width of [1920, 1440, 1366, 1280, 1181]) {
        await pageWidth(page, width);
        lines[`${language} ${width}`] = await page.evaluate(`pageLines(document.querySelector(".ops-workspace-summary-copy strong"))`);
        if (width === 1440) {
          await page.evaluate(`document.querySelector(".ops-workspace-summary").scrollIntoView({block: "center"})`);
          await pageShot(page, `workspace-summary-${language}-${width}`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  for (const [key, count] of Object.entries(lines)) assert.ok(count <= 2, `${key}: ${count} lines`);
});

// The delivery chart legend names the retry count as a state
// ("Wiederholung geplant", as in Routing Flow), not the verb "Wiederholen".
// Recent activity calls "info" Information.
test("the Dashboard legend names retries as a state", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const labels = {};
  for (const language of ["en-GB", "de-DE"]) {
    const page = await webuiLows(binary, language);
    try {
      await page.open("dashboard", "document.querySelector('#view-dashboard .ops-summary-metric.retry')");
      labels[language] = await page.evaluate(`document.querySelector("#view-dashboard .ops-summary-metric.retry .ops-summary-label").textContent.trim()`);
      // Recent activity names "info" Information.
      labels[`${language} severities`] = await page.evaluate(`[...document.querySelectorAll("#view-dashboard .ops-activity-row .ops-severity")].map((badge) => badge.textContent.trim())`);
      await page.evaluate(`document.querySelector("#view-dashboard .ops-chart-summary").scrollIntoView({block: "center"})`);
      await pageShot(page, `legend-${language}-1440`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  const german = PAGE_CATALOGUE("de-DE");
  assert.equal(labels["en-GB"], "Retry scheduled");
  assert.equal(labels["de-DE"], german["Retry scheduled"]);
  assert.notEqual(labels["de-DE"], "Wiederholen");
  for (const language of ["en-GB", "de-DE"]) {
    const catalogue = PAGE_CATALOGUE(language);
    const severities = labels[`${language} severities`];
    assert.ok(severities.includes(catalogue.Information), `${language}: ${JSON.stringify(severities)}`);
    assert.ok(!severities.includes(catalogue.Info), `${language}: ${JSON.stringify(severities)}`);
  }
});

// The Dashboard health list of dashboard.js shows the
// server's check name and status in the interface language, as the Audit log
// does ("Aktivierte Routenzuweisungen", "Fehlerfrei").
test("the Dashboard health list translates the check names", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/health-checks") body.checks.find((check) => check.key === "routes").name = "Enabled route assignments";
    return body;
  };
  const page = await webuiLows(binary, "de-DE", {transform, omitScripts: ["operations_dashboard.js", "operations_acceptance.js"]});
  let rows;
  try {
    await page.open("dashboard", "document.getElementById('dashboard-system-health')");
    // The checks arrive with the Audit log or a health run; load them here.
    await page.evaluate(`(async () => {
      state.healthChecks = (await (await fetch("/api/v2/health-checks", {credentials: "same-origin"})).json()).checks;
      renderDashboard();
    })()`);
    rows = await page.evaluate(`[...document.querySelectorAll(".dashboard-health-check")].map((row) => [...row.children].map((cell) => cell.textContent.trim()))`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  const german = PAGE_CATALOGUE("de-DE");
  assert.ok(rows.some(([name, status]) => name === german["Enabled route assignments"] && status === german.Healthy), JSON.stringify(rows));
  assert.ok(!rows.some(([name]) => name === "Enabled route assignments"), JSON.stringify(rows));
});

// The Users status badge is a switch (role, state, a name that says
// what pressing it does, a visible focus ring) and keeps its confirmation.
// The Backups destination column says "Mount host".
for (const language of ["en-GB", "de-DE"]) {
  test(`the Users status switch and the Backups Mount host column in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/users") body.users = body.users.map((item, index) => index === 2 ? {...item, enabled: false} : item);
      return body;
    };
    const page = await webuiLows(binary, language, {transform});
    const seen = {};
    try {
      await page.open("users", "document.querySelector('#view-users [data-action=\"toggle-user\"]:not([disabled])')");
      await page.evaluate(PAGE_NAME);
      seen.switches = await page.evaluate(`[...document.querySelectorAll('#view-users [data-action="toggle-user"]')].filter((node) => !node.disabled && node.getClientRects().length).map((node) => {
        const row = node.closest("tr");
        const user = state.users.find((item) => item.id === node.dataset.id);
        const knob = getComputedStyle(node, "::before");
        const word = node.parentElement.querySelector(".user-status-text");
        return {role: node.getAttribute("role"), checked: node.getAttribute("aria-checked"), enabled: user.enabled !== false, name: pageName(node), text: node.textContent.trim(), username: user.username, tone: node.classList.contains("success") ? "success" : node.classList.contains("danger") ? "danger" : "", knob: knob.content !== "none" && parseFloat(knob.width) > 0 ? getComputedStyle(node).getPropertyValue("--switch-knob").trim() || "72%" : "", beside: word?.textContent.trim() || "", besideVisible: Boolean(word?.getClientRects().length), besideHidden: word?.getAttribute("aria-hidden"), labelledby: node.getAttribute("aria-labelledby"), describedby: node.getAttribute("aria-describedby")};
      })`);
      await page.evaluate(`document.querySelector('#view-users [data-action="toggle-user"]:not([disabled])').focus()`);
      await pageKey(page, "Tab");
      await pageKey(page, "Tab", 8);
      seen.focus = await page.evaluate(`(() => { const node = document.activeElement; const style = getComputedStyle(node); return {isSwitch: node.matches('[role="switch"]'), outline: style.outlineStyle, width: parseFloat(style.outlineWidth)}; })()`);
      await page.evaluate(`document.activeElement.scrollIntoView({block: "center"})`);
      await pageShot(page, `users-switch-${language}-1440`);
      await page.evaluate(`document.activeElement.click()`);
      await sleep(400);
      seen.confirm = await page.evaluate(`document.getElementById("confirm-dialog").open`);
      await page.evaluate(`document.getElementById("confirm-cancel").click()`);
      await page.open("backups", "document.querySelector('#backup-destinations-panel tbody tr')");
      seen.header = await page.evaluate(`document.querySelector(".backup-destination-table thead th:nth-child(3)").textContent.trim()`);
      await page.evaluate(`document.querySelector("#backup-destinations-panel").scrollIntoView({block: "start"})`);
      await pageShot(page, `mount-host-${language}-1440`);
      await pageWidth(page, 390);
      seen.cardLabel = await page.evaluate(`getComputedStyle(document.querySelector("#backup-destinations-panel tbody tr td:nth-child(3)"), "::before").content`);
      await page.evaluate(`document.querySelector("#backup-destinations-panel").scrollIntoView({block: "start"})`);
      await pageShot(page, `mount-host-${language}-390`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.ok(seen.switches.length >= 2 && seen.switches.some((item) => !item.enabled), JSON.stringify(seen.switches));
    for (const item of seen.switches) {
      assert.equal(item.role, "switch");
      assert.equal(item.checked, String(item.enabled));
      // The switch shows no word,
      // only its knob and colour; its fixed name is "Account enabled:
      // <name>" and aria-checked carries the state. The state word beside
      // it changes with the state and is never the switch's label.
      assert.equal(item.text, "", "no text inside the switch");
      assert.equal(item.name, tr("Account enabled: {0}").replace("{0}", item.username));
      assert.equal(item.beside, tr(item.enabled ? "Enabled" : "Disabled"));
      assert.equal(item.besideVisible, true);
      assert.equal(item.besideHidden, "true");
      assert.equal(item.labelledby, null);
      assert.equal(item.describedby, null);
      assert.ok(!item.name.includes(tr("Disabled")), item.name);
      assert.equal(item.tone, item.enabled ? "success" : "danger");
      assert.equal(item.knob, item.enabled ? "72%" : "28%");
    }
    assert.equal(seen.focus.isSwitch, true);
    assert.equal(seen.focus.outline, "solid");
    assert.ok(seen.focus.width >= 2, JSON.stringify(seen.focus));
    assert.equal(seen.confirm, true, "the confirmation stays");
    assert.equal(seen.header, tr("Mount host"));
    assert.equal(seen.cardLabel, JSON.stringify(tr("Mount host")));
  });
}

// The profile menu's icons are aria-hidden SVGs, not
// text glyphs a screen reader or a font fallback would show.
test("profile menu icons are aria-hidden SVGs", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "de-DE");
  let found;
  try {
    await page.open("dashboard", "document.querySelector('#profile-menu-popover [data-action=\"logout\"] .profile-menu-label')");
    found = await page.evaluate(`(async () => {
      document.getElementById("profile-menu-button").click();
      await new Promise((r) => setTimeout(r, 300));
      return [...document.querySelectorAll("#profile-menu-popover [role=menuitem]")].filter((item) => item.getClientRects().length).map((item) => {
        const icon = item.querySelector(".profile-menu-icon");
        return {
          label: item.querySelector(".profile-menu-label")?.textContent,
          text: item.textContent.trim(),
          svg: Boolean(icon?.querySelector("svg path")),
          hidden: icon?.getAttribute("aria-hidden"),
        };
      });
    })()`);
    await pageShot(page, "profile-menu-icons-de-DE-1440");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.ok(found.length >= 2, JSON.stringify(found));
  for (const item of found) {
    assert.equal(item.svg, true, `${item.label}: no SVG icon`);
    assert.equal(item.hidden, "true", `${item.label}: icon not aria-hidden`);
    assert.equal(item.text, item.label, `${item.label}: text glyph "${item.text}"`);
  }
  assert.deepEqual(found.map((item) => item.label).filter((label) => label === "Sicherheit" || label === "Abmelden").length, 2);
});

// Users shows 20 per page (it was 6), and the
// profile chip names the role "Administrator" as the Account page does.
test("Users shows 20 per page and the role is Administrator", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const transform = (pathname, body) => {
    if (pathname !== "/api/v2/users") return body;
    const seed = body.users;
    body.users = Array.from({length: 12}, (_, index) => ({...seed[index % seed.length], id: `u${String(index).padStart(31, "0")}`, username: `user${index + 1}`}));
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {transform});
  let found;
  try {
    await page.open("users", "document.getElementById('reference-users-range') && /12/.test(document.getElementById('reference-users-range').textContent)");
    found = await page.evaluate(`({
      rows: document.querySelectorAll("#user-table tr[data-user-id]:not([hidden])").length,
      range: document.getElementById("reference-users-range").textContent,
      pages: document.querySelectorAll("#reference-users-pages button").length,
      chip: document.getElementById("profile-role").textContent,
      account: document.getElementById("account-role").textContent,
    })`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.deepEqual(found, {rows: 12, range: "Showing 1–12 of 12 users", pages: 1, chip: "Administrator", account: "Administrator"});
});

// Account dates (Member since, the session line) use
// the installation's language once the regional settings have loaded.
for (const language of ["de-DE", "fr-FR"]) {
  test(`Account dates are in the installation language in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    let found;
    try {
      await page.open("account", "state.preferencesLoaded && document.getElementById('reference-account-member-value')");
      await new Promise((resolve) => setTimeout(resolve, 400));
      found = await page.evaluate(`(() => {
        const english = /\\b\\d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec) \\d{4}\\b/;
        const texts = ["reference-account-member-value", "account-session"].map((id) => document.getElementById(id)?.textContent || "");
        return {texts, english: texts.filter((text) => english.test(text))};
      })()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.ok(found.texts.every(Boolean), JSON.stringify(found.texts));
    assert.deepEqual(found.english, []);
  });
}

// Profile menu overflow: the menu fits its longest
// item ("Nowlert neu starten" ran past its right edge in German), and stays
// inside the viewport, on a laptop and in the phone drawer.
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL"]) {
  test(`the profile menu fits its items in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    const measured = {};
    try {
      await page.open("dashboard", "document.querySelector('#profile-menu-popover [data-action=\"logout\"] .profile-menu-label') && !document.getElementById('platform-restart').hidden");
      for (const width of [1440, 390]) {
        await pageWidth(page, width);
        const found = await page.evaluate(`(async () => {
          const popover = document.getElementById("profile-menu-popover");
          if (!popover.hidden) document.getElementById("profile-menu-button").click();
          await new Promise((r) => setTimeout(r, 200));
          const chip = document.getElementById("profile-menu-button");
          if (!chip.getClientRects().length || chip.getBoundingClientRect().width === 0 || getComputedStyle(document.querySelector(".sidebar")).visibility === "hidden" || chip.getBoundingClientRect().right <= 0) {
            document.getElementById("mobile-menu").click();
            await new Promise((r) => setTimeout(r, 400));
          }
          chip.click();
          await new Promise((r) => setTimeout(r, 300));
          const box = popover.getBoundingClientRect();
          const items = [...popover.querySelectorAll("[role=menuitem]")].filter((item) => item.getClientRects().length).map((item) => {
            const label = item.querySelector(".profile-menu-label") || item;
            const range = document.createRange();
            range.selectNodeContents(label);
            const text = range.getBoundingClientRect();
            const row = item.getBoundingClientRect();
            const lineHeight = parseFloat(getComputedStyle(label).lineHeight) || parseFloat(getComputedStyle(label).fontSize) * 1.2;
            const lines = Math.round(label.getBoundingClientRect().height / lineHeight);
            return {label: label.textContent.trim(), right: Math.round(Math.max(text.right, row.right)), left: Math.round(Math.min(text.left, row.left)), overflow: item.scrollWidth - item.clientWidth, lines, words: label.textContent.trim().split(/\\s+/).length};
          });
          // The visible box: the menu cut by every ancestor that clips.
          let clipLeft = 0, clipRight = innerWidth;
          for (let node = popover.parentElement; node && node !== document.documentElement; node = node.parentElement) {
            if (/hidden|clip|auto|scroll/.test(getComputedStyle(node).overflowX)) { const r = node.getBoundingClientRect(); clipLeft = Math.max(clipLeft, r.left); clipRight = Math.min(clipRight, r.right); }
          }
          const result = {menu: {left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width)}, clip: {left: Math.round(clipLeft), right: Math.round(clipRight)}, viewport: innerWidth, items};
          return result;
        })()`);
        await pageShot(page, `profile-menu-fit-${language}-${width}`);
        await page.evaluate(`document.getElementById("profile-menu-button").click(); if (typeof setNavDrawer === "function") setNavDrawer(false);`);
        measured[width] = found;
        if (found.items.length < 3) problems.push(`${width}px: only ${found.items.length} items`);
        if (found.menu.left < 0 || found.menu.right > found.viewport) problems.push(`${width}px: menu ${found.menu.left}–${found.menu.right} outside the ${found.viewport}px viewport`);
        if (found.menu.left < found.clip.left - 1 || found.menu.right > found.clip.right + 1) problems.push(`${width}px: menu ${found.menu.left}–${found.menu.right} is cut at ${found.clip.left}–${found.clip.right}`);
        for (const item of found.items) {
          if (item.right > found.menu.right + 1 || item.left < found.menu.left - 1) problems.push(`${width}px: "${item.label}" ends at ${item.right}, menu at ${found.menu.right}`);
          if (item.overflow > 1) problems.push(`${width}px: "${item.label}" overflows its row by ${item.overflow}px`);
          if (item.lines > item.words) problems.push(`${width}px: "${item.label}" splits a word over ${item.lines} lines`);
        }
      }
      if (process.env.PROFILE_MENU_MEASURE) console.log(`MEASURE ${language} ${JSON.stringify(measured)}`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
  });
}

// An opener that is disabled by the time its dialog
// closes (Approve, right after its confirmation) cannot take focus, so the
// next visible, enabled fallback does.
test("a disabled opener hands focus to the next fallback when its dialog closes", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  let seen;
  try {
    await page.open("dashboard", "document.getElementById('profile-menu-button') && document.getElementById('confirm-dialog')");
    await pageWidth(page, 1440);
    seen = await page.evaluate(`(async () => {
      const opener = document.createElement("button");
      opener.type = "button";
      opener.id = "test-disabled-opener";
      opener.textContent = "Approve";
      document.querySelector("main, .workspace").prepend(opener);
      opener.focus();
      const dialog = document.getElementById("confirm-dialog");
      dialog.showModal();
      document.getElementById("confirm-cancel").focus();
      await new Promise((r) => setTimeout(r, 100));
      opener.disabled = true;
      dialog.close();
      await new Promise((r) => setTimeout(r, 200));
      const active = document.activeElement;
      const result = {openerVisible: opener.getClientRects().length > 0, active: active?.id || active?.tagName, visible: Boolean(active && active !== document.body && active.getClientRects().length), disabled: Boolean(active?.disabled)};
      opener.remove();
      return result;
    })()`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.deepEqual(seen, {openerVisible: true, active: "profile-menu-button", visible: true, disabled: false});
});

// The rendered restore confirmation starts with a
// capital letter in German and Dutch, where {0} ("den Snapshot vom …",
// "de snapshot van …") used to come first.
for (const language of ["de-DE", "nl-NL"]) {
  test(`the restore confirmation starts with a capital letter in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    let message;
    try {
      await page.open("backups", "document.querySelector('[data-action=\"restore-backup\"]')");
      message = await page.evaluate(`(async () => {
        document.querySelector('[data-action="restore-backup"]').click();
        await new Promise((r) => setTimeout(r, 400));
        const text = document.getElementById("confirm-message").textContent.trim();
        document.getElementById("confirm-cancel").click();
        return text;
      })()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.match(message, /^\p{Lu}/u, message);
    assert.match(message, /Nowlert/);
  });
}

// Account opened directly never claims
// "All systems operational" without health-check data. It says "Checking…"
// until /health-checks answers, then shows the warning; a failed read says
// the status is unavailable. The German badge wraps only between words at
// 390.
for (const outcome of ["warning", "failure"]) {
  test(`the Account system badge waits for the health checks (${outcome})`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const handle = (request, url, response) => {
      if (url.pathname !== "/api/v2/health-checks") return false;
      setTimeout(() => {
        if (outcome === "failure") {
          response.writeHead(500, {"Content-Type": "application/json"});
          response.end(JSON.stringify({error: {message: "Health checks could not run."}}));
          return;
        }
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify({checks: [
          {key: "database", name: "Database", status: "healthy", detail: "Integrity check passed"},
          {key: "mailbox_sync", name: "Mailbox synchronization", status: "warning", detail: "1 mailbox could not be reached"},
        ]}));
      }, 2500);
      return true;
    };
    const page = await webuiLows(binary, "de-DE", {handle});
    const seen = {};
    try {
      await pageWidth(page, 390, 844);
      await page.open("account", "document.querySelector('#reference-system-status b')");
      seen.early = await page.evaluate(`(() => { const badge = document.getElementById("reference-system-status"); window.__badgeTexts = [badge.querySelector("b").textContent]; new MutationObserver(() => window.__badgeTexts.push(badge.querySelector("b").textContent)).observe(badge, {subtree: true, childList: true, characterData: true}); return {text: badge.querySelector("b").textContent, neutral: badge.classList.contains("is-neutral"), warning: badge.classList.contains("is-warning")}; })()`);
      await sleep(3500);
      seen.late = await page.evaluate(`(() => {
        const badge = document.getElementById("reference-system-status");
        const label = badge.querySelector("b");
        badge.scrollIntoView({block: "center"});
        // A word split over two lines gives two boxes for that word.
        const text = label.firstChild;
        const split = [];
        let index = 0;
        for (const word of label.textContent.split(" ")) {
          const range = document.createRange();
          range.setStart(text, index);
          range.setEnd(text, index + word.length);
          const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
          if (tops.size > 1) split.push(word);
          index += word.length + 1;
        }
        const card = badge.closest(".reference-access-status").getBoundingClientRect();
        const box = badge.getBoundingClientRect();
        return {text: label.textContent, neutral: badge.classList.contains("is-neutral"), warning: badge.classList.contains("is-warning"), texts: window.__badgeTexts, split, wrap: getComputedStyle(label).overflowWrap, breaks: getComputedStyle(label).wordBreak, inside: box.left >= card.left - 1 && box.right <= card.right + 1};
      })()`);
      await pageShot(page, `account-health-badge-${outcome}-de-DE-390`);
      assert.deepEqual(page.errors.filter((error) => !/500|Health checks could not run/.test(error)), []);
    } finally {
      await page.close();
    }
    assert.deepEqual(seen.early, {text: catalogue["Checking…"], neutral: true, warning: false});
    if (outcome === "warning") assert.deepEqual([seen.late.text, seen.late.warning, seen.late.neutral], [catalogue["A health check needs attention"], true, false]);
    else assert.deepEqual([seen.late.text, seen.late.warning, seen.late.neutral], [catalogue["Health status unavailable"], false, true]);
    assert.ok(!seen.late.texts.includes(catalogue["All systems operational"]), seen.late.texts.join(" | "));
    assert.deepEqual(seen.late.split, []);
    assert.equal(seen.late.wrap, "normal");
    assert.equal(seen.late.breaks, "normal");
    assert.equal(seen.late.inside, true, "the badge stays inside its card");
  });
}

// The longest German badge text keeps its words whole
// at 390.
test("the German operational badge wraps only between words at 390", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "de-DE");
  let seen;
  try {
    await pageWidth(page, 390, 844);
    await page.open("account", "state.healthChecksLoaded !== true ? (document.querySelector('#reference-system-status b')?.textContent !== '' && state.healthChecksLoaded) : true");
    await sleep(1500);
    seen = await page.evaluate(`(() => {
      const label = document.querySelector("#reference-system-status b");
      const text = label.firstChild;
      const split = [];
      let index = 0;
      for (const word of label.textContent.split(" ")) {
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + word.length);
        if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) split.push(word);
        index += word.length + 1;
      }
      const card = label.closest(".reference-access-status").getBoundingClientRect();
      const box = label.closest("#reference-system-status").getBoundingClientRect();
      return {text: label.textContent, split, inside: box.left >= card.left - 1 && box.right <= card.right + 1};
    })()`);
    await page.evaluate(`document.getElementById("reference-system-status").scrollIntoView({block: "center"})`);
    await pageShot(page, "account-health-badge-de-DE-390");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(seen.text, "Alle Systeme betriebsbereit");
  assert.deepEqual(seen.split, []);
  assert.equal(seen.inside, true, "the badge stays inside its card");
});

// The Users switch: for an enabled and a
// disabled user, at 1440 and 390. The switch has no text, its fixed name is
// "Account enabled: <name>" whatever the state, aria-checked gives the
// state, and the state word beside it ("Enabled" / "Disabled") is plain text
// that never names the switch.
for (const language of ["en-GB", "de-DE"]) {
  test(`the Users switch has a fixed name and the state word beside it in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/users") body.users = body.users.map((item, index) => index === 2 ? {...item, enabled: false} : item);
      return body;
    };
    const page = await webuiLows(binary, language, {transform});
    const seen = {};
    try {
      await page.open("users", "document.querySelector('#view-users [data-action=\"toggle-user\"]:not([disabled])')");
      await page.evaluate(PAGE_NAME);
      for (const width of [1440, 390]) {
        await pageWidth(page, width, width < 500 ? 844 : 900);
        seen[width] = await page.evaluate(`(() => {
          const read = (node) => {
            const user = state.users.find((item) => item.id === node.dataset.id);
            const word = node.parentElement.querySelector(".user-status-text");
            const box = node.getBoundingClientRect();
            return {username: user.username, enabled: user.enabled !== false, name: pageName(node), checked: node.getAttribute("aria-checked"), text: node.textContent, beside: word?.textContent.trim() || "", besideVisible: Boolean(word?.getClientRects().length), inside: node.contains(word), labelledby: node.getAttribute("aria-labelledby"), describedby: node.getAttribute("aria-describedby"), visible: box.width >= 24 && box.height >= 24};
          };
          const switches = [...document.querySelectorAll('#view-users [data-action="toggle-user"]:not([disabled])')].filter((node) => node.getClientRects().length);
          return {enabled: read(switches.find((node) => node.getAttribute("aria-checked") === "true")), disabled: read(switches.find((node) => node.getAttribute("aria-checked") === "false"))};
        })()`);
        await page.evaluate(`document.querySelector('#view-users [data-action="toggle-user"][aria-checked="false"]').closest("tr").scrollIntoView({block: "center"})`);
        await pageShot(page, `users-switch-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    for (const width of [1440, 390]) {
      for (const state of ["enabled", "disabled"]) {
        const item = seen[width][state];
        const where = `${width}px, ${state}`;
        assert.equal(item.enabled, state === "enabled", where);
        assert.equal(item.checked, String(state === "enabled"), where);
        assert.equal(item.text, "", `${where}: no text inside the switch`);
        assert.equal(item.name, tr("Account enabled: {0}").replace("{0}", item.username), where);
        assert.equal(item.beside, tr(state === "enabled" ? "Enabled" : "Disabled"), where);
        assert.equal(item.besideVisible, true, where);
        assert.equal(item.inside, false, `${where}: the state word is outside the switch`);
        assert.equal(item.labelledby, null, where);
        assert.equal(item.describedby, null, where);
        assert.equal(item.visible, true, `${where}: at least 24 px`);
      }
      // The name never comes from the state word: it is the same template
      // for both states, and the disabled user's name does not say Disabled.
      assert.ok(!seen[width].disabled.name.includes(tr("Disabled")), seen[width].disabled.name);
    }
  });
}

// ---------------------------------------------------------------------------
// Backups, private network, Delivery history, Routing Flow, Filtering,
// Users, Groups and Settings at their widths. Each test saves its screenshots as
// <id>-<lang>-<width>.png when I18N_PAGES_SHOTS is set.

// The header sync moved the Backups status box into the page header,
// and the next sync no longer found it in its section and put it back, so the
// box flipped between the header and a half-width, two-line spot. However
// often the header syncs, it stays in the header, one compact full-width row.
for (const language of ["en-GB", "de-DE"]) {
  test(`the Backups status box stays a full-width row at 390 in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const seen = [];
    try {
      await pageWidth(page, 390, 844);
      await page.open("backups", "document.querySelector('.backup-heading-status')");
      for (let round = 0; round < 4; round += 1) {
        await page.evaluate(`navigate("dashboard")`);
        await sleep(300);
        await page.evaluate(`navigate("backups")`);
        await sleep(500);
        seen.push(await page.evaluate(`(() => { const box = document.querySelector(".backup-heading-status"); const r = box.getBoundingClientRect(); return {inHeader: Boolean(box.closest(".topbar")), width: Math.round(r.width), height: Math.round(r.height), direction: getComputedStyle(box).flexDirection}; })()`));
      }
      await pageShot(page, `backups-${language}-390`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    for (const item of seen) {
      assert.equal(item.inHeader, true, JSON.stringify(seen));
      assert.ok(item.width >= 340, JSON.stringify(seen));
      assert.ok(item.height <= 90, JSON.stringify(seen));
      assert.equal(item.direction, "row", JSON.stringify(seen));
    }
  });
}

// The Mailboxes Private/Shared pill keeps its text away from its
// border.
test("the mailbox Private pill has room around its text", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  let pills;
  try {
    await page.open("email-alerts", "(document.querySelector('[data-email-tab=\"mailboxes\"]')?.click(), document.querySelector('.email-mailbox-sharing-control .destination-sharing-label'))");
    pills = await page.evaluate(`[...document.querySelectorAll(".email-mailbox-sharing-control")].filter((node) => node.getClientRects().length).map((node) => { const box = node.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(node.querySelector(".destination-sharing-label")); const text = range.getBoundingClientRect(); const icon = node.querySelector("svg, img, .destination-sharing-icon")?.getBoundingClientRect() || text; return {right: Math.round(box.right - text.right), left: Math.round(Math.min(icon.left, text.left) - box.left)}; })`);
    await page.evaluate(`document.querySelector(".email-mailbox-sharing-control").scrollIntoView({block: "center"})`);
    await pageShot(page, "mailboxes-en-GB-1440");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.ok(pills.length > 0);
  for (const pill of pills) assert.ok(pill.right >= 8 && pill.left >= 8, JSON.stringify(pills));
});

// An unapproved private-network card says why it needs approval,
// and Approve is a secondary button, not a yellow primary one.
for (const language of ["en-GB", "de-DE"]) {
  test(`an unapproved private-network card has an approval-needed chip and a secondary Approve in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const server = {requests: [], puts: [], approved: {}, unknown: new Set(), target: {}, removed: new Set()};
    const page = await webuiLows(binary, language, {handle: pagePrivateNetworkServer(server), transform: pagePrivateNetworkList(server)});
    const card = PRIVATE_NETWORK_CARD(PRIVATE_NETWORK_PENDING);
    let seen;
    try {
      await page.open("destinations", "document.querySelector('[data-private-network-action=\"approve\"]')");
      await sleep(600);
      for (const width of [1440, 390]) {
        await pageWidth(page, width);
        await page.evaluate(`${card}.scrollIntoView({block: "center"})`);
        await pageShot(page, `private-network-${language}-${width}`);
      }
      seen = await page.evaluate(`(() => { const node = ${card}; const button = node.querySelector("[data-private-network-action]"); const chip = node.querySelector(".private-network-pending"); return {chip: chip?.textContent.trim() || "", visible: Boolean(chip?.getClientRects().length), primary: button.classList.contains("primary"), secondary: button.classList.contains("secondary"), approvedBadge: Boolean(node.querySelector(".private-network-state"))}; })()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(seen, {chip: tr("Private-network target · approval needed"), visible: true, primary: false, secondary: true, approvedBadge: false});
  });
}

// An empty Delivery history has no "Bottom" jump.
test("an empty Delivery history hides the Bottom jump", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB", {handle: pageEmptyWeek});
  let seen;
  try {
    await page.open("deliveries", "document.querySelector('#delivery-list .delivery-history-empty')");
    await sleep(500);
    seen = await page.evaluate(`[...document.querySelectorAll('[data-qa-bottom="delivery-pagination"]')].map((node) => node.getClientRects().length > 0)`);
    await pageShot(page, "deliveries-en-GB-1440");
    await page.evaluate(`document.querySelector('#delivery-list .delivery-history-empty button')?.click()`);
    await sleep(800);
    seen.push(...await page.evaluate(`[...document.querySelectorAll('[data-qa-bottom="delivery-pagination"]')].map((node) => node.getClientRects().length > 0 ? "shown with rows" : "hidden with rows")`));
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.deepEqual(seen, [false, "shown with rows"]);
});

// Routing Flow Recent Deliveries at
// 768 and 390 is a list of cards with labelled values, nothing off-screen.
for (const language of ["en-GB", "de-DE"]) {
  test(`Routing Flow Recent Deliveries are cards at 768 and 390 in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const page = await webuiLows(binary, language);
    const seen = {};
    try {
      await page.open("routing-flow", "document.querySelector('#rf-history-body tr')");
      for (const width of [768, 390]) {
        await pageWidth(page, width);
        seen[width] = await page.evaluate(`(() => {
          const scroll = document.querySelector("#view-routing-flow .rf-table-scroll");
          const box = scroll.getBoundingClientRect();
          const cells = [...document.querySelectorAll("#rf-history-body td")];
          return {
            scroll: scroll.scrollWidth - scroll.clientWidth,
            outside: cells.filter((cell) => { const r = cell.getBoundingClientRect(); return r.left < box.left - 1 || r.right > box.right + 1; }).length,
            labels: [...document.querySelectorAll("#rf-history-body tr:first-child td")].map((cell) => getComputedStyle(cell, "::before").content.replace(/^"|"$/g, "")),
            head: Boolean(document.querySelector("#view-routing-flow .rf-history thead").getClientRects().length),
          };
        })()`);
        await page.evaluate(`document.querySelector("#view-routing-flow .rf-history").scrollIntoView({block: "start"})`);
        await pageShot(page, `routing-flow-layout-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    for (const width of [768, 390]) {
      assert.equal(seen[width].scroll, 0, `${width}px scrolls sideways`);
      assert.equal(seen[width].outside, 0, `${width}px: cells off-screen`);
      assert.equal(seen[width].head, false);
      assert.deepEqual(seen[width].labels, ["Time", "Integration", "Destination", "Status", "Attempt"].map(tr), `${width}px labels`);
    }
  });
}

// Filtering cards have 16px inner padding at 768 and 390.
// With long names the cards do not scroll sideways at 390.
for (const language of ["en-GB", "pl-PL"]) {
  test(`Filtering cards keep their padding and fit at 768 and 390 in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const long = "Centrum-powiadomień-infrastruktury-produkcyjnej-Warszawa-01";
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/filters/overview" || pathname === "/api/v2/filters") {
        for (const item of body.filters || []) item.destination_name = `${item.destination_name} ${long}`;
      }
      if (pathname === "/api/v2/destinations") {
        for (const item of [...(body.destinations || []), ...(body.private_resources || [])].slice(0, 2)) item.name = `${item.name} ${long}`;
      }
      return body;
    };
    const page = await webuiLows(binary, language, {transform});
    const seen = {};
    try {
      await page.open("filtering", "document.querySelector('#view-filtering table.filtering-table tbody tr')");
      for (const width of [768, 390]) {
        await pageWidth(page, width);
        seen[width] = await page.evaluate(`(() => {
          const scroll = document.querySelector("#view-filtering .table-scroll");
          const rows = [...document.querySelectorAll("#view-filtering table.filtering-table tbody > tr:not(.filtering-expanded-row)")].filter((row) => row.getClientRects().length);
          const insets = rows.map((row) => { const logo = row.querySelector("img, .output-icon-fallback, svg"); return logo ? Math.round(logo.getBoundingClientRect().left - row.getBoundingClientRect().left) : 99; });
          return {scroll: scroll.scrollWidth - scroll.clientWidth, inset: Math.min(...insets)};
        })()`);
        await pageShot(page, `filtering-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    for (const width of [768, 390]) {
      assert.ok(seen[width].scroll <= 0, `${width}px scrolls sideways by ${seen[width].scroll}px`);
      assert.ok(seen[width].inset >= 14, `${width}px: logo ${seen[width].inset}px from the card edge`);
    }
  });
}

// Wherever the menu button shows (768 and 390), the header's second
// row starts at the page's left edge, under the menu button.
test("the header's second row starts under the menu button at 768 and 390", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  const seen = {};
  try {
    await page.open("users", "document.querySelector('.topbar .page-command-actions [data-action=\"new-user\"]')");
    for (const width of [768, 390]) {
      await pageWidth(page, width);
      seen[width] = await page.evaluate(`(() => ({menu: Math.round(document.getElementById("mobile-menu").getBoundingClientRect().left), action: Math.round(document.querySelector('.topbar .page-command-actions [data-action="new-user"]').getBoundingClientRect().left)}))()`);
      await pageShot(page, `users-en-GB-${width}`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const width of [768, 390]) assert.equal(seen[width].action, seen[width].menu, `${width}px: ${JSON.stringify(seen[width])}`);
});

// A key event on the document itself (a scripted Escape) throws
// nothing in the Audit log script.
test("a key event on the document throws nothing", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  let thrown;
  try {
    await page.open("audit", "document.querySelector('#view-audit .audit-log-row')");
    thrown = await page.evaluate(`(() => { const errors = []; const handler = (event) => errors.push(String(event.message)); window.addEventListener("error", handler); for (const key of ["Escape", "Enter", " "]) document.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true})); document.dispatchEvent(new Event("change", {bubbles: true})); document.dispatchEvent(new Event("input", {bubbles: true})); window.removeEventListener("error", handler); return errors; })()`);
    await sleep(200);
    assert.deepEqual(page.errors.filter((error) => /closest is not a function/.test(error)), []);
  } finally {
    await page.close();
  }
  assert.deepEqual(thrown, []);
});

// Every delete and rotate
// confirmation names its item: destination, destination filter, Event API
// token rotate and delete, and recovery snapshot (by its date).
for (const language of ["en-GB", "de-DE"]) {
  test(`delete and rotate confirmations name their item in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"));
    const tr = (key, value) => (catalogue[key] || key).replace("{0}", value);
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/tokens") body.tokens = [{id: "7c1d5a3e9b8f4a2c8e6d0b1a2f3c4d5e", name: "Grafana webhook token", version: 2, enabled: true, management: "api", source_scopes: ["grafana"], created_at: 1795000000, last_used_at: null, rate_limit_per_minute: 60}];
      // One destination the administrator owns, so its card offers Delete.
      if (pathname === "/api/v2/destinations" && body.destinations?.[0]) body.destinations[0] = {...body.destinations[0], owned: true};
      // One destination filter the administrator manages, so it offers Delete.
      if (pathname === "/api/v2/filters" && body.filters?.[0]) body.filters[0] = {...body.filters[0], destination_name: "Ops Discord", can_manage_filters: true, owned: true};
      return body;
    };
    const page = await webuiLows(binary, language, {transform});
    const seen = {};
    const confirmTitle = `(async () => { await new Promise((r) => setTimeout(r, 400)); const title = document.getElementById("confirm-title").textContent.trim(); document.getElementById("confirm-cancel").click(); return title; })()`;
    try {
      await page.open("destinations", "document.querySelector('[data-action=\"delete-destination\"]')");
      await sleep(800);
      seen.destination = await page.evaluate(`(() => { const button = document.querySelector('[data-action="delete-destination"]'); window.__name = [...state.destinations, ...(state.privateDestinations || [])].find((item) => item.id === button.dataset.id).name; button.click(); return window.__name; })()`);
      seen.destinationTitle = await page.evaluate(confirmTitle);
      await page.open("filtering", "document.querySelector('[data-filter-action=\"delete-destination-filter\"]')");
      await sleep(1200);
      seen.filter = "Ops Discord";
      await page.evaluate(`document.querySelector('[data-filter-action="delete-destination-filter"]').click()`);
      seen.filterTitle = await page.evaluate(confirmTitle);
      await page.open("account", "document.querySelector('[data-action=\"rotate-token\"]')");
      await page.evaluate(`document.querySelector('[data-action="rotate-token"]').click()`);
      seen.rotateTitle = await page.evaluate(confirmTitle);
      await page.evaluate(`document.querySelector('[data-action="delete-token"]').click()`);
      seen.tokenDeleteTitle = await page.evaluate(confirmTitle);
      await page.open("backups", "document.querySelector('[data-action=\"delete-backup\"]')");
      seen.snapshot = await page.evaluate(`(() => { const button = document.querySelector('[data-action="delete-backup"]'); const item = state.backups.find((entry) => entry.id === button.dataset.id); button.click(); return {time: formatTime(item.created_at), id: item.id.slice(item.id.lastIndexOf("-") + 1)}; })()`);
      seen.snapshotTitle = await page.evaluate(confirmTitle);
      await page.open("destinations", "document.querySelector('[data-action=\"delete-destination\"]')");
      await page.evaluate(`document.querySelector('[data-action="delete-destination"]').click()`);
      await sleep(400);
      await pageShot(page, `delete-destination-${language}-1440`);
      await page.evaluate(`document.getElementById("confirm-cancel").click()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.equal(seen.destinationTitle, tr("Delete destination “{0}”?", seen.destination));
    assert.equal(seen.filterTitle, tr("Delete the filter for “{0}”?", seen.filter));
    assert.equal(seen.rotateTitle, tr("Rotate Event API token “{0}”?", "Grafana webhook token"));
    assert.equal(seen.tokenDeleteTitle, tr("Delete Event API token “{0}”?", "Grafana webhook token"));
    // By its time and short ID.
    assert.equal(seen.snapshotTitle, tr("Delete the recovery snapshot of {0} ({1})?", seen.snapshot.time).replace("{1}", seen.snapshot.id));
  });
}

// The Routing Flow filter card's destination name is never cut at
// 768; it wraps and has a tooltip.
test("the Routing Flow filter card shows the whole destination name at 768", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const transform = (pathname, body) => {
    body = pageRoutingFlow(pathname, body);
    if (pathname.startsWith("/api/v2/routing-flow/")) {
      const filter = body.filters[0];
      const destination = body.destinations.find((item) => item.id === filter.destination_id);
      if (destination) destination.name = "CE Development - Discord operations notifications";
    }
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {transform});
  let seen;
  try {
    await page.open("routing-flow", "document.querySelector('.rf-filter-card .rf-filter-card-destination')");
    await pageWidth(page, 768);
    seen = await page.evaluate(`[...document.querySelectorAll(".rf-filter-card-destination")].filter((node) => node.getClientRects().length).map((node) => { const name = node.querySelector(".rf-filter-card-destination-name") || node.lastElementChild; return {cut: name.scrollWidth - name.clientWidth, tooltip: node.title === name.textContent, text: name.textContent}; })`);
    await page.evaluate(`document.querySelector(".rf-filter-card-destination").scrollIntoView({block: "center"})`);
    await pageShot(page, "routing-flow-tablet-en-GB-768");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.ok(seen.length > 0);
  for (const item of seen) {
    assert.ok(item.cut <= 0, JSON.stringify(item));
    assert.equal(item.tooltip, true, JSON.stringify(item));
  }
});

// Email Alerts group card buttons are not squeezed into 74px slots
// at 1440: each one has room for its icon and word.
for (const language of ["en-GB", "de-DE"]) {
  test(`Email Alerts group card buttons have room at 1440 in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    let seen;
    try {
      await page.open("email-alerts", "(document.querySelector('[data-email-tab=\"groups\"]')?.click(), document.querySelector('.email-group-card .email-group-action'))");
      seen = await page.evaluate(`[...document.querySelectorAll(".email-group-card")].slice(0, 2).flatMap((card) => [...card.querySelectorAll(".email-group-action")].map((button) => { const range = document.createRange(); range.selectNodeContents(button); const content = range.getBoundingClientRect(); return {text: button.textContent.trim(), width: Math.round(button.getBoundingClientRect().width), spare: Math.round(button.getBoundingClientRect().width - content.width), overflow: button.scrollWidth - button.clientWidth}; }))`);
      await page.evaluate(`document.querySelector(".email-group-card").scrollIntoView({block: "center"})`);
      await pageShot(page, `groups-${language}-1440`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.ok(seen.length >= 3);
    for (const item of seen) {
      assert.ok(item.width >= 90, JSON.stringify(item));
      assert.ok(item.spare >= 20 && item.overflow <= 0, JSON.stringify(item));
    }
  });
}

// The delivery chart legend keeps each label on one line at 1440
// and 1181, inside its panel.
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL", "ru-RU"]) {
  test(`the Dashboard chart legend labels take one line in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const seen = {};
    try {
      await page.open("dashboard", "document.querySelector('.ops-chart-summary .ops-summary-label')");
      for (const width of [1440, 1181]) {
        await pageWidth(page, width);
        seen[width] = await page.evaluate(`(() => { const row = document.querySelector(".ops-chart-summary"); const box = row.getBoundingClientRect(); const labels = [...row.querySelectorAll(".ops-summary-label")]; return {lines: labels.map((label) => { const lh = parseFloat(getComputedStyle(label).lineHeight) || parseFloat(getComputedStyle(label).fontSize) * 1.25; return Math.round(label.getBoundingClientRect().height / lh); }), tops: new Set([...row.children].map((item) => Math.round(item.getBoundingClientRect().top))).size, values: new Set([...row.querySelectorAll(".ops-summary-metric > strong")].map((value) => Math.round(value.getBoundingClientRect().top))).size, inside: [...row.children].every((item) => item.getBoundingClientRect().right <= box.right + 1)}; })()`);
        if (width === 1440) {
          await page.evaluate(`document.querySelector(".ops-chart-summary").scrollIntoView({block: "center"})`);
          await pageShot(page, `dashboard-${language}-1440`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    // At 1440 every label takes one line and the items stand on one even row.
    // At 1181 the legend may take two rows, but in each row the values line
    // up however many lines a label takes; all inside the panel.
    assert.ok(seen[1440].lines.every((lines) => lines === 1), `1440px: ${JSON.stringify(seen[1440])}`);
    assert.equal(seen[1440].tops, 1, `1440px: items on one row ${JSON.stringify(seen[1440])}`);
    for (const width of [1440, 1181]) {
      assert.equal(seen[width].values, seen[width].tops, `${width}px: values line up in each row ${JSON.stringify(seen[width])}`);
      assert.equal(seen[width].inside, true, `${width}px: ${JSON.stringify(seen[width])}`);
    }
  });
}

// A clamped Audit health detail has its whole text as a tooltip and
// opens in full on click and on Enter.
test("clamped Audit health details have a tooltip and expand", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  // Longer than the eight lines a card shows.
  const long = "NFS backup destination nas-backup-01 could not be written: permission denied on /mnt/backups/nowlert while creating the snapshot staging folder; check the export options. The previous attempt on nas-backup-02 failed the same way: permission denied on /mnt/backups/nowlert-secondary while creating the snapshot staging folder; check that the container user may write to both exports.";
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/health-checks") body.checks = (body.checks || []).map((check, index) => index === 0 ? {...check, status: "warning", detail: long, detail_parts: undefined} : check);
    return body;
  };
  const page = await webuiLows(binary, "de-DE", {transform});
  let seen;
  try {
    await page.open("audit", "document.querySelector('#view-audit .audit-health-card-copy small')");
    await sleep(500);
    seen = await page.evaluate(`(async () => {
      const detail = [...document.querySelectorAll("#view-audit .audit-health-card-copy small")].find((node) => node.scrollHeight > node.clientHeight + 1);
      if (!detail) return {clamped: false};
      const before = detail.getBoundingClientRect().height;
      const tooltip = detail.title === detail.textContent.trim();
      detail.click();
      await new Promise((r) => setTimeout(r, 100));
      const open = detail.getBoundingClientRect().height;
      const full = detail.scrollHeight <= detail.clientHeight + 1;
      detail.focus();
      detail.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
      await new Promise((r) => setTimeout(r, 100));
      return {clamped: true, tooltip, grew: open > before, full, closedAgain: detail.getBoundingClientRect().height <= before + 1, role: detail.getAttribute("role"), focusable: detail.tabIndex === 0};
    })()`);
    await page.evaluate(`document.querySelector("#view-audit .audit-health-card").scrollIntoView({block: "center"})`);
    await pageShot(page, "audit-de-DE-1440");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.deepEqual(seen, {clamped: true, tooltip: true, grew: true, full: true, closedAgain: true, role: "button", focusable: true});
});

// In the drawer the owl is no "Collapse
// navigation" control (it does nothing there); at desktop width it still is.
for (const language of ["de-DE", "fr-FR", "pl-PL"]) {
  test(`the drawer exposes no Collapse navigation control in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const seen = {};
    try {
      await page.open("dashboard", "document.getElementById('sidebar-collapse-button')");
      await pageWidth(page, 1440);
      seen.desktop = await page.evaluate(`(() => { const b = document.getElementById("sidebar-collapse-button"); return {inert: b.inert || Boolean(b.closest("[inert]")), visible: b.getClientRects().length > 0}; })()`);
      await pageWidth(page, 390);
      await page.evaluate(`document.getElementById("mobile-menu").click()`);
      await sleep(400);
      seen.drawer = await page.evaluate(`(() => { const b = document.getElementById("sidebar-collapse-button"); const focusable = [...document.querySelectorAll(".sidebar button, .sidebar a[href]")].filter((n) => n.getClientRects().length && !n.closest("[inert]") && !n.inert); return {inert: b.inert || Boolean(b.closest("[inert]")), visible: b.getClientRects().length > 0, inTabOrder: focusable.includes(b), open: document.getElementById("app-shell").classList.contains("nav-open")}; })()`);
      await pageShot(page, `mobile-nav-${language}-390`);
      await page.evaluate(`document.getElementById("mobile-menu-close").click()`);
      await sleep(300);
      seen.closed = await page.evaluate(`document.getElementById("sidebar-collapse-button").inert`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(seen.desktop, {inert: false, visible: true});
    assert.deepEqual(seen.drawer, {inert: true, visible: true, inTabOrder: false, open: true});
    assert.equal(seen.closed, false);
  });
}

// The Delivery history search placeholder fits its field
// at 390; the full description is the tooltip. The page title and
// the list title each take one line at 390 in French.
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL"]) {
  test(`Delivery history on a phone: search placeholder and titles fit in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const catalogue = language === "en-GB" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", `${language.slice(0, 2)}.json`), "utf8"));
    const tr = (key) => catalogue[key] || key;
    const page = await webuiLows(binary, language);
    let seen;
    try {
      await pageWidth(page, 390, 844);
      await page.open("deliveries", "document.getElementById('delivery-history-total')");
      await sleep(400);
      seen = await page.evaluate(`(() => {
        const search = document.getElementById("delivery-search");
        const style = getComputedStyle(search);
        const context = document.createElement("canvas").getContext("2d");
        context.font = style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
        const lines = (node) => Math.round(node.getBoundingClientRect().height / (parseFloat(getComputedStyle(node).lineHeight) || parseFloat(getComputedStyle(node).fontSize) * 1.2));
        const listTitle = document.getElementById("delivery-history-total").parentElement.querySelector("strong");
        return {need: Math.round(context.measureText(search.placeholder).width * 1.05), room: Math.round(search.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)), title: search.title, pageTitle: lines(document.getElementById("page-title")), listTitle: lines(listTitle)};
      })()`);
      await pageShot(page, `deliveries-${language}-390`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.ok(seen.need <= seen.room, JSON.stringify(seen));
    assert.equal(seen.title, tr("Search source, title, message..."));
    assert.equal(seen.pageTitle, 1, JSON.stringify(seen));
    assert.equal(seen.listTitle, 1, JSON.stringify(seen));
  });
}

// German Settings at 390: the Updates heading has room
// and is not pressed against "Nach Updates suchen", and the two version
// cards line up.
for (const language of ["de-DE", "en-GB"]) {
  test(`Settings › Updates lines up at 390 and 768 in ${language}`, {timeout: 120000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const seen = {};
    try {
      await page.open("settings", "document.querySelector('.reference-update-version-card')");
      for (const width of [768, 390]) {
        await pageWidth(page, width);
        seen[width] = await page.evaluate(`(() => {
          const copy = document.querySelector(".reference-update-heading-copy");
          const heading = copy.querySelector("h2, h3");
          const range = document.createRange();
          range.selectNodeContents(heading);
          const text = range.getBoundingClientRect();
          const button = copy.closest(".section-toolbar").querySelector("button");
          const b = button.getBoundingClientRect();
          const cards = [...document.querySelectorAll(".reference-update-version-card")].map((card) => Math.round(card.getBoundingClientRect().left));
          const apart = b.top >= text.bottom - 1 || b.left >= text.right + 8;
          return {fits: text.right <= heading.getBoundingClientRect().right + 1, apart, cards};
        })()`);
        await page.evaluate(`document.querySelector(".reference-updates-card").scrollIntoView({block: "start"})`);
        await pageShot(page, `settings-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    for (const width of [768, 390]) {
      assert.equal(seen[width].fits, true, `${width}px heading text inside its box ${JSON.stringify(seen[width])}`);
      assert.equal(seen[width].apart, true, `${width}px heading against the button ${JSON.stringify(seen[width])}`);
      assert.equal(new Set(seen[width].cards).size, 1, `${width}px cards ${JSON.stringify(seen[width].cards)}`);
    }
  });
}

// Edge widths. These sweep the width
// range in steps of 10-40px, including the sidebar and phone breakpoints, so
// the next edge width cannot slip between fixed test points. One page load
// per language, then resize.
async function pageSweep(page, width, height = 900) {
  await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
  await sleep(250);
}
const PAGE_SWEEP = [1440, 1400, 1360, 1320, 1280, 1240, 1200, 1181, 1160, 1120, 1101, 1100, 1090, 1075, 1060, 1040, 1024, 1010, 990, 970, 950, 930, 910, 901, 900, 880, 860, 840, 820, 800, 781, 780, 768, 740, 720, 700, 680, 660, 640, 620, 600, 580, 561, 560, 540, 520, 500, 480, 460, 440, 420, 400, 390];

// N-1: Routing Flow Recent Deliveries never scrolls sideways at any width
// (it did at 901-1075px, where the sidebar leaves the panel too narrow for
// the table). The cards follow the panel's width, not the viewport's.
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL"]) {
  test(`Routing Flow Recent Deliveries never scroll sideways, 390-1440px, in ${language}`, {timeout: 300000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("routing-flow", "document.querySelector('#rf-history-body tr')");
      for (const width of PAGE_SWEEP) {
        await pageSweep(page, width);
        const found = await page.evaluate(`(() => {
          const scroll = document.querySelector("#view-routing-flow .rf-table-scroll");
          const box = scroll.getBoundingClientRect();
          const outside = [...document.querySelectorAll("#rf-history-body td")].filter((cell) => { const r = cell.getBoundingClientRect(); return r.width && (r.left < box.left - 1 || r.right > box.right + 1); }).length;
          const cards = !document.querySelector("#view-routing-flow .rf-history thead").getClientRects().length;
          const label = getComputedStyle(document.querySelector("#rf-history-body td"), "::before").content.replace(/^"|"$/g, "");
          return {overflow: scroll.scrollWidth - scroll.clientWidth, outside, cards, label};
        })()`);
        if (found.overflow > 0 || found.outside) problems.push(`${width}px: overflow ${found.overflow}px, ${found.outside} cells off-screen`);
        // As cards, the time line is labelled in the page's language.
        if (found.cards && found.label !== PAGE_CATALOGUE(language)["Time"]) problems.push(`${width}px: card label "${found.label}"`);
        if (width === 1024) {
          await page.evaluate(`document.querySelector("#view-routing-flow .rf-history").scrollIntoView({block: "start"})`);
          await pageShot(page, `n-1-routing-flow-${language}-1024`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
  });
}

// The Routing Flow metric cards keep every word of
// their labels inside the card, and the page never scrolls sideways, at
// every width from 390 to 1440px (de and pl were cut at 810-930px and ran
// into the border up to about 1110px). No card is alone on its row unless it
// spans the grid, and from 1280px all five share one row.
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL"]) {
  test(`Routing Flow metric cards fit their labels, 390-1440px, in ${language}`, {timeout: 600000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("routing-flow", "document.querySelector('#rf-metrics .rf-metric')");
      for (let width = 390; width <= 1440; width += 10) {
        await pageSweep(page, width);
        const found = await page.evaluate(`(() => {
          const cut = [];
          for (const card of document.querySelectorAll("#rf-metrics .rf-metric")) {
            const box = card.getBoundingClientRect();
            const right = box.right - parseFloat(getComputedStyle(card).borderRightWidth);
            for (const leaf of card.querySelectorAll("strong, span:not(.rf-dot), small")) {
              const range = document.createRange();
              range.selectNodeContents(leaf);
              for (const rect of range.getClientRects()) {
                if (rect.width && rect.right > right + 0.5) cut.push(leaf.textContent.trim());
              }
            }
          }
          // The cards per row, and whether a card alone on its row
          // spans the whole grid (2 + 2 with the fifth across, or one column).
          const grid = document.querySelector("#rf-metrics").getBoundingClientRect();
          const rows = new Map();
          for (const card of document.querySelectorAll("#rf-metrics .rf-metric")) {
            const box = card.getBoundingClientRect();
            const top = Math.round(box.top);
            rows.set(top, [...(rows.get(top) || []), box.width]);
          }
          const counts = [...rows.values()].map((widths) => widths.length);
          const lone = [...rows.values()].filter((widths) => widths.length === 1 && widths[0] < grid.width - 2).length;
          return {cut: [...new Set(cut)], page: document.documentElement.scrollWidth - document.documentElement.clientWidth, counts, lone};
        })()`);
        if (found.cut.length) problems.push(`${width}px: cut ${found.cut.join(", ")}`);
        if (found.lone) problems.push(`${width}px: a card alone on its row (${found.counts.join("+")})`);
        if (width >= 1280 && found.counts.length !== 1) problems.push(`${width}px: five cards in ${found.counts.join("+")}, not one row`);
        if (found.page > 0) problems.push(`${width}px: the page scrolls sideways by ${found.page}px`);
        if (width === 820 || width === 1100) await pageShot(page, `g-1-routing-flow-metrics-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
  });
}

// N-2: the Delivery history list title takes one line at every width, and its
// count sits beside it or wholly under it, never overlapping it (fr and pl
// wrapped both at 561-690 and 781-880px).
for (const language of ["fr-FR", "pl-PL"]) {
  test(`the Delivery history list title takes one line, 390-1440px, in ${language}`, {timeout: 300000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("deliveries", "document.getElementById('delivery-history-total')");
      for (const width of PAGE_SWEEP) {
        await pageSweep(page, width, width < 500 ? 844 : 900);
        const found = await page.evaluate(`(() => {
          const count = document.getElementById("delivery-history-total");
          const title = count.parentElement.querySelector("strong");
          const lines = (node) => Math.round(node.getBoundingClientRect().height / (parseFloat(getComputedStyle(node).lineHeight) || parseFloat(getComputedStyle(node).fontSize) * 1.2));
          const a = title.getBoundingClientRect(), b = count.getBoundingClientRect();
          const overlap = !(b.left >= a.right - 0.5 || b.right <= a.left + 0.5 || b.top >= a.bottom - 0.5 || b.bottom <= a.top + 0.5);
          const beside = Math.abs(b.top - a.top) < a.height && b.left >= a.right - 0.5;
          const under = b.top >= a.bottom - 0.5;
          const heading = count.closest(".delivery-history-list-heading").getBoundingClientRect();
          return {title: lines(title), count: lines(count), overlap, placed: beside || under, inside: a.right <= heading.right + 1 && b.right <= heading.right + 1};
        })()`);
        if (found.title !== 1 || found.count !== 1 || found.overlap || !found.placed || !found.inside) problems.push(`${width}px: ${JSON.stringify(found)}`);
        if (width === 600) await pageShot(page, `n-2-deliveries-${language}-600`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
  });
}

// N-3: the Dashboard chart legend values line up within each row however many
// lines a label takes ("Nouvelle tentative planifiée" takes three at 390).
for (const language of ["en-GB", "de-DE", "fr-FR"]) {
  test(`the Dashboard legend values line up at every width in ${language}`, {timeout: 300000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const page = await webuiLows(binary, language);
    const problems = [];
    try {
      await page.open("dashboard", "document.querySelector('.ops-chart-summary .ops-summary-label')");
      for (const width of [1440, 1359, 1280, 1181, 1100, 1024, 900, 820, 768, 700, 640, 560, 480, 420, 390]) {
        await pageSweep(page, width, width < 500 ? 844 : 900);
        const rows = await page.evaluate(`(() => {
          const rows = new Map();
          for (const item of document.querySelectorAll(".ops-chart-summary > .ops-summary-metric")) {
            const top = Math.round(item.getBoundingClientRect().top);
            const value = item.querySelector(":scope > strong").getBoundingClientRect();
            if (!rows.has(top)) rows.set(top, []);
            rows.get(top).push(Math.round(value.top));
          }
          return [...rows.values()];
        })()`);
        for (const values of rows) if (Math.max(...values) - Math.min(...values) > 1) problems.push(`${width}px: values at ${values.join("/")}`);
        if (width === 390) {
          await page.evaluate(`document.querySelector(".ops-chart-summary").scrollIntoView({block: "center"})`);
          await pageShot(page, `n-3-dashboard-${language}-390`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(problems, []);
  });
}

// A click on the document itself (not on an
// element) throws in no click listener, including the async handleClick.
test("a click on the document throws nothing", {timeout: 120000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  let thrown;
  try {
    await page.open("dashboard", "document.querySelector('.ops-chart-summary')");
    thrown = await page.evaluate(`(async () => {
      const errors = [];
      const onError = (event) => errors.push(String(event.message));
      const onRejection = (event) => errors.push(String(event.reason?.message || event.reason));
      window.addEventListener("error", onError);
      window.addEventListener("unhandledrejection", onRejection);
      document.dispatchEvent(new MouseEvent("click", {bubbles: true}));
      await new Promise((r) => setTimeout(r, 300));
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      return errors;
    })()`);
  } finally {
    await page.close();
  }
  assert.deepEqual(thrown, []);
});

// ---------------------------------------------------------------------------
// Backups, imports, Audit and sign-in details. Screenshots are
// saved as <id>-<lang>-<width>.png when I18N_PAGES_SHOTS is set.

// A restore's safety backup is listed as "Safety backup", and
// the Restore and Delete dialogs name a snapshot by its time and short ID, so
// two snapshots of the same minute are told apart.
const SAFETY_SNAPSHOT_ID = "state-20261209T151959Z-0baefa0d";
const RESTORED_SNAPSHOT_ID = "state-20261209T151913Z-40e99b32";
function pageFinalBackups(pathname, body) {
  if (pathname !== "/api/v2/backups") return body;
  const seed = body.backups[0];
  body.backups = [
    {...seed, id: SAFETY_SNAPSHOT_ID, created_at: 1796829599, backup_type: "safety"},
    {...seed, id: RESTORED_SNAPSHOT_ID, created_at: 1796829553, backup_type: "manual"},
    ...body.backups.slice(1),
  ];
  return body;
}
for (const language of ["en-GB", "de-DE"]) {
  test(`a restore's safety backup is named as one in Backups in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const tr = PAGE_CATALOGUE(language);
    const page = await webuiLows(binary, language, {transform: pageFinalBackups});
    const seen = {};
    try {
      await page.open("backups", `document.querySelector('[data-action="delete-backup"][data-id="${SAFETY_SNAPSHOT_ID}"]')`);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width, width < 500 ? 844 : 900);
        await page.evaluate(`document.querySelector("#backup-recovery-panel, .backup-recovery-table").scrollIntoView({block: "start"})`);
        await pageShot(page, `backups-safety-${language}-${width}`);
      }
      await pageWidth(page, 1440);
      seen.types = await page.evaluate(`[...document.querySelectorAll("table.backup-recovery-table tbody tr")].slice(0, 2).map((row) => row.children[1]?.textContent.trim())`);
      const dialog = `(async () => { await new Promise((r) => setTimeout(r, 400)); const value = {title: document.getElementById("confirm-title").textContent.trim(), message: document.getElementById("confirm-message").textContent.trim()}; document.getElementById("confirm-cancel").click(); return value; })()`;
      await page.evaluate(`document.querySelector('[data-action="delete-backup"][data-id="${SAFETY_SNAPSHOT_ID}"]').click()`);
      seen.deleteSafety = await page.evaluate(dialog);
      await page.evaluate(`document.querySelector('[data-action="delete-backup"][data-id="${RESTORED_SNAPSHOT_ID}"]').click()`);
      seen.deleteRestored = await page.evaluate(dialog);
      await page.evaluate(`document.querySelector('[data-action="restore-backup"][data-id="${SAFETY_SNAPSHOT_ID}"]').click()`);
      await sleep(400);
      await pageShot(page, `restore-dialog-${language}-1440`);
      seen.restoreSafety = await page.evaluate(dialog);
      seen.time = await page.evaluate(`formatTime(1796829599)`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(seen.types, [tr["Automatic (before restore)"], tr["Manual"]]);
    assert.ok(seen.deleteSafety.title.includes("0baefa0d"), seen.deleteSafety.title);
    assert.equal(seen.deleteSafety.title, tr["Delete the safety backup of {0} ({1})?"].replace("{0}", seen.time).replace("{1}", "0baefa0d"));
    assert.ok(seen.deleteRestored.title.includes("40e99b32"), seen.deleteRestored.title);
    assert.notEqual(seen.deleteSafety.title, seen.deleteRestored.title);
    assert.ok(seen.restoreSafety.message.includes(tr["the safety backup of {0} ({1})"].replace("{0}", seen.time).replace("{1}", "0baefa0d")), seen.restoreSafety.message);
  });
}

// The import preview's "ISSUES (206)" heading is one unbroken
// label at every width.
test("the import preview Issues heading never wraps, 390-1440px", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  const problems = [];
  try {
    await page.open("backups", "document.getElementById('import-dialog')");
    await page.evaluate(`(() => { const errors = Array.from({length: 206}, (_, index) => "Destination " + (index + 1) + ": A destination with this name already exists. Choose another name."); renderImportPreview({valid: false, fingerprint: "a1b2c3d4e5f6a7b8c9d0", errors, warnings: [], summary: {}}); document.getElementById("import-dialog").showModal(); })()`);
    for (const width of [1440, 1360, 1280, 1200, 1100, 1024, 960, 900, 820, 768, 700, 640, 560, 480, 420, 390]) {
      await pageSweep(page, width, width < 500 ? 844 : 900);
      const found = await page.evaluate(`(() => {
        const title = document.querySelector(".reference-import-issues-panel .reference-import-panel-title");
        const header = title.closest("header").getBoundingClientRect(), box = title.getBoundingClientRect();
        const lineHeight = parseFloat(getComputedStyle(title).lineHeight) || parseFloat(getComputedStyle(title).fontSize) * 1.25;
        const select = title.closest("header").querySelector("select").getBoundingClientRect();
        return {text: title.textContent.replace(/\\s+/g, " ").trim(), lines: Math.round(box.height / lineHeight), inside: box.right <= header.right + 1 && select.right <= header.right + 1};
      })()`);
      if (found.lines !== 1 || !found.inside) problems.push(`${width}px: ${JSON.stringify(found)}`);
      if ([1440, 768, 390].includes(width)) await pageShot(page, `import-preview-en-GB-${width}`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.deepEqual(problems, []);
});

// A destination filter saved but switched off: the Filters
// column says "filter off" (not "filtering disabled", which is destination
// filtering itself), and Status, Active for destination filtering, says that
// no integration filter is on.
for (const language of ["en-GB", "de-DE"]) {
  test(`a filter saved but off reads the same in the Filters and Status columns in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const tr = PAGE_CATALOGUE(language);
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/filters" && body.filters?.[0]) {
        const policy = body.filters[0];
        const integration = {...policy.integrations[0], configured: true, filter_enabled: false};
        body.filters[0] = {...policy, destination_name: "Operations email", filtering_enabled: true, can_manage_filters: true, owned: true, configured_count: 1, active_count: 0, integrations: [integration]};
      }
      return body;
    };
    const page = await webuiLows(binary, language, {transform});
    let seen;
    try {
      await page.open("filtering", "[...document.querySelectorAll('#view-filtering table.filtering-table tbody tr')].some((row) => row.textContent.includes('Operations email'))");
      await sleep(1200);
      seen = await page.evaluate(`(() => {
        const row = [...document.querySelectorAll("#view-filtering table.filtering-table tbody > tr")].find((item) => item.textContent.includes("Operations email"));
        const status = row.querySelector(".filtering-status-cell") || row.children[3];
        return {summary: row.querySelector(".filtering-overview-header strong")?.textContent.trim(), status: status.querySelector(".filtering-status-control")?.textContent.trim(), note: status.querySelector(".filtering-status-note")?.textContent.trim() || "", expected: countText("{0} integration · filter off|{0} integrations · filters off", 1)};
      })()`);
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width, width < 500 ? 844 : 900);
        await page.evaluate(`[...document.querySelectorAll("#view-filtering table.filtering-table tbody > tr")].find((item) => item.textContent.includes("Operations email")).scrollIntoView({block: "center"})`);
        await pageShot(page, `filtering-switched-off-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.equal(seen.summary, seen.expected);
    assert.equal(seen.status, tr["Active"]);
    assert.equal(seen.note, tr["No integration filter on"]);
  });
}

// The rule editor offers only groups the rule's owner can
// use. With none of their own, it says so instead of offering another
// user's group that Save would refuse.
for (const language of ["en-GB", "de-DE"]) {
  test(`the Email Alert rule editor offers only the owner's groups in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const tr = PAGE_CATALOGUE(language);
    const seen = {};
    for (const own of [false, true]) {
      const transform = (pathname, body) => {
        if (pathname === "/api/v2/email-groups" && own && body.groups?.[1]) body.groups[1] = {...body.groups[1], owner_user_id: "fac6a8c8b707507a724c136584acb7ee", name: "Operations group"};
        return body;
      };
      const page = await webuiLows(binary, language, {transform});
      try {
        await page.open("email-alerts", "document.querySelector('[data-email-action=\"new-rule\"]')");
        await sleep(600);
        await page.evaluate(`document.querySelectorAll(".toast").forEach((node) => node.remove()); document.querySelector('[data-email-action="new-rule"]').click()`);
        await sleep(500);
        // A refusal from the server reads as the same hint, not the raw error.
        if (!own) seen.refused = await page.evaluate(`uiErrorMessage(new APIError(403, "email rule and group must have the same owner", "/api/v2/email-rules"))`);
        seen[own ? "own" : "none"] = await page.evaluate(`(() => { const dialog = document.getElementById("email-rule-dialog") || document.getElementById("email-rule-form")?.closest("dialog"); const select = document.getElementById("email-rule-group"); return {open: Boolean(dialog?.open), options: select ? [...select.options].map((option) => option.textContent) : [], selected: select?.value || "", toasts: [...document.querySelectorAll(".toast")].map((node) => node.textContent.trim())}; })()`);
        for (const width of [1440, 768, 390]) {
          await pageWidth(page, width, width < 500 ? 844 : 900);
          await pageShot(page, `email-rule-${own ? "own-group" : "no-own-group"}-${language}-${width}`);
        }
        assert.deepEqual(page.errors, []);
      } finally {
        await page.close();
      }
    }
    assert.equal(seen.none.open, false, JSON.stringify(seen.none));
    assert.ok(seen.none.toasts.some((text) => text.includes(tr["A rule can only use a group you own. Add an Email Alert group of your own first."])), JSON.stringify(seen.none));
    assert.equal(seen.refused, tr["A rule can only use a group you own. Add an Email Alert group of your own first."]);
    assert.equal(seen.own.open, true, JSON.stringify(seen.own));
    assert.deepEqual(seen.own.options, ["Operations group"]);
    assert.ok(seen.own.selected, JSON.stringify(seen.own));
  });
}

// An event's Target and Destination rows have distinct labels
// in every language (German used "Ziel" for both).
test("the audit Target and Destination labels differ in German", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const transform = (pathname, body) => {
    if (pathname.startsWith("/api/v2/audit-events/page/") && body.audit_events?.[0]) {
      body.audit_events[0] = {...body.audit_events[0], action: "destination.approve_private_network", resource_type: "destination", outcome: "success", details: {changed: true, target: "192.0.2.25:587", destination_name: "Private relay email", owner: "alex"}};
    }
    return body;
  };
  const page = await webuiLows(binary, "de-DE", {transform});
  let labels;
  try {
    await page.open("audit", "document.querySelector('#view-audit .audit-log-row')");
    await page.evaluate(`document.querySelector('#view-audit .audit-log-row').click()`);
    await sleep(500);
    await page.evaluate(`[...document.querySelectorAll("#view-audit .audit-log-detail-tabs button")].find((button) => /Detail/i.test(button.textContent))?.click()`);
    await sleep(400);
    labels = await page.evaluate(`[auditDetailLabel("target"), auditDetailLabel("destination_name"), auditDetailLabel("destination"), auditDetailLabel("target_id")]`);
    for (const width of [1440, 768, 390]) {
      await pageWidth(page, width, width < 500 ? 844 : 900);
      await page.evaluate(`document.querySelector("#view-audit .audit-log-detail")?.scrollIntoView({block: "start"})`);
      await pageShot(page, `audit-details-de-DE-${width}`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(labels[0], "Zustellziel");
  assert.equal(labels[1], "Ziel");
  assert.notEqual(labels[0], labels[1]);
  // A backup run's target_id is a backup destination, not a
  // delivery target.
  assert.equal(labels[3], JSON.parse(readFileSync(join(WEBUI, "i18n", "de.json"), "utf8"))["Backup destination"]);
  assert.notEqual(labels[3], labels[0]);
});

// A wrong password shows the plain wrong-password
// sentence in every language, not the generic "request could not be
// completed" (the sentence was translated once, then rejected as an
// untranslated server text).
const ALL_LANGUAGES = ["en-GB", "cs-CZ", "da-DK", "de-DE", "el-GR", "es-ES", "fi-FI", "fr-FR", "it-IT", "ja-JP", "nb-NO", "nl-NL", "pl-PL", "pt-PT", "ro-RO", "ru-RU", "sv-SE", "tr-TR", "uk-UA", "zh-CN"];
test("a wrong password shows the wrong-password sentence in all 20 interface languages", {timeout: 600000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const problems = [];
  for (const language of ALL_LANGUAGES) {
    const handle = (request, url, response) => {
      if (url.pathname !== "/api/v2/session") return false;
      response.writeHead(401, {"Content-Type": "application/json"});
      response.end(JSON.stringify({error: request.method === "POST" ? "invalid credentials" : "authentication required"}));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    try {
      await page.open("dashboard", "!document.getElementById('login-view').hidden");
      await page.evaluate(`(() => { document.getElementById("login-username").value = "nowlert-admin"; document.getElementById("login-password").value = "wrong password"; document.getElementById("login-form").requestSubmit(); })()`);
      await sleep(700);
      const shown = await page.evaluate(`document.getElementById("login-error").textContent.trim()`);
      const expected = PAGE_CATALOGUE(language)["The username or password is not correct. Check both and try again."];
      if (shown !== expected) problems.push(`${language}: "${shown}"`);
      if (language === "de-DE" || language === "en-GB") {
        for (const width of [1440, 768, 390]) {
          await pageWidth(page, width, width < 500 ? 844 : 900);
          await pageShot(page, `sign-in-${language}-${width}`);
        }
      }
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------
// Backups, restarts, account switches and health rows (December 2026 backlog).
// With I18N_PAGES_SHOTS=<folder>, each test saves <name>-<lang>-<width>.png.

async function backlogWidth(page, width) {
  await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: width < 500 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
  await sleep(300);
}
async function backlogShot(page, name) {
  if (!process.env.I18N_PAGES_SHOTS) return;
  await sleep(250);
  const shot = await page.browser.send("Page.captureScreenshot", {format: "png"}, page.sessionId);
  writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${name}.png`), Buffer.from(shot.data, "base64"));
}
function backlogCatalogue(language) {
  const code = language.split("-")[0];
  const translations = code === "en" ? {} : JSON.parse(readFileSync(join(WEBUI, "i18n", `${code}.json`), "utf8"));
  return new Proxy(translations, {get: (target, key) => target[key] ?? key});
}
const BACKLOG_SHOT_WIDTHS = [1440, 768, 390];
// 1440 to 390px in steps of 10, and 768.
const BACKLOG_SWEEP = [...new Set([...Array.from({length: 106}, (_, index) => 1440 - index * 10), 768])].sort((a, b) => b - a);

// The type badge of a restore's safety snapshot, "Automatic (before
// restore)", is the longest type label. At every width from 390 to 1440px
// it shows in full: nothing is cut or hidden behind an ellipsis, it wraps
// only between words, and it stays inside its cell, in the local and the
// stored snapshot lists.
function safetySnapshotData(pathname, body) {
  if (pathname === "/api/v2/backups" && Array.isArray(body.backups)) {
    body.backups[0] = {...body.backups[0], backup_type: "safety"};
  }
  if (/^\/api\/v2\/backup-targets\/[^/]+\/backups$/.test(pathname) && Array.isArray(body.backups) && body.backups[0]) {
    body.backups[0] = {...body.backups[0], backup_type: "safety"};
  }
  return body;
}
for (const language of ["en-GB", "de-DE", "fr-FR", "pl-PL"]) {
  test(`the safety snapshot type badge is never cut, 390-1440px, in ${language}`, {timeout: 300000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const label = backlogCatalogue(language)["Automatic (before restore)"];
    const page = await webuiLows(binary, language, {transform: safetySnapshotData});
    const problems = [];
    let seen = 0;
    try {
      await page.open("backups", "document.querySelector('#backup-recovery-table .backup-safety-badge')");
      for (const width of BACKLOG_SWEEP) {
        await backlogWidth(page, width);
        const found = await page.evaluate(`(() => {
          const result = [];
          for (const badge of document.querySelectorAll("#view-backups .backup-safety-badge")) {
            if (!badge.getClientRects().length) continue;
            const style = getComputedStyle(badge);
            const box = badge.getBoundingClientRect();
            const cell = badge.closest("td").getBoundingClientRect();
            // Words broken inside: a line that starts in the middle of a word.
            const range = document.createRange();
            const text = badge.firstChild;
            const starts = [];
            let top = null;
            for (let index = 0; text && index < text.length; index += 1) {
              range.setStart(text, index);
              range.setEnd(text, index + 1);
              const rect = range.getClientRects()[0];
              if (!rect) continue;
              if (top === null || rect.top > top + 2) { starts.push(index); top = rect.top; }
            }
            const midWord = starts.filter((index) => index > 0 && /\\S/.test(text.data[index - 1]) && /\\S/.test(text.data[index]) && !/[-(]/.test(text.data[index - 1]));
            result.push({
              text: badge.textContent,
              cutX: badge.scrollWidth - badge.clientWidth,
              cutY: badge.scrollHeight - badge.clientHeight,
              ellipsis: style.textOverflow === "ellipsis" && badge.scrollWidth > badge.clientWidth,
              outside: Math.round(Math.max(box.right - cell.right, cell.left - box.left)),
              midWord: midWord.length,
              lines: starts.length,
            });
          }
          return result;
        })()`);
        for (const item of found) {
          seen += 1;
          if (item.text !== label) problems.push(`${width}px: text "${item.text}"`);
          if (item.cutX > 1 || item.cutY > 1 || item.ellipsis) problems.push(`${width}px: cut ${item.cutX}x${item.cutY}${item.ellipsis ? " with an ellipsis" : ""}`);
          if (item.outside > 1) problems.push(`${width}px: ${item.outside}px outside its cell`);
          if (item.midWord) problems.push(`${width}px: broken inside a word (${item.lines} lines)`);
        }
        if (BACKLOG_SHOT_WIDTHS.includes(width)) {
          await page.evaluate(`document.querySelector("#backup-recovery-table .backup-safety-badge").scrollIntoView({block: "center"})`);
          await backlogShot(page, `safety-badge-${language}-${width}`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.ok(seen >= BACKLOG_SWEEP.length, `badges measured: ${seen}`);
    assert.deepEqual(problems, []);
  });
}

// A restore shows a Restarting screen until Nowlert answers from its new
// process: the screen is a status, the page behind it is inert, 502 and 503
// answers are waited out, and the page reloads once, only after GET
// /api/health gives another boot_id. When Nowlert does not come back, the
// screen says so and offers Reload.
for (const language of ["en-GB", "de-DE"]) {
  test(`a restore waits on a Restarting screen and reloads once Nowlert is back in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const tr = backlogCatalogue(language);
    const health = [];
    let restored = false;
    let afterRestore = 0;
    const handle = (request, url, response) => {
      if (url.pathname === "/api/health") {
        let status = 200;
        let body = {status: "ok", version: "27.0.0", uptime_seconds: 5000, boot_id: "a".repeat(32)};
        if (restored) {
          afterRestore += 1;
          // The old process for one answer, then the proxy, then the new one.
          if (afterRestore === 1) body.uptime_seconds = 5001;
          else if (afterRestore <= 5) { status = afterRestore === 3 ? 503 : 502; body = null; }
          else body = {status: "ok", version: "27.0.0", uptime_seconds: 1, boot_id: "b".repeat(32)};
        }
        health.push(status);
        response.writeHead(status, {"Content-Type": body ? "application/json" : "text/html"});
        response.end(body ? JSON.stringify(body) : "<html><body>502 Bad Gateway</body></html>");
        return true;
      }
      if (request.method === "POST" && /^\/api\/v2\/backups\/[^/]+\/restore$/.test(url.pathname)) {
        restored = true;
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify({restore: {restart_scheduled: true}}));
        return true;
      }
      return false;
    };
    const page = await webuiLows(binary, language, {handle});
    let waiting;
    let timedOut;
    let reloaded = false;
    let answersUntilReload = [];
    try {
      await page.open("backups", "document.querySelector('#backup-recovery-table [data-action=\"restore-backup\"]')");
      await page.evaluate(`window.__beforeReload = true; document.querySelector('#backup-recovery-table [data-action="restore-backup"]').click()`);
      await sleep(500);
      await page.evaluate(`document.getElementById("confirm-accept").click()`);
      for (let tries = 0; tries < 20 && !restored; tries += 1) await sleep(100);
      await sleep(400);
      waiting = await page.evaluate(`(() => {
        const screen = document.getElementById("restart-view");
        const status = screen?.querySelector('[role="status"]');
        return {
          shown: Boolean(screen && !screen.hidden && screen.getClientRects().length),
          title: screen?.querySelector("h1")?.textContent || "",
          status: status?.textContent || "",
          live: status?.getAttribute("aria-live") || "",
          shellHidden: document.getElementById("app-shell").hidden,
          shellInert: document.getElementById("app-shell").inert,
          loginInert: document.getElementById("login-view").inert,
          reloadShown: Boolean(screen?.querySelector(".restart-reload:not([hidden])")),
        };
      })()`);
      for (const width of BACKLOG_SHOT_WIDTHS) {
        await backlogWidth(page, width);
        await backlogShot(page, `restart-waiting-${language}-${width}`);
      }
      for (let tries = 0; tries < 100; tries += 1) {
        await sleep(200);
        const marker = await page.evaluate("window.__beforeReload === true").catch(() => true);
        if (!marker) { reloaded = true; break; }
      }
      await sleep(1500);
      answersUntilReload = [...health];
      // Nowlert never comes back (the same process answers): the same
      // screen, with Reload.
      timedOut = await page.evaluate(`(async () => {
        const done = await waitForRestart({bootId: "b".repeat(32), uptime: 1}, "", {interval: 50, limit: 400});
        const screen = document.getElementById("restart-view");
        const reload = screen.querySelector(".restart-reload");
        return {done, failure: screen.querySelector('[role="alert"]').textContent, reload: reload.hidden ? "" : reload.textContent, focused: document.activeElement === reload};
      })()`);
      for (const width of BACKLOG_SHOT_WIDTHS) {
        await backlogWidth(page, width);
        await backlogShot(page, `restart-timeout-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    assert.equal(waiting.shown, true, JSON.stringify(waiting));
    assert.equal(waiting.title, tr["Restarting…"]);
    assert.ok(waiting.status.includes(tr["This page reloads by itself as soon as Nowlert answers again."]), waiting.status);
    assert.equal(waiting.live, "polite");
    assert.equal(waiting.shellHidden, true);
    assert.equal(waiting.shellInert, true);
    assert.equal(waiting.loginInert, true);
    assert.equal(waiting.reloadShown, false);
    assert.equal(reloaded, true, `health answers: ${health.join(", ")}`);
    // The marker before the restore, the old process, the proxy, then the
    // new process once: the reload follows it, never a 5xx.
    assert.deepEqual(answersUntilReload, [200, 200, 502, 503, 502, 502, 200]);
    assert.equal(timedOut.done, false);
    assert.equal(timedOut.failure, tr["Nowlert has not answered for 2 minutes. Check that the service is running, then reload the page."]);
    assert.equal(timedOut.reload, tr["Reload"]);
    assert.equal(timedOut.focused, true);
  });
}

// Signing out and in as another account in the same tab shows only the new
// account's data: Email Alerts (rules, groups, mailboxes, activity) and
// Destinations are read again for it, and nothing of the previous account
// stays on the page, in either direction.
const ACCOUNT_SWITCH_USERS = {
  "nowlert-admin": {id: "fac6a8c8b707507a724c136584acb7ee", role: "admin", tag: "Admin"},
  "operator-two": {id: "0d16bed75221c5fbe25c8b6ccec2f2b7", role: "user", tag: "Operator"},
};
function accountSwitchServer() {
  let current = "nowlert-admin";
  const requests = [];
  const json = (response, status, body) => {
    response.writeHead(status, {"Content-Type": "application/json"});
    response.end(JSON.stringify(body));
  };
  const session = () => {
    const now = Math.floor(Date.now() / 1000);
    const user = ACCOUNT_SWITCH_USERS[current];
    return {...STUB["/api/v2/session"].body, user: {...STUB["/api/v2/session"].body.user, id: user.id, username: current, role: user.role}, expires_at: now + 86400, idle_expires_at: now + 3600};
  };
  const mine = (items, label) => items.map((item, index) => ({...item, owner_user_id: ACCOUNT_SWITCH_USERS[current].id, owner_username: current, name: `${ACCOUNT_SWITCH_USERS[current].tag} ${label} ${index + 1}`}));
  const handle = (request, url, response) => {
    if (!url.pathname.startsWith("/api/v2/")) return false;
    requests.push(`${request.method} ${url.pathname} ${current || "-"}`);
    if (url.pathname === "/api/v2/session") {
      if (request.method === "DELETE") { current = null; json(response, 200, {}); return true; }
      if (request.method === "POST") {
        let raw = "";
        request.on("data", (chunk) => { raw += chunk; });
        request.on("end", () => {
          current = JSON.parse(raw || "{}").username;
          json(response, 200, session());
        });
        return true;
      }
      if (!current) { json(response, 401, {error: "authentication required"}); return true; }
      json(response, 200, session());
      return true;
    }
    if (!current && request.method === "GET" && url.pathname !== "/api/v2/bootstrap" && url.pathname !== "/api/v2/preferences") {
      json(response, 401, {error: "authentication required"});
      return true;
    }
    if (request.method !== "GET") return false;
    const tag = ACCOUNT_SWITCH_USERS[current]?.tag;
    if (url.pathname === "/api/v2/email-rules") { json(response, 200, {rules: mine(STUB["/api/v2/email-rules"].body.rules, "rule")}); return true; }
    if (url.pathname === "/api/v2/email-groups") {
      const groups = mine(STUB["/api/v2/email-groups"].body.groups, "group");
      json(response, 200, {...STUB["/api/v2/email-groups"].body, groups});
      return true;
    }
    if (url.pathname === "/api/v2/email-mailboxes") {
      const mailboxes = mine(STUB["/api/v2/email-mailboxes"].body.mailboxes, "mailbox");
      json(response, 200, {...STUB["/api/v2/email-mailboxes"].body, mailboxes});
      return true;
    }
    if (url.pathname === "/api/v2/email-activity") {
      const body = structuredClone(STUB["/api/v2/email-activity"].body);
      body.messages = (body.messages || []).map((item, index) => ({...item, owner_user_id: ACCOUNT_SWITCH_USERS[current].id, subject: `${tag} message ${index + 1}`}));
      json(response, 200, body);
      return true;
    }
    if (url.pathname === "/api/v2/destinations") {
      json(response, 200, {...STUB["/api/v2/destinations"].body, destinations: mine(STUB["/api/v2/destinations"].body.destinations, "destination"), private_resources: []});
      return true;
    }
    return false;
  };
  return {handle, requests, signedIn: () => current};
}

for (const language of ["en-GB", "de-DE"]) {
  test(`switching accounts in one tab shows only the new account's Email Alerts and destinations in ${language}`, {timeout: 300000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const server = accountSwitchServer();
    const page = await webuiLows(binary, language, {handle: server.handle});
    const seen = [];
    // Each Email Alerts tab and Destinations, as the page shows them.
    const look = async (who) => {
      const result = {who};
      for (const tab of ["rules", "groups", "mailboxes", "activity"]) {
        await page.evaluate(`navigate("email-alerts"); emailSetTab(${JSON.stringify(tab)})`);
        for (let tries = 0; tries < 40; tries += 1) {
          await sleep(150);
          const done = await page.evaluate(`Boolean(emailAlertsState.loadedTabs.has(${JSON.stringify(tab)}) && !emailAlertsState.loading)`);
          if (done) break;
        }
        await sleep(400);
        result[tab] = await page.evaluate(`document.getElementById("email-alerts-root").innerText`);
        if (tab === "rules") {
          for (const width of BACKLOG_SHOT_WIDTHS) {
            await backlogWidth(page, width);
            await backlogShot(page, `account-switch-${who}-email-${language}-${width}`);
          }
          await backlogWidth(page, 1440);
        }
      }
      await page.evaluate(`navigate("destinations")`);
      await sleep(1200);
      result.destinations = await page.evaluate(`document.getElementById("view-destinations").innerText`);
      seen.push(result);
    };
    const signIn = async (username) => {
      await page.evaluate(`(() => { document.getElementById("login-username").value = ${JSON.stringify(username)}; document.getElementById("login-password").value = "a password"; document.getElementById("login-form").requestSubmit(); })()`);
      for (let tries = 0; tries < 60; tries += 1) {
        await sleep(200);
        if (await page.evaluate(`Boolean(state.user && state.user.username === ${JSON.stringify(username)} && state.workspaceLoadedAt)`)) break;
      }
      await sleep(800);
    };
    const signOut = async () => {
      await page.evaluate(`logout()`);
      for (let tries = 0; tries < 40; tries += 1) {
        await sleep(150);
        if (await page.evaluate(`!document.getElementById("login-view").hidden`)) break;
      }
    };
    try {
      await page.open("email-alerts", "document.querySelector('#email-alerts-root')");
      await look("admin");
      await signOut();
      await signIn("operator-two");
      await look("user");
      await signOut();
      await signIn("nowlert-admin");
      await look("admin-again");
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    const [admin, user, adminAgain] = seen;
    for (const [view, word] of [["rules", "rule"], ["groups", "group"], ["mailboxes", "mailbox"], ["activity", "message"], ["destinations", "destination"]]) {
      assert.match(admin[view], new RegExp(`Admin ${word} 1`), `admin ${view}`);
      assert.match(user[view], new RegExp(`Operator ${word} 1`), `user ${view}`);
      assert.doesNotMatch(user[view], /Admin (rule|group|mailbox|message|destination) \d/, `user ${view} shows the admin's data: ${user[view].slice(0, 300)}`);
      assert.match(adminAgain[view], new RegExp(`Admin ${word} 1`), `admin again ${view}`);
      assert.doesNotMatch(adminAgain[view], /Operator (rule|group|mailbox|message|destination) \d/, `admin again ${view}`);
    }
  });
}

// A plain export imported again matches every built-in route: the server
// sends one warning per route (dozens). The Issues list shows them as one
// counted row whose names open below it; every other warning stays a row of
// its own, and the Warnings metric counts the rows. I18N_PAGES_SHOTS saves
// the open list at 1440, 768 and 390.
for (const language of ["en-GB", "de-DE"]) {
  test(`an import that reuses 80 built-in routes lists them as one warning in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const tr = backlogCatalogue(language);
    const names = Array.from({length: 80}, (_, index) => `Built-in input ${index + 1}`);
    const preview = {
      valid: true,
      fingerprint: "e".repeat(64),
      destinations: [{ref: "d1", owner: "nowlert-admin", name: "Imported webhook", output_type: "webhook", shared: false, enabled: true, secret_present: true, secret_required: true, settings_reentry: [], route_refs: [], filtering_enabled: true, filters: 0}],
      routes: names.map((name, index) => ({ref: `r${index + 1}`, owner: "nowlert-admin", name, source: "grafana", input_type: "webhook", enabled: true, existing: true})),
      warnings: [
        "Imported webhook: credential was intentionally not exported; destination will be imported disabled",
        ...names.map((name) => `${name}: a built-in route that already exists here as ${name}; the import uses it and creates no copy`),
        "Imported webhook will be imported as Imported webhook (2)",
      ],
      errors: [],
      summary: {destinations: 1, routes: 0, routes_existing: 80, filters: 0},
    };
    const handle = (request, url, response) => {
      if (request.method !== "POST" || url.pathname !== "/api/v2/portability/preview") return false;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify({preview}));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    const seen = {};
    try {
      await page.open("backups", "document.getElementById('portable-file')");
      seen.list = await page.evaluate(`(async () => {
        const input = document.getElementById("portable-file");
        const transfer = new DataTransfer();
        transfer.items.add(new File([JSON.stringify({schema: "nowlert.portable", version: 1})], "export.json", {type: "application/json"}));
        input.files = transfer.files;
        await previewImport("portable");
        await new Promise((resolve) => setTimeout(resolve, 400));
        const rows = [...document.querySelectorAll("#import-issue-list .reference-import-issue")];
        const details = document.querySelector("#import-issue-list details");
        const before = details ? details.open : null;
        details?.querySelector("summary").focus();
        const focused = document.activeElement === details?.querySelector("summary");
        details?.querySelector("summary").click();
        await new Promise((resolve) => setTimeout(resolve, 200));
        return {
          rows: rows.length,
          kinds: rows.map((row) => row.className.includes("is-warning") ? "warning" : "error"),
          summary: details?.querySelector("summary").textContent.trim(),
          names: details?.querySelector(".reference-import-issue-names").textContent,
          before, after: details?.open, focused,
          count: document.getElementById("import-issue-count").textContent,
          metric: document.getElementById("import-metric-warnings").textContent,
        };
      })()`);
      for (const width of BACKLOG_SHOT_WIDTHS) {
        await backlogWidth(page, width);
        const layout = await page.evaluate(`(() => {
          const details = document.querySelector("#import-issue-list details");
          details.scrollIntoView({block: "center"});
          const names = details.querySelector(".reference-import-issue-names");
          const row = details.closest(".reference-import-issue").getBoundingClientRect();
          const box = names.getBoundingClientRect();
          return {inside: box.left >= row.left - 0.5 && box.right <= row.right + 0.5, sideways: names.scrollWidth > names.clientWidth + 1};
        })()`);
        seen[width] = layout;
        await backlogShot(page, `import-built-in-routes-${language}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    const forms = tr["{0} built-in route already exists and will be reused.|{0} built-in routes already exist and will be reused."].split("|");
    const expected = forms[forms.length - 1].replace("{0}", new Intl.NumberFormat(language).format(80));
    assert.equal(seen.list.rows, 3, "two other warnings and one counted row");
    assert.deepEqual(seen.list.kinds, ["warning", "warning", "warning"]);
    assert.equal(seen.list.summary, expected);
    assert.equal(seen.list.names, names.join(", "));
    assert.deepEqual([seen.list.before, seen.list.after, seen.list.focused], [false, true, true]);
    assert.equal(seen.list.count, "3");
    assert.equal(seen.list.metric, "3");
    for (const width of BACKLOG_SHOT_WIDTHS) {
      assert.deepEqual(seen[width], {inside: true, sideways: false}, `${language} ${width}`);
    }
  });
}

// An import whose built-in route already exists here: the preview counts
// only the routes it creates (summary.routes) and says how many existing
// ones it uses (summary.routes_existing, routes marked existing: true); the
// result says how many it created and how many it matched (routes_matched).
for (const language of ["en-GB", "de-DE"]) {
  test(`an import preview and result count created and existing routes apart in ${language}`, {timeout: 180000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const tr = backlogCatalogue(language);
    const posts = [];
    const preview = {
      valid: true,
      fingerprint: "f".repeat(64),
      destinations: [{ref: "d1", owner: "nowlert-admin", name: "Imported webhook", output_type: "webhook", shared: false, enabled: true, secret_present: true, secret_required: true, settings_reentry: [], route_refs: ["r1", "r2", "r3"], filtering_enabled: true, filters: 0}],
      routes: [
        {ref: "r1", owner: "nowlert-admin", name: "Grafana", source: "grafana", input_type: "webhook", enabled: true, existing: true},
        {ref: "r2", owner: "nowlert-admin", name: "Proxmox", source: "proxmox", input_type: "email", enabled: true},
        {ref: "r3", owner: "nowlert-admin", name: "Synology", source: "synology", input_type: "email", enabled: true},
      ],
      warnings: [],
      errors: [],
      summary: {destinations: 1, routes: 2, routes_existing: 1, filters: 0},
    };
    const handle = (request, url, response) => {
      if (request.method !== "POST" || !url.pathname.startsWith("/api/v2/portability/")) return false;
      posts.push(url.pathname);
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(url.pathname.endsWith("/preview")
        ? {preview}
        : {import: {destinations_created: 1, routes_created: 2, routes_matched: 1}}));
      return true;
    };
    const page = await webuiLows(binary, language, {handle});
    let shown;
    let toasts;
    try {
      await page.open("backups", "document.getElementById('backup-portable-file') || document.getElementById('portable-file')");
      shown = await page.evaluate(`(async () => {
        const input = document.getElementById("portable-file");
        const transfer = new DataTransfer();
        transfer.items.add(new File([JSON.stringify({schema: "nowlert.portable", version: 1})], "export.json", {type: "application/json"}));
        input.files = transfer.files;
        await previewImport("portable");
        await new Promise((resolve) => setTimeout(resolve, 400));
        return {summary: document.getElementById("import-summary").textContent, routes: document.getElementById("import-metric-routes").textContent, open: document.getElementById("import-dialog").open};
      })()`);
      for (const width of BACKLOG_SHOT_WIDTHS) {
        await backlogWidth(page, width);
        await backlogShot(page, `import-existing-routes-${language}-${width}`);
      }
      await backlogWidth(page, 1440);
      toasts = await page.evaluate(`(async () => {
        document.querySelectorAll(".toast").forEach((node) => node.remove());
        const applying = applyImport();
        await new Promise((resolve) => setTimeout(resolve, 300));
        document.getElementById("confirm-accept").click();
        await applying;
        await new Promise((resolve) => setTimeout(resolve, 300));
        return [...document.querySelectorAll(".toast")].map((node) => node.textContent.trim());
      })()`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
    const plural = (key, count) => {
      const forms = tr[key].split("|");
      const index = new Intl.PluralRules(language).select(count) === "one" ? 0 : forms.length - 1;
      return forms[index].replace("{0}", new Intl.NumberFormat(language).format(count));
    };
    assert.equal(shown.open, true);
    assert.equal(shown.routes, "2");
    assert.ok(shown.summary.includes(plural("{0} route|{0} routes", 2)), shown.summary);
    assert.ok(shown.summary.includes(plural("{0} route already exists here and is used, not copied.|{0} routes already exist here and are used, not copied.", 1)), shown.summary);
    assert.deepEqual(posts, ["/api/v2/portability/preview", "/api/v2/portability/import"]);
    assert.ok(toasts.some((text) => text.includes(plural("{0} existing route was used, not copied.|{0} existing routes were used, not copied.", 1))), JSON.stringify(toasts));
  });
}

// An interrupted restore on the Dashboard's System Health, for every
// signed-in user: its catalogued name (by key, whatever name the server
// sends), its status and every detail part translated with the values as
// they are, the plural form for several restores, and Acknowledge for an
// administrator only. Acknowledge's answers: 200 removes the row, 404 says
// there is nothing left and refreshes, 500 acknowledge_incomplete keeps the
// warning and says so.
const SAFETY_ID = "state-20261204T000001Z-bbbbbbbb";
function interruptedRestoreCheck(outcome, count = 1) {
  if (outcome === "recovered") {
    return {key: "interrupted_restore", name: "Interrupted restore", status: "warning", detail: "ignored",
      detail_parts: [{message: "a restore was interrupted", values: []}, {message: "the previous state was put back", values: []}, {message: "safety snapshot {0}", values: [SAFETY_ID]}]};
  }
  if (outcome === "failed") {
    return {key: "interrupted_restore", name: "Interrupted restore", status: "error", detail: "ignored",
      detail_parts: [{message: "a restore was interrupted", values: []}, {message: "the previous state could not be put back", values: []}, {message: "restore the latest safety snapshot {0}", values: [SAFETY_ID]}]};
  }
  return {key: "interrupted_restore", name: "Interrupted restore", status: "warning", detail: "ignored",
    detail_parts: [
      count > 1 ? {message: "{0} interrupted restores", values: [String(count)]} : {message: "a restore was interrupted", values: []},
      {message: "the state may have changed since", values: []},
      {message: "check it, or restore the latest safety snapshot {0}", values: [SAFETY_ID]},
    ],
    action: "acknowledge_uncertain_restore"};
}
async function restoreHealthPage(binary, language, role, checks, acknowledge = null) {
  const state = {checks: structuredClone(checks), posts: 0};
  const handle = (request, url, response) => {
    if (url.pathname === "/api/v2/backups/uncertain-restore/acknowledge" && request.method === "POST") {
      state.posts += 1;
      const [status, body] = acknowledge ? acknowledge(state) : [200, {acknowledgement: {acknowledged: true}}];
      response.writeHead(status, {"Content-Type": "application/json"});
      response.end(JSON.stringify(body));
      return true;
    }
    if (url.pathname === "/api/v2/health-checks" && request.method === "GET") {
      const body = structuredClone(STUB["/api/v2/health-checks"].body);
      body.checks.push(...state.checks);
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(body));
      return true;
    }
    return false;
  };
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/session" && body?.user) body.user.role = role;
    return body;
  };
  const page = await webuiLows(binary, language, {handle, transform});
  await page.open("dashboard", "document.querySelector('#dashboard-system-health .ops-health-row.is-restore-check')");
  return {page, state};
}
const RESTORE_ROW = `(() => {
  const row = document.querySelector('#dashboard-system-health .ops-health-row[data-health-key="interrupted_restore"]');
  if (!row) return null;
  return {
    name: row.querySelector(".ops-health-copy strong").textContent,
    parts: [...row.querySelectorAll(".ui-detail-part")].map((node) => node.textContent),
    status: row.querySelector(".ops-health-status").textContent.trim(),
    button: row.querySelector('[data-action="acknowledge-uncertain-restore"]')?.textContent || null,
    first: row === document.querySelector("#dashboard-system-health .ops-health-row"),
    details: !document.getElementById("ops-health-details").hidden,
    cut: [...row.querySelectorAll(".ui-detail-part")].some((node) => node.scrollWidth > node.clientWidth + 1),
  };
})()`;

for (const language of ["en-GB", "de-DE"]) {
  test(`the Dashboard shows an interrupted restore to administrators and users in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const tr = backlogCatalogue(language);
    const seen = {};
    for (const role of ["admin", "user"]) {
      const {page} = await restoreHealthPage(binary, language, role, [{...interruptedRestoreCheck("uncertain"), name: "Some other English name"}]);
      try {
        seen[role] = await page.evaluate(RESTORE_ROW);
        for (const width of BACKLOG_SHOT_WIDTHS) {
          await backlogWidth(page, width);
          await page.evaluate(`document.querySelector('#dashboard-system-health [data-health-key="interrupted_restore"]').scrollIntoView({block: "center"})`);
          await backlogShot(page, `restore-health-${role}-${language}-${width}`);
          const row = await page.evaluate(RESTORE_ROW);
          assert.equal(row.cut, false, `${role} ${width}px`);
        }
        assert.deepEqual(page.errors, []);
      } finally {
        await page.close();
      }
    }
    // The advice (check it, restore a snapshot) is for administrators; a
    // user reads that an administrator needs to check it.
    const facts = [tr["a restore was interrupted"], tr["the state may have changed since"]];
    const parts = {
      admin: [...facts, tr["check it, or restore the latest safety snapshot {0}"].replace("{0}", SAFETY_ID)],
      user: [...facts, tr["An administrator needs to check this."]],
    };
    for (const role of ["admin", "user"]) {
      assert.equal(seen[role].name, tr["Interrupted restore"], role);
      assert.deepEqual(seen[role].parts, parts[role], role);
      assert.equal(seen[role].status, tr["Warning"], role);
      assert.equal(seen[role].first, true, role);
    }
    assert.equal(seen.admin.button, tr["Acknowledge"]);
    assert.equal(seen.admin.details, true);
    assert.equal(seen.user.button, null, "no Acknowledge for a user");
    assert.equal(seen.user.details, false, "no Details link to the administrators' Audit log");
  });
}

test("restore health rows translate every outcome, the plural and restore leftovers in de-DE", {timeout: 180000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const tr = backlogCatalogue("de-DE");
  const leftovers = {key: "restore_leftovers", name: "Restore leftovers", status: "warning", detail: "ignored", detail_parts: [
    {message: "{0} leftover item of an earlier restore could not be removed and may hold old secret files|{0} leftover items of an earlier restore could not be removed and may hold old secret files", values: ["2"]},
    {message: "check the permissions of the state folder", values: []},
  ]};
  const rows = {};
  for (const [name, checks, role] of [["several", [interruptedRestoreCheck("uncertain", 3)], "admin"], ["recovered", [interruptedRestoreCheck("recovered")], "admin"], ["failed", [interruptedRestoreCheck("failed"), leftovers], "admin"], ["failedUser", [interruptedRestoreCheck("failed"), leftovers], "user"]]) {
    const {page} = await restoreHealthPage(binary, "de-DE", role, checks);
    try {
      rows[name] = await page.evaluate(`[...document.querySelectorAll("#dashboard-system-health .ops-health-row.is-restore-check")].map((row) => ({key: row.dataset.healthKey, name: row.querySelector("strong").textContent, parts: [...row.querySelectorAll(".ui-detail-part")].map((node) => node.textContent), status: row.querySelector(".ops-health-status").textContent.trim()}))`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  assert.equal(rows.several[0].parts[0], tr["{0} interrupted restores"].replace("{0}", "3"));
  assert.deepEqual(rows.recovered[0].parts, [tr["a restore was interrupted"], tr["the previous state was put back"], tr["safety snapshot {0}"].replace("{0}", SAFETY_ID)]);
  assert.equal(rows.recovered[0].status, tr["Warning"]);
  assert.deepEqual(rows.failed[0].parts, [tr["a restore was interrupted"], tr["the previous state could not be put back"], tr["restore the latest safety snapshot {0}"].replace("{0}", SAFETY_ID)]);
  assert.equal(rows.failed[0].status, tr["Error"]);
  assert.equal(rows.failed[1].key, "restore_leftovers");
  assert.equal(rows.failed[1].name, tr["Restore leftovers"]);
  const forms = tr["{0} leftover item of an earlier restore could not be removed and may hold old secret files|{0} leftover items of an earlier restore could not be removed and may hold old secret files"].split("|");
  assert.equal(rows.failed[1].parts[0], forms[forms.length - 1].replace("{0}", "2"));
  // A user gets the facts and that an administrator needs to check them.
  assert.deepEqual(rows.failedUser[0].parts, [tr["a restore was interrupted"], tr["the previous state could not be put back"], tr["An administrator needs to check this."]]);
  assert.deepEqual(rows.failedUser[1].parts, [forms[forms.length - 1].replace("{0}", "2"), tr["An administrator needs to check this."]]);
  for (const row of [...rows.several, ...rows.recovered, ...rows.failed, ...rows.failedUser]) {
    for (const part of row.parts) assert.doesNotMatch(part, /^(a restore|the |check |restore the|safety snapshot)/, `untranslated: ${part}`);
  }
});

for (const language of ["en-GB", "de-DE"]) {
  test(`Acknowledge on the Dashboard handles 200, 404 and an incomplete acknowledgement in ${language}`, {timeout: 240000}, async (t) => {
    const binary = needChrome(t);
    if (!binary) return;
    const tr = backlogCatalogue(language);
    const results = {};
    const answers = {
      ok: (state) => { state.checks = []; return [200, {acknowledgement: {acknowledged: true}}]; },
      gone: (state) => { state.checks = []; return [404, {error: "There is no interrupted restore to acknowledge.", code: "resource_not_found", path: "/api/v2/backups/uncertain-restore/acknowledge"}]; },
      incomplete: () => [500, {error: "Not every interrupted restore could be acknowledged. Try again.", code: "acknowledge_incomplete"}],
    };
    for (const [name, answer] of Object.entries(answers)) {
      const {page, state} = await restoreHealthPage(binary, language, "admin", [interruptedRestoreCheck("uncertain")], answer);
      try {
        results[name] = await page.evaluate(`(async () => {
          document.querySelectorAll(".toast").forEach((node) => node.remove());
          document.querySelector('#dashboard-system-health [data-action="acknowledge-uncertain-restore"]').click();
          await new Promise((resolve) => setTimeout(resolve, 400));
          const asked = document.getElementById("confirm-dialog").open;
          document.getElementById("confirm-accept").click();
          await new Promise((resolve) => setTimeout(resolve, 1500));
          return {
            asked,
            row: Boolean(document.querySelector('#dashboard-system-health [data-health-key="interrupted_restore"]')),
            toasts: [...document.querySelectorAll(".toast")].map((node) => ({text: node.textContent.trim(), error: node.classList.contains("error")})),
          };
        })()`);
        results[name].posts = state.posts;
        if (name === "incomplete") {
          for (const width of BACKLOG_SHOT_WIDTHS) {
            await backlogWidth(page, width);
            await backlogShot(page, `restore-acknowledge-incomplete-${language}-${width}`);
          }
        }
        assert.deepEqual(page.errors, []);
      } finally {
        await page.close();
      }
    }
    for (const name of Object.keys(answers)) {
      assert.equal(results[name].asked, true, name);
      assert.equal(results[name].posts, 1, name);
    }
    assert.equal(results.ok.row, false);
    assert.ok(results.ok.toasts.some((item) => item.text === tr["Interrupted restore acknowledged."]), JSON.stringify(results.ok));
    assert.equal(results.gone.row, false);
    assert.ok(results.gone.toasts.some((item) => item.text === tr["There is no interrupted restore to acknowledge."]), JSON.stringify(results.gone));
    assert.equal(results.incomplete.row, true, "the warning stays");
    assert.ok(results.incomplete.toasts.some((item) => item.error && item.text === tr["Not every interrupted restore could be acknowledged. Try again."]), JSON.stringify(results.incomplete));
  });
}

// ---------------------------------------------------------------------------
// Settings, Security, Backups, Audit log, Delivery history, Dashboard,
// Filtering, Routing Flow, Destinations, Email Alerts and Users.
// I18N_PAGES_SHOTS=<folder> saves each page (or the part checked) at 1440,
// 768 and 390px.
// ---------------------------------------------------------------------------

const REVIEW_WIDTHS = [1440, 768, 390];
// A regular user's session (the stub's other account).
function reviewSession(role) {
  return (request, url, response) => {
    if (role === "admin" || request.method !== "GET" || url.pathname !== "/api/v2/session") return false;
    const body = structuredClone(STUB["/api/v2/session"].body);
    const now = Math.floor(Date.now() / 1000);
    Object.assign(body, {expires_at: now + 86400, idle_expires_at: now + 3600});
    Object.assign(body.user, {role: "user", username: "jordan.lee", id: "0d16bed75221c5fbe25c8b6ccec2f2b7"});
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify(body));
    return true;
  };
}
// The whole page (or the element "selector" with a margin) as one picture.
async function reviewShot(page, name, selector = "") {
  if (!process.env.I18N_PAGES_SHOTS) return;
  await sleep(300);
  const {width, height, mobile} = await page.evaluate(`({width: innerWidth, height: innerHeight, mobile: innerWidth < 500})`);
  let clip;
  if (selector) {
    clip = await page.evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return null;
      // The sticky page header would cover the top of the part.
      for (const bar of document.querySelectorAll(".topbar")) bar.style.visibility = "hidden";
      node.scrollIntoView({block: "start"});
      const box = node.getBoundingClientRect();
      return {x: Math.max(0, box.left + scrollX - 8), y: Math.max(0, box.top + scrollY - 8), width: Math.min(innerWidth, box.width + 16), height: box.height + 16, scale: 1};
    })()`);
  }
  if (!clip) {
    // Grow the viewport to the content, so the page's own scroller shows all.
    const full = await page.evaluate(`(() => { let extra = 0; for (const el of document.querySelectorAll("body *")) { const style = getComputedStyle(el); if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 300 && !el.closest("dialog")) extra = Math.max(extra, el.scrollHeight - el.clientHeight); } return Math.min(7000, Math.max(document.documentElement.scrollHeight, innerHeight + extra)); })()`);
    await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: full, deviceScaleFactor: 1, mobile}, page.sessionId);
    await sleep(700);
  }
  const shot = await page.browser.send("Page.captureScreenshot", clip ? {format: "png", clip, captureBeyondViewport: true} : {format: "png"}, page.sessionId);
  writeFileSync(join(process.env.I18N_PAGES_SHOTS, `${name}.png`), Buffer.from(shot.data, "base64"));
  if (!clip) {
    await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 1, mobile}, page.sessionId);
    await sleep(400);
  } else {
    await page.evaluate(`document.querySelectorAll(".topbar").forEach((bar) => { bar.style.visibility = ""; })`);
  }
}
async function reviewWidth(page, width) {
  await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: width < 500 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
  await sleep(700);
}

// Settings › Updates: Check for updates can be tapped at every width (at
// 390px the status panel used to cover it), a failed check reads as a failed
// attempt, a version nobody advertised reads Unknown, and Save settings has
// a drawn icon instead of a text glyph.
test("Settings: Check for updates stays tappable and a failed check reads as failed at every width", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  const seen = {};
  try {
    await page.open("settings", "document.getElementById('platform-check-updates') && document.querySelector('.reference-update-checked')");
    await page.evaluate(`(() => {
      state.versionStatus = {running: "27.0.0", available: "", update_available: false, checked_at: Date.UTC(2026, 11, 13, 7, 51) / 1000, check_error: "GitHub returned HTTP 403"};
      renderUpdates();
    })()`);
    await sleep(600);
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      seen[width] = await page.evaluate(`(() => {
        const button = document.getElementById("platform-check-updates");
        button.scrollIntoView({block: "center"});
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const save = document.querySelector('#preferences-form button[type="submit"]');
        return {
          tappable: Boolean(hit && (hit === button || button.contains(hit))),
          visible: box.width > 40 && box.height > 20,
          checked: document.getElementById("reference-update-last-checked").textContent.trim(),
          available: document.getElementById("available-version").textContent.trim(),
          saveText: save.textContent.trim(),
          saveIcon: Boolean(save.querySelector("svg")),
        };
      })()`);
      await reviewShot(page, `settings-updates-${width}`, "#settings-updates");
      await reviewShot(page, `settings-${width}`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const width of REVIEW_WIDTHS) {
    assert.equal(seen[width].tappable, true, `${width}px: Check for updates is covered`);
    assert.equal(seen[width].visible, true, `${width}px`);
    assert.match(seen[width].checked, /^Last attempt .+ failed$/, `${width}px`);
    assert.equal(seen[width].available, "Unknown");
    assert.equal(seen[width].saveText, "Save settings");
    assert.equal(seen[width].saveIcon, true);
  }
});

// Security › Access status: a regular user's account card carries no system
// health; an administrator gets it as a "System notice" link to the Audit log.
test("Security: the account card shows system health only to administrators, as a notice", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const seen = {};
  for (const role of ["user", "admin"]) {
    const page = await webuiLows(binary, "en-GB", {handle: reviewSession(role)});
    try {
      await page.open("account", "document.getElementById('reference-access-status-value')");
      await sleep(800);
      for (const width of REVIEW_WIDTHS) {
        await reviewWidth(page, width);
        seen[`${role}-${width}`] = await page.evaluate(`(() => {
          const badge = document.getElementById("reference-system-status");
          return {
            shown: Boolean(badge && badge.getClientRects().length),
            href: badge?.getAttribute("href") || "",
            caption: badge?.querySelector(".reference-system-status-caption")?.textContent.trim() || "",
            status: document.querySelector(".reference-access-status-copy p")?.textContent.trim(),
          };
        })()`);
        await reviewShot(page, `security-${role}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  for (const width of REVIEW_WIDTHS) {
    assert.equal(seen[`user-${width}`].shown, false, `${width}px: a user sees no system health on the account card`);
    assert.equal(seen[`user-${width}`].status, "Your account is in good standing.");
    assert.equal(seen[`admin-${width}`].shown, true, `${width}px`);
    assert.equal(seen[`admin-${width}`].href, "#audit");
    assert.equal(seen[`admin-${width}`].caption, "System notice");
  }
});

// Event API tokens: the help and the dialog say HTTP webhooks and Redfish
// need a token; deleting a token names it.
test("Security: the token help says webhooks and Redfish need a token, and Delete names the token", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const token = {id: "a1b2c3d4e5f60718293a4b5c6d7e8f90", name: "Grafana alerts", source_scopes: ["grafana"], rate_limit_per_minute: 60, enabled: true, created_at: 1795851400, last_used_at: null, version: 1, owner_user_id: "fac6a8c8b707507a724c136584acb7ee"};
  const handle = (request, url, response) => {
    if (request.method !== "GET" || url.pathname !== "/api/v2/tokens") return false;
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify({tokens: [token]}));
    return true;
  };
  const page = await webuiLows(binary, "en-GB", {handle});
  const seen = {};
  try {
    await page.open("account", "document.querySelector('[data-action=\"delete-token\"]')");
    seen.help = await page.evaluate(`[...document.querySelectorAll("#view-account p")].map((node) => node.textContent.replace(/\\s+/g, " ").trim()).find((text) => text.startsWith("Allow external applications")) || ""`);
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      await reviewShot(page, `security-tokens-${width}`, "#account-api-tokens");
      await page.evaluate(`document.querySelector('[data-action="new-token"]').click()`);
      await sleep(500);
      seen.dialog = await page.evaluate(`document.querySelector("#token-dialog .field-help").textContent.replace(/\\s+/g, " ").trim()`);
      await reviewShot(page, `security-token-dialog-${width}`, "#token-dialog");
      await page.evaluate(`document.getElementById("token-dialog").close()`);
      await page.evaluate(`document.querySelector('[data-action="delete-token"]').click()`);
      await sleep(500);
      seen.confirm = await page.evaluate(`({title: document.getElementById("confirm-title").textContent, message: document.getElementById("confirm-message").textContent})`);
      await reviewShot(page, `security-token-delete-${width}`, "#confirm-dialog");
      await page.evaluate(`resolveConfirm(false)`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.match(seen.help, /HTTP integration webhooks and Redfish subscriptions need a token too/);
  assert.doesNotMatch(seen.help, /do not require/);
  assert.match(seen.dialog, /HTTP integration webhook or Redfish subscription/);
  assert.equal(seen.confirm.title, "Delete Event API token “Grafana alerts”?");
  assert.equal(seen.confirm.message, "The token “Grafana alerts” stops working immediately and cannot be recovered.");
});

// Backups with every destination disabled: the header and the summary say
// no destination is enabled (never "All systems healthy" or "Ready"), Create
// remote says why it is off, a disabled destination is marked in the
// schedule, NAS paths read as entered, and Delete names the snapshot.
function noDestinationBackups(pathname, body) {
  if (pathname === "/api/v2/backups" && Array.isArray(body.backups)) body.backups[0] = {...body.backups[0], backup_type: "safety"};
  if (pathname === "/api/v2/backup-targets" && Array.isArray(body.targets)) {
    for (const item of body.targets) item.enabled = false;
    const nfs = body.targets.find((item) => item.type === "nfs");
    if (nfs) Object.assign(nfs, {remote_path: "/volume1/nowlert-backups", local_path: "/nowlert/state/mounts/3f0c2b8e9a41d7c65e2b0f1a9d8c7b6a5e4f3d21"});
    const smb = body.targets.find((item) => item.type === "smb");
    if (smb) Object.assign(smb, {share_name: "backups", remote_path: "nowlert/2026", local_path: "/nowlert/state/mounts/9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a02"});
  }
  return body;
}
test("Backups: no destination enabled reads as such, paths read as entered, and Delete names the snapshot", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB", {transform: noDestinationBackups});
  const seen = {};
  try {
    await page.open("backups", "document.querySelector('#backup-recovery-table [data-action=\"delete-backup\"]') && document.querySelector('#backup-target-table code')");
    seen.state = await page.evaluate(`(() => {
      const remote = document.getElementById("backup-create-remote");
      return {
        header: document.getElementById("backup-system-status").textContent.trim(),
        tile: document.getElementById("backup-summary-health").textContent.trim(),
        remoteDisabled: remote.disabled,
        remoteTitle: remote.title,
        paths: [...document.querySelectorAll("#backup-target-table code")].map((node) => node.textContent.trim()),
        schedule: [...document.querySelectorAll("#backup-target option")].map((node) => node.textContent.trim()),
        exportLabel: document.querySelector(".data-tools-reference-download").textContent.trim(),
      };
    })()`);
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      seen[width] = await page.evaluate(`(() => {
        const badge = document.querySelector("#backup-recovery-table .backup-safety-badge");
        const lines = new Set([...(() => { const range = document.createRange(); range.selectNodeContents(badge); return range.getClientRects(); })()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size;
        const paths = [...document.querySelectorAll("#backup-target-table code")];
        const button = document.querySelector(".data-tools-reference-download");
        const card = button.closest(".data-tools-reference-card");
        const text = card.querySelector(":scope > p");
        return {
          badgeLines: lines,
          pathsOneLine: paths.every((node) => node.getBoundingClientRect().height < parseFloat(getComputedStyle(node).fontSize) * 2),
          exportGap: Math.round(button.getBoundingClientRect().top - text.getBoundingClientRect().bottom),
        };
      })()`);
      await reviewShot(page, `backups-${width}`);
      await page.evaluate(`document.querySelector('#backup-recovery-table [data-action="delete-backup"]').click()`);
      await sleep(400);
      seen.confirm = await page.evaluate(`document.getElementById("confirm-message").textContent`);
      await reviewShot(page, `backups-delete-${width}`, "#confirm-dialog");
      await page.evaluate(`resolveConfirm(false)`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  assert.equal(seen.state.header, "● No backup destination enabled");
  assert.equal(seen.state.tile, "Local only");
  assert.equal(seen.state.remoteDisabled, true);
  assert.equal(seen.state.remoteTitle, "Enable a backup destination first.");
  assert.ok(seen.state.paths.includes("/volume1/nowlert-backups") && seen.state.paths.includes("/backups/nowlert/2026"), JSON.stringify(seen.state.paths));
  assert.ok(seen.state.schedule.filter((text) => text.endsWith("· Disabled")).length >= 2, JSON.stringify(seen.state.schedule));
  assert.equal(seen.state.exportLabel, "Download JSON");
  assert.match(seen.confirm, /^This permanently deletes the local recovery snapshot of .+ \([0-9a-f]+\)\. It cannot be restored after deletion\.$/);
  for (const width of REVIEW_WIDTHS) {
    assert.ok(seen[width].pathsOneLine, `${width}px: a backup path wraps`);
    assert.ok(seen[width].exportGap < 40, `${width}px: ${seen[width].exportGap}px gap above the export button`);
  }
  assert.equal(seen[390].badgeLines, 1, "the safety badge is one line at 390px");
});

// Audit log: one Run checks, Jump to bottom and Back to top, a two-row pager
// on phones, account names on one line, no "Platform-level action" as an ID,
// and health details as sentences.
test("Audit log: one Run checks, a compact pager and one-line account names at every width", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const longName = "operations-administrator-north-wing";
  const transform = (pathname, body) => {
    if (pathname.startsWith("/api/v2/audit-events/page/") && Array.isArray(body.audit_events)) {
      for (const item of body.audit_events) if (item.actor_username) item.actor_username = longName;
    }
    if (pathname === "/api/v2/health-checks") {
      body.checks.push({key: "email_mailboxes", name: "Email mailboxes", status: "warning", detail: "2 of 3 mailboxes cannot synchronize; reconnect them under Email Alerts",
        detail_parts: [{message: "{1} of {0} mailbox cannot synchronize|{1} of {0} mailboxes cannot synchronize", values: ["3", "2"]}, {message: "reconnect them under Email Alerts", values: []}]});
    }
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {transform});
  const seen = {};
  try {
    await page.open("audit", "document.querySelector('#view-audit .audit-log-row') && document.querySelector('.audit-health-card.is-warning')");
    await page.evaluate(`document.querySelector("#view-audit .audit-log-row").click()`);
    await sleep(600);
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      seen[width] = await page.evaluate(`(() => {
        const visible = (node) => Boolean(node && node.getClientRects().length && getComputedStyle(node).display !== "none");
        const runs = [...document.querySelectorAll('[data-action="run-health-checks"], [data-audit-health-run]')].filter(visible);
        const pager = document.querySelector('#view-audit .qa-pagination-row[data-qa-pager="audit-pagination"]');
        const controls = [...pager.querySelectorAll("button, select, input")].filter(visible);
        // Rows: controls whose vertical centres are within 20px share one.
        const centres = controls.map((node) => { const box = node.getBoundingClientRect(); return box.top + box.height / 2; }).sort((a, b) => a - b);
        const rows = centres.filter((centre, index) => index === 0 || centre - centres[index - 1] > 20).length;
        const inside = controls.every((node) => { const box = node.getBoundingClientRect(), outer = pager.getBoundingClientRect(); return box.left >= outer.left - 1 && box.right <= outer.right + 1; });
        const names = [...document.querySelectorAll("#view-audit .audit-log-user-cell strong")].filter(visible);
        const detail = [...document.querySelectorAll("#view-audit .audit-health-card.is-warning .ui-detail-part")];
        return {
          runs: runs.map((node) => node.textContent.trim()),
          bottom: [...document.querySelectorAll("[data-qa-bottom]")].filter(visible).map((node) => node.textContent.trim()),
          top: pager.querySelector(".qa-top-shortcut")?.textContent.trim(),
          pagerRows: rows,
          pagerInside: inside,
          namesOneLine: names.every((node) => node.getBoundingClientRect().height < parseFloat(getComputedStyle(node).fontSize) * 1.9 && node.title === node.textContent.trim()),
          resourceId: [...document.querySelectorAll(".audit-refine-row")].find((row) => row.querySelector(".audit-refine-label")?.textContent === "Resource ID")?.querySelector("strong")?.textContent,
          sentences: detail.map((part) => getComputedStyle(part, "::after").content),
        };
      })()`);
      await reviewShot(page, `audit-${width}`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const width of REVIEW_WIDTHS) {
    assert.deepEqual(seen[width].runs, ["Run checks"], `${width}px: one Run checks`);
    assert.deepEqual(seen[width].bottom, ["Jump to bottom"], `${width}px`);
    assert.equal(seen[width].top, "Back to top");
    assert.ok(seen[width].pagerRows <= (width < 560 ? 3 : 2), `${width}px: the pager takes ${seen[width].pagerRows} rows`);
    assert.equal(seen[width].pagerInside, true, `${width}px: a pager control runs out of the pager`);
    assert.equal(seen[width].namesOneLine, true, `${width}px: an account name wraps or has no tooltip`);
    assert.notEqual(seen[width].resourceId, "Platform-level action");
    assert.deepEqual(seen[width].sentences, ['"."', '"."'], `${width}px`);
  }
});

// Delivery history and Dashboard Recent Activity: a title names the device
// once, each row says which destination it went to, and Recent Activity
// dates each event. The sidebar's selected Delivery history is one line.
test("Delivery history and Recent Activity name the destination and date each event", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const transform = (pathname, body) => {
    if ((pathname === "/api/v2/deliveries" || pathname.startsWith("/api/v2/deliveries/page/")) && Array.isArray(body.deliveries) && body.deliveries[0]) {
      Object.assign(body.deliveries[0], {device_name: "platform/api", event_name: "platform/api | Deploy to production passed"});
    }
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {transform});
  const seen = {};
  try {
    await page.open("deliveries", "document.querySelector('#view-deliveries .delivery-history-row')");
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      seen[`deliveries-${width}`] = await page.evaluate(`(() => {
        const row = document.querySelector("#view-deliveries .delivery-history-row");
        const nav = document.querySelector('#primary-nav .nav-item[data-view="deliveries"] .nav-label');
        return {
          title: row.querySelector(".delivery-history-title-cell strong").textContent,
          destination: row.querySelector(".delivery-history-destination")?.textContent || "",
          navLines: nav && nav.getClientRects().length ? pageLinesOf(nav) : 0,
        };
        function pageLinesOf(node) { const range = document.createRange(); range.selectNodeContents(node); return new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size; }
      })()`);
      await reviewShot(page, `deliveries-${width}`);
    }
    await page.open("dashboard", "document.querySelector('#dashboard-deliveries .ops-activity-row')");
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      seen[`dashboard-${width}`] = await page.evaluate(`(() => {
        const row = document.querySelector("#dashboard-deliveries .ops-activity-row");
        const meta = row.querySelector(".ops-activity-meta");
        return {title: row.querySelector("strong").textContent, meta: meta?.textContent || "", metaShown: Boolean(meta && meta.getClientRects().length)};
      })()`);
      await reviewShot(page, `dashboard-${width}`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const width of REVIEW_WIDTHS) {
    assert.equal(seen[`deliveries-${width}`].title, "platform/api | Deploy to production passed");
    assert.match(seen[`deliveries-${width}`].destination, /^→ \S/);
    assert.equal(seen[`dashboard-${width}`].title, "platform/api · Deploy to production passed");
    assert.equal(seen[`dashboard-${width}`].metaShown, true, `${width}px`);
    assert.match(seen[`dashboard-${width}`].meta, / → .+ · \d{2} \w{3} \d{4}, \d{2}:\d{2}$/, `${width}px: ${seen[`dashboard-${width}`].meta}`);
  }
  assert.equal(seen["deliveries-1440"].navLines, 1, "the selected Delivery history is one line in the sidebar");
});

// Filtering with destination filtering on and no integration filter on: the
// chip is amber like its note, and the Filters column shows no green tick.
// The normalization heading keeps its width on phones.
test("Filtering: an active filter with no integration filter on gives one amber signal", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/filters" && body.filters?.[0]) {
      const policy = body.filters[0];
      const integration = {...policy.integrations[0], configured: true, filter_enabled: false};
      body.filters[0] = {...policy, filtering_enabled: true, can_manage_filters: true, owned: true, configured_count: 1, active_count: 0, integrations: [integration]};
    }
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {transform});
  const seen = {};
  try {
    await page.open("filtering", "document.querySelector('#view-filtering .filtering-status-note')");
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      seen[width] = await page.evaluate(`(() => {
        const note = document.querySelector("#view-filtering .filtering-status-note");
        const row = note.closest("tr");
        const chip = row.querySelector(".filtering-status-control");
        const check = row.querySelector(".filtering-overview-header-check");
        const title = [...document.querySelectorAll("#view-filtering h3")].find((node) => node.textContent.includes("Normalization"));
        return {
          chipWarning: chip.classList.contains("warning") && !chip.classList.contains("success"),
          check: check?.textContent,
          titleWidth: Math.round(title.getBoundingClientRect().width),
          headingWidth: Math.round(title.closest(".panel-heading").getBoundingClientRect().width),
        };
      })()`);
      await reviewShot(page, `filtering-${width}`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const width of REVIEW_WIDTHS) {
    assert.equal(seen[width].chipWarning, true, `${width}px`);
    assert.equal(seen[width].check, "○");
  }
  assert.ok(seen[390].titleWidth > seen[390].headingWidth * 0.6, `the heading is squeezed: ${seen[390].titleWidth}px of ${seen[390].headingWidth}px`);
});

// Routing Flow with no filter node: the Filters column says why it is empty.
test("Routing Flow explains an empty Filters column", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  const seen = {};
  try {
    await page.open("routing-flow", "document.querySelector('.rf-node.rf-destination')");
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      seen[width] = await page.evaluate(`(() => {
        const note = document.querySelector(".rf-filter-empty");
        const heading = document.querySelector('.rf-column-heading[data-kind="filter"]');
        const filters = document.querySelectorAll(".rf-node.rf-filter").length;
        const box = note?.getBoundingClientRect();
        const column = heading?.getBoundingClientRect();
        return {
          filters,
          text: note?.textContent || "",
          shown: Boolean(note && note.getClientRects().length && getComputedStyle(note).display !== "none"),
          inColumn: Boolean(box && column && box.left >= column.left - 1 && box.right <= column.right + 1),
          routeCount: document.querySelector(".rf-node.rf-destination .rf-last")?.textContent || "",
        };
      })()`);
      await reviewShot(page, `routing-flow-${width}`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const width of [1440, 768]) {
    assert.equal(seen[width].filters, 0);
    assert.equal(seen[width].shown, true, `${width}px`);
    assert.equal(seen[width].inColumn, true, `${width}px`);
    assert.equal(seen[width].text, "No integration filter is on, so events go straight to their destinations.");
    assert.match(seen[width].routeCount, /^Enabled · \d+ routes? assigned$/);
  }
  assert.equal(seen[390].shown, false, "stacked on a phone, an empty Filters column is not shown");
});

// Destinations: a viewer's status and sharing chips keep their colours
// (not dimmed like a disabled button), and the integration logos are 24px.
test("Destinations: read-only chips keep their colours and logos are readable", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const seen = {};
  for (const role of ["admin", "user"]) {
    const page = await webuiLows(binary, "en-GB", {handle: reviewSession(role)});
    try {
      await page.open("destinations", "document.querySelector('#destination-list .destination-status-control')");
      for (const width of REVIEW_WIDTHS) {
        await reviewWidth(page, width);
        seen[`${role}-${width}`] = await page.evaluate(`(() => {
          const chips = [...document.querySelectorAll("#destination-list :is(.destination-status-control, .destination-sharing-control)")];
          const icons = [...document.querySelectorAll("#destination-list .destination-assigned-route-icons .source-product-icon")];
          return {
            dimmed: chips.filter((chip) => Number(getComputedStyle(chip).opacity) < 1).length,
            smallIcons: icons.filter((icon) => icon.getBoundingClientRect().height < 24).length,
            icons: icons.length,
          };
        })()`);
        await reviewShot(page, `destinations-${role}-${width}`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  for (const key of Object.keys(seen)) {
    assert.equal(seen[key].dimmed, 0, `${key}: dimmed chips`);
    assert.ok(seen[key].icons > 0, key);
    assert.equal(seen[key].smallIcons, 0, `${key}: logos under 24px`);
  }
});

// Manage routes with the server's display_name and owned fields: a regular
// user sees "Grafana HTTP" (not "Grafana HTTP (6)"), "Owner: you" on their
// own route and "Another account" on another account's route; an
// administrator still sees the owner's username. Without the fields the
// stored name and owner ID decide, as before.
function displayNameRoutes(role) {
  return (pathname, body) => {
    if (pathname !== "/api/v2/routes") return body;
    for (const list of [body.routes, body.actual_routes]) {
      if (!Array.isArray(list) || list.length < 2) continue;
      Object.assign(list[0], {name: "Grafana HTTP (6)", display_name: "Grafana HTTP", owned: true, owner_username: role === "admin" ? "jordan.lee" : ""});
      Object.assign(list[1], {name: "Checkmk HTTP", display_name: "Checkmk HTTP", owned: false, owner_username: role === "admin" ? "operations" : ""});
    }
    return body;
  };
}
test("Manage routes shows display names and owners from the server, for a user and an administrator", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const seen = {};
  for (const role of ["user", "admin"]) {
    const page = await webuiLows(binary, "en-GB", {handle: reviewSession(role), transform: displayNameRoutes(role)});
    try {
      await page.open("destinations", "state.destinations && state.destinations.length && (state.actualRoutes || state.routes || []).length");
      for (const width of REVIEW_WIDTHS) {
        await reviewWidth(page, width);
        seen[`${role}-${width}`] = await page.evaluate(`(async () => {
          const own = state.destinations.find((item) => ownResource(item)) || state.destinations[0];
          if (!document.getElementById("destination-dialog").open) { openDestination(own.id); await new Promise((r) => setTimeout(r, 800)); }
          document.getElementById("destination-routes-toggle").click();
          await new Promise((r) => setTimeout(r, 500));
          const options = [...document.querySelectorAll("#destination-route-options .route-assignment-option")];
          const find = (name) => options.find((option) => option.querySelector("strong")?.textContent === name);
          const grafana = find("Grafana HTTP");
          const checkmk = find("Checkmk HTTP");
          return {
            numbered: options.some((option) => option.querySelector("strong")?.textContent === "Grafana HTTP (6)"),
            grafanaOwner: grafana?.querySelector(".route-assignment-option-owner")?.textContent || "",
            grafanaLabel: grafana?.querySelector("input")?.getAttribute("aria-label") || "",
            checkmkOwner: checkmk?.querySelector(".route-assignment-option-owner")?.textContent || "",
            overflow: options.filter((option) => [...option.querySelectorAll("small")].some((small) => small.getBoundingClientRect().bottom > option.getBoundingClientRect().bottom + 1)).length,
          };
        })()`);
        await reviewShot(page, `manage-routes-${role}-${width}`, "#destination-routes-fieldset");
        await page.evaluate(`document.getElementById("destination-routes-done").click()`);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  for (const width of REVIEW_WIDTHS) {
    for (const role of ["user", "admin"]) {
      const item = seen[`${role}-${width}`];
      assert.equal(item.numbered, false, `${role} ${width}px`);
      assert.equal(item.grafanaOwner, "Owner: you", `${role} ${width}px`);
      assert.equal(item.grafanaLabel, "Assign Grafana HTTP");
      assert.equal(item.overflow, 0, `${role} ${width}px: a route's lines run over its row`);
    }
    assert.equal(seen[`user-${width}`].checkmkOwner, "Another account");
    assert.equal(seen[`admin-${width}`].checkmkOwner, "Owner: operations");
  }
});

// Email Alerts for a user without a group: Add rule is off, and the empty
// list says why and offers + Add group.
test("Email Alerts: without a group the empty rule list says why Add rule is off", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/email-rules") body.rules = [];
    if (pathname === "/api/v2/email-groups") body.groups = [];
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {handle: reviewSession("user"), transform});
  const seen = {};
  try {
    await page.open("email-alerts", "document.querySelector('.email-rules-panel .empty-state')");
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      seen[width] = await page.evaluate(`(() => ({
        disabled: document.getElementById("email-primary-action").disabled,
        reason: document.querySelector(".email-rules-panel .empty-state span")?.textContent || "",
        group: document.querySelector(".email-rules-panel .email-empty-add-group")?.textContent || "",
      }))()`);
      await reviewShot(page, `email-alerts-user-${width}`);
    }
    await page.evaluate(`document.querySelector(".email-rules-panel .email-empty-add-group").click()`);
    await sleep(500);
    seen.dialog = await page.evaluate(`Boolean(document.querySelector("dialog[open]"))`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const width of REVIEW_WIDTHS) {
    assert.equal(seen[width].disabled, true);
    assert.equal(seen[width].reason, "Every rule belongs to a group. Add a group first, then add rules to it.");
    assert.equal(seen[width].group, "+ Add group");
  }
  assert.equal(seen.dialog, true, "+ Add group opens the group editor");
});

// Users › + New user: an "Initial password" with help on who changes it.
test("Users: the new user dialog explains the initial password", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const page = await webuiLows(binary, "en-GB");
  const seen = {};
  try {
    await page.open("users", "document.querySelector('[data-action=\"new-user\"]')");
    for (const width of REVIEW_WIDTHS) {
      await reviewWidth(page, width);
      await page.evaluate(`openUser()`);
      await sleep(400);
      seen[width] = await page.evaluate(`(() => {
        const input = document.getElementById("user-password");
        const help = document.getElementById(input.getAttribute("aria-describedby"));
        return {label: document.getElementById("user-password-label").textContent, help: help?.textContent || "", helpShown: Boolean(help && help.getClientRects().length)};
      })()`);
      await reviewShot(page, `users-new-user-${width}`, "#user-dialog");
      await page.evaluate(`document.getElementById("user-dialog").close()`);
    }
    await page.evaluate(`openUser(state.users.find((item) => item.id !== state.user.id).id)`);
    seen.reset = await page.evaluate(`document.getElementById("user-password-label").textContent`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
  for (const width of REVIEW_WIDTHS) {
    assert.equal(seen[width].label, "Initial password");
    assert.equal(seen[width].helpShown, true, `${width}px`);
    assert.match(seen[width].help, /Nowlert does not ask them to change it/);
  }
  assert.equal(seen.reset, "New password");
});

// The first sign-in of an account (its first and last sign-in are the same
// moment) reminds the user to change a password an administrator chose; a
// later sign-in does not.
test("the first sign-in reminds the user to change a password an administrator chose", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const seen = {};
  for (const first of [true, false]) {
    let signedIn = false;
    const handle = (request, url, response) => {
      if (url.pathname !== "/api/v2/session") return false;
      if (request.method === "GET" && !signedIn) {
        response.writeHead(401, {"Content-Type": "application/json"});
        response.end(JSON.stringify({error: "authentication required"}));
        return true;
      }
      const body = structuredClone(STUB["/api/v2/session"].body);
      const now = Math.floor(Date.now() / 1000);
      Object.assign(body, {expires_at: now + 86400, idle_expires_at: now + 3600});
      Object.assign(body.user, {role: "user", username: "jordan.lee", id: "0d16bed75221c5fbe25c8b6ccec2f2b7", last_login_at: now, first_login_at: first ? now : now - 86400});
      if (request.method === "POST") signedIn = true;
      response.writeHead(200, {"Content-Type": "application/json"});
      response.end(JSON.stringify(body));
      return true;
    };
    const page = await webuiLows(binary, "en-GB", {handle});
    try {
      await reviewWidth(page, first ? 390 : 1440);
      await page.open("dashboard", "!document.getElementById('login-view').hidden");
      await page.evaluate(`(() => {
        document.getElementById("login-username").value = "jordan.lee";
        document.getElementById("login-password").value = "a-long-initial-password";
        document.getElementById("login-form").requestSubmit();
      })()`);
      for (let tries = 0; tries < 60; tries += 1) {
        await sleep(250);
        if (await page.evaluate(`Boolean(state.workspaceLoadedAt)`)) break;
      }
      await sleep(1500);
      seen[first] = await page.evaluate(`[...document.querySelectorAll("#toast-region .toast")].map((node) => node.textContent.trim())`);
      if (first) {
        for (const width of REVIEW_WIDTHS) {
          await reviewWidth(page, width);
          await reviewShot(page, `first-sign-in-${width}`);
        }
      }
    } finally {
      await page.close();
    }
  }
  const notice = "Welcome to Nowlert. If an administrator chose your password, change it now under Security → Password & sessions.";
  assert.ok(seen[true].includes(notice), JSON.stringify(seen[true]));
  assert.ok(!seen[false].includes(notice), JSON.stringify(seen[false]));
});

// The Audit log tiles and its "Last 7 days" list count the same window. With
// the server's window fields, the summary is asked for the list's until and
// the total tile shows the window's own event count; without them, nothing
// changes (no until is sent and the tile says "All pages").
test("the Audit summary follows the list's seven-day window when the server sends one", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const until = 1795900000;
  const seen = {};
  for (const withWindow of [true, false]) {
    const summaries = [];
    const handle = (request, url, response) => {
      if (request.method !== "GET") return false;
      if (url.pathname === "/api/v2/audit-events/summary") {
        summaries.push(url.searchParams.get("until"));
        const body = structuredClone(STUB["/api/v2/audit-events/summary"].body);
        if (withWindow) body.window = {range: "7d", since: until - 7 * 86400, until: Number(url.searchParams.get("until") || until + 30), events: 412};
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify(body));
        return true;
      }
      return false;
    };
    const transform = (pathname, body) => {
      if (withWindow && pathname.startsWith("/api/v2/audit-events/page/") && body.pagination) {
        body.window = {range: "7d", since: until - 7 * 86400, until};
      }
      return body;
    };
    const page = await webuiLows(binary, "en-GB", {handle, transform});
    try {
      await page.open("audit", "document.querySelector('#view-audit .audit-log-row') && document.getElementById('audit-log-total-count')");
      await sleep(1500);
      seen[withWindow] = await page.evaluate(`({
        note: document.getElementById("audit-log-total-count").closest(".audit-log-summary-card").querySelector(".audit-log-summary-copy small").textContent,
        total: document.getElementById("audit-log-total-count").textContent,
      })`);
      seen[withWindow].summaries = summaries;
      if (withWindow) {
        for (const width of REVIEW_WIDTHS) {
          await reviewWidth(page, width);
          await reviewShot(page, `audit-window-${width}`, ".audit-log-summary-card:has(#audit-log-total-count)");
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  assert.ok(seen[true].summaries.includes(String(until)), `the summary is asked for the list's until: ${JSON.stringify(seen[true].summaries)}`);
  assert.equal(seen[true].note, "All pages · 412 events in the last 7 days");
  assert.ok(seen[false].summaries.every((value) => value === null), JSON.stringify(seen[false].summaries));
  assert.equal(seen[false].note, "All pages");
  assert.equal(seen[false].total, "6,382");
});

// The Dashboard's Integrations, Destinations and Routes tiles use the
// server's counts of what the account can see (metrics.topology) when they
// come, and count the loaded routes and destinations otherwise.
test("the Dashboard totals use the server's visible topology when it is sent", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const seen = {};
  for (const withTopology of [true, false]) {
    const transform = (pathname, body) => {
      if (withTopology && pathname.startsWith("/api/v2/metrics/") && body.metrics) {
        body.metrics.topology = {scope: "visible", integrations: 4, destinations: 7, routes: 9};
      }
      return body;
    };
    const page = await webuiLows(binary, "en-GB", {handle: reviewSession("user"), transform});
    try {
      await page.open("dashboard", "document.getElementById('ops-kpi-routes') && document.getElementById('ops-kpi-routes').textContent !== '—'");
      await sleep(1200);
      seen[withTopology] = await page.evaluate(`["ops-kpi-integrations", "ops-kpi-destinations", "ops-kpi-routes"].map((id) => document.getElementById(id).textContent)`);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(seen[true], ["4", "7", "9"]);
  // Without the field the page counts what it loaded, as before.
  assert.notDeepEqual(seen[false], ["4", "7", "9"]);
  assert.ok(seen[false].every((value) => /^\d+$/.test(value)), JSON.stringify(seen[false]));
});

// A regular account's visible topology counts the shared destinations it can
// only view, while its routes and integrations are its own; the tiles say so
// ("Destinations you can see", "Your routes"). An administrator, and a server
// without the topology field, keep the usual labels. The labels fit their
// tiles at every review width, in English and in German.
test("the Dashboard tiles name a regular account's visible totals and keep the administrator's labels", {timeout: 480000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const read = `["integrations", "destinations", "routes"].map((key) => {
    const copy = document.querySelector('#view-dashboard .ops-kpi-card[data-kpi="' + key + '"] .ops-kpi-copy');
    return [copy.querySelector(":scope > span").textContent, copy.querySelector(":scope > small").textContent];
  })`;
  const fits = `(() => {
    const problems = [];
    const root = document.scrollingElement || document.documentElement;
    if (root.scrollWidth > root.clientWidth) problems.push("the page scrolls sideways (" + root.scrollWidth + " > " + root.clientWidth + ")");
    for (const key of ["integrations", "destinations", "routes"]) {
      const card = document.querySelector('#view-dashboard .ops-kpi-card[data-kpi="' + key + '"]');
      const box = card.getBoundingClientRect();
      for (const node of card.querySelectorAll(".ops-kpi-copy > span, .ops-kpi-copy > small")) {
        const rect = node.getBoundingClientRect();
        if (node.scrollWidth > node.clientWidth + 1) problems.push(key + ": '" + node.textContent + "' is cut off");
        if (rect.right > box.right + 1 || rect.left < box.left - 1) problems.push(key + ": '" + node.textContent + "' leaves its tile");
      }
    }
    return problems;
  })()`;
  const cases = [
    {name: "user-en", role: "user", language: "en-GB", topology: true},
    {name: "user-de", role: "user", language: "de-DE", topology: true},
    {name: "user-old-server", role: "user", language: "en-GB", topology: false},
    {name: "admin-en", role: "admin", language: "en-GB", topology: true},
  ];
  const seen = {};
  for (const item of cases) {
    const transform = (pathname, body) => {
      if (item.topology && pathname.startsWith("/api/v2/metrics/") && body.metrics) {
        body.metrics.topology = {scope: "visible", integrations: 2, destinations: 3, routes: 2};
      }
      return body;
    };
    const page = await webuiLows(binary, item.language, {handle: reviewSession(item.role), transform});
    try {
      await page.open("dashboard", "document.getElementById('ops-kpi-routes') && document.getElementById('ops-kpi-routes').textContent !== '—'");
      await sleep(1200);
      seen[item.name] = await page.evaluate(read);
      for (const width of REVIEW_WIDTHS) {
        await reviewWidth(page, width);
        assert.deepEqual(await page.evaluate(fits), [], `${item.name} at ${width}`);
        await reviewShot(page, `dashboard-kpi-${item.name}-${width}`, ".ops-kpi-grid");
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(seen["user-en"], [
    ["Your integrations", "Sources of your routes"],
    ["Destinations you can see", "Yours and shared with you"],
    ["Your routes", "Your enabled routes, each counted once"],
  ]);
  assert.deepEqual(seen["user-de"], [
    ["Ihre Integrationen", "Quellen Ihrer Routen"],
    ["Für Sie sichtbare Ziele", "Eigene und mit Ihnen geteilte"],
    ["Ihre Routen", "Ihre aktivierten Routen, jede einmal gezählt"],
  ]);
  const usual = [
    ["Integrations", "Used by active routes"],
    ["Destinations", "Enabled destinations"],
    ["Routes", "Enabled routes, each counted once"],
  ];
  assert.deepEqual(seen["admin-en"], usual);
  assert.deepEqual(seen["user-old-server"], usual);
});

// NCE-241: a stale assignment (a route_ids entry that resolves to no route the
// account can see) must not count anywhere, and the preview drawer shows the
// same display names and owner labels as the editor's Manage routes drawer.
test("the preview drawer counts resolved routes and shows display names and owners", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const staleId = "f1f2f3f4f5f6f7f8f9f0f1f2f3f4f5f6f7f8";
  const baseRoute = (id, name, displayName, owned, ownerUsername) => ({
    id, owner_user_id: "0d16bed75221c5fbe25c8b6ccec2f2b7", name, display_name: displayName, source: "checkmk",
    input_type: "http", filters: {}, priority: 50, priority_name: "normal", enabled: true,
    created_at: 1790000000, updated_at: 1790000000, destination_ids: ["e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3"],
    destination_count: 1, owner_username: ownerUsername, owned,
  });
  const transform = (pathname, body) => {
    if (pathname === "/api/v2/destinations") {
      body.destinations = [{
        id: "e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3", owner_user_id: "0d16bed75221c5fbe25c8b6ccec2f2b7",
        name: "Discord – On-call", output_type: "discord", settings: {channel_name: "#oncall", components_v2: true},
        shared: false, enabled: true, secret_configured: true, created_at: 1790000000, updated_at: 1790000000,
        last_test_at: 1790000000, last_test_outcome: "success", last_test_response_status: 200,
        last_test_error_code: "", last_test_safe_error: "", owner_username: "ana.ribeiro",
        route_ids: ["a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1", "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2", staleId],
      }];
      body.private_resources = [];
      body.errors = [];
      return body;
    }
    if (pathname === "/api/v2/routes") {
      body.routes = [
        baseRoute("a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1", "Checkmk HTTP (4)", "Checkmk HTTP", true, ""),
        baseRoute("b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2", "Zabbix HTTP (2)", "Zabbix HTTP", false, "operations"),
      ];
      if (Array.isArray(body.actual_routes)) body.actual_routes = structuredClone(body.routes);
      return body;
    }
    return body;
  };
  const page = await webuiLows(binary, "en-GB", {transform});
  let result;
  try {
    await page.open("destinations", "state.destinations && state.destinations.length && state.routes && state.routes.length");
    result = await page.evaluate(`(async () => {
      openPreview(state.destinations[0].id);
      await new Promise((resolve) => setTimeout(resolve, 900));
      const manage = [...document.querySelectorAll("#preview-dialog button")].find((button) => button.textContent.trim() === "Manage routes");
      if (manage) { manage.click(); await new Promise((resolve) => setTimeout(resolve, 700)); }
      const options = [...document.querySelectorAll("#reference-preview-route-options .route-assignment-option")];
      return {
        summary: document.getElementById("reference-preview-route-summary").textContent.trim(),
        counter: document.getElementById("reference-preview-routes-count").textContent.trim(),
        rows: options.map((row) => ({
          label: row.querySelector("strong")?.textContent || "",
          owner: row.querySelector(".route-assignment-option-owner")?.textContent || "",
        })),
        checkboxes: options.length,
      };
    })()`);
  } finally {
    await page.close();
  }
  assert.equal(result.summary, "2 of 2 routes selected", "the summary counts the resolved routes only");
  assert.equal(result.counter, "2 of 2 selected", "the drawer counter agrees with the summary");
  assert.equal(result.checkboxes, 2, "the stale assignment adds no row");
  assert.deepEqual(result.rows.map((row) => row.label), ["Checkmk HTTP", "Zabbix HTTP"], "the rows show the display name without the own-copy number");
  assert.match(result.rows[0].owner, /Owner: you/, "an own route is labelled Owner: you");
  assert.match(result.rows[1].owner, /operations/, "another account's route is labelled with its owner");
  assert.deepEqual(page.errors, []);
});

// Routing Flow route nodes of one integration on two inputs ("Zabbix" on
// HTTP and on SMTP, likewise Semaphore and Synology) name their input in
// the title shown on the node, so no two nodes read the same. The title is
// visible without hovering or clicking, shown in full and inside its node,
// at 1440, 768 and 390px, in all 20 interface languages.
const DUPLICATE_ROUTE_SOURCES = [["zabbix", "http"], ["zabbix", "smtp"], ["semaphore", "http"], ["semaphore", "smtp"], ["synology", "http"], ["synology", "smtp"]];
function duplicateRouteData(pathname, body) {
  if (!pathname.startsWith("/api/v2/routing-flow/")) return body;
  const template = body.routes.find((route) => body.links.some((link) => link.route_id === route.id && link.enabled));
  const linkTemplate = body.links.find((link) => link.route_id === template.id);
  DUPLICATE_ROUTE_SOURCES.forEach(([source, input], index) => {
    const id = `d${String(index).padStart(31, "0")}`;
    body.routes.push({...template, id, source, input_type: input, name: `${source} ${input}`, enabled: true});
    body.links.push({...linkTemplate, route_id: id, filter_ids: [], policies: [], direct: true});
  });
  return body;
}
function routeTitleLayout() {
  const nodes = [...document.querySelectorAll(".rf-node.rf-route")].filter((node) => node.getClientRects().length);
  const titles = nodes.map((node) => node.querySelector(".rf-node-copy strong"));
  const problems = [];
  for (const title of titles) {
    if (!title || !title.getClientRects().length || getComputedStyle(title).visibility === "hidden") { problems.push("a route title is not shown"); continue; }
    const box = title.getBoundingClientRect();
    const node = title.closest(".rf-node").getBoundingClientRect();
    if (title.scrollWidth > title.clientWidth + 1) problems.push(`"${title.textContent}" is cut off`);
    if (box.right > node.right + 1 || box.left < node.left - 1) problems.push(`"${title.textContent}" runs outside its node`);
  }
  return {titles: titles.map((title) => title?.textContent.trim() || ""), problems};
}
test("Routing Flow route nodes of one integration on two inputs name the input, in all 20 languages at 1440, 768 and 390px", {timeout: 900000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const problems = [];
  for (const language of ALL_LANGUAGES) {
    const catalogue = PAGE_CATALOGUE(language);
    const page = await webuiLows(binary, language, {transform: duplicateRouteData});
    try {
      await page.open("routing-flow", "document.querySelectorAll('.rf-node.rf-route').length >= 6");
      for (const width of [1440, 768, 390]) {
        await pageWidth(page, width, width < 500 ? 844 : 900);
        const layout = await page.evaluate(`(${routeTitleLayout})()`);
        for (const [source, input] of DUPLICATE_ROUTE_SOURCES) {
          // The integration's name as the page shows it, then its input in the installation language.
          const name = await page.evaluate(`sourceName(${JSON.stringify(source)})`);
          const expected = `${name} (${catalogue[input.toUpperCase()]})`;
          if (!layout.titles.includes(expected)) problems.push(`${language} ${width}px: no node titled "${expected}" in ${JSON.stringify(layout.titles)}`);
        }
        const seen = new Set();
        for (const title of layout.titles) {
          if (seen.has(title)) problems.push(`${language} ${width}px: two nodes read "${title}"`);
          seen.add(title);
        }
        problems.push(...layout.problems.map((problem) => `${language} ${width}px: ${problem}`));
        if (language === "en-GB" || language === "de-DE") await pageShot(page, `routing-flow-route-titles-${language}-${width}`);
      }
      problems.push(...page.errors.map((error) => `${language}: script error ${error}`));
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(problems, []);
});


// Text that runs out of its own box: past a button or badge, or cut by a
// box that hides its overflow. Screen-reader-only text is cut on purpose.
const OVERFLOW_SCAN = `(roots) => {
  const found = [];
  for (const root of roots) {
    if (!root || !root.getClientRects().length) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = node.textContent.trim();
      const parent = node.parentElement;
      if (!text || !parent || parent.closest(".sr-only, svg") || !parent.getClientRects().length || getComputedStyle(parent).visibility === "hidden") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (!r.width) continue;
      for (let box = parent; box && box !== root.parentElement; box = box.parentElement) {
        const style = getComputedStyle(box);
        if (["auto", "scroll"].includes(style.overflowX) || ["auto", "scroll"].includes(style.overflowY)) break;
        const clip = style.overflowX !== "visible" || style.overflowY !== "visible";
        if (!clip && !box.matches("button, .button, .badge, [class*='pill'], [class*='badge']")) continue;
        const b = box.getBoundingClientRect();
        if (r.left < b.left - 1 || r.right > b.right + 1 || r.top < b.top - 1 || r.bottom > b.bottom + 1) found.push(text.slice(0, 60) + " @" + box.tagName.toLowerCase() + "." + [...box.classList].join("."));
        break;
      }
    }
    for (const svg of root.querySelectorAll("svg")) {
      const b = svg.getBoundingClientRect();
      for (const item of svg.querySelectorAll("text")) {
        const r = item.getBoundingClientRect();
        if (r.width && (r.left < b.left - 1 || r.right > b.right + 1)) found.push("svg " + item.textContent.trim().slice(0, 60));
      }
    }
  }
  return found;
}`;

// The Development audit after the Gate 3 reject, in every language at
// 1440, 768 and 390: the mailbox health detail (three sentences) is shown
// whole on its Audit card; the delivery chart legend and its empty note,
// the Email Alerts rule actions, the Audit pager and the Security posture
// stay inside their boxes; the backup destination dialog never scrolls
// sideways; the destination Preview fits a 390px screen; and the built-in
// Email Alerts route is named in the interface language in Manage routes.
const GATE3_LANGUAGES = (process.env.I18N_GATE3_LANGUAGES || [...ALL_LANGUAGES, "en-US", "pt-BR"].join(",")).split(",").filter(Boolean);
test("labels fit their boxes and the Email Alerts route is translated in every language at 1440, 768 and 390", {timeout: 3600000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const mailbox = {key: "mailbox_sync", name: "Mailbox synchronization", status: "warning", detail: "1 of 2 mailboxes cannot synchronize; reconnect them under Email Alerts; 2 failed synchronizations in the last 24 hours",
    detail_parts: [
      {message: "{1} of {0} mailbox cannot synchronize|{1} of {0} mailboxes cannot synchronize", values: ["2", "1"]},
      {message: "reconnect them under Email Alerts", values: []},
      {message: "{0} failed synchronization in the last 24 hours|{0} failed synchronizations in the last 24 hours", values: ["2"]},
    ]};
  const handle = (request, url, response) => {
    if (request.method !== "GET" || url.pathname !== "/api/v2/health-checks") return false;
    const body = structuredClone(STUB["/api/v2/health-checks"].body);
    body.checks.push(structuredClone(mailbox));
    response.writeHead(200, {"Content-Type": "application/json"});
    response.end(JSON.stringify(body));
    return true;
  };
  // Route 72 is the account's built-in Email Alerts route.
  const transform = (pathname, body) => {
    if (pathname !== "/api/v2/routes") return body;
    for (const list of [body.routes, body.actual_routes]) {
      const route = (list || []).find((item) => item.source === "email" && item.input_type === "email");
      if (route) Object.assign(route, {name: "Email Alerts", display_name: "Email Alerts", owned: true, filters: {}});
    }
    return body;
  };
  const problems = [];
  const drawerNames = {};
  for (const language of GATE3_LANGUAGES) {
    const page = await webuiLows(binary, language, {handle, transform});
    const atWidths = async (view, check) => {
      for (const width of [1440, 768, 390]) {
        await page.browser.send("Emulation.setDeviceMetricsOverride", {width, height: 1000, deviceScaleFactor: 1, mobile: width < 500}, page.sessionId);
        await sleep(600);
        for (const item of await page.evaluate(`(() => { const scan = ${OVERFLOW_SCAN}; ${check} })()`) || []) problems.push(`${language} ${width} ${view}: ${item}`);
      }
    };
    try {
      await page.open("dashboard", "document.querySelector('.ops-chart-summary .ops-summary-metric')");
      await atWidths("dashboard", `return scan([document.querySelector(".ops-chart-summary"), document.querySelector(".ops-delivery-chart")]);`);
      await page.open("email-alerts", "document.querySelector('.email-rule-action')");
      await atWidths("rules", `return scan([...document.querySelectorAll(".email-rule-action")]);`);
      await page.open("audit", "document.querySelector('.qa-pagination-row') && [...document.querySelectorAll('.audit-health-card-detail')].length > 6");
      await atWidths("audit", `
        const detail = [...document.querySelectorAll("#view-audit .audit-health-card-detail")].at(-1);
        const cut = detail.scrollHeight > detail.clientHeight + 1 || detail.getAttribute("role") === "button" ? ["mailbox detail cut: " + detail.textContent.trim().slice(0, 60)] : [];
        return [...cut, ...scan([...document.querySelectorAll("#view-audit .qa-pagination-row > .qa-pagination > button, #view-audit .audit-health-card")])];`);
      await page.open("account", "document.querySelector('.reference-password-card')");
      await atWidths("account", `return scan([document.querySelector(".reference-password-card")]);`);
      await page.open("backups", "document.querySelector('#backup-destinations-panel')");
      for (const type of ["local", "nfs", "smb"]) {
        await page.evaluate(`(() => { openBackupTarget(); const select = document.getElementById("backup-target-type"); select.value = "${type}"; select.dispatchEvent(new Event("change", {bubbles: true})); return true; })()`);
        await atWidths(`backup ${type}`, `
          const dialog = document.getElementById("backup-target-dialog");
          const wide = [dialog, ...dialog.querySelectorAll("form, .form-grid, .modal-heading")].filter((item) => item.scrollWidth > item.clientWidth + 1).map((item) => "scrolls sideways " + (item.id || item.className) + " " + item.scrollWidth + "/" + item.clientWidth);
          return [...wide, ...scan([dialog])];`);
        await page.evaluate(`document.getElementById("backup-target-dialog").close(); true`);
      }
      await page.open("destinations", "state.destinations && state.destinations.length && state.routes && state.routes.length");
      // Preview of every destination at 390: no sideways scroll, no label
      // outside its box.
      await page.browser.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 1000, deviceScaleFactor: 1, mobile: true}, page.sessionId);
      await sleep(600);
      for (const item of await page.evaluate(`(async () => {
        const scan = ${OVERFLOW_SCAN};
        const found = [];
        for (const destination of state.destinations) {
          openPreview(destination.id);
          await new Promise((resolve) => setTimeout(resolve, 900));
          const dialog = document.getElementById("preview-dialog");
          for (const box of [dialog, ...dialog.querySelectorAll("form, .preview-actions")]) {
            if (box.scrollWidth > box.clientWidth + 1) found.push(destination.output_type + " preview scrolls sideways " + (box.id || box.className) + " " + box.scrollWidth + "/" + box.clientWidth);
          }
          for (const text of scan([dialog])) found.push(destination.output_type + " preview " + text);
          dialog.close();
        }
        return found;
      })()`)) problems.push(`${language} 390 preview: ${item}`);
      drawerNames[language] = await page.evaluate(`(async () => {
        openDestination(state.destinations.find((item) => ownResource(item))?.id || state.destinations[0].id);
        await new Promise((resolve) => setTimeout(resolve, 500));
        const manage = [...document.querySelectorAll("#destination-dialog button")].find((button) => button.textContent.trim() === t("Manage routes"));
        manage?.click();
        await new Promise((resolve) => setTimeout(resolve, 500));
        const rows = [...document.querySelectorAll("#destination-route-options .route-assignment-option")].filter((row) => row.querySelector('input[type="checkbox"]'));
        const expected = t("Email Alerts");
        const email = rows.map((row) => row.querySelector("strong")?.textContent.trim() || "").filter((name) => name.startsWith("Email Alerts") || name.startsWith(expected));
        return {expected, email};
      })()`);
      if (page.errors.length) problems.push(`${language}: ${page.errors.join(" | ")}`);
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(problems, []);
  for (const [language, names] of Object.entries(drawerNames)) {
    assert.ok(names.email.length >= 1, `${language}: the Email Alerts route is listed ${JSON.stringify(names)}`);
    assert.ok(names.email.every((name) => name === names.expected), `${language}: ${JSON.stringify(names)}`);
    if (!language.startsWith("en-")) assert.notEqual(names.expected, "Email Alerts", language);
  }
});

// A regular user's "Shared with users" switch in the editor of their own
// destination was shown but never saved: the save sent it only for
// administrators. It is now sent like the card's Shared/Private toggle.
test("the destination editor saves its owner's Shared switch for a regular user and an administrator", {timeout: 240000}, async (t) => {
  const binary = needChrome(t);
  if (!binary) return;
  const seen = {};
  for (const role of ["user", "admin"]) {
    const writes = [];
    let sessionUser = null;
    const handle = (request, url, response) => {
      if (request.method !== "PATCH" || !/^\/api\/v2\/destinations\/[0-9a-f]+$/.test(url.pathname)) return false;
      let raw = "";
      request.on("data", (chunk) => { raw += chunk; });
      request.on("end", () => {
        const body = JSON.parse(raw || "{}");
        writes.push(body);
        const destination = {...structuredClone(STUB["/api/v2/destinations"].body.destinations[0]), id: url.pathname.split("/").pop(), owned: true, owner_user_id: sessionUser, ...body};
        delete destination.secret;
        response.writeHead(200, {"Content-Type": "application/json"});
        response.end(JSON.stringify({destination}));
      });
      return true;
    };
    const transform = (pathname, body) => {
      if (pathname === "/api/v2/session" && body?.user) { body.user.role = role; sessionUser = body.user.id; }
      if (pathname === "/api/v2/destinations") for (const item of body.destinations || []) Object.assign(item, {owned: true, owner_user_id: sessionUser, shared: false, output_type: "discord"});
      return body;
    };
    const page = await webuiLows(binary, "en-GB", {handle, transform});
    try {
      await page.open("destinations", "state.destinations && state.destinations.length");
      seen[role] = await page.evaluate(`(async () => {
        openDestination(state.destinations[0].id);
        await new Promise((resolve) => setTimeout(resolve, 600));
        const field = document.getElementById("destination-shared-field");
        const pill = document.getElementById("destination-provider-sharing");
        const offered = Boolean(field && !field.hidden && pill && !pill.hidden && pill.getClientRects().length);
        pill?.click();
        await new Promise((resolve) => setTimeout(resolve, 200));
        document.getElementById("destination-form").requestSubmit(document.getElementById("destination-submit"));
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return {offered, checked: document.getElementById("destination-shared").checked};
      })()`);
      seen[role].shared = writes.map((body) => body.shared);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }
  for (const role of ["user", "admin"]) assert.deepEqual(seen[role], {offered: true, checked: true, shared: [true]}, `${role}: ${JSON.stringify(seen)}`);
});
