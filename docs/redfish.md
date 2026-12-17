# Redfish Event Service

Nowlert accepts bounded standard Redfish Event Service envelopes and
normalizes them through the existing notification model, router, Discord
formatters, and Microsoft Teams formatters.

## Endpoints

| Endpoint | Source key | Purpose |
|---|---|---|
| `/redfish/events` | detected vendor or `redfish` | Standards-oriented shared endpoint |
| `/redfish/supermicro` | `supermicro` | Explicit Supermicro adapter |
| `/redfish/hpe` | `hpe_ilo` | Explicit HPE iLO adapter |
| `/redfish/dell` | `dell_idrac` | Explicit Dell iDRAC adapter |

Requests must use `POST` with `Content-Type: application/json`. Authentication
may use the global `http.shared_secret` or an enabled Event API token whose
**Allowed integrations** (or custom source identifiers) include the normalized
source. Send the token in
`X-Nowlert-Token` or as `Authorization: Bearer TOKEN`.

The native HTTP input accepts both `Content-Length` and
`Transfer-Encoding: chunked`, including controller requests split across several
chunks. The decoded body remains subject to `http.max_body_bytes` (1 MiB by
default). Invalid or truncated framing returns 400, an oversized body returns
413, and a body-read timeout returns 408. Requests containing both framing
headers are rejected. Authentication headers must be in the initial header
section; trailers cannot supply or replace them.

Chunked request support does not require a buffering proxy. Older controllers
can still require a separately configured HTTPS listener for firmware-specific
TLS or SNI compatibility; the HTTP listener does not change website TLS
settings.

The dedicated `/redfish/hpe` endpoint acknowledges accepted events with an empty
HTTP 200 response for older iLO event clients. This also applies to deduplicated
events and acknowledgements while the Redfish input is disabled. Other webhook
endpoints retain their HTTP 204 acknowledgement. Neither response guarantees
successful destination delivery; verify Delivery history separately.

```yaml
http:
  enabled: true
  host: 0.0.0.0
  port: 8080
  shared_secret: ""

api:
  enabled: true
```

`config.yaml` keeps only the listener; it refuses `redfish` and `api.tokens`
sections. Create the hardware token in the WebUI under **Event API tokens** on the
**Security** page (select your account name at the bottom of the sidebar), allowing only the Redfish integrations you use; its value
is shown once. Supermicro, HPE iLO and Dell iDRAC are listed under **Allowed
integrations**. The shared `/redfish/events` endpoint needs the `redfish`
source, which is not listed there: type `redfish` under **Custom source
identifiers**. An administrator sets the duplicate-event window (for example
300 seconds) under **Filtering → Integration behavior → Redfish transport →
Edit**. Nowlert accepts at most 64 events per envelope. Duplicate fingerprints
inside the configured window get the endpoint's normal acknowledgement (`200`
on `/redfish/hpe`, `204` on the other Redfish endpoints) but are not routed
again. Raw
payloads, credentials, event fingerprints, and full management URLs are not
shown in cards or access logs.

## Validation status

Native controller deliveries are verified from HPE iLO4, Dell iDRAC8 and a
Supermicro BMC; the [hardware Redfish setup guide](guides/hardware-redfish-setup.md)
lists the firmware versions and listener setup. Other firmware versions can
change registries and fields.
Use a non-critical test event first and compare the received card with the
source controller event log.

