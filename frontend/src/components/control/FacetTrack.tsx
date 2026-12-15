// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useRef, type KeyboardEvent } from 'react';
import { selectors, useResource } from '../../hooks/useResource';
import { FACETS, type FacetKey, type Trace } from './trace';
import { tr } from '../../i18n';

export const facetTabId = (k: FacetKey) => `cc-tab-${k}`;
export const FACET_PANEL_ID = 'cc-facet-panel';

/**
 * The facet switcher, a segmented HUD control in the order work flows (Plan, Organize, Execute,
 * Deliver). The active tab is filled and underlined (not color alone: also aria-selected and weight). One subtle count only, on Execution (tasks
 * running now, from data already loaded). The step name and shortcut are in the tooltip and
 * `aria-keyshortcuts`. Arrow keys, Home and End move between tabs.
 */
export function FacetTrack({ facet, onFacet, trace }: { facet: FacetKey; onFacet: (f: FacetKey) => void; trace: Trace }) {
  const tasks = useResource(selectors.tasks);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const running = useMemo(() => tasks.data
    ? tasks.data.filter((t) => t.status === 'RUNNING' && (!trace.run || t.workflowRunId === trace.run)).length
    : null, [tasks.data, trace.run]);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? FACETS.length - 1 : d ? (i + d + FACETS.length) % FACETS.length : -1;
    if (j < 0) return;
    e.preventDefault();
    onFacet(FACETS[j].key);
    refs.current[FACETS[j].key]?.focus();
  };

  return (
    <div role="tablist" aria-label={tr('Control center facets')} className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-[var(--cr-ink)]/[0.03] p-0.5">
      {FACETS.map((f, i) => {
        const on = f.key === facet;
        return (
          <button key={f.key} ref={(el) => { refs.current[f.key] = el; }} type="button" role="tab" id={facetTabId(f.key)}
            aria-selected={on} aria-controls={FACET_PANEL_ID} tabIndex={on ? 0 : -1} onClick={() => onFacet(f.key)} onKeyDown={(e) => onKey(e, i)}
            aria-keyshortcuts={String(i + 1)} title={tr('{step}: {question} (key {n})', { step: tr(f.step), question: tr(f.question), n: i + 1 })}
            className={`relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 transition-colors duration-150 text-[13px] transition-colors ${on ? 'cr-tab-on font-semibold' : 'text-[var(--cr-muted)] hover:bg-[var(--cr-ink)]/5 hover:text-[var(--cr-text)]'}`}>
            {tr(f.label)}
            {f.key === 'execution' && running ? <span className="rounded-full bg-[var(--cr-run)]/20 px-1.5 text-[11px] font-semibold tabular-nums text-[var(--cr-text)]">{running}<span className="sr-only"> {tr('running')}</span></span> : null}
          </button>
        );
      })}
    </div>
  );
}
