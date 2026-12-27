// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Task scope matching (campaign finding R-2). One implementation for every place that
// compares observed changes with task.files (managed missions, AGENT_FIRST submissions).
//
// A scope entry names a file ("src/a.js") or a directory ("src/", "src", "./src/"). A changed path
// is in scope when, after normalization, it is equal to an entry or lies under it. A directory the
// agent created on the way to an allowed directory (for scope "src/lib/", the new directory "src")
// is in scope only as a directory entry, never as a file. Prefix tricks are refused: "src2/x" is
// not under "src", a path with ".." segments or an absolute path is never in scope, and when the
// workspace root is given, a path that resolves (through a symbolic link) outside the resolved
// scope directory is out of scope.
import { posix, join, sep } from 'node:path';
import { realpathSync, lstatSync } from 'node:fs';

// Returns the normalized relative path, or null when it cannot be in any scope.
export function normalizeScopePath(p) {
  if (typeof p !== 'string') return null;
  let s = p.trim().replaceAll('\\', '/');
  if (!s || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.includes('\0')) return null;
  if (s.split('/').includes('..')) return null;
  s = posix.normalize(s);
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/\/+$/, '');
  if (s === '.' || s === '') return '.';
  return s;
}

const under = (p, s) => s === '.' || p === s || p.startsWith(`${s}/`);

// Resolves root/rel through any existing symbolic links (deepest existing ancestor), so a link
// created inside the scope that points elsewhere resolves to where it really points.
function resolveReal(root, rel) {
  const parts = rel === '.' ? [] : rel.split('/');
  for (let i = parts.length; i >= 0; i--) {
    const head = join(root, ...parts.slice(0, i));
    try { lstatSync(head); } catch { continue; }
    try { return join(realpathSync(head), ...parts.slice(i)); } catch { return null; }
  }
  return null;
}

export function inScope(path, scopes = [], { root = null, dirs = [] } = {}) {
  const p = normalizeScopePath(path);
  if (p === null || p === '.') return false;
  const isDir = dirs.some((d) => normalizeScopePath(d) === p);
  for (const raw of scopes) {
    const s = normalizeScopePath(raw);
    if (s === null) continue;
    let ok = under(p, s) || (isDir && s !== '.' && s.startsWith(`${p}/`));
    if (ok && root && under(p, s)) {
      const rootReal = (() => { try { return realpathSync(root); } catch { return null; } })();
      const pr = resolveReal(root, p); const sr = s === '.' ? rootReal : resolveReal(root, s);
      if (!rootReal || !pr || !sr) ok = false;
      else {
        const within = (a, b) => a === b || a.startsWith(b.endsWith(sep) ? b : `${b}${sep}`);
        // The scope itself must stay inside the workspace (a scope directory replaced by a link
        // to elsewhere matches nothing), and the path must resolve inside the scope.
        ok = within(sr, rootReal) && within(pr, rootReal) && within(pr, sr);
      }
    }
    if (ok) return true;
  }
  return false;
}

export function outOfScope(paths, scopes, opts = {}) {
  if (!paths || !scopes?.length) return [];
  return paths.filter((f) => !inScope(f, scopes, opts));
}

// The files an agent asks the person to let it change (with its question): paths inside the project
// and outside the current scope, never the whole project, KELVYRON's own folder or git's. A task
// without a file list has nothing to widen.
export function filesToAllow(list, scopes) {
  if (!Array.isArray(list) || !scopes?.length) return [];
  const out = [];
  for (const raw of list.slice(0, 20)) {
    const p = normalizeScopePath(raw);
    if (!p || p === '.' || p.length > 300 || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/.test(p)) continue;
    if (/(^|\/)\.(git|kelvyron)(\/|$)/i.test(p) || inScope(p, scopes) || out.includes(p)) continue;
    out.push(p);
  }
  return out;
}
