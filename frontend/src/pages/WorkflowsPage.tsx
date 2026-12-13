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

const STATUSES: WorkflowRunStatus[] = ['PENDING', 'RUNNING', 'BLOCKED', 'COMPLETED', 'FAILED', 'CANCELLED'];

const columns: Column<WorkflowRun>[] = [
  { key: 'name', header: 'Workflow run', sortValue: (r) => r.name, render: (r) => (<div><p className="font-medium">{r.name}</p><p className="font-mono text-[11.5px] text-faint">{r.id}<span className="mx-1.5 text-border-strong">/</span>{r.projectId}</p></div>) },
  { key: 'status', header: 'Status', sortValue: (r) => r.status, render: (r) => <StatusBadge status={r.status} /> },
  { key: 'progress', header: 'Progress', sortValue: (r) => r.progress, render: (r) => <div className="w-32"><ProgressBar value={r.progress} label={`${r.name} progress`} /></div>, hideOnMobile: true },
  { key: 'stage', header: 'Current stage', sortValue: (r) => r.currentStage ?? '', render: (r) => <span className="font-mono text-[12px] text-muted">{r.currentStage ?? 'none'}</span>, hideOnMobile: true },
  { key: 'agents', header: 'Agents', render: (r) => <span className="text-xs text-muted">{[...new Set(r.stages.flatMap((s) => s.agents))].join(', ') || 'none'}</span>, hideOnMobile: true },
  { key: 'updated', header: 'Updated', sortValue: (r) => r.updatedAt, render: (r) => <span className="whitespace-nowrap text-muted">{relativeTime(r.updatedAt)}</span>, hideOnMobile: true, align: 'right' },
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
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<WorkflowRunStatus | 'ALL'>('ALL');
  const filtered = useMemo(() => runs.items.filter((r) =>
    (status === 'ALL' || r.status === status) && matches(query, r.name, r.id, r.projectId, r.workflowId)), [runs.items, query, status]);
  const filtering = !!query || status !== 'ALL';
  const open = (r: WorkflowRun) => navigate(`/workflows/${encodeURIComponent(r.id)}`);

  return (
    <>
      <PageIntro>Workflow runs across projects. Runs are started and cancelled through the runtime (<Mono>bootstrap workflow</Mono>). Open a run to see everything about it: process map, stages, agents, validation, events, template and tasks. Each run page links to the Control center for live supervision.</PageIntro>
      <Card bodyClassName="">
        <Toolbar>
          <SearchInput value={query} onChange={setQuery} label="Search workflow runs" />
          <SelectFilter label="Status" value={status} onChange={setStatus} options={STATUSES.map((s) => ({ value: s, label: humanize(s) }))} />
        </Toolbar>
        <SearchScope paged={runs} noun="workflow runs" active={filtering} />
        <Resource state={runs} label="Loading workflow runs">
          {(list) => list.length === 0 ? <EmptyState title="No workflow runs">Start a workflow with the CLI to see its process here.</EmptyState>
            : filtered.length === 0 ? <EmptyState title="No loaded workflow run matches these filters" />
            : <DataTable caption="Workflow runs" rows={filtered} columns={columns} rowKey={(r) => r.id} onRowClick={open} initialSort={{ key: 'updated', dir: 'desc' }} />}
        </Resource>
        <PageFooter paged={runs} noun="workflow runs" shown={filtering ? filtered.length : undefined} />
      </Card>
    </>
  );
}
