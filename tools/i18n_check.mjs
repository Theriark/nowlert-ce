#!/usr/bin/env node
// Check the WebUI translation catalogues against the English source list.
//
//   node tools/i18n_check.mjs                  check every offered locale
//   node tools/i18n_check.mjs pt               check one catalogue
//   node tools/i18n_check.mjs --file X.json    check one catalogue file
//
// A catalogue must translate every source string, add no other key, keep
// every {0}, {1}, ... placeholder of the source exactly, and give a non-empty
// value. A plural message ("{0} route|{0} routes") has one form per entry of
// the language's PLURAL_FORMS, separated by "|", each with the placeholders
// of the English forms. Exit status 1 lists the problems.

import {readFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WEBUI = join(ROOT, "src", "webui");

export function offeredCatalogues() {
  const markup = readFileSync(join(WEBUI, "index.html"), "utf8");
  const select = markup.slice(markup.indexOf('id="preference-language"'));
  const values = [...select.slice(0, select.indexOf("</select>")).matchAll(/value="([a-z]{2})-[A-Z]{2}"/g)]
    .map((match) => match[1]);
  return [...new Set(values)].filter((code) => code !== "en").sort();
}

const placeholders = (text) => (String(text).match(/\{\d+\}/g) || []).sort().join(",");

// The plural forms each catalogue gives, in this order (PLURAL_FORMS in
// src/webui/app.js is the same table).
export const PLURAL_FORMS = {
  en: ["one", "other"], cs: ["one", "few", "other"], da: ["one", "other"], de: ["one", "other"],
  el: ["one", "other"], es: ["one", "other"], fi: ["one", "other"], fr: ["one", "other"],
  it: ["one", "other"], ja: ["other"], nb: ["one", "other"], nl: ["one", "other"],
  pl: ["one", "few", "many"], pt: ["one", "other"], ro: ["one", "few", "other"], ru: ["one", "few", "many"],
  sv: ["one", "other"], tr: ["one", "other"], uk: ["one", "few", "many"], zh: ["other"],
};

// The locale whose plural rules a catalogue follows (PLURAL_LOCALES in
// src/webui/app.js): the Portuguese catalogue is European Portuguese.
export const PLURAL_LOCALES = {pt: "pt-PT"};

// One "|" with no space beside it (isPluralKey in src/webui/app.js).
export function isPluralKey(text) {
  return /^[^|]*[^\s|]\|[^\s|][^|]*$/.test(String(text ?? ""));
}

// A count must use a plural message, never an English form picked by hand
// ("1 route selected" beside "{0} routes selected"), which is wrong in
// languages with more forms. Allowed: ranges ("between 1 and 28", "1 to
// 128") and the fixed range labels ("1 hour", "Last 1 month").
const HAND_PICKED = /(?:^|[\s(·])1 \p{L}/u;
const ALLOWED_ONE = /\bbetween 1 and\b|\b1 to\b|^Step 1 of\b|^(?:Last )?1 (?:hour|day|week|month|year)$/;

export function sourceProblems(source) {
  return source
    .filter((key) => !isPluralKey(key) && HAND_PICKED.test(key) && !ALLOWED_ONE.test(key))
    .map((key) => `hand-picked English form, use a plural message: ${key}`);
}

const unique = (text) => [...new Set(String(text).match(/\{\d+\}/g) || [])].sort().join(",");

export function catalogueProblems(source, catalogue, code = "") {
  const problems = [];
  if (!catalogue || typeof catalogue !== "object" || Array.isArray(catalogue)) return ["not a JSON object"];
  for (const key of source) {
    if (!Object.hasOwn(catalogue, key)) {
      problems.push(`missing: ${key}`);
      continue;
    }
    const value = catalogue[key];
    if (typeof value !== "string" || !value.trim()) problems.push(`empty: ${key}`);
    else if (isPluralKey(key)) {
      const forms = value.split("|");
      const expected = (PLURAL_FORMS[code] || PLURAL_FORMS.en).length;
      if (forms.length !== expected) problems.push(`plural forms: ${key} needs ${expected}, has ${forms.length}`);
      else if (forms.some((form) => !form.trim() || unique(form) !== unique(key))) {
        problems.push(`placeholders differ: ${key} -> ${value}`);
      }
    } else if (placeholders(value) !== placeholders(key)) problems.push(`placeholders differ: ${key} -> ${value}`);
  }
  const known = new Set(source);
  for (const key of Object.keys(catalogue)) if (!known.has(key)) problems.push(`not in source: ${key}`);
  return problems;
}

export function readSource() {
  return JSON.parse(readFileSync(join(WEBUI, "i18n", "source.json"), "utf8"));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const source = readSource();
  const args = process.argv.slice(2);
  const fromSource = sourceProblems(source);
  if (fromSource.length) {
    console.log(`source: ${fromSource.length} problem(s)`);
    for (const problem of fromSource.slice(0, 50)) console.log(`  ${problem}`);
  }
  const targets = args[0] === "--file"
    ? [[args[1], args[1]]]
    : (args.length ? args : offeredCatalogues()).map((code) => [code, join(WEBUI, "i18n", `${code}.json`)]);
  let failed = false;
  for (const [label, file] of targets) {
    let problems;
    try {
      const code = args[0] === "--file" ? (file.match(/([a-z]{2})\.json$/) || [])[1] || "" : label;
      problems = catalogueProblems(source, JSON.parse(readFileSync(file, "utf8")), code);
    } catch (error) {
      problems = [`unreadable: ${error.message}`];
    }
    if (problems.length) {
      failed = true;
      console.log(`${label}: ${problems.length} problem(s)`);
      for (const problem of problems.slice(0, 50)) console.log(`  ${problem}`);
    } else {
      console.log(`${label}: ok (${source.length} strings)`);
    }
  }
  process.exit(failed || fromSource.length ? 1 : 0);
}
