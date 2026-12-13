#!/usr/bin/env node
// Claude Code PreToolUse hook. Reads the tool call from stdin, classifies it, and blocks (exit 2)
// protected operations that lack a valid Bootstrap approval. It also blocks writes to Bootstrap's
// governance store and approval key, and attempts to grant approvals from inside the agent.
// Coverage: Bash, Write, Edit, MultiEdit, NotebookEdit tool calls. Tools not routed through this
// hook (for example MCP tools) are NOT covered; see docs/security.md.
// Inside a Bootstrap agent sandbox (BOOTSTRAP_SANDBOX=1), protected data and keys are not even
// visible; this hook then asks the mission's approval broker, which cannot grant anything, and
// denies on any broker failure (fail closed).
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = fileURLToPath(new URL('.', import.meta.url));
const runtimeRoot = resolve(here, '..', '..', '..');

function deny(msg) { process.stderr.write(`Bootstrap guard: ${msg}\n`); process.exit(2); }

let input;
try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { deny('could not parse hook input; refusing by default'); }
const tool = input.tool_name ?? '';
const ti = input.tool_input ?? {};
const cwd = input.cwd ?? process.cwd();
const projectRoot = process.env.BOOTSTRAP_PROJECT_ROOT ?? findRoot(cwd) ?? cwd;

function findRoot(dir) {
  let d = resolve(dir);
  for (;;) { if (existsSync(join(d, '.bootstrap'))) return d; const p = resolve(d, '..'); if (p === d) return null; d = p; }
}

const { classifyCommandAll, REQUIRES_APPROVAL } = await import(join(runtimeRoot, 'runtime/security/classification.mjs'));
const { globalHome, projectPaths } = await import(join(runtimeRoot, 'runtime/core/paths.mjs'));
const pp = projectPaths(projectRoot);

const PROTECTED_PATHS = [join(projectRoot, '.bootstrap', 'governance'), join(projectRoot, '.bootstrap', 'audit'), join(projectRoot, '.bootstrap', 'state'), join(projectRoot, '.bootstrap', 'state.db'), join(projectRoot, '.bootstrap', 'state.db-wal'), join(projectRoot, '.bootstrap', 'state.db-shm'), join(globalHome(), 'keys'), pp.home, ...(pp.layout === 'protected' ? [pp.protectedBase] : [])];
const isProtectedPath = (p) => { const abs = isAbsolute(p) ? p : resolve(cwd, p); return PROTECTED_PATHS.some((d) => !relative(d, abs).startsWith('..') && relative(d, abs) !== abs); };

if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
  const p = ti.file_path ?? ti.notebook_path ?? '';
  if (p && isProtectedPath(p)) deny(`direct edits to Bootstrap state, audit or governance files are not allowed (${p}). Use the bootstrap CLI.`);
  process.exit(0);
}

if (tool === 'Bash') {
  const cmd = String(ti.command ?? '');
  if (PROTECTED_PATHS.some((d) => cmd.includes(d)) || /\.bootstrap\/(governance|audit|state)\b/.test(cmd) && /(>|tee|sed\s+-i|rm|mv|cp|truncate|chmod|sqlite3)/.test(cmd)) deny('commands touching Bootstrap governance, audit or state files are blocked.');
  if (/\bkeys\/approval\.key\b/.test(cmd)) deny('access to the approval signing key is blocked.');
  // Cycle 2.13 (audit A412-02): the classifier parses the whole line (composition, quotes, wrappers,
  // paths, git global options) and returns every protected reading, each with its canonical segment.
  for (const { action, class: cls, segment: seg } of classifyCommandAll(cmd)) {
    if (action === 'decision.approve') deny('approvals can only be granted by a human in a separate interactive terminal.');
    if (!REQUIRES_APPROVAL.has(cls)) continue;
    if (!existsSync(join(projectRoot, '.bootstrap'))) deny(`"${seg}" is ${cls} (${action}) and this workspace has no Bootstrap governance; ask the human to run it.`);
    const sandboxed = process.env.BOOTSTRAP_SANDBOX === '1' || Boolean(process.env.BOOTSTRAP_BROKER_SOCKET);
    if (sandboxed) {
      const target = targetFor(action, seg, { git: { status: () => ({ branch: currentBranch() }) } });
      const { brokerCall } = await import(join(runtimeRoot, 'runtime/security/approval-broker.mjs'));
      const r = await brokerCall({ op: 'authorize', action, target });
      if (!r.ok || !r.allowed) deny(`"${seg}" is ${cls} (${action}) on ${target} and has no valid approval for this mission (${r.error ?? r.reason ?? 'denied'}). Request one with: bootstrap approval request ${action} ${target} --reason "..." and wait for the human to grant it.`);
      continue;
    }
    const { createRuntime } = await import(join(runtimeRoot, 'runtime/core/runtime.mjs'));
    const rt = createRuntime(projectRoot);
    const target = targetFor(action, seg, rt);
    try {
      rt.guard.authorize({ action, target }, 'claude-code-hook');
    } catch (e) {
      deny(`"${seg}" is ${cls} (${action}) on ${target} and has no valid approval. Request one with: bootstrap approval request ${action} ${target} --reason "..." and wait for the human to grant it.`);
    }
  }
  process.exit(0);
}
process.exit(0);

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
