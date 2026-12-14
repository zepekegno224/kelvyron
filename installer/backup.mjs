// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { mkdirSync } from 'node:fs';
import { readWorkspaceText, atomicWrite } from '../runtime/core/util/fs.mjs';
import { join, dirname, relative } from 'node:path';

// Copies a workspace file into a backup directory. The returned reference is relative to
// `backupsRoot` (the protected backups directory, audit A46-01), or to `root` for older callers.
export function backupFile(root, backupDir, file, backupsRoot = root) {
  // Bounded regular-file read: a FIFO or device in the workspace cannot block or flood the backup (A45-01).
  const text = readWorkspaceText(file);
  if (text === undefined) return null;
  const dest = join(backupDir, relative(root, file));
  mkdirSync(dirname(dest), { recursive: true });
  atomicWrite(dest, text);
  return relative(backupsRoot, dest);
}
