// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// LIVE test: the cross-provider workflow with the real CLIs (NOT mocks): Claude Code implements,
// Codex reviews read-only, Bootstrap consolidates. Uses both accounts and may incur usage.
// Run explicitly: BOOTSTRAP_LIVE_CROSS=1 node --test tests/live/cross-provider.live.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, liveEnv, makeRuntime, grantAll, initRepo } from '../helpers.mjs';

test('LIVE cross-provider: Claude Code implements, Codex reviews, consolidation', { timeout: 1500000 }, async (t) => {
  if (process.env.BOOTSTRAP_LIVE_CROSS !== '1') { t.skip('set BOOTSTRAP_LIVE_CROSS=1 to run (uses your Claude Code and Codex accounts)'); return; }
  const d = tempDir();
  try {
    initRepo(d.dir, { 'README.md': '# demo\n', 'src/.keep': '' });
    const rt = makeRuntime(d.dir, liveEnv(d.dir), { providers: { agents: { 'claude-code': { command: 'claude', maxBudgetUsd: 1 }, codex: { command: 'codex' } } } });
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const { run } = await rt.orchestrator.plan('Create src/sum.js exporting function sum(a, b) returning a + b, with no other file', { workflowId: 'cross-provider-review' });
    for (let i = 0; i < 5; i++) { await rt.orchestrator.runWorkflow(run.id); grantAll(rt); }
    const tasks = Object.fromEntries(rt.tasks.list({ workflowRunId: run.id }).map((x) => [x.workflowKey, x]));
    const summary = Object.fromEntries(Object.entries(tasks).map(([k, x]) => [k, { status: x.status, reason: x.history.at(-1)?.reason, provider: x.result?.provider?.provider ?? null }]));
    console.log(JSON.stringify({ summary, consolidation: tasks.consolidate.result?.output ? { summary: tasks.consolidate.result.output.summary, conflicts: tasks.consolidate.result.output.conflicts, findings: tasks.consolidate.result.output.review?.findings } : null }, null, 1));
    assert.equal(tasks.implement.status, 'COMPLETED');
    assert.equal(tasks.implement.result.provider.provider, 'claude-code');
    assert.equal(tasks.review.status, 'COMPLETED');
    assert.equal(tasks.review.result.provider.provider, 'codex');
    assert.ok(['COMPLETED', 'BLOCKED'].includes(tasks.consolidate.status), 'consolidated, or escalated if the reviewer disagreed');
    assert.deepEqual(tasks.consolidate.result.output.appliedChanges, []);
  } finally { d.cleanup(); }
});
