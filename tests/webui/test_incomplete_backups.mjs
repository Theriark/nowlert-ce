import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// Test Engineer P-5: a backup folder that no longer validates (half removed
// by a failed delete, or damaged) is listed as "Incomplete" with a Delete
// action only (no restore, mirror or download), so an administrator can
// remove it after a reload.

const appSource = readFileSync(new URL('../../src/webui/app.js', import.meta.url), 'utf8');

function sourceOf(name) {
  const start = appSource.indexOf(`\nfunction ${name}(`) + 1;
  assert.ok(start > 0, `function ${name} not found`);
  return appSource.slice(start, appSource.indexOf('\n}\n', start) + 3);
}

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.textContent = '';
    this.className = '';
    this.hidden = false;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  append(...nodes) { for (const node of nodes) if (node) this.children.push(node); }
  replaceChildren(...nodes) { this.children = nodes.filter(Boolean); }
  querySelector() { return null; }
  descendants() { return this.children.flatMap((child) => [child, ...(child.descendants ? child.descendants() : [])]); }
  text() { return [this.textContent, ...this.children.map((child) => (child.text ? child.text() : String(child.textContent || '')))].join(' '); }
}

function element(tag, options = {}, children = []) {
  const node = new FakeNode(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = String(options.text);
  for (const [name, value] of Object.entries(options.attributes || {})) node.setAttribute(name, value);
  for (const [name, value] of Object.entries(options.dataset || {})) node.dataset[name] = String(value);
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof FakeNode ? child : Object.assign(new FakeNode('#text'), {textContent: String(child)}));
  }
  return node;
}

function render(state) {
  const body = new FakeNode('tbody');
  const context = vm.createContext({
    state,
    element,
    byId: (id) => (id === 'backup-recovery-table' ? body : null),
    badge: (text, className = '') => element('span', {className: `badge ${className}`.trim(), text}),
    t: (text, ...values) => values.reduce((out, value, index) => out.replace(`{${index}}`, value), text),
    formatTime: (value) => `time:${value}`,
    formatBytes: (value) => `${value} B`,
    formatNumber: (value) => String(value),
    backupSvgIcon: () => element('svg'),
    document: {createTextNode: (text) => Object.assign(new FakeNode('#text'), {textContent: text})},
  });
  for (const name of ['backupIconAction', 'backupSnapshotDetail', 'renderBackupRecoveryTable']) {
    vm.runInContext(sourceOf(name), context);
  }
  context.renderBackupRecoveryTable();
  return body;
}

const actionsOf = (row) => row.descendants().filter((node) => node.dataset.action).map((node) => node.dataset.action);

test('an incomplete backup is listed with a Delete action only', () => {
  const body = render({
    showAllBackups: false,
    backups: [{id: 'state-20261204T000000Z-aaaaaaaa', created_at: 1, size_bytes: 10, config_included: true, secret_files: 1, schema_version: 19}],
    incompleteBackups: [{id: 'state-20261204T010000Z-bbbbbbbb', created_at: 2}],
  });
  const [good, incomplete] = body.children;
  assert.deepEqual(actionsOf(good), ['restore-backup', 'delete-backup']);
  assert.equal(incomplete.dataset.incompleteBackup, 'state-20261204T010000Z-bbbbbbbb');
  assert.deepEqual(actionsOf(incomplete), ['delete-backup']);
  assert.match(incomplete.text(), /Incomplete/);
  assert.match(incomplete.text(), /It cannot be restored\. Delete it to remove what is left\./);
});

test('only incomplete backups: no "no snapshots" placeholder', () => {
  const body = render({showAllBackups: false, backups: [], incompleteBackups: [{id: 'state-20261204T010000Z-bbbbbbbb', created_at: 2}]});
  assert.equal(body.children.length, 1);
  assert.doesNotMatch(body.text(), /No local recovery snapshots yet\./);
});

test('the delete action also drops the row from the incomplete list', () => {
  const start = appSource.indexOf('} else if (action === "delete-backup") {');
  const block = appSource.slice(start, appSource.indexOf('} else if', start + 10));
  assert.match(block, /state\.incompleteBackups = \(state\.incompleteBackups \|\| \[\]\)\.filter/);
});
