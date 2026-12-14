// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// TOTP (RFC 6238 over RFC 4226 HOTP), node:crypto only. Opt-in login fallback for the web UI,
// always combined with the approver passphrase. A TOTP code cannot bind the content of a decision,
// so a TOTP session can never decide an approval (that needs a passkey step-up).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP = Object.freeze({ stepSeconds: 30, digits: 6, window: 1, secretBytes: 20 });

export function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s) {
  const clean = String(s).toUpperCase().replace(/[\s=-]/g, '');
  if (!/^[A-Z2-7]+$/.test(clean) || clean.length > 128) throw new Error('invalid base32 secret');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    value = (value << 5) | ALPHABET.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newTotpSecret = () => base32Encode(randomBytes(TOTP.secretBytes));

/** HOTP value for a counter (RFC 4226 dynamic truncation), as a zero-padded string. */
export function hotp(secretB32, counter, digits = TOTP.digits) {
  const key = base32Decode(secretB32);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const h = createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const totpCounter = (nowMs) => Math.floor(nowMs / 1000 / TOTP.stepSeconds);
export const totpAt = (secretB32, nowMs) => hotp(secretB32, totpCounter(nowMs));

/**
 * Checks a code within +-window steps. Replay protection: the matched counter must be strictly
 * greater than lastCounter (a code is usable once). Returns the matched counter, or null.
 */
export function verifyTotp(secretB32, code, { nowMs, lastCounter = -1, window = TOTP.window } = {}) {
  if (typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return null;
  const c = totpCounter(nowMs);
  let matched = null;
  for (let d = -window; d <= window; d++) {
    const ctr = c + d;
    if (ctr <= lastCounter) continue;
    if (timingSafeEqual(Buffer.from(hotp(secretB32, ctr)), Buffer.from(code)) && matched === null) matched = ctr;
  }
  return matched;
}

export function otpauthUri(secretB32, { issuer = 'KELVYRON', account = 'bootstrap-owner' } = {}) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP.digits}&period=${TOTP.stepSeconds}`;
}
