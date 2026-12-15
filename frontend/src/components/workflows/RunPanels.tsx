// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { pagedSelectors, usePaged } from '../../hooks/usePaged';
import { PageFooter, SearchScope } from '../shared/Paging';
import { SearchInput, SelectFilter, Toolbar } from '../shared/Filters';
import { Resource } from '../shared/Resource';
import { EmptyState } from '../shared/states';
import { humanize, matches } from '../../utils/format';
import { QueryView } from '../control/ui';
import { useAdapterQuery } from '../control/useQuery';
import { StatusIcon } from '../tasks/TicketList';
import { STATUS_META } from '../tasks/ticket';
import { ActivityList } from '../shared/ActivityList';
import { StatusBadge } from '../shared/StatusBadge';
import { relativeTime } from '../../utils/format';
import type { EventCategory, Severity, Task, WorkflowRun } from '../../types/domain';
import { tr } from '../../i18n';

// Run panels shared by the Workflow detail page and the control room "Run details" sheet: agents
// per stage, the process template, validation results, the run's events and its tasks. Runtime
// text is always rendered as text.

/** Validation results of a run, or a plain statement that there are none yet. */
export function ValidationList({ run }: { run: WorkflowRun }) {
  if (!run.validation.length) return <p className="text-[13px] text-muted">{tr('No validation results yet.')}</p>;
  return (
    <ul aria-label={tr('Validation results')} className="divide-y divide-border">
      {run.validation.map((v) => (
        <li key={v.rule} className="flex items-start justify-between gap-3 py-2 text-[13px]">
          <div><p>{v.rule}</p>{v.detail && <p className="text-xs text-muted">{v.detail}</p>}</div>
          <StatusBadge status={v.status} />
        </li>
      ))}
    </ul>
  );
}

const EVENT_CATEGORIES: EventCategory[] = ['runtime', 'agent', 'task', 'workflow', 'provider', 'approval', 'security'];
const SEVERITIES: Severity[] = ['info', 'warning', 'error', 'critical'];

/**
 * The run's events, newest first: about the run or one of its tasks, scoped and paged by the
 * runtime (never picked out of the newest events of the whole runtime, which would silently drop
 * older ones). Search, category and severity filter the loaded events and say so when more exist.
 */
export function RunEventsPanel({ run, pageSize = 25 }: { run: WorkflowRun; pageSize?: number }) {
  const events = usePaged(pagedSelectors.activity, { limit: pageSize, run: run.id });
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<EventCategory | 'ALL'>('ALL');
  const [severity, setSeverity] = useState<Severity | 'ALL'>('ALL');
  const filtering = !!query || category !== 'ALL' || severity !== 'ALL';
  const filtered = useMemo(() => events.items.filter((e) => (category === 'ALL' || e.category === category) && (severity === 'ALL' || e.severity === severity)
    && matches(query, e.message, e.type, e.subject)), [events.items, category, severity, query]);
  const any = events.status === 'success' && events.items.length > 0;
  return (
    <div data-testid="run-events">
      {any && (
        <Toolbar>
          <SearchInput value={query} onChange={setQuery} label={tr('Search the events of {name}', { name: run.name })} placeholder={tr('Search events')} />
          <SelectFilter label={tr('Category')} value={category} onChange={setCategory} options={EVENT_CATEGORIES.map((c) => ({ value: c, label: humanize(c) }))} />
          <SelectFilter label={tr('Severity')} value={severity} onChange={setSeverity} options={SEVERITIES.map((s) => ({ value: s, label: humanize(s) }))} />
        </Toolbar>
      )}
      <SearchScope paged={events} noun={tr('events')} active={filtering} />
      <Resource state={events} label={tr('Loading events')}>
        {(all) => all.length === 0 ? <p className="p-4 text-[13px] text-muted">{tr('No events for this run.')}</p>
          : filtered.length === 0 ? <EmptyState title={tr('No loaded event matches these filters')} />
          : <ActivityList events={filtered} />}
      </Resource>
      {any && <PageFooter paged={events} noun={tr('events')} shown={filtering ? filtered.length : undefined} />}
    </div>
  );
}

/** Tasks of a run with status, agent and update time; each opens its ticket (or calls onSelect). */
export function RunTasks({ run, tasks, onSelect }: { run: WorkflowRun; tasks: Task[]; onSelect?: (id: string) => void }) {
  // In process order: by stage, then as the stage lists them; tasks outside every stage last.
  const order = new Map(run.stages.flatMap((s) => s.taskIds).map((id, i) => [id, i] as const));
  const own = tasks.filter((t) => t.workflowRunId === run.id).sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  if (!own.length) return <p className="text-[13px] text-muted">{tr('No task of this run was returned by the runtime.')}</p>;
  const stageOf = new Map(run.stages.flatMap((s, si) => s.taskIds.map((id) => [id, tr('stage {n}, {title}', { n: si + 1, title: s.title })] as const)));
  return (
    <ul aria-label={tr('Tasks of {name}', { name: run.name })} className="divide-y divide-border">
      {own.map((t) => (
        <li key={t.id} className="flex items-center gap-2.5 py-2 text-[13px]">
          <StatusIcon status={t.status} className="size-3.5" />
          <span className="min-w-0 flex-1">
            {onSelect
              ? <button type="button" onClick={() => onSelect(t.id)} className="text-left text-text underline-offset-2 hover:underline">{t.title}</button>
              : <Link to={`/tasks?id=${encodeURIComponent(t.id)}`} className="text-text underline-offset-2 hover:underline">{t.title}</Link>}
            {t.objective && t.objective !== t.title && <span className="block truncate text-xs text-text/80" title={t.objective}>{t.objective}</span>}
            <span className="block text-xs text-muted">{tr(STATUS_META[t.status].label)}, {stageOf.get(t.id) ?? tr('no stage')}, {t.assignedAgent ?? tr('unassigned')}</span>
          </span>
          <span className="whitespace-nowrap text-xs text-faint">{relativeTime(t.updatedAt)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Which agent works on which stage: a lane per agent across the process. */
export function AgentMatrix({ run, tasks, selectedAgent, onSelectAgent }: { run: WorkflowRun; tasks: Task[]; selectedAgent: string | null; onSelectAgent: (id: string) => void }) {
  const agents = [...new Set([...run.stages.flatMap((s) => s.agents), ...tasks.map((t) => t.assignedAgent).filter((a): a is string => !!a)])];
  if (!agents.length) return <p className="text-[13px] text-muted">{tr('No agent assigned in this run.')}</p>;
  // relative: the screen-reader labels (sr-only, absolutely positioned) stay inside the scroll area
  // instead of widening the whole page when the table is wider than its card.
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[520px] border-collapse text-[12.5px]">
        <caption className="sr-only">{tr('Agent assignments per stage of {name}', { name: run.name })}</caption>
        <thead>
          <tr className="text-left text-[11.5px] text-faint">
            <th scope="col" className="px-3.5 py-2 font-medium">{tr('Agent')}</th>
            {run.stages.map((s, i) => <th key={s.key} scope="col" className="px-2 py-2 font-medium"><span className="block max-w-[110px] truncate" title={s.title}>{i + 1}. {s.title}</span></th>)}
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => (
            <tr key={a} className={`border-t border-border ${selectedAgent === a ? 'bg-primary/[0.07]' : ''}`}>
              <th scope="row" className="px-3.5 py-1.5 text-left font-normal">
                <button type="button" onClick={() => onSelectAgent(a)} aria-pressed={selectedAgent === a} className="text-text underline-offset-2 hover:underline">{a}</button>
              </th>
              {run.stages.map((s) => {
                const own = tasks.filter((t) => s.taskIds.includes(t.id) && t.assignedAgent === a);
                const assigned = s.agents.includes(a) || own.length > 0;
                const status = own[0]?.status;
                return (
                  <td key={s.key} className="px-2 py-1.5">
                    {assigned ? (
                      <span className="inline-flex items-center gap-1 text-muted">
                        <span aria-hidden className={`inline-block h-2 w-6 rounded-full ${status === 'COMPLETED' ? 'bg-success/70' : status === 'RUNNING' ? 'bg-primary' : status === 'FAILED' ? 'bg-danger/80' : 'border border-border-strong'}`} />
                        <span className="text-[11px]">{status ? tr(STATUS_META[status].label) : tr('assigned')}</span>
                      </span>
                    ) : <span className="sr-only">{tr('not involved')}</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The process template behind the run. The runtime API does not serve it yet: the panel says so. */
export function DefinitionPanel({ run }: { run: WorkflowRun }) {
  const def = useAdapterQuery(`def:${run.workflowId}`, (a) => a.getWorkflowDefinition(run.workflowId));
  return (
    <div>
      <QueryView q={def} label={tr('Loading the workflow definition')}
        gap={<>{tr('The map above is built from the run itself, which the runtime does serve. The template adds stage purposes and expected outputs.')}</>}>
        {(d) => (
          <div className="space-y-3 text-[13px]">
            <p className="text-muted">{d.description}</p>
            <ol className="space-y-2">
              {d.stages.map((s, i) => (
                <li key={s.key} className="grid grid-cols-[22px_1fr] gap-x-2">
                  <span aria-hidden className="font-mono text-[11px] text-faint">{i + 1}</span>
                  <div>
                    <p className="font-medium">{s.title}{s.gate && <span className="ml-1.5 text-xs font-normal text-warning">{tr('human gate')}</span>}</p>
                    {s.purpose && <p className="text-xs text-muted">{s.purpose}</p>}
                    {s.expectedOutputs.length > 0 && <p className="text-xs text-faint">{tr('Produces: {outputs}', { outputs: s.expectedOutputs.join(', ') })}</p>}
                  </div>
                </li>
              ))}
            </ol>
            {d.source && <p className="text-xs text-faint">{tr('Source: {source}', { source: d.source })}</p>}
          </div>
        )}
      </QueryView>
    </div>
  );
}
