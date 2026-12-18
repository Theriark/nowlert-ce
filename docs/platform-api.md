# Authenticated platform API

Current Nowlert exposes the management plane and Event API through `/api/v2` on
the same HTTP service as the WebUI.

The normal authority model is:

- `config.yaml` for process/bootstrap, listeners, transport security, state
  location, and WebUI publication;
- SQLite under `/nowlert/state` for WebUI-managed platform resources; and
- owner-scoped private secret files for credential values.

The browser and normal read API never receive stored destination credentials,
password hashes, session tokens, API-token hashes, or secret-file paths.

## Activation

```yaml
http:
  enabled: true
  host: "0.0.0.0"
  port: 8080

api:
  enabled: true

platform:
  enabled: true
  state_dir: "/nowlert/state"
  configuration_model: "platform_database_v1"
  secure_cookies: false
```

Do not expose port 8080 directly to an untrusted network. Use a trusted reverse
proxy with TLS, preserve the original client address, and do not cache `/api/v2`
responses.

## First-run bootstrap

On an empty database, `GET /api/v2/bootstrap` reports that setup is required.
The application creates a random short-lived setup token, stores only its
SHA-256 digest, and prints the plaintext value once to container output.

`POST /api/v2/bootstrap` consumes the token while creating the first
administrator and browser session. No default username/password exists.

## Browser authentication

Browser and management operations use a local session:

- `POST /api/v2/session` accepts `username` and `password`, plus `otp` (an
  authenticator code or a recovery code) for an account with multi-factor
  authentication; without `otp` such an account answers 401 with
  `"code": "mfa_required"`, and a wrong code answers 401 with
  `"code": "mfa_invalid"`;
- the server returns an HttpOnly, SameSite=Strict session cookie;
- secure deployments use `__Host-` cookie names and the Secure attribute;
- login/bootstrap responses include the CSRF value; and
- session-authenticated `POST`, `PUT`, `PATCH`, and `DELETE` requests must send
  `X-CSRF-Token`.

Browser sessions have a 2-hour idle expiry and a 24-hour absolute expiry.
Authenticated unsafe writes and explicit `GET /api/v2/session` keepalives refresh
the idle deadline without extending the 24-hour maximum. Session responses expose
both `idle_expires_at` and `expires_at` so clients can warn before timeout.
Logout, password reset, account disable, and private-state restore revoke
affected sessions.

## Event API tokens

Event API tokens are accepted by `POST /api/v2/events`. They do not grant
management access.

Tokens are:

- owned by a local account;
- explicitly source-scoped;
- rate-limited per token/client;
- returned only at creation or rotation; and
- stored only as digests.

## Core endpoints

### Session and users

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/v2/bootstrap` | public | report first-run setup state |
| POST | `/api/v2/bootstrap` | setup token | create first administrator/session |
| POST | `/api/v2/session` | public | authenticate local account (`username`, `password`, and `otp` when MFA is on) |
| GET | `/api/v2/session` | session | return current account/session metadata |
| DELETE | `/api/v2/session` | session + CSRF | revoke current session |
| GET | `/api/v2/users` | administrator | list accounts |
| POST | `/api/v2/users` | administrator + CSRF | create account |
| GET | `/api/v2/users/{id}` | administrator | return account |
| PATCH | `/api/v2/users/{id}` | administrator + CSRF | enable/disable account |
| DELETE | `/api/v2/users/{id}` | administrator + CSRF | permanently delete eligible account |
| PUT | `/api/v2/users/{id}/password` | administrator + CSRF | reset password/sessions |
| GET | `/api/v2/users/{id}/tokens` | administrator | list owner token metadata |
| GET | `/api/v2/users/{id}/routes` | administrator | list owner routes |
| PUT | `/api/v2/account/password` | session + CSRF | change current password |
| PUT/DELETE | `/api/v2/account/avatar` | session + CSRF | set/remove current avatar |
| POST | `/api/v2/account/mfa/setup` | session + CSRF | start authenticator enrolment (secret and QR code) |
| PUT | `/api/v2/account/mfa` | session + CSRF | confirm enrolment with an authenticator `code`; returns recovery codes once |
| DELETE | `/api/v2/account/mfa` | session + CSRF | turn multi-factor authentication off (`password` and `code`) |
| POST | `/api/v2/account/mfa/recovery-codes` | session + CSRF | replace recovery codes (`password` and `code`) |
| GET/PUT | `/api/v2/users/{id}/destination-permissions` | administrator (+ CSRF for PUT) | list/set a user's edit and filter permissions on shared destinations (stored, but not applied in this release: `grants_apply: false`) |

A wrong current password on `PUT /api/v2/account/password` returns 403 with
`"code": "password_invalid"` and the message "The current password is not
correct." The multi-factor endpoints return 403 with `password_invalid` for a
wrong password and `mfa_invalid` for a wrong authenticator code.

The current user-deletion path is server-side protected. An administrator cannot
delete its own currently authenticated account, and storage ownership/integrity
rules must permit the deletion. Successful deletion writes a `user.delete`
audit event.

Every audit event keeps its actor in its details (`actor_user_id` and
`actor_username`, written by the server; a request cannot set them). Deleting
a user clears the event's `actor_user_id` field, but these details stay, so
the Audit log keeps the deleted user's username until the event expires under
the Audit log retention set in Housekeeping, or indefinitely while that
retention is off. Events written before the actor was kept show "Deleted
user" for a sign-in, sign-out or MFA step and "System" otherwise.

### Integrations, preferences, and operations

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/v2/integrations` | session | built-in integration catalogue |
| GET | `/api/v2/integration-settings` | session | integration behavior + isolated errors |
| GET/PUT | `/api/v2/integration-settings/{source}` | session / administrator + CSRF | inspect/update one integration record (`xo` and `zabbix` accept only `"show_ids": false`: those IDs are always hidden) |
| GET/PUT | `/api/v2/source-categories` | session / administrator + CSRF | list/update categories |
| DELETE | `/api/v2/source-categories/{source}` | administrator + CSRF | always refused with 400 "built-in integrations cannot be removed"; change a category with `PUT` |
| GET | `/api/v2/preferences` | session | regional preferences |
| PUT | `/api/v2/preferences` | administrator + CSRF | update regional preferences |
| GET | `/api/v2/version` | session | running/advertised version |
| GET | `/api/v2/metrics/{range}` | session | Dashboard metrics; `topology` counts what the account can see (below) |
| GET | `/api/v2/health-checks` | session | safe operational checks |
| GET | `/api/v2/diagnostics/busy-preview` | administrator | audited preview of the "busy" answer: always `503` `database_busy` with `Retry-After: 1` |
| GET | `/api/v2/diagnostics/startup-preview` | administrator | audited preview of the answer the WebUI shows as "could not start"; same `503` |
| POST | `/api/v2/reboot` | administrator + CSRF | audited restart request |
| GET/PUT | `/api/v2/housekeeping` | administrator + CSRF for PUT | inspect/update history retention |
| PATCH | `/api/v2/configuration/inputs/{smtp,http,redfish}` | administrator + CSRF | enable/disable an input (applies after restart) |

Notices (`/api/v2/notices`) were removed; those paths answer 404.

The two diagnostics previews let an administrator check how the WebUI
presents a busy server and a server that could not start, without making the
server busy. They hold no lock and change no data; each call is written to
the Audit log as `platform.diagnostics_preview` with the kind (`busy` or `startup`).
Another user gets `403` `operation_not_permitted`; a method other than `GET`
gets `405`.

`GET /api/v2/session` also returns `deployment_environment`: `development`,
`stage` or `production` from `NOWLERT_DEPLOYMENT_ENVIRONMENT`
(`dev`, `stg`, `staging` and `prod` are accepted), or `null` when it is unset
or another value. Every signed-in user receives it.

`GET /api/v2/health-checks` returns the database, configuration, destination
credential, route assignment, backup target, recent delivery and mailbox
synchronization checks, each with `status` `healthy`, `warning` or `error`.
The database check reuses its SQLite integrity result for up to 10 minutes;
during a backup, restore or credential change it shows that recent result or,
when there is none, `warning` with "deferred while a backup or restore runs". The
recent delivery check names the destinations the caller can see (its own and
shared ones) with their failed attempts in the last hour: the three with the
most failures with their counts, then a separate part "N more destinations
with failed attempts". For an administrator it adds one part with the failed
attempts to other accounts' private destinations, because those deliveries are
not in the administrator's Delivery history, followed by a part "owners: NAME
(COUNT), ..."; failures to destinations deleted since are a part of their own
("N failed attempts to deleted destinations"; each count takes the singular or
plural form it needs, in every language). A regular user is not told
about other accounts' private destinations or about deleted ones. Only names
and numbers are inserted into the parts. The first part is a sentence that ends
with the list of destinations and their counts, the owners part is a label
followed by the list of owners, and the other parts are whole sentences. The
parts are joined with "; " in `detail`; the WebUI shows each part of
`detail_parts` translated on its own line.

Each check also has `detail_parts`, the same parts as structured data. Use it
instead of splitting `detail`, because a name (a destination, route, owner or
backup target) can itself contain "; ". `detail` stays for compatibility and is
exactly the parts formatted and joined with "; " (cut to 500 characters).

```json
{
  "key": "destination_credentials",
  "name": "Destination credentials",
  "status": "error",
  "detail": "missing: Ops; Critical",
  "detail_parts": [
    {"message": "missing: {0}", "values": ["Ops; Critical"]}
  ]
}
```

- `message` is a fixed English template with `{0}`, `{1}`, ... placeholders.
  It is the catalogue key the WebUI translates (`t(message, ...values)`). A
  part without values is a whole message, for example `"healthy"` or a
  configuration error.
- `values` is a list of strings inserted as they are: names, numbers and the
  SQLite integrity result (`integrity check: {0}` when it is not `ok`). Values
  are never translated. A list of several names (for example `missing: A, B`)
  is one value joined with ", ".
- The backup schedule (`daily`, `weekly`, `monthly`) is part of the template,
  never a value, so every language can word the sentence.
- `detail_parts` follows `detail`'s 500-character limit: each value is cut to
  500 characters, only the parts that start within `detail`'s first 500
  characters are kept, and there are at most 16 parts.

Housekeeping execution is scheduler-only. The persisted daily run key makes the
once-per-day boundary survive container restarts and image updates.

### Event API tokens

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/v2/tokens` | session | list current-user token metadata |
| POST | `/api/v2/tokens` | session + CSRF | create token and return value once |
| POST | `/api/v2/tokens/{id}/rotate` | owner/admin + CSRF | rotate and return value once |
| POST | `/api/v2/tokens/{id}/revoke` | owner/admin + CSRF | permanently revoke token |
| PATCH/DELETE | `/api/v2/tokens/{id}` | owner/admin + CSRF | change state/delete token metadata |

### Destinations and routes

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/v2/destinations` | session | list visible destinations + row errors; with `allow_private_network` and `private_network_target` where the caller may see them (below) |
| POST | `/api/v2/destinations` | session + CSRF | create an own destination with a write-only secret (an administrator may set `owner_user_id`; see below for `allow_private_network`) |
| GET | `/api/v2/destinations/{id}` | visible session | read secret-free metadata |
| PATCH | `/api/v2/destinations/{id}` | owner + CSRF | update metadata/type/secret |
| DELETE | `/api/v2/destinations/{id}` | owner + CSRF | delete destination; routes that use it lose it and stay, its delivery history is kept |
| POST | `/api/v2/destinations/{id}/preview` | visible session + CSRF | preview payload |
| POST | `/api/v2/destinations/{id}/test` | owner/admin + CSRF | perform destination test |
| GET/PUT | `/api/v2/destinations/{id}/private-network` | administrator (+ CSRF for PUT) | read, approve or withdraw private-network delivery on any destination |
| GET | `/api/v2/routes` | session | list visible routes (`routes`, one per integration and input) and stored routes (`actual_routes`, what **Manage routes** lists) + row errors; see below |
| POST | `/api/v2/routes` | session + CSRF | create route |
| GET | `/api/v2/routes/{id}` | session | return route (any built-in route; `destination_ids` lists only destinations the caller can see) |
| PATCH | `/api/v2/routes/{id}` | owner/admin + CSRF | update route atomically |
| DELETE | `/api/v2/routes/{id}` | owner/admin + CSRF | delete route |
| POST | `/api/v2/events` | scoped token or session + CSRF | route normalized application event |

The destination list carries two booleans for private-network delivery:
`allow_private_network` (an administrator approved it) and
`private_network_target` (the saved delivery target resolves to a non-public
address, judged as delivery judges it; `null` while that is not known). The
target is judged when the destination is created or saved, after a Send test
and after an import, with a lookup of at most a few seconds, and the result is
stored with the destination: the list itself never resolves a host. A target
that was never judged, was judged for an earlier target, or could not be
resolved reads `null` and is judged again in the background (one worker, at
most two lookups at a time), so a client offers no approval action for `null`.
A deleted destination's stored judgement is removed with it. An administrator gets them for every destination listed,
including the metadata rows of other users' private destinations
(`private_resources`), so the WebUI can offer Approve; any other account gets
them for its own destinations only. The URL, host and port are never included.

A generic webhook's custom transport (`method`, `headers`, `body_template`,
`timeout_seconds`, `sign_hmac`) is honoured only once its owner has saved it.
A new destination, or the owner's `PATCH` whose `settings` name a transport
key or send `"custom_transport": true`, turns it on after the rules in
[platform-outputs.md](platform-outputs.md). A rename, an enable toggle or a
save of other settings does not. A change by anyone else to an active
destination's credential or custom values sends it back to pending review,
and their `secret` always replaces the credential whole. A destination that
carries such values from an older release, or from an import, is pending
review and is delivered as a plain `POST`. Each generic webhook in the API
output has `"webhook_transport": {"state": "standard" | "pending_review" |
"custom", "warnings": [...]}`. For the owner, `warnings` may hold
`discord_url` (the values are not used for a Discord URL) and
`hmac_secret_missing` (signing without a key). An administrator's
metadata-only entry for another account's private destination has
`webhook_transport_state`. The following saves are refused with a 400:
- turning the custom transport on with `sign_hmac` and no `hmac_secret` in
  the credential;
- custom transport values for a Discord URL;
- a credential `hmac_secret` outside 16 to 4096 bytes, or invalid credential
  headers.

For a generic webhook, the shape of the `secret` you send decides whether it
replaces or updates the stored credential:
- **Whole credential:** an object with `url` and at least one other key, for
  example `{"url": ..., "headers": {...}}`. It replaces the stored credential
  exactly as sent. Keys it does not name are dropped, as before.
- **URL-only edit:** a plain string, or an object with only `url` (what the
  WebUI editor sends). It keeps the stored `hmac_secret` and credential
  `headers`.
- **Partial update:** an object without `url`, for example
  `{"hmac_secret": "..."}`. It is merged into the stored credential, and a
  key sent as `null` is removed.

`/api/v2/users/{id}/destination-permissions` stores `can_edit_destination`
and `can_manage_filters` for a shared destination and answers 200, so
existing clients keep working. In this release, however, only a
destination's owner edits it or manages its filters, so a grant has no
effect. Every listed permission and the `PUT` response carry
`"grants_apply": false` to say so.

Only a destination's owner changes its `shared` flag; an administrator changes
it for the administrator's own destinations. Another account, including an
administrator or an account allowed to edit a shared destination, gets `403`,
and the destination and its access grants stay as they were. (The record
update also refuses a sharing change by anyone who is neither the owner nor
an administrator, whatever access model is in use.)

`PATCH /api/v2/destinations/{id}` replaces `settings` with the object sent,
with two exceptions for a destination that keeps its type: for a generic
webhook, the API-only settings `method`, `headers`, `body_template`,
`timeout_seconds`, `sign_hmac` and `allow_private_network` that the request
leaves out keep their stored values, and for an email destination
`allow_private_network` does, so a WebUI editor save does not delete them.
`"headers": null` or `{}` and `"body_template": null` or `""` clear them, and
`"allow_private_network": false` turns private-network delivery off. Only an
administrator may turn `allow_private_network` on (403 otherwise, on create
and on update). An administrator who creates a private destination for
another account with `owner_user_id` cannot set it either (403): the
destination is created as its owner's, and the administrator approves it
afterwards with the `private-network` action below. The approval covers one
delivery target: an owner who is not an administrator can still save a
destination where an administrator turned it on and keeps it, but sending a
webhook URL (the secret, even the same URL again), changing the email
`server`, `port` or `security`, or changing the type turns it off until an
administrator approves the target again. A refused request changes nothing,
not even the secret. When an update withdraws the approval, the response has
`"private_network_approval_withdrawn": true` and a catalogued `notice`
("Private-network delivery was turned off because the delivery target
changed; an administrator must approve it again."), and the audit log records
`destination.withdraw_private_network` with `reason: target_changed`; every
other update response has `"private_network_approval_withdrawn": false`. The
withdrawal is part of the update: the destination record (every change of the
request, with the approval turned off) is written in one database transaction
before a new credential is stored, so a failed update leaves both the
approval and the credential as they were. If storing the new credential fails
after that, the approval stays off, which is the safe side.

An administrator approves or withdraws private-network delivery with
`PUT /api/v2/destinations/{id}/private-network` and
`{"allow_private_network": true|false}`, on any generic webhook or email
destination, including another account's private one. The action changes
only that setting; editing anything else on another owner's destination
stays owner-only. `GET` returns the current value and the delivery
`target` as `host:port` only (the webhook URL's host and port, or the email
`server` and `port`; never a path, query or credentials; `""` when it cannot
be read). Approving (`true`) requires sending that value back as
`expected_target`, so you approve exactly the target you saw: without it the
`PUT` answers 400, and a destination whose target cannot be read (`""`)
cannot be approved (400). Withdrawing (`false`) needs no target. If the owner
changed the target in between, the `PUT` answers 409 ("The destination's
delivery target changed; read it again before approving private-network
delivery.") and changes nothing. The check runs again inside the write
transaction against the stored credential and settings, so a change that
lands between the comparison and the write is refused too. The response is
`{"destination_id": "…", "allow_private_network": true, "changed": true,
"target": "host:port"}`, and the audit log records
`destination.approve_private_network` or
`destination.withdraw_private_network` with the owner's id and the target. It
answers 403 for a non-administrator, 400 for another output type or a value
that is not a boolean, and 400 while destinations are managed by the YAML
configuration (edit the YAML instead). In the WebUI, an administrator uses
**Approve private network** (offered when the target is on a private network
and not approved) or **Withdraw private network** (offered when it is approved)
on another account's webhook or email destination card. In the WebUI, an administrator's own email destination
has an **Allow private-network target** checkbox in its editor.

`GET /api/v2/routes` returns two lists. `routes` has one route per
integration and input; for a regular user that is their own route record
for the pair whenever they have one (another account's record is not shown
in its place, and its owner's username is never shown), with the
assignments to every destination they can see. `actual_routes` has the stored routes the caller can
assign: a regular user gets their own routes, plus another account's route
only while it is assigned to a destination the user owns or may edit (so it
can be seen and removed). Administrators get their own routes and the routes
assigned to their own or shared destinations. Every route in either list
carries:

- `name`: the stored name, unchanged. Built-in routes are numbered after
  the first account ("Grafana HTTP (6)") because names are unique across
  accounts.
- `display_name`: the name to show. For a built-in route the caller owns it
  drops that number ("Grafana HTTP"); otherwise it equals `name`.
- `owned`: `true` when the caller owns the route.
- `owner_user_id` and `owner_username`. A regular user gets an empty
  `owner_username` for a route another account owns; administrators get the
  username.

For a regular user both lists are ordered with their own routes first, then
by `display_name`. Administrators keep the stored order: priority, then name.
`GET`, `POST` and `PATCH` on a single route return the same `display_name`,
`owned` and `owner_username` fields.

Routes carry no filter criteria: `POST /api/v2/routes` and
`PATCH /api/v2/routes/{id}` answer 400 to a non-empty `filters` object, accept
an empty one, and return `"filters": {}`. Filtering is set per destination under
`/api/v2/filters/destinations`. See [platform-routing.md](platform-routing.md)
for dedicated/fallback behavior.

Validation rules worth knowing:

- The URL of a Discord, Microsoft Teams, Slack or Generic webhook destination
  must be a complete, credential-free `https://` address; anything else is
  refused with 400 before the destination is saved, for example "Webhook URL
  must be a complete https:// address without a user name or password, …"
  (for Slack, "Slack webhook URL must be …"). A Slack URL must also point to `hooks.slack.com` or
  `hooks.slack-gov.com`. The URL is checked on every create and update path,
  including an administrator creating a destination for another account and
  the configuration import.
- Route names are unique across all accounts, ignoring case. A new or renamed
  route that reuses a name answers 409 "A route named … already exists. Choose
  another name." Every writer follows the same rule: the built-in routes seeded
  for each account, configuration import and portability import. A built-in
  route seeded for a later account gets a numbered name such as
  "Checkmk HTTP (2)", which its owner can rename or edit. When Nowlert starts,
  older duplicate names left by earlier versions are renamed the same way; the
  oldest route keeps its name and ownership, assignments and history do not
  change.
- Sharing a destination lets other users select and preview it; only its owner
  or an administrator can send a test delivery (403 otherwise).

### Nowlert Mobile connections

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/api/v2/mobile-connections` | session + CSRF | start pairing a Nowlert Mobile topic (`name`) |
| POST | `/api/v2/mobile-connections/{id}` | session + CSRF | poll the pairing status |

A finished pairing is saved by sending `mobile_connection_id` with a
`nowlert_mobile` destination create (`POST /api/v2/destinations`) or with the
owner's update (`PATCH /api/v2/destinations/{id}`). The topic publish key stays
server-side.

### Routing Flow and Filtering

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/v2/routing-flow/{range}` | session | Routing Flow snapshot; range `10m`, `15m`, `1h`, `3h`, `6h`, `1d`, `1m` or `1y` |
| GET | `/api/v2/filters` | session | filtering overview of visible destinations |
| GET/PUT/DELETE | `/api/v2/filters/destinations/{id}` | destination owner (+ CSRF for writes) | read a destination's filters, rename them (`PUT` takes only `{"name": "…"}`) or clear them |
| GET/PUT | `/api/v2/filters/destinations/{id}/enabled` | destination owner (+ CSRF for PUT) | turn filtering for a destination on or off |
| GET/PUT/DELETE | `/api/v2/filters/destinations/{id}/sources/{source}` | destination owner (+ CSRF for writes) | one integration's filter on that destination |

In the Routing Flow snapshot, a filter policy's current allow/block rules are
sent only as structured `policy_rules` (`[{"action": "allow"|"block",
"conditions": {"<field>": ["<value>", ...]}}]`); clients word them
themselves, as the WebUI does in the viewer's language. The server no longer
builds an English sentence for them: when `policy_rules` is present, `rules`
is `{}` and `legacy_clauses` is `[]`. Those two fields carry only clauses
stored by older releases, as field/values maps. A policy the viewer may not
read has `restricted: true`, and one managed by an administrator has
`managed: true`; their `rules` hold a fixed English placeholder
(`Filter details private`, `Managed by administrator`) that the WebUI
replaces with its own translated text. Use the flags, not that text.

### Email Alerts

Email Alerts endpoints are owner-scoped: each account sees and changes its own
mailboxes, groups and rules, plus mailboxes shared with it; an administrator may
create resources for another account with `owner_user_id`.

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/v2/email-overview` | session | mailbox, group, rule and recent message summary |
| GET | `/api/v2/email-activity` | session | recent messages with their processing result |
| GET | `/api/v2/email-mailbox-providers` | session | which providers (Gmail, Microsoft 365, IMAP) are configured; `issue: credential_file_unreadable` when a configured credential file cannot be read (no path or contents) |
| GET/POST | `/api/v2/email-mailboxes` | session (+ CSRF for POST) | list/add mailboxes |
| GET/PATCH/DELETE | `/api/v2/email-mailboxes/{id}` | owner (+ CSRF for writes) | read/update/remove a mailbox |
| POST | `/api/v2/email-mailboxes/{id}/oauth-start` | owner + CSRF | start the Google or Microsoft sign-in |
| POST | `/api/v2/email-mailboxes/{id}/oauth-complete` | owner + CSRF | finish the sign-in for that mailbox |
| POST | `/api/v2/email-mailboxes/oauth-complete` | session + CSRF | finish a sign-in from its OAuth `state` and `code` |
| POST | `/api/v2/email-mailboxes/oauth-failed` | session + CSRF | record a provider sign-in error from its `state` |
| POST | `/api/v2/email-mailboxes/{id}/sync` | owner + CSRF | synchronize the mailbox now |
| GET/POST | `/api/v2/email-mailboxes/{id}/folders` | owner (+ CSRF for POST) | list folders/labels or choose the watched ones |
| GET/POST | `/api/v2/email-groups` | session (+ CSRF for POST) | list/create rule groups |
| GET/PATCH/DELETE | `/api/v2/email-groups/{id}` | owner (+ CSRF for writes) | read/update/delete a group |
| GET/POST | `/api/v2/email-rules` | session (+ CSRF for POST) | list/create rules |
| GET/PATCH/DELETE | `/api/v2/email-rules/{id}` | owner (+ CSRF for writes) | read/update/delete a rule |
| POST | `/api/v2/email-rules/evaluate` | session + CSRF | test the rules against a stored message (`message_id`) |
| GET | `/api/v2/email-messages/{id}/preview` | owner | sandboxed, body-only message preview |
| POST | `/api/v2/email-messages/{id}/{action}` | owner + CSRF | `reprocess`, `mute-similar`, `ignore-sender` or `change-severity` |

The Dashboard's Integrations, Destinations and Routes come from the metrics
answer's `topology` object, whose `scope` is `visible`: each number counts what
the requesting account's own lists show, never the whole installation.
`destinations` is the enabled destinations `GET /api/v2/destinations` lists
(own and shared). `routes` is the routes in `GET /api/v2/routes`
`actual_routes` that deliver to one of those destinations: for a regular user,
their own routes plus another account's route only while it is assigned to a
destination the user owns or may edit. `integrations` is the distinct sources
of those routes. The top-level `destinations` and `routes` repeat the
`topology` values; `sources` is the number of sources with deliveries in the
range. The delivery figures and the Dashboard's Recent Activity
(`GET /api/v2/deliveries`) follow the delivery history rule below.

Repeated mailbox synchronization failures appear in the `mailbox_sync` health
check; see [Integrations and inputs](integrations-and-inputs.md) for Email Alerts
setup.

### Delivery and audit history

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/v2/deliveries` | session | compatible delivery list |
| GET | `/api/v2/deliveries/page/{page}` | session | paginated delivery history |
| GET | `/api/v2/deliveries/page/{page}/size/{size}` | session | paginated history with explicit size |
| GET | `/api/v2/audit-events` | session | compatible audit list |
| GET | `/api/v2/audit-events/summary` | session | visible audit totals: `total` plus `current` and `previous` seven-day counts of `success`, `warning`, `failed` and `other` (the Audit log trend cards), and the `window` they count; optional `until` |
| GET | `/api/v2/audit-events/page/{page}` | session | paginated audit history |
| GET | `/api/v2/audit-events/page/{page}/size/{size}` | session | paginated audit history with size |

Delivery history follows the destination: every account, administrators
included, sees the attempts to destinations it owns and every attempt to a
shared destination, whoever owns the route that matched; attempts to another
account's private destination are not returned. The audit endpoints answer 200
to every signed-in account, but only administrators receive events: for a
regular user the list is empty and the summary counts are zero. Administrators
see every audit event except those about other users' private destinations and
their filters. The exception is private-network delivery: administrators also
see `destination.approve_private_network` and
`destination.withdraw_private_network` on other users' private destinations.
Those events carry who, when, approved or withdrawn, `destination` (its name),
`owner` (the owner's username) and, for a withdrawal, a `reason` sentence; never
the URL, the delivery target or a secret. The stored target (host:port) is left
out unless the destination is the administrator's own or shared, and the audit
search never matches the target of these events, so it cannot be rebuilt by
searching. Safe history does not persist destination
credentials, token values, response bodies, or raw adapter exception text.

Each delivery row is one attempt to one destination. An event that matches
several destinations gives one row per destination (and one more per retry,
with a higher `attempt_number`); a destination matched by more than one route
is delivered to, and listed, once. To tell the rows apart:

| Field | Meaning |
|---|---|
| `destination_id` | the destination of this attempt |
| `destination_name`, `destination_type` | its name and output type, or `null` when the requester may not view the destination (the destination read rule) or it was deleted |
| `source_event_id` | one value per received event, shared by its attempts to every destination and their retries; `null` for rows stored by older versions |
| `route_id`, `route_name` | the route that matched |

`title` and `event_name` are the event's own title as received (or the
integration's event name); `device_name` is the event's host. The server does
not add the source or host to the title. When a sender already starts its
title with the host, a display that shows `device_name` before `event_name`
shows the host twice.

Delivery and test results carry `error_code` and `safe_error`. A destination
whose host name does not resolve fails with `destination_host_not_found`
("The destination host could not be found. Check its address."), for every
destination type; `invalid_destination` means a configuration problem. See
[platform-outputs.md](platform-outputs.md#host-not-found-and-invalid-configuration).

The paged lists take `search`, `range` (`all`, `1d`, `7d`, `30d`) and `sort`
(`newest`, `oldest`), plus `source`, `severity` and `outcome` for deliveries
and `action`, `outcome` and `category` for audit events, each at most once.
`search` matches the stored values. The WebUI shows translated labels (an
outcome `failed` reads "Fehlgeschlagen" in German), so with a search it also
sends the stored values whose label, in the user's language, contains the
search text, and the server matches those too, on every page:

| List | Parameter | Matched against |
|---|---|---|
| deliveries | `label_source`, `label_severity`, `label_outcome`, `label_status` | the attempt's source, severity, outcome or event status |
| deliveries | `label_output_type` | the type of the attempt's destination |
| deliveries | `label_error_template` | the stored error message, by the catalogue template it is shown through: `{n}` matches any value, everything else only itself, also with a Slack error token after it; only a template from `error_templates` (for either parameter), anything else answers 400 |
| deliveries | `label_error_template_value` | the same with a value the search covers: JSON `[template, [[slot, text, mode], ...]]`, mode `whole`, `start` or `end` (the text is all of the value, its start or its end; matched literally) |
| deliveries | `label_error_code` | the error code |
| audit events | `label_action`, `label_outcome`, `label_resource_type`, `label_resource_id` | the event's action, outcome, resource type or resource ID |
| audit events | `label_reason`, `label_output_type` | the `reason` or `output_type` detail |

Each `label_*` parameter may repeat, up to 100 values (50 for
`label_error_template_value`) of up to 500 characters each; more answers 400.
For audit events, `category` accepts only `account` (account events, as the
Users page's **Recent activity** reads them); any other value answers 400. The values only widen a non-empty `search`, compared with
their own field (case-insensitive), so they never reach the target of a
private-network event and never show what the account could not already see.
The audit page answer also has `window`: the `range` and the `since` and
`until` it covered (Unix seconds, both included; `null` when unbounded). A
range ends now unless the query names `until` (whole Unix seconds; anything
else answers 400 "audit query is invalid"); `range=all` has no upper bound
unless `until` is named. The summary's `current` counts are exactly the events
of `range=7d` with the same `until`: its answer has `window` (`range` `7d`,
`since`, `until`) and `window.events`, the sum of all four `current` counts
(`other` included), which equals that list's `pagination.total`. `previous` is
the seven days before `since`, and `total` is all time. The summary also takes
`until`, so a list and the summary read at different moments can still be
asked for the same window: pass the list's `window.until` to the summary, or
the summary's to the list.

The audit page answer's `filter_options` lists `actions`, `outcomes`,
`resource_types` and `reason_texts` (each stored reason and the sentence shown
for it); the delivery answer's lists `sources`, `severities`, `outcomes`,
`severity_values`, `statuses` and `error_templates` (every delivery error
message the server can store, as catalogue keys such as "destination returned
HTTP {0}", including the messages of exceptions stored as the error; defined
once in `src/outputs/delivery_errors.py`). A search in a template's own
translated words ("zurückgegeben") sends the template, so every message made
from it matches, whatever its value or age; a search that also covers a value
("HTTP 418 zurückgegeben") sends the template with that value
(`label_error_template_value`), so it finds what the same search finds in
English. The WebUI picks label values from these.
Email activity is filtered in the browser over the loaded messages, by the
same raw values and the labels each card shows.

### Backup targets and recovery snapshots

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET/PUT | `/api/v2/backup-settings` | administrator + CSRF for PUT | schedule/selected target |
| GET/POST | `/api/v2/backup-targets` | administrator + CSRF for POST | list/create Local/NFS/SMB target |
| GET/PATCH/DELETE | `/api/v2/backup-targets/{id}` | administrator + CSRF for mutation | inspect/update/delete target |
| POST | `/api/v2/backup-targets/{id}/test` | administrator + CSRF | test target connectivity/write |
| GET | `/api/v2/backup-targets/{id}/backups` | administrator | list verified snapshots stored on target |
| POST | `/api/v2/backup-targets/{id}/backups/{backup}/restore` | administrator + CSRF | stage/verify/restore external snapshot and restart |
| POST | `/api/v2/backups/run` | administrator + CSRF | run scheduled-style target backup |
| GET | `/api/v2/backups` | administrator | list verified local recovery snapshots (`backups`) and incomplete ones (`incomplete_backups`: id and time of folders that no longer validate; they can only be deleted) |
| POST | `/api/v2/backups` | administrator + CSRF | create complete local recovery snapshot |
| DELETE | `/api/v2/backups/{id}` | administrator + CSRF | permanently delete one local snapshot |
| POST | `/api/v2/backups/{id}/restore` | administrator + CSRF | restore exact snapshot and restart |
| POST | `/api/v2/backups/uncertain-restore/acknowledge` | administrator + CSRF | archive the journal of an interrupted restore whose end was not recorded and clear its Health warning; 404 when there is none; audited as `state.backup.restore_acknowledged` |

Any request: if the database stays locked by another connection for longer
than 30 seconds (very heavy disk I/O), the answer is 503 with `Retry-After: 5`
and code `database_busy`; retry it.

Restore errors: a snapshot whose files fail the integrity check answers 400
"This snapshot is damaged and cannot be restored." and changes nothing; a
backup that cannot be read answers 400 with a fixed message about the backup
folder's permissions. A failure after the live data was moved answers 500:
`restore_interrupted` when Nowlert returned to the previous state, and
`restore_rollback_failed` when it could not, so the live data may be
incomplete. Both messages name the safety snapshot taken first, which is the
one to restore in the second case.

After a start that found a restore interrupted, `GET /api/v2/health-checks`
includes an **Interrupted restore** check (`interrupted_restore`) for every
signed-in user, so anyone using Nowlert sees that its data may have changed.
Only an administrator can acknowledge it or restore a snapshot.

Recovery snapshot deletion remains separate from restore. New snapshots contain the
complete SQLite state, Nowlert-managed secret files and mounted `config.yaml` when
available. External restores are copied to local staging and fully validated before
live state is replaced.

### Portability and legacy migration

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/v2/portability/export` | administrator | credential-free platform JSON |
| POST | `/api/v2/portability/preview` | administrator + CSRF | validate/fingerprint import |
| POST | `/api/v2/portability/import` | administrator + CSRF | apply unchanged confirmed import |
| POST | `/api/v2/migrations/v1/preview` | administrator + CSRF | preview legacy YAML import |
| POST | `/api/v2/migrations/v1/import` | administrator + CSRF | apply confirmed legacy import |
| GET | `/api/v2/configuration/inventory` | administrator | secret-free mounted-config inventory |
| POST | `/api/v2/configuration/migration/preview` | administrator + CSRF | retired on a normal installation: answers 400 "routing-authority migration is retired by database-authoritative resources" |
| POST | `/api/v2/configuration/migration/apply` | administrator + CSRF | retired on a normal installation: answers 400 with the same message |
| PUT | `/api/v2/configuration/routing-authority` | administrator + CSRF | retired on a normal installation: answers 400 "routing authority is fixed to database-authoritative resources" |

An import belongs to the administrator who applies it: every destination
(private ones included), its filters and every route it creates are owned by
the importing administrator, whatever `owner` the export names. The `owner`
field is still accepted in a document, so older exports import unchanged.
The preview shows the importing administrator as the owner. Imported private
destinations become the importing administrator's, so share or recreate the
ones other users rely on. Names that were unique only per exported owner are
made unique in the plan, as "<name> (<exported owner>)" and then " (2)",
" (3)", and the preview warns "<name> will be imported as <new name>";
routes and filters follow, since they refer to a destination by its
reference, not its name.

The three configuration-authority endpoints belonged to the transition from
YAML to database resources. They still exist so an older client gets a clear
answer, but every current installation uses `platform_database_v1` and they
refuse to run. Do not switch a healthy current deployment back to legacy YAML
resource authority.

## Session example

Login and store cookies:

```bash
curl --fail-with-body \
  --cookie-jar /tmp/nowlert.cookies \
  --header 'Content-Type: application/json' \
  --data '{"username":"administrator","password":"REPLACE_ME"}' \
  https://nowlert.example.com/api/v2/session
```

For an account with multi-factor authentication, add the current
authenticator code (or a recovery code) as `"otp"`; without it the login
answers 401 with `"code": "mfa_required"`.

The response includes `csrf_token`. Send that value on state-changing browser
session requests:

```bash
curl --fail-with-body \
  --cookie /tmp/nowlert.cookies \
  --header 'Content-Type: application/json' \
  --header 'X-CSRF-Token: RETURNED_LOGIN_VALUE' \
  --data '{"name":"Home lab application","source_scopes":["home_assistant"],"rate_limit_per_minute":60}' \
  https://nowlert.example.com/api/v2/tokens
```

## Event submission example

```bash
curl --fail-with-body \
  --header 'Authorization: Bearer PLATFORM_TOKEN' \
  --header 'Content-Type: application/json' \
  --data '{
    "schema":"nowlert.event.v1",
    "source":"home_assistant",
    "title":"Synthetic warning",
    "message":"A bounded application event.",
    "severity":"warning",
    "status":"active"
  }' \
  https://nowlert.example.com/api/v2/events
```

The token must include the submitted source scope. Routing resolves destination
credentials internally and never returns them to the submitting application.

## Safe response contract

Management responses use no-store/browser hardening headers. Errors are bounded
and sanitized. Preview/test responses expose safe transport outcomes rather
than response bodies or secrets.

For state ownership, backup, and migration details see
[platform-state.md](platform-state.md) and
[data-portability.md](data-portability.md).
