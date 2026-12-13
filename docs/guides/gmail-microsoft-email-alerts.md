# Gmail and Microsoft Email Alerts: rules and delivery

Use Nowlert Email Alerts to connect a mailbox, classify matching messages and
forward actionable notices through existing routes and destinations. Each
installation has its own provider application credentials; each mailbox owner
consents to read-only access. Credentials are not bundled in the Nowlert image.

## Choose a provider walkthrough

- [Gmail: Google project, OAuth, mailbox connection and verification](gmail-email-alerts.md)
- [Microsoft 365 / Outlook: Entra, certificate or secret, connection and verification](microsoft-email-alerts.md)

The examples use `https://nowlert.example.com/ui/`. Replace the hostname with the
canonical HTTPS URL of your installation and register the exact callback,
including the trailing slash. The browser must reach that URL; the container
must reach the provider APIs. The Google callback and Microsoft Web callback are
OAuth redirects, not SMTP listeners or Nowlert integration webhooks.

## No-IP and OpenAI status rules

These rules are shared by the same owner's Gmail and Microsoft mailboxes. Add a
mailbox condition if a rule should apply to just one connection. Avoid duplicate
provider-specific copies of an otherwise identical rule.

1. Connect the mailbox and verify **Healthy** and a recent **Last sync**.
2. Inspect an actual message under **Email Alerts → Activity**. Verify its sender
   domain and subject before choosing conditions; display names alone are not
   reliable matching criteria.
3. Under **Email Alerts → Groups**, create **No-IP** and **OpenAI status**, or reuse
   the existing groups. A group has a name, a description, a **Quiet window
   (minutes)** and a status; leave the quiet window at `0` while validating the
   first events.
4. Under **Email Alerts → Rules**, add the following rules with **Enabled** status
   and **All conditions (AND)**. Lower priority numbers are evaluated first.

| Group | Rule | Classification | Priority | Conditions |
|---|---|---|---|---|
| No-IP | No-IP - hostname expired | Urgent | 10 | Sender domain equals `noip.com`; Subject contains `expired` |
| No-IP | No-IP - hostname expiring soon | Warning | 20 | Sender domain equals `noip.com`; Subject contains `expiring` |
| OpenAI status | OpenAI status - incident resolved | Information | 10 | Sender domain equals your verified status-email domain; Subject contains the verified OpenAI identifier; Body contains the verified resolution marker |
| OpenAI status | OpenAI status - incident updates | Warning | 30 | Sender domain equals your verified status-email domain; Subject contains the verified OpenAI identifier |

The OpenAI rows are placeholders: take the sender domain, subject identifier
and resolution wording from a real status email in your own mailbox before
relying on them. These are email classifications, not an inferred incident
lifecycle. A resolution is Information in this setup.

[OpenAI's status page](https://status.openai.com/) is run by a third-party
status provider, and older status emails used other sender domains and
resolution text (for example `statuspage.io` and `This incident has been
resolved`). Do not assume the status-page provider's website domain is also the
email sender domain. A mailbox scans one label or folder, so confirm that the
status email arrives in the label or folder the mailbox scans.

The sender-domain condition distinguishes OpenAI incident subscriptions from
OpenAI newsletters. The subject condition also prevents another vendor's
messages matching merely because they share a status-email provider. Body
conditions retrieve message content only when an enabled rule requires it;
attachments are not used for matching.

5. Save each rule. The rule editor has no test action: after the next
   synchronization, check the matched rule and classification of each message
   in **Activity**, or use **Reprocess** on a message that arrived before the
   rule existed. Check a No-IP reminder, an expiry notice, an incident update
   and its resolution, plus unrelated marketing and another vendor's status
   email as negative controls.
6. In **Destinations**, edit the target, open **Manage routes**, select **Email
   Alerts**, click **Done**, and **Save changes**. Review destination filters so
   the desired classifications are permitted.

![Email Alerts Activity: a real No-IP expiry notice matched the No-IP hostname expiring rule as Warning; the search text, the hostname in the subject, the sender line and the mailbox label are masked](../images/email-setup/noip-warning-activity-sanitized.png)

In Email Alerts → Activity, verify the intended mailbox, matched rule and Warning classification; then check destination delivery separately.

## Verify the complete path

A healthy connection and a matched rule are only part of the check:

1. Receive a new relevant email in the scanned label or folder.
2. Confirm mailbox synchronization remains healthy.
3. In **Activity**, verify the actual message, matched group/rule and severity.
4. In **Delivery history**, find the corresponding event and successful response
   for the intended destination. Inspect filtered outcomes if dispatch is absent.
5. Synchronize again and check that the same provider message has not produced
   duplicate deliveries. Do not replay historical messages just to create proof.

An expiry reminder does not confirm a hostname's current expiry or renew it.
Check the No-IP account separately if you need to confirm or renew the hostname.

## Gmail Testing apps and screenshots

A Gmail application left in Google's **Testing** publishing status gives
temporary authorization: Google expires Gmail-scope refresh tokens from external
Testing apps after seven days, after which the mailbox must be authorized again.
Publish the application for production use if the mailbox must stay connected.
See [Google's token-expiry documentation](https://developers.google.com/identity/protocols/oauth2#expiration).

![Both provider connections Healthy with Credentials configured and a recent Last sync; both account labels masked](../images/email-setup/mailboxes-healthy-sanitized.png)

Check each mailbox for Healthy, Credentials configured, and a recent Last sync; use your own account labels.

In the mailbox and activity captures above, every account label, the search
text, the sender line and the hostname in the subject are covered by solid
masks. The provider setup images illustrate API permissions; none of these
captures shows end-to-end delivery, which you check in **Delivery history**. See
the [screenshot policy](screenshot-privacy.md).

For environment variables and secret mounts, see
[deployment OAuth configuration](../deployment.md#email-alerts-oauth-applications).
