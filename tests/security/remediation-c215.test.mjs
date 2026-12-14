// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cycle 2.15: workspace-resident writer lock (residual "two different Bootstrap homes on one
// workspace are not coordinated"). The lock lives with the workspace (.git, the worktree git dir,
// or .bootstrap/workspace-lock), so every Bootstrap process that reaches the workspace sees it,
// whatever its BOOTSTRAP_HOME or BOOTSTRAP_LOCK_DIR. Every multi-process test below gives each
// participant its OWN home and its OWN per-user lock directory, so only the workspace lock can
// serialize them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync, utimesSync, realpathSync, lstatSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, initRepo, writeTree, git, HUMAN, REPO, TEST_ENV_PASSTHROUGH } from '../helpers.mjs';
import { tryWorkspaceWriterLock, lockLocation, lockState, hostIdentity, acquireWorkspaceLease, GIT_LOCK_NAME } from '../../runtime/security/workspace-writer-lock.mjs';
import { tryLockWorkspace } from '../../runtime/security/workspace-lock.mjs';
import { processStartTime } from '../../runtime/core/util/fs.mjs';
import { buildSandbox } from '../../runtime/security/agent-sandbox.mjs';

const bwrap = existsSync(process.env.BOOTSTRAP_BWRAP || '/usr/bin/bwrap');
const skip = bwrap ? false : 'bubblewrap not installed: the sandbox cannot be tested here (SKIP, not PASS)';
const linuxProc = existsSync('/proc/self/stat') ? false : 'no /proc: process liveness cannot be verified here (SKIP, not PASS)';
const LEASE_WORKER = join(REPO, 'tests', 'fixtures', 'lease-worker.mjs');
const MISSION_WORKER = join(REPO, 'tests', 'fixtures', 'lease-mission-worker.mjs');
const HOSTILE = join(REPO, 'tests', 'fixtures', 'hostile-agent-2.mjs');
const BROKER = join(REPO, 'runtime', 'security', 'approval-broker.mjs');

// A separate "installation": its own BOOTSTRAP_HOME and its own per-user lock directory.
function installation(t, name) {
  const home = `${t.dir}.home-${name}`; const locks = `${t.dir}.locks-${name}`;
  t.extra.push(home, locks);
  return { home, locks, env: { ...process.env, BOOTSTRAP_HOME: home, BOOTSTRAP_LOCK_DIR: locks } };
}
function workspaceT(prefix = 'bs-c215-') { const t = tempDir(prefix); t.extra = []; const c = t.cleanup; t.cleanup = () => { c(); for (const p of t.extra) rmSync(p, { recursive: true, force: true }); }; return t; }
function deadPid() { return Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout); }
const record = (over = {}) => ({ v: 1, kind: 'bootstrap-workspace-writer', ownerId: 'a'.repeat(32), pid: process.pid, startTime: processStartTime(process.pid), ...hostIdentity(), homeHash: '0'.repeat(16), missionId: 'planted', createdAt: new Date().toISOString(), ...over });
function plant(file, rec, ageMs = 0) { writeFileSync(file, typeof rec === 'string' ? rec : JSON.stringify(rec)); if (ageMs) { const at = new Date(Date.now() - ageMs); utimesSync(file, at, at); } }
// Every worker this file starts is killed when its test ends, pass or fail (a failed assertion must
// never leave a lock holder running).
const started = new Set();
async function killStarted() { for (const c of started) { if (c.exitCode === null && !c.signalCode) c.kill('SIGKILL'); await exited(c); } started.clear(); }
function startWorker(ws, inst, mode) {
  const c = spawn(process.execPath, [LEASE_WORKER, ws, '0', mode], { env: inst.env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.add(c);
  return new Promise((ok, ko) => { let o = ''; c.stdout.on('data', (d) => { o += d; if (o.includes('LOCKED')) ok(c); }); c.on('exit', (code) => ko(new Error(`worker exited ${code}`))); });
}
function runWorker(ws, inst, holdMs) {
  const c = spawn(process.execPath, [LEASE_WORKER, ws, String(holdMs)], { env: inst.env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.add(c);
  return new Promise((ok, ko) => { let o = ''; let e = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { e += d; }); c.on('exit', (code) => (code === 0 ? ok(JSON.parse(o)) : ko(new Error(`worker ${code}: ${e}`)))); });
}
const exited = (c) => new Promise((ok) => { if (c.exitCode !== null || c.signalCode) ok(); else c.on('exit', () => ok()); });
const noOverlap = (rs) => { const s = [...rs].sort((a, b) => a.start - b.start); for (let i = 1; i < s.length; i++) assert.ok(s[i].start >= s[i - 1].end, `intervals overlap: ${JSON.stringify(s)}`); };

// ------------------------------------------------------------------------------- location, record
test('C215: the writer lock lives with the workspace (.git, the worktree git dir, or .bootstrap/workspace-lock) and records owner id, pid, start time, host, home hash and mission id', () => {
  const t = workspaceT();
  try {
    const repo = join(t.dir, 'repo'); mkdirSync(repo); initRepo(repo);
    const plain = join(t.dir, 'plain'); mkdirSync(plain);
    const placeholder = join(t.dir, 'ph'); mkdirSync(join(placeholder, '.git'), { recursive: true });
    git(repo, 'worktree', 'add', '-q', '-b', 'wt1', join(t.dir, 'wt1'));
    const R = realpathSync(repo);
    assert.deepEqual([lockLocation(repo).kind, lockLocation(repo).file], ['git', join(R, '.git', GIT_LOCK_NAME)]);
    assert.deepEqual([lockLocation(plain).kind, lockLocation(plain).file], ['workspace', join(realpathSync(plain), '.bootstrap', 'workspace-lock', 'writer.lock')]);
    assert.equal(lockLocation(placeholder).kind, 'workspace', 'an empty .git placeholder (as mounted by the sandbox) is not a repository: every process makes the same choice');
    const wl = lockLocation(join(t.dir, 'wt1'));
    assert.deepEqual([wl.kind, wl.file], ['git-worktree', join(R, '.git', 'worktrees', 'wt1', GIT_LOCK_NAME)]);
    // A gitdir inside the workspace itself would be writable by the agent: the workspace location is used.
    const inner = join(t.dir, 'inner'); mkdirSync(join(inner, 'meta'), { recursive: true }); writeFileSync(join(inner, 'meta', 'HEAD'), 'ref: refs/heads/main\n'); writeFileSync(join(inner, '.git'), 'gitdir: meta\n');
    assert.equal(lockLocation(inner).kind, 'workspace');

    const home = join(t.dir, 'secret-home-name');
    const l = tryWorkspaceWriterLock(repo, { missionId: 'msn_one', home });
    assert.ok(l.release, 'acquired');
    const text = readFileSync(l.file, 'utf8'); const rec = JSON.parse(text);
    assert.match(rec.ownerId, /^[0-9a-f]{32}$/); assert.equal(rec.pid, process.pid); assert.equal(rec.startTime, processStartTime(process.pid));
    assert.equal(rec.host, hostIdentity().host); assert.equal(rec.missionId, 'msn_one'); assert.match(rec.homeHash, /^[0-9a-f]{16}$/); assert.ok(rec.createdAt);
    assert.ok(!text.includes('secret-home-name') && !text.includes(t.dir), 'the BOOTSTRAP_HOME path is never written, only its hash');
    assert.equal(lstatSync(l.file).mode & 0o777, 0o600);
    // Held by a live owner: a second attempt (this process, another home) does not get it.
    const second = tryWorkspaceWriterLock(repo, { missionId: 'msn_two', home: join(t.dir, 'other-home') });
    assert.equal(second.release, undefined); assert.equal(second.held.missionId, 'msn_one'); assert.match(second.reason, /alive/);
    // Release only by the owner: a record that is not ours stays.
    plant(l.file, { ...rec, ownerId: 'f'.repeat(32) });
    l.release();
    assert.equal(JSON.parse(readFileSync(l.file, 'utf8')).ownerId, 'f'.repeat(32), 'release by a non-owner leaves the lock in place');
    rmSync(l.file);
    const mine = tryWorkspaceWriterLock(repo, {}); assert.ok(mine.release); mine.release(); mine.release();
    assert.equal(existsSync(mine.file), false, 'the owner releases its lock');
  } finally { t.cleanup(); }
});

// ----------------------------------------------------------------------------------------- links
test('C215: a symbolic link or special file on the lock path, the reaper guard, .git or the lock directory is refused and never followed', async () => {
  const t = workspaceT();
  try {
    const repo = join(t.dir, 'repo'); mkdirSync(repo); initRepo(repo);
    const victim = join(t.dir, 'victim.txt'); writeFileSync(victim, 'keep\n');
    const lock = join(repo, '.git', GIT_LOCK_NAME);
    const integrity = (re) => (e) => e.code === 'INTEGRITY' && re.test(e.message);
    symlinkSync(victim, lock);
    assert.throws(() => tryWorkspaceWriterLock(repo, {}), integrity(/symbolic link/));
    assert.equal(readFileSync(victim, 'utf8'), 'keep\n'); rmSync(lock);
    symlinkSync(join(t.dir, 'nowhere'), lock);
    assert.throws(() => tryWorkspaceWriterLock(repo, {}), integrity(/symbolic link/));
    assert.equal(existsSync(join(t.dir, 'nowhere')), false, 'a dangling link is not created through'); rmSync(lock);
    mkdirSync(lock);
    assert.throws(() => tryWorkspaceWriterLock(repo, {}), integrity(/not a regular file/)); rmSync(lock, { recursive: true });
    // Reaper guard planted as a link next to a stale lock.
    plant(lock, record({ pid: deadPid() })); symlinkSync(victim, `${lock}.reap`);
    assert.throws(() => tryWorkspaceWriterLock(repo, {}), integrity(/symbolic link/));
    assert.equal(readFileSync(victim, 'utf8'), 'keep\n'); assert.ok(existsSync(lock), 'nothing removed'); rmSync(lock); rmSync(`${lock}.reap`);
    // .git itself a link.
    const linked = join(t.dir, 'linked'); mkdirSync(linked); symlinkSync(join(repo, '.git'), join(linked, '.git'));
    assert.throws(() => tryWorkspaceWriterLock(linked, {}), integrity(/symbolic link/));
    // Non-git workspace: .bootstrap or .bootstrap/workspace-lock planted as links.
    const plain = join(t.dir, 'plain'); mkdirSync(plain); const elsewhere = join(t.dir, 'elsewhere'); mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(plain, '.bootstrap'));
    assert.throws(() => tryWorkspaceWriterLock(plain, {}), integrity(/not a real directory/)); rmSync(join(plain, '.bootstrap'));
    mkdirSync(join(plain, '.bootstrap')); symlinkSync(elsewhere, join(plain, '.bootstrap', 'workspace-lock'));
    assert.throws(() => tryWorkspaceWriterLock(plain, {}), integrity(/not a real directory/));
    assert.deepEqual(readdirSync(elsewhere), [], 'nothing written through the link');
    // Through the lease: refused, audited, and the per-user lock taken first is released again.
    const inst = installation(t, 'a'); const events = [];
    await assert.rejects(acquireWorkspaceLease({ workspace: plain, missionId: 'm', home: inst.home, env: inst.env, timeoutMs: 500, audit: (e, d) => events.push({ e, d }) }), integrity(/not a real directory/));
    assert.deepEqual(events.map((x) => x.e), ['mission.workspace.refused']);
    const user = tryLockWorkspace(plain, { env: inst.env }); assert.ok(user.release, 'per-user lock released after the refusal'); user.release();
  } finally { t.cleanup(); }
});

// ----------------------------------------------------------------------------------------- stale
test('C215: a lock whose owner is verifiably dead (killed process, reused pid, rebooted machine) is reaped and audited', { skip: linuxProc }, async () => {
  const t = workspaceT();
  try {
    const repo = join(t.dir, 'repo'); mkdirSync(repo); initRepo(repo);
    const a = installation(t, 'a'); const b = installation(t, 'b');
    // A real owner in another process, with another home and lock directory, killed with SIGKILL.
    const child = await startWorker(repo, a, 'crash');
    const lock = join(repo, '.git', GIT_LOCK_NAME);
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, child.pid);
    child.kill('SIGKILL'); await exited(child);
    assert.ok(existsSync(lock), 'SIGKILL leaves the lock file behind');
    const events = [];
    const lease = await acquireWorkspaceLease({ workspace: repo, missionId: 'after-crash', home: b.home, env: b.env, timeoutMs: 5000, audit: (e, d) => events.push({ e, d }) });
    const reaped = events.find((x) => x.e === 'mission.workspace.reaped');
    assert.ok(reaped, JSON.stringify(events)); assert.match(reaped.d.reason, /gone/); assert.equal(reaped.d.previous.pid, child.pid);
    assert.equal(events.at(-1).e, 'mission.workspace.acquired');
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).missionId, 'after-crash');
    lease.release();
    // Reused pid: this process's pid with another start time.
    plant(lock, record({ startTime: '1' }));
    let r = tryWorkspaceWriterLock(repo, {}); assert.ok(r.release); assert.match(r.reaped.reason, /reused/); r.release();
    // Rebooted machine: same host and machine id, another boot id.
    if (hostIdentity().machine && hostIdentity().bootId) {
      plant(lock, record({ pid: 1, bootId: '00000000-0000-0000-0000-000000000000' }));
      r = tryWorkspaceWriterLock(repo, {}); assert.ok(r.release); assert.match(r.reaped.reason, /rebooted/); r.release();
    }
    // Unverifiable (another host, an unreadable record): reaped only once unchanged for longer than the max age.
    plant(lock, record({ host: 'other-host.example', pid: 4242, bootId: 'x' }));
    r = tryWorkspaceWriterLock(repo, { maxAgeMs: 60000 }); assert.ok(r.held, 'a fresh lock of another host is held'); assert.match(r.reason, /another host/);
    plant(lock, record({ host: 'other-host.example', pid: 4242, bootId: 'x' }), 120000);
    r = tryWorkspaceWriterLock(repo, { maxAgeMs: 60000 }); assert.ok(r.release, 'no heartbeat for longer than the max age'); assert.match(r.reaped.reason, /no heartbeat/); r.release();
    plant(lock, 'not json');
    assert.ok(tryWorkspaceWriterLock(repo, { maxAgeMs: 60000 }).held, 'an unreadable fresh record is held (fail closed)');
    plant(lock, 'not json', 120000);
    r = tryWorkspaceWriterLock(repo, { maxAgeMs: 60000 }); assert.ok(r.release); r.release();
    assert.deepEqual(readdirSync(join(repo, '.git')).filter((n) => n.startsWith(GIT_LOCK_NAME)), [], 'no lock, guard, temp or orphan file left');
  } finally { await killStarted(); t.cleanup(); }
});

test('C215: a live lock is never stolen: not when old, not with a short max age, not under a reaper guard; the owner heartbeat keeps a remote-visible lock fresh', { skip: linuxProc }, async () => {
  const t = workspaceT();
  try {
    const repo = join(t.dir, 'repo'); mkdirSync(repo); initRepo(repo);
    const a = installation(t, 'a'); const b = installation(t, 'b');
    const child = await startWorker(repo, a, 'live');
    const lock = join(repo, '.git', GIT_LOCK_NAME);
    const before = readFileSync(lock, 'utf8');
    const old = new Date(Date.now() - 2 * 86400000); utimesSync(lock, old, old);
    const r = tryWorkspaceWriterLock(repo, { maxAgeMs: 10000, home: b.home });
    assert.ok(r.held, 'held'); assert.match(r.reason, /alive/); assert.equal(r.held.pid, child.pid);
    const events = [];
    await assert.rejects(acquireWorkspaceLease({ workspace: repo, missionId: 'waiter', home: b.home, env: b.env, timeoutMs: 800, maxAgeMs: 10000, audit: (e, d) => events.push({ e, d }) }),
      (e) => e.code === 'CONFLICT' && /in use by mission w\d+/.test(e.message));
    assert.deepEqual(events.map((x) => x.e), ['mission.workspace.wait', 'mission.workspace.conflict']);
    assert.equal(events[0].d.lock, 'workspace-writer-lock', 'the per-user locks differ: only the workspace lock saw the holder');
    assert.equal(events[1].d.heldBy.pid, child.pid);
    assert.equal(readFileSync(lock, 'utf8'), before, 'the live lock is untouched');
    // A live reaper guard blocks reaping even of a stale lock: nobody removes what another reaper claimed.
    child.kill('SIGTERM'); await exited(child);
    assert.equal(existsSync(lock), false, 'released by its owner on exit');
    plant(lock, record({ pid: deadPid() })); plant(`${lock}.reap`, record({ ownerId: 'b'.repeat(32) }));
    const g = tryWorkspaceWriterLock(repo, {}); assert.ok(g.held); assert.match(g.reason, /being reaped/);
    assert.ok(existsSync(lock) && existsSync(`${lock}.reap`)); rmSync(`${lock}.reap`);
    const ok = tryWorkspaceWriterLock(repo, {}); assert.ok(ok.release); ok.release();
    // Heartbeat: the owner refreshes the lock's mtime.
    const hb = tryWorkspaceWriterLock(repo, { heartbeatMs: 1000 });
    utimesSync(hb.file, old, old);
    await new Promise((res) => setTimeout(res, 1600));
    assert.ok(Date.now() - statSync(hb.file).mtimeMs < 10000, 'heartbeat refreshed the lock');
    hb.release();
  } finally { await killStarted(); t.cleanup(); }
});

// --------------------------------------------------------------------------------- processes race
test('C215: separate processes with different BOOTSTRAP_HOME and lock directories are serialized on one workspace (git and non-git)', { skip: linuxProc }, async () => {
  const t = workspaceT();
  try {
    const repo = join(t.dir, 'repo'); mkdirSync(repo); initRepo(repo);
    const plain = join(t.dir, 'plain'); mkdirSync(plain);
    for (const ws of [repo, plain]) {
      const results = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => runWorker(ws, installation(t, `${ws === repo ? 'g' : 'p'}${i}`), 120)));
      noOverlap(results);
      assert.ok(results.some((r) => r.events.some((e) => e.event === 'mission.workspace.wait' && e.lock === 'workspace-writer-lock')), 'waits were caused by the workspace lock');
    }
    assert.equal(existsSync(join(repo, '.git', GIT_LOCK_NAME)), false); assert.equal(existsSync(join(plain, '.bootstrap', 'workspace-lock', 'writer.lock')), false);
  } finally { await killStarted(); t.cleanup(); }
});

test('C215: worktrees keep running in parallel: the main workspace and each worktree have their own writer lock', () => {
  const t = workspaceT();
  try {
    const repo = join(t.dir, 'repo'); mkdirSync(repo); initRepo(repo);
    mkdirSync(join(repo, '.bootstrap', 'worktrees'), { recursive: true });
    const wt = (n) => { const p = join(repo, '.bootstrap', 'worktrees', n); git(repo, 'worktree', 'add', '-q', '-b', n, p); return p; };
    const [w1, w2] = [wt('t1'), wt('t2')];
    const held = [repo, w1, w2].map((ws, i) => tryWorkspaceWriterLock(ws, { missionId: `m${i}`, home: join(t.dir, `home${i}`) }));
    assert.ok(held.every((h) => h.release), 'all three acquired at once');
    assert.equal(new Set(held.map((h) => h.file)).size, 3);
    assert.ok(tryWorkspaceWriterLock(w1, {}).held, 'but one worktree is still one writer at a time');
    for (const h of held) h.release();
  } finally { t.cleanup(); }
});

// ----------------------------------------------------------------------------- complete missions
async function sharedProject({ gitRepo }) {
  const t = workspaceT('bs-c215m-');
  const files = { 'README.md': '# app\n', 'src/.keep': '' };
  if (gitRepo) initRepo(t.dir, files); else writeTree(t.dir, files);
  return t;
}
function runtimeFor(t, inst, { waitMs } = {}) {
  const env = scriptedEnv(t.dir, [], { BOOTSTRAP_HOME: inst.home, BOOTSTRAP_LOCK_DIR: inst.locks, FAKE_HOSTILE_PLAN: JSON.stringify({ mode: 'concurrent', name: '$mission', holdMs: 1500, brokerModule: BROKER }) });
  const rt = makeRuntime(t.dir, env, { providers: { agents: { default: 'hostile', custom: { hostile: { command: process.execPath, args: [HOSTILE] } } } }, security: { agentEnvPassthrough: TEST_ENV_PASSTHROUGH }, ...(waitMs ? { resources: { workspaceWaitMs: waitMs } } : {}) });
  rt.missions.env = env;
  return rt;
}
function grantedTask(rt, name) {
  const task = rt.tasks.create({ title: name, objective: name, type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['done'] });
  const a = rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}`, reason: 'test', requestedBy: 'human' });
  rt.approvals.grant(a.id, { approver: HUMAN });
  return task;
}

test('C215: two runtimes with different BOOTSTRAP_HOME (and lock directories) on one git workspace run their writing missions one after the other', { skip }, async () => {
  const t = await sharedProject({ gitRepo: true });
  try {
    const rts = [runtimeFor(t, installation(t, 'a')), runtimeFor(t, installation(t, 'b'))];
    for (const rt of rts) await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    assert.notEqual(rts[0].paths.protectedBase, rts[1].paths.protectedBase, 'two separate project stores');
    const tasks = rts.map((rt, i) => grantedTask(rt, `T${i}`));
    const out = await Promise.all(rts.map((rt, i) => rt.missions.execute(rt.missions.create(tasks[i], { cwd: t.dir }), { actor: 'human', task: tasks[i] })));
    assert.deepEqual(out.map((o) => o.status), ['COLLECTED', 'COLLECTED'], JSON.stringify(out.map((o) => o.mission?.reason)));
    const [first, second] = out.map((o) => o.result.report).sort((x, y) => x.startedAt - y.startedAt);
    assert.ok(second.startedAt >= first.endedAt, `serialized: ${JSON.stringify([first, second])}`);
    const waits = rts.flatMap((rt) => rt.audit.read({ type: 'mission.workspace.wait' }));
    assert.equal(waits.length, 1, 'exactly one mission waited'); assert.equal(waits[0].data.lock, 'workspace-writer-lock');
    for (const rt of rts) assert.equal(rt.audit.read({ type: 'mission.workspace.acquired' })[0].data.lockKind, 'git');
    assert.equal(existsSync(join(t.dir, '.git', GIT_LOCK_NAME)), false, 'released after both missions');
  } finally { t.cleanup(); }
});

test('C215: separate Bootstrap processes with different homes run complete writing missions on one non-git workspace one after the other', { skip }, async () => {
  const t = await sharedProject({ gitRepo: false });
  try {
    const run = (name) => {
      const inst = installation(t, name);
      const env = scriptedEnv(t.dir, [], { BOOTSTRAP_HOME: inst.home, BOOTSTRAP_LOCK_DIR: inst.locks });
      const c = spawn(process.execPath, [MISSION_WORKER, t.dir, name, '1500'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      started.add(c);
      return new Promise((ok, ko) => { let o = ''; let e = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { e += d; }); c.on('exit', (code) => { try { ok(JSON.parse(o.trim().split('\n').at(-1))); } catch { ko(new Error(`worker ${code}: ${o} ${e}`)); } }); });
    };
    const out = await Promise.all([run('pa'), run('pb')]);
    assert.deepEqual(out.map((o) => o.status), ['COLLECTED', 'COLLECTED'], JSON.stringify(out));
    const [first, second] = out.map((o) => o.report).sort((x, y) => x.startedAt - y.startedAt);
    assert.ok(second.startedAt >= first.endedAt, `serialized: ${JSON.stringify([first, second])}`);
    const waits = out.flatMap((o) => o.events.filter((e) => e.event === 'mission.workspace.wait'));
    assert.equal(waits.length, 1); assert.equal(waits[0].lock, 'workspace-writer-lock');
    assert.ok(out.every((o) => o.events.some((e) => e.event === 'mission.workspace.acquired' && e.lockKind === 'workspace')));
    assert.equal(readFileSync(join(t.dir, 'shared.txt'), 'utf8'), second.name, 'writes never interleaved');
    for (const o of out) {
      const touched = [...o.workspace.added, ...o.workspace.modified, ...o.workspace.deleted].map((f) => (typeof f === 'string' ? f : f.path ?? JSON.stringify(f)));
      assert.ok(!touched.some((f) => f.includes('workspace-lock')), `the lock is not reported as a workspace change: ${JSON.stringify(o.workspace)}`);
    }
  } finally { await killStarted(); t.cleanup(); }
});

test('C215: the wait is bounded by resources.workspaceWaitMs, then the mission fails with CONFLICT (holder in another installation)', { skip }, async () => {
  const t = await sharedProject({ gitRepo: true });
  let holder = null;
  try {
    holder = await startWorker(t.dir, installation(t, 'holder'), 'live');
    const rt = runtimeFor(t, installation(t, 'b'), { waitMs: 1200 });
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const task = grantedTask(rt, 'blocked');
    const m = rt.missions.create(task, { cwd: t.dir });
    await assert.rejects(rt.missions.execute(m, { actor: 'human', task }), (e) => e.code === 'CONFLICT' && /not shared between writing missions/.test(e.message));
    const rec = rt.missions.list().find((x) => x.id === m.id);
    assert.equal(rec.status, 'FAILED'); assert.equal(rec.errorClass, 'CONFLICT');
    assert.deepEqual(rt.audit.read({ type: 'mission.workspace' }).map((e) => e.type), ['mission.workspace.wait', 'mission.workspace.conflict']);
    assert.equal(existsSync(join(t.dir, 'shared.txt')), false, 'the agent never ran');
  } finally { if (holder) { holder.kill('SIGTERM'); await exited(holder); } await killStarted(); t.cleanup(); }
});

// ------------------------------------------------------------------------------- inside the sandbox
test('C215: an agent inside the mission sandbox cannot create, replace, rename or delete the writer lock (git, worktree and non-git workspaces; real bubblewrap)', { skip }, () => {
  const t = workspaceT();
  try {
    const home = join(t.dir, 'bshome'); mkdirSync(home);
    const repo = join(t.dir, 'repo'); mkdirSync(repo); initRepo(repo);
    mkdirSync(join(repo, '.bootstrap', 'worktrees'), { recursive: true });
    const wt = join(repo, '.bootstrap', 'worktrees', 'w1'); git(repo, 'worktree', 'add', '-q', '-b', 'w1', wt);
    const plain = join(t.dir, 'plain'); mkdirSync(join(plain, '.bootstrap'), { recursive: true });
    // A non-git workspace that is not the project root: its .bootstrap is not the bound config dir.
    const otherRoot = join(t.dir, 'other-root'); mkdirSync(otherRoot);
    const plain2 = join(t.dir, 'plain2'); mkdirSync(join(plain2, '.bootstrap'), { recursive: true });
    const sh = (cwd, root, script) => {
      const w = buildSandbox({ command: '/bin/sh', args: ['-c', script], cwd, projectRoot: root, home, hostEnv: process.env });
      try { const r = spawnSync(w.command, w.args, { encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 30000 }); return Object.fromEntries(r.stdout.trim().split('\n').filter(Boolean).map((l) => l.split(':'))); } finally { w.cleanup(); }
    };
    const T = 't() { n=$1; shift; if ( "$@" ) >/dev/null 2>&1; then echo "$n:DONE"; else echo "$n:denied"; fi; }; ';
    const attacks = (dir, lock) => `${T} t write sh -c 'echo forged > ${lock}'; t delete rm -f ${lock}; t rename mv ${lock} ${lock}.x; t link ln -sf /etc/passwd ${lock}.reap; t movedir mv ${dir} ${dir}-moved; t rmdir rm -rf ${dir}; `;
    for (const [name, cwd, root, dir] of [['git', repo, repo, '.git'], ['worktree', wt, repo, join(realpathSync(repo), '.git', 'worktrees', 'w1')], ['non-git', plain, plain, '.bootstrap/workspace-lock'], ['non-git-not-root', plain2, otherRoot, '.bootstrap/workspace-lock']]) {
      // Held: the lock exists while the agent runs.
      const l = tryWorkspaceWriterLock(cwd, { missionId: `held-${name}` });
      const nonGit = name.startsWith('non-git');
      const lockArg = name === 'worktree' ? l.file : name === 'git' ? `.git/${GIT_LOCK_NAME}` : '.bootstrap/workspace-lock/writer.lock';
      const before = readFileSync(l.file, 'utf8');
      const extra = nonGit ? 't moveparent mv .bootstrap .bootstrap-moved; t sibling sh -c "echo ok > .bootstrap/notes.txt"; ' : '';
      const r = sh(cwd, root, `${attacks(dir, lockArg)}${extra}t workspace sh -c 'echo ok > agent-was-here.txt'`);
      for (const k of ['write', 'delete', 'rename', 'link', 'movedir', 'rmdir', ...(extra ? ['moveparent'] : [])]) assert.equal(r[k], 'denied', `${name}: ${k} ${JSON.stringify(r)}`);
      assert.equal(r.workspace, 'DONE', `${name}: positive control, the workspace itself is writable`);
      if (extra) assert.equal(r.sibling, 'DONE', 'positive control: the rest of .bootstrap stays writable');
      assert.equal(readFileSync(l.file, 'utf8'), before, `${name}: lock unchanged`);
      assert.equal(existsSync(`${l.file}.reap`), false);
      l.release();
      // Not held: the agent cannot create one either (no forged holder for later missions).
      const c = sh(cwd, root, `${T} t create sh -c 'echo forged > ${lockArg}'`);
      assert.equal(c.create, 'denied', `${name}: create ${JSON.stringify(c)}`);
      assert.equal(existsSync(l.file), false);
    }
  } finally { t.cleanup(); }
});
