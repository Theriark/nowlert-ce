# Container deployment

Nowlert CE runs as one container image. Each release is built once and
published under its version tag on Docker Hub (`theriark/nowlert-ce:<version>`)
and GitHub Container Registry (`ghcr.io/theriark/nowlert-ce:<version>`);
`latest` follows the newest stable release and a version tag is never moved.
The current release is 27.0.0: `ghcr.io/theriark/nowlert-ce:27.0.0` and
`docker.io/theriark/nowlert-ce:27.0.0`.

## Local development checkout

Create private configuration outside Git-tracked files:

```bash
cp config/config.example.yaml config/config.yaml
nano config/config.yaml
```

Build and start the local development Compose service:

```bash
docker compose -f docker-compose.yml up -d --build
docker compose -f docker-compose.yml ps
docker logs --tail 100 nowlert-ce-dev
```

The development Compose definition builds the checked-out source and uses the
development host ports documented in that file.
Set `NOWLERT_UID` and `NOWLERT_GID` in `.env` to the checkout owner's numeric
identity when it differs from the image default `1000:1000`. The development
bind mount hides the image's pre-created writable directories; create `logs`,
`state`, and `external-backups` as that owner before starting.

## Production host preparation

```bash
cp .env.example .env
cp config/config.example.yaml config/config.yaml
mkdir -p logs/emails secrets state external-backups
chmod 600 .env config/config.yaml
chmod 700 logs logs/emails secrets state external-backups
id -u
id -g
```

Set `NOWLERT_UID` and `NOWLERT_GID` in `.env` to the identity that owns the
mounted directories.

Check `NOWLERT_IMAGE` in `.env` before you pull. The supplied `.env.example`
and `compose.production.yaml` name the current release image,
`theriark/nowlert-ce:27.0.0`. Keep it at that tag, or set a later release tag
(or its digest) when you upgrade.

Never set `NOWLERT_IMAGE` to an image older than the one that last ran against
your `state` directory. Moving an existing installation to an older image is a
downgrade, and it is not supported once the database has been migrated: an
older image refuses to start against a newer database schema ("database schema
… is newer than supported schema …"). To go back to an older release, follow
[Rollback](#rollback) and restore the matched backup taken before the upgrade.

`TZ` sets the container's time zone (an IANA name such as `Europe/Berlin`;
the default is `UTC`). It sets the clock used for the timestamps in Nowlert's
log. Times shown in the WebUI and in notifications follow the time zone in
**Settings → Regional settings** instead: `UTC` until an administrator
chooses another, and an installation keeps the zone it has saved.

`NOWLERT_HTTP_PORT` (default `18080`) is the host port of the WebUI and API,
and `NOWLERT_SMTP_PORT` (default `8025`) the host port of the SMTP listener.

The `secrets` directory may stay empty when Email Alerts mailbox login with
Gmail or Microsoft 365 is not used: the supplied `.env.example` and Compose
files leave `NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE` and
`NOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE` empty, so Nowlert starts without
any client secret. To enable that login, see
[Email Alerts OAuth applications](#email-alerts-oauth-applications).

`NOWLERT_AVAILABLE_VERSION` is optional. Deployment automation can set it to
the newest version it offers (for example `27.0.1`); `GET /api/v2/version`
then reports it as `available` and sets `update_available` when it is newer
than the running image. The WebUI uses that value only until an
administrator's browser checks the latest GitHub release of Nowlert CE, which
it does about a quarter of a second after the page loads whenever its last
check is more than 6 hours old, and again every 6 hours. A successful check
replaces the advertised value: **Settings → Updates** then shows the GitHub
release as **Available version** (and as an update when it is newer), and
that browser keeps the result for 6 hours. If the check fails, the card says
"Update status unavailable" and keeps the previous value. Regular users'
browsers never check and do not see the Updates card. With the variable empty
(the default), **Available version** shows "Unknown" only until the first
check succeeds. To pin the advertised version, keep administrators' browsers from
reaching `api.github.com`.

Validate and start the production Compose definition:

```bash
docker compose -f compose.production.yaml config
docker compose -f compose.production.yaml pull
docker compose -f compose.production.yaml up -d
docker compose -f compose.production.yaml ps
docker logs --tail 100 nowlert-ce
```

The base production definition runs non-root, drops Linux capabilities,
prevents privilege escalation, uses a read-only root filesystem, and persists
only the explicitly mounted configuration/state/log/backup paths.

Both images also default to UID/GID `1000:1000` when started without Compose.
Fresh Docker named volumes inherit the image's private, owned `config`, `logs`,
`state`, and `external-backups` directories. Bind mounts retain host ownership,
and existing volumes are never recursively changed at startup. Before upgrading
an installation previously run as root, stop Nowlert and take the matched backup
described below. Set `.env` to the intended runtime UID/GID, then repair only
the configured Nowlert paths on the host, for example for default paths and UID
1000 (substitute the actual paths and identity):

```bash
sudo find ./config ./logs ./state ./secrets -xdev \
  -path './state/mounts/*' -prune -o -exec chown --no-dereference 1000:1000 {} +
```

Do not recursively change ownership of a shared backup mount. Grant the runtime
identity access to its dedicated backup directory using the host filesystem or
NFS/SMB server permissions. Keep secret files private and readable by the
runtime identity, including TLS keys and OAuth credentials. Docker-mounted
secrets remain read-only in the container. Changing ownership back to root is
not necessary for rollback; retain the matched data backup and image digest.

The image healthcheck calls `http://127.0.0.1:8080/api/health` every 30 seconds
with a three-second request timeout. Deployments that intentionally change the
HTTP listener, bind address, or disable the API must override the healthcheck
in their deployment definition to match their configuration.

### Host-mounted NAS backups

Mount NFS/SMB on the Docker host, then bind the dedicated NAS backup directory
into Nowlert. In **Backups**, select **Host-mounted NFS** or **Host-mounted SMB**
and enter its path inside the container. Nowlert checks the actual filesystem
type before writing; an ordinary local directory is not a connected NAS target.
Scheduling, connection tests, external snapshot browsing and restore remain in
Nowlert. NAS credentials and mount options belong on the host, never in the app.

For a single NAS share, set `NOWLERT_EXTERNAL_BACKUP_DIR` to its mounted host
directory and use `/nowlert/external-backups` in the WebUI. The compatibility
filename `compose.managed-backups.yaml` now binds this directory without root or
extra capabilities and refuses to create a missing host directory:

```bash
docker compose -f compose.production.yaml -f compose.managed-backups.yaml up -d
```

Use the host's normal persistent mount configuration with `nosuid,nodev,noexec`
and access restricted to the Nowlert runtime UID/GID. Keep SMB credential files
root-owned, mode `0600`, and reference them from the host mount configuration.
Bind mounts must be configured on every eligible Swarm node; pin a service to
the prepared node until those mounts are provisioned elsewhere.

To migrate existing WebUI-managed targets without losing schedules or archives:

1. Stop backup jobs and take a matched state/config/secret backup.
2. Record each target ID, current container path and share subdirectory. Mount
   the same share on the host; keep all existing archive files in place.
3. Bind that host share to the target's existing container mount path. For SMB,
   retain the existing path-inside-share metadata so archives remain discoverable.
   Keeping the target ID and path also preserves schedules and restore references.
4. Repair only local application volume ownership as described above. Grant the
   NAS directory access for the runtime identity through host/server permissions;
   do not recursively chown the share.
5. Remove runtime root-user and added-capability overrides, deploy the non-root
   image, then test each target, create a backup, browse old snapshots, and restore
   a disposable snapshot. Verify a disconnected mount reports an error.

The app retains legacy target metadata for migration but never uses old NAS
passwords to mount anything. Legacy `managed_mounts: true` is normalized to false.
Removing a target does not unmount or delete its host share or existing archives.

### Email Alerts OAuth applications

Nowlert CE uses a per-installation OAuth model. Each self-hosted operator
registers its own Google and/or Microsoft application for its own Nowlert URL.
Theriark does not ship a shared OAuth client secret in source code or in the
container image.

Mailbox users never provide OAuth application credentials. The operator
configures the application once and mounts the client secret into the
container's secret boundary. This login is optional: without it the
`secrets` directory may stay empty and Nowlert starts normally.

Configure public application values in `.env`:

```dotenv
NOWLERT_EMAIL_GMAIL_CLIENT_ID=<your-google-client-id>
NOWLERT_EMAIL_MICROSOFT_CLIENT_ID=<your-entra-client-id>
NOWLERT_EMAIL_MICROSOFT_TENANT_ID=<your-directory-tenant-id>
```

Store only the secret values in the host secret directory, under these
conventional names:

```text
./secrets/nowlert_email_gmail_client_secret
./secrets/nowlert_email_microsoft_client_secret
```

The production Compose definition already mounts `NOWLERT_SECRETS_DIR`
read-only at `/run/secrets`, and Nowlert reads
`/run/secrets/nowlert_email_gmail_client_secret` and
`/run/secrets/nowlert_email_microsoft_client_secret` whenever they exist, so
no `*_CLIENT_SECRET_FILE` setting is needed. Docker Swarm/Portainer operators
may instead attach Docker secrets using the same in-container filenames.

Set `NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE` or
`NOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE` only when the secret is at a
different path inside the container, and leave them empty otherwise. If a path
that is set cannot be read, Nowlert still starts: it logs "Email Alerts …
mailbox login is not configured: … secret file does not exist", leaves that
provider's login off until the file is in place, and reports
`"issue": "credential_file_unreadable"` for the provider in
`GET /api/v2/email-mailbox-providers`; the Email Alerts page shows the same
reason. The certificate and private key files of a Microsoft application work
the same way.

These files are read only when Nowlert starts. After you add, fix, replace or
rotate a client secret, certificate or private key file, restart the Nowlert
service (for example `docker compose -f compose.production.yaml restart`, or
update the stack in Portainer). Until then the provider keeps the state read
at start: a file that was unreadable stays reported as
`credential_file_unreadable`, and a rotated secret is not used. A Microsoft
application that signs in with a certificate
(`NOWLERT_EMAIL_MICROSOFT_CERTIFICATE_FILE` and
`NOWLERT_EMAIL_MICROSOFT_PRIVATE_KEY_FILE`) needs no client secret.

The application resolves each client secret in this order:

1. the explicit `NOWLERT_EMAIL_*_CLIENT_SECRET_FILE` path, when set;
2. the conventional `/run/secrets/nowlert_email_*_client_secret` file, when
   it exists; then
3. the legacy `NOWLERT_EMAIL_*_CLIENT_SECRET` environment variable.

The environment-variable secret form remains supported for upgrades, but it is
not the recommended deployment model because environment values are easier to
expose through container inspection and diagnostics.

By default the OAuth redirect URI is derived from `webui.public_url` as
`<public_url>/ui/`. The exact same URI must be registered in the operator's
Google OAuth or Microsoft Entra application. It can be overridden for both
providers with `NOWLERT_EMAIL_OAUTH_REDIRECT_URI`, or independently with
`NOWLERT_EMAIL_GMAIL_REDIRECT_URI` and
`NOWLERT_EMAIL_MICROSOFT_REDIRECT_URI`.

`webui.public_url` is empty in the supplied `config/config.example.yaml`, and
then there is no default redirect URI. Set `webui.public_url` to the HTTPS
address users open, or set one of the redirect variables above. Mailbox login
needs a client ID, a redirect URI and a client secret (or, for Microsoft 365,
a certificate); Microsoft 365 also needs `NOWLERT_EMAIL_MICROSOFT_TENANT_ID`.
While any of these is missing, mailbox login reports that OAuth (or the
Microsoft 365 tenant) is not configured by the Nowlert administrator. A
redirect URI that is not `https://` with a host is refused as not configured
safely.

Example for a self-hosted instance at `https://nowlert.example.com`:

```text
Authorized redirect URI:
https://nowlert.example.com/ui/
```

The instance-level client secret is never copied into mailbox records. Mailbox
records retain only owner-scoped OAuth state/access/refresh tokens. Existing
mailboxes created before this model remain readable for compatibility.

### Outbound proxy

Destination deliveries honour the standard proxy variables (`HTTPS_PROXY`,
`HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY`) of the container environment.
Without a proxy, Nowlert checks the address it actually connects to before
sending anything, which stops a DNS answer that changes between the check and
the connection (DNS rebinding). Through a proxy, that connection goes to the
proxy, which resolves and reaches the destination itself, so this last check
cannot run in Nowlert and is left to the proxy; the log says so once. Every
other check still applies to proxied deliveries: the destination URL must be
a credential-free `https` address on a public network unless an
administrator approved private-network delivery, and every redirect is
checked the same way, for at most three hops. Configure the proxy to refuse
private and link-local destinations if you rely on it for outbound access.

Nowlert still resolves the destination host (and every redirect host) with
the container's own DNS for that check, also when a proxy is used. On a
proxy-only network without DNS for external names, the check fails and the
delivery is refused as an unresolvable destination; this is unchanged from
earlier releases.

### Optional Datadog tracing

The image includes the Datadog Python tracer but does not use it by default.
Set `NOWLERT_DDTRACE_ENABLED=true` to start Nowlert under `ddtrace-run`, and
configure it with the standard Datadog settings (`DD_SERVICE`, `DD_ENV`,
`DD_VERSION`, `DD_AGENT_HOST`, `DD_TRACE_AGENT_PORT` and, if wanted,
`DD_APPSEC_SCA_ENABLED` and `DD_IAST_ENABLED`). The supplied Compose file
does not pass these variables through, so add them to the service's
`environment`. Without the flag, Nowlert starts normally.

## Portainer stacks

Use absolute host paths in `.env`, for example:

```dotenv
NOWLERT_CONFIG_DIR=/opt/nowlert/config
NOWLERT_LOG_DIR=/opt/nowlert/logs
NOWLERT_SECRETS_DIR=/opt/nowlert/secrets
NOWLERT_STATE_DIR=/opt/nowlert/state
NOWLERT_EXTERNAL_BACKUP_DIR=/mnt/nowlert-backups
```

Pin a versioned image for production rather than relying only on `latest`.

## Persistent recovery boundary

Before an upgrade, keep a matched backup of:

- `config`;
- `state`;
- external `secrets`, when used;
- the deployment definition; and
- the currently running image reference/digest.

Keep Nowlert's state volume (`/nowlert/state`) on a filesystem that no other
heavy writer shares: not the target of other containers' data, image pulls,
bulk copies or another application's backups. Every database commit syncs the
database file, and on a shared filesystem that sync waits while other
writers' data is written out; requests then wait for seconds. Nowlert's own
state backups write their copy in small paced chunks for the same reason.

Nowlert CE 27.0.0 uses database schema **21** and migrates supported older
state transactionally. A matched backup is required for safe rollback after
state has changed; do not start an older image against a newer live database.

## Upgrading

1. Read the release notes of every version between the one you run and the
   target version.
2. Take the matched backup described in
   [Persistent recovery boundary](#persistent-recovery-boundary).
3. Set `NOWLERT_IMAGE` in `.env` to the new version (or its digest), then run
   `docker compose -f compose.production.yaml pull` and
   `docker compose -f compose.production.yaml up -d`.
4. Check `docker logs --tail 100 nowlert-ce`, sign in, and send a test
   notification to one destination.

## Rollback

Rolling back the image and rolling back the state are separate decisions:

1. identify the last known-good version and digest;
2. determine whether private state changed incompatibly;
3. if required, restore the matched pre-upgrade state/config/secret backup;
4. pin the known-good version/digest; and
5. verify health/login/routing/delivery before restoring traffic.

Never point an older image at a database schema it cannot open.
