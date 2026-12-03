# Proxmox VE integration candidate

Nowlert includes fixture-validated Proxmox VE ingestion through an
authenticated native HTTP endpoint:

```text
POST /proxmox/events
```

Real Proxmox delivery has not yet been validated. Keep this integration on the
development instance until representative Proxmox VE notifications can be
tested. The parser is designed to tolerate missing fields, but synthetic
fixtures cannot prove compatibility with every Proxmox release and template.

## Supported candidate events

- backup and restore, including `vzdump` guest-result rows;
- replication;
- node and guest availability;
- cluster, quorum, and high-availability events;
- storage, Ceph, ZFS, pool, disk, and volume events;
- security, certificate, update, and general system notifications.

Events normalize to the `proxmox` source key and use dedicated Discord embeds
or Microsoft Teams Adaptive Cards.

## Nowlert configuration

```yaml
http:
  enabled: true
  host: 0.0.0.0
  port: 8080
  max_body_bytes: 1048576
  shared_secret: "PASTE_64_CHARACTER_HEX_SECRET"
```

`config.yaml` holds only the listener and its secret; destinations and routes
are managed in the WebUI and `config.yaml` refuses `outputs` and `routing`
sections. Create the Discord or Microsoft Teams destination under
**Destinations** (the webhook goes into the write-only **Webhook URL** field),
then edit it, open **Manage routes** and select the built-in **Proxmox HTTP**
route.

Do not commit the real secret or destination URLs.

## Email notifications

Proxmox has only the **HTTP** input. Nowlert still recognises Proxmox
notification email that reaches its SMTP listener, but there is no Proxmox
SMTP route and a Fallback route never matches a catalogued integration, so that
email is not delivered. Use a webhook target.

## Native webhook contract

Proxmox webhook targets use administrator-defined request templates, so
Nowlert defines an explicit versioned JSON contract instead of guessing a
release-specific payload:

```json
{
  "schema": "nowlert.proxmox.v1",
  "source": "proxmox-ve",
  "type": "storage",
  "title": "Synthetic storage warning",
  "message": "Synthetic storage usage exceeded the configured threshold.",
  "severity": "warning",
  "status": "firing",
  "timestamp": "2026-07-15T01:15:00Z",
  "metadata": {
    "node": "synthetic-pve-01",
    "storage": "synthetic-backup-store"
  }
}
```

Configure the target to send `Content-Type: application/json` and:

```text
X-Nowlert-Token: PASTE_64_CHARACTER_HEX_SECRET
```

Map Proxmox's available notification template values into the contract. Do not
copy illustrative placeholder syntax from another Proxmox release: confirm the
variables and JSON-escaping helper offered by the installed version. Keep
`schema` and `source` literal. `type` should preferably be one of `backup`,
`replication`, `storage`, `cluster`, `availability`, `security`, `guest`, or
`system`; otherwise Nowlert infers a category from the bounded text fields.

Only scalar values are accepted in `metadata`. A request with more than 64
metadata keys is rejected with `400`. Extra metadata is retained for
normalization but is not rendered in Discord or Teams cards.

## Development validation

With host port `18082` mapped to container port `8080`, verify authentication
and parsing with the committed synthetic fixture:

```bash
curl -sS -o /dev/null -w 'missing_token=%{http_code}\n' \
  -H 'Content-Type: application/json' \
  --data @tests/fixtures/proxmox/event_warning.json \
  http://127.0.0.1:18082/proxmox/events

curl -sS -o /dev/null -w 'authenticated=%{http_code}\n' \
  -H 'Content-Type: application/json' \
  -H "X-Nowlert-Token: ${TOKEN}" \
  --data @tests/fixtures/proxmox/event_warning.json \
  http://127.0.0.1:18082/proxmox/events
```

Expected responses are `401` and `204`. The authenticated request should
produce one development Discord or Teams card.

## Deferred real-system validation

Before marking Proxmox support validated:

1. record the exact Proxmox VE version and notification transport;
2. send a test notification through the configured webhook target;
3. validate one success, warning, failure, and recovery where the product can
   safely produce them;
4. validate backup, replication, node/cluster, storage, and availability
   layouts that are available in the environment;
5. confirm authentication returns `401` without the token and `204` with it;
6. confirm visible cards contain no internal IDs, secrets, URLs, or unnecessary
   infrastructure metadata;
7. replace or extend synthetic fixtures only with fully anonymized shapes.

Until this checklist is complete, leave issue #13 open and describe the
integration as a fixture-validated candidate.

## Rollback

Disable the Proxmox notification target, then in **Destinations** open each
destination that receives Proxmox alerts, choose **Edit → Manage routes** and
clear the Proxmox HTTP route. If the HTTP listener is used only by Proxmox, it
may also be disabled; otherwise keep it enabled for UniFi and Portainer. Other
sources and routes are unchanged.
