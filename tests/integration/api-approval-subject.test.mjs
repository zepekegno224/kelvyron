// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// An approval says what it lets happen: the task (objective, agent, planned provider, read-only or
// not, files, criteria) or the run and the mandate's scope, read from the state, never from the
// request. Seen live: an agent.execute approval showed only its target and a one-line reason, and
// its task (named only in the target) was "none" in the detail and missing from the task's approvals.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { MANDATE_SCOPE, requestMandate } from '../../runtime/core/orchestrator/autonomy.mjs';

const TOKEN = 'subject-token-0123456789abcdefghijklmnop';
let ws; let srv; let port; let ids;

function call(path) {
  return new Promise((ok, ko) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { Authorization: `Bearer ${TOKEN}` }, timeout: 20000 }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => ok({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', ko); req.end();
  });
}

before(async () => {
  ws = tempDir('bs-api-subject-');
  const env = bareEnv(ws.dir);
  writeTree(ws.dir, { 'README.md': '# subject fixture\n' });
  assert.equal(cli(['init', '--name', 'subject-fixture', '--objective', 'subjects'], { cwd: ws.dir, env }).code, 0);
  const overrides = { providers: { agents: { assignments: { 'senior-engineer': 'codex' } } } };
  const rt = makeRuntime(ws.dir, env, overrides);
  const write = rt.tasks.create({ title: 'Add the export', objective: 'Add a CSV export to the report page', type: 'implementation', assignedAgent: 'senior-engineer',
    acceptanceCriteria: ['export works', 'tests pass'], files: ['src/report.mjs'] });
  const read = rt.tasks.create({ title: 'Review the export', objective: 'Review it', type: 'code-review', acceptanceCriteria: ['reviewed'] });
  const exec = rt.approvals.request({ action: 'agent.execute', target: `task:${write.id}`, reason: 'Required to run the task' });
  const review = rt.approvals.request({ action: 'agent.execute', target: `task:${read.id}` });
  const run = rt.workflows.start('generic-plan', { objective: 'Plan the export', mode: 'GENERIC_MODE' });
  const mandate = requestMandate(rt, run.id, { requestedBy: 'an agent session', budgetUsd: 5 });
  ids = { write: write.id, read: read.id, exec: exec.id, review: review.id, run: run.id, mandate: mandate.id };
  srv = createApiServer({ root: ws.dir, env, token: TOKEN, overrides });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('an agent run approval names its task and what the run may do', async () => {
  const { json } = await call('/api/v1/approvals?limit=50');
  const a = json.items.find((x) => x.id === ids.exec);
  assert.equal(a.taskId, ids.write, 'the task named only in the target');
  assert.equal(a.subject.kind, 'task');
  assert.equal(a.subject.objective, 'Add a CSV export to the report page');
  assert.equal(a.subject.agent, 'senior-engineer'); assert.equal(a.subject.plannedProvider, 'codex');
  assert.equal(a.subject.readOnly, false);
  assert.deepEqual(a.subject.files, ['src/report.mjs']); assert.deepEqual(a.subject.acceptanceCriteria, ['export works', 'tests pass']);
  assert.equal(json.items.find((x) => x.id === ids.review).subject.readOnly, true, 'a review is read-only');
});

test('a mandate shows its run, its objective and its fixed scope, whatever the requester wrote', async () => {
  const { json } = await call('/api/v1/attention');
  const m = json.pendingApprovals.find((x) => x.id === ids.mandate);
  assert.equal(m.subject.kind, 'run'); assert.equal(m.subject.id, ids.run);
  assert.equal(m.subject.objective, 'Plan the export'); assert.equal(m.subject.workflowId, 'generic-plan');
  assert.equal(m.subject.mandateScope, MANDATE_SCOPE);
  assert.ok(m.subject.tasks > 0);
});

test('the task detail lists the agent run approvals of the task', async () => {
  const { json } = await call(`/api/v1/tasks/${ids.write}`);
  assert.ok(json.approvals.some((x) => x.id === ids.exec), JSON.stringify(json.approvals?.map((x) => x.id)));
});
