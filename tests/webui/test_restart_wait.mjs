import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

// After a restore or a restart the page waits for Nowlert: it asks GET
// /api/health about once a second and reloads only when the answer comes
// from the new process (another boot_id, or a lower uptime from a server
// without boot_id). 502, 503, 504, a 404 (the v1 API off), a network error
// and the same boot_id mean "not yet". After about two minutes it stops and
// offers Reload. The functions run here against a scripted fetch.
const APP = readFileSync(new URL("../../src/webui/app.js", import.meta.url), "utf8");
function functionSource(name) {
  const start = APP.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} exists in app.js`);
  const end = APP.indexOf("\n}", start);
  return APP.slice(APP.slice(start - 6, start) === "async " ? start - 6 : start, end + 2);
}

const BEFORE = {status: "ok", version: "27.0.0", uptime_seconds: 5000, boot_id: "a".repeat(32)};
const NEW = {status: "ok", version: "27.0.0", uptime_seconds: 2, boot_id: "b".repeat(32)};
const answer = (status, body) => ({status, body});
const NETWORK = Symbol("network error");

// answers: what each GET /api/health gives, in order; the last one repeats.
function context(answers) {
  const log = {fetches: 0, reloads: 0, screens: [], timeouts: 0};
  let clock = 0;
  const sandbox = {
    log,
    fetch: async (url, options) => {
      assert.equal(url, "/api/health");
      assert.equal(options.cache, "no-store");
      const next = answers[Math.min(log.fetches, answers.length - 1)];
      log.fetches += 1;
      if (next === NETWORK) throw new TypeError("Failed to fetch");
      return {
        status: next.status,
        json: async () => {
          if (next.body === undefined) throw new SyntaxError("Unexpected token <");
          return structuredClone(next.body);
        },
      };
    },
    showRestartScreen: (message) => log.screens.push(message),
    showRestartTimeout: () => { log.timeouts += 1; },
    options: {
      now: () => clock,
      wait: async (ms) => { clock += ms; },
      reload: () => { log.reloads += 1; },
      interval: 1000,
      limit: 120000,
    },
    structuredClone,
  };
  vm.runInNewContext([
    "fetchHealth", "readHealthMarker", "healthShowsNewProcess", "waitForRestart",
  ].map(functionSource).join("\n"), sandbox);
  return sandbox;
}

test("the health check needs a 200 with status ok from a new process", () => {
  const {healthShowsNewProcess: ready} = context([answer(200, BEFORE)]);
  const before = {bootId: BEFORE.boot_id, uptime: 5000};
  assert.equal(ready(before, 200, NEW), true, "another boot_id");
  assert.equal(ready(before, 200, {...NEW, boot_id: BEFORE.boot_id, uptime_seconds: 1}), false, "the same boot_id waits, whatever the uptime");
  for (const status of [0, 404, 500, 502, 503, 504]) {
    assert.equal(ready(before, status, status ? NEW : null), false, `HTTP ${status}`);
  }
  assert.equal(ready(before, 200, {...NEW, status: "starting"}), false, "status is not ok");
  assert.equal(ready(before, 200, null), false, "no JSON body");
  assert.equal(ready(null, 200, NEW), false, "nothing to compare with");
});

test("without boot_id the uptime decides", () => {
  const {healthShowsNewProcess: ready} = context([answer(200, BEFORE)]);
  const before = {bootId: "", uptime: 5000};
  const {boot_id: _ignored, ...older} = NEW;
  assert.equal(ready(before, 200, {...older, uptime_seconds: 3}), true, "a lower uptime is a new process");
  assert.equal(ready(before, 200, {...older, uptime_seconds: 5004}), false, "a higher uptime is the old process");
  assert.equal(ready(before, 200, {status: "ok"}), false, "no uptime either");
  // An older server before, a newer one after: no boot_id to compare with.
  assert.equal(ready(before, 200, {...NEW, uptime_seconds: 3}), true);
  assert.equal(ready({bootId: "", uptime: null}, 200, NEW), false);
});

test("the marker read before the restart keeps boot_id and uptime", async () => {
  assert.deepEqual({...(await context([answer(200, BEFORE)]).readHealthMarker())}, {bootId: BEFORE.boot_id, uptime: 5000});
  assert.equal(await context([answer(404, {error: "not found"})]).readHealthMarker(), null);
  assert.equal(await context([NETWORK]).readHealthMarker(), null);
  assert.deepEqual({...(await context([answer(200, {status: "ok", uptime_seconds: 7})]).readHealthMarker())}, {bootId: "", uptime: 7});
});

test("502, 502, a network error, the old process, then the new one: one reload", async () => {
  const sandbox = context([
    answer(502, undefined), answer(502, undefined), NETWORK, answer(200, BEFORE),
    answer(503, {error: "busy"}), answer(504, undefined), answer(404, {error: "not found"}), answer(200, NEW), answer(200, NEW),
  ]);
  const done = await sandbox.waitForRestart({bootId: BEFORE.boot_id, uptime: 5000}, "Restored.", sandbox.options);
  assert.equal(done, true);
  assert.equal(sandbox.log.reloads, 1);
  assert.equal(sandbox.log.fetches, 8, "stops asking at the first answer from the new process");
  assert.deepEqual(sandbox.log.screens, ["Restored."]);
  assert.equal(sandbox.log.timeouts, 0);
});

test("never reloads while Nowlert answers 5xx, and offers Reload after two minutes", async () => {
  const sandbox = context([answer(502, undefined), answer(503, {error: "busy"}), NETWORK, answer(504, undefined)]);
  const done = await sandbox.waitForRestart({bootId: BEFORE.boot_id, uptime: 5000}, "", sandbox.options);
  assert.equal(done, false);
  assert.equal(sandbox.log.reloads, 0);
  assert.equal(sandbox.log.timeouts, 1);
  assert.equal(sandbox.log.fetches, 120, "about once a second for two minutes");
});

test("the old process answering ok is not the end of the restart", async () => {
  const sandbox = context([answer(200, BEFORE)]);
  const done = await sandbox.waitForRestart({bootId: BEFORE.boot_id, uptime: 5000}, "", sandbox.options);
  assert.equal(done, false);
  assert.equal(sandbox.log.reloads, 0);
  assert.equal(sandbox.log.timeouts, 1);
});

test("an older server without boot_id reloads on a lower uptime", async () => {
  const {boot_id: _a, ...oldBefore} = BEFORE;
  const {boot_id: _b, ...oldNew} = NEW;
  const sandbox = context([answer(200, {...oldBefore, uptime_seconds: 5001}), answer(502, undefined), answer(200, oldNew)]);
  const done = await sandbox.waitForRestart({bootId: "", uptime: 5000}, "", sandbox.options);
  assert.equal(done, true);
  assert.equal(sandbox.log.reloads, 1);
  assert.equal(sandbox.log.fetches, 3);
});

test("without a marker, the first ok after a 503 is the new process", async () => {
  const sandbox = context([answer(200, NEW), answer(503, {error: "busy"}), answer(200, NEW), answer(200, NEW)]);
  const done = await sandbox.waitForRestart(null, "", sandbox.options);
  assert.equal(done, true);
  assert.equal(sandbox.log.reloads, 1);
  assert.equal(sandbox.log.fetches, 3, "an ok before Nowlert was seen away does not count");
  assert.equal(sandbox.log.timeouts, 0);
});

test("without a marker, the first ok after a network error is the new process", async () => {
  const sandbox = context([NETWORK, NETWORK, answer(200, {status: "ok"})]);
  const done = await sandbox.waitForRestart(null, "", sandbox.options);
  assert.equal(done, true);
  assert.equal(sandbox.log.reloads, 1);
  assert.equal(sandbox.log.fetches, 3);
  // A marker without boot_id or uptime is no marker either.
  const empty = context([answer(502, undefined), answer(200, NEW)]);
  assert.equal(await empty.waitForRestart({bootId: "", uptime: null}, "", empty.options), true);
  assert.equal(empty.log.fetches, 2);
});

test("with a marker, a 503 then the old process is still not the end", async () => {
  const sandbox = context([answer(503, {error: "busy"}), answer(200, BEFORE)]);
  const done = await sandbox.waitForRestart({bootId: BEFORE.boot_id, uptime: 5000}, "", sandbox.options);
  assert.equal(done, false, "the same boot_id waits even after an outage");
  assert.equal(sandbox.log.reloads, 0);
  assert.equal(sandbox.log.timeouts, 1);
  const {healthShowsNewProcess: ready} = context([answer(200, BEFORE)]);
  assert.equal(ready({bootId: BEFORE.boot_id, uptime: 5000}, 200, NEW, true), true);
  assert.equal(ready({bootId: BEFORE.boot_id, uptime: 5000}, 200, BEFORE, true), false);
  assert.equal(ready(null, 200, NEW, false), false, "no marker and never seen away: wait");
});

test("every restore and the restart read the marker first and wait instead of a fixed reload", () => {
  for (const name of ["restoreBackup", "restoreExternalBackup", "restartPlatform"]) {
    const source = functionSource(name);
    assert.ok(source.includes("await readHealthMarker()"), `${name} reads the marker`);
    assert.ok(source.includes("await waitForRestart(before"), `${name} waits for the new process`);
    assert.ok(source.indexOf("readHealthMarker") < source.indexOf("await request("), `${name} reads it before asking`);
    assert.ok(!/location\.reload|setTimeout/.test(source), `${name} has no reload of its own`);
  }
});
