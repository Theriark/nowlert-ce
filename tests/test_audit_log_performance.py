"""NCE-134: the Audit log opens in about a second with about 900k events.

Schema 20 indexes the audit log; the seven-day summary reads only the last
14 days and the filter options step through the indexes. These tests check
that the answers are exactly those of the previous full scans, that SQLite
really uses the indexes, and, at a scaled-down size, that opening the page
stays fast. The full 900k benchmark (tools/bench_audit_log.py) runs locally
with NOWLERT_AUDIT_BENCH=900000.
"""

from __future__ import annotations

import os
import random
import sys
from pathlib import Path

import pytest

from storage.audit_events import AuditEventStore
from storage.database import Database
from storage.ownership import Actor

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import bench_audit_log  # noqa: E402

NOW = 1_800_000_000
USER = "b" * 32


@pytest.fixture
def store(tmp_path):
    database = Database(tmp_path / "audit.db")
    database.migrate()
    bench_audit_log.seed(database, 3000, now=NOW, user_id=USER)
    # Edges of the two seven-day windows and future and empty values.
    rows = [
        (USER, "edge.current", "x", None, "success", "{}", NOW - 7 * 86400),
        (None, "edge.previous", "x", None, "failed", "{}", NOW - 7 * 86400 - 1),
        (None, "edge.previous", "x", None, "warning", "{}", NOW - 14 * 86400),
        (None, "edge.outside", "x", None, "denied", "{}", NOW - 14 * 86400 - 1),
        (USER, "edge.now", "x", None, "Success", "{}", NOW),
        (None, "edge.future", "x", None, "odd", "{}", NOW + 1),
        (None, "edge.empty", "", None, "", "{}", NOW - 3),
    ]
    with database.transaction() as connection:
        connection.executemany(
            "INSERT INTO audit_events(actor_user_id, action, resource_type, resource_id, outcome, details_json, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
    return AuditEventStore(database, clock=lambda: NOW)


ADMIN = Actor("a" * 32, "admin")
REGULAR = Actor(USER, "user")
BUCKETS = {
    "success": {"success", "ok", "healthy", "delivered", "accepted", "completed"},
    "warning": {"warning", "warn", "pending", "retrying"},
    "failed": {"failed", "failure", "error", "denied", "invalid"},
}


def _reference_summary(store, actor):
    with store.database.connect() as connection:
        rows = connection.execute("SELECT actor_user_id, outcome, created_at FROM audit_events").fetchall()
    result = {"total": 0, "current": dict.fromkeys(("success", "warning", "failed", "other"), 0),
              "previous": dict.fromkeys(("success", "warning", "failed", "other"), 0)}
    for row in rows:
        if not actor.is_admin and row["actor_user_id"] != actor.user_id:
            continue
        result["total"] += 1
        at = row["created_at"]
        period = ("current" if NOW - 7 * 86400 <= at < NOW + 1
                  else "previous" if NOW - 14 * 86400 <= at < NOW - 7 * 86400 else None)
        if period:
            outcome = str(row["outcome"]).lower()
            bucket = next((name for name, words in BUCKETS.items() if outcome in words), "other")
            result[period][bucket] += 1
    return result


@pytest.mark.parametrize("actor", [ADMIN, REGULAR], ids=["admin", "user"])
def test_the_summary_is_exactly_the_full_count(store, actor):
    assert store.summary_visible(actor) == _reference_summary(store, actor)


@pytest.mark.parametrize("actor", [ADMIN, REGULAR], ids=["admin", "user"])
def test_the_filter_options_are_exactly_the_distinct_values(store, actor):
    visible = "1" if actor.is_admin else "actor_user_id = ?"
    parameters = () if actor.is_admin else (actor.user_id,)
    with store.database.connect() as connection:
        expected = {
            key: [row[0] for row in connection.execute(
                f"SELECT DISTINCT {field} FROM audit_events WHERE {visible} AND {field} != '' ORDER BY {field}", parameters)]
            for key, field in (("actions", "action"), ("outcomes", "outcome"), ("resource_types", "resource_type"))
        }
    assert store.filter_options(actor) == expected
    assert "" not in store.filter_options(actor)["resource_types"]


def _plan(store, sql, parameters=()):
    with store.database.connect() as connection:
        return " | ".join(row[-1] for row in connection.execute("EXPLAIN QUERY PLAN " + sql, parameters))


def test_the_audit_log_queries_use_the_schema_20_indexes(store):
    with store.database.connect() as connection:
        names = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_events'")}
    assert {"audit_events_action", "audit_events_outcome", "audit_events_resource_type",
            "audit_events_created_outcome", "audit_events_actor_created"} <= names
    window = _plan(store, "SELECT outcome, COUNT(*) FROM audit_events WHERE 1 AND created_at >= ? AND created_at < ? GROUP BY outcome", (NOW - 14 * 86400, NOW))
    assert "audit_events_created_outcome" in window or "audit_events_created_at" in window, window
    user = _plan(store, "SELECT COUNT(*) FROM audit_events WHERE actor_user_id = ? AND created_at >= ?", (USER, NOW - 14 * 86400))
    assert "audit_events_actor_created" in user, user
    step = _plan(store, "SELECT MIN(action) FROM audit_events WHERE action > ?", ("",))
    assert "audit_events_action" in step, step


def test_opening_the_audit_log_is_fast_at_a_scaled_size(tmp_path):
    # CI: 60k events, with a generous budget for a shared runner. The local
    # 900k run is below (NOWLERT_AUDIT_BENCH).
    timings = bench_audit_log.run(60_000, str(tmp_path))
    opening = timings["admin page (7 days)"] + timings["admin filter options"] + timings["admin summary"]
    assert opening < 1000, timings
    assert max(timings.values()) < 1000, timings


@pytest.mark.skipif(not os.environ.get("NOWLERT_AUDIT_BENCH"), reason="set NOWLERT_AUDIT_BENCH=900000 to run the full benchmark")
def test_opening_the_audit_log_at_full_size(tmp_path):
    events = int(os.environ["NOWLERT_AUDIT_BENCH"])
    timings = bench_audit_log.run(events, str(tmp_path))
    opening = timings["admin page (7 days)"] + timings["admin filter options"] + timings["admin summary"]
    print({name: round(value) for name, value in timings.items()}, f"opening={opening:.0f} ms")
    assert opening < 1000, timings
