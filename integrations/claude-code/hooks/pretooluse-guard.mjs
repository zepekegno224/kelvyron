#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Claude Code PreToolUse hook. Reads the tool call from stdin, classifies it, and blocks (exit 2)
// protected operations that lack a valid KELVYRON approval. It also blocks writes to KELVYRON's
// governance store and approval key, and attempts to grant approvals from inside the agent.
// Coverage: Bash, Write, Edit, MultiEdit, NotebookEdit tool calls. Tools not routed through this
// hook (for example MCP tools) are NOT covered; see docs/security.md.
// Inside a KELVYRON agent sandbox (KELVYRON_SANDBOX=1, or BOOTSTRAP_SANDBOX=1, its former name), protected data and keys are not even
// visible; this hook then asks the mission's approval broker, which cannot grant anything, and
// denies on any broker failure (fail closed).
import { readFileSync, existsSync, realpathSync, lstatSync } from 'node:fs';
import { resolve, join, relative, isAbsolute, dirname, basename, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { envValue, envFlag, envAny } from '../../../runtime/core/util/env.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const runtimeRoot = resolve(here, '..', '..', '..');

function deny(msg) { process.stderr.write(`KELVYRON guard: ${msg}\n`); process.exit(2); }
// Fail closed: any unexpected error (a path that cannot be resolved, both global folders present,
// a module that fails to load) is a refusal. Claude Code treats any exit code other than 2 as a
// non-blocking error and would run the tool call.
process.on('uncaughtException', (e) => deny(`internal error, refusing by default (${String(e?.message ?? e).slice(0, 300)})`));
process.on('unhandledRejection', (e) => deny(`internal error, refusing by default (${String(e?.message ?? e).slice(0, 300)})`));
// The workspace folder of KELVYRON: .kelvyron, or .bootstrap (its former name). Both are protected.
const META_DIRS = ['.kelvyron', '.bootstrap'];
const hasMeta = (d) => META_DIRS.some((n) => existsSync(join(d, n)));

let input;
try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { deny('could not parse hook input; refusing by default'); }
const tool = input.tool_name ?? '';
const ti = input.tool_input ?? {};
const cwd = input.cwd ?? process.cwd();
const projectRoot = envValue(process.env, 'PROJECT_ROOT') || findRoot(cwd) || cwd;

function findRoot(dir) {
  let d = resolve(dir);
  for (;;) { if (hasMeta(d)) return d; const p = resolve(d, '..'); if (p === d) return null; d = p; }
}

const { classifyCommandAll, REQUIRES_APPROVAL } = await import(join(runtimeRoot, 'runtime/security/classification.mjs'));
const { globalHome, projectPaths } = await import(join(runtimeRoot, 'runtime/core/paths.mjs'));
const pp = projectPaths(projectRoot);

const PROTECTED_PATHS = [...META_DIRS.flatMap((n) => ['governance', 'audit', 'state', 'state.db', 'state.db-wal', 'state.db-shm'].map((f) => join(projectRoot, n, f))), join(globalHome(), 'keys'), pp.home, ...(pp.layout === 'protected' ? [pp.protectedBase] : [])];
const isProtectedPath = (p) => { const abs = isAbsolute(p) ? p : resolve(cwd, p); return PROTECTED_PATHS.some((d) => !relative(d, abs).startsWith('..') && relative(d, abs) !== abs); };

if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
  const p = ti.file_path ?? ti.notebook_path ?? '';
  if (p && isProtectedPath(p)) deny(`direct edits to KELVYRON state, audit or governance files are not allowed (${p}). Use the kelvyron CLI.`);
  // Cycle 2.14 (live campaign): a file-writing tool may only write inside the project workspace, and
  // never under its .git/ or .kelvyron/ (.bootstrap/) directories. The path is resolved the way the write would
  // follow it: ~ is the home directory, a relative path is taken from the tool's cwd, and the deepest
  // existing ancestor goes through realpath (so .. and symlinked directories or files are followed).
  // A dangling symlink on the way, or a path that cannot be resolved, is refused (fail closed).
  // Each refusal is audited as guard.denied (through the broker inside a mission sandbox).
  if (!p) deny('file-writing tool call without a path; refusing by default');
  const why = writeRefusal(p);
  if (why) { await auditDenied(why.target, why.reason); deny(`${tool} to ${p} is refused: ${why.reason}.`); }
  process.exit(0);
}

if (tool === 'Bash') {
  const cmd = String(ti.command ?? '');
  if (PROTECTED_PATHS.some((d) => cmd.includes(d)) || /\.(kelvyron|bootstrap)\/(governance|audit|state)\b/.test(cmd) && /(>|tee|sed\s+-i|rm|mv|cp|truncate|chmod|sqlite3)/.test(cmd)) deny('commands touching KELVYRON governance, audit or state files are blocked.');
  if (/\bkeys\/approval\.key\b/.test(cmd)) deny('access to the approval signing key is blocked.');
  // Cycle 2.13 (audit A412-02): the classifier parses the whole line (composition, quotes, wrappers,
  // paths, git global options) and returns every protected reading, each with its canonical segment.
  for (const { action, class: cls, segment: seg } of classifyCommandAll(cmd)) {
    if (action === 'decision.approve') deny('approvals can only be granted by a human in a separate interactive terminal.');
    if (!REQUIRES_APPROVAL.has(cls)) continue;
    if (!hasMeta(projectRoot)) deny(`"${seg}" is ${cls} (${action}) and this workspace has no KELVYRON governance; ask the human to run it.`);
    const sandboxed = envFlag(process.env, 'SANDBOX') || envAny(process.env, 'BROKER_SOCKET');
    if (sandboxed) {
      const target = targetFor(action, seg, { git: { status: () => ({ branch: currentBranch() }) } });
      const { brokerCall } = await import(join(runtimeRoot, 'runtime/security/approval-broker.mjs'));
      const r = await brokerCall({ op: 'authorize', action, target });
      if (!r.ok || !r.allowed) deny(`"${seg}" is ${cls} (${action}) on ${target} and has no valid approval for this mission (${r.error ?? r.reason ?? 'denied'}). Request one with: kelvyron approval request ${action} ${target} --reason "..." and wait for the human to grant it.`);
      continue;
    }
    const { createRuntime } = await import(join(runtimeRoot, 'runtime/core/runtime.mjs'));
    const rt = createRuntime(projectRoot);
    const target = targetFor(action, seg, rt);
    try {
      rt.guard.authorize({ action, target }, 'claude-code-hook');
    } catch (e) {
      deny(`"${seg}" is ${cls} (${action}) on ${target} and has no valid approval. Request one with: kelvyron approval request ${action} ${target} --reason "..." and wait for the human to grant it.`);
    }
  }
  process.exit(0);
}
process.exit(0);

function realOrNull(x) { try { return realpathSync(x); } catch { return null; } }
function resolveWritePath(p) {
  let s = String(p);
  if (s === '~' || s.startsWith('~/')) s = join(homedir(), s.slice(1));
  const abs = resolve(cwd, s);
  const tail = []; let cur = abs;
  for (;;) {
    const r = realOrNull(cur);
    if (r) return join(r, ...tail);
    let link = false; try { link = lstatSync(cur).isSymbolicLink(); } catch { /* does not exist */ }
    if (link) return null; // dangling symlink: the write would land wherever it points
    const parent = dirname(cur);
    if (parent === cur) return null;
    tail.unshift(basename(cur)); cur = parent;
  }
}
function writeRefusal(p) {
  const root = realOrNull(projectRoot) ?? resolve(projectRoot);
  const real = resolveWritePath(p);
  if (!real) return { target: `path:${p}`, reason: 'the path cannot be resolved safely (dangling symlink or unresolvable)' };
  const rel = relative(root, real);
  if (rel === '' ) return { target: `path:${real}`, reason: 'the workspace root itself is not a file' };
  if (rel.startsWith('..') || isAbsolute(rel)) return { target: `path:${real}`, reason: `it resolves outside the project workspace ${root}` };
  const parts = rel.split(sep);
  if (parts.includes('.git')) return { target: `path:${real}`, reason: 'git metadata (.git/) is not writable by file tools' };
  if (META_DIRS.includes(parts[0])) return { target: `path:${real}`, reason: `KELVYRON data (${parts[0]}/) is not writable by file tools` };
  return null;
}
async function auditDenied(target, reason) {
  try {
    if (envFlag(process.env, 'SANDBOX') || envAny(process.env, 'BROKER_SOCKET')) {
      // The broker's guard records guard.denied: fs.write.outside is not a catalogued operation (SENSITIVE)
      // and a mission never holds a bound approval for it. The hook denies whatever the broker answers.
      const { brokerCall } = await import(join(runtimeRoot, 'runtime/security/approval-broker.mjs'));
      await brokerCall({ op: 'authorize', action: 'fs.write.outside', target: target.slice(0, 500) });
      return;
    }
    if (!hasMeta(projectRoot)) return;
    const { createRuntime } = await import(join(runtimeRoot, 'runtime/core/runtime.mjs'));
    createRuntime(projectRoot).audit?.record('guard.denied', { action: 'fs.write.outside', target, class: 'SENSITIVE', reason, tool }, 'claude-code-hook');
  } catch { /* the refusal stands even if it cannot be audited */ }
}

function currentBranch() {
  const r = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : 'unknown';
}

function targetFor(action, seg, rt) {
  if (action.startsWith('git.')) {
    if (action === 'git.push') { const m = seg.match(/git\s+push\s+(?:-\S+\s+)*(\S+)?\s*(\S+)?/); const branch = m?.[2]?.split(':').pop() ?? rt.git.status().branch; return `branch:${branch}`; }
    return `branch:${rt.git.status().branch}`;
  }
  if (action === 'fs.delete') { const m = seg.match(/\brm\s+(?:-\S+\s+)*(.+)$/); return m ? `path:${m[1].trim()}` : `command:${seg}`; }
  return `command:${seg}`;
}
