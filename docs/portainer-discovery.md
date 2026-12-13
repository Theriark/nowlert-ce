# Portainer discovery

This guide preserves the private-sample discovery workflow used to design the
production integration. Production configuration now lives in the
[Portainer integration guide](portainer.md). The workflow was first used with
Portainer Business Edition 2.42.0 running on the same host as Nowlert
(`<nowlert-host>`, `192.0.2.164` in the examples).

[Portainer Alerting](https://docs.portainer.io/) is
a Business Edition feature and is configured by a Portainer administrator
under **Additional Functionality > Alerting**. Its notification channels
include webhook and email. Nowlert consumes those outbound alert
notifications; it does not use Portainer's stack redeployment webhooks, poll
the Portainer API, or retain an administrator credential.

## Confirmed BE 2.42.0 findings

- Portainer can reach a listener on the Nowlert host through its container network.
- The alert-manager **Test** action checks instance reachability but does not
  send a channel notification.
- An actual firing rule emits an Alertmanager-compatible versioned JSON
  envelope with `alerts`, common labels and annotations, group metadata,
  receiver, status, and truncated-alert count.
- Each alert contains status, labels, annotations, start/end times, generator
  URL, and fingerprint.
- Confirmed Portainer labels include alert metric and rule identifiers, alert
  source and name, authentication method, instance, job, severity, source,
  status, summary, and username.
- Confirmed annotations include creator and description.
- A warning-severity firing event was validated using a nonexistent test
  username.
- Firing and resolved channel delivery were validated end to end by submitting
  a short-lived test alert to Portainer's internal Alertmanager API. Both
  events reached the authenticated Nowlert endpoint and were
  delivered to Discord with the expected warning and recovery presentation.

Private values from the original request were not copied into the repository.
The packaged test payload is made up and preserves only the reviewed schema.

## Safety boundary

Original webhook requests and emails can contain hostnames, environment or
endpoint identifiers, stack and container names, addresses, URLs, tokens, and
other private infrastructure data. Keep them on the host where you captured
them and never commit them.

Create these local directories as needed:

```text
private-samples/portainer/webhook/
private-samples/portainer/email/
```

Open `.git/info/exclude` in your Nowlert CE source checkout and add:

```gitignore
/private-samples/portainer/
```

Confirm the exclusion before capture:

```bash
cd /opt/nowlert
git check-ignore -v private-samples/portainer/webhook/test.raw
```

The command must report `.git/info/exclude`. Do not continue until it does.

## Temporary webhook capture on the Nowlert host

The capture server uses Python's standard library. It defaults to loopback and
does not save raw requests unless an output directory is explicitly supplied.
The examples use port `18083` for this temporary discovery session so it does
not overlap Nowlert's HTTP port (`18080` in the production Compose file).

From your checkout (for example `/opt/nowlert`), start an isolated disposable
container:

```bash
docker run --rm --name nowlert-portainer-capture \
  --network host \
  -v /opt/nowlert:/nowlert \
  -w /nowlert \
  python:3.13-slim \
  python scripts/capture_portainer_webhook.py \
    --host 0.0.0.0 \
    --port 18083 \
    --output-dir private-samples/portainer/webhook
```

If the host firewall blocks the request, add only a temporary rule for the
Portainer-to-host path. Do not expose port `18083` outside the
trusted management network.

In Portainer:

1. Open **Additional Functionality > Alerting**.
2. Open **Settings** for the internal alert manager.
3. Add a **Webhook** notification channel named `Nowlert discovery`.
4. Set its URL to `http://192.0.2.164:18083/portainer/alerts`.
5. Use a channel test if the UI offers one. Otherwise enable one narrow,
   low-volume test rule and deliberately trigger and recover it.

Do not enable broad alert collection during discovery. One firing notification
and, where possible, one resolved notification are enough for the first pass.

For every request, the terminal prints only a deterministic sanitized summary.
Because `--output-dir` was supplied, a private `.raw` original is also retained
under `private-samples/portainer/webhook/`. Treat that file as sensitive.

Stop the capture with Ctrl+C immediately after the narrow test. Remove or
disable the discovery channel and remove any temporary firewall rule.

## Offline webhook analysis

Analyze a private original locally without replaying it over the network:

```bash
python3 scripts/analyze_portainer_webhook.py \
  private-samples/portainer/webhook/REQUEST.raw
```

To retain a sanitized summary for review:

```bash
python3 scripts/analyze_portainer_webhook.py \
  private-samples/portainer/webhook/REQUEST.raw \
  --output private-samples/portainer/webhook/REQUEST.sanitized.json
```

The analyzer never modifies its input. It reports structural details such as
method, redacted path shape, safe header names, content type, body size, JSON
types and shape, parsing status, and likely Portainer/Alertmanager markers.

## Email discovery

Webhook is the preferred first path because it preserves structured data. To
compare Portainer's email format, configure a test-only Alerting email channel
to a separate test Nowlert instance, for example the development Compose stack
in this repository, which publishes SMTP on port `8026`. Do not change the
production SMTP destination. Trigger only the same narrow test event and keep
the original `.eml` under `private-samples/portainer/email/`.

Print a private-safe structural summary:

```bash
python3 scripts/analyze_portainer_email.py \
  private-samples/portainer/email/sample.eml
```

Or write a review copy:

```bash
python3 scripts/analyze_portainer_email.py \
  private-samples/portainer/email/sample.eml \
  --output private-samples/portainer/email/sample.sanitized.json
```

The summary contains only safe header names, MIME structure, subject shape,
body-alternative presence, private-safe attachment metadata, parser defects,
and likely Portainer markers. It never reports the sender address or domain.

## Review before sharing

Before sharing any sanitized JSON, manually inspect it for email addresses,
URLs, webhook values, hostnames, domains, IP or MAC addresses, UUIDs, serials,
environment IDs, endpoint IDs, stack or container names, usernames,
authorization values, cookies, and tokens. Replace anything questionable with
`<redacted>`.

Build made-up test payloads from the reviewed structure; never lightly edit or
copy a private payload.

Before every commit, run:

```bash
git status --short
git diff --cached
```

No path under `private-samples/` may appear. Sanitization is defense in depth,
not a guarantee; always review the output yourself.
