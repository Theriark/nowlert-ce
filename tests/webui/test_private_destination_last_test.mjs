import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// PR #725 L-1b: an administrator sees another account's private destination
// as a metadata-only card. After their Send test and a reload, that card must
// show the stored result (the same "Last test passed/failed" badge and detail
// as an owner's card) and be drawn again when the result changes, with
// nothing of the destination's address or settings.

const read = name => readFileSync(new URL(`../../src/webui/${name}`, import.meta.url), 'utf8');
const cleanupSource = read('acceptance_cleanup.js');
const appSource = read('app.js');

function sourceOf(text, signature, indent = '') {
  const start = text.indexOf(`${indent}function ${signature}(`);
  assert.notEqual(start, -1, `function ${signature} not found`);
  const end = text.indexOf(`\n${indent}}`, start);
  return text.slice(start, end + indent.length + 2);
}

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.textContent = '';
    this.className = '';
    this.title = '';
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }
  remove() {
    if (!this.parentNode) return;
    const siblings = this.parentNode.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
  descendants() {
    return this.children.flatMap(child => [child, ...child.descendants()]);
  }
  querySelectorAll(selector) {
    const name = selector.replace(/^\./, '');
    return this.descendants().filter(node => node.className.split(/\s+/).includes(name));
  }
  text() {
    return [this.textContent, this.title, ...this.children.map(child => child.text())].join(' ');
  }
}

function element(tag, options = {}, children = []) {
  const item = new FakeNode(tag);
  if (options.className) item.className = options.className;
  if (options.text !== undefined) item.textContent = String(options.text);
  if (options.title) item.title = options.title;
  for (const [name, value] of Object.entries(options.dataset || {})) item.dataset[name] = String(value);
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined) continue;
    item.append(child instanceof FakeNode ? child : Object.assign(new FakeNode('#text'), {textContent: String(child)}));
  }
  return item;
}

function harness() {
  const list = new FakeNode('div');
  list.className = 'destination-list';
  const context = vm.createContext({
    JSON, Number, Array, String,
    document: {getElementById: id => (id === 'destination-list' ? list : null)},
    element,
    badge: (text, className = '') => element('span', {className: `badge ${className}`, text}),
    t: (text, ...values) => values.reduce((out, value, index) => out.replace(`{${index}}`, value), text),
    outputIcon: () => element('img'),
    friendlyName: value => String(value),
    outputTypeName: value => String(value),
    // The failure detail text is the safe message, as the real helper shows it.
    destinationTestDetail: result => String(result.safe_error || `HTTP ${result.response_status}`),
    state: {destinationTestResults: {}},
  });
  vm.runInContext(sourceOf(appSource, 'destinationTestResult'), context);
  vm.runInContext(sourceOf(cleanupSource, 'privateDestinationSignature', '  '), context);
  vm.runInContext(sourceOf(cleanupSource, 'appendPrivateDestinationMetadata', '  '), context);
  return {list, context};
}

const PRIVATE = {
  id: 'dest-private-1',
  owner_user_id: 'user-1',
  owner_username: 'private-owner',
  name: 'Owner private webhook',
  output_type: 'webhook',
  enabled: true,
  shared: false,
  metadata_only: true,
  last_test_at: 1_764_763_200,
  last_test_outcome: 'failed',
  last_test_response_status: 404,
  last_test_error_code: 'upstream_rejected',
  last_test_safe_error: 'destination returned HTTP 404',
};

test('the private card shows the stored last test result after a reload', () => {
  const {list, context} = harness();

  context.appendPrivateDestinationMetadata([PRIVATE]);

  const [card] = list.querySelectorAll('.acceptance-private-destination');
  assert.ok(card, 'the private card is drawn');
  const [resultBadge] = card.querySelectorAll('.badge').filter(node => node.dataset.testResult);
  assert.equal(resultBadge.textContent, 'Last test failed');
  assert.equal(resultBadge.dataset.testResult, 'failed');
  assert.match(resultBadge.title, /HTTP 404/);
  const [detail] = card.querySelectorAll('.destination-test-detail');
  assert.equal(detail.textContent, 'destination returned HTTP 404');
});

test('the private card is drawn again when the stored result changes', () => {
  const {list, context} = harness();
  context.appendPrivateDestinationMetadata([PRIVATE]);
  const first = list.querySelectorAll('.acceptance-private-destination')[0];

  context.appendPrivateDestinationMetadata([PRIVATE]);
  assert.equal(list.querySelectorAll('.acceptance-private-destination')[0], first, 'unchanged data keeps the card');

  const passed = {
    ...PRIVATE,
    last_test_at: PRIVATE.last_test_at + 60,
    last_test_outcome: 'success',
    last_test_response_status: 204,
    last_test_error_code: null,
    last_test_safe_error: null,
  };
  assert.notEqual(
    context.privateDestinationSignature([passed]),
    context.privateDestinationSignature([PRIVATE]),
  );
  context.appendPrivateDestinationMetadata([passed]);

  const [card] = list.querySelectorAll('.acceptance-private-destination');
  assert.notEqual(card, first, 'a changed result redraws the card');
  const [resultBadge] = card.querySelectorAll('.badge').filter(node => node.dataset.testResult);
  assert.equal(resultBadge.textContent, 'Last test passed');
  assert.equal(card.querySelectorAll('.destination-test-detail').length, 0);
});

test('an untested private card has no result badge', () => {
  const {list, context} = harness();
  context.appendPrivateDestinationMetadata([{
    ...PRIVATE, last_test_at: null, last_test_outcome: null,
    last_test_response_status: null, last_test_error_code: null, last_test_safe_error: null,
  }]);
  const [card] = list.querySelectorAll('.acceptance-private-destination');
  assert.equal(card.querySelectorAll('.badge').filter(node => node.dataset.testResult).length, 0);
});

test('the private card shows nothing of the address or settings', () => {
  const {list, context} = harness();
  context.appendPrivateDestinationMetadata([{
    ...PRIVATE,
    // Fields an attacker might hope to see; the card must ignore them.
    settings: {headers: {'X-Tenant': 'tenant-value'}, base_url: 'https://internal.example'},
    secret_configured: true,
    url: 'https://hooks.example.com/secret-path',
  }]);
  const text = list.text();
  for (const leaked of ['tenant-value', 'X-Tenant', 'internal.example', 'hooks.example.com', 'secret-path', 'https://']) {
    assert.ok(!text.includes(leaked), `card text must not contain ${leaked}`);
  }
});
