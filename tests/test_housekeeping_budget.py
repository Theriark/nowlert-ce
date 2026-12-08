"""Operator decision on #747 H-2: a housekeeping run deletes for a bounded
time; what is left goes on in the next runs, and Settings says how many old
records are still being removed."""

from __future__ import annotations

from datetime import datetime, timezone

from api.security import hash_password
from storage import housekeeping as housekeeping_module
from storage.audit_events import AuditEventStore
from storage.database import Database
from storage.housekeeping import PARTIAL_OUTCOME, HousekeepingService
from storage.housekeeping_scheduler import HousekeepingScheduler
from storage.users import UserStore


PASSWORD = "correct horse battery staple"
# 2033-05-18 03:33 UTC: after the 00:00 run time.
NOW = 2_000_000_000


def fast_hash(password: str) -> str:
    return hash_password(password, iterations=1_000)


class _Configuration:
    def reload(self):
        return None


def _state(tmp_path, monkeypatch, *, old=60, recent=10):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    admin = UserStore(database, password_hasher=fast_hash).bootstrap_admin("administrator", PASSWORD)
    HousekeepingService(database, clock=lambda: NOW).update_settings(
        admin.actor,
        {
            "enabled": True,
            "time": "00:00",
            "delivery_history_days": 90,
            "audit_history_days": 90,
            "backup_run_history_days": 180,
        },
    )
    with database.transaction() as connection:
        connection.executemany(
            "INSERT INTO audit_events(action, resource_type, outcome, details_json, created_at)"
            " VALUES ('settings.update', 'settings', 'success', '{}', ?)",
            [(NOW - 200 * 86400,)] * old + [(NOW - 86400,)] * recent,
        )
    for name in ("STEP_FIRST_ROWIDS", "STEP_MIN_ROWIDS", "STEP_MAX_ROWIDS"):
        monkeypatch.setattr(housekeeping_module, name, 10)
    return database, admin


def _service(database):
    # Its audit events carry this test's time, not "old" ones.
    return HousekeepingService(database, audit=AuditEventStore(database, clock=lambda: NOW), clock=lambda: NOW)


def _paced(service, step_seconds):
    """No real pauses; every step takes step_seconds by the service's clock."""

    ticks = {"now": 0.0}

    def monotonic():
        ticks["now"] += step_seconds / 2
        return ticks["now"]

    service.monotonic = monotonic
    service.sleep = lambda seconds: None
    return service


def _old_audit(database):
    with database.connect() as connection:
        return connection.execute(
            "SELECT COUNT(*) FROM audit_events WHERE created_at < ?", (NOW - 90 * 86400,)
        ).fetchone()[0]


def test_a_run_stops_at_its_budget_and_the_next_runs_finish(tmp_path, monkeypatch):
    database, admin = _state(tmp_path, monkeypatch)
    monkeypatch.setattr(housekeeping_module, "RUN_BUDGET_SECONDS", 2.0)
    # A step takes 1 s of deleting: two steps (20 rowids) per run.
    service = _paced(_service(database), 1.0)

    first = service.run(admin.actor)

    assert first["outcome"] == PARTIAL_OUTCOME
    left = _old_audit(database)
    assert 0 < left < 60
    status = service.status()["cleanup"]
    assert status == {"rows_left": left, "in_progress": True}
    assert service.last_outcome() == PARTIAL_OUTCOME

    outcomes = []
    for _run in range(10):
        outcomes.append(service.run(admin.actor)["outcome"])
        if outcomes[-1] == "success":
            break
    assert outcomes[-1] == "success" and set(outcomes[:-1]) <= {PARTIAL_OUTCOME}
    assert _old_audit(database) == 0
    assert service.status()["cleanup"] == {"rows_left": 0, "in_progress": False}
    with database.connect() as connection:
        # The recent events stay.
        assert connection.execute("SELECT COUNT(*) FROM audit_events WHERE created_at >= ?",
                                  (NOW - 90 * 86400,)).fetchone()[0] >= 10


def test_pauses_do_not_count_against_the_budget(tmp_path, monkeypatch):
    database, admin = _state(tmp_path, monkeypatch, old=30)
    monkeypatch.setattr(housekeeping_module, "RUN_BUDGET_SECONDS", 3.0)
    service = _paced(_service(database), 0.5)
    pauses = []
    service.sleep = pauses.append

    result = service.run(admin.actor)

    # The steps of 0.5 s (45 or so rowids, 10 per step) fit in the 3 s
    # budget although the pauses (1.5 s each) add up to more.
    assert result["outcome"] == "success" and result["audit_deleted"] >= 30
    assert _old_audit(database) == 0
    assert sum(pauses) > 3.0


def test_the_scheduler_continues_a_partial_run_once_per_slot(tmp_path, monkeypatch):
    database, admin = _state(tmp_path, monkeypatch)
    monkeypatch.setattr(housekeeping_module, "RUN_BUDGET_SECONDS", 2.0)
    scheduler = HousekeepingScheduler(database, _Configuration(), clock=lambda: NOW)
    scheduler.service = _paced(_service(database), 1.0)

    first = scheduler.run_due(now=NOW)
    assert first["period"] == f"daily:{datetime.fromtimestamp(NOW, timezone.utc):%Y-%m-%d}"
    assert first["outcome"] == PARTIAL_OUTCOME

    # The same 15-minute slot: one continuation, then nothing.
    second = scheduler.run_due(now=NOW + 60)
    assert second is not None and second["period"].startswith("continue:")
    if second["outcome"] == PARTIAL_OUTCOME:
        assert scheduler.run_due(now=NOW + 120) is None

    # Later slots go on until nothing is left; then only the daily run.
    moment = NOW
    for _slot in range(20):
        if scheduler.service.last_outcome() == "success":
            break
        moment += 15 * 60
        scheduler.run_due(now=moment)
    assert scheduler.service.last_outcome() == "success"
    assert _old_audit(database) == 0
    assert scheduler.run_due(now=moment + 15 * 60) is None


def test_no_continuation_after_a_complete_run(tmp_path, monkeypatch):
    database, _admin = _state(tmp_path, monkeypatch, old=5)
    scheduler = HousekeepingScheduler(database, _Configuration(), clock=lambda: NOW)
    scheduler.service = _paced(_service(database), 0.01)

    assert scheduler.run_due(now=NOW)["outcome"] == "success"
    assert scheduler.run_due(now=NOW + 15 * 60) is None
