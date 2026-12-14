// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Usage endpoint and provider configuration from the web UI (cycle 2.15, runtime/api/usage.mjs,
// provider-settings.mjs, security/provider-secrets.mjs). A software authenticator confirms each
// change. The key used here is a fake value: the tests check it never appears in any API response,
// audit record, server log or config file, and that it reaches only the AI providers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, chmodSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { bindingChallenge } from '../../runtime/security/web-binding.mjs';
import { secretsDir } from '../../runtime/security/provider-secrets.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
// Phase 7: these tests check the passkey step-up of every decision, so the decision window
// (security.web.decisionWindowMinutes, default 15) is off here; it is tested in web-decision-window.test.mjs.
const IN_PROCESS = { security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } } };
const ORIGIN = 'http://localhost:7879';
const TOKEN = 'test-token-usage-0123456789abcdefghijklm';
// Shaped like no real provider key so the generic patterns do not mask a leak in the assertions.
const SECRET = 'zzTESTKEYzz0123456789abcdefWXYZ';
const SECRET2 = 'yyOTHERKEYyy9876543210fedcbaQRST';
let ws; let env; let srv; let port; let now = Date.now();
const logs = [];
const clock = () => now;
const rt = () => makeRuntime(ws.dir, env);
const auth = new SoftAuthenticator({ rpId: 'localhost', origin: ORIGIN });
const client = (o = {}) => new WebClient({ port, origin: ORIGIN, ...o });
const resetLimiter = () => { const l = srv.bootstrapWeb.limiter; l.failures = []; l.attempts = []; l.lockedUntil = 0; };
const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex');
const keyChange = (provider, value) => ({ type: 'SET_KEY', provider, valueSha256: sha(value), length: value.length, last4: value.length >= 20 ? value.slice(-4) : null });
const seen = []; // every response body, checked for the key at the end

async function signedIn(e = env, p = port) {
  const c = new WebClient({ port: p, origin: ORIGIN });
  resetLimiter();
  const o = await c.post('/api/v1/auth/login/options', {}, 'auth');
  assert.equal(o.status, 200, o.text);
  const r = await c.post('/api/v1/auth/login', { loginId: o.json.loginId, credential: auth.get({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(r.status, 200, r.text);
  return c;
}
async function prepare(c, change) { const r = await c.post('/api/v1/providers/config/options', { change }, 'provider-config'); seen.push(r.text); return r; }
async function confirm(c, change, { value, sign, stepUpId, o } = {}) {
  o ??= await prepare(c, change);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.publicKey.challenge, bindingChallenge(o.json.binding));
  const assertion = auth.get({ challenge: sign ?? o.json.publicKey.challenge });
  const r = await c.post('/api/v1/providers/config', { change, ...(value !== undefined ? { value } : {}), stepUpId: stepUpId ?? o.json.stepUpId, assertion }, 'provider-config');
  seen.push(r.text);
  return { o, r };
}
const view = async (c = client({ token: TOKEN })) => { const r = await c.call('/api/v1/providers/settings'); seen.push(r.text); assert.equal(r.status, 200, r.text); return r.json; };
const slot = (v, id) => v.providers.find((p) => p.id === id);

before(async () => {
  ws = tempDir('bs-usage-');
  env = bareEnv(ws.dir, { BOOTSTRAP_STORAGE: process.env.BOOTSTRAP_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# usage fixture\n' });
  assert.equal(cli(['init', '--name', 'usage-fixture', '--objective', 'measure'], { cwd: ws.dir, env }).code, 0);
  setApproverPassphrase(env, PASS);
  // Cycle 2.16: in-process provider changes are opt-in (security.web.allowInProcessDecisions).
  srv = createApiServer({ root: ws.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] }, log: (l) => logs.push(l), overrides: IN_PROCESS });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('usage: totals per provider, day, task, mission, model and project; null when not reported; read-only', async () => {
  const r = rt();
  const task = r.tasks.create({ title: 'Measure the thing', type: 'implementation', objective: 'x', acceptanceCriteria: ['done'] });
  // An agent run reporting tokens, cache tokens and a provider cost; one reporting tokens only; one AI
  // call with configured pricing (estimate); one call that reported nothing.
  r.resources.record({ kind: 'agent', provider: 'claude-code', model: 'provider-default', taskId: task.id, missionId: 'msn-a1', purpose: 'task', usage: { reported: true, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 5000, cacheWriteTokens: 300, costUsdReportedByProvider: 0.42 }, pricing: null, durationMs: 10, outcome: 'success' });
  r.resources.record({ kind: 'agent', provider: 'codex', model: 'provider-default', taskId: task.id, missionId: 'msn-b2', purpose: 'task', usage: { reported: true, inputTokens: 700, outputTokens: 50, cachedInputTokens: 100 }, pricing: null, durationMs: 10, outcome: 'success' });
  r.resources.record({ provider: 'anthropic', model: 'm-1', purpose: 'plan', usage: { reported: true, inputTokens: 1_000_000, outputTokens: 100_000 }, pricing: { inputPerMTokUsd: 3, outputPerMTokUsd: 15 }, durationMs: 10, outcome: 'success' });
  r.resources.record({ provider: 'ollama', model: 'llama', purpose: 'plan', usage: { reported: false }, pricing: null, durationMs: 10, outcome: 'error' });

  const c = client({ token: TOKEN });
  const byProvider = await c.call('/api/v1/usage?groupBy=provider');
  assert.equal(byProvider.status, 200, byProvider.text);
  const t = byProvider.json.totals;
  assert.equal(t.calls, 4); assert.equal(t.failures, 1); assert.equal(t.usageReportedCalls, 3); assert.equal(t.usageUnreportedCalls, 1);
  assert.equal(t.inputTokens, 1_001_700); assert.equal(t.outputTokens, 100_250); assert.equal(t.cacheReadTokens, 5100); assert.equal(t.cacheWriteTokens, 300);
  assert.equal(t.reportedCostUsd, 0.42); assert.equal(t.reportedCostCalls, 1);
  assert.equal(t.estimatedCostUsd, 4.5); assert.equal(t.estimatedCostCalls, 1);
  const g = Object.fromEntries(byProvider.json.groups.map((x) => [x.key, x]));
  // Not reported stays null: never zero, never derived.
  assert.equal(g.ollama.inputTokens, null); assert.equal(g.ollama.reportedCostUsd, null); assert.equal(g.ollama.estimatedCostUsd, null);
  assert.equal(g.codex.reportedCostUsd, null); assert.equal(g.codex.cacheWriteTokens, null); assert.equal(g.codex.cacheReadTokens, 100);
  assert.equal(g['claude-code'].reportedCostUsd, 0.42); assert.equal(g['claude-code'].estimatedCostUsd, null);
  assert.equal(byProvider.json.currency, 'USD'); assert.ok(byProvider.json.notes.length >= 3);

  const day = (await c.call('/api/v1/usage')).json;
  assert.equal(day.groupBy, 'day'); assert.equal(day.groups.length, 1); assert.equal(day.groups[0].key, new Date().toISOString().slice(0, 10));
  const byTask = (await c.call('/api/v1/usage?groupBy=task')).json;
  const tg = byTask.groups.find((x) => x.key === task.id);
  assert.equal(tg.label, 'Measure the thing'); assert.equal(tg.calls, 2);
  assert.equal(byTask.groups.find((x) => x.key === null).calls, 2);
  const byMission = (await c.call('/api/v1/usage?groupBy=mission')).json;
  assert.deepEqual(byMission.groups.filter((x) => x.key).map((x) => x.key).sort(), ['msn-a1', 'msn-b2']);
  assert.equal((await c.call('/api/v1/usage?groupBy=project')).json.groups.length, 1);
  assert.equal((await c.call('/api/v1/usage?groupBy=model')).json.groups.length, 3);

  // An old range has nothing (totals stay null, not zero, for tokens and money).
  const old = (await c.call('/api/v1/usage?from=2020-01-01&to=2020-01-31')).json;
  assert.equal(old.totals.calls, 0); assert.equal(old.totals.inputTokens, null); assert.equal(old.totals.reportedCostUsd, null);
  // Validation: fixed messages, nothing echoed.
  for (const q of ['groupBy=secret', 'from=2024-02-30', 'from=yesterday', 'from=2025-02-01&to=2025-01-01', 'from=2020-01-01&to=2022-01-01', 'evil=1', 'groupBy=day&groupBy=task']) {
    const bad = await c.call(`/api/v1/usage?${q}`);
    assert.equal(bad.status, 400, q); assert.equal(bad.json.error.code, 'VALIDATION');
  }
  // Read-only and authenticated like every read.
  assert.equal((await client().call('/api/v1/usage')).status, 401);
  assert.equal((await c.call('/api/v1/usage', { method: 'POST' })).status, 405);
});

test('provider settings: readable with the bearer token, not writable before a passkey is enrolled; no key exposed', async () => {
  const v = await view();
  assert.equal(v.writable, false); assert.match(v.notWritableReason, /passkey/);
  assert.equal(slot(v, 'anthropic').key.stored, false); assert.equal(slot(v, 'anthropic').key.source, 'none');
  assert.equal(slot(v, 'anthropic').method, 'none'); assert.equal(slot(v, 'ollama').method, 'local (no key)');
  assert.equal(slot(v, 'claude-code').key, null); assert.match(slot(v, 'claude-code').method, /CLI login/);
  const paths = v.settings.map((s) => s.path);
  for (const p of ['providers.ai.order', 'providers.agents.default', 'resources.maxConcurrency', 'resources.budgetUsd', 'providers.ai.ollama.baseUrl', 'providers.agents.claude-code.model', 'providers.agents.claude-code.maxBudgetUsd']) assert.ok(paths.includes(p), p);
  // Security-relevant settings are never offered.
  assert.ok(!paths.some((p) => /security|sandbox|bwrap|approver|command|apiKeyEnv|anthropic\.baseUrl/.test(p)), paths.join(','));
  // codex reports no cost: no per-mission budget for it.
  assert.ok(!paths.includes('providers.agents.codex.maxBudgetUsd'));
  // Enroll the passkey used by the rest of the file.
  const c = client(); resetLimiter();
  const { code } = createEnrollmentCode(env, { now });
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const e = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'k', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(e.status, 200, e.text);
  assert.equal((await view()).writable, true);
});

test('setting a key: session, CSRF, intent and a passkey per change; stored 0600 outside the project; write-only', async () => {
  const c = await signedIn();
  const change = keyChange('anthropic', SECRET);
  // The bearer token never writes, and the browser checks apply.
  assert.equal((await client({ token: TOKEN }).post('/api/v1/providers/config/options', { change }, 'provider-config')).status, 401);
  assert.equal((await c.post('/api/v1/providers/config/options', { change }, 'provider-config', { csrf: false })).status, 403);
  assert.equal((await c.post('/api/v1/providers/config/options', { change }, 'mission')).json.error.code, 'INTENT_REQUIRED');
  assert.equal((await c.post('/api/v1/providers/config/options', { change }, 'provider-config', { headers: { Origin: 'http://localhost:9999' } })).json.error.code, 'ORIGIN_REFUSED');

  const { o, r } = await confirm(c, change, { value: SECRET });
  assert.equal(r.status, 200, r.text);
  // What the passkey signed: provider, variable, digest, length and last 4; never the key.
  assert.deepEqual(o.json.binding.change, { type: 'SET_KEY', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY', valueSha256: sha(SECRET), length: SECRET.length, last4: 'WXYZ' });
  assert.equal(o.json.binding.kind, 'bootstrap.web.provider-config');
  const k = slot(r.json, 'anthropic').key;
  assert.deepEqual({ stored: k.stored, last4: k.last4, source: k.source, variable: k.variable }, { stored: true, last4: 'WXYZ', source: 'store', variable: 'ANTHROPIC_API_KEY' });
  assert.ok(!Number.isNaN(Date.parse(k.updatedAt)));
  assert.equal(slot(r.json, 'anthropic').method, 'API key (stored from the web UI)');

  // Stored under BOOTSTRAP_HOME, 0600 in a 0700 directory; not in the project, not in any config file.
  const file = join(secretsDir(env), 'providers.json');
  assert.equal(statSync(file).mode & 0o777, 0o600); assert.equal(statSync(secretsDir(env)).mode & 0o777, 0o700);
  // Cycle 2.16 (behaviour change): the key is encrypted at rest under a keyring-held key (fake
  // secret-tool in tests), so the file no longer contains it.
  assert.ok(!readFileSync(file, 'utf8').includes(SECRET));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).secrets.anthropic.protection, 'keyring');
  assert.equal(k.protection, 'keyring');
  assert.ok(!existsSync(join(env.BOOTSTRAP_HOME, 'config.json')) || !readFileSync(join(env.BOOTSTRAP_HOME, 'config.json'), 'utf8').includes(SECRET));
  // The key reaches the AI provider only: not rt.env, not the agent CLI environment.
  const r2 = rt();
  assert.equal(r2.aiProviders.get('anthropic').isConfigured(), true);
  assert.notEqual(r2.env.ANTHROPIC_API_KEY, SECRET);
  assert.notEqual(r2.agentProviders.get('claude-code').env.ANTHROPIC_API_KEY, SECRET);
  // The audit names the change, never the value.
  const auditText = readFileSync(r2.paths.audit, 'utf8');
  assert.match(auditText, /web\.provider\.key\.set/);
});

test('a key change refuses a reused, foreign, expired or mismatched confirmation, and wrong input', async () => {
  const c = await signedIn();
  const other = await signedIn();
  const change = keyChange('openai', SECRET2);
  const ok = await prepare(c, change);
  // Another session cannot use this step-up.
  const foreign = await confirm(other, change, { value: SECRET2, o: ok });
  assert.equal(foreign.r.status, 401); assert.equal(foreign.r.json.error.code, 'STEP_UP_REQUIRED');
  // ...and it is now spent for its own session too (single use).
  const reused = await confirm(c, change, { value: SECRET2, o: ok });
  assert.equal(reused.r.status, 401);
  // A different key than the confirmed digest.
  const wrong = await confirm(c, change, { value: SECRET });
  assert.equal(wrong.r.status, 409); assert.equal(wrong.r.json.error.code, 'BINDING_CHANGED');
  // A different change than the confirmed one (provider swapped after confirmation).
  const o2 = await prepare(c, change);
  const swapped = await c.post('/api/v1/providers/config', { change: keyChange('gemini', SECRET2), value: SECRET2, stepUpId: o2.json.stepUpId, assertion: auth.get({ challenge: o2.json.publicKey.challenge }) }, 'provider-config');
  seen.push(swapped.text);
  assert.equal(swapped.status, 409);
  // A passkey signature over something else.
  const badSig = await confirm(c, change, { value: SECRET2, sign: Buffer.alloc(32, 7).toString('base64url') });
  assert.equal(badSig.r.status, 401); assert.equal(badSig.r.json.error.code, 'STEP_UP_REFUSED');
  // Expired.
  const o3 = await prepare(c, change);
  now += 3 * 60 * 1000;
  const late = await confirm(c, change, { value: SECRET2, o: o3 });
  assert.equal(late.r.status, 401);
  now -= 3 * 60 * 1000;
  assert.equal(slot(await view(), 'openai').key.stored, false, 'nothing was stored');
  // Validation: messages never echo the value.
  const bads = [
    { type: 'SET_KEY', provider: 'nope', valueSha256: sha(SECRET2), length: SECRET2.length, last4: 'QRST' },
    { type: 'SET_KEY', provider: 'openai', valueSha256: 'xyz', length: SECRET2.length, last4: 'QRST' },
    { type: 'SET_KEY', provider: 'openai', valueSha256: sha(SECRET2), length: 3, last4: null },
    { type: 'SET_KEY', provider: 'openai', valueSha256: sha('short-key'), length: 9, last4: 'tkey' },
    { type: 'WIPE' },
  ];
  for (const b of bads) { const r = await prepare(c, b); assert.equal(r.status, 422, JSON.stringify(b)); }
  // Invalid characters in the key itself are refused at confirmation without echoing it.
  const spaced = 'has space in key 0123456789';
  const sp = await confirm(c, keyChange('openai', spaced), { value: spaced });
  assert.equal(sp.r.status, 422); assert.ok(!sp.r.text.includes(spaced));
  const big = await c.post('/api/v1/providers/config/options', { change: { type: 'SET_KEY', pad: 'x'.repeat(20000) } }, 'provider-config');
  assert.equal(big.status, 413);
});

test('settings: closed list, validated, written to the global config (0600), never to the project; security keys refused', async () => {
  const c = await signedIn();
  const projectCfg = join(rt().paths.config);
  const projectBefore = existsSync(projectCfg) ? readFileSync(projectCfg, 'utf8') : null;
  const values = { 'providers.ai.order': ['ollama', 'anthropic'], 'resources.maxConcurrency': 3, 'resources.budgetUsd': 5, 'providers.agents.claude-code.maxBudgetUsd': 0.5, 'providers.agents.claude-code.model': 'sonnet', 'providers.ai.ollama.baseUrl': 'http://localhost:11500/' };
  const { o, r } = await confirm(c, { type: 'SETTINGS', values });
  assert.equal(r.status, 200, r.text);
  assert.equal(o.json.binding.change.values['providers.ai.ollama.baseUrl'], 'http://localhost:11500', 'normalized before signing');
  const g = JSON.parse(readFileSync(join(env.BOOTSTRAP_HOME, 'config.json'), 'utf8'));
  assert.deepEqual(g.providers.ai.order, ['ollama', 'anthropic']); assert.equal(g.resources.maxConcurrency, 3); assert.equal(g.resources.budgetUsd, 5);
  assert.equal(g.providers.agents['claude-code'].maxBudgetUsd, 0.5); assert.equal(g.providers.agents['claude-code'].model, 'sonnet');
  assert.equal(statSync(join(env.BOOTSTRAP_HOME, 'config.json')).mode & 0o777, 0o600);
  assert.equal(existsSync(projectCfg) ? readFileSync(projectCfg, 'utf8') : null, projectBefore, 'project config untouched');
  const fresh = rt().config;
  assert.equal(fresh.resources.maxConcurrency, 3); assert.equal(fresh.providers.ai.ollama.baseUrl, 'http://localhost:11500');
  const v = await view();
  assert.equal(v.settings.find((s) => s.path === 'resources.budgetUsd').value, 5);
  // Back to the default for the model (null removes the key).
  assert.equal((await confirm(c, { type: 'SETTINGS', values: { 'providers.agents.claude-code.model': null } })).r.status, 200);
  assert.equal(JSON.parse(readFileSync(join(env.BOOTSTRAP_HOME, 'config.json'), 'utf8')).providers.agents['claude-code'].model, undefined);

  for (const bad of [
    { 'security.agentSandbox': 'off' }, { 'security.approver.mode': 'in-process' }, { 'security.bwrapPath': '/tmp/x' },
    { 'providers.agents.claude-code.command': '/bin/sh' }, { 'providers.ai.anthropic.baseUrl': 'https://evil.example' }, { 'providers.ai.anthropic.apiKeyEnv': 'HOME' },
    { 'resources.maxConcurrency': 99 }, { 'resources.maxConcurrency': 2.5 }, { 'providers.ai.order': ['anthropic', 'anthropic'] }, { 'providers.ai.order': ['evil'] },
    { 'providers.ai.ollama.baseUrl': 'http://192.168.1.5:11434' }, { 'providers.ai.ollama.baseUrl': 'http://user:pw@localhost:1' },
    { 'providers.agents.claude-code.model': 'a b' }, { 'resources.budgetUsd': -1 }, { 'providers.agents.default': 'nope' },
  ]) {
    const res = await prepare(c, { type: 'SETTINGS', values: bad });
    assert.equal(res.status, 422, `${JSON.stringify(bad)} -> ${res.text}`);
  }
  const g2 = readFileSync(join(env.BOOTSTRAP_HOME, 'config.json'), 'utf8');
  assert.ok(!/agentSandbox|bwrapPath|evil/.test(g2));
});

test('usage budgets and alerts follow the configured caps (estimate for the project, reported per mission)', async () => {
  // budgetUsd is 5 (estimated all-time 4.5 = 90%: warning); claude-code cap 0.5 per mission (0.42 = 84%: warning).
  const u = (await client({ token: TOKEN }).call('/api/v1/usage')).json;
  const project = u.budgets.find((b) => b.scope === 'project');
  assert.deepEqual({ cap: project.capUsd, actual: project.actualUsd, basis: project.basis, level: project.level }, { cap: 5, actual: 4.5, basis: 'estimated', level: 'warning' });
  const mission = u.budgets.find((b) => b.scope === 'mission' && b.subject === 'claude-code');
  assert.deepEqual({ cap: mission.capUsd, actual: mission.actualUsd, basis: mission.basis, level: mission.level }, { cap: 0.5, actual: 0.42, basis: 'reported', level: 'warning' });
  assert.ok(u.alerts.some((a) => a.scope === 'project' && a.level === 'warning'));
  assert.ok(u.alerts.some((a) => a.scope === 'mission' && a.subject === 'msn-a1'));
  // The enforced budget is the one the runtime checks.
  assert.equal(rt().resources.checkBudget().budget, 5);
});

test('removing a key; an environment variable takes precedence; an unsafe store file is refused', async () => {
  const c = await signedIn();
  const { o, r } = await confirm(c, { type: 'REMOVE_KEY', provider: 'anthropic' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(o.json.binding.change, { type: 'REMOVE_KEY', provider: 'anthropic', variable: 'ANTHROPIC_API_KEY' });
  assert.equal(slot(r.json, 'anthropic').key.stored, false);
  assert.equal(rt().aiProviders.get('anthropic').isConfigured(), false);
  assert.match(readFileSync(rt().paths.audit, 'utf8'), /web\.provider\.key\.removed/);

  // Store a key again, then check the environment wins.
  assert.equal((await confirm(c, keyChange('gemini', SECRET2), { value: SECRET2 })).r.status, 200);
  const envWins = makeRuntime(ws.dir, { ...env, GEMINI_API_KEY: 'from-the-environment-0000' });
  assert.equal(envWins.aiProviders.get('gemini').key(), 'from-the-environment-0000');
  assert.equal(rt().aiProviders.get('gemini').key(), SECRET2);

  // Group or other permissions on the store: refused and ignored, with a runtime warning.
  const file = join(secretsDir(env), 'providers.json');
  chmodSync(file, 0o644);
  try {
    const r3 = rt();
    assert.equal(r3.aiProviders.get('gemini').isConfigured(), false);
    assert.ok(r3.configWarnings.some((w) => /provider keys stored from the web UI are ignored/.test(w)));
    assert.match((await view()).storeError, /0600/);
  } finally { chmodSync(file, 0o600); }
});

test('AGENT_FIRST and a server running inside an agent session refuse provider changes', async () => {
  for (const [opts, code] of [[{ overrides: { ...IN_PROCESS, interaction: 'AGENT_FIRST' } }, 'AGENT_FIRST'], [{ env: { ...env, CLAUDECODE: '1' }, overrides: IN_PROCESS }, 'AGENT_SESSION']]) {
    const s2 = createApiServer({ root: ws.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] }, ...opts });
    await new Promise((r) => s2.listen(0, '127.0.0.1', r));
    try {
      const p2 = s2.address().port;
      const c = new WebClient({ port: p2, origin: ORIGIN });
      s2.bootstrapWeb.limiter.failures = [];
      const lo = await c.post('/api/v1/auth/login/options', {}, 'auth');
      // Cycle 2.16: a new server process opens the sealed passkey store with the approver passphrase.
      const li = await c.post('/api/v1/auth/login', { loginId: lo.json.loginId, passphrase: PASS, credential: auth.get({ challenge: lo.json.publicKey.challenge }) }, 'auth');
      assert.equal(li.status, 200, li.text);
      const r = await c.post('/api/v1/providers/config/options', { change: keyChange('openai', SECRET2) }, 'provider-config');
      seen.push(r.text);
      assert.equal(r.json.error.code, code, r.text);
      const v = await new WebClient({ port: p2, token: TOKEN }).call('/api/v1/providers/settings');
      assert.equal(v.json.writable, false);
    } finally { s2.closeAllConnections?.(); await new Promise((r) => s2.close(r)); }
  }
});

test('the key never appears in any API response, audit record, server log, config or state file', () => {
  for (const body of seen) { assert.ok(!body.includes(SECRET), 'response leaked the key'); assert.ok(!body.includes(SECRET2), 'response leaked the key'); }
  for (const l of logs) { assert.ok(!l.includes(SECRET) && !l.includes(SECRET2), 'log leaked the key'); }
  const r = rt();
  const files = [r.paths.audit, join(env.BOOTSTRAP_HOME, 'config.json')];
  const walk = (d) => { if (!existsSync(d)) return; for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
  walk(r.paths.base); walk(r.paths.protectedBase); walk(join(env.BOOTSTRAP_HOME, 'web')); walk(ws.dir);
  assert.ok(files.length > 5, 'the scan covers the state, audit and web store files');
  for (const f of files) {
    if (!existsSync(f) || statSync(f).size > 8 * 1024 * 1024) continue;
    const text = readFileSync(f, 'utf8');
    assert.ok(!text.includes(SECRET) && !text.includes(SECRET2), `${f} contains the key`);
  }
});
