// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Runtime side of the separate approver identity (security.approver.mode = "daemon").
//
// The runtime holds only the daemon's public key. It verifies every grant before honouring it and
// asks the daemon to count every use (a signed receipt bound to a fresh challenge). Any failure
// (no socket, wrong owner, timeout, bad signature, refused) is a denial: the runtime fails closed.
//
// Pinning. The public key file and the socket directory must be owned by another account than the
// one running KELVYRON (root or the daemon user) and not writable by group or others; otherwise a
// process running as the user could swap the key (and mint its own grants) or put up an impostor
// socket (and collect the passphrase). `insecureAllowSameUid` lifts the owner check for tests only.
import { createConnection } from 'node:net';
import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { KelvyronError } from '../core/util/errors.mjs';
import { readRegularFile } from '../core/util/fs.mjs';
import { PROTOCOL, MAX_LINE, GRANT_KIND, USE_KIND, verifyToken, loadPublicKey, keyId, sameBinding } from './approver-protocol.mjs';
import { approverInstallation, approverLayout, APPROVER_NAMES } from './approver-names.mjs';

// Defaults of a new installation; without an explicit setting the runtime uses the installation
// present on this host (approver-names.mjs: the one made before the rename keeps its paths).
export const DEFAULT_SOCKET = approverLayout(APPROVER_NAMES).socket;
export const DEFAULT_PUBLIC_KEY = approverLayout(APPROVER_NAMES).publicKeyFile;
const CALL_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'approver-call.mjs');
const uid = typeof process.getuid === 'function' ? process.getuid() : null;

// One request, one response. Never throws: errors come back as { ok: false, error }.
export function approverRequest(socket, msg, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    let done = false; let buf = '';
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const c = createConnection(socket);
    const timer = setTimeout(() => { c.destroy(); finish({ ok: false, error: 'approval daemon timeout' }); }, timeoutMs);
    c.on('connect', () => c.write(`${JSON.stringify({ protocol: PROTOCOL, ...msg })}\n`));
    c.on('data', (d) => { buf += d.toString('utf8'); if (buf.length > MAX_LINE * 2) { c.destroy(); finish({ ok: false, error: 'approval daemon response too large' }); } });
    c.on('end', () => { try { const r = JSON.parse(buf); finish(r && typeof r === 'object' ? r : { ok: false, error: 'invalid daemon response' }); } catch { finish({ ok: false, error: 'invalid daemon response' }); } });
    c.on('error', (e) => finish({ ok: false, error: `approval daemon unreachable (${e.code ?? e.message})` }));
  });
}

// Synchronous form for the (synchronous) approval engine: a short-lived child does the socket call.
// The request, which may hold the passphrase, goes through stdin, never argv or the environment.
export function approverRequestSync(socket, msg, { timeoutMs = 8000 } = {}) {
  const r = spawnSync(process.execPath, [CALL_SCRIPT], { input: JSON.stringify({ socket, msg, timeoutMs }), encoding: 'utf8', timeout: timeoutMs + 4000, env: { PATH: process.env.PATH ?? '' }, maxBuffer: MAX_LINE * 4 });
  if (r.error || r.status !== 0) return { ok: false, error: `approval daemon call failed (${r.error?.code ?? `exit ${r.status}`})` };
  try { const v = JSON.parse(r.stdout); return v && typeof v === 'object' ? v : { ok: false, error: 'invalid daemon response' }; } catch { return { ok: false, error: 'invalid daemon response' }; }
}

function assertForeignOwned(path, what, allowSameUid) {
  let st; try { st = lstatSync(path); } catch (e) { throw new KelvyronError('UNAUTHORIZED', `${what} ${path} is missing (${e.code}); approvals fail closed`); }
  if (st.isSymbolicLink()) throw new KelvyronError('UNAUTHORIZED', `${what} ${path} is a symbolic link; refused`);
  if (st.mode & 0o002) throw new KelvyronError('UNAUTHORIZED', `${what} ${path} is writable by others; refused`);
  if (!allowSameUid && uid !== null && st.uid === uid) throw new KelvyronError('UNAUTHORIZED', `${what} ${path} is owned by this user; it must belong to root or the approver account`);
}

export class RemoteApprover {
  constructor({ socket, publicKeyFile, insecureAllowSameUid = false, timeoutMs = 8000 } = {}) {
    if (!socket || !publicKeyFile) { const host = approverInstallation(); socket ||= host.socket; publicKeyFile ||= host.publicKeyFile; }
    this.socket = socket; this.publicKeyFile = publicKeyFile; this.allowSameUid = insecureAllowSameUid === true; this.timeoutMs = timeoutMs;
    this.error = null;
    try {
      assertForeignOwned(dirname(publicKeyFile), 'the approver public key directory', this.allowSameUid);
      assertForeignOwned(publicKeyFile, 'the approver public key', this.allowSameUid);
      const r = readRegularFile(publicKeyFile, { maxBytes: 4096, noFollow: true });
      if (!r.buf) throw new KelvyronError('UNAUTHORIZED', `the approver public key ${publicKeyFile} is not a readable regular file`);
      this.publicKey = loadPublicKey(r.buf.toString('utf8'));
      this.keyId = keyId(this.publicKey);
    } catch (e) { this.publicKey = null; this.error = e.message; }
  }

  #fail(msg) { throw new KelvyronError('UNAUTHORIZED', `separate approver identity: ${msg}; nothing was approved`); }
  #call(msg) {
    if (!this.publicKey) this.#fail(this.error);
    assertForeignOwned(dirname(this.socket), 'the approval daemon socket directory', this.allowSameUid);
    assertForeignOwned(this.socket, 'the approval daemon socket', this.allowSameUid);
    const r = approverRequestSync(this.socket, msg, { timeoutMs: this.timeoutMs });
    if (!r.ok) this.#fail(String(r.error ?? 'refused').slice(0, 300));
    return r;
  }

  status() {
    try { const r = this.#call({ op: 'hello' }); if (r.keyId !== this.keyId) return { ok: false, error: 'the daemon key does not match the pinned public key' }; return { ok: true, keyId: r.keyId, daemonUid: r.uid, socket: this.socket, publicKeyFile: this.publicKeyFile }; } catch (e) { return { ok: false, error: e.message }; }
  }
  authenticate(passphrase) { this.#call({ op: 'authenticate', passphrase }); return true; }
  // Revocation proven by the passphrase (terminal) or by a passkey proof (web UI, see web-binding.mjs).
  revoke(approvalId, passphrase, webauthn) { return this.#call({ op: 'revoke', approvalId, ...(webauthn ? { webauthn } : { passphrase }) }).revoked; }

  // Web UI passkeys: the daemon owns the public keys and verifies every assertion itself.
  webauthnConfig() { const r = this.#call({ op: 'hello' }); return { rpId: String(r.webauthn?.rpId ?? ''), origins: Array.isArray(r.webauthn?.origins) ? r.webauthn.origins.map(String) : [] }; }
  webauthnChallenge(purpose) { const r = this.#call({ op: 'webauthn-challenge', purpose }); return { nonce: String(r.nonce), expiresAt: String(r.expiresAt), rpId: String(r.rpId ?? '') }; }
  webauthnCredentials() { const r = this.#call({ op: 'webauthn-credentials' }); return Array.isArray(r.credentials) ? r.credentials : []; }
  webauthnRegister({ passphrase, nonce, credential, label }) { return this.#call({ op: 'webauthn-register', passphrase, nonce, credential, label }).credential; }
  webauthnAssert({ purpose, nonce, binding, assertion }) { const r = this.#call({ op: 'webauthn-assert', purpose, nonce, binding, assertion }); return { credentialId: String(r.credentialId), label: String(r.label ?? '') }; }
  webauthnRevokeCredential(credentialId, passphrase) { return this.#call({ op: 'webauthn-revoke-credential', credentialId, passphrase }).revoked; }

  // Provider keys held by the daemon (cycle 2.16). Changes carry a passkey proof over exactly that
  // change (verified by the daemon); a release hands one key to this process for one provider call
  // and is logged and rate limited by the daemon.
  secretDescribe() { const r = this.#call({ op: 'secret-describe' }); return r.secrets && typeof r.secrets === 'object' ? r.secrets : {}; }
  secretSet({ provider, value, nonce, binding, assertion }) { const r = this.#call({ op: 'secret-set', provider, value, nonce, binding, assertion }); return { replaced: r.replaced === true, last4: r.last4 ?? null, updatedAt: String(r.updatedAt ?? ''), protection: 'daemon', warning: null }; }
  secretRemove({ provider, nonce, binding, assertion }) { return { existed: this.#call({ op: 'secret-remove', provider, nonce, binding, assertion }).existed === true }; }
  secretRelease(provider, purpose) { const r = this.#call({ op: 'secret-release', provider, purpose }); if (typeof r.value !== 'string') this.#fail('the daemon returned no key'); return r.value; }

  // Returns the grant payload when token is a valid daemon grant for exactly this record, else null.
  verifyGrant(record) {
    if (!this.publicKey || !record?.daemonGrant) return null;
    const g = verifyToken(this.publicKey, record.daemonGrant, GRANT_KIND);
    if (!g || g.keyId !== this.keyId || !sameBinding(g, record)) return null;
    return g;
  }

  grant(record, { expiresInMinutes, maxUses, approverName, passphrase, webauthn }) {
    const approval = { id: record.id, action: record.action, target: record.target, environment: record.environment, scope: record.scope, context: record.context ?? null };
    const r = this.#call({ op: 'grant', approval, expiresInMinutes, maxUses, approver: approverName, ...(webauthn ? { webauthn } : { passphrase }) });
    const g = this.verifyGrant({ ...record, daemonGrant: r.grant });
    if (!g) this.#fail('the daemon returned a grant that does not verify against the pinned key and the request');
    return { token: r.grant, payload: g };
  }

  // A grant covered by a mandate or by the approval of the plan and its tasks (parent), signed by the
  // daemon after it checked the parent in its own ledger: no passphrase, no passkey. The daemon applies
  // the same table as the engine (DERIVABLE) and refuses anything else.
  derive(record, parent, { runId, deliberationSha256 = null }) {
    const approval = { id: record.id, action: record.action, target: record.target, environment: record.environment, scope: record.scope, context: record.context ?? null };
    const r = this.#call({ op: 'derive', approval, parent: parent?.daemonGrant, runId, ...(deliberationSha256 ? { deliberation: deliberationSha256 } : {}) });
    const g = this.verifyGrant({ ...record, daemonGrant: r.grant });
    if (!g || g.approver?.derivedFrom !== parent.id || g.runId !== runId) this.#fail('the daemon returned a derived grant that does not verify against the pinned key and the request');
    return { token: r.grant, payload: g };
  }

  consume(record) {
    const g = this.verifyGrant(record);
    if (!g) this.#fail(`approval ${record?.id} carries no valid daemon grant`);
    const challenge = randomBytes(32).toString('hex');
    const r = this.#call({ op: 'consume', grant: record.daemonGrant, challenge });
    const u = verifyToken(this.publicKey, r.receipt, USE_KIND);
    if (!u || u.keyId !== this.keyId || u.challenge !== challenge || u.grantNonce !== g.nonce || u.approvalId !== record.id || !(u.use >= 1 && u.use <= u.maxUses)) this.#fail('the daemon use receipt does not verify');
    return u;
  }
}

