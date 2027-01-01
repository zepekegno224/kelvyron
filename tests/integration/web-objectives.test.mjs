// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Objectives started from the web UI (runtime/api/web-layer.mjs).
// - POST /objectives creates the run of an objective. With agentsDecide the person also grants the
//   autonomy mandate of the run, confirmed with the passkey (a binding holding the SHA-256 of the
//   objective and the budget) or by the open decision window; in-process mode only.
// - POST /workflow-runs/{id}/revise sends the plan and its tasks back to the author with a comment.
// - The run view shows the mandate and the deliberation.
// A software authenticator (tests/fixtures/soft-authenticator.mjs) builds real assertions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, bareEnv, cli, git, initRepo, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { bindingChallenge } from '../../runtime/security/web-binding.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-web-objectives-0123456789abcd';
const MIN = 60_000;
let ws; let env; let srv; let port; let now = Date.now();
const clock = () => now;
const rt = () => makeRuntime(ws.dir, env);
const client = () => new WebClient({ port, origin: ORIGIN });
const auth = new SoftAuthenticator({ rpId: 'localhost', origin: ORIGIN });
const OBJ = { objective: 'Write an onboarding guide for new contributors', agentsDecide: true, budgetUsd: 3 };

async function login(c) {
  const o = await c.post('/api/v1/auth/login/options', {}, 'auth');
  const r = await c.post('/api/v1/auth/login', { loginId: o.json.loginId, credential: auth.get({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(r.status, 200, r.text);
  return c;
}
const options = (c, body = OBJ) => c.post('/api/v1/objectives/options', body, 'mission');
const create = (c, body) => c.post('/api/v1/objectives', body, 'mission');
const runs = async () => (await fetch(`http://127.0.0.1:${port}/api/v1/workflow-runs`, { headers: { authorization: `Bearer ${TOKEN}` } })).json();
const mandates = () => rt().approvals.list().filter((a) => a.action === 'run.autonomy');

before(async () => {
  ws = tempDir('bs-web-objectives-');
  env = bareEnv(ws.dir, { KELVYRON_STORAGE: process.env.KELVYRON_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# objectives fixture\n' });
  assert.equal(cli(['init', '--name', 'objectives-fixture', '--objective', 'decide'], { cwd: ws.dir, env }).code, 0);
  setApproverPassphrase(env, PASS);
  // A 5-minute decision window. The autopilot is off by default here: the tests look at what the endpoints create, not at the run.
  srv = createApiServer({ root: ws.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] }, overrides: { providers: { agents: { codex: { command: process.execPath } } }, security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 5 } }, autopilot: { enabledByDefault: false } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
  const c = client();
  const { code } = createEnrollmentCode(env, { now });
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'o', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('without "let the agents decide": the run is created, no mandate, no confirmation needed', async () => {
  now += 60 * MIN;
  const c = await login(client());
  const before = mandates().length;
  const r = await create(c, { objective: 'Plan a small team offsite', agentsDecide: false });
  assert.equal(r.status, 201, r.text);
  assert.match(r.json.runId, /^run-/);
  assert.equal(r.json.workflowId, 'objective-delivery');
  assert.equal(r.json.autonomy, null);
  assert.equal(mandates().length, before);
  const item = (await runs()).items.find((x) => x.id === r.json.runId);
  assert.equal(item.objective, 'Plan a small team offsite');
  assert.equal(item.autonomy, null);
  assert.ok(rt().audit.read({ type: 'web.objective.created' }).some((e) => e.data.runId === r.json.runId && e.data.agentsDecide === false));
  // Validation, and a session is required (the bearer token never writes).
  assert.equal((await create(c, { objective: 'x', agentsDecide: false })).status, 422);
  assert.equal((await create(c, { objective: 'Plan an offsite', agentsDecide: 'yes' })).status, 422);
  assert.equal((await create(c, { ...OBJ, budgetUsd: -1 })).status, 422);
  assert.equal((await create(c, { objective: 'Plan an offsite', agentsDecide: false, language: 'de' })).status, 422, 'an unknown language is refused');
  // The interface language of the person is recorded on the run (the agents write in it when the
  // project has no language of its own).
  const fr = await create(c, { objective: 'Plan a small team offsite in French', agentsDecide: false, language: 'fr' });
  assert.equal(fr.status, 201, fr.text);
  assert.equal(rt().state.get('workflowRuns', fr.json.runId).language, 'fr');
  assert.equal(rt().state.get('workflowRuns', r.json.runId).language, undefined, 'no language sent: none recorded');
  assert.equal((await create(client(), { objective: 'Plan an offsite', agentsDecide: false })).status, 401);
  assert.equal((await options(c, { objective: 'Plan an offsite', agentsDecide: false })).status, 422, 'nothing to confirm');
});

test('with "let the agents decide" after the window closed: the passkey signs the objective and the budget; the mandate is granted', async () => {
  now += 60 * MIN;
  const c = await login(client());
  // The window opened by the sign-in (5 minutes here) is closed; the session (15 minutes idle) is not.
  now += 10 * MIN;
  assert.equal((await c.call('/api/v1/auth/status')).json.decisionWindowUntil, null);
  const o = await options(c);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.windowed, false);
  assert.equal(o.json.binding.kind, 'kelvyron.web.objective-mandate');
  assert.equal(o.json.binding.action, 'run.autonomy');
  assert.equal(o.json.binding.objective.sha256, createHash('sha256').update(OBJ.objective).digest('hex'));
  assert.equal(o.json.binding.budgetUsd, 3);
  assert.equal(o.json.publicKey.challenge, bindingChallenge(o.json.binding));
  // Without the assertion nothing is created; the step-up is then spent.
  const runsBefore = (await runs()).items.length;
  assert.equal((await create(c, { ...OBJ, stepUpId: o.json.stepUpId })).status, 422);
  assert.equal((await create(c, { ...OBJ, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) })).status, 401, 'single use');
  // Another objective than the one signed is refused.
  const o2 = await options(c);
  const changed = await create(c, { ...OBJ, objective: `${OBJ.objective} and deploy it`, stepUpId: o2.json.stepUpId, assertion: auth.get({ challenge: o2.json.publicKey.challenge }) });
  assert.equal(changed.status, 409, changed.text);
  assert.equal((await runs()).items.length, runsBefore, 'nothing was created');
  const o3 = await options(c);
  const r = await create(c, { ...OBJ, stepUpId: o3.json.stepUpId, assertion: auth.get({ challenge: o3.json.publicKey.challenge }) });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.autonomy.status, 'ACTIVE');
  const m = mandates().find((a) => a.target === `run:${r.json.runId}`);
  assert.equal(m.status, 'APPROVED');
  assert.deepEqual(m.approver, { name: m.approver.name, channel: 'web-webauthn', kind: 'human' });
  assert.match(m.reason, /Budget: \$3\./);
  const item = (await runs()).items.find((x) => x.id === r.json.runId);
  assert.equal(item.autonomy.status, 'ACTIVE');
  assert.equal(item.autonomy.approvalId, m.id);
  const entry = rt().audit.read({ type: 'web.objective.created' }).find((e) => e.data.runId === r.json.runId);
  assert.equal(entry.data.confirmedBy, 'passkey');
  assert.equal(entry.data.mandate, m.id);
  // The passkey opened the window: the next objective needs no prompt.
  const o4 = await options(c, { ...OBJ, objective: 'Draft a release checklist' });
  assert.equal(o4.json.windowed, true);
  assert.equal(o4.json.publicKey, undefined);
  const r2 = await create(c, { ...OBJ, objective: 'Draft a release checklist', stepUpId: o4.json.stepUpId });
  assert.equal(r2.status, 201, r2.text);
  assert.equal(rt().audit.read({ type: 'web.objective.created' }).find((e) => e.data.runId === r2.json.runId).data.confirmedBy, 'window');
  // Revoking the mandate shows in the run view.
  rt().approvals.revoke(m.id, { approver: { name: 'test-owner', channel: 'cli-tty', kind: 'human' }, reason: 'taking back the decisions' });
  assert.equal((await runs()).items.find((x) => x.id === r.json.runId).autonomy.status, 'REVOKED');
});

test('request changes from the web: only while the plan and its tasks wait for a decision; the pending request is withdrawn', async () => {
  now += 60 * MIN;
  const c = await login(client());
  const r = await create(c, { objective: 'Write a style guide', agentsDecide: false });
  const runId = r.json.runId;
  const revise = (id, feedback) => c.post(`/api/v1/workflow-runs/${id}/revise`, { feedback }, 'mission');
  assert.equal((await revise(runId, 'Add an FAQ please')).status, 409, 'nothing waits for a decision yet');
  // Stand in for the run reaching the gate: the gate task blocked on its pending request.
  const k = Object.fromEntries(rt().tasks.list({ workflowRunId: runId }).map((t) => [t.workflowKey, t]));
  const r0 = rt();
  const req = r0.approvals.request({ action: 'decision.approve', target: `gate:${runId}:plan-and-tasks-approval`, reason: 'test', requestedBy: 'test' });
  for (const key of ['clarify', 'plan', 'breakdown']) {
    const id = k[key].id;
    if (r0.tasks.get(id).status === 'BLOCKED') r0.tasks.unblock(id, 'test');
    r0.tasks.claim(id, { by: 'test' }); r0.tasks.transition(id, 'REVIEW', { by: 'test' });
    r0.tasks.setValidation(id, { status: 'PASS', results: [], validatedAt: new Date().toISOString() }); r0.tasks.transition(id, 'COMPLETED', { by: 'test' });
  }
  const gateId = k['plan-and-tasks-approval'].id;
  r0.tasks.unblock(gateId, 'test');
  r0.tasks.block(gateId, `awaiting approval ${req.id} (decision gate plan-and-tasks-approval)`, 'test');
  assert.equal((await revise(runId, 'x')).status, 422);
  // Tasks to redo: keys only, and only at the acceptance of the delivered work.
  assert.equal((await c.post(`/api/v1/workflow-runs/${runId}/revise`, { feedback: 'Add an FAQ please', tasks: ['Bad Key'] }, 'mission')).status, 422);
  assert.equal((await c.post(`/api/v1/workflow-runs/${runId}/revise`, { feedback: 'Add an FAQ please', tasks: [] }, 'mission')).status, 422);
  const atPlan = await c.post(`/api/v1/workflow-runs/${runId}/revise`, { feedback: 'Add an FAQ please', tasks: ['draft'] }, 'mission');
  assert.equal(atPlan.status, 422, atPlan.text);
  assert.match(atPlan.text, /apply to the delivered work/);
  assert.equal(rt().approvals.list().find((a) => a.id === req.id).status, 'PENDING');
  assert.equal((await revise('run-nope0000-deadbeef', 'Add an FAQ please')).status, 404);
  const ok = await revise(runId, 'Add an FAQ before the draft');
  assert.equal(ok.status, 202, ok.text);
  assert.equal(rt().approvals.list().find((a) => a.id === req.id).status, 'REVOKED');
  const item = (await runs()).items.find((x) => x.id === runId);
  const d = item.deliberation['plan-and-tasks-approval'];
  assert.equal(d.revisionPending, true);
  assert.equal(d.entries[0].role, 'person');
  assert.equal(d.entries[0].summary, 'Add an FAQ before the draft');
  assert.ok(rt().audit.read({ type: 'web.objective.changes_requested' }).some((e) => e.data.runId === runId));
});

test('the folder of the project: a signed-in person learns that it misses a newer version; the read-only token asks nothing', async () => {
  now += 60 * MIN;
  const path = '/api/v1/objectives/folder';
  const c = await login(client());
  const none = await c.post(path, {}, 'mission');
  assert.equal(none.status, 200, none.text);
  assert.equal(none.json.state, 'NONE');
  const hub = tempDir('bs-web-hub-');
  try {
    initRepo(hub.dir);
    git(ws.dir, 'init', '-q', '-b', 'main'); git(ws.dir, 'remote', 'add', 'origin', hub.dir);
    const [a, b] = await Promise.all([c.post(path, {}, 'mission'), c.post(path, {}, 'mission')]);
    assert.deepEqual(a.json, { state: 'BEHIND', remote: 'origin', host: null, branches: [{ name: 'main', commits: null }], command: 'git pull --no-rebase origin main', cause: null });
    assert.deepEqual(b.json, a.json);
    assert.ok(rt().audit.read({ type: 'git.remote.checked' }).some((e) => e.data.state === 'BEHIND'));
    const bearer = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-kelvyron-intent': 'mission', origin: ORIGIN }, body: '{}' });
    assert.equal(bearer.status, 401);
  } finally { hub.cleanup(); }
});

test('the login of an agent CLI that is about to end: a signed-in person is told, with the command; the read-only token is not', async () => {
  now += 60 * MIN;
  const path = '/api/v1/objectives/logins';
  const c = await login(client());
  assert.deepEqual((await c.post(path, {}, 'mission')).json, { logins: [] });
  const end = Math.floor((now + 30 * MIN) / 1000);
  mkdirSync(env.CODEX_HOME, { recursive: true });
  try {
    writeFileSync(join(env.CODEX_HOME, 'auth.json'), JSON.stringify({ tokens: { access_token: `h.${Buffer.from(JSON.stringify({ exp: end })).toString('base64url')}.s`, refresh_token: 'SYNTHETIC-REFRESH' } }));
    const r = await c.post(path, {}, 'mission');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { logins: [{ provider: 'codex', expiresAt: new Date(end * 1000).toISOString(), expired: false, command: 'codex login' }] });
    const bearer = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-kelvyron-intent': 'mission', origin: ORIGIN }, body: '{}' });
    assert.equal(bearer.status, 401);
  } finally { rmSync(env.CODEX_HOME, { recursive: true, force: true }); }
});
