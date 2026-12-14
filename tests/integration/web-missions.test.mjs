// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Missions from the web UI (cycle 2.15): start a task's mission, follow-up messages, cancel, live
// state, all from a human web session with CSRF; never with the bearer token. The agent is the MOCK
// Claude Code CLI (tests/fixtures/fake-agent-cli.mjs) run in the real mission sandbox; no live provider.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, initRepo, REPO, TEST_ENV_PASSTHROUGH } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const FAKE = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');
const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-missions-0123456789abcdefghi';
const skip = !existsSync('/usr/bin/bwrap') && 'bwrap not installed (missions require the sandbox)';
let t; let env; let overrides; let srv; let port; let logDir; let c;
const auth = new SoftAuthenticator({ origin: ORIGIN });
const rt = () => makeRuntime(t.dir, env, overrides);
const newTask = (extra = {}) => rt().tasks.create({ title: 'Add feature file', objective: 'Create src/feature.txt', type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: ['src/feature.txt exists'], ...extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(100); } }

async function approve(id) {
  const body = { decision: 'APPROVE', reason: 'run it from the web', expiresInMinutes: 10, maxUses: 1 };
  const o = await c.post(`/api/v1/approvals/${id}/decision/options`, body, 'approval-decision');
  assert.equal(o.status, 200, o.text);
  const r = await c.post(`/api/v1/approvals/${id}/decision`, { ...body, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'approval-decision');
  assert.equal(r.status, 200, r.text);
}

before(async () => {
  if (skip) return;
  t = tempDir('bs-web-msn-');
  initRepo(t.dir, { 'README.md': '# app\n', 'src/.keep': '' });
  logDir = `${t.dir}.log`; mkdirSync(logDir, { recursive: true });
  env = scriptedEnv(t.dir, [], { FAKE_ARGS_LOG: join(logDir, 'args.log') });
// Phase 7: these tests check the passkey step-up of every decision, so the decision window
// (security.web.decisionWindowMinutes, default 15) is off here; it is tested in web-decision-window.test.mjs.
  overrides = { providers: { agents: { order: ['claude-code'], default: 'claude-code', 'claude-code': { command: process.execPath, commandArgs: [FAKE, 'claude'] } } }, security: { sandboxExtraWritable: [logDir], agentEnvPassthrough: TEST_ENV_PASSTHROUGH, web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } } };
  await rt().orchestrator.init({ mode: 'PROJECT_MODE' });
  setApproverPassphrase(env, PASS);
  srv = createApiServer({ root: t.dir, env, token: TOKEN, overrides, web: { origins: [ORIGIN] } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  port = srv.address().port;
  c = new WebClient({ port, origin: ORIGIN });
  const { code } = createEnrollmentCode(env);
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'm', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => {
  if (skip) return;
  srv.closeAllConnections?.(); await new Promise((r) => srv.close(r));
  t.cleanup(); rmSync(logDir, { recursive: true, force: true });
});

test('start: first the agent.execute approval is requested, then the approved mission runs in the sandbox', { skip }, async () => {
  const task = newTask({ executionPolicy: { humanReview: true } });
  const bearer = await new WebClient({ port, origin: ORIGIN, token: TOKEN }).post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
  assert.equal(bearer.status, 401, 'the bearer token cannot start missions');
  const first = await c.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.status, 'APPROVAL_REQUIRED');
  const apr = rt().approvals.store.get(first.json.approvalId);
  assert.equal(apr.action, 'agent.execute'); assert.equal(apr.target, `task:${task.id}`); assert.equal(apr.status, 'PENDING');
  await approve(apr.id);
  const run = await c.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
  assert.ok([200, 202].includes(run.status), run.text);
  const missionId = run.json.missionId ?? rt().missions.list().filter((m) => m.taskId === task.id).at(-1)?.id;
  assert.ok(missionId, run.text);
  const done = await until(() => { const m = rt().state.get('missions', missionId); return m && !['CREATED', 'VALIDATED', 'AUTHORIZED', 'RUNNING'].includes(m.status) && m; });
  assert.equal(done.status, 'COLLECTED', JSON.stringify(done.history));
  const detail = await c.call(`/api/v1/missions/${missionId}`);
  assert.equal(detail.status, 200); assert.equal(detail.json.id, missionId); assert.equal(detail.json.active, false); assert.equal(detail.json.resumable, true);
  assert.ok(rt().audit.read({ type: 'web.mission.start' }).some((e) => e.data.taskId === task.id));
});

test('follow-up message: own approval first, then continues the same agent session', { skip }, async () => {
  const prev = await until(() => rt().missions.list().filter((m) => m.status === 'COLLECTED').at(-1));
  for (const text of ['', 'x'.repeat(4001), 'hidden ‮ text', 'esc \u001b[2J']) {
    const r = await c.post(`/api/v1/missions/${prev.id}/messages`, { text }, 'mission');
    assert.equal(r.status, 422, JSON.stringify(text.slice(0, 20)));
  }
  const count = rt().missions.list().length;
  const ask = await c.post(`/api/v1/missions/${prev.id}/messages`, { text: 'Also add a newline' }, 'mission');
  assert.equal(ask.status, 200, ask.text); assert.equal(ask.json.status, 'APPROVAL_REQUIRED');
  assert.equal(rt().missions.list().length, count, 'no mission was created for the message that needs approval');
  await approve(ask.json.approvalId);
  const go = await c.post(`/api/v1/missions/${prev.id}/messages`, { text: 'Also add a newline' }, 'mission');
  assert.ok([200, 202].includes(go.status), go.text);
  const child = await until(() => rt().missions.list().find((m) => m.parentMissionId === prev.id && !['CREATED', 'VALIDATED', 'AUTHORIZED', 'RUNNING'].includes(m.status)));
  assert.equal(child.status, 'COLLECTED', JSON.stringify(child.history));
  assert.equal(child.sessionId, prev.sessionId, 'same agent session');
  const a = rt().audit.read({ type: 'web.mission.message' });
  assert.ok(a.some((e) => e.data.outcome === 'started')); assert.ok(!JSON.stringify(a).includes('Also add a newline'), 'message text is not copied into the audit');
});

test('cancel: a running mission is stopped from the web; a finished one cannot be cancelled', { skip }, async () => {
  env.FAKE_MODE = 'slow';
  try {
    const task = newTask({ title: 'Slow feature' });
    const first = await c.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
    assert.equal(first.json.status, 'APPROVAL_REQUIRED', first.text);
    await approve(first.json.approvalId);
    const stream = await c.stream('/api/v1/events');
    const run = await c.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
    assert.ok([200, 202].includes(run.status), run.text);
    const m = await until(() => rt().missions.list().find((x) => x.taskId === task.id && x.status === 'RUNNING'));
    await stream.waitFor((e) => e.type === 'agent.started' && e.subject === m.id, 8000);
    const bearer = await new WebClient({ port, origin: ORIGIN, token: TOKEN }).post(`/api/v1/missions/${m.id}/cancel`, {}, 'mission');
    assert.equal(bearer.status, 401);
    const cancel = await c.post(`/api/v1/missions/${m.id}/cancel`, {}, 'mission');
    assert.equal(cancel.status, 200, cancel.text); assert.equal(cancel.json.status, 'CANCELLED');
    await stream.waitFor((e) => e.type === 'agent.failed' && e.subject === m.id, 8000);
    stream.close();
    await until(() => srv.bootstrapWeb.runs.size === 0, 15000);
    const again = await c.post(`/api/v1/missions/${m.id}/cancel`, {}, 'mission');
    assert.equal(again.status, 409);
    assert.ok(rt().audit.read({ type: 'web.mission.cancel' }).some((e) => e.data.missionId === m.id));
  } finally { delete env.FAKE_MODE; }
});

test('mission routes validate ids and refuse unknown missions and AGENT_FIRST starts', { skip }, async () => {
  assert.equal((await c.post('/api/v1/missions/msn-unknown-1/cancel', {}, 'mission')).status, 404);
  assert.equal((await c.post('/api/v1/missions/msn-unknown-1/messages', { text: 'hi' }, 'mission')).status, 404);
  assert.equal((await c.post('/api/v1/missions/bad/cancel', {}, 'mission')).status, 400);
  assert.equal((await c.post('/api/v1/tasks/task-unknown-1/run', {}, 'mission')).status, 404);
  assert.equal((await c.post('/api/v1/tasks/task-a_b/run', {}, 'mission')).status, 400);
  assert.equal((await c.call('/api/v1/missions/msn-unknown-1')).status, 404);
  const task = newTask({ title: 'Agent first' });
  const s2 = createApiServer({ root: t.dir, env, token: TOKEN, overrides: { ...overrides, interaction: 'AGENT_FIRST' }, web: { origins: [ORIGIN] } });
  await new Promise((ok) => s2.listen(0, '127.0.0.1', ok));
  try {
    const c2 = new WebClient({ port: s2.address().port, origin: ORIGIN });
    const o = await c2.post('/api/v1/auth/login/options', {}, 'auth');
    // Cycle 2.16: a new server process opens the sealed passkey store with the approver passphrase.
    assert.equal((await c2.post('/api/v1/auth/login', { loginId: o.json.loginId, passphrase: PASS, credential: auth.get({ challenge: o.json.publicKey.challenge }) }, 'auth')).status, 200);
    const r = await c2.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
    assert.equal(r.status, 409); assert.equal(r.json.error.code, 'AGENT_FIRST');
  } finally { s2.closeAllConnections?.(); await new Promise((r) => s2.close(r)); }
});
