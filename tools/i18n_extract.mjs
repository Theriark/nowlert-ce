#!/usr/bin/env node
// List the English interface strings of the WebUI.
//
// Scans src/webui/*.js string and template literals and the text and
// translatable attributes of src/webui/index.html, keeps what reads as
// interface text, and prints the sorted list as JSON. Template literals become
// patterns with {0}, {1}, ... in place of each ${...} expression.
//
//   node tools/i18n_extract.mjs            print the list
//   node tools/i18n_extract.mjs --write    rewrite src/webui/i18n/source.json

import {readFileSync, readdirSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WEBUI = join(ROOT, "src", "webui");

// Files that hold no interface text of their own.
const SKIP_FILES = new Set(["i18n.js", "routing_pulse_model.js", "delivery_chart_model.js"]);

export function literals(source) {
  const found = [];
  let index = 0;
  const length = source.length;
  function readQuoted(quote) {
    let text = "";
    index += 1;
    while (index < length && source[index] !== quote) {
      if (source[index] === "\\") {
        const next = source[index + 1];
        text += {n: "\n", t: "\t", r: "", "'": "'", '"': '"', "\\": "\\", "`": "`", $: "$"}[next] ?? next;
        index += 2;
        continue;
      }
      if (source[index] === "\n") return null;
      text += source[index];
      index += 1;
    }
    index += 1;
    return text;
  }
  function readTemplate() {
    let text = "";
    let slot = 0;
    index += 1;
    while (index < length && source[index] !== "`") {
      if (source[index] === "\\") {
        const next = source[index + 1];
        text += {n: "\n", t: "\t", "`": "`", $: "$", "\\": "\\"}[next] ?? next;
        index += 2;
        continue;
      }
      if (source[index] === "$" && source[index + 1] === "{") {
        let depth = 1;
        let inner = "";
        index += 2;
        while (index < length && depth > 0) {
          const char = source[index];
          if (char === "{") depth += 1;
          else if (char === "}") depth -= 1;
          else if (char === "'" || char === '"') {
            const value = readQuoted(char);
            if (value !== null) found.push(value);
            continue;
          } else if (char === "`") {
            const nested = readTemplate();
            if (nested !== null) found.push(nested);
            continue;
          }
          if (depth > 0) inner += char;
          index += 1;
        }
        text += `{${slot}}`;
        slot += 1;
        continue;
      }
      text += source[index];
      index += 1;
    }
    index += 1;
    return text;
  }
  while (index < length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      while (index < length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end < 0 ? length : end + 2;
      continue;
    }
    if (char === "/" && /[=(,:;!&|?{}\[\n]\s*$/.test(source.slice(Math.max(0, index - 20), index))) {
      // Regular expression literal: skip it.
      index += 1;
      let inClass = false;
      while (index < length) {
        const value = source[index];
        if (value === "\\") { index += 2; continue; }
        if (value === "[") inClass = true;
        else if (value === "]") inClass = false;
        else if (value === "/" && !inClass) break;
        else if (value === "\n") break;
        index += 1;
      }
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      const value = readQuoted(char);
      if (value !== null) found.push(value);
      continue;
    }
    if (char === "`") {
      const value = readTemplate();
      if (value !== null) found.push(value);
      continue;
    }
    index += 1;
  }
  return found;
}

const NOT_TEXT = [
  /^\s*$/,
  /^[\w.-]+$/, // identifiers, keys, class names, single words in lower case
  /^[#./\\]/, // selectors, paths
  /^(https?:|mailto:|data:|\/\/)/,
  /[<>]/, // markup
  /^[\[(]|^\{(?!\d+\})/, // code, but not a leading {0} placeholder
  /;\s*$/, /:\s*[^ ]+;/, // CSS
  /^[a-z0-9-]+(\s+[a-z0-9-]+)+$/, // space-separated class lists
  /^[a-z][\w-]*\[/, // attribute selectors
  /^(GET|POST|PUT|PATCH|DELETE)$/,
  /^\{\d+\}$/, // a lone placeholder
  /^[\d\s.,:%{}()+-]+$/, // numbers and placeholders only
  /^[a-z0-9_{}-]+( [a-z0-9_{}-]+)*$/, // class lists, also with placeholders
  /^[a-z][\w-]*(\s*[,>+~]\s*[a-z][\w-]*)+/, // CSS selector lists
  /^[a-z]+ [a-z]+:[a-z-]+/, // "thead th:last-child"
];
// Single capitalised words are interface text ("Dashboard", "Delete").
const SINGLE_WORD = /^[A-Z][a-zA-Z]+(-[a-z]+)?$/;
// Short runtime texts: "(No subject)", "{0} (legacy)", "{0}/min", "{0}s ago".
const SHORT_TEXT = [/^\([A-Z][^()]*\)$/, /^\{\d+\} \([a-z][a-z ]*\)$/, /^\{\d+\}\/[a-z]+$/, /^\{\d+\}[smhd] ago$/];
// Counts are interface text even in lower case ("1 destination",
// "{0} of {1} selected"); class lists have more hyphens than words.
const COUNT_PHRASE = /^(\d+|\{\d+\})( of (\d+|\{\d+\}))?( [a-z]+(-[a-z]+)?)+\.?$/;
// Text that the code passes to uiText() is interface text, whatever it looks like.
const UI_TEXT_CALL = /\buiText\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1\s*\)/g;

// Lower-case phrases of plain words are interface text ("enabled rules",
// "this mailbox") unless every word is a CSS class of the WebUI ("button
// small primary") or the phrase is one of these.
const NOT_PHRASES = new Set(["use strict", "noopener noreferrer", "thead tr"]);
const PLAIN_PHRASE = /^[a-z]+\.?( [a-z]+\.?)+$/;
let cssClasses = null;
function isClassList(text) {
  if (!cssClasses) {
    const styles = readdirSync(WEBUI).filter((name) => name.endsWith(".css"))
      .map((name) => readFileSync(join(WEBUI, name), "utf8")).join("\n");
    cssClasses = new Set([...styles.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((match) => match[1]));
  }
  return text.split(" ").every((word) => cssClasses.has(word));
}

export function isText(value) {
  const text = value.trim();
  if (text.length < 2 || text.length > 400) return false;
  if (SINGLE_WORD.test(text) || COUNT_PHRASE.test(text) || SHORT_TEXT.some((pattern) => pattern.test(text))) return true;
  if (PLAIN_PHRASE.test(text)) return !NOT_PHRASES.has(text) && !isClassList(text);
  if (NOT_TEXT.some((pattern) => pattern.test(text))) return false;
  if (!/[A-Za-z]{2}/.test(text)) return false;
  // Needs a capital letter or a sentence-like space: "No routes", "Save".
  return /[A-Z]/.test(text) || / [a-z]+ /.test(` ${text} `);
}

// Text between tags and in placeholder/title/aria-label/alt is interface
// text even in lower case ("current state"); only placeholders, numbers and
// symbols are left out.
function isMarkupText(value) {
  const text = value.trim();
  if (text.length < 2 || text.length > 400 || !/[A-Za-z]{2}/.test(text)) return false;
  if (/^[\d\s.,:%{}()+-]+$/.test(text) || /^[/#&]/.test(text)) return false; // numbers, paths, entities
  return !/^[\w.*-]+(, [\w.*-]+)+$/.test(text); // example lists such as "nas-*, hypervisor-01"
}

function htmlStrings(markup) {
  const found = [];
  const body = markup.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
  for (const match of body.matchAll(/>([^<>]+)</g)) found.push(match[1].replace(/\s+/g, " ").trim());
  for (const match of body.matchAll(/\s(?:placeholder|title|aria-label|alt)="([^"]*)"/g)) found.push(match[1]);
  return found.map((value) => value.replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"'));
}

// Health check names and details that the API sends and the WebUI shows as
// they are (src/storage/health.py). Details joined with "; " are shown as
// separate parts, so each part is listed on its own.
const SERVER_STRINGS = [
  "SQLite integrity", "Configuration", "Database settings", "Core configuration",
  "Destination credentials", "Enabled route assignments", "External backup", "Backup target",
  "Local backup target", "NFS backup target", "SMB backup target", "Mailbox synchronization", "Recent delivery failures",
  "ok", "check failed", "legacy mode", "synchronized", "available", "missing: {0}", "healthy",
  "unavailable destination: {0}", "not configured", "disabled", "mounted",
  "mounted path is unavailable",
  "no external backup target is selected", "the selected backup target no longer exists",
  "daily backups", "weekly backups", "monthly backups",
  // The schedule is part of each sentence, so no English word is inserted.
  ...["daily", "weekly", "monthly"].map((schedule) => `${schedule} backups are kept in local state only`),
  ...["daily", "weekly", "monthly"].flatMap((schedule) => [
    `${schedule} backups to {0}`, `${schedule} backups to {0}: mounted`, `${schedule} backups to {0}: mounted path is unavailable`,
    `${schedule} backups to {0}: the target is disabled`, `${schedule} backups to {0}: the last scheduled backup failed`,
  ]),
  // A selected target with the schedule switched off (no backup runs, so no failed run).
  "scheduled backups to {0} are disabled", "scheduled backups to {0} are disabled: mounted",
  "scheduled backups to {0} are disabled: mounted path is unavailable",
  "scheduled backups to {0} are disabled: the target is disabled",
  "mailbox status could not be read", "no mailboxes connected",
  "{0} of {1} mailbox(es) cannot synchronize", "reconnect them under Email Alerts",
  "{0} failed synchronization(s) in the last 24 hours", "{0} mailbox(es) synchronizing",
  "{0} failed attempt(s) in the last 24 hours", "{0} failed attempt(s) in the last hour: {1}",
  "{0} failed attempt(s) to other accounts' private destinations, which your Delivery history does not show",
  "owners: {0}", "none in the last hour", "{0} more destination(s) with failed attempts",
  "{0} failed attempt(s) to deleted destinations",
];

// Audit log actions are shown as readable labels made from their codes
// ("user.create" -> "User · Create", see auditActionLabel in app.js). The codes
// are read from the server sources so every label has a translation.
const AUDIT_PREFIXES = "application|audit|backup|configuration|destination|email|event|filter|health|housekeeping|input|integration|platform|portability|route|secret|session|settings|state|token|user";
// The same label auditActionLabel() and capitalize() in app.js make.
function auditLabel(action) {
  return action.split(".").map((part) => {
    const text = part.replaceAll("_", " ");
    return text[0].toUpperCase() + text.slice(1);
  }).join(" · ");
}
// Actions whose code is built at run time.
const DYNAMIC_AUDIT_ACTIONS = ["portability.portable.apply", "portability.v1_yaml.apply"];
export function auditActionLabels() {
  const labels = new Set();
  const walk = (directory) => {
    for (const entry of readdirSync(directory, {withFileTypes: true})) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".py")) {
        const code = readFileSync(path, "utf8");
        for (const match of code.matchAll(new RegExp(`["'](?:${AUDIT_PREFIXES})(?:\\.[a-z_-]+){1,3}["']`, "g"))) {
          const action = match[0].slice(1, -1);
          labels.add(auditLabel(action));
        }
      }
    }
  };
  walk(join(ROOT, "src"));
  for (const action of DYNAMIC_AUDIT_ACTIONS) labels.add(auditLabel(action));
  return [...labels];
}

// Messages the server sends to the WebUI: the text of every exception raised
// with a message ("raise ValueError(\"...\")", also with a code first) and of
// every "error" response. f-string values become {0}, {1}, ... Field labels of
// the Filtering editor come from src/integrations/filtering.py.
function pythonFiles(directory, found = []) {
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) pythonFiles(path, found);
    else if (entry.name.endsWith(".py")) found.push(path);
  }
  return found;
}
// An f-string's values are marked here and numbered once the literals are joined.
function pythonMessage(literal) {
  return literal.replace(/\{\{/g, "\u0000").replace(/\}\}/g, "\u0001").replace(/\{[^{}]*\}/g, "\u0002")
    .replace(/\u0000/g, "{").replace(/\u0001/g, "}").replace(/\\"/g, '"').replace(/\\n/g, " ");
}
function numberSlots(text) {
  let slot = 0;
  return text.replace(/\u0002/g, () => `{${slot++}}`);
}
export function serverMessages() {
  const messages = new Set();
  for (const file of pythonFiles(join(ROOT, "src"))) {
    const code = readFileSync(file, "utf8");
    for (const match of code.matchAll(/\braise\s+\w+\(/g)) {
      // The call's arguments up to the matching parenthesis.
      let depth = 1;
      let index = match.index + match[0].length;
      const start = index;
      while (index < code.length && depth > 0) {
        const char = code[index];
        if (char === "(") depth += 1;
        else if (char === ")") depth -= 1;
        else if (char === '"' || char === "'") {
          const end = code.indexOf(char, index + 1);
          index = end < 0 ? code.length : end;
        }
        index += 1;
      }
      const args = code.slice(start, index - 1);
      // Adjacent literals join into one message; the message is the last group with a space.
      const groups = args.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((part) => [...part.matchAll(/(f?)"((?:\\.|[^"\\])*)"/g)]
        .map((literal) => (literal[1] ? pythonMessage(literal[2]) : literal[2].replace(/\\"/g, '"'))).join(""));
      const message = groups.reverse().find((text) => / /.test(text) && /[A-Za-z]{2}/.test(text));
      if (message) messages.add(numberSlots(message).trim());
    }
    for (const match of code.matchAll(/"error":\s*(f?)"((?:\\.|[^"\\])*)"/g)) {
      const text = match[1] ? numberSlots(pythonMessage(match[2])) : match[2];
      if (/[A-Za-z]{2}/.test(text)) messages.add(text.trim());
    }
    // Delivery error texts (safe_error=... or "safe_error": ...), shown in
    // Delivery history and destination tests; each run of adjacent literals is
    // one message (a conditional gives two).
    for (const match of code.matchAll(/\bsafe_error"?\s*[:=](?!=)\s*/g)) {
      let index = match.index + match[0].length;
      let depth = 0;
      const start = index;
      while (index < code.length) {
        const char = code[index];
        if (char === '"' || char === "'") {
          const end = code.indexOf(char, index + 1);
          index = end < 0 ? code.length : end + 1;
          continue;
        }
        if (char === "(") depth += 1;
        else if (char === ")") {
          if (depth === 0) break;
          depth -= 1;
        } else if ((char === "," || char === "\n") && depth === 0) break;
        index += 1;
      }
      const expression = code.slice(start, index);
      for (const run of expression.matchAll(/(?:f?"(?:\\.|[^"\\])*"\s*)+/g)) {
        const text = numberSlots([...run[0].matchAll(/(f?)"((?:\\.|[^"\\])*)"/g)]
          .map((literal) => (literal[1] ? pythonMessage(literal[2]) : literal[2].replace(/\\"/g, '"'))).join(""));
        if (/ /.test(text) && /[A-Za-z]{2}/.test(text)) messages.add(text.trim());
      }
    }
  }
  const filtering = readFileSync(join(ROOT, "src", "integrations", "filtering.py"), "utf8");
  for (const match of filtering.matchAll(/\("[a-z0-9_]+",\s*"([^"]+)",\s*\(/g)) messages.add(match[1]);
  // Error codes ("slack_modern_image_unavailable") are identifiers, not text;
  // the WebUI shows a readable message for them (ERROR_CODE_MESSAGES in app.js).
  return [...messages].filter((text) => text.length <= 400 && !/^[a-z0-9]+(_[a-z0-9]+)+$/.test(text));
}

export function extract() {
  const strings = new Set();
  for (const name of readdirSync(WEBUI).sort()) {
    if (!name.endsWith(".js") || SKIP_FILES.has(name)) continue;
    const source = readFileSync(join(WEBUI, name), "utf8")
      .replace(/\/\/ i18n-extract: skip-start[\s\S]*?\/\/ i18n-extract: skip-end/g, "");
    for (const match of source.matchAll(UI_TEXT_CALL)) {
      let slot = 0;
      const text = match[2].replace(/\$\{[^}]*\}/g, () => `{${slot++}}`).replace(/\s+/g, " ").trim();
      if (/[A-Za-z]{2}/.test(text)) strings.add(text);
    }
    for (const value of literals(source)) {
      // Markup written into innerHTML: its text and attributes are interface text.
      if (/<[a-z][^>]*>/i.test(value)) {
        for (const part of htmlStrings(value)) {
          const text = part.replace(/\s+/g, " ").trim();
          if (isMarkupText(text)) strings.add(text);
        }
        continue;
      }
      const text = value.replace(/\s+/g, " ").trim();
      if (isText(text)) strings.add(text);
    }
  }
  for (const value of htmlStrings(readFileSync(join(WEBUI, "index.html"), "utf8"))) {
    if (isMarkupText(value)) strings.add(value.trim());
  }
  // Column labels that narrow layouts draw with CSS content: "Status".
  for (const name of readdirSync(WEBUI).sort()) {
    if (!name.endsWith(".css")) continue;
    for (const match of readFileSync(join(WEBUI, name), "utf8").matchAll(/content:\s*"([^"]*[A-Za-z]{2}[^"]*)"/g)) {
      strings.add(match[1].trim());
    }
  }
  for (const text of SERVER_STRINGS) strings.add(text);
  for (const text of auditActionLabels()) strings.add(text);
  for (const text of serverMessages()) strings.add(text);
  return [...strings].sort((left, right) => left.localeCompare(right, "en"));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const list = extract();
  if (process.argv.includes("--write")) {
    writeFileSync(join(WEBUI, "i18n", "source.json"), `${JSON.stringify(list, null, 1)}\n`);
    console.error(`${list.length} strings written`);
  } else {
    console.log(JSON.stringify(list, null, 1));
  }
}
