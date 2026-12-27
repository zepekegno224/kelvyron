// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// A task stays RUNNING while its result is checked (REVIEW means a decision is awaited), and a
// cancelled run stays cancelled and asks nothing any more. AI calls use the scripted TEST DOUBLE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tempDir, scriptedEnv, makeRuntime, grantAll, WORK_OK } from '../helpers.mjs';
import { attentionItems } from '../../runtime/core/orchestrator/retry-policy.mjs';

async function project() {
  const t = tempDir('bs-checking-');
  const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', json: WORK_OK }]));
  await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
  const create = () => { const task = rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'] }); grantAll(rt); return task; };
  return { t, rt, create };
}
// Looks at the task (and may act) while its checks run.
function duringChecks(rt, look) {
  const run = rt.validation.run.bind(rt.validation);
  rt.validation.run = async (...args) => { look(); return run(...args); };
}

test('a task being checked is running, not a review for the person to do', async () => {
  const { t, rt, create } = await project();
  try {
    const task = create();
    let seen;
    duringChecks(rt, () => { seen = { status: rt.tasks.get(task.id).status, items: attentionItems(rt).filter((i) => i.taskId === task.id).map((i) => i.kind), why: rt.orchestrator.startability(task.id).code }; });
    const o = await rt.orchestrator.runTask(task.id);
    assert.deepEqual(seen, { status: 'RUNNING', items: [], why: 'RUNNING' });
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    assert.deepEqual(rt.tasks.get(task.id).history.slice(-2).map((h) => [h.from, h.to]), [['RUNNING', 'REVIEW'], ['REVIEW', 'COMPLETED']]);
  } finally { t.cleanup(); }
});

test('a task cancelled while it is checked stays cancelled', async () => {
  const { t, rt, create } = await project();
  try {
    const task = create();
    duringChecks(rt, () => rt.tasks.transition(task.id, 'CANCELLED', { by: 'human' }));
    const o = await rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'CANCELLED', JSON.stringify(o));
    assert.equal(rt.tasks.get(task.id).status, 'CANCELLED');
    assert.ok(rt.tasks.get(task.id).result.output, 'the result is kept');
  } finally { t.cleanup(); }
});

test('interrupted while it is checked, the result waits for a review instead of being lost', async () => {
  const { t, rt, create } = await project();
  try {
    const task = create();
    rt.tasks.claim(task.id, { by: 'crashed', executionId: 'exe-crash' });
    const dead = spawnSync(process.execPath, ['-e', '0']).pid;
    rt.state.update('tasks', task.id, (x) => { x.lease.pid = dead; x.lease.checking = true; return x; });
    const report = rt.recovery.recover();
    assert.deepEqual(report.tasks.map((x) => x.action), ['REVIEW (checks interrupted)']);
    assert.equal(rt.tasks.get(task.id).status, 'REVIEW');
  } finally { t.cleanup(); }
});

test('a cancelled run stays cancelled and its requests are withdrawn; a withdrawn request is not a refusal', async () => {
  const { t, rt } = await project();
  try {
    const { run } = await rt.orchestrator.plan('Prepare an offsite', { workflowId: 'generic-plan' });
    const first = rt.tasks.ready(run.id)[0];
    const ask = (target) => rt.approvals.request({ action: 'agent.execute', target, reason: 'r' });
    const mine = [ask(`task:${first.id}`), ask(`run:${run.id}`), ask(`gate:${run.id}:approval`)];
    const other = ask('task:task-other');
    // A plan sent back withdraws its request: that does not use the retry budget.
    rt.tasks.claim(first.id, { by: 't', executionId: 'e1' });
    rt.tasks.block(first.id, `awaiting approval ${mine[0].id} (agent.execute on task:${first.id})`);
    rt.approvals.withdraw(mine[0].id, { reason: 'changes requested' });
    rt.orchestrator.unblockApproved(run.id);
    assert.equal(rt.tasks.get(first.id).attempts, 0);
    rt.workflows.cancel(run.id, 'human');
    assert.equal(rt.workflows.refresh(run.id).status, 'CANCELLED');
    const status = (a) => rt.approvals.list().find((x) => x.id === a.id).status;
    assert.deepEqual(mine.map(status), ['REVOKED', 'REVOKED', 'REVOKED']);
    assert.equal(status(other), 'PENDING', 'what the run did not ask is left alone');
  } finally { t.cleanup(); }
});
