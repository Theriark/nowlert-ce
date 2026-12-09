"""NCE-134: time what opening the Audit log reads, on a seeded log.

    python tools/bench_audit_log.py [events]   (default 900000)

Seeds a throwaway database (never the live one) with the given number of
audit events spread over 120 days, with users and destinations (an
administrator's, a user's private ones, another user's shared ones), then
times, on the store the API uses (AccessControlledAuditEventStore), what an
administrator's Audit log runs: the first page and its count (the default
seven days and all time), the filter options, the summary, and searches.
Prints one line per query in milliseconds; "opening the page" is the page
with its count, the filter options and the summary.
"""

from __future__ import annotations

import json
import os
import random
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from storage.audit_events import AuditEventStore  # noqa: E402
from storage.database import Database  # noqa: E402
from storage.ownership import Actor  # noqa: E402

ADMIN_ID, OWNER_ID, SHARER_ID = "a" * 32, "b" * 32, "c" * 32
# Event mix: (resource type, share). Destination and destination filter
# events are the ones an administrator may not see (another user's private
# destination); everything else is visible.
RESOURCES = (
    ("destination", 20), ("destination_filter", 5), ("email_mailbox", 25), ("platform", 20),
    ("session", 15), ("user", 5), ("route", 10),
)
ACTIONS = {
    "destination": ("destination.update", "destination.create", "destination.approve_private_network"),
    "destination_filter": ("filter.destination.enable", "filter.destination.disable"),
    "email_mailbox": ("email.mailbox.sync",),
    "platform": ("health.check", "backup.run", "settings.update"),
    "session": ("session.login", "session.logout"),
    "user": ("user.update",),
    "route": ("route.create", "route.update"),
}
OUTCOMES = ("success",) * 8 + ("failed", "warning")


def seed(database: Database, events: int, *, now: int, destinations: int = 300) -> None:
    """Users, destinations (the administrator's, a user's private ones and
    another user's shared ones) and events of every kind, 1 in 10 about a
    destination that no longer exists."""

    rng = random.Random(134)
    with database.transaction() as connection:
        for user_id, name, role in ((ADMIN_ID, "bench-admin", "admin"), (OWNER_ID, "bench-owner", "user"),
                                    (SHARER_ID, "bench-sharer", "user")):
            connection.execute(
                "INSERT INTO users(id, username, username_normalized, password_hash, role, enabled, created_at, updated_at)"
                " VALUES (?, ?, ?, 'x', ?, 1, ?, ?)", (user_id, name, name, role, now, now))
        destination_ids = []
        for index in range(destinations):
            owner, shared = ((ADMIN_ID, 0), (OWNER_ID, 0), (SHARER_ID, 1))[index % 3]
            destination_id = f"{index:032x}"
            destination_ids.append(destination_id)
            connection.execute(
                "INSERT INTO destinations(id, owner_user_id, name, name_normalized, output_type, shared, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, 'webhook', ?, ?, ?)",
                (destination_id, owner, f"Lab {index}", f"lab {index}", shared, now, now))
        kinds = [kind for kind, share in RESOURCES for _ in range(share)]
        actors = [ADMIN_ID] * 40 + [OWNER_ID] * 25 + [SHARER_ID] * 15 + [None] * 20
        batch = []
        insert = ("INSERT INTO audit_events(actor_user_id, action, resource_type, resource_id, outcome,"
                  " details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        for index in range(events):
            kind = rng.choice(kinds)
            if kind in ("destination", "destination_filter"):
                resource = rng.choice(destination_ids) if rng.random() > 0.1 else f"gone-{index % 50}"
            else:
                resource = f"r{index % 5000}"
            batch.append((
                rng.choice(actors), rng.choice(ACTIONS[kind]), kind, resource, rng.choice(OUTCOMES),
                json.dumps({"name": f"Lab {index % 300}", "target": "lab.example.invalid:443", "reason": "target_changed"}),
                now - int(index * (120 * 86400) / max(events, 1)),
            ))
            if len(batch) == 20000:
                connection.executemany(insert, batch)
                batch = []
        if batch:
            connection.executemany(insert, batch)


def measure(store, admin: Actor, now: int) -> dict[str, float]:
    week = {"since": now - 7 * 86400}
    timings = {}

    def timed(name, call):
        started = time.perf_counter()
        call()
        timings[name] = (time.perf_counter() - started) * 1000

    timed("page + count (7 days)", lambda: (store.list_visible(admin, 25, 0, **week), store.count_visible(admin, **week)))
    timed("page + count (all time)", lambda: (store.list_visible(admin, 25, 0), store.count_visible(admin)))
    timed("filter options", lambda: store.filter_options(admin))
    timed("summary", lambda: store.summary_visible(admin))
    for term in ("lab.example", "Lab 12", "health"):
        timed(f"search '{term}' (7 days)", lambda: (store.list_visible(admin, 25, 0, search=term, **week), store.count_visible(admin, search=term, **week)))
        timed(f"search '{term}' (all time)", lambda: (store.list_visible(admin, 25, 0, search=term), store.count_visible(admin, search=term)))
    timed("search with labels (all time)", lambda: (
        store.list_visible(admin, 25, 0, search="Ziel", label_reason=["target_changed"], label_action=["destination.update"]),
        store.count_visible(admin, search="Ziel", label_reason=["target_changed"], label_action=["destination.update"])))
    timings["opening the page"] = timings["page + count (7 days)"] + timings["filter options"] + timings["summary"]
    return timings


def run(events: int, directory: str | None = None) -> dict[str, float]:
    from storage.destination_access import AccessControlledAuditEventStore

    now = int(time.time())
    with tempfile.TemporaryDirectory(dir=directory) as folder:
        database = Database(Path(folder) / "bench.db")
        database.migrate()
        seed(database, events, now=now)
        # The store the API uses (owner/shared destination visibility).
        store = AccessControlledAuditEventStore(database, clock=lambda: now)
        return measure(store, Actor(ADMIN_ID, "admin"), now)


API_CALLS = {
    "page (7 days)": ("page", 25, "range=7d&sort=newest"),
    "page (all time)": ("page", 25, "range=all&sort=newest"),
    "page (30 days, oldest first)": ("page", 25, "range=30d&sort=oldest"),
    "account activity (Users)": ("page", 50, "category=account"),
    "summary": ("summary", None, ""),
    "search 'lab.example' (all time)": ("page", 25, "range=all&sort=newest&search=lab.example"),
}
OPENING = ("page (7 days)", "page (all time)", "account activity (Users)", "summary", "page (30 days, oldest first)")


def run_api(events: int, directory: str | None = None, *, repeat: int = 2) -> dict[str, float]:
    """The calls the Audit log and Users pages make, through the platform API
    (the access-controlled store, the item names and the filter options),
    one by one (warm, the best of repeat runs) and the opening ones in
    parallel."""

    import threading

    if "config" not in sys.modules:
        # Outside the test suite: the same minimal stand-ins the tests use
        # (tests/conftest.py), never the deployment's config.yaml.
        import logging
        from types import ModuleType

        class _Config:
            def get(self, *_keys, default=None):
                return default

        config_module = ModuleType("config")
        config_module.config = _Config()
        logger_module = ModuleType("logger")
        logger_module.log = logging.getLogger("nowlert.bench")
        sys.modules.setdefault("config", config_module)
        sys.modules.setdefault("logger", logger_module)

    from api.service import APIService
    from dispatcher import Dispatcher

    class Configuration:
        def __init__(self, folder):
            self.data = {"api": {"enabled": True}, "platform": {"enabled": True, "state_dir": folder, "secure_cookies": False}}

        def get(self, *keys, default=None):
            value = self.data
            for key in keys:
                if not isinstance(value, dict) or key not in value:
                    return default
                value = value[key]
            return value

    now = int(time.time())
    with tempfile.TemporaryDirectory(dir=directory) as folder:
        database = Database(Path(folder) / "nowlert.db")
        database.migrate()
        seed(database, events, now=now)
        service = APIService(Dispatcher(), object(), Configuration(folder), platform_database=database)
        api = service.platform
        admin = Actor(ADMIN_ID, "admin")

        def call(name):
            kind, size, query = API_CALLS[name]
            if kind == "summary":
                response = api._audit_summary_endpoint("GET", admin)
            else:
                response = api._audit_page_endpoint("GET", admin, 1, size, query=query)
            assert response.status == 200, (name, response.status, response.payload)

        timings = {}
        for name in API_CALLS:
            best = None
            for _ in range(repeat):
                started = time.perf_counter()
                call(name)
                elapsed = (time.perf_counter() - started) * 1000
                best = elapsed if best is None else min(best, elapsed)
            timings[name] = best
        errors = []

        def worker(name):
            try:
                call(name)
            except Exception as error:  # noqa: BLE001 - reported below
                errors.append(f"{name}: {error}")

        threads = [threading.Thread(target=worker, args=(name,)) for name in OPENING]
        started = time.perf_counter()
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        timings["the five opening calls in parallel"] = (time.perf_counter() - started) * 1000
        if errors:
            raise AssertionError(errors)

        # A write while an all-time search runs: it waits for one window of
        # the search at most, not the whole search (the lock is released
        # between windows).
        searching = threading.Event()
        waits = {}

        def search():
            searching.set()
            started = time.perf_counter()
            call("search 'lab.example' (all time)")
            waits["search"] = (time.perf_counter() - started) * 1000

        def write():
            searching.wait(5)
            time.sleep(0.2)
            started = time.perf_counter()
            api.audit.write(admin, "settings.update", "settings", None, "success", {"namespace": "platform"})
            waits["write"] = (time.perf_counter() - started) * 1000

        threads = [threading.Thread(target=search), threading.Thread(target=write)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        timings["a write during an all-time search waits"] = waits["write"]
        return timings


if __name__ == "__main__":
    arguments = [item for item in sys.argv[1:] if not item.startswith("--")]
    count = int(arguments[0]) if arguments else 900_000
    started = time.perf_counter()
    results = (run_api if "--api" in sys.argv else run)(count, os.environ.get("TMPDIR"))
    print(f"{count} audit events (seed and migrate {time.perf_counter() - started:.0f} s in total)")
    for name, milliseconds in results.items():
        print(f"  {name}: {milliseconds:.0f} ms")
