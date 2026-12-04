/* Optional browser acceptance for the generic webhook custom transport WebUI
 * (#729 follow-up): requires Playwright (or playwright-core), Chromium and
 * Python. CHECK_PYTHON selects a Python interpreter; CHROMIUM_EXECUTABLE
 * selects an installed browser; CHECK_SCREENSHOTS names a folder for
 * screenshots at 1440, 768 and 390. Runs the actual packaged shell (every
 * script and stylesheet the page loads) with fixture API data, so it checks
 * the real save path (dashboard.js), the real Preview path
 * (reference_acceptance.js) and the real CSS.
 */
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
let chromium;
try { ({chromium} = require('playwright')); } catch { ({chromium} = require('playwright-core')); }
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const generated = spawnSync(process.env.CHECK_PYTHON || 'python3', ['-c', `import sys,json;sys.path.insert(0,'src');from webui.service import WebUIService;C=type('C',(),{'get':lambda self,*a,default=None:default});s=WebUIService(C());print(json.dumps({'html':s.response('/').body.decode(),'assets':s.assets}))`], {cwd: root, encoding: 'utf8'});
if (generated.status !== 0) throw Error(generated.stderr);
const packaged = JSON.parse(generated.stdout);

const LEGACY = {message_style: 'modern', method: 'PUT', headers: {'X-Team': 'ops'}, body_template: {text: '${title}'}, timeout_seconds: 7, sign_hmac: true};
const destination = (id, name, transport, extra = {}) => ({
  id, owner_user_id: 'browser-user', owner_username: 'owner', name, output_type: 'webhook',
  settings: LEGACY, shared: false, enabled: true, secret_configured: true,
  created_at: 1, updated_at: 1, route_ids: ['r1'], actual_route_ids: ['r1'],
  can_edit_destination: true, can_manage_filters: true, webhook_transport: transport, ...extra,
});
const DESTINATIONS = [
  destination('a'.repeat(32), 'Pending webhook', {state: 'pending_review', warnings: ['hmac_secret_missing'], signing_key_stored: false}),
  destination('b'.repeat(32), 'Discord webhook', {state: 'pending_review', warnings: ['discord_url'], signing_key_stored: false}),
];
const ROUTES = [{id: 'r1', name: 'Grafana alerts', source: 'grafana', input_type: 'http', destination_ids: DESTINATIONS.map((item) => item.id), destination_count: 2, enabled: true, priority: 100, filters: {}}];
const DISCORD_PREVIEW = {output_type: 'discord', content_type: 'application/json', payload: {content: 'Grafana alert'}, metadata: {delivered_as: 'discord', transport: 'pending_review'}};

(async () => {
  const options = {headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']};
  if (process.env.CHROMIUM_EXECUTABLE) options.executablePath = process.env.CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch(options);
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
  const errors = [], writes = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://nowlert.test/**', async (route) => {
    const request = route.request(), url = new URL(request.url()), p = url.pathname;
    if (p === '/') return route.fulfill({contentType: 'text/html', body: packaged.html});
    if (packaged.assets[p]) { const [file, type] = packaged.assets[p]; return route.fulfill({contentType: type, body: fs.readFileSync(path.join(root, file))}); }
    if (!p.startsWith('/api/')) return route.fulfill({status: 404, body: ''});
    if (!['GET', 'HEAD'].includes(request.method())) {
      writes.push({method: request.method(), path: p, body: request.postDataJSON()});
      if (p.endsWith('/preview')) return route.fulfill({json: {preview: DISCORD_PREVIEW}});
      return route.fulfill({json: {destination: {...DESTINATIONS[0]}}});
    }
    let value = {};
    if (p.endsWith('/bootstrap')) value = {required: false};
    else if (p.endsWith('/session')) value = {user: {id: 'browser-user', username: 'owner', role: 'user'}, csrf_token: 'fixture', expires_at: Math.floor(Date.now() / 1000) + 3600};
    else if (p.endsWith('/destinations')) value = {destinations: DESTINATIONS, errors: [], private_resources: []};
    else if (p.endsWith('/routes')) value = {routes: ROUTES, errors: []};
    else if (p.endsWith('/integrations')) value = {integrations: [{source: 'grafana', name: 'Grafana', inputs: [{key: 'http', name: 'HTTP'}], enabled: true}], route_options: []};
    else if (p.endsWith('/integration-settings')) value = {settings: {}, errors: []};
    else if (p.endsWith('/tokens')) value = {tokens: []};
    else if (p.includes('/deliveries')) value = {deliveries: [], pagination: {page: 1, page_size: 25, total: 0, total_pages: 1}};
    else if (p.includes('/audit-events')) value = {audit_events: [], pagination: {page: 1, page_size: 25, total: 0, total_pages: 1}};
    else if (p.endsWith('/preferences')) value = {preferences: {language: 'en-GB', timezone: 'UTC', time_format: '24', date_format: 'DD/MM/YYYY'}};
    else if (p.includes('/metrics/')) value = {metrics: {sources: 0, destinations: 2, routes: 1, applications: 0, requests: 0, delivered: 0, success_percent: null}};
    else if (p.endsWith('/version')) value = {version: {running: '3.1.2', latest: '3.1.2'}};
    else if (p.endsWith('/filters')) value = {filters: [], destinations: [], private_resources: []};
    return route.fulfill({json: value});
  });

  await page.goto('http://nowlert.test/#destinations');
  const pendingCard = page.locator('.resource-card[data-destination-id="' + DESTINATIONS[0].id + '"]');
  await pendingCard.waitFor();
  assert.ok(await pendingCard.locator('[data-webhook-transport="pending_review"]').isVisible(), 'Review needed badge');
  assert.match(await pendingCard.innerText(), /Add a signing key or switch signing off, then save\./);
  assert.match(await page.locator('.resource-card[data-destination-id="' + DESTINATIONS[1].id + '"]').innerText(), /native Discord message/);

  // The editor: card section, unticked activation, visible hidden-URL note.
  await pendingCard.locator('[data-action="edit-destination"]').click();
  const section = page.locator('#destination-transport');
  await section.waitFor();
  assert.ok(await section.isVisible(), 'Custom transport section visible');
  assert.ok(await page.locator('#destination-url-hidden-note').isVisible(), 'Hidden-URL note visible');
  assert.match(await page.locator('#destination-url-hidden-note').innerText(), /hidden for security\. Nothing is missing and no action is needed/);
  assert.match(await section.innerText(), /No signing key is stored\./);
  assert.equal(await section.locator('[data-transport-field="activate"]').isChecked(), false);
  for (const width of (process.env.CHECK_SCREENSHOTS ? [1440, 768, 390] : [])) {
    await page.setViewportSize({width, height: 1000});
    await page.waitForTimeout(150);
    await page.screenshot({path: path.join(process.env.CHECK_SCREENSHOTS, `editor-${width}.png`), fullPage: true});
    await section.locator('[data-transport-field="hmac_secret"]').scrollIntoViewIfNeeded();
    await page.screenshot({path: path.join(process.env.CHECK_SCREENSHOTS, `editor-${width}-signing.png`), fullPage: true});
    await page.locator('#destination-url-hidden-note').scrollIntoViewIfNeeded();
    await page.screenshot({path: path.join(process.env.CHECK_SCREENSHOTS, `editor-${width}-credentials.png`), fullPage: true});
  }
  await page.setViewportSize({width: 1440, height: 1000});

  // The real save path: tick "Turn on these settings", add a key, save.
  await section.locator('[data-transport-field="activate"]').check({force: true});
  await section.locator('[data-transport-field="hmac_secret"]').fill('throwaway-test-signing-key');
  await page.locator('#destination-submit').click();
  await page.waitForFunction(() => !document.getElementById('destination-dialog').open, null, {timeout: 5000});
  const save = writes.find((item) => item.method === 'PATCH');
  assert.ok(save, 'a PATCH was sent');
  assert.equal(save.body.settings.custom_transport, true);
  assert.equal(save.body.settings.method, 'PUT');
  assert.equal(save.body.settings.sign_hmac, true);
  assert.deepEqual(save.body.secret, {hmac_secret: 'throwaway-test-signing-key'});

  // The real Preview path: a Discord URL shows the native-Discord note.
  await page.locator('.resource-card[data-destination-id="' + DESTINATIONS[1].id + '"] [data-action="preview-destination"]').click();
  await page.locator('#preview-dialog').waitFor();
  const severity = page.locator('#preview-severity');
  if (await severity.count()) {
    const values = await severity.locator('option').evaluateAll((items) => items.map((item) => item.value).filter(Boolean));
    if (values.length) await severity.selectOption(values[0]);
  }
  await page.locator('#preview-form button[value="preview"]').click();
  await page.waitForFunction(() => /Delivered as a native Discord message/.test(document.getElementById('preview-result')?.textContent || ''), null, {timeout: 5000});
  assert.match(await page.locator('#preview-result').innerText(), /Delivered as a native Discord message/);
  if (process.env.CHECK_SCREENSHOTS) await page.screenshot({path: path.join(process.env.CHECK_SCREENSHOTS, 'preview-1440.png'), fullPage: true});

  assert.deepEqual(errors, [], 'No browser runtime errors');
  console.log('PASS: card badges and warnings, editor card, hidden-URL note visible, activation checkbox, real save PATCH with custom_transport and key, real Preview Discord note.');
  await browser.close();
})().catch((error) => { console.error(error); process.exit(1); });
