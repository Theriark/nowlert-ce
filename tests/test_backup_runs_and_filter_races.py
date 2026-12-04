"""Test Engineer's older findings on #732 (P-2, P-3).

P-3: a backup interrupted by a crash or restart left its backup_schedule_runs
row open (completed_at NULL), and every manual backup then answered "another
backup is already running", even after a restart.

P-2: GET /api/v2/filters answered 404 "destination not found" when a
destination was deleted while the list was read.
"""

from __future__ import annotations

import threading

import pytest

from storage import backup_scheduler as scheduler_module
from storage.backup_scheduler import INTERRUPTED_OUTCOME, BackupScheduler
from storage.database import Database
from storage.users import UserStore
from test_platform_api import call, login, platform_api  # noqa: F401


class Configuration:
    def __init__(self, data):
        self.data = data

    def get(self, *keys, default=None):
        value = self.data
        for key in keys:
            if not isinstance(value, dict) or key not in value:
                return default
            value = value[key]
        return value


@pytest.fixture
def scheduler(tmp_path, monkeypatch):
    monkeypatch.setattr(scheduler_module, "_ACTIVE_RUNS", set())
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database).bootstrap_admin("administrator", "correct horse battery staple")
    return BackupScheduler(database, Configuration({"platform": {"backups": {}}})), database, admin


def _leave_open_run(database, period="manual:crashed", started_at=1_800_000_000):
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO backup_schedule_runs(period_key, started_at) VALUES (?, ?)",
            (period, started_at),
        )


def _run(database, period):
    with database.connect() as connection:
        return dict(connection.execute(
            "SELECT * FROM backup_schedule_runs WHERE period_key = ?", (period,)
        ).fetchone())


def test_a_run_left_open_by_a_crash_no_longer_blocks_a_manual_backup(scheduler):
    service, database, admin = scheduler
    _leave_open_run(database)

    result = service.run_now(admin.actor)

    assert result["outcome"] == "success"
    stale = _run(database, "manual:crashed")
    assert stale["completed_at"] is not None and stale["outcome"] == INTERRUPTED_OUTCOME


def test_startup_closes_runs_left_open_by_a_crash(scheduler):
    service, database, _admin = scheduler
    _leave_open_run(database, "daily:2026-12-03")
    _leave_open_run(database, "manual:crashed")

    assert service.close_interrupted_runs() == 2

    for period in ("daily:2026-12-03", "manual:crashed"):
        run = _run(database, period)
        assert run["outcome"] == INTERRUPTED_OUTCOME and run["completed_at"] is not None
    # start() does the same before the loop runs.
    _leave_open_run(database, "manual:again")
    service.start()
    service.stop()
    assert _run(database, "manual:again")["outcome"] == INTERRUPTED_OUTCOME


def test_a_backup_that_is_really_running_still_blocks_a_second_one(scheduler, monkeypatch):
    service, database, admin = scheduler
    inside, release, results, errors = threading.Event(), threading.Event(), {}, []
    real_create = service.store.create

    def slow_create(actor, **kwargs):
        inside.set()
        release.wait(timeout=10)
        return real_create(actor, **kwargs)

    monkeypatch.setattr(service.store, "create", slow_create)

    def first():
        try:
            results["first"] = service.run_now(admin.actor)
        except Exception as error:  # surfaced below
            errors.append(error)

    thread = threading.Thread(target=first, daemon=True)
    thread.start()
    inside.wait(timeout=10)
    try:
        with pytest.raises(ValueError, match="another backup is already running"):
            BackupScheduler(database, service.configuration).run_now(admin.actor)
        # The running backup is not closed as interrupted.
        assert service.close_interrupted_runs() == 0
    finally:
        release.set()
        thread.join(timeout=20)
    assert errors == [] and results["first"]["outcome"] == "success"


def test_the_filters_list_leaves_out_a_destination_deleted_mid_read(platform_api, monkeypatch):  # noqa: F811
    headers = login(platform_api)
    route = call(platform_api, "POST", "/api/v2/routes", {
        "name": "Prometheus race", "source": "prometheus", "input_type": "http",
        "priority": "normal", "enabled": True,
    }, headers)
    assert route.status == 201, route.payload
    route_id = route.payload["route"]["id"]
    created = []
    for name in ("Kept destination", "Deleted mid-read"):
        response = call(platform_api, "POST", "/api/v2/destinations", {
            "name": name, "output_type": "webhook",
            "settings": {"message_style": "modern"},
            "secret": {"url": "https://hooks.example.test/" + name.split()[0].casefold()},
            "route_ids": [route_id],
        }, headers)
        assert response.status == 201, response.payload
        created.append(response.payload["destination"]["id"])
    kept, vanishing = created
    api = platform_api["service"].platform
    for destination_id in created:
        api.filters.set_rules(
            platform_api["admin"].actor, destination_id, "prometheus",
            {"policy": [{"action": "block", "conditions": {"severity": ["warn"]}}]},
        )
    access = api._access_store()
    real_row = access.destination_row
    deleted = []

    def vanishing_row(destination_id):
        if destination_id == vanishing and not deleted:
            # The owner deletes it while the filters list is being read.
            with api.database.transaction() as connection:
                connection.execute("DELETE FROM destination_filters WHERE destination_id = ?", (vanishing,))
                connection.execute("DELETE FROM route_destinations WHERE destination_id = ?", (vanishing,))
                connection.execute("DELETE FROM destinations WHERE id = ?", (vanishing,))
            deleted.append(vanishing)
        return real_row(destination_id)

    monkeypatch.setattr(access, "destination_row", vanishing_row)
    monkeypatch.setattr(api, "_access_store", lambda: access)

    response = call(platform_api, "GET", "/api/v2/filters", headers=headers)

    assert response.status == 200, response.payload
    listed = {item["id"] for item in response.payload["destinations"]}
    assert kept in listed and vanishing not in listed
    assert vanishing not in {item["destination_id"] for item in response.payload["filters"]}
