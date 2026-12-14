// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync, lstatSync, readFileSync } from 'node:fs';
import { envValue } from './util/env.mjs';
import { KelvyronError } from './util/errors.mjs';

// Layout of KELVYRON data.
//
// Protected data (task state, approvals, audit log, mission records, checkpoints, locks) lives
// OUTSIDE the project, in <KELVYRON_HOME>/projects/<projectId>/. Agent missions run in a sandbox
// in which KELVYRON_HOME is hidden, so an agent with full write access to its workspace cannot
// read the approval key or touch governance data. See docs/security.md, "Agent trust boundary".
//
// Workspace data (<root>/.kelvyron: project config, ACTIVE.md, reports, deliverables, worktrees,
// logs) stays in the project. It is not trusted for security decisions.
//
// Names. The global folder is ~/.kelvyron, or ~/.bootstrap (its former name) when that one exists;
// both existing is refused rather than guessed. The workspace folder is .kelvyron for projects
// registered from now on, .bootstrap for the others. The choice is never read from the workspace for
// a registered project (an agent can write there): it is recorded in the protected project
// directory ("workspace-dir"); a registered project without that record was registered before the
// rename and keeps .bootstrap. A folder that is not registered yet uses .bootstrap when it has one.
//
// Projects created before this layout keep their protected data in <root>/.bootstrap ("legacy
// workspace layout"); they keep working for human-driven commands, but agent missions refuse to
// run until "kelvyron security relocate" moves the data out.
export const HOME_DIR = '.kelvyron';
export const LEGACY_HOME_DIR = '.bootstrap';
export const WORKSPACE_DIR = '.kelvyron';
export const LEGACY_WORKSPACE_DIR = '.bootstrap';
/** Every name a workspace folder of KELVYRON can have: protections cover both. */
export const WORKSPACE_DIRS = Object.freeze([WORKSPACE_DIR, LEGACY_WORKSPACE_DIR]);
export const WORKSPACE_DIR_RECORD = 'workspace-dir';

export function globalHome(env = process.env) {
  const set = envValue(env, 'HOME');
  if (set) return resolve(set);
  const current = join(homedir(), HOME_DIR);
  const legacy = join(homedir(), LEGACY_HOME_DIR);
  const hasCurrent = existsSync(current);
  const hasLegacy = existsSync(legacy);
  if (hasCurrent && hasLegacy) throw new KelvyronError('CONFLICT', `Both ${current} and ${legacy} exist: KELVYRON does not guess which one holds your configuration and protected data. Set KELVYRON_HOME to the one to use, or move the other away.`);
  return hasLegacy ? legacy : current;
}

// The workspace folder recorded for a registered project, or null when there is no record (a project
// registered before the rename). A record that is not one of the two names is refused.
export function recordedWorkspaceDir(protectedBase) {
  const file = join(protectedBase, WORKSPACE_DIR_RECORD);
  let st; try { st = lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (!st.isFile() || st.size > 64) throw new KelvyronError('INTEGRITY', `${file} is not a small regular file; refusing to guess the workspace folder`);
  const name = readFileSync(file, 'utf8').trim();
  if (!WORKSPACE_DIRS.includes(name)) throw new KelvyronError('INTEGRITY', `${file} names ${JSON.stringify(name.slice(0, 40))}, not a KELVYRON workspace folder`);
  return name;
}

export function projectId(root) {
  let r = resolve(root);
  try { r = realpathSync(r); } catch { /* not created yet */ }
  return createHash('sha256').update(r).digest('hex').slice(0, 20);
}

function layout(base) {
  return {
    state: join(base, 'state'), stateDb: join(base, 'state.db'), checkpoints: join(base, 'checkpoints'), locks: join(base, 'locks'),
    audit: join(base, 'audit', 'audit.jsonl'), governance: join(base, 'governance'), approvals: join(base, 'governance', 'approvals.json'),
    missions: join(base, 'missions'), configIntegrity: join(base, 'governance', 'config-integrity.json'),
  };
}

export function legacyProtectedPresent(workspaceBase) {
  return ['state', 'state.db', join('governance', 'approvals.json'), join('audit', 'audit.jsonl')].some((p) => existsSync(join(workspaceBase, p)));
}

export function projectPaths(root, env = process.env) {
  const r = resolve(root);
  const home = globalHome(env);
  const protectedBase = join(home, 'projects', projectId(r));
  const relocated = existsSync(join(protectedBase, 'project-root'));
  const workspaceDir = relocated ? (recordedWorkspaceDir(protectedBase) ?? LEGACY_WORKSPACE_DIR)
    : existsSync(join(r, LEGACY_WORKSPACE_DIR)) ? LEGACY_WORKSPACE_DIR : WORKSPACE_DIR;
  const base = join(r, workspaceDir);
  // The legacy workspace layout predates the rename: its protected data is only ever in .bootstrap.
  const legacy = !relocated && legacyProtectedPresent(join(r, LEGACY_WORKSPACE_DIR));
  return {
    root: r, base, workspaceDir, home, projectId: projectId(r),
    layout: legacy ? 'legacy-workspace' : 'protected',
    protectedBase: legacy ? base : protectedBase,
    ...layout(legacy ? base : protectedBase),
    config: join(base, 'config.json'),
    deliverables: join(base, 'deliverables'), reports: join(base, 'reports'),
    knowledge: join(base, 'knowledge'), active: join(base, 'ACTIVE.md'),
    // Install manifest and installer/migration backups drive file deletion and restoration, so they
    // live in the protected base, out of reach of the repository and of sandboxed agents (audits
    // A46-01, A46-02). The workspace copies of older versions are only read as a confined fallback.
    backups: join(legacy ? base : protectedBase, 'backups'),
    installManifest: join(legacy ? base : protectedBase, 'install-manifest.json'),
    workspaceBackups: join(base, 'backups'),
    workspaceInstallManifest: join(base, 'install-manifest.json'),
  };
}

export const protectedLayout = layout;
