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


HTTP_TEMPLATE = "destination returned HTTP {0}"


def _valued(values, template=HTTP_TEMPLATE):
    """A label_error_template_value as the WebUI sends it."""

    return json.dumps([template, values])


def test_a_translated_error_message_finds_its_deliveries(platform_api):  # noqa: F811
    # Test Engineer L-1 on #740: the error a row shows is the stored English
    # message translated ("Das Ziel hat HTTP 500 zurückgegeben"); the WebUI
    # sends its template, with the value when the search covers it.
    headers = login(platform_api)
    route = _seed(platform_api, headers)
    store = DeliveryHistoryStore(platform_api["database"], batch_wait_seconds=0)
    store.record(platform_api["admin"].id, "unreachable", route,
                 Notification(source="home_assistant", title="Unreachable", status="warn"),
                 1, "retry_scheduled", DeliveryResult(False, retryable=True, error_code="transport_error"))

    # de: a word of the translation finds nothing raw, and every page with it.
    assert _deliveries(platform_api, headers, search="zurückgegeben")["pagination"]["total"] == 0
    payload = _deliveries(platform_api, headers, search="zurückgegeben", label_error_template=HTTP_TEMPLATE)
    assert payload["pagination"]["total"] == 30
    assert {item["safe_error"] for item in payload["deliveries"]} == {"destination returned HTTP 500"}
    # en: the stored English text matches raw, as before.
    assert _deliveries(platform_api, headers, search="returned HTTP 500")["pagination"]["total"] == 30
    # The message of an error code ("Das Ziel konnte nicht erreicht werden.").
    payload = _deliveries(platform_api, headers, search="erreicht", label_error_code="transport_error")
    assert [item["delivery_id"] for item in payload["deliveries"]] == ["unreachable"]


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
    payload = _deliveries(platform_api, headers, search="zurückgegeben", label_error_template=HTTP_TEMPLATE)
    assert payload["pagination"]["total"] == 141
    assert payload["pagination"]["total_pages"] == 6
    # en: the stored text matches raw, the same rows.
    assert _deliveries(platform_api, headers, search="returned HTTP")["pagination"]["total"] == 141


def test_a_search_that_covers_a_value_finds_old_messages_in_every_language(platform_api):  # noqa: F811
    # #740 Test Engineer L-3: "HTTP 418 zurückgegeben" found 0 rows in de
    # behind 275 newer messages, while en "HTTP 418" found 2. The WebUI sends
    # the template with the value; no list of stored messages is involved.
    headers = login(platform_api)
    route = _seed(platform_api, headers, failed=0, delivered=0)
    _record_errors(platform_api, route, [
        "destination returned HTTP 418", "destination returned HTTP 418 (Slack: invalid_auth)",
        *[f"destination returned HTTP {1000 + index}" for index in range(275)],
    ])
    with platform_api["database"].transaction() as connection:
        connection.execute("UPDATE delivery_attempts SET created_at = 1 WHERE delivery_id IN ('error-0', 'error-1')")

    english = _deliveries(platform_api, headers, search="HTTP 418")
    german = _deliveries(platform_api, headers, search="HTTP 418 zurückgegeben",
                         label_error_template_value=_valued([[0, "418", "whole"]]))

    assert english["pagination"]["total"] == german["pagination"]["total"] == 2
    assert {item["delivery_id"] for item in german["deliveries"]} == {"error-0", "error-1"}
    # Part of a value: its start ("Das Ziel hat HTTP 41") or its end ("18 zurückgegeben").
    assert _deliveries(platform_api, headers, search="hat HTTP 41",
                       label_error_template_value=_valued([[0, "41", "start"]]))["pagination"]["total"] == 2
    ending = _deliveries(platform_api, headers, search="18 zurückgegeben",
                         label_error_template_value=_valued([[0, "18", "end"]]))
    # 418 twice, and 1018, 1118 and 1218 of the newer ones.
    assert ending["pagination"]["total"] == 5
    assert {"error-0", "error-1"} <= {item["delivery_id"] for item in ending["deliveries"]}


def test_a_covered_value_is_matched_literally(platform_api):  # noqa: F811
    # % and _ in a value the search covers are text, not LIKE wildcards.
    headers = login(platform_api)
    route = _seed(platform_api, headers, failed=0, delivered=0)
    _record_errors(platform_api, route, [
        "destination returned HTTP 4_8", "destination returned HTTP 4%8", "destination returned HTTP 418",
    ])

    def found(values):
        payload = _deliveries(platform_api, headers, search="x", label_error_template_value=_valued(values))
        return sorted(item["safe_error"] for item in payload["deliveries"])

    assert found([[0, "4_8", "whole"]]) == ["destination returned HTTP 4_8"]
    assert found([[0, "4%8", "whole"]]) == ["destination returned HTTP 4%8"]
    assert found([[0, "4_", "start"]]) == ["destination returned HTTP 4_8"]
    assert found([[0, "%8", "end"]]) == ["destination returned HTTP 4%8"]


def test_a_template_matches_its_own_words_literally(platform_api):  # noqa: F811
    # % and _ in a template are text, not LIKE wildcards; only {n} is.
    headers = login(platform_api)
    route = _seed(platform_api, headers, failed=0, delivered=0)
    _record_errors(platform_api, route, ["rate 100% used by sync", "rate 100x used by sync", "slot_a full", "slotXa full"])

    # The store's matching itself: the API takes only known templates.
    store = DeliveryHistoryStore(platform_api["database"], batch_wait_seconds=0)
    found = store.list_visible(platform_api["admin"].actor, search="voll", label_error_template=["rate 100% used by {0}", "slot_a {0}"])

    assert sorted(item.safe_error for item in found) == ["rate 100% used by sync", "slot_a full"]


@pytest.mark.parametrize("query", [
    # #740 review r3 note 1: a template made only of a placeholder would match
    # every row; the server takes only the delivery error templates it lists.
    {"label_error_template": "{0}"},
    {"label_error_template": "{0} {1}"},
    {"label_error_template": "rate 100% used by {0}"},
    {"label_error_template": "destination returned HTTP"},
    # The same for a template with a value, and a value it must be able to use.
    {"label_error_template_value": _valued([[0, "418", "whole"]], "{0}")},
    {"label_error_template_value": _valued([[0, "418", "whole"]], "rate {0}")},
    {"label_error_template_value": _valued([[1, "418", "whole"]])},
    {"label_error_template_value": _valued([[0, "", "whole"]])},
    {"label_error_template_value": _valued([[0, "418", "any"]])},
    {"label_error_template_value": _valued([["0", "418", "whole"]])},
    {"label_error_template_value": _valued([[0, "418", "whole"], [0, "41", "start"]])},
    {"label_error_template_value": _valued([])},
    {"label_error_template_value": json.dumps([[HTTP_TEMPLATE], []])},
    {"label_error_template_value": "not json"},
])
def test_only_known_delivery_error_templates_are_accepted(platform_api, query):  # noqa: F811
    headers = login(platform_api)
    _seed(platform_api, headers)
    response = call(platform_api, "GET", "/api/v2/deliveries/page/1/size/25?" + urlencode(
        {"search": "x", **query}), headers=headers)

    assert response.status == 400, response.payload


def test_at_most_50_template_values_are_accepted(platform_api):  # noqa: F811
    # #740 review r4 note 1: like the WebUI, the server takes at most 50, so
    # a query stays under SQLite's 999 bound parameters.
    headers = login(platform_api)
    values = [_valued([[0, str(400 + index), "whole"]]) for index in range(51)]

    def status(count):
        return call(platform_api, "GET", "/api/v2/deliveries/page/1/size/25?" + urlencode(
            {"search": "x", "label_error_template_value": values[:count]}, doseq=True), headers=headers).status

    assert status(50) == 200
    assert status(51) == 400


def test_the_delivery_answer_lists_the_error_templates(platform_api):  # noqa: F811
    from outputs.delivery_errors import DELIVERY_ERROR_TEMPLATES

    options = _deliveries(platform_api, login(platform_api))["filter_options"]

    assert options["error_templates"] == list(DELIVERY_ERROR_TEMPLATES)
    assert HTTP_TEMPLATE in options["error_templates"]
    assert any(text.startswith("Microsoft Teams Modern Card requires") for text in options["error_templates"])
    assert "error_texts" not in options


def test_error_templates_keep_the_users_visibility(platform_api):  # noqa: F811
    headers = login(platform_api)
    route = _seed(platform_api, headers, failed=0, delivered=0)
    _record_errors(platform_api, route, ["destination returned HTTP 500"])
    other = login(platform_api, "owner-user", "owner secure password")

    assert _deliveries(platform_api, other, search="zurückgegeben", label_error_template=HTTP_TEMPLATE)["pagination"]["total"] == 0
    assert _deliveries(platform_api, other, search="HTTP 500 zurückgegeben",
                       label_error_template_value=_valued([[0, "500", "whole"]]))["pagination"]["total"] == 0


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


# #742 review r7 L2: the fixed values the Audit details show by name are
# found by that name, each compared with its own detail key only.
VALUE_EVENTS = {
    "token.create": {"role": "application"},
    "email.message.process": {"reason": "destination_disabled"},
    "email.mailbox.sync": {"provider": "imap", "code": "provider_unreachable"},
    "backup_target.create": {"name": "Shelf", "type": "local"},
    "portability.v1_yaml.apply": {"kind": "v1_yaml"},
    "settings.update": {"namespace": "platform", "key": "regional"},
    "route.create": {"source": "home_assistant"},
    "route.update": {"source": "*"},
    "delivery.retry": {"error_code": "smtp_tls_failed"},
}


def _value_events(platform):
    from storage.audit_events import AuditEventStore

    store = AuditEventStore(platform["database"])
    for action, details in VALUE_EVENTS.items():
        store.write(platform["admin"].actor, action, "platform", None, "success", details)


@pytest.mark.parametrize(("search", "label", "value", "action"), [
    # de: the names a German user reads.
    ("Ziel deaktiviert", "label_reason", "destination_disabled", "email.message.process"),
    ("Anwendung", "label_role", "application", "token.create"),
    ("nicht erreicht", "label_code", "provider_unreachable", "email.mailbox.sync"),
    ("TLS", "label_code", "smtp_tls_failed", "delivery.retry"),
    ("Lokal", "label_type", "local", "backup_target.create"),
    ("YAML-Konfiguration", "label_kind", "v1_yaml", "portability.v1_yaml.apply"),
    ("Regionale", "label_key", "regional", "settings.update"),
    ("Plattform", "label_namespace", "platform", "settings.update"),
    ("Alle Quellen", "label_source", "*", "route.update"),
    # en: the shown names are not stored, so only the label finds them.
    ("Destination disabled", "label_reason", "destination_disabled", "email.message.process"),
    ("Application", "label_role", "application", "token.create"),
    ("mail provider could not be reached", "label_code", "provider_unreachable", "email.mailbox.sync"),
    ("All sources", "label_source", "*", "route.update"),
    ("Home Assistant", "label_source", "home_assistant", "route.create"),
])
def test_a_shown_value_name_finds_its_event(platform_api, search, label, value, action):  # noqa: F811
    _value_events(platform_api)
    admin = login(platform_api)

    found = _audit(platform_api, admin, search=search, **{label: value})

    assert action in {item["action"] for item in found["audit_events"]}, (search, label)
    if search.isascii() and " " in search and label != "label_source":
        assert action not in {item["action"] for item in _audit(platform_api, admin, search=search)["audit_events"]}


def test_a_value_label_never_matches_another_key(platform_api):  # noqa: F811
    _value_events(platform_api)
    admin = login(platform_api)
    # "local" is a backup type, "application" a role, "*" a source: each
    # label is compared with its own key only.
    for label, value in (("label_role", "local"), ("label_type", "application"), ("label_kind", "*"), ("label_code", "regional")):
        payload = _audit(platform_api, admin, search="zzz-no-raw-match", **{label: value})
        assert payload["audit_events"] == [], (label, value)


def test_a_failed_mailbox_authorization_is_found_by_its_message(platform_api):  # noqa: F811
    # #742 review r8 L1: "oauth_<provider code>" is shown as one message; the
    # WebUI sends the marker oauth_* for it, matched as a prefix only.
    from storage.audit_events import AuditEventStore

    store = AuditEventStore(platform_api["database"])
    actor = platform_api["admin"].actor
    store.write(actor, "email.mailbox.oauth.complete", "email_mailbox", "m-1", "failed",
                {"provider": "gmail", "code": "oauth_access_denied"})
    store.write(actor, "email.mailbox.sync", "email_mailbox", "m-2", "failed",
                {"provider": "imap", "code": "provider_unreachable"})
    store.write(actor, "email.mailbox.sync", "email_mailbox", "m-3", "failed",
                {"provider": "imap", "code": "xoauth_access_denied"})
    store.write(actor, "email.mailbox.sync", "email_mailbox", "m-4", "failed",
                {"provider": "imap", "code": "oauthXaccess"})
    admin = login(platform_api)

    # de: "Autorisierung" is part of "Postfachautorisierung fehlgeschlagen."
    found = _audit(platform_api, admin, search="Autorisierung", label_code="oauth_*")
    assert [item["resource_id"] for item in found["audit_events"]] == ["m-1"]
    # en: the message itself.
    found = _audit(platform_api, admin, search="Mailbox authorization failed.", label_code="oauth_*")
    assert [item["resource_id"] for item in found["audit_events"]] == ["m-1"]
    # Any other value is an exact match: no crafted wildcard.
    for crafted in ("oauth_%", "%", "oauth%", "_auth_access_denied", "oauth_", "OAUTH_*x", "*"):
        payload = _audit(platform_api, admin, search="zzz-no-raw-match", label_code=crafted)
        assert payload["audit_events"] == [], crafted
    # The marker and exact values combine.
    found = _audit(platform_api, admin, search="zzz-no-raw-match", label_code=["oauth_*", "provider_unreachable"])
    assert sorted(item["resource_id"] for item in found["audit_events"]) == ["m-1", "m-2"]
