# Supermicro BMC / IPMI

Nowlert provides a Supermicro integration through the explicit
`/redfish/supermicro` endpoint, using the `supermicro` routing key. Supermicro
has only the **Redfish** input: Nowlert still recognises BMC alert email, but
there is no Supermicro SMTP route and a Fallback route never matches a
catalogued integration, so that email is not delivered.

Configure the BMC Redfish Event Service subscription URL as:

```text
http://nowlert.example:8080/redfish/supermicro
```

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
Real BMC firmware compatibility is pending representative hardware
validation.

