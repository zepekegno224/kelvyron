// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Rollback of an installation using the protected manifest: restores backups of modified files and
// removes files Bootstrap created, only when they are unchanged since installation. Every path from
// the manifest is confined to the project root and every backup reference to the backups directory
// (audits A46-01, A47-04, A47-06); writes and deletions re-check the resolved parent directory.
import { sha256 } from '../runtime/core/util/ids.mjs';
import { readWorkspaceText, confinedPath, confinedWrite, confinedUnlink } from '../runtime/core/util/fs.mjs';

export function resolveBackup(backupsRoot, ref) { return confinedPath(backupsRoot, ref); }

export function rollback(root, manifest, { backupsRoot } = {}) {
  const restored = []; const skipped = [];
  for (const f of [...manifest.files].reverse()) {
    let abs; try { abs = confinedPath(root, f.path); } catch (e) { skipped.push({ path: f.path, reason: e.message }); continue; }
    if (f.backup) {
      try {
        if (!backupsRoot) throw new Error('no backups directory');
        const text = readWorkspaceText(resolveBackup(backupsRoot, f.backup));
        if (text === undefined) { skipped.push({ path: f.path, reason: 'backup missing' }); continue; }
        confinedWrite(root, f.path, text); restored.push(f.path);
      } catch (e) { skipped.push({ path: f.path, reason: e.message }); }
      continue;
    }
    let text; try { text = readWorkspaceText(abs); } catch (e) { skipped.push({ path: f.path, reason: e.message }); continue; }
    if (text === undefined) continue;
    if (sha256(text) !== f.sha256) { skipped.push({ path: f.path, reason: 'modified after installation' }); continue; }
    try { confinedUnlink(root, f.path); restored.push(f.path); } catch (e) { skipped.push({ path: f.path, reason: e.message }); }
  }
  return { restored, skipped };
}
