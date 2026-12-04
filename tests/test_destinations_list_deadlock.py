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
    assert item["webhook_transport"] == {"state": "custom", "warnings": ["hmac_secret_missing"]}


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
    held.wait(timeout=10)
    threading.Event().wait(0.2)
    assert order == [], "maintenance must wait while a secret is being read"
    release.set()
    for thread in threads:
        thread.join(timeout=10)
    assert order == ["hold released", "maintenance"]
