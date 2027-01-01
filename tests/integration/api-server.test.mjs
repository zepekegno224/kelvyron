// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Read-only HTTP API (runtime/api/server.mjs): shapes expected by frontend/src/services/api/mappers.ts,
// authentication, DNS rebinding defense, method restrictions, secret hygiene and hostile state files.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync, readdirSync, statSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tempDir, bareEnv, cli, makeRuntime, testPaths, writeTree } from '../helpers.mjs';
import { createApiServer, startApiServer, tokenMatches, hostAllowed, CAPABILITIES } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE1234567890';
const PASSPHRASE = 'correct horse battery staple';
let ws; let env; let srv; let base; const TOKEN = 'test-token-0123456789abcdefghijklmnop';

function call(path, { method = 'GET', headers = {}, token = TOKEN, host, body, port } = {}) {
  const h = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers };
  if (host !== undefined) h.Host = host;
  return new Promise((ok, ko) => {
    const req = request({ host: '127.0.0.1', port: port ?? base, path, method, headers: h, timeout: 10000 }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch { /* not json */ } ok({ status: res.statusCode, headers: res.headers, text: data, json }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', ko);
    if (body) req.write(body);
    req.end();
  });
}

before(async () => {
  ws = tempDir('bs-api-');
  env = bareEnv(ws.dir, { ANTHROPIC_API_KEY: FAKE_KEY, KELVYRON_STORAGE: 'file' });
  writeTree(ws.dir, { 'README.md': '# api fixture\n', 'package.json': { name: 'fixture', scripts: { test: 'node --test' } } });
  assert.equal(cli(['init', '--name', 'api-fixture', '--objective', `ship it ${FAKE_KEY}`], { cwd: ws.dir, env }).code, 0);
  assert.equal(cli(['plan', `build the thing ${FAKE_KEY}`], { cwd: ws.dir, env }).code, 0);
  assert.equal(cli(['approval', 'request', 'deploy.prod', 'prod-server', '--reason', 'release <script>alert(1)</script>'], { cwd: ws.dir, env }).code, 0);
  setApproverPassphrase(env, PASSPHRASE);
  srv = createApiServer({ root: ws.dir, env, token: TOKEN });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('health is public and minimal', async () => {
  const r = await call('/api/v1/health', { token: null });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { status: 'ok' });
});

test('runtime status and session shapes', async () => {
  const s = (await call('/api/v1/runtime/status')).json;
  assert.equal(s.version, '0.1.0'); assert.equal(s.available, true);
  assert.equal(s.storage, 'file'); assert.equal(s.interactionModel, 'CLI_FIRST'); assert.equal(s.language, null, 'no project language set');
  // Converted from the read-only shape: events, web decisions and missions are offered; agent
  // questions are not supported by the runtime. taskRuns and executionCancel are offered too.
  // Behaviour change (converted): in the default in-process approver mode web decisions
  // are read-only until the separate approver identity is installed (or the risk is accepted with
  // security.web.allowInProcessDecisions).
  // Agent questions are answered through the web layer (POST /tasks/{id}/answer); without it, not at all.
  assert.deepEqual(s.capabilities, { events: true, approvalDecisions: false, missions: true, webAuth: true, agentQuestions: true, usage: true, providerConfig: true, projectSettings: true, taskRuns: true, executionCancel: true, workflowRuns: true, deliverableExport: true, deliverableApproval: false, taskReview: false, securitySelfTest: true, approverDaemonRequired: true });
  assert.deepEqual(CAPABILITIES, { events: true, approvalDecisions: true, missions: true, webAuth: true, agentQuestions: false, usage: true, providerConfig: true, projectSettings: true, taskRuns: true, executionCancel: true, workflowRuns: true, deliverableExport: true, deliverableApproval: true, taskReview: true, securitySelfTest: true });
  assert.ok(Array.isArray(s.warnings)); assert.ok(!Number.isNaN(Date.parse(s.checkedAt)));
  assert.ok(s.warnings.some((w) => /need the separate approver identity/.test(w)));
  // The bearer token is a read-only, non-human principal: it can never decide.
  assert.deepEqual((await call('/api/v1/session')).json, { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null });
});

test('projects, tasks and workflow runs shapes', async () => {
  const [p] = (await call('/api/v1/projects')).json.items;
  for (const k of ['id', 'name', 'root', 'mode', 'type', 'classificationConfidence', 'status', 'objective', 'activeWorkflowRun', 'lastActivityAt']) assert.ok(k in p, k);
  assert.equal(p.name, 'api-fixture'); assert.equal(p.status, 'ACTIVE');
  const tasks = (await call('/api/v1/tasks')).json.items;
  assert.ok(tasks.length >= 3);
  for (const t of tasks) {
    for (const k of ['id', 'title', 'objective', 'projectId', 'type', 'mode', 'status', 'priority', 'assignedAgent', 'provider', 'dependencies', 'expectedOutputs', 'acceptanceCriteria', 'workflowRunId', 'attempts', 'history', 'createdAt', 'updatedAt']) assert.ok(k in t, k);
    assert.equal(t.projectId, p.id); assert.equal(typeof t.priority.score, 'number');
    assert.ok(['DRAFT', 'READY', 'BLOCKED', 'RUNNING', 'REVIEW', 'COMPLETED', 'FAILED', 'CANCELLED'].includes(t.status));
    assert.ok(!('inputs' in t) && !('result' in t), 'only whitelisted task fields');
  }
  const [run] = (await call('/api/v1/workflow-runs')).json.items;
  assert.equal(run.id, p.activeWorkflowRun); assert.equal(run.status, 'RUNNING'); assert.equal(run.projectId, p.id);
  assert.ok(run.progress >= 0 && run.progress <= 1); assert.equal(run.currentStage, run.stages[0].key);
  for (const st of run.stages) for (const k of ['key', 'title', 'kind', 'status', 'taskIds', 'agents', 'dependsOn', 'gate']) assert.ok(k in st, k);
  assert.ok(Array.isArray(run.validation) && Array.isArray(run.blockers));
});

test('agents, providers, approvals, security report and activity shapes', async () => {
  const agents = (await call('/api/v1/agents')).json.items;
  assert.ok(agents.length > 5);
  for (const a of agents) { assert.ok(['ACTIVE', 'IDLE', 'INACTIVE'].includes(a.status)); assert.ok(Array.isArray(a.recentResults)); assert.ok(!('source' in a)); }
  const prov = (await call('/api/v1/providers')).json;
  for (const p of prov) {
    assert.ok(['ai', 'agent'].includes(p.kind));
    assert.ok(['AVAILABLE', 'UNAVAILABLE', 'NOT_CONFIGURED', 'UNKNOWN'].includes(p.availability));
    assert.notEqual(p.auth, 'AUTHENTICATED', 'never claimed without a verified check');
  }
  assert.equal(prov.find((p) => p.id === 'anthropic').availability, 'UNKNOWN', 'configured but never checked');
  const [apr] = (await call('/api/v1/approvals')).json.items;
  assert.match(apr.id, /^apr-/); assert.equal(apr.status, 'PENDING'); assert.equal(apr.class, 'SENSITIVE');
  assert.match(apr.context, /<script>/, 'untrusted text is returned as data, never interpreted');
  assert.match(apr.auditRef, /^aud-/); assert.equal(apr.decidedBy, null);
  const rep = (await call('/api/v1/security/report')).json;
  const ids = rep.capabilities.map((c) => c.id);
  for (const id of ['sandbox', 'egress-proxy', 'filesystem-isolation', 'env-allowlist', 'workspace-manifest', 'approval-broker', 'approval-identity', 'keyed-audit']) assert.ok(ids.includes(id), id);
  assert.equal(rep.capabilities.find((c) => c.id === 'sandbox').status, 'UNKNOWN');
  assert.equal(rep.capabilities.find((c) => c.id === 'approval-identity').status, 'PASS');
  const act = (await call('/api/v1/activity')).json.items;
  assert.ok(act.length > 0);
  for (const e of act) for (const k of ['id', 'type', 'category', 'severity', 'securityCritical', 'message', 'subject', 'at']) assert.ok(k in e, k);
});

test('authentication is required and wrong tokens are rejected', async () => {
  for (const token of [null, 'wrong', `${TOKEN}x`, TOKEN.slice(0, -1)]) {
    const r = await call('/api/v1/tasks', { token });
    assert.equal(r.status, 401); assert.equal(r.json.error.code, 'UNAUTHORIZED');
  }
  assert.equal((await call('/api/v1/tasks', { token: null, headers: { Authorization: TOKEN } })).status, 401, 'Bearer scheme required');
  assert.equal(tokenMatches(`Bearer ${TOKEN}`, TOKEN), true);
  assert.equal(tokenMatches(undefined, TOKEN), false);
});

test('Host header must be loopback (DNS rebinding) and foreign origins are refused', async () => {
  for (const host of ['evil.example', 'evil.example:8080', '127.0.0.1.evil.example', 'localhost.evil']) {
    const r = await call('/api/v1/tasks', { host });
    assert.ok([400, 421].includes(r.status), `${host}: ${r.status}`);
  }
  for (const host of ['localhost:5173', '127.0.0.1', '[::1]:7878']) assert.equal((await call('/api/v1/runtime/status', { host })).status, 200, host);
  assert.equal(hostAllowed('LOCALHOST:1', new Set(['localhost'])), true);
  const r = await call('/api/v1/tasks', { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal((await call('/api/v1/tasks', { headers: { Origin: 'http://localhost:5173' } })).status, 200);
  assert.equal(r.headers['access-control-allow-origin'], undefined);
});

test('read endpoints are GET and HEAD only; a bearer token never decides an approval', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const r = await call('/api/v1/tasks', { method });
    assert.equal(r.status, 405, method); assert.equal(r.headers.allow, 'GET, HEAD');
  }
  const head = await call('/api/v1/tasks', { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(head.text, '');
  // Converted from 501 APPROVAL_DECISIONS_DISABLED: decisions exist, but only for a
  // human web session with a passkey step-up; the bearer token gets 401 SESSION_REQUIRED.
  const d = await call('/api/v1/approvals/apr-abc-123/decision', { method: 'POST', headers: { 'X-Kelvyron-Intent': 'approval-decision', 'Content-Type': 'application/json' }, body: '{"decision":"APPROVE","reason":"looks fine"}' });
  assert.equal(d.status, 401); assert.equal(d.json.error.code, 'SESSION_REQUIRED');
  assert.match(d.json.error.message, /bearer token is read-only/);
  const odd = await call('/api/v1/approvals/%0Abad/decision', { method: 'POST' });
  assert.ok(!odd.text.includes('bad'), 'request text is not echoed');
  assert.equal((await call('/api/v1/approvals/apr-x/decision', { method: 'POST', token: null })).status, 401);
  // Nothing was approved.
  assert.equal((await call('/api/v1/approvals')).json.items[0].status, 'PENDING');
  assert.equal((await call('/api/v1/tasks', { headers: { 'Content-Length': '5' }, body: 'hello' })).status, 413);
  // Converted from 501: the event stream exists; without credentials it is refused.
  assert.equal((await call('/api/v1/events', { token: null })).status, 401);
  assert.equal((await call('/api/v1/nope')).status, 404);
  assert.equal((await call('/api/v1/../etc/passwd')).status, 404);
});

test('security headers and JSON-only errors', async () => {
  const r = await call('/api/v1/tasks');
  assert.match(r.headers['content-type'], /^application\/json/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.match(r.headers['content-security-policy'], /default-src 'none'/);
  const e = await call('/api/v1/nope');
  assert.match(e.headers['content-type'], /^application\/json/); assert.ok(e.json.error.code);
  const big = await call('/api/v1/tasks', { headers: { 'X-Big': 'a'.repeat(40000) } });
  assert.equal(big.status, 431);
});

test('no secret appears in any response', async () => {
  const home = env.KELVYRON_HOME;
  const keys = readdirSync(join(home, 'keys')).map((f) => readFileSync(join(home, 'keys', f), 'utf8').trim()).filter(Boolean);
  const approver = readdirSync(home).filter((f) => /approver/.test(f)).map((f) => readFileSync(join(home, f), 'utf8'));
  const secretValues = [FAKE_KEY, PASSPHRASE, TOKEN, ...keys];
  for (const raw of approver) { try { const j = JSON.parse(raw); if (j.hash) secretValues.push(j.hash); if (j.salt) secretValues.push(j.salt); } catch { /* not json */ } }
  let bodies = '';
  for (const p of ['runtime/status', 'session', 'projects', 'agents', 'tasks', 'workflow-runs', 'providers', 'approvals', 'security/report', 'activity', 'attention', 'nope']) bodies += (await call(`/api/v1/${p}`)).text;
  for (const s of secretValues) assert.ok(!bodies.includes(s), 'secret leaked');
  assert.ok(bodies.includes('[REDACTED:'), 'workspace text with a key-shaped value is redacted');
  assert.ok(!/"signature"|"mac"|"hash"|"salt"/.test(bodies), 'no signatures, macs or hashes');
});

test('token file is 0600, not printed, server binds loopback by default and refuses remote binds', async () => {
  const s = await startApiServer({ root: ws.dir, env, port: 0 });
  try {
    assert.equal(s.host, '127.0.0.1');
    assert.equal(statSync(s.tokenFile).mode & 0o777, 0o600);
    assert.equal(statSync(join(env.KELVYRON_HOME, 'api')).mode & 0o777, 0o700);
    assert.equal((await call('/api/v1/session', { port: s.port, token: readFileSync(s.tokenFile, 'utf8').trim() })).status, 200);
  } finally { await s.close(); }
  assert.equal(existsSync(s.tokenFile), false, 'token removed on shutdown');
  await assert.rejects(startApiServer({ root: ws.dir, env, host: '0.0.0.0', port: 0 }), /non-loopback/);
  const r = cli(['serve', '--host', '0.0.0.0', '--port', '0'], { cwd: ws.dir, env });
  // Since A48-07 there is no remote mode at all, not even with a flag.
  assert.equal(r.code, 2); assert.match(r.err, /local only/);
  assert.equal(cli(['serve', '--host', '0.0.0.0', '--port', '0', '--allow-remote'], { cwd: ws.dir, env }).code, 2);
  const agent = cli(['serve', '--port', '0'], { cwd: ws.dir, env: { ...env, CLAUDECODE: '1' } });
  assert.equal(agent.code, 4);
});

test('the server never writes project state', async () => {
  const p = await testPaths(ws.dir);
  const snap = () => readdirSync(p.state).filter((f) => f.endsWith('.json')).map((f) => `${f}:${readFileSync(join(p.state, f), 'utf8')}`).join('\n');
  const auditBefore = readFileSync(p.audit, 'utf8'); const before = snap();
  for (const path of ['tasks', 'workflow-runs', 'agents', 'providers', 'approvals', 'security/report', 'activity']) await call(`/api/v1/${path}`);
  assert.equal(snap(), before); assert.equal(readFileSync(p.audit, 'utf8'), auditBefore);
});

test('a FIFO or invalid JSON in place of a state file is handled without hanging or leaking details', async (t) => {
  const p = await testPaths(ws.dir);
  const file = join(p.state, 'tasks.json');
  const original = readFileSync(file);
  t.after(() => { rmSync(file, { force: true }); writeFileSync(file, original); });
  writeFileSync(file, '{"items": {broken');
  let r = await call('/api/v1/tasks');
  assert.ok(r.status >= 500 || Array.isArray(r.json?.items), `status ${r.status}`);
  if (r.status >= 500) { assert.ok(r.json.error.code); assert.ok(!/at .*\.mjs:\d+/.test(r.text), 'no stack trace'); assert.ok(!r.text.includes(env.KELVYRON_HOME), 'no home path'); }
  rmSync(file);
  const mk = spawnSync('mkfifo', [file]);
  if (mk.status !== 0) return t.skip('mkfifo unavailable');
  const started = Date.now();
  r = await call('/api/v1/tasks');
  assert.ok(Date.now() - started < 8000, 'did not block on the FIFO');
  assert.ok(r.status >= 500 || Array.isArray(r.json?.items), `status ${r.status}`);
  assert.match(r.headers['content-type'], /^application\/json/);
  assert.equal((await call('/api/v1/health', { token: null })).status, 200, 'server still responsive');
});

test('a fresh runtime still sees the pending approval after API reads', () => {
  // The API reads through the same runtime as the CLI; a fresh runtime still sees one pending approval.
  const rt = makeRuntime(ws.dir, env);
  assert.equal(rt.approvals.list({ status: 'PENDING' }).length, 1);
});

test('providers: never checked says so, and the last recorded run comes from the usage ledger (history, not a probe)', async () => {
  const rt = makeRuntime(ws.dir, env);
  const before = (await call('/api/v1/providers')).json;
  const cc0 = before.find((p) => p.id === 'claude-code');
  assert.equal(cc0.availability, 'UNKNOWN'); assert.equal(cc0.checkedAt, null);
  assert.equal(cc0.lastSuccessAt, null); assert.equal(cc0.lastFailureAt, null);
  assert.match(cc0.limitations[0], /^Not checked yet: run "kelvyron provider check"/);
  rt.resources.record({ kind: 'agent', provider: 'claude-code', model: 'provider-default', taskId: 'task-x', missionId: 'msn-1', purpose: 'test', usage: null, durationMs: 5, outcome: 'success' });
  rt.resources.record({ kind: 'agent', provider: 'claude-code', model: 'provider-default', taskId: 'task-x', missionId: 'msn-2', purpose: 'test', usage: null, durationMs: 5, outcome: 'failed' });
  rt.resources.record({ kind: 'ai', provider: 'anthropic', model: 'm', purpose: 'test', usage: null, durationMs: 5, outcome: 'success' });
  const after = (await call('/api/v1/providers')).json;
  const cc = after.find((p) => p.id === 'claude-code');
  const an = after.find((p) => p.id === 'anthropic');
  assert.ok(!Number.isNaN(Date.parse(cc.lastSuccessAt)) && !Number.isNaN(Date.parse(cc.lastFailureAt)));
  assert.ok(cc.lastFailureAt >= cc.lastSuccessAt);
  assert.ok(!Number.isNaN(Date.parse(an.lastSuccessAt))); assert.equal(an.lastFailureAt, null);
  // History never upgrades the status: still UNKNOWN and never AUTHENTICATED without a check.
  assert.equal(cc.availability, 'UNKNOWN'); assert.notEqual(an.auth, 'AUTHENTICATED');
  assert.match(cc.limitations[0], /Its last recorded call succeeded at /);
  assert.equal(after.find((p) => p.id === 'codex').lastSuccessAt, null, 'no history for an unused provider');
});
