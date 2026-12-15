// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describeError } from '../../services/api/errors';
import { LOAD_ALL_CAP, type PagedState } from '../../hooks/usePaged';
import { tr } from '../../i18n';

const BUTTON = 'h-8 rounded-md border border-border-strong bg-surface-2 px-3 text-[13px] font-medium transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-60';

/** "Showing N of M" for a paged list. */
export function showingText(shown: number, total: number, noun: string): string {
  return tr('Showing {shown} of {total} {noun}', { shown, total, noun });
}

/**
 * Footer of a paged list: the "Showing N of M" line (announced through aria-live), a keyboard
 * reachable "Load more" button, "Load all" up to a safe cap, a load error with retry, and an
 * explicit warning when the server says some items are not reachable at all (truncated).
 * `shown` is what is on screen after client-side filters; `loaded` what was fetched.
 */
export function PageFooter<T>({ paged, noun, shown }: { paged: PagedState<T>; noun: string; shown?: number }) {
  if (paged.status !== 'success') return null;
  const loaded = paged.items.length;
  const remaining = Math.max(0, paged.total - loaded);
  const canLoadAll = paged.hasMore && loaded < LOAD_ALL_CAP;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-3 text-xs text-muted">
      <p role="status" aria-live="polite" aria-atomic="true" data-testid="page-status">
        {showingText(loaded, paged.total, noun)}
        {shown !== undefined && shown !== loaded && <span>{tr(', {n} match the filters', { n: shown })}</span>}
        {paged.loadingMore && <span className="sr-only">{tr('. Loading more {noun}...', { noun })}</span>}
      </p>
      {paged.hasMore && (
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void paged.loadMore()} disabled={paged.loadingMore} aria-busy={paged.loadingMore || undefined} className={BUTTON}>
            {paged.loadingMore ? tr('Loading...') : tr('Load more ({n} left)', { n: remaining })}
          </button>
          {canLoadAll && (
            <button type="button" onClick={() => void paged.loadAll()} disabled={paged.loadingMore} className={BUTTON}>
              {paged.total > LOAD_ALL_CAP ? tr('Load all (first {n})', { n: LOAD_ALL_CAP }) : tr('Load all')}
            </button>
          )}
        </span>
      )}
      {paged.moreError !== undefined && (
        <p role="alert" className="w-full text-danger">
          {tr('Could not load more {noun}: {message}', { noun, message: describeError(paged.moreError).message })}{' '}
          <button type="button" onClick={() => void paged.loadMore()} className="underline">{tr('Try again')}</button>
        </p>
      )}
      {paged.truncated && (
        <p role="note" className="w-full text-warning">{tr('The runtime caps this list: older {noun} exist that this view cannot reach. Use the CLI for the full history.', { noun })}</p>
      )}
    </div>
  );
}

/**
 * Says what a client-side search or filter covers. When not every item is loaded, the search only
 * covers the loaded ones: say so and offer to load the rest (up to the cap).
 */
export function SearchScope<T>({ paged, noun, active }: { paged: PagedState<T>; noun: string; active: boolean }) {
  if (!active || paged.status !== 'success' || !paged.hasMore) return null;
  return (
    <p role="note" className="flex flex-wrap items-center gap-2 border-b border-border bg-warning/[0.06] px-4 py-2 text-xs text-muted" data-testid="search-scope">
      {tr('Searching the {n} loaded {noun} of {total}, not all of them.', { n: paged.items.length, noun, total: paged.total })}
      {paged.items.length < LOAD_ALL_CAP && (
        <button type="button" onClick={() => void paged.loadAll()} disabled={paged.loadingMore} className="font-medium text-primary underline disabled:opacity-60">
          {paged.loadingMore ? tr('Loading...') : paged.total > LOAD_ALL_CAP ? tr('Load all (first {n}) to search them', { n: LOAD_ALL_CAP }) : tr('Load all to search them')}
        </button>
      )}
    </p>
  );
}
