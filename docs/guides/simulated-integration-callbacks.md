# Simulated integration callbacks

When a source cannot easily be made to emit a real fault and its recovery, you
can check the Nowlert side with a simulated callback: an HTTP request you send
yourself, in the application's native format, to the same receiver path the
application uses. A delivered simulated callback shows that receiver
authentication, parsing, routing, filters and the destination work for that
condition. It does **not** show that the source system emits the event; use the
source's own test action for that (see [the tutorial index](infrastructure-tutorials.md)).

## 1. Issue a temporary token

Open **Security** (select your account name at the bottom of the sidebar) and,
under **Event API tokens**, choose **+ New token**. Under **Allowed
integrations**, tick only the integration you are testing, keep the rate limit
low, and choose **Issue token**. The value is shown once. Revoke the token when
the check is finished.

## 2. Prepare a native payload

Use a body in the application's own format, with `Content-Type:
application/json`. The receiver path you post to (step 3) selects the
integration's parser, and the body must match that integration's native
format; a body that does not is refused with **400** and nothing is routed. For
example, a simulated UniFi Drive alarm posted to `/unifi/drive` must keep the
native `alarm_id` field and the `Alarm "..." was triggered` text.

Prepare one body for the problem and one for its recovery, so that you can
check both lifecycle states.

## 3. Send it to the integration's receiver path

Post the body to the path the application itself uses, for example:

| Integration | Receiver path |
|---|---|
| Portainer | `/portainer/alerts` |
| UniFi Network, Protect, Drive | `/unifi/network`, `/unifi/protect`, `/unifi/drive` |
| Dell iDRAC | `/redfish/dell` |
| Supermicro | `/redfish/supermicro` |
| HPE iLO | `/redfish/hpe` |

Send the token in an `X-Nowlert-Token` header or as `Authorization: Bearer
<token>`:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'Content-Type: application/json' \
  -H "X-Nowlert-Token: $NOWLERT_TEST_TOKEN" \
  --data @problem.json \
  https://nowlert.example.com/portainer/alerts
```

The receiver answers:

- **204** when it accepted the request (**200** on `/redfish/hpe` and
  `/semaphore/events`);
- **401** when the token is missing, wrong, not allowed for this integration or
  over its rate limit; and
- **400** when the body is not valid JSON or does not match the native
  format of the integration that owns the path.

Acceptance by the receiver is not delivery.

## 4. Check routing and delivery

Open **Delivery history** and select the event. Confirm the detected
integration, the input, the route, the destination, the event status (problem
or recovery) and the outcome. A **Delivered** outcome with the destination's
HTTP response (for example HTTP 200) shows the full Nowlert path worked. If no
delivery appears, check that the integration's route is assigned to the
destination and enabled: a wildcard (Fallback) route never delivers events of
a named integration.

## Check a destination block rule

A simulated callback is also a safe way to check a noise filter. For example,
if a destination's UniFi Network filter blocks `Network Accessed` /
`networkaccessed` and `Blocked by Firewall` / `blockedbyfirewall`:

1. send one simulated callback for each blocked event;
2. expect the receiver to answer **204**, the filtered-out count in **Routing
   Flow** to rise by one per callback, and no new delivery to that destination;
   and
3. send a callback for an event the rule must not catch (for example
   `Internet Disconnected`) and confirm that it is delivered.

Apply equivalent rules to other destinations that also receive these events.
