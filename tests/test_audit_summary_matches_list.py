"""The Audit log's seven-day figures count exactly the events its list shows
for "Last 7 days".

Both use one window (AuditEventStore.window): created_at from until - 7 days
to until, both ends included, until being now unless the request names it.
The summary's "window.events" (every outcome, "other" included) equals the
list's total for range=7d with the same until.
"""

import pytest

from test_platform_api import call, login, platform_api  # noqa: F401

NOW = 1_800_000_000
DAY = 86400


@pytest.fixture
def audit_week(platform_api):  # noqa: F811
    platform = platform_api
    headers = login(platform)
    api = platform["service"].platform
    admin, owner = platform["admin"], platform["owner"]
    other_private = api.destinations.create(owner.actor, owner.id, "Other private", "webhook")
    rows = [
        # The window's edges: since and until are included.
        (admin.id, "edge.since", "platform", None, "success", NOW - 7 * DAY),
        (admin.id, "edge.before", "platform", None, "success", NOW - 7 * DAY - 1),
        (admin.id, "edge.until", "platform", None, "failed", NOW),
        (admin.id, "edge.future", "platform", None, "warning", NOW + 10 * 3600),
        # Outcomes no tile shows ("other") are still events in the window.
        (admin.id, "sync", "platform", None, "custom", NOW - 60),
        (admin.id, "sync", "platform", None, "", NOW - 61),
        # Hidden from the administrator: another account's private destination.
        (owner.id, "private.destination", "destination", other_private.id, "success", NOW - 62),
        # A regular user's own events (not shown: the Audit log is for
        # administrators).
        (owner.id, "session.login", "session", None, "success", NOW - 63),
        (owner.id, "token.create", "token", None, "denied", NOW - 2 * DAY),
        (owner.id, "token.delete", "token", None, "warning", NOW - 8 * DAY),
    ]
    rows += [(admin.id, "health.check", "platform", None, "warning", NOW - index * 3600) for index in range(1, 40)]
    with platform["database"].transaction() as connection:
        connection.execute("DELETE FROM audit_events")
        connection.executemany(
            "INSERT INTO audit_events(actor_user_id,action,resource_type,resource_id,outcome,details_json,created_at)"
            " VALUES(?,?,?,?,?,'{}',?)",
            rows,
        )
    clock = {"now": NOW}
    api.audit.clock = lambda: clock["now"]
    return platform, headers, clock


def _summary(platform, headers, query=""):
    response = call(platform, "GET", "/api/v2/audit-events/summary" + (f"?{query}" if query else ""), headers=headers)
    assert response.status == 200, response.payload
    return response.payload


def _week(platform, headers, query=""):
    path = "/api/v2/audit-events/page/1/size/25?range=7d" + (f"&{query}" if query else "")
    response = call(platform, "GET", path, headers=headers)
    assert response.status == 200, response.payload
    return response.payload


def _tiles(summary):
    current = summary["summary"]["current"]
    return current["success"] + current["warning"] + current["failed"] + current["other"]


@pytest.mark.parametrize("account", ["admin", "user"])
def test_the_seven_day_figures_add_up_to_the_lists_total(audit_week, account):
    platform, headers, _clock = audit_week
    if account == "user":
        headers = login(platform, "owner-user", "owner secure password")
    summary = _summary(platform, headers)
    week = _week(platform, headers)
    assert summary["window"] == {**week["window"], "events": week["pagination"]["total"]}
    assert summary["window"]["range"] == "7d"
    assert summary["window"]["since"] == NOW - 7 * DAY
    assert summary["window"]["until"] == NOW
    assert _tiles(summary) == week["pagination"]["total"]
    if account == "admin":
        # 3 edges in the window, 2 "other" outcomes, 39 health checks; not
        # the event before since, the future one, the other account's
        # private destination or anything older.
        assert week["pagination"]["total"] == 2 + 2 + 39 + 2
    else:
        # A regular user's Audit log is empty: nothing in either.
        assert week["pagination"]["total"] == 0


def test_a_named_until_pins_both_to_the_same_window(audit_week):
    platform, headers, clock = audit_week
    summary = _summary(platform, headers)
    # The list is read later: events have left the rolling window since.
    clock["now"] = NOW + 5 * 3600
    later = _week(platform, headers)
    assert later["pagination"]["total"] != summary["window"]["events"]
    # Asked for the summary's until, the list counts the same events ...
    pinned = _week(platform, headers, f"until={summary['window']['until']}")
    assert pinned["window"] == {key: summary["window"][key] for key in ("range", "since", "until")}
    assert pinned["pagination"]["total"] == summary["window"]["events"] == _tiles(summary)
    # ... and the summary asked for the list's until matches the list.
    again = _summary(platform, headers, f"until={later['window']['until']}")
    assert again["window"]["events"] == later["pagination"]["total"]


def test_the_all_time_list_is_not_bounded_unless_until_is_named(audit_week):
    platform, headers, _clock = audit_week
    summary = _summary(platform, headers)
    everything = call(platform, "GET", "/api/v2/audit-events/page/1/size/25", headers=headers).payload
    assert everything["window"] == {"range": "all", "since": None, "until": None}
    assert everything["pagination"]["total"] == summary["summary"]["total"]
    bounded = call(platform, "GET", f"/api/v2/audit-events/page/1/size/25?until={NOW}", headers=headers).payload
    assert bounded["window"] == {"range": "all", "since": None, "until": NOW}
    assert bounded["pagination"]["total"] == summary["summary"]["total"] - 1  # the future event


@pytest.mark.parametrize("value", ["-1", "1.5", "abc", "", "1" * 13])
def test_an_invalid_until_is_refused(audit_week, value):
    platform, headers, _clock = audit_week
    for path in ("/api/v2/audit-events/summary", "/api/v2/audit-events/page/1/size/25"):
        response = call(platform, "GET", f"{path}?until={value}", headers=headers)
        assert response.status == 400, (path, value)
