// Objective delivery (phase 3): the default GENERIC workflow plans the objective, breaks the approved
// plan into tasks, shows the task list to a person (breakdown-approval gate), creates the approved
// tasks in the run with their agents and dependencies, runs them by itself (autopilot) and ends with
// a human acceptance gate. A proposal that is invalid (cycle, unknown dependency, unknown type, too
// many tasks, path outside the project, type nobody executes) is refused before approval, and checked
// again before creation. AI calls use the scripted TEST DOUBLE. No live provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, makeRuntime, grantAll, cli, WORK_OK } from '../helpers.mjs';
import { Autopilot } from '../../runtime/core/orchestrator/autopilot.mjs';
import { breakdownIssues, BREAKDOWN_LIMITS } from '../../runtime/core/orchestrator/work-schema.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(50); } }

const task = (key, type, dependsOn = [], extra = {}) => ({ key, title: `Task ${key}`, type, objective: `Produce ${key}`, acceptanceCriteria: [`${key} is done`], dependsOn, ...extra });
const BREAKDOWN = [task('outline', 'document'), task('market-notes', 'analysis'), task('draft', 'deliverable', ['outline', 'market-notes']), task('check', 'review', ['draft'])];
// The breakdown task answers with the usual work fields plus the task list.
const breakdownRule = (tasks) => ({ match: 'TASK: Break the approved plan', json: { ...WORK_OK, content: '## Tasks\n- outline\n- draft', tasks } });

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
  assert.match(issues([task('a', 'deliverable')], { match }), /no agent can execute "deliverable" tasks/);
  assert.match(issues([null]), /not an object/);
});

test('plan, task list approval, creation, automatic execution and final acceptance, with the autopilot', async () => {
  const { t, env, rt } = await project([breakdownRule(BREAKDOWN)], { autopilot: { intervalMs: 300, idleBackoffMs: 100 } });
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run, tasks, autopilot } = await rt().orchestrator.plan('Write an onboarding guide');
    assert.equal(run.workflowId, 'objective-delivery');
    assert.equal(autopilot.enabled, true);
    assert.deepEqual(tasks.map((x) => x.workflowKey), ['clarify', 'plan', 'plan-approval', 'breakdown', 'breakdown-approval', 'create-tasks']);
    pilot.start();
    // 1. Plan approval.
    await until(() => gateApproval(rt, run.id, 'plan-approval')?.status === 'PENDING');
    assert.equal(byKey(rt, run.id).breakdown.blockedReason, 'dependencies', 'the breakdown waits for the plan approval');
    grantAll(rt());
    // 2. The task list is shown to the person before anything is created.
    await until(() => gateApproval(rt, run.id, 'breakdown-approval')?.status === 'PENDING');
    const proposal = gateApproval(rt, run.id, 'breakdown-approval');
    assert.match(proposal.reason, /Approving creates 4 tasks that then run by themselves: outline \(document\); market-notes \(analysis\); draft \(deliverable\) after outline, market-notes; check \(review\) after draft/);
    const bd = byKey(rt, run.id).breakdown;
    assert.equal(bd.status, 'COMPLETED');
    assert.deepEqual(bd.result.output.tasks.map((x) => x.key), BREAKDOWN.map((x) => x.key));
    assert.ok(rt().deliverables.list().some((d) => d.taskId === bd.id), 'the proposal is saved as a deliverable');
    await sleep(500);
    assert.ok(!Object.keys(byKey(rt, run.id)).some((k) => k.startsWith('work:')), 'nothing is created before the approval');
    grantAll(rt());
    // 3. Created tasks run by themselves (independent ones in the same batch), then the acceptance gate.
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
    // 4. Final acceptance completes the run.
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
    assert.equal(gateApproval(rt, run.id, 'breakdown-approval'), undefined, 'no task list is put to a person');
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
    // Running it twice does not duplicate the tasks (idempotent creation).
    assert.equal(rt().tasks.list({ workflowRunId: run.id }).filter((x) => x.workflowKey === 'work:change').length, 1);
    assert.equal(rt().orchestrator.startability(rt().tasks.get(k['create-tasks'].id), { via: 'web' }).code === 'CLI_ONLY', false);
  } finally { t.cleanup(); }
});

test('CLI: bootstrap plan uses objective-delivery in GENERIC mode; generic-plan stays available for a plan only', async () => {
  const { t, env } = await project([]);
  try {
    const out = cli(['plan', 'Write an onboarding guide', '--no-autopilot', '--json'], { cwd: t.dir, env });
    assert.equal(out.code, 0, out.err);
    assert.match(out.out, /objective-delivery/);
    const only = cli(['plan', 'Write a FAQ', '--workflow', 'generic-plan', '--no-autopilot', '--json'], { cwd: t.dir, env });
    assert.equal(only.code, 0, only.err);
    assert.match(only.out, /generic-plan/);
    const list = cli(['workflow', 'list'], { cwd: t.dir, env });
    assert.equal(list.code, 0, list.err);
    assert.match(list.out, /objective-delivery/);
  } finally { t.cleanup(); }
});
