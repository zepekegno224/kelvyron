// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Project settings from the web UI (GET /settings, POST /settings/options, POST /settings): a closed
// list of settings and the agent roles, changed by a signed-in person with a passkey over the exact
// change. Disposable homes, a software authenticator, synthetic secrets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tempDir, scriptedEnv, makeRuntime } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'synthetic passphrase for a disposable test';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-project-settings-0123456789ab';
const IN_PROCESS = { security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } } };
let t; let env; let srv; let port; let c; let auth;
const rt = () => makeRuntime(t.dir, env);
const projectFile = () => JSON.parse(readFileSync(rt().paths.config, 'utf8'));

async function change(ch, { tamper } = {}) {
  const o = await c.post('/api/v1/settings/options', { change: ch }, 'settings');
  if (o.status !== 200) return o;
  const assertion = auth.get({ challenge: o.json.publicKey.challenge });
  return c.post('/api/v1/settings', { change: tamper ?? ch, stepUpId: o.json.stepUpId, assertion }, 'settings');
}

before(async () => {
  t = tempDir('bs-web-settings-');
  env = scriptedEnv(t.dir, []);
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  setApproverPassphrase(env, PASS);
  srv = createApiServer({ root: t.dir, env, token: TOKEN, web: { origins: [ORIGIN], persistSessions: false }, overrides: IN_PROCESS });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  port = srv.address().port;
  c = new WebClient({ port, origin: ORIGIN });
  auth = new SoftAuthenticator({ origin: ORIGIN });
  const { code } = createEnrollmentCode(env);
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'x', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); t.cleanup(); });

test('read: the editable settings with their values, the agents, writable; offered in the capabilities', async () => {
  assert.equal((await c.call('/api/v1/runtime/status')).json.capabilities.projectSettings, true);
  const bearer = new WebClient({ port, origin: ORIGIN, token: TOKEN });
  const r = await bearer.call('/api/v1/settings');
  assert.equal(r.status, 200, r.text);
  const paths = r.json.settings.map((s) => s.path);
  assert.deepEqual(paths, ['mode', 'language', 'resources.maxRetries', 'resources.taskTimeoutMs', 'deliverables.export.organization', 'deliverables.export.accentColor', 'deliverables.export.language', 'deliverables.export.evidence']);
  assert.ok(!paths.some((p) => p.startsWith('security.') || p === 'interaction' || p.endsWith('requireApproval')), 'no security or executable setting');
  assert.equal(r.json.settings.find((s) => s.path === 'mode').value, 'GENERIC_MODE');
  assert.ok(r.json.agents.length > 0);
  assert.equal(r.json.writable, true);
  assert.equal((await bearer.call('/api/v1/settings?x=1')).status, 400);
});

test('change: settings and an agent, confirmed with the passkey, written to the project config and audited', async () => {
  const agent = rt().agents.list()[0].id;
  const ch = { type: 'PROJECT_SETTINGS', values: { mode: 'STARTUP_MODE', language: 'fr', 'resources.taskTimeoutMs': 45, 'deliverables.export.organization': 'Acme Labs', 'deliverables.export.accentColor': '#1f6feb' }, agents: { [agent]: true } };
  const o = await c.post('/api/v1/settings/options', { change: ch }, 'settings');
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.binding.kind, 'bootstrap.web.provider-config');
  assert.equal(o.json.binding.change.type, 'PROJECT_SETTINGS');
  assert.deepEqual(Object.keys(o.json.binding.change.values), ['deliverables.export.accentColor', 'deliverables.export.organization', 'language', 'mode', 'resources.taskTimeoutMs']);
  const r = await c.post('/api/v1/settings', { change: ch, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'settings');
  assert.equal(r.status, 200, r.text);
  const f = projectFile();
  assert.equal(f.mode, 'STARTUP_MODE'); assert.equal(f.language, 'fr');
  assert.equal(f.resources.taskTimeoutMs, 45 * 60000);
  assert.equal(f.deliverables.export.organization, 'Acme Labs'); assert.equal(f.deliverables.export.accentColor, '#1F6FEB');
  assert.equal(r.json.settings.find((s) => s.path === 'resources.taskTimeoutMs').value, 45);
  assert.equal(r.json.agents.find((a) => a.id === agent).on, true);
  assert.equal(rt().config.mode, 'STARTUP_MODE');
  const ev = rt().audit.read({ type: 'web.settings.changed' }).at(-1);
  assert.ok(ev && ev.data.keyRef && ev.data.paths.includes('mode'));
  assert.equal(ev.data.before.mode, 'GENERIC_MODE');
  // Turned off again.
  const off = await change({ type: 'PROJECT_SETTINGS', agents: { [agent]: false } });
  assert.equal(off.status, 200, off.text);
  assert.equal(rt().agents.agentState(agent).status, 'DISABLED');
});

test('refused: bearer token, wrong intent, settings outside the list, bad values, reused or foreign step-up, other change, unknown passkey', async () => {
  const ok = { type: 'PROJECT_SETTINGS', values: { 'resources.maxRetries': 3 } };
  const bearer = new WebClient({ port, origin: ORIGIN, token: TOKEN });
  assert.equal((await bearer.post('/api/v1/settings/options', { change: ok }, 'settings', { csrf: false })).status, 401);
  assert.equal((await c.post('/api/v1/settings/options', { change: ok }, 'provider-config')).status, 403);
  for (const values of [{ 'security.web.decisions': true }, { interaction: 'AGENT_FIRST' }, { 'deliverables.export.requireApproval': false }, { 'qualityGates.commands': ['rm -rf /'] }, { 'research.searchProvider': 'brave' }]) {
    const r = await c.post('/api/v1/settings/options', { change: { type: 'PROJECT_SETTINGS', values } }, 'settings');
    assert.equal(r.status, 422, `${Object.keys(values)[0]}: ${r.text}`);
  }
  for (const values of [{ mode: 'ROOT_MODE' }, { 'resources.maxRetries': 11 }, { 'resources.taskTimeoutMs': 0 }, { 'deliverables.export.accentColor': 'red' }, { 'deliverables.export.organization': 'a‮b' }, { mode: null }]) {
    assert.equal((await c.post('/api/v1/settings/options', { change: { type: 'PROJECT_SETTINGS', values } }, 'settings')).status, 422, JSON.stringify(values));
  }
  assert.equal((await c.post('/api/v1/settings/options', { change: { type: 'PROJECT_SETTINGS', agents: { 'no-such-agent': true } } }, 'settings')).status, 422);
  // The provider endpoint does not take a project change, and the reverse.
  assert.equal((await c.post('/api/v1/providers/config/options', { change: ok }, 'provider-config')).status, 422);
  assert.equal((await c.post('/api/v1/settings/options', { change: { type: 'SETTINGS', values: { 'resources.maxConcurrency': 2 } } }, 'settings')).status, 422);
  // Another change than the confirmed one.
  const other = await change(ok, { tamper: { type: 'PROJECT_SETTINGS', values: { 'resources.maxRetries': 0 } } });
  assert.equal(other.status, 409); assert.match(other.text, /BINDING_CHANGED/);
  // Reuse.
  const o = await c.post('/api/v1/settings/options', { change: ok }, 'settings');
  const a = auth.get({ challenge: o.json.publicKey.challenge });
  assert.equal((await c.post('/api/v1/settings', { change: ok, stepUpId: o.json.stepUpId, assertion: a }, 'settings')).status, 200);
  assert.equal((await c.post('/api/v1/settings', { change: ok, stepUpId: o.json.stepUpId, assertion: a }, 'settings')).status, 401);
  // A provider-config step-up is not a settings step-up.
  const p = await c.post('/api/v1/providers/config/options', { change: { type: 'SETTINGS', values: { 'resources.maxConcurrency': 2 } } }, 'provider-config');
  assert.equal(p.status, 200, p.text);
  assert.equal((await c.post('/api/v1/settings', { change: ok, stepUpId: p.json.stepUpId, assertion: auth.get({ challenge: p.json.publicKey.challenge }) }, 'settings')).status, 401);
  // An unknown passkey.
  const o2 = await c.post('/api/v1/settings/options', { change: ok }, 'settings');
  const stranger = new SoftAuthenticator({ origin: ORIGIN });
  stranger.create({ challenge: 'x' });
  const r = await c.post('/api/v1/settings', { change: ok, stepUpId: o2.json.stepUpId, assertion: stranger.get({ challenge: o2.json.publicKey.challenge }) }, 'settings');
  assert.equal(r.status, 401); assert.match(r.text, /STEP_UP_REFUSED/);
  assert.ok(rt().audit.read({ type: 'web.step_up.failed' }).some((e) => e.data.purpose === 'settings'));
  // Nothing outside the list was written.
  const f = projectFile();
  assert.equal(f.security, undefined); assert.equal(f.interaction, undefined);
});
