// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = join(REPO, 'runtime', 'cli', 'index.mjs');

// The suite sets KELVYRON_* variables, and a test passes them on to the child processes it starts
// (which may import this file too): they are kept. A BOOTSTRAP_* variable (the former names, still
// read: tests/unit/env-names.test.mjs) inherited from the shell could mark an agent session or name a
// home: none is kept, except the opt-in switches of the live runs (BOOTSTRAP_LIVE_*).
for (const k of Object.keys(process.env)) if (k.startsWith('BOOTSTRAP_') && !k.startsWith('BOOTSTRAP_LIVE_')) delete process.env[k];
// Tests never touch the real ~/.kelvyron or ~/.bootstrap: code that runs in-process (or a child that
// inherits process.env) without an explicit KELVYRON_HOME gets a disposable per-process home.
if (!process.env.KELVYRON_HOME || ['.kelvyron', '.bootstrap'].some((d) => resolve(process.env.KELVYRON_HOME) === join(homedir(), d))) {
  process.env.KELVYRON_HOME = mkdtempSync(join(tmpdir(), 'bs-test-home-'));
}
// Tests never touch the real desktop keyring (cycle 2.16): every environment derived from
// process.env uses the fake secret-tool, with a disposable per-process keyring file.
process.env.KELVYRON_SECRET_TOOL = join(REPO, 'tests', 'fixtures', 'fake-bin', 'secret-tool');
if (!process.env.FAKE_SECRET_TOOL_STORE) process.env.FAKE_SECRET_TOOL_STORE = join(mkdtempSync(join(tmpdir(), 'bs-test-keyring-')), 'keyring.json');

export function tempDir(prefix = 'bs-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => { rmSync(dir, { recursive: true, force: true }); rmSync(`${dir}.home`, { recursive: true, force: true }); } };
}
export function writeTree(root, files) {
  for (const [p, content] of Object.entries(files)) {
    const f = join(root, p);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
}
// Human approver over the trusted terminal channel, as the CLI would construct it.
export const HUMAN = { name: 'test-owner', channel: 'cli-tty', kind: 'human' };

import { createRuntime } from '../runtime/core/runtime.mjs';
import { spawnSync } from 'node:child_process';

// Generic work output accepted by the WORK_SCHEMA; criteria are matched by index.
export const WORK_OK = {
  summary: 'Scripted summary', content: '## Section\nScripted content.',
  findings: [{ statement: 'Customer segment size is unknown', level: 'UNKNOWN' }, { statement: 'Assume 10 pilot customers', level: 'ASSUMPTION', limitations: 'not validated' }],
  assumptions: ['Pilot customers are reachable'], recommendations: ['Interview 10 producers'], researchPlan: ['Survey producers'],
  criteria: [0, 1, 2, 3].map((i) => ({ criterion: `c${i}`, met: true, evidence: `section ${i} of content` })),
};

// Agent session markers under both names (either one restricts).
const NO_AGENT = { CLAUDECODE: '', CLAUDE_CODE_ENTRYPOINT: '', KELVYRON_MISSION_ID: '', BOOTSTRAP_MISSION_ID: '', KELVYRON_AGENT_SESSION: '', BOOTSTRAP_AGENT_SESSION: '', CODEX_SANDBOX: '', CODEX_SANDBOX_NETWORK_DISABLED: '', CODEX_THREAD_ID: '', KELVYRON_PROJECT_ROOT: '', KELVYRON_INTERACTION: '' };
export function scriptedEnv(dir, rules, extra = {}) {
  const file = join(dir, 'scripted.json');
  writeFileSync(file, JSON.stringify({ rules, default: { json: WORK_OK } }));
  return { ...process.env, ...NO_AGENT, KELVYRON_HOME: `${dir}.home`, CLAUDE_CONFIG_DIR: `${dir}.home/claude-config`, CODEX_HOME: `${dir}.home/codex-home`, KELVYRON_ENABLE_SCRIPTED_PROVIDER: '1', KELVYRON_SCRIPTED_FILE: file, OLLAMA_HOST: 'http://127.0.0.1:9', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '', XAI_API_KEY: '', ...extra };
}
// Environment with no AI providers at all (Ollama pointed at a closed port).
export function bareEnv(dir, extra = {}) {
  return { ...process.env, ...NO_AGENT, KELVYRON_HOME: `${dir}.home`, CLAUDE_CONFIG_DIR: `${dir}.home/claude-config`, CODEX_HOME: `${dir}.home/codex-home`, OLLAMA_HOST: 'http://127.0.0.1:9', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '', XAI_API_KEY: '', KELVYRON_ENABLE_SCRIPTED_PROVIDER: '', ...extra };
}

// Test fixtures pass their scenario through these variables. The agent sandbox forwards only
// allowlisted variables (security.agentEnvPassthrough, a global-only setting), so tests list them
// explicitly; nothing else from the host reaches the fixtures.
export const TEST_ENV_PASSTHROUGH = ['TEST_AGENT_*', 'FAKE_*', 'KELVYRON_ATTACK_SPEC', 'SCRIPTED_*'];
export function makeRuntime(dir, env, overrides = {}) {
  const sec = overrides.security ?? {};
  const merged = { ...overrides, security: { ...sec, agentEnvPassthrough: sec.agentEnvPassthrough ?? TEST_ENV_PASSTHROUGH } };
  return createRuntime(dir, { env, overrides: merged });
}

// Grants every pending approval as the human owner (stands in for the interactive terminal).
export function grantAll(rt, filter = () => true) {
  const ids = rt.approvals.list({ status: 'PENDING' }).filter(filter).map((a) => a.id);
  for (const id of ids) rt.approvals.grant(id, { approver: HUMAN });
  return ids;
}

export function git(dir, ...args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
export function initRepo(dir, files = { 'README.md': '# demo\n' }) {
  writeTree(dir, files);
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'Initial commit');
}

export function cli(args, { cwd, env, input } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8', input, timeout: 60000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// Damages one collection on whichever storage backend the runtime uses.
export function corruptCollection(rt, name) {
  if (rt.state.storage.kind === 'sqlite') {
    // A separate connection, as another process or a manual edit would be.
    const db = new DatabaseSync(rt.state.storage.file);
    db.prepare("UPDATE items SET data = '{\"broken\":true}' WHERE collection = ?").run(name); db.close();
  }
  else writeFileSync(join(rt.paths.state, `${name}.json`), '{"broken": true');
}

// Paths of a test workspace (protected data lives under <dir>.home, outside the workspace).
export async function testPaths(dir) { const { projectPaths } = await import('../runtime/core/paths.mjs'); return projectPaths(dir, { KELVYRON_HOME: `${dir}.home` }); }

// Live tests only: like bareEnv, but keeps the user's real provider configuration directories so the
// real CLI login is visible. Bootstrap itself never mounts them into the sandbox.
export function liveEnv(dir, extra = {}) {
  const e = bareEnv(dir, extra);
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) { if (process.env[k]) e[k] = process.env[k]; else delete e[k]; }
  return e;
}
