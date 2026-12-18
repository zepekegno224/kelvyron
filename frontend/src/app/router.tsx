// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { lazy, useEffect, type ComponentType } from 'react';
import { Navigate, useLocation, useSearchParams, type RouteObject } from 'react-router-dom';
import { useRuntime } from './providers';
import { PROJECT_ID_RE, pageNavigation, workspacePath } from './workspace';
import { AppShell } from '../components/layout/AppShell';
import { HomePage } from '../pages/HomePage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { LoginPage, safeNext } from '../pages/LoginPage';
import { Loading } from '../components/shared/states';
import { RouteErrorBoundary } from '../components/shared/ErrorBoundary';
import { RootShell } from '../components/layout/RootShell';
import { OpenWorkspace, WorkspacesPage } from '../pages/WorkspacesPage';
import { N_, tr } from '../i18n';

// The pages are loaded when first opened (their own files): the first load stays small.
const page = <K extends string>(load: () => Promise<Record<K, ComponentType<any>>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));
const WorkflowsPage = page(() => import('../pages/WorkflowsPage'), 'WorkflowsPage');
const WorkflowDetailPage = page(() => import('../pages/WorkflowDetailPage'), 'WorkflowDetailPage');
const AgentsPage = page(() => import('../pages/AgentsPage'), 'AgentsPage');
const TasksPage = page(() => import('../pages/TasksPage'), 'TasksPage');
const ControlCenterPage = page(() => import('../pages/ControlCenterPage'), 'ControlCenterPage');
const ApprovalsPage = page(() => import('../pages/ApprovalsPage'), 'ApprovalsPage');
const ProvidersPage = page(() => import('../pages/ProvidersPage'), 'ProvidersPage');
const SecurityPage = page(() => import('../pages/SecurityPage'), 'SecurityPage');
const ActivityPage = page(() => import('../pages/ActivityPage'), 'ActivityPage');
const SettingsPage = page(() => import('../pages/SettingsPage'), 'SettingsPage');
const MissionConsolePage = page(() => import('../pages/MissionConsolePage'), 'MissionConsolePage');
const UsagePage = page(() => import('../pages/UsagePage'), 'UsagePage');
const AuditPage = page(() => import('../pages/AuditPage'), 'AuditPage');
const DecisionsPage = page(() => import('../pages/DecisionsPage'), 'DecisionsPage');
const PoliciesPage = page(() => import('../pages/PoliciesPage'), 'PoliciesPage');
const ObjectivePage = page(() => import('../pages/ObjectivePage'), 'ObjectivePage');
const ObjectivesPage = page(() => import('../pages/ObjectivePage'), 'ObjectivesPage');

/**
 * Redirect for an address that moved: same query parameters (and hash), plus `set` (for example
 * a Control center facet). Each page still validates every parameter it reads.
 */
export function Moved({ to, set }: { to: string; set?: Record<string, string> }) {
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  for (const [k, v] of Object.entries(set ?? {})) params.set(k, v);
  const s = params.toString();
  return <Navigate to={`${to}${s ? `?${s}` : ''}${hash}`} replace />;
}

/**
 * The former Projects page. With workspaces, the list of projects is "/" outside any project (and
 * the project menu of the header): an old link opens it, or the project it named (?id=). In demo
 * mode it leads to the home page.
 */
function ProjectsMoved() {
  const { workspaces } = useRuntime();
  const { search } = useLocation();
  const id = new URLSearchParams(search).get('id');
  useEffect(() => {
    if (workspaces) pageNavigation.replace(id && PROJECT_ID_RE.test(id) ? workspacePath(id) : '/');
  }, [workspaces, id]);
  return workspaces ? null : <Navigate to="/" replace />;
}

/** Old addresses and where they now lead. Kept so bookmarks and shared links still work. */
export const REDIRECTS: { from: string; to: string; set?: Record<string, string> }[] = [
  { from: 'brief', to: '/' },
  { from: 'overview', to: '/' },
  { from: 'console', to: '/' },
  { from: 'control/workflows', to: '/control', set: { facet: 'process' } },
  { from: 'control/dependencies', to: '/control', set: { facet: 'dependencies' } },
  { from: 'control/executions', to: '/control', set: { facet: 'execution' } },
  { from: 'control/deliverables', to: '/control', set: { facet: 'deliverables' } },
  { from: 'executions', to: '/control', set: { facet: 'execution' } },
  { from: 'deliverables', to: '/control', set: { facet: 'deliverables' } },
];

export const routes: RouteObject[] = [
  {
    element: <AppShell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'objectives', element: <ObjectivesPage /> },
      { path: 'objectives/:runId', element: <RouteErrorBoundary label={N_('Objective')}><ObjectivePage /></RouteErrorBoundary> },
      { path: 'control', element: <RouteErrorBoundary label={N_('Control center')}><ControlCenterPage /></RouteErrorBoundary> },
      { path: 'projects', element: <ProjectsMoved /> },
      { path: 'workflows', element: <WorkflowsPage /> },
      { path: 'workflows/:runId', element: <WorkflowDetailPage /> },
      { path: 'tasks', element: <TasksPage /> },
      { path: 'agents', element: <AgentsPage /> },
      { path: 'approvals', element: <ApprovalsPage /> },
      { path: 'providers', element: <ProvidersPage /> },
      { path: 'security', element: <SecurityPage /> },
      { path: 'activity', element: <ActivityPage /> },
      { path: 'audit', element: <AuditPage /> },
      { path: 'decisions', element: <DecisionsPage /> },
      { path: 'policies', element: <PoliciesPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: 'usage', element: <UsagePage /> },
      { path: 'login', element: <ProjectLogin /> },
      { path: 'missions/:missionId', element: <RouteErrorBoundary label={N_('Mission')}><MissionConsolePage /></RouteErrorBoundary> },
      ...REDIRECTS.map(({ from, to, set }) => ({ path: from, element: <Moved to={to} set={set} /> })),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

/**
 * Sign-in from a project page (an expired session, the Sign in link, signing out). With workspaces
 * the sign-in page is the server's, "/login" outside any project (no project navigation, nothing of
 * the project shown), and it comes back to this project page afterwards. Without workspaces (one
 * project served, or the demo) it is this page.
 */
function ProjectLogin() {
  const { workspaces, project } = useRuntime();
  const [params] = useSearchParams();
  const target = workspaces && project ? `/login?next=${encodeURIComponent(workspacePath(project, safeNext(params.get('next'))))}` : null;
  useEffect(() => { if (target) pageNavigation.replace(target); }, [target]);
  return target ? <Loading label={tr('Opening the sign-in page')} rows={1} /> : <LoginPage />;
}

/**
 * Workspaces (app/workspace.ts): the pages outside any project. The list of projects, the sign-in
 * page, and any other address (an old link without a project) opened in the project it most likely
 * meant. The project pages above (`routes`) run under /p/<project id>/.
 */
const SERVER_LOG_INTRO = N_('What this server recorded outside any project, newest first: sign-ins, sign-outs, sessions and passkey use from the list of projects. Each project keeps its own log, on its Audit page. Read only; chained and signed like a project log.');

/** The server log page, its introduction in the interface language. */
function ServerAuditPage() { return <AuditPage intro={tr(SERVER_LOG_INTRO)} />; }

export const rootRoutes: RouteObject[] = [
  {
    element: <RootShell />,
    children: [
      { index: true, element: <WorkspacesPage /> },
      { path: 'login', element: <LoginPage /> },
      { path: 'server/audit', element: <ServerAuditPage /> },
      { path: 'usage', element: <UsagePage everyProject /> },
      { path: '*', element: <OpenWorkspace /> },
    ],
  },
];
