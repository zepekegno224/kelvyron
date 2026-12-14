// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Agent questions: an agent that cannot go on without a decision of the person stops and asks
// ("question" in its result block). The task waits, BLOCKED, with the question shown in the task and
// in what needs attention; the person answers from the web (or "bootstrap task answer"), and the
// agent's session goes on in a new mission with the answer, validated like any run. The agent is the
// MOCK Claude Code CLI (tests/fixtures/fake-agent-cli.mjs, FAKE_MODE=ask) in the real mission sandbox.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, initRepo, cli, grantAll, REPO, TEST_ENV_PASSTHROUGH } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { attentionItems } from '../../runtime/core/orchestrator/retry-policy.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const FAKE = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');
const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-questions-0123456789abcdefgh';
const QUESTION = 'Which greeting should the feature use: hello or bonjour?';
const skip = !existsSync('/usr/bin/bwrap') && 'bwrap not installed (missions require the sandbox)';
let t; let env; let overrides; let srv; let port; let logDir; let c;
const auth = new SoftAuthenticator({ origin: ORIGIN });
const rt = () => makeRuntime(t.dir, env, overrides);
const newTask = (title) => rt().tasks.create({ title, objective: 'Create src/feature.txt with the greeting', type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: ['src/feature.txt exists'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(100); } }

async function approve(id) {
  const body = { decision: 'APPROVE', reason: 'go on', expiresInMinutes: 10, maxUses: 1 };
  const o = await c.post(`/api/v1/approvals/${id}/decision/options`, body, 'approval-decision');
  assert.equal(o.status, 200, o.text);
  const r = await c.post(`/api/v1/approvals/${id}/decision`, { ...body, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'approval-decision');
  assert.equal(r.status, 200, r.text);
}

before(async () => {
  if (skip) return;
  t = tempDir('bs-question-');
  initRepo(t.dir, { 'README.md': '# app\n', 'src/.keep': '' });
  logDir = `${t.dir}.log`; mkdirSync(logDir, { recursive: true });
  env = scriptedEnv(t.dir, [], { FAKE_MODE: 'ask', FAKE_ARGS_LOG: join(logDir, 'args.log') });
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

test('the agent asks, the task waits for the person; the answer from the web resumes the same session and the task completes', { skip }, async () => {
  const task = newTask('Greeting feature');
  const first = await c.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
  assert.equal(first.json.status, 'APPROVAL_REQUIRED', first.text);
  await approve(first.json.approvalId);
  const run = await c.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission');
  assert.ok([200, 202].includes(run.status), run.text);
  const waiting = await until(() => { const x = rt().tasks.get(task.id); return x.status === 'BLOCKED' && x; });
  // Waiting for the answer: nothing written, nothing validated, the question shown everywhere.
  assert.equal(waiting.intervention.kind, 'question');
  assert.equal(waiting.question.text, QUESTION);
  assert.ok(!existsSync(join(t.dir, 'src', 'feature.txt')), 'the agent did not guess');
  const asked = rt().state.get('missions', waiting.question.missionId);
  assert.equal(asked.status, 'COLLECTED'); assert.ok(asked.sessionId);
  const detail = await c.call(`/api/v1/tasks/${task.id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual([detail.json.question.text, detail.json.question.open, detail.json.question.answer], [QUESTION, true, null]);
  assert.equal(detail.json.startability.code, 'QUESTION');
  const item = attentionItems(rt()).find((i) => i.taskId === task.id);
  assert.deepEqual([item.kind, item.needsYou], ['question', true]); assert.match(item.reason, /hello or bonjour/);
  assert.equal((await c.post(`/api/v1/tasks/${task.id}/run`, {}, 'mission')).status, 409, 'starting it over is refused while it waits');
  // The answer: a person's web session only, plain text.
  const bearer = await new WebClient({ port, origin: ORIGIN, token: TOKEN }).post(`/api/v1/tasks/${task.id}/answer`, { text: 'bonjour' }, 'mission');
  assert.equal(bearer.status, 401, 'the bearer token cannot answer');
  for (const text of ['', 'x'.repeat(4001), 'esc \u001b[2J', 'hidden ‮ text']) assert.equal((await c.post(`/api/v1/tasks/${task.id}/answer`, { text }, 'mission')).status, 422);
  const ask = await c.post(`/api/v1/tasks/${task.id}/answer`, { text: 'bonjour' }, 'mission');
  assert.equal(ask.json.status, 'APPROVAL_REQUIRED', 'the agent goes on in a new mission: its own approval first');
  assert.equal(rt().tasks.get(task.id).question.answeredAt, null, 'nothing changed without the approval');
  await approve(ask.json.approvalId);
  const answered = await c.post(`/api/v1/tasks/${task.id}/answer`, { text: 'bonjour' }, 'mission');
  assert.ok([200, 202].includes(answered.status), answered.text);
  const done = await until(() => { const x = rt().tasks.get(task.id); return ['COMPLETED', 'FAILED', 'REVIEW'].includes(x.status) && x; });
  assert.equal(done.status, 'COMPLETED', JSON.stringify(done.history.slice(-4)));
  assert.equal(readFileSync(join(t.dir, 'src', 'feature.txt'), 'utf8'), 'implemented: bonjour\n');
  const next = rt().missions.list().find((m) => m.parentMissionId === asked.id);
  assert.equal(next.resumeSessionId, asked.sessionId, 'the same agent session goes on');
  assert.equal(done.question.answer, 'bonjour'); assert.match(done.question.answeredBy, /^web:/);
  assert.equal(done.validation.status, 'PASS');
  assert.ok(!attentionItems(rt()).some((i) => i.taskId === task.id && i.kind === 'question'));
  assert.equal((await c.post(`/api/v1/tasks/${task.id}/answer`, { text: 'again' }, 'mission')).status, 409, 'answered once');
  const audit = rt().audit.read({});
  assert.ok(audit.some((e) => e.type === 'task.question' && e.data.id === task.id));
  assert.ok(audit.some((e) => e.type === 'task.question.answered' && e.data.id === task.id));
  assert.ok(audit.some((e) => e.type === 'web.task.answer' && e.data.outcome === 'started'));
  assert.ok(!JSON.stringify(audit.filter((e) => e.type.startsWith('task.question'))).includes('bonjour'), 'the audit records sizes, not the text');
});

test('"bootstrap task answer": refused inside an agent session and for a task that waits for nothing; answered, the run goes on', { skip }, async () => {
  const task = newTask('Greeting feature, from the terminal');
  let o = await rt().orchestrator.runTask(task.id);
  assert.equal(o.status, 'BLOCKED'); assert.ok(o.approval);
  grantAll(rt()); rt().tasks.unblock(task.id);
  o = await rt().orchestrator.runTask(task.id);
  assert.equal(o.status, 'BLOCKED'); assert.equal(o.question, QUESTION);
  const inAgent = cli(['task', 'answer', task.id, '--text', 'hello'], { cwd: t.dir, env: { ...env, CLAUDECODE: '1' } });
  assert.notEqual(inAgent.code, 0); assert.match(inAgent.err + inAgent.out, /not from inside an agent session/);
  const other = newTask('Nothing to answer');
  const none = cli(['task', 'answer', other.id, '--text', 'hello'], { cwd: t.dir, env: { ...env, CLAUDECODE: '' } });
  assert.notEqual(none.code, 0); assert.match(none.err + none.out, /not waiting for an answer/);
  const needs = cli(['task', 'answer', task.id, '--text', 'hello'], { cwd: t.dir, env: { ...env, CLAUDECODE: '' } });
  assert.equal(needs.code, 0, needs.err);
  assert.match(needs.out, /needs approval apr-/);
  assert.equal(rt().tasks.get(task.id).question.answeredAt, null, 'nothing changed without the approval');
  await assert.rejects(rt().orchestrator.answerQuestion(other.id, 'x'), /not waiting/);
  grantAll(rt());
  const r = await rt().orchestrator.answerQuestion(task.id, 'hello', { actor: 'human' });
  assert.equal(r.status, 'COMPLETED', JSON.stringify(r));
  assert.equal(readFileSync(join(t.dir, 'src', 'feature.txt'), 'utf8'), 'implemented: hello\n');
});
