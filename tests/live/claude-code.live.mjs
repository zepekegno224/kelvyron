// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// LIVE test: real missions executed by the real Claude Code CLI through the runtime (NOT a mock).
// Not part of "npm test". It uses your existing Claude Code login and may incur usage.
// Run explicitly: KELVYRON_LIVE_CLAUDE=1 node --test tests/live/claude-code.live.mjs
import { test } from 'node:test';
import { liveMissionAndContinuation } from './agent-cli-common.mjs';

test('LIVE Claude Code: auth detection, mission, live events, session continuation', { timeout: 900000 }, async (t) => {
  if (process.env.KELVYRON_LIVE_CLAUDE !== '1') { t.skip('set KELVYRON_LIVE_CLAUDE=1 to run (uses your Claude Code account)'); return; }
  await liveMissionAndContinuation(t, 'claude-code', { 'claude-code': { command: 'claude', maxBudgetUsd: 1 } });
});

test('LIVE Claude Code: the KELVYRON guard hook blocks a protected command inside a real session', { timeout: 600000 }, async (t) => {
  if (process.env.KELVYRON_LIVE_CLAUDE !== '1') { t.skip('set KELVYRON_LIVE_CLAUDE=1 to run'); return; }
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
    const blocked = /KELVYRON guard/.test(stdout);
    console.log(JSON.stringify({ mission: m.status, blockedByGuard: blocked, toolErrors: rt.missions.events(m.id).filter((e) => e.type === 'tool.completed' && e.isError).length }));
    assert.ok(blocked, 'the PreToolUse hook denied git push');
    assert.ok(rt.audit.read({ type: 'guard.denied' }).some((a) => a.data.action === 'git.push'), 'denial recorded in the KELVYRON audit log');
  } finally { d.cleanup(); }
});

test('LIVE Claude Code: a mission stopped at its time limit is resumed in the same session and finishes', { timeout: 900000 }, async (t) => {
  if (process.env.KELVYRON_LIVE_CLAUDE !== '1') { t.skip('set KELVYRON_LIVE_CLAUDE=1 to run'); return; }
  const { tempDir, liveEnv, makeRuntime, initRepo, HUMAN } = await import('../helpers.mjs');
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const assert = (await import('node:assert/strict')).default;
  const { applyRetries } = await import('../../runtime/core/orchestrator/retry-policy.mjs');
  const d = tempDir();
  try {
    initRepo(d.dir, { 'README.md': '# demo\n', 'src/.keep': '' });
    const rt = makeRuntime(d.dir, liveEnv(d.dir), { resources: { taskTimeoutExtension: 1 }, providers: { agents: { default: 'claude-code', 'claude-code': { command: 'claude', maxBudgetUsd: 1 } } } });
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const names = Array.from({ length: 20 }, (_, i) => `src/f${String(i + 1).padStart(2, '0')}.txt`);
    const id = rt.tasks.create({ title: 'Twenty files', objective: `Create the files ${names[0]} to ${names.at(-1)}, in order, with one separate Write call each, each containing its own number. Say one short sentence about the number after each file.`, type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: ['The twenty files exist, each containing its number'], timeoutMs: 25000 }).id;
    await rt.orchestrator.runTask(id);
    for (const a of rt.approvals.list({ status: 'PENDING' })) rt.approvals.grant(a.id, { approver: HUMAN, maxUses: 5 });
    rt.tasks.unblock(id);
    await rt.orchestrator.runTask(id);
    const [first] = rt.missions.list().filter((m) => m.taskId === id && m.startedAt);
    const before = names.filter((n) => existsSync(join(d.dir, n))).length;
    console.log(JSON.stringify({ first: first.status, filesWritten: before, resumable: first.resumable, reason: first.history.at(-1).reason }));
    assert.equal(first.status, 'TIMED_OUT', 'the limit was long enough to finish: lower timeoutMs');
    assert.equal(first.resumable, true);
    assert.deepEqual(applyRetries(rt, undefined, { clock: () => Date.now() + 3600000 }), [id]);
    rt.state.update('tasks', id, (x) => { x.timeoutMs = 600000; return x; });
    await rt.orchestrator.runTask(id);
    const second = rt.missions.list().find((m) => m.parentMissionId === first.id);
    console.log(JSON.stringify({ second: second.status, sameSession: second.resumeSessionId === first.sessionId, files: names.filter((n) => existsSync(join(d.dir, n))).length, task: rt.tasks.get(id).status, cost: second.usage?.costUsdReportedByProvider }));
    assert.equal(second.status, 'COLLECTED', second.history.at(-1).reason);
    assert.equal(rt.tasks.get(id).status, 'COMPLETED', JSON.stringify(rt.tasks.get(id).result?.error));
    assert.equal(names.filter((n) => existsSync(join(d.dir, n))).length, 20);
    assert.equal(names.filter((n) => second.verification.observedChanges.includes(n)).length, 20, 'the files of the stopped mission are checked too');
  } finally { d.cleanup(); }
});
