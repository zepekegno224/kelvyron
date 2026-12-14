// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// "Run the workflow" from the web (turns the run's autopilot on), Stop (pauses it, persisted) and the
// automatic resumption after a web approval. The chain is orchestrator.runWorkflow (the loop of
// "bootstrap run --workflow") run by the autopilot hosted in the server, started from a signed-in
// session with CSRF and the mission intent, audited, one per run, stopped at a decision gate and
// resumed by the approval that unblocks it. The periodic supervisor is not started here (it is in
// "bootstrap serve"; see autopilot.test.mjs). AI calls use the scripted TEST DOUBLE. No live provider.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, makeRuntime } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-workflow-chain-0123456789ab';
const auth = new SoftAuthenticator({ origin: ORIGIN });
let t; let env; let srv; let port; let c; let plan; let slow;
const rt = () => makeRuntime(t.dir, env);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(100); } }
const runItem = async (id) => (await c.call('/api/v1/workflow-runs')).json.items.find((r) => r.id === id);
const chainsOf = (type, runId) => rt().audit.read({ type }).filter((e) => e.data.runId === runId);
const autopilot = (runId) => rt().workflows.getRun(runId).autopilot;

before(async () => {
  t = tempDir('bs-web-chain-');
  // Anything about the "Stoppable" objective answers after 30 s, so a chain can be stopped mid-step.
  env = scriptedEnv(t.dir, [{ match: 'Stoppable', delayMs: 30000, json: {} }]);
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  // Plan-only runs (one gate), so one web approval takes a run to the end.
  plan = await rt().orchestrator.plan('Launch a newsletter', { workflowId: 'generic-plan' });
  slow = await rt().orchestrator.plan('Stoppable launch of a podcast', { workflowId: 'generic-plan' });
  setApproverPassphrase(env, PASS);
// Phase 7: these tests check the passkey step-up of every decision, so the decision window
// (security.web.decisionWindowMinutes, default 15) is off here; it is tested in web-decision-window.test.mjs.
  srv = createApiServer({ root: t.dir, env, token: TOKEN, web: { origins: [ORIGIN] }, overrides: { security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } } } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  port = srv.address().port;
  c = new WebClient({ port, origin: ORIGIN });
  const { code } = createEnrollmentCode(env);
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'r', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); t.cleanup(); });

test('capability, authentication and validation: bearer token refused, bad or unknown id refused, nothing started', async () => {
  const bearer = new WebClient({ port, origin: ORIGIN, token: TOKEN });
  assert.equal((await bearer.call('/api/v1/runtime/status')).json.capabilities.workflowRuns, true);
  assert.equal((await bearer.post(`/api/v1/workflow-runs/${plan.run.id}/run`, {}, 'mission')).status, 401);
  for (const bad of ['task-1', 'run-%3Cb%3E', '..%2Fx']) assert.equal((await c.post(`/api/v1/workflow-runs/${bad}/run`, {}, 'mission')).status, 400, bad);
  const unknown = await c.post('/api/v1/workflow-runs/run-nope-1/run', {}, 'mission');
  assert.equal(unknown.status, 404); assert.equal(unknown.json.error.code, 'NOT_FOUND');
  assert.equal((await c.call(`/api/v1/workflow-runs/${plan.run.id}/run`)).status, 405, 'POST only');
  assert.equal((await c.post('/api/v1/workflow-runs/run-nope-1/stop', {}, 'mission')).status, 404);
  // New runs have their autopilot on by default; nothing runs without a supervisor pass.
  assert.equal(autopilot(plan.run.id).enabled, true);
  assert.equal(chainsOf('autopilot.chain.start', plan.run.id).length, 0);
  assert.ok(plan.tasks.every((x) => rt().tasks.get(x.id).status !== 'COMPLETED'));
});

test('Run the workflow chains the tasks by itself and stops at the decision gate; a second start says why', async () => {
  const [clarify, planning, gate] = plan.tasks;
  const r = await c.post(`/api/v1/workflow-runs/${plan.run.id}/run`, {}, 'mission');
  assert.equal(r.status, 202, r.text);
  assert.equal(r.json.status, 'RUNNING'); assert.equal(r.json.autopilot.enabled, true); assert.match(r.json.autopilot.by, /^web:/);
  // Clarify, then the plan that depends on it, start without any other request.
  await until(() => rt().tasks.get(planning.id).status === 'COMPLETED');
  await until(() => rt().tasks.get(gate.id).status === 'BLOCKED');
  assert.match(rt().tasks.get(gate.id).blockedReason, /^awaiting approval apr-/);
  await until(async () => (await runItem(plan.run.id))?.chain === null);
  const ends = chainsOf('autopilot.chain.end', plan.run.id);
  assert.equal(ends.length, 1); assert.equal(ends[0].data.trigger, 'request'); assert.equal(ends[0].data.outcomes.COMPLETED, 2);
  assert.equal(chainsOf('autopilot.chain.start', plan.run.id)[0].actor, 'autopilot');
  assert.match(rt().audit.read({ type: 'autopilot.on' }).filter((e) => e.data.runId === plan.run.id).at(-1).actor, /^web:/);
  // Pressing again while it waits: the autopilot stays on and the answer says what it waits for.
  const again = await c.post(`/api/v1/workflow-runs/${plan.run.id}/run`, {}, 'mission');
  assert.equal(again.status, 200, again.text); assert.equal(again.json.status, 'WAITING');
  assert.match(again.json.reason, /^Waiting for an approval \(apr-[\w-]+\)\. Decide it on the Approvals page: the workflow then continues by itself\.$/);
  const listed = await runItem(plan.run.id);
  assert.equal(listed.autopilot.enabled, true); assert.equal(listed.autopilot.budgetUsd, 5); assert.equal(listed.autopilot.spentUsd, 0);
});

test('approving the gate from the web resumes the workflow by itself until it is complete', async () => {
  const gate = plan.tasks[2];
  const apr = rt().tasks.get(gate.id).blockedReason.match(/apr-[\w-]+/)[0];
  const body = { decision: 'APPROVE', reason: 'plan is fine', expiresInMinutes: 30, maxUses: 1 };
  const o = await c.post(`/api/v1/approvals/${apr}/decision/options`, body, 'approval-decision');
  assert.equal(o.status, 200, o.text);
  const d = await c.post(`/api/v1/approvals/${apr}/decision`, { ...body, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'approval-decision');
  assert.equal(d.status, 200, d.text);
  // The resumed chain may already have used the single-use grant by the time the answer is sent.
  assert.ok(['APPROVED', 'CONSUMED'].includes(d.json.status), d.json.status); assert.equal(d.json.workflowResumed, plan.run.id);
  await until(() => rt().tasks.get(gate.id).status === 'COMPLETED');
  await until(() => rt().workflows.refresh(plan.run.id).status === 'COMPLETED');
  const starts = chainsOf('autopilot.chain.start', plan.run.id);
  assert.deepEqual(starts.map((e) => e.data.trigger), ['request', 'approval']);
  await until(async () => (await runItem(plan.run.id))?.chain === null);
  const done = await c.post(`/api/v1/workflow-runs/${plan.run.id}/run`, {}, 'mission');
  assert.equal(done.status, 409); assert.equal(done.json.error.message, 'Every task of this run is finished.');
});

test('a running chain is reported on the run, not started twice, and Stop pauses the autopilot (the running step is cancelled)', async () => {
  const [clarify] = slow.tasks;
  const r = await c.post(`/api/v1/workflow-runs/${slow.run.id}/run`, {}, 'mission');
  assert.equal(r.status, 202, r.text);
  const item = await until(async () => { const x = await runItem(slow.run.id); return x?.chain ? x : null; });
  assert.equal(item.chain.active, true); assert.equal(item.chain.trigger, 'request'); assert.ok(!Number.isNaN(Date.parse(item.chain.startedAt)));
  assert.equal(item.autopilot.enabled, true);
  const twice = await c.post(`/api/v1/workflow-runs/${slow.run.id}/run`, {}, 'mission');
  assert.equal(twice.status, 202); assert.equal(twice.json.status, 'RUNNING');
  assert.equal(chainsOf('autopilot.chain.start', slow.run.id).length, 1, 'one chain per run');
  await until(() => rt().tasks.get(clarify.id).status === 'RUNNING');
  const s = await c.post(`/api/v1/workflow-runs/${slow.run.id}/stop`, {}, 'mission');
  assert.equal(s.status, 200, s.text); assert.equal(s.json.status, 'PAUSED');
  assert.equal(autopilot(slow.run.id).enabled, false); assert.equal(autopilot(slow.run.id).pausedReason, 'paused from the web UI');
  await until(async () => (await runItem(slow.run.id))?.chain === null);
  assert.notEqual(rt().tasks.get(clarify.id).status, 'COMPLETED');
  assert.notEqual(rt().tasks.get(slow.tasks[1].id).status, 'RUNNING', 'no further step started');
  assert.match(rt().audit.read({ type: 'autopilot.off' }).filter((e) => e.data.runId === slow.run.id).at(-1).actor, /^web:/);
  assert.equal(chainsOf('autopilot.chain.end', slow.run.id)[0].data.aborted, true);
  // A paused run is not resumed by anything but a person.
  const listed = await runItem(slow.run.id);
  assert.equal(listed.autopilot.enabled, false); assert.equal(listed.chain, null);
});
