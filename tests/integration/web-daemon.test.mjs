// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Web decisions in daemon mode (cycle 2.15): the approval daemon owns the passkeys, issues every
// challenge and verifies every assertion itself; a grant is signed only after the daemon checked a
// passkey proof over exactly that grant. The daemon runs as the SAME user here (separate identity
// simulated with a private temp home and insecureAllowSameUid, as in approver-identity.test.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tempDir, bareEnv, cli, makeRuntime, writeTree, REPO } from '../helpers.mjs';
import { initApproverHome, setDaemonPassphrase } from '../../runtime/security/approverd.mjs';
import { approverRequest } from '../../runtime/security/approver-client.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { createEnrollmentCode, readWebStore } from '../../runtime/security/web-credentials.mjs';
import { decisionBinding, bindingChallenge } from '../../runtime/security/web-binding.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-daemon-0123456789abcdefghijk';
let base; let daemon; let daemonHome; let socket; let pubFile; let ws; let env; let overrides; let srv; let c;
const auth = new SoftAuthenticator({ origin: ORIGIN });
const rt = () => makeRuntime(ws.dir, env, overrides);
const request = (target) => rt().approvals.request({ action: 'deploy', target, reason: 'daemon web test', requestedBy: 'test' }).id;

async function decide(id, body, cl = c) {
  const o = await cl.post(`/api/v1/approvals/${id}/decision/options`, body, 'approval-decision');
  assert.equal(o.status, 200, o.text);
  return cl.post(`/api/v1/approvals/${id}/decision`, { ...body, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'approval-decision');
}

before(async () => {
  base = mkdtempSync(join('/tmp', 'bs-web-apd-'));
  daemonHome = join(base, 'daemon');
  const { publicKeyFile } = initApproverHome(daemonHome);
  setDaemonPassphrase(daemonHome, PASS);
  mkdirSync(join(base, 'etc'), { mode: 0o755 }); pubFile = join(base, 'etc', 'approver.pub'); copyFileSync(publicKeyFile, pubFile);
  mkdirSync(join(base, 'run'), { mode: 0o750 }); socket = join(base, 'run', 'd.sock');
  const child = spawn(process.execPath, [join(REPO, 'runtime', 'cli', 'approverd.mjs'), 'serve', '--home', daemonHome, '--socket', socket, '--rp-id', 'localhost', '--origin', ORIGIN], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = ''; child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 200 && !log.includes('listening'); i++) await new Promise((r) => setTimeout(r, 25));
  assert.match(log, /listening/);
  daemon = { child, close: () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); }) };
  ws = tempDir('bs-web-dmn-');
  env = bareEnv(ws.dir, { BOOTSTRAP_STORAGE: process.env.BOOTSTRAP_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# daemon web fixture\n' });
  assert.equal(cli(['init', '--name', 'daemon-web', '--objective', 'decide'], { cwd: ws.dir, env }).code, 0);
  overrides = { security: { approver: { mode: 'daemon', socket, publicKeyFile: pubFile, insecureAllowSameUid: true } } };
  srv = createApiServer({ root: ws.dir, env, token: TOKEN, overrides });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  c = new WebClient({ port: srv.address().port, origin: ORIGIN });
});
after(async () => {
  srv?.closeAllConnections?.(); if (srv) await new Promise((r) => srv.close(r));
  await daemon?.close(); rmSync(base, { recursive: true, force: true }); ws?.cleanup();
});

test('daemon hello publishes the RP id and origins it verifies against', async () => {
  const h = await approverRequest(socket, { op: 'hello' });
  assert.deepEqual(h.webauthn, { rpId: 'localhost', origins: [ORIGIN] });
  const s = await c.call('/api/v1/auth/status');
  assert.equal(s.json.mode, 'daemon'); assert.equal(s.json.rpId, 'localhost'); assert.equal(s.json.enrolled, false);
});

test('enrollment in daemon mode: the daemon checks the passphrase and stores the passkey in its own home', async () => {
  const enroll = async (passphrase) => {
    const { code } = createEnrollmentCode(env);
    const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
    assert.equal(o.status, 200, o.text);
    return c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase, label: 'daemon key', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  };
  const bad = await enroll('not the daemon passphrase');
  assert.equal(bad.status, 401, bad.text);
  const ok = await enroll(PASS);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.session.canDecide, true);
  const stored = JSON.parse(readFileSync(join(daemonHome, 'state', 'webauthn.json'), 'utf8'));
  assert.equal(stored.credentials.length, 1); assert.equal(stored.credentials[0].id, auth.id);
  assert.equal(readWebStore(env).credentials.length, 0, 'nothing in the user-writable web store');
});

test('login: the daemon verifies the assertion and keeps the signature counter', async () => {
  const fresh = new WebClient({ port: c.port, origin: ORIGIN });
  const o = await fresh.post('/api/v1/auth/login/options', {}, 'auth');
  const r = await fresh.post('/api/v1/auth/login', { loginId: o.json.loginId, credential: auth.get({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(r.status, 200, r.text);
  const stored = JSON.parse(readFileSync(join(daemonHome, 'state', 'webauthn.json'), 'utf8'));
  assert.equal(stored.credentials[0].signCount, auth.signCount);
  // A nonce the daemon did not issue is refused.
  const forged = await fresh.post('/api/v1/auth/login', { loginId: 'A'.repeat(43), credential: auth.get({ challenge: 'A'.repeat(43) }) }, 'auth');
  assert.equal(forged.status, 401);
});

test('APPROVE: the daemon signs the grant only after checking the passkey proof; method recorded as webauthn', async () => {
  const id = request('prod-daemon');
  const r = await decide(id, { decision: 'APPROVE', reason: 'daemon checked', expiresInMinutes: 15, maxUses: 1 });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.status, 'APPROVED');
  const runtime = rt();
  const rec = runtime.approvals.store.get(id);
  assert.ok(rec.daemonGrant, 'grant signed by the daemon');
  const g = runtime.approvals.remote.verifyGrant(rec);
  assert.equal(g.approver.method, 'webauthn'); assert.equal(g.maxUses, 1);
  assert.equal(runtime.guard.check({ action: 'deploy', target: 'prod-daemon' }).allowed, true);
  // REVOKE of a daemon grant: the daemon checks a REVOKE proof and revokes its ledger entry.
  const rv = await decide(id, { decision: 'REVOKE', reason: 'no longer needed' });
  assert.equal(rv.status, 200, rv.text); assert.equal(rv.json.status, 'REVOKED');
  assert.equal(rt().guard.check({ action: 'deploy', target: 'prod-daemon' }).allowed, false);
});

test('REJECT in daemon mode is confirmed by a daemon-verified assertion', async () => {
  const id = request('reject-daemon');
  const r = await decide(id, { decision: 'REJECT', reason: 'not this one' });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.status, 'REJECTED');
});

test('the daemon itself refuses proofs that do not match the grant it is asked to sign', () => {
  const runtime = rt();
  const remote = runtime.approvals.remote;
  const A = request('proof-a'); const B = request('proof-b');
  const recA = runtime.approvals.store.get(A); const recB = runtime.approvals.store.get(B);
  const proof = (rec, grant) => {
    const ch = remote.webauthnChallenge('decision');
    const now = Date.now();
    const binding = decisionBinding({ approval: rec, decision: 'APPROVE', ...grant, reason: 'direct', nonce: ch.nonce, rpId: 'localhost', issuedAt: new Date(now).toISOString(), notAfter: new Date(now + 60000).toISOString() });
    return { nonce: ch.nonce, binding, assertion: { id: auth.id, ...auth.get({ challenge: bindingChallenge(binding) }).response } };
  };
  // Signed for 10 minutes, asked for 60.
  assert.throws(() => remote.grant(recA, { expiresInMinutes: 60, maxUses: 1, approverName: 'owner', webauthn: proof(recA, { expiresInMinutes: 10, maxUses: 1 }) }), /passkey refused/);
  // Signed for A, presented for B.
  assert.throws(() => remote.grant(recB, { expiresInMinutes: 10, maxUses: 1, approverName: 'owner', webauthn: proof(recA, { expiresInMinutes: 10, maxUses: 1 }) }), /passkey refused/);
  // A valid proof works once; the same nonce cannot be replayed.
  const p = proof(recA, { expiresInMinutes: 10, maxUses: 1 });
  assert.ok(remote.grant(recA, { expiresInMinutes: 10, maxUses: 1, approverName: 'owner', webauthn: p }).token);
  assert.throws(() => remote.grant(recB, { expiresInMinutes: 10, maxUses: 1, approverName: 'owner', webauthn: { ...p, binding: { ...p.binding, approval: { ...p.binding.approval, id: B } } } }), /passkey refused/);
  // A grant cannot be obtained through webauthn-assert.
  const ch = remote.webauthnChallenge('decision');
  assert.throws(() => remote.webauthnAssert({ purpose: 'decision', nonce: ch.nonce, binding: { decision: 'APPROVE' }, assertion: {} }), /only REJECT and REVOKE/);
  // Credential management needs the daemon passphrase.
  assert.throws(() => remote.webauthnRevokeCredential(auth.id, 'wrong passphrase!!'), /passphrase/);
  assert.ok(existsSync(join(daemonHome, 'state', 'webauthn.json')));
});

test('daemon mode: a provider key change is confirmed by a daemon-verified passkey assertion', async () => {
  const { createHash } = await import('node:crypto');
  const KEY = 'zzDAEMONKEYzz0123456789abcdEFGH';
  const change = { type: 'SET_KEY', provider: 'openai', valueSha256: createHash('sha256').update(KEY).digest('hex'), length: KEY.length, last4: 'EFGH' };
  const o = await c.post('/api/v1/providers/config/options', { change }, 'provider-config');
  assert.equal(o.status, 200, o.text);
  // Signed over something else: the daemon refuses, nothing stored.
  const o2 = await c.post('/api/v1/providers/config/options', { change }, 'provider-config');
  const bad = await c.post('/api/v1/providers/config', { change, value: KEY, stepUpId: o2.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'provider-config');
  assert.equal(bad.status, 401, bad.text); assert.equal(bad.json.error.code, 'STEP_UP_REFUSED');
  const r = await c.post('/api/v1/providers/config', { change, value: KEY, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'provider-config');
  assert.equal(r.status, 200, r.text);
  assert.ok(!r.text.includes(KEY) && !bad.text.includes(KEY));
  assert.equal(r.json.providers.find((p) => p.id === 'openai').key.stored, true);
  // The daemon only checks config bindings for the config purpose. Cycle 2.16: a key change never
  // goes through webauthn-assert (the daemon stores the key itself through secret-set).
  const remote = rt().approvals.remote;
  const ch = remote.webauthnChallenge('config');
  assert.throws(() => remote.webauthnAssert({ purpose: 'config', nonce: ch.nonce, binding: { kind: 'bootstrap.web.decision', change: { type: 'SETTINGS' } }, assertion: {} }), /passkey refused: config binding is invalid/);
  assert.throws(() => remote.webauthnAssert({ purpose: 'config', nonce: remote.webauthnChallenge('config').nonce, binding: { change: { type: 'SET_KEY' } }, assertion: {} }), /only SETTINGS proofs/);
});

test('phase 8 in daemon mode: an objective the agents decide is created with its mandate pending; the daemon checks the passkey and signs the 7-day mandate, then the run starts', async () => {
  const body = { objective: 'Write a short guide for new contributors', agentsDecide: true, budgetUsd: null };
  // Nothing to sign before the objective exists.
  const o = await c.post('/api/v1/objectives/options', body, 'mission');
  assert.equal(o.status, 200, o.text);
  assert.deepEqual(o.json, { confirmAfter: true, mode: 'daemon' });
  const created = await c.post('/api/v1/objectives', body, 'mission');
  assert.equal(created.status, 201, created.text);
  const { runId, autonomy, started } = created.json;
  assert.equal(autonomy.status, 'PENDING');
  assert.equal(started, null, 'the run waits for the person');
  assert.equal(rt().orchestrator.mandateFor(runId), null);
  assert.equal(rt().workflows.getRun(runId).autopilot?.enabled ?? false, false, 'no autopilot before the decision: nothing starts');
  const pending = rt().approvals.store.get(autonomy.approvalId);
  assert.equal(pending.action, 'run.autonomy'); assert.equal(pending.target, `run:${runId}`); assert.equal(pending.status, 'PENDING');
  assert.equal(rt().workflows.getRun(runId).awaitingMandate, autonomy.approvalId, 'the run waits for this decision, on whichever channel it is taken');
  // Whatever lifetime the form sends, a mandate is signed for 7 days, once (the passkey signs exactly that).
  const prep = await c.post(`/api/v1/approvals/${autonomy.approvalId}/decision/options`, { decision: 'APPROVE', reason: 'let the agents decide', expiresInMinutes: 60, maxUses: 3 }, 'approval-decision');
  assert.equal(prep.status, 200, prep.text);
  assert.deepEqual(prep.json.binding.grant, { expiresInMinutes: 7 * 24 * 60, maxUses: 1 });
  const r = await decide(autonomy.approvalId, { decision: 'APPROVE', reason: 'let the agents decide', expiresInMinutes: 7 * 24 * 60, maxUses: 1 });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.status, 'APPROVED');
  const runtime = rt();
  const m = runtime.orchestrator.mandateFor(runId);
  assert.equal(m?.id, autonomy.approvalId, 'the mandate is valid: signed by the daemon');
  const g = runtime.approvals.remote.verifyGrant(m);
  assert.equal(g.approver.method, 'webauthn'); assert.equal(g.maxUses, 1);
  assert.ok(Date.parse(g.expiresAt) - Date.now() > 6.9 * 24 * 3600e3);
  // The run was started by the decision (it was waiting for it): its autopilot is on now.
  assert.equal(runtime.workflows.getRun(runId).autopilot?.enabled, true);
  assert.equal(runtime.workflows.getRun(runId).awaitingMandate, undefined, 'started once');
  assert.ok(runtime.audit.read().some((e) => e.type === 'web.objective.created' && e.data?.confirmedBy === 'pending-daemon'));
  // Rejecting a pending mandate instead: the objective starts and the person decides.
  const second = await c.post('/api/v1/objectives', { ...body, objective: 'Write a second guide' }, 'mission');
  assert.equal(second.status, 201, second.text);
  const rj = await decide(second.json.autonomy.approvalId, { decision: 'REJECT', reason: 'I decide this one' });
  assert.equal(rj.status, 200, rj.text); assert.equal(rj.json.status, 'REJECTED');
  assert.equal(rt().orchestrator.mandateFor(second.json.runId), null);
});
