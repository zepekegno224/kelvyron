// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
/**
 * Workspaces: every project of the runtime has its own address, /p/<project id>/..., and the pages
 * under it read and act on that project only (the adapter names it on every request). The address
 * is what chooses the project, so two tabs can show two projects and a link always opens the
 * project it was copied from. "/" lists the projects. Not used in demo mode.
 */

export const PROJECT_ID_RE = /^[0-9a-f]{20}$/;
const PREFIX_RE = /^\/p\/([0-9a-f]{20})(?=\/|$)/;

/** Where the last project opened is remembered in this browser (its id only), for old links. */
export const PROJECT_STORAGE_KEY = 'kelvyron.project';

/** The project an address belongs to, and the prefix the pages of that workspace live under. */
export function workspaceOf(pathname: string): { project: string; basename: string } | null {
  const m = PREFIX_RE.exec(pathname);
  return m ? { project: m[1], basename: `/p/${m[1]}` } : null;
}

/** The address of a page of a project (`path` is a page path such as /tasks, "/" for its home). */
export function workspacePath(id: string, path = '/'): string {
  if (!PROJECT_ID_RE.test(id)) throw new Error('Invalid project id');
  return `/p/${id}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * Leaving a workspace loads the page again: everything shown for one project is dropped at once,
 * and the browser history keeps one entry per project page. Replaced in tests.
 */
export const pageNavigation = {
  assign: (url: string) => { window.location.assign(url); },
  replace: (url: string) => { window.location.replace(url); },
};

export function rememberedProject(): string | null {
  try { const v = window.localStorage.getItem(PROJECT_STORAGE_KEY); return v && PROJECT_ID_RE.test(v) ? v : null; } catch { return null; }
}
export function rememberProject(id: string | null): void {
  try { if (id) window.localStorage.setItem(PROJECT_STORAGE_KEY, id); else window.localStorage.removeItem(PROJECT_STORAGE_KEY); } catch { /* storage unavailable */ }
}
