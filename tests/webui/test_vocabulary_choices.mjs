// #724 live finding V-1: values with the same label are one Filtering
// choice. Prometheus, Proxmox, Synology and Home Assistant send both "warn"
// and "warning", which are both "Warning"; the editor shows one "Warning"
// (German "Warnung") checkbox, and a saved rule with warn, warning or both
// loads checked and saves the same values back.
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
    ...["enumChoices", "storedChoiceValues", "enumChoiceValues"].map((name) => functionSource(filtering, name)),
    "this.api = {enumChoices, storedChoiceValues, enumChoiceValues};",
  ].join("\n"), sandbox);
  return sandbox.api;
}

const PROMETHEUS = ["critical", "warning", "warn", "info", "information", "unknown"];

// What renderEnumFields puts on a checkbox, and what editorRules saves from it.
function roundTrip(api, saved, checked = null) {
  const current = new Set(saved.map((value) => value.toLowerCase()));
  const choice = api.enumChoices(PROMETHEUS).find((item) => item.values.includes("warn"));
  const stored = api.storedChoiceValues(choice, current);
  const input = {dataset: {filterValues: JSON.stringify(choice.values), filterStored: JSON.stringify(stored)}, checked: stored.length > 0};
  if (checked !== null) input.checked = checked;
  return {loaded: stored.length > 0, saved: input.checked ? api.enumChoiceValues(input) : []};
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

test("a saved rule with warn, warning or both loads checked and saves the same values", () => {
  const api = context("en");
  assert.deepEqual(JSON.parse(JSON.stringify(roundTrip(api, ["warn"]))), {loaded: true, saved: ["warn"]});
  assert.deepEqual(JSON.parse(JSON.stringify(roundTrip(api, ["warning"]))), {loaded: true, saved: ["warning"]});
  assert.deepEqual(JSON.parse(JSON.stringify(roundTrip(api, ["WARN", "Warning"]))), {loaded: true, saved: ["warning", "warn"]});
  // Not saved before: unchecked, and checking it saves both values.
  assert.deepEqual(JSON.parse(JSON.stringify(roundTrip(api, ["critical"]))), {loaded: false, saved: []});
  assert.deepEqual(JSON.parse(JSON.stringify(roundTrip(api, ["critical"], true))), {loaded: false, saved: ["warning", "warn"]});
  // Unchecking a saved choice removes all of its values.
  assert.deepEqual(JSON.parse(JSON.stringify(roundTrip(api, ["warn", "warning"], false))), {loaded: true, saved: []});
});

test("the editor saves through the choice values, not the checkbox value", () => {
  const filtering = read("filtering.js");
  assert.match(functionSource(filtering, "editorRules"), /\.flatMap\(enumChoiceValues\)/);
  assert.match(functionSource(filtering, "renderEnumFields"), /enumChoices\(field\.values\)/);
});
