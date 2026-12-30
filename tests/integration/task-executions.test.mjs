// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Visibility and cancellation of AI-provider task runs, analysis tasks executed as a
// read-only agent mission (providers.ai.useAgentsForAnalysis), and why a task cannot start.
// AI calls use the scripted TEST DOUBLE; the agent is the MOCK Claude Code CLI
// (tests/fixtures/fake-agent-cli.mjs) in the real mission sandbox. No live provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, bareEnv, makeRuntime, grantAll, HUMAN, initRepo, REPO, TEST_ENV_PASSTHROUGH } from '../helpers.mjs';
import { AIService } from '../../runtime/adapters/ai-providers/ai-service.mjs';
import { missionPrompt } from '../../runtime/adapters/agent-providers/base.mjs';
import { auditToEvent } from '../../runtime/api/web-layer.mjs';
import { executionView } from '../../runtime/core/execution/execution-tracker.mjs';
import { EVIDENCE_RULES } from '../../runtime/core/orchestrator/work-schema.mjs';
import { languageRule } from '../../runtime/core/util/writing.mjs';

const FAKE = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not reached'); await sleep(50); } }
const noBwrap = !existsSync('/usr/bin/bwrap') && 'bwrap not installed (missions require the sandbox)';

// Workspace with no AI provider key (Ollama on a closed port) and the MOCK Claude Code CLI.
function agentSetup({ fake = {}, ai = {}, codex = '/nonexistent/codex-cli' } = {}) {
  const t = tempDir('bs-exe-');
  initRepo(t.dir, { 'README.md': '# newsletter\n' });
  const logDir = `${t.dir}.log`; mkdirSync(logDir, { recursive: true });
  const env = bareEnv(t.dir, { FAKE_ARGS_LOG: join(logDir, 'args.log'), FAKE_PROMPT_LOG: join(logDir, 'prompt.log'), ...fake });
  const overrides = { providers: { ai, agents: { order: ['claude-code', 'codex'], 'claude-code': { command: process.execPath, commandArgs: [FAKE, 'claude'] }, codex: codex === 'fake' ? { command: process.execPath, commandArgs: [FAKE, 'codex'] } : { command: codex } } }, security: { sandboxExtraWritable: [logDir], agentEnvPassthrough: TEST_ENV_PASSTHROUGH } };
  const rt = makeRuntime(t.dir, env, overrides);
  return { ...t, env, overrides, rt, logDir, cleanup: () => { t.cleanup(); rmSync(logDir, { recursive: true, force: true }); } };
}

test('AIService reports every attempt (start and end) with provider, model, role and outcome, and honours cancellation', async () => {
  const providers = new Map([['p', { remote: false, async generate({ model }) { if (model === 'bad') return { json: { nope: 1 } }; return { json: { ok: true }, provider: 'p', model }; } }]]);
  const registry = { discovered: new Set(['p']), entries: () => [] };
  const ai = new AIService({ providers, registry, guard: { authorize() {} }, config: {}, env: {} });
  ai.plan = () => ({ primary: { provider: 'p', id: 'bad' }, escalation: [], fallbacks: [{ provider: 'p', id: 'good' }] });
  const events = [];
  const res = await ai.invoke({ purpose: 't', messages: [{ role: 'user', content: 'x' }], schema: { type: 'object', required: ['ok'] }, onAttempt: (e) => { events.push(e); throw new Error('a failing callback never stops the call'); } });
  assert.equal(res.model, 'good');
  assert.deepEqual(events.map((e) => [e.phase, e.attempt, e.model, e.role, e.outcome ?? null]), [
    ['start', 1, 'bad', 'primary', null], ['end', 1, 'bad', 'primary', 'invalid-output'],
    ['start', 2, 'bad', 'primary', null], ['end', 2, 'bad', 'primary', 'invalid-output'],
    ['start', 3, 'good', 'fallback', null], ['end', 3, 'good', 'fallback', 'success']]);
  assert.ok(events.every((e) => e.maxAttempts === 6), 'upper bound: 2 models x (maxRetries + 1)');
  assert.equal(events[1].errorKind, 'INVALID_OUTPUT'); assert.ok(events[1].issues.length); assert.equal(typeof events[1].durationMs, 'number');
  const ac = new AbortController(); ac.abort();
  await assert.rejects(ai.invoke({ purpose: 't', messages: [{ role: 'user', content: 'x' }], signal: ac.signal }), (e) => e.kind === 'CANCELLED');
});

test('an AI-provider task run is recorded: attempts, roles, invalid output then success, timings, audit and live events', async () => {
  const t = tempDir('bs-exe-');
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', model: 'scripted-strong', json: { summary: 'only a summary' } }]));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const { tasks } = await rt.orchestrator.plan('Launch a newsletter');
    const o = await rt.orchestrator.runTask(tasks[0].id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    const exe = rt.state.get('executions', o.executionId);
    assert.equal(exe.status, 'SUCCEEDED'); assert.equal(exe.executor, 'ai'); assert.equal(exe.taskOutcome, 'COMPLETED');
    assert.equal(exe.selection.executor, 'ai'); assert.match(exe.selection.reason, /API key is configured \(scripted\)/);
    assert.equal(exe.maxAttempts, 6);
    assert.deepEqual(exe.attempts.map((a) => [a.attempt, a.model, a.role, a.status, a.errorClass]), [
      [1, 'scripted-strong', 'primary', 'invalid-output', 'INVALID_OUTPUT'], [2, 'scripted-strong', 'primary', 'invalid-output', 'INVALID_OUTPUT'], [3, 'scripted-basic', 'fallback', 'succeeded', null]]);
    assert.ok(exe.attempts.every((a) => typeof a.durationMs === 'number' && a.startedAt && a.finishedAt));
    assert.match(exe.attempts[0].error, /missing required property content/);
    // The read model says the same, and nothing is running any more.
    const v = executionView(exe);
    assert.equal(v.status, 'SUCCEEDED'); assert.equal(v.current, null); assert.equal(v.cancellable, false); assert.equal(v.attempts.length, 3);
    // Audit, mapped to live events of the web UI.
    const audit = rt.audit.read().filter((e) => e.type.startsWith('task.execution.'));
    assert.deepEqual([...new Set(audit.map((e) => e.type))], ['task.execution.started', 'task.execution.selected', 'task.execution.attempt', 'task.execution.finished']);
    const live = audit.map((e) => auditToEvent(e, {}));
    assert.deepEqual([...new Set(live.map((e) => e.type))], ['execution.started', 'execution.progress', 'execution.finished']);
    const running = live.find((e) => e.data.status === 'running');
    assert.equal(running.data.model, 'scripted-strong'); assert.equal(running.data.attempt, 1); assert.equal(running.data.maxAttempts, 6); assert.equal(running.data.executionId, o.executionId); assert.equal(running.subject, tasks[0].id);
    assert.ok(rt.audit.read({ type: 'task.executor.selected' }).length === 1);
    // History of the task names the attempts.
    assert.ok(rt.audit.read().some((e) => e.type === 'task.execution.attempt' && e.data.taskId === tasks[0].id && e.data.status === 'invalid-output'));
  } finally { t.cleanup(); }
});

test('cancelling an AI-provider run aborts the call, records who cancelled, and returns the task to READY', async () => {
  const t = tempDir('bs-exe-');
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', delayMs: 30000, json: {} }]));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const task = rt.tasks.create({ title: 'Analyze', objective: 'Analyze x', type: 'analysis', acceptanceCriteria: ['x'] });
    const started = Date.now();
    const p = rt.orchestrator.runTask(task.id, { actor: 'tester' });
    const exe = await until(() => rt.state.list('executions').find((x) => x.current));
    assert.equal(exe.current.provider, 'scripted'); assert.equal(exe.current.attempt, 1);
    const sa = rt.orchestrator.startability(task.id);
    assert.equal(sa.code, 'RUNNING'); assert.equal(sa.canStart, false); assert.equal(sa.executionId, exe.id);
    assert.equal(executionView(exe, { held: (id) => rt.orchestrator.executions.holds(id) }).cancellable, true);
    // Another runtime (process) cannot cancel it: it does not hold the call.
    const other = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', delayMs: 30000, json: {} }]));
    assert.throws(() => other.orchestrator.executions.cancel(exe.id, 'someone'), (e) => e.code === 'CONFLICT' && /another process/.test(e.message));
    assert.match(executionView(exe).cancelUnavailableReason ?? '', /another process/);
    rt.orchestrator.executions.cancel(exe.id, 'human-owner');
    const o = await p;
    assert.ok(Date.now() - started < 10000, 'the provider call was aborted, not waited for');
    assert.equal(o.cancelled, true); assert.equal(o.status, 'READY');
    const done = rt.state.get('executions', exe.id);
    assert.equal(done.status, 'CANCELLED'); assert.equal(done.cancelRequested.by, 'human-owner'); assert.deepEqual(done.attempts.map((a) => a.status), ['cancelled']);
    assert.equal(rt.tasks.get(task.id).status, 'READY');
    assert.ok(rt.audit.read({ type: 'task.execution.cancelled' }).some((e) => e.data.executionId === exe.id && e.actor === 'human-owner'));
    assert.throws(() => rt.orchestrator.executions.cancel(exe.id, 'x'), (e) => e.code === 'CONFLICT');
    assert.throws(() => rt.orchestrator.executions.cancel('exe-unknown-1', 'x'), (e) => e.code === 'NOT_FOUND');
    assert.equal(rt.orchestrator.startability(task.id).canStart, true, 'can be started again');
  } finally { t.cleanup(); }
});

test('a RUNNING execution record whose process is gone is reported INTERRUPTED, never as running', () => {
  const v = executionView({ id: 'exe-x-1', taskId: 'task-x', status: 'RUNNING', ownerPid: 2 ** 22 + 12345, attempts: [{ attempt: 1, provider: 'ollama', model: 'qwen3:8b', role: 'primary', status: 'running' }], current: { attempt: 1, provider: 'ollama', model: 'qwen3:8b' } });
  assert.equal(v.status, 'INTERRUPTED'); assert.equal(v.current, null); assert.equal(v.attempts[0].status, 'failed'); assert.equal(v.cancellable, false);
});

test('executor choice (providers.ai.useAgentsForAnalysis): auto prefers an authenticated agent without API key, never and always are honoured', async () => {
  const s = agentSetup();
  try {
    await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const task = s.rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'] });
    const auto = s.rt.orchestrator.analysisPlan(task);
    assert.equal(auto.mode, 'auto'); assert.equal(auto.executor, 'agent'); assert.equal(auto.provider, 'claude-code');
    assert.deepEqual(auto.keyedProviders, []); assert.deepEqual(auto.localProviders, ['ollama']);
    assert.match(auto.reason, /no AI provider with an API key is configured \(local model provider only: ollama\); claude-code is available and authenticated/);
    // Research too (its sources are gathered first, whatever runs it; seen live: a startup run blocked).
    assert.equal(s.rt.orchestrator.analysisPlan({ ...task, type: 'research' }).executor, 'agent');
    // never: the AI provider layer, as before.
    const never = makeRuntime(s.dir, s.env, { ...s.overrides, providers: { ...s.overrides.providers, ai: { useAgentsForAnalysis: 'never' } } });
    assert.equal(never.orchestrator.analysisPlan(task).executor, 'ai');
    // An API key configured: auto keeps the AI provider layer.
    const keyed = makeRuntime(s.dir, { ...s.env, ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE0000000000' }, s.overrides);
    const k = keyed.orchestrator.analysisPlan(task);
    assert.equal(k.executor, 'ai'); assert.match(k.reason, /API key is configured \(anthropic\)/);
    // always: an agent even with a key configured.
    const always = makeRuntime(s.dir, { ...s.env, ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE0000000000' }, { ...s.overrides, providers: { ...s.overrides.providers, ai: { useAgentsForAnalysis: 'always' } } });
    assert.equal(always.orchestrator.analysisPlan(task).executor, 'agent');
    // The read-only hint (no probe) used by read models.
    assert.equal(s.rt.orchestrator.analysisPlan(task, { probe: false }).hint, true);
    assert.equal(s.rt.orchestrator.analysisAgentLikely(task), true);
  } finally { s.cleanup(); }
});

test('auto with the agent logged out falls back to the AI layer and says why; always blocks with the reason instead', async () => {
  const s = agentSetup({ fake: { FAKE_AUTH: 'out' } });
  try {
    await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const task = s.rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'] });
    const plan = s.rt.orchestrator.analysisPlan(task);
    assert.equal(plan.executor, 'ai'); assert.match(plan.agentUnavailable, /not authenticated/);
    const o = await s.rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'BLOCKED');
    const reason = s.rt.tasks.get(task.id).blockedReason;
    assert.match(reason, /^provider unavailable: No configured and available AI provider/);
    assert.match(reason, /No agent provider could run it as a read-only mission either: .*not authenticated/);
    const exe = s.rt.state.get('executions', o.executionId);
    assert.equal(exe.status, 'BLOCKED'); assert.equal(exe.errorClass, 'NOT_CONFIGURED'); assert.match(exe.selection.agentUnavailable, /not authenticated/);
    // The blocked task explains itself and can be started again (the providers are checked again).
    const sa = s.rt.orchestrator.startability(task.id);
    assert.equal(sa.code, 'PROVIDER_UNAVAILABLE'); assert.equal(sa.canStart, true); assert.match(sa.reason, /No configured and available AI provider/);
    const always = makeRuntime(s.dir, s.env, { ...s.overrides, providers: { ...s.overrides.providers, ai: { useAgentsForAnalysis: 'always' } } });
    const again = await always.orchestrator.runTask(task.id);
    assert.equal(again.status, 'BLOCKED');
    assert.match(always.tasks.get(task.id).blockedReason, /^provider unavailable: providers\.ai\.useAgentsForAnalysis is "always" but no agent provider can run it/);
    assert.equal(always.missions.list().length, 0, 'no mission without a usable agent');
  } finally { s.cleanup(); }
});

test('agent-backed analysis: agent.execute approval first, then a read-only sandbox mission producing the work output', { skip: noBwrap }, async () => {
  const s = agentSetup();
  try {
    await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const { tasks } = await s.rt.orchestrator.plan('Launch a newsletter');
    const before = readFileSync(join(s.dir, 'README.md'), 'utf8');
    let o = await s.rt.orchestrator.runTask(tasks[0].id);
    assert.equal(o.status, 'BLOCKED', JSON.stringify(o));
    const [apr] = s.rt.approvals.list({ status: 'PENDING' });
    assert.equal(apr.action, 'agent.execute'); assert.equal(apr.target, `task:${tasks[0].id}`);
    assert.equal(s.rt.state.get('executions', o.executionId).status, 'BLOCKED');
    assert.equal(s.rt.state.get('executions', o.executionId).attempts.length, 0, 'no attempt is shown before the approval');
    assert.equal(s.rt.orchestrator.startability(tasks[0].id).code, 'APPROVAL_PENDING');
    grantAll(s.rt);
    assert.equal(s.rt.orchestrator.startability(tasks[0].id).code, 'APPROVAL_DECIDED');
    o = await s.rt.orchestrator.runTask(tasks[0].id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    const t = s.rt.tasks.get(tasks[0].id);
    assert.equal(t.result.provider.executor, 'agent'); assert.equal(t.result.provider.provider, 'claude-code'); assert.equal(t.result.provider.readOnly, true);
    assert.match(t.result.provider.selectionReason, /no AI provider with an API key/);
    assert.match(t.result.output.content, /## Scope/); assert.ok(t.result.output.findings.length);
    const m = s.rt.missions.list().at(-1);
    assert.equal(m.kind, 'analysis'); assert.equal(m.readOnly, true); assert.equal(m.status, 'COLLECTED'); assert.equal(t.result.provider.missionId, m.id);
    assert.equal(readFileSync(join(s.dir, 'README.md'), 'utf8'), before, 'workspace unchanged');
    const prompt = readFileSync(join(s.logDir, 'prompt.log'), 'utf8');
    assert.match(prompt, /read-only ANALYSIS/); assert.ok(prompt.includes(EVIDENCE_RULES.split('\n')[1])); assert.match(prompt, /"content": "the deliverable in Markdown"/);
    const args = readFileSync(join(s.logDir, 'args.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((a) => a.argv.includes('-p'));
    assert.ok(args.length >= 1 && args.every((a) => a.argv[a.argv.indexOf('--permission-mode') + 1] === 'plan'), 'read-only permission mode');
    const exe = s.rt.state.get('executions', o.executionId);
    assert.equal(exe.status, 'SUCCEEDED'); assert.equal(exe.executor, 'agent'); assert.equal(exe.missionId, m.id); assert.equal(exe.selection.provider, 'claude-code');
    assert.deepEqual(exe.attempts.map((a) => [a.provider, a.status]), [['claude-code', 'succeeded']]);
    const dlv = s.rt.deliverables.list().find((d) => d.taskId === tasks[0].id);
    assert.match(dlv.producedBy, /via claude-code \(read-only mission msn-/);
    assert.ok(s.rt.audit.read({ type: 'task.executor.selected' }).some((e) => e.data.executor === 'agent' && e.data.provider === 'claude-code'));
    // The next task now starts (its dependency is complete).
    assert.equal(s.rt.orchestrator.startability(tasks[1].id).canStart, true);
  } finally { s.cleanup(); }
});

test('agent-backed analysis output is validated like the AI path: invalid output and file changes fail the task', { skip: noBwrap }, async () => {
  // analysis-writes: the read-only sandbox refuses the write (the agent then fails), or the
  // readOnlyViolation check catches a change; either way the task fails and nothing is written.
  for (const [mode, re, cls] of [['analysis-invalid', /does not match the required work schema: .*content/, 'INVALID_OUTPUT'], ['analysis-writes', /read-only claude-code mission msn-[\w-]+ FAILED/, null]]) {
    const s = agentSetup({ fake: { FAKE_MODE: mode } });
    try {
      await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
      const task = s.rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'] });
      s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
      const o = await s.rt.orchestrator.runTask(task.id);
      assert.equal(o.status, 'FAILED', `${mode}: ${JSON.stringify(o)}`);
      assert.match(o.reason, re, mode);
      const exe = s.rt.state.get('executions', o.executionId);
      assert.equal(exe.status, 'FAILED', mode);
      // The approval allowed one run: the answer is not asked again (that would need another use).
      if (cls) { assert.equal(exe.errorClass, cls); assert.deepEqual(exe.attempts.map((x) => x.status), ['invalid-output']); }
      assert.equal(s.rt.missions.list().length, 1, `${mode}: not asked again`);
      assert.equal(s.rt.orchestrator.startability(task.id).code, 'RETRY');
      assert.ok(!existsSync(join(s.dir, 'analyst-was-here.txt')), 'nothing written in the workspace');
    } finally { s.cleanup(); }
  }
});

test('an agent analysis answer refused (work schema, or no result block) is asked once more with the reason, and the corrected answer completes the task', { skip: noBwrap }, async () => {
  // Seen live: a plan step failed on an invalid finding level, and a critic ended without its result
  // block; each failed at once and needed a person to retry it.
  for (const [mode, reason] of [['analysis-invalid-once', /YOUR PREVIOUS ANSWER WAS REFUSED BY KELVYRON: .*content/], ['no-result-once', /YOUR PREVIOUS ANSWER WAS REFUSED BY KELVYRON: no result block: end the answer with exactly one result block/], ['unreadable-once', /YOUR PREVIOUS ANSWER WAS REFUSED BY KELVYRON: unreadable result block \(not valid JSON\): end the answer with exactly one result block/]]) {
    const s = agentSetup({ fake: { FAKE_MODE: mode } });
    try {
      await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
      const task = s.rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'] });
      // Two uses, as a grant derived from the plan approval or the mandate gives (DERIVED_MAX_USES).
      const req = s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); s.rt.approvals.grant(req.id, { approver: HUMAN, maxUses: 2 });
      const o = await s.rt.orchestrator.runTask(task.id);
      assert.equal(o.status, 'COMPLETED', `${mode}: ${JSON.stringify(o)}`);
      const ms = s.rt.missions.list().filter((m) => m.taskId === task.id);
      assert.equal(ms.length, 2, mode); assert.ok(ms.every((m) => m.kind === 'analysis' && m.readOnly), mode);
      const t = s.rt.tasks.get(task.id);
      assert.equal(t.result.provider.missionId, ms[1].id, 'the result is the corrected answer');
      const exe = s.rt.state.get('executions', o.executionId);
      assert.deepEqual(exe.attempts.map((x) => [x.attempt, x.status]), [[1, 'invalid-output'], [2, 'succeeded']], mode);
      const prompts = readFileSync(join(s.logDir, 'prompt.log'), 'utf8').split('\n----\n').filter((p) => /read-only ANALYSIS/.test(p));
      assert.doesNotMatch(prompts[0], /PREVIOUS ANSWER WAS REFUSED/); assert.match(prompts[1], reason);
      const [refused] = s.rt.audit.read({ type: 'analysis.answer.refused' });
      assert.equal(refused.data.attempt, 1); assert.equal(refused.data.missionId, ms[0].id);
    } finally { s.cleanup(); }
  }
});

// Seen live (research-13, 2026-12-18): a task reported one criterion as not met and failed at once,
// though its author could have met it.
test('an agent analysis reporting a criterion not met is asked once more with it; then the validation decides as usual', { skip: noBwrap }, async () => {
  for (const [mode, expected] of [['analysis-unmet-once', 'COMPLETED'], ['analysis-unmet', 'FAILED']]) {
    const s = agentSetup({ fake: { FAKE_MODE: mode } });
    try {
      await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
      const task = s.rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'] });
      const req = s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); s.rt.approvals.grant(req.id, { approver: HUMAN, maxUses: 3 });
      const o = await s.rt.orchestrator.runTask(task.id);
      assert.equal(o.status, expected, `${mode}: ${JSON.stringify(o)}`);
      assert.equal(s.rt.missions.list().filter((m) => m.taskId === task.id).length, 2, `${mode}: asked once more, never a third time`);
      const prompts = readFileSync(join(s.logDir, 'prompt.log'), 'utf8').split('\n----\n').filter((p) => /read-only ANALYSIS/.test(p));
      assert.match(prompts[1], /YOUR PREVIOUS ANSWER WAS REFUSED BY KELVYRON: criterion not met: "scope listed" \(see the Scope and Open questions sections\)\. Change the result so that it is met/);
      // Still not met the second time: the task fails on its criteria, as before (not as an invalid answer).
      if (expected === 'FAILED') assert.match(s.rt.tasks.get(task.id).history.at(-1).reason, /validation FAIL/);
    } finally { s.cleanup(); }
  }
});

test('AI path: the re-ask after a refused answer says why; a criterion reported not met is asked once more', async () => {
  const t = tempDir('bs-exe-');
  try {
    const answer = { summary: 'Plan', content: '## Plan', findings: [], criteria: [{ criterion: 'scope listed', met: false, evidence: 'no scope section' }] };
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', json: answer }]));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const provider = rt.aiProviders.get('scripted');
    const prompts = [];
    const generate = provider.generate.bind(provider);
    provider.generate = (req) => { prompts.push(req.messages.at(-1).content); return generate(req); };
    const task = rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'] });
    grantAll(rt);
    await rt.orchestrator.runTask(task.id);
    assert.equal(prompts.length, 2, 'asked once more, then the validation decides');
    assert.doesNotMatch(prompts[0], /NOT ACCEPTED/);
    assert.match(prompts[1], /YOUR PREVIOUS ANSWER WAS NOT ACCEPTED:\n- criterion not met: "scope listed" \(no scope section\)\. Change the result so that it is met/);
    assert.equal(rt.tasks.get(task.id).status, 'FAILED');
    assert.match(rt.tasks.get(task.id).history.at(-1).reason, /validation FAIL/);
  } finally { t.cleanup(); }
});

test('an agent analysis whose provider fails on its side is handed once to the other provider; a provider chosen by the person is not replaced without a configured fallback', { skip: noBwrap }, async () => {
  for (const [what, fake, policy, expected] of [
    ['rate limit, any provider', { FAKE_CLAUDE_MODE: 'rate-limit' }, {}, 'COMPLETED'],
    ['chosen by the person', { FAKE_CLAUDE_MODE: 'rate-limit' }, { provider: 'claude-code' }, 'FAILED'],
    ['timed out', { FAKE_CLAUDE_MODE: 'slow' }, {}, 'COMPLETED'],
  ]) {
    const s = agentSetup({ fake, codex: 'fake' });
    try {
      await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
      const task = s.rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'], executionPolicy: policy, ...(what === 'timed out' ? { timeoutMs: 12000 } : {}) });
      const req = s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); s.rt.approvals.grant(req.id, { approver: HUMAN, maxUses: 3 });
      const o = await s.rt.orchestrator.runTask(task.id);
      assert.equal(o.status, expected, `${what}: ${JSON.stringify(o)}`);
      const ms = s.rt.missions.list().filter((m) => m.taskId === task.id);
      const relays = s.rt.audit.read({ type: 'mission.provider.relay' });
      if (expected === 'COMPLETED') {
        assert.deepEqual(ms.map((m) => [m.provider, m.status]), [['claude-code', what === 'timed out' ? 'TIMED_OUT' : 'FAILED'], ['codex', 'COLLECTED']], what);
        assert.equal(relays.length, 1); assert.equal(relays[0].data.errorClass, what === 'timed out' ? 'TIMEOUT' : 'RATE_LIMIT');
        const t = s.rt.tasks.get(task.id);
        assert.equal(t.result.provider.provider, 'codex'); assert.equal(t.result.provider.relayedFrom, 'claude-code');
        assert.deepEqual(s.rt.state.get('executions', o.executionId).attempts.map((x) => [x.role, x.status]), [['primary', 'failed'], ['relay', 'succeeded']]);
      } else {
        assert.equal(ms.length, 1, what); assert.equal(relays.length, 0, what);
      }
    } finally { s.cleanup(); }
  }
});

test('a read-only mission is not failed by KELVYRON saving files meanwhile (a parallel task), but a change elsewhere still fails it', { skip: noBwrap }, async () => {
  // Seen live: a parallel task saved its deliverable while a read-only mission ran, and the mission
  // failed with "read-only mission changed files: .kelvyron/deliverables/...".
  for (const [what, write, expected] of [
    ['host-written files', (ws) => { mkdirSync(join(ws, 'deliverables', 'other'), { recursive: true }); writeFileSync(join(ws, 'deliverables', 'other', 'v1.md'), '# other\n'); mkdirSync(join(ws, 'exports'), { recursive: true }); writeFileSync(join(ws, 'exports', 'other-v1.pdf'), '%PDF-'); writeFileSync(join(ws, 'ACTIVE.md'), '# changed\n'); mkdirSync(join(ws, 'logs'), { recursive: true }); appendFileSync(join(ws, 'logs', 'runtime.jsonl'), '{}\n'); }, 'COMPLETED'],
    ['project config', (ws) => appendFileSync(join(ws, 'config.json'), '\n'), 'FAILED'],
    ['project file', (_ws, dir) => appendFileSync(join(dir, 'README.md'), 'changed\n'), 'FAILED'],
  ]) {
    const s = agentSetup({ fake: { FAKE_MODE: 'analysis-pause' } });
    try {
      await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
      const task = s.rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'] });
      s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
      const run = s.rt.orchestrator.runTask(task.id);
      await until(() => s.rt.missions.list().some((m) => m.status === 'RUNNING'));
      write(join(s.dir, s.rt.paths.workspaceDir), s.dir);
      const o = await run;
      assert.equal(o.status, expected, `${what}: ${JSON.stringify(o)}`);
      if (expected === 'FAILED') assert.match(o.reason, /read-only mission changed files/, what);
    } finally { s.cleanup(); }
  }
});

test('the project language reaches the prompt of an agent mission; a wrong value fails the mission before it runs', { skip: noBwrap }, async () => {
  const s = agentSetup();
  try {
    await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    s.rt.config.language = 'fr';
    const task = s.rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'] });
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
    const o = await s.rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    assert.ok(readFileSync(join(s.logDir, 'prompt.log'), 'utf8').includes(`- ${languageRule('fr')}`));
    s.rt.config.language = 'de';
    const other = s.rt.tasks.create({ title: 'Clarify again', objective: 'Clarify scope again', type: 'analysis', acceptanceCriteria: ['scope listed'] });
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${other.id}` }); grantAll(s.rt);
    const bad = await s.rt.orchestrator.runTask(other.id).catch((e) => ({ status: 'THROWN', reason: e.message }));
    assert.notEqual(bad.status, 'COMPLETED');
    assert.match(JSON.stringify(bad), /language must be one of en, fr/);
  } finally { s.cleanup(); }
});

test('the language of the run reaches the prompt of an agent mission when the project has none', { skip: noBwrap }, async () => {
  const s = agentSetup();
  try {
    await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    delete s.rt.config.language;
    const { run } = await s.rt.orchestrator.plan('Write a short guide', { language: 'fr' });
    const task = s.rt.tasks.create({ title: 'Clarify', objective: 'Clarify scope', type: 'analysis', acceptanceCriteria: ['scope listed'], workflowRunId: run.id });
    assert.equal(s.rt.tasks.get(task.id).workflowRunId, run.id);
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
    const o = await s.rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    assert.ok(readFileSync(join(s.logDir, 'prompt.log'), 'utf8').includes(`- ${languageRule('fr')}`));
  } finally { s.cleanup(); }
});

test('startability: dependencies, approvals, review, retries, AGENT_FIRST and CLI-only executors give the precise reason', async () => {
  const t = tempDir('bs-exe-');
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    // The plan-only workflow (clarify, plan, one gate): objective-delivery 2.0.0 puts the breakdown before its gate.
    const { tasks } = await rt.orchestrator.plan('Launch a newsletter', { workflowId: 'generic-plan' });
    const [clarify, plan, gate] = tasks;
    assert.deepEqual(rt.orchestrator.startability(clarify.id), { ...rt.orchestrator.startability(clarify.id), canStart: true, code: 'READY', executor: 'ai' });
    const dep = rt.orchestrator.startability(plan.id);
    assert.equal(dep.code, 'DEPENDENCIES'); assert.equal(dep.canStart, false);
    assert.deepEqual(dep.blockingTasks.map((b) => [b.id, b.status]), [[clarify.id, 'READY']]);
    assert.match(dep.reason, /Waiting for a dependency to complete first: "Clarify objective, scope and constraints" \(ready\)/);
    assert.equal(rt.orchestrator.startability(gate.id).blockingTasks[0].id, plan.id);
    // A task that cannot run says why in the error too.
    await assert.rejects(rt.orchestrator.runTask(plan.id), (e) => e.code === 'CONFLICT' && /only READY tasks can run/.test(e.message) && e.details.startability.code === 'DEPENDENCIES');
    await rt.orchestrator.runTask(clarify.id); await rt.orchestrator.runTask(plan.id);
    assert.equal(rt.orchestrator.startability(clarify.id).code, 'FINISHED');
    const g = await rt.orchestrator.runTask(gate.id);
    assert.equal(g.status, 'BLOCKED');
    const ap = rt.orchestrator.startability(gate.id);
    assert.equal(ap.code, 'APPROVAL_PENDING'); assert.match(ap.approvalId, /^apr-/); assert.match(ap.reason, /decision\.approve/); assert.equal(ap.command, `kelvyron approval grant ${ap.approvalId}`);
    // Failed within the retry budget: RETRY; exhausted: RETRIES_EXHAUSTED.
    const f = rt.tasks.create({ title: 'Will fail', objective: 'x', type: 'analysis', acceptanceCriteria: ['x'], retryPolicy: { maxRetries: 0 } });
    rt.tasks.claim(f.id, { by: 't', executionId: 'exe-t-1' });
    assert.equal(rt.orchestrator.startability(f.id).code, 'RUNNING');
    rt.tasks.transition(f.id, 'FAILED', { by: 't', reason: 'boom' });
    assert.equal(rt.orchestrator.startability(f.id).code, 'RETRIES_EXHAUSTED');
    const r = rt.tasks.create({ title: 'Can retry', objective: 'x', type: 'analysis', acceptanceCriteria: ['x'] });
    rt.tasks.claim(r.id, { by: 't', executionId: 'exe-t-2' }); rt.tasks.transition(r.id, 'FAILED', { by: 't', reason: 'boom' });
    const rs = rt.orchestrator.startability(r.id);
    assert.equal(rs.code, 'RETRY'); assert.equal(rs.canStart, true); assert.equal(rs.action, 'retry'); assert.match(rs.reason, /boom/);
    // Review, CLI-only executors on the web, other blocks.
    const v = rt.tasks.create({ title: 'Gates', objective: 'x', type: 'validation', acceptanceCriteria: ['x'] });
    assert.equal(rt.orchestrator.startability(v.id, { via: 'web' }).code, 'CLI_ONLY');
    assert.equal(rt.orchestrator.startability(v.id).code, 'READY');
    rt.tasks.block(v.id, 'no quality gates configured');
    assert.equal(rt.orchestrator.startability(v.id).code, 'BLOCKED');
    const af = makeRuntime(t.dir, scriptedEnv(t.dir, []), { interaction: 'AGENT_FIRST' });
    const impl = af.tasks.create({ title: 'Impl', objective: 'x', type: 'implementation', acceptanceCriteria: ['x'] });
    assert.equal(af.orchestrator.startability(impl.id).code, 'AGENT_FIRST');
  } finally { t.cleanup(); }
});

// Seen live (startup-2, 2026-12-18): the research steps of startup-launch blocked without an API key
// ("No configured and available AI provider"), although Claude Code was logged in.
test('a research task without an API key runs as a read-only agent mission, without sources, and saves its deliverable', { skip: noBwrap }, async () => {
  const s = agentSetup();
  try {
    await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const t = s.rt.tasks.create({ title: 'Customer discovery', objective: 'Who are the customers', type: 'research', deliverable: 'Customer Personas', acceptanceCriteria: ['personas listed'] });
    let o = await s.rt.orchestrator.runTask(t.id);
    if (o.status === 'BLOCKED') { grantAll(s.rt); s.rt.tasks.unblock(t.id); o = await s.rt.orchestrator.runTask(t.id); }
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    const done = s.rt.tasks.get(t.id);
    assert.equal(done.result.provider.executor, 'agent'); assert.equal(done.result.provider.provider, 'claude-code');
    assert.ok(done.result.output.findings.every((f) => !['VERIFIED_FACT', 'SOURCE_SUPPORTED_FINDING'].includes(f.level)), 'no sourced finding without sources');
    assert.match(readFileSync(join(s.logDir, 'prompt.log'), 'utf8'), /No research sources are available/);
    assert.ok(s.rt.deliverables.list().some((d) => d.taskId === t.id && d.name === 'Customer Personas'));
  } finally { s.cleanup(); }
});

test('mission prompt of a read-only analysis asks for the work output and forbids changes', () => {
  const p = missionPrompt({ id: 'msn-1', kind: 'analysis', title: 'Clarify', objective: 'o', acceptanceCriteria: ['a'], evidenceRules: EVIDENCE_RULES, researchAvailable: false, taskType: 'analysis' });
  assert.match(p, /read-only ANALYSIS\. Do not modify, create or delete any file/);
  assert.match(p, /MUST NOT use VERIFIED_FACT/); assert.match(p, /TASK TYPE: analysis/); assert.match(p, /"findings": \[/);
  assert.doesNotMatch(p, /"filesChanged": \["path"\]/);
});

test('mission prompt: a conditional criterion whose condition does not arise is met, a detail a source omits is "not stated"', () => {
  const p = missionPrompt({ id: 'msn-1', kind: 'analysis', title: 'Research', objective: 'o', acceptanceCriteria: ['Version differences are noted when the documentation mentions them.'], evidenceRules: EVIDENCE_RULES, researchAvailable: true, taskType: 'research' });
  assert.match(p, /applies only under a condition \("when", "if", "where"\) is met when the condition does not arise/);
  assert.match(p, /is written "not stated" for that source and does not make the criterion unmet/);
});
