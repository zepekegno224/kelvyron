// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState } from 'react';
import { Lock } from 'lucide-react';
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
import type { EventCategory, Severity, Task, TaskStatus, WorkflowRun } from '../../types/domain';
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
          <SelectFilter label={tr('Category')} value={category} onChange={setCategory} options={EVENT_CATEGORIES.map((c) => ({ value: c, label: tr(humanize(c)) }))} />
          <SelectFilter label={tr('Severity')} value={severity} onChange={setSeverity} options={SEVERITIES.map((s) => ({ value: s, label: tr(humanize(s)) }))} />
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
/** Pill colours of a task status in the agent matrix. */
const CELL_TONE: Record<TaskStatus, string> = {
  COMPLETED: 'border-success/25 bg-success/10 text-success',
  RUNNING: 'border-primary/30 bg-primary/10 text-primary',
  FAILED: 'border-danger/30 bg-danger/10 text-danger',
  BLOCKED: 'border-warning/30 bg-warning/10 text-warning',
  REVIEW: 'border-warning/30 bg-warning/10 text-warning',
  READY: 'border-border-strong bg-surface-2 text-muted',
  DRAFT: 'border-border bg-surface-2 text-faint',
  CANCELLED: 'border-border bg-surface-2 text-faint',
};

/** The status that speaks for several tasks of one agent in one stage: what needs attention first. */
function cellStatus(own: Task[]): TaskStatus | undefined {
  const order: TaskStatus[] = ['FAILED', 'RUNNING', 'REVIEW', 'BLOCKED', 'READY', 'DRAFT', 'COMPLETED', 'CANCELLED'];
  return order.find((s) => own.some((t) => t.status === s));
}

function AgentInitials({ name }: { name: string }) {
  const letters = name.split(/[-_\s.]+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
  return <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-3 text-[10.5px] font-semibold text-muted">{letters || '?'}</span>;
}

/**
 * Who works on which stage of a run. One row per agent (with how many of its tasks are done), one
 * column per stage (the current stage is highlighted). A cell shows the status of the agent's work
 * in that stage; a decision step without an assigned agent is one merged cell that says who decides:
 * the agents under a mandate (`agentGates`), the person otherwise.
 */
export function AgentMatrix({ run, tasks, agentGates, selectedAgent, onSelectAgent }: { run: WorkflowRun; tasks: Task[]; agentGates?: ReadonlySet<string>; selectedAgent: string | null; onSelectAgent: (id: string) => void }) {
  const agents = [...new Set([...run.stages.flatMap((s) => s.agents), ...tasks.map((t) => t.assignedAgent).filter((a): a is string => !!a)])];
  if (!agents.length) return <p className="text-[13px] text-muted">{tr('No agent assigned in this run.')}</p>;
  const ownTasks = (s: WorkflowRun['stages'][number], a: string) => tasks.filter((t) => s.taskIds.includes(t.id) && t.assignedAgent === a);
  const decisionOnly = (s: WorkflowRun['stages'][number]) => !!s.gate && agents.every((a) => !s.agents.includes(a) && !ownTasks(s, a).length);
  const currentCol = (s: WorkflowRun['stages'][number]) => (s.key === run.currentStage ? 'bg-primary/[0.045]' : '');
  // relative: the screen-reader labels (sr-only, absolutely positioned) stay inside the scroll area
  // instead of widening the whole page when the table is wider than its card.
  return (
    <div className="scroll-thin relative overflow-x-auto">
      <table className="w-full min-w-[640px] border-separate border-spacing-0 text-[12.5px]">
        <caption className="sr-only">{tr('Agent assignments per stage of {name}', { name: run.name })}</caption>
        <thead>
          <tr className="text-left align-bottom text-[11.5px] text-faint">
            <th scope="col" className="sticky left-0 z-10 min-w-[180px] border-b border-border bg-surface px-3 pb-2 font-medium">{tr('Agent')}</th>
            {run.stages.map((s, i) => {
              const current = s.key === run.currentStage;
              return (
                <th key={s.key} scope="col" aria-current={current ? 'step' : undefined}
                  className={`min-w-[112px] border-b px-2 pb-2 pt-2 font-medium ${current ? 'rounded-t-md border-primary bg-primary/[0.045] text-text' : 'border-border'}`}>
                  <span className="flex items-start gap-1.5">
                    <span aria-hidden className={`mt-px grid size-[18px] shrink-0 place-items-center rounded-full font-mono text-[10px] ${s.status === 'COMPLETED' ? 'bg-success/15 text-success' : current ? 'bg-primary text-on-primary' : 'bg-surface-3 text-muted'}`}>{i + 1}</span>
                    <span className="min-w-0">
                      <span className="line-clamp-2 leading-snug" title={s.title}>{s.title}</span>
                      {current && <span className="block text-[10.5px] font-normal text-primary">{tr('current stage')}</span>}
                      {s.gate && !current && <span className="flex items-center gap-1 text-[10.5px] font-normal text-warning"><Lock aria-hidden className="size-3" />{agentGates?.has(s.key) ? tr('decision of the agents') : tr('human decision')}</span>}
                    </span>
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {agents.map((a, row) => {
            const mine = tasks.filter((t) => t.assignedAgent === a && run.stages.some((s) => s.taskIds.includes(t.id)));
            const done = mine.filter((t) => t.status === 'COMPLETED').length;
            const selected = selectedAgent === a;
            const last = row === agents.length - 1;
            const line = last ? '' : 'border-b border-border';
            return (
              <tr key={a} className={selected ? 'bg-primary/[0.07]' : ''}>
                <th scope="row" className={`sticky left-0 z-10 px-3 py-2.5 text-left font-normal ${line} ${selected ? 'bg-[color-mix(in_oklab,var(--color-primary)_7%,var(--color-surface))]' : 'bg-surface'}`}>
                  <span className="flex items-center gap-2.5">
                    <AgentInitials name={a} />
                    <span className="min-w-0">
                      <button type="button" onClick={() => onSelectAgent(a)} aria-pressed={selected}
                        className="block max-w-[200px] truncate font-mono text-[12.5px] font-medium text-text underline-offset-2 hover:text-primary hover:underline">{a}</button>
                      <span className="block whitespace-nowrap text-[11px] text-faint">
                        {mine.length ? <>{tr(mine.length === 1 ? '{n} task' : '{n} tasks', { n: mine.length })}<span aria-hidden> · </span><span className="sr-only">, </span>{tr('{done} done', { done })}</> : tr('assigned')}
                      </span>
                    </span>
                  </span>
                </th>
                {run.stages.map((s) => {
                  if (decisionOnly(s)) {
                    if (row) return null;
                    return (
                      <td key={s.key} rowSpan={agents.length} className="p-1.5 align-middle">
                        <span className="flex flex-col items-center justify-center gap-1 rounded-md border border-dashed border-warning/40 bg-[repeating-linear-gradient(135deg,transparent_0_6px,color-mix(in_oklab,var(--color-warning)_7%,transparent)_6px_12px)] px-2 text-center text-[11px] text-warning"
                          style={{ minHeight: `${agents.length * 52}px` }}>
                          <Lock aria-hidden className="size-3.5" />
                          {agentGates?.has(s.key)
                            ? (s.status === 'COMPLETED' ? tr('Decided by the agents') : tr('The agents decide'))
                            : (s.status === 'COMPLETED' ? tr('Decided by a person') : tr('A person decides'))}
                        </span>
                      </td>
                    );
                  }
                  const own = ownTasks(s, a);
                  const assigned = s.agents.includes(a) || own.length > 0;
                  const status = cellStatus(own);
                  const Icon = status ? STATUS_META[status].icon : null;
                  return (
                    <td key={s.key} className={`px-2 py-2.5 ${line} ${currentCol(s)}`}>
                      {assigned ? (
                        <span title={own.map((t) => t.title).join('\n') || undefined}
                          className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${status ? CELL_TONE[status] : 'border-dashed border-border-strong text-muted'}`}>
                          {Icon && <Icon aria-hidden className="size-3 shrink-0" strokeWidth={2.25} />}
                          <span className="truncate">{status ? tr(STATUS_META[status].label) : tr('assigned')}</span>
                          {own.length > 1 && <span className="tabular-nums opacity-75">×{own.length}</span>}
                        </span>
                      ) : (
                        <><span aria-hidden className="ml-2 inline-block size-1 rounded-full bg-border-strong" /><span className="sr-only">{tr('not involved')}</span></>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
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
                    <p className="font-medium">{s.title}{s.gate && <span className="ml-1.5 text-xs font-normal text-warning">{tr('decision step')}</span>}</p>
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
