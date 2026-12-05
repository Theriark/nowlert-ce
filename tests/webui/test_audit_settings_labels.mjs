// Every platform setting the server can change appears in the Audit log as
// "platform:<key>"; each one needs a readable label translated in every
// language.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...parts) => readFileSync(join(ROOT, ...parts), "utf8");

function labelMap() {
  const source = read("src", "webui", "app.js");
  const match = source.match(/const AUDIT_SETTINGS_RESOURCE_LABELS = (\{[\s\S]*?\});/);
  assert.ok(match, "app.js defines AUDIT_SETTINGS_RESOURCE_LABELS");
  return vm.runInNewContext(`(${match[1]})`, {t: (text) => text});
}

test("every platform setting the server writes has an Audit log label", () => {
  const settings = read("src", "storage", "settings.py");
  const written = [...settings.matchAll(/namespace == "platform" and key == "([a-z_]+)"/g)].map((match) => `platform:${match[1]}`);
  assert.ok(written.length >= 3, "the settings store validates platform keys");
  assert.deepEqual(Object.keys(labelMap()).sort(), [...new Set(written)].sort());
});

test("the Audit log settings labels are translated in every language", () => {
  const labels = Object.values(labelMap());
  const source = JSON.parse(read("src", "webui", "i18n", "source.json"));
  for (const label of labels) assert.ok(source.includes(label), `"${label}" is an interface string`);
  const dir = join(ROOT, "src", "webui", "i18n");
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".json") && name !== "source.json")) {
    const catalogue = JSON.parse(readFileSync(join(dir, file), "utf8"));
    for (const label of labels) {
      assert.ok(catalogue[label] && catalogue[label] !== label, `${file} translates "${label}"`);
    }
  }
});

test("the Audit log shows the readable label with the raw ID under it", () => {
  const context = {t: (text) => text, AUDIT_RESOURCE_LABELS: {settings: "Settings"}, friendlyName: (value) => String(value)};
  const source = read("src", "webui", "app.js");
  const start = source.indexOf("const AUDIT_SETTINGS_RESOURCE_LABELS");
  const end = source.indexOf("\n}\n", source.indexOf("function auditResourceTitle")) + 2;
  const label = source.slice(source.indexOf("function auditResourceLabel"), source.indexOf("\n}\n", source.indexOf("function auditResourceLabel")) + 2);
  vm.runInNewContext(`${label}\n${source.slice(start, end)}\nthis.title = auditResourceTitle;`, context);
  assert.equal(context.title({resource_type: "settings", resource_id: "platform:regional"}), "Regional settings");
  assert.equal(context.title({resource_type: "settings", resource_id: "integration:unifi"}), "Settings");
  const row = read("src", "webui", "page_headers.js");
  assert.match(row, /auditResourceTitle\(item\)/);
  // The settings ID is shown whole ("platform:housekeeping" has 21 characters);
  // a destination's name comes first when the event carries it (O-13).
  assert.match(row, /item\.resource_id \? shortAuditId\(item\.resource_id, String\(item\.resource_id\)\.startsWith\("platform:"\) \? 32 : 16\)/);
  assert.match(row, /item\.details\?\.destination/);
});
