"""Regression tests for safe Web UI error rendering."""

from pathlib import Path
import subprocess

# English t() of the WebUI (no catalogue), for scripts that run WebUI code
# in node without app.js.
ENGLISH_T = r"""
function t(english, ...values) {
  const text = String(english ?? "");
  return values.length ? text.replace(/\{(\d+)\}/g, (whole, slot) => (slot in values ? String(values[slot] ?? "") : whole)) : text;
}
function tHtml(markup) { return String(markup ?? ""); }
function translatable() { return true; }
function serverText(message, fallback) { const text = typeof message === "string" ? message.trim() : ""; return text || fallback; }
"""


ROOT = Path(__file__).resolve().parents[1]


def test_show_error_never_renders_server_details_but_keeps_local_validation():
    app = (ROOT / "src" / "webui" / "app.js").read_text(encoding="utf-8")
    api_error = app[app.index("class APIError"):app.index("async function request(")]
    renderers = app[app.index("function showError("):app.index("function clearError(")]
    program = f"""
const assert = require("node:assert/strict");
const API = "/api/v2";
const elements = new Map();
function byId(id) {{
  if (!elements.has(id)) elements.set(id, {{textContent: "", hidden: true}});
  return elements.get(id);
}}
{api_error}
{renderers}

const serverError = new APIError(
  500,
  "database connection failed for admin:secret@db.internal",
  "/private/users/42",
  "database_error",
  "internal-reference-123",
);
serverError.stack = "Error: database failure\\n    at /srv/nowlert/database.js:42:7";
showError("server-error", serverError);

const rendered = byId("server-error").textContent;
assert.equal(rendered, "The request could not be completed.");
for (const secret of [
  serverError.message,
  serverError.stack,
  serverError.path,
  serverError.reference,
  "admin:secret@db.internal",
  "/srv/nowlert/database.js:42:7",
]) {{
  assert.equal(rendered.includes(secret), false);
}}

showValidationError("validation-error", "The passwords do not match.");
assert.equal(byId("validation-error").textContent, "The passwords do not match.");
"""
    subprocess.run(["node", "-e", ENGLISH_T + program], cwd=ROOT, check=True)

    assert "error.message" not in renderers
    assert "error.stack" not in renderers


def test_delivery_pagination_error_does_not_expose_request_details():
    script = (ROOT / "src" / "webui" / "qa_patch.js").read_text(encoding="utf-8")
    handler_start = script.index("async function qaLoadDeliveryPage")
    handler_end = script.index("\n}\n", handler_start) + 3
    handler = script[handler_start:handler_end]

    # A known reason (busy, timeout) passes through the shared, redacting
    # helper (#747 r4 L-1); anything else gets the fixed sentence.
    assert 'toast(uiErrorMessage(error, t("Delivery history page could not be loaded.")), "error");' in handler
    assert "error.message" not in handler
    assert "error.stack" not in handler
