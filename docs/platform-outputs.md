# Platform output adapters and previews

The platform output layer introduced in Nowlert v3.1.2 exposes database-authoritative
destinations through a shared output-adapter layer. In current development and the
v27.0.0 release candidates it covers Discord, Microsoft Teams, Slack, Email over SMTP,
Nowlert Mobile, and generic outbound webhooks. The stable `3.1.6` image covers Discord,
Microsoft Teams, Slack, generic outbound webhooks, MQTT, and ntfy; Email and Nowlert
Mobile were added after v3.1.6, and MQTT and ntfy are no longer offered.

Adapters receive safe public destination metadata, an internally resolved
owner-scoped secret, and the normalized `Notification` model.

## Common contract

Every adapter provides:

- credential-free preview using backend formatters;
- one bounded transport attempt returning a structured result;
- no response-body, raw exception-text, or credential persistence; and
- compatibility with the shared retry/delivery-history service.

Retry policy is intentionally bounded. Retryable transport/server failures may
be retried by the delivery service; terminal client/configuration failures are
not retried indefinitely.

## Destination settings and secrets

Public destination settings and private credentials are separate.
Credential-like values must not be placed in the public settings document.

| Output | Public settings | Owner-scoped secret |
|---|---|---|
| Discord | `components_v2` (on for Modern Card, off for Classic Card) and destination label; `message_style` is refused with 400 | webhook URL |
| Microsoft Teams | message style and destination label | workflow webhook URL |
| Slack | message style, Classic detail option, and destination label | Slack webhook URL |
| Webhook | message style and destination label | webhook URL |
| Email | SMTP host/port/security, username, From/To/CC/Reply-To | SMTP password when authentication is used |
| Nowlert Mobile | message style, HTTPS base URL, topic UUID and destination label | topic-scoped publish key |

## Nowlert Mobile

The native Mobile adapter sends topic-targeted alerts through the shared routing,
secret-store, retry and history paths. HTTP 202 is displayed as **Accepted**;
device delivery, reading and acknowledgement are separate. See the
[setup guide](integrations/nowlert-mobile.md).

## Discord

Discord uses source-aware rich presentation and packaged image assets. Operators
can choose **Modern Card** or **Classic Card**. The adapter uploads/uses the
selected packaged artwork rather than exposing an internal asset reference to
Discord.

## Delivery concurrency

Nowlert dispatches matched destinations through one bounded delivery scheduler
shared by Modern and Classic presentations. The default limits are 50 active
deliveries process-wide and 10 active deliveries for the same destination.
Excess work is queued fairly by destination so one slow or retrying webhook
cannot occupy the worker pool and block unrelated destinations.

Delivery ordering is intentionally not guaranteed: a later fast notification
may complete before an earlier slow notification. Retry delays and destination
HTTP timeouts are unchanged. In this phase ingress remains synchronous with
its own delivery summary; a durable immediate-ack queue is a separate future
change.

Normal SQLite connections may overlap. Backup/restore and other maintenance
operations retain exclusive database access and block new connections while
maintenance is waiting.

## Microsoft Teams

Operators can choose **Modern Card** or **Classic Card** per destination.
Existing destinations without `message_style` still normalize to Modern.

Modern no longer has a separate Teams visual design. Nowlert renders the event
with the exact same source-specific image renderer used by Discord Modern, then
places that PNG inside a minimal Adaptive Card 1.4 image wrapper. Xen Orchestra,
Zabbix, Grafana, Portainer, Proxmox, QNAP, Synology, TrueNAS, UniFi
Network/Protect/Drive, Home Assistant, Redfish, Supermicro, HPE iLO, Dell iDRAC,
and generic/Nowlert fallback therefore inherit the same Modern layout changes
automatically.

Teams workflow requests remain JSON-only and bounded to 28 KiB, so the rendered
PNG is referenced by HTTPS rather than embedded in the webhook body. Nowlert
stores each image below `platform.state_dir/teams-modern-cards` and publishes
it from the existing public health path as
`/api/health?teams_modern_card=<unguessable-token>.png`. Plain
`/api/health` continues to return normal health JSON. The health response is
explicitly marked `no-store` for browser and CDN caches so a tokenized image
request cannot be collapsed onto cached health JSON. The public origin comes
from `NOWLERT_TEAMS_PUBLIC_BASE_URL` or, when unset, `webui.public_url`.

The token is 48 hexadecimal characters plus `.png`; unknown, expired,
malformed, and traversal-like tokens return 404. Images are retained for
90 days. This lets a WebUI kept private behind a reverse proxy or access
gateway stay private while Teams fetches only the unguessable image through
the health path that is already public for health checks.

Modern is fail-closed. If the exact Discord-rendered image cannot be rendered
or published, delivery returns `teams_modern_image_unavailable` and sends no
Teams request. Nowlert never silently replaces a requested Modern Card with the
native grey Teams layout.

Classic remains a separate Teams-native renderer. It consumes the approved
Classic Card v1 information contract used by Discord Classic and renders that
content as Adaptive Card elements. Modern image parity does not modify Classic.

Serialized Teams JSON payloads remain bounded to 28 KiB before transport.
HTTP 202 means the Teams workflow accepted the request; the UI does not claim
that the card was rendered in the destination channel without operator
confirmation.

## Slack

Slack keeps both presentation families. Existing destinations without
`message_style` normalize to **Classic Card**, preserving the current Block Kit
templates and the `include_metadata` option exactly as before.

**Modern Card** reuses the exact same source-specific Discord Modern image
renderer used by Teams. The resulting PNG carries the shared dark grid, gold
frame, lifecycle rail/glow, integration artwork, status badge, summary/detail
panels, dynamic height, and `Nowlert CE • Modern Card` footer. Slack receives a
minimal Block Kit image block plus bounded fallback text; it does not rebuild
the card with separate Slack layout rules.

Slack Modern deliberately reuses the proven public Modern-card media publisher
already used by Teams. If the shared rendered image cannot be produced or
published, Slack Modern fails closed with
`slack_modern_image_unavailable`; it never silently substitutes Classic.
Classic delivery remains unchanged.

## Email (SMTP)

The Email destination is independent from Email Alerts mailbox ingestion. It uses
the same destination ownership, routing, test-send, retry, Delivery history, and
audit paths as the other outputs.

Outbound SMTP is TLS-only. Choose **STARTTLS** (normally port 587) or implicit
**TLS / SMTPS** (normally port 465). Username/password authentication is optional,
so an administrator can also target a trusted SMTP relay. Passwords are stored as
owner-scoped destination secrets and are never returned to the browser.

New SMTP destinations reject private or non-global network targets by default.
Administrators can explicitly enable the private-network target option for an
internal relay. TLS certificate validation remains enabled in either case.
The approval covers the SMTP server, port and security it was given for. An
owner who is not an administrator keeps it while saving other changes, but
changing any of those three (or the destination type) turns it off: the
response carries a notice, the audit log records
`destination.withdraw_private_network`, and an administrator approves the new
target again with `PUT /api/v2/destinations/{id}/private-network` (see
[Platform API](platform-api.md)).

Create an Email destination under **Destinations → + New destination** in the
WebUI (fields **SMTP server**, **Port**, **Security**, **Username**, **From**,
**To**, **CC**, **Reply-To** and the write-only password). Destinations are not
configured in `config.yaml`, which refuses an `outputs` section. The equivalent
[platform API](platform-api.md) request is:

```json
POST /api/v2/destinations
{
  "name": "Operations email",
  "output_type": "email",
  "settings": {
    "server": "smtp.example.com",
    "port": 587,
    "security": "starttls",
    "username": "alerts@example.com",
    "from_address": "alerts@example.com",
    "to": ["noc@example.com"],
    "cc": ["service-owner@example.com"],
    "reply_to": "noreply@example.com"
  },
  "secret": {"password": "<smtp-password>"}
}
```

The adapter sends a bounded plain-text Nowlert notification containing the event
title/body plus severity, status, source, category, and stable event ID. SMTP 4xx
responses and transport disconnects are retryable; authentication, TLS
configuration, and permanent SMTP rejections are terminal. Partial-recipient
acceptance is recorded as failed without automatic retry so already accepted
recipients are not sent duplicate mail.

## Generic outbound webhook

Generic Webhook is intentionally backend-owned rather than a raw HTTP request
builder. Operators provide a webhook URL, a destination label, and select one of
two Nowlert presentation models:

- **Modern Card** (default) — structured card-style presentation metadata; or
- **Classic Card** — the same approved source-specific Classic information
  hierarchy used by Discord Classic, encoded as destination-neutral
  `classic_card_v1` JSON.

Both modes send the stable, versioned `nowlert.event.v1` envelope. Metadata is
bounded recursively and credential-like keys are redacted. The selected
presentation is included under the envelope's `presentation` object so a generic
receiver can render the event without requiring operators to author JSON
payloads in the WebUI.

Classic mode does not send a Discord webhook payload. Nowlert renders the
approved Discord Classic presentation first, then converts its title,
description, color, ordered fields, footer, and optional URL/timestamp into the
`presentation` object inside the stable event envelope. Discord-only `embeds`,
attachments, webhook query parameters, and media-upload semantics are not
exposed to generic receivers.

When the configured Generic Webhook URL is a Discord webhook, delivery bypasses
the destination-neutral JSON transport and is handed to the native Discord
adapter. **Modern Card therefore uses the exact same source-specific Discord
Modern image renderer, layout, typography, lifecycle colors, icons, spacing,
and dynamic vertical sizing as a normal Discord destination.** Classic Card
uses the same native Discord Classic path. Generic Webhook does not maintain a
second Discord-specific card implementation, so later Discord presentation
changes are inherited automatically.

For example:

```json
{
  "schema": "nowlert.event.v1",
  "source": "grafana",
  "presentation": {
    "style": "classic_card_v1",
    "title": "🚨 Database latency — Firing",
    "description": "Database latency is high.",
    "color": 15158332,
    "fields": [
      {
        "title": "🚨 Alert",
        "value": "**Severity:** `critical`",
        "inline": false
      }
    ],
    "footer": "🦉 Nowlert CE • Classic Card"
  }
}
```

Automation consumers should use the stable event-envelope fields for routing and
logic. The `presentation` object is rendering metadata for receivers that want
to reproduce Nowlert's approved card presentation.

By default, delivery uses an HTTPS `POST` with JSON, a 15-second timeout, and
the `X-Nowlert-Idempotency-Key` header. The WebUI editor does not expose
private-network overrides.

### Custom transport: method, headers, template, timeout and signature

A generic webhook can also carry a custom transport, set with the API
(`PATCH /api/v2/destinations/{id}` as the owner):

| Setting | Rule |
|---|---|
| `method` | `POST`, `PUT` or `PATCH` |
| `headers` | an object of at most 32 headers; token names of at most 64 characters, values of at most 512 characters without CR or LF. `Host`, `Content-Length`, `Content-Type`, `Connection`, `Transfer-Encoding`, `Upgrade`, `TE`, `Trailer`, `Keep-Alive`, `Proxy-Connection`, `Cookie`, `Authorization`, `Proxy-Authorization` and any `X-Nowlert-*` header are refused |
| `body_template` | a JSON object rendered with the placeholders `${title}`, `${body}`, `${severity}`, `${status}`, `${source}`, `${category}`, `${host}` and `${event_id}`; values are inserted inside JSON strings, so the body stays valid JSON. The rendered body may not exceed 64 KiB |
| `timeout_seconds` | a whole number from 1 to 30 (default 15). A digit string such as `"7"` is accepted for older clients; `7.5` is refused |
| `sign_hmac` | `true` signs every request |

Credentials never go in `settings`. They belong in the destination's
encrypted credential (the `secret` object, write-only and never exported):

```json
{"url": "https://hooks.example.com/nowlert",
 "hmac_secret": "<16 to 4096 bytes>",
 "headers": {"Authorization": "Bearer <token>"}}
```

Credential headers follow the same name rules, with values of up to 2048
characters, and are never sent to another origin (see Redirects below).
Headers are applied in this order: the settings headers, then the credential
headers, then `Content-Type: application/json`,
`X-Nowlert-Idempotency-Key` and the signature, which nothing can replace.

**Signature.** With `sign_hmac: true`, Nowlert sends
`X-Nowlert-Signature: sha256=<hex>`, the HMAC-SHA256 of the exact request
body bytes with the credential's `hmac_secret` (UTF-8) as the key. Verify it
over the raw body you received, before parsing it. The signature has no
timestamp; de-duplicate on `X-Nowlert-Idempotency-Key`.

**Fail closed.** A destination with `sign_hmac: true` and no `hmac_secret`
is never sent unsigned, whether it is active or pending review:
- **Saving it** with the custom transport turned on is refused with a 400:
  "Signing is on but no signing key is stored. Add a signing key of 16 to
  4096 bytes, or turn signing off."
- **If it still has no key at delivery time** (for example after a credential
  restore), nothing is sent. Delivery history, Send test and Preview show
  `hmac_secret_missing`: "Signing is on, but no signing key is stored;
  nothing was sent. Add a signing key or switch signing off, then save."
- **The destination card** shows a warning.
- **Other delivery-time refusals** have their own codes and send nothing:
  `webhook_settings_invalid`, `webhook_credential_invalid` and
  `webhook_body_too_large`.

**Redirects.** A custom transport follows a redirect only within the same
origin (scheme, host and port), keeping a 307/308's method, body and
signature. A redirect to another origin is refused as `redirect_refused`,
so its headers, body and signature never reach another host. The standard
delivery keeps the redirect rules of the outbound network policy below.

**Preview and Send test** use the same path as delivery. Preview reports the
`method`, `timeout_seconds`, `signed`, the settings header names and the
number of credential headers (never their values), and `error_code` when the
delivery would fail closed.

**Discord URLs.** A generic webhook whose URL is a Discord webhook is always
delivered as a native Discord message. Custom transport settings for a
Discord URL are refused with a 400, also when an edit moves a destination
with custom settings to a Discord URL. An existing destination that already
carries them keeps working, does not use them, and shows a warning. Its
Preview shows the native Discord message that delivery sends
(`output_type: "discord"`, `metadata.delivered_as: "discord"`), not the
generic envelope.

**Editing the credential.** The shape of the `secret` decides what happens:
- **URL only:** a `secret` with only the `url` (as the WebUI editor sends it)
  keeps the stored `hmac_secret` and credential headers.
- **Without a `url`:** a `secret` such as `{"hmac_secret": null}` updates only
  the keys it names. `null` removes a key.
- **`url` plus other keys:** a `secret` with the `url` and other keys is a
  whole credential and replaces the stored one.

See [platform-api.md](platform-api.md).

### Upgrading: pending review

Releases from 17 September 2026 until this one stored these settings but did
not apply them: every generic webhook was sent as the plain `POST` above.
Nothing is switched over automatically:

- A destination that carries a custom `method`, `headers`, `body_template`,
  `timeout_seconds` or `sign_hmac` is **pending review**. It is still
  delivered exactly as before, as a plain `POST` of the event envelope.
- **The one exception stops on upgrade.** A pending destination with
  `sign_hmac: true` and no signing key in its credential was sent unsigned by
  older releases. It now sends nothing and reports `hmac_secret_missing`,
  because a signed webhook is never sent unsigned. To fix it, the owner does
  one of these and saves:
  - adds a signing key: `PATCH` with
    `{"secret": {"hmac_secret": "<16 to 4096 bytes>"}, "settings": {"custom_transport": true}}`;
  - turns signing off: `{"settings": {"sign_hmac": false}}`.
  Either save is the owner's review, so the destination's other custom
  settings take effect too. The
  API reports it as `"webhook_transport": {"state": "pending_review"}`. An
  administrator's metadata-only entry for another account's private
  destination has `webhook_transport_state`, and never the URL.
- **To activate it,** the owner reviews the settings and saves them with
  `PATCH /api/v2/destinations/{id}` as the owner. The `settings` must name a
  transport key (`method`, `headers`, `body_template`, `timeout_seconds` or
  `sign_hmac`) or send `"custom_transport": true`. The custom transport is
  validated by the rules above and honoured from then on (`"state": "custom"`).
  These do not activate it: turning the destination on or off, renaming it,
  changing only its URL, or saving other settings such as `message_style`.
- **New destinations** with custom values get the custom transport at once.
- **To store custom values without using them yet,** the owner adds
  `"custom_transport": false` to the `settings`, on a new destination or when
  saving an existing one. The values are kept, the destination is delivered
  as a standard webhook (a plain `POST` of the event envelope) and shows
  **Review needed** (`"state": "pending_review"`). A signing key is not
  required while the values are off; signing without one is reported as the
  warning `hmac_secret_missing`. A later save with `"custom_transport": true`
  (and a signing key when `sign_hmac` is on) turns them on.

  A saved standard webhook has no Custom transport fields in the WebUI. Its
  owner sets custom values through the API, or creates a new generic webhook
  in the WebUI: **+ New destination** opens the **Add destination** editor;
  with the type **Generic webhook** it shows
  the **Custom transport** section with **Turn on these settings when
  saving** unticked, and saving changed values that way sends
  `"custom_transport": false`, so the new webhook shows **Review needed**
  (see [webui.md](webui.md)). Once a generic webhook has custom values, its owner sees
  **Review needed** (or **Custom transport**) on its card, and **Edit** shows a
  **Custom transport** section with the stored method, timeout, headers, body
  template and signing. Ticking **Turn on these settings when saving** there
  turns them on. Other users never see that section. On another account's
  private webhook card, an administrator sees only the state badge **Review
  needed** with the note that the owner has custom transport settings to review
  and save, never the settings themselves or the URL.
- **Changes by anyone else** to an active destination's credential, method,
  headers, template, timeout or signing send it back to pending review. Their
  credential change replaces the credential whole, so the owner's signing key
  and credential headers never follow a URL someone else chose. In this
  release only the owner can change a destination; the rule is a safeguard.
- **Imported destinations** start pending review, whatever their state was
  when they were exported.
- **Stored defaults count as standard.** Rows that store only the default
  values (`POST`, no headers, no template, 15 seconds, unsigned) are not
  pending, for example next to an administrator's `allow_private_network`.

The server manages the `custom_transport` marker in the stored settings. A
client sends `true` to turn the custom transport on and `false` to keep it
off; other values are ignored.

**The webhook URL is hidden by design.** The URL, signing key and credential
headers are stored encrypted and are never shown again:
- the API never returns them;
- Preview shows only header names and a count;
- an administrator's metadata-only entry for another account's destination
  never includes the URL;
- exports leave them out.

This is a security feature, not a problem: nothing is missing and no action is
needed. Enter a new URL only when you want to change it.

## Outbound network policy

HTTP-based destinations require public HTTPS delivery targets by default. The
Email destination validates its SMTP host before connecting and blocks
private/non-global addresses by default. A Generic Webhook or Email
destination can be approved for a private-network target by an administrator
only, with `PUT /api/v2/destinations/{id}/private-network` and the
`expected_target` (`host:port`) read with `GET` from the same path; owners who
are not administrators cannot approve it. The approval covers that one
target: an owner who changes the webhook URL or the SMTP server, port or
security loses it until an administrator approves again. In the WebUI, an
administrator's own Email destination also has an **Allow private-network
target** checkbox; the Generic Webhook editor has no such control. Discord,
Microsoft Teams, Slack and Nowlert Mobile destinations always need a public
target.

## Preview and test delivery

Preview is credential-free. Test delivery resolves the real destination secret
internally and returns only safe outcome metadata such as success, retryability,
HTTP-like status, and bounded error code/text.

The destination-card **Send test** is a Nowlert-owned synthetic event. It always
uses the Nowlert source/icon and the destination name instead of inheriting an
integration from an attached route. Discord, Teams, Slack, and Generic Webhook render
that event using the destination's selected Modern/Classic presentation. Email sends
the same synthetic test event through the configured SMTP server.

Test outcome can be stored as destination health state and surfaced in the
WebUI/routing flow without storing response bodies or credentials.

### Host not found and invalid configuration

A delivery or test whose destination host name does not resolve (DNS) fails
with `destination_host_not_found` and the message "The destination host could
not be found. Check its address." This applies to every destination type that
connects to a host: Generic Webhook, Discord, Microsoft Teams, Slack, Nowlert
Mobile and the Email SMTP server. It is reported the same way whether the name
fails in Nowlert's address check before connecting or in the connection
itself, and it is retried like an unreachable destination, because a name
server can fail for a short time. Check the host name in the URL (or the SMTP
server), and that Nowlert's name server can resolve it.

`invalid_destination` stays for a real configuration problem: a URL that is
not credential-free HTTPS, a Slack URL outside Slack's webhook hosts, settings
that no longer validate, or a host that resolves to a private address without
approval. The message tells you what to change.

See [platform-routing.md](platform-routing.md) and
[platform-api.md](platform-api.md).
