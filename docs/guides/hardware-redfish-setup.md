# Connect Supermicro, Dell iDRAC, and HPE iLO to Nowlert CE

This walkthrough covers token creation, controller subscriptions, and delivery
verification, including destination setup and built-in route assignments.
Nowlert receives pushed events; it does not need the controller password for
normal operation.

```text
Controller Event Service → authenticated HTTPS POST → Nowlert Redfish route → Discord
```

## Before you begin

- Run Nowlert CE 27.0.0 or later, which accepts chunked request bodies and
  acknowledges iLO callbacks with HTTP 200.
- Have a Discord webhook and a Nowlert account allowed to edit its destination.
- Use a Redfish API client with a controller account permitted to create event
  subscriptions. These credentials authenticate setup calls to the controller;
  the Nowlert token authenticates callbacks in the opposite direction.
- Make the HTTPS callback reachable from the controllers' management network.
  Verify certificate and TLS compatibility on the actual firmware.

Substitute your own addresses, channel names, and controller contexts for the
ones in the screenshots.

## Validation status

Test events sent directly to the three vendor endpoints are acknowledged with
HTTP 204 for Dell iDRAC and Supermicro and HTTP 200 for HPE iLO, and appear as
DELIVERED in Nowlert. Such checks validate receiver authentication and routing;
they do **not** prove that a controller can reach the receiver.

All three controllers accepted subscription creation with HTTP 201. The current
controller-originated validation results are:

| Controller | Result |
|---|---|
| HPE iLO4 2.81 | Verified: controller test reached Nowlert through the dedicated callback listener and was delivered to the hardware Discord destination, HTTP 200, attempt 1. |
| Dell iDRAC8 2.86.86.86 | Verified: a native User Login callback reached the separate compatibility listener and was delivered to the hardware Discord destination, HTTP 200, attempt 1. The iLO listener has no TLS cipher in common with this firmware. |
| Supermicro 03.24 | Native Send Test Event delivered through an isolated HTTP relay, HTTP 200. TLS negotiation still stalls. |

An iLO subscription whose callbacks keep failing exhausts its delivery retries
and is removed by the controller. Subscription creation and acceptance of a test
action alone are not delivery proof.

Nowlert acknowledges the controller's chunked request with HTTP 200, so the
controller does not retry it and keeps the subscription. Read the subscription
back a few minutes after a test: if it is gone, its callbacks are failing. A
subscription that is still present after a test does not prove its long-term
health.

![HPE iLO Redfish events in Nowlert Delivery history with the selected event's message, outcome and transport information](../images/hardware-setup/hpe-native-image-delivery.png)

The screenshot above shows HPE iLO events in Delivery history, not a
controller-originated test. The callback log and subscription readback below document the native HPE
test separately; a delivery record alone does not verify controller emission.

For this older iLO, use a dedicated, controller-restricted HTTPS listener on
the Docker host (port 18443 in the examples) that accepts TLS connections
without SNI and forwards directly to Nowlert; no buffering adapter is needed.
Nowlert CE 27.0.0 and later accept chunked HTTP bodies natively and acknowledge
`/redfish/hpe` with HTTP 200. TLS
certificates and the no-SNI listener are still an instance-specific
configuration. The main website listener remains separate. Do not assume this
configuration also works for the controller configuration examples.

## 1. Issue a hardware token

1. Open **Security** (select your account name at the bottom of the sidebar).
2. Under **Event API tokens**, choose **+ New token**. The **Issue Event API
   token** dialog opens. Its help text says the token is for an external
   application that posts normalized events to `/api/v2/events` and that the
   value is shown once.
3. In **Name**, enter `Hardware Redfish controllers`.
4. In **Allowed integrations**, the list of the configured integrations where
   each click adds or removes one (no Ctrl needed), click **Supermicro**,
   **HPE iLO**, and **Dell iDRAC** and nothing else. Administrators also see
   **All sources (administrator only)**; do not use it for a controller token.
   Leave **Custom source identifiers** empty. A separate token per controller
   is also possible and allows independent rotation.
5. In **Requests per minute**, keep the default 60 or set the limit you need.
6. Choose **Issue token**. A **Shown once** dialog titled with the token name
   displays the value next to a **Copy** button; Nowlert stores only its digest
   and cannot show it again. Copy the value into your password manager, then
   choose **I saved it**.

![Issue Event API token dialog with only Supermicro, HPE iLO and Dell iDRAC ticked, before the token is issued](../images/hardware-setup/nowlert-token-scope.png)

Although the dialog describes the normalized Event API, these source-scoped
tokens also authenticate the corresponding vendor Redfish receivers.

The **Event API tokens** list then shows the new row with its name,
**Issued credential · version 1**, the allowed integrations, the rate limit as
`60/min`, **Never used**, and an **Active** status. The value itself is never
listed; if it is lost, use **Rotate** to issue a new one. You paste the value
into each controller's subscription as the `X-Nowlert-Token` header value
(section 3).

![Event API tokens list with the hardware token; the list never shows a token value (temporary token deleted afterwards)](../images/hardware-setup/nowlert-token-list.png)

## 2. Configure the destination and assign built-in routes

1. Open **Destinations**, then **+ New destination** and choose **Discord**.
2. Enter a name (for example **Discord – Operations**, the destination in the
   delivery captures below), a channel label and the Discord webhook URL. Keep
   the destination active.
3. Open **Manage routes**. Select **HPE iLO Redfish**, **Dell iDRAC Redfish**, and
   **Supermicro Redfish** for a shared hardware channel, or assign each route to
   its own destination. Search `Redfish` to find them.
4. Choose **Done**, then **Add destination** or **Save changes**.

The image supplies these routes on a fresh instance. Assign them rather than
creating duplicate routes. Start with broad filters for the first test.

## 3. Choose the callback endpoint

Replace `nowlert.example.com` with the HTTPS address reachable from the
controller's management network.

| Controller | Callback | Required token scope |
|---|---|---|
| Supermicro | `https://nowlert.example.com/redfish/supermicro` | `supermicro` |
| Dell iDRAC | `https://nowlert.example.com/redfish/dell` | `dell_idrac` |
| HPE iLO | `https://nowlert.example.com/redfish/hpe` | `hpe_ilo` |

Events use POST and `Content-Type: application/json`. Send the credential in
`X-Nowlert-Token`, or `Authorization: Bearer <token>`. Do not put it into a URL,
public screenshot, or committed JSON file.

Check DNS, routing, firewall access, and receiver certificate trust from the
controller network. A successful request from an operator's laptop alone does
not check that path.

## 4. Discover the controller's Event Service

Using a Redfish API client authenticated to the controller, read
`GET /redfish/v1/EventService`. Follow the subscription collection link returned
by that resource. Firmware generations differ; an SMTP settings screen configures
email delivery and is not a Redfish subscription editor.

The controllers inspected for this walkthrough were Supermicro firmware 03.24,
iDRAC8 firmware 2.86.86.86, and iLO4 firmware 2.81. Their authenticated capabilities
must be checked before treating the examples below as a supported configuration.

### HPE iLO4

HPE documents event subscriptions starting with iLO4 2.30, using the collection
`/redfish/v1/EventService/EventSubscriptions/`. Its documented `HttpHeaders`
format is an object. A payload for initial validation is:

```json
{
  "Destination": "https://nowlert.example.com/redfish/hpe",
  "EventTypes": ["StatusChange", "ResourceUpdated", "ResourceAdded", "ResourceRemoved", "Alert"],
  "HttpHeaders": {"X-Nowlert-Token": "<private-token>"},
  "Context": "Nowlert HPE hardware alerts",
  "TTLCount": 999999,
  "TTLUnits": "days"
}
```

HPE reserves TTLCount `999999` for a perpetual subscription; verify the returned
value after creation. With a finite TTL, renew before expiry. HTTP 201
means the subscription was created, not that delivery was tested. See
[HPE's iLO4 subscription documentation](https://github.com/HewlettPackard/ilo-rest-api-docs/blob/master/source/includes/_ilo4_subscribing.md)
and [iLO4 Event Service TTL reference](https://hewlettpackard.github.io/ilo-rest-api-docs/ilo4/#ttlcountdefault).

Submit this JSON as a POST to the subscription collection using your controller
credentials. Keep `Content-Type: application/json`. Save the resource URL returned
in `Location`, then GET that resource to verify the stored destination and TTL.

![Token-free API readback of the configured iLO subscription](../images/hardware-setup/hpe-subscription-record.png)

This is a rendered record of the actual API readback, not an iLO WebUI page.
The subscription was created through Redfish, not through iLO's SMTP settings.

### Dell iDRAC8 and Supermicro

The usual collection is `/redfish/v1/EventService/Subscriptions`, but follow
the link on the device rather than assuming it exists. Verify supported
event types, authentication-header support, privileges, and licensing on the
installed firmware. Do not copy an iDRAC9 telemetry payload into iDRAC8.

If the controller cannot send the authentication header, use a restricted
header-injecting relay. Keep the Nowlert receiver authenticated. The relay must
accept only the intended controller traffic and must keep its token private.

See [Dell's iDRAC8 Event Service reference](https://www.dell.com/support/manuals/en-in/poweredge-r730/idrac8_redfishapiguide_2.70.70.70/eventservice?guid=guid-8491e00c-bd99-4cbd-ad54-8506993ef5a9&lang=en-us)
and [Supermicro's Event Service reference](https://www.supermicro.com/en/support/manuals/product/software/redfish-user-guide-4-0/Content/general-content/event-service.htm).
The latter describes newer firmware and does not establish compatibility with
the older 03.24 controller.

On the inspected iDRAC8 and Supermicro firmware, the accepted subscription payload
uses an **array** for `HttpHeaders`, unlike iLO4's object:

```json
{
  "Destination": "https://nowlert.example.com/redfish/dell",
  "Protocol": "Redfish",
  "EventTypes": ["StatusChange", "ResourceUpdated", "ResourceAdded", "ResourceRemoved", "Alert"],
  "HttpHeaders": [{"X-Nowlert-Token": "<private-token>"}],
  "Context": "Nowlert Dell hardware alerts"
}
```

For Supermicro, change the destination to `/redfish/supermicro` and choose a
matching context. POST to the collection returned by that controller's Event
Service and GET the new resource returned in `Location`. Preserve the path's
trailing slash when required by the device; do not forward credentials across
an unexpected redirect.

![Stored Dell subscription; TLS delivery remains unverified](../images/hardware-setup/dell-subscription-record.png)

![Stored Supermicro subscription; TLS delivery remains unverified](../images/hardware-setup/supermicro-subscription-record.png)

These two images are also rendered, token-free API readback records. The firmware
omitted `HttpHeaders` from its GET response; the omission alone does not prove
the token was absent from the submitted configuration.

Both records (and their source files under `images/hardware-setup/records/`)
show the subscriptions to the original TLS listener, to which end-to-end
delivery is not verified. The Dell and Supermicro native deliveries described
later in this guide go through the separate compatibility listener and the
HTTP relay; TLS delivery to the original listener is not verified for either
controller. The records use RFC 5737 documentation
addresses and example subscription identifiers.

## 5. Test the full controller path

1. Read back the new subscription and check its destination and enabled status.
   Redact authentication headers before capturing it.
2. Use the test-event action advertised by the device's Event Service, if present.
   Do not create a real hardware fault to test notification delivery.
3. Check Nowlert **Delivery history** for the correct integration, Redfish input,
   route, destination, and delivered outcome.
4. Confirm the card in the output channel and compare its message and severity
   with the controller's test event.
5. Record the firmware version and test time. For expiring subscriptions, record
   the renewal mechanism too.

A receiver response (200 for HPE, 204 for other vendor endpoints) is an
acknowledgement, not proof of destination delivery.
Check delivery history separately. Repeated identical events can be deduplicated.

### Safe test actions used on the inspected firmware

Follow the action target advertised by the device. The observed calls were:

| Firmware | POST action | JSON body |
|---|---|---|
| iDRAC8 2.86.86.86 | `/redfish/v1/EventService/Actions/EventService.SubmitTestEvent` | `{"MessageId":"USR0030"}` |
| Supermicro 03.24 | `/redfish/v1/EventService/Actions/EventService.SendTestEvent` | `{"EventType":"Alert"}` |
| iLO4 2.81 | `/redfish/v1/EventService/Actions/EventService.SubmitTestEvent/` | Use the full example below. |

```json
{
  "EventType": "Alert",
  "EventID": "replace-with-a-unique-id",
  "EventTimestamp": "2026-10-02T01:00:00Z",
  "Severity": "OK",
  "Message": "Delivery check from the controller. No hardware fault.",
  "MessageID": "iLOEvents.2.0.ServerPowerOn",
  "MessageArgs": [],
  "OriginOfCondition": "/redfish/v1/Systems/1"
}
```

Replace the event ID and UTC timestamp for each test. This invokes a test
event action; it does not power on the server. A successful action response means
the controller accepted the request, not that the callback succeeded.

After delivery, GET the subscription again after its retry window (for iLO,
wait more than three minutes) and confirm that the subscription remains.

## Troubleshooting

| Symptom | Check |
|---|---|
| Subscription POST returns 201, but no event arrives | Test from the controller and inspect callback access/TLS logs; creation does not test connectivity. |
| No common TLS cipher suite | Compare receiver and controller TLS capabilities. The verified iDRAC8 callback uses the separate compatibility listener described below. |
| TLS handshake times out | Check the controller network, trust, firmware, and server handshake logs. Some Supermicro firmware stalls during TLS negotiation; see the HTTP relay below. |
| iLO subscription disappears after a test | Inspect retries and acknowledgement status; use Nowlert CE 27.0.0 or later, which acknowledges iLO with HTTP 200. |
| HTTP 401 | Check token scope, owner status, revocation, expiry, and rate limit. A rate-limited token currently returns 401, not 429. |
| HTTP 400/413 | Check JSON/framing and body size. Nowlert CE 27.0.0 and later accept bounded chunked bodies natively. |
| Callback succeeds but output is missing | Check the destination route, filters, enablement, and Delivery history. |

For the dedicated no-SNI TLS listener used in this iLO4 test, see
[Legacy iLO4 callback listener](ilo4-local-tls-listener.md). This separate deployment
configuration is not automatically installed by the Nowlert image.

## Screenshot checklist for a completed controller test

- Hardware token scope and the token list, with no token value (section 1).
- Controller subscription destination and status, with authentication redacted.
- Nowlert delivery details showing the Redfish input and delivered result.
- The resulting destination card.

Collect the delivery and output evidence from a controller-originated test for
each vendor. The iLO, Dell (User Login) and Supermicro deliveries described
above are verified on their documented listeners. A test event does not prove a real fault/recovery pair.

## Expanded event coverage

The subscription screenshots above show subscriptions to Alert and
StatusChange events. To receive more, subscribe to all five event types the
controllers advertise (StatusChange, ResourceUpdated, ResourceAdded,
ResourceRemoved and Alert). With that scope, iLO also sends
ResourceAdded/ResourceRemoved events, and Dell accepts an additional
subscription with all five types. Supermicro 03.24 does not apply an
event-type change sent with PATCH; create a new subscription with all five
types and a short context such as `NOWLERT-ALL`, as in the
[HTTP relay example](#supermicro-an-http-relay). Read each subscription back to
confirm its saved types; a saved scope does not prove that every event type is
delivered.
See the [coverage audit](centralized-event-coverage.md) for the observed results.

For repeated iLO ResourceAdded/ResourceRemoved messages, keep broad source intake
and use a narrow destination block rule. The [coverage audit](centralized-event-coverage.md#keep-broad-ilo-intake-without-flooding-a-destination)
shows the saved rule and actual filtered outcomes. Avoid filtering every Ok event,
which can also suppress useful hardware recovery notifications.

## Dell: a separate TLS listener

iDRAC8 2.86.86.86 cannot negotiate TLS with the listener used for iLO, so Dell
callbacks need their own compatibility listener, for example a reverse proxy at
`https://192.0.2.10:18445/redfish/dell`.

Configure that listener for TLS 1.2 with RSA/AES-CBC only, using an RSA
certificate. Restrict it to the controller IPs that use it, and restrict each
vendor path to its own controller IP. Have each path inject its own
source-scoped Nowlert Bearer token, stored privately on the proxy host. Leave the
website and iLO listeners unchanged. Legacy RSA key exchange lacks forward
secrecy. This is a private compatibility deployment, not a service provided by
the Nowlert image and not a recommended public website TLS configuration.

Create a Dell subscription with all five advertised event types and the new
callback URL, then read it back. Existing subscriptions can stay in place. A
controller-originated event then appears in the proxy log as
`192.0.2.11 POST /redfish/dell 204`, and in Nowlert **Delivery history** with
the Redfish input, the destination, **Delivered**,
attempt 1 and **HTTP 200**. Native Dell delivery is verified for an
informational **User Login** event. A real hardware fault/recovery pair from a
Dell controller is not verified.

The capture below shows a physical-disk sequence (Warning "is reporting a
predictive failure", Critical "has failed", OK "status returned to normal")
sent to the Redfish receiver from sample Redfish payloads, to show how these
events look in Delivery history and Discord; the selected Critical event's
response is **HTTP 200**.

![Delivery history filtered to the Dell iDRAC source: a physical-disk predictive-failure, failed and returned-to-normal sequence sent from sample Redfish payloads, the selected Critical "Physical disk 0:1:2 has failed" event with HTTP 200](../images/monitoring-setup/dell-native-delivery-sanitized.png)

In Delivery history, select your Dell event and check its input, route, destination and Delivered outcome without publishing controller addresses.

## Supermicro: an HTTP relay

On Supermicro 03.24, TLS negotiation stalls on both HTTPS listeners, so
Supermicro callbacks need a separate HTTP relay, for example at
`http://192.0.2.10:18446/redfish/supermicro`, accepting only the Supermicro
controller IP. Hardware event contents travel unencrypted on the LAN. The
controller sends no token; the relay injects a privately stored, Supermicro-only
Nowlert token. Existing website and HTTPS listeners stay unchanged. This relay
is deployment configuration, not installed by the Nowlert image.

Create the subscription with a payload like this one and read it back:

```json
{
  "Destination": "http://192.0.2.10:18446/redfish/supermicro",
  "Protocol": "Redfish",
  "Context": "NOWLERT-ALL",
  "EventTypes": ["StatusChange", "ResourceUpdated", "ResourceAdded", "ResourceRemoved", "Alert"]
}
```

The controller's existing subscriptions can stay in place. No additional
Nowlert route is needed.

The controller's native `SendTestEvent` action returns HTTP 200. The relay log
then records `192.0.2.12 POST /redfish/supermicro 204`, and Nowlert shows **Send
Test Event**, Redfish input, the hardware Discord destination, **Delivered**,
attempt 1 and **HTTP 200**. This proves controller-native test delivery, not a
real hardware fault/recovery pair.

This firmware can answer a Destination PATCH with HTTP 200 and keep the old URL;
always check the saved subscription rather than relying on PATCH status.

### Check severities with the controller's test event

Invoke the controller's `EventService.SendTestEvent` action twice, once with
Warning and once with OK severity, and give each a message that says there is
no hardware fault. Each action should return HTTP 200. In Nowlert **Delivery
history**, the Warning event and the Successful event should each be delivered
to Discord on attempt 1 with HTTP 200 and no error.

These callbacks come from the controller itself, not from a mock server or an
HTTP client posting directly to Nowlert. They show native transport and severity
classification; they do not show physical fault detection or a real hardware
fault/recovery pair. Supermicro 03.24 still needs the HTTP relay above.

![Supermicro Redfish events in Nowlert Delivery history with the selected event's message, outcome and transport information](../images/monitoring-setup/supermicro-native-test-pair.png)

On iDRAC8, a test-event request can return HTTP 201 without a matching Warning
or Successful delivery reaching Nowlert. Action acceptance is not delivery:
confirm each test in **Delivery history**, as shown for Dell above.

When iDRAC's global `IPMILan.1#AlertEnable` setting is **Enabled**, logins by
management clients produce informational `USR0030` login-audit events. A
callback after a test request may carry these instead of the requested test
event; they are not evidence of a critical/recovery pair. To keep login audits
from trusted management clients out of a destination, use **Session audit
suppression** in that destination's Dell iDRAC filter (see
[Dell iDRAC](../dell-idrac.md)); do not add duplicate routes or remove that rule
to compensate for a test event that has not arrived.
