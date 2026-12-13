import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Agent, AgentStatus } from '../types/domain';
import { selectors, useResource } from '../hooks/useResource';
import { useSelection } from '../hooks/useSelection';
import { Card, Field, Mono } from '../components/shared/Card';
import { DataTable, type Column } from '../components/shared/DataTable';
import { DetailPanel } from '../components/shared/DetailPanel';
import { SearchInput, SelectFilter, Toolbar } from '../components/shared/Filters';
import { Resource } from '../components/shared/Resource';
import { StatusBadge } from '../components/shared/StatusBadge';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { humanize, matches, relativeTime } from '../utils/format';
import { traceHref } from '../components/control/trace';

const STATUS_ORDER: Record<AgentStatus, number> = { ACTIVE: 0, IDLE: 1, INACTIVE: 2 };

const columns: Column<Agent>[] = [
  { key: 'name', header: 'Agent', sortValue: (a) => a.name, render: (a) => (<div><p className="font-medium">{a.name}</p><p className="font-mono text-[11.5px] text-faint">{a.id}</p></div>) },
  { key: 'domain', header: 'Domain', sortValue: (a) => a.domain, render: (a) => <span className="text-muted">{a.domain}</span>, hideOnMobile: true },
  { key: 'status', header: 'Status', sortValue: (a) => STATUS_ORDER[a.status], render: (a) => <StatusBadge status={a.status} /> },
  { key: 'load', header: 'Workload', sortValue: (a) => a.assignedTaskIds.length, render: (a) => <span className="tabular-nums">{a.assignedTaskIds.length} task{a.assignedTaskIds.length === 1 ? '' : 's'}</span>, align: 'right' },
  { key: 'provider', header: 'Execution provider', sortValue: (a) => a.provider ?? '', render: (a) => <span className="text-muted">{a.provider ?? 'none'}</span>, hideOnMobile: true },
];

export function AgentsPage() {
  const agents = useResource(selectors.agents);
  const tasks = useResource(selectors.tasks);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<AgentStatus | 'ALL'>('ALL');
  const [domain, setDomain] = useState<string>('ALL');
  const [selected, select] = useSelection();
  const domains = [...new Set((agents.data ?? []).map((a) => a.domain))].sort();
  const filtered = useMemo(() => (agents.data ?? []).filter((a) =>
    (status === 'ALL' || a.status === status) && (domain === 'ALL' || a.domain === domain) && matches(query, a.name, a.id, a.mission)), [agents.data, status, domain, query]);
  const current = agents.data?.find((a) => a.id === selected) ?? null;
  const taskTitle = (id: string) => tasks.data?.find((t) => t.id === id)?.title ?? id;

  return (
    <>
      <PageIntro>Agent contracts known to the runtime. An agent is ACTIVE only while one of its tasks is running. Activate or deactivate agents with <Mono>bootstrap agent activate</Mono>. Open an agent to follow its executions.</PageIntro>
      <div>
        <Card bodyClassName="">
          <Toolbar>
            <SearchInput value={query} onChange={setQuery} label="Search agents" />
            <SelectFilter label="Status" value={status} onChange={setStatus} options={(['ACTIVE', 'IDLE', 'INACTIVE'] as const).map((s) => ({ value: s, label: humanize(s) }))} />
            <SelectFilter label="Domain" value={domain} onChange={setDomain} options={domains.map((d) => ({ value: d, label: d }))} />
          </Toolbar>
          <Resource state={agents} label="Loading agents">
            {(list) => list.length === 0 ? <EmptyState title="No agents defined" />
              : filtered.length === 0 ? <EmptyState title="No agent matches these filters" />
              : <DataTable caption="Agents" rows={filtered} columns={columns} rowKey={(a) => a.id} onRowClick={(a) => select(a.id)} selectedKey={selected} initialSort={{ key: 'status', dir: 'asc' }} />}
          </Resource>
        </Card>
        {current && (
          <DetailPanel title={current.name} onClose={() => select(null)}>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <Field label="Status"><StatusBadge status={current.status} /></Field>
              <Field label="Domain">{current.domain}</Field>
              <Field label="Execution provider">{current.provider ?? 'none'}</Field>
              <Field label="Workload">{current.assignedTaskIds.length} assigned</Field>
            </dl>
            <p><Link to={traceHref('execution', { agent: current.id })} className="inline-flex h-8 items-center rounded-md border border-border-strong bg-surface-2 px-3 text-[13px] font-medium text-text transition-colors hover:bg-surface-3">Follow its executions</Link></p>
            <Field label="Mission">{current.mission}</Field>
            <div>
              <p className="mb-1.5 text-xs font-medium text-faint">Capabilities</p>
              <div className="flex flex-wrap gap-1">{current.requiredCapabilities.map((c) => <span key={c} className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-xs">{c}</span>)}</div>
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-faint">Assigned tasks</p>
              {current.assignedTaskIds.length ? <ul className="space-y-1 text-[13px]">{current.assignedTaskIds.map((id) => <li key={id}><Link to={`/tasks?id=${encodeURIComponent(id)}`} className="text-primary hover:underline">{taskTitle(id)}</Link></li>)}</ul> : <p className="text-[13px] text-muted">None.</p>}
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-faint">Recent results</p>
              {current.recentResults.length ? (
                <ul className="space-y-1 text-[13px]">{current.recentResults.map((r) => (
                  <li key={r.taskId} className="flex items-center justify-between gap-2"><Link to={`/tasks?id=${encodeURIComponent(r.taskId)}`} className="truncate text-primary hover:underline">{taskTitle(r.taskId)}</Link><span className="flex items-center gap-1.5 text-xs text-faint">{relativeTime(r.at)}<StatusBadge status={r.status} /></span></li>
                ))}</ul>
              ) : <p className="text-[13px] text-muted">None.</p>}
            </div>
          </DetailPanel>
        )}
      </div>
    </>
  );
}
