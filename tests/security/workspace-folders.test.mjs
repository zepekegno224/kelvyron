// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Folder names: the global folder is ~/.kelvyron (KELVYRON_HOME sets another one) and the workspace
// folder of a project is <project>/.kelvyron. The guard hook, the sandbox and the writer lock protect it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { tempDir, bareEnv, makeRuntime, REPO } from '../helpers.mjs';
import { globalHome, projectPaths } from '../../runtime/core/paths.mjs';
import { rootOf } from '../../runtime/core/projects-registry.mjs';
import { lockLocation } from '../../runtime/security/workspace-writer-lock.mjs';
import { buildSandbox } from '../../runtime/security/agent-sandbox.mjs';

const HOOK = join(REPO, 'integrations', 'claude-code', 'hooks', 'pretooluse-guard.mjs');

function withUserHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'kv-userhome-'));
  const saved = process.env.HOME;
  process.env.HOME = home;
  try { return fn(home); } finally { process.env.HOME = saved; rmSync(home, { recursive: true, force: true }); }
}

test('global folder: ~/.kelvyron by default, KELVYRON_HOME when set', () => {
  withUserHome((home) => {
    assert.equal(globalHome({}), join(home, '.kelvyron'));
    mkdirSync(join(home, '.other'));
    assert.equal(globalHome({}), join(home, '.kelvyron'), 'no other folder is ever chosen');
    assert.equal(globalHome({ KELVYRON_HOME: join(home, 'elsewhere') }), join(home, 'elsewhere'));
  });
});

test('a project uses .kelvyron; the registry finds it there', async () => {
  const t = tempDir('kv-ws-');
  try {
    const env = bareEnv(t.dir);
    assert.equal(projectPaths(t.dir, env).workspaceDir, '.kelvyron');
    const rt = makeRuntime(t.dir, env);
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const pp = projectPaths(t.dir, env);
    assert.equal(pp.workspaceDir, '.kelvyron'); assert.equal(pp.base, join(t.dir, '.kelvyron'));
    assert.ok(!pp.protectedBase.startsWith(`${t.dir}/`), 'protected data outside the workspace');
    assert.equal(rootOf(pp.home, pp.projectId), realpathSync(t.dir));
    // Without its workspace folder, the registry no longer opens it.
    rmSync(join(t.dir, '.kelvyron'), { recursive: true });
    assert.equal(rootOf(pp.home, pp.projectId), null);
  } finally { t.cleanup(); }
});

test('the writer lock of a non-git workspace is .kelvyron/workspace-lock', () => {
  const t = tempDir('kv-lock-');
  try {
    assert.equal(lockLocation(t.dir).file, join(realpathSync(t.dir), '.kelvyron', 'workspace-lock', 'writer.lock'));
  } finally { t.cleanup(); }
});

test('the sandbox makes the workspace folder a mount point, its config read-only, and the other missions\' worktrees read-only', () => {
  const t = tempDir('kv-sb-');
  try {
    const d = join(t.dir, '.kelvyron');
    mkdirSync(join(d, 'worktrees'), { recursive: true }); writeFileSync(join(d, 'config.json'), '{}');
    const home = join(t.dir, 'home'); mkdirSync(home);
    const sb = buildSandbox({ command: process.execPath, args: ['-e', '0'], cwd: t.dir, projectRoot: t.dir, home, hostEnv: process.env });
    const pairs = []; for (let i = 0; i < sb.args.length - 2; i++) pairs.push(`${sb.args[i]} ${sb.args[i + 1]} ${sb.args[i + 2]}`);
    assert.ok(pairs.includes(`--bind ${d} ${d}`), 'a mount point');
    assert.ok(pairs.includes(`--ro-bind ${join(d, 'config.json')} ${join(d, 'config.json')}`), 'config.json is read-only');
    assert.ok(pairs.includes(`--ro-bind ${join(d, 'worktrees')} ${join(d, 'worktrees')}`), 'worktrees is read-only');
    sb.cleanup?.();
  } finally { t.cleanup(); }
});

test('the Claude Code guard refuses file tools in the workspace folder', async () => {
  const t = tempDir('kv-hook-');
  try {
    const env = bareEnv(t.dir);
    await makeRuntime(t.dir, env).orchestrator.init({ mode: 'PROJECT_MODE' });
    const run = (input) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: t.dir, ...input }), env: { ...env, KELVYRON_PROJECT_ROOT: t.dir }, encoding: 'utf8' });
    for (const p of ['.kelvyron/config.json', '.kelvyron/state/x.json']) {
      const r = run({ tool_name: 'Write', tool_input: { file_path: p } });
      assert.equal(r.status, 2, `${p}: ${r.stderr}`); assert.match(r.stderr, /KELVYRON guard: /);
    }
    assert.equal(run({ tool_name: 'Write', tool_input: { file_path: 'src/a.ts' } }).status, 0, 'an ordinary file stays allowed');
  } finally { t.cleanup(); }
});
