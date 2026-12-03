// Round-11 WebUI lows that need no browser: the backup overview cache and
// the page language (F9), the empty destination title (F10), the filter save
// and destination filtering messages (Test Engineer L-2), the export download
// (F11) and values translated twice (F12).
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (name) => readFileSync(new URL(`../../src/webui/${name}`, import.meta.url), "utf8");

// The source of a function declared in a file, from its declaration to the
// closing brace at the same indentation.
function functionSource(source, name) {
  const match = source.match(new RegExp(`^( *)(?:async )?function ${name}\\(`, "m"));
  assert.ok(match, `${name} is declared`);
  const start = match.index;
  const end = source.indexOf(`\n${match[1]}}\n`, start);
  return source.slice(start, end + match[1].length + 2);
}
const fill = (text, values) => String(text).replace(/\{(\d+)\}/g, (whole, slot) => (slot in values ? String(values[slot]) : whole));

test("the backup overview cache is not restored in another language", () => {
  const source = read("qa_patch.js");
  const constants = source.slice(source.indexOf("const QA_BACKUP_OVERVIEW_CACHE_KEY"), source.indexOf("];", source.indexOf("const QA_BACKUP_OVERVIEW_IDS")) + 2);
  const nodes = new Map();
  const storage = new Map();
  const context = vm.createContext({
    window: {
      nowlertCatalogueLanguage: "de",
      sessionStorage: {getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value))},
    },
    state: {user: {id: "u1", role: "admin"}, workspaceLoadedAt: 1},
    isAdmin: () => true,
    byId: (id) => {
      if (!nodes.has(id)) nodes.set(id, {textContent: `${id} de`, classList: {contains: () => false, toggle() {}}});
      return nodes.get(id);
    },
  });
  vm.runInContext([
    constants,
    ...["qaBackupOverviewCacheKey", "qaBackupOverviewLanguage", "qaBackupOverviewSnapshot", "qaSaveBackupOverviewCache", "qaRestoreBackupOverviewCache"]
      .map((name) => functionSource(source, name)),
    "this.save = qaSaveBackupOverviewCache; this.restore = qaRestoreBackupOverviewCache;",
  ].join("\n"), context);
  const session = {user: {id: "u1", role: "admin"}};
  context.save();
  assert.equal(context.restore(session), true, "the same language restores the cache");
  context.window.nowlertCatalogueLanguage = "fr";
  for (const node of nodes.values()) node.textContent = "fr";
  assert.equal(context.restore(session), false, "another language skips it");
  assert.ok([...nodes.values()].every((node) => node.textContent === "fr"), "no German text is put back");
});

test("an empty destination name gives the dialog title Edit destination", () => {
  const source = read("destination_editor_fix.js");
  const catalogue = JSON.parse(read("i18n/de.json"));
  const fields = {"destination-dialog-title": {textContent: ""}, "destination-id": {value: "d1"}, "destination-name": {value: "  "}};
  const context = vm.createContext({
    document: {getElementById: (id) => fields[id] || null},
    t: (text, ...values) => fill(catalogue[text] ?? text, values),
    setUiText: (node, text) => { node.textContent = text; },
  });
  vm.runInContext(`${functionSource(source, "normalizeDestinationTitle")}\nthis.run = normalizeDestinationTitle;`, context);
  context.run();
  assert.equal(fields["destination-dialog-title"].textContent, catalogue["Edit destination"]);
  fields["destination-name"].value = "Ops";
  context.run();
  assert.equal(fields["destination-dialog-title"].textContent, fill(catalogue["Edit {0}"], ["Ops"]));
});

test("the filter save message follows the saved state", () => {
  const context = vm.createContext({t: (text, ...values) => fill(text, values), formatNumber: (value) => new Intl.NumberFormat("en-GB").format(Number(value))});
  vm.runInContext(`${functionSource(read("filtering.js"), "filterSavedMessage")}\nthis.message = filterSavedMessage;`, context);
  assert.equal(context.message({filter_enabled: true, configured: true}, true), "Filter saved and enabled.");
  // Destination filtering is off: the list shows the filter as disabled.
  assert.equal(context.message({filter_enabled: true, configured: true}, false), "Filter saved. It takes effect when destination filtering is enabled.");
  assert.equal(context.message({filter_enabled: false, configured: true}, true), "Filter saved but disabled.");
  assert.equal(context.message({filter_enabled: false, configured: false}, true), "No filter configured; all notifications are allowed.");
});

test("the destination filtering message says which integration filters are active", () => {
  const context = vm.createContext({t: (text, ...values) => fill(text, values), formatNumber: (value) => new Intl.NumberFormat("en-GB").format(Number(value))});
  vm.runInContext(`${functionSource(read("filtering_ownership_sync.js"), "destinationFilteringMessage")}\nthis.message = destinationFilteringMessage;`, context);
  assert.equal(context.message(true, 1), "Destination filtering enabled. Active integration filters: 1.");
  assert.equal(context.message(true, 0), "Destination filtering enabled. Integration filters remain off until you enable them.");
  assert.equal(context.message(false, 0), "Destination filtering disabled; all integration filters were turned off.");
});

test("the export download keeps its object URL until the click has started", () => {
  const source = read("app.js");
  const download = functionSource(source, "downloadDocument");
  assert.match(download, /setTimeout\(\(\) => URL\.revokeObjectURL\(url\), 0\)/);
  assert.doesNotMatch(download.replace(/setTimeout\(\(\) => URL\.revokeObjectURL\(url\), 0\)/, ""), /revokeObjectURL/);
  assert.match(functionSource(source, "exportPlatform"), /typeof documentValue !== "object"/);
});

test("values that are already translated are not passed through t() again", () => {
  const app = read("app.js");
  assert.ok(!app.includes("t(failure.message)"));
  assert.ok(!app.includes("t(deliveryErrorText("));
  assert.ok(!read("page_headers.js").includes("t(auditActionLabel("));
  assert.ok(!read("email_alerts.js").includes("t(capitalize("));
});
