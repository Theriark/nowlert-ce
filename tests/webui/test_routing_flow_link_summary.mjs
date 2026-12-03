// The Routing Flow link dialog words each link policy with policySummary.
// Link policies now carry the field vocabulary (fields), so enum values are
// translated with the partial-label convention, as on the filter card; no
// raw enum value (warn, warning) is shown on its own.
import assert from "node:assert/strict";
import test from "node:test";
import {GERMAN, summaryFor} from "./policy_summary_cli.mjs";

// A link policy as routing_flow.py sends it for a Prometheus route.
function linkPolicy(values, action = "block") {
  return {
    source: "prometheus",
    name: "Prometheus",
    restricted: false,
    configured: true,
    enabled: true,
    policy_rules: [{action, conditions: {severity: values}}],
    rules: {},
    legacy_clauses: [],
    labels: {severity: "Severity"},
    fields: [{
      key: "severity",
      label: "Severity",
      kind: "enum",
      values: ["info", "information", "notice", "warning", "warn", "error", "critical", "fatal", "emergency"],
    }],
  };
}

test("the link summary in English shows translated labels for full and partial rules", () => {
  const summary = summaryFor();
  assert.equal(summary(linkPolicy(["warn"])), "Block: Severity: Warning (warn)");
  assert.equal(summary(linkPolicy(["warn", "warning"])), "Block: Severity: Warning");
  assert.equal(summary(linkPolicy(["critical", "warn"], "allow")), "Allow: Severity: Critical, Warning (warn)");
});

test("the link summary in German translates labels and keeps only the partial values raw", () => {
  const summary = summaryFor(GERMAN);
  const partial = summary(linkPolicy(["warn"]));
  const full = summary(linkPolicy(["warn", "warning"]));
  assert.ok(partial.includes(`${GERMAN.Warning} (warn)`), partial);
  assert.ok(full.includes(GERMAN.Warning) && !full.includes("warn,") && !/\bwarning\b/.test(full), full);
  assert.ok(partial.startsWith(`${GERMAN.Block}:`), partial);
  assert.ok(partial.includes(`${GERMAN.Severity}:`), partial);
});

test("without fields (the old payload) the raw values were shown", () => {
  // Documents the defect this fixes: the same rule without the vocabulary.
  const summary = summaryFor();
  const {fields, ...withoutFields} = linkPolicy(["warn", "warning"]);
  assert.ok(fields.length);
  assert.equal(summary(withoutFields), "Block: Severity: warn, warning");
});
