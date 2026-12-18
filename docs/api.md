# Backend and event API

Nowlert has a token-authenticated administration and event API
(`/api/...`). It reuses the existing dispatcher, notification model, router,
formatters, and outputs; it is not a second delivery pipeline.

The API is **enabled by default**: when `config.yaml` has no `api.enabled`
setting, Nowlert serves it, and the supplied `config/config.example.yaml` sets
`api.enabled: true`. Set `api.enabled: false` to turn off both this API and the
`/api/v2` platform API (the WebUI then cannot work). `GET /api/health` needs no
token; every other endpoint below needs an Event API token.

The local-session, owned-resource, preview, and user-scoped event contract
used by the WebUI is documented in the
[v2 authenticated platform API guide](platform-api.md).

## Authentication

Tokens are Event API tokens stored as hashes in platform state. Issue, rotate
and revoke them in the WebUI on the **Security** page (select your account
name at the bottom of the sidebar, then **Security**), under **Event API
tokens** with **+ New token**, or through
`/api/v2/tokens` ([platform API](platform-api.md)); the value is shown only
once. `config.yaml` can no longer define tokens: under the current
`platform_database_v1` model an `api.tokens` section is refused with
"api.tokens is database-managed; edit applications in the WebUI". An older
installation's YAML tokens are imported once by the one-way migration, under
their YAML names; only a name that the same owner already uses gets "Legacy "
in front ("Legacy NAME", then "Legacy NAME 2"). An enabled token whose
credential cannot be read stops the whole migration. The credential is read the
same way as for authentication: `token_sha256` is used when it holds 64
hexadecimal characters; otherwise, when `token_env` names a variable, only that
variable is used (an unset or empty variable means no credential, and
`token_file` is then not read); otherwise `token_file` is read. The file must
be a regular file, not a symbolic link, with no permission bits for the group
or for others (for example mode `0600`, `0400` or `0700`), and hold at most
4096 characters; a file that breaks any of these rules gives no credential.
(See [database-authoritative resources](database-authoritative-resources.md).)
Send a token as `Authorization: Bearer TOKEN` or `X-Nowlert-Token: TOKEN`.

Roles:

- `application`: submit only the integrations allowed for the token;
- `admin`: also access the backend administration endpoints; only an
  administrator can issue an `admin` token. An `admin` token has no source
  bypass: like an `application` token, it submits only the integrations in
  its scope.

The source scope applies to every endpoint that takes an event:
`/api/events`, and the `event.source` of `/api/preview` and `/api/test-send`.
A token whose scope does not include that source gets `401` with an empty
body, whatever its role. When the event's source is checked again after
parsing (for example, when the body names no source and the parsed event
has one outside the scope), the answer is `403` with an empty body. This
holds for every token, `admin` tokens included; a scope of `*` allows every
source. When the one-way migration imports an older installation's
`config.yaml` `admin` token that lists no `sources`, the imported token keeps
every source (`*`) and Nowlert logs a warning naming it. A token's scope
cannot be changed after it is created: to limit it, create a token with the
sources it needs and revoke the imported one.

Event API tokens are not browser sessions and cannot manage v2 platform
resources. Do not mix them with the `/api/v2` session authentication model.
The endpoints on this page do not accept a WebUI sign-in: the WebUI's preview
and **Send test** use the `/api/v2` platform API with your session.

## Endpoints

| Method | Path | Access | Result |
|---|---|---|---|
| GET | `/api/health` | public when enabled | version, uptime and `boot_id` (32 hex characters, new at every start) |
| POST | `/api/events` | application/admin | normalized event submission |
| GET | `/api/config` | admin | recursively masked configuration |
| PUT | `/api/config` | admin | validate, back up, atomically replace, reload |
| POST | `/api/config/validate` | admin | schema errors without saving |
| GET | `/api/logs` | admin | last 200 sanitized application-log lines |
| POST | `/api/preview` | admin | real Discord or Teams formatter payload |
| POST | `/api/test-send` | admin | route through configured outputs |

Example generic event:

```bash
curl -sS \
  -H 'Authorization: Bearer TOKEN' \
  -H 'Content-Type: application/json' \
  --data '{
    "schema":"nowlert.event.v1",
    "source":"home_lab",
    "title":"Synthetic warning",
    "message":"A bounded application event.",
    "severity":"warning",
    "status":"active",
    "timestamp":"2026-07-15T21:00:00Z"
  }' \
  http://127.0.0.1:18080/api/events
```

The token must allow `home_lab`, and a route for `home_lab` (or a wildcard
fallback route) must be assigned to at least one enabled destination under
**Destinations → Edit → Manage routes**.

## Configuration safety

`GET /api/config` returns `<configured>` for secret leaves. Sending that masked
document back in `PUT /api/config` preserves the existing secret values. The
service validates before writing, copies the current file into a private
`backups` folder (mode `0700`) next to `config.yaml`, keeping the file's own
mode, uses an atomic replace, reloads configuration under a lock, and retains
the ten newest backups. `config.yaml` holds only the bootstrap settings;
destinations, routes and Event API tokens live in platform state and are not
changed by `PUT /api/config`. Listener bind address, port, maximum request
size, SMTP transport, and TLS settings require a controlled container restart.
Audit records omit bodies, credentials, and query strings and are created mode
`0600`.

The API should remain on a trusted network or behind TLS termination in Nginx
Proxy Manager. Do not publish port 8080 directly to the Internet. Apply
firewall restrictions, issue each application its own Event API token with
only the integrations it needs, rotate or revoke tokens in the WebUI, and
configure conservative per-token rate limits.
