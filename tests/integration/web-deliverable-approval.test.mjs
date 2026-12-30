// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Approving a deliverable version from the web UI (passkey over a binding that names the version and
// the SHA-256 of its content) and running the isolation self-test from the Security page.
// Disposable homes, a software authenticator, synthetic secrets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { globalAgent } from 'node:http';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { selfTestFile, readSelfTestRecord } from '../../runtime/security/isolation-self-test.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'synthetic passphrase for a disposable test';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-deliverable-approval-012345678';
const IN_PROCESS = { security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } } };
const CONTENT = { summary: 'Plan for three months.', content: '## Channels\nOne channel first.', findings: [], assumptions: [], recommendations: [], openQuestions: [], researchPlan: [] };
const bwrap = existsSync(process.env.KELVYRON_BWRAP || '/usr/bin/bwrap');
let t; let env; let srv; let port; let c; let auth;
const rt = () => makeRuntime(t.dir, env);
const save = (name) => rt().deliverables.save({ name, taskId: 'task-1', workflowRunId: null, content: CONTENT, producedBy: 'agent:codex' });
const base = (id, v) => `/api/v1/deliverables/${id}/versions/${v}/approve`;
async function approve(id, v, note, { tamper } = {}) {
  const o = await c.post(`${base(id, v)}/options`, note === undefined ? {} : { note }, 'deliverable-approval');
  if (o.status !== 200) return o;
  tamper?.();
  const assertion = auth.get({ challenge: o.json.publicKey.challenge });
  return c.post(base(id, v), { ...(note === undefined ? {} : { note }), stepUpId: o.json.stepUpId, assertion }, 'deliverable-approval');
}

before(async () => {
  t = tempDir('bs-web-dlv-approve-');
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

test('approval: offered, passkey over the exact version, recorded with the web channel and audited', async () => {
  const d = save('Launch Plan');
  const caps = (await c.call('/api/v1/runtime/status')).json.capabilities;
  assert.equal(caps.deliverableApproval, true); assert.equal(caps.securitySelfTest, true);
  const o = await c.post(`${base(d.id, 1)}/options`, { note: 'read and fine' }, 'deliverable-approval');
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.binding.kind, 'kelvyron.web.deliverable-approval');
  assert.deepEqual(o.json.binding.deliverable, { id: d.id, slug: 'launch-plan', version: 1, name: 'Launch Plan', contentSha256: d.contentHash });
  const r = await c.post(base(d.id, 1), { note: 'read and fine', stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'deliverable-approval');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.status, 'APPROVED');
  const rec = rt().deliverables.find('launch-plan');
  assert.equal(rec.status, 'APPROVED'); assert.equal(rec.approvalNote, 'read and fine');
  assert.ok(rt().audit.read({ type: 'deliverable.approved' }).some((e) => e.data.id === d.id));
  assert.ok(rt().audit.read({ type: 'web.deliverable.approved' }).some((e) => e.data.id === d.id && e.data.keyRef));
  assert.equal((await c.post(`${base(d.id, 1)}/options`, {}, 'deliverable-approval')).status, 409, 'already approved');
  // Exported without the draft mark afterwards.
  const ex = await c.post(`/api/v1/deliverables/${d.id}/versions/1/export`, { format: 'html' }, 'deliverable-export');
  assert.equal(ex.status, 201, ex.text); assert.equal(ex.json.draft, false);
});

test('approval refused: bearer token, wrong intent, no or reused or foreign step-up, other note, changed content, wrong passkey', async () => {
  const d = save('Other Plan');
  const bearer = new WebClient({ port, origin: ORIGIN, token: TOKEN });
  assert.equal((await bearer.post(`${base(d.id, 1)}/options`, {}, 'deliverable-approval', { csrf: false })).status, 401);
  assert.equal((await c.post(`${base(d.id, 1)}/options`, {}, 'deliverable-export')).status, 403);
  assert.equal((await c.post(base(d.id, 1), { stepUpId: 'nope', assertion: {} }, 'deliverable-approval')).status, 401);
  assert.equal((await c.post(`${base(d.id, 9)}/options`, {}, 'deliverable-approval')).status, 404);
  // A different note than the one confirmed.
  const o = await c.post(`${base(d.id, 1)}/options`, { note: 'one' }, 'deliverable-approval');
  const other = await c.post(base(d.id, 1), { note: 'two', stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'deliverable-approval');
  assert.equal(other.status, 409); assert.match(other.text, /BINDING_CHANGED/);
  // Reusing the step-up.
  assert.equal((await c.post(base(d.id, 1), { note: 'one', stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'deliverable-approval')).status, 401);
  // An assertion from an unknown passkey.
  const o2 = await c.post(`${base(d.id, 1)}/options`, {}, 'deliverable-approval');
  const stranger = new SoftAuthenticator({ origin: ORIGIN });
  stranger.create({ challenge: 'x' });
  assert.equal((await c.post(base(d.id, 1), { stepUpId: o2.json.stepUpId, assertion: stranger.get({ challenge: o2.json.publicKey.challenge }) }, 'deliverable-approval')).status, 401);
  // Content changed in the workspace after it was saved: refused by the store, nothing approved.
  const changed = await approve(d.id, 1, undefined, { tamper: () => {
    const f = join(rt().paths.base, d.files.json); const doc = JSON.parse(readFileSync(f, 'utf8')); doc.content.summary = 'Rewritten.'; writeFileSync(f, JSON.stringify(doc));
  } });
  assert.equal(changed.status, 409, changed.text); assert.match(changed.text, /INTEGRITY/);
  assert.equal(rt().deliverables.find('other-plan').status, 'DRAFT');
});

test('self-test from the web: a signed-in session runs it and it is recorded; the bearer token cannot', { skip: !bwrap && 'needs bubblewrap' }, async () => {
  const bearer = new WebClient({ port, origin: ORIGIN, token: TOKEN });
  assert.equal((await bearer.post('/api/v1/security/self-test', {}, 'security-self-test', { csrf: false })).status, 401);
  assert.equal((await c.post('/api/v1/security/self-test', {}, 'mission')).status, 403);
  // It outlasts the idle limit of a connection (seen live on a slower machine): shortened here, on a
  // new connection, so the test does not depend on how fast this one is.
  const hurry = (socket) => socket.setTimeout(500);
  srv.on('connection', hurry);
  globalAgent.destroy();
  const r = await c.post('/api/v1/security/self-test', {}, 'security-self-test');
  srv.removeListener('connection', hurry);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.recorded, true);
  for (const id of ['sandbox', 'egress-proxy', 'filesystem-isolation', 'env-allowlist', 'workspace-manifest', 'approval-broker']) assert.equal(r.json.results[id], 'PASS', id);
  const rec = readSelfTestRecord(rt().paths.home, rt().audit.key);
  assert.equal(rec.state, 'valid'); assert.equal(rec.record.at, r.json.at);
  assert.ok(existsSync(selfTestFile(rt().paths.home)));
  const ev = rt().audit.read({ type: 'security.selftest' }).at(-1);
  assert.equal(ev.data.channel, 'web'); assert.match(ev.actor, /^web:/);
  const report = (await c.call('/api/v1/security/report')).json;
  assert.equal(report.selfTestAt, r.json.at);
  assert.equal(report.capabilities.find((x) => x.id === 'sandbox').status, 'PASS');
});
