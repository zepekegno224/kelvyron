// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../helpers.mjs';
import { projectPaths } from '../../runtime/core/paths.mjs';
import { StateManager, FileStorage } from '../../runtime/core/state-manager/state-manager.mjs';
import { TaskEngine, detectCycle } from '../../runtime/core/task-engine/task-engine.mjs';
import { WorkflowEngine, evaluateCondition } from '../../runtime/core/workflow-engine/workflow-engine.mjs';
import { loadSchema } from '../../runtime/core/util/schemas.mjs';
import { ValidationEngine, aggregate } from '../../runtime/core/validation/validation-engine.mjs';
import { planBatch } from '../../runtime/core/parallelism/scheduler.mjs';
import { scorePriority } from '../../runtime/core/task-engine/prioritization.mjs';

function setup() {
  const t = tempDir();
  const paths = projectPaths(t.dir);
  const state = new StateManager({ storage: new FileStorage(paths), schemas: { tasks: loadSchema('task') } });
  const tasks = new TaskEngine({ state, config: { resources: { maxRetries: 1 }, qualityGates: { requireAcceptanceCriteria: true } } });
  return { ...t, paths, state, tasks };
}

test('state manager: atomic, revisioned, integrity checked, checkpoints restore', () => {
  const s = setup();
  try {
    s.state.put('notes', { id: 'a', v: 1 });
    s.state.put('notes', { id: 'b', v: 2 });
    assert.equal(s.state.revision('notes'), 2);
    const ck = s.state.checkpoint('test');
    s.state.update('notes', 'a', (n) => ({ ...n, v: 99 }));
    assert.equal(s.state.get('notes', 'a').v, 99);
    s.state.restoreCheckpoint(ck.id);
    assert.equal(s.state.get('notes', 'a').v, 1);
    assert.throws(() => s.state.transact(['notes'], () => {}, { expectedRevisions: { notes: 0 } }), /changed/);
    const f = join(s.paths.state, 'notes.json');
    writeFileSync(f, readFileSync(f, 'utf8').replace('"v": 1', '"v": 5'));
    assert.throws(() => s.state.get('notes', 'a'), (e) => e.code === 'INTEGRITY');
    assert.equal(s.state.verifyIntegrity().find((r) => r.collection === 'notes').status, 'FAIL');
  } finally { s.cleanup(); }
});

test('state manager rejects schema-invalid records', () => {
  const s = setup();
  try { assert.throws(() => s.state.put('tasks', { id: 'task-x', title: 'no fields' }), (e) => e.code === 'VALIDATION'); } finally { s.cleanup(); }
});

test('task engine: dependencies, readiness, transitions, claims, retries', () => {
  const s = setup();
  try {
    const a = s.tasks.create({ title: 'A', objective: 'do A' });
    const b = s.tasks.create({ title: 'B', objective: 'do B', dependencies: [a.id] });
    assert.equal(s.tasks.get(a.id).status, 'READY');
    assert.equal(s.tasks.get(b.id).status, 'BLOCKED');
    assert.throws(() => s.tasks.claim(b.id, { by: 't' }), /BLOCKED|dependencies/);
    s.tasks.claim(a.id, { by: 't', executionId: 'e1' });
    assert.throws(() => s.tasks.claim(a.id, { by: 't2' }), /already running/);
    s.tasks.transition(a.id, 'REVIEW');
    assert.throws(() => s.tasks.transition(a.id, 'COMPLETED'), /validation status/);
    s.tasks.setValidation(a.id, { status: 'PASS' });
    s.tasks.transition(a.id, 'COMPLETED');
    assert.equal(s.tasks.get(b.id).status, 'READY');
    assert.throws(() => s.tasks.transition(a.id, 'RUNNING'), /Invalid transition/);
    // bounded retries: maxRetries=1 -> 2 attempts total
    s.tasks.claim(b.id, { by: 't', executionId: 'e2' }); s.tasks.transition(b.id, 'FAILED');
    s.tasks.transition(b.id, 'READY'); s.tasks.claim(b.id, { by: 't', executionId: 'e3' }); s.tasks.transition(b.id, 'FAILED');
    assert.throws(() => s.tasks.transition(b.id, 'READY'), /retry budget/);
    // A claim that ends waiting (approval, question) did not fail: it is given back.
    const c = s.tasks.create({ title: 'C', objective: 'z', acceptanceCriteria: ['c'] });
    for (let i = 0; i < 3; i++) {
      s.tasks.claim(c.id, { by: 't', executionId: `w${i}` });
      s.tasks.block(c.id, i === 1 ? 'agent question (mission msn-x-1)' : 'awaiting approval apr-x-1 (agent.execute on task:x)');
      assert.equal(s.tasks.get(c.id).attempts, 0);
      s.tasks.unblock(c.id);
    }
    s.tasks.claim(c.id, { by: 't', executionId: 'w3' }); s.tasks.transition(c.id, 'FAILED');
    assert.equal(s.tasks.get(c.id).attempts, 1, 'a failed run still counts');
    s.tasks.transition(c.id, 'READY');
  } finally { s.cleanup(); }
});

test('task engine: idempotent creation and cycle prevention', () => {
  const s = setup();
  try {
    const a = s.tasks.create({ title: 'A', objective: 'x', idempotencyKey: 'k1' });
    const again = s.tasks.create({ title: 'A', objective: 'x', idempotencyKey: 'k1' });
    assert.equal(again.id, a.id); assert.equal(again.duplicate, true);
    const b = s.tasks.create({ title: 'B', objective: 'y', dependencies: [a.id] });
    assert.throws(() => s.tasks.addDependency(a.id, b.id), /Circular/);
    assert.deepEqual(detectCycle([{ id: 'x', dependencies: ['y'] }, { id: 'y', dependencies: ['x'] }]), ['x', 'y', 'x']);
  } finally { s.cleanup(); }
});

test('locked human priority cannot be changed by AI', () => {
  const s = setup();
  try {
    const a = s.tasks.create({ title: 'A', objective: 'x' });
    s.tasks.reprioritize(a.id, { score: 4.5, authority: 'HUMAN_OWNER' });
    assert.throws(() => s.tasks.reprioritize(a.id, { score: 1, authority: 'AI_RECOMMENDATION' }), /locked/);
    assert.ok(scorePriority({ businessImpact: 5, urgency: 5 }) > scorePriority({ businessImpact: 0, urgency: 0 }));
  } finally { s.cleanup(); }
});

test('workflow engine: built-in definitions validate; expansion handles sub-workflows and conditions', () => {
  const s = setup();
  try {
    const wf = new WorkflowEngine({ state: s.state, tasks: s.tasks });
    const list = wf.list();
    assert.ok(list.length >= 3, 'expected built-in workflows');
    assert.equal(evaluateCondition('!inputs.x', { inputs: {} }), true);
    assert.equal(evaluateCondition('profile.types includes SOFTWARE_PROJECT', { profile: { types: ['SOFTWARE_PROJECT'] } }), true);
    const run = wf.start('project-discovery', { inputs: { objective: 'understand repo' } });
    const ts = s.tasks.list({ workflowRunId: run.id });
    assert.equal(ts.length, Object.keys(run.taskMap).length);
    assert.ok(ts.some((t) => t.status === 'READY'));
    assert.equal(wf.refresh(run.id).status, 'RUNNING');
  } finally { s.cleanup(); }
});

test('validation engine never reports unexecuted checks as PASS', async () => {
  // Without a sandboxed runner a workspace-derived command is never executed on the host.
  const bare = new ValidationEngine();
  const nr = await bare.run('t', [{ method: 'command', command: 'true' }], '');
  assert.equal(nr.results[0].executionStatus, 'NOT_EXECUTED');
  assert.notEqual(nr.status, 'PASS');
  // Command outcomes come from the runner (the validation sandbox in production; a stub here).
  const v = new ValidationEngine({ commandRunner: async ({ command }) => ({ sandboxed: true, executionClass: 'WORKSPACE_DERIVED_EXECUTION', status: command === 'true' ? 0 : command === 'false' ? 1 : 127, stdout: '', stderr: '' }) });
  const r = await v.run('t', [{ method: 'command', command: 'definitely-not-a-real-binary-xyz' }, { method: 'nonEmpty' }], 'output');
  assert.notEqual(r.results[0].result, 'PASS');
  assert.notEqual(r.status, 'PASS');
  assert.equal((await v.run('t', [{ method: 'command', command: 'true' }], '')).status, 'PASS');
  assert.equal((await v.run('t', [{ method: 'command', command: 'false' }], '')).status, 'FAIL');
  const refused = new ValidationEngine({ commandRunner: async () => ({ sandboxed: false, executionClass: 'WORKSPACE_DERIVED_EXECUTION', status: null, error: 'refused: sandbox unavailable' }) });
  assert.equal((await refused.run('t', [{ method: 'command', command: 'true' }], '')).status, 'UNKNOWN', 'sandbox unavailable: not executed, never PASS');
  assert.equal((await v.run('t', [{ method: 'acceptance', criteria: ['c1'] }], { criteria: [{ criterion: 'c1', met: true }] })).status, 'UNKNOWN', 'no evidence -> not PASS');
  assert.equal((await v.run('t', [{ method: 'acceptance', criteria: ['c1'] }], { criteria: [{ criterion: 'c1', met: true, evidence: 'see file x' }] })).status, 'PASS');
  assert.equal((await v.run('t', [{ method: 'evidence' }], { findings: [{ statement: 'market is $5B', level: 'VERIFIED_FACT' }] })).status, 'FAIL');
  assert.equal((await v.run('t', [{ method: 'human' }], {})).status, 'UNKNOWN');
  assert.equal(aggregate([{ result: 'SKIP', executionStatus: 'NOT_EXECUTED' }]), 'UNKNOWN');
});

test('scheduler: respects concurrency and file conflicts', () => {
  const mk = (id, files, type = 'implementation', isolation) => ({ id, files, type, executionPolicy: { isolation } });
  const { selected, deferred } = planBatch([mk('a', ['x.js']), mk('b', ['x.js']), mk('c', ['y.js']), mk('d', [])], [], { maxConcurrency: 5 });
  assert.deepEqual(selected.map((t) => t.id), ['a', 'c']);
  assert.equal(deferred.length, 2);
  const iso = planBatch([mk('a', [], 'implementation', 'worktree'), mk('b', [], 'implementation', 'worktree')], []);
  assert.equal(iso.selected.length, 2);
  const lim = planBatch([mk('a', ['1'], 'analysis'), mk('b', ['2'], 'analysis'), mk('c', ['3'], 'analysis')], [], { maxConcurrency: 2 });
  assert.equal(lim.selected.length, 2);
});
