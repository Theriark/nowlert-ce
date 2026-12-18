# Collect supported source events before centralized filtering

Configure sources to emit their broadest supported notification stream, then
apply destination policies in Nowlert **Filtering**. Source-specific limitations
still apply: an alerting subscription is not a universal audit-log export.

## Widen each source's subscription

| Source | Common narrow default | Broadest supported setting |
|---|---|---|
| Home Assistant | One error-only automation | Enabled forwarders for warning/error logs, updates, repairs, persistent notifications and lifecycle events, alongside your existing automations. |
| TrueNAS | SMTP sent to another relay | The Nowlert SMTP host and port with matching security, and an enabled Email alert service at level Info. |
| HPE iLO4 | Alert and StatusChange only | All five advertised event types. iLO accepts a PATCH of the existing subscription (HTTP 200). |
| Supermicro | Alert and StatusChange only | A subscription with all five types. Some firmware ignores a PATCH, so create a new subscription and read it back. |
| Dell iDRAC8 | Alert and StatusChange only | This firmware rejects a subscription PATCH with HTTP 405; create an additional subscription with all five types (HTTP 201). |
| Xen Orchestra backup reports | Reports only on Skipped and failure | **Report when: Always** on every backup job, including configuration/metadata jobs. |
| Portainer BE Alerting | Alert manager disabled, no channels, rules disabled | The internal alert manager enabled, an authenticated Nowlert channel, and all available rules enabled. Delivery checks are in the Portainer tutorial. |

All three controllers' Event Services advertise exactly:

```json
["StatusChange", "ResourceUpdated", "ResourceAdded", "ResourceRemoved", "Alert"]
```

Use the firmware's advertised event types rather than inventing unsupported
values. Existing routes and destinations are not affected. Dell's additive
subscription overlaps the older subscription for Alert and StatusChange; review
duplicate callbacks before retiring an old subscription during a planned change.

For Xen Orchestra, choose **Always** on every supported backup job and leave
report compaction/success suppression disabled when full reports are needed.
Review the reporting details of each job as well. This setting does not export all XO tasks or audit logs.

Portainer thresholds, evaluation periods, Kubernetes-only rules, Alertmanager
grouping/inhibition, and source-side silences can affect the emitted stream.
Enabling every rule does not turn native Alerting into a raw Docker-event feed.

![HPE iLO resource events in Nowlert Delivery history with a memory error event selected](../images/portainer-setup/ilo-expanded-event-delivery.png)

![All six Xen Orchestra jobs report Always; the job names are masked](../images/portainer-setup/xen-backup-report-coverage.png)

Inspect each intended Xen Orchestra job and set Report when to Always; preserve its existing schedule.

## Reproduce and verify

1. Read the source's advertised capabilities and current subscriptions/settings.
2. Enable the broadest supported event types or reporting condition.
3. Read the configuration back, then send a safe source-originated test.
4. Confirm receipt and delivery or filtering in Nowlert.
5. Maintain delivery policies centrally; monitor source subscription health too.

Use the [hardware tutorial](hardware-redfish-setup.md),
[Xen Orchestra tutorial](xen-orchestra-to-discord.md), and
[Portainer tutorial](portainer-to-discord.md) for the setup steps.

The [Home Assistant tutorial](home-assistant-to-discord.md) includes portable
alert forwarders; the [TrueNAS tutorial](truenas-to-discord.md) uses Info as the
minimum alert level. These cover native alert streams, not universal telemetry
or audit exports.

## Keep broad iLO intake without flooding a destination

After expanding iLO to all advertised event types, ResourceAdded/ResourceRemoved
messages can arrive repeatedly with severity Ok. They are native controller
events; polling software, for example, can create transient resources.

In this example the Criticals destination blocks only the combination of severity
`ok` and either `iLOEvents.0.9.ResourceAdded` or `iLOEvents.0.9.ResourceRemoved`.
The UI's configured conditions are a block policy, not an allowlist. The source
subscription stays broad; other message IDs, warnings/failures, and other recovery
messages are not matched. **Routing Flow** shows the suppressed events as filtered.
Resource creation/removal with Ok is intentionally suppressed for this destination;
use a separate unfiltered destination if those events are operationally useful.

![Saved narrow iLO block rule](../images/hardware-setup/ilo-resource-filter.png)

![Routing Flow counters for the year: 1,155 delivered and 133 filtered out as destination decisions](../images/hardware-setup/ilo-resource-filter-proof.png)

## Avoid duplicate alerts across monitoring tools

When several tools watch the same systems, give each condition one owner. For
example, Checkmk keeps device availability and hardware faults, Prometheus owns
configuration-reload health, and Grafana owns telemetry-query availability and
staleness. Enable resolved notifications in Grafana contact points and
Alertmanager (`send_resolved: true`) so each problem has a matching recovery.

See the [Grafana tutorial](grafana-to-nowlert.md),
[Prometheus tutorial](prometheus-to-nowlert.md),
[hardware tutorial](hardware-redfish-setup.md) and
[UniFi tutorial](unifi-to-discord.md) for source-side tests.

## TV and media-box connectivity noise

Televisions and media boxes that power off create availability noise. This
example filters those events centrally in Nowlert while keeping source
collection enabled:

| Integration / destination | Blocked conditions |
|---|---|
| UniFi Network / Security | Client `tv-*` or `box-*`, client connected/disconnected events |
| Checkmk / Criticals | Host `tv-*` or `box-*`, IoT availability or ping services; host availability notifications |
| Zabbix / Criticals | Host `tv-*` or `box-*`, ICMP ping/unavailable/unreachable/offline problem names |
| Home Assistant / Security | TV/box Chromecast socket and webOS system logs; webOS error logs also covered when the sender omits device identity |

Availability recoveries are blocked alongside the expected power-off problems.
This avoids an orphan “recovered” notification when a television is switched on.
Device names must follow the TV-/BOX- convention, or be added explicitly to the
matching rule. The unnamed webOS fallback suppresses that integration's error
logs as a class; it cannot distinguish individual error messages with the current
Home Assistant filter fields. Other Home Assistant components remain unaffected.

To check such rules, send labelled test callbacks and confirm in **Routing
Flow** that they are filtered with no destination delivery attempt, and that
server connectivity and unrelated TV/box service faults still deliver. Test
callbacks check the filtering pipeline; they do not show that a device was
physically powered off.
