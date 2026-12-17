# Send Xen Orchestra alerts to Microsoft Teams with Nowlert CE

Xen Orchestra can send infrastructure and backup notifications by SMTP. Nowlert
CE receives those messages directly, identifies the Xen Orchestra source,
normalises the useful fields, applies a deterministic route, and renders a
Microsoft Teams card in the message style selected on the destination
(**Modern Card** by default, or **Classic Card**).

```text
Xen Orchestra
    |
    | SMTP
    v
Nowlert CE
    |
    | Xen Orchestra SMTP route
    v
Microsoft Teams
```

This guide targets the current Nowlert CE platform model: destinations and
routes are created in the WebUI and stored in the platform database. Do not add
legacy `outputs:` or `routing:` sections to `config.yaml`.

## 1. Confirm the SMTP listener

The default listener is:

```yaml
smtp:
  enabled: true
  host: 0.0.0.0
  port: 8025
```

Publish the port only to the networks or source addresses that need to send
mail. If the path is not fully trusted, enable STARTTLS and optionally SMTP AUTH
as described in [SMTP security](../smtp-security.md).

## 2. Point Xen Orchestra at Nowlert

In Xen Orchestra, configure the SMTP transport used for normal notification
mail:

- SMTP server: the hostname or address of the Nowlert host;
- port: the published Nowlert SMTP port;
- encryption/authentication: match the Nowlert SMTP security configuration;
- recipient: use the address expected by the Xen Orchestra notification
  configuration. Nowlert receives the SMTP message directly; it does not poll a
  mailbox.

Use a routine backup/task notification for the first test rather than creating
an artificial failure.

## 3. Create the Microsoft Teams destination

In **Destinations** in the Nowlert WebUI:

1. select **+ New destination** (the editor opens titled **Add destination**);
2. choose the type **Microsoft Teams** (workflow or incoming webhook delivery);
3. give it a clear name such as `Infrastructure - Teams`;
4. enter the Teams workflow or incoming webhook URL in the write-only
   **Webhook URL** field;
5. under **Connection and presentation**, keep **Message style** on
   **Modern Card** or choose **Classic Card**, and optionally fill
   **Channel / workflow** for display;
6. save it; and
7. use the destination test action before attaching production routes. The
   test sends a Nowlert-owned notification rendered in the selected style.

The credential is not returned by normal read APIs after it is stored.

## 4. Assign the Xen Orchestra route

In **Destinations**, edit the Teams destination and open **Manage routes**.
Select **Xen Orchestra SMTP**, choose **Done**, then **Save changes**. Keep the
destination and route enabled. No extra route needs to be created.

Use **Filtering** to narrow destination-specific events when needed. Xen
Orchestra is a named integration, so a wildcard (Fallback) route never matches
its events. Only an assigned **Xen Orchestra SMTP** route delivers them;
without one, the event is not delivered.

## 5. Send a real safe notification

Run or wait for an ordinary Xen Orchestra backup/task that already produces an
email notification.

The expected path is:

```text
Xen Orchestra SMTP message
  -> SMTP input
  -> Xen Orchestra detection/parser
  -> normalised event
  -> Xen Orchestra SMTP route
  -> Teams destination
  -> Modern Card or Classic Card
```

## 6. Verify the result

Before any real mail arrives, check the Teams card Nowlert will build. In
**Destinations**, choose **Preview** on the Teams destination. The dialog shows
a **Severity** selector, a **Message style** selector, a **Routing** summary
with **Manage routes**, an editable **Message** text and the **Preview output**
area with **Copy**, **Send test delivery** and **Generate preview** buttons.
There are no visible Source or Title fields: Preview builds one sample event
for each route selected under **Routing**, using that route's own source.

1. Under **Routing**, check which routes are selected. To preview only Xen
   Orchestra, choose **Manage routes**, keep only **Xen Orchestra SMTP**
   selected and choose **Done**. The assignment itself is changed in the
   destination editor (section 4), not here.
2. Pick a **Severity**. The list contains the severities declared by the
   selected routes; when none of them declares any, it offers the default
   severities. A route that declares severities is only previewed when the
   chosen severity is in its list. Xen Orchestra declares no severities, so
   **Xen Orchestra SMTP** is previewed for every severity you pick.
3. Choose **Generate preview**. The output is JSON. With one route it is an
   object with a `route` entry (the route's id, name, integration and input)
   and a `preview` entry; the Teams payload itself is under `preview.payload`.
   With several routes it is an object with a `severity` value, a
   `message_style` value and an `outputs` list holding one such `route` and
   `preview` entry per route. **Message style** offers **Modern Card** and
   **Classic Card** for Teams and opens on the style saved on the destination
   (section 3); the payload follows the style you select here.
4. If no route is selected, or none of the selected routes supports the chosen
   severity, the output stays empty and an error message names the reason.

Preview never sends data. **Send test delivery** in the same dialog does contact
Teams, one delivery per previewed route.

Preview is a rendering check, not proof that mail reaches the destination. To
verify the real path, send one synthetic Xen Orchestra test message (for
example the Xen Orchestra test email to the Nowlert SMTP listener) and look for
it in **Delivery history**.

Then check **Delivery history** in Nowlert for that test message and confirm:

- source/integration is Xen Orchestra;
- the expected route and Teams destination were selected; and
- the delivery outcome is successful.

Then compare the delivered Teams card with the original Xen Orchestra message.
The useful operational fields should be visible without having to scan the full
raw email.

No capture of a current Teams card is packaged yet. The image below is a
historical v3.1.0 presentation example; current Modern and Classic cards differ
from it, and the user portrait next to the thread control is masked (see the
[screenshot policy](screenshot-privacy.md)). Use the card delivered by
your own test, or the destination preview in the Nowlert WebUI, as the
reference for the current layouts.

![Historical v3.1.0 Microsoft Teams Xen Orchestra notification; the sender name, the user portrait and the organisation name in the footer are masked](../images/v3.1.0-teams-xen-orchestra.png)

## Why use Nowlert in the middle?

The value is not just forwarding mail. Nowlert gives the notification a shared,
source-aware path:

- Xen Orchestra is detected as an integration rather than treated as arbitrary
  mail;
- vendor-specific content is normalised before routing;
- destination selection is deterministic and auditable;
- Teams receives destination-aware presentation; and
- the same operational model can also serve Discord, Slack, Email, Nowlert
  Mobile and generic webhooks.

## Troubleshooting

### Xen Orchestra cannot connect to SMTP

Confirm the published port, firewall rules, STARTTLS requirements and SMTP AUTH
settings. If TLS is enabled, make sure Xen Orchestra trusts the certificate.

### Mail arrives but Teams does not

Check the Xen Orchestra route, the destination's filters, its enabled state and
Delivery history. Test the Teams destination independently to separate routing
problems from destination credential/network problems.

### Duplicate notifications

Check for multiple destinations that have **Xen Orchestra SMTP** assigned, or
for more than one Xen Orchestra route that targets the same destination. A
wildcard (Fallback) route never matches Xen Orchestra events, so it cannot be
the source of a duplicate.

## Next step

Run Nowlert CE from the public repository and use the same model for the other
infrastructure systems that already report by SMTP, HTTP, Redfish or, through
Email Alerts, to a connected mailbox:

- <https://github.com/Theriark/nowlert-ce>
