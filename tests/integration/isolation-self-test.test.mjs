// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// "kelvyron doctor" runs the isolation self-test and records its result, keyed with the audit
// signing key; the security report of the API reads that record instead of reporting the six
// isolation capabilities UNKNOWN forever. Disposable homes and synthetic records only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, bareEnv, cli, writeTree, makeRuntime } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { PROBE_KEYS } from '../../runtime/security/agent-sandbox.mjs';
import {
  ISOLATION_CAPABILITIES, PROBE_GROUPS, SELF_TEST_MAX_AGE_MS, selfTestFile, groupProbe, manifestCheck, brokerCheck,
  runIsolationSelfTest, writeSelfTestRecord, readSelfTestRecord,
} from '../../runtime/security/isolation-self-test.mjs';

const bwrap = existsSync(process.env.KELVYRON_BWRAP || '/usr/bin/bwrap');
const TOKEN = 'test-token-selftest-0123456789abcdefghijk';
const KEY = Buffer.alloc(32, 7);
const IDS = ISOLATION_CAPABILITIES.map(([id]) => id);
const allPass = (at = new Date().toISOString()) => ({ at, kernel: 'k1', bwrap: '/usr/bin/bwrap', mode: 'required', capabilities: Object.fromEntries(IDS.map((id) => [id, { status: 'PASS', detail: `${id} ok` }])) });
let ws; let env; let srv; let port;

const report = () => new Promise((ok, ko) => {
  const req = request({ host: '127.0.0.1', port, path: '/api/v1/security/report', headers: { Authorization: `Bearer ${TOKEN}` } }, (res) => {
    let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => ok(JSON.parse(d)));
  });
  req.on('error', ko); req.end();
});
const caps = (r) => Object.fromEntries(r.capabilities.filter((c) => IDS.includes(c.id)).map((c) => [c.id, c]));

before(async () => {
  ws = tempDir('bs-selftest-');
  env = bareEnv(ws.dir, { KELVYRON_STORAGE: 'file' });
  writeTree(ws.dir, { 'README.md': '# self-test fixture\n' });
  assert.equal(cli(['init', '--name', 'selftest-fixture'], { cwd: ws.dir, env }).code, 0);
  srv = createApiServer({ root: ws.dir, env, token: TOKEN });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('every probe vector of the sandbox self-test belongs to exactly one capability', () => {
  const grouped = Object.values(PROBE_GROUPS).flat();
  assert.deepEqual([...grouped].sort(), [...PROBE_KEYS].sort());
  assert.equal(new Set(grouped).size, grouped.length);
});

test('probe results are grouped by capability; a sandbox that did not start fails all four', () => {
  const probe = Object.fromEntries(PROBE_KEYS.map((k) => [k, 'denied']));
  const ok = groupProbe({ ok: true, detail: 'all denied', probe });
  for (const id of Object.keys(PROBE_GROUPS)) assert.equal(ok[id].status, 'PASS', id);
  const leak = groupProbe({ ok: false, detail: 'x', probe: { ...probe, directOutbound: 'CONNECTED' } });
  assert.equal(leak['egress-proxy'].status, 'FAIL');
  assert.match(leak['egress-proxy'].detail, /directOutbound=CONNECTED/);
  assert.equal(leak['filesystem-isolation'].status, 'PASS');
  assert.equal(leak.sandbox.status, 'FAIL', 'an overall failure never leaves the sandbox at PASS');
  const none = groupProbe({ ok: false, detail: 'bubblewrap not found at /nope' });
  for (const id of Object.keys(PROBE_GROUPS)) assert.deepEqual(none[id], { status: 'FAIL', detail: 'bubblewrap not found at /nope' });
});

test('functional checks: the workspace manifest and the approval broker', async () => {
  assert.equal(manifestCheck().status, 'PASS');
  const rt = makeRuntime(ws.dir, env);
  const b = await brokerCheck(rt);
  assert.equal(b.status, 'PASS', b.detail);
});

test('a sandbox that cannot start is recorded as FAIL, never PASS', async () => {
  const rt = makeRuntime(ws.dir, env);
  const r = await runIsolationSelfTest(rt, { env, sandboxTest: async () => ({ ok: false, detail: 'bubblewrap not found at /nonexistent' }) });
  for (const id of Object.keys(PROBE_GROUPS)) assert.equal(r.capabilities[id].status, 'FAIL', id);
  assert.equal(r.capabilities['workspace-manifest'].status, 'PASS');
});

test('the record: keyed, private, refused when modified, out of date after 7 days or a kernel change', () => {
  const t = tempDir('bs-strec-');
  try {
    const home = t.dir;
    assert.deepEqual(readSelfTestRecord(home, KEY), { state: 'none' });
    assert.equal(writeSelfTestRecord(home, null, allPass()).recorded, false, 'never written without a key');
    assert.equal(existsSync(selfTestFile(home)), false);
    const at = new Date().toISOString();
    assert.equal(writeSelfTestRecord(home, KEY, allPass(at)).recorded, true);
    assert.equal(statSync(selfTestFile(home)).mode & 0o777, 0o600);
    assert.equal(statSync(join(home, 'security')).mode & 0o777, 0o700);
    const ok = readSelfTestRecord(home, KEY, { kernel: 'k1' });
    assert.equal(ok.state, 'valid'); assert.equal(ok.stale, null); assert.equal(ok.record.at, at);
    assert.equal(ok.record.capabilities.sandbox.status, 'PASS');
    assert.equal(readSelfTestRecord(home, null).state, 'unverifiable');
    assert.equal(readSelfTestRecord(home, Buffer.alloc(32, 8), { kernel: 'k1' }).state, 'invalid', 'another key');
    assert.match(readSelfTestRecord(home, KEY, { kernel: 'k1', now: Date.parse(at) + SELF_TEST_MAX_AGE_MS + 1000 }).stale, /older than 7 days/);
    assert.match(readSelfTestRecord(home, KEY, { kernel: 'k2' }).stale, /kernel changed/);
    // A FAIL turned into a PASS by hand does not verify.
    writeSelfTestRecord(home, KEY, { ...allPass(at), capabilities: { ...allPass(at).capabilities, sandbox: { status: 'FAIL', detail: 'leak' } } });
    const raw = JSON.parse(readFileSync(selfTestFile(home), 'utf8'));
    raw.capabilities.sandbox.status = 'PASS';
    writeFileSync(selfTestFile(home), JSON.stringify(raw));
    const bad = readSelfTestRecord(home, KEY, { kernel: 'k1' });
    assert.equal(bad.state, 'invalid'); assert.match(bad.detail, /does not verify/);
    writeFileSync(selfTestFile(home), 'not json');
    assert.equal(readSelfTestRecord(home, KEY).state, 'invalid');
  } finally { t.cleanup(); }
});

test('the security report reads the record: UNKNOWN without one, the recorded results with one, FAIL when modified', async () => {
  const rt = makeRuntime(ws.dir, env);
  const file = selfTestFile(rt.paths.home);
  let r = await report();
  for (const id of IDS) { assert.equal(caps(r)[id].status, 'UNKNOWN', id); assert.match(caps(r)[id].detail, /Never verified on this machine/); }
  assert.equal(r.selfTestAt, null);
  const rec = allPass(); rec.kernel = (await import('node:os')).release();
  rec.capabilities['approval-broker'] = { status: 'FAIL', detail: 'wrong token accepted' };
  assert.equal(writeSelfTestRecord(rt.paths.home, rt.audit.key, rec).recorded, true);
  r = await report();
  assert.equal(r.selfTestAt, rec.at);
  assert.equal(caps(r).sandbox.status, 'PASS'); assert.equal(caps(r).sandbox.verifiedAt, rec.at);
  assert.equal(caps(r)['approval-broker'].status, 'FAIL'); assert.equal(caps(r)['approval-broker'].detail, 'wrong token accepted');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  raw.capabilities['approval-broker'].status = 'PASS';
  writeFileSync(file, JSON.stringify(raw));
  r = await report();
  for (const id of IDS) assert.equal(caps(r)[id].status, 'FAIL', id);
  assert.equal(r.selfTestAt, null);
  writeSelfTestRecord(rt.paths.home, rt.audit.key, { ...rec, kernel: 'another-kernel' });
  r = await report();
  for (const id of IDS) assert.equal(caps(r)[id].status, 'UNKNOWN', id);
  assert.match(caps(r).sandbox.detail, /out of date: the kernel changed/);
  assert.equal(r.selfTestAt, rec.at, 'the date of the last self-test is still shown');
});

test('kelvyron doctor runs the self-test and records it; --quick and an agent sandbox record nothing', { skip: !bwrap && 'needs bubblewrap' }, async () => {
  const t = tempDir('bs-doctor-');
  try {
    const e = bareEnv(t.dir, { KELVYRON_STORAGE: 'file' });
    writeTree(t.dir, { 'README.md': '# doctor fixture\n' });
    assert.equal(cli(['init', '--name', 'doctor-fixture'], { cwd: t.dir, env: e }).code, 0);
    const rt = makeRuntime(t.dir, e);
    const file = selfTestFile(rt.paths.home);
    const quick = JSON.parse(cli(['doctor', '--quick', '--json'], { cwd: t.dir, env: e }).out);
    assert.equal(quick.data?.selfTest ?? quick.selfTest ?? null, null);
    assert.equal(existsSync(file), false);
    const inSandbox = cli(['doctor', '--json'], { cwd: t.dir, env: { ...e, KELVYRON_SANDBOX: '1' } });
    assert.notEqual(inSandbox.code, 0, 'the CLI refuses doctor inside an agent sandbox');
    assert.equal(existsSync(file), false);
    const r = cli(['doctor', '--json'], { cwd: t.dir, env: e });
    assert.equal(r.code, 0, r.out);
    const out = JSON.parse(r.out); const data = out.data ?? out;
    for (const id of IDS) assert.equal(data.selfTest.capabilities[id].status, 'PASS', `${id}: ${data.selfTest.capabilities[id].detail}`);
    assert.equal(data.selfTest.recorded, true);
    const rec = readSelfTestRecord(rt.paths.home, makeRuntime(t.dir, e).audit.key);
    assert.equal(rec.state, 'valid'); assert.equal(rec.stale, null);
    assert.equal(rec.record.at, data.selfTest.at);
    const ev = makeRuntime(t.dir, e).audit.read({ type: 'security.selftest' });
    assert.equal(ev.length, 1); assert.equal(ev[0].data.results.sandbox, 'PASS');
    assert.equal(makeRuntime(t.dir, e).audit.verify().valid, true);
  } finally { t.cleanup(); }
});
