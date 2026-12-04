"""Concurrent destination lists must not deadlock (Frontend HIGH, 4 Dec 2026).

A GET runs inside Database.reading(), which keeps one connection for the
request. The owner's list resolves a custom-transport webhook's credential
for its warnings; secrets.resolve used maintenance(), which waits until no
other thread holds a connection, so two concurrent lists waited for each
other forever and every later request blocked behind them.
"""

from __future__ import annotations

import threading
import time

import pytest

from storage.database import MAINTENANCE_INSIDE_READING, Database
from test_platform_api import call, login, platform_api  # noqa: F401


OWNER = ("owner-user", "owner secure password")


def _owner_custom_webhook(platform):
    """The Test Engineer's scenario: a normal user owns a custom webhook."""

    headers = login(platform, *OWNER)
    created = call(platform, "POST", "/api/v2/destinations", {
        "name": "Custom transport webhook",
        "output_type": "webhook",
        "settings": {"message_style": "modern", "method": "PUT", "timeout_seconds": 9},
        "secret": {"url": "https://hooks.example.test/nowlert"},
    }, headers)
    assert created.status == 201, created.payload
    return headers


def _run_parallel(platform, headers, paths, *, deadline_seconds=20):
    results, errors = {}, []
    start = threading.Barrier(len(paths))

    def get(index, path):
        try:
            start.wait(timeout=10)
            results[index] = (path, call(platform, "GET", path, headers=headers).status)
        except Exception as error:  # surfaced below
            errors.append(error)

    threads = [threading.Thread(target=get, args=(index, path), daemon=True) for index, path in enumerate(paths)]
    for thread in threads:
        thread.start()
    deadline = time.monotonic() + deadline_seconds
    for thread in threads:
        thread.join(timeout=max(0.0, deadline - time.monotonic()))
    hung = [paths[index] for index, thread in enumerate(threads) if thread.is_alive()]
    assert not hung, f"requests hung: {hung}"
    assert errors == []
    return [results[index] for index in range(len(paths))]


def test_the_destinations_page_requests_in_parallel_all_finish(platform_api):  # noqa: F811
    # What the Destinations page sends at once: two lists, filters, routes.
    headers = _owner_custom_webhook(platform_api)
    paths = ["/api/v2/destinations", "/api/v2/destinations", "/api/v2/filters", "/api/v2/routes"] * 2

    results = _run_parallel(platform_api, headers, paths)

    assert [status for _path, status in results] == [200] * len(paths)
    # The API still answers afterwards, sign-in included.
    assert call(platform_api, "GET", "/api/v2/destinations", headers=headers).status == 200
    login(platform_api, *OWNER)
    login(platform_api)


def test_a_custom_transport_list_still_reports_its_warning(platform_api):  # noqa: F811
    headers = login(platform_api)
    created = call(platform_api, "POST", "/api/v2/destinations", {
        "name": "Signing webhook",
        "output_type": "webhook",
        "settings": {"message_style": "modern", "sign_hmac": True},
        "secret": {"url": "https://hooks.example.test/nowlert", "hmac_secret": "throwaway-test-signing-key"},
    }, headers)
    assert created.status == 201
    destination_id = created.payload["destination"]["id"]
    # Drop the key outside the API, so the list must read the credential.
    service = platform_api["service"].platform
    admin = platform_api["admin"].actor
    target = service.destinations.for_delivery_metadata(admin, destination_id)
    service.secrets.rotate(admin, target.secret_id, '{"url": "https://hooks.example.test/nowlert"}')

    listed = call(platform_api, "GET", "/api/v2/destinations", headers=headers).payload["destinations"]
    item = next(entry for entry in listed if entry["id"] == destination_id)
    assert item["webhook_transport"] == {"state": "custom", "warnings": ["hmac_secret_missing"], "signing_key_stored": False}


def test_maintenance_never_waits_inside_a_shared_read(tmp_path):
    # Guard: inside reading(), maintenance() that would wait for another
    # thread's connection fails at once instead of deadlocking; alone (for
    # example a YAML migration on a GET) it still runs.
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    with database.reading():
        with database.maintenance():
            pass
        with database.holding():
            pass

    other_holds = threading.Event()
    release = threading.Event()

    def other_request():
        with database.reading():
            other_holds.set()
            release.wait(timeout=10)

    thread = threading.Thread(target=other_request)
    thread.start()
    other_holds.wait(timeout=10)
    try:
        with database.reading():
            with pytest.raises(RuntimeError, match=MAINTENANCE_INSIDE_READING):
                with database.maintenance():
                    pass
            # A secret read is still fine next to the other request.
            with database.holding():
                pass
    finally:
        release.set()
        thread.join(timeout=10)
    with database.maintenance():
        pass


def _wait_until(condition, timeout=10.0):
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "condition not reached"
        time.sleep(0.01)


def test_holding_waits_for_maintenance_and_maintenance_waits_for_holding(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    order = []
    held = threading.Event()
    release = threading.Event()

    def holder():
        with database.holding():
            held.set()
            release.wait(timeout=10)
            order.append("hold released")

    def maintainer():
        held.wait(timeout=10)
        with database.maintenance():
            order.append("maintenance")

    threads = [threading.Thread(target=holder), threading.Thread(target=maintainer)]
    for thread in threads:
        thread.start()
    # Deterministic: the maintainer is registered as waiting for the hold.
    _wait_until(lambda: database._maintenance_waiters == 1)
    assert order == [], "maintenance must wait while a secret is being read"
    release.set()
    for thread in threads:
        thread.join(timeout=10)
    assert order == ["hold released", "maintenance"]

    # And a hold waits while maintenance runs.
    inside, finish, events = threading.Event(), threading.Event(), []

    def maintenance_owner():
        with database.maintenance():
            inside.set()
            finish.wait(timeout=10)
            events.append("maintenance done")

    def late_reader():
        inside.wait(timeout=10)
        with database.holding():
            events.append("read")

    threads = [threading.Thread(target=maintenance_owner), threading.Thread(target=late_reader)]
    for thread in threads:
        thread.start()
    inside.wait(timeout=10)
    _wait_until(lambda: threads[1].is_alive())
    assert events == []
    finish.set()
    for thread in threads:
        thread.join(timeout=10)
    assert events == ["maintenance done", "read"]


# --- PR #732 review F1/L1: GETs that write state skip the shared read -------

STATE_WRITING_GETS = [
    "/api/v2/email-mailboxes/" + "a" * 32 + "/folders",
    "/api/v2/email-messages/" + "b" * 32 + "/preview",
    "/api/v2/configuration/inventory",
    "/api/v2/health-checks",
]


def test_only_read_only_gets_share_the_read_connection(platform_api):  # noqa: F811
    api = platform_api["service"].platform
    for path in STATE_WRITING_GETS:
        assert api._shares_read_connection("GET", path) is False, path
        assert api._shares_read_connection("GET", path + "?x=1") is False, path
    for path in ("/api/v2/destinations", "/api/v2/filters", "/api/v2/routes", "/api/v2/email-mailboxes"):
        assert api._shares_read_connection("GET", path) is True, path
    assert api._shares_read_connection("POST", "/api/v2/destinations") is False


@pytest.mark.parametrize("path, handler", [
    (STATE_WRITING_GETS[0], "_email_mailbox_resource"),
    (STATE_WRITING_GETS[1], "_email_message_action"),
    (STATE_WRITING_GETS[2], "_configuration_inventory"),
    (STATE_WRITING_GETS[3], "_health_endpoint"),
])
def test_a_state_writing_get_stores_its_rotation_next_to_a_shared_read(platform_api, monkeypatch, path, handler):  # noqa: F811
    # The real rotation (secrets.rotate, maintenance) runs on the GET while
    # another request holds its shared read connection: 200, and the new
    # value (for example a rotated OAuth refresh token) is stored.
    from api.response import APIResponse

    headers = login(platform_api)
    api = platform_api["service"].platform
    admin = platform_api["admin"].actor
    secret = api.secrets.create(admin, platform_api["admin"].id, "token-under-test", "oauth", "old-token")

    def rotating_handler(*_args, **_kwargs):
        api.secrets.rotate(admin, secret.id, "rotated-token")
        return APIResponse(200, {"ok": True})

    monkeypatch.setattr(api, handler, rotating_handler)
    other_holds, release = threading.Event(), threading.Event()

    def other_request():
        with api.database.reading():
            other_holds.set()
            release.wait(timeout=20)

    holder = threading.Thread(target=other_request, daemon=True)
    holder.start()
    other_holds.wait(timeout=10)
    response = {}

    def get():
        response["value"] = call(platform_api, "GET", path, headers=headers)

    getter = threading.Thread(target=get, daemon=True)
    getter.start()
    # The rotation waits for the other request's connection, as maintenance
    # does outside a shared read; it neither fails nor deadlocks.
    _wait_until(lambda: api.database._maintenance_waiters == 1)
    release.set()
    getter.join(timeout=20)
    holder.join(timeout=20)
    assert not getter.is_alive()
    assert response["value"].status == 200, response["value"].payload
    assert api.secrets.resolve(admin, secret.id) == b"rotated-token"


def test_a_destination_deleted_while_the_list_is_read_is_left_out(platform_api, monkeypatch):  # noqa: F811
    # Test Engineer (#732, older): a delete during GET /destinations answered
    # 404 "destination not found" for the whole list once.
    headers = _owner_custom_webhook(platform_api)
    second = call(platform_api, "POST", "/api/v2/destinations", {
        "name": "Deleted mid-read",
        "output_type": "webhook",
        "settings": {"message_style": "modern"},
        "secret": {"url": "https://hooks.example.test/other"},
    }, headers).payload["destination"]["id"]
    api = platform_api["service"].platform
    access = api._access_store()
    real_row = access.destination_row
    deleted = []

    def vanishing_row(destination_id):
        if destination_id == second and not deleted:
            # The owner deletes it while the list is being read.
            with api.database.transaction() as connection:
                connection.execute("DELETE FROM route_destinations WHERE destination_id = ?", (second,))
                connection.execute("DELETE FROM destinations WHERE id = ?", (second,))
            deleted.append(second)
        return real_row(destination_id)

    monkeypatch.setattr(access, "destination_row", vanishing_row)
    monkeypatch.setattr(api, "_access_store", lambda: access)

    response = call(platform_api, "GET", "/api/v2/destinations", headers=headers)

    assert response.status == 200
    names = [item["name"] for item in response.payload["destinations"]]
    assert "Custom transport webhook" in names and "Deleted mid-read" not in names


def test_a_row_that_still_exists_is_not_silently_dropped(platform_api, monkeypatch):  # noqa: F811
    # Code Reviewer note: a KeyError for a row that still exists is a real
    # error, not a race, so it is not hidden.
    headers = _owner_custom_webhook(platform_api)
    api = platform_api["service"].platform
    access = api._access_store()

    def broken_row(destination_id):
        raise KeyError("unexpected")

    monkeypatch.setattr(access, "destination_row", broken_row)
    monkeypatch.setattr(api, "_access_store", lambda: access)

    response = call(platform_api, "GET", "/api/v2/destinations", headers=headers)
    assert response.status == 404


# --- PR #732 re-review F2: the sync lock and the database gate ---------------

from storage.configuration_sync import _SYNC_LOCK  # noqa: E402
from test_unified_configuration import migrated  # noqa: E402,F401


def test_a_read_request_never_waits_for_the_sync_lock(migrated):  # noqa: F811
    # A holds the sync lock and then needs a connection; C waits in
    # maintenance() for B's read connection; B (inside reading()) calls
    # preferences(), which synchronizes. B must not wait for A's lock.
    service, database = migrated["service"], migrated["database"]
    assert service.synchronize(force=True).ready
    results, errors = {}, []
    lock_held, release_lock, b_reading, b_go = (threading.Event() for _ in range(4))

    def guarded(name, function):
        def run():
            try:
                function()
            except Exception as error:  # surfaced below
                errors.append((name, error))
        return threading.Thread(target=run, daemon=True)

    def holder_a():
        with _SYNC_LOCK:
            lock_held.set()
            release_lock.wait(timeout=10)
            with database.connect() as connection:
                connection.execute("SELECT 1")
        results["A"] = True

    def reader_b():
        with database.reading():
            b_reading.set()
            b_go.wait(timeout=10)
            results["B"] = service.preferences()

    def maintenance_c():
        with database.maintenance():
            results["C"] = True

    a, b, c = guarded("A", holder_a), guarded("B", reader_b), guarded("C", maintenance_c)
    a.start()
    lock_held.wait(timeout=10)
    b.start()
    b_reading.wait(timeout=10)
    c.start()
    _wait_until(lambda: database._maintenance_waiters == 1)
    release_lock.set()
    b_go.set()
    deadline = time.monotonic() + 20
    for thread in (a, b, c):
        thread.join(timeout=max(0.0, deadline - time.monotonic()))
    hung = [name for name, thread in zip("ABC", (a, b, c)) if thread.is_alive()]
    assert not hung, f"threads hung: {hung}"
    assert errors == []
    assert set(results) == {"A", "B", "C"} and isinstance(results["B"], dict)


def test_the_settings_reads_that_synchronize_skip_the_shared_read(platform_api):  # noqa: F811
    api = platform_api["service"].platform
    for path in (
        "/api/v2/preferences", "/api/v2/integration-settings", "/api/v2/backup-settings",
        "/api/v2/metrics/1h", "/api/v2/metrics/1d",
    ):
        assert api._shares_read_connection("GET", path) is False, path
