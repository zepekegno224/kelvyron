// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Install manifest: what KELVYRON added, how, with a hash of its own content and the backup used.
import { readJson, atomicWriteJson } from '../runtime/core/util/fs.mjs';
import { assertValid } from '../runtime/core/util/schema.mjs';
import { loadSchema } from '../runtime/core/util/schemas.mjs';
import { now } from '../runtime/core/util/ids.mjs';

export const BLOCK_BEGIN = (kind) => (kind === 'md' ? '<!-- BEGIN KELVYRON (managed block) -->' : '# BEGIN KELVYRON (managed block)');
export const BLOCK_END = (kind) => (kind === 'md' ? '<!-- END KELVYRON -->' : '# END KELVYRON');

/** Where the managed block is in `text`: { start, end } (end excluded), or null. */
export function findBlock(text, kind) {
  const begin = BLOCK_BEGIN(kind); const end = BLOCK_END(kind);
  const b = text.indexOf(begin); const e = text.indexOf(end);
  return b >= 0 && e > b ? { start: b, end: e + end.length } : null;
}
export const hasBlock = (text, kind) => text.includes(BLOCK_BEGIN(kind));

export function readManifest(file) {
  const m = readJson(file, null);
  if (m !== null) assertValid(loadSchema('manifest'), m, 'install manifest');
  return m;
}
// The protected manifest, or the one an older version left in the workspace. Every path taken from
// either is still confined to the project root when it is used (A46-01).
// Destructive operations (uninstall, rollback, repair) use ONLY the protected manifest (A47-02):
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
