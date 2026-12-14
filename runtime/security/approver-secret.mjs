// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Human approver passphrase (audit N-05). Terminal detection and environment markers do not prove
// that a human is present: an unconfined agent can unset markers and fake a terminal (script(1)).
// Protected decisions therefore require a passphrase that only the human knows. It is stored as a
// scrypt hash in <BOOTSTRAP_HOME>/keys/approver.json (0600, hidden from managed sandboxes), read
// from the controlling terminal without echo, never from arguments or the environment, and
// failed attempts are throttled.
//
// Limit (documented in docs/security.md): an agent running unconfined as the same user (AGENT_FIRST)
// can read the hash and try to guess the passphrase offline, and can read the signing keys
// directly. Only a separate system identity closes that; this module removes the cheap self-grant.
import { readFileSync, mkdirSync, openSync, closeSync, readSync, writeSync } from 'node:fs';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { globalHome } from '../core/paths.mjs';
import { atomicWriteJson } from '../core/util/fs.mjs';
import { BootstrapError } from '../core/util/errors.mjs';

const PARAMS = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const MIN_LENGTH = 12;
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
import { assertKeysDir } from './authorization-store.mjs';
import { readRegularFile } from '../core/util/fs.mjs';

const fileOf = (env) => join(globalHome(env), 'keys', 'approver.json');
// Bounded regular-file read inside a verified keys/ directory: a FIFO or a symbolic link there
// cannot block or redirect the approver check (audit A46-04).
const read = (env) => { assertKeysDir(globalHome(env)); const r = readRegularFile(fileOf(env), { maxBytes: 64 * 1024, noFollow: true }); if (!r.buf) return null; try { return JSON.parse(r.buf.toString('utf8')); } catch { return null; } };
const write = (env, rec) => { mkdirSync(join(globalHome(env), 'keys'), { recursive: true, mode: 0o700 }); atomicWriteJson(fileOf(env), rec, 0o600); };
const hash = (pass, salt) => scryptSync(pass.normalize('NFKC'), Buffer.from(salt, 'hex'), 32, PARAMS);

export function isApproverConfigured(env = process.env) { const r = read(env); return Boolean(r?.hash && r?.salt); }

export function setApproverPassphrase(env, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_LENGTH) throw new BootstrapError('INVALID_INPUT', `The approver passphrase needs at least ${MIN_LENGTH} characters`);
  const salt = randomBytes(16).toString('hex');
  write(env, { version: 1, salt, hash: hash(passphrase, salt).toString('hex'), createdAt: new Date().toISOString(), failures: [] });
}

export function verifyApproverPassphrase(env, passphrase) {
  const rec = read(env);
  if (!rec?.hash) throw new BootstrapError('UNAUTHORIZED', 'No approver passphrase is configured. Run "bootstrap approval passphrase" yourself in a terminal first.');
  const now = Date.now();
  const recent = (rec.failures ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_FAILURES) throw new BootstrapError('UNAUTHORIZED', 'Too many wrong approver passphrases; protected decisions are locked for 15 minutes');
  const ok = typeof passphrase === 'string' && timingSafeEqual(hash(passphrase, rec.salt), Buffer.from(rec.hash, 'hex'));
  write(env, { ...rec, failures: ok ? [] : [...recent, now] });
  if (!ok) throw new BootstrapError('UNAUTHORIZED', 'Wrong approver passphrase; nothing was changed');
  return true;
}

// Reads a line from the controlling terminal with echo disabled (raw mode). Never reads stdin.
export function readSecretFromTty(prompt) {
  let fd;
  try { fd = openSync('/dev/tty', 'r+'); } catch { throw new BootstrapError('UNAUTHORIZED', 'Protected decisions require a controlling terminal'); }
  try {
    writeSync(fd, prompt);
    const sttyOff = spawnSync('stty', ['-echo'], { stdio: [fd, 'ignore', 'ignore'] });
    let out = '';
    try {
      const buf = Buffer.alloc(1);
      for (;;) {
        const n = readSync(fd, buf, 0, 1, null);
        if (n <= 0) break;
        const c = buf.toString('utf8');
        if (c === '\n' || c === '\r') break;
        out += c;
        if (out.length > 1024) break;
      }
    } finally {
      if (sttyOff.status === 0) spawnSync('stty', ['echo'], { stdio: [fd, 'ignore', 'ignore'] });
      writeSync(fd, '\n');
    }
    return out;
  } finally { closeSync(fd); }
}
