// #746 (Test Engineer F-3, G-2, G-4, G-5, G-6): the audit action labels
// ("Destination · Create") are consistent in every language, so a word for a
// resource or an action never changes from one label to the next.
//
// - A resource part ("Destination", "Email") is the language's standalone
//   term for it, in every label. Two sub-resources keep one label word that
//   differs from the standalone UI word, because that word means something
//   else in the UI: "Target" (the UI's delivery target; under Backup it is
//   the backup destination) and, in zh, "Message" (an email under Email).
// - An action part ("Create") reads the same in every label, and equals its
//   generic translation, which the label fallback of auditActionLabel uses.
//   Noun-style languages (pl, fr, cs, fi, it, ro, ru, tr, uk) name actions
//   with nouns ("Utworzenie"); their words shared with a button ("Delete",
//   "Usuń") keep the button's verb, so there the label noun is checked for
//   consistency only.
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

import {auditActionLabels} from "../../tools/i18n_extract.mjs";

const I18N = fileURLToPath(new URL("../../src/webui/i18n/", import.meta.url));
const LANGUAGES = readdirSync(I18N).filter((name) => name.endsWith(".json") && name !== "source.json").map((name) => name.slice(0, -5));
const catalogue = (code) => JSON.parse(readFileSync(join(I18N, `${code}.json`), "utf8"));
const LABELS = auditActionLabels().filter((label) => label.includes(" · "));

export const NOUN_STYLE = new Set(["pl", "fr", "cs", "fi", "it", "ro", "ru", "tr", "uk"]);
// Action words that are also UI buttons (verbs in every language).
const BUTTON_WORDS = new Set([
  "Approve private network", "Change severity", "Clear", "Delete", "Disable", "Duplicate", "Enable", "Ignore",
  "Ignore sender", "Mute similar", "Password", "Preview", "Reprocess", "Restart", "Restore", "Revoke", "Rotate",
  "Test", "Withdraw private network",
]);
const CONTEXT_RESOURCES = {Target: () => true, Message: (code) => code === "zh"};

test("the audit action labels are many and every part is catalogued", () => {
  assert.ok(LABELS.length >= 100, String(LABELS.length));
  const source = new Set(JSON.parse(readFileSync(join(I18N, "source.json"), "utf8")));
  const missing = [...new Set(LABELS.flatMap((label) => label.split(" · ")))].filter((part) => !source.has(part));
  assert.deepEqual(missing, []);
});

for (const code of LANGUAGES) {
  test(`every audit action label in ${code} uses one word per resource and per action`, () => {
    const words = catalogue(code);
    const problems = [];
    const seen = new Map();
    for (const label of LABELS) {
      const english = label.split(" · ");
      const shown = String(words[label] || "").split(" · ");
      if (shown.length !== english.length) {
        problems.push(`${label}: "${words[label]}" has ${shown.length} parts`);
        continue;
      }
      english.forEach((part, index) => {
        const action = index === english.length - 1;
        const key = `${action ? "action" : "resource"} ${part}`;
        if (!seen.has(key)) seen.set(key, new Set());
        seen.get(key).add(shown[index]);
        const contextual = !action && CONTEXT_RESOURCES[part]?.(code);
        const nounOfButton = action && NOUN_STYLE.has(code) && BUTTON_WORDS.has(part);
        if (!contextual && !nounOfButton && shown[index] !== words[part]) {
          problems.push(`${label}: "${shown[index]}" is not the ${action ? "action" : "resource"} term "${words[part]}"`);
        }
      });
    }
    for (const [key, values] of seen) {
      if (values.size > 1) problems.push(`${key}: ${[...values].join(" / ")}`);
    }
    assert.deepEqual(problems, []);
  });
}

test("noun-style languages approve and withdraw private-network delivery with nouns (G-5)", () => {
  const expected = {
    pl: ["Zatwierdzenie sieci prywatnej", "Wycofanie zatwierdzenia sieci prywatnej"],
    fr: ["Approbation du réseau privé", "Retrait de l’approbation du réseau privé"],
    ru: ["Разрешение частной сети", "Отзыв разрешения частной сети"],
  };
  for (const [code, [approve, withdraw]] of Object.entries(expected)) {
    const words = catalogue(code);
    assert.equal(words["Destination · Approve private network"].split(" · ")[1], approve, code);
    assert.equal(words["Destination · Withdraw private network"].split(" · ")[1], withdraw, code);
  }
  // G-6: one word for Destination.
  for (const code of ["nb", "ru", "sv"]) {
    const words = catalogue(code);
    for (const label of LABELS.filter((item) => item.startsWith("Destination · "))) {
      assert.equal(words[label].split(" · ")[0], words["Destination"], `${code} ${label}`);
    }
  }
});
