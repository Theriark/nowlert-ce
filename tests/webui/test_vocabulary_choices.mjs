// #724 live finding V-1: values with the same label are one Filtering
// choice. Prometheus, Proxmox, Synology and Home Assistant send both "warn"
// and "warning", which are both "Warning"; the editor shows one "Warning"
// (German "Warnung") checkbox. #726 review F1: a saved rule with only one of
// them loads the choice indeterminate (partial) and saves that one value back;
// clicking it checks it and saves both; a rule with both loads checked.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (name) => readFileSync(new URL(`../../src/webui/${name}`, import.meta.url), "utf8");

// The source of a function declared in a file, from its declaration to the
// closing brace at the same indentation.
function functionSource(source, name) {
  const match = source.match(new RegExp(`^( *)function ${name}\\(`, "m"));
  assert.ok(match, `${name} is declared`);
  const end = source.indexOf(`\n${match[1]}}\n`, match.index);
  return source.slice(match.index, end + match[1].length + 2);
}

function context(language) {
  const app = read("app.js");
  const labels = app.slice(app.indexOf("const VOCABULARY_LABELS = {"), app.indexOf("};", app.indexOf("const VOCABULARY_LABELS = {")) + 2);
  const catalogue = language === "en" ? {} : JSON.parse(read(`i18n/${language}.json`));
  const filtering = read("filtering.js");
  const sandbox = vm.createContext({t: (text) => catalogue[text] || text});
  vm.runInContext([
    labels,
    functionSource(app, "capitalizeText"),
    "function capitalize(value) { return t(capitalizeText(value)); }",
    ...["enumChoices", "storedChoiceValues", "enumChoiceValues", "enumChoicePartial"].map((name) => functionSource(filtering, name)),
    "this.api = {enumChoices, storedChoiceValues, enumChoiceValues, enumChoicePartial};",
  ].join("\n"), sandbox);
  return sandbox.api;
}

const PROMETHEUS = ["critical", "warning", "warn", "info", "information", "unknown"];

// What renderEnumFields puts on a checkbox, and what editorRules saves from
// it. A click on a checkbox clears indeterminate and toggles checked, as a
// browser does.
function roundTrip(api, saved, clicks = 0) {
  const current = new Set(saved.map((value) => value.toLowerCase()));
  const choice = api.enumChoices(PROMETHEUS).find((item) => item.values.includes("warn"));
  const stored = api.storedChoiceValues(choice, current);
  const partial = api.enumChoicePartial(choice, stored);
  const input = {
    dataset: {filterValues: JSON.stringify(choice.values), filterStored: JSON.stringify(stored)},
    checked: stored.length > 0 && !partial,
    indeterminate: partial,
  };
  const loaded = input.indeterminate ? "partial" : input.checked ? "checked" : "unchecked";
  for (let click = 0; click < clicks; click += 1) {
    input.checked = input.indeterminate ? true : !input.checked;
    input.indeterminate = false;
  }
  const saved_ = input.checked || input.indeterminate ? [...api.enumChoiceValues(input)] : [];
  return {loaded, saved: saved_};
}

test("warn and warning are one Warning choice in English and German", () => {
  for (const [language, label] of [["en", "Warning"], ["de", "Warnung"]]) {
    const choices = context(language).enumChoices(PROMETHEUS);
    const labels = choices.map((choice) => choice.label);
    assert.equal(new Set(labels).size, labels.length, `${language}: no label twice (${labels.join(", ")})`);
    assert.deepEqual([...choices.find((choice) => choice.label === label).values], ["warning", "warn"]);
    assert.equal(choices.length, PROMETHEUS.length - 1);
  }
});

test("a saved rule with only warn or only warning loads partial and saves that value; clicking saves both", () => {
  const api = context("en");
  assert.deepEqual(roundTrip(api, ["warn"]), {loaded: "partial", saved: ["warn"]});
  assert.deepEqual(roundTrip(api, ["warning"]), {loaded: "partial", saved: ["warning"]});
  assert.deepEqual(roundTrip(api, ["warn"], 1), {loaded: "partial", saved: ["warning", "warn"]});
  assert.deepEqual(roundTrip(api, ["warn"], 2), {loaded: "partial", saved: []});
  // Both saved: checked, saves both; a click removes both.
  assert.deepEqual(roundTrip(api, ["WARN", "Warning"]), {loaded: "checked", saved: ["warning", "warn"]});
  assert.deepEqual(roundTrip(api, ["warn", "warning"], 1), {loaded: "checked", saved: []});
  // Not saved: unchecked; a click saves both.
  assert.deepEqual(roundTrip(api, ["critical"]), {loaded: "unchecked", saved: []});
  assert.deepEqual(roundTrip(api, ["critical"], 1), {loaded: "unchecked", saved: ["warning", "warn"]});
});

test("a partial choice says which value it matches, in every catalogue", () => {
  const filtering = read("filtering.js");
  const render = functionSource(filtering, "renderEnumFields");
  assert.match(render, /input\.indeterminate = partial;/);
  assert.match(render, /t\("Matches \{0\} only", stored\.join\(", "\)\)/);
  for (const code of ["cs", "da", "de", "el", "es", "fi", "fr", "it", "ja", "nb", "nl", "pl", "pt", "ro", "ru", "sv", "tr", "uk", "zh"]) {
    const text = JSON.parse(read(`i18n/${code}.json`))["Matches {0} only"];
    assert.ok(text && text.includes("{0}"), `${code} translates "Matches {0} only"`);
  }
});

test("the editor saves through the choice values, not the checkbox value", () => {
  const filtering = read("filtering.js");
  assert.match(functionSource(filtering, "editorRules"), /input\.checked \|\| input\.indeterminate\)\.flatMap\(enumChoiceValues\)/);
  assert.match(functionSource(filtering, "renderEnumFields"), /enumChoices\(field\.values\)/);
});

// #726 Test Engineer V-2: the Filtering overview chip of a rule with only
// "warn" (or only "warning") says so in its text, title and aria label
// ("Warning (warn)"); a rule with both shows "Warning".
function chipsFor(rules, language = "en") {
  const app = read("app.js");
  const filtering = read("filtering.js");
  const catalogue = language === "en" ? {} : JSON.parse(read(`i18n/${language}.json`));
  const fill = (text, values) => String(text).replace(/\{(\d+)\}/g, (whole, slot) => (slot in values ? String(values[slot]) : whole));
  const element = (tag, options = {}) => ({tag, children: [], ...options, append(...nodes) { this.children.push(...nodes); }});
  const sandbox = vm.createContext({t: (text, ...values) => fill(catalogue[text] ?? text, values), element, friendlyName: String});
  const legacy = filtering.slice(filtering.indexOf("const LEGACY_FILTER_LABELS = {"), filtering.indexOf("};", filtering.indexOf("const LEGACY_FILTER_LABELS = {")) + 2);
  vm.runInContext([
    app.slice(app.indexOf("const VOCABULARY_LABELS = {"), app.indexOf("};", app.indexOf("const VOCABULARY_LABELS = {")) + 2),
    functionSource(app, "capitalizeText"),
    functionSource(app, "capitalize"),
    functionSource(app, "enumValueLabels"),
    legacy,
    ...["filterFieldDescriptor", "filterFieldLabel", "filterSummaryClauses", "ruleValueText", "compactRuleChips"].map((name) => functionSource(filtering, name)),
    "this.compactRuleChips = compactRuleChips;",
  ].join("\n"), sandbox);
  const integration = {fields: [{key: "severity", label: "Severity", kind: "enum", values: PROMETHEUS}], rules, legacy_clauses: []};
  return sandbox.compactRuleChips(integration).children.map((chip) => ({text: chip.text, title: chip.title, aria: chip.attributes["aria-label"]}));
}

test("a partly saved Warning chip names its value in text, title and aria label", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(chipsFor({severity: ["warn"]}))), [{text: "Warning (warn)", title: "Warning (warn)", aria: "Severity: Warning (warn)"}]);
  assert.deepEqual(JSON.parse(JSON.stringify(chipsFor({severity: ["warning"]}))), [{text: "Warning (warning)", title: "Warning (warning)", aria: "Severity: Warning (warning)"}]);
  assert.deepEqual(JSON.parse(JSON.stringify(chipsFor({severity: ["warning", "warn", "critical"]}))), [
    {text: "Warning", title: "Warning, Critical", aria: "Severity: Warning"},
    {text: "Critical", title: "Warning, Critical", aria: "Severity: Critical"},
  ]);
  const german = JSON.parse(read("i18n/de.json"));
  assert.deepEqual(JSON.parse(JSON.stringify(chipsFor({severity: ["warn"]}, "de"))).map((chip) => chip.text), [`${german.Warning} (warn)`]);
});
