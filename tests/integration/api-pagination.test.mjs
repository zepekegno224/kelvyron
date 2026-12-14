// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cursor pagination of the read-only HTTP API (runtime/api/server.mjs, docs/frontend-api-contract.md):
// complete and duplicate-free walks over more than 2000 items, stable order with concurrent inserts,
// strict limit and cursor validation, the complete /attention summary, auth and secret hygiene.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer, createCursorCodec, pageOf, parseListQuery, PAGING, LISTS } from '../../runtime/api/server.mjs';

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE1234567890';
const TOKEN = 'paging-token-0123456789abcdefghijklmnop';
const EXTRA_TASKS = 2100;
const PENDING = 130;
const DECIDED = 240;
let ws; let env; let srv; let port;

function call(path, { token = TOKEN, method = 'GET' } = {}) {
  return new Promise((ok, ko) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: 20000 }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch { /* not json */ } ok({ status: res.statusCode, text: data, json }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', ko); req.end();
  });
}

async function walk(path, limit) {
  const items = []; const pages = [];
  let cursor = null;
  for (let i = 0; i < 1000; i++) {
    const sep = path.includes('?') ? '&' : '?';
    const r = await call(`${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assert.equal(r.status, 200, r.text);
    pages.push(r.json.page); items.push(...r.json.items);
    cursor = r.json.page.nextCursor;
    if (!cursor) return { items, pages };
  }
  throw new Error('walk did not end');
}

function addApprovals(rt, n, status, prefix) {
  rt.approvals.store.mutate((records) => {
    for (let i = 0; i < n; i++) {
      const at = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
      records.push({ id: `apr-${prefix}-${String(i).padStart(4, '0')}`, status, action: 'deploy.prod', class: 'SENSITIVE', target: `${prefix}-target-${i}`,
        environment: 'local', scope: `${prefix}-target-${i}`, constraints: {}, reason: i === 0 ? `uses ${FAKE_KEY}` : '', requestedBy: 'test',
        requestedAt: at, history: [{ at, event: 'REQUESTED', by: 'test' }], ...(status !== 'PENDING' ? { approver: { name: 'test-owner' } } : {}) });
    }
  });
}

before(async () => {
  ws = tempDir('bs-api-page-');
  env = bareEnv(ws.dir, { ANTHROPIC_API_KEY: FAKE_KEY, BOOTSTRAP_STORAGE: 'file' });
  writeTree(ws.dir, { 'README.md': '# paging fixture\n' });
  assert.equal(cli(['init', '--name', 'paging-fixture', '--objective', 'page it'], { cwd: ws.dir, env }).code, 0);
  const rt = makeRuntime(ws.dir, env);
  rt.tasks.createMany(Array.from({ length: EXTRA_TASKS }, (_, i) => ({ title: `bulk ${i}`, objective: `bulk objective ${i}`, idempotencyKey: `bulk-${i}` })));
  addApprovals(rt, PENDING, 'PENDING', 'pend');
  addApprovals(rt, DECIDED, 'REJECTED', 'done');
  srv = createApiServer({ root: ws.dir, env, token: TOKEN });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('tasks: a walk covers every task exactly once, beyond 2000 items, in a deterministic order', async () => {
  const total = makeRuntime(ws.dir, env).tasks.list().length;
  assert.ok(total > 2000);
  const { items, pages } = await walk('/api/v1/tasks', PAGING.maxLimit);
  assert.equal(items.length, total);
  assert.equal(new Set(items.map((t) => t.id)).size, total, 'no duplicate');
  for (const p of pages) { assert.equal(p.total, total); assert.equal(p.truncated, false); assert.equal(p.limit, PAGING.maxLimit); }
  assert.equal(pages.at(-1).nextCursor, null);
  for (let i = 1; i < items.length; i++) {
    const a = items[i - 1]; const b = items[i];
    assert.ok(a.createdAt > b.createdAt || (a.createdAt === b.createdAt && a.id > b.id), 'createdAt then id, descending');
  }
  const again = await walk('/api/v1/tasks', 333);
  assert.deepEqual(again.items.map((t) => t.id), items.map((t) => t.id), 'same order with another page size');
  for (const t of items.slice(0, 50)) assert.ok(!('inputs' in t) && !('result' in t), 'field allowlist kept');
});

test('default limit, status filter and status counts', async () => {
  const r = await call('/api/v1/tasks');
  assert.equal(r.json.items.length, PAGING.defaultLimit);
  assert.equal(r.json.page.limit, PAGING.defaultLimit);
  const counts = r.json.page.statusCounts;
  assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), r.json.page.total);
  const status = Object.entries(counts).find(([, n]) => n > 0)[0];
  const { items } = await walk(`/api/v1/tasks?status=${status}`, 500);
  assert.equal(items.length, counts[status]);
  assert.ok(items.every((t) => t.status === status));
  const both = await call('/api/v1/approvals?status=REJECTED,PENDING&limit=1');
  assert.equal(both.json.page.total, PENDING + DECIDED);
  assert.equal(both.json.page.statusCounts.PENDING, PENDING);
});

test('concurrent inserts: a walk in progress neither repeats nor skips the items it started with', async () => {
  const first = await call('/api/v1/tasks?limit=500');
  const before = makeRuntime(ws.dir, env).tasks.list().map((t) => t.id);
  makeRuntime(ws.dir, env).tasks.createMany([{ title: 'late 1', objective: 'late', idempotencyKey: 'late-1' }, { title: 'late 2', objective: 'late', idempotencyKey: 'late-2' }]);
  const seen = [...first.json.items];
  let cursor = first.json.page.nextCursor;
  while (cursor) {
    const r = await call(`/api/v1/tasks?limit=500&cursor=${cursor}`);
    seen.push(...r.json.items); cursor = r.json.page.nextCursor;
  }
  const ids = seen.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate');
  for (const id of before) assert.ok(ids.includes(id), 'nothing skipped');
  assert.equal(ids.length, before.length, 'tasks created during the walk sort first (newest first): they are not in this walk');
  const fresh = await call('/api/v1/tasks?limit=2');
  assert.deepEqual(fresh.json.items.map((t) => t.title).sort(), ['late 1', 'late 2'], 'a fresh first page shows them');
});

test('approvals: PENDING first, then newest; every approval exactly once', async () => {
  const { items } = await walk('/api/v1/approvals', 100);
  assert.equal(items.length, PENDING + DECIDED);
  assert.equal(new Set(items.map((a) => a.id)).size, items.length);
  const firstDecided = items.findIndex((a) => a.status !== 'PENDING');
  assert.equal(firstDecided, PENDING);
  assert.ok(items.slice(firstDecided).every((a) => a.status !== 'PENDING'));
  for (let i = 1; i < PENDING; i++) assert.ok(items[i - 1].requestedAt >= items[i].requestedAt, 'newest first');
  assert.ok(!/"signature"/.test(JSON.stringify(items)));
});

test('activity: newest first, complete walk, bounded by the scan cap without silent loss', async () => {
  const { items, pages } = await walk('/api/v1/activity', 500);
  assert.ok(items.length > 2000, 'every audit entry is reachable, not only the last 300');
  assert.equal(new Set(items.map((e) => e.id)).size, items.length);
  for (let i = 1; i < items.length; i++) assert.ok(items[i - 1].at >= items[i].at);
  assert.equal(pages[0].truncated, false);
  assert.equal(pages[0].total, items.length);
});

test('workflow runs, agents and projects use the envelope', async () => {
  for (const p of ['workflow-runs', 'agents', 'projects']) {
    const r = await call(`/api/v1/${p}?limit=2`);
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.json.items) && r.json.items.length <= 2);
    assert.equal(typeof r.json.page.total, 'number');
    assert.equal(r.json.page.truncated, false);
  }
  const agents = await walk('/api/v1/agents', 5);
  assert.equal(new Set(agents.items.map((a) => a.id)).size, agents.pages[0].total);
  assert.deepEqual(agents.items.map((a) => a.id), [...agents.items.map((a) => a.id)].sort());
});

test('limit is validated strictly', async () => {
  for (const bad of ['0', '501', '-1', '1.5', 'abc', '1e2', '', ' 5', '0x10', '99999']) {
    const r = await call(`/api/v1/tasks?limit=${encodeURIComponent(bad)}`);
    assert.equal(r.status, 400, `limit=${bad}`); assert.equal(r.json.error.code, 'VALIDATION');
  }
  assert.equal((await call('/api/v1/tasks?limit=1&limit=2')).status, 400, 'repeated parameter');
  assert.equal((await call('/api/v1/tasks?offset=10')).status, 400, 'unknown parameter');
  assert.equal((await call('/api/v1/agents?status=ACTIVE')).status, 400, 'no status filter on agents');
  assert.equal((await call('/api/v1/tasks?status=NOPE')).status, 400);
  assert.equal((await call('/api/v1/tasks?status=READY,')).status, 400);
  assert.equal((await call('/api/v1/tasks?limit=500')).status, 200);
});

test('malformed, tampered, foreign or oversized cursors are refused with 400 and never echoed', async () => {
  const good = (await call('/api/v1/tasks?limit=10')).json.page.nextCursor;
  assert.match(good, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/);
  const [body, sig] = good.split('.');
  const decoded = JSON.parse(Buffer.from(body, 'base64url').toString());
  const forged = Buffer.from(JSON.stringify({ ...decoded, k: ['', ''] })).toString('base64url');
  const flip = (s) => s.slice(0, -1) + (s.at(-1) === 'A' ? 'B' : 'A');
  // A non-canonical spelling of the same signature bits (low bits of the last char) is refused too.
  const lastBits = (s) => { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'; const i = a.indexOf(s.at(-1)); return s.slice(0, -1) + a[i ^ 1]; };
  const otherServer = createCursorCodec().encode(LISTS['/tasks'].tag, '', decoded.k);
  const cases = ['<script>alert(1)</script>', 'not-a-cursor', `${forged}.${sig}`, `${body}.${flip(sig)}`, `${flip(body)}.${sig}`, `${body}.${lastBits(sig)}`, otherServer, 'A'.repeat(PAGING.maxCursorChars + 1), `${body}.${sig}.x`, ''];
  for (const c of cases) {
    const r = await call(`/api/v1/tasks?cursor=${encodeURIComponent(c)}`);
    assert.equal(r.status, 400, c.slice(0, 40)); assert.equal(r.json.error.code, 'VALIDATION');
    if (c.length > 3) assert.ok(!r.text.includes(c), 'cursor not echoed');
  }
  // A cursor is bound to its endpoint and to its filter.
  assert.equal((await call(`/api/v1/approvals?cursor=${good}`)).status, 400);
  assert.equal((await call(`/api/v1/tasks?status=DRAFT&cursor=${good}`)).status, 400);
  assert.equal((await call(`/api/v1/tasks?limit=7&cursor=${good}`)).status, 200, 'the page size may change between pages');
});

test('authentication is still required on every paged endpoint and on /attention; only GET and HEAD', async () => {
  for (const p of ['tasks', 'workflow-runs', 'agents', 'approvals', 'activity', 'projects', 'attention']) {
    const r = await call(`/api/v1/${p}?limit=1`, { token: null });
    assert.equal(r.status, 401, p);
    assert.equal((await call(`/api/v1/${p}?limit=1`, { token: 'wrong' })).status, 401);
  }
  assert.equal((await call('/api/v1/tasks?limit=abc', { token: null })).status, 401, 'auth before validation');
  assert.equal((await call('/api/v1/attention', { method: 'POST' })).status, 405);
  const head = await call('/api/v1/tasks?limit=1', { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(head.text, '');
});

test('/attention lists every pending approval even when pending approvals exceed a page', async () => {
  const r = await call('/api/v1/attention');
  assert.equal(r.status, 200);
  const a = r.json;
  assert.equal(a.pendingTotal, PENDING);
  assert.equal(a.pendingApprovals.length, PENDING, 'complete, not the first page of 100');
  assert.ok(PENDING > PAGING.defaultLimit);
  assert.equal(a.truncated, false);
  assert.equal(a.limit, PAGING.maxAttention);
  assert.ok(a.pendingApprovals.every((x) => x.status === 'PENDING'));
  assert.equal(new Set(a.pendingApprovals.map((x) => x.id)).size, PENDING);
  assert.ok(Array.isArray(a.failedChecks));
  assert.equal(a.failedTotal, a.failedChecks.length);
  assert.ok(a.failedChecks.every((c) => c.status === 'FAIL'));
  // approval-identity is FAIL here (no passphrase configured): failed checks are reported.
  assert.ok(a.failedChecks.some((c) => c.id === 'approval-identity'));
});

test('no secret in paged responses or in the attention summary', async () => {
  let bodies = '';
  for (const p of ['tasks?limit=500', 'approvals?limit=500', 'activity?limit=500', 'attention', 'agents', 'projects', 'workflow-runs']) bodies += (await call(`/api/v1/${p}`)).text;
  assert.ok(!bodies.includes(FAKE_KEY));
  assert.ok(!bodies.includes(TOKEN));
  assert.ok(bodies.includes('[REDACTED:'), 'the key-shaped reason is redacted');
  assert.ok(!/"signature"|"mac"|"hash"|"salt"/.test(bodies));
});

test('a hard cap is reported as truncated:true, never as a silent drop (unit, pageOf)', () => {
  const codec = createCursorCodec();
  const rows = Array.from({ length: 5 }, (_, i) => ({ id: `aud-${i}`, at: `2026-01-0${i + 1}T00:00:00.000Z`, type: 'task.created' }));
  const q = parseListQuery(LISTS['/activity'], new URLSearchParams('limit=2'));
  const p1 = pageOf(LISTS['/activity'], { rows, truncated: true, view: (e) => e }, q, codec);
  assert.equal(p1.page.truncated, true);
  assert.deepEqual(p1.items.map((e) => e.id), ['aud-4', 'aud-3']);
  const p2 = pageOf(LISTS['/activity'], { rows, view: (e) => e }, { ...q, cursor: p1.page.nextCursor }, codec);
  assert.deepEqual(p2.items.map((e) => e.id), ['aud-2', 'aud-1']);
  assert.equal(p2.page.truncated, false);
  // The cursor item itself may disappear: the next page still starts strictly after its key.
  const p3 = pageOf(LISTS['/activity'], { rows: rows.filter((e) => e.id !== 'aud-1'), view: (e) => e }, { ...q, cursor: p2.page.nextCursor }, codec);
  assert.deepEqual(p3.items.map((e) => e.id), ['aud-0']);
  assert.equal(p3.page.nextCursor, null);
});

test('activity ?run= pages the events of one run and its tasks, bound into the cursor; strictly validated', async () => {
  const ev = (id, at, data) => ({ id, at: new Date(Date.UTC(2026, 0, 2, 0, 0, at)).toISOString(), type: 'task.status.changed', actor: 'test', data });
  const rows = [
    ev('aud-r1', 1, { runId: 'run-a' }), ev('aud-t1', 2, { taskId: 'task-a1' }), ev('aud-m1', 3, { id: 'msn-9', taskId: 'task-a2' }),
    ev('aud-x1', 4, { taskId: 'task-b1' }), ev('aud-x2', 5, { runId: 'run-b' }), ev('aud-n', 6, {}),
  ];
  const rt = { audit: { read: () => rows }, tasks: { list: () => [{ id: 'task-a1', workflowRunId: 'run-a' }, { id: 'task-a2', workflowRunId: 'run-a' }, { id: 'task-b1', workflowRunId: 'run-b' }] } };
  const spec = LISTS['/activity'];
  const codec = createCursorCodec();
  const q = parseListQuery(spec, new URLSearchParams('limit=2&run=run-a'));
  const p1 = pageOf(spec, spec.load(rt, q), q, codec);
  assert.deepEqual(p1.items.map((e) => e.id), ['aud-m1', 'aud-t1']);
  assert.equal(p1.page.total, 3);
  const p2 = pageOf(spec, spec.load(rt, q), { ...q, cursor: p1.page.nextCursor }, codec);
  assert.deepEqual(p2.items.map((e) => e.id), ['aud-r1']);
  assert.equal(p2.page.nextCursor, null);
  // A cursor of run-a does not page run-b, nor the unscoped list.
  const qb = parseListQuery(spec, new URLSearchParams('limit=2&run=run-b'));
  assert.throws(() => pageOf(spec, spec.load(rt, qb), { ...qb, cursor: p1.page.nextCursor }, codec), /does not belong/);
  const qall = parseListQuery(spec, new URLSearchParams('limit=2'));
  assert.throws(() => pageOf(spec, spec.load(rt, qall), { ...qall, cursor: p1.page.nextCursor }, codec), /does not belong/);
  assert.equal(pageOf(spec, spec.load(rt, qall), qall, codec).page.total, 6);
  // Validation: only on /activity, only a plain id.
  for (const bad of ['run=', 'run=../x', 'run=a%20b', `run=${'a'.repeat(129)}`, 'run=a&run=b']) assert.throws(() => parseListQuery(spec, new URLSearchParams(bad)), /run must be|repeated/);
  assert.throws(() => parseListQuery(LISTS['/tasks'], new URLSearchParams('run=run-a')), /Unknown query parameter/);
  // Over HTTP: an unknown run is an empty page, a bad one a 400 that does not echo it.
  const r = await call('/api/v1/activity?run=run-nope&limit=5');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.page.total, 0);
  const bad = await call('/api/v1/activity?run=%3Cscript%3E');
  assert.equal(bad.status, 400);
  assert.ok(!bad.text.includes('<script>') && !bad.text.includes('%3Cscript'));
});
