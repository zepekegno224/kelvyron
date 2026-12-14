// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Workspace-resident writer lock (Cycle 2.15). One writing mission per writable workspace path,
// seen by EVERY KELVYRON process that can reach the workspace, whatever its KELVYRON_HOME,
// KELVYRON_LOCK_DIR, TMPDIR or mount namespace: the lock lives with the workspace itself.
//
// Location (decided only from the workspace, so every process picks the same file):
//   - git repository (.git is a directory with HEAD):      <ws>/.git/bootstrap-workspace.lock
//   - git worktree (.git is a "gitdir:" file whose target is a git directory OUTSIDE the
//     workspace, normally <root>/.git/worktrees/<name>):  <gitdir>/bootstrap-workspace.lock
//   - anything else (no git, an empty .git placeholder, a gitdir inside the workspace):
//                                                          <ws>/.kelvyron/workspace-lock/writer.lock
// Inside a mission sandbox every one of these is read-only: .git is always bound read-only (the
// main repository's .git too, for worktree missions), and <ws>/.kelvyron/workspace-lock is bound
// read-only by agent-sandbox.mjs, with <ws>/.kelvyron bound onto itself so it cannot be renamed.
// An agent therefore cannot create, replace or delete the lock of any workspace it can write.
//
// Semantics:
//   - Atomic acquisition: the record is written to a private temp file, then hard-linked to the
//     lock name (link never replaces: EEXIST), so a lock is never observed empty (audit A43-02).
//   - Record: random owner id, pid, process start time (/proc/<pid>/stat), host name, boot id,
//     pid namespace, a hash of /etc/machine-id, a hash of the KELVYRON_HOME real path (never the
//     path), mission id, creation time. The owner refreshes the file's mtime (heartbeat).
//   - Stale only by verifiable death: same kernel (host name and boot id) and same pid namespace,
//     and the pid is gone or carries another start time (reused pid); or same host name and
//     machine id with another boot id (the machine rebooted since). A record that cannot be
//     verified (another host or container, or an unreadable record) is stale only when its
//     heartbeat stopped for longer than maxAgeMs. A live owner on this kernel is never stolen from.
//   - Reaping goes through an exclusive reaper guard and the atomic claim-and-verify removal of
//     util/fs.mjs (audit A45-04): only the exact stale record observed is ever removed.
//   - Release only by the owner (owner id check, then claim-and-verify removal).
//   - A lock path, guard path, .git or lock directory that is a symbolic link or not a regular
//     file/directory is refused (INTEGRITY); a lock that cannot be created fails closed.
import { lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, utimesSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import { hostname } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { KelvyronError } from '../core/util/errors.mjs';
import { createLockFile, removeGuardIf, removeLockIf, readRegularFile, processStartTime } from '../core/util/fs.mjs';
import { tryLockWorkspace } from './workspace-lock.mjs';

// The file name inside .git is kept from before the rename: every version must find the same lock.
export const GIT_LOCK_NAME = 'bootstrap-workspace.lock';
// Non-git workspaces: always .kelvyron/workspace-lock, whatever the project's workspace folder is
// named (.kelvyron or .bootstrap), so the location stays a pure function of the workspace and can
// never be moved by creating or removing a folder. (Before the rename it was .bootstrap/workspace-lock:
// update every KELVYRON process of a machine together, as the installer does with the service.)
export const NON_GIT_LOCK_DIR = ['.kelvyron', 'workspace-lock'];
export const NON_GIT_LOCK_NAME = 'writer.lock';
export const DEFAULT_MAX_AGE_MS = 3_600_000;
const MIN_MAX_AGE_MS = 10_000;
const GUARD_STALE_MS = 10_000;
const MAX_RECORD_BYTES = 16 * 1024;

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const readTrim = (f) => { try { return readFileSync(f, 'utf8').trim() || null; } catch { return null; } };
const lstatOrNull = (p) => { try { return lstatSync(p); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; } };
const inside = (root, p) => p === root || p.startsWith(`${root}/`);

let IDENTITY = null;
// Identity of this kernel, machine and pid namespace. Cached: none of it changes during a process.
export function hostIdentity() {
  if (!IDENTITY) {
    let pidNs = null; try { pidNs = readlinkSync('/proc/self/ns/pid'); } catch { /* no /proc */ }
    const mid = readTrim('/etc/machine-id') ?? readTrim('/var/lib/dbus/machine-id');
    IDENTITY = Object.freeze({ host: hostname(), bootId: readTrim('/proc/sys/kernel/random/boot_id'), machine: mid ? sha(mid).slice(0, 16) : null, pidNs });
  }
  return IDENTITY;
}
export function homeHash(home) {
  if (!home) return null;
  let r = resolve(home); try { r = realpathSync(r); } catch { /* not created yet */ }
  return sha(r).slice(0, 16);
}

// Git directory named by a worktree's ".git" file, or null when it is not usable as a lock home:
// unreadable, not a git directory, or inside the workspace itself (that would be writable by the
// agent; the workspace-local location is used instead, and every process makes the same choice).
function gitlinkDir(ws, dotgit) {
  const r = readRegularFile(dotgit, { maxBytes: 4096, noFollow: true });
  if (!r.buf) return null;
  const m = /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(r.buf.toString('utf8'));
  if (!m) return null;
  let gd; try { gd = realpathSync(isAbsolute(m[1]) ? m[1] : resolve(ws, m[1])); } catch { return null; }
  if (inside(ws, gd)) return null;
  const st = lstatOrNull(gd); if (!st?.isDirectory()) return null;
  const head = lstatOrNull(join(gd, 'HEAD')); if (!head || head.isDirectory()) return null;
  return gd;
}

// Where the writer lock of `workspace` lives. Pure function of the workspace content.
export function lockLocation(workspace) {
  let ws; try { ws = realpathSync(workspace); } catch (e) { throw new KelvyronError('CONFLICT', `workspace ${workspace} cannot be resolved (${e.code ?? e.message}); writing mission refused`); }
  const dotgit = join(ws, '.git');
  const st = lstatOrNull(dotgit);
  if (st?.isSymbolicLink()) throw new KelvyronError('INTEGRITY', `${dotgit} is a symbolic link; the workspace writer lock is refused`);
  if (st?.isDirectory()) {
    const head = lstatOrNull(join(dotgit, 'HEAD'));
    if (head && !head.isDirectory()) return { workspace: ws, kind: 'git', dir: dotgit, file: join(dotgit, GIT_LOCK_NAME) };
  }
  if (st?.isFile()) { const gd = gitlinkDir(ws, dotgit); if (gd) return { workspace: ws, kind: 'git-worktree', dir: gd, file: join(gd, GIT_LOCK_NAME) }; }
  const dir = join(ws, ...NON_GIT_LOCK_DIR);
  return { workspace: ws, kind: 'workspace', dir, file: join(dir, NON_GIT_LOCK_NAME) };
}

function prepareDir(loc) {
  if (loc.kind !== 'workspace') {
    const st = lstatOrNull(loc.dir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new KelvyronError('INTEGRITY', `${loc.dir} is not a real directory; the workspace writer lock is refused`);
    return;
  }
  let cur = loc.workspace;
  for (const part of NON_GIT_LOCK_DIR) {
    cur = join(cur, part);
    let st = lstatOrNull(cur);
    if (!st) { try { mkdirSync(cur, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw new KelvyronError('PERMISSION_DENIED', `cannot create ${cur} for the workspace writer lock (${e.code ?? e.message}); writing mission refused`); } st = lstatSync(cur); }
    if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== process.getuid()) throw new KelvyronError('INTEGRITY', `${cur} is not a real directory owned by this user (possible symbolic link planted in the workspace); the workspace writer lock is refused`);
  }
}
function assertLockPath(file) {
  const st = lstatOrNull(file);
  if (st && (st.isSymbolicLink() || !st.isFile())) throw new KelvyronError('INTEGRITY', `${file} is ${st.isSymbolicLink() ? 'a symbolic link' : 'not a regular file'}; the workspace writer lock is refused`);
  return st;
}
// undefined: absent; null: unreadable or unparseable; otherwise the parsed record.
function readRecord(file) {
  const r = readRegularFile(file, { maxBytes: MAX_RECORD_BYTES, noFollow: true });
  if (r.missing) return undefined;
  if (!r.buf) return null;
  try { return JSON.parse(r.buf.toString('utf8')); } catch { return null; }
}

// Decides whether a lock record is stale. Returns { stale, reason, verifiable }.
export function lockState(rec, mtimeMs, { maxAgeMs = DEFAULT_MAX_AGE_MS, now = Date.now(), identity = hostIdentity() } = {}) {
  const old = now - mtimeMs > maxAgeMs;
  if (!rec || typeof rec !== 'object' || !Number.isInteger(rec.pid) || rec.pid <= 0) {
    return { stale: old, verifiable: false, reason: old ? `unreadable lock record, unchanged for more than ${maxAgeMs} ms` : 'unreadable lock record (treated as held)' };
  }
  const sameKernel = Boolean(rec.host === identity.host && rec.bootId && rec.bootId === identity.bootId);
  if (sameKernel && rec.pidNs && rec.pidNs === identity.pidNs) {
    const st = processStartTime(rec.pid);
    if (st === null) return { stale: true, verifiable: true, reason: `owner process ${rec.pid} is gone` };
    if (rec.startTime != null && String(rec.startTime) !== st) return { stale: true, verifiable: true, reason: `pid ${rec.pid} was reused by another process (start time differs)` };
    return { stale: false, verifiable: true, reason: `owner process ${rec.pid} is alive` };
  }
  if (rec.host === identity.host && rec.machine && rec.machine === identity.machine && rec.bootId && identity.bootId && rec.bootId !== identity.bootId) {
    return { stale: true, verifiable: true, reason: 'the machine rebooted since the lock was taken' };
  }
  return { stale: old, verifiable: false, reason: old ? `owner on another host or namespace (${rec.host ?? 'unknown'}), no heartbeat for more than ${maxAgeMs} ms` : `owner on another host or namespace (${rec.host ?? 'unknown'}); not verifiable, held until its heartbeat stops for ${maxAgeMs} ms` };
}

// What may be reported about a holder (audit, error messages): no path, only the home hash.
function holderOf(rec) {
  if (!rec || typeof rec !== 'object') return { unknown: true };
  const id = hostIdentity();
  return { missionId: rec.missionId ?? null, pid: rec.pid ?? null, host: rec.host ?? null, homeHash: rec.homeHash ?? null, createdAt: rec.createdAt ?? null, sameHost: rec.host === id.host && rec.bootId === id.bootId };
}

function newRecord({ missionId, home }) {
  const id = hostIdentity();
  return { v: 1, kind: 'bootstrap-workspace-writer', ownerId: randomBytes(16).toString('hex'), pid: process.pid, startTime: processStartTime(process.pid),
    host: id.host, bootId: id.bootId, pidNs: id.pidNs, machine: id.machine, homeHash: homeHash(home), missionId: missionId ?? null, createdAt: new Date().toISOString() };
}

// Removes `file` only if it is still the stale record `seen`, under an exclusive reaper guard.
function reap(file, seen, maxAgeMs) {
  const guard = `${file}.reap`;
  assertLockPath(guard);
  const mine = newRecord({ missionId: null, home: null });
  try { createLockFile(guard, mine); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const g = readRecord(guard);
    const st = lstatOrNull(guard);
    if (g === undefined || !st) return { reaped: false };
    // A reaper guard lives for milliseconds: one whose owner is verifiably dead, or that is
    // unverifiable and older than the guard grace, is removed by claim-and-verify (never a live one).
    if (lockState(g, st.mtimeMs, { maxAgeMs: GUARD_STALE_MS }).stale) removeGuardIf(guard, g);
    return { reaped: false };
  }
  try {
    const cur = readRecord(file);
    if (cur === undefined) return { reaped: false, gone: true };
    if (JSON.stringify(cur) !== JSON.stringify(seen)) return { reaped: false };
    const st = assertLockPath(file);
    if (!st) return { reaped: false, gone: true };
    const s = lockState(cur, st.mtimeMs, { maxAgeMs });
    if (!s.stale) return { reaped: false };
    const removed = removeLockIf(file, cur);
    return removed ? { reaped: true, reason: s.reason, previous: holderOf(cur) } : { reaped: false, gone: readRecord(file) === undefined };
  } finally { removeGuardIf(guard, mine); }
}

// Tries once (with up to three attempts through a reap). Returns
//   { release, owner, file, kind, reaped }      on success (reaped: the stale holder removed, if any)
//   { held, file, kind, reason, reaped }        when a live or unverifiable owner holds it.
// Throws INTEGRITY for a symbolic link or special file on the lock path, PERMISSION_DENIED when the
// lock cannot be created (fail closed).
export function tryWorkspaceWriterLock(workspace, { missionId = null, home = null, maxAgeMs = DEFAULT_MAX_AGE_MS, heartbeatMs } = {}) {
  maxAgeMs = Math.max(MIN_MAX_AGE_MS, Number(maxAgeMs) || DEFAULT_MAX_AGE_MS);
  const loc = lockLocation(workspace);
  prepareDir(loc);
  const me = newRecord({ missionId, home });
  let reaped = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    assertLockPath(loc.file);
    try {
      createLockFile(loc.file, me);
    } catch (e) {
      if (e.code !== 'EEXIST') throw new KelvyronError('PERMISSION_DENIED', `cannot create the workspace writer lock ${loc.file} (${e.code ?? e.message}); writing mission refused`);
      const st = assertLockPath(loc.file);
      const cur = readRecord(loc.file);
      if (cur === undefined || !st) continue;
      const s = lockState(cur, st.mtimeMs, { maxAgeMs });
      if (!s.stale) return { held: holderOf(cur), file: loc.file, kind: loc.kind, reason: s.reason, reaped };
      const r = reap(loc.file, cur, maxAgeMs);
      if (r.reaped) reaped = { previous: r.previous, reason: r.reason };
      else if (!r.gone) return { held: holderOf(cur), file: loc.file, kind: loc.kind, reason: 'stale lock being reaped by another process', reaped };
      continue;
    }
    return { owner: me, file: loc.file, kind: loc.kind, workspace: loc.workspace, reaped, release: holdLock(loc.file, me, heartbeatMs ?? Math.min(60_000, Math.floor(maxAgeMs / 4))) };
  }
  return { held: { unknown: true }, file: loc.file, kind: loc.kind, reason: 'lock changed hands repeatedly', reaped };
}

// Heartbeat while held; returns the owner-only release function (idempotent).
function holdLock(file, me, heartbeatMs) {
  const mine = () => { const cur = readRecord(file); return cur && typeof cur === 'object' && cur.ownerId === me.ownerId ? cur : null; };
  const timer = setInterval(() => {
    try { const st = lstatOrNull(file); if (st?.isFile() && mine()) { const t = new Date(); utimesSync(file, t, t); } } catch { /* next beat */ }
  }, Math.max(1000, heartbeatMs));
  timer.unref?.();
  let done = false;
  return () => {
    if (done) return; done = true;
    clearInterval(timer);
    try { const st = lstatOrNull(file); if (!st?.isFile()) return; const cur = mine(); if (cur) removeLockIf(file, cur); } catch { /* lock already gone */ }
  };
}

// Current holder of a workspace's writer lock, for status output and tests (never modifies it).
export function inspectWorkspaceWriterLock(workspace, { maxAgeMs = DEFAULT_MAX_AGE_MS } = {}) {
  const loc = lockLocation(workspace);
  const st = lstatOrNull(loc.file);
  if (!st) return { ...loc, held: false };
  if (st.isSymbolicLink() || !st.isFile()) return { ...loc, held: true, refused: true };
  const rec = readRecord(loc.file);
  return { ...loc, held: true, holder: holderOf(rec), state: lockState(rec, st.mtimeMs, { maxAgeMs }) };
}

// Exclusive lease of a writable workspace for one mission (H5, N-04, Cycle 2.15). Two locks, both
// taken without blocking and in a fixed order, released together:
//   1. the per-user host lock (security/workspace-lock.mjs, /tmp/bootstrap-locks-<uid>): in process
//      and across the user's KELVYRON processes that share a lock directory;
//   2. the workspace writer lock above: across every KELVYRON process that reaches the workspace,
//      whatever its KELVYRON_HOME, lock directory or mount namespace.
// When the second is held, the first is released before waiting, so no process ever waits while
// holding a lock (no deadlock between processes that see the locks in different states). The wait
// is bounded by timeoutMs, then CONFLICT. `audit(event, data)` receives the wait, acquire, reap,
// refusal and conflict events.
export async function acquireWorkspaceLease({ workspace, missionId = null, home = null, env = process.env, timeoutMs = 900000, maxAgeMs = DEFAULT_MAX_AGE_MS, signal, audit = () => {}, pollMs = 200, heartbeatMs } = {}) {
  const started = Date.now();
  const deadline = started + timeoutMs;
  let waited = false;
  for (;;) {
    let held; let lock; let reason = null;
    const user = tryLockWorkspace(workspace, { missionId, env });
    if (user.release) {
      let w;
      try { w = tryWorkspaceWriterLock(workspace, { missionId, home, maxAgeMs, heartbeatMs }); } catch (e) {
        user.release();
        audit('mission.workspace.refused', { workspace, code: e.code ?? null, reason: String(e.message).slice(0, 300) });
        throw e;
      }
      if (w.reaped) audit('mission.workspace.reaped', { workspace: user.owner.workspace, writerLock: w.file, previous: w.reaped.previous, reason: w.reaped.reason });
      if (w.release) {
        audit('mission.workspace.acquired', { workspace: user.owner.workspace, writerLock: w.file, lockKind: w.kind, waitedMs: Date.now() - started });
        let done = false;
        return { writerLock: w.file, kind: w.kind, release: () => { if (done) return; done = true; w.release(); user.release(); } };
      }
      user.release();
      held = w.held; lock = 'workspace-writer-lock'; reason = w.reason;
    } else { held = user.held; lock = 'user-lock'; }
    if (!waited) { waited = true; audit('mission.workspace.wait', { workspace, lock, heldBy: held ?? { unknown: true }, reason, timeoutMs }); }
    if (signal?.aborted) throw new KelvyronError('CONFLICT', 'cancelled while waiting for the workspace');
    if (Date.now() > deadline) {
      audit('mission.workspace.conflict', { workspace, lock, heldBy: held ?? { unknown: true }, reason, waitedMs: Date.now() - started });
      throw new KelvyronError('CONFLICT', `workspace ${workspace} is in use by ${held?.missionId ? `mission ${held.missionId}` : 'another KELVYRON process'}; not shared between writing missions`, { lock, holder: held ?? null });
    }
    await new Promise((res) => setTimeout(res, pollMs + Math.floor(Math.random() * 50)));
  }
}
