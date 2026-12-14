// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for remediation cycle 2.10 (independent audit 4.9: A49-01 to A49-05, and the
// read-only command classification). Disposable fixtures only; servers listen on loopback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, renameSync, readdirSync, statSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { request } from 'node:http';
import { join } from 'node:path';
import { tempDir, bareEnv, makeRuntime, grantAll, initRepo, REPO } from '../helpers.mjs';
import { restoreSessionState } from '../../runtime/security/provider-home.mjs';
import { rollbackMigration } from '../../installer/migration/migration.mjs';
import { confinedWrite, confinedUnlink } from '../../runtime/core/util/fs.mjs';
import { classifyCommand } from '../../runtime/security/classification.mjs';
import { startApiServer, GRAPH } from '../../runtime/api/server.mjs';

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
const tmpLeft = (dir) => existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.tmp')) : [];

test('A49-01: a parent swapped for a link after the check cannot redirect a confined write', () => {
  const t = tempDir('c210-swap-');
  try {
    const root = join(t.dir, 'root'); const outside = join(t.dir, 'outside');
    mkdirSync(join(root, 'sub'), { recursive: true }); mkdirSync(outside);
    writeFileSync(join(outside, 'f.txt'), 'VICTIM');
    // The parent is renamed away (inside the root) and replaced by a link to a directory outside.
    confinedWrite(root, 'sub/f.txt', 'NEW', undefined, { afterCheck: () => { renameSync(join(root, 'sub'), join(root, 'sub.moved')); symlinkSync(outside, join(root, 'sub')); } });
    assert.equal(readFileSync(join(outside, 'f.txt'), 'utf8'), 'VICTIM', 'the file outside is neither replaced nor deleted');
    assert.deepEqual(tmpLeft(outside), [], 'no temp file outside');
    assert.equal(readFileSync(join(root, 'sub.moved', 'f.txt'), 'utf8'), 'NEW', 'the write landed in the directory that was checked');
    // The checked directory itself is moved out of the root: refused, and nothing of ours is left there.
    mkdirSync(join(root, 'sub2'));
    const away = join(t.dir, 'away');
    assert.throws(() => confinedWrite(root, 'sub2/g.txt', 'X', undefined, { afterCheck: () => renameSync(join(root, 'sub2'), away) }), /outside/);
    assert.deepEqual(readdirSync(away), [], 'the escaped write and its temp file are removed');
    // Unlink follows the same rule.
    mkdirSync(join(root, 'sub3')); writeFileSync(join(root, 'sub3', 'h.txt'), 'h');
    assert.throws(() => confinedUnlink(root, 'sub'), /symbolic link/);
  } finally { t.cleanup(); }
});

test('A49-01: a racing process swapping the parent never gets a file written outside the root', () => {
  const t = tempDir('c210-race-');
  try {
    const root = join(t.dir, 'root'); const outside = join(t.dir, 'outside');
    mkdirSync(join(root, 'd'), { recursive: true }); mkdirSync(outside);
    // A child flips root/d between a real directory and a link to outside as fast as it can.
    const flipper = spawnSync('bash', ['-c', `
      cd ${JSON.stringify(root)}
      ( end=$((SECONDS+4)); while [ $SECONDS -lt $end ]; do mv d d.real 2>/dev/null; ln -s ${JSON.stringify(outside)} d 2>/dev/null; rm -f d 2>/dev/null; mv d.real d 2>/dev/null; done ) &
      flip=$!
      node --input-type=module -e '
        import { confinedWrite } from ${JSON.stringify(join(REPO, 'runtime/core/util/fs.mjs'))};
        let ok = 0, refused = 0;
        const end = Date.now() + 3000;
        while (Date.now() < end) { try { confinedWrite(${JSON.stringify(root)}, "d/w.txt", "x"); ok++; } catch { refused++; } }
        console.log(ok, refused);'
      kill $flip 2>/dev/null; wait $flip 2>/dev/null; true`], { encoding: 'utf8', timeout: 20000 });
    assert.equal(flipper.status, 0, flipper.stderr);
    const [written] = flipper.stdout.trim().split(' ').map(Number);
    assert.ok(written > 0, `the race ran (${flipper.stdout.trim()} written/refused)`);
    assert.deepEqual(readdirSync(outside), [], `nothing outside the root (${flipper.stdout.trim()} written/refused)`);
  } finally { t.cleanup(); }
});

test('A49-04: a confined write keeps the permission bits of the file it replaces', () => {
  const t = tempDir('c210-mode-');
  try {
    const root = t.dir;
    writeFileSync(join(root, 'secret.json'), '{}'); chmodSync(join(root, 'secret.json'), 0o600);
    writeFileSync(join(root, 'hook.sh'), '#!/bin/sh\n'); chmodSync(join(root, 'hook.sh'), 0o755);
    confinedWrite(root, 'secret.json', '{"a":1}'); confinedWrite(root, 'hook.sh', '#!/bin/sh\nexit 0\n');
    assert.equal(statSync(join(root, 'secret.json')).mode & 0o777, 0o600);
    assert.equal(statSync(join(root, 'hook.sh')).mode & 0o777, 0o755);
    confinedWrite(root, 'explicit', 'x', 0o640);
    assert.equal(statSync(join(root, 'explicit')).mode & 0o777, 0o640, 'an explicit mode is applied as given');
  } finally { t.cleanup(); }
});

test('A49-03: a migration rollback that fails on the second file puts the first one back', async () => {
  const { t, ws, rt } = await project('c210-mig-');
  try {
    const cfg = join(ws, '.bootstrap', 'config.json'); const before = readFileSync(cfg, 'utf8');
    const cp = rt.state.checkpoint('pre');
    const bdir = join(rt.paths.backups, 'b1'); mkdirSync(join(bdir, '.bootstrap'), { recursive: true });
    writeFileSync(join(bdir, '.bootstrap', 'config.json'), '{"configVersion":"2.1","marker":"FROM-BACKUP"}');
    writeFileSync(join(bdir, '.bootstrap', 'tasks.json'), '[]');
    writeFileSync(join(bdir, 'backup.json'), JSON.stringify({ files: ['.bootstrap/config.json', '.bootstrap/tasks.json'], stateCheckpoint: cp.id }));
    rt.approvals.request({ action: 'migration.apply', target: `workspace:${ws}:rollback:b1` }); grantAll(rt);
    let calls = 0;
    const writeFile = (root, rel, text) => { calls += 1; if (calls === 2) throw new Error('disk full (simulated)'); return confinedWrite(root, rel, text); };
    assert.throws(() => rollbackMigration(rt, 'b1', { writeFile }), /reverted/);
    assert.equal(calls, 2, 'the first file was written before the failure');
    assert.equal(readFileSync(cfg, 'utf8'), before, 'the first file is back to its previous content');
    const ev = rt.audit.read({ limit: 50 }).find((e) => e.type === 'migration.rollback_failed');
    assert.ok(ev, 'the failure is audited');
    const data = ev.data ?? ev.details ?? ev;
    assert.deepEqual(data.reverted, ['.bootstrap/config.json']);
    assert.deepEqual(data.revertFailed, []);
    assert.equal(data.stateReverted, true);
  } finally { t.cleanup(); }
});

test('A49-02: clients without the token cannot hold the connection slots with keep-alive requests', async () => {
  const { t, ws, env } = await project('c210-ka-');
  let s; const socks = [];
  try {
    s = await startApiServer({ root: ws, env, port: 0 });
    const token = readFileSync(s.tokenFile, 'utf8').trim();
    let closed = 0;
    // 70 keep-alive connections, each sending a valid unauthenticated health request.
    await Promise.all(Array.from({ length: 70 }, () => new Promise((ok) => {
      const c = connect(s.port, '127.0.0.1', () => { c.write(`GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nConnection: keep-alive\r\n\r\n`); ok(); });
      c.on('close', () => { closed += 1; }); c.on('error', () => {}); c.resume(); socks.push(c);
    })));
    await new Promise((ok) => setTimeout(ok, 300));
    assert.equal(closed, 70, 'every unauthenticated connection is closed after its response');
    const code = await new Promise((ok, ko) => {
      const req = request({ host: '127.0.0.1', port: s.port, path: '/api/v1/session', headers: { host: `127.0.0.1:${s.port}`, authorization: `Bearer ${token}` }, timeout: 4000 }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); });
      req.on('timeout', () => { req.destroy(); ok('timeout'); }); req.on('error', ko); req.end();
    });
    assert.equal(code, 200);
    // Past the connection cap, the oldest connection without the token is evicted, not the new one.
    const idle = await Promise.all(Array.from({ length: 64 }, () => new Promise((ok) => { const c = connect(s.port, '127.0.0.1', () => ok(c)); c.on('error', () => ok(c)); })));
    socks.push(...idle);
    let evicted = false; idle[0].on('close', () => { evicted = true; });
    const fresh = await new Promise((ok) => { const c = connect(s.port, '127.0.0.1', () => { c.write(`GET /api/v1/session HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nAuthorization: Bearer ${token}\r\nConnection: close\r\n\r\n`); }); let d = ''; c.on('data', (x) => { d += x; }); c.on('end', () => ok(d.split('\r\n')[0])); c.on('error', () => ok(d.split('\r\n')[0] || 'reset')); socks.push(c); });
    assert.match(fresh, / 200 /, 'the token holder is served even with every slot taken');
    await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(evicted, true, 'the oldest unauthenticated connection was evicted');
  } finally { socks.forEach((c) => c.destroy()); await s?.close(); t.cleanup(); }
});

test('N23: the dependency walk of a task is capped and reports truncation', async () => {
  const { t, ws, env, rt } = await project('c210-walk-');
  let s;
  try {
    const deps = [];
    for (let i = 0; i < GRAPH.maxRelated + 5; i++) deps.push(rt.tasks.create({ title: `t${i}`, objective: 'o' }).id);
    const prev = rt.tasks.create({ title: 'fan-in', objective: 'o', dependencies: deps }).id;
    s = await startApiServer({ root: ws, env, port: 0 });
    const token = readFileSync(s.tokenFile, 'utf8').trim();
    const body = await new Promise((ok, ko) => {
      const req = request({ host: '127.0.0.1', port: s.port, path: `/api/v1/tasks/${prev}`, headers: { host: `127.0.0.1:${s.port}`, authorization: `Bearer ${token}` } }, (res) => { let d = ''; res.on('data', (x) => { d += x; }); res.on('end', () => ok(JSON.parse(d))); });
      req.on('error', ko); req.end();
    });
    assert.equal(body.upstream.length, GRAPH.maxRelated);
    assert.equal(body.upstreamTruncated, true);
  } finally { await s?.close(); t.cleanup(); }
});

test('N04: session state is never restored through a linked directory in the store', () => {
  const t = tempDir('c210-restore-');
  try {
    const host = join(t.dir, 'host', 'projects'); mkdirSync(host, { recursive: true });
    writeFileSync(join(host, 'x.jsonl'), 'HOST-CANARY\n');
    // The link sits at an intermediate component: the last one is a real directory.
    const store = join(t.dir, 'store'); mkdirSync(store);
    symlinkSync(join(t.dir, 'host'), join(store, '.claude'));
    const home = join(t.dir, 'home'); mkdirSync(home);
    const r = restoreSessionState(store, home, ['.claude/projects']);
    assert.equal(r.files, 0);
    assert.equal(existsSync(join(home, '.claude', 'projects', 'x.jsonl')), false);
  } finally { t.cleanup(); }
});

test('N25: readHead returns nothing for a device, even through a link', () => {
  const t = tempDir('c210-head-');
  try {
    const f = join(t.dir, 'audit.jsonl'); symlinkSync('/dev/zero', f);
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { readHead } from './runtime/core/util/fs.mjs'; console.log(JSON.stringify(readHead(${JSON.stringify(f)}, 16)));`], { cwd: REPO, encoding: 'utf8', timeout: 10000 });
    assert.equal(r.stdout.trim(), '""', r.stderr);
  } finally { t.cleanup(); }
});

test('read-only command classification covers only commands that cannot write', () => {
  for (const c of ['bootstrap task list', 'bootstrap task show task-1', 'bootstrap mission show m-1', 'git status', 'git branch -a', 'ls -la']) assert.equal(classifyCommand(c).class, 'READ_ONLY', c);
  for (const c of ['bootstrap task create --title x', 'bootstrap task due task-1 2026-01-01', 'bootstrap task comment task-1 --text x', 'bootstrap mission continue m-1',
    'bootstrap workflow cancel w', 'bootstrap plan', 'bootstrap report --out f', 'git branch evil', 'ls && touch x', 'cat a > b', 'echo $(id)', 'find . -delete', 'git status; touch x']) {
    assert.notEqual(classifyCommand(c).class, 'READ_ONLY', c);
  }
});

test('A49-08: serve refuses unknown options such as --allow-remote instead of ignoring them', async () => {
  const { t, ws, env } = await project('c210-serve-');
  try {
    const clean = { ...env }; for (const k of Object.keys(clean)) if (/^(CLAUDECODE|CLAUDE_CODE_|CODEX_|BOOTSTRAP_(SANDBOX|BROKER_SOCKET|MISSION_ID|AGENT_SESSION)$)/.test(k)) delete clean[k];
    const r = spawnSync(process.execPath, [join(REPO, 'runtime/cli/index.mjs'), 'serve', '--allow-remote', '--port', '0'], { cwd: ws, env: clean, encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /Unknown option.*--allow-remote/);
  } finally { t.cleanup(); }
});
