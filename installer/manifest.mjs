// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Install manifest: what Bootstrap added, how, with a hash of its own content and the backup used.
import { readJson, atomicWriteJson } from '../runtime/core/util/fs.mjs';
import { assertValid } from '../runtime/core/util/schema.mjs';
import { loadSchema } from '../runtime/core/util/schemas.mjs';
import { now } from '../runtime/core/util/ids.mjs';

export const BLOCK_BEGIN = (kind) => (kind === 'md' ? '<!-- BEGIN BOOTSTRAP ORCHESTRATOR (managed block) -->' : '# BEGIN BOOTSTRAP ORCHESTRATOR (managed block)');
export const BLOCK_END = (kind) => (kind === 'md' ? '<!-- END BOOTSTRAP ORCHESTRATOR -->' : '# END BOOTSTRAP ORCHESTRATOR');

export function readManifest(file) {
  const m = readJson(file, null);
  if (m !== null) assertValid(loadSchema('manifest'), m, 'install manifest');
  return m;
}
// The protected manifest, or the one an older version left in the workspace. Every path taken from
// either is still confined to the project root when it is used (A46-01).
// Destructive operations (uninstall, rollback, repair) use ONLY the protected manifest (audit A47-02):
// a manifest found in the workspace is repository-controlled and is shown for information only
// (`{ allowWorkspace: true }`). Reinstalling writes the protected manifest.
export function loadManifest(paths, { allowWorkspace = false } = {}) {
  const m = readManifest(paths.installManifest);
  if (m) return { manifest: m, legacy: false };
  if (allowWorkspace && paths.workspaceInstallManifest !== paths.installManifest) {
    const w = readManifest(paths.workspaceInstallManifest);
    if (w) return { manifest: w, legacy: true };
  }
  return { manifest: null, legacy: false };
}
export function writeManifest(file, manifest) {
  const m = { ...manifest, updatedAt: now() };
  assertValid(loadSchema('manifest'), m, 'install manifest');
  atomicWriteJson(file, m);
  return m;
}
