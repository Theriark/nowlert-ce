import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// A backup folder that no longer validates (half removed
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
  getAttribute(name) { return this.attributes[name] ?? null; }
  get classList() {
    return {add: (...names) => { this.className = [this.className, ...names].filter(Boolean).join(' '); }};
  }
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
  const status = new FakeNode('p');
  const nodes = {'backup-recovery-table': body, 'backup-view-all-status': status};
  const context = vm.createContext({
    state,
    element,
    byId: (id) => nodes[id] || null,
    badge: (text, className = '') => element('span', {className: `badge ${className}`.trim(), text}),
    t: (text, ...values) => values.reduce((out, value, index) => out.replace(`{${index}}`, value), text),
    tPlural: (key, count, ...values) => key.split('|')[Number(count) === 1 ? 0 : 1].trim().replace(/\{(\d+)\}/g, (whole, slot) => String(values[slot] ?? whole)),
    countText: (key, count) => key.split('|')[Number(count) === 1 ? 0 : 1].trim().replace('{0}', String(Number(count || 0))),
    formatTime: (value) => `time:${value}`,
    formatBytes: (value) => `${value} B`,
    formatNumber: (value) => String(value),
    backupSvgIcon: () => element('svg'),
    document: {createTextNode: (text) => Object.assign(new FakeNode('#text'), {textContent: text})},
  });
  for (const name of ['backupIconAction', 'backupRowAction', 'backupSnapshotDetail', 'backupTypeLabel', 'renderBackupRecoveryTable']) {
    vm.runInContext(sourceOf(name), context);
  }
  context.renderBackupRecoveryTable();
  body.status = status;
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


// --- Layout of the incomplete backup notices ------------------------------

const VERIFIED = (index) => ({id: `state-20261204T00000${index}Z-aaaaaaa${index}`, created_at: 10 + index, size_bytes: 10, config_included: true, secret_files: 1, schema_version: 19});
const INCOMPLETE = {id: 'state-20261204T010000Z-bbbbbbbb', created_at: 2};

test('the incomplete row uses the warning dot', () => {
  const [incomplete] = render({showAllBackups: false, backups: [], incompleteBackups: [INCOMPLETE]}).children;
  const [dot] = incomplete.descendants().filter((node) => String(node.className).includes('backup-row-dot'));
  assert.equal(dot.className, 'backup-row-dot warning');
});

test('Delete sits in the same slot as on verified rows (an invisible Restore keeps the place)', () => {
  const [good, incomplete] = render({showAllBackups: false, backups: [VERIFIED(1)], incompleteBackups: [INCOMPLETE]}).children;
  const buttons = (row) => row.descendants().filter((node) => node.tagName === 'BUTTON');
  const [placeholder, remove] = buttons(incomplete);
  assert.equal(buttons(good).length, 2);
  assert.equal(buttons(incomplete).length, 2, 'two buttons, the first invisible');
  assert.match(placeholder.className, /backup-action-placeholder/);
  assert.equal(placeholder.dataset.action, undefined, 'the placeholder does nothing');
  assert.equal(placeholder.getAttribute('aria-hidden'), 'true');
  assert.equal(placeholder.getAttribute('tabindex'), '-1');
  assert.equal(remove.dataset.action, 'delete-backup');
  assert.equal(buttons(good)[1].dataset.action, 'delete-backup');
});

// With no verified row to line up with, the
// invisible Restore only left a wide gap left of Delete.
test('only incomplete backups: Delete has no invisible Restore before it', () => {
  const [incomplete] = render({showAllBackups: false, backups: [], incompleteBackups: [INCOMPLETE]}).children;
  const buttons = incomplete.descendants().filter((node) => node.tagName === 'BUTTON');
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].dataset.action, 'delete-backup');
  assert.doesNotMatch(buttons[0].className, /backup-action-placeholder/);
});

test('each Delete and Restore button names its snapshot for screen readers', () => {
  const [good, incomplete] = render({showAllBackups: false, backups: [VERIFIED(1)], incompleteBackups: [INCOMPLETE]}).children;
  const labels = (row) => row.descendants().filter((node) => node.dataset.action).map((node) => node.getAttribute('aria-label'));
  assert.deepEqual(labels(good), ['Restore snapshot time:11', 'Delete snapshot time:11']);
  assert.deepEqual(labels(incomplete), ['Delete incomplete snapshot time:2']);
  // The tooltip says the same, also when only the icon shows (701-1180 px).
  const titles = (row) => row.descendants().filter((node) => node.dataset.action).map((node) => node.title);
  assert.deepEqual(titles(good), labels(good));
  assert.deepEqual(titles(incomplete), labels(incomplete));
});

test('the counter mentions incomplete rows, also under View all', () => {
  const backups = [1, 2, 3, 4, 5, 6].map(VERIFIED);
  const latest = render({showAllBackups: false, backups, incompleteBackups: [INCOMPLETE]});
  assert.equal(latest.children.length, 5, '4 verified + the incomplete one');
  assert.match(latest.status.text(), /4 of 6 snapshots shown \+1 incomplete/);
  const all = render({showAllBackups: true, backups, incompleteBackups: [INCOMPLETE]});
  assert.equal(all.children.length, 7);
  assert.match(all.status.text(), /6 of 6 snapshots shown \+1 incomplete/);
  const none = render({showAllBackups: false, backups, incompleteBackups: []});
  assert.doesNotMatch(none.status.text(), /incomplete/);
});

test('Health warns while an incomplete or damaged snapshot exists', () => {
  const context = vm.createContext({
    t: (text, ...values) => values.reduce((out, value, index) => out.replace(`{${index}}`, value), text),
    tPlural: (key, count, ...values) => key.split('|')[Number(count) === 1 ? 0 : 1].trim().replace(/\{(\d+)\}/g, (whole, slot) => String(values[slot] ?? whole)),
    countText: (key, count) => key.split('|')[Number(count) === 1 ? 0 : 1].trim().replace('{0}', String(Number(count || 0))),
    formatNumber: (value) => String(value),
    state: {incompleteBackups: [INCOMPLETE], backupTargets: [], externalBackupErrors: []},
  });
  vm.runInContext(sourceOf('backupSystemHealth'), context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.backupSystemHealth())), {label: 'Attention', note: '1 incomplete or damaged snapshot', healthy: false});
  context.state.incompleteBackups = [];
  // No backup destination enabled: only local snapshots protect the
  // installation, which is never reported as healthy.
  assert.deepEqual(JSON.parse(JSON.stringify(context.backupSystemHealth())), {label: 'Local only', note: 'No external destinations enabled', healthy: false, noDestination: true});
  context.state.backupTargets = [{id: 'nas', enabled: true, last_test_outcome: 'success'}];
  assert.equal(context.backupSystemHealth().healthy, true);
});

test('the Delete dialog has its own line for an incomplete snapshot', () => {
  const start = appSource.indexOf('} else if (action === "delete-backup") {');
  const block = appSource.slice(start, appSource.indexOf('} else if', start + 10));
  assert.match(block, /incompleteSnapshot/);
  assert.match(block, /This removes what is left of this incomplete or damaged snapshot\./);
  assert.match(block, /It cannot be restored after deletion\./, 'verified snapshots keep the general line');
});

// --- Shield colour and toast ----------------------------------------

test('the health shield turns amber with Attention and back to green', () => {
  const classes = new Set(['backup-summary-icon', 'success']);
  const icon = {classList: {toggle: (name, on) => (on ? classes.add(name) : classes.delete(name))}};
  const health = {textContent: '', closest: () => ({querySelector: () => icon})};
  const plain = () => ({textContent: '', classList: {toggle() {}}});
  const nodes = {'backup-summary-health': health};
  const context = vm.createContext({
    t: (text, ...values) => values.reduce((out, value, index) => out.replace(`{${index}}`, value), text),
    tPlural: (key, count, ...values) => key.split('|')[Number(count) === 1 ? 0 : 1].trim().replace(/\{(\d+)\}/g, (whole, slot) => String(values[slot] ?? whole)),
    countText: (key, count) => key.split('|')[Number(count) === 1 ? 0 : 1].trim().replace('{0}', String(Number(count || 0))),
    formatNumber: (value) => String(value),
    formatTime: (value) => String(value),
    isAdmin: () => true,
    byId: (id) => nodes[id] || (nodes[id] = plain()),
    backupScheduleSummary: () => ({count: '0', detail: ''}),
    state: {backupTargets: [], backups: [], externalBackups: [], externalBackupErrors: [], incompleteBackups: [INCOMPLETE]},
  });
  vm.runInContext(sourceOf('backupSystemHealth'), context);
  vm.runInContext(sourceOf('renderBackupOverview'), context);
  context.renderBackupOverview();
  assert.equal(health.textContent, 'Attention');
  assert.ok(!classes.has('success') && classes.has('warning'), 'amber on Attention');
  context.state.incompleteBackups = [];
  context.state.backupTargets = [{id: 'nas', type: 'nfs', enabled: true, last_test_outcome: 'success'}];
  context.renderBackupOverview();
  assert.ok(classes.has('success') && !classes.has('warning'), 'green when healthy');
});

test('deleting an incomplete snapshot says so in the toast', () => {
  const start = appSource.indexOf('} else if (action === "delete-backup") {');
  const block = appSource.slice(start, appSource.indexOf('} else if', start + 10));
  assert.match(block, /toast\(incompleteSnapshot \? t\("Incomplete snapshot deleted\."\) : t\("Recovery snapshot deleted\."\)\)/);
});
