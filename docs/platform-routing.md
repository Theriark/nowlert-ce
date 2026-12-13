# Platform routing and delivery

Nowlert uses database-authoritative Event API tokens, destinations,
routes, delivery history, and audit state. `config.yaml` is not the normal
editing surface for these resources.

## Event API tokens

An Event API token belongs to one local user. Its plaintext value is generated
with cryptographic randomness, returned only at creation or rotation, and stored
only as a digest.

Token metadata includes:

- name;
- role/source scopes;
- rate limit;
- version;
- expiry;
- last-use time; and
- revocation state.

Tokens authorize `POST /api/v2/events`; they are not WebUI management
credentials. Disabled owners, expired/revoked tokens, out-of-scope sources, and
rate-limit violations are rejected.

## Destinations and secrets

A destination has an owner, display name, output type, public settings, enabled
state, sharing state, and optional private secret reference.

Supported platform destination types are:

- Discord;
- Microsoft Teams;
- Slack;
- Email over SMTP;
- Nowlert Mobile; and
- generic webhook.

Credential-like keys are rejected from public settings. Webhook URLs,
passwords, tokens, and similar values use the owner-scoped secret store. Normal
read APIs report only safe metadata such as `secret_configured`.

Private destinations are visible to their owner and administrators. A destination
owner can choose whether the destination is private or shared; sharing never
changes ownership. Administrators may inspect, preview, and test another user's
destination, but user-facing destination mutations remain owner-only. A route may
reference a shared destination without revealing or rotating that destination
owner's credential.

## Managed routes and destination assignments

CE treats Routes as reusable integration/input traffic definitions. Destinations
own their assignments, so the same managed Route can feed Discord, Teams, Slack,
Email, Nowlert Mobile, or Generic Webhook destinations without duplicating source logic.

The built-in catalogue includes an **Email Alerts** managed Route with the
**Email Alerts** input. Existing full route matrices automatically reconcile that
route when it is missing. Older generated routes named
`Email Alerts Email Alerts` are normalized to `Email Alerts`.

Assigning the Email Alerts Route to an Email destination makes the Email Alerts
filter vocabulary available for that destination, including mailbox, sender,
sender domain, recipient, subject, group, rule, classification, provider, and
severity. Routing Flow then displays the same Route → Filter → Email destination
relationship as other CE destinations.

## Route identity

Routes belong to one user and can be assigned to one or more owned or explicitly
shared destinations.

Each account owns its own copy of the built-in routes. Route names are unique
across accounts, so copies after the first are numbered ("Grafana HTTP (6)").
The route list (`GET /api/v2/routes`) adds a `display_name` without that number
for the caller's own built-in routes and keeps `name` as stored. A regular user
sees their own routes first. Another account's route is listed only while it is
assigned to a destination the user owns or may edit, and without its owner's
username. Matching depends on the destination's owner, not the route's owner,
so a user's own copy routes exactly like another account's. See
[platform-api.md](platform-api.md) for the fields.

A route persists:

- integration/source key;
- normalized input type;
- numeric priority; and
- enabled state.

Destination assignments are stored separately, so one route can feed several
destinations.

Matching is deterministic: priority first, then normalized route name for stable
tie-breaking.

## Filters

Routes carry no filter criteria. The WebUI has no route editor or Routes
page: routes are assigned to a destination in **Destinations → Manage
routes**, and filtering is set per destination and integration in
**Filtering** (API: `/api/v2/filters/destinations/{id}/sources/{source}`; see
[platform-api.md](platform-api.md)).

The routes API (`/api/v2/routes`) refuses a non-empty `filters` object with
400 ("route filters are not supported; set filters per destination under
Filtering …") instead of storing the route without it. An empty `filters`
object, which older clients send, is accepted and ignored, and every route
is returned with `"filters": {}`.

## Dedicated routes and fallback

Wildcard source routes are **fallback-only**.

Evaluation order:

1. identify the normalized integration and input;
2. evaluate enabled dedicated integration routes;
3. apply the destination's filters;
4. deliver dedicated matches;
5. if no dedicated route matched, evaluate enabled fallback routes; and
6. suppress duplicate delivery to the same destination.

A fallback route never matches an event from a catalogued integration, such as
Dell iDRAC, Zabbix or Synology. Such an event is delivered only through a
dedicated route for that integration and input; if none matches, it is not
delivered. Fallback routes carry events from sources outside the catalogue.

## Delivery orchestration

For each selected route, the platform delivery service:

1. rechecks route and destination state;
2. rechecks visibility/ownership;
3. resolves destination secrets internally as the true owner;
4. invokes only the adapter registered for the destination output type;
5. retries only explicitly retryable outcomes, with a bounded attempt count;
   and
6. records a safe history row for each attempt.

Adapter exceptions become bounded safe error codes. Response bodies, secret
values, token values, and raw exception text are not stored in delivery history.

## Delivery history

Delivery history records information needed for operational diagnosis without
turning the history table into a credential or payload archive.

Typical fields include:

- source/integration;
- title and severity;
- route and destination identifiers;
- attempt number;
- outcome/status;
- retryability;
- safe error code/text; and
- timestamp.

The current UI omits redundant visual status badges and standardizes paginated
navigation with the Audit log. The underlying delivery semantics are unchanged.

## Audit events

Protected token, destination, route, user, backup, settings, and operational
mutations can write audit events. Sensitive keys and credential-like text are
redacted/sanitized before persistence.

Administrator workflows for user deletion and individual private-state backup
deletion, introduced in v3.1.1, remain audited.

## Ownership model

Regular users see only resources allowed by ownership/sharing policy.
Administrators can inspect platform-wide state and perform protected management
operations.

An administrator may create a resource for another owner where the API contract
explicitly permits `owner_user_id`. Regular users cannot select arbitrary
owners or create administrator-only wildcard authority.

## Database authority

Current installations use `platform_database_v1`:

- SQLite is authoritative for destinations, routes, Event API tokens,
  preferences, backup schedules, integration behavior, aliases, users,
  history, and audit state;
- destination credential values remain in private owner-scoped files; and
- `config.yaml` remains the process/bootstrap document.

Legacy migration/compatibility code exists so older installations can be
upgraded safely. It is not a reason to reintroduce removed WebUI-managed YAML
sections into a healthy current deployment.

See [current-configuration-model.md](current-configuration-model.md),
[platform-api.md](platform-api.md), and [platform-state.md](platform-state.md).
