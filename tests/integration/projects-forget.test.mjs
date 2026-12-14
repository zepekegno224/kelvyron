// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// "bootstrap projects forget": the owner stops the web UI from showing a project and the server from
// running its autopilot, without deleting anything; "remember" brings it back. Refused inside agent
// sessions (an agent must not hide a project from its owner).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tempDir, bareEnv, cli } from '../helpers.mjs';
import { createApiServer } from '../../runtime/api/server.mjs';
import { projectId, projectPaths } from '../../runtime/core/paths.mjs';
import { knownProjects, resolveProject, registeredProjects } from '../../runtime/core/projects-registry.mjs';

const TOKEN = 'test-token-forget-0123456789abcdef0123';
let a; let b; let env; let idA; let idB;

before(() => {
  a = tempDir('bs-forget-a-');
  b = { dir: mkdtempSync(join(tmpdir(), 'bs-forget-b-')) };
  env = bareEnv(a.dir, { BOOTSTRAP_STORAGE: process.env.BOOTSTRAP_STORAGE || 'file' });
  assert.equal(cli(['init', '--name', 'alpha', '--objective', 'one'], { cwd: a.dir, env }).code, 0);
  assert.equal(cli(['init', '--name', 'beta', '--objective', 'two'], { cwd: b.dir, env }).code, 0);
  idA = projectId(a.dir); idB = projectId(b.dir);
});
after(() => { a.cleanup(); rmSync(b.dir, { recursive: true, force: true }); });

test('forget hides a project from the server and keeps all its data; remember brings it back', async () => {
  const srv = createApiServer({ root: null, env, token: TOKEN, web: { autopilot: true }, overrides: { autopilot: { enabledByDefault: false } } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const names = async () => (await (await fetch(`http://127.0.0.1:${srv.address().port}/api/v1/projects`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()).items.map((p) => p.name).sort();
  try {
    assert.deepEqual(await names(), ['alpha', 'beta']);
    assert.equal(srv.bootstrapWeb.pilotRoots().length, 2);
    const audit = projectPaths(b.dir, env).audit;
    const kept = statSync(audit).size;

    const f = cli(['projects', 'forget'], { cwd: b.dir, env });
    assert.equal(f.code, 0, f.err);
    assert.match(f.out, /no longer shown in the web UI/); assert.match(f.out, /Nothing was deleted/);
    assert.deepEqual(await names(), ['alpha']);
    assert.equal(resolveProject(null, idB, env), null, 'a request naming it is refused');
    assert.deepEqual(knownProjects(null, env).map((k) => k.id), [idA]);
    // The server retires its autopilot at its next look at the registry (within a minute).
    srv.bootstrapWeb.rescanProjects();
    assert.deepEqual(srv.bootstrapWeb.pilotRoots(), knownProjects(null, env).map((k) => k.root));
    // Nothing deleted: the project's data is still there and its CLI still works.
    assert.ok(statSync(audit).size >= kept);
    assert.ok(existsSync(join(b.dir, '.bootstrap')));
    assert.equal(cli(['status'], { cwd: b.dir, env }).code, 0);
    const listed = JSON.parse(cli(['projects', 'list', '--json'], { cwd: a.dir, env }).out);
    assert.deepEqual((listed.data ?? listed).map((p) => [p.id, p.shown]).sort(), [[idA, 'shown'], [idB, 'forgotten']].sort());
    assert.ok(registeredProjects(env).some((p) => p.id === idB && p.forgotten));

    const r = cli(['projects', 'remember', idB], { cwd: a.dir, env });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(await names(), ['alpha', 'beta']);
    srv.bootstrapWeb.rescanProjects();
    assert.equal(srv.bootstrapWeb.pilotRoots().length, 2, 'its autopilot runs again');
  } finally { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); }
});

test('forget and remember are refused inside an agent session, and need a registered project', () => {
  const inAgent = cli(['projects', 'forget', idB], { cwd: a.dir, env: { ...env, CLAUDECODE: '1' } });
  assert.notEqual(inAgent.code, 0);
  assert.match(inAgent.err + inAgent.out, /inside an agent session/);
  assert.ok(registeredProjects(env).every((p) => !p.forgotten));
  const unknown = cli(['projects', 'forget', 'f'.repeat(20)], { cwd: a.dir, env });
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.err + unknown.out, /No registered project has that id/);
  const bad = cli(['projects', 'forget', '../x'], { cwd: a.dir, env });
  assert.notEqual(bad.code, 0);
});
