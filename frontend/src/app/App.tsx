// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo } from 'react';
import { createBrowserRouter, createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { RuntimeAdapter } from '../services/api/adapter';
import { RuntimeProvider } from './providers';
import { rootRoutes, routes } from './router';
import { ThemeProvider } from './theme';
import { I18nProvider } from '../i18n';
import { workspaceOf } from './workspace';

/**
 * `initialPath` switches to an in-memory router (used by tests). With workspaces (a real runtime),
 * an address under /p/<project id>/ opens that project's pages, with the prefix as the router's
 * basename, so every link inside stays in the project; any other address is the list of projects
 * (or an old link, sent to the project it most likely meant). The demo has no workspaces.
 */
export function App({ adapter, initialPath }: { adapter: RuntimeAdapter; initialPath?: string }) {
  const workspaces = typeof adapter.setProject === 'function';
  const start = initialPath ?? window.location.pathname;
  const ws = workspaces ? workspaceOf(start) : null;
  const router = useMemo(() => {
    const table = !workspaces || ws ? routes : rootRoutes;
    const basename = ws?.basename;
    return initialPath ? createMemoryRouter(table, { initialEntries: [initialPath], basename }) : createBrowserRouter(table, { basename });
    // The address is read once: leaving a workspace loads the page again (app/workspace.ts).
  }, [initialPath]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <I18nProvider>
      <ThemeProvider>
        <RuntimeProvider adapter={adapter} project={ws?.project ?? null}>
          <RouterProvider router={router} />
        </RuntimeProvider>
      </ThemeProvider>
    </I18nProvider>
  );
}
