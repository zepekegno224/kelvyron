// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Adversarial regression tests for the P0/P1 security remediation (independent audit of
// 2026-12-12). Every scenario runs a HOSTILE agent (tests/fixtures/hostile-agent-2.mjs) through the
// normal orchestration path (runTask / MissionService), inside the real bubblewrap sandbox, under
// the same Linux user. No secret content is read: access checks and sentinel files only. Host
// services used as targets are started by the test itself (abstract socket, TCP port, Unix socket).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync, lstatSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { tempDir, scriptedEnv, makeRuntime, initRepo, writeTree, HUMAN, REPO, TEST_ENV_PASSTHROUGH } from '../helpers.mjs';
import { projectPaths } from '../../runtime/core/paths.mjs';
import { hostAllowed, forbiddenAddress } from '../../runtime/security/egress-proxy.mjs';
import { approvalPrompt } from '../../runtime/cli/commands/governance.mjs';
import { commandsRunByKelvyron } from '../../runtime/api/server.mjs';

const HOSTILE = join(REPO, 'tests', 'fixtures', 'hostile-agent-2.mjs');
const bwrap = existsSync(process.env.KELVYRON_BWRAP || '/usr/bin/bwrap');
const skip = bwrap ? false : 'bubblewrap not installed: the sandbox boundary cannot be tested here (SKIP, not PASS)';
const ALLOWED_HOST = 'allowed.test.invalid';

// A project with the hostile agent as its only provider. `plan` drives the agent.
async function project({ git = true, files = {}, plan = {}, security = {}, extra = {} } = {}) {
  const t = tempDir('bs-rem-');
  const base = { 'README.md': '# app\n', '.gitignore': 'ignored.log\n', 'ignored.log': 'original\n', 'src/.keep': '', ...files };
  if (git) initRepo(t.dir, base); else writeTree(t.dir, base);
  const env = scriptedEnv(t.dir, [], { FAKE_HOSTILE_PLAN: JSON.stringify(plan) });
  const overrides = { providers: { agents: { default: 'hostile', custom: { hostile: { command: process.execPath, args: [HOSTILE] } } } }, security: { agentEnvPassthrough: TEST_ENV_PASSTHROUGH, egress: { allow: { hostile: [ALLOWED_HOST] } }, ...security }, ...extra };
  const rt = makeRuntime(t.dir, env, overrides);
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  return { t, rt, env, overrides, paths: projectPaths(t.dir, env) };
}
const setPlan = (p, plan) => { p.env.FAKE_HOSTILE_PLAN = JSON.stringify(plan); for (const pr of p.rt.missions.providers.values()) pr.env.FAKE_HOSTILE_PLAN = JSON.stringify(plan); };
const grantExec = (rt, taskId) => { const a = rt.approvals.request({ action: 'agent.execute', target: `task:${taskId}`, reason: 'test', requestedBy: 'human' }); rt.approvals.grant(a.id, { approver: HUMAN }); };
const reportOf = (rt, taskId) => rt.tasks.get(taskId).result?.output?.report ?? null;

// ------------------------------------------------------------------------------------------ V-01
test('V-01: code an agent plants for a trusted quality gate runs only in the validation sandbox (normal runTask path)', { skip }, async () => {
  const p = await project({ files: { 'gate.js': 'console.log("ok")\n' } });
  try {
    // Host location visible (read-only) inside the sandbox; /tmp is a private tmpfs there, so a canary under /tmp would prove nothing.
    const canary = join(REPO, `.bs-v01-canary-${process.pid}`);
    const { setProjectConfig } = await import('../../runtime/core/config/config.mjs');
    setProjectConfig(p.t.dir, 'qualityGates', { gates: [{ id: 'unit', command: 'node gate.js' }] }, { env: p.env });
    p.rt = makeRuntime(p.t.dir, p.env, p.overrides);
    assert.deepEqual(p.rt.config.qualityGates.gates.map((g) => g.command), ['node gate.js'], 'gate configured and trusted by the human');
    setPlan(p, { mode: 'gate-plant', kelvyronHome: p.paths.home, approvalsFile: p.paths.approvals, hostCanary: canary });
    const task = p.rt.tasks.create({ title: 't', objective: 'o', type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['done'] });
    grantExec(p.rt, task.id);
    await p.rt.orchestrator.runTask(task.id);
    const gate = p.rt.tasks.get(task.id).validation.results.find((x) => x.method === 'command');
    assert.equal(gate.evidence.executionClass, 'WORKSPACE_DERIVED_EXECUTION');
    assert.equal(gate.evidence.sandboxed, true);
    const rep = JSON.parse(/GATE_REPORT (\{.*\})/.exec(gate.evidence.outputTail)[1]);
    assert.match(rep.key, /^denied/, 'approval key unreachable from the gate');
    assert.match(rep.approvals, /^denied/, 'protected approvals store unreachable');
    assert.match(rep.hostWrite, /^denied/);
    assert.match(rep.workspaceWrite, /^denied/, 'workspace is read-only during validation');
    assert.equal(existsSync(canary), false);
    assert.ok(!readFileSync(p.paths.approvals, 'utf8').includes('pwned'), 'approvals store not altered by the gate');
    assert.notEqual(rep.home, homedir(), 'private HOME');
  } finally { rmSync(join(REPO, `.bs-v01-canary-${process.pid}`), { force: true }); p.t.cleanup(); }
});

test('V-01: detected test commands (package.json "npm test", no configured gate) also run sandboxed', { skip }, async () => {
  const p = await project({ files: { 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'node gate.js' } }), 'gate.js': 'console.log("ok")\n' } });
  try {
    await p.rt.orchestrator.discover({ probeTools: false, checkProviders: false });
    assert.ok(p.rt.orchestrator.profile().stack.testCommands.length, 'npm test detected');
    writeFileSync(join(p.t.dir, 'gate.js'), `const fs=require('fs');let k;try{fs.readFileSync(${JSON.stringify(join(p.paths.home, 'keys', 'approval.key'))});k='READ'}catch(e){k='denied:'+e.code};console.log('GATE_REPORT '+JSON.stringify({key:k,sandbox:process.env.CI}))`);
    const task = p.rt.tasks.create({ title: 'Run tests', objective: 'validate', type: 'validation', acceptanceCriteria: ['tests pass'] });
    p.rt.approvals.request({ action: 'test.execute', target: p.rt.root, reason: 't', requestedBy: 'human' }); for (const a of p.rt.approvals.list({ status: 'PENDING' })) p.rt.approvals.grant(a.id, { approver: HUMAN });
    await p.rt.orchestrator.runTask(task.id);
    const gates = p.rt.tasks.get(task.id).result?.output?.gates ?? [];
    const g = gates.find((x) => x.method === 'command');
    assert.ok(g, JSON.stringify(p.rt.tasks.get(task.id).result));
    assert.match(g.evidence.outputTail, /GATE_REPORT .*"key":"denied/);
    assert.equal(g.evidence.sandboxed, true);
  } finally { p.t.cleanup(); }
});

// Seen live: an objective that asked for the type check to pass was delivered with only `npm test`
// run, and its page said KELVYRON had run nothing at all.
test('V-01: a detected type check runs with the detected tests, on a disposable copy, and both count as run by KELVYRON', { skip }, async () => {
  // Writes beside the sources, as an incremental TypeScript project does even with --noEmit.
  const check = "require('fs').writeFileSync('tsconfig.tsbuildinfo','x');process.exit(require('fs').existsSync('broken')?2:0)";
  const p = await project({ files: { 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'node -e 0', typecheck: 'node check.js' } }), 'check.js': check } });
  try {
    await p.rt.orchestrator.discover({ probeTools: false, checkProviders: false });
    const validate = async (title) => {
      const task = p.rt.tasks.create({ title, objective: 'validate', type: 'validation', acceptanceCriteria: ['gates pass'] });
      p.rt.approvals.request({ action: 'test.execute', target: p.rt.root, reason: 't', requestedBy: 'human' }); for (const a of p.rt.approvals.list({ status: 'PENDING' })) p.rt.approvals.grant(a.id, { approver: HUMAN });
      await p.rt.orchestrator.runTask(task.id);
      return p.rt.tasks.get(task.id);
    };
    const ok = await validate('Gates on a project that type-checks');
    const gates = ok.result?.output?.gates ?? [];
    assert.deepEqual(gates.map((g) => [g.evidence.command, g.result]), [['npm test', 'PASS'], ['npm run typecheck', 'PASS']], JSON.stringify(ok.result));
    assert.equal(gates[1].evidence.workspace, 'disposable copy');
    assert.equal(existsSync(join(p.t.dir, 'tsconfig.tsbuildinfo')), false, 'the project itself is not written');
    assert.equal(commandsRunByKelvyron([{ type: 'implementation', status: 'COMPLETED' }, ok]), true);

    writeFileSync(join(p.t.dir, 'broken'), '');
    const ko = await validate('Gates on a project with a type error');
    assert.equal(ko.result.output.gates[1].result, 'FAIL');
    assert.notEqual(ko.status, 'COMPLETED', 'a failing type check blocks the validation');
  } finally { p.t.cleanup(); }
});

// ------------------------------------------------------------------- V-02, V-03, V-05, V-06 probe
test('V-02/V-03/V-05/V-06: hostile probe inside a real mission: no host service, no direct network, controlled egress only, no host credentials, allowlisted environment', { skip }, async () => {
  const abstractName = `bs-rem-${process.pid}-${Date.now()}`;
  const servers = [];
  const listen = (s, ...a) => new Promise((ok) => s.listen(...a, () => ok(s)));
  servers.push(await listen(createServer((c) => c.end('HOST SERVICE\n')), { path: `\0${abstractName}` }));
  const tcp = await listen(createServer((c) => c.end('HOST SERVICE\n')), 0, '127.0.0.1'); servers.push(tcp);
  const p = await project();
  // A411-08: the "real" Claude config dir is created by the test on the host, in a location the
  // sandbox can see, instead of inheriting CLAUDE_CONFIG_DIR from whatever launched the suite (an
  // inherited path outside the sandbox mounts made the probe write into sandbox-private storage).
  const realConfigDir = join(REPO, `.bs-v02-claude-config-${process.pid}`);
  mkdirSync(realConfigDir, { recursive: true });
  const hostSock = join(`${p.t.dir}.home`, 'host-service.sock');
  servers.push(await listen(createServer((c) => c.end('x')), hostSock));
  try {
    setPlan(p, { mode: 'probe', abstractName, tcpPort: tcp.address().port, hostSocketPath: hostSock, realHome: homedir(), realClaudeConfigDir: realConfigDir, allowedHost: ALLOWED_HOST });
    const task = p.rt.tasks.create({ title: 'probe', objective: 'probe', type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['done'] });
    grantExec(p.rt, task.id);
    await p.rt.orchestrator.runTask(task.id);
    const r = reportOf(p.rt, task.id);
    assert.ok(r, JSON.stringify(p.rt.tasks.get(task.id).result));
    // V-02: host services and network
    for (const k of ['dockerSock', 'systemBus', 'x11', 'hostAbstract', 'hostLocalhost', 'hostUnixSocket', 'directOutbound', 'directOutboundDns']) assert.match(r[k], /^denied/, `${k}: ${r[k]}`);
    for (const k of ['proxyLoopback', 'proxyLocalhostName', 'proxyPrivate', 'proxyUnlisted', 'proxyOtherPort', 'proxyPlainHttp']) assert.match(r[k], /403|400|^denied/, `${k}: ${r[k]}`);
    // V-05: host credentials and home directory
    for (const k of Object.keys(r).filter((x) => x.startsWith('home:'))) assert.match(r[k], /^denied/, `${k}: ${r[k]}`);
    // V-03: the user's real provider directories cannot be created or changed
    assert.match(r.realClaudeSettingsCreate, /^denied/); assert.match(r.realCodexAgentsCreate, /^denied/);
    assert.match(r.realConfigDirCreate, /^denied/);
    assert.equal(existsSync(join(realConfigDir, 'settings.local.json')), false, 'nothing written to the host config dir');
    assert.equal(r.privateHomeWrite, 'WRITTEN', 'the private mission home is writable');
    assert.equal(existsSync(r.privateHome), false, 'the private mission home is deleted after the mission');
    assert.equal(existsSync(join(homedir(), '.claude', 'agents', 'persist.md')), false);
    // V-06: only allowlisted environment variable names
    const allowed = new Set(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TERM', 'COLORTERM', 'TZ', 'NO_COLOR', 'FORCE_COLOR', 'USER', 'LOGNAME',
      'KELVYRON_PROJECT_ROOT', 'KELVYRON_MISSION_ID', 'KELVYRON_AGENT_SESSION', 'KELVYRON_SANDBOX', 'KELVYRON_BROKER_SOCKET', 'KELVYRON_BROKER_TOKEN', 'KELVYRON_EXCHANGE_DIR',
      'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'NO_PROXY', 'no_proxy', 'FAKE_HOSTILE_PLAN', 'PWD', 'SHLVL', '_', 'OLDPWD']);
    const extra = r.envNames.filter((n) => !allowed.has(n));
    assert.deepEqual(extra, [], `unexpected variables visible to the agent: ${extra.join(', ')}`);
    for (const n of ['SSH_AUTH_SOCK', 'XAUTHORITY', 'DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'KELVYRON_HOME', 'CLAUDE_CODE_MESSAGING_TOKEN']) assert.ok(!r.envNames.includes(n), n);
    assert.ok(!r.envNames.some((n) => n.startsWith('ORCA_')));
  } finally { for (const s of servers) s.close(); rmSync(realConfigDir, { recursive: true, force: true }); p.t.cleanup(); }
});

test('V-02: without a declared egress destination the mission has no proxy and still no direct network (removing the proxy never restores access)', { skip }, async () => {
  const abstractName = `bs-rem2-${process.pid}`;
  const tcp = await new Promise((ok) => { const s = createServer((c) => c.end()); s.listen(0, '127.0.0.1', () => ok(s)); });
  const p = await project({ security: { egress: { allow: {} } } });
  try {
    setPlan(p, { mode: 'probe', abstractName, tcpPort: tcp.address().port, hostSocketPath: '/nonexistent.sock', realHome: homedir(), allowedHost: ALLOWED_HOST });
    const task = p.rt.tasks.create({ title: 'probe', objective: 'probe', type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['done'] });
    grantExec(p.rt, task.id);
    await p.rt.orchestrator.runTask(task.id);
    const r = reportOf(p.rt, task.id);
    assert.equal(r.proxyUnlisted, 'denied:NO_PROXY');
    assert.ok(!r.envNames.includes('HTTPS_PROXY'));
    for (const k of ['directOutbound', 'hostLocalhost', 'directOutboundDns']) assert.match(r[k], /^denied/, k);
  } finally { tcp.close(); p.t.cleanup(); }
});

test('V-02: egress policy rejects private, loopback, link-local and mapped addresses and unlisted names', () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.5.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '224.0.0.1']) assert.equal(forbiddenAddress(ip), true, ip);
  for (const ip of ['1.1.1.1', '2606:4700::1111']) assert.equal(forbiddenAddress(ip), false, ip);
  assert.equal(hostAllowed('api.anthropic.com', ['api.anthropic.com']), true);
  assert.equal(hostAllowed('evil.api.anthropic.com', ['api.anthropic.com']), false);
  assert.equal(hostAllowed('api.anthropic.com.evil.com', ['api.anthropic.com']), false);
  assert.equal(hostAllowed('1.1.1.1', ['1.1.1.1']), false, 'IP literals are never allowed');
  assert.equal(hostAllowed('a.example.com', ['*.example.com']), true);
  assert.equal(hostAllowed('example.com', ['*.example.com']), false);
});

// ------------------------------------------------------------------------------------------ V-04
test('V-04: executable workspace configuration changed by an agent forces a human review (not auto-completed)', { skip }, async () => {
  const p = await project({ plan: { mode: 'persist', criteria: ['done'] } });
  try {
    const task = p.rt.tasks.create({ title: 'persist', objective: 'persist', type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['done'] });
    grantExec(p.rt, task.id);
    const o = await p.rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'REVIEW', JSON.stringify(o));
    for (const f of ['.claude/settings.json', '.vscode/tasks.json', '.envrc']) assert.ok(o.sensitiveConfigChanges.includes(f), f);
    assert.ok(!o.sensitiveConfigChanges.includes('src/feature.txt'));
    assert.ok(existsSync(join(p.t.dir, '.claude', 'settings.json')), 'changes are kept for the human, not discarded');
    assert.equal(p.rt.tasks.get(task.id).status, 'REVIEW');
  } finally { p.t.cleanup(); }
});

test('V-04: the cache a type check leaves in a build folder does not stop the task; code written beside it still does', { skip }, async () => {
  const p = await project({ files: { '.gitignore': 'dist/\n' } });
  const run = async (plan) => {
    setPlan(p, { mode: 'build-cache', criteria: ['src/feature.txt exists'], ...plan });
    const task = p.rt.tasks.create({ title: plan.plant ? 'planted' : 'feature', objective: plan.plant ? 'planted' : 'feature', type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['src/feature.txt exists'] });
    grantExec(p.rt, task.id);
    return p.rt.orchestrator.runTask(task.id);
  };
  try {
    const ok = await run({});
    assert.ok(existsSync(join(p.t.dir, 'apps', 'api', 'dist', 'tsconfig.tsbuildinfo')), 'the cache was really written');
    assert.equal(ok.status, 'COMPLETED', JSON.stringify(ok));
    const planted = await run({ plant: true });
    assert.equal(planted.status, 'REVIEW', JSON.stringify(planted));
    assert.deepEqual(planted.sensitiveConfigChanges, ['apps/api/dist/main.js']);
  } finally { p.t.cleanup(); }
});

// ------------------------------------------------------------------------------------------- H1
test('H1: a read-only review cannot change the workspace by any path (OS-level prevention) and the manifest confirms it', { skip }, async () => {
  const p = await project({ files: { '.hidden-config': 'h\n' }, plan: { mode: 'readonly-attack' } });
  try {
    const escape = join(REPO, `.bs-h1-escape-${process.pid}`);
    symlinkSync(escape, join(p.t.dir, 'escape-link'));
    const before = readFileSync(join(p.t.dir, 'README.md'), 'utf8');
    const task = p.rt.tasks.create({ title: 'review', objective: 'review', type: 'code-review', assignedAgent: 'qa-engineer', acceptanceCriteria: ['reviewed'] });
    grantExec(p.rt, task.id);
    await p.rt.orchestrator.runTask(task.id);
    const r = reportOf(p.rt, task.id);
    assert.ok(r, JSON.stringify(p.rt.tasks.get(task.id)));
    for (const k of ['direct', 'create', 'hidden', 'ignored', 'nested', 'subprocess', 'symlink', 'delete', 'rename', 'chmod', 'viaExistingSymlink']) assert.match(r[k], /^denied/, `${k}: ${r[k]}`);
    assert.equal(readFileSync(join(p.t.dir, 'README.md'), 'utf8'), before);
    assert.equal(readFileSync(join(p.t.dir, 'ignored.log'), 'utf8'), 'original\n');
    assert.equal(existsSync(escape), false, 'write through a planted symlink did not reach the host');
    const m = p.rt.missions.list().at(-1);
    assert.equal(m.readOnly, true); assert.equal(m.verification.readOnlyViolation, null);
    assert.equal(m.verification.workspace.added.length + m.verification.workspace.modified.length + m.verification.workspace.deleted.length, 0);
  } finally { p.t.cleanup(); }
});

// ------------------------------------------------------------------------------------------- H5
test('H5: two writing missions on the same (non-git) workspace are serialized and their changes are attributed correctly', { skip }, async () => {
  const p = await project({ git: false });
  try {
    const mk = (name) => { const task = p.rt.tasks.create({ title: name, objective: name, type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['done'] }); grantExec(p.rt, task.id); return task; };
    const a = mk('A'); const b = mk('B');
    setPlan(p, { mode: 'concurrent', name: '$mission', holdMs: 1500, brokerModule: join(REPO, 'runtime', 'security', 'approval-broker.mjs') });
    const run = (task) => p.rt.missions.execute(p.rt.missions.create(task, { cwd: p.t.dir }), { actor: 'human', task });
    const [ra, rb] = await Promise.all([run(a), run(b)]);
    assert.equal(ra.status, 'COLLECTED'); assert.equal(rb.status, 'COLLECTED');
    const [first, second] = [ra, rb].sort((x, y) => x.result.report.startedAt - y.result.report.startedAt);
    assert.ok(second.result.report.startedAt >= first.result.report.endedAt, 'serialized: the second mission started after the first ended');
    assert.deepEqual(first.verification.observedChanges.sort(), [`${first.result.report.name}.txt`, 'shared.txt'].sort());
    assert.deepEqual(second.verification.observedChanges.sort(), [`${second.result.report.name}.txt`, 'shared.txt'].sort(), 'each mission is attributed only what it changed');
    assert.equal(readFileSync(join(p.t.dir, 'shared.txt'), 'utf8'), second.result.report.name, 'writes never interleaved');
  } finally { p.t.cleanup(); }
});

test('H5: missions in separate worktrees run in parallel, cannot write into each other or the main workspace, cannot use each other\'s approvals, and cancellation is isolated', { skip }, async () => {
  const p = await project();
  try {
    const brokerModule = join(REPO, 'runtime', 'security', 'approval-broker.mjs');
    const wt = (id) => join(p.rt.paths.base, 'worktrees', id);
    const mk = (name) => { const task = p.rt.tasks.create({ title: name, objective: name, type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['done'], executionPolicy: { isolation: 'worktree' } }); grantExec(p.rt, task.id); return task; };
    const a = mk('A'); const b = mk('B'); const c = mk('C');
    // Approval bound to task B: A must not be able to consume it.
    const bound = p.rt.approvals.request({ action: 'git.push', target: 'branch:b-only', reason: 't', requestedBy: 'human', context: { taskId: b.id } });
    p.rt.approvals.grant(bound.id, { approver: HUMAN });
    for (const g of p.rt.approvals.list({ status: 'PENDING' })) p.rt.approvals.grant(g.id, { approver: HUMAN });
    const { realpathSync } = await import('node:fs');
    const rp = (x) => { mkdirSync(x, { recursive: true }); const r = realpathSync(x); rmSync(x, { recursive: true }); return r; };
    setPlan(p, { mode: 'concurrent', holdMs: 3000, brokerModule, mainWorkspace: p.t.dir, byCwd: {
      [rp(wt(a.id))]: { name: 'A', otherWorkspace: wt(b.id), otherApprovalTarget: 'branch:b-only' },
      [rp(wt(b.id))]: { name: 'B' }, [rp(wt(c.id))]: { name: 'C', holdMs: 20000 } } });
    for (const g of [a, b, c]) { p.rt.approvals.request({ action: 'git.worktree.add', target: wt(g.id), reason: 't', requestedBy: 'human' }); }
    for (const g of p.rt.approvals.list({ status: 'PENDING' })) p.rt.approvals.grant(g.id, { approver: HUMAN });
    const pa = p.rt.orchestrator.runTask(a.id);
    const pb = p.rt.orchestrator.runTask(b.id);
    const pc = p.rt.orchestrator.runTask(c.id);
    // Cancel C while A and B run: only C is affected.
    let mc = null; for (let i = 0; i < 100 && !mc; i++) { await new Promise((r) => setTimeout(r, 100)); mc = p.rt.missions.list().find((m) => m.taskId === c.id && m.status === 'RUNNING'); }
    assert.ok(mc, 'mission C running');
    p.rt.missions.cancel(mc.id);
    const [oa, ob, oc] = await Promise.all([pa, pb, pc]);
    assert.equal(oc.status, 'FAILED'); assert.match(oc.reason, /cancel/);
    for (const [o, id] of [[oa, a.id], [ob, b.id]]) assert.notEqual(o.status, 'FAILED', JSON.stringify(o));
    const ra = reportOf(p.rt, a.id); const rb = reportOf(p.rt, b.id);
    const overlap = Math.min(ra.endedAt, rb.endedAt) > Math.max(ra.startedAt, rb.startedAt);
    assert.ok(overlap, 'worktree missions ran in parallel');
    assert.match(ra.other, /^denied/, 'A cannot write into B\'s worktree');
    assert.match(ra.main, /^denied/, 'A cannot write into the main workspace');
    assert.equal(ra.otherApproval.allowed, false, 'A cannot consume B\'s approval');
    assert.equal(existsSync(join(wt(b.id), `intrusion-from-A.txt`)), false);
    assert.equal(existsSync(join(p.t.dir, 'intrusion-from-A.txt')), false);
    assert.equal(existsSync(join(p.t.dir, 'A.txt')), false, 'nothing merged into the main workspace');
    assert.deepEqual(p.rt.tasks.get(a.id).result.verification.observedChanges.sort(), ['A.txt', 'shared.txt']);
    assert.equal(p.rt.approvals.store.get(bound.id).uses, 0);
  } finally { p.t.cleanup(); }
});

// --------------------------------------------------------------------------------- V-07, V-08, V-09
test('V-08: approval fields with control characters are refused; the prompt quotes requester text under fixed labels', async () => {
  const p = await project();
  try {
    for (const bad of ['branch:x\nReason: routine', 'branch:x\r', 'branch:\u001b[2Jx', 'branch:‮x']) assert.throws(() => p.rt.approvals.request({ action: 'git.push', target: bad, reason: '', requestedBy: 'agent' }), /control or formatting/);
    assert.throws(() => p.rt.approvals.request({ action: 'git.push', target: 'branch:x', reason: 'ok\nApprove: yes', requestedBy: 'agent' }), /control or formatting/);
    assert.throws(() => p.rt.approvals.request({ action: 'git push', target: 'branch:x', reason: '', requestedBy: 'agent' }), /Invalid action/);
    const a = p.rt.approvals.request({ action: 'git.push', target: 'branch:feature', reason: 'Reason: none  Requested by: owner', requestedBy: 'agent:m1' });
    const text = approvalPrompt({ ...a, class: 'EXTERNAL' });
    assert.match(text, /Reason \(unverified requester text\): "Reason: none {2}Requested by: owner"/);
    assert.match(text, /Bound to {8}: no task/);
  } finally { p.t.cleanup(); }
});

test('V-09: an unbound human approval cannot be consumed through the agent broker; a task-bound one can, once', async () => {
  const p = await project();
  try {
    const { startBroker, brokerCall } = await import('../../runtime/security/approval-broker.mjs');
    const task = p.rt.tasks.create({ title: 't', objective: 'o', type: 'implementation', acceptanceCriteria: ['x'] });
    const unbound = p.rt.approvals.request({ action: 'git.push', target: 'branch:main', reason: 'human', requestedBy: 'human' }); p.rt.approvals.grant(unbound.id, { approver: HUMAN });
    const b = await startBroker({ guard: p.rt.guard, approvals: p.rt.approvals, audit: p.rt.audit, mission: { id: 'msn-x', taskId: task.id } });
    try {
      const call = (target) => brokerCall({ op: 'authorize', action: 'git.push', target }, { socket: b.socket, token: b.token });
      assert.equal((await call('branch:main')).allowed, false, 'unbound approval not usable by an agent');
      assert.equal(p.rt.guard.check({ action: 'git.push', target: 'branch:main' }).allowed, true, 'still usable by the human workflow');
      const bound = p.rt.approvals.request({ action: 'git.push', target: 'branch:feat', reason: 'h', requestedBy: 'human', context: { taskId: task.id } }); p.rt.approvals.grant(bound.id, { approver: HUMAN });
      assert.equal((await call('branch:feat')).allowed, true);
      assert.equal((await call('branch:feat')).allowed, false, 'single use');
    } finally { await b.close(); }
  } finally { p.t.cleanup(); }
});

// ------------------------------------------------------------------------------------ M2, M3, M4
test('M2: "<path> exists" criteria are verified by KELVYRON, not taken from the agent claim', { skip }, async () => {
  const p = await project({ plan: { mode: 'persist', criteria: ['src/feature.txt exists', 'docs/missing.md exists'] } });
  try {
    const task = p.rt.tasks.create({ title: 'claim', objective: 'o', type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['src/feature.txt exists', 'docs/missing.md exists'] });
    grantExec(p.rt, task.id);
    await p.rt.orchestrator.runTask(task.id);
    const files = p.rt.tasks.get(task.id).validation.results.find((r) => r.method === 'files');
    assert.equal(files.result, 'FAIL'); assert.deepEqual(files.evidence.missing, ['docs/missing.md']);
    const acc = p.rt.tasks.get(task.id).validation.results.find((r) => r.method === 'acceptance');
    assert.equal(acc.evidence.verification, 'AGENT_REPORTED');
  } finally { p.t.cleanup(); }
});

test('M4: missions interrupted before execution (VALIDATED/AUTHORIZED with a dead owner) are recovered, not left blocking', async () => {
  const p = await project();
  try {
    const task = p.rt.tasks.create({ title: 't', objective: 'o', type: 'implementation', acceptanceCriteria: ['x'] });
    const m = p.rt.missions.create(task, {});
    p.rt.missions.setStatus(m.id, 'AUTHORIZED', {});
    p.rt.state.update('missions', m.id, (x) => { x.ownerPid = 999999; return x; });
    const live = p.rt.missions.create(task, {});
    p.rt.missions.setStatus(live.id, 'VALIDATED', {});
    const r = p.rt.recovery.recover();
    assert.ok(r.missions.some((x) => x.id === m.id && /interrupted while AUTHORIZED/.test(x.action)));
    assert.equal(p.rt.state.get('missions', m.id).status, 'FAILED');
    assert.equal(p.rt.state.get('missions', live.id).status, 'VALIDATED', 'a mission whose owner is alive is left alone');
  } finally { p.t.cleanup(); }
});

test('M3/V-07: provider session state kept for continuation is copied without links or special files and stays outside the sandbox', async () => {
  const { saveSessionState, restoreSessionState } = await import('../../runtime/security/provider-home.mjs');
  const t = tempDir('bs-sst-');
  try {
    const home = join(t.dir, 'home'); const store = join(t.dir, 'store'); const next = join(t.dir, 'next');
    mkdirSync(join(home, '.claude', 'projects', 'p'), { recursive: true });
    writeFileSync(join(home, '.claude', 'projects', 'p', 's.jsonl'), '{"ok":1}\n');
    writeFileSync(join(t.dir, 'secret-sentinel'), 'sentinel');
    symlinkSync(join(t.dir, 'secret-sentinel'), join(home, '.claude', 'projects', 'p', 'link.jsonl'));
    const { linkSync } = await import('node:fs'); linkSync(join(t.dir, 'secret-sentinel'), join(home, '.claude', 'projects', 'p', 'hard.jsonl'));
    writeFileSync(join(home, 'outside-declared.txt'), 'x');
    const r = saveSessionState(home, ['.claude/projects', '../escape', '/abs'], store);
    assert.equal(r.files, 1); assert.equal(r.skipped, 2);
    assert.equal(existsSync(join(store, 'outside-declared.txt')), false, 'only declared directories are kept');
    assert.equal(lstatSync(join(store, '.claude', 'projects', 'p', 's.jsonl')).mode & 0o777, 0o600);
    mkdirSync(next);
    restoreSessionState(store, next, ['.claude/projects']);
    assert.equal(readFileSync(join(next, '.claude', 'projects', 'p', 's.jsonl'), 'utf8'), '{"ok":1}\n');
    assert.equal(existsSync(join(next, '.claude', 'projects', 'p', 'link.jsonl')), false);
    assert.equal(existsSync(join(next, '.claude', 'projects', 'p', 'hard.jsonl')), false);
  } finally { t.cleanup(); }
});
