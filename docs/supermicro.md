# Supermicro BMC / IPMI

Nowlert provides a Supermicro integration through the explicit
`/redfish/supermicro` endpoint, using the `supermicro` routing key. Supermicro
has only the **Redfish** input: Nowlert still recognises BMC alert email, but
there is no Supermicro SMTP route and a Fallback route never matches a
catalogued integration, so that email is not delivered.

On firmware 03.24 the BMC stalls during TLS negotiation, so its Redfish Event
Service subscription points at an HTTP relay that accepts only the BMC's
address and adds the Supermicro-only token, as described in
[Supermicro: an HTTP relay](guides/hardware-redfish-setup.md#supermicro-an-http-relay).
Configure the subscription URL as the relay address, for example:

```text
http://192.0.2.10:18446/redfish/supermicro
```

BMC firmware that completes TLS can use the HTTPS address that fronts Nowlert
(for example `https://nowlert.example.com/redfish/supermicro`). With the
production Compose file and no HTTPS front end, the plain HTTP listener is
host port `18080` (for example `http://192.0.2.164:18080/redfish/supermicro`).

Use `X-Nowlert-Token` when the BMC supports custom subscription headers. If
it cannot send a header, place the endpoint behind a trusted reverse proxy that
injects the token. Never expose an unauthenticated Redfish endpoint to an
untrusted network.

Create the source-scoped token under **Event API tokens** on the
**Security** page (select your account name at the bottom of the sidebar), allowing only Supermicro. Routing is configured in the WebUI, not in
`config.yaml`: create the destination under **Destinations**, then edit it,
open **Manage routes** and select the built-in **Supermicro Redfish** route.
The [hardware Redfish setup guide](guides/hardware-redfish-setup.md) shows the
complete flow.

Thermal, fan, power, memory, storage, security, firmware, network, chassis, and
availability categories share a consistent server-hardware presentation.
Native delivery from a Supermicro BMC (firmware 03.24) is verified through the
HTTP relay; TLS negotiation with that firmware stalls, so it cannot post to an
HTTPS address directly. Other BMC firmware can differ in registries, fields and
TLS support, so start with the BMC's test event.

