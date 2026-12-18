import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// The owner's card shows a generic webhook's custom
// transport state and warnings; the editor shows the review section for a
// pending or custom transport (saving it sends custom_transport: true and so
// turns all its values on), an actionable signing-key hint, the Discord
// warning with a way to remove unused values, and the hidden-URL note; the
// administrator's metadata-only card shows "Review needed" without the URL.

const read = name => readFileSync(new URL(`../../src/webui/${name}`, import.meta.url), 'utf8');
const appSource = read('app.js');
const cleanupSource = read('acceptance_cleanup.js');

function sourceOf(text, signature, indent = '') {
  const start = text.indexOf(`${indent}function ${signature}(`);
  assert.notEqual(start, -1, `function ${signature} not found`);
  const end = text.indexOf(`\n${indent}}`, start);
  return text.slice(start, end + indent.length + 2);
}

function constantOf(text, name) {
  const start = text.indexOf(`const ${name} =`);
  assert.notEqual(start, -1, `${name} not found`);
  return text.slice(start, text.indexOf(';\n', start) + 1);
}

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.attributes = {};
    this.textContent = '';
    this.className = '';
    this.title = '';
    this.value = '';
    this.checked = false;
    this.type = '';
  }
  get parentElement() { return this.parentNode; }
  addEventListener(name, handler) { (this.listeners ||= {})[name] = [...(this.listeners?.[name] || []), handler]; }
  dispatch(name) { for (const handler of this.listeners?.[name] || []) handler(); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...nodes) {
    for (const node of nodes) {
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }
  after(node) {
    const siblings = this.parentNode.children;
    if (node.parentNode) node.remove();
    node.parentNode = this.parentNode;
    siblings.splice(siblings.indexOf(this) + 1, 0, node);
  }
  remove() {
    if (!this.parentNode) return;
    const siblings = this.parentNode.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
  closest(tag) {
    let node = this;
    while (node && node.tagName !== tag.toUpperCase()) node = node.parentNode;
    return node;
  }
  descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
  querySelector(selector) {
    const match = selector.match(/^\[data-transport-field="([^"]+)"\]$/);
    return this.descendants().find(node => match && node.dataset.transportField === match[1]) || null;
  }
  querySelectorAll(selector) {
    if (selector === '[data-transport-field]') return this.descendants().filter(node => node.dataset.transportField);
    return [];
  }
  text() { return [this.textContent, this.title, ...this.children.map(child => child.text())].join(' '); }
}

function element(tag, options = {}, children = []) {
  const item = new FakeNode(tag);
  if (options.className) item.className = options.className;
  if (options.text !== undefined) item.textContent = String(options.text);
  if (options.title) item.title = options.title;
  if (options.type) item.type = options.type;
  if (options.value !== undefined) item.value = String(options.value);
  for (const [name, value] of Object.entries(options.attributes || {})) item.setAttribute(name, value);
  for (const [name, value] of Object.entries(options.dataset || {})) item.dataset[name] = String(value);
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined) continue;
    item.append(child instanceof FakeNode ? child : Object.assign(new FakeNode('#text'), {textContent: String(child)}));
  }
  return item;
}

function harness({type = 'webhook', owner = true} = {}) {
  const form = new FakeNode('form');
  const settingsFieldset = new FakeNode('fieldset');
  const settings = new FakeNode('div');
  settings.setAttribute('id', 'destination-settings');
  settingsFieldset.append(settings);
  const credentials = new FakeNode('fieldset');
  const secrets = new FakeNode('div');
  secrets.setAttribute('id', 'destination-secrets');
  credentials.append(secrets);
  form.append(settingsFieldset, credentials);
  const typeInput = new FakeNode('select');
  typeInput.value = type;
  const byId = id => (id === 'destination-type' ? typeInput : form.descendants().find(node => node.getAttribute('id') === id) || null);
  class APIError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  const context = vm.createContext({
    JSON, Number, Array, String, Object, Error,
    element, byId, APIError,
    badge: (text, className = '') => element('span', {className: `badge ${className}`.trim(), text}),
    t: (text, ...values) => values.reduce((out, value, index) => out.replace(`{${index}}`, value), text),
    ownResource: () => owner,
  });
  vm.runInContext(constantOf(appSource, 'WEBHOOK_TRANSPORT_METHODS'), context);
  for (const name of [
    'webhookTransportState', 'webhookTransportWarningText', 'webhookTransportCardParts', 'webhookTransportFieldValues', 'webhookTransportTextarea',
    'renderWebhookTransportSection', 'webhookTransportSaveParts', 'textWithHeaderName',
  ]) vm.runInContext(sourceOf(appSource, name), context);
  return {context, form, byId};
}

const LEGACY = {
  message_style: 'modern', method: 'PUT', headers: {'X-Team': 'ops'},
  body_template: {text: '${title}'}, timeout_seconds: 7, sign_hmac: true,
};
const webhook = (state, warnings = [], settings = LEGACY, extra = {}) => ({
  id: 'w1', output_type: 'webhook', settings, secret_configured: true,
  webhook_transport: {state, warnings, ...extra},
});

test('the owner card shows Review needed, Custom transport and the warnings', () => {
  const {context} = harness();
  const pending = context.webhookTransportCardParts(webhook('pending_review', ['hmac_secret_missing']));
  assert.equal(pending.badges[0].textContent, 'Review needed');
  assert.equal(pending.badges[0].dataset.webhookTransport, 'pending_review');
  assert.match(pending.notes[0].textContent, /Add a signing key or switch signing off, then save\./);

  const custom = context.webhookTransportCardParts(webhook('custom'));
  assert.equal(custom.badges[0].textContent, 'Custom transport');
  assert.equal(custom.notes.length, 0);

  const discord = context.webhookTransportCardParts(webhook('pending_review', ['discord_url']));
  assert.match(discord.notes[0].textContent, /native Discord message/);

  for (const item of [webhook('standard'), {output_type: 'discord', settings: {}}]) {
    const parts = context.webhookTransportCardParts(item);
    assert.deepEqual([parts.badges.length, parts.notes.length], [0, 0]);
  }
});

test('a pending row opens the review section, and saving turns all values on', () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('pending_review', ['hmac_secret_missing']));

  const section = byId('destination-transport');
  assert.ok(section, 'the review section is shown');
  const text = section.text();
  assert.match(text, /Tick “Turn on these settings when saving” to use all of them: method, headers, body template, timeout and signing\./);
  assert.match(text, /Turn on these settings when saving/);
  assert.equal(section.querySelector('[data-transport-field="activate"]').checked, false, 'unticked by default');
  assert.match(text, /Add a signing key or switch signing off, then save\./);
  assert.equal(section.querySelector('[data-transport-field="method"]').value, 'PUT');
  assert.equal(section.querySelector('[data-transport-field="timeout_seconds"]').value, '7');
  assert.equal(section.querySelector('[data-transport-field="sign_hmac"]').checked, true);
  assert.deepEqual(JSON.parse(section.querySelector('[data-transport-field="headers"]').value), {'X-Team': 'ops'});
  // The hidden-URL note sits next to the credentials.
  assert.match(byId('destination-url-hidden-note').textContent, /hidden for security\. Nothing is missing and no action is needed/);

  // Left unticked (for example a rename), nothing is turned on;
  // a new signing key is still saved.
  section.querySelector('[data-transport-field="hmac_secret"]').value = 'throwaway-test-signing-key';
  const rename = context.webhookTransportSaveParts();
  assert.deepEqual(JSON.parse(JSON.stringify(rename.settings)), {});
  assert.equal(rename.hmacSecret, 'throwaway-test-signing-key');
  // Typing the key does not tick it; ticking it turns all values on.
  section.querySelector('[data-transport-field="hmac_secret"]').dispatch('input');
  assert.equal(section.querySelector('[data-transport-field="activate"]').checked, false);
  section.querySelector('[data-transport-field="activate"]').checked = true;
  const parts = context.webhookTransportSaveParts();
  assert.deepEqual(JSON.parse(JSON.stringify(parts.settings)), {
    method: 'PUT', timeout_seconds: 7, headers: {'X-Team': 'ops'},
    body_template: {text: '${title}'}, sign_hmac: true, custom_transport: true,
  });
  assert.equal(parts.hmacSecret, 'throwaway-test-signing-key');

  // Or switches signing off; empty JSON fields clear the values.
  section.querySelector('[data-transport-field="sign_hmac"]').checked = false;
  section.querySelector('[data-transport-field="hmac_secret"]').value = '';
  section.querySelector('[data-transport-field="headers"]').value = '';
  section.querySelector('[data-transport-field="body_template"]').value = '';
  const off = context.webhookTransportSaveParts();
  assert.equal(off.settings.sign_hmac, false);
  assert.deepEqual(JSON.parse(JSON.stringify(off.settings.headers)), {});
  assert.equal(off.settings.body_template, '');
  assert.equal(off.hmacSecret, '');
});

test('changing a pending setting ticks Turn on these settings', () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('pending_review', ['hmac_secret_missing']));
  const section = byId('destination-transport');
  const sign = section.querySelector('[data-transport-field="sign_hmac"]');
  sign.checked = false;
  sign.dispatch('change');
  assert.equal(section.querySelector('[data-transport-field="activate"]').checked, true);
  const parts = context.webhookTransportSaveParts();
  assert.equal(parts.settings.sign_hmac, false);
  assert.equal(parts.settings.custom_transport, true);
});

test('a custom row has no activation checkbox and keeps sending its values', () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('custom'));
  assert.equal(byId('destination-transport').querySelector('[data-transport-field="activate"]'), null);
  assert.equal(context.webhookTransportSaveParts().settings.custom_transport, true);
});

test('the timeout field is required, so an empty value is not sent as 0', () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('custom'));
  assert.equal(byId('destination-transport').querySelector('[data-transport-field="timeout_seconds"]').getAttribute('required'), 'required');
});

function sendHarness(failFirst = false) {
  const calls = [];
  const context = vm.createContext({
    request: async (path, options) => {
      calls.push([path, JSON.parse(JSON.stringify(options))]);
      if (failFirst && calls.length === 1) throw new Error('refused');
      return {ok: true};
    },
    Object, JSON,
  });
  vm.runInContext(`async ${sourceOf(appSource, 'sendDestinationSave')}`, context);
  return {context, calls};
}

test('a new URL and a new key are saved as two PATCHes, key first', async () => {
  const {context, calls} = sendHarness();
  await context.sendDestinationSave('w1', {name: 'Webhook', secret: {url: 'https://hooks.example.test/new'}}, 'throwaway-test-signing-key');
  assert.deepEqual(calls, [
    ['/destinations/w1', {method: 'PATCH', body: {secret: {hmac_secret: 'throwaway-test-signing-key'}}}],
    ['/destinations/w1', {method: 'PATCH', body: {name: 'Webhook', secret: {url: 'https://hooks.example.test/new'}}}],
  ]);
});

test('a key alone is one partial PATCH', async () => {
  const {context, calls} = sendHarness();
  await context.sendDestinationSave('w1', {name: 'Webhook'}, 'throwaway-test-signing-key');
  assert.deepEqual(calls, [
    ['/destinations/w1', {method: 'PATCH', body: {name: 'Webhook', secret: {hmac_secret: 'throwaway-test-signing-key'}}}],
  ]);
});

test('if storing the key fails, the save is not sent', async () => {
  const {context, calls} = sendHarness(true);
  await assert.rejects(
    context.sendDestinationSave('w1', {name: 'Webhook', secret: {url: 'https://hooks.example.test/new'}}, 'throwaway-test-signing-key'),
    /refused/,
  );
  assert.equal(calls.length, 1);
});

test('without a key the save is one request as before', async () => {
  const {context, calls} = sendHarness();
  await context.sendDestinationSave('', {name: 'New'}, '');
  assert.deepEqual(calls, [['/destinations', {method: 'POST', body: {name: 'New'}}]]);
});

// The create payloads the server-side test posts (tests/test_new_webhook_transport_payloads.py).
const NEW_WEBHOOK_PAYLOADS = JSON.parse(readFileSync(new URL('./fixtures/new-webhook-transport-payloads.json', import.meta.url), 'utf8'));
test('a new webhook sends exactly the create settings the server accepts', () => {
  for (const item of NEW_WEBHOOK_PAYLOADS.cases) {
    const {context, byId} = harness();
    context.renderWebhookTransportSection(null);
    const section = byId('destination-transport');
    const field = (key) => section.querySelector(`[data-transport-field="${key}"]`);
    for (const [key, value] of Object.entries(item.fields)) {
      if (typeof value === 'boolean') field(key).checked = value;
      else field(key).value = value;
    }
    assert.deepEqual(JSON.parse(JSON.stringify(context.webhookTransportSaveParts().settings)), item.settings, item.name);
  }
});

test('a new webhook sends its signing key with its first credential, in one POST', async () => {
  const {context, calls} = sendHarness();
  await context.sendDestinationSave('', {name: 'New', secret: {url: 'https://hooks.example.test/new'}}, 'throwaway-test-signing-key');
  assert.deepEqual(calls, [['/destinations', {method: 'POST', body: {
    name: 'New', secret: {url: 'https://hooks.example.test/new', hmac_secret: 'throwaway-test-signing-key'},
  }}]]);
});

test('invalid JSON is refused before saving', () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('custom'));
  byId('destination-transport').querySelector('[data-transport-field="headers"]').value = '{not json';
  assert.throws(() => context.webhookTransportSaveParts(), /Headers \(JSON object\) must contain valid JSON\./);
});

test('a custom row says its settings are in use', () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('custom'));
  assert.match(byId('destination-transport').text(), /These settings are in use\. Saving keeps all of them on\./);
});

test('a Discord row shows the warning and can only remove the unused values', () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('pending_review', ['discord_url']));
  const section = byId('destination-transport');
  assert.match(section.text(), /native Discord message/);
  assert.equal(section.querySelector('[data-transport-field="method"]'), null);

  // Left unticked: nothing transport-related is sent (it stays pending).
  assert.deepEqual(JSON.parse(JSON.stringify(context.webhookTransportSaveParts().settings)), {});
  // Ticked: defaults and clear values only, so no custom value is requested
  // for the Discord URL (which the API would refuse) and no activation flag.
  section.querySelector('[data-transport-field="clear"]').checked = true;
  const cleared = JSON.parse(JSON.stringify(context.webhookTransportSaveParts().settings));
  assert.deepEqual(cleared, {method: 'POST', headers: {}, body_template: '', timeout_seconds: 15, sign_hmac: false});
  assert.equal('custom_transport' in cleared, false);
});

test('no review section for a standard row, another type, or a non-owner', () => {
  for (const [options, item] of [
    [{}, webhook('standard', [], {message_style: 'modern'})],
    [{type: 'discord'}, webhook('pending_review')],
    [{owner: false}, webhook('pending_review')],
  ]) {
    const {context, byId} = harness(options);
    context.renderWebhookTransportSection(item);
    assert.equal(byId('destination-transport'), null);
    assert.equal(context.webhookTransportSaveParts(), null);
  }
});

test('custom_transport: false is never shown as a custom transport in use', () => {
  // A standard webhook: the server reports custom_transport: false and no
  // custom values. No badge, no note, no section, nothing sent on save.
  const standard = webhook('standard', [], {message_style: 'modern', custom_transport: false});
  const {context, byId} = harness();
  assert.equal(context.webhookTransportState(standard), 'standard');
  const parts = context.webhookTransportCardParts(standard);
  assert.deepEqual([parts.badges.length, parts.notes.length], [0, 0]);
  context.renderWebhookTransportSection(standard);
  assert.equal(byId('destination-transport'), null);
  assert.equal(context.webhookTransportSaveParts(), null);

  // Values kept but turned off: Review needed with Turn on unticked, never
  // "Custom transport" or "These settings are in use".
  for (const item of [
    webhook('pending_review', ['hmac_secret_missing'], {...LEGACY, custom_transport: false}),
    webhook('custom', [], {...LEGACY, custom_transport: false}),
    webhook('custom', [], LEGACY, {custom_transport: false}),
  ]) {
    const page = harness();
    assert.equal(page.context.webhookTransportState(item), 'pending_review');
    const card = page.context.webhookTransportCardParts(item);
    assert.deepEqual(card.badges.map((node) => node.textContent).join('|'), 'Review needed');
    page.context.renderWebhookTransportSection(item);
    const text = page.byId('destination-transport').text();
    assert.doesNotMatch(text, /These settings are in use/);
    assert.match(text, /Turn on these settings when saving/);
    assert.equal(page.byId('destination-transport').querySelector('[data-transport-field="activate"]').checked, false);
  }

  // The marker on: in use, as before.
  assert.equal(context.webhookTransportState(webhook('custom', [], {...LEGACY, custom_transport: true})), 'custom');
  // An unknown state is treated as standard.
  assert.equal(context.webhookTransportState(webhook('unexpected')), 'standard');
});

test('a new webhook offers the section unticked, and keeps changed values off unless ticked', () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(null);
  const section = byId('destination-transport');
  assert.ok(section, 'a new generic webhook has the section');
  assert.equal(section.dataset.transportMode, 'new');
  const field = (key) => section.querySelector(`[data-transport-field="${key}"]`);
  assert.equal(field('activate').checked, false, 'unticked');
  assert.equal(field('method').value, 'POST');
  assert.equal(field('timeout_seconds').value, '15');
  assert.equal(field('sign_hmac').checked, false);
  assert.match(section.text(), /Left as they are, this webhook sends a standard POST/);
  assert.doesNotMatch(section.text(), /These settings are in use/);
  // Nothing changed: a standard webhook, no transport keys.
  assert.deepEqual(JSON.parse(JSON.stringify(context.webhookTransportSaveParts().settings)), {});
  // A change does not tick the box; unticked, the values are kept off.
  field('method').value = 'PUT';
  field('method').dispatch('change');
  field('headers').value = '{"X-Team": "ops"}';
  field('headers').dispatch('input');
  assert.equal(field('activate').checked, false, 'a change never ticks Turn on here');
  assert.deepEqual(JSON.parse(JSON.stringify(context.webhookTransportSaveParts().settings)), {
    method: 'PUT', timeout_seconds: 15, headers: {'X-Team': 'ops'}, sign_hmac: false, custom_transport: false,
  });
  // A body template is sent as the object it is.
  field('body_template').value = '{"text": "${title}"}';
  assert.deepEqual(JSON.parse(JSON.stringify(context.webhookTransportSaveParts().settings.body_template)), {text: '${title}'});
  field('body_template').value = '';
  assert.equal('body_template' in context.webhookTransportSaveParts().settings, false, 'an empty template is left out of a create');
  // Ticked: turned on, with a signing key for the first credential.
  field('activate').checked = true;
  field('sign_hmac').checked = true;
  field('hmac_secret').value = 'throwaway-test-signing-key';
  const on = context.webhookTransportSaveParts();
  assert.equal(on.settings.custom_transport, true);
  assert.equal(on.settings.sign_hmac, true);
  assert.equal(on.hmacSecret, 'throwaway-test-signing-key');

  // Another type, or a saved standard webhook, still has no section.
  for (const [options, item] of [[{type: 'discord'}, null], [{}, webhook('standard', [], {message_style: 'modern', custom_transport: false})]]) {
    const other = harness(options);
    other.context.renderWebhookTransportSection(item);
    assert.equal(other.byId('destination-transport'), null);
  }
});

test('the administrator card shows Review needed without the URL or settings', () => {
  const list = new FakeNode('div');
  const context = vm.createContext({
    JSON, Array, String,
    document: {getElementById: id => (id === 'destination-list' ? list : null)},
    element,
    badge: (text, className = '') => element('span', {className: `badge ${className}`.trim(), text}),
    t: text => text,
    outputIcon: () => element('img'),
    friendlyName: value => String(value),
    outputTypeName: value => String(value),
    destinationTestResult: () => null,
    destinationTestDetail: () => '',
  });
  list.querySelectorAll = selector => list.descendants().filter(node => node.className.split(/\s+/).includes(selector.replace(/^\./, '')));
  vm.runInContext(sourceOf(cleanupSource, 'privateDestinationSignature', '  '), context);
  vm.runInContext(sourceOf(cleanupSource, 'appendPrivateDestinationMetadata', '  '), context);
  const item = {
    id: 'p1', owner_username: 'owner', name: 'Owner webhook', output_type: 'webhook',
    enabled: true, webhook_transport_state: 'pending_review',
  };
  context.appendPrivateDestinationMetadata([item]);
  const [badge] = list.descendants().filter(node => node.dataset.webhookTransport === 'pending_review');
  assert.equal(badge.textContent, 'Review needed');
  // The explanation is visible text too, not only the tooltip (CR note 2).
  const [note] = list.descendants().filter(node => node.className === 'destination-transport-note');
  assert.match(note.textContent, /review and save; until then they are not used/);
  assert.notEqual(
    context.privateDestinationSignature([item]),
    context.privateDestinationSignature([{...item, webhook_transport_state: 'custom'}]),
    'a state change redraws the card',
  );
  assert.ok(!list.text().includes('https://'));
});

test('Preview says a Discord URL is delivered natively and shows a fail-closed error', () => {
  const start = appSource.indexOf('async function runPreview(event)');
  const body = appSource.slice(start, appSource.indexOf('\n}\n', start));
  assert.match(body, /webhookPreviewNotes\(\[response\.preview\]\)/);
  const helper = sourceOf(appSource, 'webhookPreviewNotes');
  assert.match(helper, /metadata\.delivered_as === "discord"/);
  assert.match(helper, /Delivered as a native Discord message/);
  assert.match(helper, /metadata\.error/);
});


// --- Owner-only badges, card section, key help ------------------------------

test('view-only users see no review state on a shared webhook card', () => {
  const {context} = harness({owner: false});
  const parts = context.webhookTransportCardParts(webhook('pending_review', ['discord_url']));
  assert.deepEqual([parts.badges.length, parts.notes.length], [0, 0]);
});

test('the Custom transport section is a card with a heading', () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('custom'));
  const section = byId('destination-transport');
  assert.equal(section.className, 'destination-transport-card');
  const [heading] = section.children.filter((node) => node.className === 'destination-section-heading');
  assert.match(heading.text(), /Custom transport/);
  assert.match(heading.text(), /Method, headers, body template, timeout and signing for this webhook\./);
});

test('the signing key help says whether a key is stored', () => {
  for (const [stored, expected] of [
    [true, /A signing key is stored \(hidden\)\. Leave this empty to keep it/],
    [false, /No signing key is stored\. Enter one of 16 to 4096 bytes\./],
  ]) {
    const {context, byId} = harness();
    context.renderWebhookTransportSection(webhook('custom', [], LEGACY, {signing_key_stored: stored}));
    const text = byId('destination-transport').text();
    assert.match(text, expected);
    assert.doesNotMatch(text, stored ? /No signing key is stored/ : /A signing key is stored/);
  }
});

// --- The real page path ------------------------
// The page replaces app.js's saveDestination with dashboard.js's
// saveDestinationWithRoutes and runPreview with reference_acceptance.js's
// runReferencePreview; these tests run those real functions.

const dashboardSource = read('dashboard.js');
const referenceSource = read('reference_acceptance.js');

function blockFrom(text, start, end) {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `${start} not found`);
  return text.slice(from, text.indexOf(end, from) + end.length);
}

test('the page save (saveDestinationWithRoutes) sends the ticked transport values', async () => {
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('pending_review', ['hmac_secret_missing']));
  const section = byId('destination-transport');
  section.querySelector('[data-transport-field="activate"]').checked = true;
  section.querySelector('[data-transport-field="hmac_secret"]').value = 'throwaway-test-signing-key';

  const calls = [];
  const fields = {
    'destination-id': {value: 'w1'}, 'destination-submit': {disabled: false},
    'destination-name': {value: 'Webhook'}, 'destination-type': {value: 'webhook'},
    'destination-enabled': {checked: true}, 'destination-shared': {checked: false},
    'destination-dialog': {close() {}},
  };
  Object.assign(context, {
    byId: (id) => fields[id] || byId(id),
    clearError() {}, showValidationError() {}, updateMobileDestinationSaveAvailability() {},
    mobileDestinationValidationMessage: () => '',
    state: {destinations: [{id: 'w1', owner_user_id: 'u1', name: 'Webhook'}], user: {id: 'u1'}},
    collectFields: (node) => (node.getAttribute('id') === 'destination-secrets' ? {} : {message_style: 'modern'}),
    isAdmin: () => false,
    prepareMobileDestinationPayload() {},
    routeAssignmentSelection: new Set(),
    request: async (path, options) => { calls.push([path, JSON.parse(JSON.stringify(options))]); return {}; },
    refreshDestinationState: async () => {},
    toastDestinationSave() {},
    showError: (_target, error) => { throw error; },
    renderDestinations() {}, renderFlow() {},
    saveDestination: null,
  });
  vm.runInContext(`async ${sourceOf(appSource, 'sendDestinationSave')}`, context);
  vm.runInContext(sourceOf(appSource, 'applyWebhookTransportToPayload'), context);
  vm.runInContext(blockFrom(dashboardSource, 'saveDestination = async function saveDestinationWithRoutes(event) {', '\n};\n'), context);

  await context.saveDestination({preventDefault() {}, submitter: null});

  assert.equal(calls.length, 1, 'no URL change: one PATCH');
  const [path, options] = calls[0];
  assert.equal(path, '/destinations/w1');
  assert.equal(options.method, 'PATCH');
  assert.deepEqual(options.body.settings, {
    message_style: 'modern', method: 'PUT', timeout_seconds: 7, headers: {'X-Team': 'ops'},
    body_template: {text: '${title}'}, sign_hmac: true, custom_transport: true,
  });
  assert.deepEqual(options.body.secret, {hmac_secret: 'throwaway-test-signing-key'});
});

test('the page Preview (runReferencePreview) shows the Discord and fail-closed notes', async () => {
  const result = {hidden: true, textContent: ''};
  const preview = {output_type: 'discord', payload: {content: 'x'}, metadata: {delivered_as: 'discord', error: 'Signing is on, but no signing key is stored; nothing was sent.'}};
  const context = vm.createContext({
    JSON, Set, Array, String, Promise,
    t: (text) => text,
    serverText: (text) => text,
    byId: (id) => (id === 'preview-result' ? result : {value: 'critical', close() {}}),
    clearError() {},
    destinationForPreview: () => ({id: 'w1'}),
    selectedPreviewRoutes: () => [{id: 'r1'}],
    previewRouteSupportsSeverity: () => true,
    previewMessageStyle: () => '',
    previewAssignedRouteIds: new Set(['r1']),
    PREVIEW_MAX_CONCURRENT_REQUESTS: 4,
    previewRunLimited: async (items, _limit, worker) => Promise.all(items.map(worker)),
    previewScenarioEvent: () => ({}),
    previewScenarioLabel: () => 'Route',
    previewRequestFailure: (error) => String(error),
    request: async () => ({preview}),
    state: {destinations: []},
  });
  vm.runInContext(sourceOf(appSource, 'webhookPreviewNotes'), context);
  vm.runInContext(blockFrom(referenceSource, 'async function runReferencePreview(event) {', '\n  }\n'), context);

  await context.runReferencePreview({preventDefault() {}, submitter: {value: 'preview'}});

  assert.equal(result.hidden, false);
  assert.match(result.textContent, /^Delivered as a native Discord message/);
  assert.match(result.textContent, /Signing is on, but no signing key is stored/);
  assert.match(result.textContent, /"delivered_as": "discord"/);
});

test('the hidden-URL note is not hidden by the page CSS', () => {
  const css = ['destination_routes.css', 'destination_editor_fix.css', 'qa_patch.css', 'reference_acceptance.css', 'professional.css']
    .map((name) => { try { return read(name); } catch { return ''; } }).join('\n');
  // No rule hides the note's own class, and it is not one of the classes
  // the compact editor hides (.field-help, .qa-credential-state).
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)];
  for (const [, selector, body] of rules) {
    if (/display:\s*none/.test(body)) {
      assert.ok(!selector.includes('destination-url-hidden-note'), `hidden by ${selector.trim()}`);
    }
  }
  assert.match(css, /\.destination-credentials-card > \.destination-url-hidden-note \{[^}]*display: block/);
  const {context, byId} = harness();
  context.renderWebhookTransportSection(webhook('standard', [], {message_style: 'modern'}));
  const note = byId('destination-url-hidden-note');
  assert.equal(note.className, 'destination-url-hidden-note');
  assert.match(note.textContent, /hidden for security\. Nothing is missing and no action is needed/);
});
