// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cycle 2.16, residual risks of cycle 2.15 closed or reduced (docs/security.md "Web authentication
// and decisions", "Cycle 2.16"):
//   1. In-process mode: web decisions and provider key changes need the separate approver identity
//      by default (security.web.allowInProcessDecisions), and the local passkey store is sealed with
//      a key derived from the approver passphrase.
//   2b. In-process mode: provider keys are encrypted at rest with a keyring-held wrapping key (a fake
//      secret-tool stands in for libsecret: the real keyring is never touched).
//   3. Sessions and the sign-in limiter survive a restart (hashed ids, MAC, expiry and revocation kept).
// The daemon key custody (2a) is in remediation-c216-daemon.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tempDir, bareEnv, cli, makeRuntime, writeTree, REPO } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode, mutateWebStore, readWebStore, sealStore, storeIntegrity, resealWebStore, bumpSessionEpoch, webDir } from '../../runtime/security/web-credentials.mjs';
import { verifyRegistration } from '../../runtime/security/webauthn.mjs';
import { SESSION } from '../../runtime/api/web-auth.mjs';
import { WEB_CHANNEL } from '../../runtime/security/approval-engine.mjs';
import { setProviderSecret, readSecretStore, readRawStore, describeSecrets, createSecretSource, migrateProviderSecrets, keyringTool, forgetKeyringCache, secretsDir } from '../../runtime/security/provider-secrets.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
const ATTACKER_PASS = 'attacker chosen passphrase';
const ORIGIN = 'http://localhost:7890';
const TOKEN = 'test-token-c216-0123456789abcdefghijklmno';
const ALLOW = { security: { web: { allowInProcessDecisions: true } } };
const FAKE_BIN = join(REPO, 'tests', 'fixtures', 'fake-bin');
let ws; let env; let now = Date.now();
const clock = () => now;
const auth = new SoftAuthenticator({ origin: ORIGIN });
const rt = (o) => makeRuntime(ws.dir, env, o);
const servers = new Set();

async function serve(opts = {}) {
  const s = createApiServer({ root: ws.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] }, ...opts });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  servers.add(s);
  const l = s.bootstrapWeb.limiter; l.failures = []; l.attempts = []; l.lockedUntil = 0;
  return s;
}
async function stop(s) { servers.delete(s); s.closeAllConnections?.(); await new Promise((r) => s.close(r)); }
const client = (s, o = {}) => new WebClient({ port: s.address().port, origin: ORIGIN, ...o });
async function login(c, { a = auth, passphrase } = {}) {
  const o = await c.post('/api/v1/auth/login/options', {}, 'auth');
  assert.equal(o.status, 200, o.text);
  return c.post('/api/v1/auth/login', { loginId: o.json.loginId, credential: a.get({ challenge: o.json.publicKey.challenge }), ...(passphrase ? { passphrase } : {}) }, 'auth');
}
// A same-user program adds its own passkey straight to the store file (no passphrase).
function injectCredential(a) {
  const challenge = 'injected-challenge-0123456789';
  const reg = verifyRegistration({ credentialId: a.id, ...a.create({ challenge }).response, challenge, origins: [ORIGIN], rpId: 'localhost' });
  mutateWebStore(env, (s) => { s.credentials.push({ id: reg.credentialId, label: 'not mine', alg: reg.alg, publicKeyJwk: reg.publicKeyJwk, signCount: 0, aaguid: reg.aaguid, createdAt: new Date().toISOString(), lastUsedAt: null }); });
}
const removeCredential = (id) => mutateWebStore(env, (s) => { s.credentials = s.credentials.filter((c) => c.id !== id); });

before(async () => {
  ws = tempDir('bs-c216-');
  env = bareEnv(ws.dir, { BOOTSTRAP_STORAGE: process.env.BOOTSTRAP_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# c216 fixture\n' });
  assert.equal(cli(['init', '--name', 'c216', '--objective', 'close residual risks'], { cwd: ws.dir, env }).code, 0);
  setApproverPassphrase(env, PASS);
});
after(async () => { for (const s of [...servers]) await stop(s); ws.cleanup(); });

// ------------------------------------------------------------------ 1. separate approver by default

test('in-process default: sign-in works, but web decisions and provider key changes are read-only with install steps', async () => {
  const s = await serve();
  const c = client(s);
  const st = (await c.call('/api/v1/auth/status')).json;
  assert.equal(st.mode, 'in-process'); assert.equal(st.decisions, false); assert.equal(st.approverDaemonRequired, true);
  assert.match(st.readOnlyReason, /separate approver identity/);
  assert.ok(st.installSteps.some((x) => /install-approver-identity\.sh --client-user/.test(x)), 'exact install commands');
  assert.ok(st.installSteps.some((x) => /set-passphrase/.test(x)));
  // Enrollment and sign-in still work (read-only use, missions).
  const { code } = createEnrollmentCode(env, { now });
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'mine', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
  assert.equal(en.json.session.canDecide, false);
  const id = rt().approvals.request({ action: 'deploy', target: 'c216-target', reason: 'test', requestedBy: 'test' }).id;
  const d = await c.post(`/api/v1/approvals/${id}/decision/options`, { decision: 'REJECT', reason: 'nope' }, 'approval-decision');
  assert.equal(d.status, 403); assert.equal(d.json.error.code, 'APPROVER_DAEMON_REQUIRED');
  const p = await c.post('/api/v1/providers/config/options', { change: { type: 'REMOVE_KEY', provider: 'openai' } }, 'provider-config');
  assert.equal(p.status, 403); assert.equal(p.json.error.code, 'APPROVER_DAEMON_REQUIRED');
  const b = client(s, { token: TOKEN });
  const view = (await b.call('/api/v1/providers/settings')).json;
  assert.equal(view.writable, false); assert.match(view.notWritableReason, /separate approver identity/);
  const status = (await b.call('/api/v1/runtime/status')).json;
  assert.equal(status.capabilities.approvalDecisions, false); assert.equal(status.capabilities.approverDaemonRequired, true);
  const rep = (await b.call('/api/v1/security/report')).json;
  assert.match(rep.capabilities.find((x) => x.id === 'web-approval-channel').detail, /Read-only/);
  // The runtime itself no longer trusts the web channel in this mode: a forged web approver is refused.
  assert.throws(() => rt().approvals.grant(id, { approver: { name: 'x', channel: WEB_CHANNEL, kind: 'human' } }), /not a trusted approval channel/);
  // Opting in restores the cycle 2.15 behaviour (channel trusted).
  assert.ok(rt(ALLOW).approvals.trustedChannels.includes(WEB_CHANNEL));
  await stop(s);
});

test('in-process seal: a passkey added to the store without the passphrase breaks the seal; every passkey is refused', async () => {
  const s = await serve();
  const c = client(s);
  assert.equal((await login(c, { passphrase: PASS })).status, 200);
  const store = readWebStore(env);
  assert.ok(store.seal?.mac, 'the store is sealed at enrollment');
  assert.ok(!JSON.stringify(store).includes(PASS));
  assert.equal(s.bootstrapWeb.authority.integrity(), 'VALID');
  const attacker = new SoftAuthenticator({ origin: ORIGIN });
  injectCredential(attacker);
  for (const a of [attacker, auth]) {
    const r = await login(client(s), { a });
    assert.equal(r.status, 409, r.text); assert.equal(r.json.error.code, 'INTEGRITY'); assert.match(r.json.error.message, /seal/);
  }
  assert.equal((await c.call('/api/v1/auth/status')).json.storeIntegrity, 'TAMPERED');
  // Removing the injected passkey restores the seal (the MAC covers the list itself).
  removeCredential(attacker.id);
  assert.equal((await login(client(s))).status, 200);
  // Stripping the seal does not help either: an unsealed store with passkeys is refused.
  const saved = readWebStore(env).seal;
  mutateWebStore(env, (x) => { delete x.seal; });
  const un = await login(client(s));
  assert.equal(un.status, 409); assert.match(un.json.error.message, /not sealed/);
  mutateWebStore(env, (x) => { x.seal = saved; });
  // A TOTP secret added without the passphrase breaks the seal too.
  mutateWebStore(env, (x) => { x.totp = { secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', lastCounter: -1 }; });
  assert.equal((await login(client(s))).status, 409);
  mutateWebStore(env, (x) => { x.totp = null; });
  assert.equal((await login(client(s))).status, 200);
  await stop(s);
});

test('in-process seal: after a restart the first passkey sign-in also needs the approver passphrase', async () => {
  const s = await serve();
  const st = (await client(s).call('/api/v1/auth/status')).json;
  assert.equal(st.storeLocked, true); assert.equal(st.storeIntegrity, 'LOCKED');
  const no = await login(client(s));
  assert.equal(no.status, 423); assert.equal(no.json.error.code, 'PASSKEY_STORE_LOCKED');
  const wrong = await login(client(s), { passphrase: 'not the passphrase at all' });
  assert.equal(wrong.status, 401);
  const ok = await login(client(s), { passphrase: PASS });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await client(s).call('/api/v1/auth/status')).json.storeIntegrity, 'VALID');
  assert.equal((await login(client(s))).status, 200, 'unlocked for the life of the process');
  await stop(s);
});

test('residual (documented, not closed): a same-user attacker who replaces the passphrase hash and re-seals wins, and the human notices', async () => {
  const attacker = new SoftAuthenticator({ origin: ORIGIN });
  injectCredential(attacker);
  setApproverPassphrase(env, ATTACKER_PASS);
  mutateWebStore(env, (x) => { sealStore(x, ATTACKER_PASS, { newSalt: true }); });
  const s = await serve();
  assert.equal((await login(client(s), { a: attacker, passphrase: ATTACKER_PASS })).status, 200, 'the residual risk is real');
  await stop(s);
  const s2 = await serve();
  assert.equal((await login(client(s2), { passphrase: PASS })).status, 401, "the human's own passphrase stops working");
  await stop(s2);
  // Restore the human's store.
  setApproverPassphrase(env, PASS);
  removeCredential(attacker.id);
  mutateWebStore(env, (x) => { sealStore(x, PASS, { newSalt: true }); });
});

test('passphrase change moves the seal; a tampered store is not re-sealed silently', () => {
  assert.equal(resealWebStore(env, PASS, 'a brand new passphrase 1'), 'resealed');
  assert.equal(storeIntegrity(readWebStore(env)), 'LOCKED');
  assert.equal(resealWebStore(env, 'a brand new passphrase 1', PASS), 'resealed');
  const attacker = new SoftAuthenticator({ origin: ORIGIN });
  injectCredential(attacker);
  assert.equal(resealWebStore(env, PASS, 'another passphrase 22'), 'TAMPERED');
  removeCredential(attacker.id);
  assert.equal(resealWebStore(env, PASS, PASS), 'resealed');
  const r = cli(['web', 'credentials', 'seal'], { cwd: ws.dir, env });
  assert.notEqual(r.code, 0); assert.match(r.err + r.out, /interactive terminal/);
  assert.match(cli(['web', 'status'], { cwd: ws.dir, env }).out, /Passkey store seal: LOCKED/);
});

test('opt-in in-process decisions: a persisted session survives a restart; step-ups need the store unlocked first', async () => {
  const a = await serve({ overrides: ALLOW });
  const c = client(a);
  assert.equal((await login(c, { passphrase: PASS })).status, 200);
  await stop(a);
  const b = await serve({ overrides: ALLOW });
  c.port = b.address().port;
  assert.equal((await c.call('/api/v1/session')).status, 200, 'session survives the restart');
  const id = rt(ALLOW).approvals.request({ action: 'deploy', target: 'c216-unlock', reason: 'test', requestedBy: 'test' }).id;
  const body = { decision: 'REJECT', reason: 'after restart' };
  const decide = async () => {
    const o = await c.post(`/api/v1/approvals/${id}/decision/options`, body, 'approval-decision');
    assert.equal(o.status, 200, o.text);
    return c.post(`/api/v1/approvals/${id}/decision`, { ...body, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'approval-decision');
  };
  const locked = await decide();
  assert.equal(locked.status, 423, locked.text); assert.equal(locked.json.error.code, 'PASSKEY_STORE_LOCKED');
  assert.equal(rt().approvals.list().find((x) => x.id === id).status, 'PENDING', 'nothing decided');
  assert.equal((await c.post('/api/v1/auth/unlock', { passphrase: 'not the passphrase at all' }, 'auth')).status, 401);
  b.bootstrapWeb.limiter.failures = [];
  assert.equal((await c.post('/api/v1/auth/unlock', { passphrase: PASS }, 'auth')).status, 200);
  const ok = await decide();
  assert.equal(ok.status, 200, ok.text);
  assert.equal(rt().approvals.list().find((x) => x.id === id).status, 'REJECTED');
  await stop(b);
});

// ------------------------------------------------------------------ 3. sessions survive a restart

test('sessions: survive a restart with only hashed ids on disk (0600), CSRF still valid, logout stays revoked', async () => {
  const a = await serve();
  const c = client(a);
  assert.equal((await login(c, { passphrase: PASS })).status, 200);
  const raw = c.jar.get('bootstrap_session');
  const file = join(webDir(env), 'sessions.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const text = readFileSync(file, 'utf8');
  assert.ok(!text.includes(raw), 'never the session id itself');
  assert.match(text, /"hash":\s*"[0-9a-f]{64}"/); assert.match(text, /"mac":\s*"[0-9a-f]{64}"/);
  await stop(a);
  const b = await serve();
  c.port = b.address().port;
  const s = await c.call('/api/v1/session');
  assert.equal(s.status, 200); assert.equal(s.json.kind, 'human');
  // The CSRF token issued before the restart is still accepted: sign out works.
  assert.equal((await c.post('/api/v1/auth/logout', {}, 'auth')).status, 200);
  await stop(b);
  const d = await serve();
  const stale = client(d); stale.jar.set('bootstrap_session', raw);
  assert.equal((await stale.call('/api/v1/session')).status, 401, 'a signed-out session stays revoked after a restart');
  await stop(d);
});

test('sessions: idle and absolute expiry still apply after a restart; an epoch revocation stays revoked', async () => {
  const start = now;
  try {
    // Idle: 15 minutes without a request, across a restart.
    let a = await serve();
    let c = client(a);
    assert.equal((await login(c, { passphrase: PASS })).status, 200);
    await stop(a);
    now += SESSION.idleMs + 1000;
    let b = await serve();
    c.port = b.address().port;
    assert.equal((await c.call('/api/v1/session')).status, 401, 'idle expiry after restart');
    // Absolute: kept active every 10 minutes for almost 8 hours, then a restart past the 8 hours.
    c = client(b);
    assert.equal((await login(c, { passphrase: PASS })).status, 200);
    const created = now;
    while (now - created < SESSION.absoluteMs - 10 * 60 * 1000) { now += 10 * 60 * 1000; assert.equal((await c.call('/api/v1/session')).status, 200); }
    await stop(b);
    now = created + SESSION.absoluteMs + 1000;
    a = await serve();
    c.port = a.address().port;
    assert.equal((await c.call('/api/v1/session')).status, 401, 'absolute expiry after restart');
    // Epoch revocation (bootstrap web sessions revoke) stays revoked across a restart.
    c = client(a);
    assert.equal((await login(c, { passphrase: PASS })).status, 200);
    bumpSessionEpoch(env);
    await stop(a);
    b = await serve();
    c.port = b.address().port;
    assert.equal((await c.call('/api/v1/session')).status, 401);
    await stop(b);
  } finally { now = start + 9 * 60 * 60 * 1000; }
});

test('sessions: a tampered sessions file is rejected (every session ends) and audited', async () => {
  const a = await serve();
  const c = client(a);
  assert.equal((await login(c, { passphrase: PASS })).status, 200);
  await stop(a);
  const file = join(webDir(env), 'sessions.json');
  const j = JSON.parse(readFileSync(file, 'utf8'));
  j.sessions[0].createdAt += 3600_000; // extend the absolute lifetime
  writeFileSync(file, JSON.stringify(j), { mode: 0o600 });
  const b = await serve();
  c.port = b.address().port;
  assert.equal((await c.call('/api/v1/session')).status, 401, 'tampered file ignored');
  assert.ok(rt().audit.read({ type: 'web.sessions.tampered' }).length >= 1);
  // Planting a session record with a known id does not work without the MAC key either.
  writeFileSync(file, JSON.stringify({ version: 1, sessions: [{ hash: 'a'.repeat(64), principal: 'x', method: 'webauthn', credentialId: null, createdAt: now, lastSeenAt: now, epoch: 0 }], limiter: null, mac: '0'.repeat(64) }), { mode: 0o600 });
  await stop(b);
  const d = await serve();
  assert.equal(d.bootstrapWeb.sessions.sessions.size, 0);
  await stop(d);
});

test('sessions: the sign-in lockout survives a restart', async () => {
  const a = await serve();
  const bad = new SoftAuthenticator({ origin: ORIGIN });
  for (let i = 0; i < 5; i++) await login(client(a), { a: bad, passphrase: PASS });
  assert.equal((await client(a).post('/api/v1/auth/login/options', {}, 'auth')).status, 429);
  await stop(a);
  const b = createApiServer({ root: ws.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] } });
  await new Promise((r) => b.listen(0, '127.0.0.1', r)); servers.add(b);
  const r = await client(b).post('/api/v1/auth/login/options', {}, 'auth');
  assert.equal(r.status, 429, 'still locked after a restart'); assert.ok(Number(r.headers['retry-after']) > 0);
  await stop(b);
  now += 16 * 60 * 1000;
});

// ------------------------------------------------------------------ 2b. keyring encryption at rest

const KEY = 'zzKEYRINGzz0123456789abcdLAST';
function keyringHome({ mode, path = true, tool } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'bs-c216-kr-'));
  const e = {
    BOOTSTRAP_HOME: home, FAKE_SECRET_TOOL_STORE: join(home, 'fake-keyring.json'), FAKE_SECRET_TOOL_LOG: join(home, 'fake-keyring.log'),
    BOOTSTRAP_SECRET_TOOL: tool ?? '', ...(path ? { PATH: `${FAKE_BIN}:${process.env.PATH}` } : {}), ...(mode ? { FAKE_SECRET_TOOL_MODE: mode } : {}),
  };
  return { env: e, cleanup: () => rmSync(home, { recursive: true, force: true }), log: () => (existsSync(e.FAKE_SECRET_TOOL_LOG) ? readFileSync(e.FAKE_SECRET_TOOL_LOG, 'utf8') : ''), keyring: () => (existsSync(e.FAKE_SECRET_TOOL_STORE) ? JSON.parse(readFileSync(e.FAKE_SECRET_TOOL_STORE, 'utf8')) : {}) };
}

test('keyring: keys are AES-256-GCM encrypted with a wrapping key held by secret-tool (fake on PATH); bound to the provider', () => {
  const h = keyringHome();
  try {
    assert.equal(keyringTool(h.env), join(FAKE_BIN, 'secret-tool'), 'the fake on PATH, never the system binary');
    const r = setProviderSecret(h.env, 'openai', KEY);
    assert.equal(r.protection, 'keyring'); assert.equal(r.warning, null);
    const file = join(secretsDir(h.env), 'providers.json');
    const text = readFileSync(file, 'utf8');
    assert.ok(!text.includes(KEY), 'no clear text on disk');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const entries = Object.entries(h.keyring());
    assert.equal(entries.length, 1); assert.match(entries[0][0], /"service":"kelvyron"/);
    assert.equal(Buffer.from(entries[0][1], 'base64').length, 32);
    assert.equal(readSecretStore(h.env).secrets.openai.value, KEY);
    const d = describeSecrets(h.env, {});
    assert.equal(d.slots.find((x) => x.provider === 'openai').protection, 'keyring');
    assert.equal(d.slots.find((x) => x.provider === 'openai').last4, 'LAST');
    assert.ok(!JSON.stringify(d).includes(KEY));
    // An entry moved to another provider, or edited, fails its authentication tag.
    const j = JSON.parse(text);
    writeFileSync(file, JSON.stringify({ ...j, secrets: { gemini: j.secrets.openai } }), { mode: 0o600 });
    assert.throws(() => createSecretSource({ env: h.env }).value('gemini'), /authentication check/);
    const ct = Buffer.from(j.secrets.openai.ct, 'base64'); ct[0] ^= 1;
    writeFileSync(file, JSON.stringify({ ...j, secrets: { openai: { ...j.secrets.openai, ct: ct.toString('base64') } } }), { mode: 0o600 });
    assert.throws(() => createSecretSource({ env: h.env }).value('openai'), /authentication check/);
  } finally { forgetKeyringCache(); h.cleanup(); }
});

test('keyring: a wrapping key stored under the former service name "bootstrap-orchestrator" is still read, copied under "kelvyron", the old entry kept', () => {
  const h = keyringHome();
  try {
    setProviderSecret(h.env, 'openai', KEY);
    // The entry as an installation from before the rename left it: only under the former name.
    const [[name, value]] = Object.entries(h.keyring());
    const legacyName = name.replace('"service":"kelvyron"', '"service":"bootstrap-orchestrator"');
    assert.notEqual(legacyName, name);
    writeFileSync(h.env.FAKE_SECRET_TOOL_STORE, JSON.stringify({ [legacyName]: value }), { mode: 0o600 });
    forgetKeyringCache();
    assert.equal(createSecretSource({ env: h.env }).value('openai'), KEY, 'the stored key is still readable');
    const after = h.keyring();
    assert.equal(after[legacyName], value, 'the old entry is kept');
    assert.equal(after[name], value, 'the same key is now under the current name');
    // Next time it is found under the current name directly.
    forgetKeyringCache();
    writeFileSync(h.env.FAKE_SECRET_TOOL_LOG, '');
    assert.equal(createSecretSource({ env: h.env }).value('openai'), KEY);
    assert.ok(!h.log().includes('bootstrap-orchestrator'), 'the former name is no longer looked up');
  } finally { forgetKeyringCache(); h.cleanup(); }
});

test('keyring: a stored key is decrypted only when a call needs it', () => {
  const h = keyringHome();
  try {
    setProviderSecret(h.env, 'anthropic', KEY);
    forgetKeyringCache();
    writeFileSync(h.env.FAKE_SECRET_TOOL_LOG, '');
    const src = createSecretSource({ env: h.env });
    assert.equal(src.has('anthropic'), true);
    assert.equal(h.log(), '', 'checking that a key exists does not touch the keyring');
    assert.equal(src.value('anthropic'), KEY);
    assert.match(h.log(), /^lookup /);
  } finally { forgetKeyringCache(); h.cleanup(); }
});

test('keyring unavailable: clear-text fallback with an explicit warning, migrated once the keyring works', () => {
  const h = keyringHome({ mode: 'unavailable' });
  try {
    const r = setProviderSecret(h.env, 'gemini', KEY);
    assert.equal(r.protection, 'file'); assert.match(r.warning, /UNENCRYPTED[\s\S]*keyring is not usable/);
    assert.ok(readFileSync(join(secretsDir(h.env), 'providers.json'), 'utf8').includes(KEY));
    assert.match(describeSecrets(h.env, {}).warning, /UNENCRYPTED/);
    assert.match(migrateProviderSecrets(h.env).warning, /UNENCRYPTED/);
    delete h.env.FAKE_SECRET_TOOL_MODE; forgetKeyringCache();
    assert.deepEqual(migrateProviderSecrets(h.env), { migrated: 1, warning: null });
    assert.ok(!readFileSync(join(secretsDir(h.env), 'providers.json'), 'utf8').includes(KEY));
    assert.equal(readSecretStore(h.env).secrets.gemini.value, KEY);
  } finally { forgetKeyringCache(); h.cleanup(); }
  for (const opts of [{ tool: 'off' }, { path: false }]) {
    const h2 = keyringHome(opts);
    try {
      const r = setProviderSecret(h2.env, 'brave', KEY);
      assert.equal(r.protection, 'file'); assert.match(r.warning, opts.tool ? /turned off/ : /not installed/);
      assert.equal(h2.log(), '', 'no secret-tool was run');
    } finally { forgetKeyringCache(); h2.cleanup(); }
  }
});

test('keyring: a cycle 2.15 clear-text store is migrated when the runtime starts (audited); a missing keyring key is never replaced silently', () => {
  const h = keyringHome();
  const dir = mkdtempSync(join(tmpdir(), 'bs-c216-mig-'));
  try {
    const e = { ...bareEnv(dir), ...h.env };
    writeTree(dir, { 'README.md': '# m\n' });
    assert.equal(cli(['init', '--name', 'mig', '--objective', 'migrate'], { cwd: dir, env: e }).code, 0);
    mkdirSync(secretsDir(e), { recursive: true, mode: 0o700 });
    const file = join(secretsDir(e), 'providers.json');
    writeFileSync(file, JSON.stringify({ version: 1, secrets: { openai: { value: KEY, updatedAt: '2026-12-01T00:00:00.000Z' } } }), { mode: 0o600 });
    forgetKeyringCache();
    const r = makeRuntime(dir, e);
    assert.ok(!readFileSync(file, 'utf8').includes(KEY), 'migrated at start');
    assert.equal(readRawStore(e).secrets.openai.protection, 'keyring');
    assert.ok(r.audit.read({ type: 'provider.keys.encrypted' }).length === 1);
    assert.equal(r.aiProviders.get('openai').isConfigured(), true);
    assert.equal(r.aiProviders.get('openai').key(), KEY);
    // The keyring entry disappears (another session, a reset keyring): nothing decrypts, and a new
    // key is stored in clear text with a warning rather than replacing the keyring entry.
    writeFileSync(e.FAKE_SECRET_TOOL_STORE, '{}'); forgetKeyringCache();
    assert.throws(() => createSecretSource({ env: e }).value('openai'), /cannot be decrypted/);
    const w = setProviderSecret(e, 'gemini', KEY);
    assert.equal(w.protection, 'file'); assert.match(w.warning, /missing/);
    assert.deepEqual(h.keyring(), {}, 'no new keyring entry created');
  } finally { forgetKeyringCache(); h.cleanup(); rmSync(dir, { recursive: true, force: true }); rmSync(`${dir}.home`, { recursive: true, force: true }); }
});
