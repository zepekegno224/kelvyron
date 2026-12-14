#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Shared git hook entry point: node hooks/orchestrator-guard.mjs <pre-commit|commit-msg|pre-push> [args]
// Exit code 0 allows the git operation; non-zero blocks it.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { createRuntime } = await import(join(root, 'runtime/core/runtime.mjs'));
const { checkCommitMessage } = await import(join(root, 'runtime/adapters/git/git-guard.mjs'));
const [hook, arg] = process.argv.slice(2);
const rt = createRuntime(process.cwd());
const branch = rt.git.status().branch;

function block(reasons) { process.stderr.write(`KELVYRON Git Guard blocked ${hook}:\n${reasons.map((r) => `  - ${r}`).join('\n')}\n`); process.exit(1); }

if (hook === 'commit-msg') {
  const r = checkCommitMessage(readFileSync(arg, 'utf8'));
  if (!r.valid) block(r.problems);
} else if (hook === 'pre-commit') {
  // Commits by humans are their own decision; commits made from agent sessions need an approval.
  const agent = ['CLAUDECODE', 'KELVYRON_MISSION_ID', 'BOOTSTRAP_MISSION_ID', 'CODEX_SANDBOX', 'CODEX_THREAD_ID'].some((k) => process.env[k]);
  if (agent) { const r = rt.gitGuard.evaluate({ operation: 'commit', branch, actor: 'git-hook', consume: true }); if (!r.allowed) block(r.reasons); }
} else if (hook === 'pre-push') {
  const lines = readFileSync(0, 'utf8').trim().split('\n').filter(Boolean);
  const targets = lines.length ? lines.map((l) => l.split(' ')[2]?.replace('refs/heads/', '')).filter(Boolean) : [branch];
  for (const b of targets) {
    const r = rt.gitGuard.evaluate({ operation: 'push', branch: b, actor: 'git-hook', consume: true });
    if (!r.allowed) block(r.reasons);
  }
}
process.exit(0);
