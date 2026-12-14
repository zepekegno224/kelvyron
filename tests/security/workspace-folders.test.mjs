// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Folder names after the rename. The global folder is ~/.kelvyron, or ~/.bootstrap (its former name)
// when that one exists; both existing is refused, never guessed. The workspace folder is .kelvyron
// for a project registered from now on and .bootstrap for one registered before; the choice of a
// registered project is recorded in its protected directory, so an agent that writes the workspace
// can never move it. Every protection covers both names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { tempDir, bareEnv, makeRuntime, REPO } from '../helpers.mjs';
import { globalHome, projectPaths, WORKSPACE_DIR_RECORD } from '../../runtime/core/paths.mjs';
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

test('global folder: ~/.kelvyron by default, ~/.bootstrap when it is the one that exists, both refused, KELVYRON_HOME always wins', () => {
  withUserHome((home) => {
    assert.equal(globalHome({}), join(home, '.kelvyron'), 'a new installation');
    mkdirSync(join(home, '.bootstrap'));
    assert.equal(globalHome({}), join(home, '.bootstrap'), 'an existing installation keeps its folder');
    mkdirSync(join(home, '.kelvyron'));
    assert.throws(() => globalHome({}), (e) => e.code === 'CONFLICT' && /does not guess/.test(e.message));
    assert.equal(globalHome({ KELVYRON_HOME: join(home, '.kelvyron') }), join(home, '.kelvyron'));
    assert.equal(globalHome({ BOOTSTRAP_HOME: join(home, '.bootstrap') }), join(home, '.bootstrap'));
    rmSync(join(home, '.bootstrap'), { recursive: true });
    assert.equal(globalHome({}), join(home, '.kelvyron'));
  });
});

test('a new project uses .kelvyron, recorded in its protected directory; a folder created in the workspace afterwards changes nothing', async () => {
  const t = tempDir('kv-ws-');
  try {
    const env = bareEnv(t.dir);
    assert.equal(projectPaths(t.dir, env).workspaceDir, '.kelvyron', 'not registered, no former folder');
    const rt = makeRuntime(t.dir, env);
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const pp = projectPaths(t.dir, env);
    assert.equal(pp.workspaceDir, '.kelvyron'); assert.equal(pp.base, join(t.dir, '.kelvyron'));
    assert.ok(existsSync(join(t.dir, '.kelvyron')));
    assert.equal(readFileSync(join(pp.protectedBase, WORKSPACE_DIR_RECORD), 'utf8').trim(), '.kelvyron');
    // What an agent could do in the workspace: create the other folder with its own config.
    mkdirSync(join(t.dir, '.bootstrap')); writeFileSync(join(t.dir, '.bootstrap', 'config.json'), '{"configVersion":"1","mode":"STARTUP_MODE"}');
    assert.equal(projectPaths(t.dir, env).workspaceDir, '.kelvyron', 'the recorded folder stays authoritative');
    assert.equal(rootOf(pp.home, pp.projectId), realpathSync(t.dir), 'the registry finds the project in its recorded folder');
  } finally { t.cleanup(); }
});

test('a project registered before the rename keeps .bootstrap; a .kelvyron folder created later does not move it', async () => {
  const t = tempDir('kv-ws-');
  try {
    const env = bareEnv(t.dir);
    mkdirSync(join(t.dir, '.bootstrap'));
    const rt = makeRuntime(t.dir, env);
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const pp = projectPaths(t.dir, env);
    assert.equal(pp.workspaceDir, '.bootstrap');
    // Registered by an older version: no record at all.
    rmSync(join(pp.protectedBase, WORKSPACE_DIR_RECORD));
    mkdirSync(join(t.dir, '.kelvyron'));
    rmSync(join(t.dir, '.bootstrap'), { recursive: true });
    assert.equal(projectPaths(t.dir, env).workspaceDir, '.bootstrap', 'no record: the former name, whatever the workspace holds');
    // A record that is not one of the two names is refused rather than guessed.
    writeFileSync(join(pp.protectedBase, WORKSPACE_DIR_RECORD), '../elsewhere\n');
    assert.throws(() => projectPaths(t.dir, env), (e) => e.code === 'INTEGRITY');
  } finally { t.cleanup(); }
});

test('the writer lock of a non-git workspace is always .kelvyron/workspace-lock, whatever the project folder is named', () => {
  const t = tempDir('kv-lock-');
  try {
    mkdirSync(join(t.dir, '.bootstrap'));
    assert.equal(lockLocation(t.dir).file, join(realpathSync(t.dir), '.kelvyron', 'workspace-lock', 'writer.lock'));
  } finally { t.cleanup(); }
});

test('the sandbox makes both workspace folders mount points, their config read-only, and the other missions\' worktrees read-only', () => {
  const t = tempDir('kv-sb-');
  try {
    for (const n of ['.kelvyron', '.bootstrap']) { mkdirSync(join(t.dir, n, 'worktrees'), { recursive: true }); writeFileSync(join(t.dir, n, 'config.json'), '{}'); }
    const home = join(t.dir, 'home'); mkdirSync(home);
    const ws = join(t.dir, 'ws'); mkdirSync(ws);
    const sb = buildSandbox({ command: process.execPath, args: ['-e', '0'], cwd: t.dir, projectRoot: t.dir, home, hostEnv: process.env });
    const pairs = []; for (let i = 0; i < sb.args.length - 2; i++) pairs.push(`${sb.args[i]} ${sb.args[i + 1]} ${sb.args[i + 2]}`);
    for (const n of ['.kelvyron', '.bootstrap']) {
      const d = join(t.dir, n);
      assert.ok(pairs.includes(`--bind ${d} ${d}`), `${n} is a mount point`);
      assert.ok(pairs.includes(`--ro-bind ${join(d, 'config.json')} ${join(d, 'config.json')}`), `${n}/config.json is read-only`);
      assert.ok(pairs.includes(`--ro-bind ${join(d, 'worktrees')} ${join(d, 'worktrees')}`), `${n}/worktrees is read-only`);
    }
    sb.cleanup?.();
  } finally { t.cleanup(); }
});

test('the Claude Code guard refuses file tools in both folders, and refuses (exit 2) when the global folder is ambiguous', async () => {
  const t = tempDir('kv-hook-');
  try {
    const env = bareEnv(t.dir);
    await makeRuntime(t.dir, env).orchestrator.init({ mode: 'PROJECT_MODE' });
    const run = (input, e = { ...env, BOOTSTRAP_PROJECT_ROOT: t.dir }) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: t.dir, ...input }), env: e, encoding: 'utf8' });
    for (const p of ['.kelvyron/config.json', '.bootstrap/config.json', '.kelvyron/state/x.json']) {
      const r = run({ tool_name: 'Write', tool_input: { file_path: p } });
      assert.equal(r.status, 2, `${p}: ${r.stderr}`); assert.match(r.stderr, /KELVYRON guard: /);
    }
    assert.equal(run({ tool_name: 'Write', tool_input: { file_path: 'src/a.ts' } }).status, 0, 'an ordinary file stays allowed');
    // No KELVYRON_HOME / BOOTSTRAP_HOME, and both default folders exist: the hook cannot tell where the
    // protected data is. It must refuse (exit 2), never crash with another exit code (which Claude Code
    // would treat as a non-blocking error and run the tool call).
    const userHome = join(t.dir, 'userhome'); mkdirSync(join(userHome, '.kelvyron'), { recursive: true }); mkdirSync(join(userHome, '.bootstrap'));
    const { BOOTSTRAP_HOME, KELVYRON_HOME, ...noHome } = env;
    const r = run({ tool_name: 'Bash', tool_input: { command: 'ls' } }, { ...noHome, HOME: userHome, BOOTSTRAP_PROJECT_ROOT: t.dir });
    assert.equal(r.status, 2, r.stderr); assert.match(r.stderr, /refusing by default/);
  } finally { t.cleanup(); }
});
