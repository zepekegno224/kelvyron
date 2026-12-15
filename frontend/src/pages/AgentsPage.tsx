// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Agent, AgentStatus, Task, TaskStatus } from '../types/domain';
import { STATUS_META } from '../components/tasks/ticket';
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
import { matches, relativeTime } from '../utils/format';
import { traceHref } from '../components/control/trace';
import { N_, tr } from '../i18n';

const STATUS_ORDER: Record<AgentStatus, number> = { ACTIVE: 0, IDLE: 1, INACTIVE: 2 };
const STATUS_LABEL: Record<AgentStatus, string> = { ACTIVE: N_('Active'), IDLE: N_('Idle'), INACTIVE: N_('Inactive') };
/** Which assigned task describes an agent's work best: what runs now, then what waits on someone. */
const WORK_ORDER: TaskStatus[] = ['RUNNING', 'REVIEW', 'BLOCKED', 'READY', 'DRAFT', 'FAILED', 'COMPLETED', 'CANCELLED'];

/** The agent's assigned work in one line: its most relevant task, then how many more. */
export function leadTask(agent: Agent, byId: Map<string, Task>): Task | null {
  const own = agent.assignedTaskIds.map((id) => byId.get(id)).filter((t): t is Task => !!t);
  return own.sort((a, b) => WORK_ORDER.indexOf(a.status) - WORK_ORDER.indexOf(b.status))[0] ?? null;
}

function Work({ agent, byId }: { agent: Agent; byId: Map<string, Task> }) {
  const n = agent.assignedTaskIds.length;
  if (!n) return <span className="whitespace-nowrap text-faint">{tr('No task')}</span>;
  const t = leadTask(agent, byId);
  const meta = t ? STATUS_META[t.status] : null;
  const Icon = meta?.icon;
  return (
    <span className="flex min-w-0 max-w-[24rem] items-center gap-1.5 md:min-w-[11rem]" title={t ? `${tr(meta!.label)}: ${t.title}` : undefined}>
      {Icon && <Icon aria-hidden className={`size-3.5 shrink-0 ${meta!.tone}`} />}
      {meta && <span className="sr-only">{tr(meta.label)}: </span>}
      <span className="min-w-0 truncate">{t?.title ?? agent.assignedTaskIds[0]}</span>
      {n > 1 && <span className="shrink-0 whitespace-nowrap text-xs text-faint">{tr('+{n} more', { n: n - 1 })}</span>}
    </span>
  );
}

/** Secondary columns: shown from xl only (the stacked phone cards and the detail panel keep them). */
const WIDE_ONLY = 'hidden w-px whitespace-nowrap xl:table-cell';

function columns(byId: Map<string, Task>): Column<Agent>[] {
  return [
    {
      key: 'name', header: tr('Agent'), sortValue: (a) => a.name,
      render: (a) => (
        <div className="min-w-0">
          <p className="flex min-w-0 items-baseline gap-2"><span className={`shrink-0 font-medium ${a.status === 'INACTIVE' ? 'text-muted' : ''}`}>{a.name}</span><span className="truncate font-mono text-[11.5px] text-faint">{a.id}</span></p>
          {a.mission && <p className="max-w-[48ch] truncate text-xs text-muted" title={a.mission}>{a.mission}</p>}
        </div>
      ),
    },
    { key: 'status', header: tr('Status'), sortValue: (a) => STATUS_ORDER[a.status] * 1000 - a.assignedTaskIds.length, render: (a) => <StatusBadge status={a.status} />, className: 'w-px whitespace-nowrap' },
    { key: 'load', header: tr('Assigned work'), sortValue: (a) => a.assignedTaskIds.length, render: (a) => <Work agent={a} byId={byId} />, className: 'w-[30%]' },
    { key: 'domain', header: tr('Domain'), sortValue: (a) => a.domain, render: (a) => <span className="text-muted">{a.domain}</span>, className: WIDE_ONLY },
    { key: 'provider', header: tr('Provider'), sortValue: (a) => a.provider ?? '', render: (a) => (a.provider ? <span className="text-muted">{a.provider}</span> : <span className="text-faint">{tr('none')}</span>), className: WIDE_ONLY },
  ];
}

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
  const byId = useMemo(() => new Map((tasks.data ?? []).map((t) => [t.id, t])), [tasks.data]);
  const cols = useMemo(() => columns(byId), [byId]);
  const taskTitle = (id: string) => byId.get(id)?.title ?? id;
  const counts = useMemo(() => {
    const c: Record<AgentStatus, number> = { ACTIVE: 0, IDLE: 0, INACTIVE: 0 };
    for (const a of agents.data ?? []) c[a.status] += 1;
    return c;
  }, [agents.data]);

  return (
    <>
      <PageIntro>{tr('Agent contracts known to the runtime. An agent is ACTIVE only while one of its tasks is running. Activate or deactivate agents with')} <Mono>kelvyron agent activate</Mono>{tr('. Open an agent to follow its executions.')}</PageIntro>
      <div>
        <Card bodyClassName="">
          <Toolbar>
            <SearchInput value={query} onChange={setQuery} label={tr('Search agents')} />
            <SelectFilter label={tr('Status')} value={status} onChange={setStatus} options={(['ACTIVE', 'IDLE', 'INACTIVE'] as const).map((s) => ({ value: s, label: `${tr(STATUS_LABEL[s])} (${counts[s]})` }))} />
            <SelectFilter label={tr('Domain')} value={domain} onChange={setDomain} options={domains.map((d) => ({ value: d, label: d }))} />
          </Toolbar>
          {agents.status === 'success' && agents.data.length > 0 && (
            <p data-testid="agents-summary" className="border-b border-border px-4 py-2 text-xs text-muted">
              <span className="text-text">{tr('{n} working now', { n: counts.ACTIVE })}</span>{tr(', {idle} idle, {inactive} inactive.', { idle: counts.IDLE, inactive: counts.INACTIVE })}
            </p>
          )}
          <Resource state={agents} label={tr('Loading agents')}>
            {(list) => list.length === 0 ? <EmptyState title={tr('No agents defined')} />
              : filtered.length === 0 ? <EmptyState title={tr('No agent matches these filters')} />
              : <DataTable caption={tr('Agents')} rows={filtered} columns={cols} rowKey={(a) => a.id} onRowClick={(a) => select(a.id)} selectedKey={selected} initialSort={{ key: 'status', dir: 'asc' }} />}
          </Resource>
        </Card>
        {current && (
          <DetailPanel title={current.name} onClose={() => select(null)}>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <Field label={tr('Status')}><StatusBadge status={current.status} /></Field>
              <Field label={tr('Domain')}>{current.domain}</Field>
              <Field label={tr('Execution provider')}>{current.provider ?? tr('none')}</Field>
              <Field label={tr('Workload')}>{tr('{n} assigned', { n: current.assignedTaskIds.length })}</Field>
            </dl>
            <p><Link to={traceHref('execution', { agent: current.id })} className="inline-flex h-8 items-center rounded-md border border-border-strong bg-surface-2 px-3 text-[13px] font-medium text-text transition-colors hover:bg-surface-3">{tr('Follow its executions')}</Link></p>
            <Field label={tr('Mission')}>{current.mission}</Field>
            <div>
              <p className="mb-1.5 text-xs font-medium text-faint">{tr('Capabilities')}</p>
              <div className="flex flex-wrap gap-1">{current.requiredCapabilities.map((c) => <span key={c} className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-xs">{c}</span>)}</div>
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-faint">{tr('Assigned tasks')}</p>
              {current.assignedTaskIds.length ? <ul className="space-y-1 text-[13px]">{current.assignedTaskIds.map((id) => {
                const t = byId.get(id); const meta = t ? STATUS_META[t.status] : null; const Icon = meta?.icon;
                return (
                  <li key={id} className="flex min-w-0 items-center gap-1.5">
                    {Icon && <Icon aria-hidden className={`size-3.5 shrink-0 ${meta!.tone}`} />}
                    <Link to={`/tasks?id=${encodeURIComponent(id)}`} className="min-w-0 truncate text-primary hover:underline">{taskTitle(id)}</Link>
                    {meta && <span className="ml-auto shrink-0 text-xs text-faint">{tr(meta.label)}</span>}
                  </li>
                );
              })}</ul> : <p className="text-[13px] text-muted">{tr('None.')}</p>}
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-faint">{tr('Recent results')}</p>
              {current.recentResults.length ? (
                <ul className="space-y-1 text-[13px]">{current.recentResults.map((r) => (
                  <li key={r.taskId} className="flex items-center justify-between gap-2"><Link to={`/tasks?id=${encodeURIComponent(r.taskId)}`} className="truncate text-primary hover:underline">{taskTitle(r.taskId)}</Link><span className="flex items-center gap-1.5 text-xs text-faint">{relativeTime(r.at)}<StatusBadge status={r.status} /></span></li>
                ))}</ul>
              ) : <p className="text-[13px] text-muted">{tr('None.')}</p>}
            </div>
          </DetailPanel>
        )}
      </div>
    </>
  );
}
