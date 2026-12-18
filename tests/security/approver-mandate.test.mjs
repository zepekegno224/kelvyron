// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Autonomy mandate with the separate approver identity (daemon mode). The person signs the mandate
// with the approval daemon (passphrase here); the daemon itself signs every grant derived from it
// (op "derive"), after checking the parent in its own ledger and the shared table (DERIVABLE). These
// tests check what the daemon refuses on its own, whatever the runtime sends: anything outside the
// table, another run, a forged or derived parent, a revoked or expired parent, a gate decided by the
// agents without a deliberation. The daemon runs as the SAME user here (private temp home,
// insecureAllowSameUid), as in approver-identity.test.mjs. AI calls use the scripted TEST DOUBLE.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { tempDir, scriptedEnv, makeRuntime, WORK_OK, REPO } from '../helpers.mjs';
import { initApproverHome, setDaemonPassphrase, MAX_DERIVED_PER_PARENT } from '../../runtime/security/approverd.mjs';
import { RemoteApprover, approverRequest } from '../../runtime/security/approver-client.mjs';
import { signToken } from '../../runtime/security/approver-protocol.mjs';
import { AuthorizationStore } from '../../runtime/security/authorization-store.mjs';
import { ApprovalEngine, deliberationDigest } from '../../runtime/security/approval-engine.mjs';
import { ExecutionGuard } from '../../runtime/security/execution-guard.mjs';
import { Autopilot } from '../../runtime/core/orchestrator/autopilot.mjs';

const PASS = 'correct horse battery staple';
const HUMAN = { name: 'test-owner', channel: 'cli-tty', kind: 'human' };
const withPass = (p = PASS) => { const a = { ...HUMAN }; Object.defineProperty(a, 'passphrase', { value: p, enumerable: false }); return a; };
const RUN = 'run-mandate0-0000aaaa';
const OTHER = 'run-mandate1-0000bbbb';
const DELIB = { runId: RUN, gate: 'plan-and-tasks-approval', critic: 'product-owner', provider: 'scripted', critiques: 1, revisions: 0, summary: 'agreed' };

let base; let daemon; let socket; let pubFile;
before(async () => {
  base = mkdtempSync(join('/tmp', 'bs-apm-'));
  const daemonHome = join(base, 'daemon');
  const { publicKeyFile } = initApproverHome(daemonHome);
  setDaemonPassphrase(daemonHome, PASS);
  mkdirSync(join(base, 'etc'), { mode: 0o755 });
  pubFile = join(base, 'etc', 'approver.pub');
  copyFileSync(publicKeyFile, pubFile);
  mkdirSync(join(base, 'run'), { mode: 0o750 });
  socket = join(base, 'run', 'd.sock');
  const child = spawn(process.execPath, [join(REPO, 'runtime', 'cli', 'approverd.mjs'), 'serve', '--home', daemonHome, '--socket', socket], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = ''; child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 200 && !log.includes('listening'); i++) await new Promise((r) => setTimeout(r, 25));
  assert.match(log, /listening/);
  daemon = { child, log: () => log, close: () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); }) };
});
after(async () => { await daemon?.close(); rmSync(base, { recursive: true, force: true }); });

const remote = () => new RemoteApprover({ socket, publicKeyFile: pubFile, insecureAllowSameUid: true });
function engine() {
  const t = tempDir('bs-apm-store-');
  const store = new AuthorizationStore(join(t.dir, 'approvals.json'), randomBytes(32));
  const approvals = new ApprovalEngine({ store, remote: remote() });
  return { t, store, approvals, guard: new ExecutionGuard({ approvals }) };
}
function mandateIn(approvals, runId = RUN, minutes = 7 * 24 * 60) {
  const req = approvals.request({ action: 'run.autonomy', target: `run:${runId}`, scope: `Agents decide for ${runId}`, requestedBy: HUMAN.name });
  return approvals.grant(req.id, { approver: withPass(), expiresInMinutes: minutes, maxUses: 1 });
}
const child = (approvals, action, target, context = null) => approvals.request({ action, target, requestedBy: 'orchestrator', ...(context ? { context } : {}) });
const approvalOf = (r) => ({ id: r.id, action: r.action, target: r.target, environment: r.environment, scope: r.scope, context: r.context ?? null });
const derive = (msg) => approverRequest(socket, { op: 'derive', ...msg });
const payloadOf = (tok) => JSON.parse(Buffer.from(tok.p, 'base64url').toString('utf8'));

test('the daemon signs grants derived from a mandate it signed: agent runs, task-bound AI calls, a gate the agents agreed on', () => {
  const { t, approvals, guard } = engine();
  const m = mandateIn(approvals);
  assert.ok(m.daemonGrant, 'the mandate itself is signed by the daemon');
  const run = child(approvals, 'agent.execute', 'task:task-m1');
  const g = approvals.grantDerived(run.id, { parentId: m.id, runId: RUN });
  assert.equal(g.status, 'APPROVED');
  assert.equal(g.approver.derivedFrom, m.id);
  assert.equal(g.approver.name, HUMAN.name, 'the authority stays the person who signed the mandate');
  assert.ok(g.daemonGrant && g.approver.daemonKeyId);
  const p = payloadOf(g.daemonGrant);
  assert.equal(p.approver.method, 'derived'); assert.equal(p.approver.derivedFrom, m.id); assert.equal(p.runId, RUN);
  assert.equal(g.maxUses, 5);
  // The use is counted by the daemon (signed receipt), as for any daemon grant.
  guard.authorize({ action: 'agent.execute', target: 'task:task-m1' }, 'orchestrator');
  assert.equal(approvals.store.get(run.id).uses, 1);
  // An AI call must be bound to its task.
  const ai = child(approvals, 'ai.invoke.remote', 'provider:openai', { taskId: 'task-m1' });
  assert.equal(approvals.grantDerived(ai.id, { parentId: m.id, runId: RUN }).status, 'APPROVED');
  // A gate decided by the agents: the daemon records the digest of their deliberation.
  const gate = approvals.request({ action: 'decision.approve', target: `gate:${RUN}:plan-and-tasks-approval`, requestedBy: 'orchestrator' });
  const gg = approvals.grantDerived(gate.id, { parentId: m.id, runId: RUN, deliberation: DELIB });
  assert.equal(gg.approver.decidedBy, 'agents');
  assert.equal(payloadOf(gg.daemonGrant).deliberation, deliberationDigest(DELIB));
  assert.equal(payloadOf(gg.daemonGrant).approver.decidedBy, 'agents');
  approvals.consume(gate.id, 'orchestrator');
  assert.equal(approvals.store.get(gate.id).status, 'CONSUMED');
  t.cleanup();
});

test('the daemon refuses what the table does not allow, whatever the runtime sends', async () => {
  const { t, approvals } = engine();
  const m = mandateIn(approvals);
  const parent = m.daemonGrant;
  const refuse = async (r, extra = {}, re = /only covers/) => {
    const res = await derive({ approval: approvalOf(r), parent, runId: RUN, ...extra });
    assert.equal(res.ok, false, `${r.action} ${r.target} must be refused`);
    assert.match(res.error, re);
  };
  // Destructive and external operations: never derivable.
  await refuse(child(approvals, 'git.push', 'branch:main'));
  await refuse(child(approvals, 'file.delete', 'path:/tmp/x'));
  await refuse(child(approvals, 'deploy.production', 'env:prod'));
  await refuse(child(approvals, 'run.autonomy', `run:${RUN}`));
  // An AI call without its task.
  await refuse(child(approvals, 'ai.invoke.remote', 'provider:openai'));
  // A gate of another run, through this run's mandate.
  await refuse(child(approvals, 'decision.approve', `gate:${OTHER}:plan-and-tasks-approval`), { deliberation: deliberationDigest(DELIB) });
  // The mandate of RUN presented for OTHER.
  await refuse(child(approvals, 'agent.execute', 'task:task-x1'), { runId: OTHER }, /only the autonomy mandate/);
  // A gate decided by the agents without the digest of their deliberation.
  await refuse(child(approvals, 'decision.approve', `gate:${RUN}:delivery-acceptance`), {}, /deliberation/);
  // Another environment.
  await refuse(approvals.request({ action: 'agent.execute', target: 'task:task-env', environment: 'production', requestedBy: 'x' }));
  // The engine refuses the same before it even asks the daemon.
  assert.throws(() => approvals.grantDerived(child(approvals, 'git.push', 'branch:dev').id, { parentId: m.id, runId: RUN }), /only covers/);
  t.cleanup();
});

test('the daemon refuses a forged, unknown or derived parent, and a parent that is not a mandate or the plan decision', async () => {
  const { t, approvals } = engine();
  const m = mandateIn(approvals);
  const c = child(approvals, 'agent.execute', 'task:task-p1');
  // Signed with another key (an attacker's own).
  const { privateKey } = generateKeyPairSync('ed25519');
  const forged = signToken(privateKey, payloadOf(m.daemonGrant));
  let r = await derive({ approval: approvalOf(c), parent: forged, runId: RUN });
  assert.equal(r.ok, false); assert.match(r.error, /signature invalid/);
  // Payload edited, signature kept.
  const edited = { p: Buffer.from(JSON.stringify({ ...payloadOf(m.daemonGrant), target: `run:${OTHER}` })).toString('base64url'), s: m.daemonGrant.s };
  r = await derive({ approval: approvalOf(c), parent: edited, runId: OTHER });
  assert.equal(r.ok, false); assert.match(r.error, /signature invalid/);
  // A derived grant used as a parent: refused (a mandate cannot be passed on).
  const first = approvals.grantDerived(c.id, { parentId: m.id, runId: RUN });
  const c2 = child(approvals, 'agent.execute', 'task:task-p2');
  r = await derive({ approval: approvalOf(c2), parent: first.daemonGrant, runId: RUN });
  assert.equal(r.ok, false); assert.match(r.error, /only a grant a person gave/);
  // Any other grant a person gave (here git.push) covers nothing.
  const push = approvals.request({ action: 'git.push', target: 'branch:feature', requestedBy: 'cli' });
  const pg = approvals.grant(push.id, { approver: withPass() });
  r = await derive({ approval: approvalOf(c2), parent: pg.daemonGrant, runId: RUN });
  assert.equal(r.ok, false); assert.match(r.error, /only the autonomy mandate/);
  // The same approval is never signed twice.
  r = await derive({ approval: approvalOf(c), parent: m.daemonGrant, runId: RUN });
  assert.equal(r.ok, false); assert.match(r.error, /already granted/);
  t.cleanup();
});

test('the approval of the plan and its tasks covers agent runs of its run, but never lets the agents decide a gate', async () => {
  const { t, approvals, guard } = engine();
  const gate = approvals.request({ action: 'decision.approve', target: `gate:${RUN}:plan-and-tasks-approval`, requestedBy: 'orchestrator' });
  approvals.grant(gate.id, { approver: withPass() });
  guard.authorize({ action: 'decision.approve', target: `gate:${RUN}:plan-and-tasks-approval` }, 'orchestrator');
  assert.equal(approvals.store.get(gate.id).status, 'CONSUMED');
  // Consumed, it still covers the agent runs of the tasks it approved (objective delivery 2.0.0).
  const c = child(approvals, 'agent.execute', 'task:task-g1');
  assert.equal(approvals.grantDerived(c.id, { parentId: gate.id, runId: RUN }).status, 'APPROVED');
  const d = child(approvals, 'decision.approve', `gate:${RUN}:delivery-acceptance`);
  const r = await derive({ approval: approvalOf(d), parent: approvals.store.get(gate.id).daemonGrant, runId: RUN, deliberation: deliberationDigest(DELIB) });
  assert.equal(r.ok, false); assert.match(r.error, /only the autonomy mandate lets the agents decide/);
  t.cleanup();
});

test('a task belongs to one run: the daemon refuses to cover it again for another run', async () => {
  const { t, approvals } = engine();
  const a = mandateIn(approvals, RUN);
  const b = mandateIn(approvals, OTHER);
  approvals.grantDerived(child(approvals, 'agent.execute', 'task:task-shared').id, { parentId: a.id, runId: RUN });
  const again = child(approvals, 'ai.invoke.remote', 'provider:openai', { taskId: 'task-shared' });
  const r = await derive({ approval: approvalOf(again), parent: b.daemonGrant, runId: OTHER });
  assert.equal(r.ok, false); assert.match(r.error, /belongs to another run/);
  t.cleanup();
});

test('a derived grant never outlives its mandate', () => {
  const { t, approvals } = engine();
  const m = mandateIn(approvals, RUN, 30);
  const g = approvals.grantDerived(child(approvals, 'agent.execute', 'task:task-short').id, { parentId: m.id, runId: RUN });
  assert.ok(Date.parse(g.expiresAt) <= Date.parse(m.expiresAt), `${g.expiresAt} after ${m.expiresAt}`);
  assert.equal(g.expiresAt, payloadOf(g.daemonGrant).expiresAt);
  t.cleanup();
});

test('revoking the mandate in the daemon makes every derived grant unusable there, even restored from a copy', async () => {
  const { t, store, approvals, guard } = engine();
  const m = mandateIn(approvals);
  const c = child(approvals, 'agent.execute', 'task:task-r1');
  approvals.grantDerived(c.id, { parentId: m.id, runId: RUN });
  const snapshot = readFileSync(store.file, 'utf8');
  approvals.revoke(m.id, { approver: withPass(), reason: 'take the decisions back' });
  assert.equal(store.get(c.id).status, 'REVOKED', 'the local cascade');
  // A same-user process restores the store from before the revocation: the daemon still refuses.
  writeFileSync(store.file, snapshot);
  assert.equal(store.get(c.id).status, 'APPROVED');
  assert.throws(() => guard.authorize({ action: 'agent.execute', target: 'task:task-r1' }, 'orchestrator'), /revoked/);
  // And nothing more can be derived from it.
  assert.throws(() => approvals.grantDerived(child(approvals, 'agent.execute', 'task:task-r2').id, { parentId: m.id, runId: RUN }), /revoked/);
  // The daemon's log is read by this event loop, blocked during the synchronous calls above.
  for (let i = 0; i < 80 && !/revoked apr[-_]\S+ and 1 derived grant/.test(daemon.log()); i++) await new Promise((r) => setTimeout(r, 25));
  assert.match(daemon.log(), new RegExp(`revoked ${m.id} and 1 derived grant`));
  t.cleanup();
});

test(`at most ${MAX_DERIVED_PER_PARENT} grants are derived from one mandate`, async () => {
  const { t, approvals } = engine();
  const m = mandateIn(approvals);
  const mk = (i) => ({ id: `apr-bulk${String(i).padStart(4, '0')}`, action: 'agent.execute', target: `task:task-bulk${i}`, environment: 'local', scope: `task:task-bulk${i}`, context: null });
  for (let i = 0; i < MAX_DERIVED_PER_PARENT; i++) {
    const r = await derive({ approval: mk(i), parent: m.daemonGrant, runId: RUN });
    assert.equal(r.ok, true, r.error);
  }
  const over = await derive({ approval: mk(MAX_DERIVED_PER_PARENT), parent: m.daemonGrant, runId: RUN });
  assert.equal(over.ok, false); assert.match(over.error, /at most/);
  t.cleanup();
});

// ---------------------------------------------------------------- the whole objective, daemon mode

const task = (key, type, dependsOn = []) => ({ key, title: `Task ${key}`, type, objective: `Produce ${key}`, acceptanceCriteria: [`${key} is done`], dependsOn });
const AGREE = { verdict: 'agree', summary: 'The plan delivers the objective with checkable tasks.', issues: [] };
const RULES = [
  { match: 'TASK: Break the plan', json: { ...WORK_OK, content: '## Tasks\n- outline\n- draft', tasks: [task('outline', 'document'), task('draft', 'deliverable', ['outline'])] } },
  { match: '^OBJECTIVE: [^\\n]*\\n\\nPLAN:\\n', json: AGREE },
  { match: 'DELIVERED WORK:', json: AGREE },
];

test('daemon mode end to end: the person signs the mandate with the daemon, the agents decide both gates, every step signed by the daemon', async () => {
  const t = tempDir('bs-apm-rt-');
  const env = scriptedEnv(t.dir, RULES);
  const cfg = { autopilot: { intervalMs: 300, idleBackoffMs: 100 }, security: { approver: { mode: 'daemon', socket, publicKeyFile: pubFile, insecureAllowSameUid: true } } };
  const rt = () => makeRuntime(t.dir, env, cfg);
  await rt().orchestrator.init({ mode: 'GENERIC_MODE' });
  assert.ok(rt().approvals.remote);
  const pilot = new Autopilot({ runtime: rt });
  try {
    const { run } = await rt().orchestrator.plan('Write an onboarding guide');
    // Without the passphrase the daemon signs nothing: no mandate.
    assert.throws(() => rt().orchestrator.grantMandate(run.id, { approver: withPass('wrong passphrase here') }), /wrong approver passphrase/);
    assert.equal(rt().orchestrator.mandateFor(run.id), null);
    const mandate = rt().orchestrator.grantMandate(run.id, { approver: withPass() });
    assert.ok(mandate.daemonGrant);
    assert.equal(rt().orchestrator.mandateFor(run.id)?.id, mandate.id);
    pilot.start();
    const end = Date.now() + 30000;
    while (rt().workflows.refresh(run.id).status !== 'COMPLETED') { if (Date.now() > end) throw new Error(`run not completed: ${JSON.stringify(rt().approvals.list({ status: 'PENDING' }).map((a) => a.target))}`); await new Promise((r) => setTimeout(r, 50)); }
    assert.equal(rt().approvals.list({ status: 'PENDING' }).length, 0, 'nothing was asked');
    const remoteCheck = remote();
    for (const gate of ['plan-and-tasks-approval', 'delivery-acceptance']) {
      const g = rt().approvals.list().filter((a) => a.target === `gate:${run.id}:${gate}`).at(-1);
      assert.equal(g.status, 'CONSUMED', gate);
      assert.equal(g.approver.decidedBy, 'agents');
      assert.equal(g.approver.derivedFrom, mandate.id);
      const p = remoteCheck.verifyGrant(g);
      assert.ok(p, `${gate}: signed by the daemon`);
      assert.equal(p.approver.method, 'derived');
      assert.equal(p.deliberation, deliberationDigest(g.deliberation));
    }
    assert.equal(rt().audit.verify().valid, true);
  } finally { pilot.close(); t.cleanup(); }
});

test('the daemon signs web research from the mandate only: one host, bound to one task, one use', async () => {
  const { t, approvals, guard } = engine();
  const m = mandateIn(approvals);
  const r = child(approvals, 'research.web', 'host:docs.example.org', { taskId: 'task-w1' });
  const g = approvals.grantDerived(r.id, { parentId: m.id, runId: RUN });
  assert.equal(g.status, 'APPROVED'); assert.equal(g.maxUses, 1); assert.equal(g.approver.derivedFrom, m.id);
  assert.equal(g.approver.decidedBy, undefined, 'web research is not a decision of the agents');
  const p = payloadOf(g.daemonGrant);
  assert.equal(p.context.taskId, 'task-w1'); assert.equal(p.maxUses, 1); assert.equal(p.approver.decidedBy, undefined);
  // Bound to its task: another task, or no task, cannot use it.
  assert.equal(guard.check({ action: 'research.web', target: 'host:docs.example.org' }).allowed, false);
  assert.equal(guard.check({ action: 'research.web', target: 'host:docs.example.org', context: { taskId: 'task-w2' } }).allowed, false);
  guard.authorize({ action: 'research.web', target: 'host:docs.example.org', context: { taskId: 'task-w1' } }, 'orchestrator');
  assert.equal(guard.check({ action: 'research.web', target: 'host:docs.example.org', context: { taskId: 'task-w1' } }).allowed, false, 'one use');
  const parent = m.daemonGrant;
  const refuse = async (req, re, par = parent) => {
    const res = await derive({ approval: approvalOf(req), parent: par, runId: RUN });
    assert.equal(res.ok, false, `${req.target} must be refused`); assert.match(res.error, re);
  };
  await refuse(child(approvals, 'research.web', 'host:docs.example.org'), /only covers/);
  await refuse(child(approvals, 'research.web', 'host:*', { taskId: 'task-w1' }), /only covers/);
  await refuse(child(approvals, 'research.web', 'url:https://docs.example.org/x', { taskId: 'task-w1' }), /only covers/);
  // The approval of the plan and its tasks never covers web research.
  const gate = approvals.request({ action: 'decision.approve', target: `gate:${RUN}:plan-and-tasks-approval`, requestedBy: 'orchestrator' });
  approvals.grant(gate.id, { approver: withPass() });
  const fromGate = child(approvals, 'research.web', 'host:docs.example.org', { taskId: 'task-w3' });
  await refuse(fromGate, /only the autonomy mandate covers research\.web/, approvals.store.get(gate.id).daemonGrant);
  assert.throws(() => approvals.grantDerived(fromGate.id, { parentId: gate.id, runId: RUN }), /Only the autonomy mandate covers research\.web/);
  t.cleanup();
});
