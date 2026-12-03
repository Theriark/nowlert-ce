"""Gate 2 docs (3 Dec 2026): the code facts behind H-2, H-3, H-4 and M-4.

Each test pins the behaviour the corrected documentation now describes, so
the documentation and the code cannot drift apart again.
"""

from __future__ import annotations

from email.message import EmailMessage
from types import SimpleNamespace

import pytest

from dispatcher import Dispatcher
from integrations.catalog import integration
from models import Notification
from storage.routes import RouteStore
from test_application_alerts import install, payload
from test_portainer_webhook import RunningServer, request


def test_h2_radarr_events_need_a_radarr_scoped_token_in_the_header():
    # docs/radarr.md: the token goes in X-Nowlert-Token; without it the
    # token-scoped endpoint answers 401.
    install()
    with RunningServer() as server:
        server.server.api.platform = object()
        server.server.api.authorize_source = lambda headers, source, remote: (
            source == "radarr" and headers.get("X-Nowlert-Token") == "radarr-token"
        )
        body = payload("radarr")
        assert request(server.port, "/radarr/events", body, {"Content-Type": "application/json"}) == 401
        assert request(server.port, "/radarr/events", body, {
            "Content-Type": "application/json", "X-Nowlert-Token": "radarr-token",
        }) == 204


def _semaphore_mail(sender, recipient):
    message = EmailMessage()
    message["From"] = sender
    message["To"] = recipient
    message["Subject"] = "Task failed"
    message.set_content("Task 42 with template 'Infrastructure apply' has failed!")
    return message


def test_h3_semaphore_mail_is_recognised_only_with_semaphore_in_an_address():
    # docs/semaphore.md: an arbitrary recipient such as alerts@example.com is
    # not enough; "semaphore" must appear in From, To or Cc.
    assert Dispatcher().parse(_semaphore_mail("automation@example.com", "alerts@example.com")).source == "generic"
    assert Dispatcher().parse(_semaphore_mail("automation@example.com", "semaphore@nowlert.local")).source == "semaphore"
    assert Dispatcher().parse(_semaphore_mail("semaphore@example.com", "alerts@example.com")).source == "semaphore"


def _route(source, input_type=""):
    # RouteStore.matches reads only the route's source and input type.
    return SimpleNamespace(source=source, input_type=input_type, filters={})


@pytest.mark.parametrize("source", ["synology", "grafana", "dell_idrac"])
def test_h4_fallback_route_never_matches_a_catalogued_integration(source):
    # docs/synology.md, docs/platform-routing.md: a "*" route does not catch
    # a named integration whose own route is missing.
    notification = Notification(source=source, title="t", body="b")
    assert integration(source) is not None
    assert RouteStore.matches(_route("*"), notification) is False
    assert RouteStore.matches(_route(source), notification) is True


def test_h4_fallback_route_matches_an_unnamed_source():
    notification = Notification(source="my-custom-tool", title="t", body="b")
    assert integration("my-custom-tool") is None
    assert RouteStore.matches(_route("*"), notification) is True


@pytest.mark.parametrize(
    "source",
    ["grafana", "dell_idrac", "hpe_ilo", "proxmox", "supermicro", "unifi_drive"],
)
def test_m4_integrations_documented_without_smtp_have_no_smtp_input(source):
    # The integration pages no longer offer an SMTP/email path for these.
    item = integration(source)
    assert item is not None
    assert "smtp" not in tuple(item.get("inputs") or ())


def test_m4_smtp_mail_does_not_match_an_http_or_redfish_route():
    # Mail for such an integration matches neither its HTTP/Redfish route nor
    # a fallback, so an SMTP path would not deliver.
    for source, route_input in (("grafana", "http"), ("dell_idrac", "redfish")):
        mail = Notification(source=source, title="t", body="b", metadata={"_input_type": "smtp"})
        assert RouteStore.matches(_route(source, route_input), mail) is False
        assert RouteStore.matches(_route("*"), mail) is False


# Gate 2 retest (NEW-1, NEW-2, route names): the documentation states what
# the code does, in every place the retest found.

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _flat(relative):
    return " ".join((ROOT / relative).read_text(encoding="utf-8").split())


@pytest.mark.parametrize(
    "relative, wrong",
    [
        ("README.md", "unless that is the only matching path"),
        ("README.md", "Nowlert may then evaluate an enabled Fallback HTTP route"),
        ("docs/guides/xen-orchestra-to-discord.md", "unless no dedicated route matches"),
    ],
)
def test_new2_docs_no_longer_promise_a_fallback_for_catalogued_integrations(relative, wrong):
    text = _flat(relative)
    assert wrong not in text
    assert "never match" in text


def test_new1_docs_say_routes_carry_no_filters():
    routing = _flat("docs/platform-routing.md")
    inputs = _flat("docs/integrations-and-inputs.md")
    assert "Route filter criteria can still be set through the routes API" not in routing
    assert "can be set only through the routes API" not in inputs
    assert "Routes carry no filter criteria" in routing
    assert "refuses a non-empty `filters` object with 400" in routing


def test_documented_builtin_route_names_match_the_code():
    from integrations.catalog import route_options

    names = set()
    for option in route_options():
        integration_name, input_name = option["integration_name"], option["input_name"]
        names.add(integration_name if integration_name == input_name else f"{integration_name} {input_name}")
    text = (ROOT / "docs" / "integrations-and-inputs.md").read_text(encoding="utf-8")
    block = text.split("## Route choices", 1)[1].split("```text", 1)[1].split("```", 1)[0]
    documented = [line.strip() for line in block.splitlines() if line.strip()]
    assert documented
    for name in documented:
        assert name in names, name


def test_final_retest_fallback_list_and_routes_paths():
    # Gate 2 final retest F-1, F-2: filters belong to destinations, and the
    # route update path carries the route id.
    inputs = _flat("docs/integrations-and-inputs.md")
    api = _flat("docs/platform-api.md")
    assert "2. apply their filters;" not in inputs
    assert "apply each matched destination's filters" in inputs
    assert "`POST`/`PATCH /api/v2/routes`" not in api
    assert "`PATCH /api/v2/routes/{id}` answer 400" in api


@pytest.mark.parametrize(
    "relative",
    ["docs/deployment.md", "docs/guides/gmail-email-alerts.md", "docs/guides/microsoft-email-alerts.md"],
)
def test_g76_docs_say_mailbox_secret_files_are_read_at_start(relative):
    # Knowledge-pack review G-76: the files are read once at start
    # (api/platform.py builds MailboxConnectionService with
    # email_oauth_applications() at construction), so a fix needs a restart.
    text = _flat(relative)
    assert "only when" in text and "starts" in text
    assert "credential_file_unreadable" in text


def test_g75_docs_readme_matches_the_capture_index():
    readme = _flat("docs/README.md")
    index = (ROOT / "docs" / "images" / "v27.0.0-rc.1" / "README.md").read_text(encoding="utf-8")
    table = index.split("| File | Page / state |", 1)[1].split("\n\n", 1)[0]
    rows = [line for line in table.splitlines()[2:] if line.startswith("|")]
    replaced = sum(1 for line in rows if "replaced" in line.split("|")[5])
    assert f"replaced later: {replaced} of the {len(rows)} files" in readme
    assert "Audit log capture of 3 December 2026 is a crew administrator's" in readme
