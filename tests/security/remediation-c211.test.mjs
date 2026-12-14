// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for remediation cycle 2.11 (independent audit 4.10: A410-01 to A410-12).
// Each confined-write test simulates a racing process at one step, so that removing the check
// for that step makes the test fail (the audit showed several checks had no such test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, renameSync, rmdirSync, readdirSync, statSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { tempDir, bareEnv, makeRuntime, initRepo, REPO } from '../helpers.mjs';
import { confinedWrite, confinedUnlink } from '../../runtime/core/util/fs.mjs';
import { classifyCommand } from '../../runtime/security/classification.mjs';
import { startApiServer } from '../../runtime/api/server.mjs';
import { terminalText, terminalJson } from '../../runtime/core/util/terminal.mjs';

async function project(prefix) {
  const t = tempDir(prefix);
  const ws = join(t.dir, 'ws'); mkdirSync(ws);
  initRepo(ws, { 'README.md': '# x\n' });
  const env = bareEnv(ws);
  const rt = makeRuntime(ws, env);
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  return { t, ws, env, rt };
}
const CLI = join(REPO, 'runtime/cli/index.mjs');
const cleanEnv = (env) => { const e = { ...env }; for (const k of Object.keys(e)) if (/^(CLAUDECODE|CLAUDE_CODE_|CODEX_|BOOTSTRAP_(SANDBOX|BROKER_SOCKET|MISSION_ID|AGENT_SESSION)$)/.test(k)) delete e[k]; return e; };

test('M03: the pinned directory is checked before anything is written (a victim outside keeps its content)', () => {
  const t = tempDir('c211-pre-');
  try {
    const root = join(t.dir, 'root'); mkdirSync(join(root, 'sub'), { recursive: true });
    writeFileSync(join(root, 'sub', 'f.txt'), 'VICTIM');
    const away = join(t.dir, 'away');
    assert.throws(() => confinedWrite(root, 'sub/f.txt', 'NEW', undefined, { afterPin: () => renameSync(join(root, 'sub'), away) }), /outside/);
    assert.equal(readFileSync(join(away, 'f.txt'), 'utf8'), 'VICTIM', 'not replaced, not deleted');
    assert.deepEqual(readdirSync(away), ['f.txt'], 'no temp file left');
  } finally { t.cleanup(); }
});

test('M09: a pinned directory that cannot be resolved is a refusal, not a pass', () => {
  const t = tempDir('c211-unres-');
  try {
    const root = join(t.dir, 'root'); mkdirSync(join(root, 'gone'), { recursive: true });
    assert.throws(() => confinedWrite(root, 'gone/f.txt', 'x', undefined, { afterPin: () => rmdirSync(join(root, 'gone')) }), /cannot be resolved/);
  } finally { t.cleanup(); }
});

test('M11: an unlink whose directory is moved out of the root is reported', () => {
  const t = tempDir('c211-unl-');
  try {
    const root = join(t.dir, 'root'); mkdirSync(join(root, 'sub'), { recursive: true });
    writeFileSync(join(root, 'sub', 'f.txt'), 'x');
    assert.throws(() => confinedUnlink(root, 'sub/f.txt', { afterCheck: () => renameSync(join(root, 'sub'), join(t.dir, 'away')) }), /outside/);
  } finally { t.cleanup(); }
});

test('M04: cleanup after a failed post-check removes only the file this call wrote', () => {
  const t = tempDir('c211-own-');
  try {
    const root = join(t.dir, 'root'); mkdirSync(join(root, 'sub'), { recursive: true });
    const away = join(t.dir, 'away');
    assert.throws(() => confinedWrite(root, 'sub/f.txt', 'OURS', undefined, { afterRename: () => {
      renameSync(join(root, 'sub', 'f.txt'), join(root, 'sub', 'ours-moved'));
      writeFileSync(join(root, 'sub', 'f.txt'), 'SOMEONE ELSE');
      renameSync(join(root, 'sub'), away);
    } }), /outside/);
    assert.equal(readFileSync(join(away, 'f.txt'), 'utf8'), 'SOMEONE ELSE', 'a different file at the same name is never removed');
  } finally { t.cleanup(); }
});

test('M07: confined writes refuse to run outside the main thread', async () => {
  const t = tempDir('c211-worker-');
  try {
    const msg = await new Promise((ok) => {
      const w = new Worker(`import('${join(REPO, 'runtime/core/util/fs.mjs')}').then((m) => { try { m.confinedWrite(${JSON.stringify(t.dir)}, 'f.txt', 'x'); require('node:worker_threads').parentPort.postMessage('WROTE'); } catch (e) { require('node:worker_threads').parentPort.postMessage(e.message); } });`, { eval: true });
      w.on('message', ok); w.on('error', (e) => ok(e.message));
    });
    assert.match(msg, /main thread/);
    assert.equal(existsSync(join(t.dir, 'f.txt')), false);
  } finally { t.cleanup(); }
});

test('M03/A49-01: a racing flipper never replaces or deletes a victim file outside the root', () => {
  const t = tempDir('c211-race-');
  try {
    const root = join(t.dir, 'root'); const outside = join(t.dir, 'outside');
    mkdirSync(join(root, 'd'), { recursive: true }); mkdirSync(outside);
    writeFileSync(join(outside, 'w.txt'), 'VICTIM');
    const r = spawnSync('bash', ['-c', `
      cd ${JSON.stringify(root)}
      ( end=$((SECONDS+4)); while [ $SECONDS -lt $end ]; do mv d d.real 2>/dev/null; ln -s ${JSON.stringify(outside)} d 2>/dev/null; rm -f d 2>/dev/null; mv d.real d 2>/dev/null; done ) &
      flip=$!
      node --input-type=module -e '
        import { confinedWrite, confinedUnlink } from ${JSON.stringify(join(REPO, 'runtime/core/util/fs.mjs'))};
        let ok = 0, refused = 0;
        const end = Date.now() + 3000;
        while (Date.now() < end) { try { confinedWrite(${JSON.stringify(root)}, "d/w.txt", "x"); confinedUnlink(${JSON.stringify(root)}, "d/w.txt"); ok++; } catch { refused++; } }
        console.log(ok, refused);'
      kill $flip 2>/dev/null; wait $flip 2>/dev/null; true`], { encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(Number(r.stdout.trim().split(' ')[0]) > 0, `the race ran (${r.stdout.trim()})`);
    assert.deepEqual(readdirSync(outside), ['w.txt'], 'nothing added outside');
    assert.equal(readFileSync(join(outside, 'w.txt'), 'utf8'), 'VICTIM', 'the victim is neither replaced nor deleted');
  } finally { t.cleanup(); }
});

test('A410-01: a confined write never carries over special or group/other write permission bits', () => {
  const t = tempDir('c211-mode-');
  try {
    writeFileSync(join(t.dir, 'a'), 'x'); chmodSync(join(t.dir, 'a'), 0o4777);
    writeFileSync(join(t.dir, 'b'), 'x'); chmodSync(join(t.dir, 'b'), 0o666);
    writeFileSync(join(t.dir, 'c'), 'x'); chmodSync(join(t.dir, 'c'), 0o600);
    for (const f of ['a', 'b', 'c']) confinedWrite(t.dir, f, 'y');
    assert.equal(statSync(join(t.dir, 'a')).mode & 0o7777, 0o755);
    assert.equal(statSync(join(t.dir, 'b')).mode & 0o7777, 0o644);
    assert.equal(statSync(join(t.dir, 'c')).mode & 0o7777, 0o600);
  } finally { t.cleanup(); }
});

test('A410-03: terminal output neutralizes escape sequences, C1 controls and invisible characters', async () => {
  assert.equal(terminalText('a\u001b[31mb\u009b2Jc\u2028d\u202ee\nf\tg'), 'a?[31mb?2Jc?d?e\nf\tg');
  assert.equal(terminalJson('"\u009b"'), '"\\u009b"');
  const { t, ws, env, rt } = await project('c211-term-');
  try {
    const task = rt.tasks.create({ title: 'title \u001b]0;pwned\u0007 \u009b2J \u2028 \u202e', objective: 'o', acceptanceCriteria: ['crit \u001b[2J wipe'] });
    const e = cleanEnv(env);
    const c = spawnSync(process.execPath, [CLI, 'task', 'comment', task.id, '--text', 'note \u009b31m red \u2028 line \ufeff'], { cwd: ws, env: e, encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
    for (const args of [['task', 'show', task.id], ['task', 'show', task.id, '--json']]) {
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ws, env: e, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!/[\u001b\u0007\u0080-\u009f\u2028\u2029\u202a-\u202e\ufeff]/.test(r.stdout), `raw control characters in ${args.join(' ')}`);
    }
    const stored = makeRuntime(ws, env).tasks.get(task.id).comments[0].text;
    assert.ok(!/[\u009b\u2028\ufeff]/.test(stored), 'cleaned before storage');
  } finally { t.cleanup(); }
});

test('M13: a connection that presented the token is never evicted', async () => {
  const { t, ws, env } = await project('c211-evict-');
  let s; const socks = [];
  try {
    s = await startApiServer({ root: ws, env, port: 0 });
    const token = readFileSync(s.tokenFile, 'utf8').trim();
    let authedClosed = false;
    const authed = await new Promise((ok) => {
      const c = connect(s.port, '127.0.0.1', () => c.write(`GET /api/v1/session HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nAuthorization: Bearer ${token}\r\nConnection: keep-alive\r\n\r\n`));
      c.once('data', () => ok(c)); c.on('close', () => { authedClosed = true; }); c.on('error', () => {});
    });
    socks.push(authed);
    for (let i = 0; i < 80; i++) socks.push(await new Promise((ok) => { const c = connect(s.port, '127.0.0.1', () => ok(c)); c.on('error', () => ok(c)); }));
    await new Promise((ok) => setTimeout(ok, 200));
    assert.equal(authedClosed, false, 'the token holder keeps its connection');
  } finally { socks.forEach((c) => c.destroy()); await s?.close(); t.cleanup(); }
});

test('M27/M29: criterion index is checked by the engine, and each comment goes through the guard', async () => {
  const { t, ws, env, rt } = await project('c211-annot-');
  try {
    const task = rt.tasks.create({ title: 't', objective: 'o', acceptanceCriteria: ['one'] });
    assert.throws(() => rt.tasks.setCriterionStatus(task.id, 1, 'MET'), /out of range/);
    const guardCount = () => makeRuntime(ws, env).audit.read().filter((e) => e.type === 'guard.allowed' && e.data?.action === 'task.update' && e.data?.target === `task:${task.id}`).length;
    const before = guardCount();
    const r = spawnSync(process.execPath, [CLI, 'task', 'comment', task.id, '--text', 'hello'], { cwd: ws, env: cleanEnv(env), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(guardCount(), before + 1, 'one guard decision for one comment');
  } finally { t.cleanup(); }
});

test('A410-06: options that write or run programs are not read-only', () => {
  for (const c of ['git diff --output=x', 'git log --output x', 'rg --pre ./x foo', 'npm test', 'npm run test']) assert.notEqual(classifyCommand(c).class, 'READ_ONLY', c);
  for (const c of ['git diff', 'rg foo', 'npm ls']) assert.equal(classifyCommand(c).class, 'READ_ONLY', c);
});
