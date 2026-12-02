// Self-test of the WebUI no-undef check (eslint.config.mjs), run by CI
// "Validate CE" after the lint itself. Run from the repository root:
//   node --test tests/webui/eslint/self_test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {ESLint} from "eslint";
import * as eslintScope from "eslint-scope";
import * as espree from "espree";
import {EXTERNAL_GLOBALS, SHARED_GLOBALS, sharedGlobals, webuiConfig} from "./eslint.config.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WEBUI = `${ROOT}src/webui/`;
const FIXTURES = "tests/webui/eslint/fixtures/";

function parse(path) {
  return espree.parse(readFileSync(path, "utf8"), {ecmaVersion: espree.latestEcmaVersion, sourceType: "script", range: true, loc: true});
}

function messagesOf(results) {
  return results[0].messages.map(({ruleId, severity, message, line}) => ({ruleId, severity, message, line}));
}

// The order the browser runs the deferred WebUI scripts: index.html's own
// tags, then the tags src/webui/service.py inserts before </head>.
function loadOrder() {
  const tags = (pattern, path) => [...readFileSync(`${ROOT}${path}`, "utf8").matchAll(pattern)].map((match) => match[1]);
  return [
    ...tags(/<script src="\/ui\/([a-z0-9_]+\.js)/g, "src/webui/index.html"),
    ...tags(/f'  <script src="\/ui\/([a-z0-9_]+\.js)/g, "src/webui/service.py"),
  ];
}

// Shared names a script reads while it loads (top level or inside an
// immediately invoked function) that come from a script loaded after it.
// Names read only inside other functions (event handlers, renderers) run
// after every deferred script has loaded, so their order does not matter.
function loadOrderFindings(order, pathOf) {
  const declaredIn = new Map();
  for (const [file, names] of Object.entries(SHARED_GLOBALS)) {
    for (const name of names.split(/\s+/).filter(Boolean)) declaredIn.set(name, file);
  }
  const findings = [];
  for (const file of order) {
    const program = parse(pathOf(file));
    const parents = new Map();
    (function link(node, parent) {
      parents.set(node, parent);
      for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
          if (child && typeof child.type === "string" && child !== parent) link(child, node);
        }
      }
    })(program, null);
    const scopes = eslintScope.analyze(program, {ecmaVersion: espree.latestEcmaVersion, sourceType: "script"});
    for (const reference of scopes.globalScope.through) {
      const owner = declaredIn.get(reference.identifier.name);
      if (!owner || order.indexOf(owner) < order.indexOf(file)) continue;
      let scope = reference.from;
      let runsWhileLoading = true;
      for (; scope.type !== "global"; scope = scope.upper) {
        const call = parents.get(scope.block);
        if (scope.type === "function" && !(call?.type === "CallExpression" && call.callee === scope.block)) {
          runsWhileLoading = false;
          break;
        }
      }
      if (runsWhileLoading) findings.push(`${file}:${reference.identifier.loc.start.line} ${reference.identifier.name} (declared in ${owner})`);
    }
  }
  return findings;
}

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
  const program = parse(`${WEBUI}${file}`);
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

test("a window property with an everyday name cannot stand in for a missing local", async () => {
  const results = await eslint(webuiConfig()).lintFiles([`${FIXTURES}confusing_global.js`]);
  assert.deepEqual(messagesOf(results), [{
    ruleId: "no-restricted-globals",
    severity: 2,
    message: "Unexpected use of 'status'. Declare 'status' locally, or write window.status for the browser property.",
    line: 7,
  }]);
});

for (const [name, line] of [["location", 8], ["history", 8]]) {
  test(`a missing local called ${name} cannot read window.${name}`, async () => {
    const results = await eslint(webuiConfig()).lintFiles([`${FIXTURES}confusing_${name}.js`]);
    assert.deepEqual(messagesOf(results), [{
      ruleId: "no-restricted-globals",
      severity: 2,
      message: `Unexpected use of '${name}'. Declare '${name}' locally, or write window.${name} for the browser property.`,
      line,
    }]);
  });
}

test("inline /* global */ and eslint-disable comments are ignored and fail the check", async () => {
  const results = await eslint(webuiConfig()).lintFiles([`${FIXTURES}inline_config.js`]);
  const messages = messagesOf(results);
  // The undefined name is still reported despite both comments ...
  assert.deepEqual(messages.filter(({severity}) => severity === 2), [
    {ruleId: "no-undef", severity: 2, message: "'routeFlowLegend' is not defined.", line: 9},
  ]);
  // ... and each comment is itself a warning, which --max-warnings 0 fails
  // even in a file with no other finding.
  const warnings = messages.filter(({severity}) => severity === 1);
  assert.deepEqual(warnings.map(({line}) => line), [5, 8]);
  for (const {ruleId, message} of warnings) {
    assert.equal(ruleId, null);
    assert.match(message, /has no effect because you have 'noInlineConfig' setting/);
  }
});

test("the load order lists every WebUI script once", () => {
  const order = loadOrder();
  assert.deepEqual([...order].sort(), readdirSync(WEBUI).filter((name) => name.endsWith(".js")).sort());
});

test("the load-order check reports a shared name used before its script loads", () => {
  const fixture = "load_order.js";
  const pathOf = (file) => (file === fixture ? `${ROOT}${FIXTURES}${fixture}` : `${WEBUI}${file}`);
  assert.deepEqual(loadOrderFindings([fixture, "app.js", "qa_patch.js"], pathOf), ["load_order.js:8 t (declared in app.js)"]);
});

test("no WebUI script uses a shared name before the script declaring it has loaded", () => {
  assert.deepEqual(loadOrderFindings(loadOrder(), (file) => `${WEBUI}${file}`), []);
});
