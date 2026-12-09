// Gate 2 UI walk (5 Dec 2026): catalogue wording fixes that need no browser.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const I18N = fileURLToPath(new URL("../../src/webui/i18n/", import.meta.url));
const catalogue = (code) => JSON.parse(readFileSync(join(I18N, `${code}.json`), "utf8"));

test("German wording of the Gate 2 walk (UI-DE-07, -13, -14, -15)", () => {
  const de = catalogue("de");
  // UI-DE-07, then #746 Test Engineer G-4: the verb, like the other German
  // actions ("Ziel · Erstellen"), and Health not confused with State.
  assert.equal(de["Health · Check"], "Systemzustand · Prüfen");
  // UI-DE-13: fits its button on one line.
  assert.equal(de["Preview JSON import"], "JSON-Import prüfen");
  // UI-DE-14: the verb no longer has to follow the path that comes after it.
  assert.match(de["Use this only for an external application that posts normalized events to"], /sie sendet normalisierte Ereignisse an$/);
  // UI-DE-15.
  assert.deepEqual(Object.values(de).filter((value) => value.includes("Sicherheitssicherung")), []);
});

test("Reply-To is translated in every language (UI-DE-11, UI-FR-05, UI-PL-04)", () => {
  const codes = readdirSync(I18N).filter((name) => name.endsWith(".json") && name !== "source.json").map((name) => name.slice(0, -5));
  assert.equal(codes.length, 19);
  for (const code of codes) assert.ok(catalogue(code)["Reply-To"] && catalogue(code)["Reply-To"] !== "Reply-To", code);
  assert.equal(catalogue("fr")["Reply-To"], "Répondre à");
  assert.equal(catalogue("pl")["Reply-To"], "Odpowiedz do");
});

test("the OAuth action labels spell OAuth (Test Engineer L-1)", () => {
  const app = readFileSync(fileURLToPath(new URL("../../src/webui/app.js", import.meta.url)), "utf8");
  const parts = /const AUDIT_ACTION_PARTS = (\{[^}]*\});/.exec(app)[1];
  const label = new Function("t", "capitalizeText", `const AUDIT_ACTION_PARTS = ${parts};\n${app.slice(app.indexOf("function auditActionLabel("), app.indexOf("\n}\n", app.indexOf("function auditActionLabel(")) + 3)}\nreturn auditActionLabel;`)(
    (text) => text,
    (value) => { const text = String(value || "").replaceAll("_", " "); return text[0].toUpperCase() + text.slice(1); },
  );
  assert.equal(label("email.mailbox.oauth.complete"), "Email · Mailbox · OAuth · Complete");
  assert.equal(label("email.mailbox.oauth.start"), "Email · Mailbox · OAuth · Start");
  const source = JSON.parse(readFileSync(join(I18N, "source.json"), "utf8"));
  assert.ok(source.includes("Email · Mailbox · OAuth · Complete") && source.includes("Email · Mailbox · OAuth · Start"));
  assert.deepEqual(source.filter((key) => /Oauth/.test(key)), []);
  for (const code of readdirSync(I18N).filter((name) => name.endsWith(".json") && name !== "source.json").map((name) => name.slice(0, -5))) {
    for (const key of ["Email · Mailbox · OAuth · Complete", "Email · Mailbox · OAuth · Start"]) {
      assert.match(catalogue(code)[key], /OAuth/, `${code}: ${key}`);
    }
  }
});

// #744 Test Engineer L-1: the restore confirmations start with a capital in
// every language that has one, with {0} filled in as the page fills it ("the
// snapshot of <date>", lower case in German and Dutch).
test("restore confirmations start with a capital letter in every language (#744 TE L-1)", () => {
  const codes = readdirSync(I18N).filter((name) => name.endsWith(".json") && name !== "source.json").map((name) => name.slice(0, -5));
  const keys = Object.keys(catalogue("de")).filter((key) => key.startsWith("Restore {0}"));
  assert.equal(keys.length, 3);
  const problems = [];
  for (const code of codes) {
    const cat = catalogue(code);
    const snapshot = (cat["the snapshot of {0} ({1})"] || "the snapshot of {0} ({1})").replace("{0}", "23 Nov 2026, 07:00").replace("{1}", "40e99b32");
    for (const key of keys) {
      const text = cat[key].replace("{0}", snapshot).replace("{1}", "Backup target");
      const first = [...text][0];
      if (first.toLocaleUpperCase(code) !== first.toLocaleLowerCase(code) && first !== first.toLocaleUpperCase(code)) problems.push(`${code}: ${text.slice(0, 50)}`);
    }
  }
  assert.deepEqual(problems, []);
});

// Gate 2 re-walk RW-DE-02: the host alias example is a name the user gives,
// so it is translated ("z. B. Webserver 01"); values integrations send stay
// as they are sent.
test("the host alias placeholder example is translated (re-walk RW-DE-02)", () => {
  assert.equal(catalogue("de")["Web server 01"], "Webserver 01");
  const filtering = readFileSync(fileURLToPath(new URL("../../src/webui/filtering.js", import.meta.url)), "utf8");
  assert.match(filtering, /field\.key === "host_alias" \? t\("Web server 01"\)/);
  assert.equal(`${catalogue("de")["e.g. {0}"]}`.replace("{0}", catalogue("de")["Web server 01"]), "z. B. Webserver 01");
});

// Gate 2 final walk L-5 (NCE-139): an event's Target (the delivery target)
// and Destination rows need distinct labels; German and Czech used one word
// for both.
test("Target and Destination are translated differently in every language (final walk L-5)", () => {
  const codes = readdirSync(I18N).filter((name) => name.endsWith(".json") && name !== "source.json").map((name) => name.slice(0, -5));
  const same = codes.filter((code) => catalogue(code)["Target"] === catalogue(code)["Destination"]);
  assert.deepEqual(same, []);
  assert.equal(catalogue("de")["Target"], "Zustellziel");
});
