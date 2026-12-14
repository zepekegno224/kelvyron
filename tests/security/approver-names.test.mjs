// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Names of the separate approver identity after the rename. A new installation is kelvyron-approver
// (group kelvyron-approval, unit kelvyron-approverd.service); an installation made before the rename
// keeps its bootstrap names, so its account and private key are never moved; both present is refused
// by the scripts unless the human names the one meant. The scripts only run in --dry-run with a temp
// prefix: nothing is executed as root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { REPO } from '../helpers.mjs';
import { approverInstallation, approverLayout, APPROVER_NAMES, LEGACY_APPROVER_NAMES } from '../../runtime/security/approver-names.mjs';
import { RemoteApprover } from '../../runtime/security/approver-client.mjs';
import { APPROVER_INSTALL_STEPS } from '../../runtime/api/web-layer.mjs';

const INSTALL = join(REPO, 'scripts', 'install-approver-identity.sh');
const UNINSTALL = join(REPO, 'scripts', 'uninstall-approver-identity.sh');

function withPrefix(dirs, fn) {
  const prefix = mkdtempSync(join('/tmp', 'kv-apn-'));
  try {
    for (const d of dirs) mkdirSync(join(prefix, d), { recursive: true });
    return fn(prefix);
  } finally { rmSync(prefix, { recursive: true, force: true }); }
}
const script = (file, prefix, ...args) => spawnSync('bash', [file, '--dry-run', '--client-user', 'bs-test-nobody', ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, KELVYRON_APPROVER_PREFIX: prefix } });
const noRealAction = (out) => { for (const line of out.split('\n')) if (/^(\+|\[dry-run\])/.test(line)) assert.ok(line.startsWith('[dry-run]'), `real action in dry-run: ${line}`); };

test('the installation in use: kelvyron when none or both exist, bootstrap when only the former one does', () => {
  withPrefix([], (root) => {
    const none = approverInstallation({ root });
    assert.equal(none.user, 'kelvyron-approver'); assert.equal(none.group, 'kelvyron-approval'); assert.equal(none.legacy, false);
    assert.equal(none.publicKeyFile, join(root, 'etc', 'kelvyron-approver', 'approver.pub'));
    assert.equal(none.socket, '/run/kelvyron-approver/approverd.sock');
    assert.equal(none.setPassphrase, `sudo -u kelvyron-approver ${join(root, 'opt/kelvyron-approver/bin/node')} ${join(root, 'opt/kelvyron-approver/runtime/cli/approverd.mjs')} set-passphrase --home ${join(root, 'var/lib/kelvyron-approver')}`);
  });
  // Any one trace of the former installation (unit, copy of the runtime, key, home) is enough.
  for (const trace of ['etc/bootstrap-approver', 'opt/bootstrap-approver', 'var/lib/bootstrap-approver', 'etc/systemd/system/bootstrap-approverd.service']) {
    withPrefix([trace], (root) => {
      const l = approverInstallation({ root });
      assert.equal(l.user, 'bootstrap-approver', trace); assert.equal(l.group, 'bootstrap-approval'); assert.equal(l.legacy, true);
      assert.equal(l.socket, '/run/bootstrap-approver/approverd.sock'); assert.equal(l.unit, 'bootstrap-approverd.service');
      assert.equal(l.publicKeyFile, join(root, 'etc', 'bootstrap-approver', 'approver.pub'));
    });
  }
  withPrefix(['etc/bootstrap-approver', 'etc/kelvyron-approver'], (root) => assert.equal(approverInstallation({ root }).user, 'kelvyron-approver'));
  assert.equal(approverLayout(LEGACY_APPROVER_NAMES).home, '/var/lib/bootstrap-approver');
  assert.equal(approverLayout(APPROVER_NAMES).home, '/var/lib/kelvyron-approver');
});

test('the runtime, the web UI steps and the installer use the installation present on this host', () => {
  const host = approverInstallation();
  const r = new RemoteApprover({ insecureAllowSameUid: true });
  assert.equal(r.socket, host.socket); assert.equal(r.publicKeyFile, host.publicKeyFile);
  const explicit = new RemoteApprover({ socket: '/x/s.sock', publicKeyFile: '/x/k.pub', insecureAllowSameUid: true });
  assert.equal(explicit.socket, '/x/s.sock'); assert.equal(explicit.publicKeyFile, '/x/k.pub');
  assert.ok(APPROVER_INSTALL_STEPS.includes(host.setPassphrase), 'the passphrase step names the installed daemon');
  assert.ok(APPROVER_INSTALL_STEPS.some((s) => s.includes(`group ${host.group}`)));
  const u = spawnSync(process.execPath, [join(REPO, 'runtime', 'cli', 'approverd.mjs')], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(u.status, 2); assert.match(u.stderr, /^usage: kelvyron-approverd /);
});

test('install script: a new installation is named kelvyron; one from before the rename keeps its names', () => {
  withPrefix([], (prefix) => {
    const r = script(INSTALL, prefix, '--node', process.execPath);
    assert.equal(r.status, 0, r.stderr);
    for (const s of ['User=kelvyron-approver', 'Group=kelvyron-approval', 'RuntimeDirectory=kelvyron-approver', '/opt/kelvyron-approver/bin/node', 'kelvyron-approverd.service', '--socket /run/kelvyron-approver/approverd.sock', `${prefix}/etc/kelvyron-approver/approver.pub`, 'sudo -u kelvyron-approver']) assert.ok(r.stdout.includes(s), `missing: ${s}`);
    assert.doesNotMatch(r.stdout, /bootstrap-approver|bootstrap-approval/);
    noRealAction(r.stdout);
    assert.deepEqual(readdirSync(prefix), [], 'dry-run created files');
  });
  withPrefix(['etc/bootstrap-approver'], (prefix) => {
    const r = script(INSTALL, prefix, '--node', process.execPath);
    assert.equal(r.status, 0, r.stderr);
    for (const s of ['User=bootstrap-approver', 'Group=bootstrap-approval', 'RuntimeDirectory=bootstrap-approver', '/opt/bootstrap-approver/bin/node', 'systemctl enable bootstrap-approverd.service', '--socket /run/bootstrap-approver/approverd.sock']) assert.ok(r.stdout.includes(s), `missing: ${s}`);
    assert.match(r.stdout, /installed before the rename: its names are kept/);
    assert.doesNotMatch(r.stdout, /kelvyron-approver|kelvyron-approval/);
    noRealAction(r.stdout);
  });
});

test('install and uninstall scripts: both installations present is refused unless --names says which one', () => {
  withPrefix(['etc/bootstrap-approver', 'opt/kelvyron-approver'], (prefix) => {
    for (const [f, args] of [[INSTALL, ['--node', process.execPath]], [UNINSTALL, []]]) {
      const r = script(f, prefix, ...args);
      assert.equal(r.status, 2, `${f}: ${r.stdout}`); assert.match(r.stderr, /both .*bootstrap-approver.* and .*kelvyron-approver.*--names/);
    }
    const k = script(INSTALL, prefix, '--node', process.execPath, '--names', 'kelvyron');
    assert.equal(k.status, 0, k.stderr); assert.ok(k.stdout.includes('User=kelvyron-approver'));
    const b = script(UNINSTALL, prefix, '--names', 'bootstrap');
    assert.equal(b.status, 0, b.stderr); assert.ok(b.stdout.includes(`rm -rf ${prefix}/etc/bootstrap-approver`)); assert.doesNotMatch(b.stdout, /rm -rf \S*kelvyron-approver/);
    noRealAction(b.stdout);
    const bad = script(INSTALL, prefix, '--node', process.execPath, '--names', 'other');
    assert.equal(bad.status, 2); assert.match(bad.stderr, /--names/);
  });
});

test('uninstall script: removes the installation present, under its own names', () => {
  withPrefix(['etc/bootstrap-approver', 'opt/bootstrap-approver', 'etc/systemd/system'], (prefix) => {
    writeFileSync(join(prefix, 'etc/systemd/system/bootstrap-approverd.service'), '[Unit]\n');
    const r = script(UNINSTALL, prefix, '--purge');
    assert.equal(r.status, 0, r.stderr);
    for (const s of ['systemctl disable --now bootstrap-approverd.service', `rm -rf ${prefix}/etc/bootstrap-approver`, `rm -rf ${prefix}/opt/bootstrap-approver`]) assert.ok(r.stdout.includes(s), `missing: ${s}`);
    assert.doesNotMatch(r.stdout, /kelvyron-approver|kelvyron-approval/);
    noRealAction(r.stdout);
  });
  withPrefix([], (prefix) => {
    const r = script(UNINSTALL, prefix);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /kelvyron-approverd\.service/);
  });
});
