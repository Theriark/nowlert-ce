# Nowlert CE documentation

This directory contains current operator/developer guidance plus historical
release records.

## Current documentation

Use these guides for the current v3.1.6 release line and for the development
build that follows it. v3.1.6 is the last stable release. The development
build is the v27.0.0 release-candidate line (`v27.0.0-rc.N` pre-release tags,
not a stable release); it reports application version 27.0.0 and already
differs from the v3.1.6 release (database schema 21, Email Alerts, Nowlert
Mobile, multi-factor authentication and more).
[Development after v3.1.6](releases/post-v3.1.6-development.md) lists those
differences.

| Guide | Purpose |
|---|---|
| [Current configuration model](current-configuration-model.md) | What belongs in `config.yaml` versus database-authoritative platform state |
| [Deployment](deployment.md) | Docker/Compose operation, immutable promotion flow, upgrade and rollback |
| [WebUI](webui.md) | Current pages, permissions, route assignment, Email Alerts, history, security, users and backups |
| [Integrations and inputs](integrations-and-inputs.md) | Built-in integration catalogue and SMTP/HTTP/Redfish/Email Alerts input model |
| [Integration setup index](integrations/README.md) | Stable index for product-specific setup notes, including Email Alerts and Nowlert Mobile |
| [Nowlert Mobile](integrations/nowlert-mobile.md) | Connecting the mobile app as a destination |
| [Technical use-case guides](guides/README.md) | Practical end-to-end SMTP/HTTP/Redfish/Email Alerts flows to real destinations |
| [Platform routing](platform-routing.md) | Tokens, destinations, routes, fallback behavior, delivery and audit rules |
| [Platform outputs](platform-outputs.md) | Destination adapters and safe output contracts |
| [Platform API](platform-api.md) | `/api/v2` authentication, endpoints, CSRF and event ingestion |
| [Platform state](platform-state.md) | SQLite schema, local accounts, secrets, backup layout and recovery |
| [Data portability](data-portability.md) | Credential-free export/import, private backups, restore and deletion |
| [SMTP security](smtp-security.md) | STARTTLS, SMTP AUTH and trusted-network boundaries |
| [Security hardening](security-hardening.md) | Dependency, container, error-message and exact-candidate scan controls |
| [Presentation contract](presentation-contract.md) | Normalized notification presentation rules |
| [Roadmap](roadmap.md) | Shipped milestones and current maintenance priorities |

## Integration guides

Integration-specific setup is indexed under [`integrations/`](integrations/).
The existing product-specific guide files remain at their established top-level
`docs/` paths so historical and inbound links continue to work.

The built-in catalogue is authoritative for which normalized inputs are
available to each integration. A guide may contain product-specific endpoint or
payload examples, but routing always uses the shared integration + input model.

## Practical use-case guides

The [`guides/`](guides/) collection contains current end-to-end operator flows,
including Xen Orchestra to Discord/Teams, direct homelab SMTP ingestion, Dell
iDRAC/Redfish routing, Zabbix, Grafana, Prometheus, Checkmk, UniFi, Portainer,
Home Assistant, TrueNAS, native application notifications and Gmail/Microsoft
365 Email Alerts.

## Release documentation

Current release material:

- [v3.1.6 release notes](releases/v3.1.6.md)
- [v3.1.6 release checklist](releases/validation/v3.1.6-release-checklist.md)
- [Development after v3.1.6](releases/post-v3.1.6-development.md): what the
  `development` branch adds beyond v3.1.6 as the v27.0.0 release-candidate
  line; no stable v27.0.0 release exists yet.

Historical notes under `releases/` and historical acceptance and release checklists are
version snapshots. They are intentionally preserved even when a newer release
changes current documentation. The
[v2.3.3 to v2.5.2 implementation sequence](version-history-2.3.3-to-2.5.2.md)
records, commit by commit, how the database-authoritative model replaced the
unified YAML model between those releases.

Release checklists are grouped in the [validation archive](releases/validation/README.md)
to keep the operator documentation easy to browse. They record release validation;
they do not enable integrations or change runtime behavior.

## Screenshots

Current captures of the development WebUI live under
[`images/v27.0.0-rc.1/`](images/v27.0.0-rc.1/README.md) (the folder keeps the
name of the first release candidate). They were taken on a development
installation with sample accounts and sample data at 1440, 768 and 390 pixel
widths; the [capture index](images/v27.0.0-rc.1/README.md) notes the few that
are rendered from neutral sample data instead. Account names, owner chips,
record identifiers, destination names and channel labels are neutral sample
data and are shown as they are; an e-mail address, a host name or another
private value is masked. Captures
whose page changed were replaced, so each one shows its page as it looks in the
current development build. File names follow
`<page>-<state>-<role>-<width>.png`; the folder index lists every file with
what it shows, the account role and the viewport width. Pages that would show a
mailbox identity, personal names or a private address are not captured. The
[WebUI guide](webui.md) embeds these captures. Nowlert CE is a desktop web
application, so the Preview of the repository README and the Docker Hub README
shows the 1440 px Dashboard, Routing Flow, Destinations and sign-in captures at
full width. The 768 and 390 px captures are secondary examples of the
responsive layout in a narrow browser window; they do not show the Nowlert
Mobile app, which is a separate product (see the [screenshot privacy
policy](guides/screenshot-privacy.md)).

Every other raster under `images/` that shows the Nowlert WebUI or a delivered
card is an older capture and is labeled as such where it is used.

## Historical screenshots

The captures below show earlier interfaces. They are kept as history only;
no current document uses them to illustrate the current WebUI.

Historical v3.1.0 screenshots live under `images/` as versioned examples of
the v3.1.0 interface. They do not describe the current development UI and are
no longer embedded by the README or the WebUI guide:

- `v3.1.0-dashboard.png`
- `v3.1.0-delivery-history.png`
- `v3.1.0-discord-xen-orchestra.png`
- `v3.1.0-teams-xen-orchestra.png`

The last three (the Delivery History page and the Discord and Microsoft Teams
Xen Orchestra cards) were withdrawn on 22 October 2026 because they still
showed deployment labels and were restored on 2 November 2026 with those
labels masked; the [screenshot policy](guides/screenshot-privacy.md)
lists them. The two Xen Orchestra cards are embedded by the
Xen Orchestra guides as historical examples.

`v3.1.0-destinations.png` and `v3.1.0-routing-flow.png` were withdrawn on
15 December 2026: their blur-masked destination names stayed guessable; the
[screenshot policy](guides/screenshot-privacy.md) lists them.

`v3.1.0-discord-idrac.png` and `v3.1.0-discord-unifi.png` are further v3.1.0
captures that current guides do not embed.

The older v2.5.2 and v1.9.6 captures, which predate the Nowlert name, and
the October 2026 hardware-lab captures under `images/historical/` were
removed on 13 December 2026; the
[screenshot privacy review](guides/screenshot-privacy.md) lists them.

## Screenshot rules

Additional packaged screenshots may be referenced by individual practical
guides when they accurately demonstrate an existing integration/destination
presentation. Their validation dates are historical observations, not claims
about the current build.

Every raster under `images/` has a row in the
[screenshot privacy policy](guides/screenshot-privacy.md) that records its
status and whether private values in it are masked; captures that showed
private details were withdrawn from the checkout and are listed there.
`tests/test_screenshot_privacy_inventory.py` fails when a raster is missing
from that inventory or carries EXIF or author metadata.

Capture replacement images show sample accounts and sample data in the
current development UI. Never publish captures that show passwords, destination URLs,
API tokens, setup tokens, private hostnames, email addresses, or other
secret/personal material. See the
[screenshot policy](guides/screenshot-privacy.md).

## Documentation validation

Run:

```bash
python tools/validate_current_documentation.py
python -m pytest -q tests/test_comprehensive_readme.py \
  tests/test_current_documentation_contract.py \
  tests/test_screenshot_privacy_inventory.py \
  tests/test_v252_documentation_refresh.py \
  tests/test_v310_release_docs.py \
  tests/test_v311_release_docs.py \
  tests/test_v316_release_docs.py
```

Before tagging, verify release metadata, runtime version and Compose defaults
against the accepted release candidate. Label development-only behavior and
historical screenshots separately; documentation checks do not approve a release.
