// Renders every main page in headless Chrome against stub API data
// (tests/webui/fixtures/i18n-stub.json: neutral, sanitized responses) and
// fails when a page:
// - shows English interface text: a source string that the catalogue
//   translates, or runtime-built text made of English interface words;
// - translates the user's own data: every name, title and similar value in
//   the stub is set to an interface string ("User", "Backups", "Delete",
//   "Dashboard", ...), and each page must show the translation of those words
//   no more often than when the same data has neutral names;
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

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WEBUI = join(ROOT, "src", "webui");
const STUB = JSON.parse(readFileSync(join(ROOT, "tests", "webui", "fixtures", "i18n-stub.json"), "utf8"));
const SOURCE = JSON.parse(readFileSync(join(WEBUI, "i18n", "source.json"), "utf8"));
const LANGUAGES = (process.env.I18N_PAGES_LANGUAGES || "pt-PT").split(",").map((item) => item.trim()).filter(Boolean);
const VIEWS = [
  "dashboard", "routing-flow", "destinations", "filtering", "email-alerts", "email-alerts?groups",
  "email-alerts?mailboxes", "email-alerts?activity", "deliveries", "audit", "backups", "users", "settings", "account",
];
// The user-data fields of the API (USER_DATA_KEYS in app.js) and the interface
// strings the test gives them.
const USER_DATA_KEYS = new Set([
  "name", "username", "actor_username", "owner_username", "display_name", "title", "event_name",
  "device_name", "subject", "sender", "filter_name", "destination_name", "route_name", "group_name",
  "mailbox_name", "channel_name", "topic_name", "description",
]);
const USER_DATA_SKIP_KEYS = new Set(["settings", "credentials", "metadata", "details", "conditions", "payload"]);
const USER_DATA_SKIP_PATHS = [/^\/api\/v2\/health-checks/, /^\/api\/v2\/integrations/, /^\/api\/v2\/integration-settings/, /^\/api\/v2\/email-mailbox-providers/, /^\/api\/v2\/version/, /^\/api\/v2\/bootstrap/, /^\/api\/v2\/preferences/];
const KEY_NAMES = ["User", "Backups", "Delete", "Dashboard", "Settings", "Filtering", "Audit log", "Users", "Destinations", "Security", "Active", "Disabled", "Critical", "Warning"];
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
// page (src/webui/service.py); the stub server adds the same tags.
const EXTENSION = [...readFileSync(join(WEBUI, "service.py"), "utf8").matchAll(/^\s*f'(\s*<(?:link|script)[^']*?)(?:\\n)?'/gm)]
  .map((match) => match[1].replace(/\{[^}]*\}/g, "")).join("\n");
function indexPage() {
  return readFileSync(join(WEBUI, "index.html"), "utf8").replace("</head>", `${EXTENSION}\n</head>`);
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
    if (url.pathname.startsWith("/api/")) {
      const {status, body} = stubResponse(request.method, url, setup);
      response.writeHead(status, {"Content-Type": "application/json"});
      response.end(JSON.stringify(body));
      return;
    }
    if (["/", "/ui", "/ui/"].includes(url.pathname)) {
      response.writeHead(200, {"Content-Type": "text/html"});
      response.end(indexPage());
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
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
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

// The page's visible text: interface text (text nodes and translatable
// attributes without the user-data mark and outside data-i18n-skip), every
// visible text, and badges that overlap the next cell.
function collectPage() {
  const hidden = "script, style, code, pre, textarea, #preference-language, [hidden]";
  const data = "[data-i18n-skip]";
  const mark = "\u2060";
  const root = document.querySelector("#app-shell") || document.body;
  const ui = [];
  const all = [];
  const places = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    if (!element || element.closest(hidden) || !element.getClientRects().length) continue;
    const text = node.data.replace(/\s+/g, " ").trim();
    if (!/\p{L}{2}/u.test(text)) continue;
    all.push(text.replaceAll(mark, ""));
    places.push(`${text.replaceAll(mark, "")} @ ${element.tagName.toLowerCase()}.${String(element.className).split(" ")[0]} in ${element.closest("[id]")?.id || "page"}`);
    if (!element.closest(data) && !text.includes(mark)) ui.push(text);
  }
  for (const element of root.querySelectorAll("[aria-label], [title], [placeholder]")) {
    if (element.closest(hidden) || element.closest(data) || !element.getClientRects().length) continue;
    for (const name of ["aria-label", "title", "placeholder"]) {
      const text = (element.getAttribute(name) || "").replace(/\s+/g, " ").trim();
      if (/\p{L}{2}/u.test(text) && !text.includes(mark)) ui.push(text);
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
  return {ui, all, places, overlaps};
}

async function renderPages(binary, language, mode) {
  const setup = {language, mode, names: new Map()};
  const server = await startServer(setup);
  const base = `http://127.0.0.1:${server.address().port}`;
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
        const ready = await evaluate(`Boolean(document.querySelector('#app-shell:not([hidden])') && window.nowlertI18n && document.documentElement.lang === ${JSON.stringify(language)} && typeof state === 'object' && state.workspaceLoadedAt && window.nowlertTranslate('Settings') !== 'Settings')`).catch(() => false);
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
  return {pages, errors};
}

for (const language of LANGUAGES) {
  test(`every main page is translated in ${language}, and user data is not`, {timeout: 600000}, async (t) => {
    const binary = chromePath();
    if (!binary) {
      if (process.env.CI) assert.fail("Chrome is needed for the page translation test (set CHROME_BIN)");
      t.skip("Chrome not found");
      return;
    }
    const catalogue = JSON.parse(readFileSync(join(WEBUI, "i18n", `${language.split("-")[0]}.json`), "utf8"));
    // Words of the English interface that the catalogue never keeps; a text
    // that contains one was built at run time from untranslated parts.
    const words = (text) => String(text).toLowerCase().match(/\p{L}{3,}/gu) || [];
    const kept = new Set(Object.values(catalogue).flatMap(words));
    const englishWords = new Set(SOURCE.flatMap(words).filter((word) => !kept.has(word)));
    const englishWord = (text) => words(text).find((word) => englishWords.has(word));
    // Identifiers and stub values that are not interface text: action codes
    // ("session.login"), versions, sample addresses and hosts.
    const data = /^[a-z_]+(\.[a-z_-]+)+$|^v\d+\.\d|nowlert-admin|person\d|example\.test|192\.0\.2|^#|^\/|sample-|Sample|state-\d| Zq$/;
    const english = new Set(SOURCE.filter((key) => !/\{\d+\}/.test(key) && catalogue[key] !== key));

    const neutral = await renderPages(binary, language, "neutral");
    const keyed = await renderPages(binary, language, "keys");
    const problems = [];
    for (const entry of VIEWS) {
      const page = keyed.pages[entry];
      for (const text of page.ui) {
        if (english.has(text)) problems.push(`${entry}: untranslated "${text}"`);
        else if (englishWord(text) && !data.test(text)) problems.push(`${entry}: English word "${englishWord(text)}" in "${text}"`);
      }
      for (const overlap of page.overlaps) problems.push(`${entry}: badge ${overlap}`);
      // The user's data named like interface strings must not add translations:
      // a translated word may appear only where it also appears with neutral
      // names (an element of the same kind in the same section).
      for (const name of KEY_NAMES) {
        const translated = catalogue[name];
        if (!translated || translated === name) continue;
        const where = (run) => new Set(run.pages[entry].places.filter((place) => place.startsWith(`${translated} @`)));
        const usual = where(neutral);
        // Page and section headings are interface text that a slow page may not
        // have rendered yet in one of the runs.
        const extra = [...where(keyed)].filter((place) => !usual.has(place) && !/ @ h[12]./.test(place));
        if (extra.length) problems.push(`${entry}: user data "${name}" is shown translated as "${translated}" (${extra.join("; ")})`);
        // A quoted value inside a sentence ("Betreff enthält „Kritisch“") that
        // the neutral run does not show (interface text may quote a page name).
        const escaped = translated.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const quoted = new RegExp(`[“„«「”]\\s?${escaped}\\s?[”“»」]`);
        const neutralTexts = new Set(neutral.pages[entry].all);
        const inSentence = page.all.filter((text) => quoted.test(text) && !neutralTexts.has(text));
        if (inSentence.length) problems.push(`${entry}: quoted user data "${name}" is shown translated (${inSentence.join("; ")})`);
      }
    }
    if (MISSING.size) console.log(`stub data has no response for: ${[...MISSING].join(", ")}`);
    if (problems.length) console.log([`${language}:`, ...new Set(problems)].join("\n"));
    assert.deepEqual([...new Set(problems)], []);
    assert.deepEqual([...new Set([...neutral.errors, ...keyed.errors])], [], "no script errors");
  });
}
