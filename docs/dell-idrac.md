# Dell iDRAC

Nowlert provides a Dell iDRAC integration through `POST /redfish/dell`,
using the `dell_idrac` routing key. Dell iDRAC has only the **Redfish** input:
Nowlert still recognises iDRAC alert email, but there is no Dell iDRAC SMTP
route and a Fallback route never matches a catalogued integration, so that
email is not delivered.

Use this Redfish Event Service destination:

```text
https://nowlert.example.com/redfish/dell
```

Use the HTTPS address that fronts Nowlert, as in the
[hardware Redfish setup guide](guides/hardware-redfish-setup.md). With the
production Compose file and no HTTPS front end, the plain HTTP listener is
host port `18080` (for example `http://192.0.2.164:18080/redfish/dell`).

Authenticate with a source-scoped header token where supported. Otherwise use
a trusted token-injecting reverse proxy. The adapter recognizes storage, power,
thermal, memory, network, security, firmware, chassis, and availability events
and retains safe operator actions.

Destinations, routes and tokens are managed in the WebUI, not in
`config.yaml`. Create a source-scoped Event API token for Dell iDRAC under
**Event API tokens** on the **Security** page (select your account name at the bottom of the sidebar), create the destination under
**Destinations**, then edit it, open **Manage routes** and select the built-in
**Dell iDRAC Redfish** route. The
[Dell iDRAC Redfish routing guide](guides/dell-idrac-redfish-routing.md) walks
through each step.

Trusted management systems can generate routine `USR0030` and `USR0032`
login/logout audit records over REDFISH, IPMI over LAN, or another management
transport. These successful session records can be handled without delivery
for each destination: open **Filtering**, choose the destination, choose
**Dell iDRAC**, and list the trusted client addresses, one per line, under
**Session audit suppression → Trusted management client IPs**, then save. The
addresses become a block rule of that destination's Dell iDRAC filter, so each
destination keeps its own list.

Older versions kept one global list in the Dell iDRAC integration settings
record (`suppress_ipmi_session_audit_from`). Nowlert moves such a list into a
block rule on every destination that receives Dell iDRAC routes and then deletes
the global record, so do not set it through
`PUT /api/v2/integration-settings/dell_idrac`: the value would not stay.

The filter requires all three signals: a Dell iDRAC notification, message ID
`USR0030` or `USR0032`, and an exact configured source address. Transport text
is deliberately irrelevant. Failed logins, untrusted addresses, and all other
security events continue through normal routing. Suppressed events are logged
as handled so the BMC does not retry them.

Nowlert does not call the iDRAC API, poll Lifecycle Controller data, or need
permanent administrative credentials. Native delivery from Dell iDRAC8
(firmware 2.86.86.86) is verified. Other iDRAC releases can differ in
registries and fields, so begin with a harmless test alert.
