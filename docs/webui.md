# WebUI

Current Nowlert packages a responsive, dependency-free management interface in
the application image. The browser uses the authenticated same-origin
`/api/v2` contract and never needs direct access to SQLite or secret files.

This guide describes the Nowlert CE 27.0.0 web interface. For what changed
since v3.1.6, see [changes after v3.1.6](releases/post-v3.1.6-development.md).
The screenshots under `images/v27.0.0-rc.1/` show sample accounts and sample
data. One capture, the regular account's Security page, was generated from
sample data instead of a live session (see the [folder
index](images/v27.0.0-rc.1/README.md)). The desktop (1440 px) captures are the
reference views of each page; the [narrow browser
windows](#narrow-browser-windows) section shows the responsive layout at 768
and 390 px. Each file name ends with the account role and the viewport width
in pixels, and [the folder index](images/v27.0.0-rc.1/README.md) describes
every capture. Older captures are listed as history in the [documentation
index](README.md#historical-screenshots); this guide no longer embeds them.

## Activation

```yaml
http:
  enabled: true
  host: 0.0.0.0
  port: 8080

api:
  enabled: true

platform:
  enabled: true
  state_dir: /nowlert/state
  configuration_model: platform_database_v1
  secure_cookies: false

webui:
  enabled: true
  public_url: ""
  enforce_https: false
```

On an empty platform database, container output includes a short-lived,
single-use setup token. Open the WebUI and use it to choose the first
administrator username and password. No default account exists.

![Sign in page (signed out, 1440 px)](images/v27.0.0-rc.1/sign-in-empty-signed-out-1440.png)

Use direct HTTP only on a trusted private network. Public or otherwise
untrusted deployments should terminate TLS at a trusted reverse proxy and set:

```yaml
platform:
  secure_cookies: true

webui:
  public_url: "https://nowlert.example.com"
  enforce_https: true
```

## Navigation

The sidebar offers **Dashboard**, **Routing Flow**, **Destinations**,
**Filtering**, **Email Alerts** (expanding to **Rules**, **Groups**,
**Mailboxes** and **Activity**), **Delivery history** and **Settings** to every
signed-in user. **Audit log**, **Backups** and **Users** are shown to
administrators only. The account chip at the bottom of the sidebar (your name
and role) opens the account menu with **Security** and **Sign out**; for
administrators it also offers **Restart Nowlert**, which opens a confirmation.
The confirmation names the instance from the server's
`NOWLERT_DEPLOYMENT_ENVIRONMENT` setting: `development`, `stage` or
`production` (or `dev`, `stg`, `staging`, `prod`) is shown as **CE
Development**, **CE Stage** or **CE Production**, and **This instance** is
shown when the variable is unset or has another value. The same setting also
decides whether Nowlert Mobile pairing is available: a value that is set but
not one of these names turns it off, and `development` or `stage` needs
`NOWLERT_MOBILE_ORIGIN` (see
[Nowlert Mobile](integrations/nowlert-mobile.md#administrator-reference)).
After a restart, and
after a restore, the page shows **Restarting…** and reloads by itself once
Nowlert answers again from its new start, so it never reloads into a proxy
error page; if Nowlert has not answered after two minutes, it says so and
offers **Reload**.
There is no separate restart button in the page header.

There is no separate Sources, Routes, Inputs, API access, Updates or Data tools
page: those functions live inside the pages described below. There is no
Routes page by design: routes are managed in **Destinations** > **Manage
routes**.

### What a regular user can change

Accounts are either administrators or regular users. A regular user sees the
pages above but can change only their own resources:

- their own destinations, routes, filters, Email Alerts mailboxes, groups and
  rules, Event API tokens, password, multi-factor authentication and profile
  picture;
- shared destinations of other accounts can be selected for routes and
  previewed, but not edited, deleted or sent a test delivery (**Send test** is
  offered only to the owner and to administrators);
- **Settings** shows the regional settings read-only, with the note "Only an
  administrator can change the regional settings."; Updates and Housekeeping
  are hidden;
- **Integration behavior** under **Filtering** is read-only: each card says
  "Only an administrator can change this." instead of offering **Edit**.

The server enforces the same limits: a regular user's attempt to save
administrator-only settings is refused with 403.

**Delivery history** follows the destination: a regular user sees the
attempts to their own destinations and every attempt to a shared destination,
including deliveries matched by routes that other accounts own (see Delivery
history below).

### Dashboard

The Dashboard combines the operational state that is most useful during normal
administration:

- a **Live** refresh indicator and the time range selector in the page
  header;
- metric cards for **Integrations** (used by active routes),
  **Destinations** (enabled destinations), **Routes** (enabled routing rules),
  **Success Rate** and **Failures** for the selected range, the last two with
  a change against the previous window;
- **Delivery Performance**: deliveries per period for the selected range,
  with the Delivered, Failed and Retry counts, the success rate and the total
  attempts;
- **Recent Activity**: the latest delivery events, with **View all** leading
  to Delivery history;
- **Top Integrations** and **Top Destinations**;
- **System Health** with the Nowlert health checks and a **Details** link.
  Until the current checks load, the Storage line shows the last run saved in
  the browser with a note giving its time, and no status; and
- a **Workspace Summary** (API tokens, active filters, shared destinations,
  audit issues) below the panels.

The Integration → Route → Destination topology is no longer drawn on the
Dashboard; it lives on the Routing Flow page.

The delivery chart shows how many deliveries happened in each period of the
range chosen in the Dashboard header, as stacked columns: Delivered (green) at
the bottom, then Retry (yellow) and Failed (red). The period follows the range:
per minute for the last 10 minutes, per 5 minutes for the last hour, per hour
for the last 24 hours, per day for the last month and per month for the last
year; the axis title says which (for example **Deliveries per hour**).
Hovering a column shows its period and its delivered, failed and retry counts;
a range without deliveries says **No deliveries in this period**. The columns
pulse with a soft glow and are revealed when the Dashboard is entered or the
data changes; reduced-motion preferences turn both off. The chart is drawn at
the width of its card, so its labels stay readable at every window size.

![Dashboard (administrator, 1440 px)](images/v27.0.0-rc.1/dashboard-live-admin-1440.png)

A regular account sees the same Dashboard with the shorter sidebar (no Audit
log, Backups or Users entries) and the **User** role label on the profile chip:

![Dashboard (regular user, 1440 px)](images/v27.0.0-rc.1/dashboard-live-user-1440.png)

### Routing Flow

Routing Flow shows the active integration, filter, and destination topology
with live metrics. Its card highlight follows route type: direct paths pulse
yellow, filtered paths pulse grey, and endpoints shared by both use a split
yellow/grey pulse. Source receipts are counted independently of fan-out, so one
received event that reaches several destinations is still one source receipt.
Fallback routes are named by their input, for example **Fallback (HTTP)**. At
640 px and narrower Routing Flow is a list grouped under **Integration
routes**, **Active filters** and **Destinations**, without the zoom controls.
Whenever its panel is too narrow for the table (with the sidebar shown, up
to about 1100 px), **Recent Deliveries** is a list of cards (time,
integration, destination, status and attempt as labelled lines) instead of a
table that scrolls sideways. A filter card's destination name wraps instead of
being cut, and its tooltip gives the whole name.

![Routing Flow (administrator, 1440 px)](images/v27.0.0-rc.1/routing-flow-live-admin-1440.png)

### Destinations

The Destinations page configures delivery targets for **Discord**,
**Microsoft Teams**, **Slack**, **Email**, **Nowlert Mobile** and **generic
webhooks**. MQTT and ntfy are no longer offered by the destination editor.

![Destinations (administrator, 1440 px)](images/v27.0.0-rc.1/destinations-list-admin-1440.png)

**+ New destination** opens the editor, titled **Add destination**, with the
destination name, type, enabled switch and **Shared with users** switch, a
**Connection and
presentation** section and the write-only credential fields for the chosen
type:

- The display label is a text field whose name depends on the type:
  **Channel** for Discord and Slack, **Channel / workflow** for Microsoft
  Teams and **Destination label** for generic webhooks. Nowlert Mobile has no
  label field. Email has no label field either; it offers **SMTP server**,
  **Port**, **Security**, **Username**, **From**, **To**, **CC** and
  **Reply-To** (**To** is required, **CC** and **Reply-To** are optional).
- **Message style** selects **Modern Card** or **Classic Card** for Microsoft
  Teams, Slack, Nowlert Mobile and generic webhooks (Slack defaults to Classic
  Card, the others to Modern Card). Discord offers **Modern Card** or
  **Classic Card** in the same **Message style** selector.
  **Preview** offers the same styles for Discord, Microsoft Teams, Slack and
  generic webhooks, starting on the saved one; email and Nowlert Mobile
  previews use the saved settings and show no style field.
- **Webhook URL** is the write-only secret for Discord and Teams, and
  **Slack webhook URL** for Slack.
- **Nowlert Mobile** connects through **Connect Nowlert Mobile** and a
  temporary code approved in the mobile app; see
  [Nowlert Mobile](integrations/nowlert-mobile.md).

![Add destination editor for Microsoft Teams with the Message style selector (administrator, 1440 px)](images/v27.0.0-rc.1/destination-editor-teams-admin-1440.png)

Destination owners can create, edit, preview, test, enable/disable,
share/private, and delete their own destinations. An owner shares a destination
or makes it private from its card (**Shared**/**Private**) or from the editor's
**Shared with users** switch. Only the owner changes a destination's sharing;
another account, an administrator or an account allowed to edit a shared
destination included, cannot make it private.
Sharing preserves the creator's owner identity. Administrators can inspect, preview, and test another
user's destination, while its configuration remains view-only. The test action
sends a Nowlert-owned notification rendered in the destination's selected
message style. While the test runs, which can take many seconds when an email
server does not answer, its button is disabled and reads **Sending…**.

**Preview** opens a dialog with the severity and message style selectors, the
route summary, an editable sample message and the generated payload for the
destination type. **Generate preview** renders the payload without sending
anything; **Send test delivery** is the separate action that delivers. **Manage
routes** in the dialog opens the same assigned routes drawer as the editor:
each route row shows its checkbox, integration icon, name and an **Active** or
**Disabled** badge in its own column, and the **Done** button at the bottom of
the drawer closes it. For Discord, Microsoft Teams, Slack and generic webhooks
the **Message style** selector offers **Modern Card** and **Classic Card** and
opens on the style saved on the destination; the chosen style applies to both
**Generate preview** and **Send test delivery** and is not saved on the
destination. Email, Nowlert Mobile, MQTT and ntfy destinations show no style
field, and their preview follows the destination's saved settings. Preview builds one sample for every selected route that
supports the chosen severity, so with several routes the output lists one entry
per route.

![Preview dialog of the Discord – Operations destination with the Manage routes drawer open, 7 of 7 routes selected and each marked Active; the owner name on six routes is masked (administrator, 1440 px)](images/v27.0.0-rc.1/destination-preview-routes-drawer-admin-1440.png)

For a Discord destination the header line of the generated card names the
event state. When the event carries no state of its own, the header repeats
the selected severity instead of a generic **Information** label, so a
**Debug** or **Notice** preview reads Debug or Notice both in the header and
in the **Severity** metric; Information and its synonyms still read
Information, and Resolved, Critical and Warning events keep those words.

![Preview dialog for a Discord destination at severity Debug; the output shows the top of the generated JSON: severity debug, the message style and the first route (administrator, 1440 px)](images/v27.0.0-rc.1/destination-preview-discord-debug-admin-1440.png)

The same Microsoft Teams destination previewed with **Modern Card** and with
**Classic Card** selected. Each output starts with the severity, the selected
`message_style` (`modern` or `classic`) and the first route the sample goes
through:

| Modern Card | Classic Card |
|---|---|
| ![Preview dialog for a Microsoft Teams destination with Modern Card selected; the output shows the top of the JSON with message_style modern and the route Dell iDRAC Redfish (administrator, 1440 px)](images/v27.0.0-rc.1/destination-preview-teams-modern-admin-1440.png) | ![Preview dialog for a Microsoft Teams destination with Classic Card selected; the output shows the top of the JSON with message_style classic and the route Dell iDRAC Redfish (administrator, 1440 px)](images/v27.0.0-rc.1/destination-preview-teams-classic-admin-1440.png) |

A regular account sees the destinations shared with it. Every destination in
this capture belongs to another owner and stays **View only**; the signed-in
account owns none of them:

![Destinations (regular user, 1440 px)](images/v27.0.0-rc.1/destinations-list-user-1440.png)

Credentials are write-only. The WebUI can indicate that a credential exists,
but normal read APIs do not return the stored webhook URL, password, token, or
secret-file path. A positive test state means a real destination test passed;
saving a credential alone is not presented as validation. The Webhook URL of a
Discord, Microsoft Teams, Slack or Generic webhook destination must be a
complete `https://` address without a user name or password; anything else is
refused with a message that names the field. A Slack Webhook URL must also
point to `hooks.slack.com` or `hooks.slack-gov.com`, the only hosts Slack
delivery posts to; another host is refused when the destination is saved.

Custom HTTP headers and a body template for a generic webhook are API-only
settings to set up: a new destination gets them with
`PATCH /api/v2/destinations/{id}` (see
[Data portability](data-portability.md#restoring-custom-webhook-headers-and-body-templates)),
for example after importing a safe JSON export, which never contains them.
Saving the destination in the editor keeps them, with the stored method,
timeout, signing choice and an administrator's private-network permission.

**Custom transport on the card and in the editor.** Once a generic webhook
has a custom method, headers, body template, timeout or signing, the API
reports its state and the WebUI shows it (see
[platform-outputs.md](platform-outputs.md#custom-transport-method-headers-template-timeout-and-signature)):

- **Review needed.** The settings are saved but not used yet (kept from an
  earlier release, or saved with **Turn on these settings when saving**
  unticked); the destination is still sent as a plain `POST`. The owner's
  card shows a **Review needed** badge. An administrator's metadata-only card
  for another account's private destination shows the same badge, never the
  URL or the settings.
- **The editor's Custom transport section.** For the owner, the editor shows
  a **Custom transport** card with the method, timeout, headers and body
  template (JSON objects), the signing choice and a signing key field. The
  stored key is never shown. The field says whether a key is stored (leave it
  empty to keep it) or not (enter 16 to 4096 bytes). The badges and the
  section are only for the owner; other users of a shared destination see
  neither.
  - **For a destination that needs review,** the section has a **Turn on
    these settings when saving** checkbox, unticked at first. Ticking it (or
    changing one of the settings, which ticks it) turns **all** of them on
    when the destination is saved: method, headers, body template, timeout
    and signing. The save then sends `"custom_transport": true`. Left
    unticked, the save stores other changes, such as a new name or a new
    signing key, and the settings stay pending.
  - **For one already in use,** it says that saving keeps them on.
- **Custom transport.** The owner's card shows this badge while the settings
  are in use.
- **A new generic webhook.** The **Add destination** editor with the type **Generic
  webhook** shows the **Custom transport** section with the standard values
  (`POST`, 15 seconds, no headers or template, unsigned) and **Turn on these
  settings when saving** unticked; changing a value never ticks it. Saved
  unchanged, the webhook is a standard one. Saved with changed values and the
  box unticked, the values are stored but not used (`"custom_transport":
  false`), and the card shows **Review needed**. Ticked, they are used at
  once. Any user can do this for their own webhook, without the API:
  **Destinations** > **+ New destination** > Type **Generic webhook** > enter
  the name and the webhook URL > in **Custom transport** set, for example,
  **Method** `PUT` or a header > leave **Turn on these settings when saving**
  unticked > **Add destination** (the editor's save button). The card then shows **Review needed**, and
  **Edit** shows the stored values with the box unticked. A saved standard
  webhook has no **Custom transport** section.
- **Signing without a key.** The card and the editor say: "Signing is on, but
  no signing key is stored, so nothing is sent. Add a signing key or switch
  signing off, then save." The editor has both: the signing key field and the
  signing checkbox.
- **Discord URL.** A generic webhook whose URL is a Discord webhook is
  delivered as a native Discord message, so its custom transport settings are
  not used. The card and the editor say so, and the editor offers
  **Remove these unused settings when saving**. Preview shows the Discord
  message, with a note that the generic envelope, method, timeout and custom
  settings are not used.
- **Hidden URL.** Under the Webhook URL, the editor notes that the saved URL
  is hidden for security: nothing is missing and no action is needed. Leave
  the field empty to keep it; its placeholder reads "Saved and hidden".

Saving a generic webhook or an email destination in the editor also keeps an
administrator's private-network approval, as long as the delivery target
stays the same. Changing the Webhook URL, or the SMTP server, port or
security of an email destination, needs an administrator: when an owner who
is not an administrator changes it, private-network delivery is turned off
until an administrator approves the new target. The save answer says so, and
the WebUI shows that notice, translated, after the save confirmation.
In the WebUI, an administrator editing their own email destination sees an
**Allow private-network target** checkbox; saving with it ticked approves the
current SMTP server for private-network delivery, and clearing it withdraws the
approval. For a generic webhook or email destination that another account
owns, the administrator's card has **Approve private network** (a secondary
button) with a **Private-network target · approval needed** chip when its
target is on a private network and not approved, and **Withdraw private
network** with a **Private network approved** badge once approved. The
destination list says which applies (`allow_private_network` and
`private_network_target`, without the target itself); a destination whose
target is public or not known yet (`private_network_target` false or null)
gets no Approve, and a server that does not send these fields gets no
button. Each asks for confirmation, naming the destination and its owner, and
uses the dedicated API action, so the Audit log records the approval or
withdrawal. On Approve, the WebUI first reads the current target with
`GET /api/v2/destinations/{id}/private-network`, then reads the destination
list again, and goes on only if the list still judges that destination's
current target private and not approved. Otherwise it says "The
destination's target changed; it is being checked again" (the target is not
known to be private any more) or "This destination's private-network
approval changed meanwhile" (already approved, or deleted), and refreshes
the cards. Only then does it send
`PUT /api/v2/destinations/{id}/private-network` with
`{"allow_private_network": true, "expected_target": "<target from the GET>"}`
(withdrawing sends only `{"allow_private_network": false}`; see
[platform-api.md](platform-api.md)). The target (host and port) is never
shown on the page, in a tooltip or in the dialog. If the owner changed it in
between, the approval is refused and the message says so. Other users,
owners included, get no action; an owner sees **Private network approved**
on their card. An administrator's own generic webhook still has no control in
the WebUI; use the API.

### Route assignments

Routes are managed in **Destinations** > **Manage routes**; there is no
separate Routes page, by design. In **Destinations**, create or edit a
destination and select **Manage routes**. Choose the built-in
integration/input routes, select **Done**, then save the destination. Done
updates the form; **Save changes** (or **Add destination**) persists the
assignments. **Cancel**, the drawer's **×** and Escape put back the routes
that were ticked when the drawer opened; Escape closes only the drawer, not
the editor. Each route shows its integration, input and priority, and its
owner on a line of its own: **Owner: you** for your own routes and **Another
account** for a route that belongs to someone else (administrators see that
owner's username instead). A regular user's list shows only the routes they
can use, their own first: another account's route appears only while it is
assigned to a destination the user owns or may edit, and the list never shows
another user's username. There is no separate Sources page either.

Built-in integrations are packaged application capabilities. Routes are named
after the integration and its input, for example **Xen Orchestra SMTP** or
**Zabbix HTTP**. The normalized input badges are **SMTP**, **HTTP**,
**Redfish**, and **Email Alerts**. Dedicated matching routes are evaluated
before wildcard **Fallback** routes. Route names are unique across all
accounts: each account owns its own copy of the built-in routes, and an account
created after another one gets numbered names such as **Checkmk HTTP (2)**.
The WebUI shows your own built-in routes by their display name without that
number (**Grafana HTTP**, not **Grafana HTTP (6)**), and the route search
matches that name. The WebUI assigns routes to destinations (**Destinations** > **Manage routes**); it
has no page to create, rename or delete a route.

### Filtering

Open **Filtering** to configure destination-specific integration filters for
severity, status and supported application fields. Choose the destination to
filter; only integrations currently enabled for it are offered. Keep source
notifications broad, then suppress unwanted events centrally. An integration
filter switched on takes effect only while filtering is on for its destination
(the **Status** column); the message after saving says so. A named filter
whose last integration filter is removed stays in the list, so it can be
configured again or deleted. Each row counts its integrations in the words the filter's
integration list uses, for example **5 integrations · filter on for 1**, where
the list marks one integration **Filter on** and four **Filter off**.

Administrator-only deterministic processing settings appear under **Integration
behavior** below the filter table on this page (regular users see them
read-only): UniFi Protect device aliases, Home Assistant endpoint/component
aliases and Redfish deduplication. Xen Orchestra job/run IDs and Zabbix
problem IDs are always left out of notifications; that setting is fixed: the
WebUI does not offer it, and the API refuses `show_ids: true` for `xo` and
`zabbix` with 400. Trusted Dell iDRAC management clients are set per
destination in the filter editor: choose the destination, then **Dell iDRAC**,
and fill **Trusted management client IPs** under **Session audit
suppression** (see [Dell iDRAC](dell-idrac.md)).

![Filtering with Integration behavior (administrator, 1440 px)](images/v27.0.0-rc.1/filtering-list-admin-1440.png)

### Email Alerts

Email Alerts ingests messages from connected mailboxes instead of the SMTP
listener. The page has four tabs:

- **Mailboxes**: connect Gmail or Microsoft 365 mailboxes by signing in with
  the provider, or an IMAP / IMAPS mailbox with its host, port, security,
  username and password; the installation administrator configures the OAuth
  application once through deployment secrets. A mailbox can be private to its
  owner or shared.
- **Rules**: deterministic conditions on message metadata that classify
  matching mail. The cards above the rules table count the enabled rules of
  each classification (Urgent, Warning, Information, Ignore); Enable and
  Disable confirm the change with a message.
- **Groups**: organise related classification rules and optionally suppress
  repeats for a quiet window.
- **Activity**: what was fetched, matched, deduplicated and routed. The first
  50 messages show, then **Show 50 more** adds the next 50; a new search or
  classification filter starts again at 50.

| Rules | Groups |
|---|---|
| ![Email Alerts, Rules tab (administrator, 1440 px)](images/v27.0.0-rc.1/email-alerts-rules-admin-1440.png) | ![Email Alerts, Groups tab (administrator, 1440 px)](images/v27.0.0-rc.1/email-alerts-groups-admin-1440.png) |

The Activity tab shows fetched message subjects, so it is described here in
writing instead of captured. The Mailboxes tab is shown through its edit dialog
below, with the mailbox list behind it masked.

**Edit** on an IMAP mailbox opens the same form as the connection with the
stored name, address, visibility, host, port and security filled in. A change
to the name or the visibility saves at once, without a folder scan. The
username and password fields are optional on edit: left blank, the stored
values are kept. A changed host, port, security, username, password or folder
is still verified against the server before it is saved, so a mailbox whose
server is unreachable can be renamed or shared but not repointed.

![Edit mailbox dialog of an IMAP mailbox; email address, IMAP host and username masked (administrator, 1440 px)](images/v27.0.0-rc.1/email-alerts-mailbox-edit-imap-admin-1440.png)

Matching messages are routed through the Email Alerts route like any other
event and appear in Delivery history. See the
[Gmail](guides/gmail-email-alerts.md),
[Microsoft 365](guides/microsoft-email-alerts.md) and
[shared rules](guides/gmail-microsoft-email-alerts.md) guides.

### Event API tokens

Select your account name at the bottom of the sidebar, then open
**Security → Event API tokens** to issue, rotate or revoke an Event API token.
**+ New token** opens the **Issue Event API token** dialog, whose **Issue token**
button creates the token.

Event API tokens authorize external applications to submit
`POST /api/v2/events`. HTTP integration webhooks and Redfish subscriptions
need one too: a token whose **Allowed integrations** include that
integration (or the legacy `http.shared_secret`), or the request is refused
with `401`. They are not required for SMTP, WebUI login, or destination
delivery.

**Allowed integrations** is a list of checkboxes, one per integration, with
the number selected under it; Tab reaches the list and Space ticks an
integration. Administrators can also choose **All sources (administrator
only)**.

Token values are displayed only at creation or successful rotation. The list
shows safe metadata such as source scopes, rate limit, last use, and state.
Rotate or revoke a token instead of trying to retrieve its previous value.

### Delivery history

Delivery history shows normalized event identity, source/input, destination,
attempt, outcome, safe error state, and time without exposing response bodies or
credentials. Severity filtering is applied before paging, and the page opens at
the newest events after a restart. The severity filter groups words that mean
the same, with the buckets the notification cards use: **Critical** also finds
Error, Failure and High; **Warning** finds Warn and Average; **Resolved** finds
Ok, Success and Normal; **Information** finds Info and Informational. Each row
keeps the severity word its event carried, except that Info and Informational
read **Information**, as in the filter and the details.

The page opens on the last 7 days. When nothing falls in the chosen range, the
list says so and offers **Show all dates**, and the pager and **Jump to bottom** are
hidden. On phones (560 px and narrower) the source, severity, outcome and date
filters fold behind a **Filters** button whose badge counts the active ones;
the search stays visible, with the short placeholder **Search deliveries** (the
fields it searches are in its tooltip). When the details show under the list, **Back to list** returns
to the selected event; the details title wraps and the time stays whole.

The search finds what the rows show in the language you use as well as the
stored values: in German, **Fehlgeschlagen** finds failed deliveries and
**Warnung** finds warnings; source names and destination type names (**Generic
webhook**) are found the same way, and so is the error a delivery shows
(**Das Ziel hat HTTP 500 zurückgegeben**). The search runs on the server over every
page, as do the filters. The Audit log searches the same way (action names,
outcomes, resource types, the reason sentence of a withdrawal and destination
type names), and so does the **Activity** tab of Email Alerts (the severity
badge, why a message matched or was ignored, and the resulting severity).

Which deliveries an account sees depends on the destination, not on who owns
the route: every account sees the attempts to destinations it owns and every
attempt to a shared destination, whoever owns that destination or the route
that matched. Attempts to another account's private destination are not
shown, to administrators either. So when an administrator shares a destination,
every user sees all of its deliveries, including those matched by routes that
other accounts own.

Pagination behavior is shared with Audit log:

- **First / Previous / Next / Last** remain available;
- the editable page number is embedded in `Page n of N · X items`;
- pressing Enter in that field performs direct navigation;
- **Back to top** sits on the left side of the bottom control row;
- **Entries** sits on the right side of the same row;
- page size persists; and
- the header **Jump to bottom** shortcut and page-change scroll behavior remain.

![Delivery history filtered to the Zabbix source, all dates, newest first, first event selected (administrator, 1440 px)](images/v27.0.0-rc.1/delivery-history-zabbix-admin-1440.png)

The capture shows neutral Zabbix sample events
(`storage-03`, `storage-02`, `backup-01`) with the **All dates** range and the
first event selected, so the detail pane on the right shows its message,
outcome, transport information and timeline. The
historical v3.1.0 Delivery History capture is listed under
[Historical screenshots](README.md#historical-screenshots) with its device-name
prefix masked (see the [screenshot policy](guides/screenshot-privacy.md)).

If Nowlert cannot be reached when the page starts (for example while the
database stays busy for longer than the server waits and the page retries), a
**Nowlert could not start** screen gives the reason and a **Reload** button,
instead of a blank page. A request that finds the database busy for too long
says "Nowlert is busy right now. Try again in a moment." Administrators can
see both without making Nowlert busy: **Audit log** > **Message previews**
(under the latest health check run) has **Busy message** and **Start-up
screen**. Each preview is recorded in the Audit log and changes nothing; the
start-up screen stays until **Reload** is pressed.

### Audit log

Audit log records protected mutations using bounded, secret-free detail. The
**Audit log** page is for administrators only: its sidebar entry is hidden for
other users, who are sent to the Dashboard if they open it, and the **Details**
link of the Dashboard's System Health card is hidden for them too. Through the
API (`GET /api/v2/audit-events`) a user sees only the events the ownership
model allows; administrators can inspect all retained audit events. Approvals and withdrawals of private-network delivery
are shown to administrators on every destination, also other users' private
ones, with who, when, the destination name and its owner; never its URL or a
secret. Filters, date range, sort and search (including the translated
labels, as in Delivery history) are applied on the server before paging, and
it uses the same pagination contract as Delivery history. The search never
matches the stored target of a private-network event.

Opening the Audit log stays under about a second also with a very large log
(about 900,000 events). Searching within the default seven-day window is
fast; an all-time search over a very large log can take ten seconds or more,
during which the list keeps the previous rows and shows **Refreshing…** until
the results arrive. Such a search reads the log in parts, so it never makes
other pages wait for it.

Each event keeps the user who made the change, as their user ID and username
at that time. When that account is deleted, its events stay in the Audit log
for the Audit log retention period (Housekeeping), or indefinitely while that
retention is off, and are shown as "Deleted user (username)", in the list,
the Overview and the Related tab. Events written before this release show
"Deleted user" for a sign-in, sign-out or MFA step and "System" otherwise. A refused sign-in, which has no user, shows
"Unauthenticated".

The page shows the health checks, the filterable event list and the details of
the selected event. Each time the page is opened it runs the health checks
again; until they answer, the last run saved in the browser is shown with a
note giving its time. **Run checks**, next to the health cards, runs them
again at any time. The SQLite integrity result is reused for
up to 10 minutes. During a backup, restore or credential change, the database
check shows that recent result, or "deferred while a backup or restore runs"
when there is none. After a restore that was interrupted and whose end was not
recorded, an **Interrupted restore** card says the state may have changed; it
stays until an administrator checks the state and presses **Acknowledge** on
the card, which asks first and is recorded in the Audit log. Every signed-in
user also sees it, with its whole detail, at the top of **Dashboard** >
**System Health**, where administrators can acknowledge it too. The health checks cover the database,
configuration, destination credentials, route assignments, the backup target
(the selected target and schedule, or local-only backups), delivery failures in
the last hour and mailbox synchronization: mailboxes that cannot synchronize,
or three or more failed synchronizations in 24 hours, show a warning. Each part
of a health check's detail is shown on its own line, and each line is a whole
sentence in the chosen language. The delivery check names the destinations you
can see whose deliveries failed in the last hour, the three with the most
failures with their counts, and adds a line with how many more destinations had
failures. For an administrator, failures to other accounts' private
destinations, which the administrator's Delivery history does not show, get one
line with their total and a next line with the owners and their counts, so you
know whom to ask; failures to destinations that have been deleted since get a
line of their own. A regular user is not told about other accounts' private
destinations or about deleted ones. Each event shows a readable action label
(for example **User · Create**), translated into the chosen language; the raw
action code (`user.create`) is never shown, but searching for it still finds the
event, so it can be compared across installations. The capture below was
taken with a sample administrator account; the
account names and record identifiers in it are neutral sample data (see the
[screenshot policy](guides/screenshot-privacy.md)).

![Audit log with health checks, event list and event details (administrator, 1440 px)](images/v27.0.0-rc.1/audit-log-overview-admin-1440.png)

### Users

Administrators can:

- create regular or administrator accounts;
- enable/disable accounts;
- reset another user's password; and
- permanently delete an eligible user after explicit confirmation. The
  account is removed, but the Audit log keeps the deleted user's username on
  their past events for the Audit log retention period, or indefinitely while
  that retention is off (see Audit log).

**+ New user** asks for an **Initial password**, and **Reset password** for a
new one. Give it to the user privately. Nowlert does not ask them to change
it and it does not expire, so tell them to set their own password under
**Security → Password & sessions** (**Update password**) after they sign in;
at their first sign-in the WebUI reminds them to do so.

The list and the account counts update as soon as a create, enable, disable
or delete request succeeds; the background reload that follows only reconciles
them.

Deletion is protected by server-side account/ownership safety checks and is
audited. The last enabled administrator cannot be removed through a path that
would leave the platform without administrative access.

A user's **Status** is a switch that shows only its knob and colour, with the
state word (**Enabled** or **Disabled**) beside it as plain text. Screen
readers announce it as "Account enabled: <name>, switch, on" or "off": the
name stays the same and the state comes from the switch itself, so the word
beside it is not read twice. A confirmation asks first.

**Recent activity** at the top of the page lists the latest account events
(sign-ins, sign-outs and user changes) with the account name, the readable
action label (for example **Session · Login**) and the time;
**View all** opens the 50 most recent ones. It reads account events directly,
so mailbox synchronisation and health checks never push them out, and it reads
them again whenever the Users page opens and whenever the user list changes,
so a user created, disabled, enabled, reset or deleted on the page shows at
once.

The table's **Role** column reads **Administrator** or **User** and shows 20
users per page. The sidebar profile chip uses the same authoritative account
role as access control, so administrator accounts display **Administrator**
and regular accounts display **User**, as on the **Security** page (open it
from the profile menu). The profile menu's icons are drawn as SVGs that screen
readers skip. On Security, **Member
since** and the session line use the installation's language and time zone. The
**System notice** under **Access status** is shown to administrators only
and opens the Audit log; it reflects Nowlert's health checks, not the account:
it says **Checking…** until they have loaded (Security reads them itself when it
is opened directly), **A health check needs attention** when one is not
healthy, **Health status unavailable** when they cannot be read, and **All
systems operational** only when every check is healthy. Regular users don't
see it, because they cannot open the health checks.

![Users list searched for a dot, showing an administrator and a regular user, with recent activity (administrator, 1440 px)](images/v27.0.0-rc.1/users-search-admin-1440.png)

### Settings

Settings includes:

- **Regional settings**: language (twenty interface languages, English and
  Português among them), IANA timezone (UTC until an administrator chooses
  another) and 12/24-hour clock; the timezone also controls timestamps generated by notification formatters. The page is
  sent in the installation's language, sign-in page included. Only interface
  text is translated: the page's own labels, buttons, messages and errors,
  integration and filter field names, and Nowlert's own values such as
  severity, status and outcome labels, Audit log labels and health check
  names. Messages that come from the server (validation errors, health check
  details, import preview errors and warnings, the delivery error in Audit
  log details, delivery, mailbox and backup destination errors) are shown
  translated; one that has no translation is replaced by a translated
  general message, and the original text is written to the browser console.
  An import message about one item keeps the item it names ("Destination 2:
  …") with its message translated or, if that message has no translation, a
  general message for that item. The import warnings about a destination
  ("credential was intentionally not exported", "custom webhook headers and
  body template were removed from the export", "settings were removed from the
  export") are translated, with the destination name and the setting paths
  kept as written. Other Audit log details, which can hold the
  sender's or your own text, are shown as recorded. Your own data is never
  translated and is shown exactly as typed, even when it is the same as an
  interface word: destination, route, rule, group, mailbox and user names,
  channels, event titles, descriptions and subjects, condition values, filter
  values such as hosts and events, and custom source IDs. Product names,
  protocol names and action codes stay as they are too. Saving another
  language reloads the page in that language; the timezone and clock keep
  their saved values. These apply to the whole installation: administrators
  save them, regular users see them read-only;
- **Housekeeping** (administrators only): scheduled-only retention with
  Enabled/Disabled state and recommended retention choices for Delivery
  history, Audit log, and backup-run records; **Save housekeeping** saves
  them, and saved changes apply from the next scheduled run; and
- **Check for updates** for administrators.

Integration behavior controls live under **Filtering**.

Each settings record has an independent error boundary. One invalid record does
not make unrelated settings or pages unavailable.

![Settings with Regional settings, Updates and Housekeeping (administrator, 1440 px)](images/v27.0.0-rc.1/settings-regional-admin-1440.png)

### Security

**Security** in the account menu (select your account name at the bottom of the
sidebar) opens the **Security** page for the signed-in account:

- **Profile**: account name, role, session times, **Choose picture** (and
  **Remove** when a picture is set), access status, account role, member
  since, and the **MFA status** card;
- **Password & sessions**: current, new and confirmed password with **Update
  password**, active sessions and the security posture;
- multi-factor authentication, opened from the **MFA status** card: **Enable
  MFA** with an authenticator app, one-time recovery codes to store safely
  (**I saved these codes**), **Regenerate recovery codes**, and **Disable
  MFA** after confirming the current password and an authenticator or
  recovery code; and
- **Event API tokens**, as described above.

| Administrator | Regular user |
|---|---|
| ![Security page (administrator, 1440 px)](images/v27.0.0-rc.1/security-profile-admin-1440.png) | ![Security page (regular user, 1440 px)](images/v27.0.0-rc.1/security-profile-user-1440.png) |

### Backups and Data tools

The Backups administration dashboard provides summary health, configured
destinations, scheduled backup settings, portable Data tools, local Recovery
snapshots, and Stored copies discovered on Local/NFS/SMB targets.

The administration UI provides:

- complete recovery snapshots containing SQLite state/history, managed secrets,
  and mounted bootstrap configuration when available;
- individual local snapshot deletion after confirmation. A snapshot that no
  longer validates (for example half removed by a failed delete, or damaged)
  is listed as **Incomplete** with a Delete action only: it cannot be
  restored, mirrored or downloaded;
- Local/NFS/SMB backup destinations and discovery of snapshots stored there
  without scanning archive contents;
- scheduled daily, weekly, or monthly backup execution;
- manual backup runs;
- restore from either local or Local/NFS/SMB storage using local staging,
  integrity verification, a pre-restore safety snapshot and an automatic
  service restart; the safety snapshot is listed as **Automatic (before restore)**, and the
  Restore and Delete confirmations name a snapshot by its time and the last
  part of its ID ("the safety backup of 09 Dec 2026, 15:19 (0baefa0d)"), so a
  snapshot and the safety backup taken in the same minute are told apart; and
- credential-free Data tools export/import for user-created configuration only;
  everything an import creates belongs to the administrator who imports it,
  whatever owner the export names, so imported private destinations become
  the administrator's: share or recreate the ones other users rely on. A
  destination whose name is already taken is imported as "<name> (<exported
  owner>)" (then " (2)", " (3)"), and the preview says so. A built-in route
  the account already has is used as it is, not copied: the preview counts
  the routes it creates and says how many already exist, and the result says
  how many existing routes were used. In the preview's **Issues** list the
  server's warning for each such route is one row, "81 built-in routes
  already exist and will be reused.", whose route names open below it; the
  other warnings keep a row each.

Data tools deliberately excludes users, credentials, token material, Delivery
history and Audit log. Housekeeping controls local history retention separately.

The Backups page shows the configured backup target addresses, so it is not
captured; the list above describes what it offers.

## Narrow browser windows

Nowlert CE is a desktop web application: the sections above describe it at
desktop width, and the 1440 px captures are the reference views. The same
WebUI also adapts to a narrow browser window, for example a tablet or a phone
browser. The captures in this section are secondary compatibility examples of
that responsive layout. They are not the Nowlert Mobile app, which is a
separate product that Nowlert CE delivers notifications to (see
[Nowlert Mobile](integrations/nowlert-mobile.md)).

The stylesheets switch layout at fixed widths. At 780 px and narrower the
sidebar leaves the page and slides in from the left over the content when the
menu button (☰) in the page header is pressed; above that width it stays a
column on the left, and the owl mark at its top collapses it to icons. The
Dashboard metric cards sit in five columns above 1180 px, in three columns at
1180 px and narrower, in two columns from 900 px down to 560 px and in one
column below 560 px. Destination cards fill one full-width column at 1100 px
and narrower. Both captured widths below therefore show the sidebar behind the
menu button and full-width destination cards; the 768 px Dashboard shows two
metric cards per row and the 390 px Dashboard one. The Routing Flow metric
cards use their own grid: the captures show them in three columns at 768 px
and in two columns at 390 px. At 900 px and narrower the Email Alerts rules
table becomes a list of stacked rule cards (rule name and status first, then
classification and group, match and priority, the conditions, and the three
actions in a row) instead of a sideways-scrolling table. From 701 px to
1180 px the Backups Recovery snapshots and Stored copies tables fit their
panels: each snapshot's detail line wraps in the Details column, and
Recovery snapshots' **Delete** (as from 1600 px) and Stored copies'
**Restore** show only their icons (the tooltip and accessible name keep the
label), so the Actions column covers no other column; from 561 px to
700 px the tables scroll sideways within their panels, and on phones
(560 px and narrower) each snapshot and stored copy is a card with labelled
lines and its named actions underneath, so nothing scrolls sideways. At 900 px and
narrower the Filtering, Users and Event API tokens tables become card rows
(each row's columns as labelled lines, its actions underneath), and below
821 px each Audit log row shows the time under the action and each
Delivery history row its severity, outcome and time under the title. On
phones (560 px and narrower) the Backups page header scrolls away with the
page. The navigation drawer is a modal dialog: opening it moves focus into
it, Tab stays inside (it wraps from the last control to the first), and
Escape, its × or a click beside it close it and return focus to ☰. A dialog
whose opener is hidden when it closes, such as Restart Nowlert opened from
the profile menu, gives focus to the profile button instead (the one in the
drawer while the drawer is open). The same pages,
captured with an administrator account at 768 px and 390 px:

| Page | 768 px | 390 px |
|---|---|---|
| Dashboard | ![Dashboard at 768 px](images/v27.0.0-rc.1/dashboard-live-admin-768.png) | ![Dashboard at 390 px](images/v27.0.0-rc.1/dashboard-live-admin-390.png) |
| Routing Flow | ![Routing Flow at 768 px](images/v27.0.0-rc.1/routing-flow-live-admin-768.png) | ![Routing Flow at 390 px](images/v27.0.0-rc.1/routing-flow-live-admin-390.png) |
| Destinations | ![Destinations at 768 px](images/v27.0.0-rc.1/destinations-list-admin-768.png) | ![Destinations at 390 px](images/v27.0.0-rc.1/destinations-list-admin-390.png) |
| Email Alerts rules | ![Email Alerts rules as stacked cards at 768 px](images/v27.0.0-rc.1/email-alerts-rules-admin-768.png) | ![Email Alerts rules as stacked cards at 390 px, scrolled to the first full card](images/v27.0.0-rc.1/email-alerts-rules-admin-390.png) |
| Sign in (signed out) | ![Sign in at 768 px](images/v27.0.0-rc.1/sign-in-empty-signed-out-768.png) | ![Sign in at 390 px](images/v27.0.0-rc.1/sign-in-empty-signed-out-390.png) |

## Browser security

The WebUI relies on server-enforced security boundaries:

- HttpOnly, SameSite session cookies;
- optional Secure cookie mode;
- CSRF protection for unsafe session requests;
- restrictive content-security and frame policies;
- no credentials, CSRF tokens or API tokens in browser storage; the last
  health-check result (per account) and the update status are kept in
  sessionStorage for the current tab so pages open quickly, and Sign out or
  re-authentication removes them; localStorage holds only display settings
  (page sizes and the selected time range);
- active-user keepalive for the 2-hour idle timeout without background-tab
  polling keeping an unattended session alive;
- a five-minute session-expiry warning and in-place re-authentication that keeps
  the current page and form state available while credentials are revalidated;
- other user-scoped sessionStorage display snapshots (for example the Backups
  overview) survive a timeout re-authentication for a quick first paint, and
  explicit Sign out purges them;
- optional multi-factor authentication with one-time recovery codes;
- write-only destination secrets; and
- one-time Event API token display.

## Persistent configuration model

The SMTP and HTTP listeners are configured through bootstrap settings; Redfish
events arrive on the HTTP listener and have no listener section of their own.
Binding, TLS, authentication and process-level enablement changes require a
Nowlert restart. Email Alerts is not a listener: its mailboxes are connected in
the WebUI (see [Email Alerts](#email-alerts)). There is no separate Inputs
navigation page.

WebUI-managed resources are database-authoritative under `/nowlert/state`.
`config.yaml` is limited to process/bootstrap concerns such as listeners,
transport security, state location, and WebUI publication. See
[current-configuration-model.md](current-configuration-model.md).

## Current persistent schema

Nowlert CE 27.0.0 uses database schema **21** and
`platform_database_v1`. Take a verified recovery snapshot before an upgrade
and keep an off-host copy until you have confirmed the upgrade.
