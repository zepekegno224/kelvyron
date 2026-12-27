// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Agent questions: an agent that cannot go on without a decision of the person stops and asks
// ("question" in its result block). The task waits, BLOCKED, with the question shown in the task and
// in what needs attention; the person answers from the web (or "kelvyron task answer"), and the
// agent's session goes on in a new mission with the answer, validated like any run. The agent is the
// MOCK Claude Code CLI (tests/fixtures/fake-agent-cli.mjs, FAKE_MODE=ask) in the real mission sandbox.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, initRepo, cli, grantAll, REPO, TEST_ENV_PASSTHROUGH, HUMAN } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { attentionItems } from '../../runtime/core/orchestrator/retry-policy.mjs';
import { decisionText } from '../../runtime/core/orchestrator/autonomy.mjs';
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
const newTask = (title, objective = 'Create src/feature.txt with the greeting') => rt().tasks.create({ title, objective, type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: ['src/feature.txt exists'] });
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
  assert.equal(waiting.attempts, 0, 'neither the approval wait nor the question uses the retry budget');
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
  assert.equal(done.attempts, 1);
  assert.equal(done.validation.status, 'PASS');
  assert.ok(!attentionItems(rt()).some((i) => i.taskId === task.id && i.kind === 'question'));
  assert.equal((await c.post(`/api/v1/tasks/${task.id}/answer`, { text: 'again' }, 'mission')).status, 409, 'answered once');
  const audit = rt().audit.read({});
  assert.ok(audit.some((e) => e.type === 'task.question' && e.data.id === task.id));
  assert.ok(audit.some((e) => e.type === 'task.question.answered' && e.data.id === task.id));
  assert.ok(audit.some((e) => e.type === 'web.task.answer' && e.data.outcome === 'started'));
  assert.ok(!JSON.stringify(audit.filter((e) => e.type.startsWith('task.question'))).includes('bonjour'), 'the audit records sizes, not the text');
});

test('"kelvyron task answer": refused inside an agent session and for a task that waits for nothing; answered, the run goes on', { skip }, async () => {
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

// Starts a task with the person's approvals until it waits on the agent's question.
async function askOf(task) {
  await rt().orchestrator.runTask(task.id);
  grantAll(rt()); rt().tasks.unblock(task.id);
  const o = await rt().orchestrator.runTask(task.id);
  assert.equal(o.question, QUESTION, JSON.stringify(o));
  return o;
}
// The continuation is a new mission: the first try asks for its approval.
async function answer(taskId, text, options = {}) {
  const o = await rt().orchestrator.answerQuestion(taskId, text, { actor: 'human', ...options });
  if (o.status !== 'APPROVAL_REQUIRED') return o;
  grantAll(rt());
  return rt().orchestrator.answerQuestion(taskId, text, { actor: 'human', ...options });
}
const messageTo = (taskId) => rt().missions.list().find((m) => m.taskId === taskId && m.parentMissionId).objective;

test('the files an agent names with its question are allowed only when the person says so, and the answer is kept with the task', { skip }, async () => {
  const objective = 'Create src/feature.txt with the greeting (NEEDS-TEST-FILE)';
  const kept = newTask('Answer without the files', objective);
  const o = await askOf(kept);
  // Outside the project, KELVYRON's folder and what the task already covers are dropped.
  assert.deepEqual(o.filesNeeded, ['tests/feature.test.js']);
  assert.match(attentionItems(rt()).find((i) => i.taskId === kept.id).command, /--allow-files/);
  const shown = cli(['task', 'show', kept.id], { cwd: t.dir, env });
  assert.match(shown.out, /Agent question: Which greeting/); assert.match(shown.out, /tests\/feature\.test\.js \(allow with: kelvyron task answer \S+ --text ANSWER --allow-files\)/);
  let r = await answer(kept.id, 'hello');
  assert.equal(r.status, 'COMPLETED', JSON.stringify(r));
  assert.deepEqual(rt().tasks.get(kept.id).files, ['src/']);
  assert.match(messageTo(kept.id), /DID NOT ALLOW CHANGES TO: tests\/feature\.test\.js/);
  assert.match(messageTo(kept.id), /takes precedence over the objective and the acceptance criteria/);
  assert.ok(!existsSync(join(t.dir, 'tests', 'feature.test.js')));

  const allowed = newTask('Answer with the files', objective);
  await askOf(allowed);
  r = await answer(allowed.id, 'bonjour', { allowFiles: true });
  assert.equal(r.status, 'COMPLETED', JSON.stringify(r));
  const done = rt().tasks.get(allowed.id);
  assert.deepEqual(done.files, ['src/', 'tests/feature.test.js']);
  assert.deepEqual(done.question.filesAllowed, ['tests/feature.test.js']);
  assert.equal(readFileSync(join(t.dir, 'tests', 'feature.test.js'), 'utf8'), '// expects bonjour\n');
  assert.ok(rt().audit.read({}).some((e) => e.type === 'task.scope.widened' && e.data.id === allowed.id));
  // Whoever judges or continues the work reads what the person decided.
  const text = decisionText(done);
  assert.match(text, /DECIDED BY THE PERSON/); assert.match(text, /answered: bonjour/); assert.match(text, /allowed to change: tests\/feature\.test\.js/);
  const after_ = rt().tasks.create({ title: 'After', objective: 'x', type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: ['done'], dependencies: [allowed.id] });
  assert.match(JSON.stringify(rt().orchestrator.buildContext(after_)), /answered: bonjour/);
  assert.match(JSON.stringify(rt().orchestrator.buildContext(done)), /answered: bonjour/);
});

test('allowing files needs a question that names some', { skip }, async () => {
  const task = newTask('Nothing to allow');
  await askOf(task);
  grantAll(rt());
  await assert.rejects(rt().orchestrator.answerQuestion(task.id, 'hello', { actor: 'human', allowFiles: true }), /names no file/);
  assert.equal(rt().tasks.get(task.id).question.answeredAt, null);
  const web = await c.post(`/api/v1/tasks/${task.id}/answer`, { text: 'hello', allowFiles: true }, 'mission');
  assert.equal(web.status, 422, web.text);
  assert.equal((await c.post(`/api/v1/tasks/${task.id}/answer`, { text: 'hello', allowFiles: 'yes' }, 'mission')).status, 422);
});

test('what was changed before the question is checked with the rest', { skip }, async () => {
  const task = newTask('Writes before asking', 'Create src/feature.txt with the greeting (ASKS-AFTER-WRITING)');
  await askOf(task);
  const r = await answer(task.id, 'hello');
  assert.notEqual(r.status, 'COMPLETED', JSON.stringify(r));
  const x = rt().tasks.get(task.id);
  assert.match(JSON.stringify(x.validation), /notes\.txt/);
  rmSync(join(t.dir, 'notes.txt'));
});

test('the web layer allows the named files only with allowFiles: true', { skip }, async () => {
  const task = newTask('Allowed from the web', 'Create src/feature.txt with the greeting (NEEDS-TEST-FILE)');
  rmSync(join(t.dir, 'tests'), { recursive: true, force: true });
  await askOf(task);
  const detail = await c.call(`/api/v1/tasks/${task.id}`);
  assert.deepEqual([detail.json.question.filesNeeded, detail.json.question.filesAllowed], [['tests/feature.test.js'], []]);
  const first = await c.post(`/api/v1/tasks/${task.id}/answer`, { text: 'bonjour', allowFiles: true }, 'mission');
  assert.equal(first.json.status, 'APPROVAL_REQUIRED', first.text);
  assert.deepEqual(rt().tasks.get(task.id).files, ['src/'], 'nothing widened without the approval');
  await approve(first.json.approvalId);
  const res = await c.post(`/api/v1/tasks/${task.id}/answer`, { text: 'bonjour', allowFiles: true }, 'mission');
  assert.ok([200, 202].includes(res.status), res.text);
  const done = await until(() => { const x = rt().tasks.get(task.id); return ['COMPLETED', 'FAILED', 'REVIEW'].includes(x.status) && x; });
  assert.equal(done.status, 'COMPLETED', JSON.stringify(done.history.slice(-4)));
  assert.deepEqual(done.files, ['src/', 'tests/feature.test.js']);
});

test('a refused approval uses the retry budget, so it is not asked without end; an approval wait does not', { skip }, async () => {
  const task = newTask('Refused');
  for (let n = 1; n <= 3; n++) {
    const o = await rt().orchestrator.runTask(task.id);
    assert.equal(o.status, 'BLOCKED', JSON.stringify(o));
    assert.equal(rt().tasks.get(task.id).attempts, n - 1, 'waiting is not counted');
    rt().approvals.reject(o.approval, { approver: HUMAN, reason: 'no' });
    rt().orchestrator.unblockApproved(task.workflowRunId ?? undefined);
    assert.equal(rt().tasks.get(task.id).attempts, n, 'the refusal is');
  }
  await assert.rejects(rt().orchestrator.runTask(task.id), /retry budget/);
});
