"""#742 Test Engineer L-2, review r6 L1: every detail key and outcome the
server can record in the Audit log has a catalogued label, translated in
every language, so no raw key ("Output Type", "Request Client") or raw
outcome ("success") is shown.

The scan reads every audit call. A details argument that is not a dict
literal (or a literal that spreads another dict) must be on SOURCES, which
says where its keys come from and scans them there. tests/conftest.py also
collects the keys of every audit event the whole test run records and fails
the run on one without a label."""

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
# Keys added outside the calls: the request context and the actor kept in
# every event (storage/audit_events.py), and the names the API puts on
# private-network events (api/platform.py).
EXTRA_KEYS = {"request_client", "request_method", "request_path", "request_user_agent", "destination", "owner", "actor_user_id", "actor_username"}


def _source(path):
    return (ROOT / path).read_text(encoding="utf-8")


def _balanced(code, start):
    """The text from start (an opening bracket) to its closing bracket."""
    depth, index, quote = 0, start, None
    while index < len(code):
        char = code[index]
        if quote:
            if char == "\\":
                index += 2
                continue
            if char == quote:
                quote = None
        elif char in "\"'":
            quote = char
        elif char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
            if depth == 0:
                return code[start:index + 1]
        index += 1
    return code[start:]


def _literal_keys(path, text, seen):
    keys = set(re.findall(r'["\']([a-z][a-z0-9_]*)["\']\s*:', text))
    for name in re.findall(r"\*\*([a-z_][a-z0-9_]*)\b", text):
        keys |= _variable_keys(path, name, seen)
    return keys


def _variable_keys(path, name, seen=None):
    """Every key a dict variable gets in a file: name = {...},
    name["key"] = ..., name.update({...}), with its spreads followed."""
    seen = set() if seen is None else seen
    if (path, name) in seen:
        return set()
    seen.add((path, name))
    code = _source(path)
    keys = set()
    for match in re.finditer(rf"\b{name}\s*=\s*\{{", code):
        keys |= _literal_keys(path, _balanced(code, match.end() - 1), seen)
    for match in re.finditer(rf"\b{name}\.update\(", code):
        keys |= _literal_keys(path, _balanced(code, match.end() - 1), seen)
    keys |= set(re.findall(rf'\b{name}\[["\']([a-z][a-z0-9_]*)["\']\]\s*=', code))
    return keys


def _public_keys(path, class_name):
    """The keys of a class's public() dict."""
    code = _source(path)
    body = code[code.index(f"class {class_name}"):]
    start = body.index("def public")
    return _literal_keys(path, _balanced(body, body.index("{", start)), set())


# Where a details argument that is not a plain dict literal gets its keys.
# None: the call records no Audit-log details (with the reason).
SOURCES = {
    ("src/api/platform.py", "usernames"): None,  # _audit(item, usernames) shapes a listed event; no write
    ("src/api/service.py", "source"): None,  # the event API's request log, not the Audit log
    ("src/storage/filtering.py", "destination_id"): None,  # the wrapper's call without details
    ("src/inputs/email_mailboxes.py", "summary.public()"): lambda: _public_keys("src/inputs/email_mailboxes.py", "MailboxSyncSummary"),
    ("src/storage/backups.py", "backup.public()"): lambda: _public_keys("src/storage/backups.py", "StateBackup"),
    ("src/storage/housekeeping.py", "result"): lambda: _variable_keys("src/storage/housekeeping.py", "result"),
    ("src/storage/housekeeping.py", "**removed"): lambda: _variable_keys("src/storage/housekeeping.py", "removed"),
    ("src/storage/portability.py", "result"): lambda: _variable_keys("src/storage/portability.py", "result"),
    ("src/storage/destination_access.py", "**value"): lambda: _variable_keys("src/storage/destination_access.py", "value"),
    ("src/email_alert_pipeline.py", "**details"): lambda: _variable_keys("src/email_alert_pipeline.py", "details"),
}
# Wrappers that forward the details their callers pass (scanned at those
# calls); any dict their file builds under that name is scanned too.
for _wrapper in (
    "src/email_alert_pipeline.py", "src/outputs/service.py", "src/storage/api_tokens.py", "src/storage/backups.py",
    "src/storage/configuration_bridge.py", "src/storage/configuration_sync.py", "src/storage/destinations.py",
    "src/storage/filtering.py", "src/storage/portability.py", "src/storage/route_destinations.py",
    "src/storage/routes.py", "src/storage/settings.py",
):
    SOURCES[(_wrapper, "details")] = (lambda path: lambda: _variable_keys(path, "details"))(_wrapper)


def _split(text):
    parts, depth, current, quote = [], 0, "", None
    for char in text:
        if quote:
            current += char
            if char == quote:
                quote = None
            continue
        if char in "\"'":
            quote = char
        elif char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif char == "," and depth == 0:
            parts.append(current.strip())
            current = ""
            continue
        current += char
    if current.strip():
        parts.append(current.strip())
    return parts


def _recorded():
    keys, outcomes, unexplained = set(EXTRA_KEYS), set(), set()
    for path in sorted((ROOT / "src").rglob("*.py")):
        relative = path.relative_to(ROOT).as_posix()
        code = path.read_text(encoding="utf-8")
        for match in AUDIT_CALL.finditer(code):
            call = _balanced(code, match.end() - 1)[1:-1]
            outcomes.update(re.findall(r',\s*["\'](success|failed|failure|denied|partial|warning|error)["\']', call))
            args = _split(call)
            if not args:
                continue
            last = args[-1]
            names = []
            if last.startswith("{"):
                keys.update(re.findall(r'["\']([a-z][a-z0-9_]*)["\']\s*:', last))
                names = [f"**{name}" for name in re.findall(r"\*\*([a-z_][a-z0-9_]*)\b", last)]
            elif not re.match(r'^f?["\']', last) and last != "None":
                names = [last]
            for name in names:
                if (relative, name) not in SOURCES:
                    unexplained.add((relative, name))
                elif SOURCES[(relative, name)] is not None:
                    keys |= SOURCES[(relative, name)]()
    return keys, outcomes, unexplained


def _labels():
    block = re.search(r"const AUDIT_DETAIL_LABELS = \{(.*?)\n\};", APP, re.S).group(1)
    return dict(re.findall(r'^\s*([a-z0-9_]+): t\("([^"]+)"\),', block, re.M))


def test_every_details_argument_is_scanned_or_explained():
    _keys, _outcomes, unexplained = _recorded()
    assert not unexplained, f"add to SOURCES with where its keys come from: {sorted(unexplained)}"


def test_every_recorded_detail_key_has_a_label():
    keys, _outcomes, _unexplained = _recorded()
    labels = _labels()
    missing = sorted(keys - set(labels))
    assert not missing, f"add to AUDIT_DETAIL_LABELS: {missing}"
    assert labels["rotated"] == "Credential replaced"
    assert labels["configured"] == "Credential set"
    assert labels["removed"] == "Credential removed"


def test_every_label_and_outcome_is_translated_in_every_language():
    _keys, outcomes, _unexplained = _recorded()
    assert {"success", "failed", "partial", "denied"} <= outcomes
    words = set(_labels().values()) | {outcome.capitalize() for outcome in outcomes} | {"Destination · Credential"}
    for code, catalogue in CATALOGUES.items():
        untranslated = sorted(word for word in words if not catalogue.get(word))
        assert not untranslated, (code, untranslated)


# #742 Test Engineer r3 L-4: the fixed values a detail records, read from
# where the server defines them, each with a readable name in the WebUI.
def _set_literal(path, pattern):
    return set(re.findall(r'"([a-z0-9_]+)"', re.search(pattern, _source(path), re.S).group(1)))


def _vocabulary():
    reasons = set()
    for path in (ROOT / "src").rglob("*.py"):
        if "formatters" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        reasons |= set(re.findall(r'reason="([a-z_]+)"', text))
        reasons |= set(re.findall(r'"reason": "([a-z_]+)"', text))
    mailboxes = _source("src/inputs/email_mailboxes.py")
    codes = set(re.findall(r'MailboxConnectionError\(\s*"([a-z_]+)"', mailboxes))
    for name in ("_FATAL_CONNECTION_ERRORS", "_RETRYABLE_CONNECTION_ERRORS"):
        codes |= _set_literal("src/inputs/email_mailboxes.py", rf"{name} = frozenset\(\s*\{{(.*?)\}}")
    settings = set()
    for path in ("src/storage/housekeeping.py", "src/storage/configuration_sync.py"):
        settings |= set(re.findall(r'\.set\(actor, "([a-z_]+)", "([a-z_]+)"', _source(path)))
    return {
        "role": _set_literal("src/storage/api_tokens.py", r"normalized_role not in \{(.*?)\}")
        | _set_literal("src/storage/users.py", r"normalized_role not in \{(.*?)\}"),
        "type": _set_literal("src/storage/backup_targets.py", r"target_type not in \{(.*?)\}"),
        "kind": set(re.findall(r'ImportPlan\(\s*"([a-z0-9_]+)"', _source("src/storage/portability.py"))),
        "reason": reasons,
        "namespace": {namespace for namespace, _key in settings} | {"integration"},
        "key": {key for _namespace, key in settings},
        "code": codes,
        "provider": _set_literal("src/storage/email_alerts.py", r"EMAIL_MAILBOX_PROVIDERS = frozenset\(\{(.*?)\}"),
    }


def _js_map(name):
    block = _balanced(APP, APP.index(f"const {name} = ") + len(f"const {name} = "))
    return block


def _value_labels():
    block = _js_map("AUDIT_VALUE_LABELS")
    labels = {}
    for key, body in re.findall(r"^  ([a-z_]+): (\{.*?\}),", block, re.M | re.S):
        labels[key] = dict(re.findall(r'([a-z0-9_]+): (?:t\()?"([^"]+)"', body))
    return labels


def test_every_recorded_vocabulary_value_has_a_translated_name():
    vocabulary = _vocabulary()
    labels = _value_labels()
    mailbox = dict(re.findall(r'([a-z_]+): t\("([^"]+)"\)', _js_map("MAILBOX_ERROR_MESSAGES")))
    delivery = dict(re.findall(r'([a-z_]+): t\("([^"]+)"\)', _js_map("ERROR_CODE_MESSAGES")))
    # Sanity: the scan finds the values the review named.
    assert "application" in vocabulary["role"] and "local" in vocabulary["type"]
    assert "destination_disabled" in vocabulary["reason"] and "provider_unreachable" in vocabulary["code"]
    assert {"portable", "v1_yaml"} <= vocabulary["kind"] and "regional" in vocabulary["key"]
    assert vocabulary["provider"] == {"gmail", "microsoft_365", "imap"}
    names = {}
    for key, values in vocabulary.items():
        for value in values:
            if key == "code":
                name = mailbox.get(value) or delivery.get(value)
            else:
                name = labels.get(key, {}).get(value)
            assert name, f"no readable name for {key}={value!r}"
            names[(key, value)] = name
    # Protocol names (NFS, SMB) are the same in every language.
    words = {name for name in names.values() if name not in {"NFS", "SMB"}}
    words |= {"All sources", "Withheld", "Browser", "Mailbox authorization failed.", "{0} route|{0} routes", "{0} warning|{0} warnings"}
    for code, catalogue in CATALOGUES.items():
        untranslated = sorted(word for word in words if not catalogue.get(word))
        assert not untranslated, (code, untranslated)


def test_a_credential_count_is_kept_and_any_other_credential_value_withheld():
    from storage.audit_events import AuditEventStore

    safe = AuditEventStore._safe_details({
        "secret_files": 3, "secrets_exported": False, "tokens_imported": 2, "secret": "x", "secret_files_note": "y",
    })
    assert safe == {
        "secret_files": 3, "secrets_exported": False, "tokens_imported": 2,
        "secret": "<redacted>", "secret_files_note": "<redacted>",
    }
    assert AuditEventStore._safe_details({"secret_files": "abc"}) == {"secret_files": "<redacted>"}


def test_no_labelled_detail_is_stored_withheld():
    # #742 review r7 L1: a labelled key whose name looks sensitive is stored
    # as <redacted> and shown "Withheld" unless it is a kept count.
    from storage.audit_events import _CREDENTIAL_COUNT_KEYS, _SENSITIVE_KEY

    keys, _outcomes, _unexplained = _recorded()
    withheld = sorted(
        key for key in keys & set(_labels())
        if _SENSITIVE_KEY.search(key) and key not in _CREDENTIAL_COUNT_KEYS
    )
    assert not withheld, f"add to _CREDENTIAL_COUNT_KEYS if a count: {withheld}"
    assert "tokens_imported" in keys


def test_historical_and_part_action_labels_are_translated():
    # Final re-walk L-4: the removed Notices feature's actions stay in older
    # audit logs; they and every action part are catalogued in every language.
    extractor = _source("tools/i18n_extract.mjs")
    assert '"notice.create", "notice.dismiss"' in extractor
    words = {"Notice · Create", "Notice · Dismiss", "Notice", "Create", "Dismiss", "Destination"}
    for code, catalogue in CATALOGUES.items():
        untranslated = sorted(word for word in words if not catalogue.get(word))
        assert not untranslated, (code, untranslated)


def test_a_notice_action_names_the_notice_as_the_resource_column_does():
    # #746 Test Engineer F-3: ja said お知らせ in the action and 通知 in the
    # resource column of the same row. Every language uses one term.
    for code, catalogue in CATALOGUES.items():
        for key in ("Notice · Create", "Notice · Dismiss"):
            assert catalogue[key].split(" · ")[0] == catalogue["Notice"], (code, key)


def test_an_action_part_reads_as_in_the_full_action_labels():
    # #746 Test Engineer G-2: pt said "Criação" (a noun) for the part
    # "Create" and in "Notice · Create", where every other pt action says
    # "Criar". A part shown alone reads as it does inside the full labels.
    for code, catalogue in CATALOGUES.items():
        for part, full in (("Create", "Destination · Create"), ("Update", "Destination · Update"), ("Run", "Backup · Run")):
            if full in catalogue and len(catalogue[full].split(" · ")) == 2:
                assert catalogue[part] == catalogue[full].split(" · ")[1], (code, part)
        assert catalogue["Notice · Create"] == f"{catalogue['Notice']} · {catalogue['Create']}", code
    assert CATALOGUES["pt"]["Notice · Create"] == "Aviso informativo · Criar"


def test_reviewed_action_words():
    # #746 Test Engineer G-4 and review r3 note 1: German actions use the verb
    # ("Prüfen"), Health is not confused with State, and the reviewed picks.
    de, pl, ja, zh = (CATALOGUES[code] for code in ("de", "pl", "ja", "zh"))
    assert de["Health · Check"] == "Systemzustand · Prüfen"
    assert de["Check"] == "Prüfen" and de["Health"] != de["State"]
    assert de["Routing authority"] == "Routing-Zuständigkeit"
    assert pl["Routing authority"] == "Nadrzędność routingu" and pl["Suppress"] == "Wyciszenie"
    assert ja["Routing authority"] == "ルーティングの管理元" and ja["Setup"] == "セットアップ"
    assert zh["Health"] == "运行状况"
    # A full label uses the same word as its part.
    for code, catalogue in CATALOGUES.items():
        assert catalogue["Configuration · Routing authority"].split(" · ")[1] == catalogue["Routing authority"], code
