# HPE iLO

Nowlert provides an HPE iLO integration through `POST /redfish/hpe`, using
the `hpe_ilo` routing key. HPE iLO has only the **Redfish** input: Nowlert
still recognises iLO AlertMail, but there is no HPE iLO SMTP route and a
Fallback route never matches a catalogued integration, so that mail is not
delivered.

Create an iLO Redfish Event Service subscription pointing to:

```text
http://nowlert.example:8080/redfish/hpe
```

Prefer a source-scoped token sent as `X-Nowlert-Token`. Where the installed
iLO release cannot add a header, use a protected reverse proxy that injects
the token. Create the source-scoped token under **Event API tokens** on the
**Security** page (select your account name at the bottom of the sidebar), allowing only HPE iLO. Routing is configured in the WebUI,
independently from other hardware sources: create the destination under
**Destinations**, then edit it, open **Manage routes** and select the built-in
**HPE iLO Redfish** route. The
[hardware Redfish setup guide](guides/hardware-redfish-setup.md) shows the
complete flow.

The adapter preserves safe registry/message identifiers, the affected origin,
severity, category, and recommended action. It does not poll iLO or store iLO
administrator credentials. Live validation across iLO generations remains
pending; compare a test card with the Integrated Management Log before relying
on the integration operationally.

