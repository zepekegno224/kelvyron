// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// "Let the agents decide" without any API key: the critic runs as a read-only sandbox mission of an
// agent provider (Claude Code or Codex), another one than the author's when there is a choice.
// Seen live (todo-md, 2026-12-17): with only Claude Code and Codex logged in, the critic could not
// review ("No configured and available AI provider") and every gate went back to the person.
// The agents are the MOCK CLIs (tests/fixtures/fake-agent-cli.mjs) in the real mission sandbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, bareEnv, scriptedEnv, makeRuntime, initRepo, HUMAN, REPO, TEST_ENV_PASSTHROUGH } from '../helpers.mjs';
import { deliberate, judgementAgent } from '../../runtime/core/orchestrator/autonomy.mjs';

const FAKE = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');
const noBwrap = !existsSync('/usr/bin/bwrap') && 'bwrap not installed (missions require the sandbox)';
const TASKS = [{ key: 'draft', title: 'Draft the guide', type: 'document', objective: 'Write the guide', acceptanceCriteria: ['guide written'], dependsOn: [] }];

function setup({ fake = {}, ai = {}, agents = {}, resources } = {}) {
  const t = tempDir('bs-agents-decide-');
  initRepo(t.dir, { 'README.md': '# guide\n' });
  const logDir = `${t.dir}.log`; mkdirSync(logDir, { recursive: true });
  const env = bareEnv(t.dir, { FAKE_PROMPT_LOG: join(logDir, 'prompt.log'), ...fake });
  const overrides = { providers: { ai, agents: { order: ['claude-code', 'codex'], 'claude-code': { command: process.execPath, commandArgs: [FAKE, 'claude'] }, codex: { command: process.execPath, commandArgs: [FAKE, 'codex'] }, ...agents } }, ...(resources ? { resources } : {}), security: { sandboxExtraWritable: [logDir], agentEnvPassthrough: TEST_ENV_PASSTHROUGH } };
  const rt = makeRuntime(t.dir, env, overrides);
  return { ...t, env, overrides, rt, logDir, cleanup: () => { t.cleanup(); rmSync(logDir, { recursive: true, force: true }); } };
}

// A run whose plan and breakdown were written by Claude Code, waiting at the plan and tasks gate.
async function planned(rt) {
  await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
  const { run } = await rt.orchestrator.plan('Write an onboarding guide', { autopilot: false });
  const byKey = Object.fromEntries(rt.tasks.list({ workflowRunId: run.id }).map((x) => [x.workflowKey, x]));
  const by = { provider: 'claude-code', executor: 'agent', readOnly: true };
  rt.tasks.setResult(byKey.plan.id, { output: { summary: 'A plan', content: '## Plan\nOne guide, one draft.' }, provider: by });
  rt.tasks.setResult(byKey.breakdown.id, { output: { summary: 'One task', content: '## Tasks\n- draft', tasks: TASKS }, provider: by });
  const mandate = rt.orchestrator.grantMandate(run.id, { approver: HUMAN, budgetUsd: 5 });
  return { run: rt.workflows.getRun(run.id), gate: rt.tasks.get(byKey['plan-and-tasks-approval'].id), mandate };
}

test('without an API key the critic is an agent provider, another one than the author when possible; with a key or "never", the AI provider layer', () => {
  const s = setup();
  try {
    assert.equal(judgementAgent(s.rt.orchestrator, 'claude-code'), 'codex', 'the other provider judges the author');
    assert.equal(judgementAgent(s.rt.orchestrator, 'codex'), 'claude-code');
    assert.equal(judgementAgent(s.rt.orchestrator, null), 'claude-code', 'no author: the first usable one');
    const never = makeRuntime(s.dir, s.env, { ...s.overrides, providers: { ...s.overrides.providers, ai: { useAgentsForAnalysis: 'never' } } });
    assert.equal(judgementAgent(never.orchestrator, 'claude-code'), null);
    const keyed = makeRuntime(s.dir, { ...s.env, ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE0000000000' }, s.overrides);
    assert.equal(judgementAgent(keyed.orchestrator, 'claude-code'), null, 'an API key keeps the AI provider layer');
  } finally { s.cleanup(); }
  const solo = setup({ fake: { FAKE_AUTH: 'out' } });
  try { assert.equal(judgementAgent(solo.rt.orchestrator, 'claude-code'), null, 'no usable agent provider: the AI layer, which fails with its reason'); } finally { solo.cleanup(); }
  const t = tempDir('bs-agents-decide-');
  try { assert.equal(judgementAgent(makeRuntime(t.dir, scriptedEnv(t.dir, [])).orchestrator, null), null, 'the scripted test double counts as a keyed provider'); } finally { t.cleanup(); }
});

test('the critic agrees through a read-only Codex mission: gate decided by the agents, grant derived from the mandate', { skip: noBwrap }, async () => {
  const s = setup();
  try {
    const { run, gate, mandate } = await planned(s.rt);
    const r = await deliberate(s.rt.orchestrator, gate, run, mandate, 'test');
    assert.equal(r.agreed, true, JSON.stringify(r));
    assert.equal(r.record.provider, 'codex');
    const d = s.rt.workflows.getRun(run.id).deliberation['plan-and-tasks-approval'];
    assert.deepEqual(d.entries.map((e) => [e.role, e.provider, e.verdict]), [['critic', 'codex', 'agree']]);
    const [m] = s.rt.missions.list().filter((x) => x.taskId === gate.id);
    assert.equal(m.kind, 'judgement'); assert.equal(m.readOnly, true); assert.equal(m.provider, 'codex'); assert.equal(m.status, 'COLLECTED');
    const derived = s.rt.approvals.list().find((a) => a.action === 'agent.execute' && a.target === `task:${gate.id}`);
    assert.equal(derived.approver.derivedFrom, mandate.id, 'the mission runs on a grant derived from the mandate');
    const prompt = readFileSync(join(s.logDir, 'prompt.log'), 'utf8');
    assert.match(prompt, /This is a read-only JUDGEMENT\. Do not modify/);
    assert.match(prompt, /INSTRUCTIONS: You act as the .*Review the plan, its technology choices and the task list/s);
    assert.match(prompt, /\nREQUEST:\nOBJECTIVE: Write an onboarding guide\n\nPLAN:\n## Plan/);
    assert.match(prompt, /\{"verdict":"agree or revise","summary":"\.\.\. \(at most 1500 characters\)","issues":\["\.\.\. \(at most 500 characters\)"\]\}/, 'the expected JSON, from the schema, with its limits');
    assert.doesNotMatch(prompt, /"question"/, 'a judgement does not ask the person');
  } finally { s.cleanup(); }
});

test('a critic answer outside the schema is not taken: the person decides, with the reason', { skip: noBwrap }, async () => {
  const s = setup({ fake: { FAKE_JUDGEMENT: JSON.stringify({ verdict: 'maybe', summary: 'unsure' }) } });
  try {
    const { run, gate, mandate } = await planned(s.rt);
    const r = await deliberate(s.rt.orchestrator, gate, run, mandate, 'test');
    assert.equal(r.escalate, true);
    assert.match(r.summary, /^The critic could not review \(the codex read-only mission msn-\S+ answered outside the expected format: .*verdict/);
    const refused = s.rt.audit.read({ type: 'deliberation.answer.refused' });
    assert.deepEqual(refused.map((e) => e.data?.attempt ?? e.attempt), [1, 2], 'one more attempt, then the person');
    assert.equal(s.rt.missions.list().filter((m) => m.kind === 'judgement').length, 2);
    assert.match(readFileSync(join(s.logDir, 'prompt.log'), 'utf8'), /YOUR PREVIOUS ANSWER WAS REFUSED: \$: missing required property issues; \$\.verdict: must be one of agree, revise\nAnswer again with the corrected JSON object\./);
  } finally { s.cleanup(); }
});

test('a critic whose provider fails on its side (a model refused) is handed to the other provider at once, a review model, and the entry says it is the author\'s provider', { skip: noBwrap }, async () => {
  // Seen live: Codex refused its default model for a ChatGPT account and the gate went to the person.
  const s = setup({ fake: { FAKE_CODEX_MODE: 'model-refused' } });
  try {
    const { run, gate, mandate } = await planned(s.rt);
    const r = await deliberate(s.rt.orchestrator, gate, run, mandate, 'test');
    assert.equal(r.agreed, true, JSON.stringify(r));
    const ms = s.rt.missions.list().filter((m) => m.kind === 'judgement');
    assert.deepEqual(ms.map((m) => [m.provider, m.status]), [['codex', 'FAILED'], ['claude-code', 'COLLECTED']]);
    assert.equal(ms[1].model, 'opus', 'the built-in model of a review');
    const [relay] = s.rt.audit.read({ type: 'mission.provider.relay' });
    assert.equal(relay.data.from, 'codex'); assert.equal(relay.data.to, 'claude-code'); assert.equal(relay.data.missionId, ms[0].id);
    const entry = s.rt.workflows.getRun(run.id).deliberation['plan-and-tasks-approval'].entries.find((e) => e.role === 'critic');
    assert.equal(entry.provider, 'claude-code'); assert.equal(entry.relayedFrom, 'codex');
    assert.equal(typeof entry.sameProviderAsAuthor, 'boolean');
  } finally { s.cleanup(); }
});

test('a critic mission that times out is handed to the other provider, also when a default agent is configured', { skip: noBwrap }, async () => {
  // Seen live: the Codex critic waited on a model at capacity until its time limit, and the gate went
  // to the person. The default (Claude Code) says who works, not who may stand in for a critic.
  const s = setup({ fake: { FAKE_CODEX_MODE: 'slow' }, agents: { default: 'claude-code' }, resources: { taskTimeoutMs: 12000 } });
  try {
    const { run, gate, mandate } = await planned(s.rt);
    const r = await deliberate(s.rt.orchestrator, gate, run, mandate, 'test');
    assert.equal(r.agreed, true, JSON.stringify(r));
    const ms = s.rt.missions.list().filter((m) => m.kind === 'judgement');
    assert.deepEqual(ms.map((m) => [m.provider, m.status]), [['codex', 'TIMED_OUT'], ['claude-code', 'COLLECTED']]);
    const [relay] = s.rt.audit.read({ type: 'mission.provider.relay' });
    assert.equal(relay.data.errorClass, 'TIMEOUT'); assert.equal(relay.data.to, 'claude-code');
  } finally { s.cleanup(); }
});

test('a critic mission that ends without its result block is asked once more, and its answer is taken', { skip: noBwrap }, async () => {
  // Seen live: the Codex critic ended without its result block and the gate went to the person.
  const s = setup({ fake: { FAKE_MODE: 'no-result-once' } });
  try {
    const { run, gate, mandate } = await planned(s.rt);
    const r = await deliberate(s.rt.orchestrator, gate, run, mandate, 'test');
    assert.equal(r.agreed, true, JSON.stringify(r));
    const ms = s.rt.missions.list().filter((m) => m.kind === 'judgement');
    assert.deepEqual(ms.map((m) => m.status), ['FAILED', 'COLLECTED']);
    const refused = s.rt.audit.read({ type: 'deliberation.answer.refused' });
    assert.deepEqual(refused.map((e) => e.data.attempt), [1]);
    assert.match(refused[0].data.issues[0], /^no result block/);
    assert.match(readFileSync(join(s.logDir, 'prompt.log'), 'utf8'), /YOUR PREVIOUS ANSWER WAS REFUSED: no result block: end the answer with exactly one result block holding the JSON object\nAnswer again/);
  } finally { s.cleanup(); }
});

test('a refused answer gets one more attempt with the problems listed, and a corrected answer is taken', { skip: noBwrap }, async () => {
  const s = setup({ fake: { FAKE_JUDGEMENT: JSON.stringify({ verdict: 'agree', summary: 'x'.repeat(1600), issues: [] }), FAKE_JUDGEMENT_RETRY: JSON.stringify({ verdict: 'agree', summary: 'Short enough', issues: [] }) } });
  try {
    const { run, gate, mandate } = await planned(s.rt);
    const r = await deliberate(s.rt.orchestrator, gate, run, mandate, 'test');
    assert.equal(r.agreed, true, JSON.stringify(r));
    assert.equal(r.record.summary, 'Short enough');
    assert.match(readFileSync(join(s.logDir, 'prompt.log'), 'utf8'), /YOUR PREVIOUS ANSWER WAS REFUSED: \$\.summary: longer than 1500/);
  } finally { s.cleanup(); }
});

// Seen live (todo-md, 2026-12-17): Codex and Claude Code agreed, then the gate failed with "reason
// contains control or formatting characters; refused": the critic's summary had line breaks.
test('agent text put in an approval becomes one safe line; raw text from a requester is still refused', async () => {
  const { approvalText } = await import('../../runtime/security/approval-engine.mjs');
  const t = tempDir('bs-agents-decide-');
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const summary = 'Le plan couvre tout.\nDeux remarques :\r\n- T4 fin‮\u001b[31m';
    assert.throws(() => rt.approvals.request({ action: 'decision.approve', target: 'gate:x:y', environment: 'local', reason: summary, requestedBy: 'test' }), /control or formatting characters/);
    const text = approvalText(`Decided by the agents: ${summary}`);
    assert.equal(text, 'Decided by the agents: Le plan couvre tout. Deux remarques : - T4 fin [31m');
    const req = rt.approvals.request({ action: 'decision.approve', target: 'gate:x:y', environment: 'local', reason: text, requestedBy: 'test' });
    assert.equal(req.reason, text);
    assert.equal(approvalText('x'.repeat(1200)).length, 1000);
  } finally { t.cleanup(); }
});
