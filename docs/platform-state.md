# Platform state and local accounts

Current Nowlert stores its management-plane state in SQLite plus owner-scoped
private secret files. PostgreSQL, Redis, and separate management services are
not required for a normal single-instance deployment.

The current configuration model is `platform_database_v1`: SQLite is
authoritative for WebUI-managed resources and operational history, while
`config.yaml` is limited to process/bootstrap and listener/security settings.

## Storage layout

A production state mount is organized below `/nowlert/state`:

```text
/nowlert/state/
|- nowlert.db
|- secrets/
|  `- generated-identifier.v1
|- backups/
|  |- .verified.json
|  `- state-YYYYMMDDTHHMMSSZ-identifier/
`- schema-backups/
   `- nowlert-schema-N-before-M-TIMESTAMP.db
```

Directories containing private state are mode `0700`; database, manifest, and
managed secret files are mode `0600`. Secret filenames are generated rather
than based on user input.

SQLite runs in its default rollback-journal mode. A request that finds the
database locked by another connection (a commit, a backup) waits up to 30
seconds for it; under very heavy disk I/O a commit can take that long. Only if
the lock outlasts that does the request answer **503** with
`Retry-After: 5`, code `database_busy` and "Nowlert is busy right now. Try
again in a moment.", which a page can retry, instead of a 500.

`backups/.verified.json` (mode `0600`) records which snapshots passed a full
SHA-256 and SQLite integrity check, with each file's size, modification time
and change time. The Backups list trusts an entry only while those still match,
so it does not re-hash every snapshot after a restart. A missing or damaged
record only costs one full check. Restore, mirror and delete always verify the
snapshot in full.

Normal metadata operations do not return secret values or secret filesystem
paths.

## Schema 21

Nowlert CE 27.0.0 uses database schema **21**.

The current schema covers:

- local users, browser sessions and each account's MFA enrollment state;
- hashed Event API token records;
- owner-scoped secret records;
- private/shared destinations;
- reusable routes and destination assignments;
- destination-owned filtering policies;
- regional, integration, backup and housekeeping settings;
- integration categories;
- delivery history;
- audit history;
- backup target/run metadata;
- housekeeping run history;
- destination-test health state; and
- Email Alerts mailboxes (private or shared), rule groups, rules, received
  message metadata, retained raw message content and processing history.

Schema 18 added a source event identity recorded across destination fanout,
filtering and retries. Routing Flow counts visible source events separately
from destination deliveries. Source counts are unavailable (`null`) for periods
containing older rows without identities; they are not estimated from titles or
timestamps.

Schema 19 clears `allow_private_network` on every destination whose owner is
not an administrator, because earlier builds let such an owner turn it on; an
administrator approves the destination again.

Schemas 20 and 21 add indexes to the Audit log (action, outcome, resource
type with time and outcome, resource with actor and action, time with
outcome, and actor with time) and drop the indexes they make redundant, so
the Audit log page and its seven-day summary no longer scan every event. The
seven-day summary and the list's "Last 7 days" use the same window: from
seven days before its end to its end, both included (see `window` in
[the Platform API](platform-api.md)).
Schema 21 also indexes the time of the delivery, backup run and
email history tables, so housekeeping finds and counts the records past
their retention without reading every row. Nothing else changes; building
the indexes on a large log (about 900,000 events) takes seconds once, during
the upgrade.

A database created by a newer unsupported schema is rejected instead of being
silently downgraded. Recovery restore can stage and migrate an older supported
snapshot to the current schema before it replaces live state.

## Account security

Passwords use salted PBKDF2-SHA256 records. The database never stores plaintext
passwords, browser session tokens, CSRF values, or Event API token plaintext.

Local account protection includes:

- normalized case-insensitive usernames;
- persistent failed-login counters;
- lockout after repeated failed attempts;
- equivalent password verification work for unknown usernames;
- session revocation after password reset or account disable;
- protection against losing the last enabled administrator;
- absolute and idle session expiry; and
- secure cookie support for reverse-proxied HTTPS deployments.

### Multi-factor authentication and recovery

On the **Security** page, select the **MFA status** card to enroll an
authenticator and manage MFA (screen readers announce the card as "Manage
multi-factor authentication. Current status: Enabled" or "… Current status:
Disabled"). Each account turns MFA on or off for itself; there is no
administrator setting that requires MFA, and administrators cannot turn it on
or off for another account. Turning MFA off needs the account's password and
a current authenticator or recovery code. Enrollment
returns ten one-time recovery codes, each containing 128 bits of randomness.
Save them privately when displayed; only their hashes are stored.

Login, protected reauthentication and MFA disable accept an unused recovery
code as an alternative to a TOTP code. Each recovery code can be used once.
Existing enrolled users can select the **MFA status** card, then **Regenerate
recovery codes**, with their password and a current TOTP code. Regeneration
invalidates the entire previous recovery-code set.

### Administrator user deletion

User deletion is not a blind row delete. The API enforces administrative
permissions and account/ownership constraints, rejects deletion of the current
administrator account, and records a `user.delete` audit event when successful.

The WebUI requires an explicit destructive-action confirmation.

## First-run setup

When no users exist, startup creates a random setup token, stores only its
digest, and prints the plaintext token once to container output.

The token is short-lived and single-use. Whoever installs Nowlert uses it in the WebUI to
choose the first administrator username/password. No default administrator
credential is shipped.

## Production preparation

Create the state directory with the same numeric UID/GID used by the container:

```bash
mkdir -p state
chmod 700 state
```

The production Compose file mounts `NOWLERT_STATE_DIR` at `/nowlert/state`.
Recommended bootstrap configuration:

```yaml
platform:
  enabled: true
  state_dir: "/nowlert/state"
  backup_retention: 20
  configuration_model: "platform_database_v1"
  secure_cookies: false
```

For untrusted browser access, use a TLS reverse proxy and set
`secure_cookies: true` together with WebUI HTTPS enforcement.

## Operational history and housekeeping

Delivery history and Audit log are persisted in SQLite and are therefore
available for administrator inspection until their retention boundary is
reached.

Housekeeping defaults are 90 days for delivery history, 365 days for audit
history and 180 days for completed backup-run records. Email Alerts has three
more: 90 days for received message metadata, 7 days for retained raw message
content and 90 days for processing history. The WebUI exposes fixed
recommended retention choices plus `Keep forever`. Housekeeping is scheduler
only: when enabled it runs once per local calendar day at the configured time.
The daily period key is persisted in SQLite, so restart/update does not repeat a
completed run; if Nowlert was offline at the configured time it catches up once
later that day. Cleanup runs in bounded batches and records its own result
without storing secret material.

Cleanup never holds the database for long: it deletes a short range of rows
at a time (each step about 50 ms, in its own transaction, and never more
than half a second), then pauses. The pause is at least three times as long
as the step, and long enough that the cleanup writes no more than about
512 KB per second to disk on average, so the rest of Nowlert keeps its share
of the database and the disk even on a slow disk. A step that would make
requests wait for it steps back and is done again shortly after; if that
keeps happening, it waits a little longer each time (at most a second), so
the cleanup always goes on. A run ends after ten minutes. If old records are left, for example after you shorten a retention
period on a large installation, the cleanup goes on by itself: another run
every 15 minutes, at any time of day, until they are all removed. Removing
several hundred thousand events this way can take many hours, or days on a
slow disk. Meanwhile
**Settings › Housekeeping** says that old records are still being removed
and how many are left, so retention is working even if old records are
still listed for a while. The Audit log shows these runs as "Continued run".

## Trusted recovery CLI

Normal first-run setup and account management use the WebUI/API. A host-trusted
CLI remains available for isolated account recovery:

```bash
python3 tools/manage_users.py --state-dir /tmp/nowlert-state init
python3 tools/manage_users.py --state-dir /tmp/nowlert-state \
  create-admin --username administrator
python3 tools/manage_users.py --state-dir /tmp/nowlert-state list-users
```

For a running production container:

```bash
docker compose -f compose.production.yaml exec nowlert-ce \
  python3 tools/manage_users.py create-admin --username administrator
```

Do not put plaintext passwords in command arguments or shell history. Prefer the
interactive prompt or the tool's environment-variable input path for trusted
automation.

## Complete recovery snapshots

New application-managed snapshots use `nowlert.state-backup.v2` and capture:

- the complete SQLite database, including users, configuration records,
  filtering, retained Delivery history and Audit log;
- Nowlert-managed owner-scoped secret files;
- mounted bootstrap `config/config.yaml` when available;
- application/database version metadata; and
- a SHA-256 integrity manifest.

Older `nowlert.state-backup.v1` snapshots remain readable.

A restore:

1. requires the exact backup identifier;
2. validates the source snapshot;
3. copies an external Local/NFS/SMB snapshot to private local staging first;
4. creates a safety snapshot of current live state;
5. upgrades an older supported staged database when required;
6. validates stored hashes and SQLite integrity;
7. atomically replaces the database, managed secret store and included
   `config.yaml`;
8. revokes browser sessions; and
9. restarts the live service so restored bootstrap configuration is active.

The restart is the Nowlert process exiting on purpose; the container is then
started again by its restart policy. Run Nowlert with `restart:
unless-stopped` (as in `docker-compose.yml` and `compose.production.yaml`) or
an equivalent policy; without one, Nowlert stays stopped after a restore.

A restore keeps the previous database, secrets and `config.yaml` beside the
live ones (`.rollback-*`) until it has finished, and stages in `.restore-*`.
Before it moves the first live file, a restore writes `.restore-journal.json`
beside the database and syncs the folder to disk. When the swap has finished,
it records that by renaming the journal to `.restore-journal.done` (also
synced); a finished restore is never undone, even if that file cannot be
removed. If not even the rename is possible, the restore is rolled back and
answers 500. A rolled-back restore first rewrites its journal as rolled back
(nothing installed, no configuration copy to put back; the copy itself is
removed once re-installed), then closes it the same way. A later start only
removes a rolled-back journal and reports nothing. If not even "rolled back"
can be recorded, the restore reports that the previous state may be
incomplete and Health names the safety snapshot; the next start then
cannot tell what happened since, so Health says the state **may have
changed** (check it, or restore the latest safety snapshot) rather than that
the previous state was put back. It then changes nothing: no secrets or
`config.yaml` are removed, and the journal is kept aside as
`.restore-journal-uncertain-<time>-<id>.json` for inspection (each such
recovery keeps its own file). The warning stays in Health, also after
restarts, for as long as any such file exists, naming the latest safety
snapshot. Once an administrator has checked the state (or restored the latest
safety snapshot), **Acknowledge** on the **Interrupted restore** health check
(on the **Audit log** page or in **Dashboard > System Health**, administrators
only) archives all of them as
`.restore-journal-acknowledged-<time>-<id>.json` and clears the warning; this
is recorded in the Audit log. Just before it installs the backup's secrets or `config.yaml`, the
restore records that in the journal; recovery removes them only on that
evidence, so it never deletes secrets or configuration created later.

The staged database, each secret file, the staged and the previous
`config.yaml` copies, and their folders are synced to disk before the journal
is written; `config.yaml` itself is replaced through a synced temporary file.
Every write a restore makes (revoking sessions, the integrity check) happens
on the staged copy before the swap, so nothing writes to `nowlert.db` between
the swap and the commit. SQLite's side files (`nowlert.db-journal`, `-wal`,
`-shm`) are part of their database: they are moved aside before it, come back
with it, and a discarded database's side files are deleted before the previous
database is put back, so a leftover hot journal is never rolled into the wrong
database. If Nowlert stops in between (a crash or a kill), the next start finds the
journal **before it opens or creates the database** and puts the previous
database, secrets and `config.yaml` back. It logs this as critical and Health
shows **Interrupted restore**: the previous state was put back, or, if that was
not possible, which safety snapshot to restore. Recovery checks the whole
journal before it moves anything and only touches the configured
`config.yaml`. Without a readable journal, what is on disk decides: a missing
live database is replaced by the newest previous database and secrets; a live
database with a previous state beside it is left alone and reported.

If a restore cannot clear the previous state away after success, these
leftovers can hold the previous secret files. Nowlert removes them when it
starts and before each restore (staging of external restores,
`.external-restore-*` in the backup folder, only at start) and logs what it
removed. It never removes `.rollback-*` while the live database is missing or
a restore journal exists; staging (`.restore-*`) is still removed. A previous
database found beside a live one is removed with a warning in the log. **Run
checks** on the **Audit log** page looks for leftovers again and removes them under the
same rules, so the **Restore leftovers** warning clears once the folder's
permissions are fixed, without a restart. While a backup or restore runs, it
skips this and keeps the last result. If a leftover cannot be
removed, Health shows a **Restore leftovers** warning until a later sweep
succeeds; check the permissions of the state folder.

Only one backup runs at a time. A manual backup answers "another backup is
already running" while a scheduled or manual backup is in progress. A backup
cut short by a crash or restart is closed as **interrupted** when Nowlert
starts and when the next backup starts, so it never blocks later backups. A
scheduled backup that was interrupted runs again at the next scheduler tick
(at most twice per period; each interrupted run stays in the history), and
the unfinished copy it left in the backup folder (`.create-*`) is removed at
startup. The background jobs (scheduled backups, housekeeping, mailbox
synchronization) keep running when one attempt fails, for example on
"database is locked": the error is logged and the job is tried again,
waiting longer after each failure in a row (up to five minutes).
Nowlert tracks running backups in its own process, so run **one Nowlert
process per state directory**: a second process sharing the same state could
close the first one's running backup as interrupted.

The application backup does not contain raw application logs, deployment
definitions, container image bytes, or externally managed read-only
`/run/secrets`. Keep those infrastructure-level dependencies under the host
backup policy.

## Upgrade and rollback

The upgrade to schema 21 migrates older supported snapshots without inventing
historical source identities. An older application build cannot open the
upgraded database; rollback requires its compatible pre-upgrade database backup
and matching secret files.

Before an upgrade:

1. record the running image/digest;
2. create a verified recovery snapshot and retain its off-host Local/NFS/SMB
   copy;
3. preserve externally managed deployment secrets and the deployment
   definition;
4. deploy the image for the release you are moving to, pinned by tag or digest;
5. verify login, routing, filtering, destinations, history, backups and health;
   and
6. retain the recovery copy until those checks pass.

Notes on older schema and release transitions are kept in the release notes
under `docs/releases/`; they are not the current deployment path.

See [platform-api.md](platform-api.md),
[platform-routing.md](platform-routing.md), and
[data-portability.md](data-portability.md).
