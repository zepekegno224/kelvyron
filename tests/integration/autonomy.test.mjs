// Autonomy (phase 8): with "let the agents decide", a person grants an autonomy mandate for one
// objective. The agents then decide between themselves: a critic reviews the plan and the task list,
// the author revises them, and the person is asked only when they do not agree after two revisions.
// A person can send the plan back with a comment instead of rejecting it. Every step the agents take
// alone is a grant derived from the mandate; revoking the mandate revokes them. AI calls use the
// scripted TEST DOUBLE. No live provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, makeRuntime, grantAll, cli, WORK_OK, HUMAN } from '../helpers.mjs';
import { Autopilot } from '../../runtime/core/orchestrator/autopilot.mjs';
import { MAX_REVISIONS, grantMandate, mandateFor } from '../../runtime/core/orchestrator/autonomy.mjs';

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
  const { rt } = await project([breakdownRule, planCritic(AGREE, 'Revised plan'), planCritic(REVISE), revision, acceptance(AGREE)]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => byKey(rt, run.id)['work:faq']);
    const k = byKey(rt, run.id);
    assert.deepEqual(k.breakdown.result.output.tasks.map((x) => x.key), ['outline', 'faq', 'draft'], 'the revised list is the one created');
    assert.match(k.plan.result.output.content, /Revised plan/);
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
    assert.match(req.reason, /The agents did not agree after 2 revisions\. product-owner: An FAQ is missing\. Issues: Add an FAQ task before the draft Author \(project-manager\): Added an FAQ task/);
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

test('acceptance: when the critic does not accept the work, the person decides with the critique', async () => {
  const { rt } = await project([breakdownRule, planCritic(AGREE), acceptance({ verdict: 'revise', summary: 'The draft misses the setup section.', issues: ['Add the setup section'] })]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => gateApproval(rt, run.id, 'delivery-acceptance')?.status === 'PENDING');
    assert.match(gateApproval(rt, run.id, 'delivery-acceptance').reason, /The product-owner does not accept the delivered work: The draft misses the setup section\. Issues: Add the setup section/);
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 1);
  } finally { pilot.close(); }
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
});
