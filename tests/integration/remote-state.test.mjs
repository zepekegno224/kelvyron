// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Before an objective starts, KELVYRON says when the project folder misses a newer version of its git
// remote (runtime/adapters/git/remote-state.mjs). Real git repositories and local servers; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, bareEnv, cli, git, initRepo, makeRuntime } from '../helpers.mjs';
import { remoteState, remoteStateText, remoteHost } from '../../runtime/adapters/git/remote-state.mjs';

const commit = (dir, file) => { writeFileSync(join(dir, file), file); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', file); };
// A shared repository, the folder of the person, and a colleague who pushes.
function shared() {
  const t = tempDir('bs-remote-');
  const at = (n) => join(t.dir, n);
  initRepo(at('seed'));
  git(t.dir, 'clone', '-q', '--bare', at('seed'), at('hub.git'));
  git(t.dir, 'clone', '-q', at('hub.git'), at('mine')); git(t.dir, 'clone', '-q', at('hub.git'), at('other'));
  for (const d of ['mine', 'other']) { git(at(d), 'config', 'user.name', 'Test'); git(at(d), 'config', 'user.email', 'test@example.invalid'); }
  return { ...t, mine: at('mine'), other: at('other'), hub: at('hub.git'), push: (file, branch = 'main') => { commit(at('other'), file); git(at('other'), 'push', '-q', 'origin', `HEAD:${branch}`); } };
}
// Every file of .git with its content: what the check must leave as it was.
function gitFiles(dir) {
  const out = {};
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else out[p] = readFileSync(p, 'latin1'); } };
  walk(join(dir, '.git'));
  return out;
}

test('a folder that misses a newer version is told so, and the check changes nothing in it', async () => {
  const s = shared();
  try {
    assert.equal((await remoteState(s.mine)).state, 'CURRENT');
    commit(s.mine, 'local-work');
    assert.equal((await remoteState(s.mine)).state, 'CURRENT', 'work of its own on top of the latest version');
    s.push('a'); s.push('b');
    const before = gitFiles(s.mine);
    const r = await remoteState(s.mine);
    assert.deepEqual(r, { state: 'BEHIND', remote: 'origin', host: null, branches: [{ name: 'main', commits: null }], command: 'git pull --no-rebase origin main', cause: null });
    assert.deepEqual(gitFiles(s.mine), before, 'nothing downloaded, no ref moved');
    assert.match(remoteStateText(r), /does not have the latest version on origin: main\. .*git pull --no-rebase origin main$/);
    // Once downloaded, git knows how many.
    git(s.mine, 'fetch', '-q');
    assert.deepEqual((await remoteState(s.mine)).branches, [{ name: 'main', commits: 2 }]);
    git(s.mine, 'pull', '-q', '--no-rebase', 'origin', 'main');
    assert.equal((await remoteState(s.mine)).state, 'CURRENT');
  } finally { s.cleanup(); }
});

test('the shared version counts even when the branch of the folder is up to date with its own (seen live)', async () => {
  const s = shared();
  try {
    git(s.mine, 'checkout', '-q', '-b', 'feat/rebrand'); commit(s.mine, 'rebrand'); git(s.mine, 'push', '-q', '-u', 'origin', 'feat/rebrand');
    assert.equal((await remoteState(s.mine)).state, 'CURRENT');
    s.push('newer');
    assert.deepEqual((await remoteState(s.mine)).branches.map((b) => b.name), ['main']);
    git(s.other, 'fetch', '-q'); git(s.other, 'checkout', '-q', 'feat/rebrand'); s.push('same-branch', 'feat/rebrand');
    assert.deepEqual((await remoteState(s.mine)).branches.map((b) => b.name), ['main', 'feat/rebrand']);
  } finally { s.cleanup(); }
});

test('no git, no remote, a remote that is gone, a shallow copy: never a made-up answer', async () => {
  const s = shared();
  const plain = tempDir('bs-nogit-');
  try {
    assert.equal((await remoteState(plain.dir)).state, 'NONE');
    assert.equal((await remoteState(join(s.dir, 'seed'))).state, 'NONE');
    commit(s.other, 'x'); git(s.other, 'push', '-q', 'origin', 'HEAD:main');
    git(s.dir, 'clone', '-q', '--depth', '1', `file://${s.hub}`, join(s.dir, 'shallow'));
    assert.equal((await remoteState(join(s.dir, 'shallow'))).state, 'CURRENT');
    s.push('y');
    assert.equal((await remoteState(join(s.dir, 'shallow'))).state, 'UNKNOWN');
    git(s.mine, 'remote', 'set-url', 'origin', join(s.dir, 'gone.git'));
    const r = await remoteState(s.mine);
    assert.equal(r.state, 'UNKNOWN');
    assert.match(remoteStateText(r), /could not check/);
  } finally { s.cleanup(); plain.cleanup(); }
});

test('a remote that refuses access or never answers: bounded, no question asked, and the address never shows its token', async () => {
  const s = shared();
  let refuse = true;
  const srv = createServer((req, res) => { if (refuse) { res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }); res.end(); } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    git(s.mine, 'remote', 'set-url', 'origin', `http://someone:sentinel-token@127.0.0.1:${srv.address().port}/x.git`);
    const denied = await remoteState(s.mine, { env });
    assert.deepEqual([denied.state, denied.cause, denied.host], ['UNKNOWN', 'ACCESS', '127.0.0.1']);
    refuse = false;
    const t0 = Date.now();
    const slow = await remoteState(s.mine, { env, timeoutMs: 700 });
    assert.deepEqual([slow.state, slow.cause], ['UNKNOWN', 'TIMEOUT']);
    assert.ok(Date.now() - t0 < 5000);
    assert.ok(!JSON.stringify([denied, slow, remoteStateText(denied)]).includes('sentinel'));
  } finally { srv.closeAllConnections(); srv.close(); s.cleanup(); }
});

test('an address that names a command is not run, and a branch name never becomes part of a command to copy', async () => {
  const s = shared();
  try {
    const mark = join(s.dir, 'ran');
    git(s.mine, 'config', 'protocol.ext.allow', 'always');
    git(s.mine, 'remote', 'set-url', 'origin', `ext::sh -c touch% ${mark}`);
    assert.equal((await remoteState(s.mine)).state, 'UNKNOWN');
    assert.ok(!existsSync(mark));
    git(s.mine, 'remote', 'set-url', 'origin', s.hub);
    git(s.mine, 'config', 'remote.origin.uploadpack', `touch ${mark}; git-upload-pack`);
    assert.equal((await remoteState(s.mine)).state, 'CURRENT');
    assert.ok(!existsSync(mark));
    s.push('z', 'main;id'); git(s.hub, 'symbolic-ref', 'HEAD', 'refs/heads/main;id');
    const r = await remoteState(s.mine);
    assert.deepEqual([r.state, r.branches[0].name, r.command], ['BEHIND', 'main;id', null]);
  } finally { s.cleanup(); }
});

test('remoteHost keeps the host alone', () => {
  for (const [url, host] of [['https://github.com/a/b.git', 'github.com'], ['https://u:p@GitHub.com:443/a', 'github.com'], ['git@github.com:a/b.git', 'github.com'], ['ssh://git@host.example:22/a', 'host.example'], ['/srv/x.git', null], ['../x', null], ['file:///srv/x.git', null], ['', null], ['https://u:p@/x', null], ['https://u:p@[::1]:8443/x', '[::1]'], ['https://token@host.example', 'host.example']]) assert.equal(remoteHost(url), host, url);
});

test('kelvyron plan warns before it creates the run, goes on, and contacts nothing when turned off', async () => {
  const s = shared();
  const env = bareEnv(s.mine);
  try {
    assert.equal(cli(['init', '--name', 'remote-fixture', '--objective', 'x'], { cwd: s.mine, env }).code, 0);
    s.push('newer');
    const r = cli(['plan', 'Write a guide', '--no-autopilot', '--json'], { cwd: s.mine, env });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /^Warning: This folder does not have the latest version on origin: main\./m);
    assert.equal(JSON.parse(r.out).folder.state, 'BEHIND');
    const checks = () => makeRuntime(s.mine, env).audit.read({ type: 'git.remote.checked' });
    assert.deepEqual(checks().map((e) => e.data), [{ remote: 'origin', host: null, state: 'BEHIND' }]);
    assert.equal(cli(['config', 'set', 'git.checkRemote', 'false'], { cwd: s.mine, env }).code, 0);
    const off = cli(['plan', 'Write another guide', '--no-autopilot', '--json'], { cwd: s.mine, env });
    assert.equal(off.code, 0, off.err);
    assert.doesNotMatch(off.err, /latest version/);
    assert.equal(JSON.parse(off.out).folder, null);
    assert.equal(checks().length, 1);
    // The other warning of the same place: the login of Codex is about to end.
    assert.deepEqual(JSON.parse(off.out).logins, []);
    mkdirSync(env.CODEX_HOME, { recursive: true });
    writeFileSync(join(env.CODEX_HOME, 'auth.json'), JSON.stringify({ tokens: { access_token: `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 1800 })).toString('base64url')}.s` } }));
    const bin = join(s.dir, 'bin'); mkdirSync(bin); writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho codex-cli 0.0.0\n', { mode: 0o755 });
    const ending = cli(['plan', 'Write a third guide', '--no-autopilot', '--json'], { cwd: s.mine, env: { ...env, PATH: `${bin}:${env.PATH}` } });
    assert.equal(ending.code, 0, ending.err);
    assert.match(ending.err, /^Warning: The login of codex on this computer ends in (29|30) minutes\. .*codex login$/m);
    assert.equal(JSON.parse(ending.out).logins[0].provider, 'codex');
  } finally { s.cleanup(); }
});
