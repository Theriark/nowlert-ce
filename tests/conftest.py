"""Shared pytest bootstrap for Nowlert unit tests.

Tests deliberately avoid importing the private ``config/config.yaml`` or
writing production logs. The application modules use top-level imports from
``src``, so this bootstrap provides a minimal public configuration and a
standard-library logger before those modules are collected.
"""

from __future__ import annotations

import logging
import sys

from pathlib import Path
from types import ModuleType

import pytest


ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"

sys.path.insert(
    0,
    str(SRC),
)


class TestConfig:
    """Small config provider matching the application's ``get`` API."""

    __test__ = False

    def __init__(self):

        self._data = {
            "presentation": {
                "timezone": "UTC",
            },
            "notifications": {
                "xo": {
                    "show_ids": False,
                },
                "zabbix": {
                    "show_ids": False,
                },
                "unifi_protect": {
                    "device_aliases": {},
                },
            },
        }

    def get(
        self,
        *keys,
        default=None,
    ):

        value = self._data

        for key in keys:

            if not isinstance(value, dict):

                return default

            value = value.get(
                key,
            )

            if value is None:

                return default

        return value


config_module = ModuleType(
    "config",
)

config_module.config = TestConfig()

sys.modules["config"] = config_module


logger_module = ModuleType(
    "logger",
)

logger_module.log = logging.getLogger(
    "nowlert.tests",
)

sys.modules["logger"] = logger_module


# #742 review r6: every detail key an audit event really records needs a
# catalogued label (AUDIT_DETAIL_LABELS in src/webui/app.js). The keys of
# every event Nowlert's own code writes during the run are collected; a key
# without a label fails the run at its end. Events a test writes itself
# (with made-up keys) are left out.
_RECORDED_AUDIT_KEYS: dict[str, str] = {}
# Re-walk L-4: every action Nowlert's own code records must show a
# catalogued label, or at least catalogued parts (auditActionLabel in
# src/webui/app.js shows the parts translated).
_RECORDED_AUDIT_ACTIONS: dict[str, str] = {}


def pytest_configure(config):
    import storage.audit_events as audit_events

    original = audit_events.AuditEventStore.__dict__["_safe_details"].__func__

    def collecting(cls, details):
        safe = original(cls, details)
        # The code that called write (past write and recording_write below).
        frame = sys._getframe(1)
        while frame and (frame.f_code.co_filename.endswith("audit_events.py") or frame.f_code.co_filename == __file__):
            frame = frame.f_back
        caller = frame.f_code.co_filename if frame else ""
        if str(SRC) in caller and isinstance(safe, dict):
            for key in safe:
                _RECORDED_AUDIT_KEYS.setdefault(str(key), caller)
        return safe

    audit_events.AuditEventStore._safe_details = classmethod(collecting)

    original_write = audit_events.AuditEventStore.write

    def recording_write(self, actor, action, *args, **kwargs):
        caller = sys._getframe(1).f_code.co_filename
        if str(SRC) in caller:
            _RECORDED_AUDIT_ACTIONS.setdefault(str(action), caller)
        return original_write(self, actor, action, *args, **kwargs)

    audit_events.AuditEventStore.write = recording_write


# The label auditActionLabel() in src/webui/app.js and auditLabel() in
# tools/i18n_extract.mjs make of an action.
_AUDIT_ACTION_PARTS = {"secret": "Credential", "oauth": "OAuth"}


def _audit_action_label(action):
    parts = []
    for part in str(action).split("."):
        text = _AUDIT_ACTION_PARTS.get(part) or part.replace("_", " ")
        parts.append(text[:1].upper() + text[1:])
    return " · ".join(parts)


def _unlabelled_actions():
    import json

    source = set(json.loads((SRC / "webui" / "i18n" / "source.json").read_text(encoding="utf-8")))
    unlabelled = {}
    for action, caller in _RECORDED_AUDIT_ACTIONS.items():
        label = _audit_action_label(action)
        if label not in source and not all(part in source for part in label.split(" · ")):
            unlabelled[action] = caller
    return unlabelled


def pytest_sessionfinish(session, exitstatus):
    import re

    unlabelled = _unlabelled_actions()
    if unlabelled:
        sys.stderr.write(
            "\nAudit actions recorded without a catalogued label or parts (tools/i18n_extract.mjs):\n"
            + "".join(f"  {action} (from {caller})\n" for action, caller in sorted(unlabelled.items()))
        )
        session.exitstatus = 1
    if not _RECORDED_AUDIT_KEYS:
        # A full run (no file arguments, no -k or -m) always records events;
        # nothing recorded means the recorder no longer sees them (#742
        # review r7 note 1).
        config = session.config
        full_run = (
            config.args_source != pytest.Config.ArgsSource.ARGS
            and not config.option.keyword
            and not config.option.markexpr
        )
        if full_run and session.testscollected:
            sys.stderr.write("\nThe audit key recorder recorded no audit event in a full run.\n")
            session.exitstatus = 1
        return
    app = (SRC / "webui" / "app.js").read_text(encoding="utf-8")
    block = re.search(r"const AUDIT_DETAIL_LABELS = \{(.*?)\n\};", app, re.S)
    labels = set(re.findall(r"^\s*([a-z0-9_]+): t\(", block.group(1), re.M)) if block else set()
    missing = {key: caller for key, caller in _RECORDED_AUDIT_KEYS.items() if key not in labels}
    # A labelled key with a sensitive-looking name would show "Withheld":
    # it must be one of the counts the audit store keeps (#742 review r7 L1).
    import storage.audit_events as audit_events

    withheld = {
        key: caller for key, caller in _RECORDED_AUDIT_KEYS.items()
        if key in labels and audit_events._SENSITIVE_KEY.search(key)
        and key not in audit_events._CREDENTIAL_COUNT_KEYS
    }
    if withheld:
        sys.stderr.write(
            "\nLabelled audit detail keys stored as <redacted> (add to _CREDENTIAL_COUNT_KEYS if a count):\n"
            + "".join(f"  {key} (from {caller})\n" for key, caller in sorted(withheld.items()))
        )
        session.exitstatus = 1
    if missing:
        sys.stderr.write(
            "\nAudit detail keys recorded without a label in AUDIT_DETAIL_LABELS:\n"
            + "".join(f"  {key} (from {caller})\n" for key, caller in sorted(missing.items()))
        )
        session.exitstatus = 1
