// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for mission reliability (live campaign findings R-1, R-2, S-2, S-3).
// Providers are MOCKED (tests/fixtures/fake-agent-cli.mjs): no real Claude Code or Codex run.
// No token value is ever printed: only variable names are compared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, grantAll, initRepo, REPO } from '../helpers.mjs';
import { inScope, outOfScope, normalizeScopePath } from '../../runtime/core/validation/scope.mjs';
import { ClaudeCodeProvider, verificationTools, DEFAULT_VERIFICATION_TOOLS } from '../../runtime/adapters/agent-providers/claude-code.mjs';
import { ValidationEngine } from '../../runtime/core/validation/validation-engine.mjs';
import { gatesForTask } from '../../runtime/core/validation/quality-gates.mjs';
import { buildIsolatedEnv, passthroughEnv } from '../../runtime/security/provider-home.mjs';
import { budgetCheck } from '../../runtime/core/execution/mission-service.mjs';

const FAKE = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');

async function setup({ claude = {}, files, env = {} } = {}) {
  const t = tempDir();
  initRepo(t.dir, files ?? { 'README.md': '# app\n' });
  const logDir = `${t.dir}.log`; mkdirSync(logDir, { recursive: true });
  const log = join(logDir, 'args.log');
  const e = scriptedEnv(t.dir, [], { FAKE_ARGS_LOG: log, ...env });
  const rt = makeRuntime(t.dir, e, { providers: { agents: { order: ['claude-code'], 'claude-code': { command: process.execPath, commandArgs: [FAKE, 'claude'], ...claude } } }, security: { sandboxExtraWritable: [logDir] } });
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  const execCalls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []).filter((c) => c.argv.includes('-p'));
  return { ...t, rt, execCalls, cleanup: () => { t.cleanup(); rmSync(logDir, { recursive: true, force: true }); } };
}
const newTask = (rt, extra = {}) => rt.tasks.create({ title: 'Add feature file', objective: 'Create src/feature.txt', type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: ['src/feature.txt exists'], ...extra });
async function runApproved(rt, taskId) {
  let o = await rt.orchestrator.runTask(taskId);
  if (o.status === 'BLOCKED' && o.approval) { grantAll(rt); rt.tasks.unblock(taskId); o = await rt.orchestrator.runTask(taskId); }
  return o;
}

// ------------------------------------------------------------------------------------ R-2 scope
test('R-2: scope entries are normalized (trailing slash, ./, created directories)', () => {
  for (const s of ['src/', 'src', './src/', './src', 'src//']) {
    assert.equal(inScope('src', [s], { dirs: ['src'] }), true, `dir src in ${s}`);
    assert.equal(inScope('src/a.js', [s]), true, `src/a.js in ${s}`);
    assert.equal(inScope('./src/deep/b.js', [s]), true);
  }
  assert.equal(normalizeScopePath('./src/'), 'src');
  // A directory created on the way to the allowed directory is in scope, only as a directory.
  assert.equal(inScope('src', ['src/lib/'], { dirs: ['src'] }), true);
  assert.equal(inScope('src', ['src/lib/']), false, 'a file named src is not an ancestor directory');
  assert.equal(inScope('src/other.js', ['src/lib/']), false);
  assert.deepEqual(outOfScope(['src', 'src/a.js', 'README.md'], ['src/'], { dirs: ['src'] }), ['README.md']);
});

test('R-2: prefix tricks stay out of scope (src2/, .., absolute)', () => {
  for (const p of ['src2', 'src2/x.js', 'srcx.js', 'src/../x.js', '../src/a.js', '/src/a.js', 'src/../../etc/passwd', '', '.']) assert.equal(inScope(p, ['src/'], { dirs: [p] }), false, p);
  assert.equal(inScope('src/a.js', ['src/../']), false, 'a scope with .. matches nothing');
  assert.equal(inScope('a.js', ['/']), false);
  assert.equal(inScope('src/a.js', ['src/a.js']), true, 'exact file scope');
  assert.equal(inScope('src/a.js.bak', ['src/a.js']), false);
});

test('R-2: with the workspace root, a link resolving outside the scope is out of scope', () => {
  const t = tempDir();
  try {
    const ws = join(t.dir, 'ws'); mkdirSync(join(ws, 'src'), { recursive: true }); mkdirSync(join(t.dir, 'outside'));
    writeFileSync(join(ws, 'src', 'ok.js'), '1');
    symlinkSync(join(t.dir, 'outside'), join(ws, 'src', 'link'));
    symlinkSync(join(ws, 'docs-real'), join(ws, 'src', 'dangling'));
    mkdirSync(join(ws, 'lib')); symlinkSync(join(ws, 'lib'), join(ws, 'src', 'tolib'));
    assert.equal(inScope('src/ok.js', ['src/'], { root: ws }), true);
    assert.equal(inScope('src/link/x.js', ['src/'], { root: ws }), false, 'through a link to outside the workspace');
    assert.equal(inScope('src/link', ['src/'], { root: ws }), false, 'the link itself points outside');
    assert.equal(inScope('src/tolib/x.js', ['src/'], { root: ws }), false, 'through a link to another workspace directory');
    // Scope directory replaced by a link to elsewhere: nothing matches.
    const ws2 = join(t.dir, 'ws2'); mkdirSync(ws2); symlinkSync(join(t.dir, 'outside'), join(ws2, 'src'));
    assert.equal(inScope('src/x.js', ['src/'], { root: ws2 }), false);
    assert.equal(inScope('src/new.js', ['src/'], { root: ws }), true, 'a deleted or new file under a real scope directory');
  } finally { t.cleanup(); }
});

test('R-2: a mission whose agent creates its own scope directory passes the scope check (mocked provider)', async () => {
  const s = await setup();
  try {
    assert.ok(!existsSync(join(s.dir, 'src')));
    const task = newTask(s.rt);
    const o = await runApproved(s.rt, task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    const t = s.rt.tasks.get(task.id);
    assert.deepEqual(t.result.verification.outOfScope, []);
    assert.ok(t.result.verification.observedChanges.includes('src'), 'the created directory is observed');
    assert.equal(t.validation.results.find((r) => r.method === 'scope').result, 'PASS');
  } finally { s.cleanup(); }
});

test('R-2: a sibling with a shared prefix is still out of scope in a mission', async () => {
  const s = await setup();
  try {
    const task = newTask(s.rt, { files: ['sr'] });
    const o = await runApproved(s.rt, task.id);
    assert.equal(o.status, 'FAILED');
    assert.deepEqual(s.rt.tasks.get(task.id).result.verification.outOfScope.sort(), ['src', 'src/feature.txt']);
  } finally { s.cleanup(); }
});

// ------------------------------------------------------------------------- R-1 verification tools
test('R-1: verification tools are pre-approved only inside the sandbox, never read-only, and filtered', () => {
  const p = new ClaudeCodeProvider({ config: {}, env: {} });
  const m = { id: 'm1' };
  const at = (args) => { const i = args.indexOf('--allowedTools'); return i >= 0 ? args[i + 1] : null; };
  assert.equal(at(p.args(m, { cwd: '/w', sandboxed: false })), null, 'no sandbox: nothing pre-approved');
  assert.equal(at(p.args(m, { cwd: '/w', sandboxed: true, readOnly: true })), null, 'read-only: nothing pre-approved');
  assert.equal(at(p.args(m, { cwd: '/w', sandboxed: true })), DEFAULT_VERIFICATION_TOOLS.join(','));
  // The type check KELVYRON runs on the work is one the agent can run too.
  for (const c of ['Bash(npm run typecheck:*)', 'Bash(npm run type-check:*)', 'Bash(git diff:*)', 'Bash(git status:*)']) assert.ok(DEFAULT_VERIFICATION_TOOLS.includes(c), c);
  assert.deepEqual(verificationTools().rejected, []);
  const args = p.args(m, { cwd: '/w', sandboxed: true });
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'acceptEdits', 'permission mode unchanged');
  assert.ok(args.includes('--settings'), 'guard hook still injected');
  const custom = new ClaudeCodeProvider({ config: { verificationTools: ['Bash(npm test:*)', 'Bash(*)', 'Bash(curl:*)', 'Bash(node:*) ', 'Write', 'Bash(rm -rf:*)', 'Bash(npm run test:unit)', 'Bash(git push:*)'] }, env: {} });
  assert.equal(at(custom.args(m, { cwd: '/w', sandboxed: true })), 'Bash(npm test:*),Bash(npm run test:unit)');
  assert.deepEqual(verificationTools({ verificationTools: ['Bash(*)'] }).rejected, ['Bash(*)']);
  const off = new ClaudeCodeProvider({ config: { verificationTools: [] }, env: {} });
  assert.equal(at(off.args(m, { cwd: '/w', sandboxed: true })), null, '[] disables it');
});

test('R-1: a sandboxed mission passes --allowedTools to the (mocked) CLI and keeps the guard hook', async () => {
  const s = await setup();
  try {
    const task = newTask(s.rt);
    const o = await runApproved(s.rt, task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    const [call] = s.execCalls();
    const i = call.argv.indexOf('--allowedTools');
    assert.ok(i > 0, 'allowedTools passed');
    assert.match(call.argv[i + 1], /Bash\(node:\*\)/);
    assert.match(call.argv[call.argv.indexOf('--settings') + 1], /pretooluse-guard\.mjs/);
  } finally { s.cleanup(); }
});

test('R-1: the task test command is run by KELVYRON; an agent "unmet" with a passing test goes to REVIEW, never PASS', async () => {
  const runner = (status) => async () => ({ sandboxed: true, status, stdout: 'ok', stderr: '', executionClass: 'WORKSPACE_DERIVED_EXECUTION' });
  const task = { type: 'implementation', acceptanceCriteria: ['greet works'], validation: { testCommand: 'node --test' } };
  const checks = gatesForTask(task);
  const cmd = checks.find((c) => c.gateId === 'task:test-command');
  assert.equal(cmd.command, 'node --test'); assert.equal(cmd.writable, 'copy');
  assert.ok(checks.indexOf(cmd) < checks.findIndex((c) => c.method === 'acceptance'), 'test command runs before acceptance');
  const unmet = { criteria: [{ criterion: 'greet works', met: false, evidence: 'could not run node: needs approval' }] };
  const met = { criteria: [{ criterion: 'greet works', met: true, evidence: 'tests pass' }] };
  let r = await new ValidationEngine({ commandRunner: runner(0) }).run('t', checks, unmet);
  assert.equal(r.status, 'UNKNOWN', 'disputed criterion: human review');
  assert.equal(r.results.find((x) => x.method === 'acceptance').evidence.independentTest.result, 'PASS');
  r = await new ValidationEngine({ commandRunner: runner(1) }).run('t', checks, met);
  assert.equal(r.status, 'FAIL', 'a failing KELVYRON test fails even if the agent says met');
  r = await new ValidationEngine({ commandRunner: runner(1) }).run('t', checks, unmet);
  assert.equal(r.status, 'FAIL');
  r = await new ValidationEngine({ commandRunner: runner(0) }).run('t', checks, met);
  assert.equal(r.status, 'PASS');
  // Without a sandboxed runner nothing runs on the host and nothing passes.
  r = await new ValidationEngine({}).run('t', checks, met);
  assert.equal(r.status, 'UNKNOWN');
  // Without a test command an unmet criterion is still a FAIL (unchanged behavior).
  r = await new ValidationEngine({ commandRunner: runner(0) }).run('t', gatesForTask({ ...task, validation: {} }), unmet);
  assert.equal(r.status, 'FAIL');
});

test('R-1: testCommand declared at task creation runs in the real validation sandbox after the mission', async () => {
  const s = await setup();
  try {
    const task = newTask(s.rt, { testCommand: 'test -f src/feature.txt' });
    assert.equal(s.rt.tasks.get(task.id).validation.testCommand, 'test -f src/feature.txt');
    const o = await runApproved(s.rt, task.id);
    const gate = s.rt.tasks.get(task.id).validation.results.find((r) => r.gateId === 'task:test-command');
    assert.ok(gate, 'test command executed');
    assert.equal(gate.result, 'PASS', JSON.stringify(gate));
    assert.equal(gate.evidence.sandboxed, true);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
  } finally { s.cleanup(); }
});

// ------------------------------------------------------------------------------------ S-3 budget
test('S-3: budgetCheck reports a provider soft-cap overrun', () => {
  const p = { config: { maxBudgetUsd: 0.01 } };
  assert.equal(budgetCheck(p, { usage: { costUsdReportedByProvider: 0.031 } }).exceeded, true);
  assert.equal(budgetCheck(p, { usage: { costUsdReportedByProvider: 0.009 } }).exceeded, false);
  assert.equal(budgetCheck(p, { usage: { costUsdReportedByProvider: 0.01 } }).exceeded, false);
  assert.equal(budgetCheck({ config: {} }, { usage: { costUsdReportedByProvider: 5 } }).exceeded, false, 'no cap configured');
  assert.equal(budgetCheck(p, { usage: { reported: false }, errorInfo: { class: 'BUDGET' } }).exceeded, true, 'stopped by the provider for its budget');
  assert.equal(budgetCheck(p, { usage: { costUsdReportedByProvider: 0.031 } }).enforcement, 'provider-soft-cap');
});

test('S-3: a mission over its cap is BUDGET_EXCEEDED, not accepted, and cannot be continued (mocked cost 0.0123 > 0.01)', async () => {
  const s = await setup({ claude: { maxBudgetUsd: 0.01 } });
  try {
    const task = newTask(s.rt);
    const o = await runApproved(s.rt, task.id);
    assert.equal(o.status, 'FAILED'); assert.equal(o.budgetExceeded, true);
    const m = s.rt.missions.list().at(-1);
    assert.equal(m.status, 'BUDGET_EXCEEDED');
    assert.equal(m.errorClass, 'BUDGET');
    assert.equal(m.retryable, false);
    assert.equal(m.verification.budget.capUsd, 0.01);
    assert.ok(s.rt.audit.verify().valid);
    await assert.rejects(() => s.rt.missions.continue(m.id, 'keep going'), /BUDGET_EXCEEDED/);
  } finally { s.cleanup(); }
});

test('S-3: under the cap, a continuation chain whose cumulative cost reaches the cap is refused', async () => {
  const s = await setup({ claude: { maxBudgetUsd: 0.02 } });
  try {
    const task = newTask(s.rt, { executionPolicy: { humanReview: true } });
    const o = await runApproved(s.rt, task.id);
    assert.equal(o.status, 'REVIEW', JSON.stringify(o));
    const first = s.rt.missions.list().at(-1);
    assert.equal(first.status, 'COLLECTED');
    grantAll(s.rt);
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
    const second = await s.rt.missions.continue(first.id, 'add more');
    assert.equal(second.status, 'COLLECTED', 'second run alone stays under the cap');
    s.rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(s.rt);
    await assert.rejects(() => s.rt.missions.continue(second.mission.id, 'more'), /cumulative|at or over/);
  } finally { s.cleanup(); }
});

test('S-3: a budget overrun stops runWorkflow; no further step is started', async () => {
  const s = await setup({ claude: { maxBudgetUsd: 0.01 } });
  try {
    const a = newTask(s.rt);
    const b = s.rt.tasks.create({ title: 'Second step', objective: 'Create src/feature.txt again', type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: ['src/feature.txt exists'] });
    const run = { id: 'budget-run' };
    for (const x of [a, b]) s.rt.state.update('tasks', x.id, (y) => ({ ...y, workflowRunId: run.id }));
    s.rt.state.put('workflowRuns', { id: run.id, workflowId: 'adhoc', version: '1.0.0', status: 'RUNNING', startedAt: new Date().toISOString(), taskMap: {}, failurePolicy: 'CONTINUE' });
    for (const t of [a, b]) s.rt.approvals.request({ action: 'agent.execute', target: `task:${t.id}` });
    grantAll(s.rt);
    const r = await s.rt.orchestrator.runWorkflow(run.id);
    assert.equal(r.outcomes.length, 1, JSON.stringify(r.outcomes));
    assert.equal(r.outcomes[0].budgetExceeded, true);
    assert.equal(s.rt.missions.list().length, 1, 'only one mission started');
  } finally { s.cleanup(); }
});

// ------------------------------------------------------------------------------- S-2 environment
test('S-2: host CLAUDE_CODE_* and *_TOKEN variables never reach the agent except the explicit allowlist', () => {
  const t = tempDir();
  try {
    const hostEnv = { PATH: '/usr/bin', CLAUDE_CODE_MESSAGING_TOKEN: 'v1', CLAUDE_CODE_SESSION_ACCESS_TOKEN: 'v2', CLAUDE_CODE_OAUTH_TOKEN: 'v3', CLAUDE_CODE_SSE_PORT: '1', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli',
      MY_SERVICE_TOKEN: 'v4', TEST_AGENT_TOKEN: 'v5', TEST_AGENT_MODE: 'ok', TEST_AGENT_API_KEY: 'v6', ANTHROPIC_API_KEY: 'v7', GH_TOKEN: 'v8' };
    const profile = new ClaudeCodeProvider({ config: {}, env: hostEnv }).isolationProfile({ ...hostEnv, HOME: t.dir });
    // Even a careless configuration with wildcards cannot widen it.
    const config = { security: { agentEnvPassthrough: ['CLAUDE_*', 'CLAUDE_CODE_*', 'TEST_AGENT_*', '*', 'CLAUDE_CODE_SESSION_ACCESS_TOKEN', 'GH_TOKEN'] } };
    const { env } = buildIsolatedEnv({ hostEnv, profile: { ...profile, credentials: [] }, missionHome: join(t.dir, 'mh'), config });
    const names = Object.keys(env);
    for (const n of ['CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ACCESS_TOKEN', 'CLAUDE_CODE_SSE_PORT', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'MY_SERVICE_TOKEN', 'TEST_AGENT_TOKEN', 'TEST_AGENT_API_KEY', 'GH_TOKEN']) assert.ok(!names.includes(n), `${n} must not pass`);
    assert.ok(names.includes('CLAUDE_CODE_OAUTH_TOKEN'), 'profile-declared credential passes');
    assert.ok(names.includes('ANTHROPIC_API_KEY'));
    assert.ok(names.includes('TEST_AGENT_MODE'), 'non-secret wildcard match still passes');
    // Every CLAUDE_CODE_* or token-like name in the result is on the explicit allowlist.
    const ALLOW = new Set(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC']);
    for (const n of names) if (/^CLAUDE_CODE_|TOKEN|_KEY$/.test(n)) assert.ok(ALLOW.has(n), `${n} is not on the allowlist`);
    // Exact names from configuration pass for ordinary secrets the human listed by name.
    assert.deepEqual(Object.keys(passthroughEnv(hostEnv, ['MY_SERVICE_TOKEN'])), ['MY_SERVICE_TOKEN']);
    assert.deepEqual(Object.keys(passthroughEnv(hostEnv, ['MY_*'])), []);
    assert.deepEqual(Object.keys(passthroughEnv(hostEnv, ['CLAUDE_CODE_SESSION_ACCESS_TOKEN'])), [], 'Claude Code credentials only via the provider profile');
  } finally { t.cleanup(); }
});
