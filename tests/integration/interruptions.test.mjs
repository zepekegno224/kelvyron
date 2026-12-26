// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Interrupted agent missions (seen live on the carnet trial: a lost network after a sleep or a
// change of Wi-Fi, and an agent cut at its time limit while at work). Against the MOCK Claude CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, initRepo, REPO, HUMAN } from '../helpers.mjs';
import { retryPlan, applyRetries } from '../../runtime/core/orchestrator/retry-policy.mjs';

const FAKE = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');
const skip = !existsSync('/usr/bin/bwrap') && 'bwrap not installed';

async function setup(env, task = {}) {
  const t = tempDir('bs-cut-');
  initRepo(t.dir, { 'README.md': '# app\n', 'src/.keep': '' });
  const logDir = `${t.dir}.log`; mkdirSync(logDir, { recursive: true });
  const log = join(logDir, 'args.log');
  const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [], { FAKE_ARGS_LOG: log, ...env }), { providers: { agents: { order: ['claude-code'], 'claude-code': { command: process.execPath, commandArgs: [FAKE, 'claude'] } } }, security: { sandboxExtraWritable: [logDir] } });
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  const id = rt.tasks.create({ title: 'Add feature file', objective: 'Create src/feature.txt', type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: ['src/feature.txt exists'], ...task }).id;
  // The agent runs of an approved plan or of the mandate: 5 uses.
  await rt.orchestrator.runTask(id);
  for (const a of rt.approvals.list({ status: 'PENDING' })) rt.approvals.grant(a.id, { approver: HUMAN, maxUses: 5 });
  rt.tasks.unblock(id);
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).filter((c) => c.argv.includes('-p'));
  const run = async () => { await rt.orchestrator.runTask(id); return rt.tasks.get(id); };
  const missions = () => rt.missions.list().filter((m) => m.taskId === id && m.startedAt);
  return { rt, id, calls, run, missions, cleanup: () => { t.cleanup(); rmSync(logDir, { recursive: true, force: true }); } };
}
const LATER = () => Date.now() + 3600000;

test('a writing task that lost the network says so and is resumed by itself in the same session', { skip }, async () => {
  const c = await setup({ FAKE_MODE: 'network-once' });
  try {
    const failed = await c.run();
    assert.equal(failed.status, 'FAILED');
    assert.equal(failed.result.errorClass, 'NETWORK');
    assert.match(failed.result.error, /the network connection was lost.*credentials are not the cause.*ERR_PROXY_TUNNEL/);
    const [first] = c.missions();
    assert.deepEqual(first.verification.observedChanges, ['src/feature.txt']);
    const plan = retryPlan(c.rt, failed);
    assert.deepEqual([plan.eligible, plan.resume], [true, first.id], plan.reason);
    assert.ok(Date.parse(plan.nextAt) - Date.now() > 30000, 'a minute for the network to come back');
    assert.deepEqual(applyRetries(c.rt, undefined, { clock: LATER }), [c.id]);
    const done = await c.run();
    assert.equal(done.status, 'COMPLETED', JSON.stringify(done.result));
    const resumed = c.calls().at(-1).argv;
    assert.equal(resumed[resumed.indexOf('--resume') + 1], first.sessionId);
    const second = c.missions().find((m) => m.id !== first.id);
    assert.equal(second.parentMissionId, first.id);
    assert.ok(second.verification.observedChanges.includes('src/feature.txt'), 'what the interrupted mission changed is checked with this one');
    assert.equal(done.autoRetry.resumeMissionId, null, 'used once');
    assert.match(JSON.stringify(done.history), /after a passing error \(NETWORK\), continuing the agent session/);
  } finally { c.cleanup(); }
});

test('a task that wrote outside its files before the interruption waits for a person', { skip }, async () => {
  const c = await setup({ FAKE_MODE: 'network-outside' });
  try {
    const failed = await c.run();
    assert.equal(failed.status, 'FAILED');
    const plan = retryPlan(c.rt, failed);
    assert.deepEqual([plan.eligible, plan.reason], [false, 'it changed files that need your review']);
    assert.deepEqual(applyRetries(c.rt, undefined, { clock: LATER }), []);
  } finally { c.cleanup(); }
});

test('an agent still at work goes past its time limit; past the extension it is stopped and resumable', { skip }, async () => {
  const done = await setup({ FAKE_MODE: 'busy', FAKE_BUSY_MS: '3500' }, { timeoutMs: 2000 });
  try {
    const task = await done.run();
    assert.equal(task.status, 'COMPLETED', JSON.stringify(task.result));
  } finally { done.cleanup(); }
  const cut = await setup({ FAKE_MODE: 'busy', FAKE_BUSY_MS: '20000' }, { timeoutMs: 1000 });
  try {
    const task = await cut.run();
    assert.equal(task.status, 'FAILED');
    assert.equal(task.result.errorClass, 'TIMEOUT');
    const [mission] = cut.missions();
    assert.equal(mission.status, 'TIMED_OUT');
    assert.ok(Array.isArray(mission.verification.observedChanges), 'the changes of a stopped mission are kept');
    assert.equal(retryPlan(cut.rt, task).resume, mission.id);
  } finally { cut.cleanup(); }
});
