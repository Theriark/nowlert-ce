# Interface captures, v27.0.0

Screenshots of the Nowlert CE web interface used by the README, the Docker Hub
README and the [WebUI guide](../../webui.md). The folder keeps the name of the
first release candidate. The captures were taken on a development installation
with test accounts and test data; private values are masked as described in
the [screenshot privacy](../../guides/screenshot-privacy.md) policy.

File names follow `<page>-<state>-<role>-<width>.png`. Viewports are CSS
pixels at scale 1: 1440×900 (desktop), 768×1024 (narrow window) and 390×844
(phone-width window). The 768 and 390 px captures show the responsive layout
in a narrow browser window, not the Nowlert Mobile app.

| File | Shows | Account | Width |
|---|---|---|---|
| `audit-log-overview-admin-1440.png` | Audit log: event counters for the last 7 days, the health checks with **Run checks**, the latest health check run and the event list; the account name in the sidebar corner and the whole **User** cell of each row (user name and record identifier) masked | administrator | 1440 |
| `dashboard-live-admin-1440.png` | Dashboard, **Last 1 month**: delivery counters, deliveries per day, Recent Activity with neutral sample events and system health; sidebar account name masked | administrator | 1440 |
| `dashboard-live-admin-390.png` | Dashboard, **Last 1 month**, top of the page (metric cards in one column) | administrator | 390 |
| `dashboard-live-admin-768.png` | Dashboard, **Last 1 month**, two-column metric cards above the chart | administrator | 768 |
| `dashboard-live-user-1440.png` | Dashboard, **Last 1 month**, shorter sidebar and **User** chip; account name masked | regular user | 1440 |
| `delivery-history-zabbix-admin-1440.png` | Delivery history, **Zabbix** source filter, **All dates**, newest first, first event selected: neutral sample events (`storage-03`, `storage-02`, `backup-01`); sidebar account name masked | administrator | 1440 |
| `destination-editor-teams-admin-1440.png` | Add destination, Microsoft Teams, Message style **Modern Card**; empty form | administrator | 1440 |
| `destination-preview-discord-debug-admin-1440.png` | Preview dialog, Discord destination, severity **Debug**, **Modern Card**, output scrolled to the context line that reads **Debug** | administrator | 1440 |
| `destination-preview-routes-drawer-admin-1440.png` | Preview dialog of a Discord destination, **Information**, **Classic Card**, preview generated, with the **Manage routes** drawer open (7 of 7 routes, Active badge beside each route, Done button) | administrator | 1440 |
| `destination-preview-teams-classic-admin-1440.png` | Preview of a Teams destination with **Classic Card** selected, **Information**, output scrolled to the text column set of the Classic Card | administrator | 1440 |
| `destination-preview-teams-modern-admin-1440.png` | Preview of the same Teams destination with **Modern Card** selected, **Information**, output scrolled to the card body (the image block; its `url` value, which names the installation's host, masked) | administrator | 1440 |
| `destinations-list-admin-1440.png` | Destinations list: two Discord, Nowlert Mobile, Slack, Teams and Webhook cards; sidebar account name, the owner chips of other test accounts (and of the signed-in administrator) and the shared destinations' channel labels masked; the generic `USER` owner chip is visible | administrator | 1440 |
| `destinations-list-admin-390.png` | Destinations list, top of the page; same masks as at 1440 px | administrator | 390 |
| `destinations-list-admin-768.png` | Destinations list, one card per row; same masks as at 1440 px | administrator | 768 |
| `destinations-list-user-1440.png` | Destinations list (shared destinations of other owners, all view only); account name, owner chips other than `USER` and channel labels masked | regular user | 1440 |
| `email-alerts-groups-admin-1440.png` | Email Alerts, Groups tab: one group, **Monitoring alerts** | administrator | 1440 |
| `email-alerts-mailbox-edit-imap-admin-1440.png` | Edit mailbox dialog of an IMAP mailbox (**Nowlert IMAP**); the email address, IMAP host and username fields and the mailbox list behind the dialog backdrop masked | administrator | 1440 |
| `email-alerts-rules-admin-1440.png` | Email Alerts, Rules tab: one enabled rule per classification (Ignore, Information, Urgent, Warning alerts) in the **Monitoring alerts** group | administrator | 1440 |
| `email-alerts-rules-admin-390.png` | Email Alerts, Rules tab as stacked rule cards, scrolled to the first full card | administrator | 390 |
| `email-alerts-rules-admin-768.png` | Email Alerts, Rules tab as stacked rule cards, below the enabled-rule counts | administrator | 768 |
| `filtering-list-admin-1440.png` | Filtering: four shared destinations (Discord, Slack, Teams, Webhook) with their filter names, status and sharing badges, pinned **Actions** column, Integration behavior cards | administrator | 1440 |
| `routing-flow-live-admin-1440.png` | Routing Flow, **Last 1 month**: counters, integration cards and the Discord and Nowlert Mobile destination cards (no active filter in the topology) | administrator | 1440 |
| `routing-flow-live-admin-390.png` | Routing Flow, **Last 24 hours**, top of the page (counters in one column, first integration cards) | administrator | 390 |
| `routing-flow-live-admin-768.png` | Routing Flow, **Last 24 hours**: counters in two rows, then the integration and destination columns | administrator | 768 |
| `security-profile-admin-1440.png` | Security: **Choose picture** without **Remove**, **Event API tokens** heading, **+ New token** | administrator | 1440 |
| `security-profile-user-1440.png` | Security for the regular user `nowlert-user`, same layout | regular user | 1440 |
| `settings-regional-admin-1440.png` | Settings (Regional, Updates, Housekeeping): "Nowlert is up to date" after the check of 07:35, running version 27.0.0, available version 3.1.6 (the latest published release), housekeeping enabled with its next run | administrator | 1440 |
| `sign-in-empty-signed-out-1440.png` | Sign in, empty form | signed out | 1440 |
| `sign-in-empty-signed-out-390.png` | Sign in, empty form | signed out | 390 |
| `sign-in-empty-signed-out-768.png` | Sign in, empty form | signed out | 768 |
| `users-search-admin-1440.png` | Users filtered to `nowlert`: `nowlert-admin` (**Administrator**, current account) and `nowlert-user` (**User**, never signed in); **Recent activity** shows **User · Create** and **Session · Login** by `nowlert-admin` | administrator | 1440 |
