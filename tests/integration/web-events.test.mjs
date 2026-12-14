// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// GET /api/v1/events (cycle 2.15): authenticated, bounded server-sent events of redacted audit and
// mission output; and the mission sandbox has no network route to the serve port.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, appendFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer, createToken } from '../../runtime/api/server.mjs';
import { WEB } from '../../runtime/api/web-layer.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { setProviderSecret } from '../../runtime/security/provider-secrets.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKE1234567890';
const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-events-0123456789abcdefghijk';
let ws; let env; let srv; let port; let mission;
const rt = () => makeRuntime(ws.dir, env);
const client = (o = {}) => new WebClient({ port, origin: ORIGIN, ...o });

before(async () => {
  ws = tempDir('bs-web-ev-');
  env = bareEnv(ws.dir, { BOOTSTRAP_STORAGE: process.env.BOOTSTRAP_STORAGE || 'file' });
  writeTree(ws.dir, { 'README.md': '# events fixture\n' });
  assert.equal(cli(['init', '--name', 'events-fixture', '--objective', 'stream'], { cwd: ws.dir, env }).code, 0);
  setApproverPassphrase(env, PASS);
  const r = rt();
  const task = r.tasks.create({ title: 'Stream me', objective: 'stream', acceptanceCriteria: ['streamed'] });
  mission = r.missions.create(r.tasks.get(task.id), { provider: 'claude-code' });
  mkdirSync(join(r.paths.missions, mission.id), { recursive: true });
  writeFileSync(join(r.paths.missions, mission.id, 'events.jsonl'), `${JSON.stringify({ at: '2026-12-01T10:00:00.000Z', type: 'session.started', model: 'm' })}\n`);
// Phase 7: these tests check the passkey step-up of every decision, so the decision window
// (security.web.decisionWindowMinutes, default 15) is off here; it is tested in web-decision-window.test.mjs.
  srv = createApiServer({ root: ws.dir, env, token: TOKEN, web: { origins: [ORIGIN] }, overrides: { security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } } } });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  port = srv.address().port;
});
after(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); ws.cleanup(); });

test('the stream needs the bearer token or a signed-in session; unauthenticated requests are closed', async () => {
  const anon = client();
  const r = await anon.call('/api/v1/events');
  assert.equal(r.status, 401); assert.equal(r.headers.connection, 'close');
  assert.equal((await anon.call('/api/v1/events', { token: 'wrong-token' })).status, 401);
  assert.equal((await anon.call('/api/v1/events', { method: 'POST', body: {} })).status, 405);
});

test('bearer stream: event-stream headers, redacted audit events mapped to frontend event types', async () => {
  const s = await client({ token: TOKEN }).stream('/api/v1/events');
  try {
    assert.equal(s.status, 200);
    assert.match(s.headers['content-type'], /^text\/event-stream/);
    assert.equal(s.headers['cache-control'], 'no-store');
    assert.equal(s.headers['access-control-allow-origin'], undefined);
    const id = rt().approvals.request({ action: 'deploy', target: `prod ${FAKE_KEY}`, reason: 'stream test' }).id;
    const ev = await s.waitFor((e) => e.type === 'approval.requested' && e.data.id === id);
    assert.equal(ev.subject, id); assert.equal(ev.data.action, 'deploy');
    assert.ok(!JSON.stringify(s.events).includes(FAKE_KEY), 'secrets are redacted in events');
    assert.match(s.text, /^retry: 5000/m);
  } finally { s.close(); }
});

test('session stream and live mission output: redacted, terminal-safe, resumable after a sequence number', async () => {
  const c = client();
  const a = new SoftAuthenticator({ origin: ORIGIN });
  const { code } = createEnrollmentCode(env);
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'ev', credential: a.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
  const file = join(rt().paths.missions, mission.id, 'events.jsonl');
  const s = await c.stream(`/api/v1/events?mission=${mission.id}`);
  try {
    assert.equal(s.status, 200);
    appendFileSync(file, `${JSON.stringify({ at: '2026-12-01T10:00:01.000Z', type: 'message', text: `working on it ${FAKE_KEY} \u001b[31mred‮` })}\n`);
    const ev = await s.waitFor((e) => e.type === 'mission.output');
    assert.equal(ev.subject, mission.id); assert.equal(ev.data.missionId, mission.id);
    assert.match(ev.data.text, /working on it/);
    assert.ok(!ev.data.text.includes(FAKE_KEY)); assert.ok(!/[\u001b‮]/.test(ev.data.text));
    assert.ok(!s.events.some((e) => e.type === 'mission.output' && /session/.test(e.data.text ?? '') && e.data.seq === 0), 'without after, only new lines');
  } finally { s.close(); }
  // Resume after the first line: the second line is replayed, the first is not.
  const r = await c.stream(`/api/v1/events?mission=${mission.id}&after=0`);
  try {
    appendFileSync(file, `${JSON.stringify({ at: '2026-12-01T10:00:02.000Z', type: 'message', text: 'third line' })}\n`);
    await r.waitFor((e) => e.type === 'mission.output' && /third line/.test(e.data.text));
    const seqs = r.events.filter((e) => e.type === 'mission.output').map((e) => e.data.seq);
    assert.ok(!seqs.includes(0)); assert.ok(seqs.length >= 2);
  } finally { r.close(); }
});

test('stream limits: query validation, unknown mission, at most N concurrent streams, link refused', async () => {
  const b = client({ token: TOKEN });
  for (const q of ['?foo=1', '?mission=bad', '?mission=msn-a&mission=msn-b', '?after=3', `?mission=${mission.id}&after=-1`]) assert.equal((await b.call(`/api/v1/events${q}`)).status, 400, q);
  assert.equal((await b.call('/api/v1/events?mission=msn-unknown-1')).status, 404);
  const open = [];
  try {
    for (let i = 0; i < WEB.maxStreams; i++) { const s = await b.stream('/api/v1/events'); assert.equal(s.status, 200); open.push(s); }
    const extra = await b.call('/api/v1/events');
    assert.equal(extra.status, 429); assert.ok(Number(extra.headers['retry-after']) > 0);
  } finally { for (const s of open) s.close(); }
  await new Promise((r) => setTimeout(r, 200));
  const again = await b.stream('/api/v1/events');
  assert.equal(again.status, 200, 'slots are released when clients go away'); again.close();
  // A mission output directory replaced by a link is refused.
  const r = rt();
  const m2 = r.missions.create(r.tasks.get(mission.taskId), { provider: 'claude-code' });
  symlinkSync('/etc', join(r.paths.missions, m2.id));
  assert.equal((await b.call(`/api/v1/events?mission=${m2.id}`)).status, 500);
});

// The serve port is a loopback TCP port. Mission sandboxes run in their own network namespace
// (bwrap --unshare-net), so 127.0.0.1 inside is a different, empty loopback: no route to the API.
test('a mission sandbox has no route to the serve port and cannot read the token, the web store or stored provider keys', { skip: !existsSync('/usr/bin/bwrap') && 'bwrap not installed' }, async () => {
  const { buildSandbox } = await import('../../runtime/security/agent-sandbox.mjs');
  const home = env.BOOTSTRAP_HOME;
  createToken(env, TOKEN);
  setProviderSecret(env, 'openai', 'zzSANDBOXKEYzz0123456789abcd');
  for (const f of [join(home, 'api', 'token'), join(home, 'web', 'credentials.json'), join(home, 'secrets', 'providers.json')]) assert.ok(existsSync(f), `${f} exists on the host`);
  // Control: the port is reachable from the host.
  const hostOk = await new Promise((ok) => { const c = connect(port, '127.0.0.1', () => { c.destroy(); ok(true); }); c.on('error', () => ok(false)); });
  assert.equal(hostOk, true);
  const code = `const net=require('net'),fs=require('fs');const out={};const t=(h)=>new Promise(r=>{const c=net.connect(${port},h,()=>{c.destroy();r('CONNECTED')});c.on('error',e=>r('denied:'+e.code));setTimeout(()=>r('timeout'),1500)});(async()=>{out.v4=await t('127.0.0.1');out.v6=await t('::1');for(const f of ${JSON.stringify([join(home, 'api', 'token'), join(home, 'web', 'credentials.json'), join(home, 'secrets', 'providers.json')])}){try{fs.readFileSync(f);out[f]='READ'}catch(e){out[f]='denied:'+e.code}}process.stdout.write(JSON.stringify(out))})()`;
  const t = tempDir('bs-web-sb-'); writeTree(t.dir, { 'README.md': '# sb\n' }); mkdirSync(join(t.dir, '.git'));
  const sb = buildSandbox({ command: process.execPath, args: ['-e', code], cwd: t.dir, projectRoot: t.dir, home, hostEnv: process.env });
  try {
    const out = await new Promise((ok) => { const c = spawn(sb.command, sb.args, { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('close', () => ok(JSON.parse(o || '{}'))); });
    assert.match(out.v4, /^denied:/, JSON.stringify(out)); assert.match(out.v6, /^denied:|^timeout$/, JSON.stringify(out));
    for (const [k, v] of Object.entries(out)) if (k.startsWith('/')) assert.match(v, /^denied:/, k);
  } finally { sb.cleanup(); rmSync(t.dir, { recursive: true, force: true }); }
});
