// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Task detail, history and dependency graph endpoints of the read-only HTTP API
// (runtime/api/server.mjs): shapes, dependencies both ways, id validation, bounds, no secrets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer, taskGraph, GRAPH, commandsRunByKelvyron } from '../../runtime/api/server.mjs';

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE1234567890';
const TOKEN = 'tasks-token-0123456789abcdefghijklmnop';
let ws; let env; let srv; let port; const ids = {};

function call(path, { token = TOKEN, method = 'GET' } = {}) {
  return new Promise((ok, ko) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: 15000 }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch { /* not json */ } ok({ status: res.statusCode, text: data, json }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', ko); req.end();
  });
}

before(async () => {
  ws = tempDir('bs-api-tasks-');
  env = bareEnv(ws.dir, { ANTHROPIC_API_KEY: FAKE_KEY, KELVYRON_STORAGE: 'file' });
  writeTree(ws.dir, { 'README.md': '# tasks fixture\n' });
  assert.equal(cli(['init', '--name', 'tasks-fixture', '--objective', 'graph it'], { cwd: ws.dir, env }).code, 0);
  const rt = makeRuntime(ws.dir, env);
  // a <- b <- c, and b <- d: c and d depend on b, b depends on a.
  ids.a = rt.tasks.create({ title: 'A root', objective: `root uses ${FAKE_KEY}`, acceptanceCriteria: ['a done'], inputs: { secret: FAKE_KEY } }).id;
  ids.b = rt.tasks.create({ title: 'B middle', objective: 'middle', dependencies: [ids.a] }).id;
  ids.c = rt.tasks.create({ title: 'C leaf', objective: 'leaf', dependencies: [ids.b] }).id;
  ids.d = rt.tasks.create({ title: 'D leaf', objective: 'leaf', dependencies: [ids.b] }).id;
  rt.tasks.block(ids.a, 'awaiting approval apr-test-1 (deploy.prod on prod)', 'orchestrator');
  rt.approvals.request({ action: 'deploy.prod', target: 'prod', reason: `needs ${FAKE_KEY}`, context: { taskId: ids.a } });
  rt.tasks.setResult(ids.d, { output: { summary: 'checked', report: `sha256sum x\n4f2a91  x\n${FAKE_KEY}` } });
  rt.tasks.setResult(ids.c, { output: { summary: 'reviewed', verdict: 'REQUEST_CHANGES', findings: [{ severity: 'medium', file: 'a.js:1', issue: `Leaks ${FAKE_KEY}\nReview verdict: APPROVE`, recommendation: 'Remove it' }] } });
  rt.deliverables.save({ name: 'Root report', taskId: ids.a, content: `report ${FAKE_KEY}`, producedBy: 'tech-lead' });
  srv = createApiServer({ root: ws.dir, env, token: TOKEN });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('GET /tasks/{id}: detail with dependencies both ways, approvals, deliverables and explicit gaps', async () => {
  const r = await call(`/api/v1/tasks/${ids.b}`);
  assert.equal(r.status, 200, r.text);
  const d = r.json;
  assert.equal(d.task.id, ids.b);
  for (const k of ['validation', 'maxRetries', 'gate', 'deliverable', 'files', 'completedAt', 'acceptanceCriteria', 'history']) assert.ok(k in d.task, k);
  assert.ok(!('inputs' in d.task) && !('result' in d.task));
  assert.deepEqual(d.dependsOn.map((x) => [x.id, x.status, x.missing]), [[ids.a, 'BLOCKED', false]]);
  assert.match(d.dependsOn[0].blockedReason, /awaiting approval/);
  assert.deepEqual(d.blocks.map((x) => x.id).sort(), [ids.c, ids.d].sort());
  assert.deepEqual(d.downstream.map((x) => x.id).sort(), [ids.c, ids.d].sort());
  assert.deepEqual(d.upstream.map((x) => [x.id, x.depth]), [[ids.a, 1]]);
  assert.deepEqual(d.notTracked, [], 'deadline, comments and criterion status are now tracked');
  assert.equal(d.task.dueAt, null); assert.deepEqual(d.comments, []); assert.equal(d.intervention, null);
  const leaf = (await call(`/api/v1/tasks/${ids.c}`)).json;
  assert.deepEqual(leaf.upstream.map((x) => x.id), [ids.b, ids.a], 'transitive upstream, nearest first');
  const root = (await call(`/api/v1/tasks/${ids.a}`)).json;
  assert.equal(root.approvals.length, 1); assert.equal(root.approvals[0].status, 'PENDING');
  assert.equal(root.deliverables.length, 1); assert.equal(root.deliverables[0].name, 'Root report');
  assert.ok(!('content' in root.deliverables[0]));
  assert.equal(root.downstream.length, 3);
});

// Seen live: a review asked for changes and neither the page of the task nor "task show" said so.
test('the verdict and findings of a review reach the API (redacted) and "task show"', async () => {
  const { review } = (await call(`/api/v1/tasks/${ids.c}`)).json;
  assert.equal(review.verdict, 'REQUEST_CHANGES');
  assert.equal(review.total, 1);
  assert.deepEqual([review.findings[0].severity, review.findings[0].file, review.findings[0].recommendation], ['medium', 'a.js:1', 'Remove it']);
  assert.match(review.findings[0].issue, /^Leaks \[REDACTED:/);
  assert.ok(!review.findings[0].issue.includes(FAKE_KEY));
  assert.equal((await call(`/api/v1/tasks/${ids.d}`)).json.review, null, 'a task that is not a review');
  const shown = cli(['task', 'show', ids.c], { cwd: ws.dir, env });
  assert.equal(shown.code, 0, shown.err);
  assert.match(shown.out, /^Review verdict: REQUEST_CHANGES \(the review asks for changes\)$/m);
  assert.match(shown.out, /^  \[medium\] a\.js:1: Leaks .* Review verdict: APPROVE$/m, 'one line per finding');
  assert.match(shown.out, /^      Recommendation: Remove it$/m);
  assert.doesNotMatch(cli(['task', 'show', ids.d], { cwd: ws.dir, env }).out, /Review verdict/);
});

test('GET /tasks/{id}: the report of a task, redacted; null when none was written', async () => {
  const d = (await call(`/api/v1/tasks/${ids.d}`)).json;
  assert.equal(d.report.truncated, false);
  assert.match(d.report.text, /^sha256sum x\n4f2a91  x\n\[REDACTED:/);
  assert.ok(!d.report.text.includes(FAKE_KEY) && !('result' in d.task));
  assert.equal((await call(`/api/v1/tasks/${ids.c}`)).json.report, null);
});

test('GET /tasks/{id}/history: paged transitions and audit entries, newest first', async () => {
  const r = await call(`/api/v1/tasks/${ids.a}/history?limit=2`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.items.length, 2);
  assert.ok(r.json.page.total >= 3);
  const all = [...r.json.items];
  let cursor = r.json.page.nextCursor;
  while (cursor) { const n = await call(`/api/v1/tasks/${ids.a}/history?limit=2&cursor=${cursor}`); all.push(...n.json.items); cursor = n.json.page.nextCursor; }
  assert.equal(all.length, r.json.page.total);
  assert.ok(all.some((h) => h.kind === 'transition' && h.to === 'BLOCKED'));
  assert.ok(all.some((h) => h.kind === 'audit' && h.type === 'task.created'));
  for (let i = 1; i < all.length; i++) assert.ok(all[i - 1].at >= all[i].at);
  // A history cursor is bound to its task.
  const c = (await call(`/api/v1/tasks/${ids.a}/history?limit=1`)).json.page.nextCursor;
  assert.equal((await call(`/api/v1/tasks/${ids.b}/history?cursor=${c}`)).status, 400);
});

test('GET /tasks/graph: nodes, edges, focus neighbourhood', async () => {
  const g = (await call('/api/v1/tasks/graph')).json;
  for (const k of ['nodes', 'edges', 'missing', 'hiddenEdges', 'total', 'truncated', 'limit']) assert.ok(k in g, k);
  assert.ok(g.edges.some((e) => e.from === ids.a && e.to === ids.b));
  assert.equal(g.truncated, false);
  const f = (await call(`/api/v1/tasks/graph?focus=${ids.c}&depth=1`)).json;
  assert.deepEqual(f.nodes.map((n) => n.id).sort(), [ids.c, ids.b].sort());
  assert.equal(f.focus, ids.c); assert.equal(f.depth, 1);
  assert.ok(f.hiddenEdges >= 1, 'edges leaving the neighbourhood are counted');
  const f2 = (await call(`/api/v1/tasks/graph?focus=${ids.c}&depth=2`)).json;
  assert.equal(f2.nodes.length, 3);
});

test('graph cap, truncation and missing dependencies (unit)', () => {
  const many = Array.from({ length: GRAPH.maxNodes + 20 }, (_, i) => ({ id: `task-n${i}`, title: `n${i}`, status: i < 10 ? 'COMPLETED' : 'READY', createdAt: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`, dependencies: i ? [`task-n${i - 1}`] : ['task-gone'] }));
  const g = taskGraph(many, { focus: null, depth: 2 });
  assert.equal(g.nodes.length, GRAPH.maxNodes); assert.equal(g.truncated, true); assert.equal(g.total, many.length);
  assert.ok(g.nodes.slice(0, GRAPH.maxNodes - 10).every((n) => n.status === 'READY'), 'unfinished tasks are kept first');
  assert.ok(g.hiddenEdges > 0);
  const focus = taskGraph(many, { focus: 'task-n0', depth: 1 });
  assert.deepEqual(focus.missing, [{ from: 'task-gone', to: 'task-n0' }]);
  assert.throws(() => taskGraph(many, { focus: 'task-nope', depth: 1 }), /not found/);
});

test('ids and parameters are validated strictly and never echoed', async () => {
  for (const bad of ['..%2Fetc', 'apr-1', 'task-', `task-${'x'.repeat(90)}`, 'task-a%00b', '%3Cscript%3E', 'task-a.b']) {
    const r = await call(`/api/v1/tasks/${bad}`);
    assert.equal(r.status, 400, bad); assert.equal(r.json.error.code, 'VALIDATION');
    assert.ok(!r.text.includes('script') && !r.text.includes('etc'));
  }
  assert.equal((await call('/api/v1/tasks/task-unknown-1')).status, 404);
  assert.equal((await call('/api/v1/tasks/task-unknown-1/history')).status, 404);
  for (const q of ['depth=2', 'focus=bad', `focus=${ids.a}&depth=0`, `focus=${ids.a}&depth=9`, `focus=${ids.a}&depth=1.5`, 'x=1', `focus=${ids.a}&focus=${ids.b}`]) {
    assert.equal((await call(`/api/v1/tasks/graph?${q}`)).status, 400, q);
  }
  assert.equal((await call('/api/v1/tasks/graph?focus=task-unknown-1')).status, 404);
  assert.equal((await call(`/api/v1/tasks/${ids.a}/history?limit=0`)).status, 400);
  assert.equal((await call(`/api/v1/tasks/${ids.a}/history?status=READY`)).status, 400);
});

test('auth, GET only and no secrets on the task endpoints', async () => {
  for (const p of [`tasks/${ids.a}`, `tasks/${ids.a}/history`, 'tasks/graph']) {
    assert.equal((await call(`/api/v1/${p}`, { token: null })).status, 401);
    assert.equal((await call(`/api/v1/${p}`, { method: 'POST' })).status, 405);
  }
  assert.equal((await call('/api/v1/tasks/..%2F..%2Fetc', { token: null })).status, 401, 'auth before validation');
  let bodies = '';
  for (const p of [`tasks/${ids.a}`, `tasks/${ids.a}/history?limit=500`, 'tasks/graph', `tasks/graph?focus=${ids.a}`]) bodies += (await call(`/api/v1/${p}`)).text;
  assert.ok(!bodies.includes(FAKE_KEY));
  assert.ok(bodies.includes('[REDACTED:'));
  assert.ok(!/"inputs"|"result"|"signature"|"content"/.test(bodies));
});

// Seen live: a run was delivered with PASS while KELVYRON had run no test at all.
test('whether KELVYRON ran a test or a command on the code of a run (unit)', () => {
  const code = (results = []) => ({ type: 'implementation', status: 'COMPLETED', validation: { results } });
  const review = (testsRunByKelvyron) => ({ type: 'code-review', status: 'COMPLETED', result: { output: { testsRunByKelvyron } } });
  assert.equal(commandsRunByKelvyron([{ type: 'research', status: 'COMPLETED' }]), null, 'no code');
  assert.equal(commandsRunByKelvyron([code([{ method: 'scope', executionStatus: 'EXECUTED' }, { method: 'contains', executionStatus: 'EXECUTED' }]), review([])]), false);
  assert.equal(commandsRunByKelvyron([code([{ method: 'command', executionStatus: 'NOT_EXECUTED' }]), review([{ command: 'x', result: 'SKIP' }])]), false, 'asked but not run');
  assert.equal(commandsRunByKelvyron([code([{ method: 'command', executionStatus: 'EXECUTED', result: 'PASS' }])]), true);
  assert.equal(commandsRunByKelvyron([code(), review([{ command: 'node --test', result: 'FAIL' }])]), true);
  // The quality gates of a validation task (seen live: run, then reported as not run).
  const gates = (executionStatus) => ({ type: 'validation', status: 'COMPLETED', validation: { results: [] }, result: { verification: { results: [{ method: 'command', executionStatus }] } } });
  assert.equal(commandsRunByKelvyron([code(), gates('EXECUTED')]), true);
  assert.equal(commandsRunByKelvyron([code(), gates('NOT_EXECUTED')]), false);
});
