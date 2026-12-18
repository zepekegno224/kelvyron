// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Separate approver identity (kelvyron-approverd). The daemon runs as the SAME user here: the
// separate identity is simulated by a private temp home; the owner checks that a real install
// relies on are lifted with insecureAllowSameUid, and are tested separately. The install and
// uninstall scripts are only syntax-checked and run in --dry-run with a temp prefix: nothing is
// executed as root.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, statSync, existsSync, readdirSync, chmodSync, rmSync } from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { tempDir, bareEnv, makeRuntime, initRepo, REPO } from '../helpers.mjs';
import { initApproverHome, setDaemonPassphrase, startApproverDaemon } from '../../runtime/security/approverd.mjs';
import { RemoteApprover, approverRequest } from '../../runtime/security/approver-client.mjs';
import { signToken, verifyToken, GRANT_KIND, PROTOCOL } from '../../runtime/security/approver-protocol.mjs';
import { AuthorizationStore } from '../../runtime/security/authorization-store.mjs';
import { ApprovalEngine } from '../../runtime/security/approval-engine.mjs';
import { ExecutionGuard } from '../../runtime/security/execution-guard.mjs';
import { randomBytes } from 'node:crypto';
import { daemonWebMatch } from '../../runtime/cli/commands/governance.mjs';

const PASS = 'correct horse battery staple';
const HUMAN = { name: 'test-owner', channel: 'cli-tty', kind: 'human' };
const withPass = (p = PASS) => { const a = { ...HUMAN }; Object.defineProperty(a, 'passphrase', { value: p, enumerable: false }); return a; };

let base; let daemon; let daemonHome; let socket; let pubFile;
before(async () => {
  base = mkdtempSync(join('/tmp', 'bs-apd-'));
  daemonHome = join(base, 'daemon');
  const { publicKeyFile } = initApproverHome(daemonHome);
  setDaemonPassphrase(daemonHome, PASS);
  mkdirSync(join(base, 'etc'), { mode: 0o755 });
  pubFile = join(base, 'etc', 'approver.pub');
  copyFileSync(publicKeyFile, pubFile);
  mkdirSync(join(base, 'run'), { mode: 0o750 });
  socket = join(base, 'run', 'd.sock');
  // The daemon runs in its own process, as it does in production (the runtime's synchronous calls
  // would otherwise block the event loop that serves them).
  const child = spawn(process.execPath, [join(REPO, 'runtime', 'cli', 'approverd.mjs'), 'serve', '--home', daemonHome, '--socket', socket], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = ''; child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 200 && !log.includes('listening'); i++) await new Promise((r) => setTimeout(r, 25));
  assert.match(log, /listening/);
  const hello = await approverRequest(socket, { op: 'hello' });
  daemon = { child, keyId: hello.keyId, close: () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); }) };
});
after(async () => { await daemon?.close(); rmSync(base, { recursive: true, force: true }); });

const remote = (o = {}) => new RemoteApprover({ socket, publicKeyFile: pubFile, insecureAllowSameUid: true, ...o });
function engine(r = remote()) {
  const t = tempDir('bs-apd-store-');
  const store = new AuthorizationStore(join(t.dir, 'approvals.json'), randomBytes(32));
  const approvals = new ApprovalEngine({ store, remote: r });
  return { t, store, approvals, guard: new ExecutionGuard({ approvals }) };
}

test('daemon home: 0700 directories, 0600 private key and passphrase hash, public key only is shareable', () => {
  for (const d of ['', 'keys', 'state']) assert.equal(statSync(join(daemonHome, d)).mode & 0o777, 0o700);
  assert.equal(statSync(join(daemonHome, 'keys', 'approver-ed25519.pem')).mode & 0o777, 0o600);
  assert.equal(statSync(join(daemonHome, 'keys', 'passphrase.json')).mode & 0o777, 0o600);
  assert.equal(statSync(socket).mode & 0o777, 0o660);
  // init is idempotent and never replaces the key.
  const before = readFileSync(join(daemonHome, 'keys', 'approver-ed25519.pem'), 'utf8');
  initApproverHome(daemonHome);
  assert.equal(readFileSync(join(daemonHome, 'keys', 'approver-ed25519.pem'), 'utf8'), before);
});

test('daemon refuses to start on a home readable by group or others', async () => {
  const h = join(base, 'loose'); initApproverHome(h); chmodSync(h, 0o750);
  await assert.rejects(startApproverDaemon({ home: h, socket: join(base, 'run', 'loose.sock') }), /0700/);
});

test('protocol: hello and pubkey; the pinned key matches the daemon', async () => {
  const r = await approverRequest(socket, { op: 'hello' });
  assert.equal(r.ok, true); assert.equal(r.protocol, PROTOCOL); assert.equal(r.keyId, daemon.keyId);
  const s = remote().status();
  assert.equal(s.ok, true, s.error); assert.equal(s.keyId, daemon.keyId);
});

test('grant through the daemon, verified with the public key only, used exactly maxUses times', () => {
  const { t, approvals, guard } = engine();
  const req = approvals.request({ action: 'git.push', target: 'branch:feature-x', requestedBy: 'cli' });
  const g = approvals.grant(req.id, { approver: withPass(), maxUses: 2 });
  assert.equal(g.status, 'APPROVED');
  assert.ok(g.daemonGrant?.p && g.daemonGrant?.s);
  assert.equal(JSON.stringify(g).includes(PASS), false, 'the passphrase is never stored');
  guard.authorize({ action: 'git.push', target: 'branch:feature-x' }, 'cli');
  guard.authorize({ action: 'git.push', target: 'branch:feature-x' }, 'cli');
  assert.throws(() => guard.authorize({ action: 'git.push', target: 'branch:feature-x' }, 'cli'), /denied/);
  t.cleanup();
});

test('wrong passphrase: no grant, nothing changed', () => {
  const { t, approvals } = engine();
  const req = approvals.request({ action: 'git.push', target: 'branch:wrong-pass', requestedBy: 'cli' });
  assert.throws(() => approvals.grant(req.id, { approver: withPass('not the passphrase!') }), /wrong approver passphrase/);
  assert.equal(approvals.store.get(req.id).status, 'PENDING');
  // A successful attempt resets the failure counter for the following tests.
  remote().authenticate(PASS);
  t.cleanup();
});

test('fails closed when the daemon is unreachable (grant, use and status)', () => {
  const { t, approvals, guard } = engine();
  const req = approvals.request({ action: 'git.push', target: 'branch:down', requestedBy: 'cli' });
  approvals.grant(req.id, { approver: withPass() });
  const down = remote({ socket: join(base, 'run', 'missing.sock') });
  const e2 = engine(down);
  // Same records, engine pointed at a dead socket: the use is refused and nothing is consumed.
  e2.store.file = approvals.store.file; e2.store.lock = approvals.store.lock; e2.store.key = approvals.store.key;
  assert.throws(() => e2.guard.authorize({ action: 'git.push', target: 'branch:down' }, 'cli'), /unreachable|missing/);
  assert.equal(approvals.store.get(req.id).uses, 0);
  const r2 = e2.approvals.request({ action: 'git.push', target: 'branch:down2', requestedBy: 'cli' });
  assert.throws(() => e2.approvals.grant(r2.id, { approver: withPass() }), /unreachable|missing/);
  assert.equal(down.status().ok, false);
  guard.authorize({ action: 'git.push', target: 'branch:down' }, 'cli');
  t.cleanup(); e2.t.cleanup();
});

test('fails closed when the pinned public key is missing or not Ed25519', () => {
  const r = remote({ publicKeyFile: join(base, 'etc', 'none.pub') });
  assert.ok(r.error);
  const { t, approvals } = engine(r);
  const req = approvals.request({ action: 'git.push', target: 'branch:nokey', requestedBy: 'cli' });
  assert.throws(() => approvals.grant(req.id, { approver: withPass() }), /UNAUTHORIZED|missing|nothing was approved/);
  t.cleanup();
});

test('runtime in daemon mode with an unreachable daemon: grants and protected operations fail closed', async () => {
  const t = tempDir('bs-apd-rt-'); const ws = join(t.dir, 'ws'); mkdirSync(ws); initRepo(ws);
  const env = bareEnv(ws);
  const rt = makeRuntime(ws, env, { security: { approver: { mode: 'daemon', socket: join(base, 'run', 'missing.sock'), publicKeyFile: pubFile, insecureAllowSameUid: true } } });
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  assert.ok(rt.approvals.remote);
  const req = rt.approvals.request({ action: 'git.push', target: 'branch:rt', requestedBy: 'cli' });
  assert.throws(() => rt.approvals.grant(req.id, { approver: withPass() }), /unreachable|missing/);
  assert.throws(() => rt.guard.authorize({ action: 'git.push', target: 'branch:rt' }, 'cli'), /denied/);
  // Default mode is unchanged: no remote approver.
  assert.equal(makeRuntime(ws, env).approvals.remote, null);
  assert.throws(() => makeRuntime(ws, env, { security: { approver: { mode: 'bogus' } } }), /approver.mode/);
  t.cleanup();
});

test('runtime in daemon mode with a reachable daemon grants and consumes through it', async () => {
  const t = tempDir('bs-apd-rt2-'); const ws = join(t.dir, 'ws'); mkdirSync(ws); initRepo(ws);
  const env = bareEnv(ws);
  const rt = makeRuntime(ws, env, { security: { approver: { mode: 'daemon', socket, publicKeyFile: pubFile, insecureAllowSameUid: true } } });
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  const req = rt.approvals.request({ action: 'git.push', target: 'branch:rt2', requestedBy: 'cli' });
  rt.approvals.grant(req.id, { approver: withPass() });
  rt.guard.authorize({ action: 'git.push', target: 'branch:rt2' }, 'cli');
  assert.equal(rt.approvals.store.get(req.id).status, 'CONSUMED');
  t.cleanup();
});

test('tampered grants are unusable: edited payload, edited record, foreign key, grant moved to another record', () => {
  const { t, store, approvals, guard } = engine();
  const a = approvals.request({ action: 'git.push', target: 'branch:tamper-a', requestedBy: 'cli' });
  const b = approvals.request({ action: 'git.push', target: 'branch:tamper-b', requestedBy: 'cli' });
  const ga = approvals.grant(a.id, { approver: withPass() });
  const r = remote();
  // 1. Payload edited (target changed) with the signature kept.
  const payload = JSON.parse(Buffer.from(ga.daemonGrant.p, 'base64url').toString());
  const edited = { p: Buffer.from(JSON.stringify({ ...payload, target: 'branch:main' })).toString('base64url'), s: ga.daemonGrant.s };
  assert.equal(r.verifyGrant({ ...ga, target: 'branch:main', daemonGrant: edited }), null);
  // 2. Signature from a key the runtime does not pin (an attacker's own key).
  const { privateKey } = generateKeyPairSync('ed25519');
  const forged = signToken(privateKey, { ...payload, approvalId: b.id, target: b.target });
  assert.equal(r.verifyGrant({ ...b, status: 'APPROVED', daemonGrant: forged }), null);
  // 3. A genuine grant copied onto another record: the binding differs.
  assert.equal(r.verifyGrant({ ...b, daemonGrant: ga.daemonGrant }), null);
  // 4. Write a forged APPROVED record into the store, re-signed with the store key (as a same-user
  //    attacker could): the daemon grant check still refuses it, in check and in consume.
  store.mutate((recs) => { const x = recs.find((y) => y.id === b.id); Object.assign(x, { status: 'APPROVED', expiresAt: new Date(Date.now() + 3600e3).toISOString(), maxUses: 1, uses: 0, daemonGrant: ga.daemonGrant }); });
  assert.throws(() => guard.authorize({ action: 'git.push', target: 'branch:tamper-b' }, 'cli'), /denied/);
  assert.throws(() => approvals.consume(b.id, 'cli'), /no valid daemon grant/);
  // 5. Local record extended (more uses, later expiry) while keeping the grant: refused.
  store.mutate((recs) => { const x = recs.find((y) => y.id === a.id); x.maxUses = 50; });
  assert.throws(() => guard.authorize({ action: 'git.push', target: 'branch:tamper-a' }, 'cli'), /denied/);
  t.cleanup();
});

test('replay: a used grant cannot be used again even if the local record is rolled back; a grant is issued once per approval', async () => {
  const { t, store, approvals, guard } = engine();
  const a = approvals.request({ action: 'git.push', target: 'branch:replay', requestedBy: 'cli' });
  approvals.grant(a.id, { approver: withPass() });
  const snapshot = readFileSync(store.file, 'utf8');
  guard.authorize({ action: 'git.push', target: 'branch:replay' }, 'cli');
  writeFileSync(store.file, snapshot); // roll the local store back to "APPROVED, 0 uses"
  assert.equal(store.get(a.id).status, 'APPROVED');
  assert.throws(() => guard.authorize({ action: 'git.push', target: 'branch:replay' }, 'cli'), /replay refused/);
  // Asking the daemon to sign the same approval again is refused.
  const rec = store.get(a.id);
  const again = await approverRequest(socket, { op: 'grant', approval: rec, approver: 'x', passphrase: PASS });
  assert.equal(again.ok, false); assert.match(again.error, /already granted/);
  t.cleanup();
});

test('revocation is recorded by the daemon: a revoked grant restored from a copy stays unusable', () => {
  const { t, store, approvals, guard } = engine();
  const a = approvals.request({ action: 'git.push', target: 'branch:revoke', requestedBy: 'cli' });
  approvals.grant(a.id, { approver: withPass(), maxUses: 3 });
  const snapshot = readFileSync(store.file, 'utf8');
  approvals.revoke(a.id, { approver: withPass() });
  writeFileSync(store.file, snapshot);
  assert.throws(() => guard.authorize({ action: 'git.push', target: 'branch:revoke' }, 'cli'), /revoked/);
  t.cleanup();
});

test('a use receipt is bound to the challenge and the grant', async () => {
  const { t, approvals } = engine();
  const a = approvals.request({ action: 'git.push', target: 'branch:receipt', requestedBy: 'cli' });
  const g = approvals.grant(a.id, { approver: withPass(), maxUses: 5 });
  const challenge = randomBytes(32).toString('hex');
  const r = await approverRequest(socket, { op: 'consume', grant: g.daemonGrant, challenge });
  assert.equal(r.ok, true);
  const u = verifyToken(remote().publicKey, r.receipt, 'bootstrap.use');
  assert.equal(u.challenge, challenge); assert.equal(u.approvalId, a.id);
  assert.equal(verifyToken(remote().publicKey, r.receipt, GRANT_KIND), null, 'a receipt is not a grant');
  // Tamper with a fully significant character of the signature (the old "replace the last two
  // characters with AA" was a no-op about 1 time in 256: the last base64url character carries only
  // two bits, so the signature could already decode to the same bytes).
  const sig = g.daemonGrant.s; const flip = sig[10] === 'A' ? 'B' : 'A';
  const bad = await approverRequest(socket, { op: 'consume', grant: { p: g.daemonGrant.p, s: `${sig.slice(0, 10)}${flip}${sig.slice(11)}` }, challenge });
  assert.equal(bad.ok, false);
  t.cleanup();
});

function raw(line) {
  return new Promise((resolve) => {
    let buf = ''; const c = createConnection(socket);
    c.on('connect', () => c.write(line));
    c.on('data', (d) => { buf += d; });
    c.on('end', () => resolve(buf)); c.on('error', (e) => resolve(`ERR ${e.code}`));
  });
}

test('malformed messages are refused and the daemon keeps serving', async () => {
  assert.match(await raw('not json\n'), /invalid json/);
  assert.match(await raw(`${JSON.stringify([1, 2])}\n`), /invalid request/);
  assert.match(await raw(`${JSON.stringify({ op: 'hello' })}\n`), /unsupported protocol/);
  assert.match(await raw(`${JSON.stringify({ protocol: PROTOCOL, op: '__proto__' })}\n`), /unknown operation/);
  assert.match(await raw(`${JSON.stringify({ protocol: PROTOCOL, op: 'constructor' })}\n`), /unknown operation/);
  assert.match(await raw(`${'x'.repeat(20000)}\n`), /too large/);
  const bad = async (m, re) => { const r = await approverRequest(socket, m); assert.equal(r.ok, false); assert.match(r.error, re); };
  await bad({ op: 'grant' }, /approval missing/);
  await bad({ op: 'grant', approval: { id: '../x', action: 'git.push', target: 't', environment: 'local' }, approver: 'x', passphrase: PASS }, /approval id/);
  await bad({ op: 'grant', approval: { id: 'apr_x1', action: 'Bad Action', target: 't', environment: 'local' }, approver: 'x', passphrase: PASS }, /invalid request/);
  await bad({ op: 'grant', approval: { id: 'apr_x2', action: 'git.push', target: `t${String.fromCodePoint(0x1b)}[2J`, environment: 'local' }, approver: 'x', passphrase: PASS }, /control/);
  await bad({ op: 'grant', approval: { id: 'apr_x3', action: 'git.push', target: 't', environment: 'local' }, approver: 'x', passphrase: PASS, maxUses: 1000 }, /maxUses/);
  await bad({ op: 'grant', approval: { id: 'apr_x4', action: 'git.push', target: 't', environment: 'local' }, approver: 'x', passphrase: PASS, expiresInMinutes: 0 }, /expiration/);
  await bad({ op: 'consume', grant: { p: 'x', s: 'y' }, challenge: 'a'.repeat(64) }, /signature invalid/);
  await bad({ op: 'consume', grant: 'nope', challenge: 'z' }, /signature invalid/);
  await bad({ op: 'authenticate', passphrase: { x: 1 } }, /wrong approver passphrase/);
  remote().authenticate(PASS);
  assert.equal((await approverRequest(socket, { op: 'hello' })).ok, true);
});

test('passphrase guessing is throttled by the daemon', async () => {
  const h = join(base, 'throttle'); initApproverHome(h); setDaemonPassphrase(h, PASS);
  const s = join(base, 'run', 'th.sock');
  const d = await startApproverDaemon({ home: h, socket: s });
  try {
    for (let i = 0; i < 5; i++) assert.match((await approverRequest(s, { op: 'authenticate', passphrase: `guess-${i}-xxxxxxxx` })).error, /wrong/);
    assert.match((await approverRequest(s, { op: 'authenticate', passphrase: PASS })).error, /locked/);
  } finally { await d.close(); }
});

test('owner checks: a public key or socket owned by the user account is refused outside tests', () => {
  if (process.getuid?.() === 0) return; // root owns everything; the check is meaningless there
  const r = new RemoteApprover({ socket, publicKeyFile: pubFile });
  assert.match(r.error, /owned by this user/);
  assert.equal(r.status().ok, false);
});

test('install and uninstall scripts: bash -n syntax check', () => {
  for (const s of ['install-approver-identity.sh', 'uninstall-approver-identity.sh']) {
    const r = spawnSync('bash', ['-n', join(REPO, 'scripts', s)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
});

// Seen on the reference host: the daemon was installed with the default passkey address (localhost)
// while the web UI is configured for kelvyron.localhost, so its passkeys would have been refused.
test('install script: the web UI passkey address goes to the daemon unit, an update keeps the installed one, bad values are refused', () => {
  const prefix = mkdtempSync(join('/tmp', 'bs-apd-web-'));
  try {
    const env = { PATH: process.env.PATH, KELVYRON_APPROVER_PREFIX: prefix };
    const tag = randomBytes(4).toString('hex');
    const base = ['--dry-run', '--client-user', 'bs-test-nobody', '--user', `bs-t-apr-${tag}`, '--group', `bs-t-apg-${tag}`, '--node', process.execPath];
    const install = (...extra) => spawnSync('bash', [join(REPO, 'scripts', 'install-approver-identity.sh'), ...base, ...extra], { encoding: 'utf8', env });
    const execStart = (out) => out.split('\n').find((l) => l.includes('ExecStart=')) ?? '';
    const given = install('--rp-id', 'kelvyron.localhost', '--origin', 'http://kelvyron.localhost:7878,http://localhost:7878');
    assert.equal(given.status, 0, given.stderr);
    assert.match(execStart(given.stdout), / --socket-mode 660 --rp-id kelvyron\.localhost --origin http:\/\/kelvyron\.localhost:7878,http:\/\/localhost:7878$/);
    assert.doesNotMatch(execStart(install().stdout), /--rp-id|--origin/, 'nothing given, nothing installed: the daemon default');
    // An update without the options keeps what the installed unit has.
    mkdirSync(join(prefix, 'etc', 'systemd', 'system'), { recursive: true });
    writeFileSync(join(prefix, 'etc', 'systemd', 'system', 'kelvyron-approverd.service'), '[Service]\nExecStart=/opt/kelvyron-approver/bin/node x serve --home h --socket s --socket-mode 660 --rp-id kelvyron.localhost --origin http://kelvyron.localhost:7878\n');
    assert.match(execStart(install().stdout), / --rp-id kelvyron\.localhost --origin http:\/\/kelvyron\.localhost:7878$/);
    for (const [flag, value, error] of [['--rp-id', 'bad id', /invalid --rp-id/], ['--rp-id', 'x;rm', /invalid --rp-id/], ['--origin', 'http://x;rm', /invalid --origin/], ['--origin', 'ftp://x', /invalid --origin/], ['--origin', 'http://x/path', /invalid --origin/]]) {
      const r = install(flag, value);
      assert.notEqual(r.status, 0, `${flag} ${value}`); assert.match(r.stderr, error);
    }
  } finally { rmSync(prefix, { recursive: true, force: true }); }
});

test('approver status: the daemon passkey address against security.web, and the command that aligns them', () => {
  const remote = (rpId, origins) => ({ webauthnConfig: () => ({ rpId, origins }) });
  const same = daemonWebMatch(remote('kelvyron.localhost', ['http://kelvyron.localhost:7878']), { rpId: 'kelvyron.localhost', origins: ['http://kelvyron.localhost:7878'] }, { USER: 'u' });
  assert.equal(same.matches, true); assert.equal(same.command, undefined);
  const differ = daemonWebMatch(remote('localhost', ['http://localhost:7878']), { rpId: 'kelvyron.localhost', origins: ['http://kelvyron.localhost:7878'] }, { USER: 'u' });
  assert.equal(differ.matches, false);
  assert.match(differ.command, /^sudo \S+\/scripts\/install-approver-identity\.sh --client-user u --node \S+ --rp-id kelvyron\.localhost --origin http:\/\/kelvyron\.localhost:7878$/);
  assert.equal(daemonWebMatch(remote('localhost', ['http://localhost:7878']), undefined, {}).matches, true, 'no security.web: the daemon default is the expected one');
  assert.equal(daemonWebMatch({ webauthnConfig: () => { throw new Error('unreachable'); } }, {}, {}), null);
});

test('install script --dry-run prints every action and changes nothing; uninstall --dry-run likewise', () => {
  const prefix = mkdtempSync(join('/tmp', 'bs-apd-prefix-'));
  try {
    const env = { PATH: process.env.PATH, KELVYRON_APPROVER_PREFIX: prefix };
    const realAction = (out) => { for (const line of out.split('\n')) if (/^(\+|\[dry-run\])/.test(line)) assert.ok(line.startsWith('[dry-run]'), `real action in dry-run: ${line}`); };
    // Host independent: account names that exist nowhere, so every creation step is planned whatever
    // this machine has installed (the real approver identity may well be installed here).
    const tag = randomBytes(4).toString('hex');
    const user = `bs-t-apr-${tag}`; const group = `bs-t-apg-${tag}`;
    for (const [db, name] of [['passwd', user], ['group', group]]) assert.notEqual(spawnSync('getent', [db, name]).status, 0, `${name} exists on this host`);
    const r = spawnSync('bash', [join(REPO, 'scripts', 'install-approver-identity.sh'), '--dry-run', '--client-user', 'bs-test-nobody', '--user', user, '--group', group, '--node', process.execPath], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    for (const s of [`groupadd --system ${group}`, 'useradd --system', `usermod --append --groups ${group} bs-test-nobody`, `install -d -o ${user} -g ${user} -m 0700`, 'approverd.mjs init', 'approver.pub', 'kelvyron-approverd.service', `User=${user}`, `Group=${group}`, 'RuntimeDirectoryMode=0750', '--socket-mode 660', 'systemctl enable', '/opt/kelvyron-approver/bin/node', 'set-passphrase']) assert.ok(r.stdout.includes(s), `missing: ${s}`);
    realAction(r.stdout);
    assert.deepEqual(readdirSync(prefix), [], 'dry-run created files');
    // Default names (a new installation under the empty prefix): each account step is either planned
    // or reported in place, matching this host. Former names: tests/security/approver-names.test.mjs.
    const d = spawnSync('bash', [join(REPO, 'scripts', 'install-approver-identity.sh'), '--dry-run', '--client-user', 'bs-test-nobody', '--node', process.execPath], { encoding: 'utf8', env });
    assert.equal(d.status, 0, d.stderr);
    const hasUser = spawnSync('id', ['-u', 'kelvyron-approver']).status === 0;
    const hasGroup = spawnSync('getent', ['group', 'kelvyron-approval']).status === 0;
    assert.ok(d.stdout.includes(hasUser ? '= user kelvyron-approver (already in place)' : 'useradd --system'), `user step does not match the host (exists: ${hasUser})`);
    assert.ok(d.stdout.includes(hasGroup ? '= group kelvyron-approval (already in place)' : 'groupadd --system kelvyron-approval'), `group step does not match the host (exists: ${hasGroup})`);
    for (const s of ['install -d -o kelvyron-approver -g kelvyron-approver -m 0700', 'User=kelvyron-approver']) assert.ok(d.stdout.includes(s), `missing: ${s}`);
    realAction(d.stdout);
    assert.deepEqual(readdirSync(prefix), [], 'dry-run created files');
    const u = spawnSync('bash', [join(REPO, 'scripts', 'uninstall-approver-identity.sh'), '--dry-run', '--purge', '--client-user', 'bs-test-nobody', '--user', user, '--group', group], { encoding: 'utf8', env });
    assert.equal(u.status, 0, u.stderr);
    assert.match(u.stdout, /dry-run=1, purge=1/);
    realAction(u.stdout);
    assert.deepEqual(readdirSync(prefix), []);
    // Without root and without --dry-run both refuse before doing anything.
    if (process.getuid?.() !== 0) {
      const n = spawnSync('bash', [join(REPO, 'scripts', 'install-approver-identity.sh'), '--client-user', 'bs-test-nobody', '--node', process.execPath], { encoding: 'utf8', env });
      assert.notEqual(n.status, 0); assert.match(n.stderr, /run as root/);
      assert.equal(existsSync(join(prefix, 'opt')), false);
    }
  } finally { rmSync(prefix, { recursive: true, force: true }); }
});
