// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, makeRuntime } from '../helpers.mjs';

test('delegation: capability matching, contracts, dependency order, aggregation', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const parent = rt.tasks.create({ title: 'Launch plan', objective: 'Plan the launch', type: 'planning', assignedAgent: 'project-manager' });
    const d = rt.delegation.delegate(parent, [
      { key: 'market', title: 'Market notes', type: 'research', acceptanceCriteria: ['notes'] },
      { key: 'budget', title: 'Budget', type: 'deliverable', agent: 'finance-manager', acceptanceCriteria: ['budget'] },
      { key: 'summary', title: 'Summary', type: 'document', dependsOn: ['market', 'budget'], acceptanceCriteria: ['summary'] },
    ]);
    assert.equal(d.children.length, 3);
    const byKey = Object.fromEntries(d.children.map((c) => [c.key, c]));
    assert.equal(byKey.budget.owner, 'finance-manager');
    assert.ok(byKey.summary.dependencies.length === 2);
    assert.ok(byKey.market.acceptanceCriteria && byKey.market.validationMethod && byKey.market.executionLimits);
    assert.equal(rt.tasks.get(byKey.summary.taskId).status, 'BLOCKED');
    assert.equal(rt.delegation.aggregate(d.id).status, 'IN_PROGRESS');
    for (const k of ['market', 'budget', 'summary']) assert.equal((await rt.orchestrator.runTask(byKey[k].taskId)).status, 'COMPLETED');
    const agg = rt.delegation.aggregate(d.id);
    assert.equal(agg.status, 'ACCEPTED');
    assert.equal(agg.results.length, 3);
    assert.equal(rt.bus.inbox('finance-manager').filter((m) => m.type === 'TASK_ASSIGNMENT').length, 1);
    assert.throws(() => rt.delegation.delegate(parent, [{ key: 'x', title: 'x', type: 'nonexistent-type', acceptanceCriteria: ['a'] }]), /No agent is scoped/);
  } finally { t.cleanup(); }
});

test('delegation: failed child is escalated and reassigned to an alternative agent', async () => {
  const t = tempDir();
  try {
    const bad = { summary: 's', content: 'c', findings: [], criteria: [{ criterion: 'a', met: false, evidence: 'no' }] };
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: 'Competitors', json: bad }]));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const parent = rt.tasks.create({ title: 'P', objective: 'p', type: 'planning' });
    const d = rt.delegation.delegate(parent, [{ key: 'comp', title: 'Competitors', type: 'research', acceptanceCriteria: ['a'] }]);
    const child = d.children[0];
    assert.equal((await rt.orchestrator.runTask(child.taskId)).status, 'FAILED');
    const agg = rt.delegation.aggregate(d.id);
    assert.equal(agg.status, 'NEEDS_ESCALATION');
    assert.ok(rt.bus.inbox('human-owner').some((m) => m.type === 'ESCALATION'));
    const next = rt.delegation.reassign(d.id, child.taskId);
    assert.notEqual(next, child.owner);
    assert.equal(rt.tasks.get(child.taskId).status, 'READY');
  } finally { t.cleanup(); }
});

test('parallel execution: independent tasks run concurrently, dependents wait, limit respected', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []), { resources: { maxConcurrency: 3 } });
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    let inFlight = 0; let peak = 0;
    const orig = rt.ai.invoke.bind(rt.ai);
    rt.ai.invoke = async (o) => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 60)); try { return await orig(o); } finally { inFlight--; } };
    const roots = [1, 2, 3, 4].map((i) => rt.tasks.create({ title: `Independent ${i}`, objective: `o${i}`, type: 'analysis', files: [`f${i}`] }));
    const dep = rt.tasks.create({ title: 'Dependent', objective: 'join', type: 'document', dependencies: roots.map((r) => r.id) });
    const run = { id: 'adhoc' };
    for (const x of [...roots, dep]) rt.state.update('tasks', x.id, (y) => ({ ...y, workflowRunId: run.id }));
    rt.state.put('workflowRuns', { id: run.id, workflowId: 'adhoc', version: '1.0.0', status: 'RUNNING', startedAt: new Date().toISOString(), taskMap: {}, failurePolicy: 'STOP' });
    const r = await rt.orchestrator.runWorkflow(run.id);
    assert.equal(r.run.status, 'COMPLETED');
    assert.equal(peak, 3, 'never more than maxConcurrency, and actually parallel');
    const doneAt = (id) => Date.parse(rt.tasks.get(id).completedAt);
    assert.ok(roots.every((x) => doneAt(x.id) <= Date.parse(rt.tasks.get(dep.id).history.find((h) => h.to === 'RUNNING').at)));
  } finally { t.cleanup(); }
});
