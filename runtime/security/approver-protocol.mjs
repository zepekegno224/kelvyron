// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Separate approver identity: wire protocol and signed token format shared by the approval daemon
// (kelvyron-approverd, runs as its own system user) and the orchestrator runtime (runs as the user).
//
// Transport: one JSON object per line over a Unix stream socket, one request and one response per
// connection. Tokens (grants and use receipts) are Ed25519-signed by the daemon: the payload is the
// canonical JSON of the fields, base64url-encoded as `p`; `s` is the base64url signature over the
// bytes of `p`. The runtime only ever holds the public key, so it can verify but never mint a grant.
import { createPublicKey, verify as edVerify, sign as edSign, createHash } from 'node:crypto';
import { canonical } from '../core/util/ids.mjs';

export const PROTOCOL = 'bootstrap-approver/1';
// The protocol name keeps its former spelling: a daemon and a runtime of different versions still talk.
export const MAX_LINE = 16 * 1024;
export const GRANT_KIND = 'bootstrap.grant';
export const USE_KIND = 'bootstrap.use';
export const OPS = Object.freeze(['hello', 'pubkey', 'authenticate', 'grant', 'derive', 'consume', 'revoke', 'webauthn-challenge', 'webauthn-credentials', 'webauthn-register', 'webauthn-assert', 'webauthn-revoke-credential', 'secret-describe', 'secret-set', 'secret-remove', 'secret-release']);

const B64U = /^[A-Za-z0-9_-]{1,8192}$/;

export function signToken(privateKey, payload) {
  const p = Buffer.from(canonical(payload), 'utf8').toString('base64url');
  const s = edSign(null, Buffer.from(p, 'utf8'), privateKey).toString('base64url');
  return { p, s };
}

// Returns the decoded payload when the token is well formed and signed by publicKey, else null.
// Never throws on hostile input.
export function verifyToken(publicKey, token, kind) {
  try {
    if (!token || typeof token !== 'object' || typeof token.p !== 'string' || typeof token.s !== 'string') return null;
    if (!B64U.test(token.p) || !B64U.test(token.s)) return null;
    const sig = Buffer.from(token.s, 'base64url');
    if (sig.length !== 64) return null;
    if (!edVerify(null, Buffer.from(token.p, 'utf8'), publicKey, sig)) return null;
    const payload = JSON.parse(Buffer.from(token.p, 'base64url').toString('utf8'));
    if (!payload || typeof payload !== 'object' || payload.v !== 1 || payload.kind !== kind) return null;
    // The payload must be exactly what canonical encoding produces: no duplicate keys or padding.
    if (Buffer.from(canonical(payload), 'utf8').toString('base64url') !== token.p) return null;
    return payload;
  } catch { return null; }
}

export function loadPublicKey(pem) {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('approver public key is not an Ed25519 key');
  return key;
}
export const keyId = (publicKey) => createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 32);

// The fields of an approval record that a grant binds. A grant is valid for one record only.
export const bindingOf = (r) => ({
  approvalId: String(r.id ?? r.approvalId ?? ''), action: String(r.action ?? ''), target: String(r.target ?? ''),
  environment: String(r.environment ?? ''), scope: String(r.scope ?? r.target ?? ''),
  context: r.context ? { ...(r.context.taskId ? { taskId: String(r.context.taskId) } : {}), ...(r.context.missionId ? { missionId: String(r.context.missionId) } : {}) } : null,
});
export const sameBinding = (a, b) => canonical(bindingOf(a)) === canonical(bindingOf(b));
