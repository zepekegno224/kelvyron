// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Software WebAuthn authenticator for the automated suite (cycle 2.15). It builds what a browser and
// a platform authenticator would send: clientDataJSON, authenticatorData (rpIdHash, flags, signature
// counter, attested credential data with a COSE key) and an attestation object encoded in CBOR
// (format "none"), then signs assertions with a real ES256 (or Ed25519) key. It is NOT a real
// authenticator and proves nothing about browsers; it exercises the server-side verification.
import { generateKeyPairSync, createHash, sign, randomBytes } from 'node:crypto';

const sha256 = (b) => createHash('sha256').update(b).digest();
export const b64u = (b) => Buffer.from(b).toString('base64url');

// Minimal CBOR encoder: integers, byte strings, text strings, arrays, maps (Map keeps key order).
function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
  const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
}
export function cbor(v) {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'boolean') return Buffer.from([v ? 0xf5 : 0xf4]);
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  if (typeof v === 'string') { const s = Buffer.from(v, 'utf8'); return Buffer.concat([head(3, s.length), s]); }
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  const entries = v instanceof Map ? [...v.entries()] : Object.entries(v);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

export const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 };

export class SoftAuthenticator {
  constructor({ rpId = 'localhost', origin = 'http://localhost:7878', alg = -7 } = {}) {
    this.rpId = rpId; this.origin = origin; this.alg = alg;
    const { publicKey, privateKey } = alg === -8 ? generateKeyPairSync('ed25519') : generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.publicKey = publicKey; this.privateKey = privateKey;
    this.credId = randomBytes(32); this.id = b64u(this.credId);
    this.signCount = 0;
  }

  coseKey() {
    const jwk = this.publicKey.export({ format: 'jwk' });
    if (this.alg === -8) return new Map([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x, 'base64url')]]);
    return new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
  }

  authData({ rpId = this.rpId, flags = FLAG.UP | FLAG.UV, counter = this.signCount, attested = false } = {}) {
    const c = Buffer.alloc(4); c.writeUInt32BE(counter >>> 0, 0);
    const parts = [sha256(Buffer.from(rpId, 'utf8')), Buffer.from([flags | (attested ? FLAG.AT : 0)]), c];
    if (attested) {
      const len = Buffer.alloc(2); len.writeUInt16BE(this.credId.length, 0);
      parts.push(Buffer.alloc(16), len, this.credId, cbor(this.coseKey()));
    }
    return Buffer.concat(parts);
  }

  clientData({ type, challenge, origin = this.origin, extra = {} }) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...extra }), 'utf8');
  }

  /** navigator.credentials.create() result, serialized the way the frontend sends it. */
  create({ challenge, rpId, origin, flags, type = 'webauthn.create', fmt = 'none' } = {}) {
    const cd = this.clientData({ type, challenge, origin });
    const ad = this.authData({ rpId, flags, counter: 0, attested: true });
    const att = cbor(new Map([['fmt', fmt], ['attStmt', new Map()], ['authData', ad]]));
    return { id: this.id, rawId: this.id, type: 'public-key', response: { clientDataJSON: b64u(cd), attestationObject: b64u(att) } };
  }

  /** navigator.credentials.get() result. The counter increases unless `counter` is given. */
  get({ challenge, rpId, origin, flags, counter, type = 'webauthn.get', extra } = {}) {
    if (counter === undefined) { this.signCount += 1; counter = this.signCount; }
    const cd = this.clientData({ type, challenge, origin, extra });
    const ad = this.authData({ rpId, flags, counter });
    const data = Buffer.concat([ad, sha256(cd)]);
    const signature = this.alg === -8 ? sign(null, data, this.privateKey) : sign('sha256', data, this.privateKey);
    return { id: this.id, rawId: this.id, type: 'public-key', response: { clientDataJSON: b64u(cd), authenticatorData: b64u(ad), signature: b64u(signature) } };
  }
}
