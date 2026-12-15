// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { Network } from 'lucide-react';
import { TASK_STATUSES, type TaskStatus } from '../types/domain';
import { KanbanBoard } from '../components/tasks/KanbanBoard';
import { traceHref, validTraceId } from '../components/control/trace';
import { SelectFilter } from '../components/shared/Filters';
import { dependentCounts, isBlocked } from '../utils/taskGraph';
import { priorityTier } from '../components/tasks/TicketList';
import { attentionFromSummary } from '../utils/attention';
import { selectors, useResource } from '../hooks/useResource';
import { pagedSelectors, usePaged } from '../hooks/usePaged';
import { PageFooter, SearchScope } from '../components/shared/Paging';
import { useSelection } from '../hooks/useSelection';
import { Card, Mono } from '../components/shared/Card';
import { Chip, SearchInput, Toolbar } from '../components/shared/Filters';
import { Resource } from '../components/shared/Resource';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { TicketList } from '../components/tasks/TicketList';
import { N_, tr, trn } from '../i18n';

/** View labels are English (N_), shown with tr(). */
export const VIEWS = [['list', N_('Detailed list')], ['kanban', N_('Kanban')]] as const;
type View = (typeof VIEWS)[number][0];
/** Views that moved to the Dependencies facet of the Control center (current and earlier names). */
const MOVED_VIEWS = new Set(['dependencies', 'graph']);
/** Filter values, the English tier labels of priorityTier (shown with tr()). */
const PRIORITIES = ['High', 'Medium', 'Low'] as const;

import { TicketDetail } from '../components/tasks/TicketDetail';
import { GROUP_ORDER, STATUS_META, ticketKey } from '../components/tasks/ticket';
import { matches } from '../utils/format';

export function TasksPage() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  if (MOVED_VIEWS.has(params.get('view') ?? '')) {
    // Old dependency map address: same selection, focus and depth, on the Control center.
    params.delete('view');
    const open = params.get('id');
    if (validTraceId(open) && !params.has('task')) params.set('task', open);
    params.delete('id');
    params.set('facet', 'dependencies');
    return <Navigate to={`/control?${params.toString()}`} replace />;
  }
  return <TasksBody />;
}

function TasksBody() {
  // First page of up to 500 tasks, for dependency lookups in the ticket drawer.
  const context = useResource(selectors.tasks);
  const runs = useResource(selectors.workflows);
  const approvals = useResource(selectors.approvals);
  const attention = useResource(selectors.attention);
  const activity = useResource(selectors.activity);
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const setQuery = (q: string) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (q) next.set('q', q); else next.delete('q');
    return next;
  }, { replace: true });
  // Tickets opened from inside the drawer (dependencies), so the drawer can go back.
  const [trail, setTrail] = useState<string[]>([]);
  const [selected, select] = useSelection();
  const setParam = (key: string, value: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  });
  const viewParam = params.get('view');
  const view: View = VIEWS.some(([v]) => v === viewParam) ? (viewParam as View) : 'list';
  // Shared with the lifecycle selection (?agent=), so it is validated the same way.
  const agentParam = params.get('agent');
  const agent = validTraceId(agentParam) ? agentParam : null;
  const priorityParam = params.get('priority');
  const priority = PRIORITIES.find((p) => p.toLowerCase() === priorityParam) ?? null;
  const blockedOnly = params.get('blocked') === '1';
  const switchView = (v: View) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (v === 'list') next.delete('view'); else next.set('view', v);
    return next;
  });
  const statusParam = params.get('status');
  const status = (TASK_STATUSES as readonly string[]).includes(statusParam ?? '') ? (statusParam as TaskStatus) : 'ALL';
  const setStatus = (s: TaskStatus | 'ALL') => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (s === 'ALL') next.delete('status'); else next.set('status', s);
    return next;
  });

  // The status filter runs on the server; the search runs on the loaded tasks and says so.
  const tasks = usePaged(pagedSelectors.tasks, { status: status === 'ALL' ? undefined : [status] });
  const all = useMemo(() => {
    const byId = new Map((context.data ?? []).map((t) => [t.id, t]));
    for (const t of tasks.items) byId.set(t.id, t);
    return [...byId.values()];
  }, [context.data, tasks.items]);
  const byId = useMemo(() => new Map(all.map((t) => [t.id, t])), [all]);
  const blocksCount = useMemo(() => dependentCounts(all), [all]);
  const agents = useMemo(() => [...new Set(tasks.items.map((t) => t.assignedAgent).filter((a): a is string => !!a))].sort(), [tasks.items]);
  const searched = useMemo(() => tasks.items.filter((t) =>
    matches(query, t.title, t.id, ticketKey(t.id), t.assignedAgent, t.provider, t.projectId, t.type)), [tasks.items, query]);
  const clientFiltering = !!agent || !!priority || blockedOnly;
  const filtered = useMemo(() => searched.filter((t) => (!agent || t.assignedAgent === agent) && (!priority || priorityTier(t.priority).label === priority)
    && (!blockedOnly || isBlocked(t, byId))), [searched, agent, priority, blockedOnly, byId]);
  // Requests for intervention: the same complete source as Home and the header (GET /attention),
  // plus tasks waiting for a human review (server count).
  // Reviews are counted from the server's REVIEW count just after, not twice.
  const need = attentionFromSummary(attention.data && (() => {
    const reviews = attention.data.work.filter((w) => w.kind === 'review').length;
    return { ...attention.data, work: attention.data.work.filter((w) => w.kind !== 'review'), needsYouTotal: Math.max(0, attention.data.needsYouTotal - reviews) };
  })());
  const inReview = tasks.statusCounts?.REVIEW ?? null;
  // Without a search, chips show the server's complete count per status; with a search, the matches
  // among the loaded tasks (the search scope note says so).
  const counts = tasks.statusCounts;
  const countFor = (s: TaskStatus | 'ALL'): number | null => {
    if (query || clientFiltering) return s === 'ALL' || s === status ? filtered.length : null;
    if (!counts) return null;
    return s === 'ALL' ? Object.values(counts).reduce((a, b) => a + b, 0) : counts[s] ?? 0;
  };
  const current = all.find((t) => t.id === selected) ?? null;

  return (
    <>
      <PageIntro>{tr('Every task as a ticket, grouped by status with what needs attention first. Changes happen in the runtime (')}<Mono>kelvyron task start</Mono>, <Mono>task review</Mono>, <Mono>task cancel</Mono>{tr('); this view is read only.')}</PageIntro>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div role="group" aria-label={tr('View')} className="inline-flex rounded-md border border-border p-0.5">
          {VIEWS.map(([v, label]) => <Chip key={v} active={view === v} onClick={() => switchView(v)}>{tr(label)}</Chip>)}
        </div>
        <Link to={traceHref('dependencies', { task: selected ?? undefined, agent: agent ?? undefined })} className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-primary underline-offset-2 hover:underline">
          <Network aria-hidden className="size-3.5" />{tr('Dependency map in the Control center')}
        </Link>
        {attention.status === 'success' && (
          <p data-testid="intervention-count" className="ml-auto text-xs text-muted">
            <span className={need.count ? 'font-medium text-warning' : ''}>{need.label}</span>
            {inReview !== null && <>, {trn(inReview, '{n} task waiting for a human review', '{n} tasks waiting for a human review')}</>}
          </p>
        )}
      </div>
      <div className="relative -mx-1 mb-3 flex gap-1 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0" role="group" aria-label={tr('Filter by status')}>
        <Chip active={status === 'ALL'} onClick={() => setStatus('ALL')}>{tr('All')}{countFor('ALL') !== null && <> <span className="tabular-nums text-faint">{countFor('ALL')}</span></>}</Chip>
        {GROUP_ORDER.map((s) => (
          <Chip key={s} active={status === s} onClick={() => setStatus(s)}>{tr(STATUS_META[s].label)}{countFor(s) !== null && <> <span className="tabular-nums text-faint">{countFor(s)}</span></>}</Chip>
        ))}
      </div>
      <Card bodyClassName="">
        <Toolbar>
          <SearchInput value={query} onChange={setQuery} label={tr('Search tasks')} placeholder={tr('Search by key, title, agent, type')} />
          <SelectFilter label={tr('Agent')} value={agent ?? 'ALL'} onChange={(v) => setParam('agent', v === 'ALL' ? null : v)} options={agents.map((a) => ({ value: a, label: a }))} />
          <SelectFilter label={tr('Priority')} value={priority ?? 'ALL'} onChange={(v) => setParam('priority', v === 'ALL' ? null : v.toLowerCase())} options={PRIORITIES.map((p) => ({ value: p, label: tr(p) }))} />
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={blockedOnly} onChange={(e) => setParam('blocked', e.target.checked ? '1' : null)} className="accent-[var(--color-primary)]" />
            {tr('Blocked only')}
          </label>
          {(query || clientFiltering) && <p className="ml-auto text-xs text-faint" aria-live="polite">{tr('{n} of {total} loaded match', { n: filtered.length, total: tasks.items.length })}</p>}
        </Toolbar>
        <SearchScope paged={tasks} noun={tr('tasks')} active={!!query || clientFiltering} />
        <Resource state={tasks} label={tr('Loading tasks')}>
          {(list) => list.length === 0 ? (status === 'ALL' ? <EmptyState title={tr('No tasks yet')}>{tr('Create one with')} <code>kelvyron task create</code>.</EmptyState> : <EmptyState title={tr('No task has this status')} />)
            : filtered.length === 0 ? <EmptyState title={tr('No loaded task matches these filters')} />
            : view === 'kanban' ? <KanbanBoard tasks={filtered} approvals={approvals.data ?? []} blocksCount={blocksCount} selected={selected} statuses={status === 'ALL' ? GROUP_ORDER : [status]} onOpen={(id) => { setTrail([]); select(id); }} />
            : <TicketList blocksCount={blocksCount} key={`${status}-${query || clientFiltering ? 'q' : ''}`} collapseFinished={status === 'ALL' && !query && !clientFiltering} tasks={filtered} runs={runs.data ?? []} approvals={approvals.data ?? []} selected={selected} onOpen={(id) => { setTrail([]); select(id); }} />}
        </Resource>
        <PageFooter paged={tasks} noun={tr('tasks')} shown={query || clientFiltering ? filtered.length : undefined} />
      </Card>
      {current && (
        <TicketDetail task={current} all={all} runs={runs.data ?? []} approvals={approvals.data ?? []} events={activity.data ?? []}
          previous={trail.length ? all.find((t) => t.id === trail[trail.length - 1]) ?? null : null}
          onSelect={(id) => { setTrail((t) => [...t, current.id]); select(id); }}
          onBack={() => { const prev = trail[trail.length - 1]; setTrail((t) => t.slice(0, -1)); if (prev) select(prev); }}
          onClose={() => { setTrail([]); select(null); }} />
      )}
    </>
  );
}
