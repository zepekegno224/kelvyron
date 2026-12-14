// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Local store of the web UI authentication (in-process approver mode): passkey public keys, the
// optional TOTP secret, the one-time enrollment code (hashed) and the session revocation epoch.
//
// <BOOTSTRAP_HOME>/web/credentials.json, mode 0600, directory 0700 owned by the user, never a link,
// read with the bounded regular-file reader and changed under a cross-process lock. Sandboxed
// agents cannot see BOOTSTRAP_HOME.
//
// Seal (cycle 2.16). The passkey public keys and the TOTP secret are covered by an HMAC whose key is
// derived from the approver passphrase (scrypt, salt in the store). The key is never written to
// disk: the serve process learns it when the human types the passphrase (enrollment, or the first
// passkey sign-in after a start) and keeps it in memory. Adding a passkey, or a TOTP secret, to the
// file without the passphrase breaks the seal and every passkey is refused. Limits, documented in
// docs/security.md: a process running as the same user that captures the passphrase (terminal,
// browser, process memory) or replaces the passphrase hash and re-seals with its own passphrase
// still wins; the second is visible because the human's own passphrase stops working. Rolling the
// whole file back to an earlier sealed copy is not detected. The approval daemon mode keeps the
// passkey public keys in the daemon's own home instead, out of reach of the user account.
import { mkdirSync, lstatSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import { globalHome } from '../core/paths.mjs';
import { atomicWriteJson, readRegularFile, withLock } from '../core/util/fs.mjs';
import { canonical } from '../core/util/ids.mjs';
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

// ------------------------------------------------------------------ seal (integrity of the passkey list)

const SEAL_SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SEAL_DOMAIN = 'bootstrap-web-store-seal/1';

/** What the seal covers: every field that grants sign-in. Counters and timestamps of use are not covered. */
export function sealedContent(s) {
  return canonical({
    v: 1, userHandle: String(s.userHandle ?? ''),
    credentials: (s.credentials ?? []).map((c) => ({ id: c.id, alg: c.alg, publicKeyJwk: c.publicKeyJwk, label: c.label, createdAt: c.createdAt, aaguid: c.aaguid ?? null, backupEligible: c.backupEligible === true })),
    totp: s.totp?.secret ?? null,
  });
}
/** The seal key (32 bytes) for a passphrase and the store salt. Never stored. */
export function deriveSealKey(passphrase, saltHex) {
  if (typeof passphrase !== 'string' || !/^[0-9a-f]{32}$/.test(String(saltHex))) throw new BootstrapError('INTEGRITY', 'the web credential store seal is malformed; refused');
  return scryptSync(`${SEAL_DOMAIN}\u0000${passphrase.normalize('NFKC')}`, Buffer.from(saltHex, 'hex'), 32, SEAL_SCRYPT);
}
const macOf = (s, key) => createHmac('sha256', key).update(sealedContent(s)).digest();
const needsSeal = (s) => (s.credentials?.length ?? 0) > 0 || Boolean(s.totp?.secret);

/**
 * Integrity of the store: EMPTY (nothing that grants sign-in), UNSEALED (passkeys or TOTP but no seal:
 * a store from before cycle 2.16, or a seal removed by someone), LOCKED (sealed, key not known in this
 * process), VALID or TAMPERED.
 */
export function storeIntegrity(s, key = null) {
  if (!s.seal) return needsSeal(s) ? 'UNSEALED' : 'EMPTY';
  const seal = s.seal;
  if (!seal || seal.v !== 1 || !/^[0-9a-f]{32}$/.test(String(seal.salt)) || !/^[0-9a-f]{64}$/.test(String(seal.mac))) return 'TAMPERED';
  if (!key) return 'LOCKED';
  return timingSafeEqual(macOf(s, key), Buffer.from(seal.mac, 'hex')) ? 'VALID' : 'TAMPERED';
}
/** Seals s in place with the passphrase (new salt when none). Returns the seal key. */
export function sealStore(s, passphrase, { newSalt = false } = {}) {
  const salt = !newSalt && s.seal && /^[0-9a-f]{32}$/.test(String(s.seal.salt)) ? s.seal.salt : randomBytes(16).toString('hex');
  const key = deriveSealKey(passphrase, salt);
  s.seal = { v: 1, salt, mac: macOf(s, key).toString('hex') };
  return key;
}
/** Seal key for passphrase when it opens the current seal, else null (also null when not sealed). */
export function openSeal(s, passphrase) {
  if (!s.seal || !/^[0-9a-f]{32}$/.test(String(s.seal.salt))) return null;
  const key = deriveSealKey(passphrase, s.seal.salt);
  return storeIntegrity(s, key) === 'VALID' ? key : null;
}
/** Error for a store that cannot be used to verify a passkey (or TOTP) right now. */
export function sealError(state) {
  if (state === 'LOCKED') return new BootstrapError('LOCKED', 'The passkey store is locked since the server started: sign in again with a passkey and your approver passphrase to unlock it.');
  if (state === 'UNSEALED') return new BootstrapError('INTEGRITY', 'The passkey store is not sealed (created before cycle 2.16, or its seal was removed). Review the passkeys with "bootstrap web credentials list", then run "bootstrap web credentials seal" in your terminal.');
  return new BootstrapError('INTEGRITY', 'The passkey store fails its seal check: a passkey or the TOTP secret was added or changed without the approver passphrase. Every passkey is refused. Review "bootstrap web credentials list", revoke what you do not recognise, then run "bootstrap web credentials seal".');
}

/**
 * Changes the sealed part of the store from a human terminal command that verified the passphrase:
 * fn(s) edits it, then the store is sealed again. Refused when the current seal does not open with
 * this passphrase (a tampered store is re-sealed only by "bootstrap web credentials seal", after
 * review), unless allowBroken is set (revocation: removing a passkey never needs a valid seal).
 */
export function mutateSealed(env, passphrase, fn, { allowBroken = false } = {}) {
  return mutateWebStore(env, (s) => {
    const state = s.seal ? (openSeal(s, passphrase) ? 'VALID' : 'TAMPERED') : storeIntegrity(s);
    if (!['VALID', 'EMPTY'].includes(state) && !allowBroken) throw sealError(state);
    const out = fn(s);
    if (['VALID', 'EMPTY'].includes(state)) { if (needsSeal(s)) sealStore(s, passphrase); else delete s.seal; }
    return { out, state };
  });
}

/**
 * Moves the seal from the old passphrase to the new one (approval passphrase change). Returns
 * 'resealed', 'EMPTY' (nothing sealed) or the state that prevented it (UNSEALED, TAMPERED).
 */
export function resealWebStore(env, oldPassphrase, newPassphrase) {
  try {
    return mutateWebStore(env, (s) => {
      if (!s.seal) { const st = storeIntegrity(s); return st; }
      if (typeof oldPassphrase !== 'string' || !openSeal(s, oldPassphrase)) return 'TAMPERED';
      sealStore(s, newPassphrase, { newSalt: true });
      return 'resealed';
    });
  } catch { return 'TAMPERED'; }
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
