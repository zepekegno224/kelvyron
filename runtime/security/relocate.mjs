// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Moves a project's protected Bootstrap data (state, approvals, audit log, missions, checkpoints)
// from the legacy workspace layout (<root>/.bootstrap) to the protected directory under
// BOOTSTRAP_HOME, out of reach of sandboxed agents. Human-only (see the CLI command).
//
// Non-destructive: data is copied, every copied file is compared byte for byte, the protected
// directory is marked, and only then are the workspace originals MOVED (not deleted) into
// <root>/.bootstrap/backups/relocated-<timestamp>/. Nothing is removed.
import { existsSync, readdirSync, lstatSync, readFileSync, renameSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { projectPaths, protectedLayout, globalHome, projectId } from '../core/paths.mjs';
import { BootstrapError } from '../core/util/errors.mjs';

const ITEMS = ['state', 'state.db', 'state.db-wal', 'state.db-shm', 'governance', 'audit', 'missions', 'checkpoints'];

// lstat-based walk of the source: symlinks, hard-linked files, sockets, FIFOs and devices are
// refused (the legacy workspace layout was agent-writable, so any of them may have been planted to
// make protected state point back into the workspace). Only regular files and directories pass.
function inventory(p, out = { files: [], dirs: [] }) {
  if (!existsSync(p) && !isLink(p)) return out;
  const st = lstatSync(p);
  if (st.isSymbolicLink()) throw new BootstrapError('VALIDATION', `refusing to relocate a symbolic link: ${p}`);
  if (st.isDirectory()) { out.dirs.push(p); for (const n of readdirSync(p)) inventory(join(p, n), out); return out; }
  if (!st.isFile()) throw new BootstrapError('VALIDATION', `refusing to relocate a special file: ${p}`);
  if (st.nlink > 1) throw new BootstrapError('VALIDATION', `refusing to relocate a hard-linked file: ${p}`);
  out.files.push(p);
  return out;
}
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const digest = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');

export function planRelocation(root, env = process.env) {
  const pp = projectPaths(root, env);
  const target = join(globalHome(env), 'projects', projectId(pp.root));
  const items = ITEMS.filter((n) => existsSync(join(pp.base, n)) || isLink(join(pp.base, n)));
  return { layout: pp.layout, source: pp.base, target, items, needed: pp.layout === 'legacy-workspace' };
}

export function relocate(root, env = process.env, { now = new Date() } = {}) {
  const plan = planRelocation(root, env);
  if (!plan.needed) return { ...plan, relocated: false };
  if (existsSync(plan.target) && readdirSync(plan.target).length) throw new BootstrapError('CONFLICT', `Protected directory ${plan.target} already contains data; refusing to merge. Inspect it first.`);
  mkdirSync(plan.target, { recursive: true, mode: 0o700 });
  try { chmodSync(plan.target, 0o700); chmodSync(join(plan.target, '..'), 0o700); } catch { /* best effort */ }
  try {
    // Validate everything before copying anything; then copy regular files byte for byte with
    // explicit modes (directories 0700, files 0600) and compare each copy with its source.
    const inv = { files: [], dirs: [] };
    for (const n of plan.items) inventory(join(plan.source, n), inv);
    for (const d of inv.dirs) mkdirSync(join(plan.target, relative(plan.source, d)), { recursive: true, mode: 0o700 });
    for (const f of inv.files) {
      // A trust record found in the workspace was writable by anyone who could write the
      // repository (audit A42-01): it is never carried into the protected store. The config stays
      // untrusted until "bootstrap config trust". The original is still moved to the backup.
      if (relative(plan.source, f) === join('governance', 'config-integrity.json')) continue;
      const copy = join(plan.target, relative(plan.source, f));
      const data = readFileSync(f);
      writeFileSync(copy, data, { mode: 0o600, flag: 'wx' });
      chmodSync(copy, 0o600);
      if (digest(copy) !== createHash('sha256').update(data).digest('hex') || lstatSync(copy).isSymbolicLink()) throw new BootstrapError('ERROR', `verification failed for ${relative(plan.source, f)}`);
    }
  } catch (e) {
    // The workspace copy is untouched; remove only the partial copy this call created.
    rmSync(plan.target, { recursive: true, force: true });
    throw e;
  }
  writeFileSync(join(plan.target, 'project-root'), `${projectPaths(root, env).root}\n`, { mode: 0o600 });
  const backup = join(plan.source, 'backups', `relocated-${now.toISOString().replace(/[:.]/g, '-')}`);
  mkdirSync(backup, { recursive: true, mode: 0o700 });
  for (const n of plan.items) renameSync(join(plan.source, n), join(backup, n));
  const after = projectPaths(root, env);
  if (after.layout !== 'protected' || after.protectedBase !== plan.target) throw new BootstrapError('ERROR', 'relocation finished but the protected layout is not active');
  return { ...plan, relocated: true, backup, layoutAfter: after.layout, protectedPaths: protectedLayout(plan.target) };
}
