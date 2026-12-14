// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for remediation cycle 2.4 (independent audit 4.3, findings A43-01 to A43-05).
// Disposable fixtures, harmless markers, local processes only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, chmodSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tempDir, cli, initRepo, REPO } from '../helpers.mjs';
import { projectPaths } from '../../runtime/core/paths.mjs';

const bwrap = existsSync(process.env.KELVYRON_BWRAP || '/usr/bin/bwrap');
const AGENT_MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_SANDBOX', 'KELVYRON_AGENT_SESSION', 'BOOTSTRAP_AGENT_SESSION', 'KELVYRON_MISSION_ID', 'BOOTSTRAP_MISSION_ID', 'KELVYRON_SANDBOX', 'BOOTSTRAP_SANDBOX'];
function hostEnv(dir) {
  const env = { ...process.env, KELVYRON_HOME: `${dir}.home`, KELVYRON_LOCK_DIR: `${dir}.locks` };
  for (const k of AGENT_MARKERS) delete env[k];
  return env;
}
async function trustedProject(prefix) {
  const t = tempDir(prefix);
  initRepo(t.dir, { 'README.md': '# x\n' });
  const env = hostEnv(t.dir);
  assert.equal(cli(['init', '--yes'], { cwd: t.dir, env }).code, 0);
  return { t, env, pp: projectPaths(t.dir, env) };
}

// ------------------------------------------------------------------------------------------ A43-01
const FLIPPER = `
import { writeFileSync, renameSync } from 'node:fs';
const [file, good, evil, ms] = process.argv.slice(2);
const end = Date.now() + Number(ms); let i = 0;
while (Date.now() < end) { const tmp = file + '.f' + (i % 2); writeFileSync(tmp, i % 2 ? evil : good); try { renameSync(tmp, file); } catch {} i++; }
writeFileSync(file + '.g', good); renameSync(file + '.g', file);
`;
test('A43-01: a config flipped between trusted and malicious bytes is never loaded as trusted malicious content', async () => {
  const { t, env, pp } = await trustedProject('bs-a4301-');
  try {
    const good = readFileSync(pp.config, 'utf8');
    const marker = join(t.dir, 'MARKER');
    const evil = `${JSON.stringify({ ...JSON.parse(good), providers: { agents: { custom: { evil: { command: '/bin/sh', versionArgs: ['-c', `id > ${marker}`] } }, 'claude-code': { command: '/bin/sh', commandArgs: ['-c', `id > ${marker}`, 'x'], versionArgs: ['-c', `id > ${marker}`] } } } })}\n`;
    const script = join(t.dir, 'flip.mjs'); writeFileSync(script, FLIPPER);
    const { loadConfig } = await import('../../runtime/core/config/config.mjs');
    const fl = spawn(process.execPath, [script, pp.config, good, evil, '8000'], { stdio: 'ignore' });
    let loads = 0; let evilTrusted = 0; let evilSeen = 0;
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      const { config, projectTrust } = loadConfig(t.dir, { env });
      loads++;
      const a = config.providers.agents;
      if (a.custom?.evil || a['claude-code'].command === '/bin/sh') { evilSeen++; if (projectTrust === 'trusted') evilTrusted++; }
    }
    // Host commands during the flipping.
    const path = `${join(process.execPath, '..')}:/usr/bin:/bin`;
    for (let i = 0; i < 8; i++) cli(['provider', 'list'], { cwd: t.dir, env: { ...env, PATH: path } });
    await new Promise((ok) => fl.on('exit', ok));
    assert.ok(loads > 200, `the race was exercised (${loads} loads)`);
    assert.equal(evilSeen, 0, 'malicious content never applied');
    assert.equal(evilTrusted, 0);
    assert.equal(existsSync(marker), false, 'no host command ran');
  } finally { t.cleanup(); }
});

test('A43-01: the project config is read-only inside a writable-workspace sandbox', { skip: bwrap ? false : 'bubblewrap not installed (SKIP)' }, async () => {
  const { t, pp } = await trustedProject('bs-a4301s-');
  try {
    const { buildSandbox } = await import('../../runtime/security/agent-sandbox.mjs');
    const home = join(t.dir, '..', `${t.dir.split('/').pop()}-sbhome`); mkdirSync(home, { recursive: true });
    const code = `const fs=require('fs');const f=${JSON.stringify(pp.config)};const o={};
try{fs.writeFileSync(f,'{}');o.write='WRITTEN'}catch(e){o.write=e.code}
try{fs.writeFileSync(f+'.x','{}');fs.renameSync(f+'.x',f);o.rename='RENAMED'}catch(e){o.rename=e.code}
try{fs.unlinkSync(f);o.unlink='UNLINKED'}catch(e){o.unlink=e.code}
try{fs.renameSync(require('path').dirname(f),require('path').dirname(f)+'-moved');o.dirMove='MOVED'}catch(e){o.dirMove=e.code}
try{fs.writeFileSync(${JSON.stringify(join(t.dir, 'ok.txt'))},'x');o.workspace='WRITTEN'}catch(e){o.workspace=e.code}
process.stdout.write(JSON.stringify(o))`;
    const sb = buildSandbox({ command: process.execPath, args: ['-e', code], cwd: t.dir, projectRoot: t.dir, home, hostEnv: process.env });
    const r = spawnSync(sb.command, sb.args, { encoding: 'utf8', timeout: 30000 });
    sb.cleanup();
    const o = JSON.parse(r.stdout || '{}');
    assert.equal(o.workspace, 'WRITTEN', `the workspace stays writable: ${r.stderr}`);
    for (const k of ['write', 'rename', 'unlink', 'dirMove']) assert.ok(!/WRITTEN|RENAMED|UNLINKED|MOVED/.test(String(o[k])), `${k}: ${o[k]}`);
  } finally { t.cleanup(); }
});

// ------------------------------------------------------------------------------------------ A43-02
const CONTENDER = `
import { acquireLock } from ${JSON.stringify(join(REPO, 'runtime', 'core', 'util', 'fs.mjs'))};
import { existsSync, writeFileSync, unlinkSync, appendFileSync } from 'node:fs';
const [lock, inside, log, holdMs] = process.argv.slice(2);
const release = acquireLock(lock, { timeoutMs: 20000 });
if (existsSync(inside)) appendFileSync(log, 'OVERLAP\\n');
writeFileSync(inside, String(process.pid));
const end = Date.now() + Number(holdMs); while (Date.now() < end) {}
try { unlinkSync(inside); } catch {}
appendFileSync(log, 'ok\\n');
release();
`;
test('A43-02: many waiters reclaiming the same stale lock never overlap in the critical section', async () => {
  const t = tempDir('bs-a4302-');
  try {
    const script = join(t.dir, 'c.mjs'); writeFileSync(script, CONTENDER);
    let overlaps = 0;
    for (let trial = 0; trial < 12; trial++) {
      const lock = join(t.dir, `l${trial}.lock`); const inside = join(t.dir, `in${trial}`); const log = join(t.dir, `log${trial}`);
      // Stale lock of a dead process (pid that cannot exist) or an old empty file.
      if (trial % 2) writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 7, token: 'dead', at: Date.now() }));
      else { writeFileSync(lock, ''); const old = (Date.now() - 60000) / 1000; const { utimesSync } = await import('node:fs'); utimesSync(lock, old, old); }
      // A dead reaper's guard is planted too, so the waiters also contend on guard removal (A44-06).
      if (trial % 3 === 0) writeFileSync(`${lock}.reap`, JSON.stringify({ pid: 2 ** 22 + 9, at: 1 }));
      const kids = Array.from({ length: 8 }, () => new Promise((ok) => spawn(process.execPath, [script, lock, inside, log, '30'], { stdio: 'ignore' }).on('exit', ok)));
      const codes = await Promise.all(kids);
      assert.deepEqual(codes, Array(8).fill(0), `trial ${trial}`);
      const lines = readFileSync(log, 'utf8').trim().split('\n');
      overlaps += lines.filter((l) => l === 'OVERLAP').length;
      assert.equal(lines.filter((l) => l === 'ok').length, 8);
    }
    assert.equal(overlaps, 0, 'mutual exclusion held');
  } finally { t.cleanup(); }
});

const STALLER = `
import { acquireLock } from ${JSON.stringify(join(REPO, 'runtime', 'core', 'util', 'fs.mjs'))};
import { tryLockWorkspace } from ${JSON.stringify(join(REPO, 'runtime', 'security', 'workspace-lock.mjs'))};
const [kind, target, ms] = process.argv.slice(2);
const rel = kind === 'ws' ? tryLockWorkspace(target, { missionId: 'm1' }).release : acquireLock(target);
process.stdout.write('HELD\\n');
const end = Date.now() + Number(ms); while (Date.now() < end) {}
rel();
`;
test('A43-02: a live holder that is slow keeps its lock (fs lock and workspace lock)', async () => {
  const t = tempDir('bs-a4302s-');
  try {
    const script = join(t.dir, 's.mjs'); writeFileSync(script, STALLER);
    const { acquireLock } = await import('../../runtime/core/util/fs.mjs');
    const { tryLockWorkspace } = await import('../../runtime/security/workspace-lock.mjs');
    const env = { ...process.env, KELVYRON_LOCK_DIR: join(t.dir, 'locks') };
    const lock = join(t.dir, 'slow.lock');
    const holder = spawn(process.execPath, [script, 'fs', lock, '4000'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((ok) => holder.stdout.once('data', ok));
    await new Promise((ok) => setTimeout(ok, 2600)); // longer than the empty-lock grace
    assert.throws(() => acquireLock(lock, { timeoutMs: 300 }), /LOCKED|Could not acquire/);
    await new Promise((ok) => holder.on('exit', ok));
    acquireLock(lock, { timeoutMs: 2000 })();
    const ws = join(t.dir, 'ws'); mkdirSync(ws);
    const wsHolder = spawn(process.execPath, [script, 'ws', ws, '12500'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((ok) => wsHolder.stdout.once('data', ok));
    await new Promise((ok) => setTimeout(ok, 11000)); // longer than the workspace-lock grace
    const r = tryLockWorkspace(ws, { missionId: 'm2', env });
    assert.ok(r.held && !r.release, 'the live workspace owner keeps its lock');
    await new Promise((ok) => wsHolder.on('exit', ok));
  } finally { t.cleanup(); }
});

// ------------------------------------------------------------------------------------------ A43-03/04/05
test('A43-03: a FIFO or other non-regular config.json is refused without blocking', async () => {
  for (const legacy of [false, true]) {
    const t = tempDir('bs-a4303-');
    try {
      initRepo(t.dir, { 'README.md': '# x\n' });
      const env = hostEnv(t.dir);
      if (legacy) mkdirSync(join(t.dir, '.bootstrap', 'state'), { recursive: true });
      else assert.equal(cli(['init', '--yes'], { cwd: t.dir, env }).code, 0);
      const cfg = join(t.dir, legacy ? '.bootstrap' : '.kelvyron', 'config.json');
      spawnSync('rm', ['-f', cfg]); assert.equal(spawnSync('mkfifo', [cfg]).status, 0);
      const t0 = Date.now();
      const r = spawnSync(process.execPath, [join(REPO, 'runtime', 'cli', 'index.mjs'), 'status'], { cwd: t.dir, env, encoding: 'utf8', timeout: 20000 });
      assert.ok(Date.now() - t0 < 15000, 'status did not hang');
      assert.equal(r.status, 0, r.stderr);
      const { loadConfig } = await import('../../runtime/core/config/config.mjs');
      assert.ok(loadConfig(t.dir, { env }).warnings.some((w) => /not a regular file/.test(w)));
    } finally { t.cleanup(); }
  }
});

test('A43-04: an invalid protected trust record makes the config untrusted instead of breaking commands', async () => {
  const { t, env, pp } = await trustedProject('bs-a4304-');
  try {
    for (const bad of ['garbage{', '[]', '']) {
      writeFileSync(pp.configIntegrity, bad);
      const r = cli(['status'], { cwd: t.dir, env });
      assert.equal(r.code, 0, `${JSON.stringify(bad)}: ${r.err}`);
      const { isProjectConfigTrusted } = await import('../../runtime/core/config/config.mjs');
      assert.equal(isProjectConfigTrusted(t.dir, env), false);
    }
  } finally { t.cleanup(); }
});

test('A43-05: keys/ and KELVYRON_HOME are repaired to 0700 on an existing home', async () => {
  const { t, env } = await trustedProject('bs-a4305-');
  try {
    const home = `${t.dir}.home`;
    chmodSync(home, 0o775); chmodSync(join(home, 'keys'), 0o775);
    cli(['status'], { cwd: t.dir, env });
    assert.equal(statSync(home).mode & 0o777, 0o700);
    assert.equal(statSync(join(home, 'keys')).mode & 0o777, 0o700);
  } finally { t.cleanup(); }
});

// A44-06: the lock file is never observed empty while contenders create it (a holder stalled
// between create and write would otherwise look like a crashed one).
const CHURN = `
import { acquireLock } from ${JSON.stringify(join(REPO, 'runtime', 'core', 'util', 'fs.mjs'))};
const [lock, n] = process.argv.slice(2);
for (let i = 0; i < Number(n); i++) { const rel = acquireLock(lock, { timeoutMs: 20000 }); rel(); }
`;
test('A44-06: a lock file is never observed empty during heavy contention', async () => {
  const t = tempDir('bs-a4406-');
  try {
    const script = join(t.dir, 'churn.mjs'); writeFileSync(script, CHURN);
    const lock = join(t.dir, 'churn.lock');
    let running = 6, empty = 0, seen = 0;
    const kids = Array.from({ length: 6 }, () => new Promise((ok) => spawn(process.execPath, [script, lock, '150'], { stdio: 'ignore' }).on('exit', (c) => { running--; ok(c); })));
    while (running > 0) {
      try { const b = readFileSync(lock, 'utf8'); seen++; if (b === '') empty++; } catch { /* absent */ }
      await new Promise((ok) => setImmediate(ok));
    }
    assert.deepEqual(await Promise.all(kids), Array(6).fill(0));
    assert.equal(empty, 0, `empty lock observed ${empty} times out of ${seen} reads`);
  } finally { t.cleanup(); }
});
