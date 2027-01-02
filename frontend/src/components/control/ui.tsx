// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState, type ReactNode } from 'react';
import { PlugZap } from 'lucide-react';
import { isBackendGap } from '../../services/api/errors';
import { ErrorState, Loading } from '../shared/states';
import { tr } from '../../i18n';

/** Says plainly that the runtime cannot provide this view yet, and what the backend would need. No data is invented. */
export function GapNotice({ error, children }: { error: unknown; children?: ReactNode }) {
  if (!isBackendGap(error)) return <ErrorState error={error} />;
  return (
    <div role="note" data-testid="backend-gap" className="flex items-start gap-3 rounded-lg border border-dashed border-border-strong bg-surface-2/60 p-3.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-3 text-muted"><PlugZap aria-hidden className="size-4" /></span>
      <div className="min-w-0 space-y-1 text-[13px]">
        <p className="font-medium text-text">{tr('Not available from this runtime yet')}</p>
        <p className="text-muted">{tr('{feature} is not served by the runtime API. Nothing is shown in its place.', { feature: tr(error.feature) })}</p>
        <p className="text-xs text-faint">{tr('Backend endpoint needed:')} <code className="font-mono text-[11.5px] text-muted">{error.proposed}</code></p>
        {children && <div className="pt-1 text-muted">{children}</div>}
      </div>
    </div>
  );
}

type Q<T> = { status: 'idle' | 'loading' | 'success' | 'error'; data: T | undefined; error: unknown; reload?: () => void };

/** Loading, gap-aware error, idle and success rendering for one query. */
export function QueryView<T>({ q, children, idle, label, gap }: { q: Q<T>; children: (data: T) => ReactNode; idle?: ReactNode; label?: string; gap?: ReactNode }) {
  if (q.status === 'idle') return <>{idle ?? null}</>;
  if (q.status === 'loading') return <Loading label={label} rows={3} />;
  if (q.status === 'error') return isBackendGap(q.error) ? <GapNotice error={q.error}>{gap}</GapNotice> : <ErrorState error={q.error} onRetry={q.reload} />;
  return <>{children(q.data as T)}</>;
}

/** First `n` items, then a "Show N more" button. Returns the visible items and the button. */
export function useShowMore<T>(items: T[], n = 5, noun = tr('more')): [T[], ReactNode] {
  const [all, setAll] = useState(false);
  if (items.length <= n) return [items, null];
  return [all ? items : items.slice(0, n), (
    <button type="button" onClick={() => setAll((a) => !a)} aria-expanded={all} className="mt-1 px-2 py-1 text-xs text-primary underline-offset-2 hover:underline">
      {all ? tr('Show fewer') : tr('Show {n} {noun}', { n: items.length - n, noun })}
    </button>
  )];
}

export const LINK = 'text-primary underline-offset-2 hover:underline focus-visible:underline';
