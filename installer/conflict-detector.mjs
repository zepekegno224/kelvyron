// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Inspects target files before any change: existence, ownership (KELVYRON block or user content),
// parse validity and conflicts with the planned strategy.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { hasBlock } from './manifest.mjs';
import { readWorkspaceText } from '../runtime/core/util/fs.mjs';

// installedSha: the hash this installer recorded for the file in the protected install manifest.
// A file still equal to it was written by KELVYRON and not changed since: it is updated (after a
// backup). Any other existing file is left alone and reported.
export function inspectTarget(path, strategy, ourContent, { installedSha = null } = {}) {
  if (!existsSync(path)) return { exists: false, owner: null, conflict: null, action: 'create' };
  const st = statSync(path);
  if (!st.isFile()) return { exists: true, owner: 'user', conflict: 'target exists and is not a regular file', action: 'skip' };
  let text; try { text = readWorkspaceText(path); } catch (e) { return { exists: true, owner: 'user', conflict: e.message, action: 'skip' }; }
  if (text === undefined) return { exists: false, owner: null, conflict: null, action: 'create' };
  if (strategy === 'append-block') {
    const kind = path.endsWith('.md') ? 'md' : 'sh';
    if (hasBlock(text, kind)) return { exists: true, owner: 'mixed', conflict: null, action: text.includes(ourContent.trim()) ? 'none' : 'update-block' };
    return { exists: true, owner: 'user', conflict: null, action: 'append-block' };
  }
  if (strategy === 'merge-json') {
    try { JSON.parse(text); } catch { return { exists: true, owner: 'user', conflict: 'existing JSON file is invalid; not modified', action: 'skip' }; }
    return { exists: true, owner: 'user', conflict: null, action: 'merge-json' };
  }
  if (strategy === 'create' || strategy === 'chain-hook') {
    if (text === ourContent) return { exists: true, owner: 'bootstrap', conflict: null, action: 'none' };
    if (installedSha && createHash('sha256').update(text).digest('hex') === installedSha) return { exists: true, owner: 'bootstrap', conflict: null, action: 'update' };
    return { exists: true, owner: 'user', conflict: strategy === 'chain-hook' ? 'an existing hook is present; KELVYRON will not replace it (see manual chaining instructions)' : 'a different file already exists; KELVYRON will not overwrite it', action: 'skip' };
  }
  return { exists: true, owner: 'user', conflict: `unknown strategy ${strategy}`, action: 'skip' };
}
