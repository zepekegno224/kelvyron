// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The provider check (runtime/core/execution/provider-check.mjs), from the page and the terminal.
// A local server stands in for an AI service and small scripts for the agent CLIs: no network.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, bareEnv, cli, makeRuntime } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple'; const ORIGIN = 'http://localhost:7878'; const TOKEN = 'test-token-provider-check-0123456789abcd';
const END = Math.floor(Date.now() / 1000) + 5 * 24 * 3600;
let t; let env; let srv; let port; let c; let ai; let asked = []; let aiStatus = 200; let bin;
const auth = new SoftAuthenticator({ origin: ORIGIN });
const overrides = () => ({ providers: { ai: { ollama: { baseUrl: `http://127.0.0.1:${ai.address().port}` }, anthropic: { baseUrl: `http://127.0.0.1:${ai.address().port}` } } }, security: { web: { allowInProcessDecisions: true } } });
const script = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\necho "$@" >> ${join(t.dir, `${name}.calls`)}\n${body}\n`, { mode: 0o755 });
const check = (client = c) => client.post('/api/v1/providers/check', {}, 'provider-check');
const list = async () => Object.fromEntries((await c.call('/api/v1/providers')).json.map((p) => [p.id, p]));

before(async () => {
  t = tempDir('bs-provider-check-'); bin = join(t.dir, 'bin'); mkdirSync(bin);
  ai = createServer((q, r) => { asked.push(`${q.method} ${q.url}`); r.statusCode = aiStatus; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(aiStatus === 200 ? { data: [{ id: 'm-1' }], models: [{ name: 'm-1' }] } : { error: { message: `bad key sk-ant-${'a'.repeat(24)}` } })); });
  await new Promise((ok) => ai.listen(0, '127.0.0.1', ok));
  env = bareEnv(t.dir, { ANTHROPIC_API_KEY: 'synthetic-key-0123456789', OLLAMA_HOST: `http://127.0.0.1:${ai.address().port}`, PATH: `${bin}:/usr/bin:/bin` });
  script('claude', 'case "$1" in --version) echo "9.9.9 (Claude Code)";; auth) echo \'{"loggedIn":false}\';; esac');
  script('codex', 'case "$1" in --version) echo "codex-cli 9.9.9";; login) echo "Logged in using ChatGPT";; esac');
  mkdirSync(env.CODEX_HOME, { recursive: true });
  writeFileSync(join(env.CODEX_HOME, 'auth.json'), JSON.stringify({ tokens: { access_token: `h.${Buffer.from(JSON.stringify({ exp: END })).toString('base64url')}.s`, refresh_token: 'SYNTHETIC-REFRESH' } }));
  await makeRuntime(t.dir, env, overrides()).orchestrator.init({ mode: 'PROJECT_MODE' });
  setApproverPassphrase(env, PASS);
  srv = createApiServer({ root: t.dir, env, token: TOKEN, overrides: overrides(), web: { origins: [ORIGIN], persistSessions: false } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); port = srv.address().port;
  c = new WebClient({ port, origin: ORIGIN });
  const { code } = createEnrollmentCode(env);
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  assert.equal((await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'x', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth')).status, 200);
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ai.closeAllConnections?.(); await new Promise((r) => ai.close(r)); t.cleanup(); });

test('reading the page checks nothing; "Check now" does, and the page then shows each answer', async () => {
  asked = [];
  const before = await list();
  assert.deepEqual([before.codex.availability, before.codex.login, before.codex.limitations], ['UNKNOWN', null, ['Not checked yet.']]);
  assert.deepEqual(asked, []);
  const [a, b] = await Promise.all([check(), check()]);
  assert.equal(a.status, 200, a.text); assert.deepEqual(b.json, a.json, 'two requests at once share one check');
  const got = Object.fromEntries(a.json.providers.map((p) => [p.id, p.status]));
  assert.deepEqual([got.anthropic, got.ollama, got.openai, got['claude-code'], got.codex], ['HEALTHY', 'HEALTHY', 'NOT_CONFIGURED', 'NOT_AUTHENTICATED', 'AVAILABLE']);
  assert.ok(asked.length > 0 && asked.every((x) => x.startsWith('GET ')), 'only lists of models are asked: no prompt');
  const p = await list();
  assert.deepEqual([p.codex.availability, p.codex.auth, p.codex.version, p.codex.limitations], ['AVAILABLE', 'AUTHENTICATED', 'codex-cli 9.9.9', []]);
  assert.deepEqual(p.codex.login, { endsAt: new Date(END * 1000).toISOString(), command: 'codex login' });
  assert.deepEqual([p['claude-code'].auth, p['claude-code'].login], ['NOT_AUTHENTICATED', null]);
  assert.match(p['claude-code'].limitations[0], /^The last check says: claude-code is not authenticated/);
  assert.ok(p.codex.checkedAt && p.openai.availability === 'NOT_CONFIGURED' && p.openai.limitations.length === 0);
  const audits = makeRuntime(t.dir, env).audit.read({ type: 'web.providers.checked' });
  assert.equal(audits.length, 1); assert.equal(audits[0].data.results.codex, 'AVAILABLE');
});

test('a service that refuses is shown as unavailable, never as available, and its message without a key', async () => {
  aiStatus = 401;
  try {
    assert.equal((await check()).json.providers.find((p) => p.id === 'anthropic').status, 'UNHEALTHY');
    const p = await list();
    assert.deepEqual([p.anthropic.availability, p.anthropic.auth], ['UNAVAILABLE', 'UNKNOWN']);
    assert.match(p.anthropic.limitations[0], /^The last check says: /);
    const settings = (await c.call('/api/v1/providers/settings')).json.providers;
    assert.equal(settings.find((x) => x.id === 'anthropic').authenticated, false);
    assert.equal(settings.find((x) => x.id === 'ollama').detected, false);
    assert.ok(!JSON.stringify([p, settings]).includes('sk-ant-a'));
  } finally { aiStatus = 200; }
});

test('a check looks now: a person who just signed in sees it at once', async () => {
  script('claude', 'case "$1" in --version) echo "9.9.9 (Claude Code)";; auth) echo \'{"loggedIn":true,"authMethod":"x"}\';; esac');
  await check();
  assert.equal((await list())['claude-code'].auth, 'AUTHENTICATED');
  script('codex', 'exit 1');
  await check();
  const p = await list();
  assert.deepEqual([p.codex.availability, p.codex.login], ['UNAVAILABLE', null]);
});

test('refused to the read-only token and with another intent; the terminal makes the same check', async () => {
  const bearer = await fetch(`http://127.0.0.1:${port}/api/v1/providers/check`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-kelvyron-intent': 'provider-check', origin: ORIGIN }, body: '{}' });
  assert.equal(bearer.status, 401);
  assert.equal((await c.post('/api/v1/providers/check', {}, 'mission')).status, 403);
  script('codex', 'case "$1" in --version) echo "codex-cli 8.8.8";; login) echo "Logged in using ChatGPT";; esac');
  const r = cli(['provider', 'check', '--json'], { cwd: t.dir, env });
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).providers.find((x) => x.id === 'codex').status, 'AVAILABLE');
  assert.equal((await list()).codex.version, 'codex-cli 8.8.8');
});
