// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState } from 'react';
import { runHref } from '../components/control/trace';
import { useRuntime } from '../app/providers';
import { workspacePath } from '../app/workspace';
import { Link } from 'react-router-dom';
import { PROJECT_TYPES, type OperatingMode, type Project, type ProjectType } from '../types/domain';
import { selectors, useResource } from '../hooks/useResource';
import { useProjects } from '../hooks/useProjects';
import { useSelection } from '../hooks/useSelection';
import { Card, Field, Mono } from '../components/shared/Card';
import { DataTable, type Column } from '../components/shared/DataTable';
import { DetailPanel } from '../components/shared/DetailPanel';
import { SearchInput, SelectFilter, Toolbar } from '../components/shared/Filters';
import { Resource } from '../components/shared/Resource';
import { StatusBadge } from '../components/shared/StatusBadge';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { humanize, matches, percent, relativeTime } from '../utils/format';
import { N_, tr } from '../i18n';

const MODES: OperatingMode[] = ['GENERIC_MODE', 'PROJECT_MODE', 'STARTUP_MODE', 'CUSTOM_MODE'];

const columns: Column<Project>[] = [
  { key: 'name', header: N_('Project'), sortValue: (p) => p.name, render: (p) => (<div><p className="flex items-center gap-1.5 font-medium">{p.name}{p.current && <span className="rounded border border-primary/40 px-1 text-[10.5px] font-normal text-primary">{tr('shown')}</span>}{p.served && <span className="rounded border border-border px-1 text-[10.5px] font-normal text-faint">{tr('served here')}</span>}</p><p className="font-mono text-[11.5px] text-faint">{p.root}</p></div>) },
  { key: 'type', header: N_('Classification'), sortValue: (p) => p.type, render: (p) => <span className="text-muted">{tr(humanize(p.type))}</span>, hideOnMobile: true },
  { key: 'mode', header: N_('Mode'), sortValue: (p) => p.mode, render: (p) => <span className="font-mono text-xs">{p.mode}</span>, hideOnMobile: true },
  { key: 'status', header: N_('Status'), sortValue: (p) => p.status, render: (p) => <StatusBadge status={p.status} /> },
  { key: 'last', header: N_('Last activity'), sortValue: (p) => p.lastActivityAt ?? '', render: (p) => <span className="text-muted">{relativeTime(p.lastActivityAt)}</span>, hideOnMobile: true },
];

export function ProjectsPage() {
  const projects = useProjects();
  const tasks = useResource(selectors.tasks);
  const [query, setQuery] = useState('');
  const [type, setType] = useState<ProjectType | 'ALL'>('ALL');
  const [mode, setMode] = useState<OperatingMode | 'ALL'>('ALL');
  const [selected, select] = useSelection();
  const { workspaces: switchable } = useRuntime();

  const filtered = useMemo(() => (projects.data ?? []).filter((p) =>
    matches(query, p.name, p.id, p.root, p.objective) && (type === 'ALL' || p.type === type) && (mode === 'ALL' || p.mode === mode),
  ), [projects.data, query, type, mode]);
  const current = projects.data?.find((p) => p.id === selected) ?? null;

  return (
    <>
      <PageIntro>{tr('Workspaces registered with the runtime, with their discovery classification and operating mode. The other pages show one project at a time, each at its own address: switch from the header, or open a project here (in a new tab to see two at once). Register new projects with')} <Mono>kelvyron init</Mono>.</PageIntro>
      <div>
        <Card bodyClassName="">
          <Toolbar>
            <SearchInput value={query} onChange={setQuery} label={tr('Search projects')} />
            <SelectFilter label={tr('Type')} value={type} onChange={setType} options={PROJECT_TYPES.map((t) => ({ value: t, label: tr(humanize(t)) }))} />
            <SelectFilter label={tr('Mode')} value={mode} onChange={setMode} options={MODES.map((m) => ({ value: m, label: tr(humanize(m)) }))} />
          </Toolbar>
          <Resource state={projects} label={tr('Loading projects')}>
            {(all) => all.length === 0 ? <EmptyState title={tr('No projects registered')} /> : filtered.length === 0 ? <EmptyState title={tr('No project matches these filters')} /> : (
              <DataTable caption={tr('Projects')} rows={filtered} columns={columns} rowKey={(p) => p.id} onRowClick={(p) => select(p.id)} selectedKey={selected} initialSort={{ key: 'last', dir: 'desc' }} />
            )}
          </Resource>
        </Card>
        {current && (
          <DetailPanel title={current.name} onClose={() => select(null)}>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <Field label={tr('Status')}><StatusBadge status={current.status} /></Field>
              <Field label={tr('Mode')}><span className="font-mono text-xs">{current.mode}</span></Field>
              <Field label={tr('Classification')}>{tr(humanize(current.type))}</Field>
              <Field label={tr('Confidence')}>{current.classificationConfidence == null ? tr('not classified') : percent(current.classificationConfidence)}</Field>
              <div className="col-span-2"><Field label={tr('Workspace')}><span className="font-mono text-xs">{current.root}</span></Field></div>
              <div className="col-span-2"><Field label={tr('Objective')}>{current.objective ?? tr('none set')}</Field></div>
              <Field label={tr('Active workflow')}>{current.activeWorkflowRun ? <Link className="text-primary hover:underline" to={runHref(current.activeWorkflowRun)}>{current.activeWorkflowRun}</Link> : tr('none')}</Field>
              <Field label={tr('Last activity')}>{relativeTime(current.lastActivityAt)}</Field>
            </dl>
            {/* Multi-project: another project of this runtime is opened to see its tasks and runs. */}
            {switchable && !current.current ? (
              <div className="space-y-2">
                <p className="text-[13px] text-muted">{tr('The pages show one project at a time. Open this one to see its objectives, tasks, runs and approvals.')}</p>
                <a href={workspacePath(current.id)} data-testid="open-project"
                  className="inline-flex h-8 items-center rounded-md bg-primary-strong px-3 text-[13px] font-medium text-on-primary">{tr('Show this project')}</a>
              </div>
            ) : (
            <div>
              <p className="mb-1.5 text-xs font-medium text-faint">{tr('Tasks')}</p>
              {tasks.status === 'success' ? (
                <ul className="space-y-1 text-[13px]">
                  {tasks.data.filter((t) => t.projectId === current.id).map((t) => (
                    <li key={t.id} className="flex items-center justify-between gap-2"><Link to={`/tasks?id=${encodeURIComponent(t.id)}`} className="truncate text-primary hover:underline">{t.title}</Link><StatusBadge status={t.status} /></li>
                  ))}
                  {tasks.data.every((t) => t.projectId !== current.id) && <li className="text-muted">{tr('No tasks.')}</li>}
                </ul>
              ) : <p className="text-[13px] text-muted">{tasks.status === 'loading' ? tr('Loading tasks...') : tr('Tasks unavailable.')}</p>}
            </div>
            )}
          </DetailPanel>
        )}
      </div>
    </>
  );
}
