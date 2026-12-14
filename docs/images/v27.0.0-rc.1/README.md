# Interface captures, v27.0.0

Screenshots of the Nowlert CE web interface used by the README, the Docker Hub
README and the [WebUI guide](../../webui.md). The folder keeps the name of the
first release candidate. The captures were taken on a development installation
with sample accounts and sample data, except the regular account's Dashboard,
Destinations and Security captures, the preview with the Manage routes drawer
and the Settings capture, which are rendered by the interface's page tests
against neutral sample data. Account names, owner chips, destination
names and channel labels are neutral sample data and are not masked; e-mail
addresses, host names and other private values are masked as described in the
[screenshot privacy](../../guides/screenshot-privacy.md) policy.

File names follow `<page>-<state>-<role>-<width>.png`. Viewports are CSS
pixels at scale 1: 1440×900 (desktop), 768×1024 (narrow window) and 390×844
(phone-width window). The 768 and 390 px captures show the responsive layout
in a narrow browser window, not the Nowlert Mobile app.

| File | Shows | Account | Width |
|---|---|---|---|
| `audit-log-overview-admin-1440.png` | Audit log: event counters for the last 7 days, the health checks with **Run checks** (External backup **disabled**, Mailbox synchronization **Warning**), the latest health check run and the event list with the **User** column (`ana.ribeiro`, `joao.santos` and their record identifiers); nothing masked | administrator | 1440 |
| `dashboard-live-admin-1440.png` | Dashboard: **Integrations 9**, **Destinations 3**, **Routes 11**, **Success rate 96.6%** (28 delivered) and **Failures 1** tiles; the **Deliveries per day** chart from 12 November to 13 December, its 13 December bar showing 28 delivered and 1 failed of 29 attempts; Recent Activity with the two **platform/api | Deploy to production** GitHub Actions events, the two **app-03 CPU load back to normal** Checkmk events and the **api-gateway API latency back to normal** Grafana event; sidebar account `ana.ribeiro` | administrator | 1440 |
| `dashboard-live-admin-390.png` | Dashboard, **Last 1 month**, top of the page (metric cards in one column) | administrator | 390 |
| `dashboard-live-admin-768.png` | Dashboard, **Last 1 month**, two-column metric cards above the chart | administrator | 768 |
| `dashboard-live-user-1440.png` | Dashboard of the regular user `joao.santos`, **Last 1 month**: the regular-account counters **Your integrations 3** (Sources of your routes), **Destinations you can see 3** (Yours and shared with you), **Your routes 3** (Your enabled routes, each counted once), **Success Rate 80%** (4 delivered) and **Failures 1**; the Deliveries per day chart and Recent Activity with Zabbix, Grafana and Checkmk sample events delivered to the `Discord – On-call`, `Slack` and `Webhook` destinations | regular user | 1440 |
| `delivery-history-zabbix-admin-1440.png` | Delivery history filtered to **Zabbix**, **182 events**, newest first: `storage-03` and `storage-02` **Disk usage 92%** warnings of 10 December 2026, 01:16–01:18, with delivered, one failed and two retry scheduled outcomes; the selected `storage-03` event's detail panel shows delivery to **Nowlert Mobile** over HTTP 202; sidebar account `ana.ribeiro` | administrator | 1440 |
| `destination-editor-teams-admin-1440.png` | Add destination, Microsoft Teams, Message style **Modern Card**; empty form | administrator | 1440 |
| `destination-preview-discord-debug-admin-1440.png` | Preview dialog of the **Discord – On-call** destination, severity **Debug**, **Modern Card**, output scrolled to the context line that reads **Debug** | administrator | 1440 |
| `destination-preview-routes-drawer-admin-1440.png` | Preview dialog of the **Discord – Operations** destination, severity **Information**, **Modern Card**, preview generated, with the **Assigned routes** drawer open: 7 of 7 routes selected (`Email Alerts`, `Prometheus HTTP`, `Portainer HTTP`, `Zabbix HTTP`, `Checkmk HTTP`, `Grafana HTTP`, `Home Assistant HTTP`), an **Active** badge beside each, Done button | administrator | 1440 |
| `destination-preview-teams-classic-admin-1440.png` | Preview of the **Teams** destination with **Classic Card** selected, severity **Information**, preview generated (the classic-style output JSON) | administrator | 1440 |
| `destination-preview-teams-modern-admin-1440.png` | Preview of the same **Teams** destination with **Modern Card** selected, severity **Information**, preview generated (the modern-card output JSON) | administrator | 1440 |
| `destinations-list-admin-1440.png` | Destinations list: **Discord – On-call**, **Discord – Operations**, Nowlert Mobile (the account's own), Slack (`#alerts`), Teams (`#oncall`) and Webhook (`ops-webhook`) cards, the shared ones marked **View only**; sidebar account `ana.ribeiro`; nothing masked | administrator | 1440 |
| `destinations-list-admin-390.png` | Destinations list, top of the page (**Discord – On-call**, **Discord – Operations**, Nowlert Mobile); nothing masked | administrator | 390 |
| `destinations-list-admin-768.png` | Destinations list, one card per row; nothing masked | administrator | 768 |
| `destinations-list-user-1440.png` | Destinations list of the regular user `joao.santos`: the account's own `Discord – On-call` destination (Private, `joao.santos`, Last test passed, full actions) and the shared `Slack` and `Webhook` destinations (`ana.ribeiro`, **View only**, Preview only); nothing masked | regular user | 1440 |
| `email-alerts-groups-admin-1440.png` | Email Alerts, Groups tab: one group, **Monitoring alerts**; sidebar account `ana.ribeiro` | administrator | 1440 |
| `email-alerts-mailbox-edit-imap-admin-1440.png` | Edit mailbox dialog of an IMAP mailbox (**Nowlert IMAP**); the email address, IMAP host and username fields and the mailbox list behind the dialog backdrop masked | administrator | 1440 |
| `email-alerts-rules-admin-1440.png` | Email Alerts, Rules tab: one enabled rule per classification (Ignore, Information, Urgent, Warning alerts) in the **Monitoring alerts** group | administrator | 1440 |
| `email-alerts-rules-admin-390.png` | Email Alerts, Rules tab as stacked rule cards, scrolled to the first full card | administrator | 390 |
| `email-alerts-rules-admin-768.png` | Email Alerts, Rules tab as stacked rule cards, below the enabled-rule counts | administrator | 768 |
| `filtering-list-admin-1440.png` | Filtering: four shared destinations (**Discord – Operations**, Slack, Teams, Webhook) with their filter names (**Operations alerts**, **Slack alerts**, **Teams alerts**, **Webhook alerts**), status and sharing badges, pinned **Actions** column, Integration behavior cards | administrator | 1440 |
| `routing-flow-live-admin-1440.png` | Routing Flow, **Last 1 month**: counters, integration cards and the **Discord – On-call**, Nowlert Mobile and **Discord – Operations** destination cards (no active filter in the topology) | administrator | 1440 |
| `routing-flow-live-admin-390.png` | Routing Flow, **Last 24 hours**, top of the page (counters in one column, first integration cards) | administrator | 390 |
| `routing-flow-live-admin-768.png` | Routing Flow, **Last 1 month**: counters in two rows, then the integration and destination columns | administrator | 768 |
| `security-profile-admin-1440.png` | Security for the administrator `ana.ribeiro`: **Choose picture** without **Remove**, the **A health check needs attention** notice, **Event API tokens** heading, **+ New token** | administrator | 1440 |
| `security-profile-user-1440.png` | Security for the regular user `joao.santos`: profile with Access status Active, MFA status Disabled, one active session, Security posture Fair, and an empty **Event API tokens** list with **+ New token** | regular user | 1440 |
| `settings-regional-admin-1440.png` | Settings (Regional, Updates, Housekeeping) for `ana.ribeiro`: Regional settings with the **UTC** timezone and the 24-hour clock selected and **Save settings**; **Nowlert is up to date**, running version 27.0.0, available version **Unknown**, last checked 14 December 2026 at 09:22; Housekeeping enabled, next run 15 December 2026 at 03:15 | administrator | 1440 |
| `sign-in-empty-signed-out-1440.png` | Sign in, empty form | signed out | 1440 |
| `sign-in-empty-signed-out-390.png` | Sign in, empty form | signed out | 390 |
| `sign-in-empty-signed-out-768.png` | Sign in, empty form | signed out | 768 |
| `users-search-admin-1440.png` | Users searched for `.`: `ana.ribeiro` (**Administrator**, current account) and `joao.santos` (**User**); **Recent activity** shows **Session · Login** by `ana.ribeiro` and **Session · Logout** by `joao.santos` | administrator | 1440 |
