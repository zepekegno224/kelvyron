// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for remediation cycle 2.7 (independent audit 4.6: A46-01 to A46-08).
// Disposable fixtures only; every "outside" file lives in the test's own temp directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, linkSync, symlinkSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { tempDir, bareEnv, makeRuntime, grantAll, initRepo, REPO } from '../helpers.mjs';
import { Installer } from '../../installer/installer.mjs';
import { rollback } from '../../installer/rollback.mjs';
import { backupFile } from '../../installer/backup.mjs';
import { rollbackMigration } from '../../installer/migration/migration.mjs';
import { createLockFile, reapStaleLock, restoreClaimed } from '../../runtime/core/util/fs.mjs';
import { loadSigningKey, readKeyFile } from '../../runtime/security/authorization-store.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const mkfifo = (p) => assert.equal(spawnSync('mkfifo', [p]).status, 0);
function runBounded(code, env = {}) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: REPO, env: { ...process.env, ...env }, timeout: 10000, encoding: 'utf8' });
  assert.notEqual(r.signal, 'SIGTERM', `blocked: ${r.stderr}`);
  return r;
}
async function project(prefix) {
  const t = tempDir(prefix);
  const ws = join(t.dir, 'ws'); mkdirSync(ws);
  initRepo(ws, { 'README.md': '# x\n' });
  const env = bareEnv(ws);
  const rt = makeRuntime(ws, env);
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  return { t, ws, env, rt };
}

test('A46-02: migration rollback refuses traversal ids and files outside the migration set', async () => {
  const { t, ws, rt } = await project('c27-mig-');
  try {
    const outside = join(t.dir, 'outside.txt'); writeFileSync(outside, 'original');
    assert.throws(() => rollbackMigration(rt, '../../x'), /invalid identifier/);
    for (const base of [rt.paths.backups, rt.paths.workspaceBackups]) {
      const bdir = join(base, 'evil'); mkdirSync(join(bdir, '..', 'pl'), { recursive: true }); mkdirSync(bdir, { recursive: true });
      writeFileSync(join(bdir, 'backup.json'), JSON.stringify({ files: ['../outside.txt', '.bootstrap/config.json'], stateCheckpoint: null }));
      writeFileSync(join(bdir, '..', 'outside.txt'), 'ATTACKER CONTENT');
      rt.approvals.request({ action: 'migration.apply', target: `workspace:${ws}:rollback` }); grantAll(rt);
      assert.throws(() => rollbackMigration(rt, 'evil'), /outside the migration set/);
      assert.equal(readFileSync(outside, 'utf8'), 'original');
    }
  } finally { t.cleanup(); }
});

test('A46-01: uninstall and rollback never touch files outside the project from a manifest', async () => {
  const { t, ws, rt } = await project('c27-uninst-');
  try {
    const outside = join(t.dir, 'victim.txt'); writeFileSync(outside, 'keep me');
    const outsideMd = join(t.dir, 'victim.md'); const md = 'mine\n<!-- BEGIN BOOTSTRAP ORCHESTRATOR (managed block) -->\nx\n<!-- END BOOTSTRAP ORCHESTRATOR -->\n';
    writeFileSync(outsideMd, md);
    const files = [
      { path: '../victim.txt', strategy: 'create', sha256: sha('keep me'), backup: null },
      { path: '../victim.md', strategy: 'append-block', sha256: 'x', backup: null },
      { path: 'x.md', strategy: 'create', sha256: sha('a'), backup: '../../victim.txt' },
    ];
    // A manifest left in the workspace by an older version (or planted by the repository).
    writeFileSync(rt.paths.workspaceInstallManifest, JSON.stringify({ bootstrapVersion: '2.1.0', installedAt: 'x', files }));
    rt.approvals.request({ action: 'install.uninstall', target: `workspace:${ws}` }); grantAll(rt);
    // Since cycle 2.8 (A47-02) a workspace manifest is not trusted for uninstall at all.
    assert.throws(() => new Installer(rt).uninstall(), /not trusted for uninstall/);
    assert.equal(readFileSync(outside, 'utf8'), 'keep me');
    assert.equal(readFileSync(outsideMd, 'utf8'), md, 'an outside file is never rewritten');
    // The same entries in the protected manifest are still confined, entry by entry.
    writeFileSync(rt.paths.installManifest, JSON.stringify({ bootstrapVersion: '2.1.0', installedAt: 'x', files }));
    rt.approvals.request({ action: 'install.uninstall', target: `workspace:${ws}` }); grantAll(rt);
    const u = new Installer(rt).uninstall();
    assert.equal(readFileSync(outside, 'utf8'), 'keep me');
    assert.equal(readFileSync(outsideMd, 'utf8'), md);
    assert.ok(u.skipped.some((s) => /leaves|refused/.test(s.reason)));
    const r = rollback(ws, { files }, { backupsRoot: rt.paths.backups });
    assert.equal(readFileSync(outside, 'utf8'), 'keep me');
    assert.equal(r.restored.length, 0);
    // The protected manifest and backups are outside the workspace.
    assert.ok(!rt.paths.installManifest.startsWith(`${ws}/`) && !rt.paths.backups.startsWith(`${ws}/`));
  } finally { t.cleanup(); }
});

test('A46-03: status, workflow list, install inspect and uninstall do not block on FIFOs', async () => {
  const { t, ws, env, rt } = await project('c27-fifo-');
  try {
    mkfifo(join(ws, 'package.json'));
    mkdirSync(join(ws, '.bootstrap', 'workflows'), { recursive: true }); mkfifo(join(ws, '.bootstrap', 'workflows', 'w.json'));
    mkfifo(rt.paths.workspaceInstallManifest);
    for (const args of [['status'], ['workflow', 'list'], ['install', '--mode', 'inspect']]) {
      const r = spawnSync(process.execPath, [join(REPO, 'runtime', 'cli', 'index.mjs'), ...args], { cwd: ws, env, timeout: 15000, encoding: 'utf8' });
      assert.notEqual(r.signal, 'SIGTERM', `${args.join(' ')} blocked`);
    }
    // uninstall reads workspace files through the bounded reader (mutant K13).
    const m = join(ws, 'CLAUDE.md'); mkfifo(m);
    writeFileSync(rt.paths.installManifest, JSON.stringify({ bootstrapVersion: '2.1.0', installedAt: 'x', files: [{ path: 'CLAUDE.md', strategy: 'append-block', sha256: 'x', backup: null }] }));
    const r = runBounded(`
      import { makeRuntime, grantAll } from './tests/helpers.mjs'; import { Installer } from './installer/installer.mjs';
      const rt = makeRuntime(${JSON.stringify(ws)}, process.env);
      rt.approvals.request({ action: 'install.uninstall', target: 'workspace:${ws}' }); grantAll(rt);
      console.log(JSON.stringify(new Installer(rt).uninstall().skipped));`, env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /not a regular file/);
  } finally { t.cleanup(); }
});

test('A46-03: backups read through the bounded reader (mutant K12)', () => {
  const t = tempDir('c27-bk-');
  try {
    const f = join(t.dir, 'pipe'); mkfifo(f);
    const r = runBounded(`import { backupFile } from './installer/backup.mjs'; try { backupFile(${JSON.stringify(t.dir)}, ${JSON.stringify(join(t.dir, 'b'))}, ${JSON.stringify(f)}); } catch (e) { console.log(e.code); }`);
    assert.equal(r.stdout.trim(), 'VALIDATION');
  } finally { t.cleanup(); }
});

test('A46-04: a symlinked keys directory and unsafe key files are refused', () => {
  const t = tempDir('c27-keys-');
  try {
    const home = join(t.dir, 'home'); mkdirSync(home);
    const target = join(t.dir, 'elsewhere'); mkdirSync(target);
    const script = join(target, 'run.sh'); writeFileSync(script, '#!/bin/sh\n'); chmodSync(script, 0o755);
    symlinkSync(target, join(home, 'keys'));
    assert.throws(() => loadSigningKey(home), /not a directory owned by this user/);
    assert.equal(readdirSync(target).length, 1, 'no key created in the link target');
    // Mode check (mutant K14) and single-link check (mutant K15).
    const h2 = join(t.dir, 'h2'); loadSigningKey(h2);
    const key = join(h2, 'keys', 'approval.key');
    chmodSync(key, 0o640);
    assert.throws(() => readKeyFile(key), /private regular file/, 'a group-readable key is never used as is');
    chmodSync(key, 0o600);
    linkSync(key, join(t.dir, 'second-link'));
    assert.throws(() => loadSigningKey(h2), /private regular file/);
  } finally { t.cleanup(); }
});

test('A46-04: a FIFO approver record does not block the approver check', () => {
  const t = tempDir('c27-appr-');
  try {
    const home = join(t.dir, 'home'); mkdirSync(join(home, 'keys'), { recursive: true, mode: 0o700 });
    mkfifo(join(home, 'keys', 'approver.json'));
    const r = runBounded(`import { isApproverConfigured } from './runtime/security/approver-secret.mjs'; console.log(isApproverConfigured({ BOOTSTRAP_HOME: ${JSON.stringify(home)} }));`);
    assert.equal(r.stdout.trim(), 'false');
  } finally { t.cleanup(); }
});

test('A46-08: stale guards are removed only by claim, and a moved fresh lock is kept (mutants K01, K08)', () => {
  const t = tempDir('c27-guard-');
  try {
    // K01: a live reaper's guard must survive another reaper's stale-guard pass.
    const lock = join(t.dir, 'a.lock'); const guard = `${lock}.reap`;
    const live = { pid: process.pid, at: 5, nonce: 'live' };
    createLockFile(guard, live);
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 13, token: 'dead', at: 1 }));
    reapStaleLock(lock, { pid: 2 ** 22 + 13, token: 'dead', at: 1 });
    assert.equal(JSON.parse(readFileSync(guard, 'utf8')).nonce, 'live');
    // K08: when the name was retaken, the claimed file is kept aside, never destroyed.
    const name = join(t.dir, 'b.lock.reap'); const claimed = `${name}.x.claim`;
    writeFileSync(claimed, JSON.stringify({ nonce: 'claimed' })); writeFileSync(name, JSON.stringify({ nonce: 'newer' }));
    assert.equal(restoreClaimed(claimed, name), 'orphaned');
    assert.equal(JSON.parse(readFileSync(name, 'utf8')).nonce, 'newer');
    const orphan = readdirSync(t.dir).find((n) => n.endsWith('.orphan'));
    assert.ok(orphan && JSON.parse(readFileSync(join(t.dir, orphan), 'utf8')).nonce === 'claimed');
  } finally { t.cleanup(); }
});

test('A46-06: temp files of dead lock creators are swept', () => {
  const t = tempDir('c27-sweep-');
  try {
    const lock = join(t.dir, 'c.lock');
    const dead = `${lock}.${2 ** 22 + 17}.abcdef.new`; writeFileSync(dead, '{}');
    const mine = `${lock}.${process.pid}.abcdef.new`; writeFileSync(mine, '{}');
    createLockFile(lock, { pid: process.pid });
    assert.equal(existsSync(dead), false);
    assert.equal(existsSync(mine), true, 'a live creator keeps its temp file');
  } finally { t.cleanup(); }
});

test('A46-04 follow-up: concurrent first starts create exactly one signing key, used by all', async () => {
  const t = tempDir('c27-keyrace-');
  try {
    for (let round = 0; round < 5; round++) {
      const home = join(t.dir, `h${round}`);
      const code = `import { loadSigningKey } from './runtime/security/authorization-store.mjs'; console.log(loadSigningKey(${JSON.stringify(home)}).toString('hex'));`;
      const { spawn } = await import('node:child_process');
      const outs = await Promise.all(Array.from({ length: 8 }, () => new Promise((ok) => {
        const p = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: REPO });
        let o = '', e = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { e += d; });
        p.on('close', (c) => ok({ c, o: o.trim(), e }));
      })));
      assert.ok(outs.every((x) => x.c === 0), outs.map((x) => x.e).join('\n'));
      assert.equal(new Set(outs.map((x) => x.o)).size, 1, 'every process uses the same key');
    }
  } finally { t.cleanup(); }
});
