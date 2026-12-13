# SMTP security

Nowlert can protect its SMTP listener with explicit STARTTLS and SMTP
AUTH. Both features remain disabled by default so existing trusted-network SMTP
deployments remain compatible.

## Threat model

Without TLS, SMTP message content and credentials can be observed or modified by
anyone able to intercept traffic between the sender and Nowlert. SMTP AUTH by
itself does not protect credentials because `LOGIN` and `PLAIN` encode rather
than encrypt them.

Nowlert therefore does not advertise or accept SMTP AUTH before TLS.
Authentication requires STARTTLS support and TLS 1.2 or newer.

TLS and authentication do not replace network controls. Restrict the published
SMTP port to the intended appliance/source addresses with host and network
firewalls.

## Backward-compatible default

A configuration containing only:

```yaml
smtp:
  host: "0.0.0.0"
  port: 8025
```

continues to operate without TLS or authentication.

Security is activated only when `smtp.tls.enabled` or `smtp.auth.enabled` is
explicitly enabled.

## Secure enablement defaults

When TLS is enabled, `require_starttls` defaults to `true`. A sender must upgrade
the session before `MAIL`, `RCPT`, or `DATA`.

When authentication is enabled, `required` defaults to `true`. A sender must
authenticate before submitting mail.

Explicit `false` overrides are available for controlled migrations, but they
reduce protection and should not be used as the final configuration.

## STARTTLS configuration

Mount a certificate and private key into the container, then configure:

```yaml
smtp:
  host: "0.0.0.0"
  port: 8025

  tls:
    enabled: true
    certfile: "/nowlert/config/tls/cert.pem"
    keyfile: "/nowlert/config/tls/key.pem"
```

The effective behavior is equivalent to:

```yaml
    require_starttls: true
```

For a temporary TLS-available-but-optional migration:

```yaml
    require_starttls: false
```

That override permits plaintext mail and should be removed after all senders
have been migrated.

## SMTP AUTH configuration

Nowlert supports the `LOGIN` and `PLAIN` mechanisms provided by `aiosmtpd`.
They are advertised only after STARTTLS.

One fixed SMTP service account is supported:

```yaml
smtp:
  tls:
    enabled: true
    certfile: "/nowlert/config/tls/cert.pem"
    keyfile: "/nowlert/config/tls/key.pem"

  auth:
    enabled: true
    username: "nowlert"
    password_env: "NOWLERT_SMTP_PASSWORD"
    password_file: ""
```

Authentication is required by default when enabled. A temporary optional-auth
migration can explicitly set:

```yaml
    required: false
```

Do not use optional authentication as a permanent deployment mode.

## Password from an environment variable

The configuration stores the name of an environment variable, never the
password itself:

```yaml
smtp:
  auth:
    enabled: true
    username: "nowlert"
    password_env: "NOWLERT_SMTP_PASSWORD"
    password_file: ""
```

The supplied `compose.production.yaml` already passes the variable through:

```yaml
services:
  nowlert-ce:
    environment:
      NOWLERT_SMTP_PASSWORD: "${NOWLERT_SMTP_PASSWORD:-}"
```

Start from `compose.production.yaml` rather than a minimal service definition:
it keeps the non-root `user`, `read_only` root filesystem, `cap_drop: [ALL]`,
`no-new-privileges`, `tmpfs` and `init` settings, and mounts
`NOWLERT_SECRETS_DIR` read-only at `/run/secrets`. Certificates under
`config/tls` are already inside the mounted `config` directory.

Define `NOWLERT_SMTP_PASSWORD` in `.env` or through the Portainer
environment-variable interface. Do not commit it to the repository.

## Password from a Docker secret or mounted file

Set `password_env` to an empty string and configure `password_file`:

```yaml
smtp:
  auth:
    enabled: true
    username: "nowlert"
    password_env: ""
    password_file: "/run/secrets/nowlert_smtp_password"
```

With the supplied `compose.production.yaml`, put the password in the host
`secrets` directory as `nowlert_smtp_password`; that directory is already
mounted read-only at `/run/secrets`.

For Docker Swarm, add an external secret to the service from
`compose.production.yaml` (keep its other settings):

```yaml
services:
  nowlert-ce:
    secrets:
      - nowlert_smtp_password

secrets:
  nowlert_smtp_password:
    external: true
```

The container runs as a non-root user (`NOWLERT_UID`/`NOWLERT_GID`, default
`1000:1000`), so the file must be readable by that user: for example owned by
that user with mode `0400` or `0600`. A file owned by root with mode `0600`
cannot be read and startup fails. Swarm secrets are mounted readable by
default; set the secret's `uid`, `gid` and `mode` if you narrow that.

Exactly one usable source must be configured when authentication is enabled:
`password_env` or `password_file`. Startup fails when both or neither are usable.
A single trailing LF or CRLF is removed from a file-based secret because Docker
secret files commonly end with a newline. Other spaces are preserved.

## Certificates

The configured certificate should match the hostname used by sending
appliances. Use a certificate issued by an authority the appliances trust
whenever possible.

A self-signed certificate can be used for controlled testing, but each sender
must explicitly trust it or support certificate-verification exceptions. Avoid
disabling certificate verification globally.

Recommended permissions, with the files owned by the container's runtime user
(`NOWLERT_UID`/`NOWLERT_GID`, default `1000:1000`):

```bash
sudo chown 1000:1000 config/tls/cert.pem config/tls/key.pem
chmod 644 config/tls/cert.pem
chmod 600 config/tls/key.pem
```

The container does not run as root, so a key file owned by root with mode
`0600` cannot be read, and startup fails with "smtp.tls.certfile and
smtp.tls.keyfile could not be loaded."

Restrict access to the private key and include certificate renewal in normal
operations. Never deploy a certificate or key copied from the repository's
tests: the test suite generates its own throwaway TLS material at run time,
and production needs a certificate issued for your SMTP host name.

## Startup validation

Nowlert fails startup when an enabled security mode is incomplete, including:

- authentication enabled without TLS;
- missing or unreadable certificate/private key;
- empty SMTP username;
- missing or empty password environment variable;
- missing, unreadable, or empty password file;
- both password sources configured; or
- invalid boolean settings.

Errors identify the invalid setting but never include password values or AUTH
payloads.

## Sender compatibility

Before rollout, confirm each appliance supports the security mode you intend to
enforce:

- explicit STARTTLS on the configured SMTP port;
- TLS 1.2 or newer;
- certificate hostname and trust validation;
- SMTP AUTH `LOGIN` or `PLAIN` after STARTTLS; and
- the configured service-account username/password.

Some infrastructure appliances support STARTTLS but cannot authenticate, while
others authenticate but cannot trust a private certificate authority. Validate
each sender independently.

## Rollout procedure

1. Keep firewall allowlisting in place.
2. Mount the certificate and private key.
3. Enable TLS in Nowlert and leave authentication disabled.
4. Restart the container and verify `STARTTLS` is advertised.
5. Configure and test STARTTLS on every sender.
6. Configure the SMTP username and one password source.
7. Enable authentication in Nowlert.
8. Restart and test every sender through the normal parser, router, and output
   path.
9. Review logs for delivery failures without enabling protocol-level credential
   logging.

For a phased rollout, explicit optional overrides can be used briefly. Document
the deadline for removing them.

## Rollback

To restore the legacy listener:

```yaml
smtp:
  host: "0.0.0.0"
  port: 8025

  tls:
    enabled: false

  auth:
    enabled: false
```

Restart the container, restore the previous sender settings, and retain firewall
restrictions. Certificate and secret mounts may remain present while their
features are disabled.

## Scope

SMTP security does not add implicit SMTPS, multiple SMTP accounts, mutual TLS,
certificate provisioning/renewal, or mailbox polling. HTTP/API authentication,
destination credentials, browser sessions, and Event API token controls are
separate platform security boundaries.
