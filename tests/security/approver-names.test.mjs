// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Names of the separate approver identity: kelvyron-approver (group kelvyron-approval, unit
// kelvyron-approverd.service), whatever else exists on the host. The scripts only run in --dry-run
// with a temp prefix: nothing is executed as root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { REPO } from '../helpers.mjs';
import { approverInstallation, approverLayout, APPROVER_NAMES } from '../../runtime/security/approver-names.mjs';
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

test('the installation: always the kelvyron names, whatever other folders exist', () => {
  for (const dirs of [[], ['etc/other-approver', 'opt/other-approver', 'var/lib/other-approver']]) {
    withPrefix(dirs, (root) => {
      const l = approverInstallation({ root });
      assert.equal(l.user, 'kelvyron-approver'); assert.equal(l.group, 'kelvyron-approval'); assert.equal(l.unit, 'kelvyron-approverd.service');
      assert.equal(l.publicKeyFile, join(root, 'etc', 'kelvyron-approver', 'approver.pub'));
      assert.equal(l.socket, '/run/kelvyron-approver/approverd.sock');
      assert.equal(l.setPassphrase, `sudo -u kelvyron-approver ${join(root, 'opt/kelvyron-approver/bin/node')} ${join(root, 'opt/kelvyron-approver/runtime/cli/approverd.mjs')} set-passphrase --home ${join(root, 'var/lib/kelvyron-approver')}`);
    });
  }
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

test('install script: the installation is named kelvyron; no other names can be chosen', () => {
  withPrefix([], (prefix) => {
    const r = script(INSTALL, prefix, '--node', process.execPath);
    assert.equal(r.status, 0, r.stderr);
    for (const s of ['User=kelvyron-approver', 'Group=kelvyron-approval', 'RuntimeDirectory=kelvyron-approver', '/opt/kelvyron-approver/bin/node', 'kelvyron-approverd.service', '--socket /run/kelvyron-approver/approverd.sock', `${prefix}/etc/kelvyron-approver/approver.pub`, 'sudo -u kelvyron-approver']) assert.ok(r.stdout.includes(s), `missing: ${s}`);
    noRealAction(r.stdout);
    assert.deepEqual(readdirSync(prefix), [], 'dry-run created files');
  });
  withPrefix([], (prefix) => {
    for (const [f, args] of [[INSTALL, ['--node', process.execPath]], [UNINSTALL, []]]) {
      const r = script(f, prefix, ...args, '--names', 'other');
      assert.equal(r.status, 2, f); assert.match(r.stderr, /unknown option: --names/);
    }
  });
});

test('uninstall script: removes the kelvyron installation', () => {
  withPrefix(['etc/kelvyron-approver', 'opt/kelvyron-approver', 'etc/systemd/system'], (prefix) => {
    writeFileSync(join(prefix, 'etc/systemd/system/kelvyron-approverd.service'), '[Unit]\n');
    const r = script(UNINSTALL, prefix, '--purge');
    assert.equal(r.status, 0, r.stderr);
    for (const s of ['systemctl disable --now kelvyron-approverd.service', `rm -rf ${prefix}/etc/kelvyron-approver`, `rm -rf ${prefix}/opt/kelvyron-approver`]) assert.ok(r.stdout.includes(s), `missing: ${s}`);
    noRealAction(r.stdout);
  });
  withPrefix([], (prefix) => {
    const r = script(UNINSTALL, prefix);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /kelvyron-approverd\.service/);
  });
});
