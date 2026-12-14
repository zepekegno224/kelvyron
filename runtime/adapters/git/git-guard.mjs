// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Git Guard: protects branches, uncommitted user work and commit policy, and gates commit, push,
// merge, rebase and cherry-pick behind explicit approvals. Also backs the optional git hooks.
import { BootstrapError } from '../../core/util/errors.mjs';

const ATTRIBUTION = [
  /\bclaude\b/i, /\banthropic\b/i, /\bgpt[-\s]?\d*/i, /\bopenai\b/i, /\bcodex\b/i, /\bgemini\b/i, /\bgrok\b/i, /\bxai\b/i, /\bchatgpt\b/i, /\bcopilot\b/i,
  /\bollama\b/i, /\bllama\b/i, /\bqwen\b/i, /\bmistral\b/i, /\bAI[- ]generated\b/i, /\bgenerated (by|with)\b/i, /co-authored-by:.*(claude|gpt|ai|bot|codex|anthropic|openai)/i,
  /\bclaude[- ]?(opus|sonnet|haiku)\b/i, /\bLLM\b/,
];

export function matchBranch(pattern, branch) {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return re.test(branch);
}

export function checkCommitMessage(message) {
  const problems = [];
  const text = String(message ?? '').replace(/^#.*$/gm, '').trim();
  if (!text) problems.push('commit message is empty');
  const subject = text.split('\n')[0] ?? '';
  if (subject.length > 100) problems.push('subject line exceeds 100 characters');
  if (text.includes('\u2014')) problems.push('commit message contains an em dash');
  if (text.includes('--')) problems.push('commit message contains a double hyphen');
  for (const re of ATTRIBUTION) if (re.test(text)) { problems.push(`commit message mentions a tool, model or agent (${re.source})`); break; }
  return { valid: problems.length === 0, problems };
}

export class GitGuard {
  constructor({ git, guard, audit, config }) { this.git = git; this.guard = guard; this.audit = audit; this.config = config; }
  protectedBranches() { return this.config.security?.protectedBranches ?? ['main', 'master']; }
  isProtected(branch) { return this.protectedBranches().some((p) => matchBranch(p, branch)); }

  // Inspection used before Bootstrap or an agent touches a repository.
  preflight() {
    const st = this.git.status();
    if (!st.repository) return { repository: false, warnings: [] };
    const warnings = [];
    if (!st.clean) warnings.push(`uncommitted user changes present (${st.modified.length} modified, ${st.untracked.length} untracked, ${st.staged.length} staged); Bootstrap will not discard them`);
    if (st.conflicts.length) warnings.push(`unresolved conflicts: ${st.conflicts.join(', ')}`);
    if (st.operationInProgress.length) warnings.push(`operation in progress: ${st.operationInProgress.join(', ')}`);
    if (st.branch && this.isProtected(st.branch)) warnings.push(`current branch ${st.branch} is protected; agent work should use a feature branch or worktree`);
    return { ...st, warnings };
  }

  // Decision for a git operation (used by hooks and by Bootstrap itself).
  evaluate({ operation, branch, message, actor = 'system', consume = false }) {
    const action = `git.${operation}`;
    const reasons = [];
    if (operation === 'commit' && message !== undefined) {
      const c = checkCommitMessage(message);
      if (!c.valid) reasons.push(...c.problems);
    }
    const target = branch ? `branch:${branch}` : undefined;
    if (['push', 'merge', 'rebase', 'cherry-pick', 'commit'].includes(operation)) {
      const decision = this.guard.check({ action, target });
      if (!decision.allowed) reasons.push(decision.reason);
      if (decision.allowed && consume && decision.approvalId) this.guard.approvals.consume(decision.approvalId, actor);
    }
    const allowed = reasons.length === 0;
    this.audit?.record(allowed ? 'git.guard.allowed' : 'git.guard.denied', { operation, branch, reasons }, actor);
    return { allowed, reasons };
  }

  assert(op) {
    const r = this.evaluate({ ...op, consume: true });
    if (!r.allowed) throw new BootstrapError('UNAUTHORIZED', `git ${op.operation} denied: ${r.reasons.join('; ')}`);
    return r;
  }
}
