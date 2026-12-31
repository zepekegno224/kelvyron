// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Loader2, Pause, PlayCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import type { WorkflowRun, WorkflowRunStatus } from '../types/domain';
import { pagedSelectors, usePaged } from '../hooks/usePaged';
import { PageFooter, SearchScope } from '../components/shared/Paging';
import { Card, ProgressBar, Mono } from '../components/shared/Card';
import { DataTable, type Column } from '../components/shared/DataTable';
import { SearchInput, SelectFilter, Toolbar } from '../components/shared/Filters';
import { Resource } from '../components/shared/Resource';
import { StatusBadge } from '../components/shared/StatusBadge';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { validTraceId } from '../components/control/trace';
import { humanize, matches, relativeTime } from '../utils/format';
import { tr, trn } from '../i18n';
import { runtimeText } from '../i18n/runtime';

const STATUSES: WorkflowRunStatus[] = ['PENDING', 'RUNNING', 'BLOCKED', 'COMPLETED', 'FAILED', 'CANCELLED'];
/** Status sort: what needs a look first, finished runs last. */
const STATUS_ORDER: Record<WorkflowRunStatus, number> = { BLOCKED: 0, FAILED: 1, RUNNING: 2, PENDING: 3, CANCELLED: 4, COMPLETED: 5 };
/** Secondary column: shown on very wide screens only (the phone cards and the run page keep it). */
const WIDE_ONLY = 'hidden 2xl:table-cell';

/** Where a run stands, in one line: its blocker first, else the current stage and its step. */
export function runStanding(r: WorkflowRun): { text: string; tone: 'warning' | 'danger' | 'muted' | 'text' } {
  const i = r.stages.findIndex((s) => s.key === r.currentStage);
  const at = i >= 0 ? tr('{stage}, step {n} of {total}', { stage: r.stages[i].title, n: i + 1, total: r.stages.length }) : null;
  if (r.blockers.length) return { text: runtimeText(r.blockers[0]), tone: r.status === 'FAILED' ? 'danger' : 'warning' };
  if (r.status === 'COMPLETED') return { text: trn(r.stages.length, 'Finished, {n} stage', 'Finished, {n} stages'), tone: 'muted' };
  if (r.status === 'FAILED') return { text: at ? tr('Failed at {at}', { at }) : tr('Failed'), tone: 'danger' };
  if (r.status === 'CANCELLED') return { text: at ? tr('Cancelled at {at}', { at }) : tr('Cancelled'), tone: 'muted' };
  if (r.status === 'PENDING') return { text: at ? tr('Not started, {n} stages', { n: r.stages.length }) : tr('Not started'), tone: 'muted' };
  return { text: at ?? tr('No current stage'), tone: at ? 'text' : 'muted' };
}
const TONE = { warning: 'text-warning', danger: 'text-danger', muted: 'text-muted', text: 'text-text' } as const;

/** Small mark next to the status: the run advances by itself (spinning while a chain runs), or its autopilot is paused. */
export function AutopilotMark({ run }: { run: WorkflowRun }) {
  if (run.status === 'COMPLETED' || run.status === 'CANCELLED') return null;
  const running = Boolean(run.chain?.active);
  const ap = run.autopilot;
  if (!running && !ap) return null;
  const label = running ? tr('Autopilot running') : ap?.enabled ? tr('Autopilot on') : tr('Autopilot paused');
  const Icon = running ? Loader2 : ap?.enabled ? PlayCircle : Pause;
  return (
    <span data-testid="autopilot-mark" title={ap?.pausedReason && !ap.enabled ? `${label}: ${ap.pausedReason}` : label}
      className={`inline-flex size-5 items-center justify-center rounded-full ${running || ap?.enabled ? 'text-primary' : 'text-muted'}`}>
      <Icon aria-hidden className={`size-3.5 ${running ? 'motion-safe:animate-spin' : ''}`} />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Table columns, built while rendering so that the headers are in the interface language. */
const runColumns = (): Column<WorkflowRun>[] => [
  {
    key: 'name', header: tr('Workflow run'), sortValue: (r) => r.name,
    render: (r) => (
      <div className="min-w-0 max-w-[13rem] xl:max-w-[20rem]">
        <p className="truncate font-medium" title={r.name}>{r.name}</p>
        <p className="truncate whitespace-nowrap font-mono text-[11.5px] text-faint">{r.id}<span className="mx-1.5 text-border-strong">/</span>{r.projectId}</p>
      </div>
    ),
  },
  { key: 'status', header: tr('Status'), sortValue: (r) => STATUS_ORDER[r.status], render: (r) => <span className="inline-flex items-center gap-1.5"><StatusBadge status={r.status} /><AutopilotMark run={r} /></span>, className: 'w-px whitespace-nowrap' },
  { key: 'progress', header: tr('Progress'), sortValue: (r) => r.progress, render: (r) => <div className="w-24 xl:w-28"><ProgressBar value={r.progress} label={tr('{name} progress', { name: r.name })} /></div>, hideOnMobile: true, className: 'w-px' },
  {
    key: 'stage', header: tr('Where it stands'), sortValue: (r) => r.currentStage ?? '', className: 'w-full',
    // The text sits in an absolute layer: it never widens the table, it takes the room left and truncates.
    render: (r) => { const s = runStanding(r); return <span className="relative block h-5 min-w-[10rem]"><span className={`absolute inset-0 truncate ${TONE[s.tone]}`} title={s.text}>{s.text}</span></span>; },
  },
  {
    key: 'agents', header: tr('Agents'), className: WIDE_ONLY,
    render: (r) => { const a = [...new Set(r.stages.flatMap((s) => s.agents))]; return <span className="block max-w-[14rem] truncate text-xs text-muted" title={a.join(', ')}>{a.join(', ') || tr('none')}</span>; },
  },
  { key: 'updated', header: tr('Updated'), sortValue: (r) => r.updatedAt, render: (r) => <span className="whitespace-nowrap text-muted">{relativeTime(r.updatedAt)}</span>, hideOnMobile: true, align: 'right', className: 'w-px whitespace-nowrap' },
];

/**
 * Workflows: the list of workflow runs (search, status filter, paging). A run opens its full page
 * at /workflows/:runId. The older address /workflows?run=ID leads there too (the id is validated;
 * an invalid one is dropped and the list is shown).
 */
export function WorkflowsPage() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  if (params.has('run')) {
    const id = params.get('run');
    params.delete('run');
    const rest = params.toString();
    return <Navigate to={validTraceId(id) ? `/workflows/${encodeURIComponent(id)}${rest ? `?${rest}` : ''}` : `/workflows${rest ? `?${rest}` : ''}`} replace />;
  }
  return <RunList />;
}

function RunList() {
  // Newest started first, paged; search and status filter run on the loaded runs and say so.
  const runs = usePaged(pagedSelectors.workflows);
  const navigate = useNavigate();
  const columns = useMemo(runColumns, []);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<WorkflowRunStatus | 'ALL'>('ALL');
  const filtered = useMemo(() => runs.items.filter((r) =>
    (status === 'ALL' || r.status === status) && matches(query, r.name, r.id, r.projectId, r.workflowId)), [runs.items, query, status]);
  const filtering = !!query || status !== 'ALL';
  const open = (r: WorkflowRun) => navigate(`/workflows/${encodeURIComponent(r.id)}`);
  // Counts over every run when the runtime reports them, else over the loaded runs (and it says so).
  const exact = !!runs.statusCounts || !runs.hasMore;
  const counts = useMemo<Partial<Record<string, number>>>(() => {
    if (runs.statusCounts) return runs.statusCounts;
    const c: Partial<Record<string, number>> = {};
    for (const r of runs.items) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [runs.items, runs.statusCounts]);
  const summary = [
    counts.RUNNING && tr('{n} running', { n: counts.RUNNING }), counts.BLOCKED && tr('{n} blocked', { n: counts.BLOCKED }), counts.FAILED && tr('{n} failed', { n: counts.FAILED }),
    counts.PENDING && tr('{n} not started', { n: counts.PENDING }), counts.COMPLETED && tr('{n} finished', { n: counts.COMPLETED }), counts.CANCELLED && tr('{n} cancelled', { n: counts.CANCELLED }),
  ].filter(Boolean).join(', ');

  return (
    <>
      <PageIntro>{tr('Workflow runs across projects. Runs are started and cancelled through the runtime (')}<Mono>kelvyron workflow</Mono>{tr('). Open a run to see everything about it: process map, stages, agents, validation, events, template and tasks. Each run page links to the Control center for live supervision.')}</PageIntro>
      <Card bodyClassName="">
        <Toolbar>
          <SearchInput value={query} onChange={setQuery} label={tr('Search workflow runs')} />
          <SelectFilter label={tr('Status')} value={status} onChange={setStatus} options={STATUSES.map((s) => ({ value: s, label: tr(humanize(s)) }))} />
        </Toolbar>
        {runs.status === 'success' && runs.items.length > 0 && (
          <p data-testid="runs-summary" className="border-b border-border px-4 py-2 text-xs text-muted">
            {exact ? '' : `${tr('Among the {n} loaded runs:', { n: runs.items.length })} `}<span className="text-text">{summary}</span>.
          </p>
        )}
        <SearchScope paged={runs} noun={tr('workflow runs')} active={filtering} />
        <Resource state={runs} label={tr('Loading workflow runs')}>
          {(list) => list.length === 0 ? <EmptyState title={tr('No workflow runs')}>{tr('Start a workflow with the CLI to see its process here.')}</EmptyState>
            : filtered.length === 0 ? <EmptyState title={tr('No loaded workflow run matches these filters')} />
            : <DataTable caption={tr('Workflow runs')} rows={filtered} columns={columns} rowKey={(r) => r.id} onRowClick={open} initialSort={{ key: 'updated', dir: 'desc' }} />}
        </Resource>
        <PageFooter paged={runs} noun={tr('workflow runs')} shown={filtering ? filtered.length : undefined} />
      </Card>
    </>
  );
}
