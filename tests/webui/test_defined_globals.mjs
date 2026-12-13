// Every function the WebUI scripts call must be defined somewhere: in a
// WebUI script (a function, a const/let/var, a parameter or a property
// assigned on window) or by the browser. A call to a removed helper (such as
// the withoutUserDataMarks that was once missing) otherwise only fails when a user
// clicks the button that reaches it.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const WEBUI = fileURLToPath(new URL("../../src/webui/", import.meta.url));

// The browser and language globals the scripts call.
const BROWSER = new Set(`
  Array Boolean Date Error JSON Map Math Number Object Promise Proxy Reflect RegExp Set String Symbol WeakMap WeakSet
  Intl URL URLSearchParams Blob File FileReader FormData Headers Request Response AbortController CustomEvent Event
  Image Option MutationObserver ResizeObserver IntersectionObserver CSSStyleSheet DOMParser TextEncoder TextDecoder
  BigInt structuredClone queueMicrotask requestAnimationFrame cancelAnimationFrame setTimeout clearTimeout
  setInterval clearInterval fetch atob btoa encodeURIComponent decodeURIComponent encodeURI decodeURI escape
  isNaN isFinite parseInt parseFloat alert confirm prompt getComputedStyle matchMedia require Uint8Array
  ArrayBuffer DataView Float32Array crypto createImageBitmap
`.split(/\s+/).filter(Boolean));
// Keywords and syntax that look like calls.
const SYNTAX = new Set("if for while switch catch return typeof function await async new super import delete void in of yield".split(" "));

function stripCode(source) {
  // Comments, strings and regular expressions cannot hold calls we care about.
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1")
    // A template literal keeps only its ${...} expressions.
    .replace(/`(?:\\[\s\S]|\$\{(?:[^{}]|\{[^{}]*\})*\}|[^`\\])*`/g, (template) => ` ${[...template.matchAll(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((part) => part[1]).join(" ; ")} `)
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""')
    // Regular expression literals.
    .replace(/(^|[=(,:[!&|?{};]|\breturn)(\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/[dgimsuy]*/gm, "$1$2/re/");
}

test("every function the WebUI scripts call is defined", () => {
  const scripts = readdirSync(WEBUI).filter((name) => name.endsWith(".js"))
    .map((name) => ({name, code: stripCode(readFileSync(join(WEBUI, name), "utf8"))}));
  const defined = new Set(BROWSER);
  for (const {code} of scripts) {
    for (const match of code.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)/g)) defined.add(match[1]);
    for (const match of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) defined.add(match[1]);
    for (const match of code.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}/g)) {
      for (const part of match[1].split(",")) defined.add(part.split(":").pop().split("=")[0].trim());
    }
    // Several names in one declaration: let a = 1, b, c = 2;
    for (const match of code.matchAll(/\b(?:const|let|var)\s+([^;\n]*)/g)) {
      for (const name of match[1].matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*(?==|,|$)/g)) defined.add(name[1]);
    }
    for (const match of code.matchAll(/\b(?:const|let|var)\s*\[([^\]]*)\]/g)) {
      for (const part of match[1].split(",")) defined.add(part.split("=")[0].trim());
    }
    for (const match of code.matchAll(/\bwindow\.([A-Za-z_$][\w$]*)\s*=/g)) defined.add(match[1]);
    for (const match of code.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function/gm)) defined.add(match[1]);
    // Parameters: (a, b) =>, function x(a, b), a => ...
    for (const match of code.matchAll(/\(([^()]*)\)\s*(?:=>|\{)/g)) {
      for (const part of match[1].split(",")) {
        const name = part.replace(/[{}[\]]/g, " ").trim().split(/[\s=:]/)[0].replace(/^\.\.\./, "");
        if (/^[A-Za-z_$][\w$]*$/.test(name)) defined.add(name);
      }
    }
    for (const match of code.matchAll(/([A-Za-z_$][\w$]*)\s*=>/g)) defined.add(match[1]);
    // Parameters with defaults that hold calls: function f(a, b = Date.now()) {
    for (const match of code.matchAll(/\bfunction\s*[\w$]*\s*\(([^{]*?)\)\s*\{/g)) {
      for (const name of match[1].matchAll(/(?:^|,)\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/g)) defined.add(name[1]);
    }
    for (const match of code.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) defined.add(match[1]);
    for (const match of code.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) defined.add(match[1]);
  }
  const missing = [];
  for (const {name, code} of scripts) {
    for (const match of code.matchAll(/(^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const called = match[2];
      if (SYNTAX.has(called) || defined.has(called)) continue;
      // Method shorthand in an object or class body: name(args) {
      const after = code.slice(match.index + match[0].length, match.index + match[0].length + 200);
      if (/^[^()]*\)\s*\{/.test(after)) continue;
      missing.push(`${name}: ${called}(`);
    }
  }
  // A function passed by name, as the export passed its JSON replacer:
  // JSON.stringify(value, replacer, 2).
  const VALUES = new Set("true false null undefined this NaN Infinity arguments event document window navigator location history console state".split(" "));
  for (const {name, code} of scripts) {
    for (const match of code.matchAll(/[(,]\s*([A-Za-z_$][\w$]*)\s*(?=[,)])/g)) {
      const value = match[1];
      if (VALUES.has(value) || SYNTAX.has(value) || defined.has(value)) continue;
      missing.push(`${name}: ${value} (passed as a value)`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});
