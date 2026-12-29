// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Task annotations (due date, comments and decisions, acceptance criterion status, approval link):
// CLI writes through the execution guard and audit log, read-only exposure over the HTTP API, input
// validation, bounds, secret redaction and backward compatibility, on both storage backends.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { parseDueDate, cleanText, criteriaStatus, interventionApprovalId, ANNOTATION_LIMITS } from '../../runtime/core/task-engine/task-annotations.mjs';

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE1234567890';
const TOKEN = 'annotations-token-0123456789abcdefghijkl';

test('parseDueDate accepts ISO 8601 dates and zoned date-times, refuses the rest', () => {
  for (const ok of ['2027-01-31', '2027-02-28T17:00Z', '2027-02-28T17:00:05Z', '2027-02-28T17:00:05.123+02:00']) assert.equal(parseDueDate(ok), ok);
  for (const bad of ['', 'tomorrow', '2027-02-30', '2027-13-01', '2027-01-01T25:00Z', '2027-01-01T10:00', '1999-12-31', '2101-01-01', '2027-01-01T10:00+15:00', `2027-01-01${' '.repeat(50)}`, 42, null]) {
    assert.throws(() => parseDueDate(bad), (e) => e.code === 'VALIDATION', String(bad));
  }
});

test('cleanText strips control and bidi characters, caps length and redacts secrets', () => {
  assert.equal(cleanText('a\u0000b‮c\r\nd', 100), 'abc\nd');
  assert.throws(() => cleanText('   ', 10), (e) => e.code === 'VALIDATION');
  assert.throws(() => cleanText('x'.repeat(11), 10), (e) => e.code === 'VALIDATION');
  assert.ok(!cleanText(`key ${FAKE_KEY}`, 200).includes(FAKE_KEY));
});

test('read helpers tolerate legacy and malformed tasks', () => {
  assert.deepEqual(criteriaStatus({}), []);
  assert.deepEqual(criteriaStatus({ acceptanceCriteria: ['a'], criteriaStatus: 'junk' }).map((c) => c.status), ['PENDING']);
  // A status recorded for a criterion whose text changed no longer applies.
  assert.equal(criteriaStatus({ acceptanceCriteria: ['new text'], criteriaStatus: [{ index: 0, criterion: 'old text', status: 'MET' }] })[0].status, 'PENDING');
  assert.equal(interventionApprovalId({ status: 'BLOCKED', blockedReason: 'awaiting approval apr-x1 (a on b)' }), 'apr-x1');
  assert.equal(interventionApprovalId({ status: 'READY', blockedReason: 'awaiting approval apr-x1' }), null);
  assert.equal(interventionApprovalId({ status: 'BLOCKED', blockedReason: 'dependencies' }), null);
});

// Seen live: a task that had passed its validation showed "0 of 8 met", since only marks were read.
test('a criterion nobody marked shows what the result says, or what KELVYRON checked itself', () => {
  const criteria = ['the tests are reported', 'the docs are updated', '`node --test` passes', 'README.md exists', 'CHANGES.md exists', 'a browser shows it', 'it is fast', 'it is small'];
  const t = {
    status: 'COMPLETED', acceptanceCriteria: criteria,
    result: { finishedAt: '2027-01-01T10:00:00.000Z', output: { criteria: [
      { criterion: criteria[0], met: true, evidence: 'see the report' }, { criterion: criteria[1], met: false, evidence: 'no section' },
      { criterion: criteria[2], met: true, evidence: 'ran it' }, { criterion: criteria[3], met: true, evidence: 'written' },
      { criterion: criteria[4], met: true, evidence: 'written' }, { criterion: criteria[5], met: null, evidence: 'no browser' },
      { criterion: criteria[6], met: true, evidence: '' }] } },
    validation: { validatedAt: '2027-01-01T10:00:05.000Z', results: [
      { gateId: 'criteria:command:3', result: 'FAIL' }, { gateId: 'criteria:files-exist', result: 'FAIL', evidence: { missing: ['CHANGES.md'] } }] },
  };
  const seen = (task) => criteriaStatus(task).map((c) => [c.status, c.outcome, c.checked]);
  assert.deepEqual(seen(t).map((x) => x.slice(1)), [['MET', false], ['NOT_MET', false], ['NOT_MET', true], ['MET', false], ['NOT_MET', true], ['NOT_CHECKED', false], [null, false], [null, false]]);
  assert.ok(seen(t).every((x) => x[0] === 'PENDING'), 'the mark is left as it is');
  // The checks of an earlier attempt say nothing of a later result.
  assert.deepEqual(seen({ ...t, validation: { ...t.validation, validatedAt: '2027-01-01T09:00:00.000Z' } })[2], ['PENDING', 'MET', false]);
  // A task that runs again, or an attempt that left no result, shows nothing.
  for (const other of [{ ...t, status: 'RUNNING' }, { ...t, status: 'READY' }, { ...t, result: { error: 'mission failed' } }]) assert.ok(seen(other).every((x) => x[1] === null));
  // A review recorded before "met" held the reviewer's answer says it in the evidence only.
  const old = { status: 'COMPLETED', acceptanceCriteria: ['it holds'], result: { output: { assessedCriteria: [], criteria: [{ criterion: 'it holds', met: true, evidence: 'assessed by the reviewer as NOT met: it does not' }] } } };
  assert.equal(criteriaStatus(old)[0].outcome, 'NOT_MET');
});

test('the API and "task show" give the status from the result, and a mark comes before it', async () => {
  const ws = tempDir('bs-annot-result-'); const env = bareEnv(ws.dir); let srv;
  try {
    writeTree(ws.dir, { 'README.md': '# result fixture\n' });
    assert.equal(cli(['init', '--name', 'annot'], { cwd: ws.dir, env }).code, 0);
    const rt = makeRuntime(ws.dir, env);
    const id = rt.tasks.create({ title: 'Done', objective: 'done', acceptanceCriteria: ['one', 'two', 'three'] }).id;
    rt.tasks.setResult(id, { output: { criteria: ['one', 'two', 'three'].map((criterion) => ({ criterion, met: true, evidence: 'checked it' })) } });
    rt.state.update('tasks', id, (t) => { t.status = 'COMPLETED'; return t; });
    rt.tasks.setCriterionStatus(id, 1, 'not-met', { by: 'human' });
    rt.tasks.setCriterionStatus(id, 2, 'pending', { by: 'human' });
    const shown = cli(['task', 'show', id], { cwd: ws.dir, env }).out;
    assert.match(shown, /1\. \[MET, from the result\] one\n  2\. \[NOT_MET\] two\n  3\. \[PENDING\] three/);
    srv = createApiServer({ root: ws.dir, env, token: TOKEN });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const get = async (path) => (await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
    const d = await get(`/api/v1/tasks/${id}`);
    assert.deepEqual(d.task.criteriaSummary, { total: 3, met: 1, notMet: 1 });
    assert.deepEqual(d.acceptanceCriteriaStatus.map((c) => [c.status, c.outcome]), [['PENDING', 'MET'], ['NOT_MET', 'MET'], ['PENDING', 'MET']]);
  } finally { if (srv) { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); } ws.cleanup(); }
});

for (const storage of ['file', 'sqlite']) {
  describe(`task annotations (${storage} storage)`, () => {
    let ws; let env; let srv; let port; const ids = {};
    const call = (path) => new Promise((ok, ko) => {
      const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers: { Authorization: `Bearer ${TOKEN}` }, timeout: 15000 }, (res) => {
        let data = ''; res.on('data', (c) => { data += c; });
        res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch { /* not json */ } ok({ status: res.statusCode, text: data, json }); });
      });
      req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', ko); req.end();
    });
    const run = (args, extra = {}) => cli(args, { cwd: ws.dir, env: { ...env, ...extra } });

    before(async () => {
      ws = tempDir(`bs-annot-${storage}-`);
      env = bareEnv(ws.dir, { KELVYRON_STORAGE: storage });
      writeTree(ws.dir, { 'README.md': '# annotations fixture\n' });
      assert.equal(cli(['init', '--name', 'annot', '--objective', 'annotate'], { cwd: ws.dir, env }).code, 0);
      const rt = makeRuntime(ws.dir, env);
      assert.equal(rt.state.storage.kind === 'sqlite' ? 'sqlite' : 'file', storage);
      ids.legacy = rt.tasks.create({ title: 'Legacy', objective: 'no annotations' }).id;
      ids.work = rt.tasks.create({ title: 'Work', objective: 'annotated', acceptanceCriteria: ['tests pass', 'docs updated'] }).id;
      ids.gated = rt.tasks.create({ title: 'Gated', objective: 'needs approval' }).id;
      const req = rt.approvals.request({ action: 'deploy', target: 'prod', reason: 'ship', context: { taskId: ids.gated } });
      ids.approval = req.id;
      rt.tasks.block(ids.gated, `awaiting approval ${req.id} (deploy on prod)`, 'orchestrator');
      srv = createApiServer({ root: ws.dir, env, token: TOKEN });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      port = srv.address().port;
    });
    after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

    test('CLI sets a due date, validates it and clears it', () => {
      const r = run(['task', 'due', ids.work, '2027-03-01T12:00Z', '--json']);
      assert.equal(r.code, 0, r.err);
      assert.equal(JSON.parse(r.out).dueAt, '2027-03-01T12:00Z');
      assert.notEqual(run(['task', 'due', ids.work, '2027-02-30']).code, 0);
      assert.notEqual(run(['task', 'due', 'task-nope', '2027-01-01']).code, 0);
      assert.equal(run(['task', 'due', ids.legacy, '2027-01-01']).code, 0);
      assert.equal(run(['task', 'due', ids.legacy, 'none']).code, 0);
      assert.ok(!('dueAt' in makeRuntime(ws.dir, env).tasks.get(ids.legacy)));
    });

    test('CLI adds comments and decisions; text is redacted; decisions are refused in agent sessions', () => {
      assert.equal(run(['task', 'comment', ids.work, '--text', `Looks good, token ${FAKE_KEY} <script>alert(1)</script>`]).code, 0);
      assert.equal(run(['task', 'comment', ids.work, '--text', 'Ship behind a flag', '--kind', 'decision']).code, 0);
      const agent = run(['task', 'comment', ids.work, '--text', 'I decide', '--kind', 'decision'], { CLAUDECODE: '1' });
      assert.notEqual(agent.code, 0); assert.match(agent.err, /agent session/);
      assert.equal(run(['task', 'comment', ids.work, '--text', 'agent note'], { CLAUDECODE: '1' }).code, 0);
      assert.notEqual(run(['task', 'comment', ids.work, '--text', 'x'.repeat(ANNOTATION_LIMITS.commentChars + 1)]).code, 0);
      assert.notEqual(run(['task', 'comment', ids.work, '--text', 'x', '--kind', 'approval']).code, 0);
      const t = makeRuntime(ws.dir, env).tasks.get(ids.work);
      assert.deepEqual(t.comments.map((c) => [c.kind, c.by]), [['comment', 'human'], ['decision', 'human'], ['comment', 'claude-code-session']]);
      assert.ok(!JSON.stringify(t.comments).includes(FAKE_KEY));
    });

    test('CLI marks acceptance criteria (1-based) and validates index and status', () => {
      assert.equal(run(['task', 'criterion', ids.work, '1', '--status', 'met', '--note', 'CI green']).code, 0);
      assert.equal(run(['task', 'criterion', ids.work, '2', '--status', 'not-met']).code, 0);
      assert.notEqual(run(['task', 'criterion', ids.work, '3', '--status', 'met']).code, 0);
      assert.notEqual(run(['task', 'criterion', ids.work, '0', '--status', 'met']).code, 0);
      assert.notEqual(run(['task', 'criterion', ids.work, '1', '--status', 'done']).code, 0);
      const t = makeRuntime(ws.dir, env).tasks.get(ids.work);
      assert.deepEqual(criteriaStatus(t).map((c) => c.status), ['MET', 'NOT_MET']);
      assert.equal(t.validation.status, 'UNKNOWN', 'criterion status never changes validation');
      const show = run(['task', 'show', ids.work]);
      assert.match(show.out, /Due: 2027-03-01T12:00Z/); assert.match(show.out, /1\. \[MET\] tests pass \(CI green\)/); assert.match(show.out, /DECISION human: Ship behind a flag/);
    });

    test('every annotation write is authorized by the guard and audited without the comment text', () => {
      const audit = makeRuntime(ws.dir, env).audit.read();
      const guard = audit.filter((e) => e.type === 'guard.allowed' && e.data?.action === 'task.update' && e.data?.target === `task:${ids.work}`);
      assert.ok(guard.length >= 6, `guard entries: ${guard.length}`);
      for (const type of ['task.due', 'task.comment', 'task.decision', 'task.criterion']) assert.ok(audit.some((e) => e.type === type && e.data?.id === ids.work), type);
      assert.ok(!JSON.stringify(audit).includes('Ship behind a flag'));
    });

    test('comment count is bounded', () => {
      const rt = makeRuntime(ws.dir, env);
      const id = rt.tasks.create({ title: 'Chatty', objective: 'bounded' }).id;
      for (let i = 0; i < ANNOTATION_LIMITS.maxComments; i++) rt.tasks.addComment(id, { text: `c${i}`, by: 'test' });
      assert.throws(() => rt.tasks.addComment(id, { text: 'one too many', by: 'test' }), (e) => e.code === 'CONFLICT');
      assert.equal(rt.tasks.get(id).comments.length, ANNOTATION_LIMITS.maxComments);
    });

    test('GET /tasks/{id} exposes annotations; legacy tasks answer empty values, not errors', async () => {
      const d = (await call(`/api/v1/tasks/${ids.work}`)).json;
      assert.equal(d.task.dueAt, '2027-03-01T12:00Z');
      assert.equal(d.task.commentCount, 3); assert.equal(d.task.decisionCount, 1);
      assert.deepEqual(d.task.criteriaSummary, { total: 2, met: 1, notMet: 1 });
      assert.deepEqual(d.acceptanceCriteriaStatus.map((c) => [c.index, c.criterion, c.status]), [[0, 'tests pass', 'MET'], [1, 'docs updated', 'NOT_MET']]);
      assert.equal(d.acceptanceCriteriaStatus[0].note, 'CI green');
      assert.equal(d.comments.length, 3); assert.equal(d.commentsTotal, 3);
      assert.equal(d.comments[1].kind, 'decision');
      assert.ok(d.comments[0].text.includes('<script>'), 'returned as data; the UI renders it as text');
      assert.ok(!JSON.stringify(d).includes(FAKE_KEY));
      assert.deepEqual(d.notTracked, []);
      assert.equal(d.intervention, null);
      const legacy = (await call(`/api/v1/tasks/${ids.legacy}`)).json;
      assert.equal(legacy.task.dueAt, null); assert.deepEqual(legacy.comments, []); assert.ok(legacy.acceptanceCriteriaStatus.every((c) => c.status === 'PENDING' && c.by === null));
      assert.equal(legacy.task.interventionApprovalId, null);
    });

    test('a blocked task links to its approval request in detail, list and graph', async () => {
      const d = (await call(`/api/v1/tasks/${ids.gated}`)).json;
      assert.deepEqual(d.intervention, { kind: 'approval', approvalId: ids.approval, found: true, status: 'PENDING', action: 'deploy', target: 'prod' });
      assert.equal(makeRuntime(ws.dir, env).tasks.get(ids.gated).intervention.approvalId, ids.approval);
      const list = (await call('/api/v1/tasks?limit=500')).json.items;
      assert.equal(list.find((t) => t.id === ids.gated).interventionApprovalId, ids.approval);
      assert.equal(list.find((t) => t.id === ids.work).dueAt, '2027-03-01T12:00Z');
      const g = (await call('/api/v1/tasks/graph')).json;
      const node = g.nodes.find((n) => n.id === ids.gated);
      assert.equal(node.interventionApprovalId, ids.approval);
      assert.equal(g.nodes.find((n) => n.id === ids.work).dueAt, '2027-03-01T12:00Z');
      // Unblocking drops the link.
      makeRuntime(ws.dir, env).tasks.unblock(ids.gated, 'test');
      assert.equal((await call(`/api/v1/tasks/${ids.gated}`)).json.intervention, null);
      assert.ok(!('intervention' in makeRuntime(ws.dir, env).tasks.get(ids.gated)));
    });

    test('GET /tasks/{id}/history includes comments and decisions', async () => {
      const items = (await call(`/api/v1/tasks/${ids.work}/history?limit=500`)).json.items;
      const notes = items.filter((h) => h.kind === 'comment');
      assert.deepEqual(notes.map((n) => n.type).sort(), ['comment', 'comment', 'decision']);
      assert.ok(items.some((h) => h.kind === 'audit' && h.type === 'task.criterion'));
    });

    test('the API stays read-only for annotations', async () => {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const r = await new Promise((ok, ko) => {
          const req = request({ host: '127.0.0.1', port, path: `/api/v1/tasks/${ids.work}`, method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); });
          req.on('error', ko); req.end('{"dueAt":"2030-01-01"}');
        });
        assert.equal(r, 405, method);
      }
      assert.equal(makeRuntime(ws.dir, env).tasks.get(ids.work).dueAt, '2027-03-01T12:00Z');
    });
  });
}
