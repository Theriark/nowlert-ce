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


def pytest_configure(config):
    import storage.audit_events as audit_events

    original = audit_events.AuditEventStore.__dict__["_safe_details"].__func__

    def collecting(cls, details):
        safe = original(cls, details)
        caller = sys._getframe(2).f_code.co_filename
        if str(SRC) in caller and isinstance(safe, dict):
            for key in safe:
                _RECORDED_AUDIT_KEYS.setdefault(str(key), caller)
        return safe

    audit_events.AuditEventStore._safe_details = classmethod(collecting)


def pytest_sessionfinish(session, exitstatus):
    import re

    if not _RECORDED_AUDIT_KEYS:
        return
    app = (SRC / "webui" / "app.js").read_text(encoding="utf-8")
    block = re.search(r"const AUDIT_DETAIL_LABELS = \{(.*?)\n\};", app, re.S)
    labels = set(re.findall(r"^\s*([a-z0-9_]+): t\(", block.group(1), re.M)) if block else set()
    missing = {key: caller for key, caller in _RECORDED_AUDIT_KEYS.items() if key not in labels}
    if missing:
        sys.stderr.write(
            "\nAudit detail keys recorded without a label in AUDIT_DETAIL_LABELS:\n"
            + "".join(f"  {key} (from {caller})\n" for key, caller in sorted(missing.items()))
        )
        session.exitstatus = 1
