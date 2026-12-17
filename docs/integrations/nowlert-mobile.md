# Nowlert Mobile

Add a destination and select **Nowlert Mobile**. Its default name is Nowlert
Mobile; you can change it at any time.

1. Select **Connect Nowlert Mobile** to get a temporary connection code.
2. In the Mobile app, open **Integrations → Connect Nowlert CE**, enter the
   code, review the destination name and approve. The app connects a personal
   **Nowlert CE** topic by default and subscribes you to receive its alerts.
3. CE displays **Connected** with the topic name. Select **Manage routes** to
   choose which routes may deliver to this destination.
4. Select **Add destination** or **Save changes** to save the connection and
   selected routes together.

Codes expire after ten minutes. Select Connect again if a code expires. An
interrupted status check retries automatically. If saving fails, correct the
problem and save again; CE retains the approved connection for one hour after
redeeming it. Merely approving or polling does not create a destination.

When editing a connected destination, its connection and selected routes are
retained. You can rename it, adjust routes, or select Reconnect Nowlert Mobile
to approve a new connection. Existing manually configured Mobile destinations
remain usable and show a connected status without requesting technical fields.

Use the existing destination test action to send a test, then confirm receipt in
the app. Server acceptance is separate from device delivery, read and
acknowledgement. Normal routing, destination filtering and delivery history
still apply.

## Administrator reference

CE selects the Mobile service on the server. By default it uses the public
Nowlert Mobile service, `https://nowlert-mb.theriark.com`; a self-hosted
installation keeps this default. Set `NOWLERT_MOBILE_ORIGIN` to use another
Mobile service. It must be a credential-free HTTPS origin, and when set it is
used instead of the default (provided the deployment environment below is
valid). No browser input or Host header selects it.

`NOWLERT_DEPLOYMENT_ENVIRONMENT` names the installation: `development`,
`stage`, or `production` (default). The aliases `dev`, `stg`, `staging` and
`prod` are accepted too, in any letter case. If it is unset, CE uses the
existing server `DD_ENV` deployment setting, with the same names and aliases;
a `DD_ENV` value that is not one of them counts as production. A
`NOWLERT_DEPLOYMENT_ENVIRONMENT` that is set but not one of these names (for
example `test`, or an empty value) does not fall back: Mobile pairing is then
unavailable, even when `NOWLERT_MOBILE_ORIGIN` is set. Development and stage
installations must set `NOWLERT_MOBILE_ORIGIN`: without it, Mobile pairing is
unavailable there rather than connecting to the production service. An
empty `NOWLERT_MOBILE_ORIGIN` counts as unset. The development Compose file
sets `NOWLERT_DEPLOYMENT_ENVIRONMENT` to `development` and passes
`NOWLERT_MOBILE_ORIGIN` through from your shell or `.env`.

The production Compose file (`compose.production.yaml`) does not pass
`NOWLERT_MOBILE_ORIGIN`, `NOWLERT_DEPLOYMENT_ENVIRONMENT` or `DD_ENV` into the
container, so a production installation started from it uses the public
Nowlert Mobile service, and setting these variables in `.env` alone has no
effect. To use another Mobile service, add them to the service's environment,
for example in a Compose override file:

```yaml
# compose.override.yaml
services:
  nowlert-ce:
    environment:
      NOWLERT_MOBILE_ORIGIN: "https://mobile.example.com"
```

Start it with
`docker compose -f compose.production.yaml -f compose.override.yaml up -d`.

Pairing credentials are owner-scoped, short-lived and stored through CE's
existing private secret files outside SQLite. The browser receives only the
temporary human code, CE connection reference and safe approval status. CE
polls `/api/v1/integrations/ce/connections/status` without redeeming; only the
standard destination save redeems the topic-scoped publish credential. Failed
saves retain the redeemed grant in the existing secret store for retries.

The existing destination API continues to accept `nowlert_mobile` settings
`base_url` and `topic_id`, with `secret.api_token` containing a topic-scoped
publish key, for administrator automation. These fields are not part of the
normal destination editor. Do not use a customer or administrative API key.
