// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Inter-process workspace lock (audit N-04). One writing mission per workspace across every
// KELVYRON process of this user, whatever its KELVYRON_HOME. The lock is a file created with
// O_EXCL (atomic) in a per-user directory under /tmp, keyed by the workspace's real path.
//
// - Owner identity: pid, process start time (from /proc, so a reused pid is not mistaken for the
//   owner), mission id and a random nonce. Only the nonce holder releases the lock.
// - A lock whose owner is gone (dead pid, or same pid with another start time) is stale. Stale
//   locks are removed under a second O_EXCL guard, after re-reading the lock, so two processes can
//   never remove each other's fresh lock. An empty or unreadable lock is stale only after a grace
//   period (crash between create and write); otherwise it is treated as held (fail closed).
// - The lock directory must be a real directory owned by this user with mode 0700; otherwise
//   acquisition fails closed.
import { readFileSync, unlinkSync, mkdirSync, lstatSync, chmodSync, realpathSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { KelvyronError } from '../core/util/errors.mjs';
import { createLockFile, removeGuardIf, removeLockIf } from '../core/util/fs.mjs';
import { envValue } from '../core/util/env.mjs';

const GRACE_MS = 10_000;

export function lockDir(env = process.env) {
  const dir = envValue(env, 'LOCK_DIR') || join('/tmp', `bootstrap-locks-${process.getuid()}`);
  try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid()) throw new KelvyronError('PERMISSION_DENIED', `workspace lock directory ${dir} is not a directory owned by this user; refusing to run writing missions`);
  if ((st.mode & 0o077) !== 0) chmodSync(dir, 0o700);
  return dir;
}

export function processStartTime(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch { return null; }
}
const alive = (owner) => {
  if (!owner?.pid) return false;
  const st = processStartTime(owner.pid);
  return st !== null && (owner.startTime == null || st === String(owner.startTime));
};
const readOwner = (file) => { try { const t = readFileSync(file, 'utf8'); return t ? JSON.parse(t) : null; } catch (e) { return e.code === 'ENOENT' ? undefined : null; } };

// Created with its content in one atomic step (temp file + link, audit A43-02): a lock is never
// empty, so a slow but live owner is never mistaken for a crashed one.
function createExclusive(file, record) { createLockFile(file, record); }

// Removes `file` only if it is still the same stale lock, under an exclusive reaper guard.
function reapIfStale(file, seen) {
  const guard = `${file}.reap`;
  const mine = { pid: process.pid, startTime: processStartTime(process.pid), at: Date.now(), nonce: randomBytes(8).toString('hex') };
  try { createExclusive(guard, mine); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const g = readOwner(guard);
    let old = false; try { old = Date.now() - statSync(guard).mtimeMs > GRACE_MS; } catch { /* gone */ }
    // Atomic claim-and-verify removal (audit A44-05): a fresh guard is never deleted.
    if (g !== undefined && !alive(g) && (g || old)) removeGuardIf(guard, g);
    return false;
  }
  try {
    const now = readOwner(file);
    if (now === undefined) return true;
    const same = JSON.stringify(now) === JSON.stringify(seen);
    let old = false; try { old = Date.now() - statSync(file).mtimeMs > GRACE_MS; } catch { return true; }
    if (same && ((now && !alive(now)) || (now === null && old))) return removeLockIf(file, now) || readOwner(file) === undefined;
    return false;
  } finally { removeGuardIf(guard, mine); }
}

export function workspaceKey(workspace) {
  const real = realpathSync(workspace);
  return { real, id: createHash('sha256').update(real).digest('hex').slice(0, 40) };
}

// Tries once. Returns { release, owner } on success, or { held: owner } when another live owner holds it.
export function tryLockWorkspace(workspace, { missionId, env = process.env } = {}) {
  const { real, id } = workspaceKey(workspace);
  return tryLockId(`${id}.lock`, { missionId, env, workspace: real });
}
// Generic named lock (same semantics), e.g. one active mission per task across processes.
export function tryLockName(name, { missionId, env = process.env } = {}) {
  return tryLockId(`${createHash('sha256').update(String(name)).digest('hex').slice(0, 40)}.task.lock`, { missionId, env, workspace: null });
}
function tryLockId(fileName, { missionId, env, workspace }) {
  const file = join(lockDir(env), fileName);
  const me = { pid: process.pid, startTime: processStartTime(process.pid), missionId: missionId ?? null, nonce: randomBytes(16).toString('hex'), workspace, at: new Date().toISOString() };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      createExclusive(file, me);
      return { owner: me, file, release: () => { const cur = readOwner(file); if (cur && cur.nonce === me.nonce) { try { unlinkSync(file); } catch { /* gone */ } } } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const owner = readOwner(file);
      if (owner === undefined) continue;
      if (owner && alive(owner)) return { held: owner };
      if (!reapIfStale(file, owner)) return { held: owner ?? { unknown: true } };
    }
  }
  return { held: { unknown: true } };
}
