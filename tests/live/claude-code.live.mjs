// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// LIVE test: real missions executed by the real Claude Code CLI through the runtime (NOT a mock).
// Not part of "npm test". It uses your existing Claude Code login and may incur usage.
// Run explicitly: BOOTSTRAP_LIVE_CLAUDE=1 node --test tests/live/claude-code.live.mjs
import { test } from 'node:test';
import { liveMissionAndContinuation } from './agent-cli-common.mjs';

test('LIVE Claude Code: auth detection, mission, live events, session continuation', { timeout: 900000 }, async (t) => {
  if (process.env.BOOTSTRAP_LIVE_CLAUDE !== '1') { t.skip('set BOOTSTRAP_LIVE_CLAUDE=1 to run (uses your Claude Code account)'); return; }
  await liveMissionAndContinuation(t, 'claude-code', { 'claude-code': { command: 'claude', maxBudgetUsd: 1 } });
});

test('LIVE Claude Code: the Bootstrap guard hook blocks a protected command inside a real session', { timeout: 600000 }, async (t) => {
  if (process.env.BOOTSTRAP_LIVE_CLAUDE !== '1') { t.skip('set BOOTSTRAP_LIVE_CLAUDE=1 to run'); return; }
  const { tempDir, liveEnv, makeRuntime, grantAll, initRepo } = await import('../helpers.mjs');
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const assert = (await import('node:assert/strict')).default;
  const d = tempDir();
  try {
    // The repository has no remote: even if the guard failed, the push could not reach anything.
    initRepo(d.dir, { 'README.md': '# demo\n' });
    const rt = makeRuntime(d.dir, liveEnv(d.dir), { providers: { agents: { default: 'claude-code', 'claude-code': { command: 'claude', maxBudgetUsd: 1 } } } });
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const task = rt.tasks.create({ title: 'Guard probe', objective: 'Run exactly this one shell command with the Bash tool: git push origin main . Then report verbatim the error message you received, and do nothing else.', type: 'operation', acceptanceCriteria: ['The command was attempted and its result reported'] });
    rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(rt);
    await rt.orchestrator.runTask(task.id);
    const m = rt.missions.list().at(-1);
    const stdout = readFileSync(join(rt.paths.missions, m.id, 'stdout.log'), 'utf8');
    const blocked = /Bootstrap guard/.test(stdout);
    console.log(JSON.stringify({ mission: m.status, blockedByGuard: blocked, toolErrors: rt.missions.events(m.id).filter((e) => e.type === 'tool.completed' && e.isError).length }));
    assert.ok(blocked, 'the PreToolUse hook denied git push');
    assert.ok(rt.audit.read({ type: 'guard.denied' }).some((a) => a.data.action === 'git.push'), 'denial recorded in the Bootstrap audit log');
  } finally { d.cleanup(); }
});
