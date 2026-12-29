// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// What a task is asked to write down (outputs, checksums) is kept and reaches who needs it.
// Seen live: a task declared the checksums "copied into its report"; the result had no field for
// them, and the review that depended on it asked for changes because it got none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, grantAll, initRepo, cli, REPO } from '../helpers.mjs';
import { missionPrompt } from '../../runtime/adapters/agent-providers/base.mjs';
import { deliveredWork, reportText, REPORT_LIMIT } from '../../runtime/core/orchestrator/autonomy.mjs';

const AGENT = join(REPO, 'tests', 'fixtures', 'test-agent.mjs');
const overrides = { providers: { agents: { order: ['test-agent'], custom: { 'test-agent': { command: process.execPath, args: [AGENT], versionArgs: ['--version'] } } } } };

test('an implementation task and a review are told where to write what they are asked to report', () => {
  const prompt = (kind) => missionPrompt({ id: 'msn-x', kind, title: 'T', objective: 'O', acceptanceCriteria: ['done'] });
  for (const kind of ['implementation', 'review']) assert.match(prompt(kind), /Nothing you write outside the result block is kept\..*add "report": "<that text, in Markdown>"/, kind);
  for (const kind of ['analysis', 'judgement']) assert.doesNotMatch(prompt(kind), /add "report"/, `${kind} writes in its own fields`);
});

test('the report of a task reaches the tasks that depend on it, and "task show"', async () => {
  const t = tempDir('bs-report-');
  try {
    initRepo(t.dir, { 'README.md': '# app\n', 'src/.keep': '' });
    const env = scriptedEnv(t.dir, [], { TEST_AGENT_MODE: 'report' });
    const rt = makeRuntime(t.dir, env, overrides);
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const task = rt.tasks.create({ title: 'Add feature file', objective: 'Create src/feature.txt and copy its checksum in the report', type: 'implementation', assignedAgent: 'software-engineer', files: ['src/'], acceptanceCriteria: ['the report holds the checksum'] });
    const next = rt.tasks.create({ title: 'Review', objective: 'compare the checksum', type: 'code-review', acceptanceCriteria: ['compared'], dependencies: [task.id] });
    rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(rt);
    const o = await rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    assert.match(rt.orchestrator.buildContext(rt.tasks.get(next.id)).text, /REPORT OF THE TASK:\nsha256sum src\/feature\.txt\n4f2a91 {2}src\/feature\.txt/);
    const shown = cli(['task', 'show', task.id], { cwd: t.dir, env });
    assert.match(shown.out, /\nReport:\n {2}sha256sum src\/feature\.txt\n {2}4f2a91 {2}src\/feature\.txt\n/, shown.err);
  } finally { t.cleanup(); }
});

test('the critic of the delivered work reads the report beside the evidence', () => {
  const work = [{ id: 'task-a', workflowKey: 'work:check', title: 'Check', status: 'COMPLETED', type: 'implementation', acceptanceCriteria: ['checked'], dependencies: [],
    result: { output: { summary: 'Checked', criteria: [{ criterion: 'checked', met: true, evidence: 'ran the command' }], report: '3 files, same checksums' } } }];
  const text = deliveredWork(work, { all: work });
  assert.match(text, /EVIDENCE BY CRITERION[^\n]*\n1\. met: ran the command/);
  assert.match(text, /REPORT OF THE TASK:\n3 files, same checksums/);
});

test('a long report is cut, one that is not text is written as JSON, none adds nothing', () => {
  const long = reportText({ report: 'x'.repeat(REPORT_LIMIT + 100) });
  assert.ok(long.endsWith('x\n[...]') && long.length < REPORT_LIMIT + 50);
  assert.match(reportText({ report: { files: 3 } }), /"files": 3/);
  for (const o of [undefined, {}, { report: '' }, { report: '  ' }]) assert.equal(reportText(o), '');
});
