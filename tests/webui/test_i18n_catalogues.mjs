import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import vm from "node:vm";

import {extract} from "../../tools/i18n_extract.mjs";
import {PLURAL_FORMS, PLURAL_LOCALES, catalogueProblems, isPluralKey, offeredCatalogues, readSource, sourceProblems} from "../../tools/i18n_check.mjs";

const webui = (name) => new URL(`../../src/webui/${name}`, import.meta.url);
const appSource = readFileSync(webui("app.js"), "utf8");
const source = readSource();
const catalogue = (code) => JSON.parse(readFileSync(webui(`i18n/${code}.json`), "utf8"));

test("the source list holds every English interface string of the scripts and the page", () => {
  // A new English string in a script or in index.html that is not in
  // source.json (and so not in the catalogues) fails here. Regenerate with
  // node tools/i18n_extract.mjs --write and translate it in every catalogue.
  const current = extract();
  const listed = new Set(source);
  const known = new Set(current);
  assert.deepEqual(current.filter((text) => !listed.has(text)), [], "strings missing from source.json");
  assert.deepEqual(source.filter((text) => !known.has(text)), [], "strings in source.json that the WebUI no longer has");
});

test("every language the picker offers has a complete catalogue", () => {
  const offered = offeredCatalogues();
  assert.equal(offered.length, 19);
  const codes = (text, marker, end) => [...text.split(marker, 2)[1].split(end, 1)[0].matchAll(/"([a-z]{2})"/g)]
    .map((match) => match[1])
    .sort();
  assert.deepEqual(codes(appSource, "const CATALOGUE_CODES", "]);"), offered);
  const service = readFileSync(new URL("../../src/webui/service.py", import.meta.url), "utf8");
  assert.deepEqual(codes(service, "CATALOGUE_CODES = (", ")"), offered);
  for (const code of offered) {
    assert.deepEqual(catalogueProblems(source, catalogue(code), code), [], `${code}.json`);
  }
});

test("the checker reports a missing key and a changed placeholder", () => {
  const sample = ["Save", "User {0} created."];
  assert.deepEqual(catalogueProblems(sample, {Save: "Guardar", "User {0} created.": "Utilizador {0} criado."}), []);
  assert.deepEqual(catalogueProblems(sample, {Save: "Guardar"}), ["missing: User {0} created."]);
  assert.deepEqual(
    catalogueProblems(sample, {Save: "Guardar", "User {0} created.": "Utilizador criado."}),
    ["placeholders differ: User {0} created. -> Utilizador criado."],
  );
});

// The translation functions of app.js with a catalogue on the page.
function engine(data) {
  const start = appSource.indexOf("const I18N_CATALOGUE = ");
  const end = appSource.indexOf("// The languages with a catalogue");
  const context = vm.createContext({window: {nowlertCatalogue: data}});
  vm.runInContext(`${appSource.slice(start, end)}
this.t = t; this.translatable = translatable;`, context);
  return {t: context.t, translatable: context.translatable};
}

test("catalogue patterns keep names and numbers and translate known parts", () => {
  const pt = catalogue("pt");
  const {t, translatable} = engine(pt);
  assert.equal(t("Dashboard"), pt.Dashboard);
  // A plural message takes the form for its count (the first value).
  const route = "Enabled · {0} active route|Enabled · {0} active routes";
  assert.equal(t(route, 1), pt[route].split("|")[0].replace("{0}", "1"));
  assert.equal(t(route, 3), pt[route].split("|")[1].replace("{0}", "3"));
  // A value inserted into a pattern is never translated itself.
  assert.equal(t("User {0} created.", "Dashboard"), pt["User {0} created."].replace("{0}", "Dashboard"));
  // Text that is not an interface string comes back as it is.
  assert.equal(t("ops-alerts-primary"), "ops-alerts-primary");
  assert.equal(translatable("ops-alerts-primary"), false);
  // Spaces around a string are kept.
  assert.equal(t(" Dashboard "), ` ${pt.Dashboard} `);
  // A pattern made only of placeholders never matches arbitrary text.
  assert.equal(engine({"{0} {1}": "{1} {0}"}).t("alpha beta"), "alpha beta");
});

test("sentences that used to carry an English fragment are translated whole", () => {
  for (const code of offeredCatalogues()) {
    const {t} = engine(catalogue(code));
    // The backup schedule is part of the server's sentence, not an inserted word.
    for (const schedule of ["daily", "weekly", "monthly"]) {
      const local = t(`${schedule} backups are kept in local state only`);
      assert.ok(local && !local.includes(schedule), `${code}: ${local}`);
      const target = t(`${schedule} backups to Weekly archive: mounted`);
      assert.ok(target.includes("Weekly archive") && !target.includes(`${schedule} backups`), `${code}: ${target}`);
    }
    // Audit log action labels.
    const label = t("User · Create");
    assert.ok(label !== "User · Create", `${code}: ${label}`);
  }
});

test("no catalogue shows a raw error code", () => {
  const code = /^[a-z0-9]+(_[a-z0-9]+)+$/;
  assert.deepEqual(source.filter((key) => code.test(key)), [], "source.json lists an error code as text");
  for (const language of offeredCatalogues()) {
    const values = Object.entries(catalogue(language)).filter(([, value]) => code.test(value.trim()));
    assert.deepEqual(values, [], `${language}.json`);
  }
});

// Gate 2 walk L-5, UI walk UI-EN-31: plural messages.
test("the WebUI and the catalogue check use the same plural forms", () => {
  const block = appSource.match(/const PLURAL_FORMS = (\{[\s\S]*?\});/);
  assert.ok(block, "PLURAL_FORMS not found in app.js");
  const table = vm.runInNewContext(`(${block[1]})`);
  assert.deepEqual(JSON.parse(JSON.stringify(table)), PLURAL_FORMS);
  for (const code of offeredCatalogues()) assert.ok(PLURAL_FORMS[code], code);
});

test("a plural message needs one form per plural category of the language", () => {
  const key = "{0} route|{0} routes";
  assert.ok(isPluralKey(key));
  assert.ok(!isPluralKey("192.0.2.35 = HUB-01 | Hall Floor 1"));
  assert.deepEqual(catalogueProblems([key], {[key]: "{0} trasa|{0} trasy|{0} tras"}, "pl"), []);
  assert.deepEqual(catalogueProblems([key], {[key]: "{0} trasa|{0} tras"}, "pl"), [`plural forms: ${key} needs 3, has 2`]);
  assert.deepEqual(catalogueProblems([key], {[key]: "{0} ルート"}, "ja"), []);
  assert.match(catalogueProblems([key], {[key]: "{0} Route|Routen"}, "de")[0], /^placeholders differ/);
  // No pseudo-plural is left in the source list.
  assert.deepEqual(source.filter((text) => /\((?:s|es)\)/.test(text)), []);
});

// Delivery after #742: no message picks an English singular or plural by
// hand (count === 1 ? t("1 route") : t("{0} routes")); counts use plural
// messages, so every language gets its own forms.
test("no script picks an English plural form by hand", () => {
  const offenders = [];
  for (const name of readdirSync(new URL("../../src/webui/", import.meta.url)).filter((file) => file.endsWith(".js"))) {
    const text = readFileSync(webui(name), "utf8");
    for (const match of text.matchAll(/(?:===|==)\s*["']?1["']?\s*\?\s*t\(/g)) {
      offenders.push(`${name}:${text.slice(0, match.index).split("\n").length}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the catalogue check rejects a hand-picked English form", () => {
  assert.deepEqual(sourceProblems(source), []);
  assert.deepEqual(sourceProblems(["1 route selected"]), ["hand-picked English form, use a plural message: 1 route selected"]);
  assert.deepEqual(sourceProblems(["Page {0} of {1} · 1 item"]).length, 1);
  // Ranges and fixed range labels are not counts.
  assert.deepEqual(sourceProblems(["backup day must be between 1 and 28", "reference must contain 1 to 128 characters", "Last 1 hour", "1 month", "Step 1 of 3"]), []);
  assert.ok(isPluralKey("enabled rule|enabled rules"));
});

// #742 review L1: Portuguese plurals follow European Portuguese, where 0 is
// "other" ("0 destinos"), not Brazilian Portuguese, where 0 is "one".
test("Portuguese counts follow European Portuguese plural rules", () => {
  const block = appSource.match(/const PLURAL_LOCALES = (\{[^}]*\});/);
  assert.ok(block, "PLURAL_LOCALES not found in app.js");
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInNewContext(`(${block[1]})`))), PLURAL_LOCALES);
  assert.equal(new Intl.PluralRules(PLURAL_LOCALES.pt).select(0), "other");
  const pt = catalogue("pt");
  const start = appSource.indexOf("const I18N_CATALOGUE = ");
  const end = appSource.indexOf("// The languages with a catalogue");
  const context = vm.createContext({window: {nowlertCatalogue: pt, nowlertCatalogueLanguage: "pt"}});
  vm.runInContext(`${appSource.slice(start, end)}\nthis.tPlural = tPlural;`, context);
  const key = "{0} destination|{0} destinations";
  const [one, other] = pt[key].split("|");
  assert.equal(context.tPlural(key, 0, "0"), other.replace("{0}", "0"));
  assert.equal(context.tPlural(key, 1, "1"), one.replace("{0}", "1"));
  assert.equal(context.tPlural(key, 2, "2"), other.replace("{0}", "2"));
});
