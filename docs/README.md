# Nowlert CE documentation

This directory contains current operator/developer guidance plus historical
release records.

## Current documentation

These guides describe Nowlert CE 27.0.0, which uses database schema 21. The
older v3.1.6 image has an older WebUI and lacks Email Alerts, Nowlert Mobile,
multi-factor authentication and more;
[changes after v3.1.6](releases/post-v3.1.6-development.md) lists the
differences.

| Guide | Purpose |
|---|---|
| [Current configuration model](current-configuration-model.md) | What belongs in `config.yaml` versus database-authoritative platform state |
| [Deployment](deployment.md) | Docker/Compose operation, image versions, upgrade and rollback |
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
| [Security hardening](security-hardening.md) | Dependency, container, error-message and image scan controls |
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

Nowlert CE 27.0.0:

- [Changes after v3.1.6](releases/post-v3.1.6-development.md): what
  Nowlert CE 27.0.0 adds beyond v3.1.6.

Previous release (release history):

- [v3.1.6 release notes](releases/v3.1.6.md)
- [v3.1.6 release checklist](releases/validation/v3.1.6-release-checklist.md)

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

Current captures of the WebUI live under
[`images/v27.0.0-rc.1/`](images/v27.0.0-rc.1/README.md) (the folder keeps the
name of the first release candidate). They show sample accounts and sample
data at 1440, 768 and 390 pixel widths. One capture, the regular account's
Security page, was generated from sample data instead of a live session; the
[capture index](images/v27.0.0-rc.1/README.md) names it. Account names, owner chips,
record identifiers, destination names, channel labels and sample host names
are neutral sample data and are shown as they are (an owner name that belongs
to a person is masked); an e-mail address, a private host name or another
private value is masked as described in the [screenshot privacy
policy](guides/screenshot-privacy.md). Captures
whose page changed were replaced, so each one shows its page as it looks in the
current interface. File names follow
`<page>-<state>-<role>-<width>.png`; the folder index lists every file with
what it shows, the account role and the viewport width. A mailbox identity, a
personal name or a private address is masked where a capture would show it,
and the Email Alerts Activity tab, which shows fetched message subjects, is
not captured. The
[WebUI guide](webui.md) embeds these captures. Nowlert CE is a desktop web
application, so the Preview of the repository README and the Docker Hub README
shows the 1440 px Dashboard, Routing Flow, Destinations and sign-in captures at
full width. The 768 and 390 px captures are secondary examples of the
responsive layout in a narrow browser window; they do not show the Nowlert
Mobile app, which is a separate product (see
[Nowlert Mobile](integrations/nowlert-mobile.md)).

The other rasters under `images/` illustrate the setup guides that embed them.
The [image inventory](images/INVENTORY.md) records whether each one shows the
current interface or release history; the release-history captures are listed
below.

## Historical screenshots

The captures below show earlier interfaces. They are kept as history only;
no current document uses them to illustrate the current WebUI.

Historical v3.1.0 screenshots live under `images/` as versioned examples of
the v3.1.0 interface. They do not describe the current interface and are
no longer embedded by the README or the WebUI guide:

- `v3.1.0-dashboard.png`
- `v3.1.0-delivery-history.png`
- `v3.1.0-discord-xen-orchestra.png`
- `v3.1.0-teams-xen-orchestra.png`

The last three (the Delivery History page and the Discord and Microsoft Teams
Xen Orchestra cards) were withdrawn on 22 October 2026 because they still
showed deployment labels and were restored on 2 November 2026 with those
labels masked; the [image inventory](images/INVENTORY.md)
lists them. The two Xen Orchestra cards are embedded by the
Xen Orchestra guides as historical examples.

`v3.1.0-destinations.png` and `v3.1.0-routing-flow.png` were withdrawn on
15 December 2026: their blur-masked destination names stayed guessable; the
[image inventory](images/INVENTORY.md) lists them.

`v3.1.0-discord-idrac.png` and `v3.1.0-discord-unifi.png` are further v3.1.0
captures that current guides do not embed.

The older v2.5.2 and v1.9.6 captures, which predate the Nowlert name, and
the October 2026 hardware-lab captures under `images/historical/` were
removed on 13 December 2026; the
[image inventory](images/INVENTORY.md) lists them.

## Screenshot rules

Additional packaged screenshots may be referenced by individual practical
guides when they accurately demonstrate an existing integration/destination
presentation. Their validation dates are historical observations, not claims
about the current build.

Every raster under `images/` has a row in the
[image inventory](images/INVENTORY.md) that records its status and whether it
contains masks; removed images are listed there too. The masking rules are in
the [screenshot privacy policy](guides/screenshot-privacy.md).
`tests/test_screenshot_privacy_inventory.py` fails when a raster is missing
from that inventory or carries EXIF or author metadata.

Capture replacement images show sample accounts and sample data in the
current interface. Never publish captures that show passwords, destination URLs,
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
