// Multi-project: the header shows the project the pages show and switches to another project of
// the runtime. The adapter names the chosen project on every request (X-Bootstrap-Project) and on
// the event stream (?project=); switching rebuilds the pages, so nothing of the previous project
// stays shown. The backend is a route table that answers per project.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { PROJECT_STORAGE_KEY } from '../src/app/providers';
import { jsonResponse, renderApp } from './helpers';

const ALPHA = 'a'.repeat(20);
const BETA = 'b'.repeat(20);
const STATUS = { available: true, version: '2.1.0', capabilities: { events: true, approvalDecisions: false, missions: false, webAuth: true, agentQuestions: false } };
const project = (id: string, name: string, served: boolean, current: boolean) => ({ id, name, root: `/work/${name}`, mode: 'GENERIC_MODE', type: 'SOFTWARE_PROJECT', status: 'IDLE', served, current });
const run = (id: string, name: string) => ({ id, workflowId: 'software-delivery', name, projectId: 'p', status: 'RUNNING', progress: 0.5, currentStage: null, stages: [], validation: [], blockers: [], startedAt: '2026-12-14T07:00:00Z', updatedAt: '2026-12-14T07:10:00Z' });

/** A runtime serving alpha and knowing beta; every answer depends on the project the request names. */
function twoProjects() {
  const calls: { path: string; project: string | null }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const named = headers['X-Bootstrap-Project'] ?? null;
    calls.push({ path, project: named });
    const inBeta = named === BETA;
    const p = path.split('?')[0];
    if (named && named !== BETA && named !== ALPHA) return jsonResponse({ error: { code: 'PROJECT_NOT_FOUND', message: 'This server does not know that project.' } }, 404);
    if (p === '/runtime/status') return jsonResponse(STATUS);
    if (p === '/session') return jsonResponse({ authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false });
    if (p === '/projects') return jsonResponse({ items: [project(ALPHA, 'alpha', true, !inBeta), project(BETA, 'beta', false, inBeta)] });
    if (p === '/workflow-runs') return jsonResponse({ items: [inBeta ? run('run-beta-1', 'Beta launch') : run('run-alpha-1', 'Alpha cleanup')] });
    return jsonResponse({ items: [] });
  });
  const events: string[] = [];
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch,
    eventSourceFactory: (url) => { events.push(url); return { close() {}, addEventListener() {}, set onmessage(_: unknown) {}, set onerror(_: unknown) {}, set onopen(_: unknown) {} } as unknown as EventSource; } });
  return { adapter, calls, events };
}

afterEach(() => { window.localStorage.removeItem(PROJECT_STORAGE_KEY); });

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
    expect(events[0]).toBe(`/api/v1/events?project=${BETA}`);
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

describe('header', () => {
  it('shows the project, switches to another one, and only shows what belongs to it', async () => {
    const user = userEvent.setup();
    const { adapter, calls } = twoProjects();
    renderApp(adapter, '/workflows');
    const button = await screen.findByTestId('project-switcher');
    expect(button).toHaveAccessibleName('Project: alpha. Switch project');
    expect(await screen.findByText('Alpha cleanup')).toBeInTheDocument();
    await user.click(button);
    const menu = screen.getByRole('menu', { name: 'Projects' });
    const options = within(menu).getAllByTestId('project-option');
    expect(options.map((o) => [o.textContent?.includes('served here'), o.getAttribute('aria-checked')])).toEqual([[true, 'true'], [false, 'false']]);
    await user.click(options[1]);
    expect(await screen.findByText('Beta launch')).toBeInTheDocument();
    expect(screen.queryByText('Alpha cleanup')).toBeNull();
    expect(await screen.findByTestId('project-switcher')).toHaveAccessibleName('Project: beta. Switch project');
    expect(window.localStorage.getItem(PROJECT_STORAGE_KEY)).toBe(BETA);
    expect(calls.filter((c) => c.path.startsWith('/workflow-runs')).at(-1)!.project).toBe(BETA);
    // Back to the served project: no project is named any more.
    await user.click(screen.getByTestId('project-switcher'));
    await user.click(within(screen.getByRole('menu', { name: 'Projects' })).getAllByTestId('project-option')[0]);
    expect(await screen.findByText('Alpha cleanup')).toBeInTheDocument();
    expect(window.localStorage.getItem(PROJECT_STORAGE_KEY)).toBeNull();
    expect(calls.filter((c) => c.path.startsWith('/workflow-runs')).at(-1)!.project).toBeNull();
  });

  it('the remembered project is used from the first request', async () => {
    window.localStorage.setItem(PROJECT_STORAGE_KEY, BETA);
    const first = twoProjects();
    renderApp(first.adapter, '/workflows');
    expect(await screen.findByText('Beta launch')).toBeInTheDocument();
    expect(first.calls.every((c) => c.project === BETA)).toBe(true);
  });

  it('an unknown remembered project falls back to the served one', async () => {
    window.localStorage.setItem(PROJECT_STORAGE_KEY, 'c'.repeat(20));
    const { adapter } = twoProjects();
    renderApp(adapter, '/workflows');
    expect(await screen.findByText('Alpha cleanup')).toBeInTheDocument();
    expect(window.localStorage.getItem(PROJECT_STORAGE_KEY)).toBeNull();
  });

  it('the demo shows every project at once: no switcher', async () => {
    renderApp(new DemoRuntimeAdapter(), '/workflows');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByTestId('project-switcher')).toBeNull();
    expect(screen.queryByTestId('project-current')).toBeNull();
  });
});
