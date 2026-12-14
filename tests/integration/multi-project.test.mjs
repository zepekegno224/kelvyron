// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Multi-project web UI: one server shows every project of the Bootstrap home
// (runtime/core/projects-registry.mjs). A request names its project by id (X-Bootstrap-Project, or
// "project" on the event stream); the server opens only a project of the registry whose
// protected directory checks out, never a folder taken from the request. Reads, web writes, step-ups
// and event streams act on the project named. A software authenticator builds real assertions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tempDir, bareEnv, cli, makeRuntime, writeTree } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { projectId, projectPaths } from '../../runtime/core/paths.mjs';
import { knownProjects, resolveProject } from '../../runtime/core/projects-registry.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { createEnrollmentCode } from '../../runtime/security/web-credentials.mjs';
import { SoftAuthenticator } from '../fixtures/soft-authenticator.mjs';
import { WebClient } from '../fixtures/web-client.mjs';

const PASS = 'correct horse battery staple';
const ORIGIN = 'http://localhost:7878';
const TOKEN = 'test-token-multi-project-0123456789abcdef';
const MIN = 60_000;
let a; let b; let other; let env; let srv; let port; let now = Date.now();
const clock = () => now;
const rtA = () => makeRuntime(a.dir, env);
const rtB = () => makeRuntime(b.dir, env);
const client = () => new WebClient({ port, origin: ORIGIN });
const auth = new SoftAuthenticator({ rpId: 'localhost', origin: ORIGIN });
let idA; let idB;
const read = async (path, project) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, { headers: { authorization: `Bearer ${TOKEN}`, ...(project ? { 'x-bootstrap-project': project } : {}) } });
  return { status: r.status, json: await r.json() };
};
async function login(c, extra = {}) {
  const o = await c.post('/api/v1/auth/login/options', {}, 'auth');
  const r = await c.post('/api/v1/auth/login', { loginId: o.json.loginId, credential: auth.get({ challenge: o.json.publicKey.challenge }), ...extra }, 'auth');
  assert.equal(r.status, 200, r.text);
  return c;
}

before(async () => {
  a = tempDir('bs-multi-a-');
  b = { dir: mkdtempSync(join(tmpdir(), 'bs-multi-b-')) };
  other = { dir: mkdtempSync(join(tmpdir(), 'bs-multi-x-')) };
  env = bareEnv(a.dir, { BOOTSTRAP_STORAGE: process.env.BOOTSTRAP_STORAGE || 'file' });
  writeTree(a.dir, { 'README.md': '# project A\n' });
  writeTree(b.dir, { 'README.md': '# project B\n' });
  // Two projects in the same Bootstrap home.
  assert.equal(cli(['init', '--name', 'alpha', '--objective', 'first'], { cwd: a.dir, env }).code, 0);
  assert.equal(cli(['init', '--name', 'beta', '--objective', 'second'], { cwd: b.dir, env }).code, 0);
  idA = projectId(a.dir); idB = projectId(b.dir);
  // Entries that must not be opened: a project-root naming another folder than its own id, a folder
  // that is not a project, a link instead of a directory, and a malformed name.
  const home = env.BOOTSTRAP_HOME;
  const forged = join(home, 'projects', 'f'.repeat(20)); mkdirSync(forged, { recursive: true });
  writeFileSync(join(forged, 'project-root'), `${b.dir}\n`);
  const plain = join(home, 'projects', projectId(other.dir)); mkdirSync(plain, { recursive: true });
  writeFileSync(join(plain, 'project-root'), `${other.dir}\n`);
  symlinkSync(join(home, 'projects', idB), join(home, 'projects', 'e'.repeat(20)));
  mkdirSync(join(home, 'projects', 'not-a-project-id'), { recursive: true });
  setApproverPassphrase(env, PASS);
  srv = createApiServer({ root: a.dir, env, token: TOKEN, clock, web: { origins: [ORIGIN] }, overrides: { security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } }, autopilot: { enabledByDefault: false } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
  const c = client();
  const { code } = createEnrollmentCode(env, { now });
  const o = await c.post('/api/v1/auth/enroll/options', { code }, 'auth');
  const en = await c.post('/api/v1/auth/enroll', { enrollId: o.json.enrollId, code, passphrase: PASS, label: 'm', credential: auth.create({ challenge: o.json.publicKey.challenge }) }, 'auth');
  assert.equal(en.status, 200, en.text);
});
after(async () => {
  srv.closeAllConnections?.(); await new Promise((r) => srv.close(r));
  a.cleanup(); rmSync(b.dir, { recursive: true, force: true }); rmSync(other.dir, { recursive: true, force: true });
});

test('the registry: the server\'s own project first, then every registered project that checks out; nothing else', () => {
  const known = knownProjects(a.dir, env);
  assert.deepEqual(known.map((k) => [k.id, k.served]), [[idA, true], [idB, false]]);
  assert.equal(resolveProject(a.dir, idB, env), known[1].root);
  for (const bad of ['f'.repeat(20), 'e'.repeat(20), projectId(other.dir), 'not-a-project-id', '../projects', `${idB}/..`, '', null]) assert.equal(resolveProject(a.dir, bad, env), null, String(bad));
});

test('GET /projects lists both projects, marks the served one and the one the request acts on', async () => {
  const mine = await read('/projects');
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.json.items.map((p) => [p.name, p.served, p.current]).sort(), [['alpha', true, true], ['beta', false, false]]);
  const theirs = await read('/projects', idB);
  assert.deepEqual(theirs.json.items.map((p) => [p.name, p.current]).sort(), [['alpha', false], ['beta', true]]);
});

test('the list of projects reuses a row while nothing changed in that project, and counts again as soon as something did', async () => {
  const beta = async () => (await read('/projects')).json.items.find((p) => p.id === idB);
  const before = (await beta()).waiting;
  // Something new waits in beta: the next read counts it.
  rtB().approvals.request({ action: 'deploy', target: 'beta', reason: 'counted at once' });
  assert.equal((await beta()).waiting, before + 1);
  if ((env.BOOTSTRAP_STORAGE || 'file') === 'file') {
    // A change that leaves the project's state files looking untouched (times put back): the row is reused...
    const dir = projectPaths(b.dir, env).state;
    const fixed = Math.floor(statSync(dir).mtimeMs / 1000) - 60; // whole seconds: restored exactly
    utimesSync(dir, fixed, fixed);
    assert.equal((await beta()).name, 'beta');
    rtB().state.setSingleton('project', { ...rtB().state.getSingleton('project'), name: 'beta renamed' });
    utimesSync(dir, fixed, fixed);
    assert.equal((await beta()).name, 'beta', 'reused');
    // ...for 30 seconds at most.
    now += 31_000;
    assert.equal((await beta()).name, 'beta renamed', 'built again after the time limit');
    rtB().state.setSingleton('project', { ...rtB().state.getSingleton('project'), name: 'beta' });
    assert.equal((await beta()).name, 'beta', 'a real change is seen at once');
  }
});

test('reads act on the project named, and a project the server does not know is refused', async () => {
  const runB = (await rtB().orchestrator.plan('Write the beta guide', { autopilot: false })).run;
  const inA = await read('/workflow-runs');
  const inB = await read('/workflow-runs', idB);
  assert.ok(inB.json.items.some((r) => r.id === runB.id));
  assert.ok(!inA.json.items.some((r) => r.id === runB.id), 'not in the served project');
  const tasksB = (await read('/tasks', idB)).json.items; const tasksA = (await read('/tasks')).json.items;
  assert.ok(tasksB.some((t) => t.workflowRunId === runB.id) && !tasksA.some((t) => t.workflowRunId === runB.id), 'its tasks too');
  for (const bad of ['f'.repeat(20), 'e'.repeat(20), projectId(other.dir), '../../etc', 'x']) {
    const r = await read('/workflow-runs', bad);
    assert.equal(r.status, 404, bad);
    assert.equal(r.json.error.code, 'PROJECT_NOT_FOUND');
  }
});

test('web writes act on the project named; a passkey confirmation prepared for one project is refused in another', async () => {
  now += 60 * MIN;
  const c = await login(client());
  const created = await c.post('/api/v1/objectives', { objective: 'Plan the beta launch', agentsDecide: false }, 'mission', { headers: { 'X-Bootstrap-Project': idB } });
  assert.equal(created.status, 201, created.text);
  const runId = created.json.runId;
  assert.ok(rtB().workflows.runs().some((r) => r.id === runId), 'created in beta');
  assert.ok(!rtA().workflows.runs().some((r) => r.id === runId), 'not in alpha');
  assert.ok(rtB().audit.read({ type: 'web.objective.created' }).some((e) => e.data.runId === runId), 'audited in beta');
  // Starting it from the web runs it with beta's autopilot; alpha's run list is untouched.
  const started = await c.post(`/api/v1/workflow-runs/${runId}/run`, {}, 'mission', { headers: { 'X-Bootstrap-Project': idB } });
  assert.ok([200, 202].includes(started.status), started.text);
  assert.equal(rtB().workflows.getRun(runId).autopilot?.enabled, true);
  assert.equal((await c.post(`/api/v1/workflow-runs/${runId}/run`, {}, 'mission')).status, 404, 'not a run of alpha');
  // A confirmation prepared in alpha cannot be spent in beta (decision window closed: a passkey is asked).
  const body = { objective: 'Write the alpha handbook', agentsDecide: true, budgetUsd: 2 };
  const o = await c.post('/api/v1/objectives/options', body, 'mission');
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.windowed, false);
  const before = rtB().workflows.runs().length;
  const moved = await c.post('/api/v1/objectives', { ...body, stepUpId: o.json.stepUpId, assertion: auth.get({ challenge: o.json.publicKey.challenge }) }, 'mission', { headers: { 'X-Bootstrap-Project': idB } });
  assert.equal(moved.status, 401, moved.text);
  assert.equal(rtB().workflows.runs().length, before, 'nothing created in beta');
  // An unknown project is refused before anything is read or written.
  const unknown = await c.post('/api/v1/objectives', { objective: 'Plan it', agentsDecide: false }, 'mission', { headers: { 'X-Bootstrap-Project': 'f'.repeat(20) } });
  assert.equal(unknown.status, 404);
});

test('an event stream follows the project it names', async () => {
  const sB = await new WebClient({ port, token: TOKEN }).stream(`/api/v1/events?project=${idB}`);
  const sA = await new WebClient({ port, token: TOKEN }).stream('/api/v1/events');
  try {
    assert.equal(sB.status, 200);
    const inB = rtB().approvals.request({ action: 'deploy', target: 'beta', reason: 'beta stream' }).id;
    const inA = rtA().approvals.request({ action: 'deploy', target: 'alpha', reason: 'alpha stream' }).id;
    const has = (s, id) => (e) => JSON.stringify(e).includes(id);
    await sB.waitFor(has(sB, inB));
    await sA.waitFor(has(sA, inA));
    await new Promise((r) => setTimeout(r, 600));
    assert.ok(!sB.events.some(has(sB, inA)), 'alpha events are not sent to a beta stream');
    assert.ok(!sA.events.some(has(sA, inB)), 'beta events are not sent to an alpha stream');
  } finally { sB.close(); sA.close(); }
  const bad = await new WebClient({ port, token: TOKEN }).stream(`/api/v1/events?project=${'f'.repeat(20)}`);
  assert.equal(bad.status, 404);
  bad.close();
});

test('a stream that watches the projects is told when another one changes, never what changed there', async () => {
  const watch = await new WebClient({ port, token: TOKEN }).stream(`/api/v1/events?project=${idA}&projects=all`);
  try {
    assert.equal(watch.status, 200);
    const inB = rtB().approvals.request({ action: 'deploy', target: 'beta', reason: 'watched from alpha' }).id;
    await watch.waitFor((e) => e.type === 'projects.changed' && e.subject === idB);
    const inA = rtA().approvals.request({ action: 'deploy', target: 'alpha', reason: 'alpha itself' }).id;
    await watch.waitFor((e) => JSON.stringify(e).includes(inA));
    await new Promise((r) => setTimeout(r, 1200));
    const notes = watch.events.filter((e) => e.type === 'projects.changed');
    assert.deepEqual(notes[0].data, { project: idB }, 'only the project id');
    assert.ok(!watch.events.some((e) => JSON.stringify(e).includes(inB)), 'nothing of beta\'s events');
    assert.ok(!notes.some((e) => e.subject === idA), 'its own project comes as its own events');
  } finally { watch.close(); }
  for (const bad of ['projects=some', `projects=all&mission=msn-x`]) {
    const r = await new WebClient({ port, token: TOKEN }).stream(`/api/v1/events?${bad}`);
    assert.equal(r.status, 400, bad); r.close();
  }
});

test('a server without a project of its own: every project is equal, a request names one, sign-in needs none, every project has its autopilot', async () => {
  const hub = createApiServer({ root: null, env, token: TOKEN, clock, web: { origins: [ORIGIN], autopilot: true }, overrides: { security: { web: { allowInProcessDecisions: true, decisionWindowMinutes: 0 } }, autopilot: { enabledByDefault: false } } });
  await new Promise((r) => hub.listen(0, '127.0.0.1', r));
  const hp = hub.address().port;
  const get = async (path, project) => {
    const r = await fetch(`http://127.0.0.1:${hp}/api/v1${path}`, { headers: { authorization: `Bearer ${TOKEN}`, ...(project ? { 'x-bootstrap-project': project } : {}) } });
    return { status: r.status, json: await r.json() };
  };
  try {
    const list = await get('/projects');
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.items.map((p) => [p.name, p.served, p.current]).sort(), [['alpha', false, false], ['beta', false, false]]);
    assert.ok(list.json.items.every((p) => Number.isInteger(p.waiting)), 'each project says how much waits for a person');
    // Anything about a project needs its id; with it, the project answers.
    for (const path of ['/tasks', '/runtime/status', '/attention', '/approvals']) {
      const r = await get(path);
      assert.equal(r.status, 400, path); assert.equal(r.json.error.code, 'PROJECT_REQUIRED', path);
    }
    assert.equal((await get('/tasks', idB)).status, 200);
    assert.equal((await get('/session')).status, 200);
    assert.equal((await get('/tasks', 'f'.repeat(20))).status, 404);
    // Signing in names no project; a write without one is refused before anything is read.
    // A server just started: its first passkey sign-in also takes the approver passphrase (in-process store).
    const c = await login(new WebClient({ port: hp, origin: ORIGIN }), { passphrase: PASS });
    assert.equal((await c.call('/api/v1/auth/status')).status, 200);
    // That sign-in belongs to no project: it is in the server's own log, readable without a project.
    const log = await get('/audit?limit=50');
    assert.equal(log.status, 200);
    assert.ok(log.json.items.some((e) => /^web\.login/.test(e.type)), 'the sign-in is in the server log');
    assert.equal((await get('/audit/integrity')).json.valid, true);
    const write = await c.post('/api/v1/objectives', { objective: 'Plan it', agentsDecide: false }, 'mission');
    assert.equal(write.status, 400, write.text); assert.equal(write.json.error.code, 'PROJECT_REQUIRED');
    // Its own data (the global configuration and the sign-in audit) is not a project.
    assert.ok(!knownProjects(null, env).some((k) => k.root.startsWith(join(env.BOOTSTRAP_HOME, 'server'))));
    // The list of projects is kept live: the server's own stream, without a project, watches them all.
    const root = await new WebClient({ port: hp, token: TOKEN }).stream('/api/v1/events?projects=all');
    try {
      assert.equal(root.status, 200);
      rtA().approvals.request({ action: 'deploy', target: 'alpha', reason: 'seen from the list' });
      await root.waitFor((e) => e.type === 'projects.changed' && e.subject === idA);
    } finally { root.close(); }
    // Runs left on autopilot resume in every project after a restart: each has its supervisor from the start.
    assert.deepEqual(hub.bootstrapWeb.pilotRoots().sort(), knownProjects(null, env).map((k) => k.root).sort());
  } finally { hub.closeAllConnections?.(); await new Promise((r) => hub.close(r)); }
});

test('usage across projects: "scope=all" adds every project up, one group and one budget per project; without it, only the project named', async () => {
  const call = (input, output) => ({ provider: 'anthropic', model: 'm-1', purpose: 'plan', usage: { reported: true, inputTokens: input, outputTokens: output }, pricing: null, durationMs: 5, outcome: 'success' });
  rtA().resources.record(call(1000, 100));
  rtB().resources.record(call(3000, 300));
  rtB().resources.record(call(500, 50));
  const onlyA = await read('/usage?groupBy=project', idA);
  const onlyB = await read('/usage?groupBy=project', idB);
  assert.equal(onlyA.status, 200);
  assert.deepEqual(onlyA.json.groups.map((g) => g.key), [idA], 'one project by default: the one named');
  assert.match(onlyA.json.notes.at(-1), /one project/);
  const every = await read('/usage?groupBy=project&scope=all', idA);
  assert.equal(every.status, 200);
  assert.equal(every.json.totals.calls, onlyA.json.totals.calls + onlyB.json.totals.calls);
  assert.equal(every.json.totals.inputTokens, onlyA.json.totals.inputTokens + onlyB.json.totals.inputTokens);
  const byId = Object.fromEntries(every.json.groups.map((g) => [g.key, g]));
  assert.deepEqual(Object.keys(byId).sort(), [idA, idB].sort(), 'one group per known project, nothing else');
  assert.equal(byId[idA].label, 'alpha'); assert.equal(byId[idB].label, 'beta');
  assert.equal(byId[idB].calls, onlyB.json.totals.calls);
  assert.deepEqual(every.json.budgets.filter((x) => x.scope === 'project').map((x) => x.subject).sort(), ['alpha', 'beta']);
  assert.match(every.json.notes.at(-1), /every project this server knows \(2\)/);
  // Another grouping keeps the total of every project.
  const days = (await read('/usage?scope=all', idA)).json;
  assert.equal(days.groups.reduce((n, g) => n + g.calls, 0), every.json.totals.calls);
  for (const q of ['scope=nope', 'scope=all&scope=all']) assert.equal((await read(`/usage?${q}`, idA)).status, 400, q);
  // A server without a project of its own answers the report of every project, and only that one.
  const hub = createApiServer({ root: null, env, token: TOKEN, clock, overrides: { autopilot: { enabledByDefault: false } } });
  await new Promise((r) => hub.listen(0, '127.0.0.1', r));
  try {
    const get = async (path) => {
      const r = await fetch(`http://127.0.0.1:${hub.address().port}/api/v1${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
      return { status: r.status, json: await r.json() };
    };
    const none = await get('/usage');
    assert.equal(none.status, 400); assert.equal(none.json.error.code, 'PROJECT_REQUIRED');
    const all = await get('/usage?scope=all&groupBy=project');
    assert.equal(all.status, 200);
    assert.equal(all.json.totals.calls, every.json.totals.calls);
    assert.deepEqual(all.json.groups.map((g) => g.label).sort(), ['alpha', 'beta']);
  } finally { hub.closeAllConnections?.(); await new Promise((r) => hub.close(r)); }
});
