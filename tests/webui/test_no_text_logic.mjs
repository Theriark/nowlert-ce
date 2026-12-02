// Logic must read state from data (API objects, data-* attributes, ids,
// classes), never from the words a node shows: those words are translated,
// so a check like `button.textContent === "Enabled"` is wrong in every other
// language. This test fails on such comparisons in the WebUI scripts.
//
// Each file is read whole with its comments removed and cut into statements
// (at ";", "{" and "}" outside strings), so a comparison split across lines
// is one statement. A variable assigned from shown text in a file counts as
// shown text in that file.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const WEBUI = fileURLToPath(new URL("../../src/webui/", import.meta.url));
const scripts = readdirSync(WEBUI).filter((name) => name.endsWith(".js"));

// What a node shows: textContent, innerText, nodeValue, ariaLabel, an
// element's title and the label attributes.
// A .title counts on an element (button.title), not on data (item.title is
// the user's event title).
const SHOWN = String.raw`(?:\.(?:textContent|innerText|nodeValue|ariaLabel)\b(?!\s*=[^=])|(?:[Nn]ode|[Ee]lement|\bel|[Bb]utton|[Ll]ink|[Bb]adge|[Ll]abel|[Cc]hip|[Cc]ell|[Ii]con|[Cc]ard|[Rr]ow|[Tt]arget)\.title\b(?!\s*=[^=])|getAttribute\(\s*["'](?:aria-label|title|placeholder)["']\s*\))`;
const COMPARE = String.raw`(?:===|!==|==|!=)`;
// What makes a variable hold shown text: read from a node, never from data
// (item.title is the user's data).
const TAINT = String.raw`(?:\.(?:textContent|innerText|nodeValue|ariaLabel)\b(?!\s*=[^=])|getAttribute\(\s*["'](?:aria-label|title|placeholder)["']\s*\))`;

// The checks for one statement; `shown` is SHOWN or a variable holding it.
function checks(shown) {
  return [
    // shown text compared or searched: node.textContent === "x", .includes(...)
    new RegExp(`${shown}[\\w\\s?.()|"'\`]*?(?:${COMPARE}|\\.(?:includes|startsWith|endsWith|match|search|indexOf)\\()`),
    // a comparison whose other side is shown text
    new RegExp(`${COMPARE}\\s*[\\w.?()]*${shown}`),
    // shown text folded for a comparison: String(node.textContent || "").trim().toLowerCase()
    new RegExp(`${shown}[^;]*\\.toLowerCase\\(\\)`),
    // shown text as the argument: /^Enabled$/.test(node.textContent), [...].includes(node.title)
    new RegExp(`\\.(?:test|includes|indexOf|startsWith|endsWith|has)\\(\\s*[\\w.?()\\[\\]]*${shown}`),
    // switch (badge.textContent) { case "Enabled": ... }
    new RegExp(`\\bswitch\\s*\\(\\s*[\\w.?()]*${shown}`),
  ];
}
const FIXED = [
  // a translated label used in a comparison: label === t("Actions")
  /(?:===|!==|==|!=)\s*t\(/,
  /\bt\([^()]*\)\s*(?:===|!==|==|!=)/,
  // the old helper that compared shown text with English
  /\buiTextIs\(/,
];
// The one place that compares shown text, only to avoid rewriting the same
// text (setUiText in app.js).
const ALLOWED = [/^if \(node && node\.textContent !== text\) node\.textContent = text$/];

// The source without comments, and each regular expression literal written
// as /re/; strings and templates are kept as they are.
export function stripComments(source) {
  let out = "";
  let quote = "";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (quote) {
      out += char;
      if (char === "\\") { out += next ?? ""; index += 1; } else if (char === quote) quote = "";
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      out += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end === -1 ? source.length : end + 2;
      // Keep the line breaks, so line numbers stay right.
      out += ` ${source.slice(index, stop).replace(/[^\n]/g, "")}`;
      index = stop - 1;
      continue;
    }
    if (char === "/" && /[(,=:[!&|?{};]\s*$/.test(out.slice(-20))) {
      // A regular expression literal: written as /re/, so the quotes and
      // braces in it are not read as code.
      let klass = false;
      for (index += 1; index < source.length; index += 1) {
        const c = source[index];
        if (c === "\\") { index += 1; continue; }
        if (c === "[") klass = true;
        else if (c === "]") klass = false;
        else if ((c === "/" && !klass) || c === "\n") break;
      }
      out += source[index] === "\n" ? "/re/\n" : "/re/";
      continue;
    }
    if (char === "\"" || char === "'" || char === "`") quote = char;
    out += char;
  }
  return out;
}

// The statements of a source, each on one line, with their first line number.
export function statements(source) {
  const text = stripComments(source);
  const found = [];
  let current = "";
  let line = 1;
  let start = 1;
  let quote = "";
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\n") line += 1;
    if (quote) {
      current += char;
      if (char === "\\") { current += text[index + 1] ?? ""; index += 1; } else if (char === quote) quote = "";
      continue;
    }
    if (char === "\"" || char === "'" || char === "`") quote = char;
    if (char === ";" || char === "{" || char === "}") {
      if (current.trim()) found.push({line: start, depth, text: current.replace(/\s+/g, " ").trim()});
      if (char === "{") depth += 1;
      if (char === "}") depth -= 1;
      current = "";
      start = line;
      continue;
    }
    if (!current.trim()) start = line;
    current += char;
  }
  if (current.trim()) found.push({line: start, depth, text: current.replace(/\s+/g, " ").trim()});
  return found;
}

// Problems in one file's source: statements that compare shown text.
export function textLogicProblems(source) {
  const list = statements(source);
  // Variables assigned from shown text (const label = node.textContent.trim())
  // count as shown text until the block they were assigned in ends.
  const assignment = /^(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*=(?!=)\s*(.*)$/;
  const scoped = list.map(() => new Set());
  list.forEach(({text, depth}, index) => {
    const match = text.match(assignment);
    if (!match || !new RegExp(TAINT).test(match[2]) || /^\s*(?:t|setUiText)\(/.test(match[2])) return;
    for (let next = index + 1; next < list.length && list[next].depth >= depth; next += 1) scoped[next].add(match[1]);
  });
  const fixed = [...checks(SHOWN), ...FIXED];
  return list
    .filter(({text}) => !ALLOWED.some((pattern) => pattern.test(text)))
    .filter(({text}, index) => {
      // An emptiness check reads the same in every language.
      const compared = text.replace(/(?:===|!==|==|!=)\s*(?:""|'')/g, " ");
      if (fixed.some((pattern) => pattern.test(compared))) return true;
      if (!scoped[index].size) return false;
      const names = [...scoped[index]].map((name) => name.replace(/\$/g, "\\$")).join("|");
      return checks(`\\b(?:${names})\\b`).some((pattern) => pattern.test(compared));
    })
    .map(({line, text}) => `${line}: ${text.slice(0, 160)}`);
}

test("no logic compares what a node shows", () => {
  const problems = [];
  for (const name of scripts) {
    for (const problem of textLogicProblems(readFileSync(join(WEBUI, name), "utf8"))) problems.push(`${name}:${problem}`);
  }
  assert.deepEqual(problems, []);
});

test("the checks catch every form of comparing shown text", () => {
  const bad = {
    "folded for a comparison": `const current = String(button.textContent || "").trim().toLowerCase();`,
    "compared on one line": `if (button.textContent === "Enabled") enable();`,
    "old helper": `if (!uiTextIs(title.textContent, "Security")) return;`,
    "translated label": `if (label === t("Shared")) share();`,
    "label attribute searched": `if (badge.getAttribute("aria-label").includes("Active")) return;`,
    "split across lines": `if (\n  badge\n    .textContent\n  === "Enabled"\n) enable();`,
    "through a variable": `const status = badge.textContent.trim();\nrender();\nif (status === "Enabled") enable();`,
    "regular expression test": `if (/^Enabled$/.test(badge.textContent)) enable();`,
    "array includes": `if (["Enabled", "Active"].includes(badge.innerText)) enable();`,
    "switch": `switch (badge.textContent) {\n  case "Enabled": enable(); break;\n}`,
    "title": `if (link.title === "Open") open();`,
    "ariaLabel": `if (button.ariaLabel.startsWith("Close")) close();`,
    "nodeValue": `if (node.nodeValue == "Enabled") enable();`,
    "shown text rewritten (the old .0% rewrite)": `for (const item of nodes) {
  const current = item.textContent;
  const compact = current.replace(/(\\d+)\\.0%/g, "$1%");
  if (compact !== current) item.textContent = compact;
}`,
  };
  for (const [form, source] of Object.entries(bad)) assert.equal(textLogicProblems(source).length, 1, form);
  const good = {
    "data attribute": `const enabled = item ? item.enabled === true : button.dataset.enabled === "true";`,
    "setting text": `badge.textContent = enabled ? t("Enabled") : t("Disabled");`,
    "comment": `// if (badge.textContent === "Enabled") enable();\n/* badge.title === "x" */ run();`,
    "string with slashes": `const url = "https://example.test/a"; if (item.enabled === true) run();`,
    "data title": `const found = items.filter((item) => item.title === query);`,
    "setUiText guard": `function setUiText(node, text) {\n  if (node && node.textContent !== text) node.textContent = text;\n}`,
    "regular expression with quotes": `const pattern = /["']/g; if (item.state === "on") run();`,
  };
  for (const [form, source] of Object.entries(good)) assert.deepEqual(textLogicProblems(source), [], form);
});
