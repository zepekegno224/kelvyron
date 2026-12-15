// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useMemo } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowRight, FolderGit2 } from 'lucide-react';
import { pageNavigation, rememberedProject, workspacePath } from '../app/workspace';
import { selectors, useResource } from '../hooks/useResource';
import { useProjects } from '../hooks/useProjects';
import { useProjectNotifications } from '../hooks/useDesktopNotifications';
import { describeError } from '../services/api/errors';
import { Mono } from '../components/shared/Card';
import { PageIntro } from '../components/shared/PageHeader';
import { Resource } from '../components/shared/Resource';
import { StatusBadge } from '../components/shared/StatusBadge';
import { EmptyState, ErrorState, Loading } from '../components/shared/states';
import { relativeTime } from '../utils/format';
import { visibleText } from '../utils/visible';
import type { Project } from '../types/domain';
import { tr, trc } from '../i18n';

const BADGE = 'shrink-0 rounded border px-1 text-[10.5px] font-normal';

/** Most to do first, then the most recently active. */
const order = (x: Project, y: Project) => (y.waiting ?? 0) - (x.waiting ?? 0) || (y.lastActivityAt ?? '').localeCompare(x.lastActivityAt ?? '');

/**
 * "/" with workspaces: every project of the runtime, what waits for a person in each, and a link to
 * its own pages (/p/<id>/). A link is a plain one, so it also opens in a new tab: one tab per project.
 */
export function WorkspacesPage() {
  const projects = useProjects();
  // On the list no project is shown: each can announce what newly waits in it.
  useProjectNotifications(useMemo(() => projects.data?.map((p) => ({ ...p, current: false })), [projects.data]));
  const [params] = useSearchParams();
  const last = rememberedProject();
  return (
    <>
      <PageIntro>{tr('Every project on this runtime. Open one to see its objectives, tasks, runs and approvals: each project has its own address, so two tabs can show two projects. Add a project with')} <Mono>kelvyron init</Mono> {tr('in its folder; hide one with')} <Mono>kelvyron projects forget</Mono> {tr('(nothing is deleted).')}</PageIntro>
      {params.get('lost') === '1' && (
        <p role="status" className="mb-4 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[13px] text-text">{tr('The project you were looking at is no longer known to this runtime. Choose another one.')}</p>
      )}
      <Resource state={projects} label={tr('Loading projects')}>
        {(list) => list.length === 0 ? (
          <EmptyState title={tr('No project yet')}>{trc('verb', 'Run')} <Mono>kelvyron init</Mono> {tr('in a project folder: it appears here.')}</EmptyState>
        ) : (
          <ul aria-label={tr('Projects')} className="grid gap-3 md:grid-cols-2">
            {[...list].sort(order).map((p) => (
              <li key={p.id}>
                <a href={workspacePath(p.id)} data-testid="workspace" aria-label={tr('Open {name}', { name: visibleText(p.name) })}
                  className="group flex h-full flex-col gap-2 rounded-lg border border-border bg-surface p-4 transition-colors hover:border-border-strong hover:bg-surface-2">
                  <span className="flex items-center gap-2">
                    <FolderGit2 aria-hidden className="size-4 shrink-0 text-muted" />
                    <span className="truncate text-[15px] font-semibold text-text">{visibleText(p.name)}</span>
                    {p.id === last && <span className={`${BADGE} border-primary/40 text-primary`}>{tr('last opened')}</span>}
                    {p.served && <span className={`${BADGE} border-border text-faint`}>{tr('served here')}</span>}
                    <ArrowRight aria-hidden className="ml-auto size-4 shrink-0 text-faint transition-colors group-hover:text-text" />
                  </span>
                  <span className="truncate font-mono text-[11.5px] text-faint">{visibleText(p.root)}</span>
                  {p.objective && <span className="line-clamp-2 text-[13px] text-muted">{visibleText(p.objective)}</span>}
                  <span className="mt-auto flex flex-wrap items-center gap-2 pt-1 text-xs text-muted">
                    <StatusBadge status={p.status} />
                    {p.waiting === null ? null : p.waiting > 0
                      ? <span data-testid="waiting" className="rounded bg-warning/15 px-1.5 py-0.5 font-medium text-warning">{tr('{n} waiting for you', { n: p.waiting })}</span>
                      : <span data-testid="waiting">{tr('Nothing waits for you')}</span>}
                    <span className="ml-auto">{p.lastActivityAt ? tr('active {time}', { time: relativeTime(p.lastActivityAt) }) : tr('no activity yet')}</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </Resource>
    </>
  );
}

/**
 * An address without a project (a bookmark or a link from before workspaces): opened in the project
 * last opened in this browser, else the one the server serves, else the only one; otherwise the list.
 */
export function OpenWorkspace() {
  const { pathname, search, hash } = useLocation();
  const projects = useResource(selectors.projects);
  const target = useMemo(() => {
    if (projects.status !== 'success') return null;
    const list = projects.data;
    const last = rememberedProject();
    return list.find((p) => p.id === last) ?? list.find((p) => p.served) ?? (list.length === 1 ? list[0] : null);
  }, [projects.status, projects.data]);
  useEffect(() => { if (target) pageNavigation.replace(`${workspacePath(target.id, pathname)}${search}${hash}`); }, [target, pathname, search, hash]);
  if (projects.status === 'error') {
    if (describeError(projects.error).kind === 'auth') return <Navigate to={`/login?next=${encodeURIComponent(`${pathname}${search}`)}`} replace />;
    return <ErrorState error={projects.error} onRetry={projects.reload} />;
  }
  if (projects.status === 'success' && !target) return <Navigate to="/" replace />;
  return <Loading label={tr('Opening the project')} />;
}
