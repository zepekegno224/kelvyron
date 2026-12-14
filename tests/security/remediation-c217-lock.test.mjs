// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cycle 2.17: the integrity manifest of a non-git workspace leaves out the short-lived files another
// Bootstrap process creates next to the writer lock while it waits, and nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { takeManifest, diffManifests } from '../../runtime/security/workspace-manifest.mjs';
import { WRITER_LOCK_TRANSIENT } from '../../runtime/core/execution/mission-service.mjs';

test('C217: writer lock transient files are excluded from the manifest, other files in the lock directory are reported', () => {
  const ws = mkdtempSync(join(tmpdir(), 'c217-lock-'));
  try {
    const dir = join(ws, '.kelvyron', 'workspace-lock');
    mkdirSync(dir, { recursive: true });
    const lock = '.kelvyron/workspace-lock/writer.lock';
    const exclude = [lock, WRITER_LOCK_TRANSIENT];
    writeFileSync(join(ws, lock), '{}');
    writeFileSync(join(ws, `${lock}.2118439.b5a9efac0b9b.new`), '{}');
    writeFileSync(join(ws, `${lock}.reap`), '{}');
    const before = takeManifest(ws, { exclude });
    rmSync(join(ws, `${lock}.2118439.b5a9efac0b9b.new`));
    rmSync(join(ws, `${lock}.reap`));
    writeFileSync(join(ws, `${lock}.reap.42.0123456789ab.claim`), '{}');
    writeFileSync(join(ws, `${lock}.orphan`), '{}');
    writeFileSync(join(ws, `${lock}.1.0123456789ab.new.sh`), '{}');
    writeFileSync(join(dir, 'hidden.txt'), 'x');
    const d = diffManifests(before, takeManifest(ws, { exclude }));
    assert.deepEqual(d.deleted, []);
    assert.deepEqual(d.added.sort(), [`${lock}.1.0123456789ab.new.sh`, `${lock}.orphan`, '.kelvyron/workspace-lock/hidden.txt'].sort());
    for (const n of ['writer.lockx', 'writer.lock.0.0123456789ab.new', 'writer.lock.1.0123456789AB.new', 'writer.lock.1.0123456789ab.tmp']) assert.equal(WRITER_LOCK_TRANSIENT.test(`.kelvyron/workspace-lock/${n}`), false, n);
    assert.equal(WRITER_LOCK_TRANSIENT.test(`sub/${lock}.1.0123456789ab.new`), false);
    // The location used before the rename is not KELVYRON's lock any more: a file there is an ordinary change.
    assert.equal(WRITER_LOCK_TRANSIENT.test('.bootstrap/workspace-lock/writer.lock'), false);
  } finally { rmSync(ws, { recursive: true, force: true }); }
});
