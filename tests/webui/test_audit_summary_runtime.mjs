import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../../src/webui/audit_log_refinement.js", import.meta.url), "utf8");
const fetcher = source.slice(source.indexOf("  async function fetchAuditAnalytics("), source.indexOf("  function healthStorageKey("));
const summary = { total: 735339, current: { success: 1200, warning: 20, failed: 3, other: 4 }, previous: { success: 900, warning: 5, failed: 1, other: 2 } };

function harness(reply = async () => ({ summary })) {
  const paths = [];
  const saved = [];
  const totalNode = { textContent: "735339" };
  const context = vm.createContext({
    Date, Number, Promise, Error,
    // app.js formatNumber in the en-GB installation language.
    formatNumber: (value, options = {}) => new Intl.NumberFormat("en-GB", options).format(Number(value)),
    qaAuditPagination: { total: summary.total },
    request: async path => { paths.push(path); return reply(path); },
    // app.js loadAuditSummary, here a plain request each time;
    // the summary's own cache is fetchAuditAnalytics's.
    loadAuditSummary: async () => { paths.push("/audit-events/summary"); return (await reply("/audit-events/summary"))?.summary; },
    newestListedAuditId: () => 0,
    persistAuditAnalytics: value => saved.push(value),
    applyAuditAnalytics() {},
    countEvents: () => ({ success: 0, warning: 0, failed: 0, other: 0 }),
    document: { getElementById: () => totalNode },
  });
  vm.runInContext(`let auditAnalytics = null; let analyticsPromise = null; const ANALYTICS_TTL_MS = 60000; ${fetcher}`, context);
  return { context, paths, saved, totalNode };
}

test("audit analytics requests one bounded aggregate and reuses its TTL cache", async () => {
  const h = harness();
  const result = await h.context.fetchAuditAnalytics();
  assert.deepEqual(h.paths, ["/audit-events/summary"]);
  assert.equal(result.total, summary.total);
  assert.equal(result.current.success, 1200);
  await h.context.fetchAuditAnalytics();
  assert.equal(h.paths.length, 1);
  await h.context.fetchAuditAnalytics(true);
  assert.equal(h.paths.length, 2);
  assert.equal(h.saved.length, 2);
});

test("summary transport failure preserves cached counts and does not refresh their age", async () => {
  const h = harness(async () => { throw new Error("upstream unavailable"); });
  const cached = { ...summary, loadedAt: Date.now() - 120000 };
  vm.runInContext(`auditAnalytics = ${JSON.stringify(cached)};`, h.context);
  assert.equal(await h.context.fetchAuditAnalytics(), null);
  assert.equal(vm.runInContext("auditAnalytics.loadedAt", h.context), cached.loadedAt);
  assert.equal(vm.runInContext("auditAnalytics.current.success", h.context), 1200);
  assert.equal(h.saved.length, 0);
});

test("malformed aggregate cannot become fabricated zero metrics", async () => {
  const h = harness(async () => ({ summary: { total: "bad", current: {}, previous: {} } }));
  assert.equal(await h.context.fetchAuditAnalytics(), null);
  assert.equal(vm.runInContext("auditAnalytics", h.context), null);
  assert.equal(h.saved.length, 0);
});

// With the list's seven-day window known, the summary is asked for the same
// until, and a summary for another until is not reused.
test("the summary is asked for the list's until and refetched when it moves", async () => {
  const calls = [];
  const context = vm.createContext({
    Date, Number, Promise, Error,
    formatNumber: (value) => String(value),
    qaAuditPagination: { total: summary.total },
    state: { auditWindow: { range: "7d", since: 100, until: 700 } },
    loadAuditSummary: async (options) => { calls.push(options.until); return { ...summary, window: { range: "7d", until: options.until, events: 9 } }; },
    newestListedAuditId: () => 0,
    persistAuditAnalytics() {},
    applyAuditAnalytics() {},
    document: { getElementById: () => null },
  });
  vm.runInContext(`let auditAnalytics = null; let analyticsPromise = null; const ANALYTICS_TTL_MS = 60000; ${fetcher}`, context);
  await context.fetchAuditAnalytics();
  await context.fetchAuditAnalytics();
  context.state.auditWindow = { range: "7d", since: 200, until: 800 };
  await context.fetchAuditAnalytics();
  // Another range sends no until.
  context.state.auditWindow = { range: "30d", since: 0, until: 900 };
  await context.fetchAuditAnalytics(true);
  assert.deepEqual(calls, [700, 800, null]);
});
