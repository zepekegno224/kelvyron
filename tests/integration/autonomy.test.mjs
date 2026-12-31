// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Autonomy: with "let the agents decide", a person grants an autonomy mandate for one
// objective. The agents then decide between themselves: a critic reviews the plan and the task list,
// the author revises them, and the person is asked only when they do not agree after two revisions.
// A person can send the plan, or the delivered work, back with a comment instead of rejecting it. Every step the agents take
// alone is a grant derived from the mandate; revoking the mandate revokes them. AI calls use the
// scripted TEST DOUBLE. No live provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, makeRuntime, grantAll, cli, WORK_OK, HUMAN } from '../helpers.mjs';
import { Autopilot } from '../../runtime/core/orchestrator/autopilot.mjs';
import { MAX_REVISIONS, agentReview, grantMandate, mandateFor, mandateTerms, requestMandate } from '../../runtime/core/orchestrator/autonomy.mjs';
import { setAutopilot, startAfterMandate } from '../../runtime/core/orchestrator/autopilot.mjs';

const grantMandateOn = (r, runId) => grantMandate(r, runId, { approver: HUMAN });
const mandateForOn = (r, runId) => mandateFor(r, runId);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(50); } }

const task = (key, type, dependsOn = []) => ({ key, title: `Task ${key}`, type, objective: `Produce ${key}`, acceptanceCriteria: [`${key} is done`], dependsOn });
const BREAKDOWN = [task('outline', 'document'), task('draft', 'deliverable', ['outline'])];
const REVISED = [task('outline', 'document'), task('faq', 'document'), task('draft', 'deliverable', ['outline', 'faq'])];
const breakdownRule = { match: 'TASK: Break the plan', json: { ...WORK_OK, content: '## Tasks\n- outline\n- draft', tasks: BREAKDOWN } };
// The critic sees "OBJECTIVE: ...\n\nPLAN:" (plan review), the author "FEEDBACK (" (revision), the
// acceptance critic "DELIVERED WORK:". Rules are tried in order.
const AGREE = { verdict: 'agree', summary: 'The plan delivers the objective with checkable tasks.', issues: [] };
const REVISE = { verdict: 'revise', summary: 'An FAQ is missing.', issues: ['Add an FAQ task before the draft'] };
const planCritic = (json, after = '') => ({ match: `^OBJECTIVE: [^\\n]*\\n\\nPLAN:\\n${after}`, json });
const revision = { match: 'FEEDBACK \\(', json: { plan: 'Revised plan: outline, FAQ, then the draft.', tasks: REVISED, summary: 'Added an FAQ task before the draft.' } };
const acceptance = (json) => ({ match: 'DELIVERED WORK:', json });

async function project(rules) {
  const t = tempDir('bs-autonomy-');
  const env = scriptedEnv(t.dir, rules);
  const rt = () => makeRuntime(t.dir, env, { autopilot: { intervalMs: 300, idleBackoffMs: 100 } });
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  return { t, env, rt };
}
const byKey = (rt, runId) => Object.fromEntries(rt().tasks.list({ workflowRunId: runId }).map((x) => [x.workflowKey, x]));
const gateApproval = (rt, runId, gate) => rt().approvals.list().filter((a) => a.target === `gate:${runId}:${gate}`).at(-1);

test('with a mandate, the agents agree on the plan and accept the work: no question to the person, every step derived and audited', async () => {
  const { rt } = await project([breakdownRule, planCritic(AGREE), acceptance(AGREE)]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    const mandate = rt().orchestrator.grantMandate(run.id, { approver: HUMAN, budgetUsd: 5 });
    assert.equal(mandate.action, 'run.autonomy');
    assert.equal(mandate.target, `run:${run.id}`);
    assert.match(mandate.reason, /may not delete or overwrite, push, deploy/);
    assert.equal(rt().orchestrator.mandateFor(run.id)?.id, mandate.id);
    pilot.start();
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 0, 'nothing was asked');
    const k = byKey(rt, run.id);
    for (const gate of ['plan-and-tasks-approval', 'delivery-acceptance']) {
      const g = gateApproval(rt, run.id, gate);
      assert.equal(g.status, 'CONSUMED', gate);
      assert.equal(g.approver.derivedFrom, mandate.id);
      assert.equal(g.approver.decidedBy, 'agents');
      assert.equal(g.approver.name, HUMAN.name, 'the authority stays the person who granted the mandate');
      assert.equal(g.deliberation.gate, gate);
      assert.equal(k[gate].result.output.decidedBy, 'agents');
    }
    assert.ok(k['work:faq'] === undefined && k['work:draft'].status === 'COMPLETED');
    const run2 = rt().workflows.getRun(run.id);
    assert.equal(run2.deliberation['plan-and-tasks-approval'].critiques, 1);
    assert.equal(run2.deliberation['plan-and-tasks-approval'].revisions, 0);
    assert.equal(run2.deliberation['plan-and-tasks-approval'].entries[0].verdict, 'agree');
    const types = new Set(rt().audit.read().map((e) => e.type));
    for (const t of ['autonomy.granted', 'approval.derived', 'deliberation.critique']) assert.ok(types.has(t), t);
    assert.equal(rt().audit.verify().valid, true);
  } finally { pilot.close(); }
});

test('the critic asks for changes, the author revises the plan and the tasks, then they agree', async () => {
  const made = await project([breakdownRule, planCritic(AGREE, 'Revised plan'), planCritic(REVISE), { ...revision, json: { ...revision.json, summary: `${'Added an FAQ task. '.repeat(70)}End.` } }, acceptance(AGREE)]);
  const { rt } = made;
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => byKey(rt, run.id)['work:faq']);
    const k = byKey(rt, run.id);
    assert.deepEqual(k.breakdown.result.output.tasks.map((x) => x.key), ['outline', 'faq', 'draft'], 'the revised list is the one created');
    assert.match(k.plan.result.output.content, /Revised plan/);
    assert.ok(k.plan.result.output.summary.endsWith('End.'), 'a long summary is not cut');
    // The revised versions are recorded like the first ones, so "task show" reads them (seen live:
    // the id alone was kept and the command crashed). A record that kept the id alone still shows.
    for (const x of [k.plan, k.breakdown]) assert.match(x.result.deliverable.files.markdown, /\.md$/);
    const { t: dir, env } = made;
    const shown = () => cli(['task', 'show', k.plan.id], { cwd: dir.dir, env });
    assert.match(shown().out, /Deliverable: \S+\.md/, shown().err);
    rt().state.update('tasks', k.plan.id, (x) => { x.result.deliverable = x.result.deliverable.id; return x; });
    assert.match(shown().out, /Deliverable: \S+\.md/, shown().err);
    const versions = rt().deliverables.list().filter((d) => d.taskId === k.plan.id);
    assert.ok(versions.length >= 1);
    const d = rt().workflows.getRun(run.id).deliberation['plan-and-tasks-approval'];
    assert.equal(d.revisions, 1);
    assert.equal(d.critiques, 2);
    assert.deepEqual(d.entries.map((e) => e.role), ['critic', 'author', 'critic']);
    assert.equal(gateApproval(rt, run.id, 'plan-and-tasks-approval').deliberation.revisions, 1);
    assert.ok(rt().audit.read({ type: 'deliberation.revised' }).length === 1);
  } finally { pilot.close(); }
});

test(`no agreement after ${MAX_REVISIONS} revisions: the person decides, with both positions summarized`, async () => {
  const { rt } = await project([breakdownRule, planCritic(REVISE), revision]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => gateApproval(rt, run.id, 'plan-and-tasks-approval')?.status === 'PENDING');
    const req = gateApproval(rt, run.id, 'plan-and-tasks-approval');
    assert.match(req.reason, /The agents did not agree after 2 revisions, and the last objection has no answer \(the plan has not changed since it\)\. product-owner: An FAQ is missing\. Issues: Add an FAQ task before the draft/);
    // Seen live: the author's answer to the objection before followed the last one, which read as answered.
    assert.doesNotMatch(req.reason, /Author \(|Added an FAQ task/);
    const d = rt().workflows.getRun(run.id).deliberation['plan-and-tasks-approval'];
    assert.equal(d.revisions, MAX_REVISIONS);
    assert.equal(d.critiques, MAX_REVISIONS + 1);
    assert.equal(d.escalated, true);
    assert.equal(byKey(rt, run.id)['plan-and-tasks-approval'].status, 'BLOCKED');
    // The person decides; the gate does not deliberate again.
    grantAll(rt(), (a) => a.target === req.target);
    await until(() => byKey(rt, run.id)['work:faq']);
    assert.ok(rt().audit.read({ type: 'deliberation.escalated' }).length === 1);
  } finally { pilot.close(); }
});

test('acceptance: when the critic does not accept the work and names no task to redo, the person decides with the critique', async () => {
  const { rt } = await project([breakdownRule, planCritic(AGREE), acceptance({ verdict: 'revise', summary: 'The draft misses the setup section.', issues: ['Add the setup section'] })]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => gateApproval(rt, run.id, 'delivery-acceptance')?.status === 'PENDING');
    assert.match(gateApproval(rt, run.id, 'delivery-acceptance').reason, /The product-owner does not accept the delivered work \(it named no task to redo\): The draft misses the setup section\. Issues: Add the setup section/);
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 1);
  } finally { pilot.close(); }
});

test('acceptance: the critic names the task to redo, the agents redo it with the critique, a new acceptance follows and they agree', async () => {
  const NOT_YET = { verdict: 'revise', summary: 'The draft misses the setup section.', issues: ['Add the setup section'], redo: ['[draft]'] };
  // The critic sees the reworked task the second time ("(rework 1)"): it agrees then.
  const { rt } = await project([breakdownRule, planCritic(AGREE), { match: 'DELIVERED WORK:[\\s\\S]*\\(rework 1\\)', json: AGREE }, acceptance(NOT_YET)]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 0, 'nothing was asked');
    const k = byKey(rt, run.id);
    // The first acceptance was superseded, not approved.
    assert.equal(k['delivery-acceptance'].status, 'CANCELLED');
    assert.match(k['delivery-acceptance'].result.superseded, /rework/);
    assert.equal(k['delivery-acceptance'].result.output.decision, 'REWORK');
    // Only the named task was redone, after its first version, with the critique in its objective.
    const redo = k['work:draft~r1'];
    assert.ok(redo, 'a new version of the draft');
    assert.equal(k['work:outline~r1'], undefined);
    assert.equal(redo.status, 'COMPLETED');
    assert.ok(redo.dependencies.includes(k['work:draft'].id), 'the previous result is in its context');
    // Seen live: a rework depended only on its previous version and lost the review it had to apply.
    assert.ok(redo.dependencies.includes(k['work:outline'].id), 'and what the first version depended on');
    assert.match(redo.objective, /^Produce draft/);
    assert.match(redo.objective, /Rework 1 of 2: the product-owner did not accept the delivered work\.\nThe draft misses the setup section\.\n- Add the setup section/);
    assert.equal(redo.title, 'Task draft (rework 1)');
    assert.equal(redo.inputs.reworkOf, k['work:draft'].id);
    // The new acceptance waited for the rework, then the agents agreed.
    const gate2 = k['delivery-acceptance~r1'];
    assert.equal(gate2.gate, 'delivery-acceptance');
    assert.ok(gate2.dependencies.includes(redo.id));
    assert.equal(gate2.status, 'COMPLETED');
    assert.equal(gate2.result.output.decidedBy, 'agents');
    const d = rt().workflows.getRun(run.id).deliberation['delivery-acceptance'];
    assert.equal(d.revisions, 1);
    assert.equal(d.critiques, 2);
    assert.deepEqual(d.entries.map((e) => e.role), ['critic', 'system', 'critic']);
    assert.match(d.entries[1].summary, /Sent back for rework \(1 of 2\): Task draft\./);
    assert.ok(rt().audit.read({ type: 'deliberation.rework' }).length === 1);
    // The run view lists the rework and the new acceptance as steps of the run.
    const steps = rt().workflows.getRun(run.id).dynamicSteps.map((x) => x.key);
    assert.ok(steps.includes('work:draft~r1') && steps.includes('delivery-acceptance~r1'));
  } finally { pilot.close(); }
});

test('acceptance: after two reworks the critic still disagrees, the person decides; a critique naming no task goes to the person at once', async () => {
  const NEVER = { verdict: 'revise', summary: 'Still not right.', issues: ['Fix the draft'], redo: ['draft', 'no-such-task'] };
  const { rt } = await project([breakdownRule, planCritic(AGREE), acceptance(NEVER)]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => rt().approvals.list({ status: 'PENDING' }).some((a) => a.target === `gate:${run.id}:delivery-acceptance`));
    const k = byKey(rt, run.id);
    assert.ok(k['work:draft~r1'] && k['work:draft~r2'], 'two reworks');
    assert.equal(k['work:draft~r3'], undefined, 'never a third');
    assert.ok(k['work:draft~r2'].dependencies.includes(k['work:draft~r1'].id));
    assert.match(k['work:draft~r2'].objective, /^Produce draft \(for: Write an onboarding guide\)\n\nRework 2 of 2/, 'the original objective, not the rework of a rework');
    assert.equal(k['work:draft~r2'].objective.match(/Rework \d of/g).length, 1);
    assert.equal(k['delivery-acceptance'].status, 'CANCELLED');
    assert.equal(k['delivery-acceptance~r1'].status, 'CANCELLED');
    assert.equal(k['delivery-acceptance~r2'].status, 'BLOCKED');
    assert.match(gateApproval(rt, run.id, 'delivery-acceptance').reason, /does not accept the delivered work \(after 2 reworks\): Still not right\./);
  } finally { pilot.close(); }
  // No task named: the person decides, nothing is redone.
  const vague = await project([breakdownRule, planCritic(AGREE), acceptance({ verdict: 'revise', summary: 'Not good enough.', issues: ['Be better'], redo: [] })]);
  const pilot2 = new Autopilot({ runtime: vague.rt });
  try {
    const { run } = await vague.rt().orchestrator.plan('Write an onboarding guide');
    vague.rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot2.start();
    await until(() => gateApproval(vague.rt, run.id, 'delivery-acceptance')?.status === 'PENDING');
    assert.match(gateApproval(vague.rt, run.id, 'delivery-acceptance').reason, /\(it named no task to redo\): Not good enough\./);
    assert.equal(Object.keys(byKey(vague.rt, run.id)).filter((x) => x.includes('~r')).length, 0);
  } finally { pilot2.close(); }
});

test('request changes: the pending decision is withdrawn, the author revises with the comment, the person decides again', async () => {
  const { rt } = await project([breakdownRule, revision]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    pilot.start();
    await until(() => gateApproval(rt, run.id, 'plan-and-tasks-approval')?.status === 'PENDING');
    const first = gateApproval(rt, run.id, 'plan-and-tasks-approval');
    assert.throws(() => rt().orchestrator.requestChanges(run.id, { feedback: 'x', by: 'test-owner' }), /3 to 4000 characters/);
    rt().orchestrator.requestChanges(run.id, { feedback: 'Add an FAQ before the draft.', by: 'test-owner' });
    const withdrawn = rt().approvals.list().find((a) => a.id === first.id);
    assert.equal(withdrawn.status, 'REVOKED');
    assert.equal(withdrawn.withdrawn, true);
    await until(() => { const a = gateApproval(rt, run.id, 'plan-and-tasks-approval'); return a.id !== first.id && a.status === 'PENDING'; });
    const k = byKey(rt, run.id);
    assert.deepEqual(k.breakdown.result.output.tasks.map((x) => x.key), ['outline', 'faq', 'draft']);
    assert.match(gateApproval(rt, run.id, 'plan-and-tasks-approval').reason, /faq \(document\)/);
    const d = rt().workflows.getRun(run.id).deliberation['plan-and-tasks-approval'];
    assert.equal(d.pendingRevision, null);
    assert.deepEqual(d.entries.map((e) => e.role), ['person', 'author']);
    assert.throws(() => rt().orchestrator.requestChanges('wrun-unknown', { feedback: 'Add an FAQ.', by: 'test-owner' }));
    assert.ok(rt().audit.read({ type: 'objective.changes_requested' }).length === 1);
    assert.ok(rt().audit.read({ type: 'approval.withdrawn' }).length === 1);
  } finally { pilot.close(); }
});

test('request changes at the acceptance: the agents redo the tasks the person chose with the comment, then the person accepts again', async () => {
  const { rt } = await project([breakdownRule]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    pilot.start();
    await until(() => gateApproval(rt, run.id, 'plan-and-tasks-approval')?.status === 'PENDING');
    grantAll(rt());
    await until(() => gateApproval(rt, run.id, 'delivery-acceptance')?.status === 'PENDING');
    const first = gateApproval(rt, run.id, 'delivery-acceptance');
    // Checked before anything changes.
    assert.throws(() => rt().orchestrator.requestChanges(run.id, { feedback: 'Add the setup section.', by: 'test-owner', tasks: ['no-such-task'] }), /Not a delivered task of this objective: no-such-task/);
    assert.throws(() => rt().orchestrator.requestChanges(run.id, { feedback: 'Add the setup section.', by: 'test-owner', tasks: ['Bad Key'] }), /1 to 12 delivered tasks/);
    assert.equal(rt().approvals.list().find((a) => a.id === first.id).status, 'PENDING');
    assert.equal(Object.keys(byKey(rt, run.id)).filter((x) => x.includes('~r')).length, 0);

    const sent = rt().orchestrator.requestChanges(run.id, { feedback: 'Add the setup section.', by: 'test-owner', tasks: ['draft'] });
    assert.equal(sent.sentBack, 'work');
    const withdrawn = rt().approvals.list().find((a) => a.id === first.id);
    assert.equal(withdrawn.status, 'REVOKED');
    assert.equal(withdrawn.withdrawn, true);
    let k = byKey(rt, run.id);
    // The acceptance that waited is superseded; only the chosen task is redone, with the comment.
    assert.equal(k['delivery-acceptance'].status, 'CANCELLED');
    assert.equal(k['delivery-acceptance'].result.output.decision, 'REWORK');
    assert.equal(k['delivery-acceptance'].result.output.decidedBy, 'person');
    assert.equal(k['work:outline~r1'], undefined);
    const redo = k['work:draft~r1'];
    assert.ok(redo.dependencies.includes(k['work:draft'].id), 'the previous result is in its context');
    assert.match(redo.objective, /^Produce draft \(for: Write an onboarding guide\)\n\nRework 1: the person who accepts the work \(test-owner\) sent it back\.\nAdd the setup section\.\nThe previous result/);
    assert.equal(redo.title, 'Task draft (rework 1)');
    // The agents redo it, then the person is asked again (no mandate).
    await until(() => { const a = gateApproval(rt, run.id, 'delivery-acceptance'); return a.id !== first.id && a.status === 'PENDING'; });
    k = byKey(rt, run.id);
    assert.equal(k['work:draft~r1'].status, 'COMPLETED');
    assert.equal(k['delivery-acceptance~r1'].status, 'BLOCKED');
    assert.ok(k['delivery-acceptance~r1'].dependencies.includes(redo.id));
    let d = rt().workflows.getRun(run.id).deliberation['delivery-acceptance'];
    assert.deepEqual(d.entries.map((e) => e.role), ['person', 'system']);
    assert.equal(d.personReworks, 1);
    assert.equal(d.revisions, 0, 'a person\'s rework does not count against the agents\' limit');
    assert.match(d.entries[1].summary, /^Sent back by test-owner: Task draft\./);
    assert.equal(rt().audit.read({ type: 'objective.rework_requested' }).length, 1);

    // Without naming tasks: every delivered task, in the order of their dependencies.
    const second = gateApproval(rt, run.id, 'delivery-acceptance');
    rt().orchestrator.requestChanges(run.id, { feedback: 'Shorter, please.', by: 'test-owner' });
    k = byKey(rt, run.id);
    assert.ok(k['work:outline~r2'] && k['work:draft~r2'], 'both redone, in round 2');
    assert.ok(k['work:draft~r2'].dependencies.includes(k['work:draft~r1'].id));
    assert.ok(k['work:draft~r2'].dependencies.includes(k['work:outline~r2'].id), 'the draft still comes after the outline');
    assert.equal(k['delivery-acceptance~r1'].status, 'CANCELLED');
    await until(() => { const a = gateApproval(rt, run.id, 'delivery-acceptance'); return a.id !== second.id && a.status === 'PENDING'; });
    grantAll(rt());
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    d = rt().workflows.getRun(run.id).deliberation['delivery-acceptance'];
    assert.equal(d.personReworks, 2);
    assert.equal(byKey(rt, run.id)['delivery-acceptance~r2'].status, 'COMPLETED');
    // Nothing waits any more: nothing to send back.
    assert.throws(() => rt().orchestrator.requestChanges(run.id, { feedback: 'One more thing.', by: 'test-owner' }), /not waiting for your decision/);
  } finally { pilot.close(); }
});

test('request changes at the acceptance under a mandate: after the agents escalate, the person sends the work back and the critic reviews the rework', async () => {
  // The critic names no task the first time (escalation), and agrees once it sees the rework.
  const { rt } = await project([breakdownRule, planCritic(AGREE), { match: 'DELIVERED WORK:[\\s\\S]*\\(rework 1\\)', json: AGREE },
    acceptance({ verdict: 'revise', summary: 'Not good enough.', issues: ['Be better'], redo: [] })]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => gateApproval(rt, run.id, 'delivery-acceptance')?.status === 'PENDING');
    assert.equal(rt().workflows.getRun(run.id).deliberation['delivery-acceptance'].escalated, true);
    rt().orchestrator.requestChanges(run.id, { feedback: 'Add the setup section.', by: 'test-owner', tasks: ['draft'] });
    assert.equal(rt().workflows.getRun(run.id).deliberation['delivery-acceptance'].escalated, false, 'the agents review the rework');
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    const k = byKey(rt, run.id);
    assert.equal(k['delivery-acceptance~r1'].result.output.decidedBy, 'agents');
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 0, 'nothing else was asked');
  } finally { pilot.close(); }
});

test('a mandate asked for with the objective (daemon mode, from the web) starts its run once decided in a terminal; a terminal grants it for 7 days, once', async () => {
  const { rt } = await project([breakdownRule, planCritic(AGREE)]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide', { autopilot: false });
    const req = requestMandate(rt(), run.id, { requestedBy: 'web:owner', startWhenDecided: true });
    assert.equal(rt().workflows.getRun(run.id).awaitingMandate, req.id);
    await pilot.tick();
    assert.equal(rt().workflows.getRun(run.id).autopilot ?? null, null, 'nothing starts before the decision');
    assert.ok(!rt().tasks.list({ workflowRunId: run.id }).some((t) => ['RUNNING', 'COMPLETED'].includes(t.status)));
    // Decided in a terminal (another process than the one running the autopilot), on the terminal's terms.
    rt().approvals.grant(req.id, { approver: HUMAN, ...mandateTerms() });
    const g = rt().approvals.list().find((a) => a.id === req.id);
    assert.equal(g.maxUses, 1);
    assert.ok(Math.abs(Date.parse(g.expiresAt) - Date.now() - 7 * 24 * 3600 * 1000) < 60000, 'valid 7 days');
    pilot.start();
    await until(() => rt().tasks.list({ workflowRunId: run.id }).some((t) => t.status === 'COMPLETED'));
    const r = rt().workflows.getRun(run.id);
    assert.equal(r.awaitingMandate, undefined);
    assert.equal(r.autopilot.enabled, true);
    assert.equal(r.autopilot.by, 'autopilot');
    assert.ok(mandateForOn(rt(), run.id), 'the agents decide');
    assert.deepEqual(rt().audit.read({ type: 'autonomy.decided.start' }).map((e) => [e.data.runId, e.data.decision]), [[run.id, 'APPROVED']]);
  } finally { pilot.close(); }
  // Rejected: the run starts too, and the person decides each step.
  const second = await project([breakdownRule]);
  const r2 = (await second.rt().orchestrator.plan('Write an onboarding guide', { autopilot: false })).run;
  const req2 = requestMandate(second.rt(), r2.id, { requestedBy: 'web:owner', startWhenDecided: true });
  assert.equal(startAfterMandate(second.rt(), r2.id, 'human'), false, 'still pending');
  second.rt().approvals.reject(req2.id, { approver: HUMAN, reason: 'I decide' });
  assert.equal(startAfterMandate(second.rt(), r2.id, 'human'), true);
  assert.equal(second.rt().workflows.getRun(r2.id).autopilot.enabled, true);
  assert.equal(mandateForOn(second.rt(), r2.id), null);
  assert.equal(startAfterMandate(second.rt(), r2.id, 'human'), false, 'once');
  // A run a person paused meanwhile stays paused.
  const r3 = (await second.rt().orchestrator.plan('Write a style guide', { autopilot: false })).run;
  const req3 = requestMandate(second.rt(), r3.id, { requestedBy: 'web:owner', startWhenDecided: true });
  setAutopilot(second.rt(), r3.id, { enabled: false, by: 'human', reason: 'not now' });
  second.rt().approvals.grant(req3.id, { approver: HUMAN, ...mandateTerms() });
  assert.equal(startAfterMandate(second.rt(), r3.id, 'human'), false);
  assert.equal(second.rt().workflows.getRun(r3.id).autopilot.enabled, false);
  assert.equal(second.rt().workflows.getRun(r3.id).awaitingMandate, undefined);
  // The terminal's terms: never another lifetime or number of uses.
  assert.deepEqual(mandateTerms({ expires: 10080, uses: 1 }), { expiresInMinutes: 10080, maxUses: 1 });
  assert.throws(() => mandateTerms({ expires: 60 }), /always granted for 7 days, once/);
  assert.throws(() => mandateTerms({ uses: 2 }), /always granted for 7 days, once/);
});

test('mandate rules: human on a trusted channel only; in daemon mode only a mandate the daemon signed counts; revoking it revokes what was derived from it', async () => {
  const { rt } = await project([breakdownRule, planCritic(AGREE), acceptance(AGREE)]);
  const { run } = await rt().orchestrator.plan('Write an onboarding guide');
  assert.throws(() => rt().orchestrator.grantMandate(run.id, { approver: { name: 'bot', channel: 'cli-tty', kind: 'agent' } }));
  assert.throws(() => rt().orchestrator.grantMandate(run.id, { approver: { name: 'x', channel: 'api', kind: 'human' } }));
  const daemon = rt();
  // Daemon mode: the daemon signs the mandate only with the person's passphrase or passkey (here it
  // refuses, as a daemon does on a wrong passphrase); nothing is granted.
  daemon.approvals.remote = { grant: () => { throw new Error('separate approver identity: wrong approver passphrase; nothing was approved'); }, verifyGrant: () => null };
  assert.throws(() => grantMandateOn(daemon, run.id), /separate approver identity/);
  const mandate = rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
  // In daemon mode a mandate the daemon did not sign (granted in-process) covers nothing and derives nothing.
  assert.equal(mandateForOn(daemon, run.id), null);
  const t0 = daemon.approvals.request({ action: 'agent.execute', target: 'task:task-unsigned', environment: 'local', reason: 'test', requestedBy: 'test' });
  assert.throws(() => daemon.approvals.grantDerived(t0.id, { parentId: mandate.id, runId: run.id, by: 'test' }), /no valid grant of the approval daemon/);
  daemon.approvals.remote = null;
  // A derived decision without deliberation is refused; with one it is granted.
  const req = rt().approvals.request({ action: 'decision.approve', target: `gate:${run.id}:plan-and-tasks-approval`, environment: 'local', reason: 'test', requestedBy: 'test' });
  assert.throws(() => rt().approvals.grantDerived(req.id, { parentId: mandate.id, runId: run.id, by: 'test' }), /deliberation/);
  const child = rt().approvals.grantDerived(req.id, { parentId: mandate.id, runId: run.id, by: 'test', deliberation: { gate: 'plan-and-tasks-approval' } });
  assert.equal(child.status, 'APPROVED');
  // Another run's gate is out of the mandate.
  const other = rt().approvals.request({ action: 'decision.approve', target: 'gate:wrun-other:plan-and-tasks-approval', environment: 'local', reason: 'test', requestedBy: 'test' });
  assert.throws(() => rt().approvals.grantDerived(other.id, { parentId: mandate.id, runId: run.id, by: 'test', deliberation: {} }));
  // Destructive or unknown actions are never derivable.
  const del = rt().approvals.request({ action: 'filesystem.delete', target: 'src/', environment: 'local', reason: 'test', requestedBy: 'test' });
  assert.throws(() => rt().approvals.grantDerived(del.id, { parentId: mandate.id, runId: run.id, by: 'test' }));
  // A remote model call is derivable only bound to a task.
  const ai = rt().approvals.request({ action: 'ai.invoke.remote', target: 'provider:anthropic', environment: 'local', reason: 'test', requestedBy: 'test' });
  assert.throws(() => rt().approvals.grantDerived(ai.id, { parentId: mandate.id, runId: run.id, by: 'test' }));
  const aiTask = rt().approvals.request({ action: 'ai.invoke.remote', target: 'provider:anthropic', environment: 'local', reason: 'test', requestedBy: 'test', context: { taskId: 'task-x' } });
  assert.equal(rt().approvals.grantDerived(aiTask.id, { parentId: mandate.id, runId: run.id, by: 'test' }).status, 'APPROVED');
  // Revoking the mandate revokes the derived grants still usable.
  rt().approvals.decide(mandate.id, 'REVOKED', { approver: HUMAN, reason: 'taking back the decisions' });
  assert.equal(rt().approvals.list().find((a) => a.id === child.id).status, 'REVOKED');
  assert.equal(rt().approvals.list().find((a) => a.id === aiTask.id).status, 'REVOKED');
  assert.equal(rt().orchestrator.mandateFor(run.id), null);
});

test('under a mandate, a result the checks left undecided is settled by the critic; without one it waits for a person', async () => {
  const noEvidence = { ...WORK_OK, criteria: [{ criterion: 'c0', met: true, evidence: '' }] };
  const rules = [{ match: '\\n\\nRESULT:\\n', json: { verdict: 'agree', summary: 'Every criterion is met.', issues: [] } }, planCritic(AGREE), acceptance(AGREE), breakdownRule, { match: 'Produce draft', json: noEvidence }];
  for (const withMandate of [true, false]) {
    const { rt } = await project(rules);
    const pilot = new Autopilot({ runtime: rt });
    try {
      const { run } = await rt().orchestrator.plan('Write an onboarding guide');
      if (withMandate) rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
      pilot.start();
      if (!withMandate) { await until(() => gateApproval(rt, run.id, 'plan-and-tasks-approval')?.status === 'PENDING'); grantAll(rt()); }
      const draft = await until(() => { const d = byKey(rt, run.id)['work:draft']; return d && ['COMPLETED', 'REVIEW', 'FAILED'].includes(d.status) ? d : null; });
      if (withMandate) {
        assert.equal(draft.status, 'COMPLETED');
        assert.equal(draft.validation.status, 'PASS');
        assert.equal(draft.validation.results.at(-1).method, 'agents');
        assert.match(draft.validation.reviewedBy, /product-owner \(agents, mandate /);
        assert.equal(rt().audit.read({ type: 'deliberation.review' }).length, 1);
      } else {
        assert.equal(draft.status, 'REVIEW', 'without a mandate the person reviews');
        assert.equal(rt().audit.read({ type: 'deliberation.review' }).length, 0);
      }
    } finally { pilot.close(); }
  }
});

test('under a mandate, the critic of an undecided review reads what the reviewer could not check', async () => {
  const unchecked = { match: 'NOT CHECKED by the reviewer: no server', json: { verdict: 'revise', summary: 'The server was never tried.', issues: ['try the server'] } };
  const { rt } = await project([unchecked, planCritic(AGREE), acceptance(AGREE), breakdownRule]);
  const { run } = await rt().orchestrator.plan('Write an onboarding guide', { autopilot: false });
  rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
  const review = { ...rt().tasks.list({ workflowRunId: run.id })[0], type: 'code-review', acceptanceCriteria: ['the server answers'],
    result: { output: { summary: 'Read the code', verdict: 'APPROVE', assessedCriteria: [], criteria: [{ criterion: 'the server answers', met: null, evidence: 'NOT CHECKED by the reviewer: no server' }] } } };
  const verdict = await agentReview(rt().orchestrator, review, 'test');
  assert.equal(verdict?.accept, false, JSON.stringify(verdict));
});

test('CLI: --agents-decide needs the approver in an interactive terminal (nothing is created otherwise); objective revise only while the plan waits', async () => {
  const { t, env, rt } = await project([breakdownRule]);
  const r = cli(['plan', 'Write an onboarding guide', '--agents-decide'], { cwd: t.dir, env });
  assert.equal(r.code, 4, r.err);
  assert.match(r.err, /interactive terminal/);
  assert.equal(rt().workflows.runs().length, 0, 'no run without the mandate');
  const p = JSON.parse(cli(['--json', 'plan', 'Write an onboarding guide', '--no-autopilot'], { cwd: t.dir, env }).out);
  const rv = cli(['objective', 'revise', p.run.id, '--text', 'Add an FAQ'], { cwd: t.dir, env });
  assert.equal(rv.code, 6, rv.err);
  assert.match(rv.err, /not waiting for your decision/);
  assert.equal(cli(['objective', 'revise', p.run.id], { cwd: t.dir, env }).code, 2);
  assert.equal(cli(['objective', 'revise', p.run.id, '--text', 'Add an FAQ', '--tasks', ','], { cwd: t.dir, env }).code, 2, 'tasks named, but none');
});
