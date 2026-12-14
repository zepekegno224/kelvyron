// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The projects one server can show (multi-project web UI). A project is known by its protected data
// directory, <KELVYRON_HOME>/projects/<projectId>/, whose "project-root" file names its folder
// (written by "kelvyron init" and "kelvyron security relocate"). The home is out of reach of
// sandboxed agents, but its content is still checked before a folder is opened:
//   - the directory name is a project id (20 hex characters);
//   - "project-root" is a small regular file (no link) naming an absolute folder;
//   - that folder exists, resolves to a real directory, holds a ".bootstrap" directory, and its
//     project id (the hash of its real path) is the directory name: a file naming another folder
//     than the one it belongs to is ignored.
// The server's own project (the folder it was started in) is always first, whatever its layout.
// A server started without a project ("kelvyron serve --no-project") has none: primaryRoot is null.
// A client names a project only by its id; a folder path is never taken from a request.
// A project its owner forgot ("kelvyron projects forget": a "forgotten" file next to project-root)
// is neither listed nor opened by the server; its folder and data are kept, and the CLI still works
// in it. "kelvyron projects remember" brings it back.
import { join, isAbsolute } from 'node:path';
import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { globalHome, projectId, recordedWorkspaceDir, LEGACY_WORKSPACE_DIR } from './paths.mjs';
import { readRegularFile } from './util/fs.mjs';

export const PROJECT_ID_RE = /^[0-9a-f]{20}$/;
const MAX_PROJECTS = 200;
const MAX_ROOT_FILE = 4096;
export const FORGOTTEN_FILE = 'forgotten';

/** Whether the owner asked the server to forget this project (any entry by that name counts). */
export function isForgotten(home, id) {
  try { lstatSync(join(home, 'projects', id, FORGOTTEN_FILE)); return true; } catch { return false; }
}

function isDir(p) { try { return statSync(p).isDirectory(); } catch { return false; } }

/** The folder a protected directory belongs to, or null when anything does not check out (or it was forgotten). */
export function rootOf(home, id, { includeForgotten = false } = {}) {
  if (!PROJECT_ID_RE.test(id)) return null;
  if (!includeForgotten && isForgotten(home, id)) return null;
  const dir = join(home, 'projects', id);
  try { const st = lstatSync(dir); if (st.isSymbolicLink() || !st.isDirectory()) return null; } catch { return null; }
  const r = readRegularFile(join(dir, 'project-root'), { maxBytes: MAX_ROOT_FILE, noFollow: true });
  if (!r?.buf) return null;
  const named = r.buf.toString('utf8').trim();
  if (!named || named.includes('\n') || named.includes('\0') || !isAbsolute(named)) return null;
  let real;
  try { real = realpathSync(named); } catch { return null; }
  let dirName; try { dirName = recordedWorkspaceDir(dir) ?? LEGACY_WORKSPACE_DIR; } catch { return null; }
  if (!isDir(real) || !isDir(join(real, dirName))) return null;
  if (projectId(real) !== id) return null;
  return real;
}

const realOrSelf = (p) => { try { return realpathSync(p); } catch { return p; } };

/**
 * The projects this server can show: its own first (when it has one), then every registered project
 * that checks out, by id. Returns [{ id, root, served }].
 */
export function knownProjects(primaryRoot, env = process.env) {
  const home = globalHome(env);
  const out = [];
  if (primaryRoot) { const primary = realOrSelf(primaryRoot); out.push({ id: projectId(primary), root: primary, served: true }); }
  const seen = new Set(out.map((k) => k.id));
  let names = [];
  try { names = readdirSync(join(home, 'projects')).filter((n) => PROJECT_ID_RE.test(n)).sort(); } catch { /* no registry yet */ }
  for (const id of names) {
    if (out.length >= MAX_PROJECTS) break;
    if (seen.has(id)) continue;
    const root = rootOf(home, id);
    if (!root) continue;
    seen.add(id);
    out.push({ id, root, served: false });
  }
  return out;
}

/** Every registered project that checks out, forgotten ones included (for "kelvyron projects list"). */
export function registeredProjects(env = process.env) {
  const home = globalHome(env);
  let names = [];
  try { names = readdirSync(join(home, 'projects')).filter((n) => PROJECT_ID_RE.test(n)).sort(); } catch { /* no registry yet */ }
  const out = [];
  for (const id of names.slice(0, MAX_PROJECTS * 2)) {
    const root = rootOf(home, id, { includeForgotten: true });
    if (root) out.push({ id, root, forgotten: isForgotten(home, id) });
  }
  return out;
}

/** The folder of a project named by a client (its id), or null when this server does not know it. */
export function resolveProject(primaryRoot, id, env = process.env) {
  if (typeof id !== 'string' || !PROJECT_ID_RE.test(id)) return null;
  if (primaryRoot) { const primary = realOrSelf(primaryRoot); if (projectId(primary) === id) return primary; }
  return rootOf(globalHome(env), id);
}
