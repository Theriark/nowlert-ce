// Routing Flow route nodes that would read the same ("Zabbix" twice, for
// its HTTP and SMTP routes) name their input, and routes that also share an
// input add their own name, so no two nodes carry the same title.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../../src/webui/routing_flow.js", import.meta.url), "utf8");
const APP = readFileSync(new URL("../../src/webui/app.js", import.meta.url), "utf8");
const ROUTES_SOURCE = readFileSync(new URL("../../src/webui/destination_routes.js", import.meta.url), "utf8");
const ROUTE_DISPLAY_NAME = ROUTES_SOURCE.slice(ROUTES_SOURCE.indexOf("function routeDisplayName("), ROUTES_SOURCE.indexOf("\n}\n", ROUTES_SOURCE.indexOf("function routeDisplayName(")) + 3);

function appFunction(name) {
  const start = APP.indexOf(`\nfunction ${name}(`) + 1;
  assert.notEqual(start, 0, `app.js declares ${name}`);
  return APP.slice(start, APP.indexOf("\n}\n", start) + 3);
}
function functionSource(name) {
  const start = SOURCE.indexOf(`  function ${name}(`);
  assert.notEqual(start, -1, `routing_flow.js declares ${name}`);
  return SOURCE.slice(start, SOURCE.indexOf("\n  }\n", start) + 4);
}

// routeTitles with t() of one catalogue (none for English).
function titlesFor(catalogue = {}) {
  const fill = (text, values) => String(text).replace(/\{(\d+)\}/g, (whole, slot) => (slot in values ? String(values[slot]) : whole));
  const context = vm.createContext({
    t: (text, ...values) => fill(catalogue[text] ?? text, values),
    KNOWN_SOURCE_NAMES: {},
    state: {integrations: [
      {id: "zabbix", name: "Zabbix", sources: ["zabbix"]},
      {id: "semaphore", name: "Semaphore", sources: ["semaphore"]},
      {id: "synology", name: "Synology", sources: ["synology"]},
      {id: "grafana", name: "Grafana", sources: ["grafana"]},
    ]},
  });
  vm.runInContext([
    appFunction("integrationBySource"),
    appFunction("inputLabel"),
    appFunction("sourceName"),
    appFunction("routeSourceDescriptor"),
    ROUTE_DISPLAY_NAME,
    functionSource("routeTitle"),
    functionSource("routeTitles"),
    "this.routeTitles = routeTitles;",
  ].join("\n"), context);
  // The title each node shows; detailsFor gives the whole entry.
  const titles = (routes) => Object.fromEntries([...context.routeTitles(routes)].map(([id, entry]) => [id, entry.label]));
  titles.detailsFor = (routes) => Object.fromEntries(context.routeTitles(routes));
  return titles;
}

const ROUTES = [
  {id: "z1", source: "zabbix", input_type: "http", name: "Zabbix HTTP"},
  {id: "z2", source: "zabbix", input_type: "smtp", name: "Zabbix SMTP"},
  {id: "s1", source: "semaphore", input_type: "http", name: "Semaphore HTTP"},
  {id: "s2", source: "semaphore", input_type: "smtp", name: "Semaphore SMTP"},
  {id: "y1", source: "synology", input_type: "http", name: "Synology HTTP"},
  {id: "y2", source: "synology", input_type: "smtp", name: "Synology SMTP"},
  {id: "g1", source: "grafana", input_type: "http", name: "Grafana HTTP"},
  {id: "f1", source: "*", input_type: "http", name: "Fallback HTTP"},
];

test("integrations with two inputs name the input on their nodes", () => {
  const titles = titlesFor()(ROUTES);
  assert.deepEqual(titles, {
    z1: "Zabbix (HTTP)", z2: "Zabbix (SMTP)",
    s1: "Semaphore (HTTP)", s2: "Semaphore (SMTP)",
    y1: "Synology (HTTP)", y2: "Synology (SMTP)",
    // A name that appears once stays as it is.
    g1: "Grafana",
    f1: "Fallback (HTTP)",
  });
  assert.equal(new Set(Object.values(titles)).size, ROUTES.length, "no two titles match");
});

test("routes of one integration and input add their own name", () => {
  const titles = titlesFor()([
    {id: "a", source: "grafana", input_type: "http", name: "Operations"},
    {id: "b", source: "grafana", input_type: "http", name: "Storage"},
    {id: "c", source: "grafana", input_type: "smtp", name: "Mail"},
  ]);
  assert.deepEqual(titles, {a: "Grafana (HTTP): Operations", b: "Grafana (HTTP): Storage", c: "Grafana (SMTP)"});
});

test("the input wording follows the installation language", () => {
  const de = JSON.parse(readFileSync(new URL("../../src/webui/i18n/de.json", import.meta.url), "utf8"));
  const titles = titlesFor(de)(ROUTES.slice(0, 2));
  assert.equal(titles.z1, `Zabbix (${de.HTTP ?? "HTTP"})`);
  assert.equal(titles.z2, `Zabbix (${de.SMTP ?? "SMTP"})`);
});

test("the built-in Email Alerts route is named in the installation language", () => {
  const de = JSON.parse(readFileSync(new URL("../../src/webui/i18n/de.json", import.meta.url), "utf8"));
  const titles = titlesFor(de)([
    {id: "e1", source: "email", input_type: "email", name: "Email Alerts", display_name: "Email Alerts"},
    {id: "e2", source: "email", input_type: "email", name: "Email Alerts (2)", display_name: "Email Alerts (2)"},
  ]);
  assert.ok(!Object.values(titles).some((title) => title.includes("Email Alerts")), JSON.stringify(titles));
  assert.ok(titles.e1.endsWith(`: ${de["Email Alerts"]}`), titles.e1);
  assert.ok(titles.e2.endsWith(`: ${de["Email Alerts"]} (2)`), titles.e2);
});

test("a title that already holds the route's name says so, so the node gives the name once", () => {
  const details = titlesFor().detailsFor([
    {id: "a", source: "grafana", input_type: "http", name: "Operations"},
    {id: "b", source: "grafana", input_type: "http", name: "Storage"},
    {id: "c", source: "grafana", input_type: "smtp", name: "Mail"},
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), {
    a: {label: "Grafana (HTTP): Operations", plain: {label: "Grafana (HTTP)"}, named: true},
    b: {label: "Grafana (HTTP): Storage", plain: {label: "Grafana (HTTP)"}, named: true},
    c: {label: "Grafana (SMTP)", plain: {label: "Grafana (SMTP)"}, named: false},
  });
});

// The node: the label once in the title; the small name line only when the
// title does not already hold the name; the accessible label names it once.
test("the route node gives the route's name once", () => {
  const start = SOURCE.indexOf("    const titles = routeTitles(ordered.routeOrder);");
  const loop = SOURCE.slice(start, SOURCE.indexOf("\n    }\n", start));
  assert.match(loop, /const name = \(typeof routeDisplayName === "function" \? routeDisplayName\(r\) : r\.name\);/);
  assert.match(loop, /createNode\("route", r\.id, t\("\{0\}: \{1\}\. View details", plain\.label, name\)\)/);
  assert.match(loop, /if \(!named\) text\.append\(userData\(el\("small", "", name\)\)\)/);
});
