// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Control center endpoints of the read-only HTTP API (runtime/api/server.mjs): workflow definition,
// mission index and log, deliverables index, detail and version content. Auth, id validation,
// bounds, size caps, path confinement, redaction and 404s.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, appendFileSync, rmSync, symlinkSync, renameSync } from 'node:fs';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer, CONTROL } from '../../runtime/api/server.mjs';

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE1234567890';
const TOKEN = 'control-token-0123456789abcdefghijklmnop';
let ws; let env; let srv; let port; let rt; const ids = {};

function call(path, { token = TOKEN, method = 'GET' } = {}) {
  return new Promise((ok, ko) => {
    const req = request({ host: '127.0.0.1', port, path, method, agent: false, headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: 15000 }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch { /* not json */ } ok({ status: res.statusCode, text: data, json, headers: res.headers }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', ko); req.end();
  });
}

before(async () => {
  ws = tempDir('bs-api-control-');
  env = bareEnv(ws.dir, { ANTHROPIC_API_KEY: FAKE_KEY, KELVYRON_STORAGE: process.env.KELVYRON_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# control fixture\n' });
  assert.equal(cli(['init', '--name', 'control-fixture', '--objective', 'control it'], { cwd: ws.dir, env }).code, 0);
  rt = makeRuntime(ws.dir, env);
  ids.task = rt.tasks.create({ title: 'Write the plan', objective: 'plan', acceptanceCriteria: ['plan written'] }).id;
  const m = rt.missions.create(rt.tasks.get(ids.task), { provider: 'claude-code' });
  ids.mission = m.id;
  const dir = join(rt.paths.missions, m.id);
  mkdirSync(dir, { recursive: true });
  const ev = (o) => `${JSON.stringify({ at: '2026-12-01T10:00:00.000Z', provider: 'claude-code', ...o })}\n`;
  writeFileSync(join(dir, 'events.jsonl'), [
    ev({ type: 'session.started', model: 'test-model' }),
    ev({ type: 'message', text: `hello <b>bold</b> key ${FAKE_KEY} \u001b[31mred‮` }),
    ev({ type: 'tool.started', tool: 'Bash' }),
    ev({ type: 'tool.completed', isError: true }),
    ev({ type: 'rate_limit', status: 'allowed', resetsAt: 1796220000 }),
    ev({ type: 'result', isError: false, subtype: 'success', numTurns: 3, durationMs: 66200 }),
    'not json\n',
  ].join(''));
  for (let i = 0; i < 30; i++) appendFileSync(join(dir, 'events.jsonl'), ev({ type: 'message', text: `line ${i}` }));
  ids.dlv1 = rt.deliverables.save({ name: 'Implementation plan', taskId: ids.task, content: { summary: `uses ${FAKE_KEY}`, content: '<script>alert(1)</script>' }, producedBy: 'tech-lead' }).id;
  ids.dlv2 = rt.deliverables.save({ name: 'Implementation plan', taskId: ids.task, content: { summary: 'second' }, producedBy: 'tech-lead' }).id;
  ids.other = rt.deliverables.save({ name: 'Other report', taskId: ids.task, content: { summary: 'other' }, producedBy: 'qa' }).id;
  srv = createApiServer({ root: ws.dir, env, token: TOKEN });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

const ENDPOINTS = () => [
  '/api/v1/workflows/software-delivery/definition', '/api/v1/missions', `/api/v1/missions/${ids.mission}/log`,
  '/api/v1/deliverables', `/api/v1/deliverables/${ids.dlv1}`, `/api/v1/deliverables/${ids.dlv1}/versions/1/content`,
];

test('every new endpoint requires the bearer token and closes unauthenticated connections', async () => {
  for (const p of ENDPOINTS()) {
    for (const token of [null, 'wrong-token']) {
      const r = await call(p, { token });
      assert.equal(r.status, 401, p);
      assert.equal(r.headers.connection, 'close');
      assert.ok(!r.text.includes('Implementation plan') && !r.text.includes('hello'), p);
    }
    assert.equal((await call(p, { method: 'POST' })).status, 405, p);
  }
});

test('GET /workflows/{id}/definition: stages from the template, relative source, 404 and id validation', async () => {
  const r = await call('/api/v1/workflows/cross-provider-review/definition');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.id, 'cross-provider-review');
  assert.match(r.json.version, /^\d+\.\d+\.\d+$/);
  assert.equal(r.json.source, 'builtin/cross-provider-review.json');
  assert.ok(!r.text.includes(ws.dir) && !r.text.includes(process.cwd()), 'no absolute path');
  const review = r.json.stages.find((s) => s.key === 'review');
  assert.deepEqual(review.dependsOn, ['implement']);
  assert.deepEqual(review.roles, ['qa-engineer']);
  assert.equal(review.kind, 'SEQUENTIAL');
  assert.ok(r.json.stages.find((s) => s.key === 'consolidate').expectedOutputs.includes('Cross-provider review report'));
  assert.equal((await call('/api/v1/workflows/no-such-workflow/definition')).status, 404);
  for (const bad of ['..', '%2e%2e', '__proto__', 'constructor', 'A', '%00x', '..%2fetc', 'x'.repeat(81)]) {
    const b = await call(`/api/v1/workflows/${bad}/definition`);
    assert.ok([400, 404].includes(b.status), bad);
    assert.ok(!b.text.includes(bad) || bad.length < 3, `request not echoed: ${bad}`);
  }
  assert.equal((await call('/api/v1/workflows/__proto__/definition')).status, 400);
  assert.equal((await call('/api/v1/workflows/software-delivery/definition?x=1')).status, 400);
  assert.equal((await call('/api/v1/workflows/software-delivery')).status, 404);
});

test('GET /missions: paged index with allowlisted fields', async () => {
  const r = await call('/api/v1/missions?limit=1');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.items.length, 1);
  assert.equal(r.json.page.total, 1);
  const m = r.json.items[0];
  assert.equal(m.id, ids.mission); assert.equal(m.taskId, ids.task); assert.equal(m.provider, 'claude-code');
  assert.ok(!('objective' in m) && !('cwd' in m) && !('acceptanceCriteria' in m) && !('pid' in m));
  assert.equal((await call('/api/v1/missions?status=RUNNING')).status, 400);
});

test('GET /missions/{id}/log: tail-limited, paged backwards, redacted, terminal-safe, plain text', async () => {
  const r = await call(`/api/v1/missions/${ids.mission}/log?limit=10`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.missionId, ids.mission);
  assert.equal(r.json.lines.length, 10);
  assert.equal(r.json.lines.at(-1).text, 'line 29');
  assert.ok(r.json.nextCursor);
  const all = [...r.json.lines];
  let cursor = r.json.nextCursor;
  while (cursor) { const n = await call(`/api/v1/missions/${ids.mission}/log?limit=10&cursor=${cursor}`); assert.equal(n.status, 200, n.text); all.unshift(...n.json.lines); cursor = n.json.nextCursor; }
  assert.equal(all.length, 37);
  for (let i = 1; i < all.length; i++) assert.ok(all[i].seq > all[i - 1].seq);
  assert.equal(new Set(all.map((l) => l.seq)).size, all.length);
  const hello = all.find((l) => l.text.startsWith('hello'));
  assert.equal(hello.stream, 'stdout');
  assert.ok(!hello.text.includes(FAKE_KEY) && hello.text.includes('REDACTED'));
  assert.ok(!/[\u001b‮]/.test(hello.text), 'escape and bidi characters neutralized');
  assert.ok(hello.text.includes('<b>bold</b>'), 'markup is plain text data');
  assert.equal(all.find((l) => l.text.startsWith('tool completed')).level, 'error');
  assert.equal(all.find((l) => l.text === 'Unreadable log entry.').level, 'warning');
  // Provider events read as sentences, not as event names.
  assert.deepEqual(all.filter((l) => /usage limit|^finished/.test(l.text)).map((l) => [l.text, l.level]), [['provider usage limit: not reached', 'info'], ['finished (3 turns, 66 s)', 'info']]);
  assert.ok(!all.some((l) => l.text === 'rate_limit' || l.text.startsWith('result')));
  // Cursor bound to its mission; bad limits refused.
  const other = rt.missions.create(rt.tasks.get(ids.task), { provider: 'codex' });
  assert.equal((await call(`/api/v1/missions/${other.id}/log?cursor=${r.json.nextCursor}`)).status, 400);
  assert.deepEqual((await call(`/api/v1/missions/${other.id}/log`)).json.lines, [], 'no output yet');
  for (const q of ['limit=0', `limit=${CONTROL.logMaxLines + 1}`, 'cursor=', 'cursor=abc', 'foo=1', 'limit=1&limit=2']) assert.equal((await call(`/api/v1/missions/${ids.mission}/log?${q}`)).status, 400, q);
  assert.equal((await call('/api/v1/missions/msn-unknown-1/log')).status, 404);
  for (const bad of ['__proto__', 'msn-..', 'msn-a%2f..', 'task-1', 'msn-a_b']) assert.equal((await call(`/api/v1/missions/${bad}/log`)).status, 400, bad);
});

test('GET /missions/{id}/log reads at most one bounded window per request', async () => {
  const m = rt.missions.create(rt.tasks.get(ids.task), { provider: 'codex' });
  const dir = join(rt.paths.missions, m.id); mkdirSync(dir, { recursive: true });
  const big = `${JSON.stringify({ at: '2026-12-01T10:00:00.000Z', type: 'message', text: 'x'.repeat(1500) })}\n`;
  writeFileSync(join(dir, 'events.jsonl'), big.repeat(Math.ceil((CONTROL.logWindowBytes * 2) / big.length)));
  const r = await call(`/api/v1/missions/${m.id}/log?limit=${CONTROL.logMaxLines}`);
  assert.equal(r.status, 200);
  assert.ok(r.json.lines.length * big.length <= CONTROL.logWindowBytes, 'bounded by the byte window');
  assert.ok(r.json.nextCursor, 'older lines reachable');
  // A symbolic link instead of the log file is refused, never followed.
  rmSync(join(dir, 'events.jsonl')); symlinkSync('/etc/passwd', join(dir, 'events.jsonl'));
  const s = await call(`/api/v1/missions/${m.id}/log`);
  assert.equal(s.status, 500); assert.ok(!s.text.includes('root:'));
});

test('GET /deliverables: one row per deliverable (versions grouped), newest first, paged', async () => {
  const r = await call('/api/v1/deliverables?limit=1');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.page.total, 2);
  assert.equal(r.json.items.length, 1);
  const next = await call(`/api/v1/deliverables?limit=1&cursor=${r.json.page.nextCursor}`);
  const all = [...r.json.items, ...next.json.items];
  const plan = all.find((d) => d.name === 'Implementation plan');
  assert.equal(plan.id, ids.dlv1, 'id of the first version');
  assert.equal(plan.latestVersion, 2);
  assert.deepEqual(plan.versions.map((v) => v.version), [2, 1]);
  assert.equal(plan.taskId, ids.task); assert.equal(plan.taskTitle, 'Write the plan');
  assert.equal(plan.versions[0].contentType, 'text/markdown');
  assert.ok(!('content' in plan) && !('files' in plan) && !('evidence' in plan));
  assert.ok(!r.text.includes(FAKE_KEY) && !next.text.includes(FAKE_KEY));
});

test('GET /deliverables/{id}: any version id resolves to the deliverable; ids validated; 404', async () => {
  const a = await call(`/api/v1/deliverables/${ids.dlv1}`);
  const b = await call(`/api/v1/deliverables/${ids.dlv2}`);
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(a.json, b.json);
  assert.equal(a.json.versionsTotal, 2);
  assert.equal((await call('/api/v1/deliverables/dlv-unknown-1')).status, 404);
  for (const bad of ['..', '%2e%2e', '%2E%2E%2Fetc', '__proto__', 'constructor', 'dlv-..', 'dlv-a%2f..%2f..', 'dlv-a%00', 'x'.repeat(100)]) {
    const r = await call(`/api/v1/deliverables/${bad}`);
    // A dot segment ("..", "%2e%2e") is resolved by URL parsing before routing (it never reaches an id): 404.
    assert.equal(r.status, /^(\.\.|%2e%2e)$/i.test(bad) ? 404 : 400, bad);
    assert.ok(!r.text.includes(bad), `not echoed: ${bad}`);
  }
});

test('GET /deliverables/{id}/versions/{n}/content: text only, redacted, version and id validated', async () => {
  const r = await call(`/api/v1/deliverables/${ids.dlv2}/versions/1/content`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.deliverableId, ids.dlv1);
  assert.equal(r.json.version, 1);
  assert.equal(r.json.contentType, 'text/markdown');
  assert.equal(r.json.truncated, false);
  assert.ok(r.json.text.includes('<script>alert(1)</script>'), 'returned as data, never interpreted by the API');
  assert.ok(!r.text.includes(FAKE_KEY) && r.json.text.includes('REDACTED'));
  assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/3/content`)).status, 404);
  for (const v of ['0', '-1', '1.0', '01', '%31', '1e3', '9999999']) assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/${v}/content`)).status, 400, v);
  assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/1`)).status, 404);
  assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/1/content?raw=1`)).status, 400);
});

test('deliverable content: size cap, binary refused, links and an escaped store refused', async () => {
  const file = join(ws.dir, '.kelvyron', 'deliverables', 'other-report', 'v1.md');
  writeFileSync(file, `# big\n${'é'.repeat(CONTROL.maxContentBytes)}`);
  const big = await call(`/api/v1/deliverables/${ids.other}/versions/1/content`);
  assert.equal(big.status, 200);
  assert.equal(big.json.truncated, true);
  assert.ok(Buffer.byteLength(big.json.text) <= CONTROL.maxContentBytes);
  assert.ok(!big.json.text.includes('�'), 'no split character');
  writeFileSync(file, Buffer.from([0x23, 0x00, 0x01]));
  assert.equal((await call(`/api/v1/deliverables/${ids.other}/versions/1/content`)).status, 415);
  rmSync(file); symlinkSync('/etc/passwd', file);
  const link = await call(`/api/v1/deliverables/${ids.other}/versions/1/content`);
  assert.equal(link.status, 500); assert.ok(!link.text.includes('root:'));
  rmSync(file);
  assert.equal((await call(`/api/v1/deliverables/${ids.other}/versions/1/content`)).status, 404);
  // A store directory replaced by a link to elsewhere is refused.
  const store = join(ws.dir, '.kelvyron', 'deliverables', 'implementation-plan');
  const outside = tempDir('bs-api-outside-');
  mkdirSync(join(outside.dir, 'x'));
  writeFileSync(join(outside.dir, 'x', 'v1.md'), 'outside secret');
  renameSync(store, `${store}.moved`); symlinkSync(join(outside.dir, 'x'), store);
  const esc = await call(`/api/v1/deliverables/${ids.dlv1}/versions/1/content`);
  assert.equal(esc.status, 500); assert.ok(!esc.text.includes('outside secret'));
  rmSync(store); renameSync(`${store}.moved`, store); outside.cleanup();
  assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/1/content`)).status, 200);
});

test('GET /deliverables/{id}/versions/{n}/exports/{name}: a recorded export as a file, checked against its hash', async () => {
  const out = cli(['deliverable', 'export', 'implementation-plan', '--format', 'html', '--draft'], { cwd: ws.dir, env });
  assert.equal(out.code, 0, out.stderr);
  const view = await call(`/api/v1/deliverables/${ids.dlv1}`);
  const v2 = view.json.versions.find((v) => v.version === 2);
  assert.equal(v2.exports.length, 1);
  const e = v2.exports[0];
  assert.equal(e.name, 'implementation-plan-v2-draft.html'); assert.equal(e.format, 'html'); assert.equal(e.draft, true);
  assert.match(e.sha256, /^[0-9a-f]{64}$/); assert.ok(e.sizeBytes > 0); assert.ok(e.exportedAt);
  assert.deepEqual(view.json.versions.find((v) => v.version === 1).exports, []);
  const url = `/api/v1/deliverables/${ids.dlv2}/versions/2/exports/${e.name}`;
  const r = await call(url);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(r.headers['content-disposition'], `attachment; filename="${e.name}"`);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.headers['content-security-policy'], /default-src 'none'.*sandbox/);
  assert.equal(Number(r.headers['content-length']), e.sizeBytes);
  assert.ok(r.text.includes('<!DOCTYPE html>') || r.text.includes('<html'));
  // Token required; only GET and HEAD; no query; names, versions and ids validated.
  assert.equal((await call(url, { token: null })).status, 401);
  assert.equal((await call(url, { method: 'POST' })).status, 405);
  const head = await call(url, { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(head.text, '');
  assert.equal((await call(`${url}?x=1`)).status, 400);
  for (const bad of ['..%2Fconfig.json', 'implementation-plan-v2.exe', 'x.pdf', 'implementation-plan-v2-draft.html%00']) assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/2/exports/${bad}`)).status, 400, bad);
  assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/2/exports/%2e%2e`)).status, 404, 'a dot segment is resolved by the URL parser, never served');
  assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/02/exports/${e.name}`)).status, 400);
  assert.equal((await call(`/api/v1/deliverables/__proto__/versions/2/exports/${e.name}`)).status, 400);
  // A file name the state did not record for this version is not served, even if it exists.
  const dir = join(ws.dir, '.kelvyron', 'exports');
  writeFileSync(join(dir, 'implementation-plan-v2.pdf'), '%PDF-planted');
  assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/2/exports/implementation-plan-v2.pdf`)).status, 404);
  assert.equal((await call(`/api/v1/deliverables/${ids.dlv1}/versions/1/exports/${e.name}`)).status, 404);
  // A file changed after it was written, or replaced by a link, is refused without its content.
  const file = join(dir, e.name);
  writeFileSync(file, '<html><body>changed by an agent</body></html>');
  const changed = await call(url);
  assert.equal(changed.status, 500); assert.equal(changed.json.error.code, 'INTEGRITY'); assert.ok(!changed.text.includes('changed by an agent'));
  rmSync(file); symlinkSync('/etc/passwd', file);
  const link = await call(url);
  assert.equal(link.status, 500); assert.ok(!link.text.includes('root:'));
  rmSync(file);
  assert.equal((await call(url)).status, 404);
});
