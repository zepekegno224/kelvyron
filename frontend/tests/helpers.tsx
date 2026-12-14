// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { App } from '../src/app/App';
import type { RuntimeAdapter } from '../src/services/api/adapter';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';

/** The project tests open: with a runtime (workspaces), every page lives under a project's address. */
export const TEST_PROJECT = '0123456789abcdef0123';

/**
 * Renders the app at `path`, a page path such as /approvals. With a runtime adapter it is opened in
 * TEST_PROJECT's workspace (/p/<id>/approvals), as the app does; `root: true` keeps the path as given
 * (the list of projects at "/", or an address already under /p/).
 */
export function renderApp(adapter: RuntimeAdapter, path = '/', { root = false }: { root?: boolean } = {}) {
  const inWorkspace = !root && typeof adapter.setProject === 'function' && !path.startsWith('/p/');
  return render(<App adapter={adapter} initialPath={inWorkspace ? `/p/${TEST_PROJECT}${path}` : path} />);
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/**
 * HTTP adapter backed by a route table. Unlisted paths answer 404. A route key matches the exact
 * path with its query string first, then the path without it; function routes receive the full path.
 */
export function fakeHttp(routes: Record<string, unknown | ((init?: RequestInit, path?: string) => Response)>) {
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const route = routes[path] ?? routes[path.split('?')[0]];
    if (route === undefined) return new Response('not found', { status: 404 });
    return typeof route === 'function' ? (route as (i?: RequestInit, p?: string) => Response)(init, path) : jsonResponse(route);
  });
  return { adapter: new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch }), fetchImpl };
}

export const offlineAdapter = () =>
  new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch });
