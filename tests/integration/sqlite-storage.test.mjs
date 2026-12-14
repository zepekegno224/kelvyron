// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// SQLite backend specifics. The whole suite also runs on SQLite with BOOTSTRAP_STORAGE=sqlite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { tempDir, scriptedEnv, makeRuntime, cli, REPO } from '../helpers.mjs';
import { testPaths } from '../helpers.mjs';

const sqliteRt = (dir) => makeRuntime(dir, scriptedEnv(dir, [], { BOOTSTRAP_STORAGE: 'sqlite' }));

test('sqlite: incremental writes, revisions, deletes, validation, no file until first write', async () => {
  const t = tempDir();
  try {
    const rt = sqliteRt(t.dir);
    assert.equal(rt.state.storage.kind, 'sqlite');
    assert.equal(rt.state.get('notes', 'x'), null);
    assert.equal(existsSync((await testPaths(t.dir)).stateDb), false, 'reads create nothing');
    rt.state.put('notes', { id: 'a', v: 1 }); rt.state.put('notes', { id: 'b', v: 2 });
    assert.equal(rt.state.revision('notes'), 2);
    rt.state.transact(['notes'], (s) => { s.notes.a.v = 10; delete s.notes.b; s.notes.c = { id: 'c', v: 3 }; });
    assert.deepEqual(rt.state.list('notes').map((n) => [n.id, n.v]).sort(), [['a', 10], ['c', 3]]);
    rt.state.transact(['notes'], (s) => { void Object.values(s.notes); });
    assert.equal(rt.state.revision('notes'), 3, 'reading everything without changes writes nothing');
    const task = rt.tasks.create({ title: 'T', objective: 'o' });
    assert.throws(() => rt.state.update('tasks', task.id, (x) => ({ ...x, status: 'NOT_A_STATUS' })), /Invalid tasks record/);
    assert.equal(rt.tasks.get(task.id).status, 'READY', 'failed write rolled back');
    const rows = new DatabaseSync((await testPaths(t.dir)).stateDb).prepare("SELECT count(*) AS n FROM items WHERE collection = 'notes'").get().n;
    assert.equal(rows, 2);
  } finally { t.cleanup(); }
});

test('sqlite: tampering by another connection is detected, checkpoint restore recovers', async () => {
  const t = tempDir();
  try {
    const rt = sqliteRt(t.dir);
    rt.state.put('notes', { id: 'a', v: 1 });
    const ck = rt.state.checkpoint('good');
    rt.state.put('notes', { id: 'a', v: 2 });
    const db = new DatabaseSync((await testPaths(t.dir)).stateDb);
    db.prepare("UPDATE items SET data = '{\"id\":\"a\",\"v\":999}' WHERE collection = 'notes'").run(); db.close();
    assert.throws(() => rt.state.get('notes', 'a'), /integrity check/);
    assert.equal(rt.state.verifyIntegrity().find((r) => r.collection === 'notes').status, 'FAIL');
    rt.state.restoreCheckpoint(ck.id);
    assert.equal(rt.state.get('notes', 'a').v, 1);
  } finally { t.cleanup(); }
});

test('sqlite: 6 processes x 40 updates, no lost update', async () => {
  const t = tempDir();
  try {
    const script = `
      import { createRuntime } from ${JSON.stringify(join(REPO, 'runtime/core/runtime.mjs'))};
      const rt = createRuntime(process.argv[1], { env: { ...process.env }, overrides: { storage: { backend: 'sqlite' } } });
      for (let i = 0; i < 40; i++) rt.state.transact(['counters'], (s) => { const c = s.counters.c ?? { id: 'c', n: 0 }; c.n += 1; s.counters.c = c; });
    `;
    const env = scriptedEnv(t.dir, [], { BOOTSTRAP_STORAGE: 'sqlite' });
    await Promise.all(Array.from({ length: 6 }, () => new Promise((res, rej) => {
      const p = spawn(process.execPath, ['--input-type=module', '-e', script, t.dir], { env, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = ''; p.stderr.on('data', (d) => { err += d; });
      p.on('close', (c) => (c === 0 ? res() : rej(new Error(err))));
    })));
    assert.equal(sqliteRt(t.dir).state.get('counters', 'c').n, 240);
  } finally { t.cleanup(); }
});

test('sqlite: dependency changes stay fast with 2000 tasks', () => {
  const t = tempDir();
  try {
    const rt = sqliteRt(t.dir);
    const c = rt.tasks.createMany(Array.from({ length: 2000 }, (_, i) => ({ title: `T${i}`, objective: 'o' })));
    const started = Date.now();
    for (let i = 1; i < 100; i++) rt.tasks.addDependency(c[i].id, c[i - 1].id);
    assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
    assert.throws(() => rt.tasks.addDependency(c[0].id, c[99].id), /Circular dependency/);
    assert.equal(rt.tasks.get(c[50].id).status, 'BLOCKED');
  } finally { t.cleanup(); }
});

test('default backend: new projects get sqlite (pinned in config), existing JSON state stays on file', async () => {
  const t = tempDir(); const u = tempDir();
  try {
    const env = scriptedEnv(t.dir, []); delete env.BOOTSTRAP_STORAGE;
    assert.equal(cli(['init', '--mode', 'GENERIC_MODE'], { cwd: t.dir, env }).code, 0);
    assert.equal(JSON.parse(readFileSync(join(t.dir, '.bootstrap/config.json'), 'utf8')).storage.backend, 'sqlite');
    assert.ok(existsSync((await testPaths(t.dir)).stateDb));
    assert.equal(existsSync(join((await testPaths(t.dir)).state, 'project.json')), false);
    // An older project: JSON state and no storage key in its config.
    const envU = scriptedEnv(u.dir, []); delete envU.BOOTSTRAP_STORAGE;
    mkdirSync(join(u.dir, '.bootstrap/state'), { recursive: true });
    const legacy = makeRuntime(u.dir, { ...envU, BOOTSTRAP_STORAGE: 'file' });
    legacy.state.put('notes', { id: 'n', v: 1 });
    assert.equal(makeRuntime(u.dir, envU).state.storage.kind ?? 'file', 'file');
    assert.equal(makeRuntime(u.dir, envU).state.get('notes', 'n').v, 1);
  } finally { t.cleanup(); u.cleanup(); }
});

test('CLI: storage migrate file to sqlite and back, moving stale copies aside', async () => {
  const t = tempDir();
  try {
    const env = scriptedEnv(t.dir, []);
    delete env.BOOTSTRAP_STORAGE;
    // Start from file storage, as an existing project would be.
    assert.equal(cli(['config', 'set', 'storage.backend', 'file'], { cwd: t.dir, env }).code, 0);
    assert.equal(cli(['init', '--mode', 'GENERIC_MODE'], { cwd: t.dir, env }).code, 0);
    assert.equal(cli(['task', 'create', '--title', 'Write notes', '--objective', 'notes'], { cwd: t.dir, env }).code, 0);
    const before = JSON.parse(cli(['storage', 'status', '--json'], { cwd: t.dir, env }).out);
    assert.equal(before.backend, 'file');
    const m = cli(['storage', 'migrate', '--to', 'sqlite', '--json'], { cwd: t.dir, env });
    assert.equal(m.code, 0, m.err + m.out);
    const after = JSON.parse(cli(['storage', 'status', '--json'], { cwd: t.dir, env }).out);
    assert.equal(after.backend, 'sqlite');
    const count = (s) => Object.fromEntries(s.collections.map((c) => [c.collection, c.items]));
    for (const [c, n] of Object.entries(count(before))) assert.equal(count(after)[c], n, c);
    assert.ok(existsSync(join((await testPaths(t.dir)).state, 'tasks.json')), 'file copy kept');
    assert.equal(cli(['storage', 'migrate', '--to', 'sqlite'], { cwd: t.dir, env }).code, 3, 'already on sqlite');
    assert.equal(cli(['doctor'], { cwd: t.dir, env }).out.includes('FAIL'), false);
    // Work on SQLite, then go back to file storage: the stale file copy is moved aside, not reused.
    assert.equal(cli(['task', 'create', '--title', 'Made on sqlite', '--objective', 'x'], { cwd: t.dir, env }).code, 0);
    const sq = JSON.parse(cli(['storage', 'status', '--json'], { cwd: t.dir, env }).out);
    const back = cli(['storage', 'migrate', '--to', 'file', '--json'], { cwd: t.dir, env });
    assert.equal(back.code, 0, back.err + back.out);
    const b = JSON.parse(back.out);
    assert.deepEqual(b.moved, ['state']);
    assert.ok(existsSync(join(b.backupDir, 'state', 'tasks.json')), 'old file copy kept in backup');
    const fileSt = JSON.parse(cli(['storage', 'status', '--json'], { cwd: t.dir, env }).out);
    assert.equal(fileSt.backend, 'file');
    assert.deepEqual(count(fileSt), count(sq));
    const tasks = JSON.parse(cli(['task', 'list', '--json'], { cwd: t.dir, env }).out);
    assert.ok(tasks.some((x) => x.title === 'Made on sqlite'), 'work done on sqlite survives the return');
    assert.ok(existsSync((await testPaths(t.dir)).stateDb), 'sqlite copy kept');
    // And forward again: the stale state.db is moved aside too.
    const again = JSON.parse(cli(['storage', 'migrate', '--to', 'sqlite', '--json'], { cwd: t.dir, env }).out);
    assert.ok(again.moved.includes('state.db'));
    assert.equal(cli(['doctor'], { cwd: t.dir, env }).out.includes('FAIL'), false);
  } finally { t.cleanup(); }
});
