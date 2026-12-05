"""Gate 2 walk L-6: a destination that a route uses is deleted (the
route_destinations link cascades): the route stays without it and the
destination's delivery history is kept. The WebUI's confirmation says so."""

from __future__ import annotations

from pathlib import Path

from models import Notification
from storage.delivery import DeliveryHistoryStore, DeliveryResult
from test_platform_api import call, create_destination, create_route, login, platform_api  # noqa: F401


def test_a_destination_used_by_a_route_is_deleted_and_its_history_kept(platform_api):  # noqa: F811
    headers = login(platform_api)
    destination = create_destination(platform_api, headers)
    route = create_route(platform_api, headers, destination["id"])
    record = platform_api["service"].platform.routes.get(platform_api["admin"].actor, route["id"])
    DeliveryHistoryStore(platform_api["database"], batch_wait_seconds=0).record(
        platform_api["admin"].id, "event-1", record,
        Notification(source="home_assistant", title="Disk", status="warn"), 1, "delivered", DeliveryResult(True),
    )

    deleted = call(platform_api, "DELETE", f"/api/v2/destinations/{destination['id']}", headers=headers)

    assert deleted.status in (200, 204), deleted.payload
    with platform_api["database"].connect() as connection:
        assert connection.execute("SELECT 1 FROM routes WHERE id = ?", (route["id"],)).fetchone()
        assert not connection.execute(
            "SELECT 1 FROM route_destinations WHERE destination_id = ?", (destination["id"],)
        ).fetchone()
        assert connection.execute("SELECT COUNT(*) FROM delivery_attempts WHERE delivery_id = 'event-1'").fetchone()[0] == 1


def test_the_confirmation_says_what_deleting_does():
    app = (Path(__file__).resolve().parents[1] / "src" / "webui" / "app.js").read_text(encoding="utf-8")
    assert "rejected while a route still uses this destination" not in app
    assert "Routes that use this destination stop delivering to it; its delivery history is kept." in app
