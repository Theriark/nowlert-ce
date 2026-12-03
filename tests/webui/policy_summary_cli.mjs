// Prints the Routing Flow policySummary of policies read as JSON from stdin,
// in English and German: {"en": [...], "de": [...]}. Used by the Python test
// tests/test_routing_flow_link_fields.py to word a real server payload with
// the page's own functions.
import {readFileSync} from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../../src/webui/routing_flow.js", import.meta.url), "utf8");
const APP = readFileSync(new URL("../../src/webui/app.js", import.meta.url), "utf8");
const GERMAN = JSON.parse(readFileSync(new URL("../../src/webui/i18n/de.json", import.meta.url), "utf8"));

function appFunction(name) {
  const start = APP.indexOf(`\nfunction ${name}(`) + 1;
  if (!start) throw new Error(`app.js declares no ${name}`);
  return APP.slice(start, APP.indexOf("\n}\n", start) + 3);
}
function pageFunction(name) {
  const start = SOURCE.indexOf(`  function ${name}(`);
  if (start < 0) throw new Error(`routing_flow.js declares no ${name}`);
  return SOURCE.slice(start, SOURCE.indexOf("\n  }\n", start) + 4);
}
function pageConstant(name) {
  const start = SOURCE.indexOf(`  const ${name} = {`);
  return SOURCE.slice(start, SOURCE.indexOf("\n  };\n", start) + 5);
}
const VOCABULARY = APP.slice(
  APP.indexOf("const VOCABULARY_LABELS = {"),
  APP.indexOf("};", APP.indexOf("const VOCABULARY_LABELS = {")) + 2,
);

export function summaryFor(catalogue = null) {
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
    pageConstant("LEGACY_FIELD_LABELS"),
    pageFunction("policyFieldName"),
    pageFunction("policyValueText"),
    pageFunction("policyValueTexts"),
    pageFunction("policyFieldLabel"),
    pageFunction("fieldLabelText"),
    pageFunction("policySummary"),
    "this.policySummary = policySummary;",
  ].join("\n"), context);
  return context.policySummary;
}

export {GERMAN};

// Runs only when the Python test asks for it, so `node --test tests/webui/*.mjs`
// (which loads every .mjs here) never waits on stdin.
if (process.env.NOWLERT_POLICY_SUMMARY_CLI === "1") {
  const policies = JSON.parse(readFileSync(0, "utf8"));
  const english = summaryFor();
  const german = summaryFor(GERMAN);
  process.stdout.write(JSON.stringify({
    en: policies.map((policy) => english(policy)),
    de: policies.map((policy) => german(policy)),
  }));
}
