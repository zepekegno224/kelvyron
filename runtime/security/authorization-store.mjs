// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Persistent approval store. Every record is HMAC-signed with a key kept in the user's global
// Bootstrap home (mode 0600), outside the project, so edits to the project file by a process that
// cannot read that key are detected. This protects integrity; it does NOT prove human identity.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, chmodSync, readdirSync, openSync, closeSync, fstatSync, fchmodSync, lstatSync, constants as fsConstants , linkSync, unlinkSync } from 'node:fs';
import { join , dirname, basename } from 'node:path';
import { atomicWrite, atomicWriteJson, readJson, withLock, ensureDir } from '../core/util/fs.mjs';
import { canonical } from '../core/util/ids.mjs';
import { BootstrapError } from '../core/util/errors.mjs';

// A missing key is created only when no data signed with a previous key exists (audit N-08):
// otherwise it fails closed instead of silently restarting trust. `signedData` returns true when
// such data exists. Recovery (restore the key, or archive the signed data) is an explicit human step.
const uid = typeof process.getuid === 'function' ? process.getuid() : null;
function repairMode(path, mode, kind) {
  let fd;
  try { fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK | (kind === 'dir' ? fsConstants.O_DIRECTORY : 0)); } catch { return; }
  try {
    const st = fstatSync(fd);
    if (kind === 'file' && (!st.isFile() || st.nlink !== 1)) return; // hard-linked elsewhere: not ours to change
    if (uid !== null && st.uid !== uid) return;
    if ((st.mode & 0o777) !== mode) fchmodSync(fd, mode);
  } catch { /* best effort */ } finally { closeSync(fd); }
}
// The signing key must be a private regular file of this user: no symbolic link, no extra hard
// link, no foreign owner, no group or other access (audit A45-03). Anything else fails closed.
export function readKeyFile(keyFile) {
  let fd;
  try { fd = openSync(keyFile, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK); } catch (e) {
    throw new BootstrapError('INTEGRITY', `the signing key ${keyFile} cannot be opened safely (${e.code}); it must be a regular file, not a symbolic link`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || (uid !== null && st.uid !== uid) || (st.mode & 0o077) || st.size > 4096) {
      throw new BootstrapError('INTEGRITY', `the signing key ${keyFile} is not a private regular file of this user (single link, mode 0600); it is not used`);
    }
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

// keys/ must be a real directory: a symbolic link there would redirect key creation, permission
// repair and key reads to another place (audit A46-04, O_NOFOLLOW only covers the last component).
export function assertKeysDir(home) {
  let st; try { st = lstatSync(join(home, 'keys')); } catch { return; }
  if (!st.isDirectory() || (uid !== null && st.uid !== uid)) throw new BootstrapError('INTEGRITY', `${join(home, 'keys')} is not a directory owned by this user (symbolic link or foreign owner); keys are not used`);
}

// A key being created by another process is linked under its name a moment before its temp name is
// removed (two links): wait briefly for that to settle before judging the file.
// A creator killed between link and unlink leaves its temp name as a second link to the key (audit
// A47-07). Such a temp is removed when its process is gone and it is the very same file as the key.
function sweepDeadKeyTemps(keyFile) {
  let key; try { key = lstatSync(keyFile); } catch { return; }
  if (key.nlink === 1 || !existsSync('/proc/self/stat')) return;
  const dir = dirname(keyFile); const prefix = `${basename(keyFile)}.`;
  let names; try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (!n.startsWith(prefix) || !n.endsWith('.new')) continue;
    const pid = Number(n.slice(prefix.length).split('.')[0]);
    if (!Number.isInteger(pid) || pid <= 0 || existsSync(`/proc/${pid}`)) continue;
    try { const st = lstatSync(join(dir, n)); if (st.isFile() && st.ino === key.ino && st.dev === key.dev) unlinkSync(join(dir, n)); } catch { /* raced */ }
  }
}
function readKeyFileSettled(keyFile) {
  sweepDeadKeyTemps(keyFile);
  const deadline = Date.now() + 2000;
  for (;;) {
    try { return readKeyFile(keyFile); } catch (e) {
      if (Date.now() > deadline || e.code !== 'INTEGRITY') throw e;
      let st; try { st = lstatSync(keyFile); } catch { throw e; }
      if (!st.isFile() || st.nlink === 1) throw e; // a settled file with a real problem: refuse now
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

export function loadSigningKey(home, name = 'approval', { signedData = () => false } = {}) {
  const keyFile = join(home, 'keys', `${name}.key`);
  assertKeysDir(home);
  // Private directories and key files are repaired on every load (A43-05, A44-04) WITHOUT following
  // symbolic links and only when owned by this user (audit A45-03): each path is opened with
  // O_NOFOLLOW and changed through its descriptor, so a planted link cannot redirect the chmod.
  for (const d of [home, join(home, 'keys'), join(home, 'projects')]) repairMode(d, 0o700, 'dir');
  try { for (const f of readdirSync(join(home, 'keys'))) repairMode(join(home, 'keys', f), 0o600, 'file'); } catch { /* no keys dir */ }
  if (!existsSync(keyFile)) {
    if (signedData()) throw new BootstrapError('INTEGRITY', `the ${name} signing key (${keyFile}) is missing while data signed with it exists; Bootstrap will not create a new key silently. Restore the key from a backup, or move the signed data aside explicitly to start a new trust history.`);
    ensureDir(join(home, 'keys'));
    try { chmodSync(join(home, 'keys'), 0o700); } catch { /* best effort (A42-10) */ }
    // Exclusive creation (temp file + link): when several processes start on a new home, exactly
    // one key is created and every process uses it. A rename would let a later creator replace a
    // key that others already read, giving processes different keys.
    const tmp = `${keyFile}.${process.pid}.${randomBytes(6).toString('hex')}.new`;
    atomicWrite(tmp, randomBytes(32).toString('hex'), 0o600);
    try { linkSync(tmp, keyFile); } catch (e) { if (e.code !== 'EEXIST') { try { unlinkSync(tmp); } catch { /* gone */ } throw e; } }
    try { unlinkSync(tmp); } catch { /* gone */ }
  }
  return Buffer.from(readKeyFileSettled(keyFile).trim(), 'hex');
}

export class AuthorizationStore {
  constructor(file, key) { this.file = file; this.key = key; this.lock = `${file}.lock`; }

  sign(record) {
    const { signature, ...body } = record;
    return createHmac('sha256', this.key).update(canonical(body)).digest('hex');
  }
  verifyRecord(record) {
    if (!record?.signature) return false;
    const a = Buffer.from(this.sign(record), 'hex');
    const b = Buffer.from(String(record.signature), 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }
  load() {
    const data = readJson(this.file, { version: 1, records: [] });
    return data;
  }
  all() {
    return this.load().records.map((r) => ({ ...r, integrity: this.verifyRecord(r) ? 'VALID' : 'TAMPERED' }));
  }
  get(id) {
    const r = this.load().records.find((x) => x.id === id);
    if (!r) throw new BootstrapError('NOT_FOUND', `Approval ${id} not found`);
    return { ...r, integrity: this.verifyRecord(r) ? 'VALID' : 'TAMPERED' };
  }
  mutate(fn) {
    return withLock(this.lock, () => {
      const data = this.load();
      for (const r of data.records) {
        if (!this.verifyRecord(r)) throw new BootstrapError('INTEGRITY', `Approval record ${r.id} failed signature verification; store may have been tampered with`);
      }
      const result = fn(data.records);
      data.records = data.records.map((r) => ({ ...r, signature: this.sign(r) }));
      atomicWriteJson(this.file, data, 0o600);
      return result;
    });
  }
}
