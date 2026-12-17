# Centralise homelab SMTP alerts without mailbox rules

Many infrastructure products can already send email, but routing those messages
through a personal mailbox creates extra moving parts: forwarding rules, mailbox
credentials, provider dependencies and long vendor-specific messages that are
hard to scan quickly.

Nowlert CE can receive SMTP directly from supported infrastructure products,
normalise the event and route it to collaboration destinations such as Discord,
Microsoft Teams or Slack.

```text
SMTP-capable infrastructure
        |
        | direct SMTP
        v
Nowlert CE
        |
        | source detection + normalisation
        | deterministic routing
        v
Discord / Teams / Slack / ...
```

The direct SMTP listener described here does not poll a mailbox. Mailbox-based
ingestion is a separate feature, **Email Alerts**, which connects Gmail or
Microsoft 365 mailboxes through their APIs, or an IMAP / IMAPS mailbox with
its host, port, security, username and password. See the
[Gmail](gmail-email-alerts.md) and [Microsoft 365](microsoft-email-alerts.md)
guides, or the [WebUI Email Alerts section](../webui.md#email-alerts) for IMAP,
if the sending product can only reach a mailbox.

## Where this fits

The current built-in integration catalogue includes SMTP input for:

- Xen Orchestra;
- Zabbix (SMTP, or HTTP through the event API);
- Semaphore (SMTP or HTTP);
- QNAP;
- Synology (SMTP or HTTP); and
- TrueNAS.

Other integrations use HTTP or Redfish instead, and Email Alerts reads
connected mailboxes. Nowlert keeps those inputs
inside the same routing and destination model after ingestion. The
[integration catalogue](../integrations-and-inputs.md) is authoritative.

## 1. Enable the SMTP listener

The current process configuration contains listener/bootstrap settings only.
A simple trusted-network listener looks like this:

```yaml
smtp:
  enabled: true
  host: 0.0.0.0
  port: 8025
```

The SMTP listener always starts with the process; it has no on/off switch (an
`smtp.enabled` key in an older `config.yaml` is ignored). Control exposure with the port mapping and
firewall instead.

Expose the configured port only to the systems that need to send events. Host
and network firewall allowlists remain important even when TLS/authentication
are enabled.

## 2. Choose the right security boundary

For a trusted private homelab network, the backward-compatible listener can run
without SMTP authentication.

If SMTP crosses an untrusted network, enable **STARTTLS** before enabling SMTP
AUTH. Nowlert supports SMTP AUTH `LOGIN` and `PLAIN` only after STARTTLS, and
TLS 1.2 or newer is required.

A TLS-enabled listener uses mounted certificate material:

```yaml
smtp:
  host: "0.0.0.0"
  port: 8025
  tls:
    enabled: true
    certfile: "/nowlert/config/tls/cert.pem"
    keyfile: "/nowlert/config/tls/key.pem"
```

With `tls.enabled: true`, STARTTLS is required by default: plain-SMTP
appliances are rejected until they issue STARTTLS. To offer STARTTLS while still
accepting plain SMTP from a trusted LAN, add `require_starttls: false` under
`tls`.

Do not place SMTP passwords directly in tracked configuration. Use an
environment variable or mounted secret.

See [SMTP security](../smtp-security.md) for the full secure rollout procedure.

## 3. Create destinations in the WebUI

Open **Destinations**, select **+ New destination** and create the collaboration
targets you actually use. The destination editor offers these types:

- Discord;
- Microsoft Teams;
- Slack;
- Email (outbound SMTP);
- Nowlert Mobile;
- generic webhook;
- MQTT; and
- ntfy.

For Discord, Microsoft Teams, Slack, Nowlert Mobile and generic webhook, choose the
**Message style** (**Modern Card** or **Classic Card**) under **Connection and
presentation**. Destination credentials such as the **Webhook URL** are stored
as owner-scoped write-only secrets rather than being returned by normal read
APIs.

## 4. Assign dedicated routes

In **Destinations**, create or edit the target and open **Manage routes**.
Select the built-in integration SMTP routes, choose **Done**, then save the
destination with **Save changes** (or **Add destination**). For example:

```text
Xen Orchestra SMTP     -> Infrastructure Discord
QNAP SMTP              -> Storage Teams
TrueNAS SMTP           -> Infrastructure Discord
```

Use **Filtering** for destination-specific noise rules. Xen Orchestra, QNAP
and TrueNAS are named integrations, so a wildcard (Fallback) SMTP route never
matches their events. Only an assigned dedicated route delivers them; without
one, the event is not delivered. A wildcard route catches only senders that
have no built-in route of their own.

This is useful for keeping one SMTP listener while still giving each product a
clear routing policy.

## 5. Point each appliance directly at Nowlert

For every SMTP-capable infrastructure product:

1. set the SMTP server to the Nowlert host/IP;
2. use the configured SMTP port (8025 by default);
3. configure STARTTLS/authentication if your deployment requires it; and
4. send a harmless built-in test or normal operational notification.

Do not forward the event through a mailbox first unless the appliance cannot
reach Nowlert directly and you explicitly accept the extra dependency.

## 6. Verify the operational path

For each source, confirm:

- Nowlert detected the expected integration;
- the event matched the intended dedicated route;
- the selected destination received the notification; and
- **Delivery history** records the expected outcome.

Once the basic path is proven, tighten the destination's filters (in
**Filtering**) and SMTP network exposure.

No capture of this flow in the current WebUI is packaged; follow the written
steps, which match the current interface.

## Example: one homelab, several products

A small environment could use:

```text
Xen Orchestra --SMTP--\
QNAP ----------SMTP----> Nowlert CE -> Discord
TrueNAS -------SMTP---/              -> Teams

Zabbix --------HTTP-----------------> same routing/destination model
Dell iDRAC ----Redfish--------------> same routing/destination model
```

The value is not merely centralising transport. Nowlert converts separate
vendor-specific event formats into one deterministic operational routing model.

## Why this is simpler than mailbox forwarding

Direct infrastructure-to-Nowlert delivery avoids:

- personal or shared mailbox credentials;
- mailbox forwarding/rule drift;
- mailbox polling in the event path;
- cloud mail-provider availability in the event path; and
- treating a long raw email as the final operational notification.

You retain the source system as the authority for the event while Nowlert
handles normalisation, routing and destination-aware delivery.

## Run Nowlert CE

Nowlert CE is free, open source and self-hosted.

- Repository: https://github.com/Theriark/nowlert-ce
- Quick start: https://github.com/Theriark/nowlert-ce#-quick-start
