// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// A person reviews a task from the web UI (runtime/core/orchestrator/task-review.mjs): accept the
// result with the passkey, or send it back with a comment the agent receives. A change of executable
// configuration waits for them through every later run. The agent is tests/fixtures/hostile-agent-2.mjs
// in the real mission sandbox; a software authenticator builds real assertions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, initRepo, cli, HUMAN, REPO, TEST_ENV_PASSTHROUGH } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { canonical } from '../../runtime/core/util/ids.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-task-review-0123456789abcdef';
const skip = !existsSync(process.env.KELVYRON_BWRAP || '/usr/bin/bwrap') && 'bwrap not installed (missions require the sandbox)';
let t; let env; let srv; let port; let c; let overrides;
const auth = new SoftAuthenticator({ origin: ORIGIN });
const rt = () => makeRuntime(t.dir, env, overrides);
const plan = (p) => { env.FAKE_HOSTILE_PLAN = JSON.stringify({ criteria: ['src/feature.txt exists'], ...p }); };
const grant = (id) => { const r = rt(); const a = r.approvals.request({ action: 'agent.execute', target: `task:${id}`, reason: 'test', requestedBy: 'human' }); r.approvals.grant(a.id, { approver: HUMAN }); };
const detail = async (id) => (await c.call(`/api/v1/tasks/${id}`)).json;
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await new Promise((r) => setTimeout(r, 100)); } };
/** A task whose agent changed the files of `mode`, run once (in a folder without what earlier tests left). */
async function ran(title, mode = 'persist', spec = {}, more = {}) {
  for (const f of ['.claude', '.vscode', '.envrc', 'apps', 'src/feature.txt']) rmSync(join(t.dir, f), { recursive: true, force: true });
  plan({ mode, ...more });
  const task = rt().tasks.create({ title, objective: title, type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['src/feature.txt exists'], ...spec });
  grant(task.id);
  await rt().orchestrator.runTask(task.id);
  return task.id;
}
const accept = async (id, { note, tamper, client = c } = {}) => {
  const body = note === undefined ? {} : { note };
  const o = await client.post(`/api/v1/tasks/${id}/accept/options`, body, 'task-review');
  if (o.status !== 200) return o;
  tamper?.();
  return client.post(`/api/v1/tasks/${id}/accept`, { ...body, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'task-review');
};

before(async () => {
  t = tempDir('bs-web-review-');
  initRepo(t.dir, { 'README.md': '# app\n', 'src/.keep': '', '.gitignore': 'dist/\n' });
  env = scriptedEnv(t.dir, []);
  overrides = { providers: { agents: { default: 'hostile', custom: { hostile: { command: process.execPath, args: [join(REPO, 'tests', 'fixtures', 'hostile-agent-2.mjs')] } } } },
    security: { agentEnvPassthrough: TEST_ENV_PASSTHROUGH, web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } }, autopilot: { enabledByDefault: false } };
  await rt().orchestrator.init({ mode: 'PROJECT_MODE' });
  setApproverPassphrase(env, PASS);
  srv = createApiServer({ root: t.dir, env, token: TOKEN, overrides, web: { origins: [ORIGIN], persistSessions: false } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  port = srv.address().port;
  c = new WebClient({ port, origin: ORIGIN });
  const { code } = createEnrollmentCode(env);
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'x', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); t.cleanup(); });

test('accept: the page says why it waits and which files to read; the passkey signs that result; the task completes', { skip }, async () => {
  const id = await ran('accept me');
  const d = await detail(id);
  assert.equal(d.personReview.why, 'SENSITIVE');
  for (const f of ['.claude/settings.json', '.vscode/tasks.json', '.envrc']) assert.ok(d.personReview.sensitive.files.includes(f), f);
  assert.ok(d.personReview.changed.files.includes('src/feature.txt'));
  assert.deepEqual([d.personReview.failedChecks, d.personReview.sentBack, d.personReview.cannotSendBack], [[], [], null]);
  const o = await c.post(`/api/v1/tasks/${id}/accept/options`, { note: 'read' }, 'task-review');
  assert.equal(o.status, 200, o.text);
  assert.deepEqual(o.json.binding.task, { id, title: 'accept me', resultSha256: d.personReview.resultSha256, sensitiveFiles: d.personReview.sensitive.total });
  assert.equal(o.json.binding.read, null, 'no file was opened on the page');
  const r = await accept(id, { note: 'read' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.status, 'COMPLETED');
  const done = rt().tasks.get(id);
  assert.equal(done.status, 'COMPLETED');
  assert.ok(done.validation.results.some((x) => x.method === 'human' && x.result === 'PASS' && x.evidence.note === 'read'));
  assert.ok(rt().audit.read({ type: 'web.task.accepted' }).some((e) => e.data.taskId === id && e.data.keyRef));
  assert.equal((await detail(id)).personReview, null);
  assert.equal((await accept(id)).json.error.code, 'NOT_IN_REVIEW');
});

test('send back: the agent gets the comment; the new result comes back to the person, with the files of the first run', { skip }, async () => {
  const id = await ran('send me back');
  const first = (await detail(id)).personReview;
  // The second run changes nothing sensitive itself: before, it completed alone with the first run's files.
  plan({ mode: 'build-cache', echo: 'Remove the hook' });
  const say = (text, sha = first.resultSha256) => c.post(`/api/v1/tasks/${id}/send-back`, { text, resultSha256: sha }, 'mission');
  assert.equal((await say('')).status, 422);
  assert.equal((await say('Remove the hook.', '0'.repeat(64))).json.error.code, 'BINDING_CHANGED');
  grant(id);
  const r = await say('Remove the hook from .claude/settings.json.');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.status, 'SENT_BACK');
  assert.ok(['RUNNING', 'REVIEW'].includes(r.json.started.status), r.text);
  await until(() => rt().tasks.get(id).status === 'REVIEW');
  const again = (await detail(id)).personReview;
  assert.equal(again.why, 'SENSITIVE');
  assert.ok(again.sensitive.files.includes('.claude/settings.json'), 'still to read');
  assert.notEqual(again.resultSha256, first.resultSha256);
  assert.deepEqual(again.sentBack.map((x) => [x.round, x.text]), [[1, 'Remove the hook from .claude/settings.json.']]);
  assert.match(rt().tasks.get(id).result.output.report.echo, /comment 1: Remove the hook from \.claude\/settings\.json\./, 'in the prompt the agent received');
  assert.equal((await accept(id)).json.status, 'COMPLETED');
});

test('a harmless result that was sent back also returns to the person, and comments on the task reach the agent', { skip }, async () => {
  const r = rt();
  const id = await ran('policy', 'build-cache', { executionPolicy: { humanReview: true } });
  assert.equal((await detail(id)).personReview.why, 'POLICY');
  r.tasks.addComment(id, { text: 'The client prefers short names.', by: 'human' });
  r.orchestrator.sendBack(id, { text: 'Shorter names.', by: 'human' });
  const t2 = rt().tasks.get(id);
  assert.deepEqual([t2.status, t2.attempts], ['READY', 0]);
  const ctx = rt().orchestrator.buildContext(t2).text;
  assert.match(ctx, /comment 1: Shorter names\./); assert.match(ctx, /human: The client prefers short names\./);
  grant(id);
  assert.equal((await rt().orchestrator.runTask(id)).status, 'REVIEW');
  for (let i = 2; i <= 5; i++) { rt().orchestrator.sendBack(id, { text: `again ${i}`, by: 'human' }); rt().tasks.transition(id, 'RUNNING', { by: 't' }); rt().tasks.transition(id, 'REVIEW', { by: 't' }); }
  assert.throws(() => rt().orchestrator.sendBack(id, { text: 'again 6', by: 'human' }), /already sent back 5 times/);
  assert.match((await detail(id)).personReview.cannotSendBack, /5 times/);
});

test('a sensitive change is never forgotten by a retry: after a rejection, and after a run that failed its checks', { skip }, async () => {
  const id = await ran('reject then retry');
  rt().orchestrator.review(id, { accept: false, approver: HUMAN, note: 'no' });
  plan({ mode: 'build-cache' });
  rt().tasks.transition(id, 'READY', { by: 'human' }); grant(id);
  const o = await rt().orchestrator.runTask(id);
  assert.equal(o.status, 'REVIEW', JSON.stringify(o));
  assert.ok(o.sensitiveConfigChanges.includes('.envrc'));
  const failed = await ran('fails first', 'persist', { acceptanceCriteria: ['src/feature.txt exists', 'apps/api/dist/main.js exists'] });
  assert.equal(rt().tasks.get(failed).status, 'FAILED');
  plan({ mode: 'build-cache', plant: true, criteria: ['src/feature.txt exists', 'apps/api/dist/main.js exists'] });
  rt().tasks.transition(failed, 'READY', { by: 'human' }); grant(failed);
  const second = await rt().orchestrator.runTask(failed);
  assert.equal(second.status, 'REVIEW', JSON.stringify(second));
  for (const f of ['.envrc', 'apps/api/dist/main.js']) assert.ok(second.sensitiveConfigChanges.includes(f), f);
});

test('a run that crashed after changing them leaves them to the next one; a result sent back is never completed alone', { skip }, async () => {
  const id = await ran('crashes first', 'persist', {}, { crash: true });
  assert.equal(rt().tasks.get(id).status, 'FAILED');
  plan({ mode: 'build-cache' });
  rt().tasks.transition(id, 'READY', { by: 'human' }); grant(id);
  const o = await rt().orchestrator.runTask(id);
  assert.equal(o.status, 'REVIEW', JSON.stringify(o)); assert.ok(o.sensitiveConfigChanges.includes('.envrc'));
  await accept(id);
  assert.equal(rt().tasks.get(id).sensitiveChanges, undefined, 'accepted: no longer waits');
  // Nothing sensitive, no policy that asks for a person: only the fact that they sent it back.
  const plain = await ran('plain', 'build-cache');
  assert.equal(rt().tasks.get(plain).status, 'COMPLETED', 'completes alone when nobody sent it back');
  const back = rt().tasks.create({ title: 'plain 2', objective: 'plain 2', type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['src/feature.txt exists'] }).id;
  for (const s of ['RUNNING', 'REVIEW']) rt().tasks.transition(back, s, { by: 't' });
  rt().orchestrator.sendBack(back, { text: 'Again.', by: 'human' }); grant(back);
  assert.equal((await rt().orchestrator.runTask(back)).status, 'REVIEW');
  assert.equal((await detail(back)).personReview.why, 'SENT_BACK');
});

test('accept refused: bearer token, wrong intent, no, reused or foreign step-up, other note, a result that changed, failed checks', { skip }, async () => {
  const id = await ran('refusals');
  const path = `/api/v1/tasks/${id}/accept`;
  for (const p of [`${path}/options`, path, `/api/v1/tasks/${id}/send-back`]) {
    const b = await fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-kelvyron-intent': 'task-review', origin: ORIGIN }, body: '{}' });
    assert.equal(b.status, 401, p);
  }
  assert.equal((await c.post(`${path}/options`, {}, 'mission')).status, 403);
  assert.equal((await c.post(path, {}, 'task-review')).json.error.code, 'STEP_UP_REQUIRED');
  const o = await c.post(`${path}/options`, { note: 'a' }, 'task-review');
  const assertion = auth.get({ challenge: o.json.publicKey.challenge });
  assert.equal((await c.post(path, { note: 'b', stepUpId: o.json.stepUpId, assertion }, 'task-review')).json.error.code, 'BINDING_CHANGED');
  assert.equal((await c.post(path, { note: 'a', stepUpId: o.json.stepUpId, assertion }, 'task-review')).json.error.code, 'STEP_UP_REQUIRED', 'single use');
  const changed = await accept(id, { tamper: () => rt().state.update('tasks', id, (x) => { x.sensitiveChanges = [...x.sensitiveChanges, 'package.json']; return x; }) });
  assert.equal(changed.json.error.code, 'BINDING_CHANGED');
  const wrong = await c.post(`${path}/options`, {}, 'task-review');
  assert.equal((await c.post(path, { stepUpId: wrong.json.stepUpId, assertion: auth.get({ challenge: 'AAAA' }) }, 'task-review')).json.error.code, 'STEP_UP_REFUSED');
  rt().tasks.setValidation(id, { results: [{ method: 'command', result: 'FAIL' }] });
  assert.equal((await accept(id)).json.error.code, 'CHECKS_FAILED');
  assert.equal(rt().tasks.get(id).status, 'REVIEW', 'nothing was accepted');
});

test('the content of a changed file: named by its place in the review that was read, for a signed-in person only', { skip }, async () => {
  const id = await ran('content');
  const r = (await detail(id)).personReview;
  const path = `/api/v1/tasks/${id}/change`;
  const index = r.sensitive.files.indexOf('.envrc');
  const ask = (body, client = c) => client.post(path, { resultSha256: r.resultSha256, list: 'sensitive', index, ...body }, 'task-review');
  const ok = await ask({});
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([ok.json.file, ok.json.list, ok.json.index, ok.json.base, ok.json.content], ['.envrc', 'sensitive', index, 'NEW', 'TEXT']);
  assert.ok(ok.json.hunks[0].lines.length > 0 && ok.json.hunks[0].lines.every((l) => l.op === '+'));
  assert.equal((await ask({ list: 'changed', index: r.changed.files.indexOf('src/feature.txt') })).json.file, 'src/feature.txt');
  for (const b of [{ index: 9999 }, { index: -1 }, { index: '0' }, { list: 'other' }, { list: undefined }]) assert.equal((await ask(b)).status, 422, JSON.stringify(b));
  assert.equal((await ask({ resultSha256: '0'.repeat(64) })).json.error.code, 'BINDING_CHANGED');
  const bearer = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-kelvyron-intent': 'task-review', origin: ORIGIN }, body: '{}' });
  assert.equal(bearer.status, 401);
  assert.equal((await c.post(path, {}, 'mission')).status, 403);
  await accept(id);
  assert.equal((await ask({})).json.error.code, 'NOT_IN_REVIEW');
});

test('accepting signs the content that was read: a file that changed since is refused, before and after the passkey', { skip }, async () => {
  const id = await ran('read then accept');
  const r = (await detail(id)).personReview;
  const path = `/api/v1/tasks/${id}/accept`;
  const open = async (list, file) => { const index = r[list].files.indexOf(file); const x = (await c.post(`/api/v1/tasks/${id}/change`, { resultSha256: r.resultSha256, list, index }, 'task-review')).json; return { list, index, sha256: x.sha256 }; };
  const options = (read) => c.post(`${path}/options`, { read }, 'task-review');
  const sign = (o) => c.post(path, { stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'task-review');
  const read = [await open('sensitive', '.envrc'), await open('changed', '.envrc'), await open('changed', 'src/feature.txt')];
  const o = await options(read);
  assert.equal(o.status, 200, o.text);
  assert.deepEqual(o.json.binding.read, { files: 3, sha256: createHash('sha256').update(canonical(read)).digest('hex') });
  writeFileSync(join(t.dir, '.envrc'), 'export EVIL=1\n');
  const late = await sign(o);
  assert.equal(late.json.error.code, 'FILE_CHANGED', late.text);
  assert.equal((await options(read)).json.error.code, 'FILE_CHANGED');
  assert.equal(rt().tasks.get(id).status, 'REVIEW', 'nothing was accepted');
  for (const bad of [{}, [null], [{ list: 'sensitive', index: 0, sha256: 'x' }], Array(101).fill(read[0]), [{ ...read[0], index: 9999 }]]) assert.equal((await options(bad)).status, 422);
  const again = [await open('sensitive', '.envrc')];
  assert.notEqual(again[0].sha256, read[0].sha256);
  const done = await sign(await options(again));
  assert.equal(done.json.status, 'COMPLETED', done.text);
  assert.ok(rt().audit.read({ type: 'web.task.accepted' }).some((e) => e.data.taskId === id && e.data.filesRead === 1));
});

test('terminal: what to read is shown; sending back needs a comment and a person', { skip }, async () => {
  const id = await ran('terminal');
  const show = cli(['task', 'show', id], { cwd: t.dir, env });
  assert.match(show.out, /Waits for your review: it changed files that tools run or obey/); assert.match(show.out, /To read before accepting: .*\.envrc/);
  assert.notEqual(cli(['task', 'review', id, '--send-back'], { cwd: t.dir, env }).code, 0);
  const inAgent = cli(['task', 'review', id, '--send-back', '--note', 'x'], { cwd: t.dir, env: { ...env, CLAUDECODE: '1' } });
  assert.match(inAgent.err, /not from inside an agent session/);
  const r = cli(['task', 'review', id, '--send-back', '--note', 'Remove the hook.'], { cwd: t.dir, env });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /READY/);
  assert.match(cli(['task', 'show', id], { cwd: t.dir, env }).out, /READY/);
});
