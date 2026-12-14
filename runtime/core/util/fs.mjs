// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { promises as fsp, statSync, linkSync, openSync, closeSync, writeSync, readFileSync, readSync, fstatSync, lstatSync, readdirSync, realpathSync, constants as fsConstants, unlinkSync, existsSync, mkdirSync, renameSync, fsyncSync, fchmodSync } from 'node:fs';
import { isMainThread } from 'node:worker_threads';
import { dirname, join, isAbsolute, basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import { BootstrapError } from './errors.mjs';

export const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
// Reads a file that an untrusted workspace may control (audits A44-01, A45-01, A45-02): opened
// without blocking, refused unless it is a regular file, and the size cap is enforced while
// reading (a file that grows after fstat is cut off and refused, never read past the cap).
export function readRegularFile(file, { maxBytes = MAX_CONFIG_BYTES, noFollow = false } = {}) {
  let fd;
  try { fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | (noFollow ? fsConstants.O_NOFOLLOW : 0)); } catch (e) { if (e.code === 'ENOENT') return { missing: true }; return { unreadable: true }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { unreadable: true, notRegular: true };
    if (st.size > maxBytes) return { unreadable: true, tooLarge: true };
    // The buffer starts at the reported size and grows only while data keeps coming, never past
    // the cap (audit A46-05: no fixed 4 MiB allocation per read).
    let buf = Buffer.allocUnsafe(Math.min(maxBytes + 1, Math.max(st.size + 1, 4096)));
    let n = 0;
    for (;;) {
      if (n === buf.length) { const next = Buffer.allocUnsafe(Math.min(maxBytes + 1, buf.length * 2)); buf.copy(next, 0, 0, n); buf = next; }
      const r = readSync(fd, buf, n, buf.length - n, null);
      if (r === 0) break;
      n += r;
      if (n > maxBytes) return { unreadable: true, tooLarge: true };
    }
    return { buf: Buffer.from(buf.subarray(0, n)) };
  } catch { return { unreadable: true }; } finally { closeSync(fd); }
}
// Text of a workspace file, or undefined when absent. Throws VALIDATION for special, oversized or
// unreadable files instead of blocking or exhausting memory.
export function readWorkspaceText(file, opts) {
  const r = readRegularFile(file, opts);
  if (r.missing) return undefined;
  if (!r.buf) throw new BootstrapError('VALIDATION', `${file} is ${r.notRegular ? 'not a regular file' : r.tooLarge ? 'too large' : 'unreadable'}; it is not read`);
  return r.buf.toString('utf8');
}
export function readWorkspaceJson(file, opts) {
  const t = readWorkspaceText(file, opts);
  if (t === undefined) return undefined;
  try { return JSON.parse(t); } catch (e) { throw new BootstrapError('VALIDATION', `Invalid JSON in ${file}: ${e.message}`); }
}

export function ensureDir(dir) { mkdirSync(dir, { recursive: true }); }

// Atomic write: write to a temp file in the same directory, fsync, then rename.
export function atomicWrite(file, content, mode) {
  ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = openSync(tmp, 'w', mode ?? 0o644);
  try { writeSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, file);
}
export const atomicWriteJson = (file, data, mode) => atomicWrite(file, `${JSON.stringify(data, null, 2)}\n`, mode);

// Resolves a path read from a file the workspace may control (install manifest, migration backup
// record) and refuses it unless it stays inside `root`: relative, no "..", no NUL, and no existing
// component that is a symbolic link (audits A46-01, A46-02).
export function confinedPath(root, rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || isAbsolute(rel)) throw new BootstrapError('VALIDATION', `refused path ${JSON.stringify(rel)}: must be relative to ${root}`);
  const parts = rel.split(/[\\/]+/).filter((p) => p && p !== '.');
  if (!parts.length || parts.some((p) => p === '..')) throw new BootstrapError('VALIDATION', `refused path ${JSON.stringify(rel)}: it leaves ${root}`);
  // Callers anchor the check at a trusted root (the project root, or a directory of BOOTSTRAP_HOME);
  // every component below it, including intermediate directories such as .bootstrap/backups, is
  // checked (audit A47-06). The root is resolved, so a project reached through a link still works.
  try { root = realpathSync(root); } catch { /* not created yet */ }
  let cur = root;
  for (const p of parts) {
    cur = join(cur, p);
    let st; try { st = lstatSync(cur); } catch { break; }
    if (st.isSymbolicLink()) throw new BootstrapError('VALIDATION', `refused path ${JSON.stringify(rel)}: ${cur} is a symbolic link`);
  }
  return join(root, ...parts);
}
// Text of an untrusted file that must not be followed through a symbolic link (agent exchange files,
// audit A47-01): O_NOFOLLOW, regular file only, bounded, never blocking. Absent or refused: ''.
export function readUntrustedText(file, maxBytes = 4 * 1024 * 1024) {
  const r = readRegularFile(file, { maxBytes, noFollow: true });
  return r.buf ? r.buf.toString('utf8') : '';
}
// Confined writes and unlinks work from inside the target's parent directory (audit A49-01, which
// showed that re-checking a path before and after a rename still lets a racing process swap a
// parent for a link). The process changes into the parent, checks that the directory it is now
// pinned to resolves inside the root, and then only uses bare names relative to it: a later swap
// of the path cannot redirect the operation, because the working directory stays on the inode that
// was checked. The check runs again afterwards in case the pinned directory itself was moved out.
// realpathSync.native('.') asks the kernel (getcwd), not Node's cached cwd string.
function insideRoot(r, d) { return d === r || d.startsWith(`${r}/`); }
function inPinnedParent(root, target, fn, afterPin) {
  if (!isMainThread) throw new BootstrapError('INTEGRITY', `confined file operations need the main thread; ${target} not changed`);
  const r = realpathSync(root);
  const prev = process.cwd();
  try { process.chdir(dirname(target)); } catch (e) { throw new BootstrapError('INTEGRITY', `${dirname(target)} cannot be entered (${e.code ?? e.message}); operation refused`); }
  try {
    const verify = () => {
      let d; try { d = realpathSync.native('.'); } catch (e) { throw new BootstrapError('INTEGRITY', `the directory of ${target} cannot be resolved (${e.code ?? e.message}); operation refused`); }
      if (!insideRoot(r, d)) throw new BootstrapError('INTEGRITY', `${target} resolves outside ${root}; operation refused`);
    };
    afterPin?.(); // test hook: the pinned directory changes before the first check
    verify();
    return fn(basename(target), verify);
  } finally { process.chdir(prev); }
}
// afterPin, afterCheck and afterRename are test hooks only (audit A410-04): they simulate a racing
// process at each step so that every check has a test that fails without it.
export function confinedWrite(root, rel, content, mode, { afterPin, afterCheck, afterRename } = {}) {
  const target = confinedPath(root, rel);
  ensureDir(dirname(target));
  return inPinnedParent(root, target, (name, verify) => {
    afterCheck?.(target); // test hook: simulates a directory swapped between check and write
    // An existing regular file keeps its permission bits (audit A49-04): the write goes through
    // a new inode, so the mode is carried over explicitly instead of falling back to 0644.
    // Only the ordinary permission bits are carried over, without group or other write and without
    // setuid, setgid or sticky (audit A410-01): a planted 4777 file must not stay 4777.
    let keep; try { const st = lstatSync(name); if (st.isFile()) keep = st.mode & 0o755; } catch { /* absent */ }
    const fileMode = mode ?? keep ?? 0o644;
    const tmp = `.${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    let ino, renamed = false;
    try {
      const fd = openSync(tmp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, fileMode);
      try { ino = fstatSync(fd).ino; writeSync(fd, content); fchmodSync(fd, fileMode); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(tmp, name); renamed = true;
      afterRename?.(target);
      verify();
    } catch (e) {
      if (e?.code === 'ENOENT' && !renamed) e = new BootstrapError('INTEGRITY', `the directory of ${target} was removed or replaced during the write; operation refused`);
      // Only ever removes the file this call created, by bare name in the pinned directory,
      // and only if it is still that inode: nothing else at the path is touched.
      if (ino !== undefined) { const n = renamed ? name : tmp; try { if (lstatSync(n).ino === ino) unlinkSync(n); } catch { /* gone */ } }
      throw e;
    }
    return target;
  }, afterPin);
}
export function confinedUnlink(root, rel, { afterPin, afterCheck } = {}) {
  const target = confinedPath(root, rel);
  return inPinnedParent(root, target, (name, verify) => { afterCheck?.(target); unlinkSync(name); verify(); return target; }, afterPin);
}
// A file that must be a regular file when present (audit logs in the legacy layout, A47-08):
// a FIFO, socket, device or link is refused instead of blocking an open for read or append.
export function assertRegularIfPresent(file) {
  let st; try { st = lstatSync(file); } catch { return false; }
  if (!st.isFile()) throw new BootstrapError('INTEGRITY', `${file} is not a regular file; it is not opened`);
  return true;
}

// First bytes of a regular file ('' if absent, special or unreadable), without blocking.
export function readHead(file, n) {
  let fd; try { fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK); } catch { return ''; }
  try { if (!fstatSync(fd).isFile()) return ''; const b = Buffer.alloc(n); const r = readSync(fd, b, 0, n, 0); return b.subarray(0, r).toString('utf8'); } catch { return ''; } finally { closeSync(fd); }
}

// Unix socket paths are limited to 107 bytes on Linux; a long TMPDIR used to fail with a bare
// "listen EINVAL" (audit A47-10). Say what is wrong and how to fix it.
export function assertSocketPath(p) {
  if (typeof p === 'string' && Buffer.byteLength(p) > 107) throw new BootstrapError('VALIDATION', `socket path is ${Buffer.byteLength(p)} bytes, over the 107-byte Unix limit: ${p}. Use a shorter TMPDIR (for example /tmp).`);
}

export function safeName(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || id.includes('..')) throw new BootstrapError('VALIDATION', `invalid identifier ${JSON.stringify(id)}`);
  return id;
}

export const MAX_JSON_BYTES = 64 * 1024 * 1024;
// JSON reads go through the bounded regular-file reader (audit A46-03): a FIFO, device or
// directory planted where a JSON file is expected is refused instead of blocking the CLI.
export function readJson(file, fallback) {
  const r = readRegularFile(file, { maxBytes: MAX_JSON_BYTES });
  if (r.missing) {
    if (fallback !== undefined) return fallback;
    throw new BootstrapError('NOT_FOUND', `File not found: ${file}`);
  }
  if (!r.buf) throw new BootstrapError('INTEGRITY', `${file} is ${r.notRegular ? 'not a regular file' : r.tooLarge ? 'too large' : 'unreadable'}; it is not read`);
  try { return JSON.parse(r.buf.toString('utf8')); } catch (e) {
    throw new BootstrapError('INTEGRITY', `Invalid JSON in ${file}: ${e.message}`);
  }
}

const EMPTY_LOCK_GRACE_MS = 2000;
const REAP_GUARD_STALE_MS = 10000;

export function processStartTime(pid) {
  try { const st = readFileSync(`/proc/${pid}/stat`, 'utf8'); return st.slice(st.lastIndexOf(')') + 2).split(' ')[19] ?? null; } catch { return null; }
}
// A lock owner is alive when its pid exists with the same start time (a reused pid is not the owner).
function ownerAlive(o) {
  if (!o?.pid) return false;
  const st = processStartTime(o.pid);
  if (st === null) { try { process.kill(o.pid, 0); return o.startTime == null; } catch (e) { return e.code === 'EPERM' && o.startTime == null; } }
  return o.startTime == null || String(o.startTime) === st;
}
function readLock(file) { try { const t = readFileSync(file, 'utf8'); try { return t ? JSON.parse(t) : null; } catch { return null; } } catch (e) { return e.code === 'ENOENT' ? undefined : null; } }

// Creates a lock file atomically WITH its content (audit A43-02): the record is written to a
// private temp file, then hard-linked to the lock name, which fails with EEXIST if the lock exists.
// A lock file is therefore never observed empty, and a holder stalled after creating it keeps it.
// Temp files of lock creators that died between write and link are removed (audit A46-06). Only
// files named for this lock with the pid of a process that no longer exists are touched.
function sweepDeadTemps(file) {
  const dir = dirname(file); const prefix = `${basename(file)}.`;
  if (!existsSync('/proc/self/stat')) return; // liveness unknown without /proc: keep everything
  let names; try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (!n.startsWith(prefix) || !n.endsWith('.new')) continue;
    const pid = Number(n.slice(prefix.length).split('.')[0]);
    if (!Number.isInteger(pid) || pid <= 0 || processStartTime(pid) !== null) continue;
    try { unlinkSync(join(dir, n)); } catch { /* raced */ }
  }
}
export function createLockFile(file, record) {
  sweepDeadTemps(file);
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.new`;
  const fd = openSync(tmp, 'wx', 0o600);
  try { writeSync(fd, JSON.stringify(record)); fsyncSync(fd); } finally { closeSync(fd); }
  try { linkSync(tmp, file); } finally { try { unlinkSync(tmp); } catch { /* gone */ } }
}

// Removes a reaper guard only if it still holds `expected` (audit A44-05). The guard is first
// renamed to a private name (atomic claim), then its content is checked; if a different guard
// was claimed by mistake it is linked back (or, if a newer guard exists already, left to it).
export function removeGuardIf(guard, expected) {
  const claimed = `${guard}.${process.pid}.${randomBytes(6).toString('hex')}.claim`;
  try { renameSync(guard, claimed); } catch { return false; }
  const got = readLock(claimed);
  if (JSON.stringify(got) === JSON.stringify(expected)) { try { unlinkSync(claimed); } catch { /* gone */ } return true; }
  // Not the one observed: put it back. link() never replaces, so if a newer file took the name in
  // the meantime, the claimed one is kept aside (.orphan) instead of being destroyed (audit A45-04);
  // its owner then fails its release check rather than silently deleting someone else's file.
  restoreClaimed(claimed, guard);
  return false;
}
// Puts a claimed file back under its name; if a newer file took the name, the claimed one is kept
// aside as .orphan, never destroyed (audit A45-04). Exported for tests.
export function restoreClaimed(claimed, name) {
  try { linkSync(claimed, name); try { unlinkSync(claimed); } catch { /* gone */ } return 'restored'; }
  catch { try { renameSync(claimed, `${name}.${randomBytes(6).toString('hex')}.orphan`); return 'orphaned'; } catch { return 'gone'; } }
}
// Same claim-and-verify removal for the lock itself: a reaper only ever deletes the exact stale
// record it observed, never a lock acquired after its check (audit A45-04).
export const removeLockIf = removeGuardIf;

// Removes `file` only if it is still the same stale lock that was observed, under an exclusive
// reaper guard: two waiters can never both remove a lock, and nobody removes a fresh lock.
export function reapStaleLock(file, seen, { emptyGraceMs = EMPTY_LOCK_GRACE_MS } = {}) {
  const guard = `${file}.reap`;
  const mine = { pid: process.pid, startTime: processStartTime(process.pid), at: Date.now(), nonce: randomBytes(8).toString('hex') };
  try { createLockFile(guard, mine); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const g = readLock(guard);
    let old = false; try { old = Date.now() - statSync(guard).mtimeMs > REAP_GUARD_STALE_MS; } catch { /* gone */ }
    if (g === undefined) return false;
    if ((g && !ownerAlive(g)) || (!g && old)) removeGuardIf(guard, g);
    return false;
  }
  try {
    const now = readLock(file);
    if (now === undefined) return true;
    if (JSON.stringify(now) !== JSON.stringify(seen)) return false;
    if (now && !ownerAlive(now)) return removeLockIf(file, now) || readLock(file) === undefined;
    if (now === null) {
      // Empty or unparseable: only locks written by older versions (or a damaged file).
      let age = 0; try { age = Date.now() - statSync(file).mtimeMs; } catch { return true; }
      if (age > emptyGraceMs) return removeLockIf(file, now) || readLock(file) === undefined;
    }
    return false;
  } finally { removeGuardIf(guard, mine); }
}

// Cross-process exclusive lock. A lock is broken only when its owner process is gone (pid and
// start time), never because it is slow: a live holder never loses its lock (audit A43-02).
// staleMs is kept for compatibility and only applies to records without a start time.
export function acquireLock(lockFile, { timeoutMs = 10000, staleMs = 60000 } = {}) {
  ensureDir(dirname(lockFile));
  const deadline = Date.now() + timeoutMs;
  const token = `${process.pid}:${randomBytes(6).toString('hex')}`;
  const me = { pid: process.pid, startTime: processStartTime(process.pid), token, at: Date.now() };
  for (;;) {
    try {
      createLockFile(lockFile, me);
      return () => {
        try { const cur = readLock(lockFile); if (cur && cur.token === token) unlinkSync(lockFile); } catch { /* lock already gone */ }
      };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const info = readLock(lockFile);
      if (info === undefined) continue;
      const legacyOld = info && info.startTime == null && Date.now() - (info.at ?? 0) > staleMs;
      if (info === null || !ownerAlive(info) || legacyOld) { if (reapStaleLock(lockFile, info)) continue; }
      if (Date.now() > deadline) throw new BootstrapError('LOCKED', `Could not acquire lock ${lockFile}`, { holder: info?.pid });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
}

export function withLock(lockFile, fn, opts) {
  const release = acquireLock(lockFile, opts);
  try {
    const r = fn();
    if (r && typeof r.then === 'function') return r.finally(release);
    release();
    return r;
  } catch (e) { release(); throw e; }
}

export async function walk(root, { maxFiles = 5000, maxDepth = 8, ignore = [] } = {}) {
  const out = [];
  const skip = new Set(['.git', 'node_modules', 'vendor', '.bootstrap', 'dist', 'build', '.venv', 'venv', '__pycache__', 'target', '.next', ...ignore]);
  async function rec(dir, depth) {
    if (out.length >= maxFiles || depth > maxDepth) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (out.length >= maxFiles) return;
      const p = join(dir, ent.name);
      if (ent.isDirectory()) { if (!skip.has(ent.name)) await rec(p, depth + 1); }
      else if (ent.isFile()) out.push(p);
    }
  }
  await rec(root, 0);
  return out;
}
