// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { pagedSelectors, usePaged } from '../../hooks/usePaged';
import type { FacetKey, Trace, TraceKey } from './trace';
import { tr } from '../../i18n';

const SELECT = 'h-8 w-[150px] xl:w-[220px] truncate rounded-md border-0 bg-transparent pl-1 pr-7 text-[13px] text-[var(--cr-text)] hover:bg-[var(--cr-ink)]/5 [&>option]:bg-[var(--surface)]';

/**
 * The run scope as one compact selector: "All work" or one workflow run (the 25 most recent; the
 * full, searchable list is on the Workflows page, linked in the overflow menu). Choosing a run
 * opens the Process facet. A selected run that is not in the loaded page is kept and named by id.
 */
export function RunPicker({ trace, go }: { trace: Trace; go: (p: Partial<Record<TraceKey, string | null>>, facet?: FacetKey) => void }) {
  const runs = usePaged(pagedSelectors.workflows, { limit: 25 });
  const known = runs.items.some((r) => r.id === trace.run);
  return (
    <label className="inline-flex items-center gap-1 pl-2 text-[12.5px] text-[var(--cr-muted)]">
      <span>{tr('Run')}</span>
      <select aria-label={tr('Workflow run')} value={trace.run ?? ''} className={SELECT} disabled={runs.status === 'loading'}
        onChange={(e) => { const id = e.target.value || null; go({ run: id, task: null, mission: null, deliverable: null, agent: null }, id ? 'process' : undefined); }}>
        <option value="">{tr('All work')}</option>
        {trace.run && !known && <option value={trace.run}>{trace.run}</option>}
        {runs.items.map((r) => <option key={r.id} value={r.id}>{r.name} ({Math.round(Math.min(1, Math.max(0, r.progress)) * 100)}%)</option>)}
        {runs.status === 'error' && <option disabled value="__err">{tr('Runs could not be read')}</option>}
        {runs.hasMore && <option disabled value="__more">{tr('More runs on the Workflows page')}</option>}
      </select>
    </label>
  );
}
