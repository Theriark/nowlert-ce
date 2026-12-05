// The WebUI searches delivery errors by the catalogue templates in
// DELIVERY_ERROR_TEMPLATES (src/webui/app.js, #740 Test Engineer L-2): it must
// list every delivery error text the server can store, so a new one is
// searchable in every language too.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {deliveryErrorMessages} from "../../tools/i18n_extract.mjs";

const app = readFileSync(new URL("../../src/webui/app.js", import.meta.url), "utf8");

test("DELIVERY_ERROR_TEMPLATES lists every delivery error text the server stores", () => {
  const block = app.match(/const DELIVERY_ERROR_TEMPLATES = (\[[\s\S]*?\]);/);
  assert.ok(block, "DELIVERY_ERROR_TEMPLATES not found");
  const listed = JSON.parse(block[1].replace(/,\s*\]$/, "]"));
  // The Slack wrapper is matched around the others, not on its own.
  const stored = deliveryErrorMessages().filter((text) => text !== "{0} (Slack: {1})");
  assert.deepEqual([...listed].sort(), stored);
  assert.ok(listed.includes("destination returned HTTP {0}"));
});
