// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Bot, FileText, GitBranch, ListChecks, Play, X, type LucideIcon } from 'lucide-react';
import { selectors, useResource } from '../../hooks/useResource';
import { TRACE_KEYS, type Trace, type TraceKey } from './trace';
import { N_, tr } from '../../i18n';

export const ENTITY_META: Record<TraceKey, { label: string; icon: LucideIcon }> = {
  run: { label: N_('Workflow run'), icon: GitBranch },
  task: { label: N_('Task'), icon: ListChecks },
  agent: { label: N_('Agent'), icon: Bot },
  mission: { label: N_('Mission'), icon: Play },
  deliverable: { label: N_('Deliverable'), icon: FileText },
};

/** Resolves a selected id to a readable name from data already loaded; undefined when unknown. */
export function useEntityName() {
  const runs = useResource(selectors.workflows);
  const tasks = useResource(selectors.tasks);
  const agents = useResource(selectors.agents);
  return (k: TraceKey, id: string): string | undefined =>
    k === 'run' ? runs.data?.find((r) => r.id === id)?.name
      : k === 'task' ? tasks.data?.find((t) => t.id === id)?.title
        : k === 'agent' ? agents.data?.find((a) => a.id === id)?.name : undefined;
}

/**
 * The selection as one thread of chips, from plan to result (run, task, agent, mission,
 * deliverable). Every facet reads it; each chip can be dropped on its own.
 */
export function SelectionThread({ trace, update }: { trace: Trace; update: (p: Partial<Record<TraceKey, string | null>>) => void }) {
  const name = useEntityName();
  const active = TRACE_KEYS.filter((k) => trace[k]);
  return (
    <div role="region" aria-label={tr('Current selection')} className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs">
      <span className="mr-1 text-muted">{tr('Following')}</span>
      {active.map((k, i) => {
        const { label, icon: Icon } = ENTITY_META[k];
        const id = trace[k]!;
        const n = name(k, id);
        return (
          <span key={k} className="inline-flex items-center">
            {i > 0 && <span aria-hidden className="mx-1 h-px w-3 bg-border-strong" />}
            <span className="inline-flex h-7 max-w-[260px] items-center gap-1.5 rounded-full bg-surface-2 pl-2.5 pr-1" data-trace={k}>
              <Icon aria-hidden className="size-3.5 shrink-0 text-faint" />
              <span className="sr-only">{tr(label)}:</span>
              <span className="truncate text-text">{n ?? id}</span>
              <button type="button" onClick={() => update({ [k]: null })} aria-label={tr('Stop following {entity} {name}', { entity: tr(label).toLowerCase(), name: n ?? id })}
                className="grid size-5 place-items-center rounded-full text-faint hover:bg-surface-3 hover:text-text"><X aria-hidden className="size-3" /></button>
            </span>
          </span>
        );
      })}
      {active.length > 1 && (
        <button type="button" onClick={() => update(Object.fromEntries(TRACE_KEYS.map((k) => [k, null])))} className="ml-1 text-faint underline-offset-2 hover:text-text hover:underline">{tr('Clear all')}</button>
      )}
    </div>
  );
}
