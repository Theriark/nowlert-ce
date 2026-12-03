// The Routing Flow filter card groups a filter's values by field. A filter
// saved before per-rule policies (policy_rules empty, legacy clauses only) is
// read from its "Label: value" clause text; this used to throw a
// ReferenceError and stop the Routing Flow cards and filter dialog drawing.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../../src/webui/routing_flow.js", import.meta.url), "utf8");
const APP = readFileSync(new URL("../../src/webui/app.js", import.meta.url), "utf8");

// A top-level function of app.js, from its declaration to its closing brace.
function appFunction(name) {
  const start = APP.indexOf(`\nfunction ${name}(`) + 1;
  assert.notEqual(start, 0, `app.js declares ${name}`);
  return APP.slice(start, APP.indexOf("\n}\n", start) + 3);
}
const VOCABULARY = APP.slice(APP.indexOf("const VOCABULARY_LABELS = {"), APP.indexOf("};", APP.indexOf("const VOCABULARY_LABELS = {")) + 2);

// The source of one of the page's functions, from its declaration to the
// closing brace at the same indentation.
function functionSource(name) {
  const start = SOURCE.indexOf(`  function ${name}(`);
  assert.notEqual(start, -1, `routing_flow.js declares ${name}`);
  const end = SOURCE.indexOf("\n  }\n", start);
  return SOURCE.slice(start, end + 4);
}

// The constant's declaration up to its closing brace.
function constantSource(name) {
  const start = SOURCE.indexOf(`  const ${name} = {`);
  assert.notEqual(start, -1, `routing_flow.js declares ${name}`);
  return SOURCE.slice(start, SOURCE.indexOf("\n  };\n", start) + 5);
}

// filterCardDescriptor with t() and translatable() of one catalogue (none for
// English, where every text stays as it is).
function descriptorFor(catalogue = null) {
  const fill = (text, values) => String(text).replace(/\{(\d+)\}/g, (whole, slot) => (slot in values ? String(values[slot]) : whole));
  const context = vm.createContext({
    t: (text, ...values) => fill(catalogue?.[text] ?? text, values),
    translatable: (text) => !catalogue || Object.hasOwn(catalogue, text),
  });
  vm.runInContext([
    VOCABULARY,
    appFunction("capitalizeText"),
    appFunction("capitalize"),
    appFunction("enumValueLabels"),
    constantSource("LEGACY_FIELD_LABELS"),
    functionSource("policyFieldName"),
    functionSource("policyValueText"),
    functionSource("policyValueTexts"),
    functionSource("policyFieldLabel"),
    functionSource("fieldLabelText"),
    functionSource("policySummary"),
    functionSource("filterCardDescriptor"),
    "this.filterCardDescriptor = filterCardDescriptor; this.policySummary = policySummary;",
  ].join("\n"), context);
  const describe = context.filterCardDescriptor;
  describe.summary = context.policySummary;
  return describe;
}
const context = {filterCardDescriptor: descriptorFor()};
const GERMAN = JSON.parse(readFileSync(new URL("../../src/webui/i18n/de.json", import.meta.url), "utf8"));
const plain = (value) => JSON.parse(JSON.stringify(value));

test("a legacy filter whose value holds \": \" is grouped without an error", () => {
  const filter = {
    policies: [{
      configured: true,
      filter_enabled: true,
      restricted: false,
      policy_rules: [],
      rules: {},
      legacy_clauses: [{message: ["error: disk", "Severity: high"]}],
      labels: {severity: "Severity", message: "Message"},
    }],
  };
  let descriptor;
  assert.doesNotThrow(() => { descriptor = context.filterCardDescriptor(filter); });
  const groups = Object.fromEntries(plain(descriptor.groups).map((group) => [group.label, group.values]));
  assert.deepEqual(groups, {Message: ["error: disk"], Severity: ["high"]});
  assert.equal(descriptor.title, "Message (1) · Severity (1)");
});

test("the unused filterRuleTags helper is gone", () => {
  assert.ok(!SOURCE.includes("function filterRuleTags("));
});

// The Routing Flow filters payload carries the integration's field vocabulary
// (policy.fields, the labels the filter editor shows) and no policy.labels.
const VOCABULARY_FILTER = {
  policies: [{
    source: "grafana",
    configured: true,
    filter_enabled: true,
    restricted: false,
    fields: [
      {key: "severity", label: "Severity", kind: "enum", values: ["critical", "high"]},
      {key: "alert_name", label: "Alert name", kind: "text", values: []},
    ],
    rules: {},
    legacy_clauses: [],
    policy_rules: [{conditions: {alert_name: ["Disk full"], severity: ["high"]}}],
  }],
};

test("filter card field names come from the field vocabulary in English", () => {
  const descriptor = context.filterCardDescriptor(VOCABULARY_FILTER);
  assert.equal(descriptor.title, "Alert name (1) · Severity (1)");
  assert.deepEqual(plain(descriptor.groups).map((group) => group.values), [["Disk full"], ["High"]]);
});

test("filter card field names and enum values are translated in German and typed values are not", () => {
  const descriptor = descriptorFor(GERMAN)(VOCABULARY_FILTER);
  assert.equal(descriptor.title, `${GERMAN["Alert name"]} (1) · ${GERMAN.Severity} (1)`);
  assert.deepEqual(plain(descriptor.groups).map((group) => group.values), [["Disk full"], [GERMAN.High]]);
});

test("a legacy clause \"Label: value\" is grouped by a vocabulary label too", () => {
  const filter = structuredClone(VOCABULARY_FILTER);
  Object.assign(filter.policies[0], {policy_rules: [], legacy_clauses: [{alert_name: ["Severity: high", "error: disk"]}]});
  const groups = Object.fromEntries(plain(context.filterCardDescriptor(filter).groups).map((group) => [group.label, group.values]));
  assert.deepEqual(groups, {Severity: ["high"], "Alert name": ["error: disk"]});
});

// #726 Test Engineer V-2: Prometheus sends both "warn" and "warning" (both
// "Warning"). A rule with only one of them matches only that spelling, so the
// card and the summary name it ("Warning (warn)"); a rule with both shows
// "Warning".
function warningFilter(saved) {
  return {
    policies: [{
      source: "prometheus",
      configured: true,
      filter_enabled: true,
      restricted: false,
      fields: [{key: "severity", label: "Severity", kind: "enum", values: ["critical", "warning", "warn", "info"]}],
      rules: {},
      legacy_clauses: [],
      policy_rules: [{action: "block", conditions: {severity: saved}}],
    }],
  };
}

test("a partly saved Warning shows its value on the card and in the summary; a full one does not", () => {
  const describe = descriptorFor();
  const values = (saved) => plain(describe(warningFilter(saved)).groups)[0].values;
  assert.deepEqual(values(["warn"]), ["Warning (warn)"]);
  assert.deepEqual(values(["warning"]), ["Warning (warning)"]);
  assert.deepEqual(values(["warning", "warn"]), ["Warning"]);
  assert.deepEqual(values(["critical", "warn"]), ["Critical", "Warning (warn)"]);
  assert.equal(describe.summary(warningFilter(["warn"]).policies[0]), "Block: Severity: Warning (warn)");
  assert.equal(describe.summary(warningFilter(["warn", "warning"]).policies[0]), "Block: Severity: Warning");
});

test("a partly saved Warning is named in German too", () => {
  const describe = descriptorFor(GERMAN);
  const values = (saved) => plain(describe(warningFilter(saved)).groups)[0].values;
  assert.deepEqual(values(["warn"]), [`${GERMAN.Warning} (warn)`]);
  assert.deepEqual(values(["warn", "warning"]), [GERMAN.Warning]);
});
