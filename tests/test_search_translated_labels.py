"""SRCH-I18N-1: search in Delivery history and the Audit log also matches the
labels the user sees in their language. The WebUI sends the stored values
whose translated label contains the search (label_* parameters); the server
ORs them with the raw search, so the match covers every page, keeps the
user's visibility, and never reaches a private-network target (#739)."""

from __future__ import annotations

import json
from urllib.parse import urlencode

import pytest

from models import Notification
from storage.delivery import DeliveryHistoryStore, DeliveryResult
from test_platform_api import call, create_destination, create_route, login, platform_api  # noqa: F401
from test_private_network_approval import _approve, _owner, _owner_destination, _settings

PN_ACTIONS = ("destination.approve_private_network", "destination.withdraw_private_network")


def _seed(platform, headers, failed=30, delivered=5):
    destination = create_destination(platform, headers)
    route = create_route(platform, headers, destination["id"])
    route = platform["service"].platform.routes.get(platform["admin"].actor, route["id"])
    store = DeliveryHistoryStore(platform["database"], batch_wait_seconds=0)
    for index in range(failed):
        store.record(platform["admin"].id, f"failed-{index}", route,
                     Notification(source="home_assistant", title=f"Disk {index}", status="warn"),
                     1, "failed", DeliveryResult(False, error_code="http_error", safe_error="destination returned HTTP 500"))
    for index in range(delivered):
        store.record(platform["admin"].id, f"delivered-{index}", route,
                     Notification(source="home_assistant", title=f"Backup {index}", status="ok"),
                     1, "delivered", DeliveryResult(True))
    return route


def _deliveries(platform, headers, **query):
    response = call(platform, "GET", "/api/v2/deliveries/page/1/size/25?" + urlencode(query, doseq=True), headers=headers)
    assert response.status == 200, response.payload
    return response.payload


def test_a_translated_outcome_finds_every_page_of_matching_deliveries(platform_api):  # noqa: F811
    headers = login(platform_api)
    _seed(platform_api, headers)

    # de: the WebUI finds "failed" by its label "Fehlgeschlagen".
    payload = _deliveries(platform_api, headers, search="Fehlgeschlagen", label_outcome=["failed"])

    assert payload["pagination"]["total"] == 30
    assert payload["pagination"]["total_pages"] == 2
    assert {item["outcome"] for item in payload["deliveries"]} == {"failed"}
    second = call(platform_api, "GET", "/api/v2/deliveries/page/2/size/25?" + urlencode(
        {"search": "Fehlgeschlagen", "label_outcome": "failed"}), headers=headers)
    assert len(second.payload["deliveries"]) == 5
    # Raw values still match without any label.
    assert _deliveries(platform_api, headers, search="failed")["pagination"]["total"] == 30
    assert _deliveries(platform_api, headers, search="Backup")["pagination"]["total"] == 5
    # A word that is no stored value and no label finds nothing.
    assert _deliveries(platform_api, headers, search="Fehlgeschlagen")["pagination"]["total"] == 0


def test_delivery_labels_cover_severity_status_source_and_destination_type(platform_api):  # noqa: F811
    headers = login(platform_api)
    _seed(platform_api, headers)

    options = _deliveries(platform_api, headers)["filter_options"]
    assert "warn" in options["severity_values"]
    assert "warn" in options["statuses"]

    assert _deliveries(platform_api, headers, search="Warnung", label_severity="warn")["pagination"]["total"] == 30
    assert _deliveries(platform_api, headers, search="Warnung", label_status="WARN")["pagination"]["total"] == 30
    assert _deliveries(platform_api, headers, search="Heimassistent", label_source="home_assistant")["pagination"]["total"] == 35
    # The destination type the details show ("Generic webhook").
    assert _deliveries(platform_api, headers, search="Generischer", label_output_type="webhook")["pagination"]["total"] == 35
    assert _deliveries(platform_api, headers, search="Generischer", label_output_type="discord")["pagination"]["total"] == 0
    # Labels only widen a search: without one they change nothing.
    assert _deliveries(platform_api, headers, label_outcome="delivered")["pagination"]["total"] == 35


def test_a_translated_error_message_finds_its_deliveries(platform_api):  # noqa: F811
    # Test Engineer L-1 on #740: the error a row shows is the stored English
    # message translated ("Das Ziel hat HTTP 500 zurückgegeben"); the WebUI
    # sends its template, or the message when the search spans its value.
    headers = login(platform_api)
    route = _seed(platform_api, headers)
    store = DeliveryHistoryStore(platform_api["database"], batch_wait_seconds=0)
    store.record(platform_api["admin"].id, "unreachable", route,
                 Notification(source="home_assistant", title="Unreachable", status="warn"),
                 1, "retry_scheduled", DeliveryResult(False, retryable=True, error_code="transport_error"))

    options = _deliveries(platform_api, headers)["filter_options"]
    assert options["error_texts"] == ["destination returned HTTP 500"]

    # de: a word of the translation finds nothing raw, and every page with it.
    assert _deliveries(platform_api, headers, search="zurückgegeben")["pagination"]["total"] == 0
    payload = _deliveries(platform_api, headers, search="zurückgegeben", label_error_template="destination returned HTTP {0}")
    assert payload["pagination"]["total"] == 30
    assert {item["safe_error"] for item in payload["deliveries"]} == {"destination returned HTTP 500"}
    # en: the stored English text matches raw, as before.
    assert _deliveries(platform_api, headers, search="returned HTTP 500")["pagination"]["total"] == 30
    # The message of an error code ("Das Ziel konnte nicht erreicht werden.").
    payload = _deliveries(platform_api, headers, search="erreicht", label_error_code="transport_error")
    assert [item["delivery_id"] for item in payload["deliveries"]] == ["unreachable"]
    # A whole stored message of up to 500 characters is accepted.
    long = _deliveries(platform_api, headers, search="x", label_error="x" * 500)
    assert long["pagination"]["total"] == 0


def _record_errors(platform, route, messages):
    store = DeliveryHistoryStore(platform["database"], batch_wait_seconds=0)
    for index, message in enumerate(messages):
        store.record(platform["admin"].id, f"error-{index}", route,
                     Notification(source="home_assistant", title=f"Error {index}", status="warn"),
                     1, "failed", DeliveryResult(False, error_code="http_error", safe_error=message))


def test_a_template_finds_every_stored_message_made_from_it(platform_api):  # noqa: F811
    # #740 Test Engineer L-2: with more distinct messages than the WebUI can
    # send, a translated search missed rows (116 of 140). The WebUI sends the
    # catalogue template instead; any value matches its placeholder.
    headers = login(platform_api)
    route = _seed(platform_api, headers, failed=0, delivered=0)
    messages = [f"destination returned HTTP {400 + index % 24}" for index in range(140)]
    _record_errors(platform_api, route, [
        *messages, "destination returned HTTP 503 (Slack: invalid_auth)", "destination timed out",
    ])
    assert len(set(messages)) == 24

    # de "zurückgegeben" -> "destination returned HTTP {0}": every page.
    payload = _deliveries(platform_api, headers, search="zurückgegeben", label_error_template="destination returned HTTP {0}")
    assert payload["pagination"]["total"] == 141
    assert payload["pagination"]["total_pages"] == 6
    # en: the stored text matches raw, the same rows.
    assert _deliveries(platform_api, headers, search="returned HTTP")["pagination"]["total"] == 141
    # A search that spans a value ("HTTP 500 zurückgegeben") sends the message.
    assert _deliveries(platform_api, headers, search="HTTP 401 zurückgegeben", label_error="destination returned HTTP 401")["pagination"]["total"] == 6


def test_an_old_template_outside_the_newest_error_texts_is_still_found(platform_api, monkeypatch):  # noqa: F811
    # Delivery after #740 r2: the WebUI sends every catalogue template whose
    # translation matches, not only those in error_texts, so a message older
    # than the newest listed ones is still found.
    headers = login(platform_api)
    route = _seed(platform_api, headers, failed=0, delivered=0)
    _record_errors(platform_api, route, ["destination returned HTTP 418", *[f"destination timed out after {index} s" for index in range(3)]])
    with platform_api["database"].transaction() as connection:
        connection.execute("UPDATE delivery_attempts SET created_at = 1 WHERE delivery_id = 'error-0'")
    monkeypatch.setattr(DeliveryHistoryStore, "ERROR_TEXT_OPTIONS", 3)

    options = _deliveries(platform_api, headers)["filter_options"]
    assert "destination returned HTTP 418" not in options["error_texts"]
    found = _deliveries(platform_api, headers, search="zurückgegeben", label_error_template="destination returned HTTP {0}")
    assert [item["delivery_id"] for item in found["deliveries"]] == ["error-0"]


def test_a_template_matches_its_own_words_literally(platform_api):  # noqa: F811
    # % and _ in a template are text, not LIKE wildcards; only {n} is.
    headers = login(platform_api)
    route = _seed(platform_api, headers, failed=0, delivered=0)
    _record_errors(platform_api, route, ["rate 100% used by sync", "rate 100x used by sync", "slot_a full", "slotXa full"])

    found = _deliveries(platform_api, headers, search="voll", label_error_template=["rate 100% used by {0}", "slot_a {0}"])

    assert sorted(item["safe_error"] for item in found["deliveries"]) == ["rate 100% used by sync", "slot_a full"]


def test_error_texts_list_the_most_recent_messages_first(platform_api, monkeypatch):  # noqa: F811
    # #740 review r2 note 2: the cap keeps the newest messages, not the
    # alphabetically first.
    headers = login(platform_api)
    route = _seed(platform_api, headers, failed=0, delivered=0)
    _record_errors(platform_api, route, ["a oldest", "z newest", "m middle"])
    with platform_api["database"].transaction() as connection:
        for index, created in ((0, 100), (1, 300), (2, 200)):
            connection.execute("UPDATE delivery_attempts SET created_at = ? WHERE delivery_id = ?", (created, f"error-{index}"))
    monkeypatch.setattr(DeliveryHistoryStore, "ERROR_TEXT_OPTIONS", 2)

    assert _deliveries(platform_api, headers)["filter_options"]["error_texts"] == ["z newest", "m middle"]


def test_error_texts_never_show_another_users_private_destination(platform_api):  # noqa: F811
    # #740 review r2 note 1: like the attempts, their messages follow the
    # destination's visibility.
    headers = login(platform_api)
    route = _seed(platform_api, headers, failed=0, delivered=0)
    _record_errors(platform_api, route, ["destination returned HTTP 500"])
    other = login(platform_api, "owner-user", "owner secure password")

    assert _deliveries(platform_api, other)["filter_options"]["error_texts"] == []
    assert _deliveries(platform_api, other, search="zurückgegeben", label_error_template="destination returned HTTP {0}")["pagination"]["total"] == 0
    with platform_api["database"].transaction() as connection:
        connection.execute("UPDATE destinations SET shared = 1")
    assert _deliveries(platform_api, other)["filter_options"]["error_texts"] == ["destination returned HTTP 500"]


def test_delivery_labels_keep_the_users_visibility(platform_api):  # noqa: F811
    headers = login(platform_api)
    _seed(platform_api, headers)
    other = login(platform_api, "owner-user", "owner secure password")

    payload = _deliveries(platform_api, other, search="Fehlgeschlagen", label_outcome="failed", label_output_type="webhook")

    assert payload["pagination"]["total"] == 0


@pytest.mark.parametrize("query", [
    {"search": "x", "label_outcome": [f"value-{index}" for index in range(101)]},
    {"search": "x", "label_outcome": "x" * 501},
    {"search": "x", "label_unknown": "failed"},
    {"search": "x", "label_outcome": "failed", "outcome": ["a", "b"]},
])
def test_label_values_are_bounded(platform_api, query):  # noqa: F811
    headers = login(platform_api)
    for path in ("/api/v2/deliveries/page/1/size/25?", "/api/v2/audit-events/page/1/size/25?"):
        response = call(platform_api, "GET", path + urlencode(query, doseq=True), headers=headers)
        assert response.status == 400, (path, query)


def _audit(platform, headers, **query):
    response = call(platform, "GET", "/api/v2/audit-events/page/1/size/25?" + urlencode(query, doseq=True), headers=headers)
    assert response.status == 200, response.payload
    return response.payload


def test_a_translated_reason_finds_the_withdrawal_it_explains(platform_api):  # noqa: F811
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200
    moved = call(
        platform_api, "PATCH", f"/api/v2/destinations/{destination_id}",
        {"settings": _settings(platform_api, destination_id), "secret": {"url": "https://moved.example.invalid/hook"}},
        _owner(platform_api),
    )
    assert moved.status == 200
    admin = login(platform_api)

    payload = _audit(platform_api, admin)
    assert payload["filter_options"]["reason_texts"] == {
        "target_changed": "The owner changed the delivery target, so the approval was withdrawn.",
    }
    # de: part of the translated sentence; the WebUI sends its reason code.
    found = _audit(platform_api, admin, search="Ziel geändert", label_reason="target_changed")
    assert [item["action"] for item in found["audit_events"]] == ["destination.withdraw_private_network"]
    # en: the sentence the user sees is not stored, so only its code finds it.
    assert _audit(platform_api, admin, search="changed the delivery target")["audit_events"] == []
    found = _audit(platform_api, admin, search="changed the delivery target", label_reason="target_changed")
    assert len(found["audit_events"]) == 1


def test_audit_labels_cover_action_outcome_resource_and_destination_type(platform_api):  # noqa: F811
    admin = login(platform_api)
    create_destination(platform_api, admin)

    options = _audit(platform_api, admin)["filter_options"]
    assert "destination" in options["resource_types"]
    found = _audit(platform_api, admin, search="Ziel · Erstellen", label_action="destination.create")
    assert {item["action"] for item in found["audit_events"]} == {"destination.create"}
    assert _audit(platform_api, admin, search="Erfolg", label_outcome="success")["pagination"]["total"] >= 1
    assert _audit(platform_api, admin, search="Ziel", label_resource_type="destination")["pagination"]["total"] >= 1
    found = _audit(platform_api, admin, search="Generischer", label_output_type="webhook")
    assert {item["action"] for item in found["audit_events"]} == {"destination.create"}
    # Raw values keep matching.
    assert _audit(platform_api, admin, search="destination.create")["pagination"]["total"] >= 1


def test_labels_never_match_another_owners_private_target(platform_api):  # noqa: F811
    # #739 review F1 holds: a label value is compared with its own field
    # only, so not even a label naming the target finds these events.
    destination_id = _owner_destination(platform_api)
    assert _approve(platform_api, destination_id).status == 200
    admin = login(platform_api)
    target = "example.invalid:443"
    with platform_api["database"].connect() as connection:
        stored = [json.loads(row[0]) for row in connection.execute(
            "SELECT details_json FROM audit_events WHERE action = ?", (PN_ACTIONS[0],))]
    assert stored and all(item.get("target") == target for item in stored)

    for term in ("example.invalid", ":443", target):
        payload = _audit(platform_api, admin, search=term, **{
            key: [term, target] for key in (
                "label_action", "label_outcome", "label_resource_type", "label_resource_id",
                "label_reason", "label_output_type",
            )
        })
        assert [item for item in payload["audit_events"] if item["action"] in PN_ACTIONS] == [], term
        assert target not in json.dumps(payload)


def test_label_search_survives_details_that_are_not_json(platform_api):  # noqa: F811
    admin = login(platform_api)
    create_destination(platform_api, admin)
    with platform_api["database"].transaction() as connection:
        connection.execute("UPDATE audit_events SET details_json = 'not json' WHERE action = 'destination.create'")

    payload = _audit(platform_api, admin, search="Generischer", label_output_type="webhook", label_reason="target_changed")

    assert payload["audit_events"] == []
