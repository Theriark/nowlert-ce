"""Destination-owned route picker runtime hardening."""

import re
from pathlib import Path

from webui.service import UI_BUILD, WebUIService


ROOT = Path(__file__).resolve().parents[1]


class Configuration:
    def get(self, *_keys, default=None):
        return default


def test_destination_route_runtime_assets_are_served_and_loaded():
    service = WebUIService(Configuration(), root=ROOT)

    page = service.response("/")
    assert page is not None and page.status == 200
    body = page.body.decode("utf-8")
    assert re.search(rf'<link rel="stylesheet" href="/ui/destination_routes.css\?v={UI_BUILD}&h=[0-9a-f]{{12}}">', body)
    assert re.search(rf'<script src="/ui/destination_routes.js\?v={UI_BUILD}&h=[0-9a-f]{{12}}" defer></script>', body)

    stylesheet = service.response("/ui/destination_routes.css")
    assert stylesheet is not None and stylesheet.status == 200
    assert stylesheet.content_type == "text/css; charset=utf-8"
    assert stylesheet.cache_control == "no-cache"

    script = service.response("/ui/destination_routes.js")
    assert script is not None and script.status == 200
    assert script.content_type == "text/javascript; charset=utf-8"
    assert script.cache_control == "no-cache"


def test_destination_route_picker_styles_are_external_and_scrollable():
    stylesheet = (ROOT / "src" / "webui" / "destination_routes.css").read_text(
        encoding="utf-8"
    )
    script = (ROOT / "src" / "webui" / "destination_routes.js").read_text(
        encoding="utf-8"
    )

    assert ".route-assignment-toggle" in stylesheet
    assert "max-height: 19rem" in stylesheet
    assert "overflow: auto" in stylesheet
    assert "grid-template-columns: auto minmax(0, 1fr) auto" in stylesheet
    assert "width: auto" in stylesheet
    assert "height: auto" in stylesheet
    assert ".destination-route-more-menu" in stylesheet
    assert 'document.createElement("style")' not in script


def test_destination_route_picker_uses_stable_dom_anchor_and_idempotent_binding():
    source = (ROOT / "src" / "webui" / "destination_routes.js").read_text(
        encoding="utf-8"
    )

    assert 'byId("destination-secrets")' in source
    assert '.closest("fieldset")' in source
    assert 'fieldset.id = "destination-routes-fieldset"' in source
    assert 'picker.id = "destination-routes"' in source
    assert 'attributes: { id: "destination-routes-select-all" }' in source
    assert 'attributes: { id: "destination-routes-clear" }' in source
    assert 'picker.dataset.routeAssignmentBound' in source
    assert 'textContent.trim() === "Write-only credentials"' not in source


def test_route_assignment_submit_uses_current_destination_and_route_handlers():
    source = (ROOT / "src" / "webui" / "destination_routes.js").read_text(
        encoding="utf-8"
    )

    assert "event.stopImmediatePropagation();" in source
    assert '"destination-form",\n      (event) => saveDestination(event),' in source
    assert '"route-form",\n      (event) => saveRoute(event),' in source
    assert 'form.dataset.routeAssignmentSubmitBound = "true"' in source
    assert "      true,\n    );" in source


def test_destination_route_picker_does_not_offer_route_creation():
    source = (ROOT / "src" / "webui" / "destination_routes.js").read_text(
        encoding="utf-8"
    )

    assert "destination-create-route" not in source
    assert "+ Add route" not in source


def test_first_destination_can_open_an_empty_route_manager_and_explains_first_route():
    source = (ROOT / "src" / "webui" / "destination_routes.js").read_text(
        encoding="utf-8"
    )
    summary = source.split("function routeAssignmentRefreshSummary()", 1)[1].split(
        "routeAssignmentEnsureDestinationPicker =", 1
    )[0]
    render = source.split(
        "routeAssignmentRenderOptions = function routeAssignmentRenderDrawerOptions()",
        1,
    )[1].split("const destinationEditorBaseRenderDestinationFields", 1)[0]

    assert "toggle.disabled = allRoutes.length === 0" not in summary
    assert '"No routes are available to this account. Every account gets the built-in routes when it is created; ask an administrator if they are missing."' in render
    assert "destination-create-route" not in source
    assert "+ Add route" not in source


def test_routes_are_created_in_routing_flow_not_from_destination_drawer():
    route_source = (ROOT / "src" / "webui" / "destination_routes.js").read_text(
        encoding="utf-8"
    )
    source = (ROOT / "src" / "webui" / "dashboard.js").read_text(
        encoding="utf-8"
    )
    save_route = source.split("saveRoute = async function saveIndependentRoute", 1)[1].split(
        "\n};", 1
    )[0]

    assert '"No routes are available to this account. Every account gets the built-in routes when it is created; ask an administrator if they are missing."' in route_source
    assert 'toast(id ? t("Route updated.") : t("Route added."))' in save_route
    assert "routeAssignmentPendingDestinationId" not in save_route



def test_email_destination_icon_is_used_by_destination_and_routing_surfaces():
    app = (ROOT / "src" / "webui" / "app.js").read_text(encoding="utf-8")
    routing = (ROOT / "src" / "webui" / "routing_flow.js").read_text(encoding="utf-8")

    assert 'email: "/ui/icons/email.svg"' in app
    assert 'email: "/ui/icons/email.svg"' in routing
