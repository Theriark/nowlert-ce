// #726 live finding L-1: numbers follow the installation language, like dates
// and times. toLocaleString() without a locale used the browser's language,
// so a German WebUI showed "3,402 Einträge" instead of "3.402".
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import test from "node:test";
import vm from "node:vm";

const WEBUI = new URL("../../src/webui/", import.meta.url);
const read = (name) => readFileSync(new URL(name, WEBUI), "utf8");

function appFunction(name) {
  const app = read("app.js");
  const start = app.indexOf(`\nfunction ${name}(`) + 1;
  assert.notEqual(start, 0, `app.js declares ${name}`);
  return app.slice(start, app.indexOf("\n}\n", start) + 3);
}

function formattersFor(language) {
  const context = vm.createContext({state: {preferences: {language}}, Intl, Number, String});
  vm.runInContext(`${appFunction("formatNumber")}\n${appFunction("formatPercent")}\nthis.formatNumber = formatNumber; this.formatPercent = formatPercent;`, context);
  return context;
}
const formatterFor = (language) => formattersFor(language).formatNumber;

test("formatNumber uses the installation language", () => {
  assert.equal(formatterFor("de-DE")(3402), "3.402");
  assert.equal(formatterFor("ru-RU")(3402), "3 402");
  assert.equal(formatterFor("ja-JP")(3402), "3,402");
  assert.equal(formatterFor("en-GB")(3402), "3,402");
  assert.equal(formatterFor("de-DE")(1.5, {minimumFractionDigits: 1, maximumFractionDigits: 1}), "1,5");
  assert.equal(formatterFor("ru-RU")(12.25, {maximumFractionDigits: 1}), "12,3");
  assert.equal(formatterFor("ja-JP")(99.5, {maximumFractionDigits: 1}), "99.5");
});

// #728 review N1: a percentage takes the language's sign and spacing, not a
// "%" glued to the digits.
test("formatPercent uses the language's percent format", () => {
  assert.equal(formattersFor("fr-FR").formatPercent(97.5), "97,5\u00a0%");
  assert.equal(formattersFor("de-DE").formatPercent(97.5), "97,5\u00a0%");
  assert.equal(formattersFor("tr-TR").formatPercent(97.5), "%97,5");
  assert.equal(formattersFor("en-GB").formatPercent(97.5), "97.5%");
  assert.equal(formattersFor("de-DE").formatPercent(100), "100\u00a0%");
  assert.equal(formattersFor("en-GB").formatPercent(42, 0), "42%");
  assert.equal(formattersFor("en-GB").formatPercent(null), "—");
});

test("the whole WebUI formats numbers through formatNumber, never toLocale*() without a locale", () => {
  const offenders = [];
  for (const name of readdirSync(WEBUI).filter((file) => file.endsWith(".js"))) {
    read(name).split("\n").forEach((line, index) => {
      if (line.trim().startsWith("//")) return;
      // toLocale*() and Intl formatters without a locale, and toFixed(), which
      // always writes "." (#728 review N1).
      if (/\.toLocale(?:String|DateString|TimeString)\(\s*\)/.test(line)) offenders.push(`${name}:${index + 1} toLocale*()`);
      if (/\.toFixed\(/.test(line)) offenders.push(`${name}:${index + 1} toFixed()`);
      if (/Intl\.\w+\(\s*(?:\)|undefined\b|\{|\[\s*\])/.test(line)) offenders.push(`${name}:${index + 1} Intl without a locale`);
      // A "%" glued to a number in a template, outside CSS lengths
      // (style.width, transform, SVG offsets): use formatPercent (#728 N2).
      if (/\$\{[^}]*\}%/.test(line) && !/\.style\.|style\.width|transform|offset/.test(line)) offenders.push(`${name}:${index + 1} template "%"`);
    });
  }
  assert.deepEqual(offenders, []);
  // The Delivery history and Audit log pagers, and the Routing Flow metrics.
  assert.match(read("qa_patch.js"), /tPlural\("of \{0\} · \{1\} item\|of \{0\} · \{1\} items", total, formatNumber\(totalPages\), formatNumber\(total\)\)/);
  assert.match(read("routing_flow.js"), /function metricText\(value\) \{ return value === null \|\| value === undefined \? "—" : formatNumber\(value\); \}/);
});

// #728 review N2: a Routing Flow filter's Reduction is a percentage in the
// installation language ("33 %" in German, "%33" in Turkish).
test("the Routing Flow filter Reduction uses formatPercent", () => {
  const source = read("routing_flow.js");
  const start = source.indexOf("  function filterReductionText(");
  const body = source.slice(start, source.indexOf("\n  }\n", start) + 4);
  for (const [language, expected] of [["de-DE", "33\u00a0%"], ["tr-TR", "%33"], ["en-GB", "33%"]]) {
    const context = formattersFor(language);
    vm.runInContext(`${body}\nthis.filterReductionText = filterReductionText;`, context);
    assert.equal(context.filterReductionText({received: 300, filtered: 100}), expected);
    assert.equal(context.filterReductionText({received: 0, filtered: 0}), "—");
  }
  assert.match(source, /\$\("rf-zoom-value"\)\.textContent=formatPercent\(zoom\*100,0\)/);
});

// Test Engineer and #728 review L1: a count passed raw into a translated
// string showed "3402 Ereignisse" next to the pager's "3.402". Every t()
// argument must be one of:
// - formatted (formatNumber, formatPercent);
// - text: a string, a t() call or a choice between t() calls, the output of
//   a text helper (names, labels, times, messages, joins), or a value whose
//   name says it is text;
// - a code value that is shown as written (HTTP status, version, id, error
//   code, route number, input limit), listed in CODE_VALUES.
// So a new count cannot slip through under a new name.
// A whole argument that is one call of a text helper.
const TEXT_HELPERS = /^(?:auditDetailLabel|countText|tPlural|outputTypeName|formatTime|relativeTime|ageText|sourceName|friendlyName|capitalize|serverText|uiErrorMessage|inputLabel|emailProviderLabel|filterFieldLabel|policyFieldLabel|policyValueTexts|auditActionLabel|auditDetailValue|detailValue|destinationTestDetail|bucketLabel|rangeLabel|routeLabel|shortAuditId|sourceInputType|backupSnapshotName|recoverySnapshotTime|backupShortId|routeTitle)\(/;
// A value whose name says it is text: the name must END the expression, so
// name.length or label.size is not text (#728 review rereview3).
const TEXT_NAMES = /(?:^|\.|\?\.)(?:name|label|labels\[\w+\]|username|time|text|textContent|detail|message|reference|source|severity|status|action|shown|unit|input|input_type|outputName|savedAt|nextRun|available|value|key|topic_name|target_name|credential_source|check_error|age|subject|sender|running|address|checked_at)$/;
// A text value transformed as text (a join, a slice, a trim), the whole
// expression ending with that call.
const TEXT_TRANSFORMS = /\.(?:join\([^)]*\)|trim\(\)|toUpperCase\(\))$|^\((?:[\w.]+(?: \|\| [\w.]+)*(?: \|\| "\w+")?)\)\.slice\(0, \d+\)$/;
const CODE_VALUES = new Set([
  // HTTP status codes and error codes, shown as sent.
  "item.response_status", "testResult.response_status", "result.response_status", "delivery.response_status", "code",
  // Versions and ids.
  "item.version", "item.schema_version", "id", "backupId", "item.actor_user_id", "field.key",
  // An audit actor id cut to 8 characters.
  "String(item.actor_user_id).slice(0, 8)",
  // A route or destination number taken from its name, a Slack id.
  "numbered[2]", "slack[2]",
  // Input limits, shown as the field takes them (they can be ports).
  "field.min", "field.max",
  // Routing Flow counts already formatted by metricText.
  "n",
]);
function translatedCalls(source) {
  const calls = [];
  const start = /\bt\(\s*"((?:[^"\\]|\\.)*\{\d\}(?:[^"\\]|\\.)*)"\s*,/g;
  for (let match = start.exec(source); match; match = start.exec(source)) {
    let depth = 1;
    let index = start.lastIndex;
    let quote = null;
    let from = index;
    const args = [];
    for (; index < source.length && depth; index += 1) {
      const char = source[index];
      if (quote) {
        if (char === "\\") index += 1;
        else if (char === quote) quote = null;
      } else if (char === "\"" || char === "'" || char === "`") quote = char;
      else if ("([{".includes(char)) depth += 1;
      else if (")]}".includes(char)) {
        depth -= 1;
        if (!depth) args.push(source.slice(from, index));
      } else if (char === "," && depth === 1) {
        args.push(source.slice(from, index));
        from = index + 1;
      }
    }
    calls.push({text: match[1], args: args.map((arg) => arg.replace(/\s+/g, " ").trim()), line: source.slice(0, match.index).split("\n").length});
  }
  return calls;
}
// Split an expression at a top-level operator ("?" and ":" of a choice, or
// "||"), outside strings and brackets.
function splitTopLevel(expression, operator) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let from = 0;
  for (let index = 0; index < expression.length; index += 1) {
    const char = expression[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'" || char === "`") quote = char;
    else if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    else if (!depth && expression.startsWith(operator, index) && !(operator === "?" && expression[index + 1] === ".")) {
      parts.push(expression.slice(from, index).trim());
      from = index + operator.length;
      index += operator.length - 1;
    }
  }
  parts.push(expression.slice(from).trim());
  return parts;
}
// Whether the bracket at "open" closes at the last character.
function closesAtEnd(text, open) {
  let depth = 0;
  let quote = null;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'" || char === "`") quote = char;
    else if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) {
      depth -= 1;
      if (!depth) return index === text.length - 1;
    }
  }
  return false;
}
function unwrap(expression) {
  let text = expression.trim();
  while (text.startsWith("(") && closesAtEnd(text, 0)) text = text.slice(1, -1).trim();
  return text;
}
function acceptedArgument(arg) {
  const expression = unwrap(arg);
  // A choice: the condition is not shown; both branches must be accepted.
  const choice = splitTopLevel(expression, "?");
  if (choice.length === 2) {
    const branches = splitTopLevel(choice[1], ":");
    return branches.length === 2 && branches.every(acceptedArgument);
  }
  // A fallback (a || b): every side must be accepted.
  const fallback = splitTopLevel(expression, "||");
  if (fallback.length > 1) return fallback.every(acceptedArgument);
  const formatCall = /^format(?:Number|Percent)\(/.exec(expression);
  if (formatCall && closesAtEnd(expression, formatCall[0].length - 1)) return true;
  if (/^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`$]*`)$/.test(expression)) return true;
  if (expression.startsWith("t(") && closesAtEnd(expression, 1)) return true;
  const helper = TEXT_HELPERS.exec(expression);
  if (helper && closesAtEnd(expression, helper[0].length - 1)) return true;
  if (TEXT_TRANSFORMS.test(expression)) return true;
  // Label and name tables (INTEGRATION_SETTING_LABELS[source], OUTPUT_NAMES[type]).
  if (/^(?:[A-Z_]+_(?:LABELS|NAMES)|labels)\[[\w.]+\]$/.test(expression)) return true;
  if (CODE_VALUES.has(expression)) return true;
  return TEXT_NAMES.test(expression);
}

test("every number in a translated string is formatted, or is a listed code value", () => {
  const offenders = [];
  for (const name of readdirSync(WEBUI).filter((file) => file.endsWith(".js"))) {
    for (const call of translatedCalls(read(name))) {
      for (const arg of call.args) {
        if (!acceptedArgument(arg)) offenders.push(`${name}:${call.line} t("${call.text.slice(0, 40)}", ${arg})`);
      }
    }
  }
  assert.deepEqual(offenders, []);
  // The scan catches a raw count under any name, as review L1 found.
  assert.equal(acceptedArgument("workspaceIssues"), false);
  assert.equal(acceptedArgument("summary.inputs"), false);
  assert.equal(acceptedArgument("model.remainder"), false);
  assert.equal(acceptedArgument("formatNumber(workspaceIssues)"), true);
  // rereview3: a text name must end the expression, String() is not text,
  // and every branch of a choice or a fallback is checked.
  assert.equal(acceptedArgument("name.length"), false);
  assert.equal(acceptedArgument("item.label.size"), false);
  assert.equal(acceptedArgument("String(count)"), false);
  assert.equal(acceptedArgument("ready ? t(\"Ready\") : count"), false);
  assert.equal(acceptedArgument("ready ? count : t(\"Ready\")"), false);
  assert.equal(acceptedArgument("count || t(\"None\")"), false);
  assert.equal(acceptedArgument("item.name || count"), false);
  assert.equal(acceptedArgument("ready ? t(\"Ready\") : formatNumber(count)"), true);
  assert.equal(acceptedArgument("item.name || t(\"Unnamed\")"), true);
  assert.equal(acceptedArgument("formatNumber(a) + count"), false);
  assert.equal(acceptedArgument("t(\"x\") + count"), false);
  assert.equal(acceptedArgument("formatTime(at) + count"), false);
  // The Delivery history heading next to the pager.
  // countText formats its count (Gate 2 walk L-5).
  assert.match(read("destination_overview_acceptance.js"), /countText\("\{0\} event\|\{0\} events", total\)/);
});


// Test Engineer (#728): the Users page percentages take the language's
// percent format through formatPercent, not a "%" inside the string.
test("the Users page percentages use formatPercent", () => {
  const reference = read("reference_acceptance.js");
  assert.match(reference, /t\("\{0\} enabled", formatPercent\(active \/ users\.length \* 100, 0\)\)/);
  assert.match(reference, /t\("\{0\} of users", formatPercent\(admins \/ users\.length \* 100, 0\)\)/);
  assert.doesNotMatch(reference, /\{0\}%/);
  for (const code of ["cs", "da", "de", "el", "es", "fi", "fr", "it", "ja", "nb", "nl", "pl", "pt", "ro", "ru", "sv", "tr", "uk", "zh"]) {
    const catalogue = JSON.parse(read(`i18n/${code}.json`));
    for (const key of ["{0} enabled", "{0} of users"]) assert.ok(catalogue[key]?.includes("{0}") && !catalogue[key].includes("%"), `${code}: ${key}`);
  }
});
