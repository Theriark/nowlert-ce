// Renders every main page in Portuguese in headless Chrome, against stub API
// data (tests/webui/fixtures/i18n-stub.json: neutral, sanitized responses), and
// fails when the page shows English interface text: a source string that the
// catalogue translates, or a runtime-built text made of English interface
// words. Names that belong to the user (a destination called "Backups", a rule
// called "Delete", a group called "Settings") must stay as they are.
//
// Chrome is found through CHROME_BIN or the usual install paths. Without it the
// test is skipped locally and fails in CI.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {existsSync, mkdtempSync, readFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {extname, join} from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WEBUI = join(ROOT, "src", "webui");
const STUB = JSON.parse(readFileSync(join(ROOT, "tests", "webui", "fixtures", "i18n-stub.json"), "utf8"));
const SOURCE = JSON.parse(readFileSync(join(WEBUI, "i18n", "source.json"), "utf8"));
const LANGUAGE = "pt-PT";
const MISSING = new Set();
const CATALOGUE = JSON.parse(readFileSync(join(WEBUI, "i18n", "pt.json"), "utf8"));
const VIEWS = [
  "dashboard", "routing-flow", "destinations", "filtering", "email-alerts", "email-alerts?groups",
  "email-alerts?mailboxes", "email-alerts?activity", "deliveries", "audit", "backups", "users", "settings", "account",
];
// User data in the stub that equals an interface string; it must not be translated.
const USER_NAMES = {
  dashboard: "Dashboard", "routing-flow": "Backups", destinations: "Backups", "email-alerts": "Delete",
  "email-alerts?groups": "Settings", "email-alerts?mailboxes": "Audit log", deliveries: "Dashboard", backups: "Housekeeping",
};
// Words of the English interface that the catalogue never keeps; a text that
// contains one was built at run time from untranslated parts.
const words = (text) => String(text).toLowerCase().match(/\p{L}{3,}/gu) || [];
const KEPT = new Set(Object.values(CATALOGUE).flatMap(words));
const ENGLISH_WORDS = new Set(SOURCE.flatMap(words).filter((word) => !KEPT.has(word)));
const englishWord = (text) => words(text).find((word) => ENGLISH_WORDS.has(word));
// Text that is test data, product names or identifiers, not interface text.
// Action codes ("session.login") are shown under their translated label as
// identifiers, the same in every language.
const DATA = /Sample|sample-|person\d|example\.test|192\.0\.2|^#|^\/|^v\d+\.\d|nowlert-admin|user-\d|state-\d|^[a-z_]+(\.[a-z_-]+)+$/;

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
  if (pathname === "/" || pathname === "/ui" || pathname === "/ui/") return join(WEBUI, "index.html");
  if (pathname.startsWith("/ui/source-icons/") || pathname.startsWith("/ui/icons/")) return join(ROOT, "assets", "icons", pathname.split("/").pop());
  if (pathname.startsWith("/ui/brand/") || pathname === "/ui/icon.png") return join(ROOT, "assets", "icons", "nowlert.png");
  if (pathname.startsWith("/ui/")) return join(WEBUI, ...pathname.slice(4).split("/").filter((part) => part && part !== ".."));
  return null;
}

function stubResponse(method, url) {
  if (method !== "GET") return {status: 200, body: {}};
  const record = STUB[`${url.pathname}${url.search}`] || STUB[url.pathname]
    || Object.entries(STUB).find(([key]) => key.split("?")[0] === url.pathname)?.[1];
  if (!record) {
    MISSING.add(url.pathname);
    return {status: 404, body: {error: "not found"}};
  }
  const body = structuredClone(record.body);
  if (url.pathname === "/api/v2/preferences") body.preferences.language = LANGUAGE;
  if (url.pathname === "/api/v2/session") {
    // The recorded session would already have expired.
    const now = Math.floor(Date.now() / 1000);
    Object.assign(body, {expires_at: now + 86400, idle_expires_at: now + 3600});
  }
  return {status: record.status, body};
}

function startServer() {
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      const {status, body} = stubResponse(request.method, url);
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

// Visible text nodes and translatable attributes of the signed-in page.
// Interface text (text nodes and translatable attributes outside user data),
// and every visible text including the user's data.
function collectText() {
  const hidden = "script, style, code, pre, textarea, #preference-language, [hidden]";
  const data = "[data-i18n-skip]";
  const root = document.querySelector("#app-shell") || document.body;
  const ui = [];
  const all = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    if (!element || element.closest(hidden) || !element.getClientRects().length) continue;
    const text = node.data.replace(/\s+/g, " ").trim();
    if (!/[A-Za-z]{2}/.test(text)) continue;
    all.push(text);
    if (!element.closest(data)) ui.push(text);
  }
  for (const element of root.querySelectorAll("[aria-label], [title], [placeholder]")) {
    if (element.closest(hidden) || element.closest(data) || !element.getClientRects().length) continue;
    for (const name of ["aria-label", "title", "placeholder"]) {
      const text = (element.getAttribute(name) || "").replace(/\s+/g, " ").trim();
      if (/[A-Za-z]{2}/.test(text)) ui.push(text);
    }
  }
  return {ui, all};
}

test(`every main page is translated in ${LANGUAGE}, and user data is not`, {timeout: 300000}, async (t) => {
  const binary = chromePath();
  if (!binary) {
    if (process.env.CI) assert.fail("Chrome is needed for the page translation test (set CHROME_BIN)");
    t.skip("Chrome not found");
    return;
  }
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const chrome = await startChrome(binary);
  const browser = cdp(chrome.endpoint);
  try {
    await browser.ready;
    const {targetId} = await browser.send("Target.createTarget", {url: "about:blank"});
    const {sessionId} = await browser.send("Target.attachToTarget", {targetId, flatten: true});
    const errors = [];
    browser.on((message) => {
      if (message.sessionId !== sessionId) return;
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
    });
    await browser.send("Runtime.enable", {}, sessionId);
    const evaluate = async (expression) => (await browser.send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}, sessionId)).result.value;
    const english = new Set(SOURCE.filter((key) => !/\{\d+\}/.test(key) && CATALOGUE[key] !== key));
    const problems = [];
    for (const entry of VIEWS) {
      const [view, tab] = entry.split("?");
      // A new query string makes every page a full load, like opening the link.
      const query = `?load=${VIEWS.indexOf(entry)}${tab ? `&emailTab=${tab}` : ""}`;
      await browser.send("Page.navigate", {url: `${base}/${query}#${view}`}, sessionId);
      for (let tries = 0; tries < 60; tries += 1) {
        await sleep(250);
        const ready = await evaluate("Boolean(document.querySelector('#app-shell:not([hidden])') && window.nowlertI18n && document.documentElement.lang === 'pt-PT' && typeof state === 'object' && state.workspaceLoadedAt)").catch(() => false);
        if (ready) break;
      }
      await sleep(2500);
      const {ui: texts, all} = await evaluate(`(${collectText})()`);
      for (const text of texts) {
        if (english.has(text)) problems.push(`${entry}: untranslated "${text}"`);
        else if (englishWord(text) && !DATA.test(text) && !Object.values(USER_NAMES).some((name) => text.includes(name))) problems.push(`${entry}: English word "${englishWord(text)}" in "${text}"`);
      }
      if (USER_NAMES[entry] && !all.includes(USER_NAMES[entry])) {
        problems.push(`${entry}: the user's name "${USER_NAMES[entry]}" is not shown as it is`);
      }
    }
    if (MISSING.size) console.log(`stub data has no response for: ${[...MISSING].join(", ")}`);
    assert.deepEqual([...new Set(problems)], []);
    assert.deepEqual(errors, [], "no script errors");
  } finally {
    browser.close();
    chrome.child.kill();
    server.close();
    await sleep(500);
    try { rmSync(chrome.profile, {recursive: true, force: true}); } catch {}
  }
});
