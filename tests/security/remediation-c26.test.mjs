// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for remediation cycle 2.6 (independent audit 4.5: A45-01 to A45-05).
// Each test targets an externally observable property and was checked against the vulnerable
// behavior it guards (see docs/security.md, Cycle 2.6). Disposable fixtures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, statSync, chmodSync, symlinkSync, linkSync, existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tempDir, REPO } from '../helpers.mjs';
import { readRegularFile, createLockFile, removeLockIf } from '../../runtime/core/util/fs.mjs';
import { loadSigningKey } from '../../runtime/security/authorization-store.mjs';
import { projectPaths } from '../../runtime/core/paths.mjs';

const mkfifo = (p) => assert.equal(spawnSync('mkfifo', [p]).status, 0);
// Runs a snippet in a child with a hard timeout, so a regression that blocks fails instead of hanging.
function runBounded(code, env = {}) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: REPO, env: { ...process.env, ...env }, timeout: 8000, encoding: 'utf8' });
  assert.notEqual(r.signal, 'SIGTERM', `blocked: ${r.stderr}`);
  return r;
}

test('A45-01: migration preview does not block on FIFO CLAUDE.md, config or tasks.json', () => {
  const t = tempDir('c26-mig');
  try {
    mkfifo(join(t.dir, 'CLAUDE.md'));
    let r = runBounded(`import { planMigration } from './installer/migration/migration.mjs'; console.log(JSON.stringify(planMigration(${JSON.stringify(t.dir)})));`);
    assert.equal(r.status, 0, r.stderr);
    const t2 = tempDir('c26-mig2'); mkdirSync(join(t2.dir, '.bootstrap'));
    writeFileSync(join(t2.dir, '.bootstrap', 'config.json'), JSON.stringify({ configVersion: '2.0' }));
    mkfifo(join(t2.dir, '.bootstrap', 'tasks.json'));
    r = runBounded(`import { planMigration } from './installer/migration/migration.mjs'; try { planMigration(${JSON.stringify(t2.dir)}); console.log('ok'); } catch (e) { console.log(e.code); }`);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /VALIDATION|ok/);
    t2.cleanup();
  } finally { t.cleanup(); }
});

test('A45-02: the size cap is enforced while reading, not only on the reported size', () => {
  // /proc files report size 0 but have content: a check on fstat size alone lets them through.
  const r = readRegularFile('/proc/self/maps', { maxBytes: 16 });
  assert.ok(r.tooLarge && !r.buf, 'content beyond the cap must be refused');
  const t = tempDir('c26-cap');
  try { writeFileSync(join(t.dir, 'f'), 'x'.repeat(16)); assert.equal(readRegularFile(join(t.dir, 'f'), { maxBytes: 16 }).buf.length, 16); } finally { t.cleanup(); }
});

test('A45-03: key permission repair never follows links nor touches foreign files', () => {
  const t = tempDir('c26-keys');
  try {
    const home = join(t.dir, 'home');
    loadSigningKey(home);
    const outside = join(t.dir, 'outside'); mkdirSync(outside); chmodSync(outside, 0o755);
    symlinkSync(outside, join(home, 'projects'));
    const victim = join(t.dir, 'victim.txt'); writeFileSync(victim, 'x'); chmodSync(victim, 0o644);
    linkSync(victim, join(home, 'keys', 'extra.key'));
    const victim2 = join(t.dir, 'victim2.txt'); writeFileSync(victim2, 'y'); chmodSync(victim2, 0o644);
    symlinkSync(victim2, join(home, 'keys', 'linked.key'));
    loadSigningKey(home);
    assert.equal(statSync(outside).mode & 0o777, 0o755, 'symlink target directory unchanged');
    assert.equal(statSync(victim).mode & 0o777, 0o644, 'hard-linked foreign file unchanged');
    assert.equal(statSync(victim2).mode & 0o777, 0o644, 'symlinked foreign file unchanged');
    // A signing key that is a symbolic link is refused instead of being followed.
    const home2 = join(t.dir, 'home2'); mkdirSync(join(home2, 'keys'), { recursive: true });
    const real = join(t.dir, 'real.key'); writeFileSync(real, 'ab'.repeat(32), { mode: 0o600 });
    symlinkSync(real, join(home2, 'keys', 'approval.key'));
    assert.throws(() => loadSigningKey(home2), /not a regular file|cannot be opened safely|INTEGRITY/);
  } finally { t.cleanup(); }
});

test('A45-04: a reaper never deletes a lock that changed after its observation', () => {
  const t = tempDir('c26-lock');
  try {
    const lock = join(t.dir, 'x.lock');
    const stale = { pid: 2 ** 22 + 11, token: 'dead', at: 1 };
    createLockFile(lock, { pid: process.pid, token: 'fresh', at: 2 });
    assert.equal(removeLockIf(lock, stale), false);
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, 'fresh');
  } finally { t.cleanup(); }
});

test('A45-05: a FIFO trust record makes the config untrusted without blocking', () => {
  const t = tempDir('c26-trust');
  try {
    const env = { BOOTSTRAP_HOME: `${t.dir}.home` };
    mkdirSync(join(t.dir, '.bootstrap'), { recursive: true });
    writeFileSync(join(t.dir, '.bootstrap', 'config.json'), '{}');
    const pp = projectPaths(t.dir, env);
    mkdirSync(join(pp.configIntegrity, '..'), { recursive: true });
    mkfifo(pp.configIntegrity);
    const r = runBounded(`import { readProjectConfigOnce } from './runtime/core/config/config.mjs'; console.log(readProjectConfigOnce(${JSON.stringify(t.dir)}, process.env).trusted);`, env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'false');
  } finally { t.cleanup(); }
});
