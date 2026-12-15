// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Workspaces: every project of the runtime has its own address (/p/<id>/...), and the pages under it
// read and act on that project only. The adapter names it on every request (X-Bootstrap-Project) and
// on the event stream (?project=). "/" lists the projects; an address without a project (an old
// link) opens the project last opened, else the served one. The header shows the project and links
// to the others. The backend is a route table that answers per project.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { RuntimeProvider } from '../src/app/providers';
import { ProjectRef } from '../src/components/shared/ProjectRef';
import userEvent from '@testing-library/user-event';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { PROJECT_STORAGE_KEY, pageNavigation } from '../src/app/workspace';
import { NOTIFICATIONS_KEY } from '../src/hooks/useDesktopNotifications';
import { jsonResponse, renderApp } from './helpers';

const ALPHA = 'a'.repeat(20);
const BETA = 'b'.repeat(20);
const STATUS = { available: true, version: '2.1.0', capabilities: { events: true, approvalDecisions: false, missions: false, webAuth: true, agentQuestions: false } };
const project = (id: string, name: string, served: boolean, current: boolean, waiting: number) => ({ id, name, root: `/work/${name}`, mode: 'GENERIC_MODE', type: 'SOFTWARE_PROJECT', status: 'IDLE', served, current, waiting });
const run = (id: string, name: string) => ({ id, workflowId: 'software-delivery', name, projectId: 'p', status: 'RUNNING', progress: 0.5, currentStage: null, stages: [], validation: [], blockers: [], startedAt: '2026-12-14T07:00:00Z', updatedAt: '2026-12-14T07:10:00Z' });

/** A runtime serving alpha and knowing beta; every answer depends on the project the request names. */
function twoProjects() {
  const calls: { path: string; project: string | null }[] = [];
  const state = { betaWaiting: 3, human: false };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const named = headers['X-Bootstrap-Project'] ?? null;
    calls.push({ path, project: named });
    const inBeta = named === BETA;
    const p = path.split('?')[0];
    if (named && named !== BETA && named !== ALPHA) return jsonResponse({ error: { code: 'PROJECT_NOT_FOUND', message: 'This server does not know that project.' } }, 404);
    if (p === '/runtime/status') return jsonResponse(STATUS);
    if (p === '/session') return jsonResponse(state.human ? { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true } : { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false });
    if (p === '/audit/integrity') return jsonResponse({ valid: true, entries: 1, signed: true, anchored: true, checkedAt: '2026-12-14T08:00:00Z' });
    if (p === '/audit') return jsonResponse({ items: [{ id: 'a1', seq: 1, at: '2026-12-14T07:59:00Z', type: named ? 'task.created' : 'web.login', actor: 'web:owner', data: '{}', signed: true }] });
    if (p === '/projects') return jsonResponse({ items: [project(ALPHA, 'alpha', true, named === ALPHA, 0), project(BETA, 'beta', false, inBeta, state.betaWaiting)] });
    if (p === '/workflow-runs') return jsonResponse({ items: [inBeta ? run('run-beta-1', 'Beta launch') : run('run-alpha-1', 'Alpha cleanup')] });
    return jsonResponse({ items: [] });
  });
  const events: string[] = [];
  const sources: { onmessage: ((m: { data: string }) => void) | null }[] = [];
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch,
    eventSourceFactory: (url) => { events.push(url); const src = { onmessage: null, onopen: null, onerror: null, close() {}, addEventListener() {} }; sources.push(src); return src as unknown as EventSource; } });
  /** Another project changed: what the server sends on a stream opened with projects=all. */
  const changed = (id: string) => act(() => { for (const src of sources) src.onmessage?.({ data: JSON.stringify({ id: `projects:${id}:1`, type: 'projects.changed', at: '2026-12-14T08:00:00Z', subject: id, data: { project: id } }) }); });
  return { adapter, calls, events, state, changed };
}

afterEach(() => { window.localStorage.removeItem(PROJECT_STORAGE_KEY); window.localStorage.removeItem(NOTIFICATIONS_KEY); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const leaving = () => ({ assign: vi.spyOn(pageNavigation, 'assign').mockImplementation(() => {}), replace: vi.spyOn(pageNavigation, 'replace').mockImplementation(() => {}) });

describe('adapter', () => {
  it('names the chosen project on every request and on the event stream; refuses an id that is not one', async () => {
    const { adapter, calls, events } = twoProjects();
    await adapter.listWorkflowRuns();
    expect(calls.at(-1)!.path.split('?')[0]).toBe('/workflow-runs');
    expect(calls.at(-1)!.project).toBeNull();
    adapter.setProject(BETA);
    expect(adapter.currentProject).toBe(BETA);
    expect((await adapter.listWorkflowRuns())[0].id).toBe('run-beta-1');
    expect(calls.at(-1)!.project).toBe(BETA);
    const sub = adapter.subscribe(() => {}, () => {});
    await waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toBe(`/api/v1/events?projects=all&project=${BETA}`);
    sub.close();
    expect(() => adapter.setProject('../etc')).toThrow(/Invalid project id/);
    adapter.setProject(null);
    await adapter.listWorkflowRuns();
    expect(calls.at(-1)!.project).toBeNull();
  });

  it('a project the runtime no longer knows is forgotten, and the page is told', async () => {
    const { adapter } = twoProjects();
    const lost = vi.fn();
    adapter.onProjectLost = lost;
    adapter.setProject('c'.repeat(20));
    await expect(adapter.listWorkflowRuns()).rejects.toThrow(/no longer known/);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(adapter.currentProject).toBeNull();
  });
});

describe('workspaces', () => {
  it('a project\'s address reads only that project from the first request; the header links to the others at the same section', async () => {
    const user = userEvent.setup();
    const { adapter, calls } = twoProjects();
    renderApp(adapter, `/p/${BETA}/workflows`);
    expect(await screen.findByText('Beta launch')).toBeInTheDocument();
    expect(screen.queryByText('Alpha cleanup')).toBeNull();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.project === BETA)).toBe(true);
    expect(window.localStorage.getItem(PROJECT_STORAGE_KEY)).toBe(BETA);
    const button = await screen.findByTestId('project-switcher');
    expect(button).toHaveAccessibleName('Project: beta. Switch project');
    await user.click(button);
    const menu = screen.getByRole('menu', { name: 'Projects' });
    const options = within(menu).getAllByTestId('project-option');
    expect(options.map((o) => [o.getAttribute('href'), o.getAttribute('aria-checked'), o.textContent?.includes('served here')])).toEqual([
      [`/p/${ALPHA}/workflows`, 'false', true], [`/p/${BETA}/workflows`, 'true', false],
    ]);
    expect(options[1]).toHaveTextContent('3 waiting');
    expect(within(menu).getByTestId('all-projects')).toHaveAttribute('href', '/');
    expect(screen.getByTestId('product-root')).toHaveAttribute('href', '/');
    // Links inside the workspace stay in it (the prefix is the router's basename).
    expect(screen.getByRole('link', { name: /^Tasks/ })).toHaveAttribute('href', `/p/${BETA}/tasks`);
  });

  it('"/" lists every project, most to do first, each opening its own address', async () => {
    const { adapter, calls } = twoProjects();
    renderApp(adapter, '/', { root: true });
    const cards = await screen.findAllByTestId('workspace');
    expect(cards.map((c) => [c.getAttribute('href'), c.querySelector('[data-testid="waiting"]')?.textContent])).toEqual([
      [`/p/${BETA}/`, '3 waiting for you'], [`/p/${ALPHA}/`, 'Nothing waits for you'],
    ]);
    expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument();
    expect(calls.every((c) => c.project === null)).toBe(true);
    expect(screen.queryByTestId('project-switcher')).toBeNull();
  });

  it('an address without a project opens the project last opened, else the served one', async () => {
    const nav = leaving();
    window.localStorage.setItem(PROJECT_STORAGE_KEY, BETA);
    const first = renderApp(twoProjects().adapter, '/workflows?status=RUNNING', { root: true });
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(`/p/${BETA}/workflows?status=RUNNING`));
    first.unmount();
    window.localStorage.setItem(PROJECT_STORAGE_KEY, 'c'.repeat(20));
    renderApp(twoProjects().adapter, '/tasks', { root: true });
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(`/p/${ALPHA}/tasks`));
  });

  it('a project the runtime no longer knows sends back to the list, which says so', async () => {
    const nav = leaving();
    window.localStorage.setItem(PROJECT_STORAGE_KEY, 'c'.repeat(20));
    const gone = renderApp(twoProjects().adapter, `/p/${'c'.repeat(20)}/workflows`);
    await waitFor(() => expect(nav.assign).toHaveBeenCalledWith('/?lost=1'));
    expect(window.localStorage.getItem(PROJECT_STORAGE_KEY)).toBeNull();
    gone.unmount();
    renderApp(twoProjects().adapter, '/?lost=1', { root: true });
    expect(await screen.findByText(/The project you were looking at is no longer known/)).toHaveAttribute('role', 'status');
  });

  it('the list stays live: another project changing refetches the list, and nothing else', async () => {
    const { adapter, calls, state, changed } = twoProjects();
    renderApp(adapter, '/', { root: true });
    expect(await screen.findByText('3 waiting for you')).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.path.startsWith('/session'))).toBe(true));
    const others = () => calls.filter((c) => !c.path.startsWith('/projects')).length;
    const before = others();
    state.betaWaiting = 5;
    changed(BETA);
    expect(await screen.findByText('5 waiting for you')).toBeInTheDocument();
    expect(others()).toBe(before);
  });

  it('in a project, the header counts what waits in the other projects and announces more on the desktop', async () => {
    const shown: [string, NotificationOptions | undefined][] = [];
    vi.stubGlobal('Notification', class { static permission = 'granted'; constructor(title: string, options?: NotificationOptions) { shown.push([title, options]); } });
    window.localStorage.setItem(NOTIFICATIONS_KEY, 'on');
    const { adapter, state, changed } = twoProjects();
    renderApp(adapter, `/p/${ALPHA}/workflows`);
    const button = await screen.findByTestId('project-switcher');
    await waitFor(() => expect(button).toHaveAccessibleName('Project: alpha. 3 waiting in other projects. Switch project'));
    expect(screen.getByTestId('waiting-elsewhere')).toHaveTextContent('+3');
    expect(shown).toEqual([]);
    state.betaWaiting = 4;
    changed(BETA);
    await waitFor(() => expect(screen.getByTestId('waiting-elsewhere')).toHaveTextContent('+4'));
    expect(shown).toEqual([['KELVYRON: beta', { body: '4 waiting for you in this project', tag: `project:${BETA}` }]]);
  });

  it('the server log shows what was recorded outside any project, from the list of projects', async () => {
    const user = userEvent.setup();
    const { adapter, calls, state } = twoProjects();
    state.human = true;
    renderApp(adapter, '/', { root: true });
    await user.click(await screen.findByTestId('server-log'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Server log' })).toBeInTheDocument();
    expect(screen.getByText(/What this server recorded outside any project/)).toBeInTheDocument();
    expect(await screen.findByText('web.login')).toBeInTheDocument();
    expect(calls.filter((c) => c.path.startsWith('/audit')).every((c) => c.project === null)).toBe(true);
  });

  it('the former Projects page opens the list of projects, or the project it named; another project is linked by its address', async () => {
    const nav = leaving();
    const { adapter } = twoProjects();
    renderApp(adapter, `/p/${ALPHA}/projects`);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/'));
    nav.replace.mockClear();
    const second = twoProjects();
    renderApp(second.adapter, `/p/${ALPHA}/projects?id=${BETA}`);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(`/p/${BETA}/`));
  });

  it('a record of another project links to that project\'s address; the project shown is plain text', () => {
    const { adapter } = twoProjects();
    render(<RuntimeProvider adapter={adapter} project={ALPHA}><ProjectRef id={BETA} /> <ProjectRef id={ALPHA} /> <ProjectRef id="billing-api" /></RuntimeProvider>);
    expect(screen.getByRole('link', { name: BETA })).toHaveAttribute('href', `/p/${BETA}/`);
    expect(screen.queryByRole('link', { name: ALPHA })).toBeNull();
    expect(screen.queryByRole('link', { name: 'billing-api' })).toBeNull();
    expect(screen.getByText(ALPHA)).toBeInTheDocument();
  });

  it('the demo shows every project at once: no workspaces, no switcher', async () => {
    renderApp(new DemoRuntimeAdapter(), '/workflows');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByTestId('project-switcher')).toBeNull();
    expect(screen.queryByTestId('workspace')).toBeNull();
  });
});
