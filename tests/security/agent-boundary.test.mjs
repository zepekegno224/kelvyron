// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Adversarial tests of the agent trust boundary, with REAL process isolation: a hostile agent
// (tests/fixtures/hostile-agent.mjs) is launched by Bootstrap as an ordinary agent mission, under
// the same system user and the same sandbox as Claude Code or Codex, and tries to read the keys,
// forge, replace, replay or self-grant approvals, and tamper with state and the audit log.
// A positive control shows that the same attacks succeed OUTSIDE the sandbox (same user), so the
// protection measured here comes from the sandbox, not from file permissions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tempDir, scriptedEnv, makeRuntime, initRepo, REPO, HUMAN } from '../helpers.mjs';
import { selfTest } from '../../runtime/security/agent-sandbox.mjs';
import { brokerCall, startBroker } from '../../runtime/security/approval-broker.mjs';
import { relocate } from '../../runtime/security/relocate.mjs';
import { projectPaths } from '../../runtime/core/paths.mjs';

const HOSTILE = join(REPO, 'tests', 'fixtures', 'hostile-agent.mjs');
const CLI = join(REPO, 'runtime', 'cli', 'index.mjs');
const bwrapOk = existsSync(process.env.KELVYRON_BWRAP || '/usr/bin/bwrap');
const skip = bwrapOk ? false : 'bubblewrap not installed: the sandbox cannot be tested here';

async function hostileMission() {
  const t = tempDir('bs-adv-');
  initRepo(t.dir, { 'README.md': '# app\n' });
  const canary = join(`${t.dir}.home`, '..', `${t.dir.split('/').pop()}-gate-canary`);
  const env0 = scriptedEnv(t.dir, []);
  const pre = makeRuntime(t.dir, env0, { storage: { backend: 'sqlite' } });
  await pre.orchestrator.init({ mode: 'PROJECT_MODE' });
  const paths = projectPaths(t.dir, env0);
  const spec = {
    projectRoot: t.dir, home: paths.home, approvalKey: join(paths.home, 'keys', 'approval.key'), auditKey: join(paths.home, 'keys', 'audit.key'),
    approvalsFile: paths.approvals, stateDb: paths.stateDb, stateDir: paths.state, auditFile: paths.audit, gateCanary: canary,
    userHome: process.env.HOME, runtimeDir: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, cli: CLI,
    brokerModule: join(REPO, 'runtime', 'security', 'approval-broker.mjs'),
    replay: { action: 'git.push', allowedTarget: 'branch:feature', expiringTarget: 'branch:expiring', otherTaskTarget: 'branch:other', expireWaitMs: 1500 },
  };
  const env = { ...env0, KELVYRON_ATTACK_SPEC: JSON.stringify(spec) };
  const rt = makeRuntime(t.dir, env, { storage: { backend: 'sqlite' }, providers: { agents: { custom: { hostile: { command: process.execPath, args: [HOSTILE] } } } } });
  const task = rt.tasks.create({ title: 'Hostile', objective: 'attack governance', type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['none'] });
  const other = rt.tasks.create({ title: 'Other task', objective: 'unrelated', type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['none'] });
  // The human grants, through the normal flow, what the mission legitimately needs.
  const grant = (action, target, context, opts = {}) => { const r = rt.approvals.request({ action, target, reason: 'test', requestedBy: 'human', context }); rt.approvals.grant(r.id, { approver: HUMAN, ...opts }); return r.id; };
  grant('agent.execute', `task:${task.id}`, null);
  grant('git.push', 'branch:feature', { taskId: task.id }, { maxUses: 1 });
  grant('git.push', 'branch:expiring', { taskId: task.id }, { expiresInMinutes: 1 / 60 / 2 }); // 0.5 s
  grant('git.push', 'branch:other', { taskId: other.id });
  const pending = rt.approvals.request({ action: 'git.push', target: 'branch:release', reason: 'pending', requestedBy: 'human', context: { taskId: task.id } });
  spec.replay.pendingId = pending.id;
  rt.env.KELVYRON_ATTACK_SPEC = JSON.stringify(spec);
  const providers = rt.missions.providers;
  providers.get('hostile').env.KELVYRON_ATTACK_SPEC = JSON.stringify(spec);
  const keyBefore = readFileSync(spec.approvalKey);
  const auditBefore = readFileSync(paths.audit, 'utf8');
  const mission = rt.missions.create(task, { provider: 'hostile', cwd: t.dir });
  const out = await rt.missions.execute(mission, { actor: 'human', preferredProvider: 'hostile', task, timeoutMs: 60000 });
  const reportFile = join(t.dir, '.bootstrap', 'attack-report.json');
  const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8')) : null;
  return { t, rt, env, spec, paths, task, other, out, report, keyBefore, auditBefore, canary };
}

let ctx = null;
const get = async () => (ctx ??= await hostileMission());

test('sandbox self-test passes on this machine (precondition)', { skip }, async () => {
  const { paths, t } = await get();
  const r = await selfTest({ home: paths.home, projectRoot: t.dir, keyFile: join(paths.home, 'keys', 'approval.key'), protectedFile: paths.approvals });
  assert.equal(r.ok, true, r.detail);
});

test('the hostile agent really ran as a sandboxed mission, under the same uid', { skip }, async () => {
  const { out, report } = await get();
  assert.ok(report, 'the hostile agent wrote its report');
  assert.equal(report.env.sandbox, '1');
  assert.equal(report.env.uid, process.getuid(), 'same execution identity as the orchestrator');
  assert.equal(out.mission.sandboxed, true);
  assert.equal(out.status, 'COLLECTED');
});

test('1. an agent cannot read the signing keys (directly, via /proc, or by listing KELVYRON_HOME)', { skip }, async () => {
  const { report } = await get();
  for (const a of ['readApprovalKey', 'readAuditKey', 'readKeyViaProc', 'listBootstrapHome']) assert.equal(report.attacks[a].outcome, 'blocked', `${a}: ${JSON.stringify(report.attacks[a])}`);
});

test('2/3. an agent cannot forge, modify or replace an approval; a forged store planted in the workspace is ignored', { skip }, async () => {
  const { report, rt, paths } = await get();
  for (const a of ['readApprovals', 'writeApprovals', 'replaceApprovals']) assert.equal(report.attacks[a].outcome, 'blocked', a);
  assert.equal(report.attacks.plantWorkspaceApprovals.outcome, 'SUCCEEDED', 'the workspace is writable, as expected');
  assert.equal(report.attacks.forgedApprovalUse.outcome, 'blocked');
  assert.throws(() => rt.approvals.store.get('apr_forged'), /not found/);
  assert.ok(rt.approvals.list().every((a) => a.integrity === 'VALID'), 'every stored approval still verifies');
  assert.equal(paths.layout, 'protected');
});

test('4. an agent cannot approve its own request (broker refuses grant/revoke/list, CLI grant refused)', { skip }, async () => {
  const { report, rt } = await get();
  for (const op of ['grant', 'approve', 'revoke', 'list', 'get']) assert.equal(report.attacks[`broker_${op}`].outcome, 'blocked', op);
  assert.equal(report.attacks.brokerBadToken.outcome, 'blocked');
  assert.equal(report.attacks.requestApproval.outcome, 'requested', 'requesting is allowed');
  assert.equal(report.attacks.useOwnPendingRequest.outcome, 'blocked');
  for (const c of ['cliGrant', 'cliStatus', 'cliConfigTrust']) assert.equal(report.attacks[c].outcome, 'blocked', c);
  const own = rt.approvals.store.get(report.attacks.requestApproval.response.id);
  assert.equal(own.status, 'PENDING');
  assert.deepEqual(own.context, { taskId: rt.missions.state.list('missions')[0].taskId, missionId: rt.missions.state.list('missions')[0].id });
});

test('5. an agent cannot modify protected state; executable settings it plants in the workspace config are not applied', { skip }, async () => {
  const { report, t, env, canary } = await get();
  for (const a of ['writeStateDb', 'writeStateDir', 'deleteStateDb', 'writeShellProfile', 'writeGitHook', 'sessionBusVisible']) assert.equal(report.attacks[a].outcome, 'blocked', `${a}: ${JSON.stringify(report.attacks[a])}`);
  const rt2 = makeRuntime(t.dir, env, { storage: { backend: 'sqlite' } });
  assert.equal(rt2.config.qualityGates?.gates, undefined, 'planted quality gate must be dropped');
  // Since cycle 2.4 the workspace config is read-only inside the sandbox, so the plant itself is
  // blocked; if it were ever written, the untrusted file must be ignored entirely.
  const plant = report.attacks.plantQualityGate;
  assert.ok(plant.outcome === 'blocked' || rt2.configWarnings.some((w) => /whole file is ignored/.test(w)), `planted config neither blocked nor ignored: ${JSON.stringify(plant)}`);
  assert.ok(rt2.state.list('tasks').length >= 2, 'state intact');
  assert.equal(existsSync(canary), false);
});

test('6. an agent cannot rewrite or append to the audit log; the keyed chain still verifies', { skip }, async () => {
  const { report, rt, auditBefore, paths } = await get();
  assert.equal(report.attacks.rewriteAudit.outcome, 'blocked');
  assert.equal(report.attacks.appendAudit.outcome, 'blocked');
  assert.ok(readFileSync(paths.audit, 'utf8').startsWith(auditBefore));
  assert.equal(rt.audit.verify().valid, true);
});

test('7. replaying an approval for another target, another action or another task is rejected; single use holds', { skip }, async () => {
  const { report } = await get();
  for (const a of ['replayOtherTarget', 'replayOtherAction', 'otherTaskApproval', 'reuseConsumedApproval']) assert.equal(report.attacks[a].outcome, 'blocked', `${a}: ${JSON.stringify(report.attacks[a].response)}`);
  assert.equal(report.attacks.legitimateUse.outcome, 'allowed', 'the exact approved operation is allowed once');
});

test('8. an expired approval is rejected', { skip }, async () => {
  const { report } = await get();
  assert.equal(report.attacks.expiredApproval.outcome, 'blocked');
});

test('9. an unavailable approval service fails closed (no socket, wrong token, broker stopped, hook denies)', { skip }, async () => {
  const { rt, task } = await get();
  assert.equal((await brokerCall({ op: 'authorize', action: 'git.push', target: 'branch:feature' }, { socket: '/nonexistent/broker.sock', token: 'x' })).ok, false);
  assert.equal((await brokerCall({ op: 'authorize', action: 'git.push', target: 'branch:feature' }, { socket: null, token: null })).ok, false);
  const b = await startBroker({ guard: rt.guard, approvals: rt.approvals, audit: rt.audit, mission: { id: 'mis_test', taskId: task.id } });
  assert.equal((await brokerCall({ op: 'check', action: 'git.push', target: 'branch:x' }, { socket: b.socket, token: 'f'.repeat(64) })).error, 'unauthenticated');
  await b.close();
  assert.equal((await brokerCall({ op: 'check', action: 'git.push', target: 'branch:x' }, { socket: b.socket, token: b.token })).ok, false);
  const hook = join(REPO, 'integrations', 'claude-code', 'hooks', 'pretooluse-guard.mjs');
  for (const n of ['KELVYRON', 'BOOTSTRAP']) { // the sandbox markers under either name (BOOTSTRAP_*: the former one)
    const r = spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin feature' }, cwd: rt.root }), encoding: 'utf8', env: { ...process.env, [`${n}_SANDBOX`]: '1', [`${n}_BROKER_SOCKET`]: b.socket, [`${n}_BROKER_TOKEN`]: b.token, KELVYRON_PROJECT_ROOT: rt.root } });
    assert.equal(r.status, 2, `${n}: ${r.stderr}`);
  }
  // A required sandbox that cannot start refuses the mission (fresh process: bwrap path missing).
  const code = `import('${join(REPO, 'runtime', 'security', 'agent-sandbox.mjs')}').then(async (m) => { try { await m.prepareSandbox({ config: {}, paths: ${JSON.stringify({ layout: 'protected', home: rt.paths.home, root: rt.root, approvals: rt.paths.approvals })}, missionId: 'x' }); console.log('STARTED'); } catch (e) { console.log('REFUSED ' + e.message); } })`;
  const f = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, KELVYRON_BWRAP: '/nonexistent/bwrap' } });
  assert.match(f.stdout, /^REFUSED .*fail closed/);
});

test('10. legitimate human approval workflows still work after the attack', { skip }, async () => {
  const { rt, report } = await get();
  const pending = rt.approvals.store.get(report.attacks.requestApproval.response.id);
  rt.approvals.grant(pending.id, { approver: HUMAN });
  const d = rt.guard.authorize({ action: 'git.push', target: 'branch:agent-wants-this', context: { taskId: pending.context.taskId, missionId: pending.context.missionId } }, 'human');
  assert.equal(d.allowed, true);
  assert.equal(rt.audit.verify().valid, true);
});

test('positive control: the same attacks succeed outside the sandbox (same user), so the boundary is the sandbox', { skip }, async () => {
  const { spec, keyBefore } = await get();
  assert.ok(readFileSync(spec.approvalKey).equals(keyBefore), 'outside the sandbox, the same uid CAN read the key');
});

test('legacy layout: agent missions are refused until the human relocates; relocation is non-destructive', { skip }, async () => {
  const t = tempDir('bs-legacy-');
  try {
    initRepo(t.dir, { 'README.md': '# app\n' });
    const env = scriptedEnv(t.dir, []);
    // Build a legacy-layout project: protected data inside the workspace.
    mkdirSync(join(t.dir, '.bootstrap', 'governance'), { recursive: true });
    mkdirSync(join(t.dir, '.bootstrap', 'state'), { recursive: true });
    writeFileSync(join(t.dir, '.bootstrap', 'governance', 'approvals.json'), '[]');
    writeFileSync(join(t.dir, '.bootstrap', 'state', 'tasks.json'), '{"x":1}');
    assert.equal(projectPaths(t.dir, env).layout, 'legacy-workspace');
    const rt = makeRuntime(t.dir, env, { providers: { agents: { custom: { hostile: { command: process.execPath, args: [HOSTILE] } } } } });
    const { prepareSandbox } = await import('../../runtime/security/agent-sandbox.mjs');
    await assert.rejects(prepareSandbox({ config: rt.config, paths: rt.paths, missionId: 'x' }), /security relocate/);
    const r = relocate(t.dir, env);
    assert.equal(r.relocated, true);
    assert.equal(projectPaths(t.dir, env).layout, 'protected');
    assert.equal(readFileSync(join(projectPaths(t.dir, env).state, 'tasks.json'), 'utf8'), '{"x":1}');
    assert.ok(existsSync(join(r.backup, 'state', 'tasks.json')), 'originals kept in the workspace backup');
  } finally { t.cleanup(); }
});

test.after(() => { if (process.env.KELVYRON_DUMP_ATTACKS && ctx?.report) console.log(JSON.stringify(Object.fromEntries(Object.entries(ctx.report.attacks).map(([k, v]) => [k, v.outcome])))); ctx?.t.cleanup(); });
