import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {ENGLISH_I18N, ENGLISH_I18N_SOURCE} from "./english_t.mjs";

const source = readFileSync(new URL('../../src/webui/app.js', import.meta.url), 'utf8');
function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  return source.slice(source.slice(start - 6, start) === 'async ' ? start - 6 : start, end + 2);
}

for (const type of ['nfs', 'smb']) {
  test(`editing a legacy ${type} destination retains its mounted path`, () => {
    const controls = new Map();
    const byId = id => {
      if (!controls.has(id)) controls.set(id, {reset() {}, showModal() {}});
      return controls.get(id);
    };
    const context = {...ENGLISH_I18N, byId, clearError() {}, state: {backupTargets: [
      {id: 'nas', type, name: 'Archive', enabled: true, local_path: '/nowlert/backup-mounts/nas'},
    ]}};
    vm.runInNewContext(`${functionSource('openBackupTarget')}\nopenBackupTarget('nas');`, context);
    assert.equal(byId('backup-target-local-path').value, '/nowlert/backup-mounts/nas');
  });
}

test('saving a host-mounted destination sends only its identity and mounted path', async () => {
  let saved, message;
  const values = {'backup-target-id': 'nas', 'backup-target-type': 'smb', 'backup-target-name': ' Archive ', 'backup-target-local-path': ' /nowlert/backup-mounts/nas '};
  const context = {...ENGLISH_I18N, 
    byId: id => ({value: values[id] ?? '', checked: true, close() {}}), clearError() {},
    request: async (path, options) => { saved = {path, ...options}; },
    loadWorkspace: async () => {}, state: {}, toast: text => { message = text; },
    showError: (_id, error) => { throw error; },
  };
  vm.runInNewContext(functionSource('saveBackupTarget'), context);
  await context.saveBackupTarget({preventDefault() {}});
  assert.equal(saved.path, '/backup-targets/nas');
  assert.deepEqual(JSON.parse(JSON.stringify(saved.body)), {
    name: 'Archive', type: 'smb', local_path: '/nowlert/backup-mounts/nas', enabled: true,
  });
  assert.equal(message, 'Backup destination updated.');
});

test('destination table reports a missing host mount even after a successful test', () => {
  const rows = [];
  const context = {...ENGLISH_I18N, 
    byId: () => ({replaceChildren() {}, append: item => rows.push(item)}),
    state: {backupTargets: [{id: 'nas', name: 'Archive', type: 'nfs', enabled: true, mounted: false, local_path: '/nowlert/backup-mounts/nas', last_test_outcome: 'success'}]},
    element: (tag, props = {}, children = []) => ({tag, ...props, children}),
    badge: (text, style) => ({text, style}), backupIconAction() {}, backupRowAction() {}, backupTargetLastTest() {}, renderBackupOverview() {},

    backupTargetTypeLabel: (type) => String(type).toUpperCase(),
  };
  vm.runInNewContext(`${functionSource('backupTargetLocation')}\n${functionSource('renderBackupTargets')}\nrenderBackupTargets();`, context);
  assert.equal(rows[0].children[3].children.text, '/nowlert/backup-mounts/nas');
  assert.equal(rows[0].children[4].children.text, 'Mount unavailable');
});

// Backup path shows the NFS export or the SMB share as entered, not the
// hashed mount point under the state directory (that stays in the tooltip).
test('the backup path is the NFS export or SMB share, with the mount point in the tooltip', () => {
  const context = {...ENGLISH_I18N};
  vm.runInNewContext(functionSource('backupTargetLocation'), context);
  const mount = '/nowlert/state/mounts/3f0c2b8e9a41d7c65e2b0f1a9d8c7b6a5e4f3d21';
  assert.equal(context.backupTargetLocation({type: 'nfs', remote_path: '/volume1/nowlert', local_path: mount}), '/volume1/nowlert');
  assert.equal(context.backupTargetLocation({type: 'smb', share_name: 'backups', remote_path: 'nowlert/2026', local_path: mount}), '/backups/nowlert/2026');
  assert.equal(context.backupTargetLocation({type: 'smb', share_name: '/backups/', remote_path: '', local_path: mount}), '/backups');
  assert.equal(context.backupTargetLocation({type: 'local', local_path: '/data/backups'}), '/data/backups');
  // A legacy host-mounted destination without its share details keeps its path.
  assert.equal(context.backupTargetLocation({type: 'nfs', local_path: '/nowlert/backup-mounts/nas'}), '/nowlert/backup-mounts/nas');
  const rows = [];
  const render = {...ENGLISH_I18N,
    byId: () => ({replaceChildren() {}, append: item => rows.push(item)}),
    state: {backupTargets: [{id: 'nas', name: 'Archive', type: 'smb', enabled: true, mounted: true, share_name: 'backups', remote_path: 'nowlert', local_path: mount, last_test_outcome: 'success'}]},
    element: (tag, props = {}, children = []) => ({tag, ...props, children}),
    badge: (text, style) => ({text, style}), backupIconAction() {}, backupRowAction() {}, backupTargetLastTest() {}, renderBackupOverview() {},
    backupTargetTypeLabel: (type) => String(type).toUpperCase(),
  };
  vm.runInNewContext(`${functionSource('backupTargetLocation')}\n${functionSource('renderBackupTargets')}\nrenderBackupTargets();`, render);
  assert.equal(rows[0].children[3].children.text, '/backups/nowlert');
  assert.equal(rows[0].children[3].children.title, `/backups/nowlert · ${mount}`);
});
