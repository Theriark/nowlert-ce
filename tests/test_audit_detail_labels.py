"""#742 Test Engineer L-2: every detail key and outcome the server can record
in the Audit log has a catalogued label, translated in every language, so no
raw key ("Output Type", "Request Client") or raw outcome ("success") is
shown. A new key fails here until it has a label (AUDIT_DETAIL_LABELS in
src/webui/app.js) and its translations."""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "src" / "webui" / "app.js").read_text(encoding="utf-8")
CATALOGUES = {
    path.stem: json.loads(path.read_text(encoding="utf-8"))
    for path in (ROOT / "src" / "webui" / "i18n").glob("*.json")
    if path.stem != "source"
}
# Calls that write an audit event, directly or through a wrapper.
AUDIT_CALL = re.compile(r"(?:\baudit\.write|\bself\._audit|\bself\._secret_event|\bdestinations\._audit)\(")
# Keys added outside the calls: the request context (storage/audit_events.py),
# the names the API puts on private-network events (api/platform.py) and the
# portability result (storage/portability.py).
EXTRA_KEYS = {
    "request_client", "request_method", "request_path", "destination", "owner",
    "kind", "destinations_created", "routes_created", "filters_created", "warnings",
}


def _calls(code):
    for match in AUDIT_CALL.finditer(code):
        index, depth = match.end(), 1
        while index < len(code) and depth:
            depth += {"(": 1, ")": -1}.get(code[index], 0)
            index += 1
        yield code[match.end():index]


def _recorded():
    keys, outcomes = set(EXTRA_KEYS), set()
    for path in (ROOT / "src").rglob("*.py"):
        for call in _calls(path.read_text(encoding="utf-8")):
            keys.update(re.findall(r'["\']([a-z][a-z0-9_]*)["\']\s*:', call))
            outcomes.update(re.findall(r',\s*["\'](success|failed|failure|denied|partial|warning|error)["\']', call))
    return keys, outcomes


def _labels():
    block = re.search(r"const AUDIT_DETAIL_LABELS = \{(.*?)\n\};", APP, re.S).group(1)
    return dict(re.findall(r'^\s*([a-z0-9_]+): t\("([^"]+)"\),', block, re.M))


def test_every_recorded_detail_key_has_a_label():
    keys, _outcomes = _recorded()
    labels = _labels()
    missing = sorted(keys - set(labels))
    assert not missing, f"add to AUDIT_DETAIL_LABELS: {missing}"
    assert labels["rotated"] == "Credential replaced"
    assert labels["configured"] == "Credential set"


def test_every_label_and_outcome_is_translated_in_every_language():
    _keys, outcomes = _recorded()
    assert {"success", "failed", "partial", "denied"} <= outcomes
    words = set(_labels().values()) | {outcome.capitalize() for outcome in outcomes} | {"Destination · Credential"}
    for code, catalogue in CATALOGUES.items():
        untranslated = sorted(word for word in words if not catalogue.get(word))
        assert not untranslated, (code, untranslated)
