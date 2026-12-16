// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The web UI under its own .localhost name (http://kelvyron.localhost:7878): browsers resolve it to
// the loopback address themselves and give it its own cookies, apart from the other apps on
// localhost. The server serves such a name only when it is an allowed web origin, and passkeys work
// there with rpId "kelvyron.localhost" (browsers refuse "localhost" as the rpId of a subdomain).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { tempDir, bareEnv, cli, writeTree } from '../helpers.mjs';
import { createApiServer, isLocalhostName } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'synthetic passphrase for a disposable test';
const ORIGIN = 'http://kelvyron.localhost:7878';
const HOST = 'kelvyron.localhost:7878';
const TOKEN = 'test-token-name-0123456789abcdefghijklmn';
const IN_PROCESS = { security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } } };
let ws; let env; let named; let plain; let namedPort; let plainPort;

const listen = async (srv) => { await new Promise((r) => srv.listen(0, '127.0.0.1', r)); return srv.address().port; };
const status = (port, path, headers = {}) => new Promise((ok, ko) => {
  const req = request({ host: '127.0.0.1', port, path, headers: { Authorization: `Bearer ${TOKEN}`, ...headers } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); });
  req.on('error', ko); req.end();
});
async function enroll(c, a) {
  const { code } = createEnrollmentCode(env, { now: Date.now() });
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth', { headers: { Host: HOST } });
  assert.equal(o.status, 200, o.text);
  const credential = a.create({ challenge: o.json.publicKey.challenge });
  return c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'named', credential }, 'auth', { headers: { Host: HOST } });
}

before(async () => {
  ws = tempDir('bs-name-');
  env = bareEnv(ws.dir, { KELVYRON_STORAGE: process.env.KELVYRON_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# named host fixture\n' });
  assert.equal(cli(['init', '--name', 'name-fixture', '--objective', 'test'], { cwd: ws.dir, env }).code, 0);
  setApproverPassphrase(env, PASS);
  named = createApiServer({ root: ws.dir, env, token: TOKEN, web: { origins: [ORIGIN], rpId: 'kelvyron.localhost', persistSessions: false }, overrides: IN_PROCESS });
  plain = createApiServer({ root: ws.dir, env, token: TOKEN, web: { persistSessions: false }, overrides: IN_PROCESS });
  namedPort = await listen(named); plainPort = await listen(plain);
});
after(async () => {
  for (const s of [named, plain]) { s.closeAllConnections?.(); await new Promise((r) => s.close(r)); }
  ws.cleanup();
});

test('isLocalhostName: names under .localhost only', () => {
  for (const h of ['kelvyron.localhost', 'KELVYRON.LOCALHOST', 'a.b.localhost', 'k-1.localhost']) assert.equal(isLocalhostName(h), true, h);
  for (const h of ['localhost', 'evil.example', 'localhost.evil', 'kelvyron.localhost.evil.example', '-x.localhost', 'x_y.localhost', '.localhost', '127.0.0.1']) assert.equal(isLocalhostName(h), false, h);
});

test('a .localhost name is served only when it is an allowed web origin', async () => {
  assert.equal(await status(namedPort, '/api/v1/runtime/status', { Host: HOST }), 200);
  assert.equal(await status(namedPort, '/api/v1/runtime/status', { Host: HOST, Origin: ORIGIN }), 200);
  assert.equal(await status(namedPort, '/api/v1/runtime/status', { Host: 'localhost:7878' }), 200, 'localhost still works');
  for (const host of ['other.localhost:7878', 'kelvyron.localhost.evil.example', 'evil.example']) {
    assert.equal(await status(namedPort, '/api/v1/runtime/status', { Host: host }), 421, host);
  }
  assert.equal(await status(namedPort, '/api/v1/runtime/status', { Host: HOST, Origin: 'http://other.localhost:7878' }), 403);
  // Without that origin configured, the name is refused like any other (DNS rebinding).
  assert.equal(await status(plainPort, '/api/v1/runtime/status', { Host: HOST }), 421);
  assert.equal(await status(plainPort, '/api/v1/runtime/status', { Origin: ORIGIN }), 403);
});

test('a passkey with rpId "kelvyron.localhost" enrolls and signs in there; its session cookie works', async () => {
  const auth = new SoftAuthenticator({ rpId: 'kelvyron.localhost', origin: ORIGIN });
  const c = new WebClient({ port: namedPort, origin: ORIGIN });
  const e = await enroll(c, auth);
  assert.equal(e.status, 200, e.text);
  const o = await c.post('/api/v1/auth/login/options', {}, 'auth', { headers: { Host: HOST } });
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.publicKey.rpId, 'kelvyron.localhost');
  const r = await c.post('/api/v1/auth/login', { loginId: o.json.loginId, credential: auth.get({ challenge: o.json.publicKey.challenge }) }, 'auth', { headers: { Host: HOST } });
  assert.equal(r.status, 200, r.text);
  const s = await c.call('/api/v1/session', { headers: { Host: HOST } });
  assert.equal(s.status, 200, s.text);
  assert.equal(s.json.kind, 'human');
});

test('a passkey bound to "localhost" cannot enroll on a server whose rpId is "kelvyron.localhost"', async () => {
  const wrong = new SoftAuthenticator({ rpId: 'localhost', origin: ORIGIN });
  const e = await enroll(new WebClient({ port: namedPort, origin: ORIGIN }), wrong);
  assert.notEqual(e.status, 200);
});
