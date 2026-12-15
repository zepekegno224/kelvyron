// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { forwardRef, useId, useMemo, useState } from 'react';
import { Bot, GitBranch, ListChecks, Search, type LucideIcon } from 'lucide-react';
import { selectors, useResource } from '../../hooks/useResource';
import { matches } from '../../utils/format';
import { ticketKey } from '../tasks/ticket';
import type { FacetKey, TraceKey } from './trace';
import { tr } from '../../i18n';

export interface SearchPick { patch: Partial<Record<TraceKey, string | null>>; facet?: FacetKey }
interface Hit { id: string; group: string; label: string; hint: string; icon: LucideIcon; pick: SearchPick }

const MAX = 8;

/**
 * Search across workflow runs, tasks and agents already loaded from the runtime. Picking a result
 * selects it in the Control center (a run also opens the Process facet). Deliverables are searched in
 * their facet, because the live runtime does not serve a deliverables index yet. Press / to focus.
 */
export const ControlSearch = forwardRef<HTMLInputElement, { onPick: (p: SearchPick) => void; onDismiss?: () => void }>(function ControlSearch({ onPick, onDismiss }, ref) {
  const runs = useResource(selectors.workflows);
  const tasks = useResource(selectors.tasks);
  const agents = useResource(selectors.agents);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();

  const hits = useMemo<Hit[]>(() => {
    if (!q.trim()) return [];
    const out: Hit[] = [];
    for (const r of runs.data ?? []) if (matches(q, r.name, r.id, r.workflowId)) out.push({ id: `run:${r.id}`, group: tr('Workflow run'), label: r.name, hint: r.id, icon: GitBranch, pick: { patch: { run: r.id, task: null, mission: null, deliverable: null, agent: null }, facet: 'process' } });
    for (const t of tasks.data ?? []) if (matches(q, t.title, t.id, ticketKey(t.id))) out.push({ id: `task:${t.id}`, group: tr('Task'), label: t.title, hint: ticketKey(t.id), icon: ListChecks, pick: { patch: { task: t.id, run: t.workflowRunId ?? null, agent: t.assignedAgent ?? null, mission: null, deliverable: null } } });
    for (const a of agents.data ?? []) if (matches(q, a.name, a.id)) out.push({ id: `agent:${a.id}`, group: tr('Agent'), label: a.name, hint: a.id, icon: Bot, pick: { patch: { agent: a.id, task: null, mission: null, deliverable: null }, facet: 'execution' } });
    return out.slice(0, MAX);
  }, [q, runs.data, tasks.data, agents.data]);

  const choose = (h: Hit | undefined) => {
    if (!h) return;
    onPick(h.pick);
    setQ('');
    setOpen(false);
    onDismiss?.();
  };
  const expanded = open && q.trim().length > 0;

  return (
    <div className="relative w-[300px] max-w-full">
      <label className="relative block">
        <span className="sr-only">{tr('Search runs, tasks and agents')}</span>
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-2 size-4 text-faint" />
        <input ref={ref} type="text" role="combobox" aria-expanded={expanded} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={expanded && hits[active] ? `${listId}-${active}` : undefined} aria-keyshortcuts="/"
          value={q} placeholder={tr('Search runs, tasks, agents')}
          onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }}
          autoFocus onFocus={() => setOpen(true)} onBlur={() => { setOpen(false); if (!q) onDismiss?.(); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(hits.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); choose(hits[active]); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (q) setQ(''); else onDismiss?.(); }
          }}
          className="h-9 w-full rounded-md bg-surface-2 pl-8 pr-8 text-[13px] text-text placeholder:text-faint" />
      </label>
      <ul id={listId} role="listbox" aria-label={tr('Search results')} hidden={!expanded}
        className="anim-pop absolute right-0 z-20 mt-1 max-h-[360px] w-full min-w-[300px] overflow-y-auto rounded-lg bg-surface p-1 shadow-[var(--shadow-pop)]">
        {hits.map((h, i) => (
          <li key={h.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
            onMouseDown={(e) => { e.preventDefault(); choose(h); }} onMouseEnter={() => setActive(i)}
            className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px] ${i === active ? 'bg-surface-3' : ''}`}>
            <h.icon aria-hidden className="size-3.5 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate">{h.label}</span>
            <span className="shrink-0 text-[11px] text-faint">{h.group}, {h.hint}</span>
          </li>
        ))}
        {expanded && hits.length === 0 && <li role="presentation" className="px-2 py-2 text-[12.5px] text-muted">{tr('No loaded run, task or agent matches. Deliverables are searched in the Deliverables facet.')}</li>}
      </ul>
    </div>
  );
});
