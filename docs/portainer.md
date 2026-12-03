# Portainer Alerting integration

Nowlert accepts Portainer Business Edition Alerting webhooks at:

```text
POST /portainer/alerts
```

The integration consumes notifications emitted by Portainer. It does not poll
the Portainer API, use stack-redeployment webhooks, or retain administrator
credentials.

## Compatibility

| Portainer | Edition | Transport | Validation |
|---|---|---|---|
| 2.42.0 | Business Edition | Alerting webhook | Firing and resolved events validated on NOWLERT-HOST |
| 2.42.0 | Business Edition | Alerting email | Discovery pending |

The validated webhook is an Alertmanager-compatible envelope containing one or
more alerts. Nowlert creates one normalized notification per alert. A
`firing` alert labelled `critical` or `error` becomes a failure; any other
firing alert becomes a warning. A `resolved` event maps to a successful
recovery notification.

## Current platform setup

For scoped tokens, built-in route assignment, current screenshots, and the
URL-token authentication fix, use the [Portainer tutorial](guides/portainer-to-discord.md).
The configuration below describes the legacy shared-secret setup. A legacy
shared secret is not a replacement for a Portainer-scoped platform token.

## Legacy Nowlert configuration

Generate a URL-safe secret:

```bash
openssl rand -hex 32
```

Add it to the Nowlert configuration. The same HTTP secret continues to
protect UniFi webhooks through the `X-Nowlert-Token` header.

```yaml
http:
  enabled: true
  host: 0.0.0.0
  port: 8080
  max_body_bytes: 1048576
  shared_secret: "PASTE_64_CHARACTER_HEX_SECRET"
```

`config.yaml` holds only the listener and its secret; it refuses `outputs` and
`routing` sections. Create the Discord or Microsoft Teams destination under
**Destinations** in the WebUI (the webhook goes into the write-only **Webhook
URL** field), then edit it, open **Manage routes** and select the built-in
**Portainer HTTP** route.

Do not commit the real secret or webhook URLs.

## Portainer channel

For the production Compose example, host port `18080` maps to Nowlert's
container port `8080`. On NOWLERT-HOST, configure the Portainer Alerting webhook URL
as:

```text
http://192.0.2.164:18080/portainer/alerts?token=PASTE_64_CHARACTER_HEX_SECRET
```

In Portainer:

1. Open **Additional Functionality > Alerting > Settings**.
2. Edit the enabled `internal` alert manager.
3. Add a **Webhook** notification channel.
4. Give the channel a descriptive name and enter the private direct URL.
5. Save the settings.

Portainer's alert-manager **Test** action verifies that the internal instance
is reachable; it does not emit a notification through the channel. Validate
delivery with a narrow, reversible alert rule.

## Network and authentication boundary

Prefer direct traffic between Portainer and NOWLERT-HOST's private host address.
Nginx Proxy Manager is not required for this same-host integration. Restrict
host port `18080` to the trusted management network and do not expose it to the
internet.

The query token exists because Portainer's webhook channel accepts only a URL
and cannot set `X-Nowlert-Token`. The Portainer receiver accepts exactly one
nonblank `?token=` value and validates its application scope, expiry, and rate
limit. The legacy shared-secret path compares it using a timing-safe
operation. Header authentication remains accepted on every native endpoint.

Avoid sending the query-token URL through a reverse proxy whose access logs
record query strings. Nowlert suppresses HTTP access logging, raw request
bodies, query strings, and payload identifiers.

## Event mapping

Nowlert uses these validated fields:

| Portainer field | Nowlert use |
|---|---|
| `status` | Firing or resolved state |
| `alerts[].labels.severity` | Failure for `critical`, `error`, `failure` or `failed`, otherwise warning while firing |
| `summary` / `alertname` | Card title |
| `annotations.description` | Alert message |
| `instance` | Instance field and optional host routing metadata |
| `alert_source` | Category and source field |
| `authentication_method` | Security-alert context |
| `username` | Security-alert context |
| `startsAt` / `endsAt` | Started and resolved times |

Internal rule IDs, fingerprints, group keys, generator URLs, and Portainer's
external URL are deliberately not displayed in Discord or Teams cards.

## Safe validation and rollback

Use a narrow rule with synthetic activity. The initial BE 2.42.0 validation
used **High Authentication Failures (Single User)** with a nonexistent test
username. Immediately restore the original threshold, duration, severity, and
disabled state after capture.

Final end-to-end validation used one short-lived synthetic alert submitted to
Portainer's internal Alertmanager API. Portainer emitted both firing and
resolved webhooks through its configured channel; Nowlert authenticated,
normalized, routed, and delivered both cards to development Discord. No
managed container or production workload was interrupted.

Watch Nowlert without printing configuration values:

```bash
docker logs -f nowlert-ce
```

A successful request returns HTTP `204`. Invalid authentication returns `401`,
an unsupported path returns `404`, invalid JSON returns `400`, and an oversized
request returns `413`.

To roll back, disable or remove the Portainer notification channel, then in
**Destinations** open each destination that receives Portainer alerts, choose
**Edit → Manage routes** and clear the Portainer route. Existing SMTP and UniFi
webhook inputs remain unchanged.
