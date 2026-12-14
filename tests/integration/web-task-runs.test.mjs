// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cycle 2.17 over HTTP: starting AI-provider tasks from the web UI, the structured reason of a task
// that cannot start, the executions read model (task detail, /executions, live events) and the
// authenticated, CSRF-protected, audited cancellation of a running AI call. AI calls use the
// scripted TEST DOUBLE (a slow answer stands in for a slow local model). No live provider.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, makeRuntime } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-task-runs-0123456789abcdefgh';
const auth = new SoftAuthenticator({ origin: ORIGIN });
let t; let env; let srv; let port; let c; let plan;
const rt = () => makeRuntime(t.dir, env);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(100); } }

before(async () => {
  t = tempDir('bs-web-run-');
  // Tasks titled "Slow ..." get a 30 s answer; the rest answer at once with a valid work output.
  env = scriptedEnv(t.dir, [{ match: 'TASK: Slow', delayMs: 30000, json: {} }]);
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  plan = await rt().orchestrator.plan('Launch a newsletter');
  setApproverPassphrase(env, PASS);
  srv = createApiServer({ root: t.dir, env, token: TOKEN, web: { origins: [ORIGIN] } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  port = srv.address().port;
  c = new WebClient({ port, origin: ORIGIN });
  const { code } = createEnrollmentCode(env);
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'r', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); t.cleanup(); });

test('a task that cannot start: 409 NOT_STARTABLE with the precise reason and the blocking task; the detail says the same', async () => {
  const [clarify, planning] = plan.tasks;
  const r = await c.post(`/api/v1/tasks/${planning.id}/run`, {}, 'mission');
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error.code, 'NOT_STARTABLE');
  assert.match(r.json.error.message, /Waiting for a dependency to complete first: "Clarify objective, scope and constraints"/);
  assert.equal(r.json.startability.code, 'DEPENDENCIES'); assert.equal(r.json.startability.canStart, false);
  assert.deepEqual(r.json.startability.blockingTasks.map((b) => b.id), [clarify.id]);
  const d = await new WebClient({ port, origin: ORIGIN, token: TOKEN }).call(`/api/v1/tasks/${planning.id}`);
  assert.equal(d.status, 200);
  assert.equal(d.json.startability.code, 'DEPENDENCIES'); assert.equal(d.json.startability.blockingTasks[0].id, clarify.id);
  assert.equal(d.json.executionPlan.executor, 'ai'); assert.match(d.json.executionPlan.reason, /API key is configured/);
  assert.deepEqual(d.json.executions, []); assert.equal(d.json.executionsTotal, 0);
  // The bearer token never starts anything.
  assert.equal((await new WebClient({ port, origin: ORIGIN, token: TOKEN }).post(`/api/v1/tasks/${clarify.id}/run`, {}, 'mission')).status, 401);
  // CLI-only executors are refused with their command.
  const v = rt().tasks.create({ title: 'Quality gates', objective: 'x', type: 'validation', acceptanceCriteria: ['x'] });
  const vr = await c.post(`/api/v1/tasks/${v.id}/run`, {}, 'mission');
  assert.equal(vr.status, 409); assert.equal(vr.json.startability.code, 'CLI_ONLY'); assert.equal(vr.json.startability.command, `bootstrap run ${v.id}`);
});

test('an AI-provider task starts from the web and completes; the run is recorded and the next task becomes startable', async () => {
  const [clarify, planning] = plan.tasks;
  const r = await c.post(`/api/v1/tasks/${clarify.id}/run`, {}, 'mission');
  assert.ok([200, 202].includes(r.status), r.text);
  assert.match(r.json.executionId, /^exe-/); assert.equal(r.json.executor, 'ai');
  await until(() => rt().tasks.get(clarify.id).status === 'COMPLETED');
  assert.ok(rt().audit.read({ type: 'web.task.start' }).some((e) => e.data.taskId === clarify.id && e.data.executor === 'ai'));
  const d = (await c.call(`/api/v1/tasks/${clarify.id}`)).json;
  assert.equal(d.executions.length, 1); assert.equal(d.executions[0].status, 'SUCCEEDED'); assert.equal(d.executions[0].attempts[0].provider, 'scripted');
  assert.equal(d.startability.code, 'FINISHED');
  assert.equal((await c.call(`/api/v1/tasks/${planning.id}`)).json.startability.canStart, true);
  const one = await c.call(`/api/v1/executions/${r.json.executionId}`);
  assert.equal(one.status, 200); assert.equal(one.json.id, r.json.executionId); assert.equal(one.json.taskId, clarify.id);
});

test('a slow AI call is visible while it runs (detail, /executions, live events) and is cancelled from the web with session, CSRF and audit', async () => {
  const task = rt().tasks.create({ title: 'Slow analysis', objective: 'Analyze slowly', type: 'analysis', acceptanceCriteria: ['done'] });
  const stream = await c.stream('/api/v1/events');
  try {
    const r = await c.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
    assert.equal(r.status, 202, r.text); assert.equal(r.json.status, 'RUNNING');
    const id = r.json.executionId;
    assert.match(id, /^exe-/);
    const progress = await stream.waitFor((e) => e.type === 'execution.progress' && e.data.executionId === id && e.data.status === 'running', 8000);
    assert.equal(progress.data.provider, 'scripted'); assert.equal(progress.data.attempt, 1); assert.ok(progress.data.maxAttempts >= 1); assert.equal(progress.subject, task.id);
    const d = (await c.call(`/api/v1/tasks/${task.id}`)).json;
    assert.equal(d.task.status, 'RUNNING');
    assert.equal(d.startability.code, 'RUNNING'); assert.equal(d.startability.executionId, id);
    const live = d.executions[0];
    assert.equal(live.status, 'RUNNING'); assert.equal(live.current.provider, 'scripted'); assert.equal(live.current.attempt, 1); assert.ok(live.current.startedAt);
    assert.equal(live.cancellable, true, 'this server runs it and can cancel it');
    const list = await c.call('/api/v1/executions?status=RUNNING');
    assert.equal(list.status, 200); assert.ok(list.json.items.some((x) => x.id === id));
    // Starting it twice is refused with the reason.
    const twice = await c.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
    assert.equal(twice.status, 409); assert.equal(twice.json.startability.code, 'RUNNING');
    // Cancel: never with the bearer token, never without CSRF or the intent header.
    assert.equal((await new WebClient({ port, origin: ORIGIN, token: TOKEN }).post(`/api/v1/executions/${id}/cancel`, {}, 'mission')).status, 401);
    assert.equal((await c.post(`/api/v1/executions/${id}/cancel`, {}, 'mission', { csrf: false })).status, 403);
    assert.equal((await c.post(`/api/v1/executions/${id}/cancel`, {}, undefined)).status, 403);
    const x = await c.post(`/api/v1/executions/${id}/cancel`, {}, 'mission');
    assert.equal(x.status, 200, x.text); assert.match(x.json.cancelRequested.by, /^web:/);
    await stream.waitFor((e) => e.type === 'execution.finished' && e.data.executionId === id && e.data.status === 'CANCELLED', 8000);
    await until(() => srv.bootstrapWeb.runs.size === 0);
    const after = (await c.call(`/api/v1/executions/${id}`)).json;
    assert.equal(after.status, 'CANCELLED'); assert.equal(after.attempts[0].status, 'cancelled'); assert.equal(after.cancellable, false);
    assert.equal(rt().tasks.get(task.id).status, 'READY', 'can be started again');
    assert.ok(rt().audit.read({ type: 'web.execution.cancel' }).some((e) => e.data.executionId === id));
    assert.equal((await c.post(`/api/v1/executions/${id}/cancel`, {}, 'mission')).status, 409);
  } finally { stream.close(); }
});

test('execution routes validate ids and refuse unknown executions', async () => {
  const b = new WebClient({ port, origin: ORIGIN, token: TOKEN });
  assert.equal((await b.call('/api/v1/executions/bad')).status, 400);
  assert.equal((await b.call('/api/v1/executions/exe-unknown-1')).status, 404);
  assert.equal((await b.call('/api/v1/executions?status=NOPE')).status, 400);
  assert.equal((await c.post('/api/v1/executions/exe-unknown-1/cancel', {}, 'mission')).status, 404);
  assert.equal((await c.post('/api/v1/executions/bad/cancel', {}, 'mission')).status, 400);
  const s = (await b.call('/api/v1/runtime/status')).json;
  assert.equal(s.capabilities.taskRuns, true); assert.equal(s.capabilities.executionCancel, true);
});
