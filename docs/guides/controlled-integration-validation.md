# Controlled integration delivery validation

When a source cannot easily be made to emit a real fault and its recovery, you
can check the Nowlert side with simulated callbacks. This example exercised four
integrations on a Nowlert test installation. Each request used a payload in the
application's native format, a temporary source-scoped token, and the real
selected route and destination. The temporary test tokens were revoked
afterwards. Titles or event context identify these callbacks as **SIMULATION**.

| Integration | Conditions exercised | Assigned destination | Receiver | Delivery |
|---|---|---|---|---|
| Portainer | Firing, resolved | Operational | 204 for both | Delivered, HTTP 200 for both |
| UniFi Drive | Backup task failed, completed | Storage | 204 for both | Delivered, HTTP 200 for both |
| Dell iDRAC | Predictive disk failure, recovery | Criticals | 204 for both | Delivered, HTTP 200 for both |
| Supermicro | Thermal warning, recovery | Criticals | 204 for both | Delivered, HTTP 200 for both |

[Token-free delivery records](../examples/integration-validation-2026-10-02.json)
record the observed event status, outcome and destination HTTP response. Portainer,
Dell and Supermicro used run `SIMULATION-20261002T223937Z`; Drive used
`SIMULATION-20261002T224106Z`. A simulated Drive alarm must keep the native
`Alarm "..." was triggered` text shape, or it is not parsed as a Drive alarm.

These results establish receiver authentication, parsing, routing and destination
delivery for the exercised conditions. They do **not** establish that Portainer,
UNAS, iDRAC or Supermicro emitted the requests; use each source's own test
action for that. See [the tutorial index](infrastructure-tutorials.md) for native
configuration steps.

## Central UniFi noise filter

In this example, the Security destination's enabled UniFi Network filter also blocks:

- `Network Accessed` / `networkaccessed`.
- `Blocked by Firewall` / `blockedbyfirewall`.

The destination's other block rules stay in place. Two labelled callbacks sent
through the receiver returned HTTP 204, incremented the filtered count by two, and
produced zero destination deliveries. Clause checks also confirmed that
`Internet Disconnected` and `Internet Restored` did not match this new rule.
Apply equivalent policies to other destinations if they also receive these events.
