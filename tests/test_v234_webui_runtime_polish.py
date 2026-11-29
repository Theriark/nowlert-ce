"""v2.3.4 final WebUI polish coverage."""

from pathlib import Path

from webui.service import SECURITY_HEADERS, WebUIService


ROOT = Path(__file__).resolve().parents[1]


class Configuration:
    def get(self, *_keys, default=None):
        return default


def test_webui_service_serves_v234_runtime_assets():
    service = WebUIService(Configuration(), root=ROOT)

    script = service.response("/ui/enhancements.js")
    assert script is not None and script.status == 200
    assert b"ensureRequestedView" in script.body
    assert b"sourceAwareCardSampleEvent" not in script.body
    assert b"Check for updates" in script.body
    assert b"innerHTML" not in script.body

    stylesheet = service.response("/ui/enhancements.css")
    assert stylesheet is not None and stylesheet.status == 200
    assert b".flow-node.source-node .source-product-icon" in stylesheet.body
    assert b"height: 48px !important" in stylesheet.body
    assert b"background: transparent !important" in stylesheet.body


def test_v234_update_check_is_bounded_to_the_official_github_api():
    csp = dict(SECURITY_HEADERS)["Content-Security-Policy"]
    assert "connect-src 'self' https://api.github.com" in csp

    script = (ROOT / "src" / "webui" / "enhancements.js").read_text(
        encoding="utf-8"
    )
    assert "https://api.github.com/repos/Theriark/nowlert-ce/releases/latest" in script
    assert "6 * 60 * 60 * 1000" in script
    assert 'credentials: "omit"' in script
    assert "visibilitychange" in script


def test_v234_runtime_polish_keeps_reload_source_tests_clock_and_delete_payloads_aware():
    script = (ROOT / "src" / "webui" / "enhancements.js").read_text(
        encoding="utf-8"
    )
    css = (ROOT / "src" / "webui" / "enhancements.css").read_text(
        encoding="utf-8"
    )
    platform = (ROOT / "src" / "api" / "platform.py").read_text(
        encoding="utf-8"
    )
    assert "window.location.hash.slice(1)" in script
    assert "window.sessionStorage" in script
    assert "ensureRequestedView" in script
    assert 'window.addEventListener("pageshow"' in script
    assert "history.replaceState" in script
    assert "route.enabled && route.source === source" in script
    assert 'route.source !== "*"' in script
    assert 'sourceTestSample(route ? route.source : "nowlert"' not in script
    assert 'provider: t("Supermicro BMC")' in script
    assert "parseCanonicalTime" in script
    assert "displayClockTime" in script
    assert ".flow-node.source-node .source-product-icon" in css
    assert "height: 48px !important" in css
    assert "width: 48px !important" in css
    assert '"code": "resource_conflict"' in platform
    assert '"reference": reference' in platform
