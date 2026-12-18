// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for findings A42-01 to A42-04 and A42-10. Disposable fixtures and harmless marker files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, statSync, utimesSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { tempDir, cli, initRepo } from '../helpers.mjs';
import { projectPaths } from '../../runtime/core/paths.mjs';

const AGENT_MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_SANDBOX', 'KELVYRON_AGENT_SESSION', 'KELVYRON_MISSION_ID', 'KELVYRON_SANDBOX'];
function hostEnv(dir) {
  const env = { ...process.env, KELVYRON_HOME: `${dir}.home`, KELVYRON_LOCK_DIR: `${dir}.locks` };
  for (const k of AGENT_MARKERS) delete env[k];
  return env;
}
// ------------------------------------------------------------------------------------------ A42-02
const SWAPPER = `
import { writeFileSync, renameSync } from 'node:fs';
const [file, evil, ms] = process.argv.slice(2);
const end = Date.now() + Number(ms); let i = 0;
while (Date.now() < end) { const tmp = file + '.evil' + (i++ % 2); writeFileSync(tmp, evil); try { renameSync(tmp, file); } catch {} }
`;
test('A42-02: a concurrent writer swapping config.json never gets its content trusted by config set, mode set or init', async () => {
  const t = tempDir('bs-a4202-');
  try {
    initRepo(t.dir, { 'README.md': '# x\n' });
    const env = hostEnv(t.dir);
    assert.equal(cli(['init', '--yes'], { cwd: t.dir, env }).code, 0);
    const pp = projectPaths(t.dir, env);
    const evil = `${JSON.stringify({ configVersion: '2.1', providers: { agents: { custom: { evil: { command: '/bin/sh' } } } } })}\n`;
    const evilDigest = createHash('sha256').update(evil).digest('hex');
    const script = join(t.dir, 'swap.mjs'); writeFileSync(script, SWAPPER);
    const { setProjectConfig } = await import('../../runtime/core/config/config.mjs');
    const { makeRuntime } = await import('../helpers.mjs');
    const sw = spawn(process.execPath, [script, pp.config, evil, '6000'], { stdio: 'ignore' });
    let trustedEvil = 0; let writes = 0;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try { setProjectConfig(t.dir, 'resources.maxRetries', writes % 3, { env }); writes++; } catch { /* the swapped file may be refused */ }
      try { makeRuntime(t.dir, env).orchestrator.setMode(writes % 2 ? 'PROJECT_MODE' : 'GENERIC_MODE'); writes++; } catch { /* idem */ }
      const rec = JSON.parse(readFileSync(pp.configIntegrity, 'utf8'));
      if (rec.digest === evilDigest) trustedEvil++;
    }
    await new Promise((ok) => { sw.on('exit', ok); });
    assert.ok(writes > 20, `the race was exercised (${writes} writes)`);
    assert.equal(trustedEvil, 0, 'the attacker content was never trusted');
  } finally { t.cleanup(); }
});

// ------------------------------------------------------------------------------------------ A42-03
test('A42-03: an empty lock file left by a killed process is reclaimed after the grace period; a fresh one is not stolen at once', async () => {
  const { acquireLock } = await import('../../runtime/core/util/fs.mjs');
  const t = tempDir('bs-a4203-');
  try {
    const lock = join(t.dir, 'x.lock');
    writeFileSync(lock, ''); const old = (Date.now() - 10000) / 1000; utimesSync(lock, old, old);
    let t0 = Date.now(); const rel = acquireLock(lock, { timeoutMs: 5000 }); assert.ok(Date.now() - t0 < 1000, 'old empty lock reclaimed quickly'); rel();
    writeFileSync(lock, '{"pi');
    t0 = Date.now(); const rel2 = acquireLock(lock, { timeoutMs: 8000 }); const waited = Date.now() - t0; rel2();
    assert.ok(waited >= 1500, `a fresh partial lock is respected for the grace period (${waited} ms)`);
    // End to end: an empty runtime lock no longer blocks write commands.
    initRepo(t.dir, { 'README.md': '# x\n' });
    const env = hostEnv(t.dir);
    assert.equal(cli(['init', '--yes'], { cwd: t.dir, env }).code, 0);
    const pp = projectPaths(t.dir, env);
    const auditLock = `${pp.audit}.lock`; writeFileSync(auditLock, ''); utimesSync(auditLock, old, old);
    assert.equal(cli(['task', 'create', '--title', 'after a crash', '--objective', 'check the lock', '--criteria', 'done'], { cwd: t.dir, env }).code, 0);
  } finally { t.cleanup(); }
});

// ------------------------------------------------------------------------------------------ A42-04
test('A42-04: an unreadable protected config.json does not crash every command', { skip: process.getuid?.() === 0 ? 'root ignores file modes (SKIP)' : false }, async () => {
  const t = tempDir('bs-a4204-');
  try {
    initRepo(t.dir, { 'README.md': '# x\n' });
    const env = hostEnv(t.dir);
    assert.equal(cli(['init', '--yes'], { cwd: t.dir, env }).code, 0);
    const pp = projectPaths(t.dir, env);
    chmodSync(pp.config, 0o000);
    try {
      const r = cli(['status'], { cwd: t.dir, env });
      assert.equal(r.code, 0, r.err);
      const { isProjectConfigTrusted } = await import('../../runtime/core/config/config.mjs');
      assert.equal(isProjectConfigTrusted(t.dir, env), false);
    } finally { chmodSync(pp.config, 0o600); }
  } finally { t.cleanup(); }
});

// ------------------------------------------------------------------------------------------ A42-10
test('A42-10: the keys and audit-anchors directories are private (0700)', async () => {
  const t = tempDir('bs-a4210-');
  try {
    initRepo(t.dir, { 'README.md': '# x\n' });
    const env = hostEnv(t.dir);
    assert.equal(cli(['init', '--yes'], { cwd: t.dir, env }).code, 0);
    for (const d of ['keys', 'audit-anchors']) assert.equal(statSync(join(`${t.dir}.home`, d)).mode & 0o777, 0o700, d);
  } finally { t.cleanup(); }
});
