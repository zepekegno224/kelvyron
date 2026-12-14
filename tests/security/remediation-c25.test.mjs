// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for remediation cycle 2.5 (independent audit 4.4: A44-01, A44-03, A44-04, A44-05).
// Disposable fixtures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, statSync, chmodSync, existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tempDir } from '../helpers.mjs';
import { readRegularFile } from '../../runtime/core/config/config.mjs';
import { detectVersion } from '../../installer/migration/migration.mjs';
import { createLockFile, removeGuardIf } from '../../runtime/core/util/fs.mjs';
import { loadSigningKey } from '../../runtime/security/authorization-store.mjs';

test('A44-01: readers refuse a FIFO config without blocking, and cap the size', () => {
  const t = tempDir('c25-fifo');
  mkdirSync(join(t.dir, '.bootstrap'), { recursive: true });
  const cfg = join(t.dir, '.bootstrap', 'config.json');
  assert.equal(spawnSync('mkfifo', [cfg]).status, 0);
  const t0 = Date.now();
  const r = readRegularFile(cfg);
  assert.ok(r.notRegular && !r.buf);
  const v = detectVersion(t.dir);
  assert.equal(v.version, 'unknown');
  assert.match(v.evidence.join(' '), /not a regular file/);
  assert.ok(Date.now() - t0 < 2000, 'must not block');
  const big = join(t.dir, 'big.json'); writeFileSync(big, 'x'.repeat(2048));
  assert.ok(readRegularFile(big, { maxBytes: 1024 }).tooLarge);
});

test('A44-05: a fresh guard is never removed by a stale observation', () => {
  const t = tempDir('c25-guard');
  const guard = join(t.dir, 'x.lock.reap');
  const stale = { pid: 999999, at: 1 };
  createLockFile(guard, { pid: process.pid, at: 2, nonce: 'fresh' });
  assert.equal(removeGuardIf(guard, stale), false);
  assert.equal(JSON.parse(readFileSync(guard, 'utf8')).nonce, 'fresh');
  assert.equal(removeGuardIf(guard, { pid: process.pid, at: 2, nonce: 'fresh' }), true);
  assert.equal(existsSync(guard), false);
});

test('A44-04: key files and projects/ modes are repaired on load', () => {
  const t = tempDir('c25-keys');
  const home = join(t.dir, 'home');
  loadSigningKey(home);
  mkdirSync(join(home, 'projects'), { recursive: true });
  const key = join(home, 'keys', 'approval.key');
  chmodSync(key, 0o644); chmodSync(join(home, 'projects'), 0o755);
  loadSigningKey(home);
  assert.equal(statSync(key).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, 'projects')).mode & 0o777, 0o700);
});
