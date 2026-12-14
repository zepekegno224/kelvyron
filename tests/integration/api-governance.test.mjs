// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Phase 5, visible governance: the audit log itself (paged, filtered by type, actor and run), its
// integrity check, decisions and operational memory (knowledge store), and the Execution Guard rules
// with the global pre-authorizations. Read only, behind the bearer token, redacted like every body.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tempDir, scriptedEnv, makeRuntime, grantAll, cli } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';

const TOKEN = 'test-token-governance-0123456789abcdef';
let t; let env; let srv; let base; let run;
const rt = () => makeRuntime(t.dir, env);
const get = async (path) => { const r = await fetch(`${base}/api/v1${path}`, { headers: { authorization: `Bearer ${TOKEN}` } }); return { status: r.status, json: await r.json() }; };

before(async () => {
  t = tempDir('bs-governance-');
  env = scriptedEnv(t.dir, []);
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  ({ run } = await rt().orchestrator.plan('Launch a newsletter', { workflowId: 'generic-plan', autopilot: false }));
  await rt().orchestrator.runWorkflow(run.id, { actor: 'test' });
  grantAll(rt());
  await rt().orchestrator.runWorkflow(run.id, { actor: 'test' });
  rt().knowledge.add({ kind: 'business-assumption', statement: 'Readers want a weekly issue', provenance: { source: 'ai', by: 'project-manager' } });
  srv = createApiServer({ root: t.dir, env, token: TOKEN });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { await new Promise((ok) => srv.close(ok)); t.cleanup(); });

test('GET /audit pages the log newest first with chain positions, and filters by type, actor and run', async () => {
  const all = await get('/audit?limit=500');
  assert.equal(all.status, 200);
  const items = all.json.items;
  const total = rt().audit.read().length;
  assert.equal(items.length, Math.min(total, 500));
  assert.equal(items[0].seq, total, 'newest first');
  assert.ok(items.every((e, i) => i === 0 || e.seq === items[i - 1].seq - 1));
  const e = items.find((x) => x.type === 'workflow.started');
  assert.deepEqual(Object.keys(e).sort(), ['actor', 'at', 'data', 'hash', 'id', 'prev', 'seq', 'signed', 'type']);
  assert.equal(typeof e.data, 'string'); assert.match(e.data, /"workflowId":"generic-plan"/);
  assert.equal(e.signed, true); assert.equal(e.hash.length, 16);
  const tasks = await get('/audit?type=task&limit=500');
  assert.ok(tasks.json.items.length > 0 && tasks.json.items.every((x) => x.type === 'task' || x.type.startsWith('task.')));
  const byTest = await get('/audit?actor=test&limit=500');
  assert.ok(byTest.json.items.length > 0 && byTest.json.items.every((x) => x.actor === 'test'));
  const ofRun = await get(`/audit?run=${run.id}&limit=500`);
  assert.ok(ofRun.json.items.some((x) => x.type === 'workflow.started'));
  // Paging: a cursor of one filter never pages another.
  const p1 = await get('/audit?type=task&limit=2');
  assert.ok(p1.json.page.nextCursor);
  const p2 = await get(`/audit?type=task&limit=2&cursor=${encodeURIComponent(p1.json.page.nextCursor)}`);
  assert.equal(p2.status, 200); assert.ok(p2.json.items[0].seq < p1.json.items[1].seq);
  assert.equal((await get(`/audit?actor=test&limit=2&cursor=${encodeURIComponent(p1.json.page.nextCursor)}`)).status, 400);
  for (const bad of ['type=Task!', 'actor=%20x', 'run=..%2Fx', 'status=VERIFIED', 'kind=x', 'type=a&type=b']) assert.equal((await get(`/audit?${bad}`)).status, 400, bad);
});

test('GET /audit/integrity reports the chain check; a tampered entry is reported invalid with its position', async () => {
  const ok = await get('/audit/integrity');
  assert.equal(ok.status, 200);
  assert.equal(ok.json.valid, true); assert.equal(ok.json.signed, true); assert.equal(ok.json.anchored, true);
  assert.equal(ok.json.entries, rt().audit.read().length);
  assert.ok(Date.parse(ok.json.lastEntryAt) && Date.parse(ok.json.checkedAt));
  assert.equal(ok.json.reason, null);
  // A disposable copy of the project with one entry altered.
  const t2 = tempDir('bs-governance-tamper-');
  const env2 = scriptedEnv(t2.dir, []);
  try {
    const r2 = makeRuntime(t2.dir, env2);
    await r2.orchestrator.init({ mode: 'GENERIC_MODE' });
    r2.audit.record('test.event', { n: 1 }, 'test'); r2.audit.record('test.event', { n: 2 }, 'test');
    const file = r2.audit.file;
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    const i = lines.length - 2;
    lines[i] = lines[i].replace('"n":1', '"n":9');
    writeFileSync(file, `${lines.join('\n')}\n`);
    const s2 = createApiServer({ root: t2.dir, env: env2, token: TOKEN });
    await new Promise((resolve) => s2.listen(0, '127.0.0.1', resolve));
    try {
      const r = await fetch(`http://127.0.0.1:${s2.address().port}/api/v1/audit/integrity`, { headers: { authorization: `Bearer ${TOKEN}` } });
      const bad = await r.json();
      assert.equal(bad.valid, false); assert.equal(bad.brokenAt, i + 1); assert.match(bad.reason, /hash mismatch/);
    } finally { await new Promise((resolve) => s2.close(resolve)); }
  } finally { t2.cleanup(); }
});

test('GET /knowledge lists decisions and memory with provenance, run and status; filters by kind and status', async () => {
  const all = await get('/knowledge');
  assert.equal(all.status, 200);
  const decision = all.json.items.find((x) => x.kind === 'strategic-decision');
  assert.match(decision.statement, /Human approval of the plan: approved/);
  assert.equal(decision.status, 'VERIFIED'); assert.equal(decision.source, 'human');
  assert.match(decision.approvalId, /^apr-/); assert.equal(decision.runId, run.id);
  assert.ok(decision.taskId.startsWith('task-'));
  assert.equal(decision.history[0].event, 'CREATED');
  const assumption = all.json.items.find((x) => x.kind === 'business-assumption');
  assert.equal(assumption.status, 'UNVERIFIED'); assert.equal(assumption.source, 'ai'); assert.equal(assumption.runId, null);
  assert.deepEqual((await get('/knowledge?kind=strategic-decision')).json.items.map((x) => x.kind), ['strategic-decision']);
  assert.deepEqual((await get('/knowledge?status=UNVERIFIED')).json.items.map((x) => x.id), [assumption.id]);
  assert.equal(all.json.page.statusCounts.VERIFIED, 1);
  assert.equal((await get('/knowledge?kind=Bad')).status, 400);
});

test('GET /policies and "bootstrap policy list": classes, operations, approvals and pre-authorizations', async () => {
  const p = await get('/policies');
  assert.equal(p.status, 200);
  assert.equal(p.json.unknownClass, 'SENSITIVE');
  assert.deepEqual(p.json.neverPreauthorizable, ['DESTRUCTIVE']);
  assert.deepEqual(p.json.classes.map((c) => [c.class, c.requiresApproval]), [['READ_ONLY', false], ['LOCAL_WRITE', false], ['SENSITIVE', true], ['DESTRUCTIVE', true], ['EXTERNAL', true]]);
  const op = (a) => p.json.operations.find((x) => x.action === a);
  assert.deepEqual(op('git.push'), { action: 'git.push', class: 'EXTERNAL', requiresApproval: true, preAuthorized: false });
  assert.deepEqual(op('fs.read'), { action: 'fs.read', class: 'READ_ONLY', requiresApproval: false, preAuthorized: false });
  assert.deepEqual(p.json.preAuthorized, []);
  // A global pre-authorization is shown; a DESTRUCTIVE one is ignored by the guard, so not listed.
  const pre = makeRuntime(t.dir, env, { security: { preAuthorized: ['git.commit', 'fs.delete'] } });
  assert.deepEqual([...pre.guard.preAuthorized], ['git.commit']);
  const out = cli(['policy', 'list'], { cwd: t.dir, env });
  assert.equal(out.code, 0, out.err);
  assert.match(out.out, /git\.push\s+EXTERNAL\s+required/);
  assert.match(out.out, /Any operation not listed is SENSITIVE/);
});
