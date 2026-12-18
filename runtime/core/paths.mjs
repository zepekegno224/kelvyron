// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { envValue } from './util/env.mjs';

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
// Names: the global folder is ~/.kelvyron (KELVYRON_HOME sets another one) and the workspace
// folder of a project is <root>/.kelvyron.
export const HOME_DIR = '.kelvyron';
export const WORKSPACE_DIR = '.kelvyron';

export function globalHome(env = process.env) {
  const set = envValue(env, 'HOME');
  return set ? resolve(set) : join(homedir(), HOME_DIR);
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

export function projectPaths(root, env = process.env) {
  const r = resolve(root);
  const home = globalHome(env);
  const protectedBase = join(home, 'projects', projectId(r));
  const workspaceDir = WORKSPACE_DIR;
  const base = join(r, workspaceDir);
  return {
    root: r, base, workspaceDir, home, projectId: projectId(r),
    protectedBase,
    ...layout(protectedBase),
    config: join(base, 'config.json'),
    deliverables: join(base, 'deliverables'), reports: join(base, 'reports'),
    knowledge: join(base, 'knowledge'), active: join(base, 'ACTIVE.md'),
    // Install manifest and installer/migration backups drive file deletion and restoration, so they
    // live in the protected base, out of reach of the repository and of sandboxed agents (audits
    // A46-01, A46-02). The workspace copies of older versions are only read as a confined fallback.
    backups: join(protectedBase, 'backups'),
    installManifest: join(protectedBase, 'install-manifest.json'),
    workspaceBackups: join(base, 'backups'),
    workspaceInstallManifest: join(base, 'install-manifest.json'),
  };
}

export const protectedLayout = layout;
