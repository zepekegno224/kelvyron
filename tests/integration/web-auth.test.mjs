// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Web authentication and approval decisions (runtime/api/web-layer.mjs, web-auth.mjs,
// security/webauthn.mjs). A software authenticator (tests/fixtures/soft-authenticator.mjs) builds
// real ES256/Ed25519 assertions; no browser and no real authenticator are involved. In-process
// approver mode; the daemon path is in web-daemon.test.mjs, missions and SSE in web-missions.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode, mutateSealed, readWebStore, bumpSessionEpoch, webDir } from '../../runtime/security/web-credentials.mjs';
import { bindingChallenge } from '../../runtime/security/web-binding.mjs';
import { newTotpSecret, totpAt } from '../../runtime/security/totp.mjs';
import { SESSION, parseCookies, MAX_COOKIE_HEADER } from '../../runtime/api/web-auth.mjs';
import { SoftAuthenticator, FLAG } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
// These tests check the passkey step-up of every decision, so the decision window
// (security.web.decisionWindowMinutes, default 15) is off here; it is tested in web-decision-window.test.mjs.
const IN_PROCESS = { security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } } };
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-web-0123456789abcdefghijklmn';
let ws; let env; let srv; let port; let now = Date.now();
const clock = () => now;
const rt = () => makeRuntime(ws.dir, env);
const web = () => srv.bootstrapWeb;
const resetLimiter = () => { const l = web().limiter; l.failures = []; l.attempts = []; l.lockedUntil = 0; };
const client = (o = {}) => new WebClient({ port, origin: ORIGIN, ...o });
const auth = new SoftAuthenticator({ rpId: 'localhost', origin: ORIGIN });
const request = (action, target) => rt().approvals.request({ action, target, reason: 'web test', requestedBy: 'test' }).id;

async function enroll(c, a = auth, { passphrase = PASS, label = 'test key' } = {}) {
  const { code } = createEnrollmentCode(env, { now });
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  assert.equal(o.status, 200, o.text);
  const credential = a.create({ challenge: o.json.publicKey.challenge });
  return c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase, label, credential }, 'auth');
}
async function login(c, a = auth, mutate = {}) {
  const o = await c.post('/api/v1/auth/login/options', {}, 'auth');
  assert.equal(o.status, 200, o.text);
  const credential = a.get({ challenge: o.json.publicKey.challenge, ...mutate });
  return { res: await c.post('/api/v1/auth/login', { loginId: o.json.loginId, credential }, 'auth'), credential, loginId: o.json.loginId };
}
async function signedIn() { const c = client(); resetLimiter(); const { res } = await login(c); assert.equal(res.status, 200, res.text); return c; }
async function prepare(c, id, body) { return c.post(`/api/v1/approvals/${id}/decision/options`, body, 'approval-decision'); }
async function decide(c, id, body, { a = auth, sign } = {}) {
  const o = await prepare(c, id, body);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.publicKey.challenge, bindingChallenge(o.json.binding), 'challenge is the digest of the binding');
  assert.equal(o.json.publicKey.userVerification, 'required');
  const assertion = a.get({ challenge: sign ?? o.json.publicKey.challenge });
  return { o, res: await c.post(`/api/v1/approvals/${id}/decision`, { ...body, stepUpId: o.json.stepUpId, assertion }, 'approval-decision') };
}

before(async () => {
  ws = tempDir('bs-web-');
  env = bareEnv(ws.dir, { KELVYRON_STORAGE: process.env.KELVYRON_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# web fixture\n' });
  assert.equal(cli(['init', '--name', 'web-fixture', '--objective', 'decide'], { cwd: ws.dir, env }).code, 0);
  setApproverPassphrase(env, PASS);
  // In-process web decisions are opt-in (security.web.allowInProcessDecisions).
  srv = createApiServer({ root: ws.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] }, overrides: IN_PROCESS });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('auth status is public and minimal; nothing is enrolled at first; no session without sign-in', async () => {
  const c = client();
  const s = await c.call('/api/v1/auth/status');
  assert.equal(s.status, 200);
  assert.deepEqual({ mode: s.json.mode, enrolled: s.json.enrolled, enrollmentOpen: s.json.enrollmentOpen, totp: s.json.totp, signedIn: s.json.signedIn, rpId: s.json.rpId }, { mode: 'in-process', enrolled: false, enrollmentOpen: false, totp: false, signedIn: false, rpId: 'localhost' });
  assert.equal((await c.call('/api/v1/session')).status, 401);
  const lo = await c.post('/api/v1/auth/login/options', {}, 'auth');
  assert.equal(lo.status, 409); assert.equal(lo.json.error.code, 'NOT_ENROLLED');
});

test('enrollment: one-time code plus approver passphrase, passkey verified, session created, code consumed', async () => {
  const c = client();
  resetLimiter();
  // No code issued yet, then a wrong code.
  assert.equal((await c.post('/api/v1/auth/enroll/options', { code: 'AAAAA-AAAAA-AAAAA-AAAAA' }, 'auth')).status, 401);
  // Wrong passphrase: refused, the code survives (it is consumed only on success).
  const bad = await enroll(c, auth, { passphrase: 'not the passphrase at all' });
  assert.equal(bad.status, 401, bad.text);
  assert.equal(readWebStore(env).credentials.length, 0);
  resetLimiter();
  // A credential created for another RP or origin is refused.
  for (const mutate of [{ rpId: 'evil.example' }, { origin: 'http://localhost:9999' }, { flags: FLAG.UP }]) {
    const { code } = createEnrollmentCode(env, { now });
    const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
    const credential = auth.create({ challenge: o.json.publicKey.challenge, ...mutate });
    const r = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'x', credential }, 'auth');
    assert.equal(r.status, 401, JSON.stringify(mutate));
    resetLimiter();
  }
  const ok = await enroll(c);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.session.kind, 'human'); assert.equal(ok.json.session.method, 'webauthn'); assert.equal(ok.json.session.canDecide, true);
  assert.equal(ok.json.credential.label, 'test key');
  const cookies = [ok.headers['set-cookie']].flat().join('\n');
  assert.match(cookies, /bootstrap_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict/);
  assert.match(cookies, /bootstrap_csrf=/);
  assert.ok(!/bootstrap_csrf=[^;]*;[^\n]*HttpOnly/.test(cookies), 'the CSRF cookie is readable by the page');
  // Stored: public key only, 0600 in a 0700 directory.
  const store = readWebStore(env);
  assert.equal(store.credentials.length, 1); assert.equal(store.credentials[0].publicKeyJwk.kty, 'EC');
  assert.equal(store.enrollment, null, 'code consumed');
  assert.equal(statSync(join(webDir(env), 'credentials.json')).mode & 0o777, 0o600);
  assert.equal(statSync(webDir(env)).mode & 0o777, 0o700);
  // The session works for reads without the bearer token.
  const s = await c.call('/api/v1/session');
  assert.equal(s.status, 200); assert.equal(s.json.kind, 'human'); assert.ok(s.json.csrfToken);
  assert.equal((await c.call('/api/v1/tasks')).status, 200);
  // Audit trail.
  assert.ok(rt().audit.read({ type: 'web.enrolled' }).length >= 1);
  assert.ok(rt().audit.read({ type: 'web.enroll.failed' }).length >= 1);
});

test('passkey login: assertion verified, session rotated at login, old id no longer valid', async () => {
  const c = client();
  resetLimiter();
  const first = await login(c);
  assert.equal(first.res.status, 200, first.res.text);
  const oldCookie = c.jar.get('bootstrap_session');
  const second = await login(c);
  assert.equal(second.res.status, 200);
  assert.notEqual(c.jar.get('bootstrap_session'), oldCookie, 'a new session id at every login');
  const stale = client(); stale.jar.set('bootstrap_session', oldCookie);
  assert.equal((await stale.call('/api/v1/session')).status, 401, 'the previous id was destroyed');
  // Fixation: a planted id is never adopted; login always issues a fresh one.
  const planted = 'A'.repeat(43);
  const v = client(); v.jar.set('bootstrap_session', planted);
  const r = await login(v);
  assert.equal(r.res.status, 200);
  assert.notEqual(v.jar.get('bootstrap_session'), planted);
  // Two session cookies (cookie tossing) count as none.
  const dup = client({}); dup.jar.set('bootstrap_session', `${c.jar.get('bootstrap_session')}; bootstrap_session=${planted}`);
  assert.equal((await dup.call('/api/v1/session')).status, 401);
  assert.ok(rt().audit.read({ type: 'web.login' }).length >= 3);
});

test('the session cookie is read next to large cookies of other local apps (shared localhost jar)', async () => {
  const c = await signedIn();
  // Cookies of other apps on localhost (any port) come with ours: here about 8 KB in all, more than
  // the old 4 KiB cookie cap and, with the other headers, the old 8 KiB header limit.
  const other = client();
  other.jar.set('pnsplp.portal', 'p'.repeat(3060));
  other.jar.set('pnsplp.backoffice', 'b'.repeat(3108));
  other.jar.set('KC_RESTART', 'r'.repeat(1236));
  other.jar.set('KEYCLOAK_IDENTITY', 'k'.repeat(600));
  other.jar.set('WebmailAuthentication', 'w'.repeat(450));
  other.jar.set('access_token', 'a'.repeat(230));
  other.jar.set('bootstrap_session', c.jar.get('bootstrap_session'));
  other.jar.set('bootstrap_csrf', c.jar.get('bootstrap_csrf'));
  assert.ok(other.cookieHeader().length > 8 * 1024);
  const s = await other.call('/api/v1/session');
  assert.equal(s.status, 200, s.text);
  assert.equal(s.json.authenticated, true);
  assert.equal(s.json.kind, 'human');
  // Duplicates are still refused among the large cookies (cookie tossing).
  const dup = client(); for (const [k, v] of other.jar) dup.jar.set(k, v);
  dup.jar.set('bootstrap_session', `${c.jar.get('bootstrap_session')}; bootstrap_session=${'A'.repeat(43)}`);
  assert.equal((await dup.call('/api/v1/session')).status, 401);
  // The parser reads up to its cap and nothing beyond it.
  assert.equal(parseCookies(`a=${'x'.repeat(MAX_COOKIE_HEADER - 2)}`).get('a')?.length, 1);
  assert.equal(parseCookies(`a=${'x'.repeat(MAX_COOKIE_HEADER - 1)}`).size, 0);
});

test('login refusals: wrong origin, wrong rpId, missing user verification, challenge replay, signCount regression, foreign key', async () => {
  const c = client();
  for (const [mutate, why] of [[{ origin: 'http://localhost:9999' }, 'origin'], [{ rpId: 'evil.example' }, 'rpId'], [{ flags: FLAG.UP }, 'UV'], [{ flags: FLAG.UV }, 'UP'], [{ type: 'webauthn.create' }, 'type'], [{ extra: { crossOrigin: true } }, 'crossOrigin']]) {
    resetLimiter();
    const { res } = await login(c, auth, mutate);
    assert.equal(res.status, 401, why);
  }
  resetLimiter();
  const { res, credential, loginId } = await login(c);
  assert.equal(res.status, 200);
  const replay = await client().post('/api/v1/auth/login', { loginId, credential }, 'auth');
  assert.equal(replay.status, 401, 'a challenge is single use');
  // Counter regression (cloned authenticator).
  resetLimiter();
  const back = await login(c, auth, { counter: 1 });
  assert.equal(back.res.status, 401); assert.match(back.res.json.error.message, /counter/i);
  // A key that was never enrolled.
  resetLimiter();
  const stranger = new SoftAuthenticator({ origin: ORIGIN });
  assert.equal((await login(c, stranger)).res.status, 401);
  // Tampered signature.
  resetLimiter();
  const o = await c.post('/api/v1/auth/login/options', {}, 'auth');
  const cred = auth.get({ challenge: o.json.publicKey.challenge });
  const sig = Buffer.from(cred.response.signature, 'base64url'); sig[sig.length - 1] ^= 1;
  cred.response.signature = sig.toString('base64url');
  assert.equal((await c.post('/api/v1/auth/login', { loginId: o.json.loginId, credential: cred }, 'auth')).status, 401);
  assert.ok(rt().audit.read({ type: 'web.login.failed' }).length >= 6);
});

test('rate limiting: five failures lock every sign-in for 15 minutes (429 with Retry-After), then it reopens', async () => {
  resetLimiter();
  const c = client();
  const stranger = new SoftAuthenticator({ origin: ORIGIN });
  for (let i = 0; i < 5; i++) assert.equal((await login(c, stranger)).res.status, 401);
  const locked = await c.post('/api/v1/auth/login/options', {}, 'auth');
  assert.equal(locked.status, 429); assert.ok(Number(locked.headers['retry-after']) > 0);
  // Even a valid key is refused while locked.
  assert.equal((await c.post('/api/v1/auth/totp/login', { code: '000000', passphrase: PASS }, 'auth')).status, 429);
  now += 16 * 60 * 1000;
  const { res } = await login(c);
  assert.equal(res.status, 200, res.text);
  // Burst limit: 20 attempts per minute.
  resetLimiter();
  let last;
  for (let i = 0; i < 21; i++) last = await c.post('/api/v1/auth/login/options', {}, 'auth');
  assert.equal(last.status, 429);
  resetLimiter();
});

test('browser write checks: exact Origin, Sec-Fetch-Site, intent header, JSON content type, body size', async () => {
  const c = await signedIn();
  const logout = (opts) => c.call('/api/v1/auth/logout', { method: 'POST', body: {}, intent: 'auth', ...opts });
  const cases = [
    [{ headers: { Origin: null } }, 403, 'ORIGIN_REFUSED'],
    [{ headers: { Origin: 'http://localhost:9999' } }, 403, 'ORIGIN_REFUSED'],
    [{ headers: { Origin: 'https://evil.example' } }, 403, 'ORIGIN_REFUSED'],
    [{ headers: { 'Sec-Fetch-Site': 'same-site' } }, 403, 'ORIGIN_REFUSED'],
    [{ intent: undefined }, 403, 'INTENT_REQUIRED'],
    [{ intent: 'approval-decision' }, 403, 'INTENT_REQUIRED'],
    [{ headers: { 'Content-Type': 'text/plain' } }, 415, 'UNSUPPORTED_MEDIA_TYPE'],
  ];
  for (const [opts, status, code] of cases) {
    const r = await logout(opts);
    assert.equal(r.status, status, JSON.stringify(opts)); assert.equal(r.json.error.code, code);
  }
  const big = await c.call('/api/v1/auth/logout', { method: 'POST', raw: JSON.stringify({ x: 'a'.repeat(20000) }), intent: 'auth' });
  assert.equal(big.status, 413);
  const notJson = await c.call('/api/v1/auth/logout', { method: 'POST', raw: '{nope', intent: 'auth' });
  assert.equal(notJson.status, 400);
  assert.equal((await c.call('/api/v1/session')).status, 200, 'none of these ended the session');
  // No CORS headers ever.
  assert.equal((await logout({ headers: { Origin: 'https://evil.example' } })).headers['access-control-allow-origin'], undefined);
});

test('CSRF: the token must be sent as a header and match the session-bound cookie', async () => {
  const c = await signedIn();
  const body = { decision: 'REJECT', reason: 'csrf test' };
  const id = request('deploy', 'csrf-target');
  const missing = await c.call(`/api/v1/approvals/${id}/decision/options`, { method: 'POST', body, intent: 'approval-decision', csrf: false });
  assert.equal(missing.status, 403); assert.equal(missing.json.error.code, 'CSRF_REFUSED');
  const wrong = await c.call(`/api/v1/approvals/${id}/decision/options`, { method: 'POST', body, intent: 'approval-decision', headers: { 'X-CSRF-Token': 'x'.repeat(43) } });
  assert.equal(wrong.status, 403);
  // Header right, cookie missing.
  const saved = c.jar.get('bootstrap_csrf'); c.jar.delete('bootstrap_csrf');
  assert.equal((await prepare(c, id, body)).status, 403);
  c.jar.set('bootstrap_csrf', saved);
  // A token of another session.
  const other = await signedIn();
  const cross = await c.call(`/api/v1/approvals/${id}/decision/options`, { method: 'POST', body, intent: 'approval-decision', headers: { 'X-CSRF-Token': other.csrf } });
  assert.equal(cross.status, 403);
  assert.equal((await prepare(c, id, body)).status, 200);
});

test('sessions: idle timeout 15 minutes, absolute lifetime 8 hours, logout, server-side revocation', async () => {
  const c = await signedIn();
  now += SESSION.idleMs - 1000;
  assert.equal((await c.call('/api/v1/session')).status, 200, 'activity extends the idle window');
  now += SESSION.idleMs + 1000;
  assert.equal((await c.call('/api/v1/session')).status, 401, 'idle expiry');
  const d = await signedIn();
  for (let t = 0; t < SESSION.absoluteMs; t += 10 * 60 * 1000) { now += 10 * 60 * 1000; if (t + 10 * 60 * 1000 < SESSION.absoluteMs) assert.equal((await d.call('/api/v1/session')).status, 200); }
  now += 60 * 1000;
  assert.equal((await d.call('/api/v1/session')).status, 401, 'absolute expiry despite activity');
  // Logout destroys the session server-side and clears the cookies.
  const e = await signedIn();
  const cookie = e.jar.get('bootstrap_session');
  const out = await e.post('/api/v1/auth/logout', {}, 'auth');
  assert.equal(out.status, 200, out.text);
  assert.match([out.headers['set-cookie']].flat().join('\n'), /bootstrap_session=; .*Max-Age=0/);
  const replay = client(); replay.jar.set('bootstrap_session', cookie);
  assert.equal((await replay.call('/api/v1/session')).status, 401);
  assert.ok(rt().audit.read({ type: 'web.logout' }).length >= 1);
  // bootstrap web sessions revoke bumps the epoch: every session ends.
  const f = await signedIn();
  bumpSessionEpoch(env);
  assert.equal((await f.call('/api/v1/session')).status, 401);
});

test('the bearer token never writes: decisions, ceremonies-only routes, missions all need a human session', async () => {
  const id = request('deploy', 'bearer-target');
  const b = client({ token: TOKEN });
  for (const [path, intent] of [[`/api/v1/approvals/${id}/decision/options`, 'approval-decision'], [`/api/v1/approvals/${id}/decision`, 'approval-decision'], ['/api/v1/tasks/task-abc/run', 'mission'], ['/api/v1/missions/msn-abc/messages', 'mission'], ['/api/v1/missions/msn-abc/cancel', 'mission'], ['/api/v1/auth/logout', 'auth']]) {
    const r = await b.post(path, { decision: 'APPROVE', reason: 'bearer try' }, intent);
    assert.equal(r.status, 401, path); assert.equal(r.json.error.code, 'SESSION_REQUIRED');
  }
  assert.equal(rt().approvals.store.get(id).status, 'PENDING');
  // The token's /session view says it cannot decide.
  const s = await b.call('/api/v1/session');
  assert.equal(s.json.kind, 'token'); assert.equal(s.json.canDecide, false);
});

test('decision: APPROVE with a passkey step-up bound to the approval; recorded on the web channel', async () => {
  const c = await signedIn();
  const id = request('deploy', 'prod-server');
  const body = { decision: 'APPROVE', reason: 'release reviewed', expiresInMinutes: 30, maxUses: 2 };
  const { o, res } = await decide(c, id, body);
  assert.equal(o.json.binding.approval.id, id); assert.equal(o.json.binding.approval.action, 'deploy'); assert.equal(o.json.binding.approval.target, 'prod-server');
  assert.deepEqual(o.json.binding.grant, { expiresInMinutes: 30, maxUses: 2 });
  assert.equal(o.json.binding.reason, 'release reviewed'); assert.equal(o.json.binding.decision, 'APPROVE');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.status, 'APPROVED'); assert.equal(res.json.id, id);
  const r = rt().approvals.store.get(id);
  assert.equal(r.approver.channel, 'web-webauthn'); assert.equal(r.approver.kind, 'human'); assert.equal(r.maxUses, 2);
  const a = rt().audit.read({ type: 'web.decision' }).at(-1);
  assert.equal(a.data.id, id); assert.equal(a.data.decision, 'APPROVE');
  // One decision only.
  const again = await prepare(c, id, body);
  assert.equal(again.status, 409); assert.equal(again.json.error.code, 'CONFLICT');
  // Revoke is allowed on an approved request, with its own step-up.
  const rev = await decide(c, id, { decision: 'REVOKE', reason: 'changed my mind' });
  assert.equal(rev.res.status, 200, rev.res.text); assert.equal(rev.res.json.status, 'REVOKED');
});

test('step-up binding: a confirmation for one approval, decision, session or time is useless for another', async () => {
  const c = await signedIn();
  const A = request('deploy', 'target-a'); const B = request('deploy', 'target-b');
  const approve = { decision: 'APPROVE', reason: 'binding test', expiresInMinutes: 10, maxUses: 1 };
  // A's step-up presented for B.
  const oa = await prepare(c, A, approve);
  const assertionA = auth.get({ challenge: oa.json.publicKey.challenge });
  const crossed = await c.post(`/api/v1/approvals/${B}/decision`, { ...approve, stepUpId: oa.json.stepUpId, assertion: assertionA }, 'approval-decision');
  assert.equal(crossed.status, 401); assert.equal(crossed.json.error.code, 'STEP_UP_REQUIRED');
  // The same step-up is gone (single use), even for A.
  const reused = await c.post(`/api/v1/approvals/${A}/decision`, { ...approve, stepUpId: oa.json.stepUpId, assertion: assertionA }, 'approval-decision');
  assert.equal(reused.status, 401);
  // Prepared for REJECT, sent as APPROVE: the binding no longer matches.
  const or = await prepare(c, A, { decision: 'REJECT', reason: 'binding test' });
  const swapped = await c.post(`/api/v1/approvals/${A}/decision`, { ...approve, reason: 'binding test', stepUpId: or.json.stepUpId, assertion: auth.get({ challenge: or.json.publicKey.challenge }) }, 'approval-decision');
  assert.equal(swapped.status, 409); assert.equal(swapped.json.error.code, 'BINDING_CHANGED');
  // More uses than signed.
  const om = await prepare(c, A, approve);
  const more = await c.post(`/api/v1/approvals/${A}/decision`, { ...approve, maxUses: 5, stepUpId: om.json.stepUpId, assertion: auth.get({ challenge: om.json.publicKey.challenge }) }, 'approval-decision');
  assert.equal(more.status, 409);
  // An assertion over something else (a login-style nonce) is refused by the signature check.
  const wrongSig = await decide(c, A, approve, { sign: 'not-the-binding-digest' });
  assert.equal(wrongSig.res.status, 401); assert.equal(wrongSig.res.json.error.code, 'STEP_UP_REFUSED');
  // No user verification on the step-up.
  const ou = await prepare(c, A, approve);
  const noUv = await c.post(`/api/v1/approvals/${A}/decision`, { ...approve, stepUpId: ou.json.stepUpId, assertion: auth.get({ challenge: ou.json.publicKey.challenge, flags: FLAG.UP }) }, 'approval-decision');
  assert.equal(noUv.status, 401);
  // A step-up prepared in another session.
  const other = await signedIn();
  const oo = await prepare(other, A, approve);
  const foreign = await c.post(`/api/v1/approvals/${A}/decision`, { ...approve, stepUpId: oo.json.stepUpId, assertion: auth.get({ challenge: oo.json.publicKey.challenge }) }, 'approval-decision');
  assert.equal(foreign.status, 401);
  // Expired (2 minutes).
  const oe = await prepare(c, A, approve);
  now += 3 * 60 * 1000;
  const late = await c.post(`/api/v1/approvals/${A}/decision`, { ...approve, stepUpId: oe.json.stepUpId, assertion: auth.get({ challenge: oe.json.publicKey.challenge }) }, 'approval-decision');
  assert.equal(late.status, 401);
  // Nothing was decided by any of these.
  assert.equal(rt().approvals.store.get(A).status, 'PENDING'); assert.equal(rt().approvals.store.get(B).status, 'PENDING');
  assert.ok(rt().audit.read({ type: 'web.step_up.failed' }).length >= 5);
  // REJECT still works with a proper confirmation.
  const rej = await decide(c, B, { decision: 'REJECT', reason: 'not needed' });
  assert.equal(rej.res.status, 200, rej.res.text); assert.equal(rej.res.json.status, 'REJECTED');
});

test('decision input limits: reason length and invisible characters, expiry and uses bounds, unknown decision, bad ids', async () => {
  const c = await signedIn();
  const id = request('deploy', 'limits');
  for (const body of [
    { decision: 'APPROVE', reason: 'no' }, { decision: 'APPROVE', reason: 'x'.repeat(501) }, { decision: 'APPROVE', reason: 'ok \u001b[31m red' },
    { decision: 'APPROVE', reason: 'bidi ‮ trick' }, { decision: 'APPROVE', reason: 'fine', expiresInMinutes: 0 }, { decision: 'APPROVE', reason: 'fine', expiresInMinutes: 1441 },
    { decision: 'APPROVE', reason: 'fine', maxUses: 11 }, { decision: 'APPROVE', reason: 'fine', maxUses: 1.5 }, { decision: 'MAYBE', reason: 'fine' }, { reason: 'fine' },
  ]) {
    const r = await prepare(c, id, body);
    assert.equal(r.status, 422, JSON.stringify(body));
  }
  assert.equal((await prepare(c, 'apr-unknown-1', { decision: 'REJECT', reason: 'nope' })).status, 404);
  assert.equal((await prepare(c, '%0Abad', { decision: 'REJECT', reason: 'nope' })).status, 400);
  assert.equal((await prepare(c, 'task-1', { decision: 'REJECT', reason: 'nope' })).status, 400);
});

test('a TAMPERED approval record cannot be decided from the web', async () => {
  const c = await signedIn();
  const id = request('deploy', 'tamper-me');
  const file = rt().paths.approvals;
  const original = readFileSync(file, 'utf8');
  const data = JSON.parse(original);
  data.records.find((r) => r.id === id).target = 'somewhere-else';
  writeFileSync(file, JSON.stringify(data));
  try {
    const r = await prepare(c, id, { decision: 'APPROVE', reason: 'tampered', expiresInMinutes: 5, maxUses: 1 });
    assert.equal(r.status, 409); assert.equal(r.json.error.code, 'INTEGRITY');
  } finally { writeFileSync(file, original); }
});

test('TOTP fallback: opt-in, code plus passphrase, single-use code; a TOTP session still needs a passkey to decide', async () => {
  const c = client();
  resetLimiter();
  const off = await c.post('/api/v1/auth/totp/login', { code: '123456', passphrase: PASS }, 'auth');
  assert.equal(off.status, 409); assert.equal(off.json.error.code, 'TOTP_DISABLED');
  const secret = newTotpSecret();
  // The TOTP secret is covered by the passkey store seal; enabled as the CLI does it
  // (bootstrap web totp enable: passphrase, then the store is sealed again).
  mutateSealed(env, PASS, (s) => { s.totp = { secret, lastCounter: -1 }; });
  const code = totpAt(secret, now);
  const wrongPass = await c.post('/api/v1/auth/totp/login', { code, passphrase: 'wrong passphrase here' }, 'auth');
  assert.equal(wrongPass.status, 401);
  resetLimiter();
  const code2 = totpAt(secret, now + 30000);
  now += 30000;
  const ok = await c.post('/api/v1/auth/totp/login', { code: code2, passphrase: PASS }, 'auth');
  assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.session.method, 'totp');
  const replay = await client().post('/api/v1/auth/totp/login', { code: code2, passphrase: PASS }, 'auth');
  assert.equal(replay.status, 401, 'a TOTP code is accepted once');
  resetLimiter();
  // The decision itself still requires the passkey assertion.
  const id = request('deploy', 'totp-target');
  const { res } = await decide(c, id, { decision: 'REJECT', reason: 'totp session' });
  assert.equal(res.status, 200, res.text);
  mutateSealed(env, PASS, (s) => { s.totp = null; });
});

test('Ed25519 passkeys are accepted too', async () => {
  const c = client();
  resetLimiter();
  const ed = new SoftAuthenticator({ origin: ORIGIN, alg: -8 });
  const r = await enroll(c, ed, { label: 'ed key' });
  assert.equal(r.status, 200, r.text);
  const { res } = await login(client(), ed);
  assert.equal(res.status, 200, res.text);
});

test('status, security report and activity reflect the web channel', async () => {
  const b = client({ token: TOKEN });
  const s = (await b.call('/api/v1/runtime/status')).json;
  assert.equal(s.capabilities.approvalDecisions, true); assert.equal(s.capabilities.agentQuestions, true); // answered through POST /tasks/{id}/answer
  const rep = (await b.call('/api/v1/security/report')).json;
  const ch = rep.capabilities.find((x) => x.id === 'web-approval-channel');
  assert.equal(ch.status, 'PASS'); assert.match(ch.detail, /passkey assertion/);
  const act = (await b.call('/api/v1/activity?limit=200')).json;
  assert.ok(act.items.some((e) => e.category === 'security' && /^web\./.test(e.type)), 'web events are security activity');
  // No secret material in responses.
  const body = JSON.stringify(rep) + JSON.stringify(act) + JSON.stringify((await b.call('/api/v1/auth/status')).json);
  const store = readWebStore(env);
  assert.ok(!body.includes(PASS));
  for (const c of store.credentials) assert.ok(!body.includes(c.publicKeyJwk.x));
});

test('security.web.decisions = false turns web decisions off (capability false, 403)', async () => {
  const s2 = createApiServer({ root: ws.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] }, overrides: { security: { web: { decisions: false, allowInProcessDecisions: true } } } });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  try {
    const c = new WebClient({ port: s2.address().port, origin: ORIGIN, token: TOKEN });
    assert.equal((await c.call('/api/v1/runtime/status')).json.capabilities.approvalDecisions, false);
    c.token = null;
    const o = await c.post('/api/v1/auth/login/options', {}, 'auth');
    // A new server process opens the sealed passkey store with the approver passphrase.
    const r = await c.post('/api/v1/auth/login', { loginId: o.json.loginId, passphrase: PASS, credential: auth.get({ challenge: o.json.publicKey.challenge }) }, 'auth');
    assert.equal(r.status, 200, r.text); assert.equal(r.json.session.canDecide, false);
    const id = request('deploy', 'off-target');
    const d = await c.post(`/api/v1/approvals/${id}/decision/options`, { decision: 'REJECT', reason: 'off' }, 'approval-decision');
    assert.equal(d.status, 403); assert.equal(d.json.error.code, 'DECISIONS_DISABLED');
  } finally { s2.closeAllConnections?.(); await new Promise((r) => s2.close(r)); }
});

test('AGENT_FIRST: high-risk grants are refused from the web as on the CLI', async () => {
  const s2 = createApiServer({ root: ws.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] }, overrides: { ...IN_PROCESS, interaction: 'AGENT_FIRST' } });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  try {
    const c = new WebClient({ port: s2.address().port, origin: ORIGIN });
    const o = await c.post('/api/v1/auth/login/options', {}, 'auth');
    assert.equal((await c.post('/api/v1/auth/login', { loginId: o.json.loginId, passphrase: PASS, credential: auth.get({ challenge: o.json.publicKey.challenge }) }, 'auth')).status, 200);
    const id = request('deploy', 'agent-first-target');
    const d = await c.post(`/api/v1/approvals/${id}/decision/options`, { decision: 'APPROVE', reason: 'agent first', expiresInMinutes: 5, maxUses: 1 }, 'approval-decision');
    assert.equal(d.status, 403); assert.equal(d.json.error.code, 'POLICY_REFUSED'); assert.match(d.json.error.message, /AGENT_FIRST/);
    // A rejection removes authority and stays possible.
    assert.equal((await c.post(`/api/v1/approvals/${id}/decision/options`, { decision: 'REJECT', reason: 'agent first' }, 'approval-decision')).status, 200);
  } finally { s2.closeAllConnections?.(); await new Promise((r) => s2.close(r)); }
});

test('CLI: web enroll and credential changes are refused outside an interactive human terminal', () => {
  for (const args of [['web', 'enroll'], ['web', 'credentials', 'revoke', 'abcdefgh12'], ['web', 'totp', 'enable']]) {
    const r = cli(args, { cwd: ws.dir, env });
    assert.notEqual(r.code, 0, args.join(' ')); assert.match(r.err + r.out, /interactive terminal|agent session/);
  }
  for (const marker of ['KELVYRON_MISSION_ID', 'BOOTSTRAP_MISSION_ID']) { // either name marks an agent session
    const agent = cli(['web', 'enroll'], { cwd: ws.dir, env: { ...env, [marker]: 'msn-x' } });
    assert.match(agent.err + agent.out, /agent session/, marker);
  }
  const st = cli(['web', 'status', '--json'], { cwd: ws.dir, env });
  assert.equal(st.code, 0, st.err);
  assert.equal(JSON.parse(st.out).enrolledCount, readWebStore(env).credentials.length);
  const list = cli(['web', 'credentials', 'list', '--json'], { cwd: ws.dir, env });
  assert.equal(list.code, 0, list.err);
  assert.ok(!list.out.includes('publicKeyJwk'));
  const rev = cli(['web', 'sessions', 'revoke'], { cwd: ws.dir, env });
  assert.equal(rev.code, 0, rev.err);
});
