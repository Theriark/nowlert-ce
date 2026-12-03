"""Every severity and status value of the integration catalogue has a label.

The WebUI shows these values (Delivery history pills and filters, the
Filtering editor, Routing Flow filter cards) through ``capitalize()`` in
src/webui/app.js: the value becomes an English label ("timed_out" -> "Timed
out", or the label in VOCABULARY_LABELS) that is translated through the
catalogues. A value without a label would show in English in every language,
so a new value in src/integrations/catalog.py must come with its label here.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from integrations import catalog


ROOT = Path(__file__).resolve().parents[1]
WEBUI = ROOT / "src" / "webui"
APP = (WEBUI / "app.js").read_text(encoding="utf-8")
CATALOGUE_CODES = (
    "cs", "da", "de", "el", "es", "fi", "fr", "it", "ja", "nb",
    "nl", "pl", "pt", "ro", "ru", "sv", "tr", "uk", "zh",
)


def vocabulary() -> set[str]:
    values: set[str] = set()
    for item in catalog.INTEGRATIONS if hasattr(catalog, "INTEGRATIONS") else catalog.integrations():
        filters = item.get("route_filters", {}) if isinstance(item, dict) else {}
        for key in ("severities", "statuses"):
            values.update(str(value) for value in filters.get(key) or ())
    return values


def overrides() -> dict[str, str]:
    block = APP.split("const VOCABULARY_LABELS = {", 1)[1].split("};", 1)[0]
    return dict(re.findall(r'^\s*([a-z_]+): "([^"]+)",', block, re.MULTILINE))


def label(value: str) -> str:
    """The English label capitalizeText() in app.js gives a value."""

    key = value.strip().lower()
    mapped = overrides().get(key)
    if mapped:
        return mapped
    text = value.replace("_", " ")
    return text[:1].upper() + text[1:]


def status_labels() -> set[str]:
    block = APP.split("const STATUS_LABELS = [", 1)[1].split("];", 1)[0]
    return set(re.findall(r't\("([^"]+)"\)', block))


def test_the_catalogue_has_a_vocabulary():
    assert len(vocabulary()) >= 50


def test_every_vocabulary_value_has_a_registered_label():
    registered = status_labels()
    missing = sorted(f"{value} -> {label(value)}" for value in vocabulary() if label(value) not in registered)
    assert missing == []


def test_every_vocabulary_label_is_in_the_source_list_and_every_catalogue():
    source = set(json.loads((WEBUI / "i18n" / "source.json").read_text(encoding="utf-8")))
    labels = {label(value) for value in vocabulary()}
    assert sorted(labels - source) == []
    for code in CATALOGUE_CODES:
        catalogue = json.loads((WEBUI / "i18n" / f"{code}.json").read_text(encoding="utf-8"))
        missing = sorted(item for item in labels if not str(catalogue.get(item, "")).strip())
        assert missing == [], code


def test_the_override_labels_match_the_label_rule():
    # A value written as one word gets a readable label, never the raw word.
    for value in ("downtimestart", "flappingstop", "alerthandler", "waiting_confirmation", "warn"):
        assert value in overrides()
    assert label("timed_out") == "Timed out"
    assert label("downtimestart") == "Downtime started"


# Delivery outcomes shown next to the severity pill in Delivery history.
DELIVERY_OUTCOMES = ("delivered", "failed", "retry_scheduled", "filtered", "pending", "retrying", "skipped", "success", "unknown")


def _catalogues() -> dict[str, dict[str, str]]:
    catalogues = {"en": {}}
    for code in CATALOGUE_CODES:
        catalogues[code] = json.loads((WEBUI / "i18n" / f"{code}.json").read_text(encoding="utf-8"))
    return catalogues


def _collisions(where: str, texts: set[str], catalogue: dict[str, str]) -> list[str]:
    """Distinct English labels that one catalogue shows as the same word."""

    shown: dict[str, list[str]] = {}
    for text in sorted(texts):
        shown.setdefault((catalogue.get(text) or text).casefold(), []).append(text)
    return [f"{where}: {' / '.join(group)} all show {name!r}" for name, group in shown.items() if len(group) > 1]


def test_no_integration_shows_two_identical_labels_in_any_language():
    """#724 live finding V-1 and Test Engineer R-1: in the Filtering editor,
    values with the same English label (Prometheus "warn" and "warning", both
    "Warning") are one choice. Every other label shown in one integration's
    editor, across all of its enum fields (severities and statuses), must
    differ in every catalogue, or one language would show two identical
    choices (German "Fehler" for both error and failure, Russian "Ошибка" for
    the error severity and the failed status)."""

    problems = []
    merged = set()
    for item in catalog.integrations():
        filters = item.get("route_filters", {}) or {}
        texts = set()
        for key in ("severities", "statuses"):
            english = {}
            for value in filters.get(key) or ():
                english.setdefault(label(str(value)), []).append(str(value))
            merged.update(tuple(values) for values in english.values() if len(values) > 1)
            texts.update(english)
        for code, catalogue in _catalogues().items():
            problems.extend(_collisions(f"{item['id']} {code}", texts, catalogue))
    assert problems == []
    # The only merged values are true synonyms.
    assert merged == {("warning", "warn")}


def test_delivery_history_severity_and_outcome_pills_differ_in_every_language():
    """Test Engineer R-1: Delivery history shows a severity pill and an
    outcome pill side by side. A severity and an outcome with different
    English labels must not read the same in any catalogue (Russian "Ошибка"
    for both the error severity and the failed outcome)."""

    severities = {label(value) for value in vocabulary()} | {"Unknown", "Information", "Info"}
    outcomes = {label(value) for value in DELIVERY_OUTCOMES}
    problems = []
    for code, catalogue in _catalogues().items():
        for severity in sorted(severities):
            for outcome in sorted(outcomes):
                if severity == outcome:
                    continue
                left = (catalogue.get(severity) or severity).casefold()
                right = (catalogue.get(outcome) or outcome).casefold()
                if left == right:
                    problems.append(f"{code}: severity {severity!r} and outcome {outcome!r} both show {left!r}")
    assert problems == []
