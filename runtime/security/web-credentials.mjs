// Local store of the web UI authentication (in-process approver mode): passkey public keys, the
// optional TOTP secret, the one-time enrollment code (hashed) and the session revocation epoch.
//
// <BOOTSTRAP_HOME>/web/credentials.json, mode 0600, directory 0700 owned by the user, never a link,
// read with the bounded regular-file reader and changed under a cross-process lock. Sandboxed
// agents cannot see BOOTSTRAP_HOME. A process running unconfined as the same user (AGENT_FIRST)
// can edit this file, add its own public key and sign in: the same residual as the in-process
// passphrase hash and signing keys (docs/security.md). The approval daemon mode keeps the passkey
// public keys in the daemon's own home instead, out of reach of the user account.
import { mkdirSync, lstatSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { globalHome } from '../core/paths.mjs';
import { atomicWriteJson, readRegularFile, withLock } from '../core/util/fs.mjs';
import { BootstrapError } from '../core/util/errors.mjs';

export const WEB_LIMITS = Object.freeze({ maxCredentials: 10, enrollTtlMin: 10, enrollMaxTtlMin: 60, enrollMaxAttempts: 5, labelChars: 64 });
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I

export const webDir = (env = process.env) => join(globalHome(env), 'web');
const fileOf = (env) => join(webDir(env), 'credentials.json');
const lockOf = (env) => join(webDir(env), '.credentials.lock');
const empty = () => ({ version: 1, credentials: [], totp: null, enrollment: null, sessionEpoch: 0, userHandle: randomBytes(16).toString('base64url') });

function ensureWebDir(env) {
  const dir = webDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new BootstrapError('INTEGRITY', 'the web credential directory is not a plain directory; refused');
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new BootstrapError('INTEGRITY', 'the web credential directory is owned by another user; refused');
  if (st.mode & 0o077) chmodSync(dir, 0o700);
  return dir;
}

export function readWebStore(env = process.env) {
  const r = readRegularFile(fileOf(env), { maxBytes: 256 * 1024, noFollow: true });
  if (r.missing) return empty();
  if (!r.buf) throw new BootstrapError('INTEGRITY', 'the web credential store is not a readable regular file; refused');
  let j; try { j = JSON.parse(r.buf.toString('utf8')); } catch { throw new BootstrapError('INTEGRITY', 'the web credential store is not valid JSON; refused'); }
  if (!j || j.version !== 1 || !Array.isArray(j.credentials)) throw new BootstrapError('INTEGRITY', 'the web credential store has an unknown format; refused');
  return { ...empty(), ...j };
}

/** Read-modify-write under a cross-process lock. fn may return a value. */
export function mutateWebStore(env, fn) {
  ensureWebDir(env);
  return withLock(lockOf(env), () => {
    const s = readWebStore(env);
    const out = fn(s);
    atomicWriteJson(fileOf(env), s, 0o600);
    chmodSync(fileOf(env), 0o600);
    return out;
  }, { timeoutMs: 5000 });
}

export const publicCredential = (c) => ({ id: c.id, label: c.label, alg: c.alg, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt ?? null, signCount: c.signCount ?? 0, backupEligible: c.backupEligible === true });

export function cleanLabel(label) {
  const s = String(label ?? '').trim().slice(0, WEB_LIMITS.labelChars);
  return /^[\p{L}\p{N} ._()-]{1,64}$/u.test(s) ? s : 'passkey';
}

// ------------------------------------------------------------------ enrollment code

const hashCode = (code) => createHash('sha256').update(`bootstrap-web-enroll\u0000${normalizeCode(code)}`).digest();
export const normalizeCode = (c) => String(c ?? '').toUpperCase().replace(/[\s-]/g, '');

/** Creates (replacing any previous one) a one-time enrollment code. Returns the code to print once. */
export function createEnrollmentCode(env, { ttlMinutes = WEB_LIMITS.enrollTtlMin, now = Date.now() } = {}) {
  if (!(Number.isInteger(ttlMinutes) && ttlMinutes >= 1 && ttlMinutes <= WEB_LIMITS.enrollMaxTtlMin)) throw new BootstrapError('USAGE', `--ttl must be 1 to ${WEB_LIMITS.enrollMaxTtlMin} minutes`);
  const bytes = randomBytes(20);
  const raw = [...bytes].map((b) => ALPH[b & 31]).join(''); // 20 symbols x 5 bits = 100 bits
  const code = raw.match(/.{5}/g).join('-');
  const expiresAt = new Date(now + ttlMinutes * 60000).toISOString();
  mutateWebStore(env, (s) => { s.enrollment = { codeHash: hashCode(code).toString('hex'), expiresAt, attempts: 0 }; });
  return { code, expiresAt };
}

/**
 * Checks an enrollment code. A wrong code counts an attempt; after WEB_LIMITS.enrollMaxAttempts the
 * code is burned. consume: true removes it on success (one-time).
 */
export function checkEnrollmentCode(env, code, { consume = false, now = Date.now() } = {}) {
  return mutateWebStore(env, (s) => {
    const e = s.enrollment;
    if (!e) return { ok: false, reason: 'no enrollment code is active: run "bootstrap web enroll" in your terminal' };
    if (Date.parse(e.expiresAt) <= now) { s.enrollment = null; return { ok: false, reason: 'the enrollment code expired: run "bootstrap web enroll" again' }; }
    const good = typeof code === 'string' && code.length <= 64 && timingSafeEqual(hashCode(code), Buffer.from(e.codeHash, 'hex'));
    if (!good) {
      e.attempts = (e.attempts ?? 0) + 1;
      if (e.attempts >= WEB_LIMITS.enrollMaxAttempts) { s.enrollment = null; return { ok: false, reason: 'wrong enrollment code; the code is now burned: run "bootstrap web enroll" again' }; }
      return { ok: false, reason: 'wrong enrollment code' };
    }
    if (consume) s.enrollment = null;
    return { ok: true };
  });
}

export function enrollmentOpen(env, now = Date.now()) {
  try { const e = readWebStore(env).enrollment; return Boolean(e && Date.parse(e.expiresAt) > now); } catch { return false; }
}

export function bumpSessionEpoch(env) { return mutateWebStore(env, (s) => { s.sessionEpoch = (s.sessionEpoch ?? 0) + 1; return s.sessionEpoch; }); }
export function sessionEpoch(env) { try { return readWebStore(env).sessionEpoch ?? 0; } catch { return -1; } }
