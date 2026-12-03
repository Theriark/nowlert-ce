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
    });
  }
  assert.deepEqual(offenders, []);
  // The Delivery history and Audit log pagers, and the Routing Flow metrics.
  assert.match(read("qa_patch.js"), /t\(" of \{0\} · \{1\} items", totalPages, formatNumber\(total\)\)/);
  assert.match(read("routing_flow.js"), /function metricText\(value\) \{ return value === null \|\| value === undefined \? "—" : formatNumber\(value\); \}/);
});
