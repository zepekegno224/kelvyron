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
