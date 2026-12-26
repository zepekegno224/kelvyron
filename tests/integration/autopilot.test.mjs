// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Autopilot (runtime/core/orchestrator/autopilot.mjs): persisted per run, on by default for new runs,
// advanced by a supervisor that picks up approvals granted on any channel and runs left after a
// restart; paused at the run budget, after repeated chains without progress, and by a person; inert
// in AGENT_FIRST mode. CLI: status, on (people only), off. AI calls use the scripted TEST DOUBLE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, makeRuntime, grantAll, cli } from '../helpers.mjs';
import { Autopilot, autopilotOf, budgetReason, runSpend, setAutopilot } from '../../runtime/core/orchestrator/autopilot.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(50); } }
async function project(rules = [], overrides = {}) {
  const t = tempDir('bs-autopilot-');
  const env = scriptedEnv(t.dir, rules);
  const rt = () => makeRuntime(t.dir, env, overrides);
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  return { t, env, rt };
}
const pilotFor = (rt, extra = {}) => new Autopilot({ runtime: rt, ...extra });
const fast = { autopilot: { intervalMs: 500 } };
const atGate = (rt, task) => /^awaiting approval apr-/.test(rt().tasks.get(task.id).blockedReason ?? '');

test('new runs get the autopilot on by default with the configured budget; --no-autopilot and the config turn it off', async () => {
  const { t, env, rt } = await project();
  try {
    const { run, autopilot } = await rt().orchestrator.plan('Launch a newsletter');
    assert.equal(autopilot.enabled, true); assert.equal(autopilot.budgetUsd, 15); assert.equal(autopilot.by, 'human');
    assert.deepEqual(autopilotOf(rt().workflows.getRun(run.id)), autopilot);
    assert.ok(rt().audit.read({ type: 'autopilot.on' }).some((e) => e.data.runId === run.id));
    const off = await rt().orchestrator.plan('Write a FAQ', { autopilot: false });
    assert.equal(off.autopilot, null); assert.equal(autopilotOf(rt().workflows.getRun(off.run.id)), null);
    const byConfig = await makeRuntime(t.dir, env, { autopilot: { enabledByDefault: false } }).orchestrator.plan('Plan a meetup');
    assert.equal(byConfig.autopilot, null);
    // CLI: --no-autopilot, and the next-step text says what happens.
    const on = cli(['plan', 'Organize a workshop'], { cwd: t.dir, env });
    assert.equal(on.code, 0, on.err); assert.match(on.out, /Autopilot on \(budget \$15\): the run advances by itself/);
    const manual = cli(['plan', 'Organize a dinner', '--no-autopilot'], { cwd: t.dir, env });
    assert.equal(manual.code, 0, manual.err); assert.match(manual.out, /Next: kelvyron run --workflow run-/);
  } finally { t.cleanup(); }
});

test('the supervisor advances a run by itself, waits at the gate, and resumes after an approval granted with the CLI', async () => {
  const { t, rt } = await project([], fast);
  const pilot = pilotFor(rt);
  try {
    // The plan-only workflow (one gate); the full objective delivery is in objective-delivery.test.mjs.
    const { run, tasks } = await rt().orchestrator.plan('Launch a newsletter', { workflowId: 'generic-plan' });
    pilot.start();
    await until(() => atGate(rt, tasks[2]));
    assert.equal(rt().tasks.get(tasks[1].id).status, 'COMPLETED');
    await until(() => !pilot.chainOf(run.id));
    // A CLI approval (not the web): the periodic pass picks it up.
    grantAll(rt());
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    const triggers = rt().audit.read({ type: 'autopilot.chain.start' }).filter((e) => e.data.runId === run.id).map((e) => e.data.trigger);
    assert.ok(triggers.length >= 2, triggers.join(','));
    assert.ok(rt().tasks.list({ workflowRunId: run.id }).every((x) => x.status === 'COMPLETED'));
    assert.equal(rt().audit.verify().valid, true);
  } finally { pilot.close(); t.cleanup(); }
});

test('after a restart a new supervisor picks the run up where it was; a paused run and a run without autopilot are left alone', async () => {
  const { t, rt } = await project([], fast);
  const pilot = pilotFor(rt);
  try {
    // The plan-only workflow (clarify, plan, one gate): objective-delivery 2.0.0 puts the breakdown before its gate.
    const on = await rt().orchestrator.plan('Launch a newsletter', { workflowId: 'generic-plan' });
    const paused = await rt().orchestrator.plan('Launch a podcast');
    setAutopilot(rt(), paused.run.id, { enabled: false, by: 'human', reason: 'not now' });
    const manual = await rt().orchestrator.plan('Launch a blog', { autopilot: false });
    pilot.start();
    await until(() => atGate(rt, on.tasks[2]));
    await sleep(700);
    for (const r of [paused, manual]) assert.ok(r.tasks.every((x) => rt().tasks.get(x.id).status !== 'COMPLETED'), 'left alone');
    assert.equal(autopilotOf(rt().workflows.getRun(paused.run.id)).pausedReason, 'not now');
  } finally { pilot.close(); t.cleanup(); }
});

test('budget: a run whose spend reaches its budget is paused with the reason, and is not started', async () => {
  const { t, rt } = await project();
  const pilot = pilotFor(rt);
  try {
    const { run, tasks } = await rt().orchestrator.plan('Launch a newsletter');
    setAutopilot(rt(), run.id, { enabled: true, by: 'human', budgetUsd: 0.5 });
    rt().resources.record({ kind: 'ai', provider: 'scripted', model: 'm', taskId: tasks[0].id, purpose: 'test', usage: { reported: true, inputTokens: 1, outputTokens: 1, costUsdReportedByProvider: 0.75 }, durationMs: 1, outcome: 'success' });
    assert.equal(runSpend(rt(), run.id).spentUsd, 0.75);
    assert.match(budgetReason(rt(), run.id, 0.5), /^Budget reached: \$0\.75 spent of the \$0\.5 allowed for this run\./);
    assert.deepEqual(await pilot.tick(), []);
    const ap = autopilotOf(rt().workflows.getRun(run.id));
    assert.equal(ap.enabled, false); assert.match(ap.pausedReason, /^Budget reached/);
    assert.equal(rt().tasks.get(tasks[0].id).status, 'READY', 'nothing started');
    // Raising the budget and turning it on again lets it run.
    await pilot.resume(run.id, 'human', { budgetUsd: 10 });
    await until(() => rt().tasks.get(tasks[0].id).status === 'COMPLETED');
  } finally { pilot.close(); t.cleanup(); }
});

test('no progress: repeated chains that complete nothing back off, then pause the run with the reason', async () => {
  const { t, rt } = await project();
  const pilot = pilotFor(rt, { clock: () => 1000 });
  try {
    const { run } = await rt().orchestrator.plan('Launch a newsletter');
    const cfg = { maxIdleChains: 3, idleBackoffMs: 30000 };
    pilot.noProgress(run.id, cfg, { FAILED: 1 });
    assert.equal(pilot.idle.get(run.id).until, 31000);
    pilot.noProgress(run.id, cfg, { FAILED: 1 });
    assert.equal(pilot.idle.get(run.id).until, 61000, 'doubles');
    assert.deepEqual(await pilot.tick(), [], 'backing off: not started');
    pilot.noProgress(run.id, cfg, { FAILED: 1 });
    const ap = autopilotOf(rt().workflows.getRun(run.id));
    assert.equal(ap.enabled, false); assert.match(ap.pausedReason, /^No progress after 3 attempts in a row \(1 FAILED\)/);
  } finally { pilot.close(); t.cleanup(); }
});

test('AGENT_FIRST: the supervisor starts nothing; a finished run cannot be turned on', async () => {
  const { t, rt } = await project([], { interaction: 'AGENT_FIRST' });
  const pilot = pilotFor(rt);
  try {
    const { run, tasks } = await rt().orchestrator.plan('Launch a newsletter');
    assert.deepEqual(await pilot.tick(), []);
    assert.equal(rt().tasks.get(tasks[0].id).status, 'READY');
    rt().workflows.cancel(run.id, 'human');
    assert.throws(() => setAutopilot(rt(), run.id, { enabled: true, by: 'human' }), /has nothing to do/);
    assert.throws(() => setAutopilot(rt(), run.id, { enabled: false, budgetUsd: -1 }), /budget must be a number/);
  } finally { pilot.close(); t.cleanup(); }
});

test('CLI: status lists runs with budget and spend; on is refused to an agent session; off pauses with the reason', async () => {
  const { t, env, rt } = await project();
  try {
    const { run } = await rt().orchestrator.plan('Launch a newsletter');
    const st = cli(['autopilot', 'status'], { cwd: t.dir, env });
    assert.equal(st.code, 0, st.err); assert.match(st.out, /on by default, budget \$15 per run/); assert.match(st.out, new RegExp(`${run.id}.*ON.*\\$15`));
    const off = cli(['autopilot', 'off', run.id], { cwd: t.dir, env });
    assert.equal(off.code, 0, off.err);
    assert.equal(autopilotOf(rt().workflows.getRun(run.id)).pausedReason, 'paused from the CLI');
    const agent = cli(['autopilot', 'on', run.id], { cwd: t.dir, env: { ...env, CLAUDECODE: '1' } });
    assert.notEqual(agent.code, 0); assert.match(agent.err, /reserved to a person/);
    assert.equal(autopilotOf(rt().workflows.getRun(run.id)).enabled, false);
    const bad = cli(['autopilot', 'on', run.id, '--budget', '-3'], { cwd: t.dir, env });
    assert.notEqual(bad.code, 0); assert.match(bad.err, /--budget takes a number/);
    const on = cli(['autopilot', 'on', run.id, '--budget', '12.5'], { cwd: t.dir, env });
    assert.equal(on.code, 0, on.err); assert.match(on.out, /Autopilot on for run-.* \(budget \$12\.5\)/);
    assert.equal(autopilotOf(rt().workflows.getRun(run.id)).budgetUsd, 12.5);
  } finally { t.cleanup(); }
});

test('the API server hosts the supervisor when asked (as "kelvyron serve" does): a run advances with no request at all', async () => {
  const { createApiServer } = await import('../../runtime/api/server.mjs');
  const { t, env, rt } = await project([], fast);
  // The plan-only workflow (clarify, plan, one gate): objective-delivery 2.0.0 puts the breakdown before its gate.
  const { run, tasks } = await rt().orchestrator.plan('Launch a newsletter', { workflowId: 'generic-plan' });
  const off = await rt().orchestrator.plan('Launch a podcast');
  setAutopilot(rt(), off.run.id, { enabled: false, by: 'human', reason: 'not now' });
  const quiet = createApiServer({ root: t.dir, env, token: 'test-token-autopilot-quiet-0123456789', overrides: fast, web: { origins: ['http://localhost:7878'] } });
  const srv = createApiServer({ root: t.dir, env, token: 'test-token-autopilot-serve-0123456789', overrides: fast, web: { origins: ['http://localhost:7878'], autopilot: true } });
  try {
    await until(() => atGate(rt, tasks[2]));
    assert.equal(rt().tasks.get(tasks[1].id).status, 'COMPLETED');
    assert.ok(off.tasks.every((x) => rt().tasks.get(x.id).status !== 'COMPLETED'), 'paused run left alone');
    assert.ok(rt().audit.read({ type: 'autopilot.chain.start' }).some((e) => e.data.runId === run.id && e.data.trigger === 'tick'));
  } finally {
    srv.emit('close'); quiet.emit('close');
    t.cleanup();
  }
});
