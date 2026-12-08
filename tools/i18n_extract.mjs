#!/usr/bin/env node
// List the English interface strings of the WebUI.
//
// Translation is opt-in, so the list holds exactly what the WebUI translates:
// the literals the scripts pass to t() (template literals become patterns
// with {0}, {1}, ... in place of each ${...} expression), the English text
// uiTextIs() compares with, the markup passed to tHtml(), the static text of
// src/webui/index.html (marked data-i18n), CSS content labels, and the
// messages, health check texts and Audit log labels the server sends.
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

// Every string and template literal of a script (template literals as
// patterns with {0}, {1}, ...), optionally with the offset it starts at.
export function literals(source, withOffsets = false) {
  const found = [];
  const add = (value, start) => found.push(withOffsets ? {value, start} : value);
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
            const start = index;
            const value = readQuoted(char);
            if (value !== null) add(value, start);
            continue;
          } else if (char === "`") {
            const start = index;
            const nested = readTemplate();
            if (nested !== null) add(nested, start);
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
      const start = index;
      const value = readQuoted(char);
      if (value !== null) add(value, start);
      continue;
    }
    if (char === "`") {
      const start = index;
      const value = readTemplate();
      if (value !== null) add(value, start);
      continue;
    }
    index += 1;
  }
  return found;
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
  "Integrity check passed", "integrity check: {0}", "check failed", "deferred while a backup or restore runs", "database check deferred; showing again shortly", "checked later: the database was busy", "legacy mode", "synchronized", "available", "missing: {0}", "healthy",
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
  "{1} of {0} mailbox cannot synchronize|{1} of {0} mailboxes cannot synchronize", "reconnect them under Email Alerts",
  "{0} failed synchronization in the last 24 hours|{0} failed synchronizations in the last 24 hours", "{0} mailbox synchronizing|{0} mailboxes synchronizing",
  // Leftovers of an earlier restore that a sweep could not remove
  // (Test Engineer O-5 on #734).
  "Restore leftovers",
  "{0} leftover item of an earlier restore could not be removed and may hold old secret files|{0} leftover items of an earlier restore could not be removed and may hold old secret files",
  "check the permissions of the state folder",
  // A restore cut short mid-swap, found at startup (PR #734 review L1).
  "Interrupted restore", "a restore was interrupted", "the previous state was put back",
  "safety snapshot {0}", "the previous state could not be put back",
  "restore the latest safety snapshot {0}", "restore the latest safety snapshot",
  // Its end was not recorded, so the state may have changed (Test Engineer O-7).
  "the state may have changed since", "check it, or restore the latest safety snapshot {0}",
  // More than one interrupted restore kept aside (#736 follow-up).
  "{0} interrupted restores",
  "check it, or restore the latest safety snapshot",
  "{0} failed attempt in the last 24 hours|{0} failed attempts in the last 24 hours", "{0} failed attempt in the last hour: {1}|{0} failed attempts in the last hour: {1}",
  "{0} failed attempt to other accounts' private destinations, which your Delivery history does not show|{0} failed attempts to other accounts' private destinations, which your Delivery history does not show",
  "owners: {0}", "none in the last hour", "{0} more destination with failed attempts|{0} more destinations with failed attempts",
  "{0} failed attempt to deleted destinations|{0} failed attempts to deleted destinations",
  // The notice a destination update returns when it withdrew the
  // private-network approval (storage/destinations.py).
  "Private-network delivery was turned off because the delivery target changed; an administrator must approve it again.",
  // A backup that could not be read or restored, and a backup folder that
  // could not be removed (storage/backups.py BACKUP_RESTORE_FAILED,
  // BACKUP_DELETE_FAILED).
  "The backup could not be read or restored. Check the permissions of the backup folder.",
  "The backup could not be deleted completely. Delete it again; if that fails too, check the permissions of the backup folder.",
  // A backup whose files fail the integrity check (storage/backups.py
  // BACKUP_DAMAGED).
  "This snapshot is damaged and cannot be restored.",
  // Acknowledging when there is no interrupted restore (storage/backups.py
  // UNCERTAIN_RESTORE_NOT_FOUND, item 413).
  "There is no interrupted restore to acknowledge.",
  // Detail labels of private-network approval and withdrawal events in the
  // Audit log (friendlyName of their keys; AUD-PN-1).
  "Destination", "Owner", "Changed", "Target", "Reason",
  // Why an approval was withdrawn (api/platform.py _PRIVATE_NETWORK_REASONS).
  "The owner changed the delivery target, so the approval was withdrawn.",
  // storage/backups.py ACKNOWLEDGE_INCOMPLETE (#736 review r2).
  "Not every interrupted restore could be acknowledged. Try again.",
  // The database stayed locked past the busy timeout (api/platform.py
  // DATABASE_BUSY, Test Engineer O-8).
  "Nowlert is busy right now. Try again in a moment.",
  // Showing Xen Orchestra or Zabbix IDs, refused (api/platform.py
  // SHOWN_IDS_REFUSED, #736 review L2).
  "Job, run and problem IDs are always hidden from notifications.",
  // A private-network approval that is not a yes or no (storage/
  // destinations.py PRIVATE_NETWORK_CHOICE, #736 Test Engineer L-2).
  "Private-network delivery can only be approved or withdrawn (true or false).",
  // Destination settings that are not a yes or no, or not a whole number in
  // range (outputs/settings.py _BOOLEAN_MESSAGES, _WHOLE_NUMBER_MESSAGES,
  // _RANGE_MESSAGES, _MISPLACED_MESSAGES; #736 Test Engineer L-3).
  "Use Components v2 must be on or off (true or false).",
  "Include event metadata must be on or off (true or false).",
  "The custom transport setting must be on or off (true or false).",
  "Signing must be on or off (true or false).",
  "The timeout must be a whole number of seconds.",
  "The port must be a whole number.",
  "The timeout must be between {0} and {1} seconds.",
  "The port must be between {0} and {1}.",
  "The signing key belongs in the credential, not in the settings.",
  // Email address fields and settings a destination type does not have
  // (outputs/settings.py _EMAIL_MESSAGES, _NOT_APPLICABLE_MESSAGES; #737
  // Test Engineer L-5).
  "The sender address must be a valid email address.",
  "The reply-to address must be a valid email address.",
  "Each To address must be a valid email address.",
  "The To addresses must be a list or separated by commas.",
  "Enter at least one To address.",
  "There can be at most 100 To addresses.",
  "Each Cc address must be a valid email address.",
  "The Cc addresses must be a list or separated by commas.",
  "There can be at most 100 Cc addresses.",
  "“Use Components v2” applies only to Discord destinations.",
  "“Include event metadata” applies only to Slack destinations.",
  "The message style does not apply to this destination type.",
  "The method applies only to generic webhook destinations.",
  "Headers apply only to generic webhook destinations.",
  "The body template applies only to generic webhook destinations.",
  "The timeout applies only to generic webhook destinations.",
  "Signing applies only to generic webhook destinations.",
  "Custom transport applies only to generic webhook destinations.",
  "Private-network delivery applies only to generic webhook and email destinations.",
  // The generic message for any other whole-number setting (API callers).
  "destination setting {0} must be an integer",
  // A backup run left open by a crash or restart (storage/backup_scheduler.py
  // INTERRUPTED_OUTCOME), shown with capitalize() in the backup run list.
  "Interrupted",
  // An acknowledgement that stopped partway (storage/backups.py, audit
  // outcome "partial"), shown with capitalize() in the Audit log.
  "Partial",
  // Generic webhook custom transport refusals (outputs/settings.py
  // HMAC_SECRET_REQUIRED_ERROR, DISCORD_CUSTOM_TRANSPORT_ERROR).
  "Signing is on but no signing key is stored. Add a signing key of 16 to 4096 bytes, or turn signing off.",
  "A Discord webhook URL is always delivered as a native Discord message. Remove the method, headers, body template, timeout and signing settings, or use a non-Discord URL.",
  // The same refusals as a Preview says them (outputs/platform.py
  // _PREVIEW_ERRORS, Test Engineer I-2).
  "Signing is on, but no signing key is stored; nothing would be sent. Add a signing key or switch signing off, then save.",
  "The webhook's method, headers or template are not allowed; nothing would be sent. Review and save the destination.",
  "The webhook credential's headers are not allowed; nothing would be sent.",
  "The webhook body is larger than 64 KiB; nothing would be sent.",
];

// Audit log actions are shown as readable labels made from their codes
// ("user.create" -> "User · Create", see auditActionLabel in app.js). The codes
// are read from the server sources so every label has a translation.
const AUDIT_PREFIXES = "application|audit|backup|configuration|destination|email|event|filter|health|housekeeping|input|integration|platform|portability|route|secret|session|settings|state|token|user";
// The same label auditActionLabel() and capitalize() in app.js make.
// AUDIT_ACTION_PARTS in src/webui/app.js: a destination's secret is its credential.
const AUDIT_ACTION_PARTS = {secret: "Credential", oauth: "OAuth"};
function auditLabel(action) {
  return action.split(".").map((part) => {
    if (AUDIT_ACTION_PARTS[part]) return AUDIT_ACTION_PARTS[part];
    const text = part.replaceAll("_", " ");
    return text[0].toUpperCase() + text.slice(1);
  }).join(" · ");
}
// Actions whose code is built at run time.
const DYNAMIC_AUDIT_ACTIONS = ["portability.portable.apply", "portability.v1_yaml.apply"];
// Actions no longer written but still in older audit logs: the removed
// Notices feature (#214) recorded notice.create and notice.dismiss.
export const HISTORICAL_AUDIT_ACTIONS = ["notice.create", "notice.dismiss"];
// Each part of an action label alone ("Notice", "Dismiss"): auditActionLabel
// in app.js shows the parts translated when the whole label has no
// translation (an action from an older or newer release).
function auditLabelParts(action) {
  return auditLabel(action).split(" · ");
}
// Every audit action code Nowlert records: the literal codes in src/ plus the
// run-time and historical ones.
export function auditActions() {
  const actions = new Set();
  const walk = (directory) => {
    for (const entry of readdirSync(directory, {withFileTypes: true})) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".py")) {
        const code = readFileSync(path, "utf8");
        for (const match of code.matchAll(new RegExp(`["'](?:${AUDIT_PREFIXES})(?:\\.[a-z_-]+){1,3}["']`, "g"))) {
          actions.add(match[0].slice(1, -1));
        }
      }
    }
  };
  walk(join(ROOT, "src"));
  for (const action of [...DYNAMIC_AUDIT_ACTIONS, ...HISTORICAL_AUDIT_ACTIONS]) actions.add(action);
  return [...actions];
}

export function auditActionLabels() {
  const labels = new Set();
  for (const action of auditActions()) {
    labels.add(auditLabel(action));
    for (const part of auditLabelParts(action)) labels.add(part);
  }
  return [...labels];
}

// Messages the server sends to the WebUI: the text of every exception raised
// with a message ("raise ValueError(\"...\")", also with a code first), of
// every preview warning ("warnings.append(...)") and of every "error"
// response. f-string values become {0}, {1}, ... Field labels of the
// Filtering editor come from src/integrations/filtering.py.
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
// Delivery error texts (safe_error=... or "safe_error": ...) of one Python
// file, shown in Delivery history and destination tests; each run of adjacent
// literals is one message (a conditional gives two).
function deliveryErrorTexts(code) {
  const messages = [];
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
      if (/ /.test(text) && /[A-Za-z]{2}/.test(text)) messages.push(text.trim());
    }
  }
  return messages;
}

// Every delivery error text assigned as a literal to safe_error
// (tests/test_delivery_error_templates.py checks src/outputs/delivery_errors.py
// against them).
export function deliveryErrorMessages() {
  const messages = new Set();
  for (const file of pythonFiles(join(ROOT, "src"))) {
    for (const text of deliveryErrorTexts(readFileSync(file, "utf8"))) messages.add(text);
  }
  return [...messages].filter(isServerMessage).sort();
}

export function serverMessages() {
  const messages = new Set();
  for (const file of pythonFiles(join(ROOT, "src"))) {
    const code = readFileSync(file, "utf8");
    // Exceptions, the validation errors collected in a list (the
    // configuration check shows them, src/api/schema.py) and the warnings an
    // import or migration preview collects (src/storage/portability.py).
    for (const match of code.matchAll(/\b(?:raise\s+\w+|errors\.append|warnings\.append)\(/g)) {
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
      // Dictionary keys ({"message": f"..."}) are not part of the message.
      const groups = args.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((part) => [...part.matchAll(/(f?)"((?:\\.|[^"\\])*)"(?!\s*:)/g)]
        .map((literal) => (literal[1] ? pythonMessage(literal[2]) : literal[2].replace(/\\"/g, '"'))).join(""));
      const message = groups.reverse().find((text) => / /.test(text) && /[A-Za-z]{2}/.test(text));
      if (message) messages.add(numberSlots(message).trim());
    }
    for (const match of code.matchAll(/"error":\s*(f?)"((?:\\.|[^"\\])*)"/g)) {
      const text = match[1] ? numberSlots(pythonMessage(match[2])) : match[2];
      if (/[A-Za-z]{2}/.test(text)) messages.add(text.trim());
    }
    for (const text of deliveryErrorTexts(code)) messages.add(text);
  }
  // The delivery error templates (src/outputs/delivery_errors.py), which hold
  // an exception's message stored as safe_error: every literal run is one.
  const errors = readFileSync(join(ROOT, "src", "outputs", "delivery_errors.py"), "utf8").replace(/^\s*#.*$/gm, "");
  for (const run of errors.matchAll(/(?:"(?:\\.|[^"\\])*"\s*)+/g)) {
    const text = [...run[0].matchAll(/"((?:\\.|[^"\\])*)"/g)].map((literal) => literal[1].replace(/\\"/g, '"')).join("");
    if (/ /.test(text) && /[A-Za-z]{2}/.test(text)) messages.add(text.trim());
  }
  const filtering = readFileSync(join(ROOT, "src", "integrations", "filtering.py"), "utf8");
  // A field is ("key", "Label", (...)), on one line or over several.
  for (const match of filtering.matchAll(/\(\s*"[a-z0-9_]+",\s*"([^"]+)",\s*\(/g)) messages.add(match[1]);
  return [...messages].filter(isServerMessage);
}

// Error codes ("slack_modern_image_unavailable") are identifiers, not text;
// the WebUI shows a readable message for them (ERROR_CODE_MESSAGES in app.js).
// A fragment of an expression (": str(row[") is not a message.
function isServerMessage(text) {
  return text.length <= 400 && !/^[a-z0-9]+(_[a-z0-9]+)+$/.test(text)
    && /^[\p{L}{]/u.test(text) && !/\bstr\(/.test(text);
}

// The interface strings of a script: the literals it passes to t() (a
// template literal as its pattern), the English text uiTextIs() compares with
// and the markup it passes to tHtml().
export function interfaceStrings(source) {
  const strings = [];
  for (const {value, start} of literals(source, true)) {
    const before = source.slice(Math.max(0, start - 200), start);
    if (/\btHtml\(\s*$/.test(before)) {
      for (const part of htmlStrings(value)) {
        const text = part.replace(/\s+/g, " ").trim();
        if (isMarkupText(text)) strings.push(text);
      }
      continue;
    }
    // A message of a client-side APIError is shown like a server message
    // (uiErrorMessage in app.js translates it).
    if (!/(?<![\w.])(?:t|tPlural|countText)\(\s*$/.test(before) && !/\buiTextIs\([^()]*,\s*$/.test(before)
      && !/\bnew APIError\([^(),]*,\s*$/.test(before)) continue;
    const text = value.replace(/\s+/g, " ").trim();
    // Also punctuation patterns such as "{0}: {1}", which each language
    // writes its own way ("{0} : {1}", "{0}：{1}").
    if (/\p{L}/u.test(text) || /\{\d+\}\s*\p{P}/u.test(text)) strings.push(text);
  }
  return strings;
}

export function extract() {
  const strings = new Set();
  for (const name of readdirSync(WEBUI).sort()) {
    if (!name.endsWith(".js") || SKIP_FILES.has(name)) continue;
    const source = readFileSync(join(WEBUI, name), "utf8")
      .replace(/\/\/ i18n-extract: skip-start[\s\S]*?\/\/ i18n-extract: skip-end/g, "");
    for (const text of interfaceStrings(source)) strings.add(text);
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
