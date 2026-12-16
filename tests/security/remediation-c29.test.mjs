// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for findings A48-01 to A48-13.
// Disposable fixtures only; servers listen on loopback, on random ports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, linkSync, readdirSync, statSync, lstatSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { request } from 'node:http';
import { join } from 'node:path';
import { tempDir, bareEnv, makeRuntime, grantAll, initRepo, REPO } from '../helpers.mjs';
import { saveSessionState } from '../../runtime/security/provider-home.mjs';
import { rollbackMigration } from '../../installer/migration/migration.mjs';
import { Installer } from '../../installer/installer.mjs';
import { confinedWrite } from '../../runtime/core/util/fs.mjs';
import { loadSigningKey } from '../../runtime/security/authorization-store.mjs';
import { startApiServer, tokenFile } from '../../runtime/api/server.mjs';

const mkfifo = (p) => assert.equal(spawnSync('mkfifo', [p]).status, 0);
function runBounded(code, env = {}) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: REPO, env: { ...process.env, ...env }, timeout: 10000, encoding: 'utf8' });
  assert.notEqual(r.signal, 'SIGTERM', `blocked: ${r.stderr}`);
  return r;
}
async function project(prefix) {
  const t = tempDir(prefix);
  const ws = join(t.dir, 'ws'); mkdirSync(ws);
  initRepo(ws, { 'README.md': '# x\n' });
  // Migration rollback concerns projects from before the rename: their workspace folder is .bootstrap.
  mkdirSync(join(ws, '.bootstrap'));
  const env = bareEnv(ws);
  const rt = makeRuntime(ws, env);
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  return { t, ws, env, rt };
}
const get = (port, path, { token, headers = {} } = {}) => new Promise((ok, ko) => {
  const req = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, timeout: 4000 }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); });
  req.on('timeout', () => { req.destroy(); ok('timeout'); }); req.on('error', ko); req.end();
});

test('A48-01: session state is never saved through a linked provider directory', () => {
  const t = tempDir('c29-sess-');
  try {
    const host = join(t.dir, 'host-claude', 'projects', 'p'); mkdirSync(host, { recursive: true });
    writeFileSync(join(host, 'real-transcript.jsonl'), 'HOST-SECRET-CANARY=1\n');
    const home = join(t.dir, 'mission-home'); mkdirSync(home);
    symlinkSync(join(t.dir, 'host-claude'), join(home, '.claude'));
    const store = join(t.dir, 'store');
    const r = saveSessionState(home, ['.claude/projects'], store);
    assert.equal(r.files, 0);
    assert.equal(existsSync(join(store, '.claude')), false, 'nothing copied from the host');
    // A link deeper in the declared path is refused too.
    const home2 = join(t.dir, 'home2'); mkdirSync(join(home2, '.claude'), { recursive: true });
    symlinkSync(join(t.dir, 'host-claude', 'projects'), join(home2, '.claude', 'projects'));
    assert.equal(saveSessionState(home2, ['.claude/projects'], join(t.dir, 'store2')).files, 0);
    // The normal case still works.
    const home3 = join(t.dir, 'home3'); mkdirSync(join(home3, '.claude', 'projects', 'p'), { recursive: true });
    writeFileSync(join(home3, '.claude', 'projects', 'p', 's.jsonl'), '{}\n');
    assert.equal(saveSessionState(home3, ['.claude/projects'], join(t.dir, 'store3')).files, 1);
  } finally { t.cleanup(); }
});

test('A48-04: a migration rollback is refused before any change when a destination is not a file, and reverted on failure', async () => {
  const { t, ws, rt } = await project('c29-mig-');
  try {
    const cfg = join(ws, '.bootstrap', 'config.json'); const before = readFileSync(cfg, 'utf8');
    const tasksBefore = rt.tasks.list().length;
    const cp = rt.state.checkpoint('pre');
    rt.tasks.create({ title: 'added after checkpoint', objective: 'o' });
    const bdir = join(rt.paths.backups, 'b1'); mkdirSync(join(bdir, '.bootstrap'), { recursive: true });
    writeFileSync(join(bdir, '.bootstrap', 'config.json'), '{"configVersion":"2.1"}');
    writeFileSync(join(bdir, '.bootstrap', 'tasks.json'), '[]');
    writeFileSync(join(bdir, 'backup.json'), JSON.stringify({ files: ['.bootstrap/config.json', '.bootstrap/tasks.json'], stateCheckpoint: cp.id }));
    mkdirSync(join(ws, '.bootstrap', 'tasks.json')); // planted directory
    rt.approvals.request({ action: 'migration.apply', target: `workspace:${ws}:rollback:b1` }); grantAll(rt);
    assert.throws(() => rollbackMigration(rt, 'b1'), /not a regular file/);
    assert.equal(readFileSync(cfg, 'utf8'), before, 'config untouched');
    assert.equal(rt.tasks.list().length, tasksBefore + 1, 'state untouched');
    // Failure during the writes: everything is put back and the failure is audited.
    const { rmSync } = await import('node:fs'); rmSync(join(ws, '.bootstrap', 'tasks.json'), { recursive: true });
    rt.approvals.request({ action: 'migration.apply', target: `workspace:${ws}:rollback:b1` }); grantAll(rt);
    const fsMod = await import('../../runtime/core/util/fs.mjs');
    let n = 0;
    const r = runBounded(`
      import { makeRuntime, grantAll, bareEnv } from './tests/helpers.mjs';
      import * as fs from './runtime/core/util/fs.mjs';
      import { rollbackMigration } from './installer/migration/migration.mjs';
      import { readFileSync, chmodSync } from 'node:fs';
      const ws = ${JSON.stringify(ws)}; const rt = makeRuntime(ws, bareEnv(ws));
      rt.approvals.request({ action: 'migration.apply', target: 'workspace:' + ws + ':rollback:b1' }); grantAll(rt);
      chmodSync(ws + '/.bootstrap', 0o500); // the second write fails (no write access to the directory)
      try { rollbackMigration(rt, 'b1'); console.log('NO-ERROR'); } catch (e) { console.log('ERR', /reverted/.test(e.message)); }
      chmodSync(ws + '/.bootstrap', 0o700);
      console.log('CFG-SAME', readFileSync(ws + '/.bootstrap/config.json', 'utf8') === ${JSON.stringify(before)});
      console.log('TASKS', rt.tasks.list().length);
      console.log('AUDIT', rt.audit.read({ limit: 20 }).some((e) => e.type === 'migration.rollback_failed'));`, bareEnv(ws));
    assert.match(r.stdout, /ERR true/, r.stdout + r.stderr);
    assert.match(r.stdout, /CFG-SAME true/);
    assert.match(r.stdout, new RegExp(`TASKS ${tasksBefore + 1}`));
    assert.match(r.stdout, /AUDIT true/);
    void fsMod; void n;
  } finally { t.cleanup(); }
});

test('A48-05/M17: a directory swapped after the check never keeps a write outside the root', () => {
  const t = tempDir('c29-race-');
  try {
    const root = join(t.dir, 'root'); mkdirSync(join(root, 'd'), { recursive: true });
    const out = join(t.dir, 'out'); mkdirSync(out);
    const swap = async () => {};
    void swap;
    assert.throws(() => confinedWrite(root, 'd/f.txt', 'x', undefined, { afterCheck: () => {
      spawnSync('rm', ['-rf', join(root, 'd')]); symlinkSync(out, join(root, 'd'));
    } }), /outside|removed or replaced/); // the pinned directory is gone, so the write is refused before it happens
    assert.deepEqual(readdirSync(out), [], 'the escaped write was removed');
  } finally { t.cleanup(); }
});

test('A48-11: an uninstall approval does not authorize an install rollback', async () => {
  const { t, ws, rt } = await project('c29-rb-');
  try {
    rt.approvals.request({ action: 'install.uninstall', target: `workspace:${ws}` }); grantAll(rt);
    assert.throws(() => new Installer(rt).rollback(), (e) => e.code === 'UNAUTHORIZED');
  } finally { t.cleanup(); }
});

test('M21: the key temp sweep removes only the dead creator\'s link to the very same key', () => {
  const t = tempDir('c29-sweep-');
  try {
    const home = join(t.dir, 'home'); loadSigningKey(home);
    const key = join(home, 'keys', 'approval.key');
    linkSync(key, join(t.dir, 'other-link')); // a second link that is not a temp
    const unrelated = `${key}.${2 ** 22 + 23}.abcdef.new`; writeFileSync(unrelated, 'not the key');
    assert.throws(() => loadSigningKey(home), /private regular file/);
    assert.ok(existsSync(unrelated), 'a temp that is a different file is never removed');
  } finally { t.cleanup(); }
});

test('M25: readHead does not open special files', () => {
  const t = tempDir('c29-head-');
  try {
    const f = join(t.dir, 'audit.jsonl'); mkfifo(f);
    const r = runBounded(`import { readHead } from './runtime/core/util/fs.mjs'; console.log(JSON.stringify(readHead(${JSON.stringify(f)}, 100)));`);
    assert.equal(r.stdout.trim(), '""');
  } finally { t.cleanup(); }
});

test('A48-06/M14: the API token is written only after the port is bound, never into a linked directory', async () => {
  const { t, ws, env } = await project('c29-tok-');
  try {
    const blocker = createServer(); await new Promise((ok) => blocker.listen(0, '127.0.0.1', ok));
    const busy = blocker.address().port;
    await assert.rejects(startApiServer({ root: ws, env, port: busy }));
    assert.equal(existsSync(tokenFile(env)), false, 'no token after a failed start');
    blocker.close();
    const elsewhere = join(t.dir, 'elsewhere'); mkdirSync(elsewhere);
    mkdirSync(env.KELVYRON_HOME, { recursive: true });
    const { rmSync } = await import('node:fs'); rmSync(join(env.KELVYRON_HOME, 'api'), { recursive: true, force: true });
    symlinkSync(elsewhere, join(env.KELVYRON_HOME, 'api'));
    await assert.rejects(startApiServer({ root: ws, env, port: 0 }), /not a plain directory/);
    assert.deepEqual(readdirSync(elsewhere), []);
  } finally { t.cleanup(); }
});

test('A48-02/M11: slow clients cannot hold the API, and oversized headers are refused', async () => {
  const { t, ws, env } = await project('c29-slow-');
  let s;
  try {
    s = await startApiServer({ root: ws, env, port: 0 });
    const token = readFileSync(s.tokenFile, 'utf8').trim();
    // 80 idle connections that never finish their headers (more than the connection cap).
    const socks = await Promise.all(Array.from({ length: 80 }, () => new Promise((ok) => { const c = connect(s.port, '127.0.0.1', () => { c.write('GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\n'); ok(c); }); c.on('error', () => ok(c)); })));
    await new Promise((ok) => setTimeout(ok, 6500));
    assert.equal(await get(s.port, '/api/v1/session', { token }), 200, 'a legitimate request is served after the idle timeout');
    socks.forEach((c) => c.destroy());
    const full = (extra) => new Promise((ok) => { const c = connect(s.port, '127.0.0.1', () => c.write(`GET /api/v1/session HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nAuthorization: Bearer ${token}\r\n${extra}Connection: close\r\n\r\n`)); let d = ''; c.on('data', (x) => { d += x; }); c.on('end', () => ok(d)); c.on('error', () => ok(d || 'reset')); });
    const raw = async (extra) => (await full(extra)).split('\r\n')[0];
    assert.match(await raw(''), / 200 /);
    // A browser on localhost sends the cookies of every local app: about 12 KB of them is served.
    const cookies = ['portal', 'backoffice', 'identity', 'restart'].map((n, i) => `other.${n}=${String(i).repeat(3000)}`).join('; ');
    assert.match(await raw(`Cookie: ${cookies}\r\n`), / 200 /, 'large cookies of other local apps are accepted');
    const big = await full(`X-Big: ${'a'.repeat(40 * 1024)}\r\n`);
    assert.match(big.split('\r\n')[0], / 431 /, 'headers over the 32 KiB limit are refused with 431');
    assert.match(big, /"HEADERS_TOO_LARGE"/);
    assert.match(big, /cookies of other local apps/, 'the refusal says what to do');
  } finally { await s?.close(); t.cleanup(); }
});
