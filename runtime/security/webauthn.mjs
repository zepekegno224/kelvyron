// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// WebAuthn (passkey) verification without dependencies, for the web UI login and the per-decision
// step-up (docs/security.md, "Web authentication and decisions"). Used by the local web authority
// (in-process mode) and by the approval daemon (daemon mode, which owns the passkey public keys).
//
// Scope, deliberately narrow:
//   - registration: attestation format "none" only (the server asks for attestation: "none"); no
//     attestation statement is trusted, so nothing about the authenticator model is claimed;
//   - algorithms: ES256 (COSE -7, P-256), EdDSA (COSE -8, Ed25519), RS256 (COSE -257, RSA >= 2048);
//   - checks: client data type, challenge (constant time), exact origin from an allowlist, no
//     cross-origin, rpId hash, user presence (UP) and user verification (UV) always required,
//     signature over authenticatorData || SHA-256(clientDataJSON), signature counter monotonic.
// Every parser is bounded and never throws anything but WebAuthnError on hostile input.
import { createHash, createPublicKey, verify as cryptoVerify, timingSafeEqual, constants as cryptoConstants } from 'node:crypto';

export const COSE_ALG = Object.freeze({ ES256: -7, EdDSA: -8, RS256: -257 });
export const SUPPORTED_ALGS = Object.freeze([-7, -8, -257]);
export const FLAGS = Object.freeze({ UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 });
export const LIMITS = Object.freeze({ clientDataBytes: 4096, authDataBytes: 4096, attestationBytes: 8192, signatureBytes: 1024, credentialIdBytes: 1023, b64uChars: 12000 });

export class WebAuthnError extends Error {
  constructor(message) { super(message); this.name = 'WebAuthnError'; this.code = 'WEBAUTHN'; }
}
const fail = (m) => { throw new WebAuthnError(m); };

// ------------------------------------------------------------------ base64url

const B64U = /^[A-Za-z0-9_-]*$/;
/** Strict base64url decoding: alphabet, length cap and canonical spelling (one spelling per value). */
export function b64uDecode(s, what = 'value', max = LIMITS.b64uChars) {
  if (typeof s !== 'string' || s.length === 0 || s.length > max || !B64U.test(s) || s.length % 4 === 1) fail(`${what} is not valid base64url`);
  const buf = Buffer.from(s, 'base64url');
  if (buf.toString('base64url') !== s) fail(`${what} is not canonical base64url`);
  return buf;
}
export const b64u = (buf) => Buffer.from(buf).toString('base64url');
export const sha256 = (data) => createHash('sha256').update(data).digest();

/** Constant-time comparison of two strings of any length (hashed first). */
export function sameString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return timingSafeEqual(sha256(Buffer.from(a, 'utf8')), sha256(Buffer.from(b, 'utf8'))) && a.length === b.length;
}

// ------------------------------------------------------------------ CBOR (subset)
//
// Decodes the subset WebAuthn uses: unsigned and negative integers, byte and text strings, arrays,
// maps (returned as Map), false, true, null. Floats, tags, indefinite lengths and undefined are
// refused. Depth and item counts are bounded.

export function decodeCbor(buf, offset = 0, { maxDepth = 6, maxItems = 512 } = {}) {
  let items = 0;
  const need = (n, at) => { if (at + n > buf.length) fail('CBOR data is truncated'); };
  const readLen = (info, at) => {
    if (info < 24) return [info, at];
    if (info === 24) { need(1, at); return [buf[at], at + 1]; }
    if (info === 25) { need(2, at); return [buf.readUInt16BE(at), at + 2]; }
    if (info === 26) { need(4, at); return [buf.readUInt32BE(at), at + 4]; }
    if (info === 27) {
      need(8, at); const hi = buf.readUInt32BE(at); const lo = buf.readUInt32BE(at + 4);
      if (hi > 0x1fffff) fail('CBOR integer is too large');
      return [hi * 2 ** 32 + lo, at + 8];
    }
    fail('CBOR indefinite lengths and reserved values are not accepted');
  };
  const item = (at, depth) => {
    if (depth > maxDepth) fail('CBOR data is nested too deeply');
    if (++items > maxItems) fail('CBOR data has too many items');
    need(1, at);
    const major = buf[at] >> 5; const info = buf[at] & 0x1f;
    if (major === 7) {
      if (info === 20) return [false, at + 1];
      if (info === 21) return [true, at + 1];
      if (info === 22) return [null, at + 1];
      fail('CBOR simple value or float is not accepted');
    }
    const [len, p] = readLen(info, at + 1);
    switch (major) {
      case 0: return [len, p];
      case 1: return [-1 - len, p];
      case 2: need(len, p); return [Buffer.from(buf.subarray(p, p + len)), p + len];
      case 3: {
        need(len, p);
        const bytes = buf.subarray(p, p + len);
        const text = bytes.toString('utf8');
        if (!Buffer.from(text, 'utf8').equals(bytes)) fail('CBOR text is not valid UTF-8');
        return [text, p + len];
      }
      case 4: {
        if (len > maxItems) fail('CBOR array is too long');
        const out = []; let q = p;
        for (let i = 0; i < len; i++) { const [v, n] = item(q, depth + 1); out.push(v); q = n; }
        return [out, q];
      }
      case 5: {
        if (len > maxItems) fail('CBOR map is too long');
        const out = new Map(); let q = p;
        for (let i = 0; i < len; i++) {
          const [k, n1] = item(q, depth + 1);
          if (typeof k !== 'number' && typeof k !== 'string') fail('CBOR map key must be an integer or a text string');
          if (out.has(k)) fail('CBOR map has a duplicate key');
          const [v, n2] = item(n1, depth + 1);
          out.set(k, v); q = n2;
        }
        return [out, q];
      }
      default: fail('CBOR tags are not accepted');
    }
    return null;
  };
  const [value, end] = item(offset, 0);
  return { value, end };
}

/** Decodes exactly one CBOR item filling the whole buffer. */
export function decodeCborAll(buf, what = 'CBOR data') {
  const { value, end } = decodeCbor(buf);
  if (end !== buf.length) fail(`${what} has trailing bytes`);
  return value;
}

// ------------------------------------------------------------------ authenticator data

/** Parses authenticatorData (WebAuthn section 6.1). */
export function parseAuthData(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 37 || buf.length > LIMITS.authDataBytes) fail('authenticator data has an invalid length');
  const flags = buf[32];
  const out = {
    rpIdHash: buf.subarray(0, 32), flags, signCount: buf.readUInt32BE(33),
    up: Boolean(flags & FLAGS.UP), uv: Boolean(flags & FLAGS.UV), be: Boolean(flags & FLAGS.BE), bs: Boolean(flags & FLAGS.BS),
    at: Boolean(flags & FLAGS.AT), ed: Boolean(flags & FLAGS.ED), attested: null, extensions: null,
  };
  let off = 37;
  if (out.at) {
    if (buf.length < off + 18) fail('attested credential data is truncated');
    const aaguid = buf.subarray(off, off + 16); off += 16;
    const idLen = buf.readUInt16BE(off); off += 2;
    if (idLen < 16 || idLen > LIMITS.credentialIdBytes) fail('credential id has an invalid length');
    if (buf.length < off + idLen) fail('credential id is truncated');
    const credentialId = Buffer.from(buf.subarray(off, off + idLen)); off += idLen;
    const { value: coseKey, end } = decodeCbor(buf, off);
    if (!(coseKey instanceof Map)) fail('credential public key is not a COSE map');
    off = end;
    out.attested = { aaguid: Buffer.from(aaguid).toString('hex'), credentialId, coseKey };
  }
  if (out.ed) {
    const { value, end } = decodeCbor(buf, off);
    if (!(value instanceof Map)) fail('extensions are not a CBOR map');
    out.extensions = value; off = end;
  }
  if (off !== buf.length) fail('authenticator data has trailing bytes');
  return out;
}

// ------------------------------------------------------------------ COSE keys

const fixed = (v, n, what) => { if (!Buffer.isBuffer(v) || v.length !== n) fail(`${what} must be ${n} bytes`); return v; };

/** COSE_Key (Map) to { alg, jwk } for the supported algorithms; refuses anything else. */
export function coseToJwk(cose) {
  if (!(cose instanceof Map)) fail('COSE key must be a map');
  const kty = cose.get(1); const alg = cose.get(3);
  if (!SUPPORTED_ALGS.includes(alg)) fail('credential algorithm is not supported (ES256, EdDSA or RS256 only)');
  let jwk;
  if (alg === COSE_ALG.ES256) {
    if (kty !== 2 || cose.get(-1) !== 1) fail('ES256 credential must be an EC2 P-256 key');
    jwk = { kty: 'EC', crv: 'P-256', x: b64u(fixed(cose.get(-2), 32, 'EC x')), y: b64u(fixed(cose.get(-3), 32, 'EC y')) };
  } else if (alg === COSE_ALG.EdDSA) {
    if (kty !== 1 || cose.get(-1) !== 6) fail('EdDSA credential must be an OKP Ed25519 key');
    jwk = { kty: 'OKP', crv: 'Ed25519', x: b64u(fixed(cose.get(-2), 32, 'Ed25519 x')) };
  } else {
    const n = cose.get(-1); const e = cose.get(-2);
    if (kty !== 3 || !Buffer.isBuffer(n) || !Buffer.isBuffer(e)) fail('RS256 credential must be an RSA key');
    if (n.length < 256 || n.length > 512 || e.length < 1 || e.length > 8) fail('RSA key size is not accepted (2048 to 4096 bits)');
    jwk = { kty: 'RSA', n: b64u(n), e: b64u(e) };
  }
  keyFromJwk(jwk); // proves the point is on the curve / the key parses
  return { alg, jwk };
}

export function keyFromJwk(jwk) {
  try { return createPublicKey({ key: jwk, format: 'jwk' }); } catch { return fail('credential public key is invalid'); }
}

// ------------------------------------------------------------------ client data

/** Parses and checks clientDataJSON. `challenge` is the expected base64url challenge. */
export function checkClientData(buf, { type, challenge, origins }) {
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > LIMITS.clientDataBytes) fail('client data has an invalid length');
  let c;
  try { c = JSON.parse(buf.toString('utf8')); } catch { fail('client data is not JSON'); }
  if (!c || typeof c !== 'object' || Array.isArray(c)) fail('client data is not an object');
  if (c.type !== type) fail(`client data type must be ${type}`);
  if (typeof challenge !== 'string' || !challenge || !sameString(c.challenge, challenge)) fail('challenge does not match');
  if (typeof c.origin !== 'string' || !Array.isArray(origins) || !origins.includes(c.origin)) fail('origin is not allowed');
  if (c.crossOrigin === true || c.topOrigin !== undefined) fail('cross-origin ceremonies are not accepted');
  return c;
}

function checkFlagsAndRp(ad, rpId) {
  if (typeof rpId !== 'string' || !rpId) fail('rpId is not configured');
  if (!timingSafeEqual(ad.rpIdHash, sha256(Buffer.from(rpId, 'utf8')))) fail('rpId hash does not match');
  if (!ad.up) fail('user presence flag (UP) is not set');
  if (!ad.uv) fail('user verification flag (UV) is not set; user verification is required');
}

// ------------------------------------------------------------------ ceremonies

/**
 * Registration (navigator.credentials.create) with attestation "none".
 * Returns the credential record to store (public data only).
 */
export function verifyRegistration({ credentialId, clientDataJSON, attestationObject, challenge, origins, rpId }) {
  const cd = b64uDecode(clientDataJSON, 'clientDataJSON', LIMITS.clientDataBytes * 2);
  const ao = b64uDecode(attestationObject, 'attestationObject', LIMITS.attestationBytes * 2);
  if (ao.length > LIMITS.attestationBytes) fail('attestation object is too large');
  const client = checkClientData(cd, { type: 'webauthn.create', challenge, origins });
  const att = decodeCborAll(ao, 'attestation object');
  if (!(att instanceof Map)) fail('attestation object is not a map');
  if (att.get('fmt') !== 'none') fail('only attestation format "none" is accepted');
  const stmt = att.get('attStmt');
  if (!(stmt instanceof Map) || stmt.size !== 0) fail('attestation statement must be empty for format "none"');
  const authData = att.get('authData');
  if (!Buffer.isBuffer(authData)) fail('authenticator data is missing');
  const ad = parseAuthData(authData);
  checkFlagsAndRp(ad, rpId);
  if (!ad.attested) fail('attested credential data is missing');
  const id = b64u(ad.attested.credentialId);
  if (credentialId !== undefined && credentialId !== id) fail('credential id does not match the attested credential');
  const { alg, jwk } = coseToJwk(ad.attested.coseKey);
  return { credentialId: id, alg, publicKeyJwk: jwk, signCount: ad.signCount, aaguid: ad.attested.aaguid, backupEligible: ad.be, backedUp: ad.bs, origin: client.origin };
}

/**
 * Assertion (navigator.credentials.get) against a stored credential { publicKeyJwk, alg, signCount }.
 * Returns { signCount } to store. The caller persists it before honouring the assertion.
 */
export function verifyAssertion({ credential, clientDataJSON, authenticatorData, signature, challenge, origins, rpId }) {
  if (!credential || !SUPPORTED_ALGS.includes(credential.alg)) fail('unknown credential');
  const cd = b64uDecode(clientDataJSON, 'clientDataJSON', LIMITS.clientDataBytes * 2);
  const adBuf = b64uDecode(authenticatorData, 'authenticatorData', LIMITS.authDataBytes * 2);
  const sig = b64uDecode(signature, 'signature', LIMITS.signatureBytes * 2);
  if (sig.length > LIMITS.signatureBytes) fail('signature is too large');
  checkClientData(cd, { type: 'webauthn.get', challenge, origins });
  const ad = parseAuthData(adBuf);
  checkFlagsAndRp(ad, rpId);
  if (ad.at) fail('an assertion must not carry attested credential data');
  const key = keyFromJwk(credential.publicKeyJwk);
  // The stored key must still be of the type and size its algorithm requires (defense in depth if
  // the store was edited after registration).
  const kt = { [COSE_ALG.ES256]: 'ec', [COSE_ALG.EdDSA]: 'ed25519', [COSE_ALG.RS256]: 'rsa' }[credential.alg];
  if (key.asymmetricKeyType !== kt) fail('stored credential key does not match its algorithm');
  if (kt === 'ec' && key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') fail('stored credential key is not P-256');
  if (kt === 'rsa' && !(key.asymmetricKeyDetails?.modulusLength >= 2048 && key.asymmetricKeyDetails.modulusLength <= 4096)) fail('stored RSA key size is not accepted');
  const data = Buffer.concat([adBuf, sha256(cd)]);
  let ok = false;
  try {
    if (credential.alg === COSE_ALG.ES256) ok = cryptoVerify('sha256', data, { key, dsaEncoding: 'der' }, sig);
    else if (credential.alg === COSE_ALG.EdDSA) ok = cryptoVerify(null, data, key, sig);
    else ok = cryptoVerify('sha256', data, { key, padding: cryptoConstants.RSA_PKCS1_PADDING }, sig);
  } catch { ok = false; }
  if (!ok) fail('signature is invalid');
  const stored = Number.isInteger(credential.signCount) ? credential.signCount : 0;
  // Counter (WebAuthn 6.1.1): when either side is non-zero the new value must be strictly greater.
  // A regression means a cloned authenticator or a replayed assertion: refused.
  if ((ad.signCount !== 0 || stored !== 0) && ad.signCount <= stored) fail('signature counter did not increase (possible cloned authenticator or replay)');
  return { signCount: ad.signCount, backedUp: ad.bs };
}

/** Normalizes the JSON a browser sends for a PublicKeyCredential (see frontend/src/services/auth/webauthn.ts). */
export function readAssertionBody(c) {
  if (!c || typeof c !== 'object') fail('credential is missing');
  const r = c.response && typeof c.response === 'object' ? c.response : {};
  if (typeof c.id !== 'string') fail('credential id is missing');
  b64uDecode(c.id, 'credential id', 2048);
  return { id: c.id, clientDataJSON: r.clientDataJSON, authenticatorData: r.authenticatorData, signature: r.signature };
}
export function readAttestationBody(c) {
  if (!c || typeof c !== 'object') fail('credential is missing');
  const r = c.response && typeof c.response === 'object' ? c.response : {};
  if (typeof c.id !== 'string') fail('credential id is missing');
  b64uDecode(c.id, 'credential id', 2048);
  return { id: c.id, clientDataJSON: r.clientDataJSON, attestationObject: r.attestationObject };
}
