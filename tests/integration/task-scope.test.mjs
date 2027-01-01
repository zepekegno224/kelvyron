// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Each task of a run is told that the run's objective is context and what the other tasks produce.
// Seen live: the marketing-strategy run gave every task the whole objective ("positioning,
// marketing plan and editorial calendar"), and three tasks delivered three copies of one plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, makeRuntime, grantAll } from '../helpers.mjs';
import { missionPrompt } from '../../runtime/adapters/agent-providers/base.mjs';

async function marketingRun() {
  const t = tempDir();
  const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []), { companyOs: { enabled: true } });
  await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
  const { tasks } = await rt.orchestrator.plan('Launch strategy: positioning, marketing plan and editorial calendar', { workflowId: 'marketing-strategy', autopilot: false });
  const byKey = Object.fromEntries(tasks.map((x) => [x.workflowKey, x]));
  return { t, rt, byKey };
}

test('the scope of a task names its own deliverable and the parts the other tasks produce', async () => {
  const { t, rt, byKey } = await marketingRun();
  try {
    const first = rt.orchestrator.scopeOf(byKey.positioning);
    assert.match(first, /that objective is context only\. Produce only the deliverable "Positioning Statement"/);
    assert.match(first, /do not produce them here/);
    assert.match(first, /- Build marketing plan .* \(deliverable "Marketing Plan"\)$/m);
    assert.match(first, /- Plan editorial calendar .* \(deliverable "Editorial Calendar"\)$/m);
    assert.ok(!first.includes('Positioning Statement")\n'), 'its own deliverable is not listed among the others');
    const plan = rt.orchestrator.scopeOf(byKey['marketing-plan']);
    assert.match(plan, /Produce only the deliverable "Marketing Plan"/);
    assert.match(plan, /- Define market positioning .*: done before this task, its result is in the context; build on it, do not repeat it/);
    assert.match(plan, /- Plan editorial calendar .* \(deliverable "Editorial Calendar"\)$/m);
    assert.equal(rt.orchestrator.scopeOf({ id: 'task-x', title: 'alone' }), null, 'a task outside a run has no scope note');
  } finally { t.cleanup(); }
});

test('the scope reaches the model: the AI call of a task and the prompt of an agent mission', async () => {
  const { t, rt, byKey } = await marketingRun();
  try {
    const provider = rt.aiProviders.get('scripted');
    const prompts = [];
    const generate = provider.generate.bind(provider);
    provider.generate = (req) => { prompts.push(req.messages.map((m) => m.content).join('\n')); return generate(req); };
    grantAll(rt);
    await rt.orchestrator.runTask(byKey.positioning.id);
    assert.ok(prompts.some((p) => /\nSCOPE: This task is one part of a larger objective/.test(p) && /Editorial Calendar/.test(p)), 'AI path');
    const prompt = missionPrompt({ id: 'msn-x', kind: 'analysis', title: 'T', objective: 'O (for: everything)', scope: 'Produce only the deliverable "X".', acceptanceCriteria: ['done'] });
    assert.match(prompt, /\nSCOPE: Produce only the deliverable "X"\./);
  } finally { t.cleanup(); }
});

test('a writing mission is told its files in scope and its scratch directory; without one, no scratch line', () => {
  const prompt = missionPrompt({ id: 'msn-x', kind: 'implementation', title: 'T', objective: 'O', acceptanceCriteria: ['done'], files: ['README.md', 'docs/guide.md'], scratch: '.kelvyron-scratch' });
  assert.match(prompt, /\nFILES IN SCOPE: README\.md, docs\/guide\.md\nChange only these files: any other file created or left in the project fails the scope check\./);
  assert.match(prompt, /\nSCRATCH DIRECTORY: \.kelvyron-scratch\/ in the working directory\. Use it for anything temporary/);
  assert.match(prompt, /write a Node script there and run it with node \(for example node \.kelvyron-scratch\/try\.mjs, child_process\.spawnSync with its env option\): shell scripts, bash -c, env and sh may need an approval/);
  // Seen live: Claude Code itself refuses a command that carries the text of a file, so the first edit was lost.
  assert.match(prompt, /Create and change files with your file tools, .* never with a shell command that carries their text/);
  assert.doesNotMatch(prompt, /\/tmp/, 'not /tmp: the guard and the provider refuse paths outside the project');
  assert.ok(!missionPrompt({ id: 'msn-y', kind: 'implementation', title: 'T', objective: 'O', acceptanceCriteria: ['done'] }).includes('SCRATCH'), 'no scratch directory, no scratch line');
});

// Seen live (todo-md, 2026-12-16): the fix task after a code review said the review's findings were
// not available; only its summary reached the context.
test('a task after a code review gets the review verdict and findings in its context', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const review = rt.tasks.create({ title: 'Review the CLI', objective: 'review', type: 'code-review', acceptanceCriteria: ['reviewed'] });
    rt.tasks.setResult(review.id, { output: { summary: 'Ten minor remarks', verdict: 'APPROVE', findings: [
      { severity: 'low', file: 'docs/guide.md:35', issue: 'Missing accent on Ecrire', recommendation: 'Write Écrire' },
      { severity: 'medium', file: 'src/todo.js:43', issue: 'parseNumber message is misleading' }, 'not an object', { severity: 'low' }] } });
    const fix = rt.tasks.create({ title: 'Apply the review', objective: 'fix what the review found', type: 'implementation', acceptanceCriteria: ['fixed'], dependencies: [review.id] });
    const { text } = rt.orchestrator.buildContext(fix);
    assert.match(text, /REVIEW VERDICT: APPROVE/);
    assert.match(text, /REVIEW FINDINGS:\n- \[low\] docs\/guide\.md:35: Missing accent on Ecrire Recommendation: Write Écrire\n- \[medium\] src\/todo\.js:43: parseNumber message is misleading/);
    assert.doesNotMatch(text, /not an object/, 'malformed findings are left out');
    const plain = rt.tasks.create({ title: 'Outline', objective: 'outline', type: 'document', acceptanceCriteria: ['done'] });
    rt.tasks.setResult(plain.id, { output: { summary: 'An outline', content: '## Outline' } });
    const next = rt.tasks.create({ title: 'Draft', objective: 'draft', type: 'document', acceptanceCriteria: ['done'], dependencies: [plain.id] });
    assert.doesNotMatch(rt.orchestrator.buildContext(next).text, /REVIEW/, 'no review section for other work');
  } finally { t.cleanup(); }
});

// Seen live (research-11, 2026-12-18): the task saving a note depended only on the check after its
// review, and said the reviewed note was not in its context.
test('a task after a review also gets the work that review checked, through chained reviews', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const mk = (title, type, dependencies, output) => { const x = rt.tasks.create({ title, objective: title, type, acceptanceCriteria: ['done'], dependencies }); rt.tasks.setResult(x.id, { output }); return x; };
    const sources = mk('Sources', 'research', [], { summary: 'Sources found', content: 'SOURCE-TEXT' });
    const draft = mk('Draft the note', 'document', [sources.id], { summary: 'The note', content: 'NOTE-TEXT' });
    const review = mk('Review the note', 'review', [draft.id], { summary: 'Reviewed', content: 'REVIEWED-NOTE' });
    const check = mk('Check the review', 'review', [review.id], { summary: 'Checked', content: 'CHECK-REPORT' });
    const save = rt.tasks.create({ title: 'Save the note', objective: 'save', type: 'implementation', acceptanceCriteria: ['saved'], dependencies: [check.id] });
    const { text } = rt.orchestrator.buildContext(save);
    for (const x of ['CHECK-REPORT', 'REVIEWED-NOTE', 'NOTE-TEXT']) assert.ok(text.includes(x), x);
    assert.ok(!text.includes('SOURCE-TEXT'), 'only through reviews: the work under a document is not added');
    // A dependency listed directly is there once.
    const both = rt.tasks.create({ title: 'Save', objective: 'save', type: 'implementation', acceptanceCriteria: ['saved'], dependencies: [review.id, draft.id] });
    assert.equal(rt.orchestrator.buildContext(both).text.split('NOTE-TEXT').length - 1, 1);
  } finally { t.cleanup(); }
});

// Seen live (todo-md, 2026-12-17): a breakdown mission wrote its tasks only as Markdown and failed
// with "tasks must list at least one task"; its result template did not show the field.
test('a breakdown mission is shown the tasks field in its result template; other analyses are not', () => {
  const at = (taskType) => missionPrompt({ id: 'msn-x', kind: 'analysis', taskType, title: 'T', objective: 'O', acceptanceCriteria: ['done'] });
  const block = (p) => JSON.parse(p.split('KELVYRON_RESULT_BEGIN\n').at(-1).split('\nKELVYRON_RESULT_END')[0]);
  const bd = block(at('breakdown'));
  assert.ok(Array.isArray(bd.tasks) && bd.tasks[0].key && bd.tasks[0].acceptanceCriteria, 'the task list and its fields');
  assert.ok(bd.summary && bd.content && bd.criteria, 'with the usual work fields');
  assert.equal(block(at('analysis')).tasks, undefined);
});
