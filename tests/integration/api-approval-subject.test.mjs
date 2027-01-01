// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// An approval says what it lets happen: the task (objective, agent, planned provider, read-only or
// not, files, criteria) or the run and the mandate's scope, read from the state, never from the
// request. Seen live: an agent.execute approval showed only its target and a one-line reason, and
// its task (named only in the target) was "none" in the detail and missing from the task's approvals.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { MANDATE_SCOPE, requestMandate } from '../../runtime/core/orchestrator/autonomy.mjs';

const TOKEN = 'subject-token-0123456789abcdefghijklmnop';
let ws; let srv; let port; let ids;

function call(path) {
  return new Promise((ok, ko) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { Authorization: `Bearer ${TOKEN}` }, timeout: 20000 }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => ok({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', ko); req.end();
  });
}

before(async () => {
  ws = tempDir('bs-api-subject-');
  const env = bareEnv(ws.dir);
  writeTree(ws.dir, { 'README.md': '# subject fixture\n' });
  assert.equal(cli(['init', '--name', 'subject-fixture', '--objective', 'subjects'], { cwd: ws.dir, env }).code, 0);
  const overrides = { providers: { agents: { assignments: { 'senior-engineer': 'codex' } } } };
  const rt = makeRuntime(ws.dir, env, overrides);
  const write = rt.tasks.create({ title: 'Add the export', objective: 'Add a CSV export to the report page', type: 'implementation', assignedAgent: 'senior-engineer',
    acceptanceCriteria: ['export works', 'tests pass'], files: ['src/report.mjs'] });
  const read = rt.tasks.create({ title: 'Review the export', objective: 'Review it', type: 'code-review', acceptanceCriteria: ['reviewed'] });
  const exec = rt.approvals.request({ action: 'agent.execute', target: `task:${write.id}`, reason: 'Required to run the task' });
  const review = rt.approvals.request({ action: 'agent.execute', target: `task:${read.id}` });
  const run = rt.workflows.start('generic-plan', { objective: 'Plan the export', mode: 'GENERIC_MODE' });
  const mandate = requestMandate(rt, run.id, { requestedBy: 'an agent session', budgetUsd: 5 });
  // A decision gate after work that is done: plan-approval validates clarify and plan.
  const tm = rt.workflows.getRun(run.id).taskMap;
  const done = (id, summary) => rt.state.update('tasks', id, (t) => { t.status = 'COMPLETED'; t.completedAt = new Date().toISOString(); t.result = { output: { summary } }; return t; });
  done(tm.clarify, 'Scope: CSV only.'); done(tm.plan, 'Three tasks, one owner each.');
  const dlv = rt.deliverables.save({ name: 'Task plan', taskId: tm.plan, workflowRunId: run.id, content: { summary: 'plan', content: '1. export' }, producedBy: 'project-manager' });
  const gate = rt.approvals.request({ action: 'decision.approve', target: `gate:${run.id}:plan-approval`, reason: 'Decision gate: Human approval of the plan' });
  // A second objective of the same project: its plan is the next version of the same document.
  const next = rt.workflows.start('generic-plan', { objective: 'Plan the import', mode: 'GENERIC_MODE' });
  const tm2 = rt.workflows.getRun(next.id).taskMap;
  done(tm2.clarify, 'Scope: CSV too.'); done(tm2.plan, 'Two tasks.');
  rt.deliverables.save({ name: 'Task plan', taskId: tm2.plan, workflowRunId: next.id, content: { summary: 'plan', content: '1. import' }, producedBy: 'project-manager' });
  rt.deliverables.save({ name: 'Task plan', taskId: tm2.plan, workflowRunId: next.id, content: { summary: 'plan', content: '1. import, revised' }, producedBy: 'project-manager' });
  const nextGate = rt.approvals.request({ action: 'decision.approve', target: `gate:${next.id}:plan-approval`, reason: 'Decision gate: Approval of the plan' });
  const lost = rt.approvals.request({ action: 'decision.approve', target: 'gate:run-gone-1:plan-approval' });
  ids = { write: write.id, read: read.id, exec: exec.id, review: review.id, run: run.id, mandate: mandate.id, gate: gate.id, lost: lost.id, clarify: tm.clarify, plan: tm.plan, gateTask: tm['plan-approval'], dlv: dlv.id, nextGate: nextGate.id, nextPlan: tm2.plan };
  srv = createApiServer({ root: ws.dir, env, token: TOKEN, overrides });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('an agent run approval names its task and what the run may do', async () => {
  const { json } = await call('/api/v1/approvals?limit=50');
  const a = json.items.find((x) => x.id === ids.exec);
  assert.equal(a.taskId, ids.write, 'the task named only in the target');
  assert.equal(a.subject.kind, 'task');
  assert.equal(a.subject.objective, 'Add a CSV export to the report page');
  assert.equal(a.subject.agent, 'senior-engineer'); assert.equal(a.subject.plannedProvider, 'codex');
  assert.equal(a.subject.readOnly, false);
  assert.deepEqual(a.subject.files, ['src/report.mjs']); assert.deepEqual(a.subject.acceptanceCriteria, ['export works', 'tests pass']);
  assert.equal(json.items.find((x) => x.id === ids.review).subject.readOnly, true, 'a review is read-only');
});

test('a mandate shows its run, its objective and its fixed scope, whatever the requester wrote', async () => {
  const { json } = await call('/api/v1/attention');
  const m = json.pendingApprovals.find((x) => x.id === ids.mandate);
  assert.equal(m.subject.kind, 'run'); assert.equal(m.subject.id, ids.run);
  assert.equal(m.subject.objective, 'Plan the export'); assert.equal(m.subject.workflowId, 'generic-plan');
  assert.equal(m.subject.mandateScope, MANDATE_SCOPE);
  assert.ok(m.subject.tasks > 0);
});

test('the task detail lists the agent run approvals of the task', async () => {
  const { json } = await call(`/api/v1/tasks/${ids.write}`);
  assert.ok(json.approvals.some((x) => x.id === ids.exec), JSON.stringify(json.approvals?.map((x) => x.id)));
});

test('a decision gate shows the work it validates, with its deliverables, and what it starts', async () => {
  const { json } = await call('/api/v1/approvals?limit=50');
  const g = json.items.find((x) => x.id === ids.gate).subject;
  assert.equal(g.kind, 'gate'); assert.equal(g.id, ids.gateTask); assert.equal(g.gate, 'plan-approval');
  assert.equal(g.title, 'Approval of the plan'); assert.equal(g.runId, ids.run); assert.equal(g.workflowId, 'generic-plan');
  assert.equal(g.runObjective, 'Plan the export');
  assert.deepEqual(g.reviewed.map((t) => t.id).sort(), [ids.clarify, ids.plan].sort());
  const plan = g.reviewed.find((t) => t.id === ids.plan);
  assert.equal(plan.summary, 'Three tasks, one owner each.');
  assert.deepEqual(plan.deliverables, [{ id: ids.dlv, name: 'Task plan', version: 1, status: 'DRAFT' }]);
  assert.deepEqual(g.reviewed.find((t) => t.id === ids.clarify).deliverables, []);
  assert.deepEqual(g.unlocks, [], 'nothing follows plan-approval in generic-plan');
  const lost = json.items.find((x) => x.id === ids.lost).subject;
  assert.equal(lost.kind, 'gate'); assert.equal(lost.missing, true);
});

test('from the second objective on, a decision gate gives the version its own task wrote (seen live: "no deliverable")', async () => {
  const { json } = await call('/api/v1/approvals?limit=50');
  const of = (gate, task) => json.items.find((x) => x.id === gate).subject.reviewed.find((t) => t.id === task).deliverables;
  assert.deepEqual(of(ids.nextGate, ids.nextPlan), [{ id: ids.dlv, name: 'Task plan', version: 3, status: 'DRAFT' }], 'the newest version of this task');
  assert.deepEqual(of(ids.gate, ids.plan).map((d) => d.version), [1], 'the first objective keeps its own version');
  const { json: content } = await call(`/api/v1/deliverables/${ids.dlv}/versions/3/content`);
  assert.match(content.text, /import, revised/);
});

test('the task detail says what a task without a document did', async () => {
  const { json } = await call(`/api/v1/tasks/${ids.clarify}`);
  assert.deepEqual(json.deliverables, []);
  assert.equal(json.resultSummary, 'Scope: CSV only.');
  assert.equal((await call(`/api/v1/tasks/${ids.write}`)).json.resultSummary, null, 'no result yet');
});

test('a decision request is linked to its decision step: on the page of the step and in the list', async () => {
  const { json } = await call('/api/v1/approvals?limit=50');
  assert.equal(json.items.find((x) => x.id === ids.gate).taskId, ids.gateTask);
  assert.equal(json.items.find((x) => x.id === ids.lost).taskId, null, 'no step: no link');
  const d = await call(`/api/v1/tasks/${ids.gateTask}`);
  assert.deepEqual(d.json.approvals.map((a) => a.id), [ids.gate]);
});

test('work sent back is followed by a new decision step: a request belongs to the step that made it', async () => {
  const rt = makeRuntime(ws.dir, bareEnv(ws.dir));
  const run = rt.workflows.start('generic-plan', { objective: 'Plan the print', mode: 'GENERIC_MODE' });
  const first = rt.workflows.getRun(run.id).taskMap['plan-approval'];
  const target = `gate:${run.id}:plan-approval`;
  const old = rt.approvals.request({ action: 'decision.approve', target, reason: 'Decision gate: first' });
  rt.state.update('tasks', first, (t) => { t.history = [...(t.history ?? []), { at: new Date().toISOString(), from: 'RUNNING', to: 'BLOCKED', by: 'autopilot', reason: `awaiting approval ${old.id} (decision gate plan-approval)` }]; t.status = 'CANCELLED'; return t; });
  rt.approvals.withdraw(old.id, { by: 'test', reason: 'sent back' });
  const redo = rt.tasks.create({ title: 'The plan, redone', objective: 'redo', type: 'planning', workflowRunId: run.id, acceptanceCriteria: ['done'] });
  const second = rt.tasks.create({ title: 'Approval of the plan', objective: 'decide', type: 'gate', gate: 'plan-approval', workflowRunId: run.id, dependencies: [redo.id], acceptanceCriteria: ['approved'] });
  rt.state.update('tasks', second.id, (t) => { t.createdAt = new Date(Date.now() + 1000).toISOString(); return t; });
  const fresh = rt.approvals.request({ action: 'decision.approve', target, reason: 'Decision gate: second' });
  const { json } = await call('/api/v1/approvals?limit=50');
  const of = (id) => json.items.find((x) => x.id === id);
  assert.equal(of(old.id).taskId, first);
  assert.equal(of(fresh.id).taskId, second.id);
  assert.deepEqual(of(fresh.id).subject.reviewed.map((t) => t.id), [redo.id], 'the work to review is the redone one');
});
