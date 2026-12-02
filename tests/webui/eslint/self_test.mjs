// Self-test of the WebUI no-undef check (eslint.config.mjs), run by CI
// "Validate CE" after the lint itself. Run from the repository root:
//   node --test tests/webui/eslint/self_test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {ESLint} from "eslint";
import * as espree from "espree";
import {EXTERNAL_GLOBALS, SHARED_GLOBALS, sharedGlobals, webuiConfig} from "./eslint.config.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WEBUI = `${ROOT}src/webui/`;

function eslint(config) {
  return new ESLint({cwd: ROOT, overrideConfigFile: true, overrideConfig: config});
}

function undefinedNames(results) {
  const names = new Set();
  for (const result of results) {
    for (const message of result.messages) {
      assert.equal(message.ruleId, "no-undef", `${result.filePath}: ${message.message}`);
      names.add(/'([^']+)'/.exec(message.message)[1]);
    }
  }
  return names;
}

function topLevelNames(file) {
  const program = espree.parse(readFileSync(`${WEBUI}${file}`, "utf8"), {ecmaVersion: "latest", sourceType: "script"});
  const names = new Set();
  for (const node of program.body) {
    if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") names.add(node.id.name);
    if (node.type === "VariableDeclaration") {
      for (const declarator of node.declarations) {
        if (declarator.id.type === "Identifier") names.add(declarator.id.name);
      }
    }
  }
  return names;
}

test("the check fails on a script that reads an undefined identifier", async () => {
  const results = await eslint(webuiConfig()).lintFiles(["tests/webui/eslint/fixtures/undefined_identifier.js"]);
  assert.equal(results.length, 1);
  assert.deepEqual(
    results[0].messages.map(({ruleId, message, line}) => ({ruleId, message, line})),
    [{ruleId: "no-undef", message: "'routeFlowLegend' is not defined.", line: 9}],
  );
});

test("every listed shared global is still declared at the top level of its file", () => {
  for (const [file, names] of Object.entries(SHARED_GLOBALS)) {
    const declared = topLevelNames(file);
    for (const name of names.split(/\s+/).filter(Boolean)) {
      assert.ok(declared.has(name), `${name} is listed under ${file} but ${file} no longer declares it at the top level`);
    }
  }
});

test("the shared globals list is exactly what the WebUI scripts need", async () => {
  const results = await eslint(webuiConfig({})).lintFiles(["src/webui/*.js"]);
  const needed = undefinedNames(results);
  const listed = new Set([...Object.keys(sharedGlobals()), ...Object.keys(EXTERNAL_GLOBALS)]);
  assert.deepEqual([...listed].filter((name) => !needed.has(name)).sort(), [], "listed but no WebUI script needs it");
  assert.deepEqual([...needed].filter((name) => !listed.has(name)).sort(), [], "needed but not listed");
});

test("every WebUI script is linted", async () => {
  const results = await eslint(webuiConfig()).lintFiles(["src/webui/*.js"]);
  const linted = results.map((result) => result.filePath.slice(WEBUI.length)).sort();
  assert.deepEqual(linted, readdirSync(WEBUI).filter((name) => name.endsWith(".js")).sort());
});
