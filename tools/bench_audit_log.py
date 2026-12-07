"""NCE-134: time what opening the Audit log reads, on a seeded log.

    python tools/bench_audit_log.py [events]   (default 900000)

Seeds a throwaway database (never the live one) with the given number of
audit events spread over 120 days, as an administrator and a regular user,
then times the queries the Audit log page and its seven-day summary run:
the first page and its count (all time and the default seven days), the
filter options and the summary. Prints one line per query in milliseconds.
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

ACTIONS = (
    "destination.update", "email.mailbox.sync", "health.check", "session.login", "route.create",
    "backup.run", "destination.approve_private_network", "user.update", "settings.update", "token.create",
)
OUTCOMES = ("success",) * 8 + ("failed", "warning")


def seed(database: Database, events: int, *, now: int, user_id: str) -> None:
    rng = random.Random(134)
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO users(id, username, username_normalized, password_hash, role, enabled, created_at, updated_at)"
            " VALUES (?, 'bench-user', 'bench-user', 'x', 'user', 1, ?, ?)",
            (user_id, now, now),
        )
        batch = []
        for index in range(events):
            batch.append((
                user_id if index % 50 == 0 else None,
                rng.choice(ACTIONS), "destination", f"r{index % 5000}", rng.choice(OUTCOMES),
                json.dumps({"name": f"Lab {index % 300}", "target": "lab.example.invalid:443"}),
                now - int(index * (120 * 86400) / max(events, 1)),
            ))
            if len(batch) == 20000:
                connection.executemany(
                    "INSERT INTO audit_events(actor_user_id, action, resource_type, resource_id, outcome,"
                    " details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", batch)
                batch = []
        if batch:
            connection.executemany(
                "INSERT INTO audit_events(actor_user_id, action, resource_type, resource_id, outcome,"
                " details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", batch)


def measure(store: AuditEventStore, admin: Actor, user: Actor, now: int) -> dict[str, float]:
    week = {"since": now - 7 * 86400}
    timings = {}

    def timed(name, call):
        started = time.perf_counter()
        call()
        timings[name] = (time.perf_counter() - started) * 1000

    for name, actor in (("admin", admin), ("user", user)):
        timed(f"{name} page (7 days)", lambda: (store.list_visible(actor, 25, 0, **week), store.count_visible(actor, **week)))
        timed(f"{name} page (all time)", lambda: (store.list_visible(actor, 25, 0), store.count_visible(actor)))
        timed(f"{name} filter options", lambda: store.filter_options(actor))
        timed(f"{name} summary", lambda: store.summary_visible(actor))
    return timings


def run(events: int, directory: str | None = None) -> dict[str, float]:
    now = int(time.time())
    with tempfile.TemporaryDirectory(dir=directory) as folder:
        database = Database(Path(folder) / "bench.db")
        database.migrate()
        user_id = "b" * 32
        seed(database, events, now=now, user_id=user_id)
        store = AuditEventStore(database, clock=lambda: now)
        return measure(store, Actor("a" * 32, "admin"), Actor(user_id, "user"), now)


if __name__ == "__main__":
    count = int(sys.argv[1]) if len(sys.argv) > 1 else 900_000
    started = time.perf_counter()
    results = run(count, os.environ.get("TMPDIR"))
    print(f"{count} audit events (seed and migrate {time.perf_counter() - started:.0f} s in total)")
    for name, milliseconds in results.items():
        print(f"  {name}: {milliseconds:.0f} ms")
    print(f"  opening the page (admin, 7 days: page + options + summary): "
          f"{results['admin page (7 days)'] + results['admin filter options'] + results['admin summary']:.0f} ms")
