// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Phase 7: fewer passkey prompts without weaker decisions (runtime/api/web-layer.mjs).
// - Decision window (security.web.decisionWindowMinutes, default 15, in-process mode only): for that
//   long after a passkey assertion in a session (sign-in or decision), SENSITIVE decisions in that
//   session are recorded without a new prompt. Destructive and external requests always ask.
// - Batch approval: several pending requests approved with one confirmation that signs the exact
//   list; destructive requests are refused, every request is checked before anything is granted.
// A software authenticator (tests/fixtures/soft-authenticator.mjs) builds real assertions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { bindingChallenge } from '../../runtime/security/web-binding.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-web-window-0123456789abcdefgh';
const MIN = 60_000;
let ws; let env; let srv; let port; let now = Date.now();
const clock = () => now;
const rt = () => makeRuntime(ws.dir, env);
const client = () => new WebClient({ port, origin: ORIGIN });
const auth = new SoftAuthenticator({ rpId: 'localhost', origin: ORIGIN });
const request = (action, target) => rt().approvals.request({ action, target, reason: 'window test', requestedBy: 'test' }).id;
const status = (id) => rt().approvals.list().find((a) => a.id === id).status;
const APPROVE = { decision: 'APPROVE', reason: 'looks right', expiresInMinutes: 60, maxUses: 1 };

async function login(c) {
  const o = await c.post('/api/v1/auth/login/options', {}, 'auth');
  assert.equal(o.status, 200, o.text);
  const r = await c.post('/api/v1/auth/login', { loginId: o.json.loginId, credential: auth.get({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(r.status, 200, r.text);
  return c;
}
const options = (c, id, body = APPROVE) => c.post(`/api/v1/approvals/${id}/decision/options`, body, 'approval-decision');
const send = (c, id, extra, body = APPROVE) => c.post(`/api/v1/approvals/${id}/decision`, { ...body, ...extra }, 'approval-decision');
const batchOptions = (c, ids, body = APPROVE) => c.post('/api/v1/approvals/batch/options', { ...body, ids }, 'approval-decision');
const batchSend = (c, ids, extra, body = APPROVE) => c.post('/api/v1/approvals/batch/decide', { ...body, ids, ...extra }, 'approval-decision');

before(async () => {
  ws = tempDir('bs-web-window-');
  env = bareEnv(ws.dir, { BOOTSTRAP_STORAGE: process.env.BOOTSTRAP_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# window fixture\n' });
  assert.equal(cli(['init', '--name', 'window-fixture', '--objective', 'decide'], { cwd: ws.dir, env }).code, 0);
  setApproverPassphrase(env, PASS);
  srv = createApiServer({ root: ws.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] }, overrides: { security: { web: { allowInProcessDecisions: true } } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
  const c = client();
  const { code } = createEnrollmentCode(env, { now });
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'w', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('after a passkey sign-in, a SENSITIVE decision needs no new prompt for 15 minutes; it is audited as such', async () => {
  now += 60 * MIN;
  const c = await login(client());
  const st = (await c.call('/api/v1/auth/status')).json;
  assert.equal(st.decisionWindowMinutes, 15);
  assert.equal(st.decisionWindowUntil, new Date(now + 15 * MIN).toISOString());
  const id = request('agent.execute', 'task:task-window-1');
  const o = await options(c, id);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.windowed, true);
  assert.equal(o.json.publicKey, undefined, 'no passkey prompt');
  assert.equal(o.json.binding.approval.id, id);
  const r = await send(c, id, { stepUpId: o.json.stepUpId });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.status, 'APPROVED');
  const rec = rt().approvals.list().find((a) => a.id === id);
  assert.deepEqual(rec.approver, { name: rec.approver.name, channel: 'web-webauthn', kind: 'human' });
  const entry = rt().audit.read({ type: 'web.decision' }).find((e) => e.data.id === id);
  assert.equal(entry.data.confirmedBy, 'window');
  // The step-up stays single use, and bound to its session.
  assert.equal((await send(c, id, { stepUpId: o.json.stepUpId })).status, 401);
  const other = request('agent.execute', 'task:task-window-2');
  const o2 = await options(c, other);
  const stranger = await login(client());
  assert.equal((await send(stranger, other, { stepUpId: o2.json.stepUpId })).status, 401, 'another session cannot use it');
  assert.equal(status(other), 'PENDING');
});

test('destructive and external requests always ask for the passkey, even inside the window', async () => {
  now += 60 * MIN;
  const c = await login(client());
  for (const [action, target] of [['git.reset.hard', 'repo:main'], ['ai.invoke.remote', 'provider:openai'], ['deploy', 'env:production']]) {
    const id = request(action, target);
    const o = await options(c, id);
    assert.equal(o.status, 200, o.text);
    assert.equal(o.json.windowed, false, action);
    assert.equal(o.json.publicKey.challenge, bindingChallenge(o.json.binding));
    const r = await send(c, id, { stepUpId: o.json.stepUpId }, APPROVE);
    assert.equal(r.status, 422, `${action}: no assertion, nothing decided`);
    assert.equal(status(id), 'PENDING');
  }
});

test('the window closes after 15 minutes (also between preparing and sending); a passkey decision opens it again', async () => {
  now += 60 * MIN;
  const c = await login(client());
  const a = request('agent.execute', 'task:task-window-3');
  now += 14 * MIN;
  const o = await options(c, a);
  assert.equal(o.json.windowed, true);
  now += 1.5 * MIN; // 15.5 minutes after the sign-in, inside the 2-minute life of the step-up
  const late = await send(c, a, { stepUpId: o.json.stepUpId });
  assert.equal(late.status, 401);
  assert.equal(late.json.error.code, 'WINDOW_CLOSED');
  assert.equal(status(a), 'PENDING');
  // Closed: the passkey is asked, and that decision opens a new window.
  const o2 = await options(c, a);
  assert.equal(o2.json.windowed, false);
  const r = await send(c, a, { stepUpId: o2.json.stepUpId, assertion: auth.get({ challenge: o2.json.publicKey.challenge }) });
  assert.equal(r.status, 200, r.text);
  const b = request('agent.execute', 'task:task-window-4');
  assert.equal((await options(c, b)).json.windowed, true, 'reopened by the passkey decision');
  // A decision the window allowed does not extend it.
  now += 14 * MIN;
  const o3 = await options(c, b);
  assert.equal((await send(c, b, { stepUpId: o3.json.stepUpId })).status, 200);
  now += 2 * MIN;
  assert.equal((await options(c, request('agent.execute', 'task:task-window-5'))).json.windowed, false);
});

test('signing out closes the window', async () => {
  now += 60 * MIN;
  const c = await login(client());
  const id = request('agent.execute', 'task:task-window-6');
  assert.equal((await options(c, id)).json.windowed, true);
  assert.equal((await c.post('/api/v1/auth/logout', {}, 'auth')).status, 200);
  const again = await login(client());
  const o = await options(again, id);
  assert.equal(o.json.windowed, true, 'a new sign-in opens its own window');
  assert.equal((await again.call('/api/v1/auth/status')).json.decisionWindowUntil, new Date(now + 15 * MIN).toISOString());
});

test('batch: one confirmation approves the exact list; inside the window no prompt when every request is SENSITIVE', async () => {
  now += 60 * MIN;
  const c = await login(client());
  const ids = [1, 2, 3].map((i) => request('agent.execute', `task:task-batch-${i}`));
  const o = await batchOptions(c, ids);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.windowed, true);
  assert.deepEqual(o.json.binding.approvals.map((a) => a.id), ids);
  assert.equal(o.json.binding.kind, 'bootstrap.web.batch-decision');
  const r = await batchSend(c, ids, { stepUpId: o.json.stepUpId });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.decided.map((a) => [a.id, a.status]), ids.map((id) => [id, 'APPROVED']));
  const entry = rt().audit.read({ type: 'web.decision.batch' }).at(-1);
  assert.deepEqual([entry.data.ids, entry.data.confirmedBy], [ids, 'window']);
});

test('batch with an external request: one passkey assertion signs the whole list', async () => {
  now += 60 * MIN;
  const c = await login(client());
  const ids = [request('agent.execute', 'task:task-batch-4'), request('ai.invoke.remote', 'provider:anthropic')];
  const o = await batchOptions(c, ids);
  assert.equal(o.json.windowed, false);
  assert.equal(o.json.publicKey.challenge, bindingChallenge(o.json.binding));
  // A signature over anything else is refused, and nothing is granted.
  const wrong = await batchSend(c, ids, { stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: bindingChallenge({ ...o.json.binding, reason: 'other' }) }) });
  assert.equal(wrong.status, 401, wrong.text);
  assert.deepEqual(ids.map(status), ['PENDING', 'PENDING']);
  const o2 = await batchOptions(c, ids);
  const r = await batchSend(c, ids, { stepUpId: o2.json.stepUpId, assertion: auth.get({ challenge: o2.json.publicKey.challenge }) });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(ids.map(status), ['APPROVED', 'APPROVED']);
  assert.equal(rt().audit.read({ type: 'web.decision.batch' }).at(-1).data.confirmedBy, 'passkey');
});

test('batch refusals: a destructive or decided request, duplicates, another selection; nothing is granted', async () => {
  now += 60 * MIN;
  const c = await login(client());
  const a = request('agent.execute', 'task:task-batch-5');
  const destructive = request('fs.delete', 'path:build');
  const d = await batchOptions(c, [a, destructive]);
  assert.equal(d.status, 403); assert.equal(d.json.error.code, 'BATCH_REFUSED');
  const done = request('agent.execute', 'task:task-batch-6');
  rt().approvals.reject(done, { approver: { name: 'test-owner', channel: 'cli-tty', kind: 'human' }, reason: 'no' });
  assert.equal((await batchOptions(c, [a, done])).status, 409);
  assert.equal((await batchOptions(c, [a, a])).status, 422);
  assert.equal((await batchOptions(c, [])).status, 422);
  assert.equal((await batchOptions(c, Array.from({ length: 21 }, (_, i) => `apr-x${i}`))).status, 422);
  const b = request('agent.execute', 'task:task-batch-7');
  const o = await batchOptions(c, [a, b]);
  assert.equal((await batchSend(c, [a], { stepUpId: o.json.stepUpId })).status, 401, 'the confirmation covers exactly [a, b]');
  assert.deepEqual([a, b, destructive].map(status), ['PENDING', 'PENDING', 'PENDING']);
  // The bearer token never writes.
  const bearer = new WebClient({ port, origin: ORIGIN, token: TOKEN });
  assert.equal((await bearer.call('/api/v1/approvals/batch/options', { method: 'POST', body: { ...APPROVE, ids: [a] }, intent: 'approval-decision', csrf: false })).status, 401);
});
