import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// PR #729 WebUI follow-up: the owner's card shows a generic webhook's custom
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
    'webhookTransportWarningText', 'webhookTransportCardParts', 'webhookTransportTextarea',
    'renderWebhookTransportSection', 'webhookTransportSaveParts',
  ]) vm.runInContext(sourceOf(appSource, name), context);
  return {context, form, byId};
}

const LEGACY = {
  message_style: 'modern', method: 'PUT', headers: {'X-Team': 'ops'},
  body_template: {text: '${title}'}, timeout_seconds: 7, sign_hmac: true,
};
const webhook = (state, warnings = [], settings = LEGACY) => ({
  id: 'w1', output_type: 'webhook', settings, webhook_transport: {state, warnings},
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
  assert.match(text, /Saving this destination turns all of them on: method, headers, body template, timeout and signing\./);
  assert.match(text, /Add a signing key or switch signing off, then save\./);
  assert.equal(section.querySelector('[data-transport-field="method"]').value, 'PUT');
  assert.equal(section.querySelector('[data-transport-field="timeout_seconds"]').value, '7');
  assert.equal(section.querySelector('[data-transport-field="sign_hmac"]').checked, true);
  assert.deepEqual(JSON.parse(section.querySelector('[data-transport-field="headers"]').value), {'X-Team': 'ops'});
  // The hidden-URL note sits next to the credentials.
  assert.match(byId('destination-url-hidden-note').textContent, /hidden for security\. Nothing is missing and no action is needed/);

  // The owner adds a key (the actionable hint) and saves.
  section.querySelector('[data-transport-field="hmac_secret"]').value = 'throwaway-test-signing-key';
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
  assert.match(body, /previewMetadata\.delivered_as === "discord"/);
  assert.match(body, /Delivered as a native Discord message/);
  assert.match(body, /previewMetadata\.error/);
});
