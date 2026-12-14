// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, grantAll, REPO, corruptCollection } from '../helpers.mjs';

const deadPid = () => { const r = spawnSync(process.execPath, ['-e', '0']); return r.pid; };

test('interrupted task (owner process gone) is recovered within its retry budget and the workflow resumes', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const { run } = await rt.orchestrator.plan('Prepare an offsite', { workflowId: 'generic-plan' });
    const first = rt.tasks.ready(run.id)[0];
    rt.tasks.claim(first.id, { by: 'crashed-process', executionId: 'exe-crash' });
    rt.state.update('tasks', first.id, (x) => { x.lease.pid = deadPid(); return x; });
    const r = await rt.orchestrator.runWorkflow(run.id);
    assert.deepEqual(r.recovery.tasks.map((x) => x.action), ['READY (retry)']);
    assert.equal(rt.tasks.get(first.id).status, 'COMPLETED');
    assert.equal(rt.tasks.get(first.id).attempts, 2);
    grantAll(rt);
    assert.equal((await rt.orchestrator.runWorkflow(run.id)).run.status, 'COMPLETED');
    assert.ok(rt.state.list('recoveryReports').length === 1);
  } finally { t.cleanup(); }
});

test('a live task owned by this process is not stolen by recovery', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    const task = rt.tasks.create({ title: 'x', objective: 'y' });
    rt.tasks.claim(task.id, { by: 'me', executionId: 'e' });
    assert.equal(rt.recovery.recover().tasks.length, 0);
    assert.equal(rt.tasks.get(task.id).status, 'RUNNING');
  } finally { t.cleanup(); }
});

test('retries are bounded: exhausted tasks stay FAILED after recovery', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []), { resources: { maxRetries: 0 } });
    const task = rt.tasks.create({ title: 'x', objective: 'y' });
    rt.tasks.claim(task.id, { by: 'crashed', executionId: 'e' });
    rt.state.update('tasks', task.id, (x) => { x.lease.pid = deadPid(); return x; });
    assert.deepEqual(rt.recovery.recover().tasks.map((x) => x.action), ['FAILED (retry budget exhausted)']);
    assert.equal(rt.tasks.get(task.id).status, 'FAILED');
  } finally { t.cleanup(); }
});

test('idempotency: completed operations are replayed, interrupted external ones are never repeated blindly', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    let calls = 0;
    const op = async () => { calls++; return { sent: true }; };
    await rt.idempotency.runOnce('notify-1', { operation: 'external.communicate', target: 'email:team', external: true }, op);
    const again = await rt.idempotency.runOnce('notify-1', { operation: 'external.communicate', target: 'email:team', external: true }, op);
    assert.equal(calls, 1); assert.equal(again.replayed, true);
    rt.state.put('operations', { id: 'notify-2', operation: 'external.communicate', external: true, status: 'STARTED', pid: deadPid(), startedAt: new Date().toISOString(), attempts: 1 });
    assert.equal(rt.recovery.recover().operations[0].action, 'UNCERTAIN');
    await assert.rejects(rt.idempotency.runOnce('notify-2', { operation: 'external.communicate', external: true }, op), /refusing to repeat/);
    assert.equal(calls, 1);
    const verified = await rt.idempotency.runOnce('notify-2', { operation: 'external.communicate', external: true, verify: async () => ({ completed: true, result: { sent: true } }) }, op);
    assert.equal(verified.replayed, true); assert.equal(calls, 1);
    await assert.rejects(rt.idempotency.runOnce('local-1', { operation: 'fs.write' }, async () => { throw new Error('boom'); }), /boom/);
    assert.deepEqual(await rt.idempotency.runOnce('local-1', { operation: 'fs.write' }, async () => ({ ok: 1 })), { ok: 1 }, 'local failed ops can be retried safely');
  } finally { t.cleanup(); }
});

test('concurrent processes do not corrupt shared state (file locking)', async () => {
  const t = tempDir();
  try {
    const script = `
      import { createRuntime } from ${JSON.stringify(join(REPO, 'runtime/core/runtime.mjs'))};
      const rt = createRuntime(process.argv[1], { env: { ...process.env } });
      for (let i = 0; i < 25; i++) rt.state.transact(['counters'], (s) => { const c = s.counters.c ?? { id: 'c', n: 0 }; c.n += 1; s.counters.c = c; });
    `;
    const env = { ...scriptedEnv(t.dir, []) };
    const procs = Array.from({ length: 4 }, () => new Promise((res, rej) => {
      const p = spawn(process.execPath, ['--input-type=module', '-e', script, t.dir], { env, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = ''; p.stderr.on('data', (d) => { err += d; });
      p.on('close', (c) => (c === 0 ? res() : rej(new Error(err))));
    }));
    await Promise.all(procs);
    const rt = makeRuntime(t.dir, env);
    assert.equal(rt.state.get('counters', 'c').n, 100);
    assert.ok(rt.state.verifyIntegrity().every((r) => r.status === 'PASS'));
  } finally { t.cleanup(); }
});

test('stale lock from a crashed process is broken; checkpoint restore recovers corrupted state', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    const { writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(rt.paths.locks, { recursive: true });
    writeFileSync(join(rt.paths.locks, 'state.lock'), JSON.stringify({ pid: deadPid(), token: 'x', at: Date.now() }));
    rt.state.put('notes', { id: 'a', v: 1 });
    const ck = rt.state.checkpoint('good');
    corruptCollection(rt, 'notes');
    assert.throws(() => rt.state.get('notes', 'a'));
    rt.state.restoreCheckpoint(ck.id);
    assert.equal(rt.state.get('notes', 'a').v, 1);
  } finally { t.cleanup(); }
});
