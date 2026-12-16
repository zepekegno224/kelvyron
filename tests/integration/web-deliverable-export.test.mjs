// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Generating the publication document of a deliverable version from the web UI
// (POST /deliverables/{id}/versions/{n}/export): a signed-in person with CSRF and its own intent,
// never the bearer token; a version that is not approved only as a working draft; the file recorded
// with its sha256 and audited, then served by the download endpoint. Chrome is pointed at a missing
// path, so a PDF request writes the HTML and says so (no browser is started by the tests).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, HUMAN } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'synthetic passphrase for a disposable test';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-deliverable-export-0123456789';
const CONTENT = { summary: 'Plan for three months.', content: '## Channels\nOne channel first.', findings: [], assumptions: [], recommendations: ['Start small'], openQuestions: [], researchPlan: [] };
let t; let env; let srv; let port; let c; let id;
const rt = () => makeRuntime(t.dir, env);
const exportPath = (v) => `/api/v1/deliverables/${id}/versions/${v}/export`;

before(async () => {
  t = tempDir('bs-web-export-');
  env = scriptedEnv(t.dir, [], { KELVYRON_CHROME: '/nonexistent/chrome' });
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  id = rt().deliverables.save({ name: 'Launch Plan', taskId: 'task-1', workflowRunId: null, content: CONTENT, producedBy: 'agent:codex' }).id;
  setApproverPassphrase(env, PASS);
  srv = createApiServer({ root: t.dir, env, token: TOKEN, web: { origins: [ORIGIN], persistSessions: false } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  port = srv.address().port;
  c = new WebClient({ port, origin: ORIGIN });
  const auth = new SoftAuthenticator({ origin: ORIGIN });
  const { code } = createEnrollmentCode(env);
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'x', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); t.cleanup(); });

test('offered as a capability; the bearer token, a missing intent and bad input are refused, nothing written', async () => {
  const bearer = new WebClient({ port, origin: ORIGIN, token: TOKEN });
  assert.equal((await bearer.call('/api/v1/runtime/status', { browser: false })).json.capabilities.deliverableExport, true);
  assert.equal((await bearer.post(exportPath(1), { format: 'html', draft: true }, 'deliverable-export', { csrf: false })).status, 401);
  assert.equal((await c.post(exportPath(1), { format: 'html', draft: true }, 'mission')).status, 403);
  assert.equal((await c.post(exportPath(1), { format: 'docx', draft: true }, 'deliverable-export')).status, 422);
  assert.equal((await c.post(exportPath(1), { format: 'html', draft: 'yes' }, 'deliverable-export')).status, 422);
  assert.equal((await c.post(exportPath(9), { format: 'html', draft: true }, 'deliverable-export')).status, 404);
  assert.equal((await c.post('/api/v1/deliverables/dlv-unknown-1/versions/1/export', { format: 'html', draft: true }, 'deliverable-export')).status, 404);
  assert.equal((await c.post(`/api/v1/deliverables/${id}/versions/0/export`, { format: 'html' }, 'deliverable-export')).status, 405, 'not a write route');
  assert.equal(existsSync(join(rt().paths.base, 'exports')), false);
});

test('a version that is not approved: refused without draft, generated as a marked working draft, recorded, audited and downloadable', async () => {
  const refused = await c.post(exportPath(1), { format: 'html', draft: false }, 'deliverable-export');
  assert.equal(refused.status, 409, refused.text);
  assert.match(refused.text, /not approved/);
  const r = await c.post(exportPath(1), { format: 'pdf', draft: true }, 'deliverable-export');
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.name, 'launch-plan-v1-draft.html', 'no Chrome: the HTML is written');
  assert.equal(r.json.format, 'html'); assert.equal(r.json.draft, true); assert.equal(r.json.approved, false);
  assert.match(r.json.fallback, /No Chrome or Chromium/);
  assert.ok(existsSync(join(rt().paths.base, 'exports', 'launch-plan-v1-draft.html')));
  const rec = rt().deliverables.find('launch-plan', 1);
  assert.equal(rec.exports.at(-1).name, 'launch-plan-v1-draft.html');
  assert.match(rec.exports.at(-1).by, /^web:/);
  const ev = rt().audit.read({ type: 'deliverable.exported' }).at(-1);
  assert.equal(ev.data.channel, 'web'); assert.equal(ev.data.draft, true); assert.match(ev.actor, /^web:/);
  const d = await c.call(`/api/v1/deliverables/${id}`);
  assert.equal(d.json.versions[0].exports[0].name, 'launch-plan-v1-draft.html');
  const dl = await c.call(`/api/v1/deliverables/${id}/versions/1/exports/launch-plan-v1-draft.html`);
  assert.equal(dl.status, 200);
  assert.match(dl.headers['content-disposition'], /attachment/);
  assert.match(dl.text, /Launch Plan/);
});

test('an approved version is generated without the draft mark', async () => {
  rt().deliverables.approve(id, HUMAN, { note: 'fine' });
  const r = await c.post(exportPath(1), { format: 'html' }, 'deliverable-export');
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.name, 'launch-plan-v1.html');
  assert.equal(r.json.draft, false); assert.equal(r.json.approved, true); assert.equal(r.json.fallback, null);
});
