// Human authentication for the web UI served by `bootstrap serve` (docs/security.md, "Web
// authentication and decisions"): server-side sessions, CSRF tokens, login rate limiting and the
// two web authorities that hold the passkey public keys.
//
//   LocalWebAuthority  (security.approver.mode in-process): passkeys in <BOOTSTRAP_HOME>/web,
//                      verified in this process; enrollment checks the in-process passphrase.
//   DaemonWebAuthority (security.approver.mode = "daemon"): the approval daemon owns the passkeys,
//                      issues every challenge and verifies every assertion itself; a grant or a
//                      revocation of a granted approval is verified inside the daemon's own grant
//                      and revoke operations, so this process never holds a proof the daemon did
//                      not check.
import { randomBytes, createHash, createHmac } from 'node:crypto';
import { verifyApproverPassphrase, isApproverConfigured } from '../security/approver-secret.mjs';
import { verifyRegistration, verifyAssertion, readAssertionBody, readAttestationBody, WebAuthnError, b64u } from '../security/webauthn.mjs';
import { isBinding, isConfigBinding, bindingChallenge } from '../security/web-binding.mjs';
import { readWebStore, mutateWebStore, publicCredential, cleanLabel, WEB_LIMITS, sessionEpoch } from '../security/web-credentials.mjs';
import { verifyTotp } from '../security/totp.mjs';
import { BootstrapError } from '../core/util/errors.mjs';

export const SESSION = Object.freeze({
  idleMs: 15 * 60 * 1000, absoluteMs: 8 * 60 * 60 * 1000, maxSessions: 8,
  cookie: 'bootstrap_session', csrfCookie: 'bootstrap_csrf', hostCookie: '__Host-bootstrap_session', hostCsrfCookie: '__Host-bootstrap_csrf',
});
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGES = 64;
const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;

const sha256hex = (s) => createHash('sha256').update(String(s)).digest('hex');

/** Cookie header to Map(name -> [values]); duplicates are kept so callers can refuse them. */
export function parseCookies(header) {
  const out = new Map();
  if (typeof header !== 'string' || header.length > 4096) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim(); const v = part.slice(i + 1).trim();
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(v);
  }
  return out;
}

// ------------------------------------------------------------------ sessions

/**
 * In-memory session store (sessions end when the server stops). The cookie carries 256 random bits;
 * only their SHA-256 is kept. Idle timeout 15 minutes, absolute lifetime 8 hours, a new id at every
 * login (no fixation), logout and server-side revocation (`bootstrap web sessions revoke` bumps an
 * epoch in the web store that every lookup compares).
 */
export class SessionManager {
  constructor({ clock = () => Date.now(), secure = false, env = process.env, epoch } = {}) {
    this.clock = clock; this.secure = secure === true; this.env = env;
    this.epoch = epoch ?? (() => sessionEpoch(env));
    this.key = randomBytes(32);
    this.sessions = new Map();
  }

  get names() { return this.secure ? { session: SESSION.hostCookie, csrf: SESSION.hostCsrfCookie } : { session: SESSION.cookie, csrf: SESSION.csrfCookie }; }

  create({ principal, method, credentialId = null }) {
    const now = this.clock();
    const raw = randomBytes(32).toString('base64url');
    const rec = { hash: sha256hex(raw), principal, method, credentialId, createdAt: now, lastSeenAt: now, epoch: this.epoch() };
    this.sessions.set(rec.hash, rec);
    while (this.sessions.size > SESSION.maxSessions) this.sessions.delete(this.sessions.keys().next().value);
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
      return null;
    }
    if (touch) rec.lastSeenAt = now;
    return rec;
  }

  destroy(raw) { if (typeof raw === 'string') this.sessions.delete(sha256hex(raw)); }
  destroyAll() { this.sessions.clear(); }

  /** CSRF token bound to the session id (HMAC under a per-process key). */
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
 * `windowMs` lock every login for `lockMs`. State is in memory (a restart clears it; the passphrase
 * throttle of the approver secret is persistent and independent).
 */
export class LoginLimiter {
  constructor({ clock = () => Date.now(), maxFailures = 5, windowMs = 15 * 60 * 1000, lockMs = 15 * 60 * 1000, perMinute = 20 } = {}) {
    Object.assign(this, { clock, maxFailures, windowMs, lockMs, perMinute });
    this.attempts = []; this.failures = []; this.lockedUntil = 0;
  }
  check() {
    const now = this.clock();
    if (this.lockedUntil > now) throw new RateLimitedError('Too many failed sign-in attempts; web sign-in is locked for 15 minutes.', Math.ceil((this.lockedUntil - now) / 1000));
    this.attempts = this.attempts.filter((t) => now - t < 60_000);
    if (this.attempts.length >= this.perMinute) throw new RateLimitedError('Too many sign-in attempts; wait a minute.', 60);
    this.attempts.push(now);
  }
  fail() {
    const now = this.clock();
    this.failures = this.failures.filter((t) => now - t < this.windowMs);
    this.failures.push(now);
    if (this.failures.length >= this.maxFailures) { this.lockedUntil = now + this.lockMs; this.failures = []; }
  }
  success() { this.failures = []; }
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

function totpCheck(env, code, clock) {
  return mutateWebStore(env, (s) => {
    if (!s.totp?.secret) return false;
    const ctr = verifyTotp(s.totp.secret, code, { nowMs: clock(), lastCounter: s.totp.lastCounter ?? -1 });
    if (ctr === null) return false;
    s.totp.lastCounter = ctr; // a code is accepted once
    return true;
  });
}

export class LocalWebAuthority {
  constructor({ env = process.env, rpId, origins, clock = () => Date.now() }) {
    Object.assign(this, { env, rpId, origins, clock });
    this.mode = 'in-process';
    this.challenges = new ChallengeStore(clock);
  }
  config() { return { rpId: this.rpId, origins: this.origins }; }
  passphraseConfigured() { try { return isApproverConfigured(this.env); } catch { return false; } }
  challenge(purpose) { return { ...this.challenges.issue(purpose), rpId: this.rpId }; }
  credentials() { return readWebStore(this.env).credentials.map(publicCredential); }
  userHandle() { return readWebStore(this.env).userHandle; }
  verifyPassphrase(passphrase) { return verifyApproverPassphrase(this.env, passphrase); }
  totpEnabled() { try { return Boolean(readWebStore(this.env).totp?.secret); } catch { return false; } }
  verifyTotp(code) { return totpCheck(this.env, code, this.clock); }

  register({ passphrase, nonce, credential, label }) {
    this.challenges.take(nonce, 'register');
    this.verifyPassphrase(passphrase);
    const body = readAttestationBody(credential);
    const reg = verifyRegistration({ credentialId: body.id, clientDataJSON: body.clientDataJSON, attestationObject: body.attestationObject, challenge: nonce, origins: this.origins, rpId: this.rpId });
    return mutateWebStore(this.env, (s) => {
      if (s.credentials.length >= WEB_LIMITS.maxCredentials) throw new BootstrapError('CONFLICT', `At most ${WEB_LIMITS.maxCredentials} passkeys; revoke one first (bootstrap web credentials revoke ID)`);
      if (s.credentials.some((c) => c.id === reg.credentialId)) throw new BootstrapError('CONFLICT', 'This passkey is already enrolled');
      const rec = { id: reg.credentialId, label: cleanLabel(label), alg: reg.alg, publicKeyJwk: reg.publicKeyJwk, signCount: reg.signCount, aaguid: reg.aaguid, backupEligible: reg.backupEligible, createdAt: new Date(this.clock()).toISOString(), lastUsedAt: null };
      s.credentials.push(rec);
      return publicCredential(rec);
    });
  }

  /** purpose 'login' (challenge = nonce), 'decision' or 'config' (challenge = SHA-256 of the binding). */
  assert({ purpose, nonce, binding, credential }) {
    this.challenges.take(nonce, purpose);
    let challenge = nonce;
    if (purpose === 'decision' || purpose === 'config') {
      const shaped = purpose === 'decision' ? isBinding(binding) : isConfigBinding(binding);
      if (!shaped || binding.nonce !== nonce || binding.rpId !== this.rpId || !(Date.parse(binding.notAfter) > this.clock())) throw new WebAuthnError(`${purpose} binding is invalid or expired`);
      challenge = bindingChallenge(binding);
    }
    const a = readAssertionBody(credential);
    return mutateWebStore(this.env, (s) => {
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
