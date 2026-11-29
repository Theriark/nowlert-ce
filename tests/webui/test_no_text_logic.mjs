// Logic must read state from data (API objects, data-* attributes, ids,
// classes), never from the words a node shows: those words are translated,
// so a check like `button.textContent === "Enabled"` is wrong in every other
// language. This test fails on such comparisons in the WebUI scripts.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const WEBUI = fileURLToPath(new URL("../../src/webui/", import.meta.url));
const scripts = readdirSync(WEBUI).filter((name) => name.endsWith(".js"));

// What a node shows: textContent, innerText, its label attributes.
const SHOWN = String.raw`(?:\.textContent|\.innerText|getAttribute\(\s*["'](?:aria-label|title|placeholder)["']\s*\))`;
const CHECKS = [
  // shown text compared or searched: node.textContent === "x", .includes(...)
  new RegExp(`${SHOWN}[\\w\\s?.()|"'\`]*?(?:===|!==|==|!=|\\.(?:includes|startsWith|endsWith|match|search|indexOf)\\()`),
  // a comparison whose other side is shown text
  new RegExp(`(?:===|!==|==|!=)\\s*[\\w.?()]*${SHOWN}`),
  // shown text folded for a comparison: String(node.textContent || "").trim().toLowerCase()
  new RegExp(`${SHOWN}[^;]*\\.toLowerCase\\(\\)`),
  // a translated label used in a comparison: label === t("Actions")
  /(?:===|!==|==|!=)\s*t\(/,
  /\bt\([^()]*\)\s*(?:===|!==|==|!=)/,
  // the old helper that compared shown text with English
  /\buiTextIs\(/,
];
// The one place that compares shown text, only to avoid rewriting the same
// text (setUiText in app.js).
const ALLOWED = [/^\s*if \(node && node\.textContent !== text\) node\.textContent = text;$/];

test("no logic compares what a node shows", () => {
  const problems = [];
  for (const name of scripts) {
    readFileSync(join(WEBUI, name), "utf8").split(/\r?\n/).forEach((line, index) => {
      if (/^\s*(\/\/|\*)/.test(line) || ALLOWED.some((pattern) => pattern.test(line))) return;
      if (CHECKS.some((pattern) => pattern.test(line))) problems.push(`${name}:${index + 1}: ${line.trim().slice(0, 140)}`);
    });
  }
  assert.deepEqual(problems, []);
});

test("the checks catch the comparisons that broke the destination cards", () => {
  const bad = [
    `const current = String(button.textContent || "").trim().toLowerCase();`,
    `if (button.textContent === "Enabled") enable();`,
    `if (!uiTextIs(title.textContent, "Security")) return;`,
    `if (label === t("Shared")) share();`,
    `if (badge.getAttribute("aria-label").includes("Active")) return;`,
  ];
  for (const line of bad) assert.ok(CHECKS.some((pattern) => pattern.test(line)), line);
  assert.ok(!CHECKS.some((pattern) => pattern.test(`const enabled = item ? item.enabled === true : button.dataset.enabled === "true";`)));
});
