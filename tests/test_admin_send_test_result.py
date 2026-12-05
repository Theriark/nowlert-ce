"""Send test results are stored for every caller allowed to run the test.

Test Engineer L-1 (3 Dec 2026): an administrator's Send test on another
account's destination was shown once but never stored (record_test_result
required edit rights and the PermissionError was swallowed), so the card
kept showing an older "last test passed".
"""

from __future__ import annotations

import json

import pytest

from api.private_destination_actions import PlatformAPI
from dispatcher import Dispatcher
from outputs.platform import OutputPreview, PlatformOutputAdapter, PlatformOutputRegistry
from storage.database import Database
from storage.delivery import DeliveryResult
from storage.users import UserStore


class Configuration:
    def __init__(self, state_dir):
        self.data = {"api": {"enabled": True}, "platform": {"enabled": True, "state_dir": str(state_dir)}}

    def get(self, *keys, default=None):
        value = self.data
        for key in keys:
            if not isinstance(value, dict) or key not in value:
                return default
            value = value[key]
        return value


class ScriptedAdapter(PlatformOutputAdapter):
    output_type = "webhook"

    def __init__(self):
        self.results = []

    def preview(self, destination, notification):
        return OutputPreview("webhook", "application/json", {"title": notification.title}, {})

    def deliver(self, destination, secret_value, notification):
        return self.results.pop(0)


def _event():
    return {
        "schema": "nowlert.event.v1", "source": "nowlert", "title": "Send test",
        "message": "Destination test.", "severity": "information", "status": "active",
    }


@pytest.fixture
def platform(tmp_path):
    database = Database(tmp_path / "state" / "nowlert.db")
    database.migrate()
    users = UserStore(database)
    admin = users.bootstrap_admin("administrator", "correct horse battery staple")
    owner = users.create("destination-owner", "destination owner secure password")
    another = users.create("another-user", "another user secure password")
    adapter = ScriptedAdapter()
    api = PlatformAPI(
        database, Dispatcher(), Configuration(tmp_path / "state"),
        registry=PlatformOutputRegistry([adapter]),
    )
    return {"api": api, "database": database, "admin": admin, "owner": owner, "another": another, "adapter": adapter}


def _destination(platform, *, shared):
    owner = platform["owner"]
    return platform["api"].destinations.create(
        owner.actor, owner.id, f"Owner webhook {'shared' if shared else 'private'}",
        "webhook", settings={"message_style": "modern"}, shared=shared,
    )


def _last_test(platform, destination_id):
    with platform["database"].connect() as connection:
        row = connection.execute(
            "SELECT last_test_at, last_test_outcome, last_test_response_status, last_test_error_code, "
            "settings_json, name, enabled FROM destinations WHERE id = ?",
            (destination_id,),
        ).fetchone()
    return dict(row)


def _test(platform, actor, destination_id):
    return platform["api"]._destination_resource("POST", {"event": _event()}, actor, destination_id, "test")


def _audit_details(platform, destination_id):
    with platform["database"].connect() as connection:
        rows = connection.execute(
            "SELECT details_json FROM audit_events WHERE action = 'destination.test' AND resource_id = ? ORDER BY id",
            (destination_id,),
        ).fetchall()
    return [json.loads(row["details_json"]) for row in rows]


@pytest.mark.parametrize("shared", [False, True])
def test_admin_send_test_on_another_accounts_destination_is_stored(platform, shared):
    destination = _destination(platform, shared=shared)
    platform["adapter"].results = [
        DeliveryResult(True, response_status=204),
        DeliveryResult(False, response_status=404, error_code="upstream_rejected", safe_error="destination returned HTTP 404"),
    ]
    admin = platform["admin"].actor

    passed = _test(platform, admin, destination.id)
    after_pass = _last_test(platform, destination.id)
    failed = _test(platform, admin, destination.id)
    after_fail = _last_test(platform, destination.id)

    assert passed.status == 200 and failed.status == 200
    assert after_pass["last_test_outcome"] == "success"
    assert after_fail["last_test_outcome"] == "failed"
    assert after_fail["last_test_response_status"] == 404
    assert after_fail["last_test_error_code"] == "upstream_rejected"
    assert after_fail["last_test_at"] is not None
    # Recording the result changes nothing else on the destination.
    for key in ("settings_json", "name", "enabled"):
        assert after_fail[key] == after_pass[key]
    assert [details["result_recorded"] for details in _audit_details(platform, destination.id)] == [True, True]


def test_admin_still_cannot_edit_another_accounts_destination(platform):
    # Storing a test result grants no edit rights on the destination.
    destination = _destination(platform, shared=False)
    admin = platform["admin"].actor
    with pytest.raises(PermissionError):
        platform["api"].destinations.set_enabled(admin, destination.id, False)
    with pytest.raises(PermissionError):
        platform["api"].destinations.update(admin, destination.id, name="Renamed by admin")


def test_a_user_cannot_test_or_record_on_someone_elses_destination(platform):
    destination = _destination(platform, shared=True)
    another = platform["another"].actor

    with pytest.raises(PermissionError):
        _test(platform, another, destination.id)
    with pytest.raises(PermissionError):
        platform["api"].destinations.record_test_result(
            another, destination.id, DeliveryResult(False, error_code="upstream_rejected"),
        )
    assert _last_test(platform, destination.id)["last_test_at"] is None


def test_owner_send_test_is_stored_as_before(platform):
    destination = _destination(platform, shared=False)
    platform["adapter"].results = [DeliveryResult(False, response_status=500, error_code="upstream_unavailable")]

    response = _test(platform, platform["owner"].actor, destination.id)

    assert response.status == 200
    stored = _last_test(platform, destination.id)
    assert stored["last_test_outcome"] == "failed"
    assert stored["last_test_response_status"] == 500


def test_a_result_that_cannot_be_stored_is_logged_and_audited(platform, monkeypatch, caplog):
    destination = _destination(platform, shared=False)
    platform["adapter"].results = [DeliveryResult(True, response_status=204)]

    def refuse(*_args, **_kwargs):
        raise PermissionError("not allowed")

    monkeypatch.setattr(platform["api"].outputs.destinations, "record_test_result", refuse)

    import logging

    with caplog.at_level(logging.WARNING):
        _test(platform, platform["owner"].actor, destination.id)

    assert any("was not stored" in record.getMessage() for record in caplog.records)
    assert _audit_details(platform, destination.id)[-1]["result_recorded"] is False


# PR #725 L-1b: the administrator's list shows the stored result on another
# account's private destination (metadata only, no address or settings).

def _private_resources(platform, actor):
    response = platform["api"]._destinations_endpoint("GET", None, actor)
    assert response.status == 200
    return {item["id"]: item for item in response.payload.get("private_resources", [])}


def test_admin_list_shows_the_stored_result_on_a_private_destination(platform):
    owner = platform["owner"]
    destination = platform["api"].destinations.create(
        owner.actor, owner.id, "Owner private webhook", "webhook",
        settings={"message_style": "modern", "method": "POST", "headers": {"X-Tenant": "tenant-value"}},
        shared=False,
    )
    platform["adapter"].results = [
        DeliveryResult(False, response_status=404, error_code="upstream_rejected", safe_error="destination returned HTTP 404"),
    ]
    admin = platform["admin"].actor

    _test(platform, admin, destination.id)
    item = _private_resources(platform, admin)[destination.id]

    assert item["metadata_only"] is True
    assert item["last_test_outcome"] == "failed"
    assert item["last_test_response_status"] == 404
    assert item["last_test_error_code"] == "upstream_rejected"
    assert item["last_test_safe_error"] == "destination returned HTTP 404"
    assert isinstance(item["last_test_at"], int) and item["last_test_at"] > 0
    assert set(item) == {
        "id", "owner_user_id", "owner_username", "name", "output_type", "enabled",
        "shared", "metadata_only", "last_test_at", "last_test_outcome",
        "last_test_response_status", "last_test_error_code", "last_test_safe_error",
        "webhook_transport_state",
        # Booleans for the administrator's Approve button, never the target.
        "allow_private_network", "private_network_target",
    }
    # Stored with a custom header and never reviewed by its owner.
    assert item["webhook_transport_state"] == "pending_review"
    encoded = json.dumps(item)
    for leaked in ("settings", "secret", "http", "tenant-value", "X-Tenant", "example"):
        assert leaked not in encoded.replace("destination returned HTTP 404", "")


def test_untested_private_destination_has_empty_last_test_fields(platform):
    destination = _destination(platform, shared=False)
    item = _private_resources(platform, platform["admin"].actor)[destination.id]
    assert item["last_test_at"] is None and item["last_test_outcome"] is None


def test_an_address_like_safe_error_is_not_shown_in_metadata(platform):
    destination = _destination(platform, shared=False)
    with platform["database"].transaction() as connection:
        connection.execute(
            "UPDATE destinations SET last_test_at = 1, last_test_outcome = 'failed', "
            "last_test_safe_error = 'failed for https://internal.example/hook' WHERE id = ?",
            (destination.id,),
        )
    item = _private_resources(platform, platform["admin"].actor)[destination.id]
    assert item["last_test_outcome"] == "failed"
    assert item["last_test_safe_error"] is None


def test_a_non_admin_gets_nothing_of_others_private_destinations(platform):
    destination = _destination(platform, shared=False)
    platform["adapter"].results = [DeliveryResult(True, response_status=204)]
    _test(platform, platform["admin"].actor, destination.id)

    response = platform["api"]._destinations_endpoint("GET", None, platform["another"].actor)

    assert response.status == 200
    assert response.payload.get("private_resources") == []
    assert destination.id not in json.dumps(response.payload)
