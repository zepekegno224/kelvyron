// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// kelvyron-approverd: the approval daemon for the separate approver identity (opt-in).
//
// It runs as a dedicated system user (kelvyron-approver; bootstrap-approver for an installation made
// before the rename) and is the only holder of:
//   <home>/keys/approver-ed25519.pem   Ed25519 private key that signs grants and use receipts (0600)
//   <home>/keys/passphrase.json        scrypt hash of the human approver passphrase (0600)
//   <home>/state/ledger.json           every grant it issued, its uses and revocations (0600)
//   <home>/state/provider-secrets.json provider API keys entered from the web UI (0600)
//   <home>/state/secret-releases.jsonl one line per key handed to the runtime (0600, append only)
// <home> itself must be 0700 and owned by the daemon user; the daemon refuses to start otherwise.
// The public key (<home>/keys/approver.pub) is not secret; the install script copies it to a
// root-owned place where the runtime pins it.
//
// Access control. Node exposes no SO_PEERCRED, so the daemon cannot read the uid of a peer. Who may
// connect is decided by the kernel through file permissions: the socket lives in a directory owned
// by the daemon user and its group (kelvyron-approval or bootstrap-approval), mode 0750, and the
// socket itself is 0660. Only
// members of that group (the human's account) can connect. The daemon then trusts nothing a client
// says: every grant needs the approver passphrase, which it verifies itself and throttles, and every
// use of a grant is counted in its own ledger. Uid claims a client sends are logged, never trusted.
import { createServer } from 'node:net';
import { generateKeyPairSync, createPrivateKey, createPublicKey, randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { mkdirSync, existsSync, lstatSync, chmodSync, readFileSync, writeFileSync, writeSync, linkSync, unlinkSync, rmSync, openSync, fstatSync, closeSync, constants as fsConstants } from 'node:fs';
import { SECRET_SLOTS, checkSecretValue, last4Of } from './provider-secrets.mjs';
import { join } from 'node:path';
import { atomicWriteJson, assertSocketPath } from '../core/util/fs.mjs';
import { checkFields, DERIVABLE, DERIVED_CHILDREN, DERIVED_EXPIRY_MIN } from './approval-engine.mjs';
import { classify } from './classification.mjs';
import { canonical } from '../core/util/ids.mjs';
import { PROTOCOL, MAX_LINE, GRANT_KIND, USE_KIND, signToken, verifyToken, keyId, bindingOf } from './approver-protocol.mjs';
import { verifyRegistration, verifyAssertion, WebAuthnError } from './webauthn.mjs';
import { isBinding, isConfigBinding, bindingChallenge } from './web-binding.mjs';

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const MIN_PASSPHRASE = 12;
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_EXPIRY_MIN = 7 * 24 * 60;
const uid = typeof process.getuid === 'function' ? process.getuid() : null;

const files = (home) => ({
  keys: join(home, 'keys'), state: join(home, 'state'),
  priv: join(home, 'keys', 'approver-ed25519.pem'), pub: join(home, 'keys', 'approver.pub'),
  pass: join(home, 'keys', 'passphrase.json'), ledger: join(home, 'state', 'ledger.json'),
  webauthn: join(home, 'state', 'webauthn.json'),
  secrets: join(home, 'state', 'provider-secrets.json'), releases: join(home, 'state', 'secret-releases.jsonl'),
});
// Releases of provider keys to the runtime: per provider at most this many per minute
// and per hour. A process in the client group can ask for a key without any human step (the runtime
// needs keys for unattended provider calls): the limit bounds the rate and every release is logged.
export const SECRET_RELEASE_LIMITS = Object.freeze({ perMinute: 30, perHour: 300 });
// Web UI passkeys (docs/security.md, "Web authentication and decisions"). The daemon owns the passkey
// public keys: the user account can neither add nor change one, so a process running as the user
// cannot enroll its own software authenticator without the daemon passphrase.
export const WEBAUTHN_DEFAULTS = Object.freeze({ rpId: 'localhost', origins: ['http://localhost:7878'] });
const WEBAUTHN_MAX_CREDENTIALS = 10;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGES = 64;
// Grants derived from one parent (mandate, or approval of the plan and its tasks): at most this many.
export const MAX_DERIVED_PER_PARENT = 300;
const RUN_ID = /^run-[A-Za-z0-9-]{1,80}$/;
const normCtx = (c) => (c && (c.taskId || c.missionId) ? { ...(c.taskId ? { taskId: String(c.taskId) } : {}), ...(c.missionId ? { missionId: String(c.missionId) } : {}) } : null);

// A private file of this user: regular, single link, no group or other access, never a link.
function readPrivate(file, maxBytes = 1024 * 1024) {
  let fd;
  try { fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`${file} cannot be opened safely (${e.code})`); }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || (uid !== null && st.uid !== uid) || (st.mode & 0o077) || st.size > maxBytes) throw new Error(`${file} is not a private regular file of the daemon user (mode 0600, single link)`);
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

function assertPrivateDir(dir) {
  const st = lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (uid !== null && st.uid !== uid) throw new Error(`${dir} is not owned by the daemon user (uid ${uid})`);
  if (st.mode & 0o077) throw new Error(`${dir} must be mode 0700 (it is ${(st.mode & 0o777).toString(8)})`);
}

// Creates the daemon home layout and the key pair if missing. Idempotent; never replaces a key.
export function initApproverHome(home) {
  const f = files(home);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const d of [home, f.keys, f.state]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); assertPrivateDir(d); }
  if (!existsSync(f.priv)) {
    if (existsSync(f.ledger)) throw new Error(`the signing key ${f.priv} is missing while a ledger exists; restore the key or move the ledger aside explicitly`);
    const { privateKey } = generateKeyPairSync('ed25519');
    const tmp = `${f.priv}.${process.pid}.${randomBytes(6).toString('hex')}.new`;
    writeFileSync(tmp, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    try { linkSync(tmp, f.priv); } catch (e) { if (e.code !== 'EEXIST') throw e; } finally { try { unlinkSync(tmp); } catch { /* gone */ } }
  }
  const priv = createPrivateKey(readPrivate(f.priv, 4096));
  const pem = createPublicKey(priv).export({ type: 'spki', format: 'pem' });
  writeFileSync(f.pub, pem, { mode: 0o644 }); chmodSync(f.pub, 0o644);
  return { publicKeyPem: pem, publicKeyFile: f.pub };
}

const hashPass = (pass, salt) => scryptSync(String(pass).normalize('NFKC'), Buffer.from(salt, 'hex'), 32, SCRYPT);

export function setDaemonPassphrase(home, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) throw new Error(`the approver passphrase needs at least ${MIN_PASSPHRASE} characters`);
  assertPrivateDir(files(home).keys);
  const salt = randomBytes(16).toString('hex');
  atomicWriteJson(files(home).pass, { version: 1, salt, hash: hashPass(passphrase, salt).toString('hex'), createdAt: new Date().toISOString(), failures: [] }, 0o600);
}

export async function startApproverDaemon({ home, socket, socketMode = 0o660, clock = () => Date.now(), log = () => {}, webauthn = WEBAUTHN_DEFAULTS }) {
  const rpId = String(webauthn?.rpId ?? WEBAUTHN_DEFAULTS.rpId);
  const origins = (Array.isArray(webauthn?.origins) && webauthn.origins.length ? webauthn.origins : WEBAUTHN_DEFAULTS.origins).map(String);
  for (const o of origins) { let u; try { u = new URL(o); } catch { throw new Error(`invalid WebAuthn origin ${o}`); } if (u.origin !== o || !['http:', 'https:'].includes(u.protocol)) throw new Error(`invalid WebAuthn origin ${o}`); }
  const f = files(home);
  for (const d of [home, f.keys, f.state]) assertPrivateDir(d);
  const privPem = readPrivate(f.priv, 4096);
  if (!privPem) throw new Error(`no signing key in ${f.keys}; run "kelvyron-approverd init" first`);
  const privateKey = createPrivateKey(privPem);
  const publicKey = createPublicKey(privateKey);
  const kid = keyId(publicKey);
  const loadLedger = () => { const t = readPrivate(f.ledger); return t ? JSON.parse(t) : { version: 1, grants: {} }; };
  let ledger = loadLedger();
  const saveLedger = () => atomicWriteJson(f.ledger, ledger, 0o600);

  function checkPassphrase(pass) {
    const t = readPrivate(f.pass, 64 * 1024);
    const rec = t ? JSON.parse(t) : null;
    if (!rec?.hash) return { ok: false, error: 'no approver passphrase is configured in the daemon' };
    const now = clock();
    const recent = (rec.failures ?? []).filter((x) => now - x < WINDOW_MS);
    if (recent.length >= MAX_FAILURES) return { ok: false, error: 'too many wrong approver passphrases; locked for 15 minutes' };
    const good = typeof pass === 'string' && pass.length <= 1024 && timingSafeEqual(hashPass(pass, rec.salt), Buffer.from(rec.hash, 'hex'));
    atomicWriteJson(f.pass, { ...rec, failures: good ? [] : [...recent, now] }, 0o600);
    return good ? { ok: true } : { ok: false, error: 'wrong approver passphrase; nothing was changed' };
  }

  function prune() {
    const now = clock();
    for (const [n, g] of Object.entries(ledger.grants)) if (Date.parse(g.expiresAt) + MAX_EXPIRY_MIN * 60000 < now) delete ledger.grants[n];
  }

  // ---- passkeys
  const challenges = new Map();
  const loadPasskeys = () => { const t = readPrivate(f.webauthn); return t ? JSON.parse(t) : { version: 1, credentials: [] }; };
  const savePasskeys = (p) => atomicWriteJson(f.webauthn, p, 0o600);
  const publicCred = (c) => ({ id: c.id, label: c.label, alg: c.alg, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt ?? null, signCount: c.signCount ?? 0 });
  const newChallenge = (purpose) => {
    const now = clock();
    for (const [n, c] of challenges) if (c.expiresAt <= now) challenges.delete(n);
    while (challenges.size >= MAX_CHALLENGES) challenges.delete(challenges.keys().next().value);
    const nonce = randomBytes(32).toString('base64url');
    challenges.set(nonce, { purpose, expiresAt: now + CHALLENGE_TTL_MS });
    return { nonce, expiresAt: new Date(now + CHALLENGE_TTL_MS).toISOString() };
  };
  // Single use: a nonce is removed when it is presented, whatever the outcome.
  const takeChallenge = (nonce, purpose) => {
    const c = typeof nonce === 'string' ? challenges.get(nonce) : undefined;
    if (typeof nonce === 'string') challenges.delete(nonce);
    if (!c || c.purpose !== purpose || c.expiresAt <= clock()) throw new WebAuthnError('challenge unknown, expired or already used');
  };
  // Verifies an assertion against the stored passkeys and persists the new signature counter first.
  const checkAssertion = (assertion, challenge) => {
    const a = assertion && typeof assertion === 'object' ? assertion : {};
    const store = loadPasskeys();
    const cred = store.credentials.find((c) => c.id === a.id);
    if (!cred) throw new WebAuthnError('unknown credential');
    const r = verifyAssertion({ credential: cred, clientDataJSON: a.clientDataJSON, authenticatorData: a.authenticatorData, signature: a.signature, challenge, origins, rpId });
    cred.signCount = r.signCount; cred.lastUsedAt = new Date(clock()).toISOString();
    savePasskeys(store);
    return { credentialId: cred.id, label: cred.label };
  };
  // A decision proof: the binding must name exactly what the daemon is asked to do, its nonce must be
  // one this daemon issued (single use), and the assertion must sign SHA-256(canonical(binding)).
  const checkDecisionProof = (w, expect) => {
    const { nonce, binding, assertion } = w && typeof w === 'object' ? w : {};
    takeChallenge(nonce, 'decision');
    const now = clock();
    if (!isBinding(binding) || binding.nonce !== nonce || binding.rpId !== rpId) throw new WebAuthnError('decision binding is invalid');
    const issued = Date.parse(binding.issuedAt); const notAfter = Date.parse(binding.notAfter);
    if (!(notAfter > now) || !(notAfter - issued <= CHALLENGE_TTL_MS)) throw new WebAuthnError('decision binding expired');
    if (binding.decision !== expect.decision) throw new WebAuthnError(`decision binding is for ${binding.decision}, not ${expect.decision}`);
    const ba = binding.approval;
    if (expect.approval) {
      const b = expect.approval;
      const want = { id: b.approvalId, action: b.action, target: b.target, environment: b.environment, scope: b.scope, context: normCtx(b.context) };
      const got = { id: ba.id, action: ba.action, target: ba.target, environment: ba.environment, scope: ba.scope, context: normCtx(ba.context) };
      if (canonical(want) !== canonical(got) || ba.class !== classify(b.action)) throw new WebAuthnError('decision binding does not match the approval');
    }
    if (expect.approvalId && ba.id !== expect.approvalId) throw new WebAuthnError('decision binding does not match the approval');
    if (expect.grant !== undefined && canonical(binding.grant) !== canonical(expect.grant)) throw new WebAuthnError('decision binding does not match the grant expiry or uses');
    return checkAssertion(assertion, bindingChallenge(binding));
  };
  // A provider configuration proof: a config binding this daemon issued (single use, not expired)
  // whose change is exactly expectChange, signed by an enrolled passkey with user verification.
  const checkConfigProof = (m, expectChange) => {
    takeChallenge(m.nonce, 'config');
    const b = m.binding; const now = clock();
    if (!isConfigBinding(b) || b.nonce !== m.nonce || b.rpId !== rpId) throw new WebAuthnError('config binding is invalid');
    const issued = Date.parse(b.issuedAt); const notAfter = Date.parse(b.notAfter);
    if (!(notAfter > now) || !(notAfter - issued <= CHALLENGE_TTL_MS)) throw new WebAuthnError('config binding expired');
    if (expectChange) for (const [k, v] of Object.entries(expectChange)) if (b.change[k] !== v) throw new WebAuthnError(`config binding does not match the change (${k})`);
    return checkAssertion(m.assertion, bindingChallenge(b));
  };

  // ---- provider keys
  const loadSecrets = () => { const t = readPrivate(f.secrets, 64 * 1024); const j = t ? JSON.parse(t) : null; return j && j.version === 1 && j.secrets && typeof j.secrets === 'object' ? j : { version: 1, secrets: {} }; };
  const saveSecrets = (s) => atomicWriteJson(f.secrets, s, 0o600);
  const releases = new Map(); // provider -> [timestamps]
  const appendRelease = (line) => {
    let fd;
    try {
      fd = openSync(f.releases, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW, 0o600);
      const st = fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || (uid !== null && st.uid !== uid) || (st.mode & 0o077)) throw new Error('release log is not a private regular file');
      writeSync(fd, `${JSON.stringify(line)}\n`);
    } finally { if (fd !== undefined) closeSync(fd); }
  };
  const providerOf = (m) => { const p = String(m.provider ?? ''); return Object.hasOwn(SECRET_SLOTS, p) ? p : null; };

  const webauthnOp = (fn) => (m) => { try { return fn(m); } catch (e) { if (e instanceof WebAuthnError) return { ok: false, error: `passkey refused: ${e.message}` }; throw e; } };

  const ops = {
    hello: () => ({ ok: true, protocol: PROTOCOL, keyId: kid, uid, webauthn: { rpId, origins } }),
    'webauthn-challenge': (m) => {
      if (!['register', 'login', 'decision', 'config'].includes(m.purpose)) return { ok: false, error: 'invalid request: purpose' };
      return { ok: true, ...newChallenge(m.purpose), rpId, origins };
    },
    'webauthn-credentials': () => ({ ok: true, credentials: loadPasskeys().credentials.map(publicCred), rpId, origins }),
    'webauthn-register': webauthnOp((m) => {
      const c = checkPassphrase(m.passphrase);
      if (!c.ok) return c;
      takeChallenge(m.nonce, 'register');
      const cr = m.credential && typeof m.credential === 'object' ? m.credential : {};
      const reg = verifyRegistration({ credentialId: cr.id, clientDataJSON: cr.clientDataJSON, attestationObject: cr.attestationObject, challenge: m.nonce, origins, rpId });
      const store = loadPasskeys();
      if (store.credentials.length >= WEBAUTHN_MAX_CREDENTIALS) return { ok: false, error: `at most ${WEBAUTHN_MAX_CREDENTIALS} passkeys; revoke one first` };
      if (store.credentials.some((x) => x.id === reg.credentialId)) return { ok: false, error: 'this passkey is already enrolled' };
      const label = typeof m.label === 'string' && /^[\p{L}\p{N} ._()-]{1,64}$/u.test(m.label) ? m.label : 'passkey';
      const rec = { id: reg.credentialId, label, alg: reg.alg, publicKeyJwk: reg.publicKeyJwk, signCount: reg.signCount, aaguid: reg.aaguid, createdAt: new Date(clock()).toISOString(), lastUsedAt: null };
      store.credentials.push(rec); savePasskeys(store);
      log(`passkey enrolled ${rec.id.slice(0, 12)}`);
      return { ok: true, credential: publicCred(rec) };
    }),
    'webauthn-assert': webauthnOp((m) => {
      if (m.purpose === 'login') { takeChallenge(m.nonce, 'login'); return { ok: true, ...checkAssertion(m.assertion, m.nonce) }; }
      if (m.purpose === 'decision') {
        // Grants go through "grant" (signed only after this daemon checked the proof); here only
        // decisions that remove authority: a rejection, or the revocation of a pending request.
        const d = m.binding?.decision;
        if (d !== 'REJECT' && d !== 'REVOKE') return { ok: false, error: 'only REJECT and REVOKE proofs are checked here; a grant goes through "grant"' };
        return { ok: true, ...checkDecisionProof({ nonce: m.nonce, binding: m.binding, assertion: m.assertion }, { decision: d, approvalId: String(m.binding?.approval?.id ?? '') }) };
      }
      if (m.purpose === 'config') {
        // A provider settings change from the web UI. The daemon only proves that the user confirmed
        // exactly this change on an enrolled passkey; the serve process applies it. Key changes go
        // through secret-set and secret-remove (the daemon stores the key itself).
        if (m.binding?.change?.type !== 'SETTINGS') return { ok: false, error: 'only SETTINGS proofs are checked here; a provider key goes through secret-set or secret-remove' };
        return { ok: true, ...checkConfigProof(m) };
      }
      return { ok: false, error: 'invalid request: purpose' };
    }),
    'webauthn-revoke-credential': (m) => {
      const c = checkPassphrase(m.passphrase);
      if (!c.ok) return c;
      const store = loadPasskeys();
      const before = store.credentials.length;
      store.credentials = store.credentials.filter((x) => x.id !== String(m.credentialId ?? ''));
      savePasskeys(store);
      return { ok: true, revoked: before - store.credentials.length };
    },
    'secret-describe': () => {
      const s = loadSecrets();
      return { ok: true, secrets: Object.fromEntries(Object.entries(s.secrets).filter(([id]) => Object.hasOwn(SECRET_SLOTS, id)).map(([id, v]) => [id, { updatedAt: v.updatedAt ?? null, last4: last4Of(v.value) }])) };
    },
    'secret-set': webauthnOp((m) => {
      const provider = providerOf(m);
      if (!provider) return { ok: false, error: 'invalid request: provider' };
      let value; try { value = checkSecretValue(m.value); } catch (e) { return { ok: false, error: `invalid request: ${e.message}` }; }
      if (value !== m.value) return { ok: false, error: 'invalid request: the key must be sent exactly as confirmed' };
      const sha = createHash('sha256').update(value, 'utf8').digest('hex');
      const proof = checkConfigProof(m, { type: 'SET_KEY', provider, valueSha256: sha, length: value.length, last4: last4Of(value) });
      const s = loadSecrets();
      const replaced = Boolean(s.secrets[provider]);
      const updatedAt = new Date(clock()).toISOString();
      s.secrets[provider] = { value, updatedAt };
      saveSecrets(s);
      appendRelease({ at: updatedAt, op: 'set', provider, keyRef: proof.credentialId.slice(0, 12) });
      log(`provider key set ${provider} (passkey ${proof.credentialId.slice(0, 12)})`);
      return { ok: true, replaced, last4: last4Of(value), updatedAt, protection: 'daemon' };
    }),
    'secret-remove': webauthnOp((m) => {
      const provider = providerOf(m);
      if (!provider) return { ok: false, error: 'invalid request: provider' };
      const proof = checkConfigProof(m, { type: 'REMOVE_KEY', provider });
      const s = loadSecrets();
      const existed = Boolean(s.secrets[provider]);
      delete s.secrets[provider];
      saveSecrets(s);
      appendRelease({ at: new Date(clock()).toISOString(), op: 'remove', provider, keyRef: proof.credentialId.slice(0, 12) });
      log(`provider key removed ${provider}`);
      return { ok: true, existed };
    }),
    'secret-release': (m) => {
      const provider = providerOf(m);
      if (!provider) return { ok: false, error: 'invalid request: provider' };
      const purpose = typeof m.purpose === 'string' && /^[A-Za-z0-9:._-]{1,40}$/.test(m.purpose) ? m.purpose : 'unspecified';
      const s = loadSecrets();
      const e = s.secrets[provider];
      if (!e) return { ok: false, error: `no ${provider} key is stored in the approval daemon` };
      const now = clock();
      const recent = (releases.get(provider) ?? []).filter((t) => now - t < 3600_000);
      if (recent.filter((t) => now - t < 60_000).length >= SECRET_RELEASE_LIMITS.perMinute || recent.length >= SECRET_RELEASE_LIMITS.perHour) {
        appendRelease({ at: new Date(now).toISOString(), op: 'release-refused', provider, purpose, reason: 'rate limit' });
        log(`provider key release refused (rate limit) ${provider} ${purpose}`);
        return { ok: false, error: `provider key release rate limit reached for ${provider} (${SECRET_RELEASE_LIMITS.perMinute} per minute, ${SECRET_RELEASE_LIMITS.perHour} per hour)` };
      }
      recent.push(now); releases.set(provider, recent);
      appendRelease({ at: new Date(now).toISOString(), op: 'release', provider, purpose, count: recent.length });
      log(`provider key released ${provider} ${purpose} (${recent.length} in the last hour)`);
      return { ok: true, value: e.value };
    },
    pubkey: () => ({ ok: true, keyId: kid, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }),
    authenticate: (m) => { const c = checkPassphrase(m.passphrase); return c.ok ? { ok: true } : c; },
    grant: (m) => {
      const a = m.approval;
      if (!a || typeof a !== 'object') return { ok: false, error: 'invalid request: approval missing' };
      const b = bindingOf(a);
      if (!/^apr[-_][A-Za-z0-9_-]{1,80}$/.test(b.approvalId)) return { ok: false, error: 'invalid request: approval id' };
      try { checkFields({ action: b.action, target: b.target, environment: b.environment, scope: b.scope }); } catch (e) { return { ok: false, error: `invalid request: ${e.message}` }; }
      const exp = Number(m.expiresInMinutes ?? 60); const maxUses = Number(m.maxUses ?? 1);
      if (!(Number.isInteger(exp) && exp >= 1 && exp <= MAX_EXPIRY_MIN)) return { ok: false, error: `invalid request: expiration must be 1 to ${MAX_EXPIRY_MIN} minutes` };
      if (!(Number.isInteger(maxUses) && maxUses >= 1 && maxUses <= 100)) return { ok: false, error: 'invalid request: maxUses must be 1 to 100' };
      const name = String(m.approver ?? '');
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) return { ok: false, error: 'invalid request: approver name' };
      prune();
      if (Object.values(ledger.grants).some((g) => g.approvalId === b.approvalId)) return { ok: false, error: `approval ${b.approvalId} was already granted by this daemon; a new request is needed` };
      // The human is proven by the passphrase (terminal) or by a passkey assertion over exactly this
      // grant (web UI, user verification required).
      let method = 'passphrase';
      if (m.webauthn !== undefined) {
        try { checkDecisionProof(m.webauthn, { decision: 'APPROVE', approval: b, grant: { expiresInMinutes: exp, maxUses } }); } catch (e) { if (e instanceof WebAuthnError) return { ok: false, error: `passkey refused: ${e.message}` }; throw e; }
        method = 'webauthn';
      } else {
        const c = checkPassphrase(m.passphrase);
        if (!c.ok) return c;
      }
      const now = clock();
      const payload = { v: 1, kind: GRANT_KIND, keyId: kid, ...b, approver: { name, channel: 'approverd', kind: 'human', method }, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + exp * 60000).toISOString(), maxUses, nonce: randomBytes(16).toString('hex') };
      ledger.grants[payload.nonce] = { approvalId: b.approvalId, expiresAt: payload.expiresAt, maxUses, uses: 0, revoked: false };
      saveLedger();
      log(`grant ${b.approvalId} ${b.action} by ${name} (${method})`);
      return { ok: true, grant: signToken(privateKey, payload) };
    },
    // A grant covered by a parent this daemon signed for a person ("let the agents decide";
    // objective delivery 2.0.0, "one decision"). No human proof here: the person gave it when the
    // parent was granted. The parent must be valid in this ledger (not revoked, not expired), be the
    // mandate (run.autonomy on run:<runId>) or the approval of the plan and its tasks of that same run,
    // and never itself derived. The child must fit the shared table (DERIVABLE): agent.execute on one
    // task, ai.invoke.remote bound to one task, or, from the mandate only, decision.approve on a gate
    // of the run with the digest of the agents' deliberation, or research.web on one host bound to
    // one task. Nothing destructive, no push, no deploy.
    // What the daemon cannot see: whether a task belongs to the run (the runtime checks it); it pins
    // each task to the first run it was derived for and bounds the number of children per parent.
    derive: (m) => {
      const a = m.approval;
      if (!a || typeof a !== 'object') return { ok: false, error: 'invalid request: approval missing' };
      const b = bindingOf(a);
      if (!/^apr[-_][A-Za-z0-9_-]{1,80}$/.test(b.approvalId)) return { ok: false, error: 'invalid request: approval id' };
      try { checkFields({ action: b.action, target: b.target, environment: b.environment, scope: b.scope }); } catch (e) { return { ok: false, error: `invalid request: ${e.message}` }; }
      const runId = String(m.runId ?? '');
      if (!RUN_ID.test(runId)) return { ok: false, error: 'invalid request: run' };
      const p = verifyToken(publicKey, m.parent, GRANT_KIND);
      if (!p || p.keyId !== kid) return { ok: false, error: 'parent grant signature invalid' };
      const pe = ledger.grants[p.nonce];
      if (!pe || pe.approvalId !== p.approvalId) return { ok: false, error: 'parent grant unknown to this daemon' };
      if (pe.revoked) return { ok: false, error: 'parent grant revoked' };
      if (pe.parent || p.approver?.kind !== 'human' || !['passphrase', 'webauthn'].includes(p.approver?.method)) return { ok: false, error: 'only a grant a person gave can cover other operations' };
      const kind = p.action === 'run.autonomy' && p.target === `run:${runId}` ? 'mandate'
        : p.action === 'decision.approve' && p.target === `gate:${runId}:plan-and-tasks-approval` ? 'gate' : null;
      if (!kind) return { ok: false, error: 'only the autonomy mandate, or the approval of the plan and its tasks, of this run can cover its operations' };
      const now = clock();
      const until = kind === 'mandate' ? Date.parse(pe.expiresAt) : Date.parse(p.issuedAt) + DERIVED_EXPIRY_MIN * 60000;
      if (!(until > now)) return { ok: false, error: 'parent grant expired' };
      const rule = DERIVABLE.find((d) => d.action === b.action);
      if (!rule || classify(b.action) !== rule.class || b.environment !== 'local' || !rule.target(b.target, runId) || (rule.taskBound && !b.context?.taskId)) {
        return { ok: false, error: `a derived grant only covers ${DERIVED_CHILDREN}` };
      }
      if (rule.mandateOnly && kind !== 'mandate') return { ok: false, error: rule.agentsDecide ? 'only the autonomy mandate lets the agents decide a gate' : `only the autonomy mandate covers ${b.action}` };
      const deliberation = typeof m.deliberation === 'string' && /^[0-9a-f]{64}$/.test(m.deliberation) ? m.deliberation : null;
      if (rule.agentsDecide && !deliberation) return { ok: false, error: 'a gate decided by the agents needs the digest of their deliberation' };
      prune();
      if (Object.values(ledger.grants).some((g) => g.approvalId === b.approvalId)) return { ok: false, error: `approval ${b.approvalId} was already granted by this daemon; a new request is needed` };
      const taskId = b.action === 'agent.execute' ? b.target.slice('task:'.length) : (b.context?.taskId ?? null);
      if (taskId && Object.values(ledger.grants).some((g) => g.taskId === taskId && g.runId !== runId)) return { ok: false, error: `task ${taskId} belongs to another run` };
      if (Object.values(ledger.grants).filter((g) => g.parent === p.nonce).length >= MAX_DERIVED_PER_PARENT) return { ok: false, error: `at most ${MAX_DERIVED_PER_PARENT} grants can be derived from one approval` };
      const expiresAt = new Date(Math.min(now + rule.expiryMin * 60000, until)).toISOString();
      const payload = { v: 1, kind: GRANT_KIND, keyId: kid, ...b, approver: { name: p.approver.name, channel: 'approverd', kind: 'human', method: 'derived', derivedFrom: p.approvalId, parentKind: kind, ...(rule.agentsDecide ? { decidedBy: 'agents' } : {}) },
        runId, issuedAt: new Date(now).toISOString(), expiresAt, maxUses: rule.maxUses, nonce: randomBytes(16).toString('hex'), ...(deliberation ? { deliberation } : {}) };
      ledger.grants[payload.nonce] = { approvalId: b.approvalId, expiresAt, maxUses: rule.maxUses, uses: 0, revoked: false, parent: p.nonce, runId, ...(taskId ? { taskId } : {}) };
      saveLedger();
      log(`derived ${b.approvalId} ${b.action} from ${p.approvalId} (${kind})`);
      return { ok: true, grant: signToken(privateKey, payload) };
    },
    consume: (m) => {
      const g = verifyToken(publicKey, m.grant, GRANT_KIND);
      if (!g) return { ok: false, error: 'grant signature invalid' };
      if (typeof m.challenge !== 'string' || !/^[0-9a-f]{64}$/.test(m.challenge)) return { ok: false, error: 'invalid request: challenge' };
      const entry = ledger.grants[g.nonce];
      if (!entry || entry.approvalId !== g.approvalId) return { ok: false, error: 'grant unknown to this daemon' };
      if (entry.revoked) return { ok: false, error: 'grant revoked' };
      if (entry.parent && (!ledger.grants[entry.parent] || ledger.grants[entry.parent].revoked)) return { ok: false, error: 'grant revoked with the approval it was derived from' };
      if (Date.parse(entry.expiresAt) <= clock()) return { ok: false, error: 'grant expired' };
      if (entry.uses >= entry.maxUses) return { ok: false, error: 'grant already fully used (replay refused)' };
      entry.uses += 1; saveLedger();
      log(`use ${g.approvalId} ${entry.uses}/${entry.maxUses}`);
      return { ok: true, receipt: signToken(privateKey, { v: 1, kind: USE_KIND, keyId: kid, approvalId: g.approvalId, grantNonce: g.nonce, use: entry.uses, maxUses: entry.maxUses, challenge: m.challenge, at: new Date(clock()).toISOString() }) };
    },
    revoke: (m) => {
      const id = String(m.approvalId ?? '');
      if (m.webauthn !== undefined) {
        try { checkDecisionProof(m.webauthn, { decision: 'REVOKE', approvalId: id }); } catch (e) { if (e instanceof WebAuthnError) return { ok: false, error: `passkey refused: ${e.message}` }; throw e; }
      } else {
        const c = checkPassphrase(m.passphrase);
        if (!c.ok) return c;
      }
      let n = 0; const gone = new Set();
      for (const [nonce, g] of Object.entries(ledger.grants)) if (g.approvalId === id) { gone.add(nonce); if (!g.revoked) { g.revoked = true; n += 1; } }
      // Revoking a mandate (or a decision) also revokes what was derived from it.
      let derived = 0;
      for (const g of Object.values(ledger.grants)) if (g.parent && gone.has(g.parent) && !g.revoked) { g.revoked = true; derived += 1; }
      saveLedger();
      if (derived) log(`revoked ${id} and ${derived} derived grant${derived === 1 ? '' : 's'}`);
      return { ok: true, revoked: n, derived };
    },
  };

  const handle = (msg) => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return { ok: false, error: 'invalid request' };
    if (msg.protocol !== PROTOCOL) return { ok: false, error: `unsupported protocol (expected ${PROTOCOL})` };
    const op = ops[typeof msg.op === 'string' && Object.hasOwn(ops, msg.op) ? msg.op : ''];
    if (!op) return { ok: false, error: `unknown operation ${String(msg.op).slice(0, 40)}` };
    return op(msg);
  };

  const server = createServer((conn) => {
    let buf = ''; let answered = false;
    const reply = (res) => { if (!answered) { answered = true; conn.end(`${JSON.stringify(res)}\n`); } };
    conn.setTimeout(10000, () => conn.destroy());
    conn.on('data', (d) => {
      if (answered) return;
      buf += d.toString('utf8');
      if (buf.length > MAX_LINE) { reply({ ok: false, error: 'request too large' }); return; }
      const i = buf.indexOf('\n');
      if (i < 0) return;
      let msg; try { msg = JSON.parse(buf.slice(0, i)); } catch { reply({ ok: false, error: 'invalid json' }); return; }
      let res; try { res = handle(msg); } catch (e) { res = { ok: false, error: 'daemon error' }; log(`error ${String(e.message).slice(0, 200)}`); }
      reply(res);
    });
    conn.on('error', () => {});
  });

  assertSocketPath(socket);
  try { if (lstatSync(socket).isSocket()) unlinkSync(socket); } catch { /* none */ }
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, () => {
      chmodSync(socket, socketMode);
      resolve({
        socket, keyId: kid, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
        close: () => new Promise((r) => server.close(() => { try { rmSync(socket, { force: true }); } catch { /* gone */ } r(); })),
      });
    });
  });
}

