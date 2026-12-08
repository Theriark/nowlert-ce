"""NCE-134: the Audit log opens in about a second with about 900k events.

Schema 20 indexes the audit log. On the store the API uses
(AccessControlledAuditEventStore), every event is visible to an
administrator except destination events, so counts are all events minus
destination events plus the visible destination ones, those counted per
group through an index. The summary reads only the last 14 days, and the
filter options step through the indexes.

These tests check that every answer is exactly that of the visibility rule
applied to each event, that SQLite really uses the indexes, and, at a
scaled-down size, that opening the page stays fast. The full 900k benchmark
(tools/bench_audit_log.py) runs locally with NOWLERT_AUDIT_BENCH=900000.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from storage.audit_events import AuditEventStore
from storage.database import Database
from storage.destination_access import AccessControlledAuditEventStore
from storage.ownership import Actor

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import bench_audit_log as bench  # noqa: E402

NOW = 1_800_000_000
ADMIN = Actor(bench.ADMIN_ID, "admin")
OWNER = Actor(bench.OWNER_ID, "user")
PRIVATE = f"{1:032x}"  # the owner's private destination (bench.seed: index 1)
SHARED = f"{2:032x}"   # the sharer's shared destination


@pytest.fixture
def database(tmp_path):
    database = Database(tmp_path / "audit.db")
    database.migrate()
    bench.seed(database, 4000, now=NOW, destinations=30)
    rows = [
        # Window edges, a future event, empty values.
        (bench.ADMIN_ID, "edge.current", "platform", None, "success", NOW - 7 * 86400),
        (None, "edge.previous", "platform", None, "failed", NOW - 7 * 86400 - 1),
        (None, "edge.previous", "platform", None, "warning", NOW - 14 * 86400),
        (None, "edge.outside", "platform", None, "denied", NOW - 14 * 86400 - 1),
        (bench.ADMIN_ID, "edge.now", "platform", None, "Success", NOW),
        (None, "edge.future", "platform", None, "odd", NOW + 1),
        (None, "edge.empty", "", None, "", NOW - 3),
        # Destination visibility: the owner's private destination (hidden),
        # a private-network decision on it (shown), a shared one (shown), a
        # deleted destination by a regular user (hidden) or the system (shown).
        (bench.OWNER_ID, "only.private", "destination", PRIVATE, "success", NOW - 60),
        (bench.ADMIN_ID, "destination.approve_private_network", "destination", PRIVATE, "success", NOW - 61),
        (bench.SHARER_ID, "only.shared", "destination", SHARED, "success", NOW - 62),
        (bench.OWNER_ID, "only.orphan_user", "destination", "gone-x", "failed", NOW - 63),
        (None, "only.orphan_system", "destination_filter", "gone-y", "failed", NOW - 64),
    ]
    with database.transaction() as connection:
        connection.executemany(
            "INSERT INTO audit_events(actor_user_id, action, resource_type, resource_id, outcome, details_json, created_at)"
            " VALUES (?, ?, ?, ?, ?, '{\"name\": \"Lab\"}', ?)", rows)
    return database


STORES = [AccessControlledAuditEventStore, AuditEventStore]
CASES = [(AccessControlledAuditEventStore, ADMIN), (AuditEventStore, ADMIN), (AuditEventStore, OWNER),
         (AccessControlledAuditEventStore, OWNER)]
IDS = ["real-admin", "base-admin", "base-user", "real-user"]
BUCKETS = {
    "success": ("success", "ok", "healthy", "delivered", "accepted", "completed"),
    "warning": ("warning", "warn", "pending", "retrying"),
    "failed": ("failed", "failure", "error", "denied", "invalid"),
}


def _visible(store, connection, actor):
    """Every visible event, by the store's own per-event visibility rule."""
    clause, parameters = store._visibility(actor)
    return connection.execute(
        f"SELECT * FROM audit_events WHERE {clause}", parameters,
    ).fetchall()


@pytest.mark.parametrize(("store_class", "actor"), CASES, ids=IDS)
def test_the_summary_is_exactly_the_per_event_rule(database, store_class, actor):
    store = store_class(database, clock=lambda: NOW)
    with database.connect() as connection:
        rows = _visible(store, connection, actor)
    expected = {"total": len(rows), "current": dict.fromkeys(("success", "warning", "failed", "other"), 0),
                "previous": dict.fromkeys(("success", "warning", "failed", "other"), 0)}
    for row in rows:
        at = row["created_at"]
        period = ("current" if NOW - 7 * 86400 <= at < NOW + 1
                  else "previous" if NOW - 14 * 86400 <= at < NOW - 7 * 86400 else None)
        if period:
            outcome = str(row["outcome"]).lower()
            expected[period][next((name for name, words in BUCKETS.items() if outcome in words), "other")] += 1
    assert store.summary_visible(actor) == expected


FILTERS = [
    {},
    {"since": NOW - 7 * 86400},
    {"action": "destination.update"},
    {"outcome": "failed", "since": NOW - 30 * 86400},
    {"search": "lab"},
    {"search": "only."},
    {"search": "zzz", "label_action": ["only.private", "only.shared"], "label_reason": ["target_changed"]},
    {"category": "account"},
]


@pytest.mark.parametrize(("store_class", "actor"), CASES, ids=IDS)
@pytest.mark.parametrize("filters", FILTERS, ids=[str(item) for item in FILTERS])
def test_the_count_is_exactly_the_per_event_rule(database, store_class, actor, filters):
    store = store_class(database, clock=lambda: NOW)
    where, parameters = store._query_where(actor, filters)
    with database.connect() as connection:
        expected = connection.execute(f"SELECT COUNT(*) FROM audit_events WHERE {where}", parameters).fetchone()[0]
    assert store.count_visible(actor, **filters) == expected
    # The page lists the same events.
    listed = store.list_visible(actor, 500, 0, **filters)
    assert len(listed) == min(expected, 500)


def test_the_destination_visibility_cases(database):
    store = AccessControlledAuditEventStore(database, clock=lambda: NOW)
    actions = {item.action for item in store.list_visible(ADMIN, 500, 0, search="only.")}
    assert actions == {"only.shared", "only.orphan_system"}
    assert store.count_visible(ADMIN, search="only.") == 2
    shown = {item.action for item in store.list_visible(ADMIN, 500, 0, action="destination.approve_private_network")}
    assert shown == {"destination.approve_private_network"}


@pytest.mark.parametrize(("store_class", "actor"), CASES, ids=IDS)
def test_the_filter_options_are_exactly_the_visible_values(database, store_class, actor):
    store = store_class(database, clock=lambda: NOW)
    with database.connect() as connection:
        rows = _visible(store, connection, actor)
    expected = {
        key: sorted({row[field] for row in rows if row[field]})
        for key, field in (("actions", "action"), ("outcomes", "outcome"), ("resource_types", "resource_type"))
    }
    options = store.filter_options(actor)
    assert options == expected
    if store_class is AccessControlledAuditEventStore and actor.is_admin:
        assert "only.private" not in options["actions"] and "only.orphan_user" not in options["actions"]
        assert "only.shared" in options["actions"]


def _plan(connection, sql, parameters=()):
    return " | ".join(row[-1] for row in connection.execute("EXPLAIN QUERY PLAN " + sql, parameters))


def test_the_real_store_queries_use_the_schema_20_indexes(database):
    store = AccessControlledAuditEventStore(database, clock=lambda: NOW)
    with database.connect() as connection:
        names = {row[0] for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_events'")}
        assert {"audit_events_action", "audit_events_outcome", "audit_events_resource_created",
                "audit_events_resource_actor", "audit_events_created_outcome", "audit_events_actor_created"} <= names
        # Note 2: (created_at, outcome) makes the schema 1 created_at index redundant.
        assert "audit_events_created_at" not in names
        rule, rule_parameters = store._visible_group_rule(ADMIN)
        grouped = _plan(connection, f"""
            SELECT COUNT(*) FROM (
                SELECT resource_type, resource_id, actor_user_id, COUNT(*) FROM audit_events
                WHERE {store.DESTINATION_EVENTS} AND 1
                GROUP BY resource_type, resource_id, actor_user_id, action) AS grouped""")
        assert "COVERING INDEX audit_events_resource_actor" in grouped and "TEMP B-TREE" not in grouped, grouped
        everything = _plan(connection, "SELECT COUNT(*) FROM audit_events WHERE 1")
        assert "COVERING INDEX" in everything, everything
        for clause, parameters, _sign in store._visible_parts(ADMIN):
            window = _plan(connection, f"SELECT outcome, COUNT(*) FROM audit_events WHERE ({clause})"
                                       " AND created_at >= ? AND created_at < ? GROUP BY outcome",
                           (*parameters, NOW - 14 * 86400, NOW + 1))
            assert "audit_events_created_outcome" in window or "audit_events_resource_created" in window, window
        step = _plan(connection, "SELECT MIN(action) FROM audit_events WHERE action > ?", ("",))
        assert "audit_events_action" in step, step


def test_opening_the_audit_log_is_fast_at_a_scaled_size(tmp_path):
    # CI: 60k events on the real store, with a generous budget for a shared
    # runner. The local 900k run is below (NOWLERT_AUDIT_BENCH).
    timings = bench.run(60_000, str(tmp_path))
    assert timings["opening the page"] < 1000, timings


@pytest.mark.skipif(not os.environ.get("NOWLERT_AUDIT_BENCH"), reason="set NOWLERT_AUDIT_BENCH=900000 to run the full benchmark")
def test_opening_the_audit_log_at_full_size(tmp_path):
    events = int(os.environ["NOWLERT_AUDIT_BENCH"])
    timings = bench.run(events, str(tmp_path))
    print({name: round(value) for name, value in timings.items()})
    assert timings["opening the page"] < 1000, timings


def test_every_opening_api_call_is_fast_at_a_scaled_size(tmp_path):
    # #747 test F-1: the calls the Audit log and Users pages make, through the
    # platform API and its access-controlled store, one by one and the five
    # opening calls in parallel (CI: 60k events, generous budgets).
    timings = bench.run_api(60_000, str(tmp_path), repeat=1)
    slow = {name: round(value) for name, value in timings.items() if value >= 1000}
    assert not slow, timings


@pytest.mark.skipif(not os.environ.get("NOWLERT_AUDIT_BENCH"), reason="set NOWLERT_AUDIT_BENCH=900000 to run the full benchmark")
def test_every_opening_api_call_at_full_size(tmp_path):
    events = int(os.environ["NOWLERT_AUDIT_BENCH"])
    timings = bench.run_api(events, str(tmp_path))
    print({name: round(value) for name, value in timings.items()})
    # Every opening call under a second; an all-time search a few seconds,
    # far below the 30 s busy timeout, and a write during it waits for one
    # window only.
    searches = {name: value for name, value in timings.items() if name.startswith("search")}
    opening = {name: value for name, value in timings.items() if name not in searches}
    assert max(opening.values()) < 1000, timings
    assert max(searches.values()) < 15_000, timings


@pytest.mark.parametrize(("store_class", "actor"), CASES, ids=IDS)
def test_the_newest_id_is_the_newest_visible_event(database, store_class, actor):
    # #747 review r3 L1: the summary says which event it counted last; it is
    # never an event the actor cannot see.
    store = store_class(database, clock=lambda: NOW)
    with database.transaction() as connection:
        # The newest event of all is about the owner's private destination.
        newest = connection.execute(
            "INSERT INTO audit_events(actor_user_id, action, resource_type, resource_id, outcome, details_json, created_at)"
            " VALUES (?, 'only.private', 'destination', ?, 'success', '{}', ?)", (bench.OWNER_ID, PRIVATE, NOW)).lastrowid
    with database.connect() as connection:
        rows = _visible(store, connection, actor)
    assert store.newest_visible_id(actor) == max((row["id"] for row in rows), default=0)
    if store_class is AccessControlledAuditEventStore:
        # The administrator does not see it, the user sees nothing.
        assert store.newest_visible_id(actor) != newest
