// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Technology choices: a plan lists the technologies the work uses or adds (name, purpose, reason,
// alternatives set aside). They are approved with the plan, by the person or, under a mandate, by the
// agents; a mandate signed before it said so leaves them to the person.
// The list is in the plan deliverable, its PDF, the approval request and the context of the tasks.
// AI calls use the scripted TEST DOUBLE. No live provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, grantAll, WORK_OK, HUMAN } from '../helpers.mjs';
import { Autopilot } from '../../runtime/core/orchestrator/autopilot.mjs';
import { technologyIssues, TECHNOLOGY_LIMITS, TECHNOLOGY_RULES, DECISION_RULES } from '../../runtime/core/orchestrator/work-schema.mjs';
import { missionPrompt } from '../../runtime/adapters/agent-providers/base.mjs';
import { renderMarkdown } from '../../company/deliverables/deliverable-store.mjs';
import { renderExportHtml } from '../../company/deliverables/export.mjs';
import { MANDATE_SCOPE, TECHNOLOGY_GRANT, MAX_REVISIONS } from '../../runtime/core/orchestrator/autonomy.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(50); } }

const NODE = { name: 'Node.js 24', purpose: 'runtime of the command-line tool', reason: 'already used by the project', alternatives: ['Deno'] };
const NODE_TEST = { name: 'node:test', purpose: 'unit tests', reason: 'standard library, no dependency' };
const SQLITE = { name: 'SQLite', purpose: 'storage of the tasks', reason: 'asked by the critic', alternatives: ['JSON file'] };
const task = (key, type, dependsOn = []) => ({ key, title: `Task ${key}`, type, objective: `Produce ${key}`, acceptanceCriteria: [`${key} is done`], dependsOn });
const BREAKDOWN = [task('outline', 'document'), task('draft', 'deliverable', ['outline'])];
const planRule = (technologies) => ({ match: 'TASK: Decompose the objective', json: { ...WORK_OK, content: '## Plan\nOutline, then the draft.', technologies } });
const breakdownRule = { match: 'TASK: Break the plan', json: { ...WORK_OK, content: '## Tasks\n- outline\n- draft', tasks: BREAKDOWN } };
const AGREE = { verdict: 'agree', summary: 'The plan delivers the objective.', issues: [] };
const REVISE = { verdict: 'revise', summary: 'Use SQLite for the storage.', issues: ['Store the tasks in SQLite'] };
const planCritic = (json, after = '') => ({ match: `^OBJECTIVE: [^\\n]*\\n\\nPLAN:\\n${after}`, json });
const acceptance = { match: 'DELIVERED WORK:', json: AGREE };

async function project(rules, mode = 'GENERIC_MODE') {
  const t = tempDir('bs-tech-');
  const env = scriptedEnv(t.dir, rules);
  const rt = () => makeRuntime(t.dir, env, { autopilot: { intervalMs: 300, idleBackoffMs: 100 } });
  await rt().orchestrator.init({ mode });
  return { t, env, rt };
}
const byKey = (rt, runId) => Object.fromEntries(rt().tasks.list({ workflowRunId: runId }).map((x) => [x.workflowKey, x]));
const gateApproval = (rt, runId) => rt().approvals.list().filter((a) => a.target === `gate:${runId}:plan-and-tasks-approval`).at(-1);

test('validation of the technology choices: fields, lengths, duplicates, limit; absent is valid', () => {
  assert.deepEqual(technologyIssues(undefined), []);
  assert.deepEqual(technologyIssues([]), []);
  assert.deepEqual(technologyIssues([NODE, NODE_TEST]), []);
  assert.match(technologyIssues('Node').join(), /must be a list/);
  assert.match(technologyIssues([{ name: 'Node' }]).join(), /purpose is required.*reason is required/);
  assert.match(technologyIssues([NODE, { ...NODE, name: 'node.js 24' }]).join(), /listed twice/);
  assert.match(technologyIssues([{ ...NODE, name: 'x'.repeat(101) }]).join(), /name is required/);
  assert.match(technologyIssues([{ ...NODE, alternatives: ['a', 'b', 'c', 'd', 'e', 'f'] }]).join(), /alternatives must be at most 5/);
  const many = Array.from({ length: TECHNOLOGY_LIMITS.maxTechnologies + 1 }, (_, i) => ({ ...NODE, name: `t${i}` }));
  assert.match(technologyIssues(many).join(), /at most 15 technologies/);
  assert.match(TECHNOLOGY_RULES, /"technologies" array/);
});

test('a planning mission is shown the technologies field and its rules; a breakdown is not', () => {
  const at = (taskType, evidenceRules) => missionPrompt({ id: 'msn-x', kind: 'analysis', taskType, evidenceRules, title: 'T', objective: 'O', acceptanceCriteria: ['done'] });
  const block = (p) => JSON.parse(p.split('KELVYRON_RESULT_BEGIN\n').at(-1).split('\nKELVYRON_RESULT_END')[0]);
  const plan = block(at('planning'));
  assert.ok(Array.isArray(plan.technologies) && plan.technologies[0].name && plan.technologies[0].reason);
  assert.ok(plan.summary && plan.content && plan.criteria);
  assert.equal(block(at('breakdown')).technologies, undefined);
  assert.equal(block(at('analysis')).technologies, undefined);
});

test('the plan deliverable and its PDF show the technology choices once', () => {
  const d = { name: 'Plan', version: 1, taskId: 'tsk-1', workflowRunId: 'run-1', producedBy: 'x', status: 'DRAFT', content: { summary: 'S', content: '## Plan\nSteps.', technologies: [NODE, NODE_TEST] } };
  const md = renderMarkdown(d);
  assert.match(md, /## Technology choices\n\n- \*\*Node\.js 24\*\*: runtime of the command-line tool Reason: already used by the project Set aside: Deno\.\n- \*\*node:test\*\*/);
  const html = renderExportHtml({ deliverable: d, content: d.content, settings: { language: 'fr' }, date: '2026-12-17' });
  assert.match(html, /<h2>Choix techniques<\/h2><ul><li><strong>Node\.js 24<\/strong>: runtime of the command-line tool Raison: already used by the project Écartés: Deno\.<\/li>/);
  // Written by the author as a section of the content: not added a second time.
  const own = { ...d.content, content: '## Choix techniques\n- Node.js 24' };
  assert.equal(renderExportHtml({ deliverable: d, content: own, settings: { language: 'fr' }, date: '2026-12-17' }).match(/<h2>Choix techniques<\/h2>/g).length, 1);
});

// Runs the workflow, granting what it asks except the plan gate, until nothing moves.
async function drive(rt, runId, { gate = false } = {}) {
  for (let i = 0; i < 6; i++) {
    await rt().orchestrator.runWorkflow(runId, { actor: 'test' });
    grantAll(rt(), (a) => gate || a.target !== `gate:${runId}:plan-and-tasks-approval`);
  }
}

test('an invalid technology list fails the plan before any approval', async () => {
  const { t, rt } = await project([planRule([{ name: 'Node' }]), breakdownRule]);
  try {
    const { run } = await rt().orchestrator.plan('Write a todo command-line tool', { autopilot: false });
    await drive(rt, run.id);
    const k = byKey(rt, run.id);
    assert.notEqual(k.plan.status, 'COMPLETED');
    const attempts = k.plan.result.details.attempts;
    assert.ok(attempts.length >= 2 && attempts.every((a) => a.outcome === 'invalid-output' && a.validation.issues.some((i) => /technology 1: purpose is required/.test(i))), JSON.stringify(attempts));
    assert.equal(gateApproval(rt, run.id), undefined, 'nothing asked');
  } finally { t.cleanup(); }
});

test('without a mandate, the person approves the technology choices with the plan; the tasks get them as context', async () => {
  const { t, rt } = await project([planRule([NODE, NODE_TEST]), breakdownRule]);
  try {
    const { run } = await rt().orchestrator.plan('Write a todo command-line tool', { autopilot: false });
    await drive(rt, run.id);
    const req = gateApproval(rt, run.id);
    assert.equal(req.status, 'PENDING');
    assert.match(req.reason, /Technology choices: Node\.js 24, node:test\. Approving creates 2 tasks/);
    const k = byKey(rt, run.id);
    assert.deepEqual(k.plan.result.output.technologies.map((x) => x.name), ['Node.js 24', 'node:test']);
    const dlv = rt().deliverables.list().filter((d) => d.taskId === k.plan.id).at(-1);
    assert.match(readFileSync(join(rt().paths.base, dlv.files.markdown), 'utf8'), /## Technology choices/);
    await drive(rt, run.id, { gate: true });
    const outline = byKey(rt, run.id)['work:outline'];
    assert.ok(outline, 'the tasks were created');
    const ctx = rt().orchestrator.buildContext(outline);
    assert.match(ctx.text, /TECHNOLOGY CHOICES OF THE PLAN \(use these; adding another technology needs the person's approval\): Node\.js 24: runtime of the command-line tool; node:test: unit tests/);
  } finally { t.cleanup(); }
});

test('a planning mission is told to write the decisions in the plan, since no task can ask the person later', async () => {
  assert.match(DECISION_RULES, /no task can ask them anything afterwards/);
  assert.match(DECISION_RULES, /"Decisions" section/);
  const { t, rt } = await project([planRule([NODE]), breakdownRule]);
  try {
    const r = rt();
    const systems = [];
    const invoke = r.ai.invoke.bind(r.ai);
    r.ai.invoke = (req) => { systems.push([req.purpose, req.system]); return invoke(req); };
    const { run } = await r.orchestrator.plan('Write a todo command-line tool', { autopilot: false });
    for (let i = 0; i < 3; i++) await r.orchestrator.runWorkflow(run.id, { actor: 'test' });
    const planning = systems.filter(([p]) => p === 'task:planning');
    assert.ok(planning.length >= 1, JSON.stringify(systems.map(([p]) => p)));
    assert.ok(planning.every(([, sys]) => sys.includes(DECISION_RULES)), 'the planning prompt carries the decision rules');
    assert.ok(systems.filter(([p]) => p !== 'task:planning').every(([, sys]) => !sys?.includes(DECISION_RULES)), 'only the planning prompt');
  } finally { t.cleanup(); }
});

test('with a mandate, the agents approve a plan and its technology choices: nothing is asked', async () => {
  const { rt } = await project([planRule([NODE, NODE_TEST]), breakdownRule, planCritic(AGREE), acceptance]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write a todo command-line tool');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    assert.equal(gateApproval(rt, run.id).approver.decidedBy, 'agents');
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 0);
    assert.equal(rt().workflows.getRun(run.id).deliberation['plan-and-tasks-approval'].escalated, false);
  } finally { pilot.close(); }
});

// A mandate as signed before: its text leaves the technology choices to the person.
function grantEarlierMandate(rt, runId) {
  const earlier = MANDATE_SCOPE.replace(TECHNOLOGY_GRANT, 'decide its plan, task list and acceptance');
  assert.notEqual(earlier, MANDATE_SCOPE);
  const req = rt.approvals.request({ action: 'run.autonomy', target: `run:${runId}`, environment: 'local', scope: `Agents decide for ${runId}`, reason: earlier, requestedBy: HUMAN.name });
  return rt.approvals.grant(req.id, { approver: HUMAN, expiresInMinutes: 60, maxUses: 1 });
}

test('under a mandate signed before the agents could choose technologies, the person still decides them', async () => {
  const { rt } = await project([planRule([NODE, NODE_TEST]), breakdownRule, planCritic(AGREE), acceptance]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write a todo command-line tool');
    grantEarlierMandate(rt(), run.id);
    pilot.start();
    await until(() => gateApproval(rt, run.id)?.status === 'PENDING');
    const req = gateApproval(rt, run.id);
    assert.match(req.reason, /The agents agree on the plan and its tasks \(product-owner: The plan delivers the objective\.\)\. The technology choices are yours to approve: Node\.js 24 \(runtime of the command-line tool\); node:test \(unit tests\)\./);
    assert.equal(req.approver ?? null, null, 'not decided by the agents');
    const d = rt().workflows.getRun(run.id).deliberation['plan-and-tasks-approval'];
    assert.equal(d.escalated, true);
    assert.equal(d.entries.at(-1).summary, 'The technology choices go to you.');
    assert.equal(rt().audit.read({ type: 'deliberation.escalated' }).at(-1).data?.reason ?? rt().audit.read({ type: 'deliberation.escalated' }).at(-1).reason, 'technologies');
    // The critic saw the technologies.
    assert.ok(rt().audit.read({ type: 'deliberation.critique' }).length === 1);
    // The person approves; the gate does not deliberate again, and the rest runs under the mandate.
    grantAll(rt(), (a) => a.target === req.target);
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    assert.equal(gateApproval(rt, run.id).approver.decidedBy, undefined, 'the plan gate was decided by the person');
    assert.equal(rt().approvals.list().filter((a) => a.target === `gate:${run.id}:delivery-acceptance`).at(-1).approver.decidedBy, 'agents', 'the acceptance stays with the agents');
  } finally { pilot.close(); }
});

test('with a mandate and no technology, the agents still decide the plan alone', async () => {
  const { rt } = await project([planRule([]), breakdownRule, planCritic(AGREE), acceptance]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    assert.equal(gateApproval(rt, run.id).approver.decidedBy, 'agents');
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 0);
  } finally { pilot.close(); }
});

test('the critic asks for another technology: the author revises the list, then the agents approve it', async () => {
  const revision = { match: 'FEEDBACK \\(', json: { plan: 'Revised plan: SQLite storage.', technologies: [NODE, SQLITE], tasks: BREAKDOWN, summary: 'Store the tasks in SQLite.' } };
  const { rt } = await project([planRule([NODE]), breakdownRule, planCritic(AGREE, 'Revised plan'), planCritic(REVISE), revision, acceptance]);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write a todo command-line tool');
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    assert.deepEqual(byKey(rt, run.id).plan.result.output.technologies.map((x) => x.name), ['Node.js 24', 'SQLite']);
    assert.equal(gateApproval(rt, run.id).approver.decidedBy, 'agents');
    assert.equal(rt().workflows.getRun(run.id).deliberation['plan-and-tasks-approval'].revisions, 1);
  } finally { pilot.close(); }
});

// A software delivery: a plan, its gate, then the implementation. It has no task list.
const softwarePlan = { match: 'TASK: Prepare implementation plan', json: { ...WORK_OK, content: '## Plan\nChange total.ts, add a test.', technologies: [NODE_TEST] } };
const softwareGate = (rt, runId) => rt().approvals.list().filter((a) => a.target === `gate:${runId}:implementation-plan-approval`).at(-1);
async function softwareRun(rt) {
  const { run } = await rt().orchestrator.plan('Add a total command', { workflowId: 'software-delivery', autopilot: false });
  rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
  // The discovery, the plan and its gate: what follows is an agent mission.
  await rt().orchestrator.runWorkflow(run.id, { actor: 'test', maxTasks: 3 });
  return run;
}

test('with a mandate, the agents approve the implementation plan of a software delivery', async () => {
  const { t, rt } = await project([softwarePlan, planCritic(AGREE)], 'PROJECT_MODE');
  try {
    const run = await softwareRun(rt);
    const g = softwareGate(rt, run.id);
    assert.equal(g.status, 'CONSUMED', g.reason);
    assert.equal(g.approver.decidedBy, 'agents');
    assert.equal(byKey(rt, run.id)['plan-approval'].status, 'COMPLETED');
  } finally { t.cleanup(); }
});

test('the implementation plan is revised by its author until the critic agrees', async () => {
  const revision = { match: 'FEEDBACK \\(', json: { plan: 'Revised plan: storage in SQLite.', technologies: [NODE_TEST, SQLITE], summary: 'Store in SQLite.' } };
  const { t, rt } = await project([softwarePlan, planCritic(AGREE, 'Revised plan'), planCritic(REVISE), revision], 'PROJECT_MODE');
  try {
    const run = await softwareRun(rt);
    assert.equal(softwareGate(rt, run.id).approver.decidedBy, 'agents');
    const plan = byKey(rt, run.id).plan.result.output;
    assert.equal(plan.content, 'Revised plan: storage in SQLite.');
    assert.deepEqual(plan.technologies.map((x) => x.name), ['node:test', 'SQLite']);
    const d = rt().workflows.getRun(run.id).deliberation['implementation-plan-approval'];
    assert.equal(d.revisions, 1);
    assert.equal(d.entries.find((e) => e.role === 'author').agent, 'tech-lead');
  } finally { t.cleanup(); }
});

test('the agents do not agree on an implementation plan: the person decides, with both positions', async () => {
  const revision = { match: 'FEEDBACK \\(', json: { plan: 'Revised plan.', summary: 'Kept the file storage.' } };
  const { t, rt } = await project([softwarePlan, planCritic(REVISE), revision], 'PROJECT_MODE');
  try {
    const run = await softwareRun(rt);
    const g = softwareGate(rt, run.id);
    assert.equal(g.status, 'PENDING');
    assert.match(g.reason, new RegExp(`did not agree after ${MAX_REVISIONS} revisions, and the last objection has no answer .*product-owner: `));
    assert.doesNotMatch(g.reason, /Author \(|Kept the file storage/);
  } finally { t.cleanup(); }
});

// A generic plan stops at its plan. Seen live: the page said the agents decide, the person was asked.
test('with a mandate, the agents decide the plan of a generic plan, revised by its author', async () => {
  const revision = { match: 'FEEDBACK \\(', json: { plan: 'Revised plan: one more step.', summary: 'Added a step.' } };
  const made = await project([planRule([]), planCritic(AGREE, 'Revised plan'), planCritic(REVISE), revision]);
  const pilot = new Autopilot({ runtime: made.rt });
  const { rt } = made;
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide', { workflowId: 'generic-plan' });
    rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
    pilot.start();
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    const g = rt().approvals.list().filter((a) => a.target === `gate:${run.id}:plan-approval`).at(-1);
    assert.equal(g.approver.decidedBy, 'agents', g.reason);
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 0);
    const d = rt().workflows.getRun(run.id).deliberation['plan-approval'];
    assert.equal(d.revisions, 1);
    assert.equal(d.entries.find((e) => e.role === 'author').agent, 'project-manager');
    assert.equal(byKey(rt, run.id).plan.result.output.content, 'Revised plan: one more step.');
  } finally { pilot.close(); }
});
