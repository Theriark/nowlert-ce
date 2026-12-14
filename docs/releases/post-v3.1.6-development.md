# Nowlert CE development after v3.1.6

**Release candidate line: v27.0.0.** The `development` branch is tested as
`v27.0.0-rc.N` pre-release tags. The current release candidate is the latest
GitHub pre-release of `Theriark/nowlert-ce`; its exact version, source commit
and image digest are recorded in that pre-release and in the matching
documentation package, not in this note. A release candidate is not a stable
release: `src/version.py` reports `27.0.0`, the version the candidates are
released as, while the current stable release remains v3.1.6 and no stable
v27.0.0 tag or image alias exists. This note records what the `development`
branch contains beyond v3.1.6 so that administrators, testers and
documentation reviewers can tell current development behavior from the released
line. When v27.0.0 is released, its numbered release note and release checklist
replace this note as the current release material.

## Compatibility

- Database schema: **21**. v3.1.6 shipped schema 9; migrations 10 to 21 run
  automatically on first start of a development image: remove notices,
  destination filtering, independent routes and destination assignments,
  history housekeeping runs, account MFA and routing flow telemetry, Email
  Alerts foundation, email mailbox sharing, one-time MFA recovery codes,
  source receipt identity, clearing unapproved private-network
  destinations (an administrator re-approves them), Audit log indexes, and
  time indexes for housekeeping.
- Configuration model: **`platform_database_v1`**, unchanged.
- Persistent state path: **`/nowlert/state`**, unchanged.
- Schemas 20 and 21 add Audit log indexes and time indexes on the
  delivery, backup run and email history tables (housekeeping): about
  160-180 MB more at 900,000 audit events, built once during the upgrade in
  about 6-8 seconds (proportionally less on smaller logs). Allow for the
  space on the state volume and in recovery snapshots.
- A database migrated to schema 21 cannot be used by a v3.1.6 image. Take a
  verified recovery snapshot before upgrading a v3.1.6 installation and keep an
  off-host copy until acceptance passes.

## New since v3.1.6

### Inputs and integrations

- **Email Alerts**: Gmail, Microsoft 365 and IMAP mailbox connections
  (private or shared), deterministic rules grouped into groups, an Activity
  view, and routing of classified messages through Nowlert.
- New built-in integrations: Prometheus (Alertmanager), Checkmk, Semaphore,
  Sonarr, Radarr, Metabase and GitHub Actions, each with receiver tests and
  Event API token scopes.
- Documented and validated flows for Zabbix, Grafana, Portainer, Home
  Assistant, TrueNAS and UniFi Network/Protect/Drive, with controlled
  integration delivery validation.

### Destinations and presentation

- Destination types offered by the editor: Discord, Microsoft Teams, Slack,
  Email (outbound SMTP), Nowlert Mobile and generic webhook. MQTT and ntfy are
  no longer offered.
- **Message style** per destination: **Modern Card** or **Classic Card** for
  Microsoft Teams, Slack, Nowlert Mobile and generic webhook; Discord keeps its
  Components v2 option. Modern image cards exist for all integrations on
  Discord and Teams; Slack gained Classic and Modern cards; Teams gained
  Classic cards across integrations.
- **Nowlert Mobile** destination connected through a temporary connection code
  approved in the mobile app.
- Destination test sends a Nowlert-owned notification rendered in the
  destination's selected style.
- Discord card header: when an event carries no state of its own, the header
  badge shows the real severity (Debug, Notice, Not Classified) instead of a
  generic Information label; Information and its synonyms, and the Resolved,
  Critical and Warning buckets, are unchanged.

### WebUI

- Routing Flow with pulses and live metrics; Dashboard delivery graph.
- Filtering decoupled from routes; the **Integration behavior** panel under
  **Filtering** holds UniFi Protect device aliases, Home Assistant
  endpoint/component aliases and Redfish deduplication; trusted Dell iDRAC
  management clients moved into each destination's Dell iDRAC filter.
- Delivery history and Audit log pagination restored, with Audit log filters,
  range and sort applied on the server.
- **Security** page (account menu at the bottom of the sidebar): multi-factor
  authentication with an authenticator app and one-time recovery codes,
  password change and Event API tokens.
- Resilient browser sessions with in-place re-authentication; refreshed
  translation source for the sidebar titles.
- The Notices feature was removed.
- Fixes in the Preview dialog, Users, IMAP mailboxes and Email Alerts rules
  (pull requests 619 and 620, documented in 621): the Preview dialog's assigned
  routes drawer shows its **Done** button and keeps the Active/Disabled badge
  in its own column; the Users list and counts update immediately after create,
  enable/disable and delete; an IMAP mailbox's name and visibility save without
  a folder scan and a blank username keeps the stored one; the Email Alerts
  rules table becomes stacked cards at 900 px and narrower.
- Dashboard chart, sign-in, layout and Security page changes (pull requests 651
  to 658): the Dashboard delivery chart shows deliveries per period of the
  chosen range (per minute to per month) as stacked Delivered/Retry/Failed
  columns with readable axes, instead of a running total; signing in no longer
  stalls on **Connecting…** or shows **Some workspace data could not be
  loaded**; layout fixes for 13-inch laptops and narrow windows (scrolling
  sidebar, pinned table actions, visible dialog buttons, no overlapping text)
  and clearer wording; the duplicate **Restart Nowlert** button on the Security
  page is removed (the account menu keeps it); the Users page **Recent
  activity** lists sign-ins and account changes; the Event API token **Allowed
  integrations** list takes a plain click per integration.
- Fixes in permissions, validation and messages (pull requests 670 and 671):
  the application reports version 27.0.0; regular users see Regional settings
  and Integration behavior read-only instead of Save and Edit controls that
  failed; **Send test** is limited to a destination's owner and administrators;
  a webhook URL must be a complete `https://` address; route names are unique
  across accounts, ignoring case; a wrong current password says "The current
  password is not correct." on the field; the Preview dialog explains a
  destination without routes; editing a backup destination clears its old
  **Last test** time.
- Fixes in destination URLs, route names, links and health cards (pull
  request 672): Discord,
  Microsoft Teams and Slack URLs are validated like the Generic webhook URL;
  route names are unique for every writer, built-in routes of a later account
  get numbered names such as "Checkmk HTTP (2)" and older duplicates are
  renamed at start-up; a `/#routing-flow` link opens Routing Flow after a full
  page load; the language list shows English and Português once; the Updates
  card shows its green tick only after a successful check; Audit log trends are
  coloured by good or bad news; Scheduled backups show only the day field that
  applies.
- Fixes in sign-in messages, Delivery history, Email Alerts and layout (pull
  requests 675 and 676): sign-in and account errors read as sentences that say
  what to do; the Delivery history severity filter groups equivalent words
  (Information also finds Info and Informational) and keeps each event's own
  word; the Email Alerts cards count enabled rules per classification and
  enabling or disabling a rule, group or mailbox confirms it; the token dialog
  is titled "Event API token: NAME" and **Remove** appears only with a profile
  picture; the Dell iDRAC logo sits on a light tile in Routing Flow; a sidebar
  label that does not fit wraps instead of being cut off; Backup destinations
  become cards at 900 px and narrower; leaving Email Alerts drops `?emailTab=`;
  the destination URL error ends with one full stop; the route picker names
  each route's owner ("Owner: you"); creating a user shows a confirmation; the
  Security page token section is always headed **Event API tokens**; `PUT
  /api/v2/integration-settings/{xo,zabbix}` refuses `show_ids: true`.
- Full interface translation (pull requests 679 to 684): every
  page, dialog, message and error is translated into all twenty interface
  languages, with whole singular and plural sentences for counts; changing the
  language keeps the saved timezone; the delivery health check names the
  failing destinations and reports other accounts' private failures to
  administrators separately; sentences no longer insert English words, Audit
  log action labels are translated (the action code stays under each label),
  and the Users table shows the role as Administrator or User. With a backup
  target selected and the schedule off, the backup health check reads
  "scheduled backups to NAME are disabled" (pull request 686).
- Translation of status values and server messages (pull request 687): status
  values, Audit log resources and actions, Filtering field labels and server
  messages are translated (an untranslated server message falls back to a
  translated general message); counters, ages and weekday names too; health
  check details show one part per line; and a test renders every main page in
  Portuguese.
- Modern Card image errors (pull request 688): a failed destination test
  shows a readable, translated message instead of the error code.
- Translation of delivery errors, Audit log labels and health checks (pull
  request 689): the user's own data (names, titles, subjects) was marked when
  it arrived from the API so that the page's in-place translation left it alone
  (replaced by opt-in translation in pull request 693); delivery error texts
  and codes, underscore Audit log labels, the health check's "more
  destinations" and deleted-destination lines and backup kinds are translated;
  long badges wrap; the page test uses user data named like interface words.
- Fixes found by checking the interface in five languages: Email
  Alerts conditions read as whole translated sentences with the user's value
  as typed, and the file pickers show their own button and "No file chosen"
  text in the interface language instead of the browser's (pull request
  690); the file picker fits the Backups import box (pull request 691);
  buttons, tabs, badges and Audit log figures no longer overlap or get cut in
  longer languages (pull request 690); a platform settings change in the
  Audit log is named ("Regional settings") with its ID under the name (pull
  request 692).
- Opt-in translation (pull request 693): translation
  is opt-in. The page arrives with the catalogue of the installation's
  language, and only interface text is translated: the static page text marked
  `data-i18n` (with the attributes in `data-i18n-attrs`), the strings the
  scripts pass to `t()`, the markup they pass to `tHtml()` and the CSS content
  labels of narrow tables, so the user's own data is shown exactly as typed
  everywhere and no invisible mark is added to it any more. Saving another
  language reloads the page in it. Server messages, configuration validation
  errors included, are shown translated or replaced by a translated general
  message.
- Destination cards in other languages (pull request 694): the status and
  sharing chips follow the destination record again (after the opt-in
  translation change they showed Disabled and Private in every other language
  than English, and the toggle could disable an enabled destination); no logic
  reads state from shown text any more, and tests toggle a destination in
  German and Greek.
- Fixes in filter values and remaining English labels (pull request 695):
  filter values, hosts, events and custom source IDs are shown as typed; the
  remaining English labels (Delivery history filters, Filtering fields and
  operators, Routing Flow filter groups, the sources of the route editor that
  pull request 713 later removed, import preview messages) are translated; long
  Greek badges fit; the duplicate destination name check follows the server's
  rule.
- Backups (pull request 696): **Download safe JSON** saves its file again; a
  test fails on any call to a function no WebUI script defines.
- Routing Flow filter rules and import preview messages (pull request 697):
  Routing Flow filter rules are written from the structured rules and
  translated; import preview messages keep the item they name; Audit log
  details translate the delivery error; a missing delivery source reads as
  "Unknown".
- Fixes in Routing Flow, Send test, Slack URLs and the legacy Routes view
  (pull requests 698 to 713):
  - Routing Flow no longer stops drawing on a filter saved before per-rule
    policies, and shows custom source IDs as typed; health check details are
    drawn from the new structured `detail_parts`, so a name holding "; "
    stays whole (pull requests 698 and 699).
  - **Send test** shows **Sending…** while it waits; the Audit log health
    cards load the current checks each time the page opens and have a **Run
    checks** button; the Dashboard Storage line and summary pills wrap in
    German and Greek (pull requests 700 and 705).
  - Import preview warnings are translated templates; a Slack webhook URL
    outside `hooks.slack.com` and `hooks.slack-gov.com` is refused when the
    destination is saved; the Routing Flow API sends filter rules only as
    `policy_rules` (pull request 702).
  - The hidden legacy Routes view and its route form are removed; routes are
    assigned in **Destinations → Manage routes** (pull request 713).
  - Continuous Integration lints the WebUI scripts with ESLint, which fails
    on undefined names and bare `location`/`history` use (pull requests 701,
    704, 707 and 711).

### Security

- **Data tools export** (pull requests 698 and 702): webhook header values
  and `body_template` are no longer exported, every destination's settings
  pass through the credential redactor and the redacted paths are listed in
  `settings_redacted`; the import lists them for re-entry and imports the
  destination disabled.
- **Private-network destinations** (pull requests 703, 706, 708 to 710, 712 and
  713): only an administrator may turn `allow_private_network` on, on create
  and on update; database migration 19 turns it off on destinations whose owner
  is not an administrator. A WebUI editor save keeps the API-only webhook
  settings and an administrator's approval on webhook and email destinations.
  The approval covers one target: when an owner who is not an administrator
  sends the webhook URL or changes the SMTP server, port or security, it is
  withdrawn, the response carries a notice that the WebUI shows translated, and
  the audit log records it. An administrator approves or withdraws it on any
  webhook or email destination with
  `PUT /api/v2/destinations/{id}/private-network`, sending back the
  `expected_target` (`host:port`) read with `GET`; a target changed in between
  answers 409. See [platform API](../platform-api.md).

### Operations

- Scheduled housekeeping of Delivery history, Audit log and backup-run records.
- Health checks warn about mailboxes that cannot synchronize or repeated
  mailbox synchronization failures, and report the selected backup target and
  schedule instead of "External backup disabled".
- Backup listing of NAS targets without scanning archive contents; the Mobile
  coordination lock is excluded from backups.
- Concurrent SMTP routing and bounded concurrent destination delivery.
- Faster pages: read requests share one database connection and the
  Destinations list builds its route list once; Filtering, Routing Flow and
  Destinations open two to three times faster, backups and the Audit log in
  well under a second. Repeated empty mailbox checks no longer fill the
  Audit log.
- Runtime libraries updated after the Datadog Code Security scan of
  `development`: Pillow 13.0.0, certifi 2026.10.23, ddtrace 4.17.0 and
  opentelemetry-api 1.45.2.

## Documentation state

- Live captures of this development interface are packaged under
  `docs/images/v27.0.0-rc.1/`: screenshots first taken on 21 to 23 October 2026
  from a development deployment with dedicated test accounts and test data, at
  1440, 768 and 390 pixel widths, listed in [the folder
  index](../images/v27.0.0-rc.1/README.md) and embedded in the [WebUI
  guide](../webui.md). Nowlert CE is a desktop web application: the repository
  README and the Docker Hub README Preview show the 1440 px Dashboard, Routing
  Flow, Destinations and sign-in captures, and the 768 and 390 px captures are
  secondary examples of the responsive layout in a narrow browser window, not
  the separate Nowlert Mobile app. Captures whose page changed were replaced:
  eight on 12 November 2026 (the four Dashboard captures, Users, both Security
  captures and Filtering), the 1440 px Dashboard and Routing Flow captures on
  27 November 2026, and on 28 November 2026, from Development builds of version
  27.0.0 signed in as the neutral test administrator `nowlert-admin`, the
  Settings and Audit log captures and then nine more after the sign-in,
  Delivery history and Email Alerts fixes of pull requests 675 and 676 (the
  three Routing Flow captures, the 1440 and 768 px Email Alerts rules captures,
  both Security captures and the Synology- and Zabbix-filtered Delivery history
  captures), and in the evening the Users capture after its Role column and
  Recent activity labels changed (pull request 685). On 13 December 2026 the
  captures were retaken with neutral sample data, signed in as the sample
  administrator `ana.ribeiro` and the sample regular user `joao.santos`, and
  without the masks that earlier covered account names, owner chips,
  destination names and channel labels. The folder index records
  the date of every file and, where it was recorded, the Development build and
  account. The v3.1.0 set is historical; the v2.5.2 and v1.9.6 captures show
  the retired product name and remain outdated.
- The version is already 27.0.0. Before v27.0.0 is released it still needs:
  a numbered release note and release checklist, independent visual review of
  those captures, and the normal Development -> Stage -> Release CE path
  (the **Promote CE to Stage** and **Release CE** workflows,
  `.github/workflows/promote-stage.yml` and `.github/workflows/release.yml`)
  described in [deployment](../deployment.md).

See the [WebUI guide](../webui.md), the
[integration setup index](../integrations/README.md) and the
[technical use-case guides](../guides/README.md) for current steps.
