# Synology DSM integration

Nowlert includes Synology DSM ingestion through SMTP and an authenticated
native HTTP endpoint:

```text
POST /synology/events
```

Nowlert accepts DSM's custom JSON webhook (checked with DSM 7.3.2 and Hyper
Backup events) and DSM email over SMTP with STARTTLS (checked with DSM 7.1.1).
Other warning, failure and operational events arrive through the same two
paths; their wording depends on the DSM version.

Synology documents custom webhook providers under **Control Panel >
Notification > Webhook**. DSM 7 supports custom providers, GET or POST
selection, configurable parameters, notification rules, and event-template
variables such as `%HOSTNAME%`:

- [DSM 7 Webhooks](https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/system_notification_webhook?version=7)
- [DSM 7 Events and notification variables](https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/system_notification_filter?version=7)
- [DSM 7 notification rules](https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/system_notification_rule?version=7)

The exact variables and resulting request depend on the installed DSM version
and selected event, so Nowlert reads a small, versioned set of fields and keeps
everything else as message text.

## Supported events

- system health, DSM updates, temperature, fan, memory, and CPU events;
- storage pools, volumes, RAID, cache, and capacity;
- disks, drives, bad sectors, and S.M.A.R.T. tests;
- Hyper Backup, Active Backup, restore, and Snapshot Replication;
- UPS, battery, power outage, and power-recovery events;
- packages and services;
- authentication, login, certificate, malware, firewall, and blocked-IP events;
- network and NAS availability events.

## Nowlert routing

Current releases use database-authoritative Destinations and Routes managed
through the WebUI. Synology supports two independent normalized inputs:
**SMTP** and **HTTP**, each with its own built-in route.

When both DSM email notifications and the native webhook are used, open each
intended destination under **Destinations**, choose **Edit → Manage routes**
and select both built-in routes, **Synology SMTP** and **Synology HTTP**.

Synology is a catalogued integration, so a **Fallback SMTP** or **Fallback
HTTP** route never matches its events. If the Synology route for a transport
is not assigned, disabled or filtered out, events received through that
transport are not delivered.

Do not add legacy `outputs` or `routing` sections to current
`platform_database_v1` configurations. Destination credentials and Route
assignments are persisted in the platform database.

## SMTP input

Configure DSM email notifications to use Nowlert's SMTP listener. Detection
accepts Synology/DiskStation branding in the sender or subject and bounded DSM
notification subjects. It does not require a particular private domain or NAS
hostname.

The parser accepts text, HTML, and multipart email, extracts labelled fields,
and produces concise cards instead of repeating the complete email. Useful
labels include NAS name, model, severity, event time, storage pool, volume,
disk, package, task, user, and source IP. Unknown layouts still produce a
bounded Synology notification.

## Native webhook contract

The JSON representation is:

```json
{
  "schema": "nowlert.synology.v1",
  "source": "synology-dsm",
  "event_type": "backup",
  "title": "Synthetic Hyper Backup failure",
  "message": "Synthetic backup task stopped because the destination was unavailable.",
  "severity": "error",
  "status": "active",
  "timestamp": "2026-07-15T12:45:00Z",
  "metadata": {
    "nas_name": "synthetic-dsm-01",
    "task": "Synthetic Nightly Backup",
    "storage": "synthetic-backup-vault"
  }
}
```

The same fields may be sent as `application/x-www-form-urlencoded`. Form
providers use flat fields such as `nas_name`, `model`, `storage_pool`,
`volume`, `disk`, `package`, `task`, `username`, and `source_ip` instead of the
nested `metadata` object.

Keep `schema` and `source` literal. Map only variables exposed by the installed
DSM notification template into `title`, `message`, `timestamp`, and operational
fields. Prefer an `event_type` of `availability`, `backup`, `disk`, `network`,
`package`, `power`, `replication`, `security`, `storage`, or `system`; otherwise
Nowlert performs bounded keyword classification.

Severity accepts `debug`, `info`, `information`, `notice`, `warning`, `warn`,
`error`, `critical`, or `success`. An explicit `resolved`, `recovered`, or
`restored` status takes precedence over failure wording retained in the title.

## Authentication and network boundary

Create the token in the WebUI: open **Security** (select your account name at
the bottom of the sidebar) and, under **Event API tokens**, choose **+ New
token**. Select **Synology** under **Allowed integrations**. The value is shown
once. If `http.shared_secret` is set in `config.yaml`, that secret is also
accepted.

Send the token in a header:

```text
X-Nowlert-Token: PASTE_SYNOLOGY_EVENT_API_TOKEN
```

`Authorization: Bearer PASTE_SYNOLOGY_EVENT_API_TOKEN` is accepted as well. For
DSM custom providers that cannot add a header, the Synology endpoint also
accepts one query token:

```text
http://192.0.2.164:18080/synology/events?token=PASTE_SYNOLOGY_EVENT_API_TOKEN
```

Use the private direct address, restrict the host port to the management
network, and avoid a reverse proxy that records query strings. Nowlert
suppresses HTTP access logs. Duplicate query tokens and duplicate form fields
are rejected.

## Test the receiver

With the production Compose file, host port `18080` maps to container port
`8080`. Create the Synology token described above, then from a source
checkout test the packaged JSON event. `read -rs` keeps the token out of the
shell history and the terminal:

```bash
read -rs -p 'Synology Event API token: ' TOKEN; echo

curl -sS -o /dev/null -w 'missing_token=%{http_code}\n' \
  -H 'Content-Type: application/json' \
  --data @tests/fixtures/synology/backup_failure.json \
  http://127.0.0.1:18080/synology/events

curl -sS -o /dev/null -w 'authenticated=%{http_code}\n' \
  -H 'Content-Type: application/json' \
  -H "X-Nowlert-Token: ${TOKEN}" \
  --data @tests/fixtures/synology/backup_failure.json \
  http://127.0.0.1:18080/synology/events

unset TOKEN
```

Expected responses are `401` and `204`. A `401` on the second request means
the token is wrong or does not allow **Synology**.

Replay the packaged test email after the SMTP listener is ready (port `8025`
in the production Compose file):

```bash
python3 scripts/replay_email.py \
  tests/fixtures/synology/storage_degraded.eml \
  --host 127.0.0.1 \
  --port 8025
```

## Other DSM versions and events

Another DSM version or event family usually works through the same webhook or
SMTP path. Check it with DSM's built-in test (email and a custom POST
provider), then look at the event in **Delivery history**. If an event's
fields or wording are not recognised, report it as a compatibility issue with
the DSM version, NAS model and transport, and a sanitized copy of the event
(no hostnames, addresses, tokens or URLs).

## Rollback

Disable the DSM email/custom webhook target, then in **Destinations** open each
destination that receives Synology alerts, choose **Edit → Manage routes** and
clear the Synology routes. If the HTTP listener is still used by UniFi,
Portainer, or Proxmox, keep it enabled. Other sources and routes are unchanged.
