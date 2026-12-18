# Gmail email alerts in Nowlert CE

Connect a Gmail mailbox, classify No-IP hostname notices, and send matching
messages through Nowlert's Email Alerts route. Google OAuth is configured once
by the installation administrator; mailbox owners sign in with Google rather
than entering their Google password or application secret into Nowlert.

## Before you start

- Use a Nowlert build containing Email Alerts and deployment-owned OAuth support.
- Have access to a Google Cloud project and the Gmail mailbox you will monitor.
- Make the Nowlert HTTPS URL reachable from the browser completing consent.
- Allow the container outbound HTTPS access to Google's authorization and Gmail APIs.
- Keep the existing persistent state and secrets mounts when updating the stack.

Examples use `https://nowlert.example.com`. Substitute your own hostname in every
step. The callback is **`https://nowlert.example.com/ui/`**, including the trailing
slash. It is an OAuth callback, not an integration webhook or ingestion token.

## 1. Enable Gmail and register the Google application

1. In Google Cloud, select the project that will own the integration.
2. Find **Gmail API** in the API Library and click **Enable**. Its service-details
   page must show **Status: Enabled**.

   ![Gmail API enabled; account header excluded](../images/email-setup/gmail-api-enabled.jpg)

3. Open **Google Auth Platform → Branding**. Complete the application's name,
   support contact and developer contact using your own details.
4. Under **Audience**, choose the audience appropriate to your account. A personal
   Gmail account uses **External**. In **Testing**, add the intended mailbox under
   **Test users**; an account not listed there cannot authorize the app.
5. Under **Data access → Add or remove scopes**, add only:

   ```text
   https://www.googleapis.com/auth/gmail.readonly
   ```

   Save the scope declaration. Google labels this a restricted scope, allowing
   the application to read email messages and settings. It does not allow sending
   mail, deleting messages or editing the mailbox. See [Google's scope reference](https://developers.google.com/workspace/gmail/api/auth/scopes).

6. Under **Clients → Create client**, select **Web application**. Name it for this
   installation and add `https://nowlert.example.com/ui/` as an **Authorized
   redirect URI**. The callback belongs in redirect URIs, not JavaScript origins.
7. Create the client and store its client ID and secret privately. Do not put
   the downloaded credential JSON or secret in Git, chat, screenshots or logs.

**Testing is temporary:** Google expires authorization refresh tokens after
seven days for an external Testing app using Gmail scopes. For unattended
monitoring, complete Google's applicable production/publishing requirements and
reauthorize after leaving Testing. Publishing and Google verification are
separate processes; do not promise an indefinitely valid connection simply
because the first consent succeeded. See [Google's token-expiry guidance](https://developers.google.com/identity/protocols/oauth2#expiration).

## 2. Configure the existing Nowlert service

Place only the Google client-secret value in a protected file named
`nowlert_email_gmail_client_secret` in the host's secrets directory
(`NOWLERT_SECRETS_DIR`, which the production Compose file mounts read-only at
`/run/secrets`). The file must be readable by the container's service UID/GID;
use restrictive permissions, not a world-readable file. Nowlert reads
`/run/secrets/nowlert_email_gmail_client_secret` whenever it exists, so
`NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE` is needed only for a different path.

Set the other values in the `.env` file next to `compose.production.yaml`. The
production Compose file already passes them to the Nowlert service, so do not
add an `environment:` block of your own:

```dotenv
NOWLERT_EMAIL_GMAIL_CLIENT_ID=YOUR_GOOGLE_CLIENT_ID
NOWLERT_EMAIL_GMAIL_REDIRECT_URI=https://nowlert.example.com/ui/
```

Recreate the Nowlert service to load the environment changes, preserving its
image, volumes, ports and networks. In Portainer, update the existing stack;
do not replace its persistent database. Nowlert reads the client secret file
only when it starts, so restart the service again after you fix, replace or
rotate the file. Until then **Email Alerts** keeps showing Gmail as off with
the credential file reported unreadable (`credential_file_unreadable` in
`GET /api/v2/email-mailbox-providers`) if it could not be read at start. See [deployment configuration](../deployment.md#email-alerts-oauth-applications).

## 3. Connect the mailbox

1. Open **Email Alerts → Mailboxes → + Connect mailbox**.
2. Choose **Gmail**, enter a descriptive mailbox name and the intended email
   address, and choose **Private** or **Shared** deliberately.
3. Click **Continue to Google**. If it is disabled and the form says “Gmail
   connections are not configured on this Nowlert instance”, the deployment has
   no Gmail OAuth application yet; if it says “Gmail OAuth is off because its
   credential file could not be read”, the secret file is missing or unreadable
   inside the container. Correct the deployment configuration first.
4. Sign in to the intended Google account. Review the app and its requested
   read-only access before completing consent. A Testing app may display an
   unverified-app notice; only proceed for an application you own and recognize.
5. Return to Nowlert. Confirm **Credentials configured**, **Healthy**, and a
   recent **Last sync**. Use **Sync now** to request another synchronization.
6. Use the mailbox's **Edit** control, click **Scan folders** and choose the
   **Inbox label** to monitor. A mailbox scans one label, so choose the label
   that receives the real No-IP notices.

The mailbox card looks the same for every provider; here a Microsoft 365 mailbox:

![Microsoft 365 mailbox Healthy with Credentials configured and a recent Last sync; the account name is masked](../images/email-setup/mailboxes-healthy-sanitized.png)

Check each mailbox for Healthy, Credentials configured, and a recent Last sync; use your own account labels.

## 4. Create rules and assign a destination

Follow the [shared No-IP and OpenAI rule walkthrough](gmail-microsoft-email-alerts.md#no-ip-and-openai-status-rules).
The same rule can cover both providers when they belong to the same Nowlert
owner. Do not create a duplicate rule for Gmail unless its conditions differ.

In **Destinations**, edit the target destination, open **Manage routes**, select
**Email Alerts**, click **Done**, and save the destination. Centralized filters
still apply. A connected mailbox alone does not configure destination delivery.

## 5. Verify with a real email

Open **Email Alerts → Activity** and search for a relevant hostname notice.
Confirm the mailbox, sender domain, matched rule and resulting classification.
Then check **Delivery history** for the same event and a successful destination
response. A matched rule in Activity shows classification, not end-to-end
delivery.

In Email Alerts → Activity, verify the intended mailbox, matched rule and Warning classification; then check destination delivery separately.

A matched expiry reminder does not establish the hostname's current expiry or
renewal state. While the Google application is in **Testing**, its authorization
is temporary; publish it for production use before relying on the mailbox.

## Troubleshooting

| Symptom | Check |
|---|---|
| Connection button disabled | Client ID, readable secret file and redirect configuration; recreate the service after changing environment. |
| `redirect_uri_mismatch` | Exact callback scheme, hostname, `/ui/` path and trailing slash in Google and Nowlert. |
| User blocked by Testing app | Correct project/client and account listed under Test users. |
| Gmail API request rejected | Gmail API enabled in the same project as the OAuth client; correct read-only scope granted. |
| Mailbox needs reconnect after a week | External Testing authorization expiry; complete production setup and reconnect. |
| No matching No-IP events | Scanned Inbox label, actual sender domain and subject, rule owner and enabled state. |
| Match visible but no destination notification | Email Alerts route assignment, the group's status and quiet window, centralized filtering and Delivery history. |
