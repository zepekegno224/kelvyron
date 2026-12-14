// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRuntime } from '../app/providers';
import type { RuntimeAdapter } from '../services/api/adapter';
import type { Page, PageQuery } from '../types/domain';
import type { ResourceState } from './useResource';

/** Page size used by the list pages. */
export const PAGE_SIZE = 50;
/** "Load all" stops at this many loaded items, so a huge list cannot exhaust the browser. */
export const LOAD_ALL_CAP = 2000;

export type PagedState<T> = ResourceState<T[]> & {
  items: T[];
  /** Items matching the query on the server; 0 until the first page arrives. */
  total: number;
  truncated: boolean;
  statusCounts: Record<string, number> | null;
  hasMore: boolean;
  loadingMore: boolean;
  /** Error of the last "Load more"; the items already loaded stay on screen. */
  moreError: unknown;
  loadMore: () => Promise<void>;
  /** Loads the remaining pages until everything is loaded or LOAD_ALL_CAP items are on screen. */
  loadAll: () => Promise<void>;
  reload: () => void;
};

type Loader<T> = (adapter: RuntimeAdapter, query: PageQuery) => Promise<Page<T>>;

/**
 * Cursor paging over one list endpoint. The first page loads on mount, when the server filter
 * changes and when live events arrive (then the list restarts from the first page). Later pages are
 * appended by loadMore; items already shown are never replaced by a later page.
 */
export function usePaged<T extends { id: string }>(load: Loader<T>, { status, limit = PAGE_SIZE, run: scope, type, actor, kind }: { status?: readonly string[]; limit?: number; run?: string; type?: string; actor?: string; kind?: string } = {}): PagedState<T> {
  const { adapter, revision } = useRuntime();
  const run = useCallback(load, []); // `load` is expected to be a stable module-level selector.
  const statusKey = status?.join(',') ?? '';
  // Audit and knowledge scopes (type, actor, kind): part of the server filter, so a change restarts the list.
  const scopeKey = JSON.stringify([type ?? '', actor ?? '', kind ?? '']);
  const scopes = useCallback((): Pick<PageQuery, 'type' | 'actor' | 'kind'> => {
    const [t, a, k] = JSON.parse(scopeKey) as string[];
    return { ...(t ? { type: t } : {}), ...(a ? { actor: a } : {}), ...(k ? { kind: k } : {}) };
  }, [scopeKey]);
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{ status: 'loading' | 'success' | 'error'; error: unknown; items: T[]; page: Page<T> | null }>({ status: 'loading', error: undefined, items: [], page: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(undefined);
  // Current generation: a page that arrives after a reset or filter change is dropped.
  const gen = useRef(0);
  const latest = useRef(state);
  latest.current = state;

  useEffect(() => {
    const mine = ++gen.current;
    setState({ status: 'loading', error: undefined, items: [], page: null });
    setMoreError(undefined); setLoadingMore(false);
    run(adapter, { limit, status: statusKey ? statusKey.split(',') : undefined, run: scope, ...scopes() }).then(
      (page) => { if (gen.current === mine) setState({ status: 'success', error: undefined, items: page.items, page }); },
      (error: unknown) => { if (gen.current === mine) setState({ status: 'error', error, items: [], page: null }); },
    );
  }, [adapter, run, revision, nonce, statusKey, limit, scope, scopes]);

  const fetchNext = useCallback(async (): Promise<boolean> => {
    const cur = latest.current;
    const cursor = cur.page?.nextCursor;
    if (cur.status !== 'success' || !cursor) return false;
    const mine = gen.current;
    setLoadingMore(true); setMoreError(undefined);
    try {
      const page = await run(adapter, { limit, cursor, status: statusKey ? statusKey.split(',') : undefined, run: scope, ...scopes() });
      if (gen.current !== mine) return false;
      const seen = new Set(cur.items.map((x) => x.id));
      const next = { status: 'success' as const, error: undefined, items: [...cur.items, ...page.items.filter((x) => !seen.has(x.id))], page };
      latest.current = next;
      setState(next);
      return Boolean(page.nextCursor);
    } catch (error) {
      if (gen.current === mine) setMoreError(error);
      return false;
    } finally {
      if (gen.current === mine) setLoadingMore(false);
    }
  }, [adapter, run, statusKey, limit, scope, scopes]);

  const loadMore = useCallback(async () => { await fetchNext(); }, [fetchNext]);
  const loadAll = useCallback(async () => {
    while (latest.current.items.length < LOAD_ALL_CAP && await fetchNext()) { /* next page */ }
  }, [fetchNext]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const page = state.page;
  const base = state.status === 'success' ? { status: 'success' as const, data: state.items, error: undefined }
    : state.status === 'error' ? { status: 'error' as const, data: undefined, error: state.error }
    : { status: 'loading' as const, data: undefined, error: undefined };
  return {
    ...base, items: state.items, total: page?.total ?? 0, truncated: page?.truncated ?? false, statusCounts: page?.statusCounts ?? null,
    hasMore: Boolean(page?.nextCursor), loadingMore, moreError, loadMore, loadAll, reload,
  };
}

export const pagedSelectors = {
  tasks: (a: RuntimeAdapter, q: PageQuery) => a.pageTasks(q),
  workflows: (a: RuntimeAdapter, q: PageQuery) => a.pageWorkflowRuns(q),
  approvals: (a: RuntimeAdapter, q: PageQuery) => a.pageApprovals(q),
  activity: (a: RuntimeAdapter, q: PageQuery) => a.pageActivity(q),
  audit: (a: RuntimeAdapter, q: PageQuery) => a.pageAudit(q),
  knowledge: (a: RuntimeAdapter, q: PageQuery) => a.pageKnowledge(q),
};
