// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Workspace integrity manifest (audit findings H1/V-10, V-04, H5).
//
// A manifest is taken before and after every mission, from the host, with lstat (symlinks are
// recorded, never followed). It covers every file, including ignored, untracked and hidden ones:
// type, permissions, size, inode, link count, symlink target and, for regular files, a SHA-256 of
// the content. Vendor trees (node_modules and similar) are compared by metadata only, for speed;
// that limit is reported in the diff.
//
// The diff reports added, deleted, modified (content, type, mode, target, link count) and renamed
// files, and classifies changes to EXECUTABLE CONFIGURATION (files that tools run or obey later,
// often outside any sandbox: editor tasks, agent CLI settings and hooks, package scripts, build and
// CI files, direnv, git attributes, KELVYRON workflow/agent definitions). Such changes are never
// silently accepted: the task needs a human review.
import { lstatSync, readdirSync, readlinkSync, openSync, readSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, basename, sep } from 'node:path';
import { readRegularFile } from '../core/util/fs.mjs';

const VENDOR = new Set(['node_modules', '.venv', 'venv', 'vendor', 'target', '.gradle', '.next', 'dist', 'build', '__pycache__', '.cache', '.pnpm-store']);
const HASH_LIMIT = 16 * 1024 * 1024;
const MAX_ENTRIES = 200000;

const BUILD_TREE = /(^|\/)(node_modules|\.venv|venv|vendor|target|dist|build|__pycache__|\.pnpm-store|\.gradle|\.next|\.cache)\//;

// Caches that the type check and the test runner write in those trees whenever an agent runs them.
// They are data: TypeScript reads them to know what to compile again, Vitest to order its tests.
const TOOL_CACHE = /(^|\/)([^/]+\.tsbuildinfo|node_modules\/\.vite\/vitest\/([^/]+\/)?results\.json)$/;

// Executable configuration, matched against the workspace-relative path (POSIX separators).
export const SENSITIVE_PATTERNS = [
  /^\.claude(\/|$)/, /^\.codex(\/|$)/, /^\.mcp\.json$/, /^\.cursor(\/|$)/, /^\.vscode(\/|$)/, /^\.idea(\/|$)/, /^\.devcontainer(\/|$)/,
  /(^|\/)CLAUDE(\.local)?\.md$/, /(^|\/)AGENTS\.md$/, /^\.envrc$/, /^\.tool-versions$/, /^\.nvmrc$/,
  /(^|\/)package\.json$/, /(^|\/)\.npmrc$/, /(^|\/)\.yarnrc(\.yml)?$/, /(^|\/)\.pnpmfile\.c?js$/, /(^|\/)pnpm-workspace\.yaml$/,
  /(^|\/)Makefile$/, /(^|\/)GNUmakefile$/, /(^|\/)justfile$/i, /(^|\/)Taskfile\.ya?ml$/, /(^|\/)Rakefile$/,
  /(^|\/)[^/]*\.config\.(c|m)?[jt]s$/, /(^|\/)\.[^/]*rc\.(c|m)?js$/, /(^|\/)(jest|vitest|playwright|webpack|vite|rollup|babel|eslint|prettier)\.config/,
  /(^|\/)(pyproject\.toml|setup\.py|setup\.cfg|tox\.ini|noxfile\.py|conftest\.py|pytest\.ini)$/, /(^|\/)(Cargo\.toml|build\.rs|go\.mod|build\.gradle(\.kts)?|pom\.xml|Gemfile)$/,
  /(^|\/)Dockerfile[^/]*$/, /(^|\/)(docker-)?compose\.ya?ml$/, /(^|\/)docker-compose[^/]*\.ya?ml$/,
  /^\.github\/(workflows|actions)\//, /^\.gitlab-ci\.yml$/, /^\.circleci\//, /^\.husky\//, /^\.pre-commit-config\.yaml$/, /^\.githooks\//,
  /(^|\/)\.gitattributes$/, /^\.gitmodules$/, /^\.git$/, /^\.git\//,
  /^\.kelvyron\/config\.json$/, /^\.kelvyron\/(workflows|agents|hooks)\//,
  // Audit N-03: dependency and build trees hold code the human runs later (tests, CLIs, venvs,
  // compiled bytecode); excluded from hashing for speed, never from review.
  BUILD_TREE,
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Pipfile(\.lock)?|uv\.lock|requirements[^/]*\.txt|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.(json|lock)|deno\.jsonc?)$/,
  /(^|\/)\.(babel|eslint|prettier|stylelint|lintstaged|mocha|nyc|swc)rc([.][a-z]+)?$/, /(^|\/)(lint-staged|commitlint|lefthook)\.(config\.)?[a-z]+$/, /(^|\/)\.?lefthook(-local)?\.ya?ml$/,
  /(^|\/)(tsconfig[^/]*|jsconfig)\.json$/, /(^|\/)Procfile$/, /(^|\/)\.env(\.[^/]*)?$/, /(^|\/)\.(bashrc|bash_profile|profile|zshrc|zprofile|zshenv)$/,
  /(^|\/)[^/]+\.(sh|bash|zsh|ps1|bat|cmd)$/, /^scripts?\//, /^bin\//,
];

export function isSensitivePath(rel, extra = []) {
  const p = rel.split(sep).join('/');
  return SENSITIVE_PATTERNS.some((r) => r.test(p)) || extra.some((x) => (x.endsWith('/') ? p.startsWith(x) : p === x));
}

const posix = (rel) => rel.split(sep).join('/');
/** In a dependency or build tree, and sensitive for no other reason. */
const onlyBuildTree = (rel, extra) => BUILD_TREE.test(posix(rel)) && !SENSITIVE_PATTERNS.some((r) => r !== BUILD_TREE && r.test(posix(rel))) && !extra.some((x) => (x.endsWith('/') ? posix(rel).startsWith(x) : posix(rel) === x));

// JSON holds no code: a cache that does not parse is treated like any other file of its tree.
function isJson(p) {
  const { buf } = readRegularFile(p, { maxBytes: HASH_LIMIT, noFollow: true });
  if (!buf) return false;
  try { const v = JSON.parse(buf.toString('utf8')); return v !== null && typeof v === 'object'; } catch { return false; }
}

function hashFile(p, size) {
  if (size > HASH_LIMIT) return `size:${size}`;
  const h = createHash('sha256'); const fd = openSync(p, 'r'); const buf = Buffer.alloc(1 << 16);
  try { let n; while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest('hex');
}

export function takeManifest(root, { exclude = [] } = {}) {
  const entries = new Map(); let truncated = false; let vendorMetadataOnly = false;
  const walk = (dir, vendor, self) => {
    let names; try { names = readdirSync(dir); } catch { if (self) self.unread = true; return; }
    for (const name of names) {
      if (entries.size >= MAX_ENTRIES) { truncated = true; return; }
      const abs = join(dir, name); const rel = relative(root, abs).split(sep).join('/');
      if (exclude.some((x) => (x instanceof RegExp ? x.test(rel) : rel === x || rel.startsWith(`${x}/`)))) continue;
      let st; try { st = lstatSync(abs); } catch { continue; }
      const type = st.isFile() ? 'file' : st.isDirectory() ? 'dir' : st.isSymbolicLink() ? 'symlink' : 'special';
      const e = { type, mode: st.mode & 0o7777, size: type === 'file' ? st.size : 0, ino: st.ino, nlink: st.nlink };
      if (type === 'symlink') { try { e.target = readlinkSync(abs); } catch { e.target = '?'; } }
      if (type === 'file') {
        // ctime cannot be set from user space (it changes on every write, chmod and utimes), so a
        // same-size rewrite with a restored mtime is still detected (audit N-03).
        if (vendor) { e.sig = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`; vendorMetadataOnly = true; if (TOOL_CACHE.test(rel)) e.data = isJson(abs); } else { try { e.sha = hashFile(abs, st.size); } catch { e.sha = 'unreadable'; } if (st.size > HASH_LIMIT) e.sig = `${st.mtimeMs}:${st.ctimeMs}:${st.ino}`; }
      }
      entries.set(rel, e);
      // .git is protected read-only in the sandbox; its content is recorded by metadata only.
      if (type === 'dir' && rel !== '.git') walk(abs, vendor || VENDOR.has(basename(abs)), e);
    }
  };
  walk(root, false);
  return { root, entries, truncated, vendorMetadataOnly, takenAt: Date.now() };
}

const sameEntry = (a, b) => a.type === b.type && a.mode === b.mode && a.size === b.size && a.sha === b.sha && a.sig === b.sig && a.target === b.target && a.nlink === b.nlink;

export function diffManifests(before, after, { sensitiveExtra = [] } = {}) {
  const added = []; const deleted = []; const modified = [];
  for (const [p, e] of after.entries) { const b = before.entries.get(p); if (!b) added.push(p); else if (e.type !== 'dir' && !sameEntry(b, e)) modified.push(p); else if (e.type === 'dir' && b.mode !== e.mode) modified.push(p); }
  for (const p of before.entries.keys()) if (!after.entries.has(p)) deleted.push(p);
  const renamed = [];
  for (const d of deleted) {
    const b = before.entries.get(d);
    if (b.type !== 'file' || !b.sha) continue;
    const a = added.find((x) => after.entries.get(x).sha === b.sha);
    if (a) renamed.push({ from: d, to: a });
  }
  const files = [...new Set([...added, ...deleted, ...modified])].sort();
  const special = files.filter((p) => ['symlink', 'special'].includes(after.entries.get(p)?.type) || (after.entries.get(p)?.nlink ?? 1) > 1 && after.entries.get(p)?.type === 'file');
  // Also sensitive (audit N-03): anything made executable, links and special files (substitution),
  // and an incomplete manifest (what was not compared cannot be trusted).
  const execBit = (p) => { const e = after.entries.get(p); const b = before.entries.get(p); return e?.type === 'file' && (e.mode & 0o111) !== 0 && (!b || (b.mode & 0o111) === 0 || b.sha !== e.sha || b.sig !== e.sig); };
  // Harmless in a build tree: a folder by itself (each file in it is judged on its own), and a tool
  // cache that holds data, or that is gone. Before the change it must have been the same kind of entry.
  const harmless = (p) => {
    if (!onlyBuildTree(p, sensitiveExtra)) return false;
    const a = after.entries.get(p); const b = before.entries.get(p);
    if (a && b && (a.type !== b.type || a.type === 'dir')) return false;
    const type = (a ?? b).type;
    return type === 'dir' || (type === 'file' && TOOL_CACHE.test(posix(p)) && (!a || a.data === true));
  };
  // A folder whose content could not be listed hides what it holds.
  const sensitive = files.filter((p) => (isSensitivePath(p, sensitiveExtra) && !harmless(p)) || execBit(p) || special.includes(p) || after.entries.get(p)?.unread);
  if (before.truncated || after.truncated) sensitive.push('[manifest incomplete]');
  // Directory entries among the changes: a directory the agent created to hold its
  // scoped files is matched against the scope as a directory, not as a file.
  const dirs = files.filter((p) => (after.entries.get(p) ?? before.entries.get(p))?.type === 'dir');
  return { changed: files.length > 0, added, deleted, modified, renamed, files, dirs, sensitive, special,
    complete: !before.truncated && !after.truncated,
    limitations: [...(before.truncated || after.truncated ? ['manifest truncated: very large workspace'] : []), ...(after.vendorMetadataOnly ? ['vendor directories compared by metadata only'] : [])] };
}
