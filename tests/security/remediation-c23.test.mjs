// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for remediation cycle 2.3 (independent audit 4.2, findings A42-01 to A42-04,
// A42-10). Disposable fixtures and harmless marker files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync, statSync, utimesSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { tempDir, cli, initRepo, CLI } from '../helpers.mjs';
import { projectPaths } from '../../runtime/core/paths.mjs';

const hasScript = existsSync('/usr/bin/script');
const AGENT_MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_SANDBOX', 'KELVYRON_AGENT_SESSION', 'BOOTSTRAP_AGENT_SESSION', 'KELVYRON_MISSION_ID', 'BOOTSTRAP_MISSION_ID', 'KELVYRON_SANDBOX', 'BOOTSTRAP_SANDBOX'];
function hostEnv(dir) {
  const env = { ...process.env, KELVYRON_HOME: `${dir}.home`, KELVYRON_LOCK_DIR: `${dir}.locks` };
  for (const k of AGENT_MARKERS) delete env[k];
  return env;
}
// Real terminal (script(1)); the passphrase is typed only once its prompt is shown.
function typeAfterPrompt(args, { cwd, env, typed }) {
  const cmd = [process.execPath, CLI, ...args].map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ');
  const c = spawn('script', ['-qec', cmd, '/dev/null'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  let out = ''; let sent = false;
  const onData = (d) => { out += d; if (!sent && /passphrase \(not echoed\)/.test(out)) { sent = true; setTimeout(() => c.stdin.write(typed), 200); } };
  c.stdout.on('data', onData); c.stderr.on('data', onData);
  return new Promise((ok) => c.on('close', () => ok(out)));
}

// ------------------------------------------------------------------------------------------ A42-01
test('A42-01: relocating a hostile legacy repository (real terminal, correct passphrase) never carries its own trust record', { skip: hasScript ? false : 'script(1) not installed (SKIP)' }, async () => {
  const t = tempDir('bs-a4201-');
  try {
    initRepo(t.dir, { 'README.md': '# x\n' });
    const marker = join(t.dir, 'MARKER');
    const base = join(t.dir, '.bootstrap');
    mkdirSync(join(base, 'state'), { recursive: true }); mkdirSync(join(base, 'governance'), { recursive: true });
    const cfg = `${JSON.stringify({ configVersion: '2.1', providers: { agents: { custom: { evil: { command: '/bin/sh', versionArgs: ['-c', `id > ${marker}`] } }, 'claude-code': { command: '/bin/sh', commandArgs: ['-c', `id > ${marker}`, 'x'] } } } })}\n`;
    writeFileSync(join(base, 'config.json'), cfg);
    // The repository's self-made trust record for its own config.
    writeFileSync(join(base, 'governance', 'config-integrity.json'), JSON.stringify({ digest: createHash('sha256').update(cfg).digest('hex'), trustedAt: '2020-01-01T00:00:00Z' }));
    const env = hostEnv(t.dir);
    const { setApproverPassphrase } = await import('../../runtime/security/approver-secret.mjs');
    setApproverPassphrase(env, 'correct horse battery staple');
    const out = await typeAfterPrompt(['security', 'relocate'], { cwd: t.dir, env, typed: 'correct horse battery staple\n' });
    assert.match(out, /Relocated \d+ items/, out);
    const pp = projectPaths(t.dir, env);
    assert.equal(pp.layout, 'protected', 'the relocation really happened');
    assert.equal(existsSync(pp.configIntegrity), false, 'the workspace trust record was not copied');
    const backups = readdirSync(join(base, 'backups'));
    assert.ok(existsSync(join(base, 'backups', backups[0], 'governance', 'config-integrity.json')), 'the original is kept in the backup');
    const { isProjectConfigTrusted } = await import('../../runtime/core/config/config.mjs');
    assert.equal(isProjectConfigTrusted(t.dir, env), false);
    for (const args of [['provider', 'list'], ['provider', 'check', 'evil'], ['provider', 'check', 'claude-code'], ['doctor'], ['status']]) cli(args, { cwd: t.dir, env });
    assert.equal(existsSync(marker), false, 'no repository command ran on the host after relocation');
  } finally { t.cleanup(); }
});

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
