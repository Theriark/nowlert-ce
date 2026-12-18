"""The delivery error templates (src/outputs/delivery_errors.py) list every
message an adapter can store as a delivery's safe_error, so the WebUI can
search each by its translation.

Two checks: every literal assigned to safe_error is listed (the catalogue
extractor's own scan), and every other expression stored as safe_error is
known here: a stored or passed-on value, or an exception whose message is
listed. A new source of stored text fails until it is added."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

from outputs.delivery_errors import (
    DELIVERY_ERROR_TEMPLATES,
    DESTINATION_HOST_NOT_FOUND_MESSAGE,
    TEAMS_MODERN_IMAGE_UNAVAILABLE,
)
from outputs.teams import TeamsModernImageUnavailable

ROOT = Path(__file__).resolve().parents[1]

# Expressions stored as safe_error that are not a literal: (file, expression)
# and the listed message it carries, or None when it passes on a message that
# was already checked (or is no delivery error).
NON_LITERAL_SOURCES = {
    # An exception's message (TeamsModernImageUnavailable.MESSAGE).
    ("src/outputs/platform.py", "str(error),"): TEAMS_MODERN_IMAGE_UNAVAILABLE,
    # A host name that does not resolve (platform_common.host_not_found_result).
    ("src/outputs/platform_common.py", "DESTINATION_HOST_NOT_FOUND_MESSAGE,"): DESTINATION_HOST_NOT_FOUND_MESSAGE,
    # The preview's safe_error set above (Teams exception or Slack literal).
    ("src/outputs/platform.py", 'str(preview.metadata.get("safe_error") or ""),'): None,
    # The Slack Modern Card literal assigned to the safe_error variable.
    ("src/outputs/platform.py", "safe_error,"): None,
    # A DeliveryResult's message, recorded or shown as it is.
    ("src/outputs/service.py", 'str(result.safe_error or "")[:500],'): None,
    ("src/storage/delivery.py", "self._safe(result.safe_error, 500)"): None,
    ("src/storage/delivery.py", "safe_error,"): None,
    ("src/storage/delivery.py", 'str(row["safe_error"] or ""),'): None,
    ("src/storage/destinations.py", 'sanitize_text(getattr(result, "safe_error", ""))[:500]'): None,
    ("src/api/platform.py", "item.safe_error,"): None,
    ("src/api/platform.py", "sanitize_text(item.safe_error)[:500],"): None,
    ("src/api/access_acceptance.py", 'str(row["last_test_safe_error"] or "")'): None,
    # Type annotations.
    ("src/storage/delivery.py", 'str = ""'): None,
    ("src/storage/delivery.py", "str"): None,
    ("src/storage/email_alerts.py", "str | None = None,"): None,
    # Mailbox synchronization errors, not delivery errors.
    ("src/inputs/email_mailboxes.py", "message,"): None,
}


def _literal_messages() -> set[str]:
    program = (
        'import("./tools/i18n_extract.mjs").then((m) => '
        "console.log(JSON.stringify(m.deliveryErrorMessages())))"
    )
    result = subprocess.run(["node", "-e", program], cwd=ROOT, capture_output=True, text=True, check=True)
    # The Slack wrapper is matched around the others.
    return set(json.loads(result.stdout)) - {"{0} (Slack: {1})"}


def _non_literal_sources() -> set[tuple[str, str]]:
    found = set()
    for path in sorted((ROOT / "src").rglob("*.py")):
        lines = path.read_text(encoding="utf-8").split("\n")
        for index, line in enumerate(lines):
            for match in re.finditer(r'\bsafe_error"?\s*[:=](?!=)\s*', line):
                rest, following = line[match.end():].strip(), index
                while rest in ("", "(") and following + 1 < len(lines):
                    following += 1
                    rest = lines[following].strip()
                if not re.match(r'f?"', rest):
                    found.add((path.relative_to(ROOT).as_posix(), rest))
    return found


def test_every_literal_delivery_error_is_a_template():
    missing = _literal_messages() - set(DELIVERY_ERROR_TEMPLATES)
    assert not missing, f"add to src/outputs/delivery_errors.py: {sorted(missing)}"


def test_every_other_stored_delivery_error_is_known_and_listed():
    unknown = _non_literal_sources() - set(NON_LITERAL_SOURCES)
    assert not unknown, f"a new safe_error source: list its message and add it here: {sorted(unknown)}"
    for message in NON_LITERAL_SOURCES.values():
        assert message is None or message in DELIVERY_ERROR_TEMPLATES, message
    assert TeamsModernImageUnavailable.MESSAGE == TEAMS_MODERN_IMAGE_UNAVAILABLE
    assert str(TeamsModernImageUnavailable(TeamsModernImageUnavailable.MESSAGE)) in DELIVERY_ERROR_TEMPLATES


def test_the_templates_hold_nothing_else():
    expected = _literal_messages() | {message for message in NON_LITERAL_SOURCES.values() if message}
    assert set(DELIVERY_ERROR_TEMPLATES) == expected
    assert len(DELIVERY_ERROR_TEMPLATES) == len(set(DELIVERY_ERROR_TEMPLATES))
