// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Zero-dependency WebAuthn, CBOR, TOTP and decision-binding primitives (cycle 2.15).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { decodeCborAll, b64uDecode, parseAuthData, coseToJwk, verifyAssertion, verifyRegistration, WebAuthnError } from '../../runtime/security/webauthn.mjs';
import { base32Encode, base32Decode, hotp, totpAt, verifyTotp } from '../../runtime/security/totp.mjs';
import { decisionBinding, bindingChallenge, isBinding } from '../../runtime/security/web-binding.mjs';
import { cbor, SoftAuthenticator, FLAG } from '../fixtures/soft-authenticator.mjs';

test('CBOR: the subset decodes; duplicates, indefinite lengths, floats, tags and trailing bytes are refused', () => {
  const m = decodeCborAll(cbor(new Map([['a', 1], [-2, Buffer.from([1, 2])], ['list', [1, -3, 'x']]])));
  assert.equal(m.get('a'), 1); assert.deepEqual([...m.get(-2)], [1, 2]); assert.deepEqual(m.get('list'), [1, -3, 'x']);
  assert.throws(() => decodeCborAll(Buffer.from([0xa2, 0x61, 0x61, 0x01, 0x61, 0x61, 0x02])), WebAuthnError, 'duplicate key');
  assert.throws(() => decodeCborAll(Buffer.from([0x9f, 0x01, 0xff])), WebAuthnError, 'indefinite array');
  assert.throws(() => decodeCborAll(Buffer.from([0xfb, 0, 0, 0, 0, 0, 0, 0, 0])), WebAuthnError, 'float');
  assert.throws(() => decodeCborAll(Buffer.from([0xc1, 0x01])), WebAuthnError, 'tag');
  assert.throws(() => decodeCborAll(Buffer.concat([cbor(1), Buffer.from([0])])), WebAuthnError, 'trailing');
  assert.throws(() => decodeCborAll(Buffer.from([0x5a, 0xff, 0xff, 0xff, 0xff])), WebAuthnError, 'length beyond the buffer');
  let deep = cbor(1); for (let i = 0; i < 20; i++) deep = Buffer.concat([Buffer.from([0x81]), deep]);
  assert.throws(() => decodeCborAll(deep), WebAuthnError, 'nesting depth');
});

test('base64url decoding is strict and canonical', () => {
  assert.deepEqual([...b64uDecode('AQI')], [1, 2]);
  for (const bad of ['AQI=', 'AQ+I', 'A', '', 'AQJ', 42]) assert.throws(() => b64uDecode(bad), WebAuthnError, String(bad));
});

test('authenticator data parsing and COSE keys (ES256, Ed25519; unsupported algorithms refused)', () => {
  const a = new SoftAuthenticator();
  const ad = parseAuthData(a.authData({ attested: true, counter: 7 }));
  assert.equal(ad.signCount, 7); assert.equal(ad.up, true); assert.equal(ad.uv, true); assert.equal(ad.attested !== undefined, true);
  assert.throws(() => parseAuthData(Buffer.alloc(36)), WebAuthnError);
  assert.equal(coseToJwk(a.coseKey()).jwk.kty, 'EC');
  assert.equal(coseToJwk(new SoftAuthenticator({ alg: -8 }).coseKey()).jwk.kty, 'OKP');
  assert.throws(() => coseToJwk(new Map([[1, 2], [3, -35], [-1, 2]])), WebAuthnError, 'ES384 is not accepted');
});

test('registration: format "none" only, empty statement, user verification required', () => {
  const a = new SoftAuthenticator();
  const ch = 'Y2hhbGxlbmdlLWNoYWxsZW5nZS1jaGFsbGVuZ2UtMDE';
  const ok = a.create({ challenge: ch });
  const base = { challenge: ch, origins: [a.origin], rpId: 'localhost' };
  const r = verifyRegistration({ credentialId: ok.id, clientDataJSON: ok.response.clientDataJSON, attestationObject: ok.response.attestationObject, ...base });
  assert.equal(r.alg, -7); assert.equal(r.credentialId, a.id);
  const packed = a.create({ challenge: ch, fmt: 'packed' });
  assert.throws(() => verifyRegistration({ credentialId: packed.id, clientDataJSON: packed.response.clientDataJSON, attestationObject: packed.response.attestationObject, ...base }), /attestation format/);
  assert.throws(() => verifyRegistration({ credentialId: 'AAAA', clientDataJSON: ok.response.clientDataJSON, attestationObject: ok.response.attestationObject, ...base }), WebAuthnError, 'credential id mismatch');
});

test('assertion: signature, counter monotonicity, and an RS256 key below 2048 bits is refused', () => {
  const a = new SoftAuthenticator();
  const jwk = a.publicKey.export({ format: 'jwk' });
  const cred = { publicKeyJwk: jwk, alg: -7, signCount: 0 };
  const g = a.get({ challenge: 'abc' });
  const args = { credential: cred, clientDataJSON: g.response.clientDataJSON, authenticatorData: g.response.authenticatorData, signature: g.response.signature, challenge: 'abc', origins: [a.origin], rpId: 'localhost' };
  assert.equal(verifyAssertion(args).signCount, 1);
  assert.throws(() => verifyAssertion({ ...args, credential: { ...cred, signCount: 1 } }), /counter/);
  assert.throws(() => verifyAssertion({ ...args, challenge: 'abd' }), /challenge/);
  // Zero counters on both sides are allowed (authenticators without a counter).
  const z = a.get({ challenge: 'zz', counter: 0 });
  assert.equal(verifyAssertion({ ...args, clientDataJSON: z.response.clientDataJSON, authenticatorData: z.response.authenticatorData, signature: z.response.signature, challenge: 'zz' }).signCount, 0);
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
  const ad = a.authData({ counter: 9 }); const cd = a.clientData({ type: 'webauthn.get', challenge: 'rsa' });
  const sig = sign('sha256', Buffer.concat([ad, createHash('sha256').update(cd).digest()]), privateKey);
  assert.throws(() => verifyAssertion({ credential: { publicKeyJwk: publicKey.export({ format: 'jwk' }), alg: -257, signCount: 0 }, clientDataJSON: cd.toString('base64url'), authenticatorData: ad.toString('base64url'), signature: sig.toString('base64url'), challenge: 'rsa', origins: [a.origin], rpId: 'localhost' }), WebAuthnError);
  const noUv = a.get({ challenge: 'abc', flags: FLAG.UP });
  assert.throws(() => verifyAssertion({ ...args, authenticatorData: noUv.response.authenticatorData, clientDataJSON: noUv.response.clientDataJSON, signature: noUv.response.signature }), /verification/i);
});

test('TOTP: RFC 4226/6238 vectors, window of one step, a code is accepted once', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  assert.deepEqual([0, 1, 2, 3].map((c) => hotp(secret, c)), ['755224', '287082', '359152', '969429']);
  assert.equal(hotp(secret, 1, 8), '94287082'); // RFC 6238 T=59s, SHA-1
  const now = 1_700_000_000_000;
  const code = totpAt(secret, now);
  const ctr = verifyTotp(secret, code, { nowMs: now });
  assert.ok(ctr > 0);
  assert.equal(verifyTotp(secret, code, { nowMs: now, lastCounter: ctr }), null, 'replay refused');
  assert.equal(verifyTotp(secret, code, { nowMs: now + 30_000 }), ctr, 'one step of clock skew tolerated');
  assert.equal(verifyTotp(secret, code, { nowMs: now + 90_000 }), null);
  for (const bad of ['12345', '1234567', 'abcdef', 123456]) assert.equal(verifyTotp(secret, bad, { nowMs: now }), null);
});

test('decision binding: canonical, digest changes with every bound field', () => {
  const approval = { id: 'apr-1', action: 'deploy', target: 'prod', environment: 'local', scope: 'prod', class: 'EXTERNAL', context: { taskId: 'task-1' } };
  const b = decisionBinding({ approval, decision: 'APPROVE', expiresInMinutes: 10, maxUses: 1, reason: 'ok', nonce: 'n', rpId: 'localhost', issuedAt: 'a', notAfter: 'b' });
  assert.ok(isBinding(b));
  const d0 = bindingChallenge(b);
  assert.equal(bindingChallenge(JSON.parse(JSON.stringify(b))), d0, 'key order does not matter');
  for (const change of [{ decision: 'REJECT' }, { reason: 'ok!' }, { nonce: 'm' }, { grant: { expiresInMinutes: 11, maxUses: 1 } }, { approval: { ...b.approval, target: 'prod2' } }, { approval: { ...b.approval, class: 'SENSITIVE' } }]) {
    assert.notEqual(bindingChallenge({ ...b, ...change }), d0, JSON.stringify(change));
  }
  assert.equal(isBinding({ ...b, kind: 'other' }), false);
  assert.equal(isBinding({ ...b, reason: 'x'.repeat(9000) }), false);
});
