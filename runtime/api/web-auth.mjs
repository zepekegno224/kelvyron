// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Human authentication for the web UI served by `kelvyron serve` (docs/security.md, "Web
// authentication and decisions"): server-side sessions, CSRF tokens, login rate limiting and the
// two web authorities that hold the passkey public keys.
//
//   LocalWebAuthority  (security.approver.mode in-process): passkeys in <KELVYRON_HOME>/web,
//                      verified in this process against a store sealed with a key derived from the
//                      approver passphrase (web-credentials.mjs); enrollment checks the in-process
//                      passphrase.
//   DaemonWebAuthority (security.approver.mode = "daemon"): the approval daemon owns the passkeys,
//                      issues every challenge and verifies every assertion itself; a grant or a
//                      revocation of a granted approval is verified inside the daemon's own grant
//                      and revoke operations, so this process never holds a proof the daemon did
//                      not check.
//
// Sessions and the sign-in limiter persist across restarts in
// <KELVYRON_HOME>/web/sessions.json (0600): only SHA-256 hashes of session ids, never an id, with
// an HMAC under <KELVYRON_HOME>/keys/web-session.key; a file that fails the check is ignored.
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { verifyApproverPassphrase, isApproverConfigured } from '../security/approver-secret.mjs';
import { verifyRegistration, verifyAssertion, readAssertionBody, readAttestationBody, WebAuthnError, b64u } from '../security/webauthn.mjs';
import { isBinding, isBatchBinding, isConfigBinding, isObjectiveBinding, isDeliverableBinding, isTaskReviewBinding, bindingChallenge } from '../security/web-binding.mjs';
import { readWebStore, mutateWebStore, publicCredential, cleanLabel, WEB_LIMITS, sessionEpoch, webDir, storeIntegrity, sealStore, openSeal, sealError } from '../security/web-credentials.mjs';
import { loadSigningKey } from '../security/authorization-store.mjs';
import { globalHome } from '../core/paths.mjs';
import { atomicWriteJson, readRegularFile, withLock } from '../core/util/fs.mjs';
import { canonical } from '../core/util/ids.mjs';
import { verifyTotp } from '../security/totp.mjs';
import { KelvyronError } from '../core/util/errors.mjs';

export const SESSION = Object.freeze({
  idleMs: 15 * 60 * 1000, absoluteMs: 8 * 60 * 60 * 1000, maxSessions: 8,
  cookie: 'kelvyron_session', csrfCookie: 'kelvyron_csrf', hostCookie: '__Host-kelvyron_session', hostCsrfCookie: '__Host-kelvyron_csrf',
});
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGES = 64;
const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;

const sha256hex = (s) => createHash('sha256').update(String(s)).digest('hex');

/**
 * Longest Cookie header read. On localhost every port shares the cookie jar, so the cookies of
 * other local apps arrive with ours: a 4 KiB cap made the session cookie unreadable (a sign-in
 * that led back to the sign-in page). The server bounds every request's headers at the same size
 * (LIMITS.maxHeaderBytes in server.mjs, answered with 431), so this only guards direct callers.
 */
export const MAX_COOKIE_HEADER = 32 * 1024;

/** Cookie header to Map(name -> [values]); duplicates are kept so callers can refuse them. */
export function parseCookies(header) {
  const out = new Map();
  if (typeof header !== 'string' || header.length > MAX_COOKIE_HEADER) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim(); const v = part.slice(i + 1).trim();
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(v);
  }
  return out;
}

// ------------------------------------------------------------------ persistence

const SESSIONS_FILE = 'sessions.json';
const SESSION_FIELDS = ['hash', 'principal', 'method', 'credentialId', 'createdAt', 'lastSeenAt', 'epoch'];

/**
 * <KELVYRON_HOME>/web/sessions.json: { version, sessions: [hashed records], limiter, mac }. The MAC
 * key is <KELVYRON_HOME>/keys/web-session.key (0600). It detects a damaged or edited file and keeps
 * out anyone who cannot read the key; a process running as the same user can read the key (see
 * docs/security.md: a forged session still needs a passkey assertion for every decision or provider
 * change, so it adds nothing to what that process can already do as the user).
 */
export class WebStatePersistence {
  constructor({ env = process.env, log = () => {} } = {}) {
    this.env = env; this.log = log;
    this.dir = webDir(env);
    this.file = join(this.dir, SESSIONS_FILE);
    this.key = loadSigningKey(globalHome(env), 'web-session');
    this.state = { sessions: [], limiter: null };
    this.rejected = false;
  }
  #mac(body) { return createHmac('sha256', this.key).update(canonical(body)).digest('hex'); }
  load() {
    const r = readRegularFile(this.file, { maxBytes: 256 * 1024, noFollow: true });
    if (r.missing) return this.state;
    let j = null;
    try { j = r.buf ? JSON.parse(r.buf.toString('utf8')) : null; } catch { j = null; }
    const body = j && typeof j === 'object' ? { version: j.version, sessions: j.sessions, limiter: j.limiter ?? null } : null;
    const good = body && body.version === 1 && Array.isArray(body.sessions) && typeof j.mac === 'string' && /^[0-9a-f]{64}$/.test(j.mac)
      && timingSafeEqual(Buffer.from(this.#mac(body), 'hex'), Buffer.from(j.mac, 'hex'));
    if (!good) {
      this.rejected = true;
      this.log('web sessions file failed its integrity check: ignored, every web session ended');
      return this.state;
    }
    const sessions = body.sessions.filter((x) => x && typeof x === 'object' && /^[0-9a-f]{64}$/.test(String(x.hash)) && Number.isFinite(x.createdAt) && Number.isFinite(x.lastSeenAt))
      .map((x) => Object.fromEntries(SESSION_FIELDS.map((k) => [k, x[k] ?? null])));
    this.state = { sessions, limiter: body.limiter && typeof body.limiter === 'object' ? body.limiter : null };
    return this.state;
  }
  save(patch) {
    Object.assign(this.state, patch);
    const body = { version: 1, sessions: this.state.sessions, limiter: this.state.limiter };
    try {
      withLock(join(this.dir, '.sessions.lock'), () => { atomicWriteJson(this.file, { ...body, mac: this.#mac(body) }, 0o600); chmodSync(this.file, 0o600); }, { timeoutMs: 5000 });
    } catch (e) { this.log(`web sessions could not be saved: ${e?.code ?? 'ERROR'}`); }
  }
}

// ------------------------------------------------------------------ sessions

/**
 * Session store. The cookie carries 256 random bits; only their SHA-256 is kept (in memory and, with
 * persistence, in the sessions file). Idle timeout 15 minutes, absolute lifetime 8 hours, a new id at
 * every login (no fixation), logout and server-side revocation (`kelvyron web sessions revoke` bumps
 * an epoch in the web store that every lookup compares). With persistence the sessions, their
 * expiry and the CSRF key survive a restart; without it (tests, enabled: false) they end with it.
 */
export class SessionManager {
  constructor({ clock = () => Date.now(), secure = false, env = process.env, epoch, persistence = null } = {}) {
    this.clock = clock; this.secure = secure === true; this.env = env;
    this.epoch = epoch ?? (() => sessionEpoch(env));
    this.persistence = persistence;
    // The CSRF key is derived from the persistent key so that tokens stay valid across a restart.
    this.key = persistence ? createHmac('sha256', persistence.key).update('kelvyron-web-csrf/1').digest() : randomBytes(32);
    this.sessions = new Map();
    this.savedSeen = new Map();
    if (persistence) {
      const now = this.clock();
      for (const rec of persistence.load().sessions) {
        if (now - rec.lastSeenAt > SESSION.idleMs || now - rec.createdAt > SESSION.absoluteMs) continue;
        this.sessions.set(rec.hash, rec); this.savedSeen.set(rec.hash, rec.lastSeenAt);
      }
      while (this.sessions.size > SESSION.maxSessions) this.sessions.delete(this.sessions.keys().next().value);
    }
  }

  #save() {
    if (!this.persistence) return;
    for (const [h, r] of this.sessions) this.savedSeen.set(h, r.lastSeenAt);
    this.persistence.save({ sessions: [...this.sessions.values()].map((r) => Object.fromEntries(SESSION_FIELDS.map((k) => [k, r[k] ?? null]))) });
  }

  get names() { return this.secure ? { session: SESSION.hostCookie, csrf: SESSION.hostCsrfCookie } : { session: SESSION.cookie, csrf: SESSION.csrfCookie }; }

  create({ principal, method, credentialId = null }) {
    const now = this.clock();
    const raw = randomBytes(32).toString('base64url');
    const rec = { hash: sha256hex(raw), principal, method, credentialId, createdAt: now, lastSeenAt: now, epoch: this.epoch() };
    this.sessions.set(rec.hash, rec);
    while (this.sessions.size > SESSION.maxSessions) this.sessions.delete(this.sessions.keys().next().value);
    this.#save();
    return { raw, rec };
  }

  /** The cookie value of a request, or null. Two session cookies (cookie tossing) count as none. */
  rawFrom(req) {
    const v = parseCookies(req.headers.cookie).get(this.names.session);
    return v && v.length === 1 && SESSION_ID.test(v[0]) ? v[0] : null;
  }

  lookup(raw, { touch = true } = {}) {
    if (typeof raw !== 'string' || !SESSION_ID.test(raw)) return null;
    const rec = this.sessions.get(sha256hex(raw));
    if (!rec) return null;
    const now = this.clock();
    if (now - rec.lastSeenAt > SESSION.idleMs || now - rec.createdAt > SESSION.absoluteMs || rec.epoch !== this.epoch()) {
      this.sessions.delete(rec.hash);
      this.#save();
      return null;
    }
    if (touch) {
      rec.lastSeenAt = now;
      // The idle clock is written at most every 30 seconds: after a restart a session may expire up
      // to 30 seconds early, never late.
      if (this.persistence && now - (this.savedSeen.get(rec.hash) ?? 0) >= 30_000) this.#save();
    }
    return rec;
  }

  destroy(raw) { if (typeof raw === 'string' && this.sessions.delete(sha256hex(raw))) this.#save(); }
  destroyAll() { this.sessions.clear(); this.#save(); }

  /** CSRF token bound to the session id (HMAC under a key derived from the persistent session key). */
  csrf(raw) { return createHmac('sha256', this.key).update(`csrf\u0000${raw}`).digest('base64url'); }

  view(raw, rec, { canDecide = false } = {}) {
    return {
      authenticated: true, principal: rec.principal, kind: 'human', method: rec.method, canDecide,
      createdAt: new Date(rec.createdAt).toISOString(), expiresAt: new Date(rec.createdAt + SESSION.absoluteMs).toISOString(),
      idleExpiresAt: new Date(rec.lastSeenAt + SESSION.idleMs).toISOString(), csrfToken: this.csrf(raw),
    };
  }

  setCookies(raw) {
    const sec = this.secure ? '; Secure' : '';
    const age = Math.floor(SESSION.absoluteMs / 1000);
    return [`${this.names.session}=${raw}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${sec}`, `${this.names.csrf}=${this.csrf(raw)}; Path=/; SameSite=Strict; Max-Age=${age}${sec}`];
  }
  clearCookies() {
    const sec = this.secure ? '; Secure' : '';
    return [`${this.names.session}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${sec}`, `${this.names.csrf}=; Path=/; SameSite=Strict; Max-Age=0${sec}`];
  }
}

// ------------------------------------------------------------------ login rate limiting

export class RateLimitedError extends Error {
  constructor(message, retryAfterS) { super(message); this.code = 'RATE_LIMITED'; this.retryAfter = retryAfterS; }
}

/**
 * One limiter for every pre-session ceremony (enrollment, passkey login, TOTP login). Single local
 * user, so it is global: at most `perMinute` attempts per minute, and `maxFailures` failures within
 * `windowMs` lock every login for `lockMs`. With persistence the state survives a restart (a restart
 * no longer clears a lockout); the passphrase throttle of the approver secret is separate.
 */
export class LoginLimiter {
  constructor({ clock = () => Date.now(), maxFailures = 5, windowMs = 15 * 60 * 1000, lockMs = 15 * 60 * 1000, perMinute = 20, persistence = null } = {}) {
    Object.assign(this, { clock, maxFailures, windowMs, lockMs, perMinute, persistence });
    this.attempts = []; this.failures = []; this.lockedUntil = 0;
    const saved = persistence?.state?.limiter;
    if (saved) {
      const num = (a) => (Array.isArray(a) ? a.filter((t) => Number.isFinite(t)).slice(-64) : []);
      this.attempts = num(saved.attempts); this.failures = num(saved.failures);
      this.lockedUntil = Number.isFinite(saved.lockedUntil) ? Math.min(saved.lockedUntil, this.clock() + lockMs) : 0;
    }
  }
  #save() { this.persistence?.save({ limiter: { attempts: this.attempts, failures: this.failures, lockedUntil: this.lockedUntil } }); }
  check() {
    const now = this.clock();
    if (this.lockedUntil > now) throw new RateLimitedError('Too many failed sign-in attempts; web sign-in is locked for 15 minutes.', Math.ceil((this.lockedUntil - now) / 1000));
    this.attempts = this.attempts.filter((t) => now - t < 60_000);
    if (this.attempts.length >= this.perMinute) throw new RateLimitedError('Too many sign-in attempts; wait a minute.', 60);
    this.attempts.push(now);
    this.#save();
  }
  fail() {
    const now = this.clock();
    this.failures = this.failures.filter((t) => now - t < this.windowMs);
    this.failures.push(now);
    if (this.failures.length >= this.maxFailures) { this.lockedUntil = now + this.lockMs; this.failures = []; }
    this.#save();
  }
  success() { this.failures = []; this.#save(); }
}

// ------------------------------------------------------------------ authorities

class ChallengeStore {
  constructor(clock) { this.clock = clock; this.map = new Map(); }
  issue(purpose) {
    const now = this.clock();
    for (const [n, c] of this.map) if (c.expiresAt <= now) this.map.delete(n);
    while (this.map.size >= MAX_CHALLENGES) this.map.delete(this.map.keys().next().value);
    const nonce = randomBytes(32).toString('base64url');
    this.map.set(nonce, { purpose, expiresAt: now + CHALLENGE_TTL_MS });
    return { nonce, expiresAt: new Date(now + CHALLENGE_TTL_MS).toISOString() };
  }
  /** Single use: removed when presented, whatever the outcome. */
  take(nonce, purpose) {
    const c = typeof nonce === 'string' ? this.map.get(nonce) : undefined;
    if (typeof nonce === 'string') this.map.delete(nonce);
    if (!c || c.purpose !== purpose || c.expiresAt <= this.clock()) throw new WebAuthnError('challenge unknown, expired or already used');
  }
}

function totpCheck(env, code, clock, sealKey) {
  return mutateWebStore(env, (s) => {
    if (!s.totp?.secret) return false;
    // In-process mode the TOTP secret is covered by the seal; daemon mode passes no key (the TOTP
    // secret stays in the user's store there, documented residual).
    if (sealKey !== undefined) { const state = storeIntegrity(s, sealKey); if (state !== 'VALID') throw sealError(state); }
    const ctr = verifyTotp(s.totp.secret, code, { nowMs: clock(), lastCounter: s.totp.lastCounter ?? -1 });
    if (ctr === null) return false;
    s.totp.lastCounter = ctr; // a code is accepted once
    return true;
  });
}

export class LocalWebAuthority {
  constructor({ env = process.env, rpId, origins, clock = () => Date.now(), log = () => {} }) {
    Object.assign(this, { env, rpId, origins, clock, log });
    this.mode = 'in-process';
    this.challenges = new ChallengeStore(clock);
    this.sealKey = null; // in memory only: learned from the approver passphrase, never written
  }
  config() { return { rpId: this.rpId, origins: this.origins }; }
  passphraseConfigured() { try { return isApproverConfigured(this.env); } catch { return false; } }
  challenge(purpose) { return { ...this.challenges.issue(purpose), rpId: this.rpId }; }
  credentials() { return readWebStore(this.env).credentials.map(publicCredential); }
  userHandle() { return readWebStore(this.env).userHandle; }
  /** EMPTY, UNSEALED, LOCKED, VALID or TAMPERED (web-credentials.mjs storeIntegrity). */
  integrity() { try { return storeIntegrity(readWebStore(this.env), this.sealKey); } catch { return 'TAMPERED'; } }
  /** Checks the approver passphrase and, when the store is sealed, opens the seal with it (kept in memory). */
  verifyPassphrase(passphrase) {
    verifyApproverPassphrase(this.env, passphrase);
    const s = readWebStore(this.env);
    if (s.seal) {
      const key = openSeal(s, passphrase);
      if (!key) { this.sealKey = null; this.log('web passkey store fails its seal check with the approver passphrase'); throw sealError('TAMPERED'); }
      this.sealKey = key;
    }
    return true;
  }
  totpEnabled() { try { return Boolean(readWebStore(this.env).totp?.secret); } catch { return false; } }
  verifyTotp(code) { return totpCheck(this.env, code, this.clock, this.sealKey); }

  register({ passphrase, nonce, credential, label }) {
    this.challenges.take(nonce, 'register');
    verifyApproverPassphrase(this.env, passphrase);
    const body = readAttestationBody(credential);
    const reg = verifyRegistration({ credentialId: body.id, clientDataJSON: body.clientDataJSON, attestationObject: body.attestationObject, challenge: nonce, origins: this.origins, rpId: this.rpId });
    return mutateWebStore(this.env, (s) => {
      // A new passkey is added only to a store whose seal opens with this passphrase (or to an empty
      // one); the store is then sealed again with the passphrase.
      if (s.seal) { if (!openSeal(s, passphrase)) throw sealError('TAMPERED'); } else if (storeIntegrity(s) === 'UNSEALED') throw sealError('UNSEALED');
      if (s.credentials.length >= WEB_LIMITS.maxCredentials) throw new KelvyronError('CONFLICT', `At most ${WEB_LIMITS.maxCredentials} passkeys; revoke one first (kelvyron web credentials revoke ID)`);
      if (s.credentials.some((c) => c.id === reg.credentialId)) throw new KelvyronError('CONFLICT', 'This passkey is already enrolled');
      const rec = { id: reg.credentialId, label: cleanLabel(label), alg: reg.alg, publicKeyJwk: reg.publicKeyJwk, signCount: reg.signCount, aaguid: reg.aaguid, backupEligible: reg.backupEligible, createdAt: new Date(this.clock()).toISOString(), lastUsedAt: null };
      s.credentials.push(rec);
      this.sealKey = sealStore(s, passphrase);
      return publicCredential(rec);
    });
  }

  /** purpose 'login' (challenge = nonce), 'decision', 'batch', 'objective', 'config', 'deliverable' or 'task-review' (challenge = SHA-256 of the binding). */
  assert({ purpose, nonce, binding, credential }) {
    this.challenges.take(nonce, purpose);
    let challenge = nonce;
    if (purpose === 'decision' || purpose === 'config' || purpose === 'batch' || purpose === 'objective' || purpose === 'deliverable' || purpose === 'task-review') {
      const shaped = purpose === 'decision' ? isBinding(binding) : purpose === 'batch' ? isBatchBinding(binding) : purpose === 'objective' ? isObjectiveBinding(binding) : purpose === 'deliverable' ? isDeliverableBinding(binding) : purpose === 'task-review' ? isTaskReviewBinding(binding) : isConfigBinding(binding);
      if (!shaped || binding.nonce !== nonce || binding.rpId !== this.rpId || !(Date.parse(binding.notAfter) > this.clock())) throw new WebAuthnError(`${purpose} binding is invalid or expired`);
      challenge = bindingChallenge(binding);
    }
    const a = readAssertionBody(credential);
    return mutateWebStore(this.env, (s) => {
      // Only a passkey from a store whose seal verifies is accepted.
      const state = storeIntegrity(s, this.sealKey);
      if (state !== 'VALID') { if (state === 'TAMPERED') this.log('web passkey store fails its seal check: passkeys refused'); throw sealError(state); }
      const c = s.credentials.find((x) => x.id === a.id);
      if (!c) throw new WebAuthnError('unknown credential');
      const r = verifyAssertion({ credential: c, clientDataJSON: a.clientDataJSON, authenticatorData: a.authenticatorData, signature: a.signature, challenge, origins: this.origins, rpId: this.rpId });
      c.signCount = r.signCount; c.lastUsedAt = new Date(this.clock()).toISOString();
      return { credentialId: c.id, label: c.label };
    });
  }
}

export class DaemonWebAuthority {
  constructor({ remote, env = process.env, clock = () => Date.now() }) {
    Object.assign(this, { remote, env, clock });
    this.mode = 'daemon';
    this.cached = null;
  }
  // rpId and origins are the daemon's (it verifies); fetched once, then cached.
  config() { if (!this.cached) this.cached = this.remote.webauthnConfig(); return this.cached; }
  get rpId() { return this.config().rpId; }
  get origins() { return this.config().origins; }
  passphraseConfigured() { return true; }
  integrity() { return 'DAEMON'; }
  challenge(purpose) { return this.remote.webauthnChallenge(purpose); }
  credentials() { return this.remote.webauthnCredentials(); }
  userHandle() { return readWebStore(this.env).userHandle; }
  verifyPassphrase(passphrase) { return this.remote.authenticate(passphrase); }
  totpEnabled() { try { return Boolean(readWebStore(this.env).totp?.secret); } catch { return false; } }
  verifyTotp(code) { return totpCheck(this.env, code, this.clock); }
  register({ passphrase, nonce, credential, label }) {
    const body = readAttestationBody(credential);
    return this.remote.webauthnRegister({ passphrase, nonce, credential: body, label: cleanLabel(label) });
  }
  assert({ purpose, nonce, binding, credential }) {
    return this.remote.webauthnAssert({ purpose, nonce, binding, assertion: readAssertionBody(credential) });
  }
}

export const randomHandle = () => b64u(randomBytes(16));
