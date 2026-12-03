# Development interface captures, v27.0.0-rc.1

**Current set.** The folder keeps the name of the first release candidate; its
contents are the reviewed screenshot set reused since the `v27.0.0-rc.7`
documentation package, with four captures replaced on 31 October 2026: the
Settings and the two Security captures from the Development build `179cbc02`
and the Filtering capture from the Development build `0c14583c`; see
"Replaced on 31 October 2026" and "Filtering capture replaced on 31 October
2026" below.
Eight captures were replaced on 12 November 2026 from the Development build
`0011c903`; see "Replaced on 12 November 2026" below. The 1440 px Dashboard
and Routing Flow captures were replaced on 27 November 2026; see "Replaced on
27 November 2026" below.
The Settings and Audit log captures were replaced on 28 November 2026 from the
Development build `ea51fc67`; see "Replaced on 28 November 2026" below. Nine
more were replaced later that day from the Development build `fd6bd11f`; see
"Replaced again on 28 November 2026" below. The Users capture was replaced
that evening from the Development build `1dd32db2`; see "Users capture
replaced on 28 November 2026" below. The Audit log and the two Teams Preview
captures were replaced on 3 December 2026 from the Development build
`795e05dc`; see "Replaced on 3 December 2026" below.

Nowlert CE is a desktop web application: since 25 October 2026 the Preview of
the repository README and the Docker Hub README shows four of its desktop
captures at full width, `dashboard-live-admin-1440.png`,
`routing-flow-live-admin-1440.png`, `destinations-list-admin-1440.png` and
`sign-in-empty-signed-out-1440.png`. The 768 and 390 px captures are secondary
examples of the responsive layout in a narrow browser window; the WebUI guide
embeds those of the Dashboard, Routing Flow, Destinations and Email Alerts
rules, and the 768 and 390 px sign-in captures are not embedded. None of them
shows the Nowlert Mobile app, which is a separate product. The Development build
`66d50b00` ran the same application source as `v27.0.0-rc.7` (`9823244c`);
on 24 October 2026 the Dashboard, Routing Flow and Destinations pages were
compared with it live and showed the same layout and controls, differing only
in live counters and the selected time range. Many application changes
followed (the Destinations empty-state fix of PR 641, the layout and Security
changes of pull requests 651 to 658, the readiness fixes of pull requests
670 to 676, the translation fixes of pull requests 682 and 684 and the
round-11 fixes of pull requests 699 to 713, among others); each capture whose
page they changed was replaced, as the sections below record. The review of
3 December 2026 found that the Audit log capture lacked the **Run checks**
button and that the two Teams Preview captures showed a Modern/Classic
selector Teams no longer has; those three were replaced that day. The other
files still show their page as it looks today.

Live screenshots of the Nowlert CE development WebUI, taken on 21 October 2026
(Europe/Lisbon) from the Development deployment of the `development` branch at
commit `342698c67fe000a11b02994ed289f0cf45b22166` (running application version
3.1.6 plus the development changes listed in
[Development after v3.1.6](../../releases/post-v3.1.6-development.md)).

The captures use the crew's Development test accounts (`ai-crew-admin-…`,
`ai-crew-user-…`), except the eleven still current of those replaced on 28
November 2026 (the Settings capture, nine more after the round-3 readiness
fixes, and the Users capture), which are signed in as the neutral Development
test administrator `nowlert-admin` (or, for the regular-user Security capture,
the temporary user `nowlert-user`). The Audit log capture of 3 December 2026
is again a crew administrator's; its account and user names are masked. Apart
from the Users capture, which shows accounts and their recent activity (**User
· Create** and **Session · Login** events), they show the Development test
destinations described under "Names shown in the captures" below and test
events. No credential, token, private address, personal name or customer data
is shown; pages that would have exposed such data were left out (see the end
of this file).

File names follow `<page>-<state>-<role>-<width>.png`. Viewports are CSS
pixels at scale 1: 1440×900 (desktop), 768×1024 (tablet) and 390×844 (phone).

| File | Page / state | Role | Width | Captured (Lisbon) |
|---|---|---|---|---|
| `sign-in-empty-signed-out-1440.png` | Sign in, empty form | signed out | 1440 | about 14:40 |
| `sign-in-empty-signed-out-768.png` | Sign in, empty form | signed out | 768 | about 14:40 |
| `sign-in-empty-signed-out-390.png` | Sign in, empty form | signed out | 390 | about 14:40 |
| `dashboard-live-admin-1440.png` | Dashboard, Live, last month | administrator | 1440 | replaced 27 Nov 2026, 11:58 |
| `routing-flow-live-admin-1440.png` | Routing Flow, Live, last month | administrator | 1440 | replaced 28 Nov 2026, 10:06 |
| `destinations-list-admin-1440.png` | Destinations list | administrator | 1440 | 15:48 |
| `filtering-list-admin-1440.png` | Filtering with Integration behavior | administrator | 1440 | replaced 12 Nov 2026, 19:00 |
| `email-alerts-rules-admin-1440.png` | Email Alerts, Rules tab | administrator | 1440 | replaced 28 Nov 2026, 10:06 |
| `audit-log-overview-admin-1440.png` | Audit log with **Run checks** in the Health checks header (account name, user names and record identifiers masked) | administrator | 1440 | replaced 3 Dec 2026, 01:10 |
| `settings-regional-admin-1440.png` | Settings (Regional, Updates, Housekeeping) | administrator | 1440 | replaced 28 Nov 2026, 08:13 |
| `security-profile-admin-1440.png` | Security (Profile, MFA, password, Event API tokens) | administrator | 1440 | replaced 28 Nov 2026, 10:06 |
| `users-search-admin-1440.png` | Users, filtered to the neutral test accounts (record identifier masked) | administrator | 1440 | replaced 28 Nov 2026, 20:11 |
| `delivery-history-zabbix-admin-1440.png` | Delivery history, Zabbix source filter, All dates (row titles, detail header and message body masked; not embedded) | administrator | 1440 | replaced 28 Nov 2026, 10:06 |
| `email-alerts-groups-admin-1440.png` | Email Alerts, Groups tab | administrator | 1440 | 15:53 |
| `destination-editor-teams-admin-1440.png` | Add destination, Microsoft Teams, Message style | administrator | 1440 | 15:54 |
| `destination-preview-teams-modern-admin-1440.png` | Preview dialog, Teams destination saved as Modern Card (the **Message style** selector shows a disabled **Native**), output scrolled to the card body | administrator | 1440 | replaced 3 Dec 2026, 01:14 |
| `destination-preview-teams-classic-admin-1440.png` | Preview dialog, Teams destination saved as Classic Card (disabled **Native** selector), output scrolled to the card body | administrator | 1440 | replaced 3 Dec 2026, 01:15 |
| `destinations-list-admin-768.png` | Destinations list | administrator | 768 | 17:57 |
| `dashboard-live-admin-768.png` | Dashboard, Live, last month | administrator | 768 | replaced 12 Nov 2026, 19:00 |
| `routing-flow-live-admin-768.png` | Routing Flow, Live | administrator | 768 | replaced 28 Nov 2026, 10:07 |
| `routing-flow-live-admin-390.png` | Routing Flow, Live | administrator | 390 | replaced 28 Nov 2026, 10:07 |
| `dashboard-live-admin-390.png` | Dashboard, Live, last month | administrator | 390 | replaced 12 Nov 2026, 19:00 |
| `destinations-list-admin-390.png` | Destinations list | administrator | 390 | 18:05 |
| `dashboard-live-user-1440.png` | Dashboard, Live, last month | regular user | 1440 | replaced 12 Nov 2026, 19:00 |
| `destinations-list-user-1440.png` | Destinations list (shared destinations of other owners, all view only) | regular user | 1440 | 18:06 |
| `security-profile-user-1440.png` | Security (Profile, MFA, password, Event API tokens) | regular user | 1440 | replaced 28 Nov 2026, 10:07 |

The two Teams preview captures were first replaced on 21 October 2026 and
again on 3 December 2026, at the time shown. The Zabbix-filtered Delivery
history capture of 21 October 2026 (15:53) and the Audit log capture (15:49)
were withdrawn on 23 October 2026 and restored on 2 November 2026 with their
exposed labels masked; see "Withdrawn on 23 October 2026, restored masked on 2
November 2026" below. Seventeen files of this table were replaced later, as
the last column shows: the Filtering capture and the 768 px, 390 px and
regular user Dashboard captures on 12 November 2026 ("Replaced on 12 November
2026" below; the Filtering file had already been replaced once on 31 October
2026); the 1440 px Dashboard capture on 27 November 2026; the Settings capture
(first replaced on 31 October 2026) on 28 November 2026 ("Replaced on 28
November 2026" below); later the same day the 1440, 768 and 390 px Routing
Flow captures, the 1440 px Email Alerts rules capture, both Security captures
and the Zabbix-filtered Delivery history capture ("Replaced again on 28
November 2026" below); that evening the Users capture (first replaced on 12
November 2026; "Users capture replaced on 28 November 2026" below); and on 3
December 2026 the Audit log capture (restored masked on 2 November and
replaced on 28 November 2026) and both Teams Preview captures ("Replaced on 3
December 2026" below). The other 9 files of this table are unchanged since 21
October 2026, apart from the solid dialog backdrop painted into the dialog
captures on 3 December 2026.

## Added on 22 October 2026 (commit 8dc1b2ca)

Five captures were added on 22 October 2026 from the Development deployment of
the `development` branch at commit `8dc1b2cabdbfbbb3f9ec1539ec6fbeb854ab4461`
(still application version 3.1.6), after the merge of pull requests 619 and
620, which fixed the Preview dialog routes drawer, the Discord header badge,
the Users list refresh, the IMAP mailbox edit form and the narrow Email Alerts
rules table. The stylesheets and scripts served by that deployment were
compared byte for byte with the sources of that commit before capturing. Same
crew administrator account, same viewports.

| File | Page / state | Role | Width | Captured (Lisbon) |
|---|---|---|---|---|
| `destination-preview-routes-drawer-admin-1440.png` | Preview dialog with the **Manage routes** drawer open: Done button, Active badge beside each route | administrator | 1440 | 22:43 |
| `destination-preview-discord-debug-admin-1440.png` | Preview dialog, Discord destination, severity **Debug**, generic sample source, output scrolled to the context line that reads **Debug** | administrator | 1440 | 22:49 |
| `email-alerts-rules-admin-768.png` | Email Alerts, Rules tab as stacked rule cards | administrator | 768 | replaced 28 Nov 2026, 10:07 |
| `email-alerts-rules-admin-390.png` | Email Alerts, Rules tab as stacked rule cards, scrolled to the first full card | administrator | 390 | 22:50 |
| `email-alerts-mailbox-edit-imap-admin-1440.png` | Edit mailbox dialog of the IMAP test mailbox of the QA fixture (username and password optional, folder scan unavailable) | administrator | 1440 | 22:51 |

Notes on these five files:

- The Preview dialog has no visible source selector: it builds one sample for
  every selected route that supports the chosen severity, each with that
  route's source (see the [WebUI guide](../../webui.md)). For the Debug
  capture the preview form's source value was set to the generic Nowlert
  source so that the generic Discord card is shown; an integration with its
  own state label (for example Home Assistant) keeps that label in the header.
- The Edit mailbox capture shows the QA fixture mailbox
  `qa@ce-qa-fixture.invalid` with the loopback host `127.0.0.1` and port
  `19993`, which the QA fixture uses because no IMAP server exists in
  Development. The Mailboxes list behind the dialog was only blurred by the
  dialog backdrop; on 3 December 2026 the backdrop was painted one solid
  colour, so the list is not in the file and remains uncaptured (see below).
- The 390 px rules capture is scrolled so that one complete rule card is
  visible; the page header stays fixed at the top.

## Withdrawn on 23 October 2026, restored masked on 2 November 2026 (capture base commit 82c8470a)

The Audit log capture of 21 October 2026 (15:49) was withdrawn on
23 October 2026: its audit rows showed the user name of the
Development deployment's administrator account, which is not one of the
crew test accounts, together with truncated internal record identifiers. On
2 November 2026 it was restored from Git history with the whole
user column of the event list, the record identifier under each resource and
(after the independent review of the same day) the account name in the
sidebar corner painted over with solid black rectangles, opened at full size
afterwards, and embedded again by the [WebUI guide](../../webui.md). It still
shows the health checks, the event counters, the action names, the resource
names and the details of the selected event.

The Zabbix-filtered Delivery history capture of 21 October 2026 was withdrawn
on 23 October 2026: its sample rows, although taken from the repository's own
test fixture, carried VM-numbered host and database labels that read like
internal infrastructure names. On 2 November 2026 it was restored from Git
history with the row title, the detail header, the whole message body and
(after the independent review of the same day) the account name in the sidebar
corner painted over with solid black rectangles and opened at full size
afterwards; that file showed the Zabbix source filter, the severity and
outcome badges, the transport information (SMTP input, the shared crew
destination, HTTP 200) and the timeline. It was replaced on 28 November 2026
(see "Replaced again on 28 November 2026" below); the current file shows the
transport information but not the timeline, which is below the visible area.
It is listed above but not embedded: the Synology-filtered capture below is
the embedded reference for the page. That capture was first taken from the
Development deployment of the `development` branch at commit
`82c8470af473570a87690e76f9ea0431f49e3013` (application version 3.1.6 plus the
development changes, after the merge of pull requests 622 to 626) with the
crew administrator account. Both files were replaced on 28 November 2026 from
Development `fd6bd11f` as `nowlert-admin`; see "Replaced again on 28 November
2026" below.

Neither file is an empty placeholder any longer; both have a retained row in
the [screenshot privacy review](../../guides/screenshot-privacy.md).

| File | Page / state | Role | Width | Captured (Lisbon) |
|---|---|---|---|---|
| `delivery-history-synology-admin-1440.png` | Delivery history, **Synology** source filter, **All dates**, newest first, first event selected with its detail pane | administrator | 1440 | replaced 28 Nov 2026, 10:06 |

Note on this file: the rows are the Synology sample events of 15 October 2026
for the device `synthetic-dsm-01`, the device name of the repository's
Synology test fixture (storage pool degraded, recovered, Hyper Backup
failure); the detail pane shows the message, the outcome badges, the transport
information (input, destination `CE Development - Discord`, destination type,
response code) and the timeline. No mailbox, sender, address or token appears.
The Email Alerts rows of this page are still not captured: their subtitles
name the connected mailbox addresses.

## Replaced on 31 October 2026 (capture base commit 179cbc02)

The live walk of 30 October 2026 (cycle 3) found that three
captures of 21 October 2026 no longer matched the application: the two
Security captures showed missing-glyph boxes in place of the icons of the
**Restart Nowlert** and **New token** buttons and a security posture of
"Good", and the Settings capture showed a different update-status text, a
much larger **Housekeeping** heading and an icon on **Check for updates** that
the application no longer renders. The three files were replaced on
31 October 2026 by captures of the Development deployment of
the `development` branch at commit `179cbc02b2fd2d7788799afe71fc58492c53d825`
(image `sha256:1b952eafbd0cf8b0c0acfc81818d252c994d958d09f21631183fe248318bc639`,
CI run 41170265508), application version 3.1.6 plus the development changes.
Same crew accounts (`ai-crew-admin-…` for the Settings and administrator
captures, `ai-crew-user-…` for the regular-user capture), same 1440 × 900
viewport, same position at the top of each page, each opened at full size
before being added.

The two Security rows below describe the files as captured on 31 October
2026. Both were replaced again on 12 November 2026: the current captures have
no **Restart Nowlert** button on the Security page (it moved to the account
menu) and head the token section **Event API tokens**; see "Replaced on
12 November 2026" below. The Settings capture was replaced again on 28 November
2026; see "Replaced on 28 November 2026" below.

| File | Page / state | Role | Width | Captured (Lisbon) |
|---|---|---|---|---|
| `security-profile-admin-1440.png` | Security (Profile, MFA, password, API tokens): power icon on **Restart Nowlert**, `+` on **New token**, security posture **Fair**, section heading **API tokens**, empty token list below the fold | administrator | 1440 | 05:20 |
| `settings-regional-admin-1440.png` | Settings (Regional, Updates, Housekeeping): update status "Update status unavailable" with the explanation that the last check could not be completed, running version 3.1.6, **Housekeeping** heading at the same size as the other section headings, **Check for updates** without an icon | administrator | 1440 | 05:21 |
| `security-profile-user-1440.png` | Security (Profile, MFA, password, API tokens) for the regular user: no **Restart Nowlert** button, `+` on **New token**, security posture **Fair** | regular user | 1440 | 05:22 |

Notes on these three files:

- The page texts were read live from the same deployment after the captures
  (31 October 2026; superseded for the Security page on 12 November 2026):
  the Security page headings were **Security**, **Profile**, **Password &
  sessions** and **API tokens**, the only top-bar action was **Restart
  Nowlert** (administrator only), the token section showed **+ New token** and
  "No Event API tokens"; the Settings page headings **Regional settings**,
  **Updates** and **Housekeeping** share one size, and the update card reads
  "Update status unavailable: the last update check could not be completed, so
  Nowlert cannot confirm whether a newer version exists".
- No token value is shown: the crew accounts hold no Event API token, and the
  token list is below the captured viewport in any case. The Settings values
  (English, Europe/London, 24-hour clock, housekeeping at 03:15, 90-day
  retention) are the stored preferences of the Development deployment.
- The 27 other non-empty captures of this folder were opened at full size on
  the same day and checked for missing-glyph boxes. Two show one inside the
  generated payload text of the Preview dialog, not in the interface itself:
  `destination-preview-teams-classic-admin-1440.png` (the house emoji
  `U+1F3E0` before "Home Assistant" in the Classic Card header line) and
  `destination-preview-discord-debug-admin-1440.png` (the emoji before "Event"
  in the Discord context line). The same preview, generated live on
  31 October 2026 on commit `179cbc02`, rendered the same box: the capture
  browser has no colour emoji font, so a recapture would not change the
  pixels. The two files are kept as they are and this is recorded under
  "Known limits". The remaining 25 captures show no missing glyph.

## Replaced on 3 December 2026 (capture base commit 795e05dc)

The Gate 2 documentation review of 3 December 2026 compared every capture with
the live application. The Audit log capture had no **Run checks** button in
its Health checks header (added by pull request 700), and the two Teams
Preview captures showed an enabled Modern/Classic **Message style** selector,
while Teams now shows a disabled **Native** one. The three files were replaced
by captures of the Development deployment of the `development` branch at
commit `795e05dccdf93709521bb7354fffbc745e89c96b` (application version
27.0.0), taken on 3 December 2026 between 01:10 and 01:15 (Lisbon, +00:00) in
the crew's governed Chrome at scale 1, 1440 × 900, dark theme, signed in as
the crew's Development administrator, whose account name is painted over in
the Audit log capture.

| File | Page / state | Role | Width |
|---|---|---|---|
| `audit-log-overview-admin-1440.png` | Audit log: event counters for the last 7 days, the health checks with **Run checks**, the latest health check run and the event list; the account name in the sidebar corner, the user names in the USER column and the record identifiers under the user and resource of each row painted over with solid black rectangles | administrator | 1440 |
| `destination-preview-teams-modern-admin-1440.png` | Preview of a Teams destination saved as Modern Card, one Home Assistant route selected, **Generate preview** pressed, output scrolled to the card body (the image block of the Modern Card; the value of its image `url`, which named the deployment host and the card key, painted over with a solid black rectangle) | administrator | 1440 |
| `destination-preview-teams-classic-admin-1440.png` | The same for a Teams destination saved as Classic Card (output scrolled to the text column set of the Classic Card) | administrator | 1440 |

The two Teams destinations ("Teams Modern Card" and "Teams Classic Card") were
created for the capture with a Mock Server webhook URL, private to the
administrator, and deleted right after it. In all three files and in the other
dialog captures of this folder the page behind a dialog, which the application
blurs, was painted one solid colour on 3 December 2026, because blur is not a
masking method the [screenshot privacy
review](../../guides/screenshot-privacy.md) accepts. Each file was opened at
full size afterwards.

## Filtering capture replaced on 31 October 2026 (capture base commit 0c14583c)

The independent review of the `v27.0.0-rc.14` documentation package found that
`filtering-list-admin-1440.png` of 21 October 2026 no longer matched the
application: in that capture the **Disabled** status badge of three rows ran
into the **Shared** badge of the **Sharing** column, while the live page keeps
the two columns apart (the Filtering table columns were rebalanced on 23
October 2026 by a fix in `src/webui/filtering.css`, commit `9573338`, which is
part of every build since `v27.0.0-rc.7`). The file was replaced on 31 October
2026 by a capture of the Development deployment of the `development` branch at
commit `0c14583ca5428822d0afb15f39daad14f9e6ba6b` (image
`sha256:fd9183deb371c4cf1dbc7ff2a1a43208e49a10353311aa83185b4290de733b6e`, CI
run 41177126681), application version 3.1.6 plus the development changes. Same
crew administrator account, same 1440 × 900 viewport (window width read back
as 1440 CSS pixels), top of the page, `/api/v2/filters` answered 200 and no
workspace-data banner was shown; the file was opened at full size before being
added.

| File | Page / state | Role | Width | Captured (Lisbon) |
|---|---|---|---|---|
| `filtering-list-admin-1440.png` | Filtering with Integration behavior: the four shared `CE Development - …` destination filters with their **Active** or **Disabled** status badge and **Shared** badge in separate columns, and the three Integration behavior cards | administrator | 1440 | 07:48 |

On the same day ten further captures of this folder that had not yet been
compared with the current application were checked against the live
Development deployment at commit `0c14583c`, at the viewport of each file,
by opening the same page or dialog and comparing the two images pixel by
pixel. None of them was replaced:

- `destination-editor-teams-admin-1440.png`,
  `destination-preview-routes-drawer-admin-1440.png`,
  `email-alerts-mailbox-edit-imap-admin-1440.png` and
  `sign-in-empty-signed-out-768.png` are identical to the live page or differ
  only by a focus ring or hover state (0 to 506 of 1 296 000 pixels).
- `destination-preview-teams-modern-admin-1440.png` and
  `destination-preview-teams-classic-admin-1440.png` showed the same dialog,
  selectors, routing block and generated payload; they differed only in the
  scroll position of the output pane (one line) and in the colour state of
  the **Generate preview** button after the preview was generated. (Both were
  replaced on 3 December 2026, after Teams lost its Modern/Classic selector.)
- `email-alerts-rules-admin-768.png`, `routing-flow-live-admin-768.png` and
  `routing-flow-live-admin-390.png` show the same layout and controls; they
  differ only in live values (the rule counts per classification, the event
  counters of the selected window and the integration cards highlighted by
  those counters).
- `destination-preview-discord-debug-admin-1440.png`: the destination used on
  22 October 2026 (`CE Full Verify 20261015 Discord Modern`) has no assigned
  route any more, so the same state was reproduced on the shared Discord
  destination `test 2` with one Fallback route selected, severity **Debug**
  and Modern Card. The dialog, its controls, the routing block and the output
  pane match the capture, and the generated header line still reads
  **Debug**; only the wording of the generated text differs (`Nowlert`
  instead of `nowlert`, and the category label), which is payload content,
  not the interface. The capture is kept.

## Replaced on 12 November 2026 (capture base commit 0011c903)

The application changes of 11 and 12 November 2026 (pull requests 651 to 658)
changed what eight captures show: the Dashboard delivery chart now shows
deliveries per period instead of a running total, the Security page no longer
has its own **Restart Nowlert** button and its token section reads **Event API
tokens**, the Users page **Recent activity** lists account events, and the
Filtering table keeps its **Actions** column pinned without wrapping the
destination names. The eight files were replaced by captures of the
Development deployment of the `development` branch at commit
`0011c903f24cf92ad16c5a0087d97e3e5301fb42` (image
`sha256:31a7765173ffdd6fb4eceda9a6f91f3e0fff66b6043dedddfb0d4ae67f9ef0ed`, CI
run 43283509150), taken at about 19:00 (Lisbon) on 12 November 2026 in
headless Chrome at scale 1 with the same viewports (1440 × 900, 768 × 1024,
390 × 844) and the same crew accounts (`ai-crew-admin-…`; `ai-crew-user-…` for
the two regular-user captures). The Dashboard captures use the **Last 1
month** range, because the last hour had no deliveries on Development and
would show only the empty-period note.

| File | Page / state | Role | Width |
|---|---|---|---|
| `dashboard-live-admin-1440.png` | Dashboard, **Last 1 month**: **Deliveries per day** columns, Recent Activity with the synthetic test events | administrator | 1440 |
| `dashboard-live-admin-768.png` | Dashboard, **Last 1 month**, two-column metric cards above the chart | administrator | 768 |
| `dashboard-live-admin-390.png` | Dashboard, **Last 1 month**, top of the page (metric cards) | administrator | 390 |
| `dashboard-live-user-1440.png` | Dashboard, **Last 1 month**, shorter sidebar and **User** chip | regular user | 1440 |
| `users-search-admin-1440.png` | Users filtered to `ai-crew`; **Recent activity** shows two `session · login` events whose account name is hidden by solid black boxes (replaced again on 28 November 2026; see "Users capture replaced on 28 November 2026") | administrator | 1440 |
| `security-profile-admin-1440.png` | Security: no header button, **Event API tokens** heading, **+ New token** | administrator | 1440 |
| `security-profile-user-1440.png` | Security for the regular user, **Event API tokens** heading | regular user | 1440 |
| `filtering-list-admin-1440.png` | Filtering: four shared crew test destinations, one table row each (each destination name wraps onto two lines), pinned **Actions** column, Integration behavior cards | administrator | 1440 |

Notes on these eight files:

- **Recent activity** on the Users page lists the newest account events of the
  whole deployment, which were two sign-ins of the Development deployment's
  administrator account (the account withdrawn from the Audit log capture on
  23 October 2026). Its name is covered by two solid black boxes; nothing else
  in the picture was changed. The crew accounts were signed in for the
  captures through sessions created on the server, so they wrote no sign-in
  event of their own.
- Every file was opened at full size before being added. They show only the
  crew accounts, the crew's shared test destinations and filters, and the
  synthetic test events (`Synthetic chassis sensor reported a critical
  condition`, `synthetic-http.example.invalid`); no token, password, mailbox,
  sender or private address. No metadata chunks are written.
- The other captures of this folder were compared with the same build on
  12 November 2026 (Destinations, Routing Flow and Email Alerts rules at 768
  and 390 px) and still show the same layout, so they were kept.

## Replaced on 27 November 2026

The Dashboard capture of 12 November 2026 still showed the page loading, and
the Routing Flow capture dated from 21 October 2026. Both 1440 px captures
were replaced on 27 November 2026 by captures of the Development deployment
with the month's data (**Last 1 month**), signed in as the crew's Development
administrator account and opened at full size the same day. The Development
build and the capture times were not recorded beyond 11:58 for the Dashboard
(main table) and 12:02 for the Routing Flow capture, which was itself replaced
again on 28 November 2026.

| File | Page / state | Role | Width |
|---|---|---|---|
| `dashboard-live-admin-1440.png` | Dashboard, **Last 1 month**: delivery counters, deliveries per day, Recent Activity and system health | administrator | 1440 |
| `routing-flow-live-admin-1440.png` | Routing Flow, **Last 1 month** (replaced again on 28 November 2026; see below) | administrator | 1440 |

## Replaced on 28 November 2026 (capture base commit ea51fc67)

The readiness fixes of 28 November 2026 (pull requests 672 and 673) changed
what two captures show: the Settings update card shows its green tick only
after a successful update check, and the Audit log trend figures are coloured
by whether the change is good or bad news. Both files were replaced by
captures of the Development deployment of the `development` branch at commit
`ea51fc675170afbf79bb8fb34fd58e4e3329919c` (application version 27.0.0), taken
on 28 November 2026 between 08:13 and 08:17 (Lisbon, +00:00) in headless
Chrome at scale 1, 1440 × 900, dark theme, signed in as the Development test
administrator `nowlert-admin` (not one of the crew accounts; its name is not
masked).

| File | Page / state | Role | Width |
|---|---|---|---|
| `settings-regional-admin-1440.png` | Settings (Regional, Updates, Housekeeping): "Nowlert is up to date" after the check of 07:35, running version 27.0.0, available version 3.1.6 (the latest published release), housekeeping enabled with its next run | administrator | 1440 |
| `audit-log-overview-admin-1440.png` | Audit log: event counters for the last 7 days with coloured trends, health checks, the latest health check run, and the event list with the selected session login; the record identifiers under the user and resource of each row are painted over with solid black rectangles | administrator | 1440 |

Both files were opened at full size after the capture (and, for the Audit
log, after the masking). No credential, token, private address or personal
name is shown; the Settings values are the stored preferences of the
Development deployment.

## Replaced again on 28 November 2026 (capture base commit fd6bd11f)

The readiness fixes of round 3 (pull requests 675 and 676) changed what nine
captures show: the Dell iDRAC logo in Routing Flow sits on a light tile, the
Email Alerts cards count the enabled rules of each classification, the
Security page offers **Remove** only when there is a profile picture and heads
its token section **Event API tokens**, a sidebar label that does not fit
wraps instead of being cut off ("Delivery history" when selected), and the
Delivery history source names no longer break mid-word. The nine files were
replaced by captures of the Development deployment of the `development`
branch at commit `fd6bd11f869a5f9ce07edc28b9ca2d6a140bcacf` (application
version 27.0.0), taken on 28 November 2026 between 10:06 and 10:08 (Lisbon,
+00:00) in headless Chrome at scale 1, dark theme, with the viewports
1440 × 900, 768 × 1024 and 390 × 844. The administrator captures are signed in
as the neutral Development test administrator `nowlert-admin`. The
regular-user Security capture is signed in as `nowlert-user`, a regular user
created for that capture with a random password and deleted right after it.

| File | Page / state | Role | Width |
|---|---|---|---|
| `routing-flow-live-admin-1440.png` | Routing Flow, **Last 1 month**: counters, integration cards with the Dell iDRAC logo on a light tile, the filter card and two destinations | administrator | 1440 |
| `routing-flow-live-admin-768.png` | Routing Flow, **Last 24 hours**: counters in two rows, then the integration, filter and destination columns | administrator | 768 |
| `routing-flow-live-admin-390.png` | Routing Flow, **Last 24 hours**, top of the page | administrator | 390 |
| `email-alerts-rules-admin-1440.png` | Email Alerts, Rules tab: enabled-rule counts per classification above the rules table | administrator | 1440 |
| `email-alerts-rules-admin-768.png` | Email Alerts, Rules tab as stacked rule cards, below the enabled-rule counts | administrator | 768 |
| `security-profile-admin-1440.png` | Security: **Choose picture** without **Remove**, **Event API tokens** heading, **+ New token** | administrator | 1440 |
| `security-profile-user-1440.png` | Security for the regular user `nowlert-user`, same layout | regular user | 1440 |
| `delivery-history-synology-admin-1440.png` | Delivery history, **Synology** source filter, **All dates**, newest first, first event selected; the selected sidebar label wraps to two lines | administrator | 1440 |
| `delivery-history-zabbix-admin-1440.png` | Delivery history, **Zabbix** source filter, **All dates**, first event selected; the row titles, the detail header and the message body are painted over with solid black rectangles because they name the test fixture's VM-numbered hosts and databases, as on the capture of 2 November 2026; not embedded | administrator | 1440 |

Every file was opened at full size after the capture (and, for the Zabbix
capture, after the masking). No credential, token, private address or
personal name is shown. The 390 px Email Alerts rules capture shows only rule
cards, whose layout did not change, so it was kept.

## Users capture replaced on 28 November 2026 (capture base commit 1dd32db2)

The translation fixes changed what the Users capture shows: since pull request
682 the **Role** column reads **Administrator** or **User** instead of `admin`
or `user`, and since pull request 684 **Recent activity** names each event
with its readable action label (**Session · Login**) instead of the code. The
capture of 12 November 2026 also showed the crew's test accounts. It was
replaced by a capture of the Development deployment of the `development`
branch at commit `1dd32db2d3f2d3c97bef2272caafe1f0bc75d49d` (application
version 27.0.0), taken on 28 November 2026 at 20:11 (Lisbon, +00:00) in
headless Chrome at scale 1, dark theme, 1440 × 900, signed in as the neutral
Development test administrator `nowlert-admin`. The regular account
`nowlert-user` was created for the capture with a random password and deleted
right after it. The search filters the list to these two accounts. The record
identifier under `nowlert-user` is hidden by a solid black rectangle; nothing
else is masked. The file was opened at full size after the capture. No
credential, token, private address or personal name is shown.

| File | Page / state | Role | Width |
|---|---|---|---|
| `users-search-admin-1440.png` | Users filtered to `nowlert`: `nowlert-admin` (**Administrator**, current account) and `nowlert-user` (**User**, never signed in); **Recent activity** shows **User · Create** and **Session · Login** by `nowlert-admin` | administrator | 1440 |

## Names shown in the captures

- The accounts `ai-crew-admin-…` and `ai-crew-user-…` are the crew's
  Development test accounts.
- `nowlert-admin`, in the User column and the sidebar account chip of the
  captures replaced on 28 November 2026, is the neutral Development test
  administrator used for documentation captures. It is a generic account
  name, not a personal name, so it is not masked. `nowlert-user`, in the
  regular-user Security capture and in the Users capture, is a generic regular
  user created for each of those captures and deleted right after it.
- `Nextcloud NFS - CE Development`, in the **NFS backup target** health check
  of `audit-log-overview-admin-1440.png`, is the name typed for the
  Development deployment's NFS backup destination. It names the kind of
  storage and the environment only; no host, address or path is shown.
- The owner chip on a destination card shows the username of the account that
  owns the destination (`owner_username` in `src/webui/app.js`). Usernames are
  free text typed when an account is created; the only account roles are
  administrator and user, so an owner chip never shows a role.
- The owner label `ITMANAGER` on the shared `CE Development - …` destinations
  is the typed username of the administrator account of the Development
  deployment that created them. It is a generic label, not a role and not a
  personal name; the repository does not record who chose it. The destination
  subtitles (`#ce-nowlert-development`, `#Dev`, `#test`,
  `ce-nowlert-development`) are the labels typed into the destination editor
  for the crew's development test channels, not webhook addresses.
- The owner labels `USER` (on `test 2`) and `CE-QA-20261015` (on the `CE QA …`
  destinations) in the destination captures are, in the same way, the typed
  usernames of the Development accounts that created those destinations: a
  generic account name and the account of the 15 October 2026 QA fixture.
  Neither is a personal name.
- The device name `synthetic-dsm-01` and the storage-pool and backup texts in
  `delivery-history-synology-admin-1440.png` are the Synology sample events
  delivered to the Development deployment on 15 October 2026; they are
  not real infrastructure and no address is shown. The destination column of
  the detail pane names the shared crew destination `CE Development - Discord`
  described above.

## Known limits

- At 768 px the title of the Routing Flow filter card is cut off at the right
  edge of the card without an ellipsis (`routing-flow-live-admin-768.png`).
  The 390 px capture (`routing-flow-live-admin-390.png`) shows the top of the
  page only, with the metric cards in two columns and the first integration
  cards; the filter card is further down the page and is not in the capture.
  This is a presentation limit of the current development interface, observed
  live on 21 October 2026 and still visible in the capture of 28 November 2026
  ("CE - Discord Filte"), not a documentation error.
- In the Preview dialog the **Message style** selector changes the generated
  payload for Discord and generic webhook destinations, which offer **Modern
  Card** and **Classic Card**. For Microsoft Teams (and Slack) it shows a
  disabled **Native**, and the payload follows the style saved on the
  destination. The Teams preview pair therefore uses two destinations saved
  with different styles (checked live on 3 December 2026).
- The generated payloads shown in `destination-preview-teams-classic-admin-1440.png`
  and `destination-preview-discord-debug-admin-1440.png` contain emoji
  characters (the Home Assistant house emoji and the event emoji) that the
  capture browser renders as an empty box because it has no colour emoji font.
  The box is in the JSON text of the preview, not in a Nowlert control, and
  the same box appeared when the preview was generated again live on
  31 October 2026. A browser with an emoji font shows the emoji instead.

## Not captured on purpose

- Delivery history without a source filter and the Email Alerts Activity tab:
  message subtitles and bodies contain real mailbox addresses and real
  message subjects (re-confirmed live on 23 October 2026).
- Email Alerts Mailboxes tab: a personal mailbox label (only the Edit mailbox
  dialog of the QA fixture's IMAP test mailbox is captured, with the list hidden
  behind the dialog backdrop).
- Users without a search filter: personal names of other accounts.
- Backups: a private storage address.

These pages are described in writing in the [WebUI guide](../../webui.md).
The historical `v3.1.0-*.png` and `v2.5.2-*.png` captures one folder up are
unchanged and remain labelled as historical.
