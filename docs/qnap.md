# QNAP notification support

Nowlert receives QNAP QTS and QuTS hero Notification Center email through its
SMTP listener. Real Notification Center delivery has been detected, parsed,
routed, formatted and delivered. Other firmware versions, languages and
customized templates can differ; report them as described below.

## Event coverage

The parser classifies these event families:

- Notification Center test messages and generic notices
- Failed logins and other security warnings
- Storage pool, volume, and RAID warnings
- Disk and SMART warnings
- HBS and other backup failures
- Firmware and application update notices
- UPS and power events

Both plain-text and HTML messages are supported. Unknown labelled fields are
retained in notification metadata so new QTS and QuTS hero variants keep their
useful values.

## Routing

Destinations and routes are managed in the WebUI, not in `config.yaml` (which
refuses `outputs` and `routing` sections). Create the Discord or Microsoft
Teams destination under **Destinations**, with the webhook in the write-only
**Webhook URL** field, then edit it, open **Manage routes** and select the
built-in **QNAP SMTP** route. Never add real webhook URLs to
`config/config.example.yaml` or fixture files.

## Configure QNAP Notification Center

The exact menu labels vary between QTS and QuTS hero releases. Create an SMTP
service account or custom SMTP server in Notification Center and use:

| Setting | Value |
|---------|-------|
| SMTP server | Host running Nowlert |
| Port | `8025` (production Compose file) |
| Authentication | Optional SMTP AUTH after STARTTLS |
| TLS | Optional explicit STARTTLS |
| Recipient | Any valid address; Nowlert does not use it to detect the source |

Send Notification Center's test message first, then enable only the event
classes that should be forwarded. Nowlert detects the source from a
case-insensitive combination of sender, subject, and QNAP-specific body
markers; it does not rely on the recipient address.

## Test without a QNAP device

From a source checkout, replay a packaged sample from `tests/fixtures/qnap/`
to the SMTP listener:

```bash
python3 scripts/replay_email.py \
  tests/fixtures/qnap/storage_warning.eml \
  --host 127.0.0.1 \
  --port 8025
```

`failed_login.eml`, `hbs_backup_failure.eml` and `ups_power_event.eml` are
other useful samples. The samples contain only reserved `.invalid` addresses
and invented system names. The replay utility does not use STARTTLS or SMTP
AUTH, so it works only while both are disabled on the listener.

## Known limitations

- Synthetic fixtures cannot represent every QTS, QuTS hero, language,
  firmware, application, or Notification Center template.
- The labelled-field parser targets English-style field names.
- Category, status, and event-type inference is heuristic when a message does
  not provide explicit labels.
- HTML styling is discarded; only operational text and labelled values are
  forwarded.
- SMTP AUTH and STARTTLS are optional. They must be configured using the
  security settings documented in `docs/smtp-security.md`.

## Help verify real formats

Anonymized real `.eml` samples are welcome. Before sharing a sample, remove
or replace email addresses, public and private IP addresses, hostnames,
usernames, serial numbers, storage identifiers, message IDs, and any other
private data. Never include webhook URLs or credentials. Please state the
QTS or QuTS hero version and the originating application when known.

Shared samples are used to improve the parser and the synthetic samples; they
are never published verbatim when they contain production data.
