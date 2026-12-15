# Screenshot privacy

The screenshots and other images under `docs/images/` illustrate the
documentation. This page states what they may show, lists every image, and
explains how to report one that shows something it should not.

## Policy

- Screenshots of Nowlert are taken on a development installation with test
  accounts, test devices and test data. Screenshots of other products (for
  example a monitoring console or a chat client) come from a test or lab
  installation. None comes from a customer installation.
- Private values are masked with solid, opaque boxes before an image is
  published: URLs and host names, tokens and keys, IP and e-mail addresses,
  credentials, personal names, profile pictures and device names that are not
  test data.
- The development installation's account names, owner chips, destination
  names, filter names and channel labels are neutral sample data (for example
  the sample accounts `ana.ribeiro` and `joao.santos`, the **Discord –
  Operations** and **Discord – On-call** destinations and the `#operations`,
  `#alerts`, `#oncall` and `ops-webhook` channel labels). Captures retaken
  with that data show them unmasked.
- Older images kept for the release history follow the same rule and are
  listed as historical below.
- Images carry no EXIF, XMP, author, artist, creator or copyright metadata.
- A capture that cannot be masked without losing what it shows is withdrawn
  and listed under [Withdrawn captures](#withdrawn-captures).

## Reporting a leak

If you find a private value in an image or a text record under `docs/images/`,
open an issue at <https://github.com/Theriark/nowlert-ce/issues>. Name the
file and describe where in the image the value is, but do not attach the image,
a crop of it or the value itself. The project then masks or withdraws the
image.

## Withdrawn captures

Paths below are relative to `docs/`. They are an exclusion record, not links.
A withdrawn path must not exist in the checkout (an empty placeholder file is
tolerated), and no current document may reference it. Each was replaced by a
masked copy whose name ends in `-sanitized`.

- `images/email-setup/mailboxes-healthy-redacted.png` — mailbox account label.
- `images/email-setup/noip-warning-redacted.png` — mailbox account label in activity.
- `images/hardware-setup/portainer-tls-config.png` — private bind address in Compose.
- `images/monitoring-setup/dell-native-delivery.png` — private source address in the message.
- `images/home-assistant-setup/enabled-automations.png` — personal device label in the sidebar.
- `images/home-assistant-setup/native-test.png` — personal device label in the sidebar.
- `images/home-assistant-setup/transport-response.png` — personal device label in the sidebar.

Withdrawing an image does not rewrite Git history or remove copies published
earlier.

## Removed images

These images were removed from the repository: no current document embeds
them, or they showed an outdated screen or test data that could not be
captured again. No current document may reference them.

- `images/monitoring-setup/drive-backup-trigger-catalogue.png` (15 December 2026:
  the UniFi Drive console it shows is unreachable for a re-take and the uncropped
  capture could not be brought to the standard size, so the image and its embed
  were dropped; the guide text stands without it)
- `images/zabbix-setup/native-problem-accepted.png`,
  `images/zabbix-setup/native-recovery-accepted.png` and
  `images/hardware-setup/xen-orchestra-backup-test.png` (15 December 2026:
  they showed external consoles — the Zabbix media test dialog and the Xen
  Orchestra backup-test controls — that cannot be re-captured from the
  governed browser, could not be brought to a readable size by cropping, and
  in the backup-test case carried clipped help text in the pixels, so the
  images were dropped; the guide text stands without them)
- `images/email-setup/noip-warning-activity-sanitized.png` (15 December 2026:
  its text rendered 7–9 px at a 3422 px width and could be neither re-taken
  — the standing rule keeps the M365 mailbox's content closed and no No-IP
  notice arrives — nor made readable by cropping, so the image was dropped;
  the guide text stands without it)
- `images/v3.1.0-destinations.png` and `images/v3.1.0-routing-flow.png`
  (15 December 2026: their blur-masked destination names stayed guessable and
  the readable test and lab wording around them could not be re-masked by
  code, so the pair was withdrawn)
- `images/historical/hardware-setup/hpe-native-image-delivery.png`
- `images/historical/hardware-setup/nowlert-destinations.png`
- `images/historical/hardware-setup/nowlert-token-list.png`
- `images/historical/hardware-setup/nowlert-token-scope.png`
- `images/historical/hardware-setup/xen-orchestra-delivery.png`
- `images/historical/portainer-setup/ilo-expanded-event-delivery.png`
- `images/historical/portainer-setup/receiver-routing-proof.png`
- `images/discord-xen-orchestra-v1.9.6.png`
- `images/discord-unifi-v1.9.6.png`
- `images/teams-qnap-v1.9.6.png`
- `images/teams-xen-orchestra-v1.9.6.png`
- `images/xo-discord.png`
- `images/xo-teams.png`
- `images/v2.5.2-api-access.png`
- `images/v2.5.2-destinations.png`
- `images/v2.5.2-discord-idrac.png`
- `images/v2.5.2-discord-zabbix.png`
- `images/v2.5.2-inputs.png`
- `images/v2.5.2-overview.png`
- `images/v2.5.2-routes.png`
- `images/v2.5.2-routing-flow.png`
- `images/v2.5.2-settings.png`
- `images/v2.5.2-sources.png`
- `images/v2.5.2-teams.png`
- `images/monitoring-setup/native-rule-delivery-readback.png`
- `images/monitoring-setup/portainer-native-delivery-lifecycle.png`
- `images/portainer-setup/receiver-routing-proof.png`
- `images/truenas-setup/delivery-proof.png`
- `images/unifi-setup/camera-names.png`
- `images/unifi-setup/network-alarms.png`
- `images/unifi-setup/protect-delivery.png`
- `images/v27.0.0-rc.1/delivery-history-synology-admin-1440.png`

## Raster inventory

Paths are relative to `docs/`. Every raster under `docs/images/` needs a row.
The Record column says whether the image belongs to the current documentation
or to the release history, whether private values in it were masked, and
whether no current guide embeds it.

| Capture | Status | Record |
|---|---|---|
| `images/logo.png` | retained | current; no mask needed |
| `images/v3.1.0-dashboard.png` | retained | historical; private values masked |
| `images/v3.1.0-delivery-history.png` | retained | historical; private values masked; not embedded |
| `images/v3.1.0-discord-idrac.png` | retained | historical; private values masked; not embedded |
| `images/v3.1.0-discord-unifi.png` | retained | historical; private values masked; not embedded |
| `images/v3.1.0-discord-xen-orchestra.png` | retained | historical; private values masked |
| `images/v3.1.0-teams-xen-orchestra.png` | retained | historical; private values masked |
| `images/application-setup/checkmk-all-events.jpg` | retained | current; no mask needed |
| `images/application-setup/checkmk-sending-conditions.jpg` | retained | current; no mask needed |
| `images/application-setup/checkmk-single-recipient.png` | retained | current; private values masked |
| `images/application-setup/metabase-delivery-alert.jpg` | retained | current; private values masked |
| `images/application-setup/metabase-native-question-delivered.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/application-setup/metabase-webhook.png` | retained | current; private values masked |
| `images/application-setup/radarr-all-events.jpg` | retained | current; private values masked |
| `images/application-setup/semaphore-native-test.png` | retained | current; private values masked |
| `images/application-setup/sonarr-all-events.png` | retained | current; private values masked |
| `images/email-setup/gmail-api-enabled.jpg` | retained | current; no mask needed |
| `images/email-setup/mailboxes-healthy-sanitized.png` | retained | current; private values masked |
| `images/email-setup/microsoft-mail-read-redacted.png` | retained | current; private values masked |
| `images/hardware-setup/dell-subscription-record.png` | retained | current; private values masked |
| `images/hardware-setup/hpe-native-image-delivery.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/hardware-setup/hpe-subscription-record.png` | retained | current; private values masked |
| `images/hardware-setup/ilo-resource-filter-proof.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/hardware-setup/ilo-resource-filter.png` | retained | current; private values masked |
| `images/hardware-setup/nowlert-destinations.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/hardware-setup/nowlert-hardware-destination.png` | retained | current; private values masked |
| `images/hardware-setup/nowlert-hardware-routes.png` | retained | current; private values masked |
| `images/hardware-setup/nowlert-token-list.png` | retained | historical; no mask needed |
| `images/hardware-setup/nowlert-token-scope.png` | retained | historical; no mask needed |
| `images/hardware-setup/nowlert-xen-destination.png` | retained | current; private values masked |
| `images/hardware-setup/nowlert-xen-routes.png` | retained | current; private values masked |
| `images/hardware-setup/portainer-hpe-callback.png` | retained | current; private values masked |
| `images/hardware-setup/portainer-stack-running.png` | retained | current; private values masked |
| `images/hardware-setup/portainer-tls-config-sanitized.png` | retained | current; private values masked |
| `images/hardware-setup/portainer-tls-forwarding.png` | retained | current; private values masked |
| `images/hardware-setup/supermicro-subscription-record.png` | retained | current; private values masked |
| `images/hardware-setup/xen-orchestra-backup-reports.png` | retained | current; private values masked |
| `images/hardware-setup/xen-orchestra-delivery.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/hardware-setup/xen-orchestra-transport-auth.png` | retained | current; private values masked |
| `images/hardware-setup/xen-orchestra-transport-email.png` | retained | current; private values masked |
| `images/home-assistant-setup/enabled-automations-sanitized.png` | retained | current; private values masked |
| `images/home-assistant-setup/native-delivery-proof.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/home-assistant-setup/native-test-sanitized.png` | retained | current; private values masked |
| `images/home-assistant-setup/transport-response-sanitized.png` | retained | current; private values masked |
| `images/monitoring-setup/dell-native-delivery-sanitized.png` | retained | current; no mask needed |
| `images/monitoring-setup/drive-native-delivery.png` | retained | current; private values masked |
| `images/monitoring-setup/drive-native-test-share.png` | retained | current; private values masked |
| `images/monitoring-setup/grafana-contact.png` | retained | current; private values masked |
| `images/monitoring-setup/grafana-native-test.png` | retained | current; private values masked |
| `images/monitoring-setup/portainer-native-active-alert.png` | retained | current; private values masked |
| `images/monitoring-setup/portainer-threshold-restored-new.png` | retained | current; private values masked |
| `images/monitoring-setup/supermicro-native-delivery.png` | retained | current; private values masked |
| `images/monitoring-setup/supermicro-native-test-pair.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/portainer-setup/alert-manager-enabled.png` | retained | current; private values masked |
| `images/portainer-setup/all-rules-enabled.png` | retained | current; private values masked |
| `images/portainer-setup/ilo-expanded-event-delivery.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/portainer-setup/node-rule-enabled.png` | retained | current; private values masked |
| `images/portainer-setup/route-assignment.png` | retained | current; private values masked |
| `images/portainer-setup/token-scope.png` | retained | current; private values masked |
| `images/portainer-setup/webhook-channel.png` | retained | current; private values masked |
| `images/portainer-setup/xen-backup-report-coverage.png` | retained | current; private values masked |
| `images/truenas-setup/info-alert-service.png` | retained | current; private values masked |
| `images/unifi-setup/drive-alarms.png` | retained | current; private values masked |
| `images/unifi-setup/drive-receiver-delivery.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/unifi-setup/network-delivery.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/unifi-setup/protect-alarms.png` | retained | current; private values masked |
| `images/unifi-setup/protect-noise-filter.png` | retained | current; private values masked |
| `images/v27.0.0-rc.1/audit-log-overview-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/dashboard-live-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/dashboard-live-admin-390.png` | retained | current; no mask needed |
| `images/v27.0.0-rc.1/dashboard-live-admin-768.png` | retained | current; no mask needed |
| `images/v27.0.0-rc.1/dashboard-live-user-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/delivery-history-zabbix-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/destination-editor-teams-admin-1440.png` | retained | current; private values masked |
| `images/v27.0.0-rc.1/destination-preview-teams-classic-admin-1440.png` | retained | current; private values masked |
| `images/v27.0.0-rc.1/destination-preview-teams-modern-admin-1440.png` | retained | current; private values masked |
| `images/v27.0.0-rc.1/destination-preview-routes-drawer-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/destination-preview-discord-debug-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/destinations-list-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/destinations-list-admin-390.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/destinations-list-admin-768.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/destinations-list-user-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/email-alerts-groups-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/email-alerts-rules-admin-1440.png` | retained | current; private values masked |
| `images/v27.0.0-rc.1/email-alerts-rules-admin-768.png` | retained | current; no mask needed |
| `images/v27.0.0-rc.1/email-alerts-rules-admin-390.png` | retained | current; no mask needed |
| `images/v27.0.0-rc.1/email-alerts-mailbox-edit-imap-admin-1440.png` | retained | current; private values masked |
| `images/v27.0.0-rc.1/filtering-list-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/routing-flow-live-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/routing-flow-live-admin-390.png` | retained | current; no mask needed |
| `images/v27.0.0-rc.1/routing-flow-live-admin-768.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/security-profile-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/security-profile-user-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/settings-regional-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/v27.0.0-rc.1/sign-in-empty-signed-out-1440.png` | retained | current; no mask needed |
| `images/v27.0.0-rc.1/sign-in-empty-signed-out-390.png` | retained | current; no mask needed |
| `images/v27.0.0-rc.1/sign-in-empty-signed-out-768.png` | retained | current; no mask needed |
| `images/v27.0.0-rc.1/users-search-admin-1440.png` | retained | current; no mask needed; retaken with neutral sample data |
| `images/zabbix-setup/action-operations.png` | retained | current; private values masked |
| `images/zabbix-setup/media-enabled.png` | retained | current; private values masked |
| `images/zabbix-setup/recipient-media.png` | retained | current; private values masked |

## Validation records

The JSON and HTML readback records under `images/hardware-setup/records/` and
`images/monitoring-setup/records/` use only RFC 5737 documentation addresses
(192.0.2.0/24), synthetic subscription identifiers and controller contexts,
and no authentication value. Keep that convention when adding a record, and
never paste a real controller, relay or receiver address into one.

## Adding or replacing an image

1. Capture on a development installation with test accounts, test device
   names and documentation addresses such as `192.0.2.0/24`; keep raw
   captures outside the repository.
2. Inspect the full image at readable size, including account chrome, sidebars,
   message previews, URLs, logs, personal folders and profile pictures. Read
   every URL in generated payloads, JSON and logs too: the host name of the
   Development or Stage deployment, or a card key or other identifier in a
   query string, must be masked like any other private value.
3. If private information remains, hide it with solid, opaque boxes (black,
   or a flat dark grey in the page's colours) that change nothing else, and
   reopen the result at full size to confirm that no value is still readable.
   Do not rely on blur, on a partial mask that leaves part of a value readable
   or on a hidden password input.
4. Label synthetic receiver tests, native source tests and API readbacks
   accurately. An image does not establish an untested lifecycle or release.
5. Export without metadata: no EXIF segment, no XMP packet and no author,
   artist, creator or copyright text chunk. The inventory test rejects all of
   them.
6. Add a `retained` row for the file to the inventory above, or a withdrawn
   bullet when a file is removed. The inventory test fails on a raster without
   a row.
7. Recheck the final exported file and every reference before publication.
