// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, grantAll, initRepo, REPO } from '../helpers.mjs';

const AGENT = join(REPO, 'tests', 'fixtures', 'test-agent.mjs');
const overrides = { providers: { agents: { order: ['test-agent'], custom: { 'test-agent': { command: process.execPath, args: [AGENT], versionArgs: ['--version'] } } } } };

async function setup(mode = 'ok') {
  const t = tempDir();
  initRepo(t.dir, { 'README.md': '# app\n', 'src/.keep': '' });
  const env = scriptedEnv(t.dir, [], { TEST_AGENT_MODE: mode });
  const rt = makeRuntime(t.dir, env, overrides);
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  const task = rt.tasks.create({ title: 'Add feature file', objective: 'Create src/feature.txt', type: 'implementation', assignedAgent: 'software-engineer', files: ['src/'], acceptanceCriteria: ['src/feature.txt exists'] });
  return { ...t, rt, task };
}

test('agent mission requires authorization, executes through the provider, and is independently verified', async () => {
  const s = await setup('ok');
  try {
    let o = await s.rt.orchestrator.runTask(s.task.id);
    assert.equal(o.status, 'BLOCKED');
    const [apr] = s.rt.approvals.list({ status: 'PENDING' });
    assert.equal(apr.action, 'agent.execute'); assert.equal(apr.target, `task:${s.task.id}`);
    assert.ok(!existsSync(join(s.dir, 'src/feature.txt')), 'nothing executed before approval');
    grantAll(s.rt);
    s.rt.orchestrator.unblockApproved(null);
    s.rt.tasks.unblock(s.task.id);
    o = await s.rt.orchestrator.runTask(s.task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    assert.ok(existsSync(join(s.dir, 'src/feature.txt')));
    const t = s.rt.tasks.get(s.task.id);
    assert.deepEqual(t.result.verification.observedChanges, ['src/feature.txt']);
    const ms = s.rt.missions.list();
    assert.equal(ms[0].status, 'FAILED', 'unauthorized attempt recorded as failed');
    const m = ms.at(-1);
    assert.equal(m.status, 'COLLECTED');
    assert.ok(existsSync(join(s.rt.paths.missions, m.id, 'result.json')));
  } finally { s.cleanup(); }
});

test('changes outside the mission scope fail validation', async () => {
  const s = await setup('out-of-scope');
  try {
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${s.task.id}` }); grantAll(s.rt);
    const o = await s.rt.orchestrator.runTask(s.task.id);
    assert.equal(o.status, 'FAILED');
    const scope = s.rt.tasks.get(s.task.id).validation.results.find((r) => r.method === 'scope');
    assert.deepEqual(scope.evidence.outOfScope, ['outside.txt']);
  } finally { s.cleanup(); }
});

test('agent claiming success without a result block is not accepted', async () => {
  const s = await setup('no-result');
  try {
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${s.task.id}` }); grantAll(s.rt);
    const o = await s.rt.orchestrator.runTask(s.task.id);
    assert.equal(o.status, 'FAILED');
    assert.match(o.reason, /no result block/);
  } finally { s.cleanup(); }
});

test('agent process failure is reported as FAILED with provider exit code', async () => {
  const s = await setup('fail');
  try {
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${s.task.id}` }); grantAll(s.rt);
    const o = await s.rt.orchestrator.runTask(s.task.id);
    assert.equal(o.status, 'FAILED');
    assert.equal(s.rt.missions.list()[0].verification.providerExitCode, 3);
  } finally { s.cleanup(); }
});

test('AGENT_FIRST: the agent session claims and submits through the same runtime', async () => {
  const t = tempDir();
  try {
    initRepo(t.dir, { 'README.md': '# app\n', 'src/.keep': '' });
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []), { interaction: 'AGENT_FIRST' });
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const task = rt.tasks.create({ title: 'Add a', objective: 'Create src/a.txt', type: 'implementation', files: ['src/'], acceptanceCriteria: ['src/a.txt exists'] });
    const r = await rt.orchestrator.runTask(task.id);
    assert.match(r.note, /AGENT_FIRST/);
    const { brief } = rt.orchestrator.startTask(task.id, { by: 'claude-code-session' });
    assert.match(brief, /BOOTSTRAP_RESULT_BEGIN/);
    assert.throws(() => rt.orchestrator.startTask(task.id), /already running/);
    mkdirSync(join(t.dir, 'src'), { recursive: true });
    (await import('node:fs')).writeFileSync(join(t.dir, 'src/a.txt'), 'a');
    const out = await rt.orchestrator.submitResult(task.id, { summary: 'created', criteria: [{ criterion: 'src/a.txt exists', met: true, evidence: 'ls src/a.txt' }], filesChanged: ['src/a.txt'] });
    assert.equal(out.status, 'COMPLETED', JSON.stringify(out));
    assert.deepEqual(rt.tasks.get(task.id).result.verification.observedChanges, ['src/a.txt']);
  } finally { t.cleanup(); }
});

test('worktree isolation: mission runs in its own worktree and nothing is merged', async () => {
  const s = await setup('ok');
  try {
    const task = s.rt.tasks.create({ title: 'Isolated feature', objective: 'Create src/feature.txt in isolation', type: 'implementation', files: ['src/'], acceptanceCriteria: ['done'], executionPolicy: { isolation: 'worktree' } });
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
    const o = await s.rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    const wt = s.rt.tasks.get(task.id).result.verification.worktree;
    assert.ok(existsSync(join(wt, 'src/feature.txt')));
    assert.ok(!existsSync(join(s.dir, 'src/feature.txt')), 'main working tree untouched; no automatic merge');
    assert.equal(readFileSync(join(wt, 'src/feature.txt'), 'utf8').startsWith('implemented'), true);
  } finally { s.cleanup(); }
});

test('mission timeout and cancellation', async () => {
  const s = await setup('slow');
  try {
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${s.task.id}` }); grantAll(s.rt);
    s.rt.state.update('tasks', s.task.id, (x) => ({ ...x, timeoutMs: 1500 }));
    const started = Date.now();
    const o = await s.rt.orchestrator.runTask(s.task.id);
    assert.ok(Date.now() - started < 10000, 'timeout enforced');
    assert.equal(o.status, 'FAILED'); assert.match(o.reason, /TIMED_OUT/);
    const task2 = s.rt.tasks.create({ title: 'Another', objective: 'slow work', type: 'implementation', files: ['src/'], acceptanceCriteria: ['x'] });
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${task2.id}` }); grantAll(s.rt);
    const running = s.rt.orchestrator.runTask(task2.id);
    await new Promise((r) => setTimeout(r, 700));
    const m = s.rt.missions.list().at(-1);
    assert.equal(m.status, 'RUNNING');
    const c = s.rt.missions.cancel(m.id, 'test');
    assert.equal(c.status, 'CANCELLED'); assert.equal(c.signalled, true);
    const o2 = await running;
    assert.equal(o2.status, 'FAILED'); assert.match(o2.reason, /cancelled/);
  } finally { s.cleanup(); }
});
