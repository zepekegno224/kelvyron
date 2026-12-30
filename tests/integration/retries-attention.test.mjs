// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Automatic retries of passing provider errors (rate limit, timeout, unavailable) for tasks
// that change nothing, with a growing delay and a limit; a retried read-only mission avoids the
// provider that failed; everything else waits for a person. attentionItems, GET /attention and
// "kelvyron attention" list what waits for a person (failed tasks, reviews, paused runs, stalled
// executions, old approvals) and the retries scheduled. AI calls use the scripted TEST DOUBLE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, cli, WORK_OK } from '../helpers.mjs';
import { Autopilot, setAutopilot } from '../../runtime/core/orchestrator/autopilot.mjs';
import { attentionItems, failureOf, retryPlan, applyRetries, pendingRetries } from '../../runtime/core/orchestrator/retry-policy.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(50); } }
const FAST = { autopilot: { intervalMs: 300, idleBackoffMs: 50, retry: { baseDelayMs: 300, maxDelayMs: 2000, maxAuto: 2 } } };
const RATE_LIMITED = { match: 'TASK: Clarify', error: 'RATE_LIMIT' };

async function project(rules, overrides = FAST) {
  const t = tempDir('bs-retry-');
  const env = scriptedEnv(t.dir, rules);
  const rt = () => makeRuntime(t.dir, env, overrides);
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  const script = (r) => writeFileSync(join(t.dir, 'scripted.json'), JSON.stringify({ rules: r, default: { json: WORK_OK } }));
  return { t, env, rt, script };
}
const clarifyOf = (rt, runId) => rt().tasks.list({ workflowRunId: runId }).find((x) => x.workflowKey === 'clarify');
const audits = (rt, type, taskId) => rt().audit.read({ type }).filter((e) => e.data.taskId === taskId);

test('failure classes: passing provider errors only; validation, invalid output and cancellation are not', () => {
  const f = (result, extra = {}) => failureOf({ result, ...extra });
  assert.deepEqual(f({ details: { attempts: [{ provider: 'scripted', outcome: 'error:RATE_LIMIT' }, { provider: 'openai', outcome: 'error:UNAVAILABLE' }] } }), { errorClass: 'UNAVAILABLE', transient: true, provider: 'openai' });
  assert.equal(f({ details: { attempts: [{ outcome: 'error:RATE_LIMIT' }, { outcome: 'invalid-output' }] } }).transient, false);
  assert.equal(f({ details: { attempts: [{ outcome: 'error:AUTH' }] } }).transient, false);
  assert.deepEqual(f({ errorClass: 'TIMEOUT', provider: { provider: 'codex' } }), { errorClass: 'TIMEOUT', transient: true, provider: 'codex' });
  assert.equal(f({ errorClass: 'PROVIDER_ERROR' }).transient, true);
  assert.equal(f({ errorClass: 'INVALID_OUTPUT' }).transient, false);
  assert.equal(f({ errorClass: 'RATE_LIMIT', cancelled: true }).transient, false);
  assert.equal(f({ errorClass: 'RATE_LIMIT' }, { validation: { status: 'FAIL' } }).errorClass, 'VALIDATION');
  assert.equal(f(null).transient, false);
});

// The run as the web UI reads it (GET /workflow-runs).
async function webRun(t, env, runId) {
  const token = 'test-token-retries-0123456789abcdef';
  const srv = createApiServer({ root: t.dir, env, token });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/v1/workflow-runs`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    return (await res.json()).items.find((r) => r.id === runId);
  } finally { await new Promise((ok) => srv.close(ok)); }
}

test('a rate-limited AI task is retried by itself after a delay and the run goes on', async () => {
  // A first delay long enough to see the scheduled retry before it runs.
  const { t, env, rt, script } = await project([RATE_LIMITED], { ...FAST, autopilot: { ...FAST.autopilot, retry: { baseDelayMs: 4000, maxAuto: 2 } } });
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Launch a newsletter', { workflowId: 'generic-plan' });
    pilot.start();
    const clarify = clarifyOf(rt, run.id);
    await until(() => audits(rt, 'task.retry.scheduled', clarify.id).length);
    const failed = rt().tasks.get(clarify.id);
    assert.equal(failed.status, 'FAILED');
    assert.equal(failed.autoRetry.errorClass, 'RATE_LIMIT');
    assert.equal(failed.result.errorClass, null, 'AI failures are classified from their attempts');
    // While it waits: listed as retried by itself, not as needing a person.
    const waiting = attentionItems(rt()).find((i) => i.taskId === clarify.id);
    assert.equal(waiting.kind, 'retry-scheduled'); assert.equal(waiting.needsYou, false);
    assert.match(waiting.reason, /passing error \(RATE_LIMIT\); retried by itself \(retry 1 of 2\)/);
    // The page of the objective reads the same: which attempt comes, and when.
    const view = await webRun(t, env, run.id);
    const [next] = view.autoRetries;
    assert.deepEqual(view.failures, [{ taskId: clarify.id, reason: failed.result.error }]);
    assert.deepEqual(next, { taskId: clarify.id, retry: 1, of: 2, at: waiting.until, errorClass: 'RATE_LIMIT' });
    // Without the autopilot nothing retries it: the person is asked.
    const off = { ...rt().workflows.getRun(run.id), autopilot: { enabled: false } };
    assert.deepEqual(pendingRetries(rt(), off, rt().tasks.list({ workflowRunId: run.id })), []);
    script([]); // the provider recovers
    await until(() => rt().tasks.get(clarify.id).status === 'COMPLETED');
    const [auto] = audits(rt, 'task.retry.auto', clarify.id);
    assert.equal(auto.data.retry, 1); assert.equal(auto.data.errorClass, 'RATE_LIMIT');
    assert.match(JSON.stringify(rt().tasks.get(clarify.id).history), /automatic retry 1 of 2 after a passing error \(RATE_LIMIT\)/);
    await until(() => rt().tasks.list({ workflowRunId: run.id }).find((x) => x.workflowKey === 'plan').status === 'COMPLETED');
    assert.equal(rt().audit.verify().valid, true);
  } finally { pilot.close(); t.cleanup(); }
});

test('after the automatic retries, or for an error that is not passing, the task waits for a person', async () => {
  const { t, rt } = await project([RATE_LIMITED, { match: 'TASK: Decompose', json: { summary: '' } }], { ...FAST, autopilot: { ...FAST.autopilot, retry: { baseDelayMs: 100, maxAuto: 1 } } });
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Launch a newsletter', { workflowId: 'generic-plan' });
    pilot.start();
    const clarify = clarifyOf(rt, run.id);
    await until(() => audits(rt, 'task.retry.auto', clarify.id).length === 1 && rt().tasks.get(clarify.id).status === 'FAILED' && rt().tasks.get(clarify.id).attempts === 2);
    await sleep(800);
    assert.equal(audits(rt, 'task.retry.auto', clarify.id).length, 1, 'no more than autopilot.retry.maxAuto');
    const item = attentionItems(rt()).find((i) => i.taskId === clarify.id);
    assert.equal(item.kind, 'failed'); assert.equal(item.needsYou, true);
    assert.match(item.reason, /Not retried automatically: 1 automatic retry already made\./);
    assert.equal(item.command, `kelvyron task retry ${clarify.id}`);
    // An output the model could not get right is not retried.
    const t2 = rt().tasks.create({ title: 'Decompose the objective', objective: 'x', type: 'planning', createdBy: 'test' });
    await rt().orchestrator.runTask(t2.id, { actor: 'test' });
    const plan = retryPlan(rt(), rt().tasks.get(t2.id));
    assert.equal(plan.eligible, false); assert.equal(plan.reason, 'the model did not produce a valid output');
  } finally { pilot.close(); t.cleanup(); }
});

test('a task that may have changed files is never retried automatically; retries need the task budget', async () => {
  const { t, rt } = await project([]);
  try {
    const fail = (spec, result, attempts = 1) => {
      const x = rt().tasks.create({ objective: 'x', createdBy: 'test', ...spec });
      rt().state.update('tasks', x.id, (y) => { y.status = 'FAILED'; y.attempts = attempts; y.result = result; y.history.push({ at: new Date().toISOString(), to: 'FAILED', reason: 'provider said 429' }); return y; });
      return rt().tasks.get(x.id);
    };
    const impl = fail({ title: 'Change code', type: 'implementation' }, { errorClass: 'RATE_LIMIT' });
    assert.equal(retryPlan(rt(), impl).reason, 'it may have changed files');
    const review = fail({ title: 'Review code', type: 'code-review' }, { errorClass: 'RATE_LIMIT' });
    assert.equal(retryPlan(rt(), review).eligible, true, 'a code review changes nothing');
    const spent = fail({ title: 'Write doc', type: 'document' }, { errorClass: 'TIMEOUT' }, 3);
    assert.match(retryPlan(rt(), spent).reason, /retry budget \(2\) is used/);
    // applyRetries leaves tasks outside a run and write tasks alone.
    assert.deepEqual(applyRetries(rt(), 'run-none-1'), []);
    const off = makeRuntime(t.dir, rt().env, { autopilot: { retry: { enabled: false } } });
    assert.match(retryPlan(off, review).reason, /automatic retries are off/);
  } finally { t.cleanup(); }
});

test('a retried read-only mission avoids the agent provider that failed, unless a person chose it', async () => {
  const { t, rt } = await project([]);
  try {
    const m = rt().missions;
    const ids = [...m.providers.keys()];
    assert.ok(ids.includes('claude-code') && ids.includes('codex'), ids.join(','));
    m.health = () => ({ usable: true });
    m.missingCapabilities = () => [];
    const first = m.resolveProvider({ task: {} }).provider.id;
    const other = ids.find((x) => x !== first);
    assert.equal(m.resolveProvider({ task: { autoRetry: { avoidProvider: first } } }).provider.id, other);
    assert.equal(m.resolveProvider({ task: { autoRetry: { avoidProvider: first }, executionPolicy: { provider: first } } }).provider.id, first, 'a provider chosen for the task is kept');
    m.health = (id) => (id === first ? { usable: true } : { usable: false, reason: `${id} not installed` });
    assert.equal(m.resolveProvider({ task: { autoRetry: { avoidProvider: first } } }).provider.id, first, 'no other provider: the same one');
  } finally { t.cleanup(); }
});

test('attention: stalled execution, paused run, human review and old approval, through the API and the CLI', async () => {
  const { t, env, rt } = await project([]);
  try {
    const { run } = await rt().orchestrator.plan('Launch a newsletter', { workflowId: 'generic-plan' });
    setAutopilot(rt(), run.id, { enabled: false, by: 'human', reason: 'Budget reached: $5 spent of the $5 allowed for this run.' });
    const running = rt().tasks.create({ title: 'Long analysis', objective: 'x', type: 'analysis', createdBy: 'test' });
    rt().tasks.claim(running.id, { by: 'test', executionId: 'exe-1' });
    const review = rt().tasks.create({ title: 'Needs eyes', objective: 'x', type: 'document', createdBy: 'test' });
    rt().tasks.claim(review.id, { by: 'test', executionId: 'exe-2' });
    rt().tasks.transition(review.id, 'REVIEW', { by: 'test', reason: 'execution finished' });
    const apr = rt().approvals.request({ action: 'decision.approve', target: `gate:${run.id}:plan-approval`, environment: 'local', scope: 'Human approval of the plan', reason: 'Decision gate', requestedBy: 'test' });
    const later = Date.now() + 25 * 3600000;
    const items = attentionItems(rt(), { clock: () => later });
    const byKind = Object.fromEntries(items.map((i) => [i.kind, i]));
    assert.deepEqual(items.map((i) => i.kind), ['stalled', 'paused', 'stale-approval', 'review']);
    assert.match(byKind.stalled.reason, /Running for \d+ min, beyond its 10 min limit/);
    assert.equal(byKind.paused.runId, run.id); assert.match(byKind.paused.reason, /Autopilot paused: Budget reached/);
    assert.equal(byKind.paused.command, `kelvyron autopilot on ${run.id}`);
    assert.equal(byKind['stale-approval'].runId, run.id); assert.match(byKind['stale-approval'].reason, new RegExp(`${apr.id} has waited 2[45] h`));
    assert.equal(byKind.review.command, `kelvyron task review ${review.id} --accept|--reject`);
    assert.ok(items.every((i) => i.needsYou));
    assert.deepEqual(attentionItems(rt()).map((i) => i.kind), ['paused', 'review'], 'not stalled or old yet');
    // GET /attention carries the work items with the run spend; the CLI lists them.
    const srv = createApiServer({ root: t.dir, env, token: 'test-token-attention-0123456789abcdef' });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    try {
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/v1/attention`, { headers: { authorization: 'Bearer test-token-attention-0123456789abcdef' } });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.needsYouTotal, 2); assert.equal(body.workTotal, 2);
      assert.deepEqual(body.work.map((i) => i.kind), ['paused', 'review']);
      assert.equal(body.work[0].runSpentUsd, 0);
      assert.equal(body.work[1].runSpentUsd, null, 'a task outside a run has no run spend');
      assert.equal(body.pendingTotal, 1);
    } finally { await new Promise((ok) => srv.close(ok)); }
    const out = cli(['attention'], { cwd: t.dir, env });
    assert.equal(out.code, 0, out.err);
    assert.match(out.out, /Approvals waiting for you \(1\):/);
    assert.match(out.out, /Other work waiting for you \(2\):/);
    assert.match(out.out, /PAUSED RUN .*\n.*Autopilot paused: Budget reached/);
    assert.match(out.out, new RegExp(`kelvyron task review ${review.id}`));
  } finally { t.cleanup(); }
});
