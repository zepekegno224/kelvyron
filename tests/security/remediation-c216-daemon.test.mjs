// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cycle 2.16, item 2a: in daemon mode the approval daemon holds the provider keys. A key change is
// stored by the daemon after it verified a passkey assertion over exactly that change (including the
// key digest); the runtime asks the daemon for a key only when a provider call needs it; every
// release is logged by the daemon and rate limited; nothing is written to the user's disk. The daemon
// runs as the SAME user with a private temp home (separate identity simulated, insecureAllowSameUid),
// as in web-daemon.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, existsSync, rmSync, statSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tempDir, bareEnv, cli, makeRuntime, writeTree, REPO } from '../helpers.mjs';
import { initApproverHome, setDaemonPassphrase, SECRET_RELEASE_LIMITS } from '../../runtime/security/approverd.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { configBinding, bindingChallenge } from '../../runtime/security/web-binding.mjs';
import { secretsDir } from '../../runtime/security/provider-secrets.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7891';
const TOKEN = 'test-token-c216d-0123456789abcdefghijklmn';
const KEY = 'zzDAEMONHELDzz0123456789abWXYZ';
let base; let daemon; let daemonHome; let socket; let pubFile; let ws; let env; let overrides; let srv; let c; let daemonLog = '';
const auth = new SoftAuthenticator({ origin: ORIGIN });
const rt = () => makeRuntime(ws.dir, env, overrides);
const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex');
const keyChange = (provider, value) => ({ type: 'SET_KEY', provider, valueSha256: sha(value), length: value.length, last4: value.length >= 20 ? value.slice(-4) : null });
const seen = [];

async function confirm(change, value) {
  const o = await c.post('/api/v1/providers/config/options', { change }, 'provider-config');
  assert.equal(o.status, 200, o.text); seen.push(o.text);
  const r = await c.post('/api/v1/providers/config', { change, ...(value !== undefined ? { value } : {}), stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'provider-config');
  seen.push(r.text);
  return r;
}
const releases = () => (existsSync(join(daemonHome, 'state', 'secret-releases.jsonl')) ? readFileSync(join(daemonHome, 'state', 'secret-releases.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

before(async () => {
  base = mkdtempSync(join('/tmp', 'bs-c216-apd-'));
  daemonHome = join(base, 'daemon');
  const { publicKeyFile } = initApproverHome(daemonHome);
  setDaemonPassphrase(daemonHome, PASS);
  mkdirSync(join(base, 'etc'), { mode: 0o755 }); pubFile = join(base, 'etc', 'approver.pub'); copyFileSync(publicKeyFile, pubFile);
  mkdirSync(join(base, 'run'), { mode: 0o750 }); socket = join(base, 'run', 'd.sock');
  const child = spawn(process.execPath, [join(REPO, 'runtime', 'cli', 'approverd.mjs'), 'serve', '--home', daemonHome, '--socket', socket, '--rp-id', 'localhost', '--origin', ORIGIN], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (d) => { daemonLog += d; });
  for (let i = 0; i < 200 && !daemonLog.includes('listening'); i++) await new Promise((r) => setTimeout(r, 25));
  assert.match(daemonLog, /listening/);
  daemon = { child, close: () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); }) };
  ws = tempDir('bs-c216-dmn-');
  env = bareEnv(ws.dir, { BOOTSTRAP_STORAGE: process.env.BOOTSTRAP_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# daemon keys fixture\n' });
  assert.equal(cli(['init', '--name', 'daemon-keys', '--objective', 'hold keys'], { cwd: ws.dir, env }).code, 0);
  overrides = { security: { approver: { mode: 'daemon', socket, publicKeyFile: pubFile, insecureAllowSameUid: true } } };
  srv = createApiServer({ root: ws.dir, env, token: TOKEN, overrides });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  c = new WebClient({ port: srv.address().port, origin: ORIGIN });
  const { code } = createEnrollmentCode(env);
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'k', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => {
  srv?.closeAllConnections?.(); if (srv) await new Promise((r) => srv.close(r));
  await daemon?.close(); rmSync(base, { recursive: true, force: true }); ws?.cleanup();
});

test('daemon mode is not read-only: decisions and provider changes are available (the default needs the daemon)', async () => {
  const st = (await c.call('/api/v1/auth/status')).json;
  assert.equal(st.mode, 'daemon'); assert.equal(st.approverDaemonRequired, false); assert.equal(st.decisions, true);
  // The security report does not flag the local passphrase as missing: the daemon holds it (e2e finding).
  const rep = (await c.call('/api/v1/security/report')).json;
  const id = rep.capabilities.find((x) => x.id === 'approval-identity');
  assert.equal(id.status, 'PASS', id.detail); assert.match(id.detail, /approval daemon/);
});

test('a key set from the web UI is stored by the daemon (0600, its home), never on the user disk', async () => {
  const r = await confirm(keyChange('openai', KEY), KEY);
  assert.equal(r.status, 200, r.text);
  const k = r.json.providers.find((p) => p.id === 'openai').key;
  assert.deepEqual({ stored: k.stored, last4: k.last4, protection: k.protection, source: k.source }, { stored: true, last4: 'WXYZ', protection: 'daemon', source: 'store' });
  assert.match(r.json.keyStorage, /approval daemon/);
  const file = join(daemonHome, 'state', 'provider-secrets.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).secrets.openai.value, KEY);
  assert.ok(!existsSync(join(secretsDir(env), 'providers.json')), 'nothing in BOOTSTRAP_HOME/secrets');
  const set = releases().find((l) => l.op === 'set');
  assert.equal(set.provider, 'openai'); assert.ok(set.keyRef);
  assert.match(readFileSync(rt().paths.audit, 'utf8'), /web\.provider\.key\.set/);
});

test('the runtime fetches the key from the daemon only when a provider call needs it; each release is logged', async () => {
  const before = releases().filter((l) => l.op === 'release').length;
  const r = rt();
  assert.equal(r.aiProviders.get('openai').isConfigured(), true);
  assert.equal(r.aiProviders.get('gemini').isConfigured(), false);
  assert.equal(releases().filter((l) => l.op === 'release').length, before, 'describing providers releases nothing');
  assert.notEqual(r.env.OPENAI_API_KEY, KEY);
  assert.notEqual(r.agentProviders.get('claude-code').env.OPENAI_API_KEY, KEY, 'never given to agent CLIs');
  assert.equal(r.aiProviders.get('openai').headers().authorization, `Bearer ${KEY}`);
  const after = releases().filter((l) => l.op === 'release');
  assert.equal(after.length, before + 1);
  assert.deepEqual({ provider: after.at(-1).provider, purpose: after.at(-1).purpose }, { provider: 'openai', purpose: 'ai:openai' });
  assert.ok(!JSON.stringify(after).includes(KEY), 'the release log never holds the key');
  for (let i = 0; i < 80 && !/provider key released openai ai:openai/.test(daemonLog); i++) await new Promise((r) => setTimeout(r, 25));
  assert.match(daemonLog, /provider key released openai ai:openai/);
  assert.ok(!daemonLog.includes(KEY));
});

test('releases are rate limited by the daemon and refusals are logged', () => {
  const remote = rt().approvals.remote;
  let refused = null;
  for (let i = 0; i <= SECRET_RELEASE_LIMITS.perMinute; i++) {
    try { remote.secretRelease('openai', 'test:burst'); } catch (e) { refused = e; break; }
  }
  assert.ok(refused, 'a burst is cut off'); assert.match(refused.message, /rate limit/);
  assert.ok(releases().some((l) => l.op === 'release-refused' && l.reason === 'rate limit'));
  // A provider call then fails cleanly (no key), it does not fall back to anything else.
  assert.throws(() => rt().aiProviders.get('openai').headers(), /stored API key is unavailable/);
});

test('the daemon refuses a key that differs from the confirmed digest, and a proof for another change', async () => {
  const remote = rt().approvals.remote;
  const proof = (change) => {
    const ch = remote.webauthnChallenge('config');
    const now = Date.now();
    const binding = configBinding({ change: { ...change, variable: 'GEMINI_API_KEY' }, nonce: ch.nonce, rpId: 'localhost', issuedAt: new Date(now).toISOString(), notAfter: new Date(now + 60000).toISOString() });
    return { nonce: ch.nonce, binding, assertion: { id: auth.id, ...auth.get({ challenge: bindingChallenge(binding) }).response } };
  };
  const OTHER = 'zzSOMETHINGELSEzz0123456789abcd';
  assert.throws(() => remote.secretSet({ provider: 'gemini', value: OTHER, ...proof(keyChange('gemini', KEY)) }), /passkey refused: config binding does not match the change \(valueSha256\)/);
  assert.throws(() => remote.secretSet({ provider: 'anthropic', value: KEY, ...proof(keyChange('gemini', KEY)) }), /does not match the change \(provider\)/);
  assert.throws(() => remote.secretRemove({ provider: 'openai', ...proof({ type: 'REMOVE_KEY', provider: 'gemini' }) }), /does not match/);
  // Without a passkey assertion nothing is stored.
  assert.throws(() => remote.secretSet({ provider: 'gemini', value: KEY, nonce: 'x', binding: {}, assertion: {} }), /passkey refused/);
  assert.equal(remote.secretDescribe().gemini, undefined);
  assert.ok(!JSON.stringify(remote.secretDescribe()).includes(KEY), 'describe is value-free');
});

test('a clear-text local store is ignored in daemon mode, with a warning', () => {
  mkdirSync(secretsDir(env), { recursive: true, mode: 0o700 });
  const file = join(secretsDir(env), 'providers.json');
  writeFileSync(file, JSON.stringify({ version: 1, secrets: { anthropic: { value: 'zzLOCALzz0123456789abcdefgh', updatedAt: null } } }), { mode: 0o600 });
  try {
    const r = rt();
    assert.equal(r.aiProviders.get('anthropic').isConfigured(), false);
    assert.ok(r.configWarnings.some((w) => /ignored \(keys are held by the approval daemon\)/.test(w)));
  } finally { rmSync(file); }
});

test('removing a key goes through the daemon too; no key value ever appears in API responses or user files', async () => {
  const r = await confirm({ type: 'REMOVE_KEY', provider: 'openai' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.providers.find((p) => p.id === 'openai').key.stored, false);
  assert.equal(JSON.parse(readFileSync(join(daemonHome, 'state', 'provider-secrets.json'), 'utf8')).secrets.openai, undefined);
  for (const body of seen) assert.ok(!body.includes(KEY));
  const walk = (d, out = []) => { if (!existsSync(d)) return out; for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p, out); else out.push(p); } return out; };
  for (const f of [...walk(env.BOOTSTRAP_HOME), ...walk(ws.dir)]) {
    if (statSync(f).size > 8 * 1024 * 1024) continue;
    assert.ok(!readFileSync(f).includes(KEY), `${f} contains the key`);
  }
});
