# Grafana notification support

## Native webhook setup

Current development images accept Grafana's native webhook at
`POST /grafana/alerts`. Use a Grafana-scoped application token as Bearer
authorization and keep resolved notifications enabled. Follow the
[illustrated native setup tutorial](guides/grafana-to-nowlert.md), which records
native contact-point and managed-rule firing/recovery tests on the specified
development image. This validation does not establish stable-release availability.

## Email notifications

The catalogue lists Grafana with the **HTTP** input only. Nowlert still
recognises Grafana alert email that reaches its SMTP listener, but there is no
Grafana SMTP route and a Fallback route never matches a catalogued
integration, so that email is not delivered. Use the native webhook.

## Event coverage

- Grafana contact-point test notifications
- Firing alerts
- Resolved and normal alerts
- Pending alerts
- No Data alerts
- Datasource and evaluation errors
- Grouped notifications containing multiple alerts

## Dedicated Discord routing

Destinations and routes are managed in the WebUI and stored in the platform
database; `config.yaml` refuses `outputs` and `routing` sections. In the WebUI:

1. Open **Destinations**, choose **+ New destination**, select **Discord** (or
   **Microsoft Teams**) and paste the webhook into the write-only **Webhook
   URL** field.
2. Edit the destination, open **Manage routes**, select the built-in
   **Grafana HTTP** route, choose **Done** and save.

The [Grafana Alerting guide](guides/grafana-to-nowlert.md) covers the contact
point and the source-scoped token.

## Test without Grafana

Install the development dependencies and run the regression suite:

```bash
python3 -m pip install -r requirements-dev.txt
python3 -m pytest -q
```

## Known limitations

- Tests use synthetic payloads and do not prove compatibility with every
  Grafana release, Grafana Cloud template, or custom contact-point template.
- Labels and values are preserved as readable text rather than interpreted as
  a complete Grafana data model.
- Grouped notifications expose their count and preserve per-alert labelled
  fields, but do not yet create a separate card section for every alert.
