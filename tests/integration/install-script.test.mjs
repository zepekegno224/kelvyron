// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// scripts/install.mjs (user-level installer): never overwrites what it did not write, merges the
// global config with a backup, is idempotent, and uninstalls only its own files. Runs in a temp HOME
// with systemctl disabled (KELVYRON_INSTALL_NO_SYSTEMCTL=1): no real service, no real ~/.bootstrap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { approverInstallation } from '../../runtime/security/approver-names.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(REPO, 'scripts', 'install.mjs');
const PORT = String(20000 + (process.pid % 20000));

function setup(config, extraEnv = {}) {
  const home = mkdtempSync(join(tmpdir(), 'bs-install-'));
  mkdirSync(join(home, '.bootstrap'), { recursive: true });
  if (config !== undefined) writeFileSync(join(home, '.bootstrap', 'config.json'), config);
  mkdirSync(join(home, 'proj'));
  const env = { HOME: home, PATH: process.env.PATH, USER: 'tester', KELVYRON_HOME: join(home, '.bootstrap'), XDG_CONFIG_HOME: join(home, '.config'), KELVYRON_INSTALL_NO_SYSTEMCTL: '1', TMPDIR: process.env.TMPDIR || '/tmp', ...extraEnv };
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8', timeout: 120000 });
  return { home, env, run, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}
const backups = (home) => readdirSync(join(home, '.bootstrap')).filter((n) => n.startsWith('config.json.bak-'));

test('installer: install merges the config with a backup, writes launcher and unit, and is idempotent', () => {
  const t = setup(JSON.stringify({ configVersion: '2.1', custom: { keep: 1 }, providers: { agents: { default: 'codex' } } }));
  try {
    const r = t.run('--yes', '--no-build', '--project', join(t.home, 'proj'), '--port', PORT);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const cfg = JSON.parse(readFileSync(join(t.home, '.bootstrap', 'config.json'), 'utf8'));
    assert.deepEqual(cfg.custom, { keep: 1 }); assert.equal(cfg.providers.agents.default, 'codex', 'an existing choice is kept');
    assert.equal(cfg.security.web.allowInProcessDecisions, true);
    assert.equal(statSync(join(t.home, '.bootstrap', 'config.json')).mode & 0o777, 0o600);
    assert.equal(backups(t.home).length, 1);
    const launcher = readFileSync(join(t.home, '.local', 'bin', 'kelvyron'), 'utf8');
    assert.match(launcher, /Installed by KELVYRON/); assert.ok(launcher.includes(join(REPO, 'runtime', 'cli', 'index.mjs')));
    const v = spawnSync(join(t.home, '.local', 'bin', 'kelvyron'), ['version'], { env: t.env, encoding: 'utf8' });
    assert.equal(v.stdout.trim(), 'kelvyron 0.1.0');
    // The same CLI under its former name.
    const alias = spawnSync(join(t.home, '.local', 'bin', 'bootstrap'), ['version'], { env: t.env, encoding: 'utf8' });
    assert.equal(alias.stdout.trim(), 'kelvyron 0.1.0');
    const unit = readFileSync(join(t.home, '.config', 'systemd', 'user', 'kelvyron-web.service'), 'utf8');
    assert.match(unit, new RegExp(`^WorkingDirectory=${join(t.home, 'proj')}$`, 'm')); assert.match(unit, new RegExp(`serve --port ${PORT}$`, 'm')); assert.match(unit, /^Restart=on-failure$/m);
    assert.ok(existsSync(join(t.home, 'proj', '.kelvyron')), 'project initialized');
    // Second run: nothing changes, no new backup.
    const r2 = t.run('--yes', '--no-build', '--project', join(t.home, 'proj'), '--port', PORT);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(r2.stdout, /nothing to change/);
    assert.equal(backups(t.home).length, 1);
  } finally { t.cleanup(); }
});

test('installer: what it installed before the rename (bootstrap-web.service, launchers with the former marker) is replaced; what someone else wrote is not', () => {
  const t = setup();
  try {
    const OLD = '# Installed by Bootstrap Orchestrator scripts/install.mjs';
    const units = join(t.home, '.config', 'systemd', 'user'); mkdirSync(units, { recursive: true });
    writeFileSync(join(units, 'bootstrap-web.service'), `${OLD}\n[Unit]\nDescription=old\n`);
    mkdirSync(join(t.home, '.local', 'bin'), { recursive: true });
    writeFileSync(join(t.home, '.local', 'bin', 'bootstrap'), `#!/bin/sh\n${OLD}\nexec old "$@"\n`);
    const r = t.run('--yes', '--no-build', '--port', PORT);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /stopped and removed bootstrap-web\.service/);
    assert.ok(!existsSync(join(units, 'bootstrap-web.service')), 'the former service is gone');
    assert.match(readFileSync(join(units, 'kelvyron-web.service'), 'utf8'), /^# Installed by KELVYRON scripts\/install\.mjs$/m);
    const alias = readFileSync(join(t.home, '.local', 'bin', 'bootstrap'), 'utf8');
    assert.match(alias, /Installed by KELVYRON/); assert.ok(alias.includes(join(REPO, 'runtime', 'cli', 'index.mjs')), 'the former launcher is updated');
    // A unit under the former name that this installer did not write is never touched.
    writeFileSync(join(units, 'bootstrap-web.service'), '[Unit]\nDescription=mine\n');
    const r2 = t.run('--yes', '--no-build', '--port', PORT);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.equal(readFileSync(join(units, 'bootstrap-web.service'), 'utf8'), '[Unit]\nDescription=mine\n');
    assert.match(r2.stdout, /bootstrap-web\.service: not written by this installer; left untouched/);
    // Uninstall removes what it wrote under either name, and only that.
    const u = t.run('--uninstall');
    assert.equal(u.status, 0, u.stdout + u.stderr);
    assert.ok(!existsSync(join(units, 'kelvyron-web.service')));
    assert.ok(existsSync(join(units, 'bootstrap-web.service')), 'a foreign unit stays');
  } finally { t.cleanup(); }
});

test('installer: without --project the service has no project of its own and serves every registered one', () => {
  const t = setup();
  try {
    const r = t.run('--yes', '--no-build', '--port', PORT);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const unit = readFileSync(join(t.home, '.config', 'systemd', 'user', 'kelvyron-web.service'), 'utf8');
    assert.match(unit, new RegExp(`^WorkingDirectory=${t.home}$`, 'm'));
    assert.match(unit, new RegExp(`serve --port ${PORT} --no-project$`, 'm'));
    assert.match(r.stdout, /serves every registered project/);
    assert.equal(statSync(join(t.home, '.bootstrap', 'server')).mode & 0o777, 0o700, 'its own folder, private');
    assert.ok(!existsSync(join(t.home, 'proj', '.kelvyron')), 'no project initialized for it');
  } finally { t.cleanup(); }
});

test('installer: on macOS it says first what will not work (agent missions, the service) and sets up the rest', () => {
  const t = setup(undefined, { KELVYRON_INSTALL_PLATFORM: 'darwin' });
  try {
    const r = t.run('--yes', '--no-build', '--port', PORT);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.indexOf('0. System') < r.stdout.indexOf('1. Prerequisites'), 'the system comes first');
    assert.match(r.stdout, /macOS: partly supported/);
    assert.match(r.stdout, /agent missions \(they need the bubblewrap sandbox, Linux only; they are refused/);
    assert.match(r.stdout, /no service on macOS: start it by hand: kelvyron serve --no-project/);
    assert.doesNotMatch(r.stdout, /Install the "bubblewrap" package|Codex nested sandbox/);
    assert.ok(existsSync(join(t.home, '.local', 'bin', 'kelvyron')), 'the command is installed');
    assert.ok(existsSync(join(t.home, '.local', 'bin', 'bootstrap')), 'and its former name');
    assert.ok(!existsSync(join(t.home, '.config', 'systemd', 'user', 'kelvyron-web.service')), 'no systemd unit');
  } finally { t.cleanup(); }
});

test('installer: on Windows outside WSL2 it stops before changing anything and points to WSL2', () => {
  const t = setup(JSON.stringify({ configVersion: '2.1', custom: { keep: 1 } }), { KELVYRON_INSTALL_PLATFORM: 'win32' });
  try {
    const before = readFileSync(join(t.home, '.bootstrap', 'config.json'), 'utf8');
    const r = t.run('--yes', '--no-build', '--port', PORT);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /Windows: not supported: install inside WSL2/);
    assert.match(r.stdout, /Nothing was installed/);
    assert.doesNotMatch(r.stdout, /1\. Prerequisites/);
    assert.equal(readFileSync(join(t.home, '.bootstrap', 'config.json'), 'utf8'), before);
    assert.equal(backups(t.home).length, 0);
    assert.ok(!existsSync(join(t.home, '.local', 'bin', 'bootstrap')));
    assert.ok(!existsSync(join(t.home, '.local', 'bin', 'kelvyron')));
  } finally { t.cleanup(); }
});

test('installer: --check changes nothing; invalid config and foreign files are never touched', () => {
  const t = setup('{ not json');
  try {
    mkdirSync(join(t.home, '.local', 'bin'), { recursive: true });
    writeFileSync(join(t.home, '.local', 'bin', 'bootstrap'), '#!/bin/sh\necho mine\n');
    writeFileSync(join(t.home, '.local', 'bin', 'kelvyron'), '#!/bin/sh\necho theirs\n');
    const c = t.run('--check', '--project', join(t.home, 'proj'));
    assert.equal(c.status, 1, 'the check reports the problems'); assert.match(c.stdout, /not valid JSON/);
    assert.ok(!existsSync(join(t.home, '.config')), '--check wrote nothing');
    const r = t.run('--yes', '--no-build', '--project', join(t.home, 'proj'));
    assert.equal(r.status, 1, 'problems are reported with a non-zero exit');
    assert.match(r.stdout, /not valid JSON/); assert.match(r.stdout, /not written by this installer/);
    assert.equal(readFileSync(join(t.home, '.bootstrap', 'config.json'), 'utf8'), '{ not json');
    assert.equal(readFileSync(join(t.home, '.local', 'bin', 'bootstrap'), 'utf8'), '#!/bin/sh\necho mine\n');
    assert.equal(readFileSync(join(t.home, '.local', 'bin', 'kelvyron'), 'utf8'), '#!/bin/sh\necho theirs\n');
    assert.equal(backups(t.home).length, 0);
  } finally { t.cleanup(); }
});

test('installer: daemon mode is only configured when the daemon is installed; uninstall keeps the data', () => {
  // An existing global config: the installer writes one only when something changes (which depends on
  // the agent CLIs present on this machine), and uninstall must keep it either way.
  const t = setup(JSON.stringify({ configVersion: '1', custom: { keep: 1 } }));
  try {
    const r = t.run('--yes', '--no-build', '--approver', 'daemon', '--project', join(t.home, 'proj'), '--port', PORT);
    if (!existsSync(approverInstallation().publicKeyFile)) {
      assert.match(r.stdout, /approval daemon not installed/);
      const cfg = JSON.parse(readFileSync(join(t.home, '.bootstrap', 'config.json'), 'utf8'));
      assert.notEqual(cfg.security?.approver?.mode, 'daemon', 'never points at a daemon that does not exist');
    }
    const u = t.run('--uninstall');
    assert.equal(u.status, 0, u.stdout + u.stderr);
    assert.ok(!existsSync(join(t.home, '.local', 'bin', 'bootstrap')));
    assert.ok(!existsSync(join(t.home, '.local', 'bin', 'kelvyron')));
    assert.ok(!existsSync(join(t.home, '.config', 'systemd', 'user', 'kelvyron-web.service')));
    assert.deepEqual(JSON.parse(readFileSync(join(t.home, '.bootstrap', 'config.json'), 'utf8')).custom, { keep: 1 }, 'global config kept');
    assert.ok(existsSync(join(t.home, 'proj', '.kelvyron')), 'project kept');
  } finally { t.cleanup(); }
});

test('installer: refuses to install from inside an agent session', () => {
  const t = setup(undefined);
  try {
    const r = spawnSync(process.execPath, [SCRIPT, '--yes', '--no-build'], { env: { ...t.env, CLAUDECODE: '1' }, encoding: 'utf8' });
    assert.equal(r.status, 2); assert.match(r.stderr, /not inside an agent session/);
    assert.ok(!existsSync(join(t.home, '.local')));
  } finally { t.cleanup(); }
});
