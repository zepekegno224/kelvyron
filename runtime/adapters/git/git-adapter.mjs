// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Git adapter. Read-only by default: inspection methods never change the repository. Mutating
// methods (worktree add/remove, commit, push, merge) go through the Execution Guard first.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { BootstrapError } from '../../core/util/errors.mjs';

export class GitAdapter {
  constructor({ root, guard, audit }) { this.root = root; this.guard = guard; this.audit = audit; }

  run(args, { cwd = this.root, allowFail = false } = {}) {
    const r = spawnSync('git', args, { cwd: cwd ?? this.root, encoding: 'utf8', timeout: 30000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } });
    if (r.error) throw new BootstrapError('PROVIDER', `git unavailable: ${r.error.code}`);
    if (r.status !== 0 && !allowFail) throw new BootstrapError('ERROR', `git ${args[0]} failed: ${r.stderr.trim()}`);
    return { ok: r.status === 0, stdout: r.stdout.replace(/\s+$/, ''), stderr: r.stderr.trim() };
  }
  available() { try { return this.run(['--version']).ok; } catch { return false; } }
  isRepo() { try { return this.run(['rev-parse', '--is-inside-work-tree'], { allowFail: true }).stdout === 'true'; } catch { return false; } }
  topLevel() { return this.run(['rev-parse', '--show-toplevel']).stdout; }

  status() {
    if (!this.isRepo()) return { repository: false };
    const branch = this.run(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true }).stdout || null;
    const porcelain = this.run(['status', '--porcelain=v1', '--untracked-files=all']).stdout;
    const entries = porcelain ? porcelain.split('\n').map((l) => ({ code: l.slice(0, 2), path: l.slice(3) })) : [];
    const conflicts = entries.filter((e) => ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(e.code)).map((e) => e.path);
    const head = this.run(['rev-parse', 'HEAD'], { allowFail: true });
    return {
      repository: true, branch, head: head.ok ? head.stdout : null, clean: entries.length === 0,
      staged: entries.filter((e) => e.code[0] !== ' ' && e.code[0] !== '?').map((e) => e.path),
      modified: entries.filter((e) => e.code[1] === 'M').map((e) => e.path),
      untracked: entries.filter((e) => e.code === '??').map((e) => e.path), conflicts,
      operationInProgress: ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD'].filter((f) => this.run(['rev-parse', '-q', '--verify', f], { allowFail: true }).ok),
    };
  }
  branches() {
    if (!this.isRepo()) return [];
    return this.run(['for-each-ref', '--format=%(refname:short)|%(upstream:short)|%(committerdate:iso8601)', 'refs/heads']).stdout.split('\n').filter(Boolean)
      .map((l) => { const [name, upstream, date] = l.split('|'); return { name, upstream: upstream || null, lastCommit: date }; });
  }
  log(n = 10) {
    if (!this.isRepo()) return [];
    const r = this.run(['log', `-${n}`, '--format=%H|%an|%aI|%s'], { allowFail: true });
    return r.ok ? r.stdout.split('\n').filter(Boolean).map((l) => { const [hash, author, date, ...s] = l.split('|'); return { hash, author, date, subject: s.join('|') }; }) : [];
  }
  diff({ cached = false, nameOnly = false, cwd } = {}) {
    const args = ['diff', ...(cached ? ['--cached'] : []), ...(nameOnly ? ['--name-only'] : ['--stat'])];
    return this.run(args, { cwd }).stdout;
  }
  changedFiles(cwd = this.root) {
    const r = this.run(['status', '--porcelain=v1', '--untracked-files=all'], { cwd, allowFail: true });
    return r.ok && r.stdout ? r.stdout.split('\n').map((l) => l.slice(3)) : [];
  }
  worktrees() {
    if (!this.isRepo()) return [];
    const out = this.run(['worktree', 'list', '--porcelain']).stdout.split('\n\n');
    return out.filter(Boolean).map((b) => Object.fromEntries(b.split('\n').map((l) => { const [k, ...v] = l.split(' '); return [k, v.join(' ') || true]; })));
  }
  remotes() { return this.isRepo() ? this.run(['remote', '-v']).stdout.split('\n').filter(Boolean) : []; }
  hooksDir() { return join(this.topLevel(), this.run(['rev-parse', '--git-path', 'hooks']).stdout.replace(`${this.topLevel()}/`, '')); }

  // Conflict detection between two refs without touching the working tree (git merge-tree, git>=2.38).
  detectConflicts(base, other) {
    const r = this.run(['merge-tree', '--write-tree', '--name-only', base, other], { allowFail: true });
    if (r.ok) return { conflicts: false, files: [] };
    if (/usage|unknown option/i.test(r.stderr)) return { conflicts: null, detail: 'git merge-tree --write-tree unsupported' };
    const lines = r.stdout.split('\n').slice(1).filter((l) => l && !l.startsWith('Auto-merging') && !l.startsWith('CONFLICT'));
    return { conflicts: true, files: [...new Set(lines)] };
  }

  // Isolated worktree for a task (LOCAL_WRITE). Never merged automatically.
  addWorktree(path, branch, actor) {
    this.guard?.authorize({ action: 'git.worktree.add', target: path }, actor);
    this.run(['worktree', 'add', '-b', branch, path]);
    this.audit?.record('git.worktree.added', { path, branch }, actor);
    return { path, branch };
  }
  removeWorktree(path, actor) {
    this.guard.authorize({ action: 'git.worktree.remove', target: path }, actor);
    this.run(['worktree', 'remove', path]);
    this.audit?.record('git.worktree.removed', { path }, actor);
  }
}
