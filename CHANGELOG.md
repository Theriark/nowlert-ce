# Changelog

## Unreleased

### Changed

- Audit log (NCE-134): with about 900,000 audit events, opening the Audit
  log stays under about a second instead of several, and the page, the
  Dashboard and the Audit log ask for the summary once between them.
  Searching within the default seven-day window is fast; an all-time search
  over a very large log can take ten seconds or more, shows **Refreshing…**
  over the previous rows meanwhile, and no longer keeps other requests
  waiting. After a restart the health check's database check gives way to a
  waiting change, so pages no longer stall behind it. Database schemas 20 and 21 add the Audit log and history time indexes this needs:
  about 160-180 MB more at 900,000 audit events, built once at the upgrade
  in about 6-8 seconds.

### Fixed

- Generic webhooks: an owner can store custom transport values (method,
  headers, body template, timeout, signing) without turning them on, by
  saving with **Turn on** unticked (`"custom_transport": false` in the API).
  The webhook keeps sending standard deliveries and shows **Review needed**
  until the owner turns the values on; a signing key is needed only then.
- Import: an export includes the built-in routes every account starts with.
  Importing it no longer fails on their names: a built-in route the account
  already has is used as it is, the preview says so and counts it apart from
  the routes the import creates, and destinations assigned to it keep that
  assignment.

### Added

- `GET /api/health` returns a `boot_id` that changes at every start, so the
  WebUI can tell when a restart (for example after a restore) has finished.
- Administrators can preview the WebUI's "busy" and "could not start"
  messages from two audited diagnostics endpoints, without loading the
  server.
- `GET /api/v2/session` returns the deployment environment (`development`,
  `stage`, `production`, or `null`) set with `NOWLERT_DEPLOYMENT_ENVIRONMENT`.

- Gate 2 final card walk (9 Dec 2026): a restore's safety snapshot is
  listed as **Automatic (before restore)** instead of Manual (the backup manifest records
  it, and older ones are found from the restore's audit event), and the
  Restore and Delete confirmations name a snapshot by its time and short ID
  (L-1, NCE-147). The import preview's "ISSUES (206)" heading no longer
  wraps (L-2, NCE-148). A filter saved but off reads "filter off" in the
  Filters column, not "filtering disabled", and Status notes "No integration
  filter on" (L-3, NCE-149). The Email Alert rule editor offers only groups
  the rule's owner has, and says so when there is none, instead of letting
  Save fail (L-4, NCE-144). German and Czech label an event's Target and
  Destination differently ("Zustellziel" / "Ziel") (L-5, NCE-139). A wrong
  password shows the plain wrong-password sentence in every language, not
  the generic error (L-6, NCE-135/150).
- Data tools import (Gate 2 final walk Q-1, NCE-148, operator decision): an
  import belongs to the administrator who applies it. Every destination
  (private ones included), its filters and every route it creates are owned
  by the importing administrator, whatever owner the export names; before,
  they kept the exported owner, and the administrator could neither edit
  nor delete them. Names that were unique only per exported owner (each
  user's "Nowlert Mobile") are imported as "<name> (<exported owner>)", then
  " (2)", with a preview warning, instead of stopping the import (#748
  review F1). Imported private destinations become the administrator's, so
  share or recreate the ones other users rely on.
- State backups no longer hold up Nowlert while they run (#747): the copy
  of the database is taken without syncing it (about 0.1 s with every
  connection held, instead of several seconds) and then written to disk in
  small paced chunks, as are restore and mirror copies, so the backup's
  hundreds of MB never make other changes and requests wait. Keep the state
  volume on a filesystem no other heavy writer shares (docs/deployment.md).
- Restart during a backup (#747): the scheduled backups, housekeeping and
  mailbox synchronization keep running when an attempt fails (for example
  "database is locked"); the error is logged and the job is tried again,
  waiting longer after each failure in a row. A scheduled backup interrupted
  by a restart runs again (at most twice per period) instead of keeping the
  period's slot. Housekeeping deletes a short range of rows at a time,
  pauses at least three times as long as each step and writes no more than
  about 512 KB per second, for at most ten minutes per run, so a large
  cleanup (after shortening a retention period) no longer blocks Nowlert or
  answers "database is locked", even on a slow disk. What is left is
  removed by further runs every 15 minutes, and Settings › Housekeeping
  shows how many old records are still being removed. An Audit or Delivery history page
  that cannot be loaded says why when the reason is known (Nowlert is busy,
  or did not answer in time). After a restore Nowlert exits on purpose and
  is started again by the container's restart policy: keep `restart:
  unless-stopped`.
- Gate 2 re-walk (6 Dec 2026): delete and rotate confirmations name their
  item: the destination, the destination filter, the Event API token (rotate,
  revoke and delete) and the recovery snapshot, by its date (Test Engineer
  L-2, RW-EN-08, RW-DE-04). Routing Flow **Recent Deliveries** is a list of
  cards whenever its panel is too narrow for the table, instead of a table
  scrolling sideways (L-1, RW-EN-04), and a filter card's destination name wraps, with a tooltip
  (RW-EN-09). On phones the Backups status box no longer flips back to a
  half-width box when the header updates (UI-EN-53). An unapproved
  private-network card has a "Private-network target · approval needed" chip
  and a secondary Approve (RW-EN-02). The Mailboxes Private pill, Filtering
  cards and Email Alerts group buttons have room (UI-EN-26, RW-EN-05,
  RW-PL-01, RW-EN-10); the page header's second row follows one rule at 768
  and 390 (RW-EN-06); an empty Delivery history hides **Bottom** (RW-EN-03);
  the Dashboard legend lines up (RW-DE-01); a clamped Audit health detail has
  a tooltip and opens in full (RW-DE-03); the drawer no longer offers
  "Collapse navigation" (RW-DE-05, RW-FR-03, RW-PL-03); Delivery history fits
  a phone in French and Polish (RW-FR-01, -02, RW-PL-02); German Settings ›
  Updates lines up at 390 (L-3); the host alias example is translated ("z. B.
  Webserver 01", RW-DE-02); and key events on the document no longer throw
  (RW-EN-07).
- Routing Flow and Dashboard (Gate 2 UI-EN-16, -17, -18, -21, -43, -45,
  UI-DE-09, -10, -17, -18, -20, UI-FR-07, UI-PL-05): fallback routes are named
  by their input ("Fallback (HTTP)"); the filter card text is at least 11 px
  and its title wraps, with the full name as a tooltip; the phone layout drops
  the zoom controls and shows section headings. UniFi and Dell icons show
  their brand mark at a readable size in every browser (cropped mark files,
  `assets/icons/*-mark.png`). Settings and Dashboard panels no
  longer clip 4 px, and "Save settings" stays on one line. The Dashboard
  retry legend reads "Retry scheduled", "info" activity reads "Information",
  health check names are translated, and the German Workspace Summary title
  fits on two lines.
- Delivery history (Gate 2 UI-EN-21, -22, -23, -51, -52): one name,
  "Information", for the information severity; the details title wraps and
  its time stays whole; **Back to list** when the details are under the
  list; an empty date range offers **Show all dates** and hides the pager;
  on phones the filters fold behind a **Filters** button with a count of
  active filters.
- Gate 2 UI walk, the lows: Users > Recent activity shows a change made on
  the page at once (it was read every 30 s at most; Test Engineer L-8).
  Filtering rows count like the filter's own list ("5 integrations · filter
  on for 1"). Email Activity shows 50 messages, then **Show 50 more**, and
  its menus use sentence case. An IMAP mailbox's storage note no longer
  talks about Gmail and Microsoft 365. The Housekeeping note no longer
  contradicts its Save button. Security says "A health check needs
  attention" for the system badge, never claims "All systems operational"
  before the health checks have loaded (it says "Checking…", or that the
  status is unavailable), wraps the badge only between words and shows "MFA
  can be enabled" as a recommendation. Backup confirmations name the
  destination and the snapshot's date instead of its ID, and start with a
  capital letter in German and Dutch; English dates write "Sep" like the
  other months. A destination's test error reads as a sentence, the
  saved-secret hint shows for every type with a stored credential, Reply-To
  is translated, and the value "test" reads "Test event". Integration
  settings no longer say "Database". The sign-in page sends no Filtering
  request and fits a phone without empty scrolling, and signing out clears
  the page from the address. The Users status badge is a switch: a knob
  and colour with the state word ("Enabled" / "Disabled") beside it, named
  "Account enabled: <name>" whatever the state, with a focus ring; the
  confirmation stays, and the Backups destination column reads "Mount
  host". On phones the page header's second row starts
  at the left edge; the Event API tokens heading sits in its panel; German
  destination cards put their four actions in two rows; and several German
  texts are corrected ("Zustand · Prüfung", "JSON-Import prüfen",
  "Sicherheitskopie", the token help's word order). The profile menu
  draws its icons as hidden SVGs instead of the text glyphs ◇ and ↪
  (#743 Test Engineer L-3). Users shows 20 users per page instead of 6, and
  the profile chip and restart dialog say "Administrator" like Account and
  Users (L-4). Member since and the session line on Account are drawn again
  once the regional settings have loaded, so they no longer show English
  months in other languages (L-6). A long profile menu label ("Nowlert neu
  starten", "Redémarrer Nowlert", "Uruchom ponownie Nowlert") wraps
  between words inside the menu instead of running past its right edge.
- Gate 2 UI walk, layout: the Audit log list fits its panel in every
  language (German, French and Polish rows had a fixed minimum width, so the
  action was cut to a few letters and time, user and resource disappeared);
  titles, names and health check titles wrap instead of being cut, and below
  821 px the time shows under each action. Delivery history rows keep their
  severity, outcome and time at 820 px and narrower. Filtering, Users and
  Event API tokens are card rows at 900 px and narrower instead of tables
  wider than the screen with a pinned Actions column over other columns.
  On phones the Backups header scrolls away with a one-row Last backup /
  System status box, backup destination cards show the whole status and
  last-test time, Email Alerts groups are one card per row, and the file
  picker shows its whole "No file chosen" label in every language. Account
  security stat values stay inside their cards at tablet widths. Manage
  routes shows each route's owner on its own line, whole, with a tooltip,
  and its rows no longer overlap when there are more routes than the list
  shows at once (#743 Test Engineer M-1). On phones the Backups Recovery
  snapshots and Stored copies are cards with named actions instead of
  tables that scroll sideways (M-2). The Audit search placeholder is
  "Search audit events", which fits in every language; the fields it
  searches are in its tooltip (L-1).
- Gate 2 UI walk, behaviour: Manage routes has **Cancel** next to **Done**;
  Cancel, × and Escape put back the routes ticked when the drawer opened
  (× used to keep them, Test Engineer L-7), and Escape closes only the drawer.
  Escape in the filter editor goes back to the integration list instead of
  closing the wizard. The filter wizard's primary button reads **Save and
  close** (it was **Close** beside **Cancel**). A destination name filled in
  for Nowlert Mobile is cleared when another type is chosen.
- Gate 2 UI walk, accessibility: every dialog is named after its heading;
  the filter editor's match, value and remove controls, the Email Alert rule
  condition controls and the user search have names; filter placeholders
  show example values ("e.g. web-01") instead of field keys; the navigation
  drawer on narrow screens is a modal dialog that takes focus, keeps Tab
  inside, and closes on Escape, its new × or a click beside it, returning
  focus to ☰; Tab wraps within the open drawer, and a dialog opened from a
  menu item (Restart Nowlert) gives focus back to the profile button, inside
  the drawer when it is open, instead of the page body (Test Engineer r2
  L-1); the profile menu moves with the arrow keys, Home and End; the
  Email Activity "…" menu closes on Escape; Connect mailbox starts on
  Provider and the destination editor on its first field; Email Alert rule
  and group dialogs say "Add …" or "Edit <name>"; backup destination buttons
  are named "Test/Edit/Delete <destination>"; and a token's Allowed
  integrations is a checkbox list with a selected count instead of a
  multiple select.
- Preview offers the message styles the editor offers: Slack and Microsoft
  Teams show Modern Card and Classic Card, starting on the saved style,
  instead of a single disabled "Native"; types without a style choice show
  no style field.

- Gate 2 walk (backend): approving or withdrawing private-network delivery
  in the destination editor, on creation, by import or by configuration is
  recorded in the Audit log as an approval or withdrawal with its details,
  as the dedicated action is; saving a destination records route and
  filtering changes only when they change. Destination URL errors are
  translated in full and name the field as the form does. A destination
  type has one name everywhere ("Generic webhook"), also in search, and the
  generic fallback sources read "Generic SMTP" and "Generic HTTP". Server
  messages read as translated sentences, import errors with their item
  ("Destination 1: ..."). Counted messages use each language's plural forms
  ("1 destination", "5 miejsc docelowych"; no "(s)"). The delete
  confirmation says that routes stop delivering to a deleted destination and
  its history is kept. The Audit log shows action labels only, never raw
  codes. A mailbox whose folder scan the provider refuses is no longer shown
  Healthy. The dashboard counts audit issues as the Audit log does, and a
  healthy database check reads "Integrity check passed".
- Narrow windows and long languages (older layout findings): at 390 px in
  German the Preview dialog's output heading puts JSON and Copy on their own
  row instead of running past the dialog, the destination editor's Routing
  card shows each route's whole name (a long name wraps inside its pill), the
  Data tools card titles stay inside their cards, and the Audit page's Health
  checks heading no longer runs under Run checks. A recovery snapshot's
  detail line wraps in the Details column, and from 701 px to 1180 px the
  Recovery snapshots and Stored copies tables fit their panels (Delete and
  Restore show only their icons there), so the pinned Actions column no
  longer covers Size. An incomplete snapshot listed on its own has no empty
  space left of Delete. The integration settings dialog code for Xen
  Orchestra, Zabbix and Dell iDRAC, which the WebUI no longer offered, is
  removed: the API still refuses `show_ids: true`, and Dell iDRAC trusted
  clients stay per destination in Filtering.
- Search in your language (SRCH-I18N-1): Delivery history, the Audit log
  and Email activity also find what the rows show in the language you use:
  outcomes, severities and statuses, action names, the reason sentence of a
  withdrawal, source names, destination type names and the error a delivery
  shows (in German, "Fehlgeschlagen" finds failed deliveries and
  "zurückgegeben" finds every "Das Ziel hat HTTP … zurückgegeben", whatever
  the status). Stored values keep matching.
  Delivery history and the Audit log search every page on the server; the
  target of a private-network event is still never searched. The Audit log
  details show a destination type by its name ("Generic webhook").
- Audit log (Test Engineer after #739): a private-network approval withdrawn
  because the owner changed the delivery target now stores the owner and the
  destination's name, as approvals do, so once the destination is deleted
  the details still name both. Older events are not changed.
- Audit log (AUD-PN-1): administrators see private-network approvals and
  withdrawals on other users' private destinations, with who, when, the
  destination name and its owner, never the URL, the delivery target or a
  secret; regular users see what they saw before. The search never matches
  the target of these events, and the details read Destination, Owner,
  Changed and Reason (as a sentence), translated; the list row shows the
  destination's name.
- Start-up (Test Engineer O-10, L-2): if the start-up requests cannot be
  answered, the WebUI shows "Nowlert could not start" with the reason and a
  Reload button instead of a blank page. It tells a server that could not be
  reached from one that answered with an error (with the server's reference
  when it has one).
- Acknowledging an interrupted restore (#736 review r2): if archiving stops
  partway, what was archived and what remains is recorded in the Audit log
  as "partial", the warning stays and a retry finishes; a journal archived
  by a concurrent acknowledgement no longer breaks a Health read.
- Destination setting messages (#736 Test Engineer L-3): a setting that is
  not a yes or no, or not a whole number in range, is named in plain words
  ("Signing must be on or off", "The timeout must be between 1 and 30
  seconds", …), never by its field name; a signing key sent among the
  settings is pointed to the credential. When more than one interrupted
  restore is kept aside, the Health warning says how many.
- More destination messages in plain words (#737 Test Engineer L-5): the
  email address fields ("The sender address must be a valid email
  address.", "Enter at least one To address.", …), the message styles, and
  a setting the destination type does not have ("“Use Components v2”
  applies only to Discord destinations.", …). An acknowledgement that
  stopped partway shows its message in the WebUI instead of "The action
  failed." and reruns the checks (L-4).
- Database under heavy disk I/O (Test Engineer O-8): page loads answered 500
  "database is locked" when a commit took longer than 5 seconds. A request
  now waits up to 30 seconds for another connection's lock, and only then
  answers 503 "Nowlert is busy right now. Try again in a moment." with
  Retry-After. The WebUI tries a read once more after Retry-After and
  otherwise shows that message; "database table is locked", which waiting
  does not clear, stays an error.
- Webhook body template messages (#736 review L1) use plain words and give
  the limit, for example "The body template must be a JSON object." or "An
  object in the body template has more than 64 keys."
- Integrations (#736 review L2): Xen Orchestra job/run IDs and Zabbix
  problem IDs are always hidden; their switches are shown off and disabled
  with the reason instead of failing on save, and the API refusal no longer
  names a field.
- Audit Health card (#736 Test Engineer M-1): the Acknowledge button has its
  own row under the status line and is as wide as its label, in every
  language and width. A private-network approval that is not a yes or no
  is refused in plain words (L-2).
- Restore recovery (#736 review note 2): each uncertain recovery keeps its
  own journal, so a second one before an acknowledgement does not overwrite
  the first; Acknowledge archives them all.
- Webhook custom transport messages (Test Engineer L-1): turning the
  settings on with signing on and no key stored now says "Signing is on but
  no signing key is stored. Add a signing key of 16 to 4096 bytes, or turn
  signing off." The signing-key length error and the Discord refusal use
  plain words too; no message shows hmac_secret or other field names.
- Restore recovery (item 413): the "state may have changed" Health warning
  stays, also after restarts, while the interrupted restore's journal is
  kept aside. An administrator acknowledges it from the Health card once the
  state is checked; the journal is archived and the action is audited.
- Restore recovery (Test Engineer, O-7): when a restore was rolled back but
  that could not be recorded, the next start no longer says the previous
  state was put back. Health says the state may have changed since and to
  check it or restore the latest safety snapshot. That start changes
  nothing: secrets and config.yaml created since are kept, and the journal
  is kept aside for inspection.
- Webhook custom transport WebUI (#731 reviews): the Custom transport
  section is a boxed card, its subtitle wraps, the editor heading no longer
  overflows, X-Nowlert-Signature never breaks, and the timeout is required
  only when "Turn on these settings when saving" is ticked. A pending
  webhook's Preview shows the fail-closed line even when it is disabled,
  and Preview says "nothing would be sent". The list served right after the
  YAML migration carries the owner's full transport view.
- Backup deletion (Test Engineer, P-5): a delete that failed partway left a
  half-deleted backup the API could not remove any more: a retry answered
  "backup manifest is invalid". Deleting it again now removes what is left;
  a backup that fails its checks (for example a damaged one) can be deleted
  too, instead of being refused. Such backups are now listed as
  **Incomplete** (`incomplete_backups` in `GET /api/v2/backups`: id and time
  only), so they can be found and deleted after a reload. They have a Delete
  action only, with no restore, mirror or download. Only a real validation
  failure marks a backup incomplete; a damaged database file inside the
  backup counts as one. A read error, for example a passing
  NFS or SMB problem, leaves it out of that list load and is logged, so a
  healthy backup is never offered for deletion only.
- "Not found" answers (404) no longer put quotes around their message, for
  example `'backup not found'`.
- Backup restore (Test Engineer, P-6 and O-3): restoring a missing backup
  answers 404 "backup not found", as deleting does. When a backup cannot be
  read or restored, for example because of folder permissions, the restore
  answers a fixed message instead of one that shows the container path. The
  system's text is logged for the operator. A restore that fails after the
  live data was moved says it was interrupted and returned to the previous
  state, naming the safety snapshot. If even that return fails, it says the
  live data may be incomplete, names the safety snapshot to restore, and logs
  the problem as critical. Both answer HTTP 500, with the codes
  `restore_interrupted` and `restore_rollback_failed`, instead of a 400
  validation error. A previous state that was not really put back counts as a
  failed return. A failure to clear away the previous state after a
  successful restore is only logged; the restore stays successful. Restoring
  a snapshot whose files fail the integrity check answers 400 "This snapshot
  is damaged and cannot be restored." instead of a 500; nothing is changed
  and the reason is logged.
  Leftovers of an earlier restore (the previous database, secret files and
  configuration kept aside, and staging folders) are removed when Nowlert
  starts and before each restore, and the removal is logged. If one cannot be
  removed, Health shows a "Restore leftovers" warning; Run checks looks
  again, so it clears once the permissions are fixed.
  A restore now keeps a journal while it swaps the live files. If Nowlert
  stops in the middle, the next start puts the previous database, secrets and
  configuration back before it opens the database, instead of creating an
  empty one and starting first-run setup. Health shows "Interrupted restore".
  The previous state kept aside is never removed while the live database is
  missing or a journal exists.
  The journal and every swap are synced to disk, a finished restore is
  recorded so a later start never undoes it, and recovery checks the
  journal (including the configured config.yaml) before it moves anything.
  A restore makes all its writes on the staged copy before the swap, and
  SQLite's -journal/-wal/-shm files always move with their own database, so
  a crash can no longer leave a hot journal that corrupts the recovered
  database on the next start.
  The staged database, secret files and configuration copies are synced to
  disk before anything live is replaced.
  A rolled-back restore is recorded as finished, and recovery removes the
  backup's secrets or configuration only when the journal shows they were
  installed, so a later start never deletes secrets or a config.yaml
  created after a failed restore. A rolled-back restore marks its journal as
  rolled back before closing it, so even a journal left behind is only
  removed at the next start and never puts an old config.yaml back.
  The error no longer shows the container path; it says the backup could not
  be deleted completely and to delete it again, or to check the folder's
  permissions. The system's text is logged for the operator.
- Destinations list hang (Frontend and Test Engineer, HIGH): the API stopped
  answering, sign-in included, until a restart. It took two concurrent
  requests from the owner of a generic webhook with custom transport values,
  and the Destinations page sends two lists at once. Each request kept its
  shared read connection, and reading the webhook credential for the card
  warnings waited for every other connection to close. Reading a secret no
  longer blocks other reads: it still waits while a backup, restore or
  credential change runs, and they wait for it. Database maintenance inside
  a read request now fails at once instead of waiting forever, and runs as
  before when nothing else holds the database. Read requests that can write
  state run without the shared read connection, so their changes are always
  stored:
  - a mailbox's folders and an email preview, which refresh an expired OAuth
    token and can rotate the refresh token;
  - the configuration inventory, the health checks, preferences, integration
    and backup settings and the metrics, which synchronize the configuration;
  - every read while the YAML file is authoritative for destinations and
    routes.

  A read request also never waits for the configuration sync lock: when
  another request is synchronizing, it uses the latest result. Waiting there
  closed a cycle (sync lock, read connection, a waiting backup or credential
  change) that could hang the API the same way. A destination deleted while
  the list is read is left out instead of failing the list with 404; this is
  logged.
- Lock order (Code Reviewer, follow-up to the destinations list hang): two
  older paths could also hang every request.
  - A backup or restore took the backup lock and then waited for every
    database connection, while an administrator opening Backups held a
    connection and waited for that lock. Backups and restores now wait for
    the database first, then take the lock. A failed backup deletion
    records its audit event after releasing the lock.
  - The system route check took its lock and then opened a connection, which
    could wait behind a backup or credential change. It now takes a
    connection first, then the lock.
- Backups after a crash (Test Engineer, P-3): a backup interrupted by a crash
  or restart left its run open, and every manual backup then answered
  "another backup is already running", even after a restart. Open runs that
  no backup is running are now closed as "interrupted": at start-up, and
  when the next backup starts. A backup that is really running still blocks
  a second one. Run one Nowlert process per state directory
  (docs/platform-state.md).
- Health checks during a backup (Test Engineer, P-4): the SQLite integrity
  check held a database connection while it read the whole database, and a
  backup waited for it while blocking every other request (tens of seconds
  on a large database). The result is now reused for 10 minutes, only one
  check runs at a time, and a running check stops as soon as a backup,
  restore or credential change waits. It then reports a result from the last
  10 minutes, or "deferred while a backup or restore runs" as a warning. A
  restore clears the cached result. When another request is running the
  check at that moment, it says "database check deferred; showing again
  shortly" instead.
- Filtering overview (Test Engineer, P-2): a destination deleted while the
  overview was read made it answer 404. The destination is now left out, as
  in the destinations list, and this is logged.

### Migration note: generic webhook custom transport

Ruben's decisions of 3 December 2026. Generic webhook settings `method`,
`headers`, `body_template`, `timeout_seconds` and `sign_hmac` are honoured
again (they were stored but not applied since 17 September 2026). Details are
in docs/platform-outputs.md.

- **What changes.** A new destination, or one its owner explicitly
  activates, is delivered with its method, headers (settings, then credential headers), rendered
  template (at most 64 KiB) and timeout. With `sign_hmac`, it also carries an
  `X-Nowlert-Signature: sha256=<hex>` HMAC-SHA256 over the exact body, keyed
  with the credential's `hmac_secret` (16 to 4096 bytes). `Content-Type`,
  `X-Nowlert-*` and hop-by-hop headers cannot be set. Credentials such as
  `Authorization` go only in the encrypted credential.
- **What does not change.** Existing destinations that carry these settings
  are not switched over. They are **pending review** and are delivered
  exactly as before, as a plain `POST`, with one exception (below). The API reports the state
  (`webhook_transport`, and `webhook_transport_state` on an administrator's
  metadata-only entry for another account's private destination, without the
  URL). The WebUI shows it too:
  - a **Review needed** or **Custom transport** badge on the owner's card;
  - **Review needed** on an administrator's metadata-only card;
  - a **Custom transport** section in the owner's editor: its **Turn on these
    settings when saving** checkbox turns all pending values on, and a
    rename alone does not;
  - the signing-key hint and the Discord warning, with a way to remove unused
    values;
  - in Preview, Discord URLs show the native Discord message.

  Imports start pending review,
  and exports never mark a destination as active.
- **How to activate.** The owner reviews the settings and saves them with
  `PATCH /api/v2/destinations/{id}`, naming a transport key or sending
  `"custom_transport": true` in `settings`. A rename, an enable toggle or a
  save of other settings does not activate it.
- **Changes by anyone else.** If anyone other than the owner changes an
  active destination's credential or its custom values, it goes back to
  pending review. Such a change replaces the credential whole, so the
  owner's signing key and credential headers never follow a URL someone else
  chose. In this release only the owner can change a destination, so this
  rule is a safeguard.
- **Redirects.** A custom transport follows a redirect only within the same
  origin, keeping its method, body and signature. A redirect to another
  origin is refused (`redirect_refused`).
- **Fail closed, and the one case that stops on upgrade.** `sign_hmac`
  without an `hmac_secret` is never sent unsigned (Ruben, item 221):
  - turning the custom transport on that way is refused with a 400;
  - a destination that has `sign_hmac: true` and no signing key sends
    nothing and reports `hmac_secret_missing` ("Signing is on, but the
    webhook credential has no signing key; nothing was sent. Add a signing
    key or switch signing off, then save.") in Delivery history, Send test,
    Preview and the API's destination warnings;
  - **on upgrade this includes pending rows.** Older releases sent them as
    an unsigned plain `POST`; they now stop. Development had none.
  - **To fix:** as the owner, either add a signing key with
    `PATCH /api/v2/destinations/{id}` and
    `{"secret": {"hmac_secret": "<16 to 4096 bytes>"}, "settings": {"custom_transport": true}}`,
    or turn signing off with `{"settings": {"sign_hmac": false}}`, then save.
    Either save is the owner's review, so the other custom settings take
    effect too.
- **Discord.** A Discord webhook URL stays native Discord delivery. Custom
  transport settings for it are refused with a 400. Existing rows that carry
  them keep working and do not use them; the API reports a `discord_url`
  warning.
- **Whole numbers.** Integer destination settings (a webhook's
  `timeout_seconds`, an email `port`) refuse fractions such as `7.5` with a
  400 instead of storing `7`. Digit strings such as `"7"` stay accepted.
- **Destination permissions.** `/api/v2/users/{id}/destination-permissions`
  still stores grants and answers 200. Each permission now carries
  `"grants_apply": false`, because only the owner edits a destination in
  this release.
- **Hidden URL.** The webhook URL, signing key and credential headers are
  never shown again, in the API, Preview, the administrator's metadata-only
  entry or exports. This is a security feature and needs no action.
- **Editing the URL.** A webhook `secret` is handled by its shape:
  - a plain string, or an object with only `url`, is a URL-only edit and now
    keeps the credential's `hmac_secret` and headers;
  - an object without `url` updates only the keys it names, and `null`
    removes a key;
  - an object with `url` and other keys is a whole credential and replaces
    the stored one exactly as before.

### Security

- Outbound delivery redirects (Code Reviewer, HIGH): Discord, Teams, Slack
  and Generic webhook deliveries, the Discord image uploads and the older
  YAML-configured Discord and Teams outputs no longer let the HTTP client
  follow redirects. A redirect is followed only when its target passes the
  same check as the destination URL (credential-free https, a public address
  unless an administrator approved private-network delivery, Slack's own
  hosts for Slack), for at most three hops; credential headers are not sent
  to another origin. Anything else fails without retry as `redirect_refused`,
  shown in Send test and Delivery history. Without an HTTP proxy, Nowlert
  connects only to an address it has checked (the host is resolved once at
  connect time and every answer checked; TLS still verifies the host name),
  so a DNS answer that changes between the check and the connection fails as
  `address_refused` before any TCP connect, the same for open and closed
  ports (a failed lookup is reported as such and never retried unpinned); a redirect on the older YAML
  outputs never reuses the unchecked first connection. Through a proxy from
  the environment (`HTTPS_PROXY`/`HTTP_PROXY`), which stays supported, that
  connection goes to the proxy, so only the URL and redirect checks apply
  (logged once; see docs/deployment.md). The destination is still resolved
  with the container's DNS for the address check, so a proxy-only network
  without DNS for external names fails the check, as before. IPv4 addresses
  embedded in NAT64
  addresses (`64:ff9b::/96`) are judged as IPv4, so a private one is refused
  unless private-network delivery is approved. Nowlert Mobile keeps refusing
  every redirect.
- Private-network destinations (round-11 PR-I, PR #706 review F3): before
  this release the destination update path let an owner who is not an
  administrator turn on `allow_private_network`. Database migration 19
  (schema 19) turns it off on every destination whose owner is not an
  administrator; an administrator re-approves the destinations that need
  private-network delivery with `PUT /api/v2/destinations/{id}/private-network`
  (round-11 PR-K; API only for now). Administrators' own destinations are
  unchanged.
- Data Tools export (round-11 finding F4): webhook header values and
  `body_template` are no longer exported, every destination's settings pass
  through the credential redactor, and the redacted paths are listed in
  `settings_redacted`. Import accepts the redacted export, lists those
  settings for re-entry and imports the destination disabled.
- Data Tools export (round-11 PR-E, L3): a webhook `headers` value that is not
  an object is dropped, and the credential sanitizer also hides
  `user:password@` in URLs and `Basic` credentials.

### Added

- Destinations: an administrator approves or withdraws another account's
  private-network target from its card: **Approve private network** where the
  destination list marks a private target that is not approved, **Withdraw
  private network** where it is approved (`private_network_target`,
  `allow_private_network`; no button for a public target).
  The confirmation names the destination and its owner; the action uses
  `PUT /api/v2/destinations/{id}/private-network`, so the Audit log records
  `destination.approve_private_network` or `withdraw_private_network`. The
  delivery target is read first and never shown; then the list is read again,
  and the approval is sent only if that target is still judged private and
  not approved (otherwise a message says the target or the approval changed).
  Other users get no action; an owner sees **Private network approved**.
- Health checks (round-11 finding F3): each check has `detail_parts`, a list
  of `{"message": "<English template>", "values": [...]}`, so a name that
  contains "; " stays whole. `detail` is unchanged for compatibility.

### Documentation

- Screenshot privacy inventory: the five vendor captures that keep a mouse
  pointer are "kept, accepted by Ruben 3 Dec 2026"; the three kept masks over
  vendor text (L-46a/c/d) are "documented limit, within Ruben's 3 Dec
  screenshot decision". `docs/webui.md` says plainly that there is no Routes
  page by design and that routes are managed in Destinations > Manage routes.
- Screenshots retaken on 28 November 2026 (pull requests 674, 677 and 685;
  pull request 678 updated the capture index and the privacy guide text, no
  capture) from Development as the neutral test administrator `nowlert-admin`:
  the Settings and Audit log captures, then nine more after the round-3
  readiness fixes (the 1440, 768 and 390 px Routing Flow captures, the 1440
  and 768 px Email Alerts rules captures, both Security captures and the
  Synology- and Zabbix-filtered Delivery history captures). The capture index
  and the screenshot privacy review record each file; only record identifiers,
  and on the unembedded Zabbix capture the fixture host labels, are masked
  with solid black rectangles. The Settings and Audit log captures came from
  Development `ea51fc67`, after the update card and the audit trend colours
  changed; the nine others from `fd6bd11f`. The Users capture was retaken the
  same evening from `1dd32db2`, after its Role column and Recent activity
  labels changed (pull request 685).
- Screenshot privacy review of 18 November 2026 (commit a381467, pull request
  667): new 1440 px Dashboard and Routing Flow captures of Development, Live
  with the month's data; solid black boxes replace the blur in four Zabbix and
  Settings captures and cover the host-name fragment and blurred names in the
  historical v3.1.0 Routing Flow and the end of the repository label in the
  v3.1.0 Xen Orchestra card; the three token captures, opened and free of
  token values, are linked again; the WebUI guide's pager wording, change list
  and Backups note and the Docker Hub capture note are corrected; the open
  privacy points are recorded as decided.

### Fixed

- Chinese edition name (Ruben's decision, 3 Dec 2026, item 216): the sidebar
  "COMMUNITY EDITION" and the first-run setup brand "Community Edition" stay in
  English, as in the other 18 languages; a catalogue test keeps both so.
- Numbers in the installation language (#726 live finding L-1): counts,
  sizes, durations and percentages use the WebUI language, like dates and
  times. German Delivery history showed "3,402 Einträge" and now shows
  "3.402".
- Filtering editor (#726 live finding L-2): the partial-choice hint
  ("Warning: Matches warn only") is a line under the choices, so the chip
  grid keeps its spacing; it describes the checkbox for screen readers.
- Destinations (#726 live finding L-3): a card with two actions (an
  administrator's private view-only card, a read-only shared card) uses the
  whole row for Send test and Preview.
- Destinations, administrator view (Gate 2, #725 screenshots): an
  administrator without destinations of their own no longer sees "No
  destinations" above other users' private view-only cards, and those cards
  sit in the same card grid as owner cards instead of spanning the whole row.
- Delivery history selects (#724 live findings S-1, S-2): no filter, sort or
  Entries select cuts its text any more ("Alle Schweregrade", "Newest first",
  "100"). The filter bar uses four columns from 1440 px, three from 1181 px,
  two from 521 px and one below, without gaps. The sort select fits its
  longest option, and the Entries select has room for three digits.
- Filtering vocabulary (#724 live finding V-1): values with the same label
  ("warn" and "warning" from Prometheus, Proxmox, Synology and Home Assistant)
  are one "Warning" choice. A saved rule with both values loads checked; a
  rule with only one loads as a partial (indeterminate) choice with the hint
  "Matches warn only" and saves that value unchanged until it is clicked,
  which checks it for both. The Filtering overview chip and the Routing Flow
  card and summary name such a partial value too ("Warning (warn)"). Translations that gave two values of one
  integration the same label (for example German "Fehler" for both error and
  failure) are now distinct, and `tests/test_vocabulary_labels.py` checks this
  for every language.
- Severity and status labels (Gate 2 P1): the 32 severity and status values
  of the integration catalogue that had no label ("informational", "timed_out",
  "downtimestart", "waiting_confirmation" and others) are translated in all 19
  languages, in the Delivery history pills and inspector, the Filtering editor
  and the Routing Flow filter cards. A new value without a label fails
  `tests/test_vocabulary_labels.py`.
- Delivery history (Gate 2 G-2; #724 reviews F1 and R1): the list no longer
  scrolls sideways in any language, and no severity, outcome or source word
  breaks inside a word ("ACKNOWLEDGEMENT", "НЕ КЛАССИФИЦИРОВАНО"). From
  1400 px the inspector stays beside the list. When the list is too narrow
  for one line per event, each row takes two lines, with severity, outcome
  and time under the title. Where the inspector is under the list, selecting
  an event scrolls to its details and moves focus to them.
- Preview dialog (pull request 619): the assigned routes drawer shows its Done
  button with the editor's accent colours, and route rows with an
  Active/Disabled badge keep the badge in a third column instead of wrapping
  under the checkbox.
- Discord card header (pull request 619): when an event carries no explicit
  state, the catch-all Information bucket shows the real severity label (Debug,
  Notice, Not Classified); Information synonyms and the Resolved, Critical and
  Warning buckets are unchanged.
- Users (pull request 619): the list and the account counts update immediately
  after create, enable/disable and delete instead of waiting for the workspace
  reload.
- Email Alerts (pull request 619): the rules table becomes stacked rule cards
  at 900 px and narrower instead of a sideways-scrolling table.
- Email Alerts (pull request 620): editing an IMAP mailbox saves name and
  visibility changes without a folder scan, a blank username keeps the stored
  one, and only a changed host, port, security, username, password or folder is
  verified against the server.
- Destinations (pull request 641): a "No destinations" placeholder painted
  before the workspace had loaded (direct load of the page, or a failed first
  request) stayed in the list once the cards arrived, and the stylesheet then
  stacked every card full width in one column for administrators. The
  placeholder is now removed when cards render, and the block layout applies
  only to a list without destination cards.
- Destinations (pull request 646): the assigned-integration icon row of a card
  is repainted when the routes change. A card painted before the routes request
  had answered (or after it failed) kept an empty icon row until the next full
  page reload.
- Readiness fixes for v27.0.0 (pull request 670): the application reports
  version 27.0.0 and never offers the running release as an update; health
  checks warn on repeated mailbox synchronization failures and report the
  selected backup target and schedule; a Generic webhook URL must be a
  complete `https://` address; a new or renamed route may not reuse another
  route's name; only a destination's owner or an administrator can send a
  test; a wrong current password names the current-password field; regular
  users see Regional settings and Integration behavior read-only; the
  Preview dialog explains a destination without routes; editing a backup
  destination clears its old Last test time.
- Readiness fixes, round 2 (pull request 672): Discord, Microsoft Teams and
  Slack destination URLs are validated like the Generic webhook URL (complete,
  credential-free `https://`), on create, update and YAML-managed writes. Route
  names are unique across all accounts for every writer (API, storage, seeded
  built-in routes, configuration and portability import); built-in routes
  seeded for a later account get numbered names such as "Checkmk HTTP (2)", and
  start-up renames older duplicates the same way, keeping the oldest name.
  Opening `/#routing-flow` (or another later-installed page) in a full page
  load opens that page instead of the previous one. The Preview message points
  to Manage routes; only administrators' browsers check GitHub for updates and
  a failed check waits for the next 6-hour check; English and Português are
  listed once; the Updates card shows the green tick only after a successful
  check; Audit log trends are coloured by good or bad news; Scheduled backups
  show Day of week only for weekly and Day of month only for monthly schedules.
- Delivery history (pull request 673): the Source column keeps a 156px minimum
  and breaks a source name only between words, so "Checkmk", "Prometheus" and
  "Supermicro" no longer break mid-word at 1440 px; two-word names such as
  "Home Assistant" still wrap between the words.
- Readiness fixes, round 3 (pull requests 675 and 676): sign-in and account
  errors read as sentences that say what to do; the Delivery history severity
  filter groups equivalent words (Information also finds Informational and
  Info, and so on) while each row keeps its own word; the Email Alerts cards
  count the enabled rules of each classification, and enabling or disabling a
  rule, group or mailbox confirms it; the token dialog title no longer repeats
  "token" and Remove appears only with a profile picture; the Dell iDRAC logo
  is visible in Routing Flow; a sidebar label that does not fit wraps instead
  of being cut off; Backup destinations become cards at 900 px and narrower;
  leaving Email Alerts drops `?emailTab=`; the destination URL error no longer
  ends in four dots; the route picker names the owner of each route; creating a
  user shows a confirmation; `PUT /api/v2/integration-settings/{xo,zabbix}`
  refuses `show_ids: true`.
- Readiness fixes, round 5 (pull requests 679 to 684): the interface is
  translated into all twenty languages of the language list (page titles,
  Dashboard cards, Routing Flow, Filtering, Email Alerts, Delivery history
  filters, Audit log, Backups, Settings, dialogs, notifications and errors,
  health check names and details, and the column labels of narrow layouts);
  counts use whole singular and plural sentences, and a test fails when a
  catalogue misses a string or a script or the page adds English text that is
  not in the catalogues. Changing the language no longer changes the timezone.
  The delivery health check names the destinations whose deliveries failed in
  the last hour, and tells an administrator separately about failures on other
  accounts' private destinations, which the administrator's Delivery history
  does not show. Messages that used to insert an English word into a sentence
  (a backup schedule, "enabled"/"disabled", "this rule", the chart's time unit)
  are whole sentences in every language; Audit log action labels are
  translated, with the action code kept under each label; the Users table shows
  the role as Administrator or User.
- Backup health check: with a backup target selected and the schedule off, the
  detail reads "scheduled backups to NAME are disabled" instead of "scheduled
  backups are disabled to NAME" (pull request 686).
- Readiness fixes, round 6 (pull request 687): the values the server sends are
  translated too: status and outcome labels (Denied, Retry scheduled), Audit
  log resource names and every action label, Filtering field labels and the
  server's validation and error messages; a message with no translation shows
  the caller's translated general message. Routing Flow counters, relative
  ages, weekday names, backup snapshot details and the browser's own validation
  messages are translated; a health check detail shows one part per line. Names
  and other data of the user (a destination called "Backups", an event titled
  "Dashboard") are never translated. A WebUI test opens every main page in
  Portuguese against stub data and fails on English interface text or on
  translated user data.
- Modern Card image errors: a destination test that fails because the Slack or
  Microsoft Teams Modern Card image cannot be published shows a readable,
  translated message instead of the error code (pull request 688).
- Readiness fixes, round 7 (pull request 689): names, titles and similar
  values the API returned carried an invisible mark so that a page translating
  in place would not translate them (replaced by opt-in translation in round
  8); the WebUI test rendered every page with user data named like interface
  words ("User", "Backups", "Delete", "Dashboard") and compared with neutral
  names. Delivery error messages and codes, the Audit log labels with
  underscores, the health check's "more destinations" and deleted-destination
  lines, and backup kinds are translated; long translated badges wrap inside
  their cell; an untranslated server message is replaced by the translated
  general message, and the original goes to the browser console.
- Readiness fixes after a live check of Development in German, Greek,
  Russian, Portuguese and Japanese (pull request 690): Email Alerts conditions
  read as whole translated sentences ("Betreff enthält „…“") with the user's
  value kept as typed; the JSON file pickers show their own button and "No
  file chosen" text, in the interface language, instead of the browser's; in
  other languages than English the destination card buttons, Email Alerts
  group buttons, Audit log detail tabs, Routing Flow filter figures and
  mailbox badges take the width their words need, the Audit log seven-day
  comparison sits under its figure and the latest health run shows two
  figures per row, and the Delivery history severity and Audit log result
  columns fit "Предупреждение"; the WebUI page test also names Email Alerts
  condition values like interface words. Two parts of this fix were replaced
  in round 8: an interface word inserted into a sentence before the language
  had loaded is no longer an issue, because the catalogue now arrives with
  the page, and a destination's channel name is no longer marked, because
  nothing but interface text is translated.
- Backups (pull request 691): the translated file picker fits the
  fixed-height import box instead of pushing its button and file name out of
  view.
- Audit log (pull request 692): a platform settings change names its
  resource in the interface language (Regional settings, Scheduled backups,
  Housekeeping), with the raw ID such as `platform:regional` in small type
  under it, as the action code is shown; since round 8 the ID is shown whole
  and the event details name the resource the same way.
- Readiness fixes, round 8 (pull request 693): translation is opt-in. The
  server sends the catalogue of the installation's language with the page,
  and only interface text is translated: the static page text marked
  `data-i18n` (and the attributes listed in `data-i18n-attrs`), the strings
  the scripts pass to `t()`, the interface markup they pass to `tHtml()`
  and the CSS content labels of narrow tables. Nothing on the page is
  translated by matching its text any more, so the user's own data (names,
  channels, event titles and descriptions, condition values) is shown exactly
  as typed, and the invisible mark of round 7 is gone from the page, from
  copied text and from edit fields. Saving another language reloads the page
  in it. Server messages (health check details, configuration validation
  errors, mailbox and backup destination errors, delivery errors, also in the
  Dashboard and Routing Flow tooltip) are shown translated or replaced by a
  translated general message, and the configuration validation errors are in
  the catalogues. Delivery history labels carry each language's own colon
  ("Route :", "路由："); Event API token actions say "Event API token"; a
  Slack error token is recognised again. The WebUI page test names the
  user's data like catalogue keys and fails on any invisible marker in the
  page, its attributes or its fields.
- Destination cards in other languages than English (pull request 694):
  since round 8 the status and sharing chips read the state from their own
  translated words, so in German every destination showed "Deaktiviert ·
  Privat" and the toggle of an enabled destination disabled it. The chips now
  follow the destination record, and no WebUI logic reads state from shown
  text any more: it uses the API data, `data-*` attributes, ids and classes
  (also for the Dashboard "Data updated" status, the Audit log detail tabs,
  test result badges and the destination editor sections). A static test
  fails on any comparison against shown text, and a browser test toggles a
  destination's status and sharing in German and Greek and checks the API
  state and the chip after each click.
- Readiness fixes, round 9 (pull request 695): filter values such as hosts and
  events and custom source IDs are shown exactly as typed, never title-cased or
  translated; severity, status and outcome values read as Nowlert's translated
  labels, also in the Delivery history filters ("Retry scheduled",
  "Unspecified" were English); integration names, Filtering field labels and
  operators, Routing Flow filter groups and rules, route-editor sources (the
  route editor was removed later, in round 11) and Settings integration names
  are translated; import preview errors and warnings and Audit log failure
  messages are shown translated or replaced by a translated general message;
  labels followed by a value use each language's own colon; long single words
  such as the Greek "Retry scheduled" badge stay inside their column and pill;
  the duplicate destination name check before saving follows the server's rule
  (Unicode normalisation, spaces collapsed, case folded, only among the same
  owner's destinations) and shows the typed name as it is.
- Backups (pull request 696): "Download safe JSON" saved no file and showed
  "The action failed." since round 8, because the export still called a
  helper that round 8 removed. The export works again; a test now fails on
  any call to, or use of, a function no WebUI script defines, and a browser
  test clicks the button in English and German and checks the saved file.
- Readiness fixes, round 10 (pull request 697): Routing Flow filter rules
  are written from the structured rules, so "Allow"/"Block", field names
  (also "Group key" and other multi-word names, no longer title-cased before
  translation), "Filter details private" and "Managed by administrator" are
  translated, and a typed value holding ": " stays a value; an import preview
  message about one item keeps the item it names ("Destination 2: …") with
  the item's message translated or a general message for that item; the
  Audit log details translate the delivery error and show every other value
  as recorded; Delivery history badges are de-duplicated by the value they
  show and the Dashboard summary reads its counts as data, not as shown
  text; a missing delivery source reads as "Unknown"; Audit log outcome
  filters use the translated labels; a custom source ID in a destination
  test event stays as written.
- Routing Flow and health details, round 11 (pull request 699): a filter
  saved before per-rule policies no longer stops the Routing Flow cards and
  filter dialog drawing; a custom source ID ("warning") is shown as typed on
  the route card and in its dialog; filter card field names use the
  integration's field labels, translated; health details are drawn from
  `detail_parts`, so a name holding "; " stays whole and untranslated.
- WebUI fixes, round 11: the route editor's source list (the editor was
  removed later in round 11; see Routes below) is built from the translated
  integration and input names, without a console warning per option; the
  destination name check before saving is always the one that follows the
  server's rule, so an administrator may reuse another owner's name; the
  text-logic test reads whole statements and variables, and the Dashboard
  percentages drop ".0" when formatted instead of rewriting the shown text; the
  Backups overview cache is not restored in another language; an unnamed
  destination's dialog title reads "Edit destination"; a "Download safe JSON"
  answer without a document saves no file and reports no success, and the
  download link is released after the download starts; values already
  translated are not translated twice. Filtering: the message after saving a
  filter and after switching destination filtering on says whether the
  integration filters take effect, as the list shows; a named filter whose last
  integration filter is removed stays listed (the overview API lists it for its
  owner with no integrations). **Send test** shows **Sending…** and is disabled
  while it waits. The Audit log health cards load the current checks every time
  the page opens; the run saved in the browser is only shown, with its time,
  until they arrive, and **Run checks** is also next to the cards. The German
  and Greek Dashboard summary title and health details wrap instead of running
  into the next tile or being cut off.
- Import preview warnings (round-11 PR-E, M-2/L1): the destination warnings
  and the v1 migration warnings are catalogued templates, translated in all 19
  languages, with names and setting paths kept as values; the catalogue
  extractor now collects `warnings.append(...)` texts.
- Redacted webhook settings (round-11 PR-E, TE-R1): the import warning names
  the real recovery path. Custom webhook headers and body templates are
  API-only settings, restored with `PATCH /api/v2/destinations/<id>`
  (docs/data-portability.md, docs/webui.md).
- Health checks (round-11 PR-E, L2/L5): a failed SQLite integrity result is a
  value of `integrity check: {0}`, and `detail_parts` is capped like
  `detail`.
- Slack destinations (round-11 PR-E): a Webhook URL outside
  `hooks.slack.com` / `hooks.slack-gov.com` is refused when the destination is
  saved, with a translated message, instead of failing every delivery.
- Routing Flow API (round-11 PR-E, gap 63): the server no longer builds
  English rule text; current rules are sent only as `policy_rules`.
- Filtering overview (round-11 PR-E, PR #700 review): each destination's
  filter name is read once, and an administrator does not see another
  account's private named filter.
- Webhook settings on editor saves (round-11 PR-H, PR #702 review): a
  destination update that leaves out a generic webhook's API-only settings
  (`method`, `headers`, `body_template`, `timeout_seconds`, `sign_hmac`)
  keeps the stored values, so a WebUI editor save no longer deletes headers
  or a body template restored through the API; `null` or `{}` (headers) and
  `null` or `""` (body template) clear them.
- Private-network webhooks on editor saves (round-11 PR-I, PR #703 review):
  `allow_private_network` is kept like the other API-only webhook settings,
  so an administrator renaming a private-network webhook no longer breaks its
  delivery; `false` turns it off. Turning it on stays administrator-only, and
  that rule now also holds on the destination update path, which wrote the
  setting without checking it; an owner who is not an administrator can save
  a destination where an administrator turned it on. The approval covers one
  target: when such an owner changes the webhook URL, or the SMTP server,
  port or security of an email destination, `allow_private_network` is turned
  off until an administrator approves again (PR #706 review F1). A refused
  update no longer rotates the secret first (F2).
- Dashboard and Audit health (round-11 PR-G): the Dashboard Storage line
  shows the run saved in the browser only as a placeholder, marked with its
  time and without a status, until the current checks replace it; the
  workspace summary pills wrap inside their tile, so the Greek "No tokens"
  pill no longer crosses into the next tile at 1440 px.
- Private-network approval (round-11 PR-K): an administrator can approve or
  withdraw private-network delivery on any generic webhook or email
  destination, also another account's private one, with
  `PUT /api/v2/destinations/{id}/private-network`; it changes only that
  setting and is audited (`destination.approve_private_network`,
  `destination.withdraw_private_network`). When an owner's change withdraws
  the approval, the update response says so
  (`private_network_approval_withdrawn`, a catalogued `notice`) and the
  withdrawal is audited.
- Private-network approval target (round-11 PR-L, PR #708 review): `GET
  /api/v2/destinations/{id}/private-network` shows the delivery target as
  `host:port` only, the approval audit records it, and a `PUT` with
  `expected_target` answers 409 when the owner changed the target in between
  (L1). An owner's update that withdraws the approval writes the record, with
  the approval off, in one transaction before the new credential, so a failed
  update no longer leaves the approval turned off (L2).
- Private-network approval hardening (round-11 PR-M, PR #709 review):
  approving now requires `expected_target`, and a destination whose target
  cannot be read cannot be approved (L1); the target is checked again inside
  the write transaction against the stored credential and settings, so a
  change between the check and the write answers 409 (L2); odd legacy URLs
  (user information, IPv6, invalid port) are covered by tests (L3).
- Email destinations keep private-network approval (round-11 PR-N, final
  sweep F-1): an owner's WebUI editor save of an email destination keeps an
  administrator's `allow_private_network` approval, as a generic webhook's
  does; changing the SMTP server, port or security withdraws it with
  `private_network_approval_withdrawn: true` and the notice.
- Destination saves (round-11 PR-O, F-2): when a save turns off an
  administrator's private-network approval because the delivery target
  changed, the WebUI shows the server's notice, translated, after the save
  confirmation (destination editor, enable and sharing toggles, Filtering
  sharing toggle).
- Routes (round-11 PR-O, F-3): the hidden legacy Routes view, its route
  form and their handlers are removed; routes are assigned in Destinations >
  Manage routes, which is unchanged.
- Fresh installation (Gate 2 H-1): a quick start with an empty `secrets/`
  folder no longer stops at startup with "… secret file does not exist". The
  supplied Compose files and `.env.example` leave
  `NOWLERT_EMAIL_GMAIL_CLIENT_SECRET_FILE` and
  `NOWLERT_EMAIL_MICROSOFT_CLIENT_SECRET_FILE` empty; Nowlert still reads
  `/run/secrets/nowlert_email_gmail_client_secret` and
  `/run/secrets/nowlert_email_microsoft_client_secret` when they exist. A
  mailbox client secret file that cannot be read now leaves that mailbox
  login off with a warning instead of stopping the service.
- Email Alerts provider status (Gate 2 follow-up, PR #714 review L1): a
  Gmail or Microsoft 365 client secret, certificate or private key file that
  is configured but cannot be read is reported as
  `issue: credential_file_unreadable` in `GET /api/v2/email-mailbox-providers`
  and explained on the Email Alerts page, not only in the startup log; no
  path or file contents are shown. An unreadable Microsoft certificate file no
  longer stops the service either.
- CI fresh-install check (PR #714 review L2): the throwaway run uses its own
  container name, so it cannot clash with a Nowlert container on the host.
- Routes API (Gate 2 retest NEW-1): `POST` and `PATCH /api/v2/routes` refuse
  a non-empty `filters` object with 400 and a translated message instead of
  answering 200 and dropping the criteria (and echoing them back); an empty
  object is still accepted. Filtering is set per destination in Filtering;
  docs/platform-routing.md, docs/integrations-and-inputs.md and
  docs/platform-api.md now say so.
- Fallback routes (Gate 2 retest NEW-2): README.md and the Xen Orchestra
  guide no longer promise that a fallback route catches a catalogued
  integration's events; built-in route names in
  docs/integrations-and-inputs.md match the real names.
- Docs (Gate 2 knowledge-pack review G-75, G-76): docs/README.md states the
  capture index's counts and accounts (17 of 26 replaced, the 3 December
  Audit log capture a crew administrator's with names masked); the
  deployment guide and the Gmail and Microsoft 365 guides say mailbox
  credential files are read only at start, so a fixed or rotated file needs
  a restart, and provider status shows `credential_file_unreadable` until
  then.
- Send test results (Test Engineer L-1 after PR #722): an administrator's
  Send test on another account's destination is now stored, so the card
  shows the last real outcome after a reload; storing it changes only the
  last-test fields and grants no edit rights. A result that cannot be stored
  is logged and recorded as `result_recorded: false` in the audit event
  instead of being dropped silently. Other users still cannot test someone
  else's destination. The administrator's view of another account's private
  destination now carries the last test's outcome, time, HTTP status, error
  code and safe message (never its address, settings or credentials).

### Changed

- Run SMTP notification routing off the aiosmtpd event loop while still waiting
  for each message's routing result before returning SMTP 250, allowing
  multiple SMTP transactions to progress concurrently without weakening
  acceptance durability semantics.
- Resolve delivery routes and their assigned destination metadata in one joined
  SQLite read, preserving Route.destination_ids, route filters, wildcard
  fallback, destination de-duplication, and event-local delivery snapshots
  while removing the separate matching and expansion reads from the hot path.
- Resolve enabled destination metadata during route expansion and carry the
  event-local snapshot into delivery workers, avoiding a redundant SQLite
  destination lookup on the scheduler hot path while keeping secret values
  resolved only at delivery time.
- Batch concurrent delivery-history inserts into durable SQLite transactions
  and return committed attempt metadata without a redundant post-insert read,
  reducing hot-path contention while preserving synchronous history durability.
- Dispatch destination deliveries concurrently with bounded fair scheduling
  (50 active globally, 10 per destination by default), allow independent
  SQLite connections to overlap outside maintenance windows, and add a
  repeatable delivery/Teams-render benchmark harness.
- Complete Microsoft Teams Classic Card coverage for Xen Orchestra, Zabbix,
  Grafana, Portainer, Proxmox, QNAP, Synology, TrueNAS, UniFi
  Network/Protect/Drive, Home Assistant, Redfish, Supermicro, HPE iLO,
  Dell iDRAC, and generic/Nowlert fallback while keeping Modern unchanged.
- Make destination-card Send test a Nowlert-owned notification with the
  Nowlert icon across Discord, Teams, Slack, and Generic Webhook, rendered in
  each destination's selected presentation instead of inheriting route-source
  branding.
- Generic Webhook Classic now reuses the approved source-specific Discord
  Classic presentation and exposes it as destination-neutral
  `classic_card_v1` metadata inside the existing `nowlert.event.v1`
  envelope, without changing Generic Webhook Modern or transport behavior.

## 3.1.2 - 2026-08-20

### Changed

- Improve the README first-screen Community Edition positioning and Quick Start
  path while preserving the existing operator/deployment depth.
- Refresh production dependencies included in the v3.1.2 candidate, including
  `charset-normalizer` 3.5.1.
- Synchronize the runtime version, production image defaults, README, Docker Hub
  text, deployment examples, current operator guides, release notes, QA
  checklist, and release tests on v3.1.2.
- Keep the approved v3.1.0 screenshot set as the current visual baseline because
  v3.1.2 does not introduce a visual redesign.

### Fixed

- Replace broken Docker Hub references to nonexistent v3.1.1 screenshots with
  the packaged approved v3.1.0 visual baseline.
- Remove stale v3.1.1 current-release identity from operator documentation while
  preserving historical v3.1.1 release records and upgrade/rollback context.

### Release engineering

- Make Stage source advancement fast-forward-only instead of force-updating the
  `stage` branch.
- Poll the Stage ref after update so GitHub ref propagation cannot produce a
  false-negative promotion failure.
- Require release finalization to prove the requested `vMAJOR.MINOR.PATCH` tag
  equals `v` plus the version embedded in the exact source commit.
- Require the matching release notes and QA checklist to exist on the release
  source before publication.
- Extend release/documentation validation so stale current-guide version
  identity and a missing v3.1.2 changelog entry fail automated validation.

### Compatibility

- Database schema remains 9 and the configuration model remains
  `platform_database_v1`.
- No database migration is required from v3.1.1.
- The immutable release invariant remains build once in Development, then
  promote the exact digest through Stage and Production Reference without
  rebuilding.

## 3.1.1 - 2026-08-14

### Added

- Add administrator-only permanent user deletion with server-side safety checks,
  explicit WebUI confirmation, and audit coverage.
- Add administrator deletion of individual private state backups without
  affecting unrelated snapshots.
- Add current v3.1.1 release notes, QA checklist, documentation index, and a
  documentation validator that binds public docs/screenshots to the release.

### Changed

- Simplify route editing to Included Severities and Included Statuses; values not
  selected in those controls are implicitly excluded.
- Keep native selected-option styling while supporting normal single-click
  additive/subtractive severity and status selection and preserving range/drag
  behavior.
- Scope route criteria to the selected integration/input contract and preserve
  full-list selections in the Routes summary.
- Unify Delivery History and Audit Log pagination around an editable
  `Page [n] of N - X items` control, left-aligned Top navigation, and a
  right-aligned Entries selector.
- Refresh README, Docker Hub text, WebUI, API, state, routing, output,
  deployment, portability, roadmap, contribution, and configuration guidance
  around the current database-authoritative v3.1.1 model.

### Fixed

- Display the authoritative Admin/User role in the signed-in profile chip.
- Remove duplicate/redundant Delivery History status decoration.
- Keep saved full-list route criteria visible when the other criterion uses a
  partial selection.

### Release engineering

- Align cumulative work with `development`, Stage-approved source with `stage`,
  and Production Reference/release source with `main`.
- Build the CE image once in Development, promote the exact immutable digest to
  Stage and Production Reference without rebuilding, and record desired-state
  ledger evidence.
- Require Production Reference source to equal both current `main` and the
  Stage-approved source.
- Create the release tag on the exact current `main` commit and publish stable
  GHCR/Docker Hub version and `latest` aliases by registry copy rather than by
  rebuilding from the release tag.

### Compatibility

- Database schema remains 9 and the configuration model remains
  `platform_database_v1`.
- No database migration is required from v3.1.0.

## 3.1.0 - 2026-08-08

### Added

- Professional Amber Accent Dashboard with Delivery History analytics, Recent
  Activity, Top Sources, Top Destinations, System Health, and Routing Flow.
- Official Nowlert owl branding across WebUI application surfaces and generic
  Discord notifications.
- Browser Back and Forward navigation between internal WebUI sections.
- Contextual descriptions across management pages and branded ranking empty
  states.
- Routes, Delivery History, and Audit Log pagination improvements.
- Route severity/status Select All and Clear controls.
- Expanded regional language and timezone choices.
- Version-aware Dokploy health gating and built-image brand/version validation.

### Fixed

- Destination title/message validation and long-title layout handling.
- Configured webhook presentation during destination editing without exposing
  stored credentials.
- Restart Nowlert reliability and misleading restart-policy dialog text.
- Integration Settings Cancel, Close, and Escape behavior with unsaved-change
  protection.
- Username 64-character enforcement and Save Picture visibility.
- Development bootstrap configuration packaging and deployment cutover race.

### Compatibility

- Database schema remains 9 and the configuration model remains
  `platform_database_v1`.
- No database migration is required from v3.0.0.

## 3.0.0 - 2026-07-29

### Changed

- Finalize the product and visible runtime identity as Nowlert.
- Adopt the intended repository identity `Theriark/nowlert-ce`.
- Adopt `theriark/nowlert-ce` and `ghcr.io/theriark/nowlert-ce` for stable images.
- Adopt Nowlert deployment, WebUI, release, and public documentation identities.
- Preserve original route names when legacy source aliases collapse into the
  wildcard source during configuration migration.

### Runtime identity

- Use the `NOWLERT_*` environment namespace.
- Use `X-Nowlert-Token` for authenticated event ingestion.
- Use `nowlert.*` schemas, cookies, SQLite filenames, backup formats,
  `nowlert-asset://` references, and `/nowlert` container paths.

### Migration

- No database schema change is introduced. Nowlert 3.0.0 continues to use
  schema 9 and `platform_database_v1`.
- Existing v2.5.5 platform state can be mounted directly after creating a
  matched configuration and state backup.

## 2.5.5 - 2026-07-27

### Fixed

- Restore Microsoft Teams source images through configurable public HTTPS URLs
  while retaining packaged multipart image delivery for Discord.
- Pin release-image Teams icon URLs to the immutable tagged commit.
- Reject Microsoft Teams messages larger than 28 KiB before sending and persist
  the safe `teams_payload_too_large` destination-test result.
- Describe HTTP 202 Teams workflow responses as accepted rather than delivered
  and ask operators to confirm that the card appeared in the channel.
- Preserve HPE iLO source branding and keep generic destination-test payloads
  below the Microsoft Teams webhook limit.

### Migration

- No database migration is required. v2.5.5 continues to use schema 9 and the
  `platform_database_v1` configuration model.

## 2.5.4 - 2026-07-27

### Fixed

- Upload packaged Discord card icons through the v2 platform adapter instead of
  sending the internal `nowlert-asset://` reference to Discord.
- Verify that Discord retained the uploaded image and associated it with the
  Components V2 Thumbnail.
- Persist destination test outcome, timestamp, safe error, error code, and HTTP
  status in database schema 9.
- Show failed destination-test details on destination cards and Routing Flow.
- Restore a destination and its route flow to healthy after a successful retest.

### Migration

- Schema 9 adds nullable destination test-health columns. Configuration remains
  `platform_database_v1`.

## 2.5.3 - 2026-07-27

### Fixed

- Expose Synology through SMTP and HTTP while preserving SMTP inference for
  legacy routes that do not store an input type.
- Accept valid UniFi Protect Alarm Manager webhook payloads when the optional
  outer `alarm_id` field is absent.
- Upload Discord thumbnails from the exact packaged root or padded asset
  selected by the formatter.
- Embed Microsoft Teams notification icons from packaged image files and remove
  the GitHub raw-content runtime dependency.
- Remove the obsolete notification-icon build argument while retaining
  build-time validation of every referenced asset.

## 2.5.2 - 2026-07-25

### Fixed

- Render disabled Overview flow signals as a yellow typographic prohibition symbol instead of a red emoji.
- Show the destination name on the primary Routing Flow line and the platform plus channel below it.
- Reduce the visible Discord thumbnail size for Xen Orchestra, Grafana, TrueNAS, Portainer, Home Assistant, Supermicro, and Zabbix without changing Microsoft Teams sizing.
- Add immutable release icon URLs, padded Discord variants, and build-time checks proving WebUI and outbound notification assets are present in the published image.

## 2.5.1 - 2026-07-25

### Changed

- Treat wildcard routes as fallback-only and suppress duplicate deliveries to the
  same destination.
- Standardize every integration input label to SMTP, HTTP, or Redfish.
- Replace passive destination badges with clickable Enabled/Disabled and
  Shared/Private controls.
- Rename Applications to Event API tokens and populate source scopes from the
  built-in integration catalogue.
- Move Xen Orchestra outcome selection into route status filters and add
  include/exclude filters for hosts, events, severities, and statuses.

### Fixed

- Prevent dedicated iDRAC events from also reaching the default destination.
- Remove redundant source-input descriptions and the positive Credentials set
  badge.
- Correct integration-settings card spacing and preserve independent resource
  error boundaries.
- Make production validation use a durable pre-upgrade baseline when available
  and continue current-state validation when it is unavailable.

## 2.5.0 - 2026-07-24

### Changed

- Make SQLite authoritative for destinations, routes, API applications,
  regional preferences, backup scheduling, integration behavior, and aliases.
- Normalize `config.yaml` to process bootstrap, listener, and security settings.
- Add WebUI editors for XO, Zabbix, Dell iDRAC, UniFi Protect, Home Assistant,
  and Redfish behavior.
- Upgrade platform state to schema 8 with isolated settings records.

### Fixed

- Keep valid destinations and routes available when one stored row is invalid.
- Fall back safely when one integration-settings row is damaged.
- Preserve existing application-token values during one-way YAML migration.
- Replace generic event-submission failures with safe reference-coded errors.

## 2.4.0 - 2026-07-24

### Changed

- Replace discovered Sources with an always-available built-in integration catalogue.
- Expand integrations to show their supported SMTP, HTTP, or Redfish inputs.
- Store integration category overrides in SQLite instead of `config.yaml`.
- Replace free-text route sources with integration/input choices such as
  Zabbix (SMTP), Zabbix (HTTP), Generic (HTTP), and Generic (Redfish).
- Allow administrators to change a destination type while preserving route intent.

### Fixed

- Reject duplicate destination display names before writing `config.yaml`.
- Enable the parent output provider when an enabled destination is created or enabled.
- Roll back YAML changes when synchronization fails and preserve file ownership/mode.
- Return actionable API errors with HTTP status, endpoint, error code, and reference ID.
- Retire the test-only Home Lab Generic route during the source-model migration.

## 2.3.7 - 2026-07-24

### Fixed

- Keep every WebUI Overview source card the same size as Home Assistant.
- Keep desktop icon layout boxes at 48 × 48 px and mobile boxes at 44 × 44 px.
- Scale only the visible Nowlert, Dell iDRAC, UniFi Network, UniFi Protect,
  QNAP, and Synology artwork without changing card or icon-box dimensions.
- Leave notification payloads, formatters, destination icons, and delivery
  rendering unchanged.

## 2.3.6 - 2026-07-24

### Fixed

- Restore every non-target Overview source icon to the pre-v2.3.5 size.
- Keep enlargement limited to Nowlert, Dell iDRAC, UniFi Network, UniFi
  Protect, QNAP, and Synology.
- Use the official DMTF Redfish logo for the `redfish` source while retaining the
  neutral REST icon for `restful` and `rest_api` aliases.

## 2.3.5 - 2026-07-23

### Fixed

- Map `xo` to Xen Orchestra and map `redfish`, `restful`, and `rest_api` to a
  packaged neutral REST API icon instead of the generic Nowlert fallback.
- Increase the visual size of Nowlert, Dell iDRAC, UniFi Network, UniFi
  Protect, QNAP, and Synology icons in the Overview routing flow.
- Make inactive-source removal independent of DELETE request bodies by placing
  the source key in the URL path.

## 2.3.4 - 2026-07-23

### Fixed

- Keep the active WebUI page across F5 and browser reloads more reliably by
  reapplying the requested hash-backed view after the authenticated workspace is
  rendered.
- Accept inactive-source removal requests using `source`, `id`, or `name`, so
  the current Sources view no longer returns `request is invalid!`.
- Finalize transparent source icon sizing for Nowlert, Dell iDRAC, UniFi
  Network, UniFi Protect, QNAP, and Synology.
- Retain source-aware destination-card tests, bounded GitHub update checks, and
  selected 12/24-hour backup time entry while publishing the final release as
  `2.3.4`.

### Changed

- Keep platform schema 6 and the v2.3.3 unified configuration/state model
  directly compatible.

## 2.3.3 - 2026-07-23

### Fixed

- Preserve the active WebUI page across F5 and browser reloads, with the URL
  hash authoritative and a session-scoped fallback when it is absent.
- Allow safe removal of an inactive exact source when only a wildcard route is
  enabled, while returning HTTP 409 when an enabled exact route still uses it.
- Send destination-card tests through the formatter associated with the best
  specific route for that destination, including Supermicro, HPE iLO, Dell
  iDRAC, Home Assistant, Grafana, Portainer, Proxmox, UniFi, and Zabbix.
- Render and validate scheduled backup time using the selected 12-hour or
  24-hour preference instead of the browser or operating-system locale.

### Added

- Add a Home Assistant-style three-dot operations menu with Check for updates
  and administrator-only Restart Nowlert actions.
- Check the official GitHub releases API after authenticated startup, every six
  hours, when a stale tab becomes visible, and on demand without sending
  Nowlert credentials.

### Changed

- Present packaged source icons transparently at a larger size without the
  former white background tile.
- Keep platform schema 6 and the v2.3.2 unified configuration/state model
  directly compatible.

## 2.3.2 - 2026-07-23

### Fixed

- Prefer the browser-session cookie matching the configured HTTP/HTTPS mode
  when legacy Secure and current standard cookies coexist.
- Treat enabled wildcard routes as activating every discovered source.
- Send destination-card tests as generic Nowlert events instead of Home
  Assistant events, preserving the selected destination and channel.
- Complete the managed-mount Compose override with `DAC_OVERRIDE`, `FOWNER`,
  and `SYS_ADMIN` so root can read existing configuration, write logs, secure
  platform state, and mount NFS/SMB shares after capabilities are dropped.
- Disable NLM for managed NFS backup mounts so NFSv3 does not require
  `rpc.statd` runtime files on the read-only container filesystem.

### Added

- Serve the packaged official vendor icons in Overview and Sources, with the
  Nowlert icon used for wildcard, custom, and otherwise generic sources.
- Add Virtualization, Monitoring, Storage, Networking, Hardware, Automation,
  Containers, Security, and Generic source categories.
- Add confirmation-protected removal for inactive sources while retaining
  delivery history and rejecting removal through enabled exact or wildcard
  routes.

### Changed

- Move the administrator Restart action from Settings to the top-right WebUI
  header while retaining the mandatory reason and audit trail.
- Preserve legacy source-category values during upgrade by mapping them to the
  new purpose-specific categories.
- Platform schema remains 6 and v2.3.1 configuration/state are directly
  compatible.

## 2.3.1 - 2026-07-23

### Fixed

- Allowed direct HTTP WebUI login on trusted networks by making HTTPS
  redirection explicit and defaulting new installations to non-Secure cookies.
- Replaced the header connection, refresh, and sign-out controls with a profile
  picture dropdown containing Security and Sign out.
- Fixed administrator notice create/update rendering without F5 by retaining
  the form reference across the asynchronous request.
- Corrected Home Assistant API and vendor Redfish input names in Routing Flow,
  Routes, and Sources.
- Automatically enables managed mounting when an NFS or SMB destination is
  saved through the WebUI.
- Made scheduled-backup display follow the selected 12/24-hour preference.
- Added a bitmap/data-URL profile-picture decode fallback before drag/zoom crop.

### Added

- Added Sources and Updates views plus administrator-editable source tags.
- Added category-specific source colours, stopped yellow disabled flows, moving
  red error crosses, and blue information deliveries.

### Changed

- Metric cards now explicitly count Active Sources, Active Destinations, and
  Active Routes.
- Moved Audit Log row selection to the bottom and increased spacing before
  Restart Nowlert.
- Platform schema remains 6 and v2.3.0 configuration/state are directly
  compatible.

## 2.3.0 - 2026-07-23

### Added

- Added named Local, NFS, and SMB backup destinations with masked credentials,
  connectivity and write tests, per-target scheduling, manual execution, and
  an explicitly privileged Compose override for managed remote mounts.
- Added administrator notice editing and resolution, first-login notice
  enrollment, categorized source presentation, animated routing direction,
  a reasoned and audited restart action, and a movable/zoomable avatar crop.
- Added read-only user access to Overview resources and shared Delivery
  History, plus Audit Log page sizes of 25, 50, 100, 150, 250, and 500.
- Added an optional canonical HTTPS URL so requests arriving over HTTP can be
  redirected before login while secure cookies remain enabled.

### Changed

- Simplified and centered the login page, enlarged its brand, moved Sign out to
  the header, separated Inputs from Backups, and placed the history range next
  to the Success and Requests metrics.
- Destination cards now show channel labels and provide immediate test
  delivery; preview tests use the edited payload, output types are immutable,
  and preview generation no longer produces a redundant success notice.
- Removed route-order controls in favor of semantic priority and improved the
  flow view with source categories, real input transports, and reduced-motion
  aware animation.
- Reworked Delivery History titles, spacing, event details, input transport,
  and severity styling so error and failure events remain red even when their
  delivery succeeds.

### Fixed

- Notice publishing, editing, resolving, health checks, Audit Log updates, and
  other affected workspace actions now refresh their component immediately
  without requiring a browser reload.
- New accounts see only the two operational defaults before first login and
  receive subsequent administrator announcements only after joining.

### Security

- Remote-share passwords remain write-only encrypted secrets and are never
  returned by the API. Host-mounted shares remain the recommended production
  model; managed NFS/SMB mounting requires the explicit privileged override.
- Restart is administrator-only, CSRF-protected, requires a recorded reason,
  and produces an audit event before the process receives its termination
  signal.

## 2.2.1 - 2026-07-22

### Fixed

- Fixed the administrator configuration inventory after a route action writes
  a semantic priority such as `normal`, preserving the route's enabled state
  and returning its normalized numeric and named priority.
- Isolated WebUI workspace requests so a failed component no longer prevents
  successful destinations, routes, deliveries, or other sections from
  rendering.
- Preserved an authenticated session when a non-authentication workspace
  request fails and added a visible component-specific failure notice.

## 2.2.0 - 2026-07-22

### Added

- Added administrator announcements and account-specific notice dismissal.
  Configuration, routing, backup, and update notices remain visible until the
  underlying condition is resolved and then clear automatically.
- Added server-side Overview metrics for 10 minutes, 1 hour, 1 day, 1 month,
  and 1 year, including active resources, request volume, and delivery success.
- Added complete routing-flow status, semantic priority names and ordering,
  channel labels, original packaged Discord/MQTT/ntfy icons, and disabled or
  unhealthy route visibility.
- Added application usage counters, enable/disable/delete controls, account
  profile pictures, delivery device/event/input fields, and operational health
  checks alongside the audit log.
- Added daily, weekly, and monthly private-state backup scheduling with safe
  copying to host-mounted NFS or SMB storage.

### Changed

- Reworked Destinations, Routes, Applications, Users, Delivery history, and
  Inputs & backups so status badges are direct controls and configuration-only
  labels no longer leak into ordinary resource presentation.
- Destination preview now uses the selected output with a representative live
  source, destination sharing persists through YAML synchronization, and route
  filters use named priority, severity, and status choices.
- Increased the navigation brand icon size and made dismissed notice panels
  collapse without leaving layout gaps.

### Security

- Profile pictures accept only signature-validated PNG, JPEG, or WebP data up
  to 256 KiB and remain inside protected platform state.
- External backups require a bounded existing host-mounted directory; the
  application does not mount NFS/SMB itself or handle network-share passwords.
- Schema 5 preserves an automatic pre-upgrade SQLite snapshot and retains the
  last-known-good unified configuration when external YAML is invalid.

## 2.1.0 - 2026-07-22

### Added

- Added a live, bidirectional `config.yaml` synchronization layer. Valid file
  edits are detected before WebUI refreshes and event routing; administrator
  WebUI edits are validated, backed up, and written atomically to that same
  mounted file.
- Added an Overview signal-flow map covering every active route and enabled
  destination, while retaining operational metrics and recent deliveries.
- Added global timezone, English/Portuguese language, and 12/24-hour settings.
  Twelve-hour timestamps include AM/PM and remain on one line.
- Added safe visibility for legacy YAML application-token metadata without
  exposing token values, hashes, environment values, or secret-file contents.
- Added automatic pre-schema-upgrade SQLite backups and schema 4 mirror keys.

### Changed

- Replaced the v2.0.2 database-authority takeover and duplicated YAML fallback
  rows with one YAML-backed destination list and one YAML-backed route list.
- Administrators can create, rename, edit, enable, disable, and delete shared
  destinations and routes; users have read/preview access only.
- Destination test delivery now reports the real success/failure result and is
  restricted to administrators for shared YAML credentials.
- The dashboard treats the persisted `delivered` outcome as success and no
  longer shows the setup-oriented Quick Start panel.
- Administrators can reset another user's password from Users; their own
  password remains exclusively managed through Account security.

### Security

- Invalid external YAML never replaces the last known-good runtime state. The
  WebUI reports the validation error until the operator repairs the file.
- Nested credential objects are recursively redacted while non-secret token
  metadata remains visible.

## 2.0.2 - 2026-07-22

### Added

- Added an administrator-only server-side inventory of mounted YAML inputs,
  Discord/Teams destinations, routes, credential presence, supported migration
  scope, and active routing authority. Secret values never enter the browser,
  preview response, or database.
- Added a previewed mounted-configuration takeover that verifies an unchanged
  SHA-256 fingerprint, creates automatic platform-state and atomic YAML
  backups, imports credentials directly into owner-only secret files, and
  activates WebUI-managed routing in one confirmed operation.
- Added clearly labelled YAML-managed and WebUI-managed resources throughout
  the dashboard, destinations, routes, and Data tools views.
- Added confirmed routing-authority controls that can immediately return legacy
  SMTP and webhook events to the retained YAML fallback or reactivate WebUI
  routing without repeating migration.

### Changed

- Updated GitHub and Docker workflow actions to their current Node.js 24
  majors, removing the release-runner Node.js 20 deprecation annotation.
- Legacy SMTP and native webhook events use platform-owned destinations and
  routes after `platform.routing_authority` becomes `database`; before takeover
  the existing YAML router remains the only authority.
- Dashboard counts now reflect the active routing authority, so upgraded
  installations no longer appear unconfigured while YAML routing is active.
- The manual YAML upload remains available for another server, while the
  mounted configuration uses the safer server-side flow.

### Security

- Migration is administrator-only, CSRF-protected, preview-first, fingerprint
  bound, collision rejecting, and single-authority. A failed configuration
  switch removes only the newly created database resources and leaves the
  original YAML routing active.
- The original YAML destinations and routes remain untouched as an inactive
  rollback fallback after takeover, preventing both destructive migration and
  duplicate delivery.

## 2.0.1 - 2026-07-22

### Changed

- Enabled the HTTP listener, platform API, persistent platform state, and
  same-origin WebUI by default while continuing to honor every explicit
  `enabled: false` setting.
- Changed the missing-state-directory fallback to
  `/nowlert/config/platform-state`, preserving first-run state for legacy
  upgrades that already persist the configuration mount. Production Compose
  continues to use its dedicated `/nowlert/state` mount.
- Kept the legacy SMTP/webhook pipeline running when an upgraded configuration
  omits the platform switch but its existing configuration mount is not
  writable; explicit platform enablement continues to fail closed.

### Added

- Added an image-managed first-run flow that rotates a cryptographically random
  setup token on startup until an account exists, stores only its SHA-256
  digest, expires it after 30 minutes, rate-limits attempts, and consumes it
  after creating the first administrator.
- Added a responsive first-run WebUI that accepts the one-time container-output
  token and lets the operator choose the initial administrator username and
  password without running an account-management command.

### Security

- No shared default password or unauthenticated first-visitor registration is
  introduced. Existing account databases skip bootstrap, secure cookies remain
  enabled, and the setup token is invalid after use or restart.

## 2.0.0 - 2026-07-22

### Changed

- Added pull-request and main-branch CI, automated dependency update checks,
  exact Python dependency pins, and immutable Python container base images.
- Separated development and production Compose workflows and documented a
  hardened production deployment with a non-root user, read-only filesystem,
  dropped capabilities, and bounded shutdown behavior.
- Updated contributor, Docker Hub, Grafana, QNAP, and Synology documentation
  to match the current branch, validation status, security guidance, and v2.0
  roadmap.

### Fixed

- Output-level `enabled` settings are now validated and honored by routing,
  while configurations that omit the setting retain legacy enabled behavior.
- Container shutdown now reaches the application signal handler and exits
  cleanly instead of relying on forced termination.

### Added

- Added administrator-only safe platform JSON export/import with owner-aware
  destination references, strict schema/size validation, merge-only behavior,
  credential exclusion, preview fingerprints, and failed-import rollback.
- Added previewed v1.x Discord/Teams YAML target and route migration with
  write-only credential storage, placeholder detection, supported host-filter
  translation, and unchanged legacy YAML behavior.
- Added integrity-manifested private state backups for SQLite and secret files,
  bounded retention, pre-restore safety snapshots, staged rollback, exact-ID
  confirmation, and mandatory browser-session revocation after restore.
- Added responsive administrator Data tools for safe download, JSON/YAML
  previews, confirmed imports, backup creation/listing, and restore, plus data
  portability and restore-security documentation.
- Added a disabled-by-default, responsive, same-origin v2 WebUI for login,
  account security, destinations, routes, application tokens, delivery
  history, audit events, and administrator user management.
- Added output-specific destination forms, write-only credential handling,
  one-time token display, safe preview, confirmed test delivery, searchable
  operational history, responsive navigation, and accessible dialogs.
- Added a dependency-free packaged asset service with exact route allowlisting,
  strict content security, frame, referrer, permission, cache, and MIME headers.
- Added WebUI configuration, transport, packaging, semantic-markup, unsafe-DOM,
  and browser-security regression coverage plus deployment documentation.
- Added runtime-packaging, routing, configuration-validation, CI, Compose,
  and graceful-shutdown regression coverage.
- Added an opt-in, migration-aware SQLite foundation for local users, hashed
  sessions and CSRF credentials, user-owned API tokens, destinations, routes,
  secrets, and future database-backed audit events.
- Added persistent login lockouts, session expiry/revocation, last-admin
  protection, owner/admin authorization policy, and atomic owner-only secret
  rotation with integrity checks.
- Added a trusted-host account-management CLI and platform-state deployment,
  backup, rollback, and security documentation.
- Added user-owned, source-scoped API-token creation, authentication, rotation,
  revocation, expiry, rate-limit metadata, and secret-free token responses.
- Added private/shared destination policy, strict separation of destination
  settings and owner-scoped secrets, and source/host/event/severity/status user
  route matching.
- Added injected-adapter delivery orchestration with bounded explicit retries,
  sanitized per-attempt history, safe terminal error codes, and database-backed
  audit events.
- Added transactional schema version 2 and tested upgrades from the existing
  schema version 1 database.
- Added disabled platform adapters and secret-free previews for Discord,
  Microsoft Teams, Slack, generic outbound webhooks, MQTT, and ntfy.
- Added bounded Slack Block Kit, a versioned generic JSON envelope, safe JSON
  templates, HMAC-SHA256 webhook signing, idempotency keys, MQTT QoS/TLS/topic
  controls, and ntfy priority/tag/action presentation.
- Added output-specific destination validation, administrator-controlled
  private-network delivery, ownership-safe preview/test delivery, retry-safe
  transport results, and adapter integration coverage.
- Added an opt-in `/api/v2` contract for local login/logout, strict session
  cookies, CSRF enforcement, account administration, password reset, and
  session/client rate limits.
- Added owner-scoped HTTP management for one-time API tokens, private/shared
  destinations, write-only secret rotation, user routes, previews, test
  delivery, safe history, and audit events.
- Added user/application event submission through source-scoped platform
  tokens or CSRF-protected sessions, using only the submitting owner's platform
  routes and the six Phase 3 output adapters.
- Added native HTTP `PATCH` and `DELETE` support, no-store/security response
  headers, strict request fields, non-partial update validation, and platform
  API integration coverage.

### Compatibility

- Data import is additive and never overwrites existing platform resource
  names or modifies the legacy YAML file. Credential-dependent safe-JSON
  imports remain disabled until a new write-only credential is supplied.
- State backups remain server-side under the private state mount. Restore
  revokes browser sessions and may return application-token records to the
  selected snapshot, so sensitive deployments should review token rotation.
- The WebUI is served only when `http.enabled`, `api.enabled`,
  `platform.enabled`, and `webui.enabled` are all explicitly true. Existing
  configurations omit the new switch and therefore retain current behavior.
- Platform state remains disabled by default. Existing v1.x YAML tokens,
  routes, destinations, inputs, outputs, and delivery behavior are unchanged.
- Platform tokens, routes, and delivery services are exposed only when the
  HTTP listener, API, and platform are all explicitly enabled.
- Platform event submission does not replace or import the existing YAML
  router. Existing SMTP/webhook inputs and Discord/Teams YAML delivery remain
  unchanged.

---

## 1.9.7 - 2026-07-21

### Fixed

- Official Docker images now embed an immutable icon base URL pinned to the
  exact release commit, preserving official Teams and Discord logos after a
  preview is promoted to a stable tag.
- Discord Components V2 delivery now uploads the packaged product thumbnail
  as a multipart attachment instead of applying attachment logic only to the
  legacy embed structure.
- Release validation now checks the effective Docker build argument and the
  actual Components V2 outbound attachment payload rather than merely counting
  PNG files inside the image.

### Compatibility

- Existing configuration, routes, webhook targets, secrets, parsers, card
  layouts, timestamps, and v1.9.6 presentation behavior are unchanged.
- No stack environment variable, configuration migration, or credential
  rotation is required.

---

## 1.9.6 - 2026-07-21

### Changed

- Replaced generated initial badges with official vendor assets across all 17
  Microsoft Teams integration presentations, including the generic Nowlert
  card.
- Normalized all locally served header assets to transparent 256 px PNGs and
  documented each official source and mechanical transformation.
- Added an optional `NOWLERT_ICON_BASE_URL` override for immutable branch
  previews and installations that mirror the same official assets.
- Preserved source casing for identifiers and acronyms such as `PVE-01`,
  `CPU`, and `VMID`.
- Shortened the UniFi Network last-device label and removed duplicated UniFi
  state, source-area, and icon presentation.
- Standardized all Discord integrations on the shared device/event, context,
  message, Severity/Category/Event time, rich-detail, and official-thumbnail
  hierarchy.
- Added centralized Discord field-count and embed-text budgeting that protects
  the event and three standard metrics before optional details are removed.
- Refined Discord cards with Teams-like spacing, an unlabelled dark event
  highlight, full-width rules in the correct hierarchy, separated vertical
  details, and a single-line footer.
- Packaged the official icon directory in the container and upload Discord
  thumbnails as webhook attachments, preventing integrations such as Grafana
  and Redfish from losing their logo when Discord cannot fetch a remote URL.
- Changed the shared Teams/Discord time policy so timezone-aware source values
  and epochs display in the Nowlert machine/container local time by default.
  Naive values remain source-local, missing source times remain omitted, and
  an optional IANA override is available for the future WebUI.
- Preserved native UniFi Network and Protect epochs until shared Teams and
  Discord presentation applies the configured timezone.

### Fixed

- Xen Orchestra cards now omit unavailable Duration and Result facts while
  retaining real values and the triggered backup name when supplied.
- Teams output and configuration validation now reject placeholder, malformed,
  credential-bearing, and non-HTTPS webhook values before attempting delivery.
- Home Assistant string tags no longer render character by character.
- Removed Discord's redundant Event field, synthetic blank rows, wrapped rule
  fragments, and duplicate footer separator while preserving exactly one rule
  before the highlight, one after the metrics, and one before the footer when
  details are present.
- Trusted Dell iDRAC `USR0030` and `USR0032` session audit records can be
  suppressed by exact client address across REDFISH/IPMI transports while
  failed logins and all other security events remain routed.
- Dell session events use concise titles such as `User Login` and normalize
  compatibility contexts such as `NowlertHostCompat` to the device name
  `HOST-01`.

### Compatibility

- Existing valid Teams and Discord webhooks, routes, source payloads,
  endpoints, and secrets remain compatible. Timezone-aware source instants now
  deliberately render in the local Nowlert machine clock.
- No configuration migration or secret rotation is required.

### Validation

- Expanded automated parser, API, formatter, routing, security, release, and
  backwards-compatibility coverage for local-machine time and trusted Dell
  session filtering.
- Added exact product-asset assertions for all 17 Teams presentations.
- Added cross-integration Discord hierarchy, exact-asset, source-time,
  recovery-state, rich-detail, and platform-limit regressions.
- Added transparent-PNG, asset-removal, Xen Orchestra optional-fact, identifier,
  UniFi duplication, and webhook-validation regressions.

---

## 1.9.4 - 2026-07-20

### Changed

- Standardized every Microsoft Teams formatter on one shared hierarchy:
  device and event header, integration/state/source context, event message,
  horizontal Severity/Category/Event time metrics, icon-labelled details,
  optional actions, and the Nowlert footer.
- Standardized Discord and Teams timestamps as `DD Mon YYYY • HH:MM` while
  preserving the wall-clock time emitted by the source machine.
- Removed visible UTC and numeric-offset suffixes and stopped timezone
  conversion in the shared and UniFi Protect presentation helpers.
- Documented the presentation contract for future integrations and the
  planned WebUI timezone policy.

### Compatibility

- Existing parsers, routes, output targets, webhooks, and product-image URLs
  remain compatible.
- If an event has no source timestamp, Teams displays `—` and Discord omits
  the optional time field; Nowlert does not invent a receipt timestamp.

### Validation

- Passed 530 automated parser, API, formatter, routing, security, release, and
  backwards-compatibility tests.
- Added cross-integration checks for the Teams hierarchy and source-wall-clock
  timestamp behavior, including offset-bearing ISO and epoch inputs.

---

## 1.9.3 - 2026-07-20

### Fixed

- Presented the Redfish subscription `Context` as Host in Supermicro, HPE iLO,
  and Dell iDRAC Discord and Microsoft Teams cards.
- Scoped Redfish duplicate suppression by host and origin so identical event
  identifiers from different systems do not collide.
- Stopped treating an empty Redfish `MessageArgs` array as a recommended
  action.

### Compatibility

- Existing Redfish endpoints, shared secrets, routes, output targets, and
  payloads remain compatible.
- Payloads without `Context` continue to work and simply omit the Host field.
- Rollback requires only restoring the previous v1.9.2 image tag.

### Validation

- Passed 512 automated parser, API, formatter, routing, security, release, and
  backwards-compatibility tests.
- Added regression coverage for multi-host Redfish context, per-host
  deduplication, Discord and Teams Host fields, and empty recommended actions.

---

## 1.9.2 - 2026-07-18

### Added

- Added optional Home Assistant endpoint and component aliases so site-local
  equipment names and addresses can remain in Nowlert configuration instead
  of being duplicated across automations.
- Added structured Home Assistant error-code fields to Discord and Microsoft
  Teams cards.

### Fixed

- Extracted bare IPv4 addresses from Home Assistant system-log messages into
  the dedicated Endpoint field.
- Added concise Tapo/Kasa and Internet Printing Protocol event summaries and
  service labels while hiding repeated internal method details.
- Stopped presenting a service or integration name as a Device when no real
  device or configured alias is known.

### Compatibility

- Existing configurations remain valid. The new `home_assistant.aliases`
  section is optional and no migration is required.
- Existing `nowlert.home_assistant.v1` payloads, endpoints, tokens, routes,
  SMTP behavior, and explicit automation fields remain compatible.
- Rollback to v1.9.1 requires only restoring the previous image tag; the
  optional alias section is ignored by that version.

### Validation

- Passed 511 automated parser, API, formatter, routing, security, and
  backwards-compatibility tests.
- Passed 58 focused Home Assistant, API HTTP, and presentation-contract tests.
- Validated live Tapo/Kasa and IPP development cards with concise Event text
  and separate Service, Device, Endpoint, and Error fields.
- Confirmed successful Discord delivery, equivalent Microsoft Teams regression
  coverage, and clean development-container startup.

---

## 1.9.1 - 2026-07-18

### Fixed

- Replaced the Xen Orchestra fallback used for unknown and authenticated API
  event sources with dedicated generic Discord and Microsoft Teams
  presentation, while retaining explicit Xen Orchestra formatting for `xo`.
- Made Home Assistant cards concise and service-aware by deriving the
  responsible integration, device, entity, endpoint, and retry information
  from raw system-log events.
- Removed Python source paths and verbose internal service-object text from
  Home Assistant cards and bounded the remaining event summary.

### Changed

- Simplified the documented Home Assistant automation to a generic transport
  contract so reusable presentation remains inside Nowlert and
  deployment-specific exclusions remain in Home Assistant.

### Compatibility

- Preserves the v1.9.0 configuration schema, API tokens, routes, endpoints,
  SMTP behavior, and existing source-specific formatter selection.
- Existing Home Assistant `nowlert.home_assistant.v1` payloads remain
  compatible; explicit fields from purpose-built automations still take
  precedence over derived values.

### Validation

- Passed 506 automated parser, API, formatter, routing, security, and
  backwards-compatibility tests.
- Validated generic API, Chromecast, MQTT, and Calendar event presentation in
  the dedicated DEVELOPMENT-HOST development environment with successful Discord
  delivery and no formatter or delivery errors.
- Covered equivalent generic and Home Assistant Microsoft Teams presentation
  through the regression suite.

---

## 1.9.0 - 2026-07-15

### Added

- Shared Redfish Event Service ingestion with bounded batches, normalized
  server-hardware events, safe origin paths, and configurable duplicate
  suppression.
- Fixture-validated Supermicro BMC/IPMI, HPE iLO, and Dell iDRAC Redfish and
  delivered-email adapters with dedicated Discord and Teams presentation.
- Authenticated Home Assistant automation events using the versioned
  `nowlert.home_assistant.v1` contract.
- Generic `nowlert.event.v1` submission through `/api/events` with explicit
  per-token source scopes.
- Disabled-by-default health, masked configuration, validation, logs, preview,
  test-send, and atomic configuration-update API foundations.
- Environment-, owner-only file-, and SHA-256-backed tokens; per-token and
  per-client rate limits; PBKDF2 password helpers; private audit logs; and
  owner-only configuration backups.
- Product badges, synthetic Redfish/SMTP/Home Assistant fixtures, routing
  examples, integration guides, and release validation tooling.

### Security

- Rejects inline plaintext API tokens in YAML configuration.
- Preserves existing secret values when a masked configuration is safely
  round-tripped through the API.
- Bounds event batches, payload fields, metadata, tags, links, and log reads.
- Avoids raw request logging and suppresses credentials, event fingerprints,
  full management URLs, and secret query values from cards and audit records.

### Compatibility

- Existing v1.8.1 SMTP, HTTP endpoints, YAML routes, Discord targets, Teams
  targets, and formatter behavior remain covered by the full regression suite.
- The backend API, Redfish adapters, and Home Assistant endpoint remain
  disabled until explicitly configured.
- Supermicro, HPE, and Dell support is a fixture-validated candidate pending
  representative real-system delivery tests.
- Browser sessions, CSRF protection, local account management, user-owned
  destinations, user routing, and the responsive WebUI remain v2.0 scope.

### Validation

- Passed 499 automated parser, HTTP, authentication, config-safety, formatter,
  routing, and backwards-compatibility tests.
- Started an isolated v1.9.0 release-candidate container and verified its SMTP
  and HTTP listeners without replacing development or production containers.
- Verified missing-token rejection, authenticated Redfish vendor and Home
  Assistant inputs, generic event submission, configuration masking and
  round-trip validation, private backups, and audit-file permissions.
- Accepted the hardware, Proxmox, and Synology SMTP fixture matrix and
  delivered the new Redfish, hardware-vendor, and Home Assistant cards to the
  development Discord destination before tagging.

---

## 1.8.1 - 2026-07-15

### Added

- Self-hosted product badges for Zabbix, QNAP, Grafana, TrueNAS, UniFi,
  Portainer, Proxmox VE, and Synology DSM cards.
- A shared Discord and Microsoft Teams presentation contract with product
  branding, canonical timestamps, field limits, and credential sanitization.
- Cross-source regression coverage for all dedicated formatter pairs and the
  Xen Orchestra default formatters.

### Changed

- Standardized visible dates as `DD Mon YYYY • HH:MM`, retaining an explicit
  UTC or numeric offset when the source timestamp includes one.
- Added compact top-right product badges to Microsoft Teams Adaptive Cards and
  Discord embeds while retaining the established source and status icons.
- Improved TrueNAS list extraction so wrapped alert details remain readable
  and duplicate New/Current copies of the same active condition collapse into
  one card item.
- Added clearer TrueNAS field icons and normalized UniFi Protect event times.

### Security

- Added a final recursive credential scrub to every Discord and Microsoft
  Teams payload before delivery.
- Redacts token, API key, password, secret, session ID, authorization bearer,
  Discord webhook, and sensitive query-string values while retaining useful
  operational context.

### Validation

- Passed 458 automated tests, including shared presentation, formatter,
  routing, parser, payload-budget, and secret-redaction regression coverage.
- Preserved existing YAML, routing keys, webhook endpoints, SMTP behavior, and
  destination target configuration.
- Recorded real Synology DSM JSON webhook and SMTP/STARTTLS delivery to Teams,
  real Portainer firing/resolved delivery, and a real TrueNAS grouped-alert
  delivery as compatibility evidence.

---

## 1.8.0 - 2026-07-15

### Added

- Fixture-validated Synology DSM SMTP parsing for system, storage, disk/SMART,
  backup, replication, UPS/power, package, security, network, and availability
  notifications.
- A versioned Synology contract at `POST /synology/events` accepting bounded
  JSON and form-encoded custom-provider fields with header or query-token
  authentication.
- Dedicated Synology DSM Discord embeds, Microsoft Teams Adaptive Cards, routing
  examples, synthetic email/JSON fixtures, and integration guidance.
- Fixture-validated Proxmox VE SMTP parsing for backup, replication, node,
  cluster, storage, availability, security, guest, and system notifications.
- A versioned Proxmox webhook contract at `POST /proxmox/events`, protected by
  the existing `X-Nowlert-Token` HTTP authentication boundary.
- Dedicated Proxmox VE Discord embeds, Microsoft Teams Adaptive Cards, routing
  examples, synthetic email/JSON fixtures, and integration guidance.
- Native Portainer BE Alerting ingestion at `POST /portainer/alerts`, including
  grouped firing/resolved events and URL query-token authentication for
  Portainer's URL-only webhook channel.
- Portainer-specific normalization and dedicated Discord embeds and Microsoft
  Teams Adaptive Cards based on a private-safe BE 2.42.0 firing-event
  validation.
- Synthetic Alertmanager-compatible Portainer fixtures and production HTTP,
  parser, presentation, routing, privacy, and authentication coverage.
- Private-safe Portainer Alerting webhook capture and offline webhook/email
  analysis tools for the v1.8.0 discovery phase.
- Shared discovery sanitization helpers with regression coverage for private
  identifiers, credentials, URLs, and infrastructure metadata.
- A Portainer BE 2.42.0 discovery runbook for development-only validation on
  NOWLERT-HOST without API polling or permanent Portainer credentials.

### Changed

- Replanned v1.8.0 as the Proxmox VE, Portainer, and Synology DSM integration
  release.
- Replanned v1.9.0 as the Redfish hardware-management, Home Assistant, secure
  event API, and configuration API foundation release.
- Expanded the v2.0.0 scope into a user-facing notification platform with
  administrator and user roles, scoped event submission, user-owned routing,
  and private or shared destinations.
- Planned Slack, generic outbound webhook, MQTT, and ntfy outputs for v2.0.0.
- Updated the README source and destination matrices, architecture, production
  Docker Compose and Portainer example, Nginx Proxy Manager guidance, example
  configuration, routing model, and roadmap through v2.0.0.
- Replaced raw Proxmox backup email bodies in output cards with a concise
  result summary and structured successful/failed guest details.

### Validation

- Passed the final v1.8.0 release suite with 430 automated tests.
- Passed the full automated suite with 426 tests, including synthetic Synology
  SMTP, JSON/form webhook, authentication, recovery, routing, and formatter
  coverage.
- Marked real Synology DSM email and custom-webhook delivery as pending; the
  initial integration remains a fixture-validated candidate.
- Passed the full automated suite with 408 tests, including synthetic Proxmox
  SMTP and webhook transport, parser, authentication, routing, and formatter
  coverage.
- Marked real Proxmox VE SMTP and webhook delivery as pending; the initial
  implementation is intentionally not described as production-validated.
- Validated Portainer Business Edition 2.42.0 firing and resolved Alertmanager
  delivery through the authenticated native endpoint to development Discord.
- Confirmed missing Portainer query tokens return `401`, valid tokens return
  `204`, and the Portainer container network can reach the private development
  listener.
- Marked QNAP QTS / QuTS hero support as validated following successful real
  QNAP Notification Center delivery.
- Kept anonymized synthetic QNAP fixtures and broader template coverage as
  ongoing compatibility-hardening work.

---

## 1.7.0 - 2026-07-14

### Added

- Native authenticated `POST /unifi/drive` Alarm Manager webhook input.
- Shared `X-Nowlert-Token` authentication for Network, Protect, and Drive.
- Dedicated Drive JSON parsing while preserving Drive email parsing through SMTP.
- Drive `Alarm rule` fields for Discord and Microsoft Teams.
- Release, deployment, alarm-naming, and rollback documentation.

### Changed

- Drive webhook titles now derive a readable event label from descriptive alarm names.
- The complete configured Drive alarm name remains visible as `Alarm rule`.
- Raw `Alarm "..." was triggered` text is replaced by a concise description.
- Proxmox VE moves to v1.8.0, the Configuration API to v1.9.0, and the
  Community WebUI to v2.0.0.

### Compatibility

- Existing Network and Protect endpoints are unchanged.
- Existing Drive delivered-email parsing remains supported.
- Existing SMTP and SMTP security configurations remain compatible.
- The HTTP listener remains disabled by default.
- Drive uses the existing global `http.shared_secret`.
- Drive payloads do not identify the condition inside a multi-trigger alarm;
  descriptive, single-event Drive alarm rules are recommended.

### Validation

- 357 automated tests passed.
- 44 focused UniFi Drive tests passed.
- Real Drive delivery succeeded over HTTPS and routed to Discord.
- Alarm IDs remain hidden from visible cards.
- No private payload, token, webhook URL, or production configuration was included.

---

## 1.6.0 - 2026-07-13

### Added

- Optional explicit STARTTLS support for the SMTP listener.
- SMTP AUTH LOGIN and PLAIN support after a TLS session is established.
- Password loading from an environment variable or Docker-compatible secret
  file.
- A dedicated SMTP security configuration and validation layer.
- Deployment guidance for Docker Compose, Portainer, certificates, secrets,
  rollout, and rollback.

### Security

- Enforced TLS 1.2 or newer.
- Prevented AUTH advertisement and use before STARTTLS.
- Used timing-safe comparisons for usernames and passwords.
- Added fail-closed validation for missing certificates, private keys,
  usernames, environment variables, and secret files.
- Prevented inline plaintext password configuration.
- Prevented password, AUTH payload, and secret-file content logging.
- Made STARTTLS required by default whenever TLS is enabled.
- Made authentication required by default whenever AUTH is enabled.
- Disabled the built-in LOGIN and PLAIN mechanisms in TLS-only mode.
- Avoided retaining submitted credential data after successful authentication.

### Compatibility

- SMTP security remains disabled by default.
- Existing configurations containing only `smtp.host` and `smtp.port` remain
  compatible.
- The SMTP container port remains `8025`.
- The HTTP listener, parsers, routing, formatters, and outputs are unchanged.
- Explicit optional STARTTLS or optional authentication modes remain available
  for controlled migration.

### Validation

- 348 automated tests passed.
- 51 focused SMTP security tests passed.
- Python syntax validation passed.
- Docker release-candidate validation passed.
- Real sender-device compatibility remains dependent on each appliance's
  STARTTLS, AUTH, certificate-trust, and hostname-validation capabilities.

---

## 1.5.2 - 2026-07-13

### Fixed

- Humanized UniFi Protect trigger identifiers such as `admin_access` to
  `Admin Access`.
- Changed Protect notification titles to use the actual trigger event instead
  of the configured Alarm Manager rule name.
- Preserved the configured Protect rule name in a dedicated `Alarm rule` field.
- Removed incomplete and redundant Protect condition text such as
  `admin_access is`.
- Normalized known Protect device labels such as `nvr` to `NVR`.
- Applied the presentation correction consistently to Discord and Microsoft
  Teams notifications.

### Validation

- 297 automated tests passed.
- 72 focused UniFi parser, formatter, and presentation tests passed.
- Python syntax validation passed.
- Existing privacy filtering for MAC addresses, UUIDs, and opaque device
  identifiers remained enabled.
- Real UniFi Protect delivery will be verified after publication.

---

## 1.5.1 - 2026-07-13

### Changed

- Polished QNAP Microsoft Teams Adaptive Cards with a NAS identity icon,
  status-aware severity icons, category-specific icons, event-specific
  headings, and icon-prefixed operational details.
- Humanized QNAP event-type values such as `test_message` to `Test Message`.
- Removed redundant test-message metadata from visible Teams cards while
  preserving useful parsed operational information.
- Updated the QNAP integration documentation for real-device validation.

### Validation

- 295 automated tests passed.
- 20 focused QNAP formatter tests passed.
- Python syntax validation passed for the changed formatter and regression test.
- Real QNAP Notification Center delivery will be verified immediately after
  publication using the production SMTP listener.

---

## 1.5.0 - 2026-07-13

### Added

- Native, disabled-by-default HTTP input for UniFi Network and Protect Alarm
  Manager webhooks, with bounded JSON bodies, optional shared-secret
  authentication, and graceful lifecycle integration alongside SMTP.
- Strong-envelope Network and Protect parsers using the shared `Notification`
  model, dispatcher, router, and existing delivery pipeline.
- Provisional UniFi Drive email detection and parsing with plain-text
  preference and sanitized HTML fallback.
- Dedicated Discord embeds and Microsoft Teams Adaptive Cards for UniFi
  Network, Protect, and Drive.
- Independent `unifi_network`, `unifi_protect`, and `unifi_drive` routing keys
  with a practical shared `unifi` output target example.
- Private-safe loopback webhook replay tooling and synthetic Network, Protect,
  Drive, HTTP, formatting, routing, and regression coverage.
- Discovery-only tooling for sanitized structural analysis of private UniFi
  RFC822 email samples.
- A temporary, standard-library HTTP capture server with sanitized summaries
  and explicitly opt-in private raw-request storage.
- A private-sample collection and review workflow for UniFi Network, Protect,
  and Drive.
- Synthetic regression coverage for discovery sanitization and application
  marker classification.

### Notes

- v1.5.0 is the current stable release.
- Network and Protect accept direct HTTP webhooks. Drive supports parsing
  delivered RFC822 email but does not poll IMAP, Microsoft Graph, Gmail, or any
  mailbox provider.

---

## 1.4.0 - 2026-07-12

### Added

- Provisional TrueNAS 26 alert-service email detection and parsing.
- Plain-text, HTML, multipart, test, new, cleared, current, and grouped alert
  handling using the shared `Notification` model.
- TrueNAS classification for storage, disk/SMART, scrub, replication, backup,
  UPS/power, system, network, security, and application/service events.
- TrueNAS-specific Discord embeds and Microsoft Teams Adaptive Cards with
  bounded grouped-alert payloads.
- Nine anonymized synthetic `.eml` fixtures and offline regression coverage.
- Dedicated TrueNAS Discord/Teams targets, routing examples, and integration
  documentation.

### Validation

- 169 automated tests passed.
- 54 Python files passed cache-free syntax validation.
- All nine synthetic TrueNAS fixtures were replayed successfully through SMTP.
- Private TrueNAS 26 test-email and test-alert samples were replayed on NOWLERT-HOST.
- A fresh TrueNAS 26 Send Test Alert was detected, parsed, routed, formatted,
  and delivered successfully.
- The Docker release-candidate image passed startup, SMTP, parsing, routing,
  formatting, and delivery smoke tests.

### Notes

- TrueNAS support remains provisional for broader real-world alert variants,
  localized wording, customized templates, and Enterprise HA layouts.

---

## 1.3.0 - 2026-07-12

### Added

- Initial QNAP QTS and QuTS hero email detection and parser.
- QNAP event classification for storage, security, backup, system, power,
  and generic notifications.
- QNAP-specific Discord embed and Microsoft Teams Adaptive Card formatters.
- Seven synthetic QNAP `.eml` fixtures covering Notification Center tests,
  login security, storage/RAID, disk/SMART, HBS backup, updates, and UPS power
  events.
- Local SMTP fixture replay utility with development defaults for port `8026`.
- QNAP routing examples and integration documentation.
- Dedicated QNAP source routing for Discord and Microsoft Teams targets.
- Pytest coverage for QNAP detection, parsing, formatting, and existing-source
  selection regressions.
- Initial Grafana Alerting email detection and parser.
- Grafana event handling for test, firing, resolved, pending, No Data,
  datasource/evaluation error, and grouped alert notifications.
- Grafana-specific Discord embed and Microsoft Teams Adaptive Card formatters.
- Seven synthetic Grafana `.eml` fixtures covering plain-text, HTML, and
  multipart alert layouts.
- Dedicated Grafana Discord/Teams target and routing examples.
- Grafana parser, formatter, output-selection, payload-budget, and source
  precedence regression tests.
- Grafana integration and synthetic fixture replay documentation.
- Source-detection regression protection for multipart bodies, competing
  vendor messages, attachment-only markers, and existing integrations.
- Aggregate Discord embed-budget enforcement while preserving essential event
  fields.
- Updated source-aware architecture documentation covering dispatch, parsing,
  the shared model, routing, formatter selection, and webhook delivery.
- Automated GitHub Release creation for stable `vMAJOR.MINOR.PATCH` tags.
- Release validation that the tag, checked-out commit, and `src/version.py`
  contain the same stable version.
- Rerun-safe updates of existing GitHub Releases and manual publication of
  existing stable tags.

### Validation

- 123 automated tests passed.
- 49 Python files passed cache-free syntax validation.
- The GitHub Actions release workflow passed `actionlint` and invariant checks.
- Representative QNAP and Grafana fixture replays confirmed source detection,
  parsing, dedicated Discord routing, and successful delivery.
- The production image passed version, startup, and SMTP listener smoke tests.

### Notes

- QNAP support is provisional. Synthetic fixtures do not guarantee
  compatibility with every QTS or QuTS hero version; anonymized real email
  samples are still needed for verification.
- Grafana support is provisional. Synthetic fixtures do not guarantee
  compatibility with every Grafana version or custom alert template;
  anonymized real email samples are still needed for verification.

---

## 1.2.0 - 2026-07-10

### Added

- Zabbix email detection and parser.
- Zabbix problem notifications.
- Zabbix recovery notifications.
- Zabbix-specific Discord embed formatter.
- Zabbix-specific Microsoft Teams Adaptive Card formatter.
- Severity-aware Zabbix notification icons and colors.
- Optional Zabbix problem ID display.
- Conditional host-based output routing.
- Support for sending selected Zabbix hosts to secondary webhook targets.
- Configuration examples for Zabbix routing.
- Configuration examples for filtered secondary destinations.

### Improved

- Microsoft Teams Zabbix card layout.
- Zabbix problem and recovery date formatting.
- Source-specific formatter selection for Discord and Microsoft Teams.
- Case-insensitive email sender detection.
- Router logging for matched and skipped conditional destinations.
- Configuration documentation for multiple output targets.

---

## 1.1.1

### Fixed

- Fixed Discord footer version to use the application version dynamically instead of a hardcoded value.

---

## 1.1.0

### Added

- Microsoft Teams output support.
- Microsoft Teams Adaptive Card formatter.
- Multiple-output routing support.
- Ability to send the same notification to Discord and Microsoft Teams.
- Formatter abstraction for future notification platforms.

### Improved

- Teams backup notification layout.
- Teams date formatting using Portuguese-friendly `DD/MM/YY HH:mm` format.
- Development environment and startup banner.
- Configuration example for multi-output routing.

---

## 1.0.1

Initial public release.

---

## 1.0.0

### Added

- SMTP Gateway.
- Xen Orchestra parser.
- Discord formatter.
- Docker support.
- Routing.
- VM details.
- Repository information.
- Transfer speed.
- Rich embeds.
