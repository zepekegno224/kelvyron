// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Objective delivery (workflow version 2.0.1): the default GENERIC workflow plans the objective,
// breaks the plan into tasks, shows the plan and the task list to a person in one decision
// (plan-and-tasks-approval gate), creates the approved tasks in the run with their agents and
// dependencies, runs them by itself (autopilot) and ends with an acceptance gate. That one
// decision also covers the agent runs of the created tasks (derived agent.execute grants). A proposal that is invalid (cycle, unknown dependency, unknown type, too
// many tasks, path outside the project, type nobody executes) is refused before approval, and checked
// again before creation. AI calls use the scripted TEST DOUBLE. No live provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, makeRuntime, grantAll, cli, WORK_OK, HUMAN } from '../helpers.mjs';
import { Autopilot } from '../../runtime/core/orchestrator/autopilot.mjs';
import { breakdownIssues, BREAKDOWN_LIMITS, BREAKDOWN_RULES } from '../../runtime/core/orchestrator/work-schema.mjs';
import { BREAKDOWN_RULES_HINT, PLAN_CRITIC_RULES, WORK_CRITIC_RULES, deliveredWork } from '../../runtime/core/orchestrator/autonomy.mjs';
import { criterionCommand } from '../../runtime/core/validation/quality-gates.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(50); } }

const task = (key, type, dependsOn = [], extra = {}) => ({ key, title: `Task ${key}`, type, objective: `Produce ${key}`, acceptanceCriteria: [`${key} is done`], dependsOn, ...extra });
const BREAKDOWN = [task('outline', 'document'), task('market-notes', 'analysis'), task('draft', 'deliverable', ['outline', 'market-notes']), task('check', 'review', ['draft'])];
// The breakdown task answers with the usual work fields plus the task list.
const breakdownRule = (tasks) => ({ match: 'TASK: Break the plan', json: { ...WORK_OK, content: '## Tasks\n- outline\n- draft', tasks } });

async function project(rules, overrides = {}) {
  const t = tempDir('bs-objective-');
  const env = scriptedEnv(t.dir, rules);
  const rt = () => makeRuntime(t.dir, env, overrides);
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  return { t, env, rt };
}
const byKey = (rt, runId) => Object.fromEntries(rt().tasks.list({ workflowRunId: runId }).map((x) => [x.workflowKey, x]));
const gateApproval = (rt, runId, gate) => rt().approvals.list().find((a) => a.target === `gate:${runId}:${gate}`);

test('validation of a proposed breakdown: structure, dependencies, paths and agents', () => {
  const match = (type) => (type === 'deliverable' ? [] : ['someone']);
  assert.deepEqual(breakdownIssues(BREAKDOWN.filter((x) => x.type !== 'deliverable').map((x) => ({ ...x, dependsOn: [] }))), []);
  const issues = (tasks, opts) => breakdownIssues(tasks, opts).join(' | ');
  assert.match(issues([]), /at least one task/);
  assert.match(issues(undefined), /at least one task/);
  assert.match(issues(Array.from({ length: BREAKDOWN_LIMITS.maxTasks + 1 }, (_, i) => task(`t${i}`, 'document'))), /at most 12 tasks/);
  assert.match(issues([task('a', 'document', ['b']), task('b', 'document', ['a'])]), /circular dependencies between a, b/);
  assert.match(issues([task('a', 'document', ['a'])]), /a depends on itself/);
  assert.match(issues([task('a', 'document', ['ghost'])]), /a depends on unknown task ghost/);
  assert.match(issues([task('a', 'document'), task('a', 'analysis')]), /duplicate key a/);
  assert.match(issues([task('Bad Key', 'document')]), /key must be lowercase/);
  assert.match(issues([task('a', 'deploy')]), /type must be one of/);
  assert.match(issues([task('a', 'operation')]), /type must be one of/, 'host operations are not proposed by a breakdown');
  assert.match(issues([task('a', 'document', [], { acceptanceCriteria: [] })]), /acceptance criteria/);
  assert.match(issues([task('a', 'document', [], { title: '' })]), /title is required/);
  for (const f of ['../etc/passwd', '/etc/passwd', '~/.ssh/id_rsa', 'src/../../x', 'a\nb'])
    assert.match(issues([task('a', 'implementation', [], { files: [f] })]), /relative paths inside the project/, f);
  assert.deepEqual(breakdownIssues([task('a', 'implementation', [], { files: ['src/app.ts', 'docs/'] })]), []);
  assert.match(issues([task('a', 'document', [], { files: ['README.md', 'docs/guide.md'] })]), /only "implementation" tasks change files; a "document" task runs read-only/);
  assert.match(issues([task('a', 'code-review', [], { files: ['src/app.ts'] })]), /only "implementation" tasks change files/);
  assert.deepEqual(breakdownIssues([task('a', 'document', [], { files: [] })]), [], 'an empty list changes nothing');
  // The planner is told the criteria forms KELVYRON verifies itself (seen live: a French plan asked the
  // agent to prove the exit code of its tests, which it could not, and the task failed).
  const form = BREAKDOWN_RULES.match(/for example `([^`]+)` passes/);
  assert.equal(criterionCommand(`\`${form[1]}\` passes`), 'node --test', 'the example is a form the parser verifies');
  assert.match(BREAKDOWN_RULES, /whatever the language of the project/);
  assert.match(issues([task('a', 'deliverable')], { match }), /no agent can execute "deliverable" tasks/);
  assert.match(issues([null]), /not an object/);
  // Research hints: pages to read first and a short query, for research tasks only.
  const hint = (research, type = 'research') => issues([task('a', type, [], { research })]);
  assert.equal(hint({ urls: ['https://nodejs.org/api/test.html'], query: 'node test runner coverage' }), '');
  assert.equal(hint({ query: 'node test runner coverage' }), '');
  assert.match(hint({ query: 'x' }, 'document'), /"research" is only for research tasks/);
  assert.match(hint(['https://x.example']), /must be an object/);
  assert.match(hint({ urls: ['ftp://x.example/a'] }), /at most 3 http\(s\) addresses/);
  assert.match(hint({ urls: ['https://user:pw@x.example/a'] }), /http\(s\) addresses/);
  assert.match(hint({ urls: ['https://a.example/1', 'https://a.example/2', 'https://a.example/3', 'https://a.example/4'] }), /at most 3/);
  assert.match(hint({ query: 'q'.repeat(121) }), /at most 120 characters/);
  assert.match(hint({ query: 'a\nb' }), /one line/);
  assert.match(hint({ query: 'q', sites: ['x'] }), /only takes "urls" and "query"/);
  assert.match(BREAKDOWN_RULES, /"research": \{"urls"/);
  // Seen live: a task that had to check the current Node.js version online was typed "planning",
  // got no web page and failed. The planner and the reviser are told that only research tasks read the web.
  assert.match(BREAKDOWN_RULES, /Only "research" tasks read the web/);
  assert.match(BREAKDOWN_RULES, /check a fact online or find the current version of something is a "research" task/);
  assert.match(BREAKDOWN_RULES_HINT, /Only "research" tasks read the web/);
  // Seen live: a planning task "get the decisions from the requester" failed, since no one could answer it.
  for (const rules of [BREAKDOWN_RULES, BREAKDOWN_RULES_HINT]) assert.match(rules, /No task waits for an answer from the person: .*written in the plan as a decision with a proposed default, which that approval confirms/);
  // Seen live: a go or no-go task said no-go, and the task after it, which could only save the note, failed.
  // Seen live: a task asked for a text identical to its review and for renumbered sources at once.
  for (const rules of [BREAKDOWN_RULES, BREAKDOWN_RULES_HINT]) assert.match(rules, /acceptance criteria of a task must all be possible together/);
  for (const rules of [BREAKDOWN_RULES, BREAKDOWN_RULES_HINT]) assert.match(rules, /under the autonomy mandate, research reads without asking only the sites of the pages the tasks name/i);
  assert.match(PLAN_CRITIC_RULES, /a task whose acceptance criteria cannot all be met together/);
  assert.match(PLAN_CRITIC_RULES, /a go or no-go step/);
  // Seen live: a final review was asked for a temporary directory, a server and a browser.
  for (const rules of [BREAKDOWN_RULES, BREAKDOWN_RULES_HINT]) assert.match(rules, /"code-review" runs read-only[^.]*server[^.]*browser/);
  assert.match(PLAN_CRITIC_RULES, /a check that a read-only reviewer cannot make/);
  assert.match(WORK_CRITIC_RULES, /Do not redo a code review to obtain such a check/);
  assert.match(PLAN_CRITIC_RULES, /a research task that needs a site no task names a page of/);
  // Seen live: the critic had "`node --test` passes" replaced by counts the agent reports, so KELVYRON never ran the tests.
  assert.match(PLAN_CRITIC_RULES, /`<command>` passes .*is checked by KELVYRON itself.*never ask to replace, reword or drop it/);
  assert.match(BREAKDOWN_RULES_HINT, /keep these criteria even if a critic asks to replace them/);
  for (const rules of [BREAKDOWN_RULES, BREAKDOWN_RULES_HINT]) assert.match(rules, /A review reports what it found .*does not decide whether the tasks after it run \(no go or no-go task.*depends on the task that produces that text/);
});

test('the planner is told the size limits its task list is checked against (seen live: a task objective of more than 2000 characters failed the breakdown)', () => {
  assert.match(BREAKDOWN_RULES, /"title": "at most 200 characters"/);
  assert.match(BREAKDOWN_RULES, /at most 2000 characters: refer to the decisions of the plan by their number instead of copying them/);
  assert.match(BREAKDOWN_RULES, /each at most 500 characters/);
  assert.match(issues_of('x'.repeat(2001)), /objective must be text of at most 2000 characters/);
  assert.deepEqual(breakdownIssues([task('a', 'document', [], { objective: 'x'.repeat(2000) })]), []);
});
const issues_of = (objective) => breakdownIssues([task('a', 'document', [], { objective })]).join(' | ');

test('research hints of the approved breakdown reach the created research task', async () => {
  const research = { urls: ['https://nodejs.org/api/test.html'], query: 'node test runner coverage' };
  const proposal = [task('find', 'research', [], { research }), task('note', 'document', ['find'])];
  const { t, rt } = await project([breakdownRule(proposal)]);
  try {
    const { run } = await rt().orchestrator.plan('Write a note on test coverage', { autopilot: false });
    for (let i = 0; i < 12 && byKey(rt, run.id)['create-tasks'].status !== 'READY'; i++) { await rt().orchestrator.runWorkflow(run.id, { actor: 'test', maxTasks: 1 }); grantAll(rt()); rt().orchestrator.unblockApproved(run.id); }
    const ok = await rt().orchestrator.runTask(byKey(rt, run.id)['create-tasks'].id, { actor: 'test' });
    assert.equal(ok.status, 'COMPLETED', ok.reason);
    const k = byKey(rt, run.id);
    assert.deepEqual(k['work:find'].inputs.research, research);
    assert.equal(k['work:note'].inputs.research, undefined);
  } finally { t.cleanup(); }
});

test('plan and task list in one approval, creation, automatic execution and final acceptance, with the autopilot', async () => {
  const { t, env, rt } = await project([breakdownRule(BREAKDOWN)], { autopilot: { intervalMs: 300, idleBackoffMs: 100 } });
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run, tasks, autopilot } = await rt().orchestrator.plan('Write an onboarding guide');
    assert.equal(run.workflowId, 'objective-delivery');
    assert.equal(autopilot.enabled, true);
    assert.deepEqual(tasks.map((x) => x.workflowKey), ['clarify', 'plan', 'breakdown', 'plan-and-tasks-approval', 'create-tasks']);
    pilot.start();
    // 1. One decision: the plan and the task list are shown to the person before anything is created.
    await until(() => gateApproval(rt, run.id, 'plan-and-tasks-approval')?.status === 'PENDING');
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 1, 'the only question before the work is this one');
    const proposal = gateApproval(rt, run.id, 'plan-and-tasks-approval');
    assert.match(proposal.reason, /Approving creates 4 tasks that then run by themselves: outline \(document\); market-notes \(analysis\); draft \(deliverable\) after outline, market-notes; check \(review\) after draft\. Approving also lets the agents run these tasks inside the sandbox and the run budget, without asking again; destructive operations, pushes and deploys still ask/);
    assert.equal(byKey(rt, run.id).plan.status, 'COMPLETED');
    const bd = byKey(rt, run.id).breakdown;
    assert.equal(bd.status, 'COMPLETED');
    assert.deepEqual(bd.result.output.tasks.map((x) => x.key), BREAKDOWN.map((x) => x.key));
    assert.ok(rt().deliverables.list().some((d) => d.taskId === bd.id), 'the proposal is saved as a deliverable');
    await sleep(500);
    assert.ok(!Object.keys(byKey(rt, run.id)).some((k) => k.startsWith('work:')), 'nothing is created before the approval');
    grantAll(rt());
    // 2. Created tasks run by themselves (independent ones in the same batch), then the acceptance gate.
    await until(() => gateApproval(rt, run.id, 'delivery-acceptance')?.status === 'PENDING');
    const k = byKey(rt, run.id);
    const ids = Object.fromEntries(BREAKDOWN.map((x) => [x.key, k[`work:${x.key}`].id]));
    for (const x of BREAKDOWN) {
      const created = k[`work:${x.key}`];
      assert.equal(created.status, 'COMPLETED', x.key);
      assert.equal(created.type, x.type);
      assert.ok(rt().agents.inScope(created.assignedAgent, x.type), `${created.assignedAgent} is scoped for ${x.type}`);
      assert.deepEqual(created.acceptanceCriteria, x.acceptanceCriteria);
      assert.match(created.objective, /Produce .* \(for: Write an onboarding guide\)/);
    }
    // Root tasks get the approved plan and the breakdown as context; others their dependencies.
    assert.deepEqual(new Set(k['work:outline'].dependencies), new Set([k.plan.id, k.breakdown.id]));
    assert.deepEqual(new Set(k['work:draft'].dependencies), new Set([ids.outline, ids['market-notes']]));
    assert.deepEqual(k['delivery-acceptance'].dependencies, [ids.check], 'the acceptance gate follows the last tasks');
    assert.equal(k['delivery-acceptance'].type, 'gate');
    const r = rt().workflows.getRun(run.id);
    assert.deepEqual(r.dynamicSteps.map((s) => s.key), ['work:outline', 'work:market-notes', 'work:draft', 'work:check', 'delivery-acceptance']);
    assert.equal(r.taskMap['work:draft'], ids.draft);
    assert.equal(rt().delegation.forParent(k['create-tasks'].id).length, 1);
    assert.equal(k['create-tasks'].result.output.tasks.length, 4);
    assert.ok(rt().audit.read({ type: 'workflow.steps.added' }).some((e) => e.data.runId === run.id));
    // 3. Final acceptance completes the run.
    grantAll(rt());
    await until(() => rt().workflows.refresh(run.id).status === 'COMPLETED');
    assert.ok(rt().tasks.list({ workflowRunId: run.id }).every((x) => x.status === 'COMPLETED'));
    assert.equal(rt().audit.verify().valid, true);
    // The run view lists the created steps after those of the definition.
    pilot.close();
    const srv = createApiServer({ root: t.dir, env, token: 'test-token-objective-delivery-0123456789' });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    try {
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/v1/workflow-runs`, { headers: { authorization: 'Bearer test-token-objective-delivery-0123456789' } });
      const item = (await res.json()).items.find((x) => x.id === run.id);
      assert.deepEqual(item.stages.map((s) => s.key), [...tasks.map((x) => x.workflowKey), ...r.dynamicSteps.map((s) => s.key)]);
      const draft = item.stages.find((s) => s.key === 'work:draft');
      assert.deepEqual(draft.dependsOn, ['work:outline', 'work:market-notes']);
      assert.equal(draft.status, 'COMPLETED');
      assert.equal(item.stages.at(-1).gate, 'delivery-acceptance');
      assert.equal(item.status, 'COMPLETED');
      // The objective the person gave is part of the run view (the "Objective" page shows it).
      assert.equal(item.objective, 'Write an onboarding guide');
    } finally { await new Promise((ok) => srv.close(ok)); }
  } finally { pilot.close(); t.cleanup(); }
});

test('an invalid proposal fails the breakdown before any approval; nothing is created', async () => {
  const { t, rt } = await project([breakdownRule([task('a', 'document', ['b']), task('b', 'document', ['a'])])]);
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide', { autopilot: false });
    await rt().orchestrator.runWorkflow(run.id, { actor: 'test' });
    grantAll(rt());
    await rt().orchestrator.runWorkflow(run.id, { actor: 'test' });
    const k = byKey(rt, run.id);
    assert.notEqual(k.breakdown.status, 'COMPLETED');
    // Every model attempt was refused with the reason (the model is asked again, then the task fails).
    const attempts = k.breakdown.result.details.attempts;
    assert.ok(attempts.length >= 2 && attempts.every((a) => a.outcome === 'invalid-output' && a.validation.issues.includes('circular dependencies between a, b')), JSON.stringify(attempts));
    assert.equal(gateApproval(rt, run.id, 'plan-and-tasks-approval'), undefined, 'no task list is put to a person');
    assert.ok(!Object.keys(k).some((x) => x.startsWith('work:')));
  } finally { t.cleanup(); }
});

test('the approved list is checked again before creation; implementation tasks get an engineering agent and keep their files', async () => {
  const proposal = [task('change', 'implementation', [], { files: ['src/app.mjs'] }), task('review-change', 'code-review', ['change'])];
  const { t, rt } = await project([breakdownRule(proposal)]);
  try {
    const { run } = await rt().orchestrator.plan('Add a health endpoint', { autopilot: false });
    const toCreate = async () => {
      for (let i = 0; i < 12 && byKey(rt, run.id)['create-tasks'].status !== 'READY'; i++) { await rt().orchestrator.runWorkflow(run.id, { actor: 'test', maxTasks: 1 }); grantAll(rt()); rt().orchestrator.unblockApproved(run.id); }
      return byKey(rt, run.id);
    };
    let k = await toCreate();
    assert.equal(k['create-tasks'].status, 'READY');
    // The stored proposal is altered after approval: creation refuses it.
    const bd = k.breakdown;
    rt().state.update('tasks', bd.id, (x) => { x.result.output.tasks = [...x.result.output.tasks, task('evil', 'implementation', [], { files: ['../outside.txt'] })]; return x; });
    const refused = await rt().orchestrator.runTask(k['create-tasks'].id, { actor: 'test' });
    assert.equal(refused.status, 'FAILED');
    assert.match(refused.reason, /cannot be created: task 3: files must be/);
    assert.ok(!Object.keys(byKey(rt, run.id)).some((x) => x.startsWith('work:')));
    // Restored: created with engineering agents, files kept, the review after the change.
    rt().state.update('tasks', bd.id, (x) => { x.result.output.tasks = proposal; return x; });
    k = byKey(rt, run.id);
    if (k['create-tasks'].status !== 'READY') rt().tasks.transition(k['create-tasks'].id, 'READY', { by: 'test', reason: 'retry' });
    const ok = await rt().orchestrator.runTask(k['create-tasks'].id, { actor: 'test' });
    assert.equal(ok.status, 'COMPLETED', ok.reason);
    k = byKey(rt, run.id);
    const change = k['work:change'];
    assert.deepEqual(change.files, ['src/app.mjs']);
    assert.ok(rt().agents.inScope(change.assignedAgent, 'implementation'), change.assignedAgent);
    assert.ok(rt().agents.inScope(k['work:review-change'].assignedAgent, 'code-review'));
    assert.deepEqual(k['work:review-change'].dependencies, [change.id]);
    // The one decision covers the agent runs of the two tasks that change files: an agent.execute
    // grant per task, derived from the human gate approval, usable by that task only.
    const gate = gateApproval(rt, run.id, 'plan-and-tasks-approval');
    for (const x of [change, k['work:review-change']]) {
      const derived = rt().approvals.list().find((a) => a.action === 'agent.execute' && a.target === `task:${x.id}`);
      assert.equal(derived.status, 'APPROVED', x.workflowKey);
      assert.deepEqual(derived.approver, { name: gate.approver.name, channel: gate.approver.channel, kind: 'human', derivedFrom: gate.id });
      assert.equal(derived.maxUses, 5);
      assert.equal(rt().guard.check({ action: 'agent.execute', target: `task:${x.id}` }).allowed, true);
    }
    assert.equal(rt().guard.check({ action: 'agent.execute', target: 'task:task-other' }).allowed, false, 'nothing else is covered');
    assert.equal(rt().audit.read({ type: 'approval.derived' }).length, 2);
    assert.deepEqual(k['create-tasks'].result.output.agentRuns.map((a) => a.taskId), [change.id, k['work:review-change'].id]);
    assert.match(k['create-tasks'].result.output.content, /Agent runs covered by the decision apr-/);
    // Running it twice does not duplicate the tasks (idempotent creation).
    assert.equal(rt().tasks.list({ workflowRunId: run.id }).filter((x) => x.workflowKey === 'work:change').length, 1);
    assert.equal(rt().orchestrator.startability(rt().tasks.get(k['create-tasks'].id), { via: 'web' }).code === 'CLI_ONLY', false);
  } finally { t.cleanup(); }
});

// Seen live: the agents had approved the plan, and the document said that each agent run would ask
// for its own approval although the mandate covered them all.
test('when the agents approved the plan, the created tasks say that the mandate covers their runs, and nothing is asked', async () => {
  const proposal = [task('change', 'implementation', [], { files: ['src/app.mjs'] }), task('review-change', 'code-review', ['change'])];
  const agree = { match: '^OBJECTIVE: [^\\n]*\\n\\nPLAN:\\n', json: { verdict: 'agree', summary: 'Fine.', issues: [] } };
  for (const revoked of [false, true]) {
    const { t, rt } = await project([breakdownRule(proposal), agree]);
    try {
      const { run } = await rt().orchestrator.plan('Add a health endpoint', { autopilot: false });
      const mandate = rt().orchestrator.grantMandate(run.id, { approver: HUMAN });
      for (let i = 0; i < 12 && byKey(rt, run.id)['create-tasks'].status !== 'READY'; i++) await rt().orchestrator.runWorkflow(run.id, { actor: 'test', maxTasks: 1 });
      assert.equal(gateApproval(rt, run.id, 'plan-and-tasks-approval').approver.decidedBy, 'agents');
      if (revoked) rt().approvals.revoke(mandate.id, { approver: HUMAN, reason: 'test' });
      const ok = await rt().orchestrator.runTask(byKey(rt, run.id)['create-tasks'].id, { actor: 'test' });
      assert.equal(ok.status, 'COMPLETED', ok.reason);
      const k = byKey(rt, run.id);
      const { content } = k['create-tasks'].result.output;
      if (revoked) assert.match(content, /Agent runs not covered by the decision: each asks for its own approval \(the autonomy mandate is no longer valid\)\./);
      else {
        assert.ok(content.includes(`Agent runs covered by the autonomy mandate ${mandate.id}: 2 tasks may run in the sandbox without asking, as long as it is valid.`), content);
        assert.doesNotMatch(content, /asks for its own approval/);
      }
      assert.equal(rt().audit.read({ type: 'approval.derived.refused' }).length, 0);
      assert.equal(k['delivery-acceptance'].title, 'Acceptance of the delivered work');
      assert.equal(k['plan-and-tasks-approval'].title, 'Approval of the plan and its tasks');
      // What the document says is what happens when the task starts.
      const { coverTask } = await import('../../runtime/core/orchestrator/autonomy.mjs');
      const r = rt();
      await coverTask(r.orchestrator, r.tasks.get(k['work:change'].id), 'agent', 'test');
      assert.equal(r.guard.check({ action: 'agent.execute', target: `task:${k['work:change'].id}` }).allowed, !revoked);
    } finally { t.cleanup(); }
  }
});

// A code review of the created tasks is made by an agent provider other than the one that wrote the
// work, when another one is usable (mock CLIs, tests/fixtures/fake-agent-cli.mjs).
const FAKE_CLI = new URL('../fixtures/fake-agent-cli.mjs', import.meta.url).pathname;
const twoAgents = (extra = {}) => ({ providers: { agents: { order: ['claude-code', 'codex'], default: 'claude-code', 'claude-code': { command: process.execPath, commandArgs: [FAKE_CLI, 'claude'] }, codex: { command: process.execPath, commandArgs: [FAKE_CLI, 'codex'] }, ...extra } } });
async function createdTasks(overrides) {
  const proposal = [task('change', 'implementation', [], { files: ['src/app.mjs'] }), task('review-change', 'code-review', ['change'])];
  const { t, rt } = await project([breakdownRule(proposal)], overrides);
  const { run } = await rt().orchestrator.plan('Add a health endpoint', { autopilot: false });
  for (let i = 0; i < 12 && byKey(rt, run.id)['create-tasks'].status !== 'READY'; i++) { await rt().orchestrator.runWorkflow(run.id, { actor: 'test', maxTasks: 1 }); grantAll(rt()); rt().orchestrator.unblockApproved(run.id); }
  const k = byKey(rt, run.id);
  const ok = await rt().orchestrator.runTask(k['create-tasks'].id, { actor: 'test' });
  assert.equal(ok.status, 'COMPLETED', ok.reason);
  return { t, rt, k: byKey(rt, run.id) };
}

test('a code review is given to another agent provider than the one that writes the work', async () => {
  const { t, rt, k } = await createdTasks(twoAgents());
  try {
    const review = k['work:review-change'];
    assert.equal(review.executionPolicy.provider, 'codex');
    assert.deepEqual(review.executionPolicy.independentOf, ['claude-code']);
    assert.equal(k['work:change'].executionPolicy?.provider, undefined, 'the work itself stays on the default provider');
    const ev = rt().audit.read({ type: 'review.independent' });
    assert.equal(ev.length, 1);
    assert.deepEqual({ reviewer: ev[0].data.reviewer, authors: ev[0].data.authors }, { reviewer: 'codex', authors: ['claude-code'] });
    assert.match(k['create-tasks'].result.output.content, /made by codex, independent of claude-code/);
  } finally { t.cleanup(); }
});

test('a code review keeps the provider a person chose, and the default one when no other provider is usable', async () => {
  const chosen = await createdTasks(twoAgents({ assignments: { 'qa-engineer': 'claude-code' } }));
  try {
    assert.equal(chosen.k['work:review-change'].executionPolicy?.provider, undefined, 'the person assigned the review agent a provider');
    assert.equal(chosen.rt().audit.read({ type: 'review.independent' }).length, 0);
  } finally { chosen.t.cleanup(); }
  const alone = await createdTasks(twoAgents({ codex: { command: '/nonexistent/codex-cli' } }));
  try {
    assert.equal(alone.k['work:review-change'].executionPolicy?.provider, undefined, 'codex is not usable: nothing is pinned');
    const ev = alone.rt().audit.read({ type: 'review.independent' });
    assert.equal(ev.length, 1); assert.equal(ev[0].data.reviewer, null);
    assert.match(alone.k['create-tasks'].result.output.content, /no other agent provider is usable, so claude-code reviews its own work/);
  } finally { alone.t.cleanup(); }
});

test('a derived grant needs the human approval of the plan and its tasks of the same run; in daemon mode only a decision the daemon signed covers anything', async () => {
  const { t, rt } = await project([]);
  try {
    const r = rt();
    const { run } = await r.orchestrator.plan('Write an onboarding guide', { autopilot: false });
    const { run: other } = await r.orchestrator.plan('Write a FAQ', { autopilot: false });
    const ask = (target = 'task:task-abc') => r.approvals.request({ action: 'agent.execute', target, environment: 'local', reason: 'test', requestedBy: 'test' }).id;
    const gate = r.approvals.request({ action: 'decision.approve', target: `gate:${run.id}:plan-and-tasks-approval`, environment: 'local', reason: 'gate', requestedBy: 'orchestrator' });
    const child = ask();
    assert.throws(() => r.approvals.grantDerived(child, { parentId: gate.id, runId: run.id }), /not granted by a human/, 'a pending gate covers nothing');
    r.approvals.grant(gate.id, { approver: HUMAN });
    assert.throws(() => r.approvals.grantDerived(child, { parentId: gate.id, runId: other.id }), /of this run/, 'a decision on one run never covers another');
    const plain = r.approvals.request({ action: 'decision.approve', target: `gate:${run.id}:plan-approval`, environment: 'local', reason: 'gate', requestedBy: 'orchestrator' });
    r.approvals.grant(plain.id, { approver: HUMAN });
    assert.throws(() => r.approvals.grantDerived(child, { parentId: plain.id, runId: run.id }), /of this run/, 'only the plan-and-tasks gate');
    const wrong = r.approvals.request({ action: 'git.push', target: 'task:task-abc', environment: 'local', reason: 'x', requestedBy: 'test' }).id;
    assert.throws(() => r.approvals.grantDerived(wrong, { parentId: gate.id, runId: run.id }), /only covers agent.execute/);
    const repo = ask('repo:main');
    assert.throws(() => r.approvals.grantDerived(repo, { parentId: gate.id, runId: run.id }), /only covers agent.execute on one task/);
    // Daemon mode: this decision was granted in-process (no daemon grant), so it covers nothing; the
    // daemon is not even asked (tests/security/approver-mandate.test.mjs covers the daemon side).
    let asked = false;
    r.approvals.remote = { verifyGrant: () => null, derive: () => { asked = true; throw new Error('must not be called'); } };
    assert.throws(() => r.approvals.grantDerived(child, { parentId: gate.id, runId: run.id }), /no valid grant of the approval daemon/);
    assert.equal(asked, false);
    r.approvals.remote = null;
    const ok = r.approvals.grantDerived(child, { parentId: gate.id, runId: run.id });
    assert.equal(ok.status, 'APPROVED');
    assert.equal(ok.approver.derivedFrom, gate.id);
    assert.throws(() => r.approvals.grantDerived(child, { parentId: gate.id, runId: run.id }), /not PENDING/);
  } finally { t.cleanup(); }
});

test('a run started with objective-delivery 1.0.0 keeps its five phases in the run view', async () => {
  const { t, env, rt } = await project([]);
  try {
    const r = rt();
    const { run } = await r.orchestrator.plan('Write an onboarding guide', { autopilot: false });
    // As a 1.0.0 run: a plan-approval gate between the plan and the breakdown.
    const plan = r.tasks.get(run.taskMap.plan);
    const g = r.tasks.create({ title: 'Human approval of the plan', objective: 'x', type: 'gate', gate: 'plan-approval', workflowRunId: run.id, workflowKey: 'plan-approval', dependencies: [plan.id], createdBy: 'test' });
    r.state.update('workflowRuns', run.id, (x) => { const { clarify, plan: p, ...rest } = x.taskMap; x.taskMap = { clarify, plan: p, 'plan-approval': g.id, ...rest }; return x; });
    const srv = createApiServer({ root: t.dir, env, token: 'test-token-objective-delivery-0123456789' });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    try {
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/v1/workflow-runs`, { headers: { authorization: 'Bearer test-token-objective-delivery-0123456789' } });
      const item = (await res.json()).items.find((x) => x.id === run.id);
      assert.deepEqual(item.stages.map((s) => s.key), ['clarify', 'plan', 'plan-approval', 'breakdown', 'plan-and-tasks-approval', 'create-tasks']);
      const old = item.stages.find((s) => s.key === 'plan-approval');
      assert.deepEqual([old.title, old.gate, old.dependsOn], ['Human approval of the plan', 'plan-approval', ['plan']]);
    } finally { await new Promise((ok) => srv.close(ok)); }
  } finally { t.cleanup(); }
});

test('CLI: kelvyron plan uses objective-delivery in GENERIC mode; generic-plan stays available for a plan only', async () => {
  const { t, env } = await project([]);
  try {
    const out = cli(['plan', 'Write an onboarding guide', '--no-autopilot', '--json'], { cwd: t.dir, env });
    assert.equal(out.code, 0, out.err);
    assert.match(out.out, /objective-delivery/);
    const only = cli(['plan', 'Write a FAQ', '--workflow', 'generic-plan', '--no-autopilot', '--json'], { cwd: t.dir, env });
    assert.equal(only.code, 0, only.err);
    assert.match(only.out, /generic-plan/);
    // --language records the language of the run; an unknown one is refused, and nothing is created.
    const fr = cli(['plan', 'Write a FAQ', '--language', 'fr', '--no-autopilot', '--json'], { cwd: t.dir, env });
    assert.equal(fr.code, 0, fr.err);
    const parsed = JSON.parse(fr.out); assert.equal((parsed.data ?? parsed).run.language, 'fr');
    const bad = cli(['plan', 'Write a FAQ', '--language', 'de', '--no-autopilot'], { cwd: t.dir, env });
    assert.equal(bad.code, 2, bad.out + bad.err);
    assert.match(bad.err, /--language must be one of en, fr/);
    const list = cli(['workflow', 'list'], { cwd: t.dir, env });
    assert.equal(list.code, 0, list.err);
    assert.match(list.out, /objective-delivery/);
  } finally { t.cleanup(); }
});

test('the critic reads the final deliverables first and whole, the intermediate work shortened after them', () => {
  // Seen live: the work was cut at 24 000 characters in task order; five long research and analysis
  // results came first and the critic sent the run back twice: "the note does not appear".
  const task = (id, key, type, deps, content) => ({ id, workflowKey: `work:${key}`, type, title: key, status: 'COMPLETED', dependencies: deps, acceptanceCriteria: ['c'], validation: { status: 'PASS' }, result: { output: { content } } });
  const long = (w) => `${w} `.repeat(1500);
  const research = ['r1', 'r2', 'r3', 'r4'].map((k) => task(`t-${k}`, k, 'research', ['t-plan'], long(k)));
  const plan = task('t-plan', 'plan', 'planning', [], long('plan'));
  const consolidate = task('t-cons', 'cons', 'analysis', research.map((r) => r.id), long('cons'));
  const noteOld = task('t-note', 'note', 'document', ['t-cons'], 'old note');
  const review = task('t-rev', 'rev', 'review', ['t-note'], `REVIEW ${'checked '.repeat(300)}`);
  const noteNew = { ...task('t-note2', 'note~r1', 'document', ['t-note'], `NOTE START ${'fact '.repeat(1500)}NOTE END`) };
  const all = [plan, ...research, consolidate, noteOld, review, noteNew];
  const work = [plan, ...research, consolidate, noteNew, review];
  const text = deliveredWork(work, { all });
  assert.match(text, /^DELIVERED WORK:\nFINAL DELIVERABLES/);
  const finals = text.slice(0, text.indexOf('INTERMEDIATE WORK'));
  assert.ok(finals.includes('NOTE START') && finals.includes('NOTE END'), 'the reworked note, whole');
  assert.ok(finals.includes('REVIEW'), 'the review of the note');
  assert.ok(!finals.includes('[r1]') && !finals.includes('[plan]'), 'research and planning are intermediate');
  const rest = text.slice(text.indexOf('INTERMEDIATE WORK'));
  for (const k of ['plan', 'r1', 'r2', 'r3', 'r4', 'cons']) assert.ok(rest.includes(`## [${k}]`), k);
  assert.ok(text.length < 26000, `bounded: ${text.length}`);
  // Seen live: a code review has no written content, only a summary, a verdict and findings; the critic
  // said "the review report is not there" and sent the work back.
  const cr = { ...task('t-cr', 'cr', 'code-review', ['t-note2'], undefined), result: { output: { summary: 'Six points', verdict: 'REQUEST_CHANGES', findings: [{ severity: 'medium', file: 'notes/n.md:27', issue: 'Deduction shown as a fact', recommendation: 'Mark it as a deduction' }] } } };
  const withCr = deliveredWork([...work, cr], { all: [...all, cr] });
  assert.match(withCr, /## \[cr\][\s\S]*Six points\nREVIEW VERDICT: REQUEST_CHANGES\nREVIEW FINDINGS:\n- \[medium\] notes\/n\.md:27: Deduction shown as a fact Recommendation: Mark it as a deduction/);
});

// Seen live: the critic had of a review only its summary and sent back work whose proof existed.
test('the critic reads the evidence of each criterion, the tests and the limitations of code and reviews', () => {
  const task = (key, type, deps, output) => ({ id: `t-${key}`, workflowKey: `work:${key}`, type, title: key, status: 'COMPLETED', dependencies: deps, acceptanceCriteria: ['first', 'second', 'third'], validation: { status: 'PASS' }, result: { output } });
  const impl = task('impl', 'implementation', [], { summary: 'Wrote it', criteria: [{ criterion: 'second', met: false, evidence: 'fails on an empty file' }, { criterion: 'first', met: true, evidence: 'node --test: 12 passed' }], testsRun: [{ command: 'node --test', exitCode: 0 }], limitations: ['no Windows run'] });
  const reviewed = [{ criterion: 'first', met: true, evidence: 'assessed by the reviewer as met: tried 0 and -1, got an error' }, { criterion: 'second', met: null, evidence: 'NOT CHECKED by the reviewer: no server' }, { criterion: 'third', met: false, evidence: 'not assessed by the reviewer' }];
  const review = task('rev', 'code-review', ['t-impl'], { summary: 'Six points', verdict: 'APPROVE', assessedCriteria: [], criteria: reviewed, testsRunByKelvyron: [{ command: 'node --test', result: 'PASS', exitCode: 0 }] });
  const text = deliveredWork([impl, review]);
  assert.match(text, /EVIDENCE BY CRITERION \(same order as the criteria\):\n1\. met: node --test: 12 passed\n2\. NOT met: fails on an empty file\n3\. not reported\nCOMMANDS REPORTED BY THE AGENT: `node --test` \(exit 0\)\nLIMITATIONS: no Windows run/);
  assert.match(text, /REVIEW VERDICT: APPROVE\nEVIDENCE BY CRITERION[^\n]*\n1\. assessed by the reviewer as met: tried 0 and -1, got an error\n2\. NOT CHECKED by the reviewer: no server\n3\. not assessed by the reviewer\nTESTS RUN BY KELVYRON: `node --test` PASS \(exit 0\)/);
  // A written deliverable is read as before.
  assert.doesNotMatch(deliveredWork([task('note', 'document', [], { content: 'The note', criteria: reviewed })]), /EVIDENCE BY CRITERION/);
});
