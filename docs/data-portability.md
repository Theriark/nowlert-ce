# Platform data portability, history, and recovery

Current Nowlert deployments intentionally separate three responsibilities:

1. **Data tools** move credential-free user-created configuration.
2. **Housekeeping** controls how long operational history is retained locally.
3. **Recovery backups** capture the complete application state for rollback and disaster recovery.

Do not treat a Data tools export as a recovery backup.

## Current authority model

The active configuration model is `platform_database_v1`.

- SQLite is authoritative for WebUI-managed resources and operational history.
- `config/config.yaml` contains process/bootstrap and listener/security settings.
- destination credentials remain in private secret files; NAS credentials stay on the host.

## Data tools: safe user configuration

The administrator-only export produces a versioned `nowlert.platform.v2` JSON
document containing safe user-created configuration:

- destination owner/name/output/public settings, sharing and enabled state;
- reusable route owner/name/source/input/priority/enabled state;
- destination-to-route assignments; and
- destination-owned filtering policies and their enabled state.

The v2 export does **not** back up route-owned filter JSON. Filtering is now
owned by Destinations; the portable document follows that current model.

The export deliberately excludes:

- users, password hashes, and browser sessions;
- Event API token values/digests;
- destination and backup-target credentials;
- secret identifiers and file paths;
- delivery history and audit history;
- backup archives and recovery-only private material.

Destination settings are exported only after redaction. Webhook header values
and `body_template` are free text that can carry a credential, so they are
never exported: header names are kept with empty values, `body_template` is
removed, any other setting whose name looks like a credential (password,
secret, token, API key, authorization, cookie, webhook) is blanked, and text
the credential sanitizer would change is replaced by its sanitized form (bearer
and Basic credentials, `user:password@` in a URL, `token=`/`password=`
assignments and token query parameters). A `headers` value that is not an
object is dropped whole. Each destination with redacted settings lists their
paths in `settings_redacted` (for example `["body_template", "headers.X-Auth"]`).

On import, empty header values are dropped, every path in `settings_redacted`
is shown in the preview as `settings_reentry` with a translated warning naming
the paths, and the destination is imported disabled.

### Restoring custom webhook headers and body templates

Custom webhook headers and a body template are part of a generic webhook's
custom transport (see [platform-outputs.md](platform-outputs.md)). They are
set with the API as the destination's owner. An imported generic webhook that
still carries custom transport settings (`method`, `timeout_seconds`,
`sign_hmac`) starts **pending review**: it is delivered as a plain `POST`
until its owner saves it, and the import preview says so. Export never marks
a destination as active, and the credential (URL, `hmac_secret`, credential
headers) is never exported, so set it again too. To restore the settings
after importing, send them with the credential as the destination's owner,
then enable the destination. This save also activates the custom transport:

```http
PATCH /api/v2/destinations/<id>
Content-Type: application/json
X-CSRF-Token: <token>

{"settings": {"message_style": "modern", "method": "POST",
              "headers": {"X-Team": "<value>"},
              "body_template": {"text": "${title}"}},
 "secret": {"url": "https://hooks.example.com/nowlert",
            "hmac_secret": "<signing key>"},
 "enabled": true}
```

For a generic webhook, a `settings` object that leaves out `method`, `headers`,
`body_template`, `timeout_seconds`, `sign_hmac` or `allow_private_network`
keeps the stored value, so a later save in the WebUI editor (which sends only
its own fields) does not delete what you restored. An email destination keeps a
stored `allow_private_network` the same way when the request leaves it out. To
remove them, send `"headers": null` or `"headers": {}`, and
`"body_template": null` or `"body_template": ""`;
`"allow_private_network": false` turns private-network delivery off. Only an
administrator may turn `allow_private_network` on, and the approval covers one
target: when an owner who is not an administrator sends the webhook URL of a
private-network destination (even the same URL again) or changes the SMTP
server, port or security of an email destination, the approval is dropped; an
administrator's own change keeps it. An administrator approves or withdraws it
on any destination, also another account's, with
`PUT /api/v2/destinations/<id>/private-network` and
`{"allow_private_network": true, "expected_target": "<host:port>"}`, after
reading the target host and port with `GET` (`expected_target` is required to
approve; see [platform-api.md](platform-api.md)). In the WebUI, an
administrator does the same with **Approve private network** or **Withdraw
private network** on another account's webhook or email destination card.
Any other redacted setting (for example a setting whose name looks like a
credential, or text the credential sanitizer changed) is set again in the
destination editor. The preview warning says which of the two applies.

Credential-dependent destinations imported from safe JSON remain disabled until
an authorized owner supplies their credential through the normal write-only form.
An import belongs to the administrator who applies it: every destination
(private ones included) and every route it creates is owned by the importing
administrator, whatever `owner` the export names. Share or recreate the
destinations other users rely on (see [platform-api.md](platform-api.md)).

The importer remains compatible with `nowlert.platform.v1` documents. Legacy
v1 route-filter fields are accepted only for backward compatibility; new v2
exports no longer use that route-owned filtering shape.

## Preview and fingerprint boundary

Import is preview-first. The backend validates the bounded JSON document,
ownership, names, public destination settings, route assignments, filtering
payloads and collisions, then returns a fingerprint plus warnings.

Every account starts with the built-in routes (one per integration input,
such as "Checkmk HTTP"), and an export includes them. When an imported route
is a built-in route (the same integration and input, no filters, and its
built-in name, possibly numbered such as "Checkmk HTTP (2)") and the
importing account already has that built-in route, the import uses the
existing route and creates no copy. The preview lists such routes with
`"existing": true`, says so in a warning, and counts them in
`summary.routes_existing`; `summary.routes` counts only the routes the import
creates. Destinations assigned to such a route are assigned to the existing
one. The import result reports `routes_matched` next to `routes_created`.

The same applies to your own custom routes, so you can import an export
back into the installation it came from. When the importing account already
owns a route with the same name (ignoring case), the same source, the same
input and the same filters, the import uses that route and creates no copy:
the preview marks it `"existing": true`, counts it in
`summary.routes_existing` and warns "NAME: a route with the same source,
input and filters already exists here; the import uses it and creates no
copy", and the import result counts it in `routes_matched`. Destinations
assigned to it are assigned to the existing route. Route names are unique
across all accounts, so a route whose name is already taken by a route that
differs in source, input or filters, or by another account's route, is
still an error ("route N: a route named NAME already exists"). That error is
reported once for the route: destinations that are assigned to it get no
additional "route reference … does not exist" error.

Apply succeeds only when preview has no blocking errors, the administrator
explicitly confirms the operation, and the submitted document still produces
the same fingerprint. Partial creation is rolled back.

## Housekeeping

Delivery history and Audit log are persisted in SQLite for administrator
inspection. They are not transient browser data.

Default retention is:

- Delivery history: **90 days**;
- Audit log: **365 days**;
- completed backup-run records: **180 days**;
- Email Alerts received message metadata: **90 days**;
- Email Alerts retained raw message content: **7 days**; and
- Email Alerts processing history: **90 days**.

Housekeeping is on the **Settings** page, visible to administrators only. The
WebUI offers recommended fixed retention choices for each category and a
`Keep forever` option. The status card at the top of the Housekeeping section
reads **Housekeeping is enabled** or **Housekeeping is disabled**; select it
to switch. There is no manual run control. When enabled it runs once per local calendar day at
the configured time. The persisted `daily:YYYY-MM-DD` housekeeping run key
prevents a container restart or image update from running cleanup twice on the
same day. If Nowlert was offline at the configured time, it catches up once when
it starts later that day.

Cleanup deletes in bounded batches, removes expired/revoked browser sessions
after a short grace period, records each run, and writes a secret-free audit
event. Snapshot retention remains controlled separately by the backup retention
setting.

## Complete recovery backups

Recovery snapshots live below `platform.state_dir/backups`. New snapshots use
the `nowlert.state-backup.v2` manifest and contain:

- a consistent SQLite snapshot, including users, settings, destinations,
  reusable routes/assignments, filtering, API-token records, Delivery history,
  Audit log, backup settings and housekeeping settings/history;
- Nowlert-managed owner-scoped secret files;
- the mounted bootstrap `config/config.yaml`, when available;
- the running Nowlert version and database schema metadata; and
- a SHA-256 integrity manifest covering every included file.

Older `nowlert.state-backup.v1` state-only snapshots remain readable. When an
older supported database schema is restored, Nowlert upgrades the staged copy to
the current schema before it replaces live state.

Raw application logs, the deployment definition, container image bytes, and
externally managed orchestrator secrets such as read-only `/run/secrets` are
not copied into the application snapshot. Keep those deployment-level
dependencies under normal host/infrastructure backup control.

## Local, NFS, and SMB restore

Scheduled/manual backups can be mirrored to configured Local, NFS, or SMB
destinations under `nowlert-state-backups/`.

The Backups page can discover verified snapshots on those targets. External
restore never swaps live state directly from a network filesystem. Nowlert:

1. makes the configured target ready;
2. copies the selected snapshot to private local staging;
3. verifies the manifest, SHA-256 digests and SQLite integrity;
4. creates a safety snapshot of the currently running instance;
5. upgrades the staged database if required;
6. atomically restores the database, managed secret store and included
   `config.yaml`;
7. revokes browser sessions; and
8. restarts Nowlert so restored bootstrap/runtime state is authoritative: the
   process exits and the container's restart policy starts it again, so run
   it with `restart: unless-stopped` (as in the shipped compose files).

If staging or validation fails, live state is left untouched.

## API routes

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/v2/portability/export` | credential-free v2 user configuration |
| POST | `/api/v2/portability/preview` | validate/fingerprint portable JSON |
| POST | `/api/v2/portability/import` | apply unchanged confirmed portable JSON |
| GET/PUT | `/api/v2/housekeeping` | inspect/update retention settings and status |
| GET | `/api/v2/backups` | list local verified recovery snapshots |
| POST | `/api/v2/backups` | create a local recovery snapshot |
| DELETE | `/api/v2/backups/{id}` | permanently delete one local snapshot |
| POST | `/api/v2/backups/{id}/restore` | restore a local snapshot and restart |
| GET | `/api/v2/backup-targets/{id}/backups` | discover verified snapshots on one Local/NFS/SMB target |
| POST | `/api/v2/backup-targets/{id}/backups/{backup}/restore` | stage, verify, restore and restart from external storage |
| POST | `/api/v2/migrations/v1/preview` | preview supported legacy YAML migration |
| POST | `/api/v2/migrations/v1/import` | apply supported legacy YAML migration |

See [platform-api.md](platform-api.md) for the complete authenticated API and
[current-configuration-model.md](current-configuration-model.md) for the
storage/authority boundary.
