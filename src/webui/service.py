"""Serve a bounded set of packaged WebUI assets with strict browser policy."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import urlsplit


# Interface languages with a catalogue in src/webui/i18n (English needs none).
CATALOGUE_CODES = (
    "cs", "da", "de", "el", "es", "fi", "fr", "it", "ja", "nb",
    "nl", "pl", "pt", "ro", "ru", "sv", "tr", "uk", "zh",
)
TEAMS_MODERN_CARD_ROUTE_PREFIX = "/ui/teams-modern-cards/"
ASSET_LINK = re.compile(
    r'(?P<attr>href|src)="(?P<route>/ui/[A-Za-z0-9_./-]+\.(?:css|js))(?P<query>\?v=[A-Za-z0-9_.-]+)?"'
)


UI_BUILD = "20260929-r87"
ROUTING_FLOW_CSS_BUILD = f"{UI_BUILD}-routing-flow-6"
ROUTING_FLOW_JS_BUILD = f"{UI_BUILD}-routing-flow-6"
EMAIL_ALERTS_JS_BUILD = f"{UI_BUILD}-email-alerts-1"
VISUAL_REFINEMENT_CSS_BUILD = f"{UI_BUILD}-visual-refinement-6"
BOOTSTRAP_ONBOARDING_CSS_BUILD = "20260929-bootstrap-onboarding-3"


SECURITY_HEADERS = (
    (
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; "
        "img-src 'self' data:; connect-src 'self' https://api.github.com; base-uri 'none'; "
        "form-action 'self'; frame-ancestors 'none'",
    ),
    ("Cross-Origin-Opener-Policy", "same-origin"),
    ("Permissions-Policy", "camera=(), microphone=(), geolocation=()"),
    ("Referrer-Policy", "no-referrer"),
    ("X-Content-Type-Options", "nosniff"),
    ("X-Frame-Options", "DENY"),
)


@dataclass(frozen=True)
class WebUIResponse:
    status: int
    body: bytes = b""
    content_type: str = ""
    cache_control: str = "no-store"


class WebUIService:
    """Resolve only known packaged assets; never map request paths to disk."""

    def __init__(
        self,
        configuration,
        *,
        root: str | Path | None = None,
        platform_available: bool = True,
    ):
        self.configuration = configuration
        self.platform_available = bool(platform_available)
        self._asset_fingerprints: dict[str, str] = {}
        self.root = (
            Path(root).resolve()
            if root is not None
            else Path(__file__).resolve().parents[2]
        )
        self.assets = {
            "/": ("src/webui/index.html", "text/html; charset=utf-8", "no-store"),
            "/ui": ("src/webui/index.html", "text/html; charset=utf-8", "no-store"),
            "/ui/": ("src/webui/index.html", "text/html; charset=utf-8", "no-store"),
            "/ui/app.js": (
                "src/webui/app.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/enhancements.js": (
                "src/webui/enhancements.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/qa_patch.js": (
                "src/webui/qa_patch.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/i18n.js": (
                "src/webui/i18n.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/styles.css": (
                "src/webui/styles.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/enhancements.css": (
                "src/webui/enhancements.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/qa_patch.css": (
                "src/webui/qa_patch.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/professional.css": (
                "src/webui/professional.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/bootstrap_onboarding.css": (
                "src/webui/bootstrap_onboarding.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/dashboard.js": (
                "src/webui/dashboard.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/email_alerts.js": (
                "src/webui/email_alerts.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/email_alerts.css": (
                "src/webui/email_alerts.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/destination_routes.css": (
                "src/webui/destination_routes.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/destination_routes.js": (
                "src/webui/destination_routes.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/destination_editor_fix.css": (
                "src/webui/destination_editor_fix.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/destination_editor_fix.js": (
                "src/webui/destination_editor_fix.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/filtering.js": (
                "src/webui/filtering.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/filtering.css": (
                "src/webui/filtering.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/source_ui_retirement.js": (
                "src/webui/source_ui_retirement.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/policy_simplification.js": (
                "src/webui/policy_simplification.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/policy_simplification.css": (
                "src/webui/policy_simplification.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/acceptance_cleanup.js": (
                "src/webui/acceptance_cleanup.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/routing_flow.js": (
                "src/webui/routing_flow.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/routing_pulse_model.js": (
                "src/webui/routing_pulse_model.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/routing_flow.css": (
                "src/webui/routing_flow.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/filtering_ownership_sync.js": (
                "src/webui/filtering_ownership_sync.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/filtering_ownership_sync.css": (
                "src/webui/filtering_ownership_sync.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/operations_dashboard.js": (
                "src/webui/operations_dashboard.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/delivery_chart_model.js": (
                "src/webui/delivery_chart_model.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/operations_dashboard.css": (
                "src/webui/operations_dashboard.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/operations_acceptance.js": (
                "src/webui/operations_acceptance.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/operations_acceptance.css": (
                "src/webui/operations_acceptance.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/page_headers.js": (
                "src/webui/page_headers.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/page_headers.css": (
                "src/webui/page_headers.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/destination_overview_acceptance.js": (
                "src/webui/destination_overview_acceptance.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/destination_overview_acceptance.css": (
                "src/webui/destination_overview_acceptance.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/audit_log_refinement.js": (
                "src/webui/audit_log_refinement.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/audit_log_refinement.css": (
                "src/webui/audit_log_refinement.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/management_consistency.js": (
                "src/webui/management_consistency.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/management_consistency.css": (
                "src/webui/management_consistency.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/reference_acceptance.js": (
                "src/webui/reference_acceptance.js",
                "text/javascript; charset=utf-8",
                "no-cache",
            ),
            "/ui/reference_acceptance.css": (
                "src/webui/reference_acceptance.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/visual_refinement.css": (
                "src/webui/visual_refinement.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/laptop_layout.css": (
                "src/webui/laptop_layout.css",
                "text/css; charset=utf-8",
                "no-cache",
            ),
            "/ui/icon.png": (
                "assets/icons/nowlert.png",
                "image/png",
                "no-cache",
            ),
            "/ui/brand/nowlert-favicon-v1.svg": (
                "assets/brand/nowlert-favicon-v1.svg",
                "image/svg+xml",
                "public, max-age=31536000, immutable",
            ),
            "/ui/brand/nowlert-owl-v3.1.0.png": (
                "assets/icons/nowlert.png",
                "image/png",
                "public, max-age=31536000, immutable",
            ),
            "/ui/icons/discord.svg": (
                "assets/icons/discord.svg", "image/svg+xml", "public, max-age=86400"
            ),
            "/ui/icons/email.svg": (
                "assets/icons/email.svg", "image/svg+xml", "public, max-age=86400"
            ),
            "/ui/icons/mqtt.svg": (
                "assets/icons/mqtt.svg", "image/svg+xml", "public, max-age=86400"
            ),
            "/ui/icons/ntfy.svg": (
                "assets/icons/ntfy.svg", "image/svg+xml", "public, max-age=86400"
            ),
            "/ui/icons/routing-teams.svg": (
                "assets/icons/routing-teams.svg",
                "image/svg+xml",
                "public, max-age=86400",
            ),
            "/ui/icons/routing-slack.svg": (
                "assets/icons/routing-slack.svg",
                "image/svg+xml",
                "public, max-age=86400",
            ),
            "/ui/source-icons/rest-api.svg": (
                "assets/icons/rest-api.svg",
                "image/svg+xml",
                "public, max-age=86400",
            ),
            "/ui/source-icons/redfish.jpg": (
                "assets/icons/redfish.jpg",
                "image/jpeg",
                "public, max-age=86400",
            ),
        }
        for filename in (
            "xen-orchestra.png",
            "grafana.png",
            "prometheus.png",
            "portainer.png",
            "checkmk.png",
            "semaphore.png",
            "sonarr.png",
            "radarr.png",
            "metabase.png",
            "github-actions-white.png",
            "github-actions.png",

            "proxmox.png",
            "qnap.png",
            "qnap-white.png",
            "qnap-white-slack.png",
            "synology.png",
            "synology-white.png",
            "synology-white-slack.png",
            "truenas.png",
            "unifi-network.png",
            "unifi-network-mark.png",
            "unifi-protect.png",
            "unifi-protect-mark.png",
            "unifi-drive.png",
            "unifi-drive-mark.png",
            "zabbix.png",
            "supermicro.png",
            "supermicro-white-fill.png",
            "supermicro-white-slack.png",
            "hpe-ilo.png",
            "dell-idrac.png",
            "dell-idrac-mark.png",
            "home-assistant.png",
            "nowlert.png",
        ):
            self.assets[f"/ui/source-icons/{filename}"] = (
                f"assets/icons/{filename}",
                "image/png",
                "public, max-age=86400",
            )
        # Interface translations, one catalogue per offered language. The
        # page loads the catalogue of the installation's language as a script
        # (/ui/i18n/<code>.js) before its own scripts, so they draw every
        # interface string translated from the start.
        for code in CATALOGUE_CODES:
            self.assets[f"/ui/i18n/{code}.json"] = (
                f"src/webui/i18n/{code}.json",
                "application/json; charset=utf-8",
                "no-cache",
            )
            self.assets[f"/ui/i18n/{code}.js"] = (
                f"src/webui/i18n/{code}.json",
                "text/javascript; charset=utf-8",
                "no-cache",
            )

    @property
    def enabled(self) -> bool:
        return self.platform_available and all(
            self.configuration.get(section, "enabled", default=True) is True
            for section in ("http", "api", "platform", "webui")
        )

    def response(self, path: str) -> WebUIResponse | None:
        route = str(path or "")
        if route.startswith(TEAMS_MODERN_CARD_ROUTE_PREFIX):
            if not self.enabled:
                return WebUIResponse(404)
            # Keep this import lazy: the Docker packaged-icon validator loads
            # this module directly before /nowlert/src is placed on sys.path.
            from outputs.teams_modern_image import load_teams_modern_image

            body = load_teams_modern_image(
                self.configuration,
                route,
            )
            if body is None:
                return WebUIResponse(404)
            return WebUIResponse(
                200,
                body,
                "image/png",
                "public, max-age=86400, immutable",
            )
        if route not in self.assets:
            if route.startswith("/ui/"):
                return WebUIResponse(404)
            return None
        if not self.enabled:
            return WebUIResponse(404)
        relative, content_type, cache_control = self.assets[route]
        asset = self.root / relative
        try:
            body = asset.read_bytes()
        except OSError:
            return WebUIResponse(404)
        if route.startswith("/ui/i18n/") and route.endswith(".js"):
            code = route[len("/ui/i18n/"):-len(".js")]
            prefix = "window.nowlertCatalogueLanguage = {};\nwindow.nowlertCatalogue = ".format(
                json.dumps(code)
            )
            body = prefix.encode("utf-8") + body.strip() + b";\n"
        if route in {"/", "/ui", "/ui/"}:
            text = self._with_language(body.decode("utf-8"))
            version = f"?v={UI_BUILD}"
            routing_flow_css_version = f"?v={ROUTING_FLOW_CSS_BUILD}"
            routing_flow_js_version = f"?v={ROUTING_FLOW_JS_BUILD}"
            extension = (
                f'  <link rel="stylesheet" href="/ui/email_alerts.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/filtering.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/destination_routes.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/destination_editor_fix.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/policy_simplification.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/routing_flow.css{routing_flow_css_version}">\n'
                f'  <link rel="stylesheet" href="/ui/filtering_ownership_sync.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/operations_dashboard.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/operations_acceptance.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/page_headers.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/destination_overview_acceptance.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/audit_log_refinement.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/management_consistency.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/reference_acceptance.css{version}">\n'
                f'  <link rel="stylesheet" href="/ui/visual_refinement.css?v={VISUAL_REFINEMENT_CSS_BUILD}">\n'
                f'  <link rel="stylesheet" href="/ui/bootstrap_onboarding.css?v={BOOTSTRAP_ONBOARDING_CSS_BUILD}">\n'
                f'  <link rel="stylesheet" href="/ui/laptop_layout.css{version}">\n'
                f'  <script src="/ui/filtering.js{version}" defer></script>\n'
                f'  <script src="/ui/email_alerts.js?v={EMAIL_ALERTS_JS_BUILD}" defer></script>\n'
                f'  <script src="/ui/source_ui_retirement.js{version}" defer></script>\n'
                f'  <script src="/ui/destination_routes.js{version}" defer></script>\n'
                f'  <script src="/ui/destination_editor_fix.js{version}" defer></script>\n'
                f'  <script src="/ui/policy_simplification.js{version}" defer></script>\n'
                f'  <script src="/ui/acceptance_cleanup.js{version}" defer></script>\n'
                f'  <script src="/ui/routing_pulse_model.js{version}" defer></script>\n'
                f'  <script src="/ui/routing_flow.js{routing_flow_js_version}" defer></script>\n'
                f'  <script src="/ui/filtering_ownership_sync.js{version}" defer></script>\n'
                f'  <script src="/ui/delivery_chart_model.js{version}" defer></script>\n'
                f'  <script src="/ui/operations_dashboard.js{version}" defer></script>\n'
                f'  <script src="/ui/operations_acceptance.js{version}" defer></script>\n'
                f'  <script src="/ui/page_headers.js{version}" defer></script>\n'
                f'  <script src="/ui/destination_overview_acceptance.js{version}" defer></script>\n'
                f'  <script src="/ui/audit_log_refinement.js{version}" defer></script>\n'
                f'  <script src="/ui/management_consistency.js{version}" defer></script>\n'
                f'  <script src="/ui/reference_acceptance.js{version}" defer></script>\n'
            )
            text = text.replace("</head>", extension + "</head>", 1)
            body = ASSET_LINK.sub(self._fingerprinted_link, text).encode("utf-8")
        return WebUIResponse(200, body, content_type, cache_control)

    def _with_language(self, text: str) -> str:
        """Mark the page with the installation's language and its catalogue."""

        language = str(
            self.configuration.get("webui", "language", default="en-GB") or "en-GB"
        )
        if not re.fullmatch(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?", language):
            language = "en-GB"
        text = text.replace('<html lang="en">', f'<html lang="{language}">', 1)
        code = language.split("-")[0].lower()
        if code not in CATALOGUE_CODES:
            return text
        # Not an f-string: the WebUI page test reads the f-string tags above.
        tag = '  <script src="/ui/i18n/{}.js" defer></script>\n'.format(code)
        return text.replace('  <script src="/ui/app.js', tag + '  <script src="/ui/app.js', 1)

    def _fingerprinted_link(self, match: re.Match[str]) -> str:
        # Proxies such as Cloudflare can replace "no-cache" with a long browser
        # TTL, so every script and stylesheet link carries its content hash:
        # a changed file gets a new URL and is never served from an old cache.
        route, query = match.group("route"), match.group("query") or ""
        fingerprint = self._asset_fingerprints.get(route)
        if fingerprint is None and route in self.assets:
            try:
                data = (self.root / self.assets[route][0]).read_bytes()
            except OSError:
                return match.group(0)
            fingerprint = hashlib.sha256(data).hexdigest()[:12]
            self._asset_fingerprints[route] = fingerprint
        if fingerprint is None:
            return match.group(0)
        separator = "&" if query else "?"
        return f'{match.group("attr")}="{route}{query}{separator}h={fingerprint}"'

    def redirect_location(self, path: str, headers) -> str | None:
        """Return the configured HTTPS public URL for plain-HTTP UI requests."""

        if self.configuration.get(
            "webui", "enforce_https", default=False
        ) is not True:
            return None
        public_url = str(
            self.configuration.get("webui", "public_url", default="") or ""
        ).strip().rstrip("/")
        if not public_url:
            return None
        parsed = urlsplit(public_url)
        if parsed.scheme.casefold() != "https" or not parsed.netloc:
            return None
        forwarded = str(headers.get("X-Forwarded-Proto", "") or "").casefold()
        if forwarded == "https":
            return None
        suffix = "/" if path in {"", "/"} else path
        return f"{public_url}{suffix}"
