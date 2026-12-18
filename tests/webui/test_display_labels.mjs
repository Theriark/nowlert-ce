// Labels and counts that must read the same on every page: route names and
// owners in Manage routes, event titles in Delivery history and Recent
// Activity, the Event API token help, and the Dashboard and Routing Flow
// route counts.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {createRequire} from "node:module";
import vm from "node:vm";
import {ENGLISH_I18N, ENGLISH_I18N_SOURCE} from "./english_t.mjs";

const webui = (name) => readFileSync(new URL(`../../src/webui/${name}`, import.meta.url), "utf8");
const app = webui("app.js");
function appFunction(name) {
  const start = app.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} exists`);
  return app.slice(start, app.indexOf("\n}", start) + 2);
}

test("Manage routes shows the display name and whose route it is", () => {
  const require = createRequire(import.meta.url);
  globalThis.t ??= ENGLISH_I18N.t;
  const {routeDisplayName, routeOwnerLabel} = require("../../src/webui/destination_routes.js");
  const user = {id: "u1"};
  // The server's display name drops the number another account's copy forced.
  assert.equal(routeDisplayName({name: "Grafana HTTP (6)", display_name: "Grafana HTTP"}), "Grafana HTTP");
  // An older server sends no display name: the stored name is shown.
  assert.equal(routeDisplayName({name: "Grafana HTTP (6)"}), "Grafana HTTP (6)");
  // A regular user: their own route, and another account's route assigned to
  // their destination, whose username the server leaves out.
  assert.equal(routeOwnerLabel({owned: true, owner_username: ""}, user), "Owner: you");
  assert.equal(routeOwnerLabel({owned: false, owner_username: ""}, user), "Another account");
  // An administrator still sees the owner's username.
  assert.equal(routeOwnerLabel({owned: false, owner_user_id: "u2", owner_username: "operations"}, user), "Owner: operations");
  // Without the owned field, the owner ID decides, as before.
  assert.equal(routeOwnerLabel({owner_user_id: "u1", owner_username: "alice"}, user), "Owner: you");
  assert.equal(routeOwnerLabel({owner_user_id: "u2", owner_username: "operations"}, user), "Owner: operations");
  assert.equal(routeOwnerLabel({}, user), "");
});

test("the built-in Email Alerts route is shown in the interface language; the stored name stays", () => {
  const require = createRequire(import.meta.url);
  const previous = globalThis.t;
  const german = {"Email Alerts": "E-Mail-Alarme"};
  globalThis.t = (text) => german[text] ?? text;
  try {
    const {routeDisplayName} = require("../../src/webui/destination_routes.js");
    const builtIn = {name: "Email Alerts (3)", display_name: "Email Alerts", source: "email", input_type: "email", filters: {}};
    assert.equal(routeDisplayName(builtIn), "E-Mail-Alarme");
    assert.equal(builtIn.name, "Email Alerts (3)");
    // Another account's copy keeps its number.
    assert.equal(routeDisplayName({name: "Email Alerts (2)", display_name: "Email Alerts (2)", source: "email", input_type: "email"}), "E-Mail-Alarme (2)");
    // A route someone named themselves, and the product-named built-ins, are shown as stored.
    assert.equal(routeDisplayName({name: "Email Alerts for finance", source: "email", input_type: "email"}), "Email Alerts for finance");
    assert.equal(routeDisplayName({name: "Email Alerts", source: "email", input_type: "email", filters: {severity: ["critical"]}}), "Email Alerts");
    assert.equal(routeDisplayName({name: "Grafana HTTP", source: "grafana", input_type: "http"}), "Grafana HTTP");
  } finally {
    globalThis.t = previous;
  }
});

test("an event title names the device and each part of the event once", () => {
  const context = vm.createContext({});
  vm.runInContext(`${ENGLISH_I18N_SOURCE}${appFunction("deliveryEventTitle")}`, context);
  const title = (item, separator) => vm.runInContext(`deliveryEventTitle(${JSON.stringify(item)}${separator ? `, ${JSON.stringify(separator)}` : ""})`, context);
  assert.equal(title({device_name: "platform/api", event_name: "platform/api | Deploy to production passed"}), "platform/api | Deploy to production passed");
  assert.equal(title({device_name: "platform/api", event_name: "platform/api | Deploy to production passed"}, " · "), "platform/api · Deploy to production passed");
  assert.equal(title({event_name: "platform/api | platform/api | Deploy to production passed"}), "platform/api | Deploy to production passed");
  assert.equal(title({device_name: "nas-01", event_name: "Disk degraded"}, " · "), "nas-01 · Disk degraded");
  assert.equal(title({title: "Backup finished"}), "Backup finished");
  assert.equal(title({}), "Untitled event");
});

test("a delivery row names its destination when the account can see it", () => {
  const context = vm.createContext({state: {destinations: [{id: "d1", name: "Operations channel"}]}});
  vm.runInContext(appFunction("deliveryDestinationName"), context);
  assert.equal(vm.runInContext(`deliveryDestinationName({destination_id: "d1"})`, context), "Operations channel");
  assert.equal(vm.runInContext(`deliveryDestinationName({destination_id: "gone"})`, context), "");
  assert.equal(vm.runInContext(`deliveryDestinationName({})`, context), "");
});

test("the Event API token help says HTTP webhooks and Redfish need a token, in every language", () => {
  const page = webui("index.html");
  assert.doesNotMatch(page, /do not require these tokens/);
  assert.doesNotMatch(page, /Use this only for an external application/);
  const help = ". HTTP integration webhooks and Redfish subscriptions need a token too, one that allows their integration. SMTP and WebUI sign-in do not use these tokens.";
  const dialog = ", and for an HTTP integration webhook or Redfish subscription: tick its integration under Allowed integrations. The token value is shown once.";
  assert.ok(page.includes(`<code>/api/v2/events</code>${help}</p>`));
  assert.ok(page.includes(`<code>/api/v2/events</code>${dialog}</p>`));
  const codes = readdirSync(new URL("../../src/webui/i18n/", import.meta.url)).filter((name) => /^[a-z]{2}\.json$/.test(name));
  assert.equal(codes.length, 19);
  for (const file of codes) {
    const catalogue = JSON.parse(webui(`i18n/${file}`));
    for (const key of [help, dialog]) {
      assert.ok(catalogue[key] && catalogue[key] !== key, `${file}: ${key.slice(0, 30)}`);
      assert.ok(catalogue[key].includes("Redfish"), `${file} names Redfish`);
    }
  }
  // The empty token list and the page description say so too.
  assert.doesNotMatch(app, /only for an external application/);
  assert.match(app, /t\("Issue a source-scoped token for an external application that posts to \/api\/v2\/events, or for an HTTP integration webhook or Redfish subscription\."\)/);
  assert.match(webui("page_headers.js"), /tokens: t\("Allow external applications, HTTP integration webhooks and Redfish subscriptions to submit events\."\)/);
  // The guide says the same.
  const guide = readFileSync(new URL("../../docs/webui.md", import.meta.url), "utf8");
  assert.match(guide, /HTTP integration webhooks and Redfish subscriptions\nneed one too/);
  assert.doesNotMatch(guide, /not required for SMTP, dedicated vendor webhook/);
});

test("the Dashboard and Routing Flow say which route count they show", () => {
  // The Dashboard counts each enabled route once; a Routing Flow destination
  // card counts the routes assigned to it.
  assert.match(webui("operations_acceptance.js"), /setUiText\(routeNote, t\("Enabled routes, each counted once"\)\)/);
  assert.match(webui("routing_flow.js"), /countText\("Enabled · \{0\} route assigned\|Enabled · \{0\} routes assigned", assigned\)/);
  // The Workspace Summary counts integration filters turned on, as Filtering does.
  assert.match(webui("operations_dashboard.js"), /<span>Integration Filters<\/span><strong id="ops-config-filters">—<\/strong><small>Turned on for an integration<\/small>/);
});

test("the delete confirmations name the snapshot and the token", () => {
  const start = app.indexOf('} else if (action === "delete-backup") {');
  const backup = app.slice(start, app.indexOf("} else if", start + 10));
  assert.match(backup, /t\("This permanently deletes the local recovery snapshot of \{0\} \(\{1\}\)\. It cannot be restored after deletion\.", recoverySnapshotTime\(id\), backupShortId\(id\)\)/);
  const tokenStart = app.indexOf('} else if (action === "delete-token") {');
  const token = app.slice(tokenStart, app.indexOf("} else if", tokenStart + 10));
  assert.match(token, /t\("The token “\{0\}” stops working immediately and cannot be recovered\.", token\.name\)/);
});
