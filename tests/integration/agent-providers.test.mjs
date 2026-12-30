// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Claude Code and Codex Agent Execution Providers, tested against MOCK CLIs
// (tests/fixtures/fake-agent-cli.mjs) that reproduce the real argument conventions and event
// formats. These tests do not prove the real CLIs work; see tests/live/*.live.mjs for that.
import { test } from 'node:test';
import { criteriaStatus } from '../../runtime/core/task-engine/task-annotations.mjs';
import { reviewOf } from '../../runtime/core/orchestrator/autonomy.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, grantAll, initRepo, REPO, HUMAN } from '../helpers.mjs';
import { CAPABILITY_KEYS, earlyStopReason } from '../../runtime/adapters/agent-providers/base.mjs';
import { normalizeClaudeEvent } from '../../runtime/adapters/agent-providers/claude-code.mjs';
import { normalizeCodexEvent } from '../../runtime/adapters/agent-providers/codex.mjs';

const FAKE = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');
const agentsCfg = (extra = {}) => ({ providers: { agents: { order: ['claude-code', 'codex'], 'claude-code': { command: process.execPath, commandArgs: [FAKE, 'claude'] }, codex: { command: process.execPath, commandArgs: [FAKE, 'codex'] }, ...extra } } });

async function setup({ env = {}, agents = {}, overrides = {}, files } = {}) {
  const t = tempDir();
  initRepo(t.dir, files ?? { 'README.md': '# app\n', 'src/.keep': '' });
  // The fake CLI logs its arguments outside the workspace (read-only for review missions), in a
  // directory granted through the global-only security.sandboxExtraWritable test setting.
  const logDir = `${t.dir}.log`; mkdirSync(logDir, { recursive: true });
  const log = join(logDir, 'args.log');
  const e = scriptedEnv(t.dir, [], { FAKE_ARGS_LOG: log, ...env });
  const rt = makeRuntime(t.dir, e, { ...agentsCfg(agents), ...overrides, security: { ...(overrides.security ?? {}), sandboxExtraWritable: [logDir] } });
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);
  const execCalls = () => calls().filter((c) => c.argv.includes('-p') || c.argv[0] === 'exec');
  return { ...t, rt, env: e, calls, execCalls, cleanup: () => { t.cleanup(); rmSync(logDir, { recursive: true, force: true }); } };
}

function newTask(rt, extra = {}) {
  return rt.tasks.create({ title: 'Add feature file', objective: 'Create src/feature.txt', type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: ['src/feature.txt exists'], ...extra });
}

// Runs a task, granting the agent.execute approval it asks for (stands in for the human).
async function runApproved(rt, taskId) {
  let o = await rt.orchestrator.runTask(taskId);
  if (o.status === 'BLOCKED' && o.approval) { grantAll(rt); rt.tasks.unblock(taskId); o = await rt.orchestrator.runTask(taskId); }
  return o;
}

test('detection, authentication and explicit capability declaration (no identity leaked)', async () => {
  const s = await setup();
  try {
    for (const id of ['claude-code', 'codex']) {
      const p = s.rt.agentProviders.get(id);
      assert.equal(p.detect().available, true);
      const a = p.authStatus();
      assert.equal(a.authenticated, true);
      assert.doesNotMatch(JSON.stringify(a), /someone@example\.com|org-secret-id/);
      const caps = p.capabilities();
      for (const k of CAPABILITY_KEYS) assert.equal(typeof caps[k]?.supported, 'boolean', `${id}.${k} declared`);
      for (const [k, v] of Object.entries(caps)) if (!v.supported) assert.ok(v.reason, `${id}.${k} unsupported needs a reason`);
    }
    assert.equal(s.rt.agentProviders.get('codex').supports('costReporting'), false);
    assert.equal(s.rt.agentProviders.get('claude-code').supports('kelvyronGuardHook'), true);
    assert.equal(s.rt.agentProviders.get('codex').supports('kelvyronGuardHook'), false);
  } finally { s.cleanup(); }
  const out = await setup({ env: { FAKE_AUTH: 'out' } });
  try {
    assert.equal(out.rt.agentProviders.get('claude-code').authStatus().authenticated, false);
    assert.equal(out.rt.agentProviders.get('codex').authStatus().authenticated, false);
    assert.equal((await out.rt.agentProviders.get('codex').health()).status, 'NOT_AUTHENTICATED');
  } finally { out.cleanup(); }
});

test('event normalization from recorded real formats', () => {
  assert.deepEqual(normalizeClaudeEvent({ type: 'system', subtype: 'hook_started' }), null);
  assert.equal(normalizeClaudeEvent({ type: 'system', subtype: 'init', session_id: 's', model: 'm', permissionMode: 'plan', claude_code_version: '2.1.345', apiKeySource: 'none' }).type, 'session.started');
  const r = normalizeClaudeEvent({ type: 'result', subtype: 'success', is_error: false, session_id: 's', num_turns: 1, permission_denials: [] });
  assert.equal(r.type, 'result'); assert.equal(r.isError, false);
  assert.equal(normalizeCodexEvent({ type: 'thread.started', thread_id: 't' }).sessionId, 't');
  assert.equal(normalizeCodexEvent({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: 'OK' } }).text, 'OK');
  assert.equal(normalizeCodexEvent({ type: 'turn.completed', usage: { input_tokens: 12133, cached_input_tokens: 0, output_tokens: 5 } }).inputTokens, 12133);
});

test('Claude Code mission: authorization first, stream-json events, guard hook, usage, verification', async () => {
  const s = await setup({ agents: { default: 'claude-code' } });
  try {
    const task = newTask(s.rt);
    const first = await s.rt.orchestrator.runTask(task.id);
    assert.equal(first.status, 'BLOCKED');
    assert.equal(s.execCalls().length, 0, 'nothing executed before approval');
    grantAll(s.rt); s.rt.tasks.unblock(task.id);
    const o = await s.rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    const call = s.execCalls()[0];
    assert.ok(call.argv.includes('stream-json') && call.argv.includes('--verbose'));
    assert.equal(call.argv[call.argv.indexOf('--permission-mode') + 1], 'acceptEdits');
    assert.match(call.argv[call.argv.indexOf('--settings') + 1], /pretooluse-guard\.mjs/);
    assert.ok(!call.argv.includes('--no-session-persistence'), 'sessions persist so they can be continued');
    assert.equal(call.agentSession, '1'); assert.equal(call.hasClaudeCodeMarker, false);
    const m = s.rt.missions.list().at(-1);
    assert.equal(m.status, 'COLLECTED'); assert.equal(m.selection.source, 'default');
    assert.match(m.sessionId, /^[0-9a-f-]{36}$/);
    assert.equal(m.usage.inputTokens, 120); assert.equal(m.usage.costUsdReportedByProvider, 0.0123);
    assert.ok(m.progress.events >= 4 && m.progress.tools === 1);
    assert.deepEqual(m.verification.observedChanges, ['src/feature.txt']);
    const ev = s.rt.missions.events(m.id);
    assert.ok(['session.started', 'tool.started', 'tool.completed', 'message', 'result'].every((t) => ev.some((e) => e.type === t)));
    assert.equal(statSync(join(s.rt.paths.missions, m.id, 'events.jsonl')).mode & 0o077, 0, 'mission files are private');
    assert.equal(statSync(join(s.rt.paths.missions, m.id)).mode & 0o077, 0);
  } finally { s.cleanup(); }
});

test('Codex mission: exec --json events, sandbox, working directory, file changes, usage', async () => {
  const s = await setup({ agents: { default: 'codex' } });
  try {
    const task = newTask(s.rt);
    const o = await runApproved(s.rt, task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    const call = s.execCalls()[0];
    assert.equal(call.argv[0], 'exec');
    assert.equal(call.argv[call.argv.indexOf('--sandbox') + 1], 'workspace-write');
    assert.equal(call.argv[call.argv.indexOf('-C') + 1], s.dir);
    assert.ok(call.argv.includes('--json') && call.argv.includes('-o') && !call.argv.includes('--ephemeral'));
    const m = s.rt.missions.list().at(-1);
    assert.equal(m.provider, 'codex'); assert.equal(m.usage.inputTokens, 200); assert.equal(m.usage.outputTokens, 60);
    assert.deepEqual(m.progress.filesChanged, ['src/feature.txt']);
    assert.ok(s.rt.missions.events(m.id).some((e) => e.type === 'tool.completed' && e.input?.command === 'ls'));
  } finally { s.cleanup(); }
});

test('session continuation: same session, own approval, provider-specific resume syntax', async () => {
  for (const id of ['claude-code', 'codex']) {
    const s = await setup({ agents: { default: id } });
    try {
      // A task waiting for human review can be continued; a COMPLETED one cannot (M3).
      const done = newTask(s.rt);
      assert.equal((await runApproved(s.rt, done.id)).status, 'COMPLETED');
      await assert.rejects(s.rt.missions.continue(s.rt.missions.list().at(-1).id, 'more'), /COMPLETED; a closed task cannot be continued/);
      const task = newTask(s.rt, { title: 'Second feature', executionPolicy: { humanReview: true } });
      assert.equal((await runApproved(s.rt, task.id)).status, 'REVIEW');
      const m = s.rt.missions.list().at(-1);
      await assert.rejects(s.rt.missions.continue(m.id, 'Also add a newline'), /agent\.execute denied/);
      s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
      const c = await s.rt.missions.continue(m.id, 'Also add a newline');
      assert.equal(c.status, 'COLLECTED', JSON.stringify(c.mission.history));
      assert.equal(c.mission.parentMissionId, m.id);
      assert.equal(c.mission.sessionId, m.sessionId, 'same agent session');
      const call = s.execCalls().at(-1);
      if (id === 'claude-code') assert.equal(call.argv[call.argv.indexOf('--resume') + 1], m.sessionId);
      else { assert.deepEqual(call.argv.slice(0, 2), ['exec', 'resume']); assert.ok(call.argv.includes(m.sessionId)); assert.ok(call.argv.includes('sandbox_mode="workspace-write"')); }
    } finally { s.cleanup(); }
  }
});

test('error classification: auth, rate limit, crash, missing result, timeout, cancellation', async () => {
  const cases = [['auth-error', 'AUTH', false], ['rate-limit', 'RATE_LIMIT', true], ['crash', 'AGENT_ERROR', false], ['no-result', 'INVALID_OUTPUT', false]];
  for (const id of ['claude-code', 'codex']) {
    for (const [mode, cls, retryable] of cases) {
      const s = await setup({ env: { FAKE_MODE: mode }, agents: { default: id } });
      try {
        const task = newTask(s.rt);
        const o = await runApproved(s.rt, task.id);
        assert.equal(o.status, 'FAILED', `${id} ${mode}`);
        const m = s.rt.missions.list().at(-1);
        assert.equal(m.errorClass, cls, `${id} ${mode}: ${JSON.stringify(m.history.at(-1))}`);
        if (mode !== 'no-result') assert.equal(m.retryable, retryable, `${id} ${mode} retryable`);
      } finally { s.cleanup(); }
    }
  }
  const s = await setup({ env: { FAKE_MODE: 'slow' }, agents: { default: 'claude-code' } });
  try {
    const task = newTask(s.rt, { timeoutMs: 1500 });
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
    const started = Date.now();
    const o = await s.rt.orchestrator.runTask(task.id);
    assert.ok(Date.now() - started < 12000); assert.match(o.reason, /TIMED_OUT/);
    const m = s.rt.missions.list().at(-1);
    assert.equal(m.errorClass, 'TIMEOUT'); assert.ok(m.sessionId, 'session captured live before the timeout'); assert.equal(m.resumable, true);
    const t2 = newTask(s.rt, { title: 'Second' });
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${t2.id}` }); grantAll(s.rt);
    const running = s.rt.orchestrator.runTask(t2.id);
    await new Promise((r) => setTimeout(r, 800));
    const live = s.rt.missions.list().at(-1);
    assert.equal(live.status, 'RUNNING');
    assert.equal(s.rt.missions.cancel(live.id).status, 'CANCELLED');
    const o2 = await running;
    assert.equal(o2.status, 'FAILED');
    assert.equal(s.rt.missions.list().at(-1).errorClass, 'CANCELLED');
  } finally { s.cleanup(); }
});

test('selection: pinned provider is never silently replaced; explicit fallback is recorded', async () => {
  // Codex pinned per task but not authenticated (FAKE_AUTH applies to both mocks, so pin with a broken command instead).
  const s = await setup({ agents: { codex: { command: '/nonexistent/codex' } } });
  try {
    const task = newTask(s.rt, { executionPolicy: { provider: 'codex' } });
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
    const o = await s.rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'BLOCKED'); assert.match(o.reason, /codex \(selected by task\).*No fallback is configured/);
    assert.equal(s.execCalls().length, 0, 'claude-code was not used instead');
  } finally { s.cleanup(); }
  const f = await setup({ agents: { codex: { command: '/nonexistent/codex' }, fallback: { codex: ['claude-code'] } } });
  try {
    const task = newTask(f.rt, { executionPolicy: { provider: 'codex' } });
    const o = await runApproved(f.rt, task.id);
    assert.equal(o.status, 'COMPLETED');
    const m = f.rt.missions.list().at(-1);
    assert.equal(m.provider, 'claude-code'); assert.equal(m.selection.fellBackFrom, 'codex'); assert.match(m.selection.fallbackReason, /not available/);
    assert.ok(f.rt.audit.read({ type: 'mission.provider.fallback' }).length >= 1, 'fallback audited');
  } finally { f.cleanup(); }
});

test('selection: per-agent assignment, per-task override, capability-based choice', async () => {
  const s = await setup({ agents: { order: ['codex', 'claude-code'], assignments: { 'senior-engineer': 'codex' } } });
  try {
    const a = newTask(s.rt);
    await runApproved(s.rt, a.id);
    assert.deepEqual([s.rt.missions.list().at(-1).provider, s.rt.missions.list().at(-1).selection.source], ['codex', 'agent']);
    const b = newTask(s.rt, { title: 'B', executionPolicy: { provider: 'claude-code' } });
    await runApproved(s.rt, b.id);
    assert.deepEqual([s.rt.missions.list().at(-1).provider, s.rt.missions.list().at(-1).selection.source], ['claude-code', 'task']);
    const c = newTask(s.rt, { title: 'C', assignedAgent: null, executionPolicy: { requiredCapabilities: ['costReporting'] } });
    await runApproved(s.rt, c.id);
    assert.deepEqual([s.rt.missions.list().at(-1).provider, s.rt.missions.list().at(-1).selection.source], ['claude-code', 'capability'], 'codex is first in order but cannot report cost');
  } finally { s.cleanup(); }
});

test('native permissions: bypass modes are refused unless the global security config allows them', async () => {
  const s = await setup({ agents: { default: 'claude-code', 'claude-code': { command: process.execPath, commandArgs: [FAKE, 'claude'], permissionMode: 'bypassPermissions' } } });
  try {
    const task = newTask(s.rt);
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
    const o = await s.rt.orchestrator.runTask(task.id);
    assert.notEqual(o.status, 'COMPLETED'); assert.match(JSON.stringify(o), /disables its permission checks/);
    assert.equal(s.execCalls().length, 0);
  } finally { s.cleanup(); }
  const c = await setup({ agents: { default: 'codex', codex: { command: process.execPath, commandArgs: [FAKE, 'codex'], sandbox: 'danger-full-access' } } });
  try {
    const task = newTask(c.rt);
    c.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(c.rt);
    assert.match(JSON.stringify(await c.rt.orchestrator.runTask(task.id)), /disables sandboxing/);
  } finally { c.cleanup(); }
});

test('read-only review missions: plan mode / read-only sandbox, and file changes fail the review', async () => {
  for (const id of ['claude-code', 'codex']) {
    const s = await setup({ agents: { default: id } });
    try {
      const task = s.rt.tasks.create({ title: 'Review', objective: 'Review src', type: 'code-review', assignedAgent: 'qa-engineer', acceptanceCriteria: ['reviewed'] });
      assert.equal((await runApproved(s.rt, task.id)).status, 'COMPLETED');
      const call = s.execCalls().at(-1);
      if (id === 'claude-code') assert.equal(call.argv[call.argv.indexOf('--permission-mode') + 1], 'plan');
      else assert.equal(call.argv[call.argv.indexOf('--sandbox') + 1], 'read-only');
      assert.equal(s.rt.missions.list().at(-1).kind, 'review');
    } finally { s.cleanup(); }
  }
  const w = await setup({ env: { FAKE_MODE: 'review-writes' }, agents: { default: 'codex' } });
  try {
    const task = w.rt.tasks.create({ title: 'Review', objective: 'Review src', type: 'code-review', assignedAgent: 'qa-engineer', acceptanceCriteria: ['reviewed'] });
    const o = await runApproved(w.rt, task.id);
    // Prevention, not detection: the workspace is mounted read-only, the write fails (EROFS) and
    // nothing reaches the disk.
    assert.equal(o.status, 'FAILED');
    assert.equal(existsSync(join(w.dir, 'reviewer-was-here.txt')), false, 'read-only workspace: the file was never written');
  } finally { w.cleanup(); }
});

test('duplicate execution guard and recovery keep the session for a human-driven continuation', async () => {
  const s = await setup({ agents: { default: 'claude-code' } });
  try {
    const task = newTask(s.rt);
    const m1 = s.rt.missions.create(task, {});
    s.rt.missions.setStatus(m1.id, 'RUNNING', { pid: 999999, sessionId: 'sess-1' });
    const m2 = s.rt.missions.create(task, {});
    await assert.rejects(s.rt.missions.execute(m2, { task }), /already RUNNING/);
    const r = s.rt.recovery.recover();
    assert.ok(r.missions.some((x) => x.id === m1.id && /session sess-1 can be continued/.test(x.action)));
    const after = s.rt.state.get('missions', m1.id);
    assert.equal(after.errorClass, 'INTERRUPTED'); assert.equal(after.resumable, true);
  } finally { s.cleanup(); }
});

test('cross-provider collaboration: Claude Code implements, Codex reviews, consolidation agrees', async () => {
  const s = await setup();
  try {
    const { run } = await s.rt.orchestrator.plan('Add feature file', { workflowId: 'cross-provider-review' });
    for (let i = 0; i < 4; i++) { await s.rt.orchestrator.runWorkflow(run.id); grantAll(s.rt); }
    const tasks = s.rt.tasks.list({ workflowRunId: run.id });
    const byKey = Object.fromEntries(tasks.map((t) => [t.workflowKey, t]));
    assert.equal(byKey.implement.status, 'COMPLETED', JSON.stringify(byKey.implement.history.at(-1)));
    assert.equal(byKey.review.status, 'COMPLETED', JSON.stringify(byKey.review.history.at(-1)));
    assert.equal(byKey.consolidate.status, 'COMPLETED', JSON.stringify(byKey.consolidate.history.at(-1)));
    const out = byKey.consolidate.result.output;
    assert.equal(out.implementation.provider, 'claude-code'); assert.equal(out.review.provider, 'codex');
    assert.equal(out.independentProviders, true); assert.deepEqual(out.conflicts, []); assert.deepEqual(out.appliedChanges, []);
    assert.ok(s.rt.deliverables.list().some((d) => d.taskId === byKey.consolidate.id));
  } finally { s.cleanup(); }
});

test('cross-provider collaboration: conflicting review is escalated, nothing applied, human decides', async () => {
  const s = await setup({ env: { FAKE_MODE: 'ok' } });
  try {
    const { run } = await s.rt.orchestrator.plan('Add feature file', { workflowId: 'cross-provider-review', inputs: { providers: { implement: 'claude-code', review: 'codex' } } });
    // Implementation with the normal mock, then switch the reviewer mock to reject.
    await s.rt.orchestrator.runWorkflow(run.id); grantAll(s.rt);
    await s.rt.orchestrator.runWorkflow(run.id);
    const byKey = () => Object.fromEntries(s.rt.tasks.list({ workflowRunId: run.id }).map((t) => [t.workflowKey, t]));
    assert.equal(byKey().implement.status, 'COMPLETED');
    s.rt.agentProviders.get('codex').env = { ...s.rt.agentProviders.get('codex').env, FAKE_MODE: 'review-reject' };
    grantAll(s.rt);
    await s.rt.orchestrator.runWorkflow(run.id);
    assert.equal(byKey().review.status, 'COMPLETED', 'the review itself ran correctly');
    await s.rt.orchestrator.runWorkflow(run.id);
    const c = byKey().consolidate;
    assert.equal(c.status, 'BLOCKED', JSON.stringify(c.history.slice(-3)) + JSON.stringify(c.result)); assert.match(c.blockedReason, /conflicts between providers/);
    const pending = s.rt.approvals.list({ status: 'PENDING' }).find((a) => a.target.startsWith('conflict:'));
    assert.ok(pending, 'human decision requested');
    assert.ok(s.rt.bus.inbox('human-owner').some((m) => m.type === 'ESCALATION'));
    const kinds = c.result.output.conflicts.map((x) => x.kind).sort();
    assert.deepEqual(kinds, ['criterion-disagreement', 'criterion-disagreement', 'high-severity-finding', 'review-verdict']);
    assert.equal(readFileSync(join(s.dir, 'src/feature.txt'), 'utf8').startsWith('implemented'), true, 'implementation left as is, review recommendation not applied');
    grantAll(s.rt);
    await s.rt.orchestrator.runWorkflow(run.id);
    const done = byKey().consolidate;
    assert.equal(done.status, 'COMPLETED');
    assert.equal(done.result.output.resolution.decision, 'ACCEPTED_BY_HUMAN');
  } finally { s.cleanup(); }
});

test('parallel execution across providers: one session per provider, both providers at once', async () => {
  const s = await setup({ env: { FAKE_MODE: 'ok' } });
  try {
    const mk = (title, provider, file) => s.rt.tasks.create({ title, objective: title, type: 'implementation', assignedAgent: 'senior-engineer', files: [file], acceptanceCriteria: ['done'], executionPolicy: { provider } });
    const tasks = [mk('A', 'claude-code', 'a/'), mk('B', 'codex', 'b/'), mk('C', 'claude-code', 'c/')];
    const run = { id: 'par' };
    for (const x of tasks) s.rt.state.update('tasks', x.id, (y) => ({ ...y, workflowRunId: run.id }));
    s.rt.state.put('workflowRuns', { id: run.id, workflowId: 'adhoc', version: '1.0.0', status: 'RUNNING', startedAt: new Date().toISOString(), taskMap: {}, failurePolicy: 'CONTINUE' });
    const { planBatch } = await import('../../runtime/core/parallelism/scheduler.mjs');
    const o = s.rt.orchestrator;
    const plan = planBatch(s.rt.tasks.ready(run.id), [], { maxConcurrency: 5, providerLimits: { ...o.agentLimits(), agent: 3 }, providerOf: (t) => ['agent', `agent:${o.plannedAgentProvider(t)}`] });
    assert.deepEqual(plan.selected.map((t) => t.title).sort(), ['A', 'B'], 'claude-code and codex together, second claude-code task deferred');
    assert.match(plan.deferred[0].reason, /agent:claude-code limit/);
  } finally { s.cleanup(); }
});

// Seen live (todo-md, 2026-12-17): an agent asked to try its CLI on a real TODO.md had nowhere to
// write sample data (the project failed the scope check, /tmp was refused by the guard and the CLI).
test('scratch directory: a writing mission uses it freely, it is not a change and is removed; a directory KELVYRON did not make is left alone', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const c = await setup({ env: { FAKE_MODE: 'scratch' } });
  try {
    const t = newTask(c.rt);
    const o = await runApproved(c.rt, t.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    assert.deepEqual(c.calls().filter((x) => x.kind === 'scratch').map((x) => x.dir), ['.kelvyron-scratch'], 'the prompt named it and the agent wrote there');
    const m = c.rt.missions.list().find((x) => x.taskId === t.id && x.status === 'COLLECTED');
    assert.deepEqual(m.verification.observedChanges, ['src/feature.txt'], 'the scratch files are not changes');
    assert.equal(existsSync(join(c.dir, '.kelvyron-scratch')), false, 'removed when the mission ends');
    // A directory of the same name that KELVYRON did not make: kept as is, and no scratch line.
    mkdirSync(join(c.dir, '.kelvyron-scratch')); writeFileSync(join(c.dir, '.kelvyron-scratch', 'mine.txt'), 'keep\n');
    const t2 = newTask(c.rt, { title: 'Second feature' });
    await runApproved(c.rt, t2.id);
    assert.equal(readFileSync(join(c.dir, '.kelvyron-scratch', 'mine.txt'), 'utf8'), 'keep\n');
    assert.deepEqual(c.calls().filter((x) => x.kind === 'scratch').map((x) => x.dir), ['.kelvyron-scratch', null]);
  } finally { c.cleanup(); }
});

test('scratch directory: a read-only review has none', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const c = await setup({ env: { FAKE_MODE: 'review-approve', FAKE_PROMPT_LOG: '' } });
  try {
    const t = newTask(c.rt, { type: 'code-review', title: 'Review it', files: [] });
    await runApproved(c.rt, t.id);
    const m = c.rt.missions.list().find((x) => x.taskId === t.id && x.status === 'COLLECTED');
    assert.equal(m.readOnly, true);
    assert.equal(existsSync(join(c.dir, '.kelvyron-scratch')), false);
  } finally { c.cleanup(); }
});

// Seen live (todo-md-13, 2026-12-17): Codex assessed every criterion of a review but wrote "L’absence"
// for "L'absence"; the two criteria were read as not assessed and the review failed.
test('a review that reports its criteria with other typography and in another order is matched to them', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const c = await setup({ env: { FAKE_MODE: 'review-typography', FAKE_PROMPT_LOG: '' } });
  try {
    const t = newTask(c.rt, { type: 'code-review', title: 'Review it', files: [], acceptanceCriteria: ["L'absence de dépendance est vérifiée", "Une conclusion dit s'il reste des points bloquants"] });
    await runApproved(c.rt, t.id);
    const done = c.rt.tasks.get(t.id);
    assert.equal(done.status, 'COMPLETED', JSON.stringify(done.result?.output?.criteria));
    assert.deepEqual(done.result.output.criteria.map((x) => [x.criterion, x.met]), [["L'absence de dépendance est vérifiée", true], ["Une conclusion dit s'il reste des points bloquants", true]]);
    assert.ok(done.result.output.criteria.every((x) => x.evidence.startsWith('assessed by the reviewer as met')));
  } finally { c.cleanup(); }
});

// Seen live (carnet trial, 2026-12-25): a reviewer of 8 criteria answered with 12 rephrased entries;
// none could be matched and the run stopped on "not assessed by the reviewer".
const TWO = ['The change is readable', 'The tests are reported'];
// uses: 5 is what an approval derived from the mandate or the plan allows; a manual one allows 1.
async function reviewWith(mode, uses = 5) {
  const c = await setup({ env: { FAKE_MODE: mode } });
  const t = newTask(c.rt, { type: 'code-review', title: 'Review it', files: [], acceptanceCriteria: TWO });
  await c.rt.orchestrator.runTask(t.id);
  for (const a of c.rt.approvals.list({ status: 'PENDING' })) c.rt.approvals.grant(a.id, { approver: HUMAN, maxUses: uses });
  c.rt.tasks.unblock(t.id);
  await c.rt.orchestrator.runTask(t.id);
  // Without the mission that only waited for the approval.
  const missions = c.rt.missions.list().filter((m) => m.taskId === t.id && m.startedAt);
  return { c, done: c.rt.tasks.get(t.id), missions };
}

test('a review whose rephrased criteria carry their numbers is matched without asking again', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const { c, done, missions } = await reviewWith('review-numbered');
  try {
    assert.equal(done.status, 'COMPLETED', JSON.stringify(done.result));
    assert.deepEqual(done.result.output.criteria.map((x) => [x.criterion, x.met]), [[TWO[0], true], [TWO[1], true]]);
    assert.equal(missions.length, 1);
  } finally { c.cleanup(); }
});

test('a review that leaves criteria unassessed is asked once more, told which ones', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const { c, done, missions } = await reviewWith('review-rephrased-once');
  try {
    assert.equal(done.status, 'COMPLETED', JSON.stringify(done.result));
    assert.equal(missions.length, 2);
    assert.ok(done.result.output.criteria.every((x) => x.evidence.startsWith('assessed by the reviewer as met')));
    const refused = c.rt.audit.read({ type: 'review.answer.refused' });
    assert.equal(refused.length, 1);
    assert.match(refused[0].data.issues[0], /acceptance criterion 1 is not assessed: The change is readable/);
  } finally { c.cleanup(); }
});

test('a review that still leaves criteria unassessed fails, after one second ask only', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const { c, done, missions } = await reviewWith('review-rephrased');
  try {
    assert.equal(done.status, 'FAILED');
    assert.equal(done.validation.status, 'FAIL');
    assert.equal(missions.length, 2);
    assert.ok(done.result.output.criteria.every((x) => x.evidence === 'not assessed by the reviewer'));
  } finally { c.cleanup(); }
});

test('a review is not asked again when its approval has no use left', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const { c, done, missions } = await reviewWith('review-rephrased-once', 1);
  try {
    assert.equal(done.status, 'FAILED');
    assert.equal(done.validation.status, 'FAIL');
    assert.equal(missions.length, 1);
  } finally { c.cleanup(); }
});

// Seen live (carnet trial, 2026-12-30): a reviewer left one bracket open in its result block. KELVYRON
// said "no result block", did not ask again, and the delivery stopped until a person retried it.
test('a review whose answer cannot be read is asked once more, told why', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  for (const [mode, why] of [['unreadable-once', 'unreadable result block (not valid JSON)'], ['no-result-once', 'no result block']]) {
    const { c, done, missions } = await reviewWith(mode);
    try {
      assert.equal(done.status, 'COMPLETED', `${mode}: ${JSON.stringify(done.result)}`);
      assert.equal(missions.length, 2, mode);
      assert.equal(missions[0].reason ?? missions[0].history.at(-1).reason, why, mode);
      const refused = c.rt.audit.read({ type: 'review.answer.refused' });
      assert.equal(refused.length, 1, mode);
      assert.deepEqual(refused[0].data.issues, [`${why}: end the answer with exactly one result block in the required format`]);
    } finally { c.cleanup(); }
  }
});

test('a review still unreadable after the second ask fails and says so; without a use left it is not asked again', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  for (const [mode, uses, asked] of [['unreadable', 5, 2], ['unreadable-once', 1, 1]]) {
    const { c, done, missions } = await reviewWith(mode, uses);
    try {
      assert.equal(done.status, 'FAILED', mode);
      assert.equal(missions.length, asked, mode);
      assert.match(done.result.error, /FAILED: unreadable result block \(not valid JSON\)$/, mode);
    } finally { c.cleanup(); }
  }
});

// Seen live: a review that could check 2 criteria of 8 (read-only: no temporary directory, no server)
// was marked successful.
test('a review that could not check a criterion is not a success: it waits for a decision', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const { c, done, missions } = await reviewWith('review-unchecked');
  try {
    assert.equal(done.status, 'REVIEW', JSON.stringify(done.result));
    assert.equal(done.validation.status, 'UNKNOWN');
    assert.equal(missions.length, 1, 'not asked again: it assessed every criterion');
    assert.deepEqual(done.result.output.criteria.map((x) => [x.met, x.evidence]), [[true, 'assessed by the reviewer as met: inspected src/feature.txt'], [null, 'NOT CHECKED by the reviewer: cannot create a temporary directory']]);
    assert.deepEqual(done.validation.results.find((r) => r.method === 'acceptance').evidence.notChecked, [TWO[1]]);
  } finally { c.cleanup(); }
});

// Seen live: a criterion the reviewer found unmet was recorded "met": true, with the evidence
// "assessed by the reviewer as NOT met".
test('a review that finds a criterion unmet records it as unmet and is still a success', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const { c, done, missions } = await reviewWith('review-unmet');
  try {
    assert.equal(done.status, 'COMPLETED', JSON.stringify(done.result));
    assert.equal(done.validation.status, 'PASS');
    assert.equal(missions.length, 1);
    assert.deepEqual(done.result.output.criteria.map((x) => [x.met, x.evidence]), [[true, 'assessed by the reviewer as met: inspected src/feature.txt'], [false, 'assessed by the reviewer as NOT met: no test is reported']]);
    assert.deepEqual(done.validation.results.find((r) => r.method === 'acceptance').evidence.foundNotMet, [TWO[1]]);
    assert.deepEqual(criteriaStatus(done).map((x) => x.outcome), ['MET', 'NOT_MET']);
    assert.equal(reviewOf(done.result.output).verdict, 'REQUEST_CHANGES', 'a successful review still says it asks for changes');
    assert.ok(!JSON.stringify(done.result.output.testsRunByKelvyron ?? []).includes('claimed-by-the-agent'), 'only KELVYRON says what it ran');
  } finally { c.cleanup(); }
});

// A review runs read-only and could not run tests that write files (seen live with Codex: EROFS on
// /tmp). KELVYRON runs them before the review, in its validation sandbox on a disposable copy, and
// gives the results to the reviewer.
test('review: KELVYRON runs the tests of the reviewed task first and gives the results to the reviewer', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const c = await setup({ env: { FAKE_MODE: 'review-tests' } });
  try {
    const impl = newTask(c.rt, { testCommand: 'test -s src/feature.txt && echo kept > /tmp/probe.txt && echo kept > copy-only.txt' });
    assert.equal((await runApproved(c.rt, impl.id)).status, 'COMPLETED');
    const rev = newTask(c.rt, { type: 'code-review', title: 'Review it', files: [], dependencies: [impl.id], acceptanceCriteria: ['The change is readable'] });
    await runApproved(c.rt, rev.id);
    const done = c.rt.tasks.get(rev.id);
    assert.equal(done.status, 'COMPLETED', JSON.stringify(done.result));
    const cmd = 'test -s src/feature.txt && echo kept > /tmp/probe.txt && echo kept > copy-only.txt';
    assert.deepEqual(done.result.output.testsRun, [`${cmd} => PASSED`], 'the reviewer got the result in its context');
    assert.deepEqual(done.result.output.testsRunByKelvyron.map((r) => [r.command, r.result, r.exitCode]), [[cmd, 'PASS', 0]]);
    assert.equal(existsSync(join(c.dir, 'copy-only.txt')), false, 'the tests ran on a disposable copy');
  } finally { c.cleanup(); }
});

test('review: a test that fails before the review is reported to the reviewer and does not fail the review', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const c = await setup({ env: { FAKE_MODE: 'review-tests' } });
  try {
    const impl = newTask(c.rt, { testCommand: 'test ! -e src/broken.txt' });
    assert.equal((await runApproved(c.rt, impl.id)).status, 'COMPLETED');
    writeFileSync(join(c.dir, 'src', 'broken.txt'), 'x\n');
    const rev = newTask(c.rt, { type: 'code-review', title: 'Review it', files: [], dependencies: [impl.id], acceptanceCriteria: ['The change is readable'] });
    await runApproved(c.rt, rev.id);
    const done = c.rt.tasks.get(rev.id);
    assert.equal(done.status, 'COMPLETED', JSON.stringify(done.result));
    assert.deepEqual(done.result.output.testsRun, ['test ! -e src/broken.txt => FAILED']);
    assert.deepEqual(done.result.output.testsRunByKelvyron.map((r) => [r.result, r.exitCode]), [['FAIL', 1]]);
  } finally { c.cleanup(); }
});

test('review: without a test command, nothing runs before it', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const c = await setup({ env: { FAKE_MODE: 'review-tests' } });
  try {
    const rev = newTask(c.rt, { type: 'code-review', title: 'Review it', files: [], acceptanceCriteria: ['The change is readable'] });
    await runApproved(c.rt, rev.id);
    const done = c.rt.tasks.get(rev.id);
    assert.equal(done.status, 'COMPLETED');
    assert.deepEqual(done.result.output.testsRun, []);
    assert.equal(done.result.output.testsRunByKelvyron, undefined);
  } finally { c.cleanup(); }
});

// Seen live (xconflict-1, 2026-12-17): in a French project Codex wrote the criteria of its review in
// French; consolidation compared the exact text and escalated two "criterion-not-assessed" conflicts.
for (const [mode, expected] of [['review-translated', []], ['review-translated-not', ['criterion-disagreement']], ['review-translated-unchecked', ['criterion-not-assessed']]]) {
  test(`cross-provider consolidation matches criteria a reviewer translated (${mode})`, { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
    const s = await setup({ env: { FAKE_MODE: 'ok' } });
    try {
      const { run } = await s.rt.orchestrator.plan('Add feature file', { workflowId: 'cross-provider-review', inputs: { providers: { implement: 'claude-code', review: 'codex' } } });
      await s.rt.orchestrator.runWorkflow(run.id); grantAll(s.rt);
      await s.rt.orchestrator.runWorkflow(run.id);
      s.rt.agentProviders.get('codex').env = { ...s.rt.agentProviders.get('codex').env, FAKE_MODE: mode };
      for (let i = 0; i < 3; i++) { await s.rt.orchestrator.runWorkflow(run.id); grantAll(s.rt, (a) => a.action === 'agent.execute'); }
      const tasks = () => Object.fromEntries(s.rt.tasks.list({ workflowRunId: run.id }).map((t) => [t.workflowKey, t]));
      let byKey = tasks();
      if (mode === 'review-translated-unchecked') {
        // The review waits for the person; once accepted, consolidation still sees the criterion as not assessed.
        assert.equal(byKey.review.status, 'REVIEW', JSON.stringify(byKey.review.history.at(-1)));
        s.rt.orchestrator.review(byKey.review.id, { accept: true, approver: HUMAN });
        for (let i = 0; i < 2; i++) { await s.rt.orchestrator.runWorkflow(run.id); grantAll(s.rt, (a) => a.action === 'agent.execute'); }
        byKey = tasks();
      }
      assert.equal(byKey.review.status, 'COMPLETED', JSON.stringify(byKey.review.history.at(-1)));
      const report = byKey.consolidate.result.output;
      assert.deepEqual(report.conflicts.map((c) => c.kind), expected, JSON.stringify(report.conflicts));
      assert.equal(byKey.consolidate.status, expected.length ? 'BLOCKED' : 'COMPLETED');
    } finally { s.cleanup(); }
  });
}

test('an agent CLI that dies at startup: the mission gives its own error message, not "no result block"', async () => {
  for (const id of ['claude-code', 'codex']) {
    for (const [mode, want] of [
      ['broken-install', /^the agent stopped with exit code 1 before giving its result: Error: Missing optional dependency @openai\/codex-linux-x64\. Reinstall Codex: npm install -g @openai\/codex@latest$/],
      ['crash', id === 'codex' ? /^the agent stopped with exit code 101 before giving its result: panic$/ : /^the agent stopped with exit code 3 before giving its result: fatal: internal error$/],
    ]) {
      const s = await setup({ env: { FAKE_MODE: mode }, agents: { default: id } });
      try {
        const o = await runApproved(s.rt, newTask(s.rt).id);
        assert.equal(o.status, 'FAILED');
        assert.match(s.rt.missions.list().at(-1).reason, want, `${id} ${mode}`);
        assert.match(o.reason, /before giving its result/, 'the task says it too');
      } finally { s.cleanup(); }
    }
  }
});

test('earlyStopReason: signal, silent exit, colours and control characters, length; nothing for a normal end', () => {
  assert.equal(earlyStopReason({ exitCode: 0, stderrTail: 'Error: x' }), null);
  assert.equal(earlyStopReason({ exitCode: null, stderrTail: '' }), null, 'the process never started: raw.error says why');
  assert.equal(earlyStopReason({ exitCode: 1, timedOut: true }), null);
  assert.equal(earlyStopReason({ exitCode: 1, cancelled: true }), null);
  assert.equal(earlyStopReason({ exitCode: 2 }), 'the agent stopped with exit code 2 before giving its result (it wrote no error message)');
  assert.equal(earlyStopReason({ exitCode: null, signal: 'SIGKILL', stderrTail: 'last words\n' }), 'the agent was stopped by SIGKILL before giving its result: last words');
  assert.equal(earlyStopReason({ exitCode: 1, stderrTail: '\x1b[31mTypeError [ERR_X]: bad\x1b[0m\n    at f (a.js:1:1)\n' }), 'the agent stopped with exit code 1 before giving its result: TypeError [ERR_X]: bad');
  const long = earlyStopReason({ exitCode: 1, stderrTail: `Error: ${'a'.repeat(900)}\x1b]0;t\x07` });
  assert.ok(long.length < 400); assert.ok(!/[\x00-\x1f]/.test(long));
});
