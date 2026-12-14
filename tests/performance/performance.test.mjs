// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Performance smoke tests with generous bounds; they catch accidental quadratic behavior.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir, writeTree, scriptedEnv, makeRuntime } from '../helpers.mjs';
import { discover } from '../../runtime/discovery/discovery-engine.mjs';

test('task engine: 300 tasks with dependencies created and scheduled quickly', () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    const started = Date.now();
    const specs = Array.from({ length: 300 }, (_, i) => ({ title: `T${i}`, objective: `o${i}` }));
    const created = rt.tasks.createMany(specs);
    for (let i = 1; i < 50; i++) rt.tasks.addDependency(created[i].id, created[i - 1].id);
    const ready = rt.tasks.ready();
    const ms = Date.now() - started;
    assert.equal(ready.length, 251);
    assert.ok(ms < 15000, `took ${ms}ms`);
  } finally { t.cleanup(); }
});

test('discovery: 3000-file workspace scanned within bounds', async () => {
  const t = tempDir();
  try {
    const files = { 'package.json': { name: 'big' } };
    for (let i = 0; i < 3000; i++) files[join('src', `m${i % 30}`, `f${i}.js`)] = '';
    writeTree(t.dir, files);
    const started = Date.now();
    const p = await discover(t.dir, { probeTools: false });
    assert.equal(p.stats.files, 3001);
    assert.ok(Date.now() - started < 10000);
  } finally { t.cleanup(); }
});
