# Send Portainer alerts to Nowlert and Discord

Portainer Business Edition sends its native Alerting notifications to Nowlert's
HTTP receiver. Assign the built-in **Portainer HTTP** route to a destination,
enable every applicable Portainer alert rule, and choose delivery policies in
Nowlert's centralized **Filtering** page.

```text
Portainer alert rule → internal Alertmanager → authenticated webhook
→ Nowlert Portainer HTTP route → destination filtering → Discord
```

## Requirements

- Portainer Business Edition with native Alerting; the illustrated installation
  runs 2.45.1 LTS.
- Nowlert CE 27.0.0 or later, which accepts the source-scoped token in the
  Portainer webhook URL.
- Connectivity from the Portainer server to the published Nowlert HTTP listener.

## 1. Assign the Portainer route

In Nowlert, edit the desired destination, open **Manage routes**, select
**Portainer HTTP**, choose **Done**, and save. The capture shows the route
picker of a destination filtered to Portainer; the same steps apply to the
destination you use, for example an **Operational** Discord destination. Leave centralized filtering at
the desired delivery policy; do not narrow the source subscription by severity.

![Manage routes filtered to Portainer with Portainer HTTP selected; another account's owner name is masked](../images/portainer-setup/route-assignment.png)

## 2. Issue a scoped token

Open **Security** (select your account name at the bottom of the sidebar) and, under **Event API tokens**, choose
**+ New token**. The **Issue Event
API token** dialog opens:

1. In **Name**, enter `Portainer centralized alerts`.
2. In **Allowed integrations**, click only **Portainer** (each click adds or
   removes one integration). Do not choose
   **All sources (administrator only)**, and leave **Custom source
   identifiers** empty.
3. In **Requests per minute**, keep the default 60 or set the limit you need.
4. Choose **Issue token**. A **Shown once** dialog displays the value with a
   **Copy** button; Nowlert stores only its digest and cannot show it again.
   Copy the value, keep it private, then choose **I saved it**.

The token list afterwards shows the name, **Portainer** under **Allowed
integrations**, `60/min`, **Never used** and **Active**, never the value. You
paste the value once, as the `token` query value of the webhook URL in section
3.

![Issue Event API token dialog with only Portainer ticked, before the token is issued](../images/portainer-setup/token-scope.png)

The token authorizes event submission for Portainer, not administrator API access.
The same token works on the native Portainer receiver in the fixed image.

## 3. Configure the webhook channel

In Portainer, open **Alerting → Settings**, edit the **internal** alert manager,
enable it, and add an enabled **Webhook** notification channel:

| Field | Example |
|---|---|
| Name | Nowlert centralized alerts |
| Notification type | Webhook |
| URL | `http://NOWLERT_HOST:18080/portainer/alerts?token=YOUR_PORTAINER_TOKEN` |

Use the actual published HTTP port, not the SMTP port. Portainer's channel
accepts a URL and cannot supply the token header. Keep this direct HTTP callback
on a trusted private network; use a compatible HTTPS listener when crossing a
network boundary. Keep the token out of public screenshots and proxy query logs.

![Webhook channel with a credential-free example URL](../images/portainer-setup/webhook-channel.png)

The screenshot uses an unsaved placeholder URL to keep the real token private.

Choose **Save Settings**. The alert manager must show **connected**, **Enabled:
Yes**, and the configured channel count. Its **Test** action checks manager
reachability; it does not emit a webhook notification.

![Saved connected and enabled internal manager](../images/portainer-setup/alert-manager-enabled.png)

## 4. Enable all applicable rules

Open **Alerting → Rules**, set **Items per page** to **All**, and enable every
rule that applies to your environments. The built-in list depends on the
Portainer version. The captures below show Portainer 2.45.1, which lists 13
rules:

- Backup Failure, Brute Force Attack, High Authentication Failures (Single User),
  TLS Certificate Expired, and Environment Down.
- Environment High CPU, Memory, and Network Usage.
- Etcd Unhealthy, Kubernetes API High Request Latency, TLS Certificate Expiry,
  Kubernetes API Unhealthy, and Node NotReady.

Newer versions add further Kubernetes and add-on rules; Portainer 3.1.0 lists
16, including Image Vulnerabilities and the add-on store's Bytes Near Capacity
and Key Count Near Capacity rules. High Authentication Failures (Single User)
and the two add-on store rules are Warning; the others show Critical (Image
Vulnerabilities is set per severity, and the CPU, memory and network rules
also have warning and info thresholds). Enable the rules your version lists
that apply to your environments.

![Enabled Portainer alert rules in Portainer 2.45.1, each with its Critical or Warning severity badge; the account area at the top right is masked](../images/portainer-setup/all-rules-enabled.png)

![The final Node NotReady rule is enabled](../images/portainer-setup/node-rule-enabled.png)

Kubernetes rules require a compatible Kubernetes environment; enabling them on
a Docker-only installation does not create Kubernetes telemetry. Thresholds and
evaluation periods still determine when Portainer emits an alert. Check
**Silenced Alerts** for source-side suppression before relying on the stream.

Native Alerting is not a complete Docker event or Portainer audit-log export.
Enabling all rules forwards the available alert stream, not every container
start/stop action or every raw metric sample. Nowlert can filter only events
that the source emits. Keep firing and resolved notifications available.

## 5. Verify delivery

Check **Active Alerts** in Portainer and **Delivery history** in Nowlert for the
same alert. Inspect the destination response and verify receipt in Discord.
A test request sent directly to the receiver proves authentication and routing but does
not prove that Portainer emitted the callback. Do not label the manager's
reachability Test as end-to-end delivery proof.

### Receiver and routing check

A clearly labelled test Portainer envelope sent directly to the receiver returns
HTTP 204 and is delivered to Operational through Portainer HTTP, attempt 1,
Discord HTTP 200. This verifies the receiver and destination path; it is not a
Portainer-originated alert.

### Check native rule emission

A check temporarily set **High Authentication Failures (Single User)**
to a positive threshold of **1**, retaining its five-minute window and Warning
severity. Two deliberately invalid logins for the existing administrator caused
Portainer to create an active alert. No password or production workload changed.

![Portainer-generated active warning](../images/monitoring-setup/portainer-native-active-alert.png)

Nowlert recorded **High Authentication Failures (Single User) [warning]** as
`firing`, delivered with destination HTTP **200**, at Unix timestamp
`1790995110`. This was emitted by Portainer's native evaluator, not submitted
directly to the receiver. The [token-free delivery record](../images/monitoring-setup/records/portainer-native-validation.json)
contains the evidence.

The threshold was restored to **10** over **5 minutes**, still enabled. Change
thresholds only temporarily and with approval; restore the saved production
values immediately afterwards. The earlier nonexistent-user and
zero-threshold checks did not establish native emission.

![Production threshold restored](../images/monitoring-setup/portainer-threshold-restored-new.png)

After restoration, Portainer emitted the matching `resolved` callback. Nowlert
delivered it with HTTP **200** at Unix timestamp `1790995291`. Both native
lifecycle deliveries are present in the record above.

In Delivery history, verify distinct Portainer firing and resolved attempts
with successful destination responses; consult the dated validation record
above.

## Troubleshooting

| Symptom | Check |
|---|---|
| HTTP 401 | Use the Portainer-scoped token and the image containing the URL-token fix. Do not disable authentication. |
| HTTP 400 | Send the native Portainer Alerting envelope, not a stack deployment webhook or arbitrary Alertmanager JSON. |
| Manager connected, no events | Check enabled rules, thresholds, evaluation periods, environment compatibility, and silences. |
| Event received, no destination delivery | Check Portainer HTTP assignment and centralized destination filtering. |
| Connection timeout | Test reachability from the Portainer server to the published HTTP port. |

See the [integration reference](../portainer.md) and the
[event coverage audit](centralized-event-coverage.md).
