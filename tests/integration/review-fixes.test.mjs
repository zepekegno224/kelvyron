// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// A software delivery: the approved plan reaches the agents that write and review the code (seen
// live: the coding agent was only told that a plan had been approved). It has no acceptance step:
// what its final review says must be fixed is fixed by the agents under a mandate, checked and
// reviewed again (seen live: a review asked for a fix before delivery and the run completed as it
// was). Scripted AI provider, mock agent CLI in the real
// mission sandbox. No live provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, initRepo, grantAll, WORK_OK, HUMAN, REPO, TEST_ENV_PASSTHROUGH } from '../helpers.mjs';
import { MAX_REWORKS } from '../../runtime/core/orchestrator/autonomy.mjs';

const FAKE = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');
const noBwrap = !existsSync('/usr/bin/bwrap') && 'bwrap not installed (missions require the sandbox)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 60000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(100); } }

const FIX = 'Refuse an empty name';
const review = (match, mustFix) => ({ match, json: { ...WORK_OK, mustFix } });
const plan = { match: 'TASK: Prepare implementation plan', json: { ...WORK_OK, content: '## Plan\nChange total.js, add a test.', technologies: [] } };
const agree = { match: '^OBJECTIVE: [^\\n]*\\n\\nPLAN:\\n', json: { verdict: 'agree', summary: 'Fine.', issues: [] } };

async function delivery(rules, { mandate = true } = {}) {
  const t = tempDir('bs-review-fixes-');
  initRepo(t.dir, { 'README.md': '# demo\n', 'package.json': '{"name":"demo","version":"1.0.0","scripts":{"test":"node -e 0"}}\n' });
  const logDir = `${t.dir}.log`; mkdirSync(logDir, { recursive: true });
  const env = scriptedEnv(t.dir, rules, { FAKE_PROMPT_LOG: join(logDir, 'prompt.log') });
  const rt = makeRuntime(t.dir, env, { autopilot: { intervalMs: 200, idleBackoffMs: 100 }, security: { sandboxExtraWritable: [logDir], agentEnvPassthrough: TEST_ENV_PASSTHROUGH },
    providers: { agents: { order: ['claude-code'], 'claude-code': { command: process.execPath, commandArgs: [FAKE, 'claude'] } } } });
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  const { run } = await rt.orchestrator.plan('Add a total command', { workflowId: 'software-delivery', autopilot: false });
  if (mandate) rt.orchestrator.grantMandate(run.id, { approver: HUMAN, budgetUsd: 20 });
  const byKey = () => Object.fromEntries(rt.tasks.list({ workflowRunId: run.id }).map((x) => [x.workflowKey, x]));
  const done = async () => {
    await until(async () => {
      if (!mandate) grantAll(rt);
      await rt.orchestrator.runWorkflow(run.id, { actor: 'test' });
      return rt.workflows.refresh(run.id).status === 'COMPLETED';
    });
  };
  // The prompts of the coding agent, in the order of its missions.
  const coded = () => readFileSync(join(logDir, 'prompt.log'), 'utf8').split('\n----\n').filter((p) => p.includes('TASK: Implement the approved plan') || /Implement the approved plan \(rework/.test(p));
  // Whether the context built for a task carried the result of the plan.
  const readsPlan = (task) => rt.state.list('contexts', (c) => c.taskId === task.id).some((c) => c.included.some((i) => i.ref === `task:${byKey().plan.id}`));
  return { t, rt, run, byKey, done, coded, readsPlan, close: () => { t.cleanup(); rmSync(logDir, { recursive: true, force: true }); } };
}

test('the agents that write and review the code are given the approved plan, as last revised', { skip: noBwrap }, async () => {
  const revised = 'Revised plan: total.js reads every line.';
  const revise = { match: agree.match, json: { verdict: 'revise', summary: 'Say what is read.', issues: ['Say what total.js reads'] } };
  const d = await delivery([plan, { match: `${agree.match}Revised plan`, json: agree.json }, revise,
    { match: 'FEEDBACK \\(', json: { plan: revised, technologies: [], summary: 'Said what is read.' } },
    review('TASK: Technical review of the change \\(rework', []), review('TASK: Technical review', [FIX])]);
  try {
    await d.done();
    const k = d.byKey();
    assert.equal(d.rt.audit.read({ type: 'deliberation.revised' }).length, 1);
    for (const key of ['implement', 'implement~r1', 'review', 'review~r1']) assert.ok(d.readsPlan(k[key]), `${key} has the plan`);
    const prompts = d.coded();
    assert.equal(prompts.length, 2, 'the first work and its fix');
    for (const p of prompts) assert.ok(p.includes(revised), 'the text of the approved plan');
  } finally { d.close(); }
});

test('what the final review says must be fixed is fixed, checked and reviewed again before the run completes', { skip: noBwrap }, async () => {
  const d = await delivery([plan, agree, review('TASK: Technical review of the change \\(rework', []), review('TASK: Technical review', [FIX])]);
  try {
    await d.done();
    const k = d.byKey();
    for (const key of ['implement~r1', 'verify~r1', 'review~r1']) assert.equal(k[key]?.status, 'COMPLETED', key);
    assert.match(k['implement~r1'].objective, new RegExp(`must be fixed:\\n- ${FIX}`));
    assert.ok(k['implement~r1'].dependencies.includes(k.review.id), 'the review is in the context of the fix');
    assert.equal(k['implement~r2'], undefined, 'a review with nothing to fix ends it');
    assert.ok(d.rt.workflows.getRun(d.run.id).dynamicSteps.some((s) => s.key === 'review~r1'));
    assert.equal(d.rt.audit.read({ type: 'review.fixes.scheduled' }).length, 1);
    assert.equal(d.rt.approvals.list({ status: 'PENDING' }).length, 0, 'covered by the mandate');
  } finally { d.close(); }
});

test(`a review that keeps asking stops after ${MAX_REWORKS} rounds, with its list in its document`, { skip: noBwrap }, async () => {
  const d = await delivery([plan, agree, review('TASK: Technical review', [FIX])]);
  try {
    await d.done();
    const k = d.byKey();
    assert.equal(k[`review~r${MAX_REWORKS}`].status, 'COMPLETED');
    assert.equal(k[`implement~r${MAX_REWORKS + 1}`], undefined);
    assert.equal(d.rt.audit.read({ type: 'review.fixes.left' }).length, 1);
    const doc = k[`review~r${MAX_REWORKS}`].result.deliverable.files.markdown;
    assert.match(readFileSync(join(d.rt.paths.base, doc), 'utf8'), new RegExp(`## To fix before use\\n\\n- ${FIX}`));
  } finally { d.close(); }
});

test('without a mandate nothing is added: the person reads what the review says', { skip: noBwrap }, async () => {
  const d = await delivery([plan, review('TASK: Technical review', [FIX])], { mandate: false });
  try {
    await d.done();
    assert.equal(d.byKey()['implement~r1'], undefined);
    assert.ok(d.coded()[0].includes('Change total.js, add a test.'), 'a plan a person approved is given too');
  } finally { d.close(); }
});
