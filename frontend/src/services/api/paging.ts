// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Client-side cursor paging with the same sort orders as the API (runtime/api/server.mjs, LISTS).
// Used by the demo adapter so demo mode exercises the same "Load more" flow as live mode.
import type { ActivityEvent, Approval, Page, PageQuery, Task, WorkflowRun } from '../../types/domain';
import { MAX_PAGE_LIMIT } from './mappers';
import { ApiResponseError } from './errors';

export const DEFAULT_PAGE_LIMIT = 100;
type Key = (string | number)[];
export interface SortSpec<T> { tag: string; dirs: (1 | -1)[]; key: (x: T) => Key; status?: (x: T) => string }

const cmpVal = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
const tupleCmp = (dirs: (1 | -1)[]) => (a: Key, b: Key) => {
  for (let i = 0; i < dirs.length; i++) { const c = cmpVal(a[i], b[i]); if (c) return c * dirs[i]; }
  return 0;
};

export const SORTS = {
  tasks: { tag: 't', dirs: [-1, -1], key: (t) => [t.createdAt, t.id], status: (t) => t.status } satisfies SortSpec<Task>,
  workflowRuns: { tag: 'w', dirs: [-1, -1], key: (r) => [r.startedAt ?? '', r.id] } satisfies SortSpec<WorkflowRun>,
  approvals: { tag: 'a', dirs: [1, -1, -1], key: (a) => [a.status === 'PENDING' ? 0 : 1, a.requestedAt, a.id], status: (a) => a.status } satisfies SortSpec<Approval>,
  activity: { tag: 'e', dirs: [-1, -1], key: (e) => [e.at, e.id] } satisfies SortSpec<ActivityEvent>,
};

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));

function encode(tag: string, filter: string, k: Key): string {
  return `${b64(JSON.stringify({ v: 1, r: tag, f: filter, k }))}.demo`;
}
function decode(cursor: string, tag: string, filter: string, arity: number): Key {
  const bad = () => new ApiResponseError('The cursor is invalid. Reload the list from the first page.', 400);
  const m = /^([A-Za-z0-9_-]{1,600})\.demo$/.exec(cursor);
  if (!m) throw bad();
  let c: { v?: unknown; r?: unknown; f?: unknown; k?: unknown };
  try { c = JSON.parse(unb64(m[1])); } catch { throw bad(); }
  if (c.v !== 1 || c.r !== tag || c.f !== filter || !Array.isArray(c.k) || c.k.length !== arity) throw bad();
  return c.k as Key;
}

/** One page of `rows` in the spec's order, starting strictly after the cursor's key. */
export function paginate<T>(rows: T[], spec: SortSpec<T>, q: PageQuery = {}): Page<T> {
  const limit = Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.trunc(q.limit ?? DEFAULT_PAGE_LIMIT)));
  const statuses = q.status?.length ? [...new Set(q.status)].sort() : null;
  const filter = statuses ? statuses.join(',') : '';
  const cmp = tupleCmp(spec.dirs);
  let statusCounts: Record<string, number> | null = null;
  if (spec.status) { statusCounts = {}; for (const r of rows) { const s = spec.status(r); statusCounts[s] = (statusCounts[s] ?? 0) + 1; } }
  const keyed = rows.filter((r) => !statuses || (spec.status && statuses.includes(spec.status(r)))).map((r) => [spec.key(r), r] as const);
  keyed.sort((x, y) => cmp(x[0], y[0]));
  let start = 0;
  if (q.cursor) {
    const after = decode(q.cursor, spec.tag, filter, spec.dirs.length);
    start = keyed.findIndex(([k]) => cmp(k, after) > 0);
    if (start < 0) start = keyed.length;
  }
  const slice = keyed.slice(start, start + limit);
  const more = start + limit < keyed.length;
  return {
    items: slice.map(([, r]) => r), limit, total: keyed.length, truncated: false, statusCounts,
    nextCursor: more && slice.length ? encode(spec.tag, filter, slice[slice.length - 1][0]) : null,
  };
}
