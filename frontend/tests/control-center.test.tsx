// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { ApiAuthError, ApiResponseError, BackendGapError, OperationUnavailableError, isBackendGap } from '../src/services/api/errors';
import { computeWaves, rankBlockers } from '../src/components/control/flow';
import { layoutProcess } from '../src/components/control/ProcessCanvas';
import { facetFrom, runHref, traceHref, validTraceId } from '../src/components/control/trace';
import { scopeGraph } from '../src/components/control/facets/DependenciesFacet';
import { escapeSelection } from '../src/pages/ControlCenterPage';
import { buildTaskGraph } from '../src/utils/taskGraph';
import { demoTasks, demoWorkflowRuns } from '../src/services/demo/demo-data';
import type { PageQuery, Task } from '../src/types/domain';
import { fakeHttp, jsonResponse, renderApp } from './helpers';

const mk = (id: string, status: Task['status'], dependencies: string[] = [], extra: Partial<Task> = {}): Task => ({
  id, title: id, objective: '', projectId: 'p', type: 'generic', mode: 'GENERIC_MODE', status, priority: 50, assignedAgent: null, provider: null,
  dependencies, expectedOutputs: [], acceptanceCriteria: [], workflowRunId: null, attempts: 0, history: [], createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra,
});

/** Demo data for everything the runtime serves, HTTP behavior for what it does not: the live situation. */
class LiveLikeAdapter extends DemoRuntimeAdapter {
  // A runtime that predates the control center endpoints: every request answers 404 "Unknown endpoint.".
  private readonly http = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: (async () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } }), { status: 404, headers: { 'content-type': 'application/json' } })) as typeof fetch });
  getWorkflowDefinition = (id: string) => this.http.getWorkflowDefinition(id);
  getExecutionLog = (id: string) => this.http.getExecutionLog(id);
  pageDeliverables = () => this.http.pageDeliverables();
  getDeliverable = (id: string) => this.http.getDeliverable(id);
  getDeliverableContent = (id: string, v: number) => this.http.getDeliverableContent(id, v);
}

describe('control center analysis (pure)', () => {
  it('groups unfinished tasks into parallel waves and flags tasks that cannot start', () => {
    const all = [mk('task-a', 'COMPLETED'), mk('task-b', 'READY', ['task-a']), mk('task-c', 'DRAFT', ['task-a']), mk('task-d', 'BLOCKED', ['task-b', 'task-c']),
      mk('task-f', 'FAILED'), mk('task-g', 'BLOCKED', ['task-f']), mk('task-m', 'BLOCKED', ['task-gone'])];
    const { waves, stuck } = computeWaves(buildTaskGraph(all));
    expect(waves.map((w) => w.map((n) => n.id).sort())).toEqual([['task-b', 'task-c'], ['task-d']]);
    expect(Object.fromEntries(stuck.map((s) => [s.node.id, s.why]))).toEqual({ 'task-g': 'failed-upstream', 'task-m': 'missing' });
  });

  it('ranks blockers by the unfinished work they hold back', () => {
    const all = [mk('task-x', 'FAILED'), mk('task-y', 'BLOCKED', ['task-x']), mk('task-z', 'DRAFT', ['task-y']), mk('task-r', 'REVIEW')];
    expect(rankBlockers(buildTaskGraph(all)).map((b) => [b.node.id, b.holds])).toEqual([['task-x', 2], ['task-y', 1], ['task-r', 0]]);
  });

  it('lays out a process from start to end with parallel stages in one column', () => {
    const run = demoWorkflowRuns[1];
    const l = layoutProcess(run.stages);
    expect(l.starts).toEqual(['idea']);
    expect(l.ends).toEqual(['discovery']);
    expect(l.boxes.get('discovery')!.col).toBe(3);
    expect(l.width).toBeGreaterThan(l.boxes.get('discovery')!.x);
  });

  it('scopes a graph to one run and keeps the trace in links, ignoring odd ids', () => {
    const g = scopeGraph(buildTaskGraph(demoTasks), 'run-cr-0031');
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['task-cr-consolidate', 'task-cr-implement', 'task-cr-review']);
    expect(traceHref('execution', { task: 'task-a', run: 'run-1' })).toBe('/control?facet=execution&run=run-1&task=task-a');
    expect(traceHref('dependencies', { task: 'task-a' })).toBe('/control?facet=dependencies&task=task-a');
    expect(runHref('run-1')).toBe('/control?facet=process&run=run-1');
    expect(validTraceId('<script>')).toBe(false);
    expect(traceHref('deliverables', { task: 'a b' })).toBe('/control?facet=deliverables');
  });

  it('understands earlier facet names and rejects unknown ones; Esc clears detail first, then the run', () => {
    expect(facetFrom('workflows')).toBe('process');
    expect(facetFrom('executions')).toBe('execution');
    expect(facetFrom('dependencies')).toBe('dependencies');
    expect(facetFrom('<b>')).toBeNull();
    expect(escapeSelection({ run: 'r', task: 't', agent: 'a' })).toEqual({ task: null, agent: null, mission: null, deliverable: null });
    expect(escapeSelection({ run: 'r' })).toEqual({ run: null });
    expect(escapeSelection({})).toBeNull();
  });
});

describe('HTTP adapter control center gaps', () => {
  it('reports every read model as a backend gap when the runtime predates the endpoints (404 Unknown endpoint)', async () => {
    const { adapter, fetchImpl } = fakeHttp({});
    const old = (_i?: RequestInit, _p?: string) => jsonResponse({ error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } }, 404);
    const legacy = fakeHttp({ '/workflows/software-delivery/definition': old, '/missions/msn-1/log': old, '/deliverables': old, '/deliverables/dlv-1': old, '/deliverables/dlv-1/versions/1/content': old }).adapter;
    for (const a of [adapter, legacy]) {
      const calls = [a.getWorkflowDefinition('software-delivery'), a.getExecutionLog('msn-1'), a.pageDeliverables(), a.getDeliverable('dlv-1'), a.getDeliverableContent('dlv-1', 1)];
      const results = await Promise.allSettled(calls);
      for (const r of results) {
        expect(r.status).toBe('rejected');
        expect(isBackendGap((r as PromiseRejectedResult).reason)).toBe(true);
      }
      expect(((results[2] as PromiseRejectedResult).reason as BackendGapError).proposed).toBe('GET /deliverables');
    }
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it('sends no request for an invalid id or version', async () => {
    const { adapter, fetchImpl } = fakeHttp({});
    const results = await Promise.allSettled([
      adapter.getWorkflowDefinition('../x'), adapter.getWorkflowDefinition('__proto__'), adapter.getExecutionLog('msn-%2e%2e'), adapter.getExecutionLog('../msn-1'),
      adapter.getDeliverable('dlv-../..'), adapter.getDeliverable('constructor'), adapter.getDeliverableContent('dlv-1', 0), adapter.getDeliverableContent('dlv-1', 1.5),
    ]);
    for (const r of results) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(OperationUnavailableError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

const LIVE_DLV = {
  id: 'dlv-live-1', name: 'Live plan', kind: null, status: 'DRAFT', latestVersion: 2, taskId: 'task-sd-plan', taskTitle: 'Plan invoice export implementation',
  workflowRunId: 'run-sd-0142', stageKey: 'plan', projectId: 'p', producedBy: 'tech-lead', missionId: null, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z',
  versions: [2, 1].map((version) => ({ version, status: 'DRAFT', createdAt: '2026-12-02T10:00:00Z', producedBy: 'tech-lead', missionId: null, summary: null, contentType: 'text/markdown', sizeBytes: null, sha256: null })),
};
const liveRoutes = {
  '/workflows/software-delivery/definition': { id: 'software-delivery', name: 'Software delivery', version: '1.0.0', description: 'Live template from the runtime.', source: 'builtin/software-delivery.json',
    stages: [{ key: 'plan', title: 'Plan the change', kind: 'SEQUENTIAL', dependsOn: [], gate: null, roles: ['tech-lead'], expectedOutputs: ['Live plan'], purpose: null }] },
  '/missions/msn-sd-impl-1/log': { missionId: 'msn-sd-impl-1', lines: [{ seq: 0, at: '2026-12-01T10:00:00Z', stream: 'stdout', level: 'info', text: 'live line <b>not bold</b>' }, { seq: 90, at: '2026-12-01T10:00:01Z', stream: 'system', level: 'error', text: 'tool completed with an error' }], nextCursor: null, truncated: false },
  '/deliverables': { items: [LIVE_DLV], page: { limit: 50, nextCursor: null, total: 1, truncated: false } },
  '/deliverables/dlv-live-1': LIVE_DLV,
  '/deliverables/dlv-live-1/versions/2/content': { deliverableId: 'dlv-live-1', version: 2, contentType: 'text/markdown', text: '# Live plan v2\n<script>alert(1)</script>', truncated: false },
};

/** Demo data for the rest of the app, the real HTTP adapter (over a fake fetch) for the control center endpoints. */
function liveControl(routes: Record<string, unknown> = liveRoutes) {
  const { adapter: http, fetchImpl } = fakeHttp(routes);
  class LiveControl extends DemoRuntimeAdapter {
    getWorkflowDefinition = (id: string) => http.getWorkflowDefinition(id);
    getExecutionLog = (id: string) => http.getExecutionLog(id);
    pageDeliverables = (q?: PageQuery) => http.pageDeliverables(q);
    getDeliverable = (id: string) => http.getDeliverable(id);
    getDeliverableContent = (id: string, v: number) => http.getDeliverableContent(id, v);
    downloadDeliverableExport = (id: string, v: number, name: string) => http.downloadDeliverableExport(id, v, name);
  }
  return { adapter: new LiveControl(), fetchImpl };
}

describe('HTTP adapter control center endpoints', () => {
  it('fetches and maps the definition, log, index, detail and content', async () => {
    const { adapter, fetchImpl } = fakeHttp(liveRoutes);
    expect((await adapter.getWorkflowDefinition('software-delivery')).stages[0].roles).toEqual(['tech-lead']);
    const log = await adapter.getExecutionLog('msn-sd-impl-1', { limit: 5000, cursor: 'abc.def' });
    expect(log.lines.map((l) => l.seq)).toEqual([0, 90]);
    expect(String(fetchImpl.mock.calls.at(-1)![0])).toBe('/api/v1/missions/msn-sd-impl-1/log?limit=2000&cursor=abc.def');
    const page = await adapter.pageDeliverables({ limit: 50, status: ['DRAFT'] });
    expect(page.total).toBe(1);
    expect(String(fetchImpl.mock.calls.at(-1)![0])).toBe('/api/v1/deliverables?limit=50');
    expect((await adapter.getDeliverable('dlv-live-1')).versions).toHaveLength(2);
    expect((await adapter.getDeliverableContent('dlv-live-1', 2)).text).toContain('<script>');
  });

  it('reports a missing record, a refused content type, bad payloads and auth errors as errors, not gaps', async () => {
    const notFound = () => jsonResponse({ error: { code: 'NOT_FOUND', message: 'Deliverable not found.' } }, 404);
    const { adapter } = fakeHttp({
      '/deliverables/dlv-gone-1': notFound,
      '/deliverables/dlv-bin-1/versions/1/content': () => jsonResponse({ error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'The content is not text.' } }, 415),
      '/deliverables/dlv-html-1/versions/1/content': { deliverableId: 'dlv-html-1', version: 1, contentType: 'text/html', text: '<b>x</b>', truncated: false },
      '/missions/msn-bad-1/log': { lines: 'nope' },
      '/workflows/locked/definition': () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'x' } }, 401),
    });
    const gone = await adapter.getDeliverable('dlv-gone-1').catch((e) => e);
    expect(gone).toBeInstanceOf(ApiResponseError); expect(isBackendGap(gone)).toBe(false); expect(gone.status).toBe(404);
    expect(await adapter.getDeliverableContent('dlv-bin-1', 1).catch((e) => e.status)).toBe(415);
    expect(await adapter.getDeliverableContent('dlv-html-1', 1).catch((e) => e)).toBeInstanceOf(ApiResponseError);
    expect(await adapter.getExecutionLog('msn-bad-1').catch((e) => e)).toBeInstanceOf(ApiResponseError);
    expect(await adapter.getWorkflowDefinition('locked').catch((e) => e)).toBeInstanceOf(ApiAuthError);
  });
});

describe('Control center facets over the live endpoints', () => {
  it('Process asks the runtime for the template and shows no gap notice', async () => {
    const { adapter, fetchImpl } = liveControl();
    renderApp(adapter, '/control?facet=process&run=run-sd-0142');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    await waitFor(() => expect(fetchImpl.mock.calls.map((c) => String(c[0]))).toContain('/api/v1/workflows/software-delivery/definition'));
    expect(screen.queryByTestId('backend-gap')).toBeNull();
  });

  it('the workflow run page renders the template served by the runtime', async () => {
    const { adapter } = liveControl();
    renderApp(adapter, '/workflows/run-sd-0142');
    expect(await screen.findByText('Live template from the runtime.')).toBeInTheDocument();
    expect(screen.getByText('Source: builtin/software-delivery.json')).toBeInTheDocument();
    expect(screen.queryByTestId('backend-gap')).toBeNull();
  });

  it('Execution renders the mission log lines as plain text', async () => {
    const { adapter, fetchImpl } = liveControl();
    renderApp(adapter, '/control?facet=execution&task=task-sd-implement');
    const log = await screen.findByRole('list', { name: 'Log of mission msn-sd-impl-1' });
    expect(log).toHaveTextContent('live line <b>not bold</b>');
    expect(log.querySelector('b')).toBeNull();
    expect(fetchImpl.mock.calls.map((c) => String(c[0]))).toContain('/api/v1/missions/msn-sd-impl-1/log');
    expect(screen.queryByTestId('backend-gap')).toBeNull();
  });

  it('Execution shows an error, not lines, when the log request fails', async () => {
    const { adapter } = liveControl({ '/missions/msn-sd-impl-1/log': () => new Response('boom', { status: 500 }) });
    renderApp(adapter, '/control?facet=execution&task=task-sd-implement');
    const detail = await within(screen.getByRole('complementary', { name: 'Inspector' })).findByTestId('execution-detail');
    expect(await within(detail).findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: /Log of mission/ })).toBeNull();
  });

  it('a recorded export of the version is offered for download and saved as a file, not shown', async () => {
    const SHA = 'a'.repeat(64);
    const withExport = { ...LIVE_DLV, versions: LIVE_DLV.versions.map((v) => (v.version === 2 ? { ...v, exports: [{ name: 'live-plan-v2-draft.pdf', format: 'pdf', draft: true, sizeBytes: 2048, sha256: SHA, exportedAt: '2026-12-03T10:00:00Z' }, { name: '../x.pdf', sha256: SHA }] } : v)) };
    const { adapter, fetchImpl } = liveControl({ ...liveRoutes, '/deliverables/dlv-live-1': withExport,
      '/deliverables/dlv-live-1/versions/2/exports/live-plan-v2-draft.pdf': () => new Response('%PDF-1.7 fake', { status: 200, headers: { 'content-type': 'application/pdf' } }) });
    const created: Blob[] = [];
    const origCreate = URL.createObjectURL; const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = (b: Blob) => { created.push(b); return 'blob:test-1'; };
    URL.revokeObjectURL = () => undefined;
    const clicks: { href: string; download: string }[] = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { clicks.push({ href: this.href, download: this.download }); };
    try {
      renderApp(adapter, '/control?facet=deliverables&deliverable=dlv-live-1');
      const box = await screen.findByTestId('deliverable-exports');
      const buttons = within(box).getAllByRole('button');
      expect(buttons).toHaveLength(1);
      expect(buttons[0]).toHaveTextContent('Download');
      expect(buttons[0]).toHaveTextContent('PDF, working draft, 2 KB');
      await userEvent.setup().click(buttons[0]);
      await waitFor(() => expect(clicks).toEqual([{ href: 'blob:test-1', download: 'live-plan-v2-draft.pdf' }]));
      expect(await created[0].text()).toBe('%PDF-1.7 fake');
      expect(fetchImpl.mock.calls.map((c) => String(c[0]))).toContain('/api/v1/deliverables/dlv-live-1/versions/2/exports/live-plan-v2-draft.pdf');
    } finally { HTMLAnchorElement.prototype.click = click; URL.createObjectURL = origCreate; URL.revokeObjectURL = origRevoke; }
  });

  it('a changed or missing export is refused with a clear message; names are checked before any request', async () => {
    const { adapter: http, fetchImpl } = fakeHttp({
      '/deliverables/dlv-1/versions/1/exports/plan-v1.pdf': () => jsonResponse({ error: { code: 'INTEGRITY', message: 'changed' } }, 500),
      '/deliverables/dlv-1/versions/1/exports/plan-v1.html': () => new Response('{"a":1}', { status: 200, headers: { 'content-type': 'application/json' } }),
    });
    const changed = await http.downloadDeliverableExport('dlv-1', 1, 'plan-v1.pdf').catch((e) => e);
    expect(changed).toBeInstanceOf(ApiResponseError);
    expect((changed as ApiResponseError).code).toBe('INTEGRITY');
    const missing = await http.downloadDeliverableExport('dlv-1', 2, 'plan-v2.pdf').catch((e) => e);
    expect((missing as ApiResponseError).status).toBe(404);
    expect(await http.downloadDeliverableExport('dlv-1', 1, 'plan-v1.html').catch((e) => e)).toBeInstanceOf(ApiResponseError);
    fetchImpl.mockClear();
    const bad = await Promise.allSettled([http.downloadDeliverableExport('dlv-1', 1, '../config.json'), http.downloadDeliverableExport('dlv-1', 1, 'plan-v1.exe'),
      http.downloadDeliverableExport('dlv-../x', 1, 'plan-v1.pdf'), http.downloadDeliverableExport('dlv-1', 0, 'plan-v1.pdf')]);
    for (const r of bad) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(OperationUnavailableError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('Deliverables lists the index, opens one and shows its content as text', async () => {
    const { adapter } = liveControl();
    renderApp(adapter, '/control?facet=deliverables&deliverable=dlv-live-1');
    const summary = screen.getByRole('region', { name: 'Deliverables summary' });
    expect(await within(summary).findByText('1 deliverable produced.')).toBeInTheDocument();
    const content = await screen.findByTestId('deliverable-content');
    // The content is laid out for reading (the Markdown heading becomes a heading); the
    // raw text, with its "#", is one click away.
    expect(within(content).getByRole('heading', { name: 'Live plan v2' })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Raw text' }));
    expect(screen.getByTestId('deliverable-content')).toHaveTextContent('# Live plan v2');
    expect(content.querySelector('script')).toBeNull();
    expect(screen.getByRole('list', { name: 'Versions, newest first' }).children).toHaveLength(2);
    expect(screen.queryByTestId('backend-gap')).toBeNull();
  });

  it('Deliverables shows an error state when the index request fails', async () => {
    const { adapter } = liveControl({ '/deliverables': () => new Response('boom', { status: 500 }) });
    renderApp(adapter, '/control?facet=deliverables');
    const summary = screen.getByRole('region', { name: 'Deliverables summary' });
    expect(await within(summary).findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('backend-gap')).toBeNull();
  });
});

const tab = (name: RegExp) => screen.getByRole('tab', { name });
const selection = () => screen.getByRole('region', { name: 'Current selection' });

describe('Control center: one page, four facets (demo)', () => {
  it('shows one header row and the facet canvas only: no inspector, chips or events until asked', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control');
    expect(screen.getByRole('heading', { level: 1, name: 'Control center' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const tabs = within(screen.getByRole('tablist', { name: 'Control center facets' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      expect.stringContaining('Process'), expect.stringContaining('Dependencies'), expect.stringContaining('Execution'), expect.stringContaining('Deliverables'),
    ]);
    expect(tab(/Process/)).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tab(/Process/).id);
    expect(screen.getByRole('combobox', { name: 'Workflow run' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Current selection' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Latest events, newest first' })).toBeNull();
    expect(await screen.findByText('Choose a workflow run')).toBeInTheDocument();
    const runs = await screen.findByRole('list', { name: 'Recent workflow runs' });
    expect(within(runs).getAllByRole('button').length).toBeLessThanOrEqual(5);
    await user.click(screen.getByRole('button', { name: 'Latest events' }));
    expect(await screen.findByRole('list', { name: 'Latest events, newest first' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('list', { name: 'Latest events, newest first' })).toBeNull();
  });

  it('opens the inspector only for a selection, and closing it keeps the selection', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=process&run=run-sd-0142');
    await screen.findByTestId('process-canvas');
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Implement invoice export endpoint, Running/ }));
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    await user.click(within(inspector).getByRole('button', { name: 'Close the inspector' }));
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(within(selection()).getByText('Implement invoice export endpoint')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeInTheDocument();
  });

  it('keeps secondary run details in a lists sheet, closed by default, every section open inside', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=process&run=run-sd-0142');
    await screen.findByTestId('process-canvas');
    expect(screen.queryByRole('complementary', { name: 'Run details' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Run details' }));
    const sheet = screen.getByRole('complementary', { name: 'Run details' });
    expect(within(sheet).getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
      'Agents across the process', 'Validation results', 'Execution events', 'Process template',
    ]);
    expect(sheet.querySelector('details')).toBeNull();
    // Agents: a compact list fits the narrow sheet (the full table per stage is on the run page).
    const agents = within(sheet).getByRole('region', { name: 'Agents across the process' });
    expect(within(agents).queryByRole('table')).toBeNull();
    const list = within(agents).getByRole('list', { name: /^Agents of / });
    const first = within(list).getAllByRole('button')[0];
    expect(first).toHaveAttribute('aria-pressed', 'false');
    expect(first.textContent).toMatch(/tasks done|assigned/);
    await user.click(first);
    expect(within(list).getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true');
    expect(within(agents).getByRole('link', { name: 'Full table of agents per stage, on the run page' })).toHaveAttribute('href', '/workflows/run-sd-0142');
  });

  it('switches facets by click, arrow keys and the 1 to 4 shortcuts, keeping the selection', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?run=run-sd-0142');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    await user.click(tab(/Dependencies/));
    expect(await screen.findByRole('group', { name: 'Task dependency graph' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Only tasks of/ })).toBeChecked();
    await user.keyboard('{ArrowRight}');
    expect(tab(/Execution/)).toHaveAttribute('aria-selected', 'true');
    expect(tab(/Execution/)).toHaveFocus();
    await user.keyboard('4');
    expect(tab(/Deliverables/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('process-canvas')).toHaveAttribute('data-mode', 'deliverables');
    await user.keyboard('1');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    expect(within(selection()).getByText('Software delivery')).toBeInTheDocument();
  });

  it('ignores the shortcuts while typing in a field', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control');
    await user.click(screen.getByRole('button', { name: 'Search runs, tasks and agents' }));
    expect(screen.getByRole('combobox', { name: /Search runs, tasks and agents/ })).toHaveFocus();
    await user.keyboard('3');
    expect(tab(/Process/)).toHaveAttribute('aria-selected', 'true');
  });

  it('scopes to a run from the header selector, opening the Process facet with its details', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=execution');
    const picker = screen.getByRole('combobox', { name: 'Workflow run' });
    await within(picker).findByRole('option', { name: /Software delivery/ });
    await user.selectOptions(picker, 'run-sd-0142');
    expect(tab(/Process/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Software delivery' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Run status' })).toHaveTextContent(/% done, 6 stages/);
    expect(picker).toHaveValue('run-sd-0142');
  });

  it('chooses a run from the short list when none is selected', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control');
    const runs = await screen.findByRole('list', { name: 'Recent workflow runs' });
    await user.click(within(runs).getByRole('button', { name: /Software delivery/ }));
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
  });

  it('a task selected on the process map opens in the inspector, which follows it across facets', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=process&run=run-sd-0142');
    await user.click(await screen.findByRole('button', { name: /^Implement invoice export endpoint, Running/ }));
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    expect(within(inspector).getByRole('heading', { name: 'Task' })).toBeInTheDocument();
    expect(await within(inspector).findByTestId('task-insight')).toBeInTheDocument();
    expect(within(selection()).getByText('Implement invoice export endpoint')).toBeInTheDocument();
    await user.click(within(inspector).getByRole('link', { name: 'Follow its execution' }));
    expect(tab(/Execution/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('list', { name: 'Log of mission msn-sd-impl-1' })).toBeInTheDocument();
    expect(within(screen.getByRole('complementary', { name: 'Inspector' })).getByTestId('task-insight')).toBeInTheDocument();
  });

  it('Esc closes the open panel, then clears the selection, then the run; / focuses the search', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=execution&run=run-sd-0142&task=task-sd-implement');
    within(await screen.findByTestId('execution-detail')).getByRole('list', { name: 'Missions' });
    expect(selection().querySelector('[data-trace="task"]')).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(selection().querySelector('[data-trace="task"]')).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(selection().querySelector('[data-trace="task"]')).toBeNull();
    expect(selection().querySelector('[data-trace="run"]')).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Current selection' })).toBeNull();
    await user.keyboard('/');
    expect(screen.getByRole('combobox', { name: /Search runs, tasks and agents/ })).toHaveFocus();
  });

  it('searches runs, tasks and agents and selects the result', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies');
    await screen.findByRole('group', { name: 'Task dependency graph' });
    await user.keyboard('/');
    await user.keyboard('invoice export');
    const results = screen.getByRole('listbox', { name: 'Search results' });
    await user.click(within(results).getByRole('option', { name: /Implement invoice export endpoint/ }));
    expect(within(selection()).getByText('Implement invoice export endpoint')).toBeInTheDocument();
    expect(tab(/Dependencies/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('task-insight')).toBeInTheDocument();
  });

  it('follows an execution with plain text logs, then the deliverable and its origin', async () => {
    const user = userEvent.setup();
    const first = renderApp(new DemoRuntimeAdapter(), '/control?facet=execution');
    await user.click(await screen.findByRole('button', { name: /Implement invoice export endpoint/ }));
    const log = await screen.findByRole('list', { name: 'Log of mission msn-sd-impl-1' });
    expect(log).toHaveTextContent('<b>Markup in output is shown as text.</b>');
    expect(log.querySelector('b')).toBeNull();
    expect(await screen.findByRole('list', { name: 'Task events, newest first' })).toBeInTheDocument();
    first.unmount();

    renderApp(new DemoRuntimeAdapter(), '/control?facet=execution&task=task-sd-plan&run=run-sd-0142');
    const results = await screen.findByRole('list', { name: 'Deliverables of this task' });
    await user.click(within(results).getByRole('link', { name: /Implementation plan/ }));
    expect(tab(/Deliverables/)).toHaveAttribute('aria-selected', 'true');
    const content = await screen.findByTestId('deliverable-content');
    expect(content).toHaveTextContent('Implementation plan v2');
    expect(screen.getByRole('list', { name: 'Versions, newest first' }).children).toHaveLength(2);
    const origin = screen.getByRole('list', { name: 'Origin, from plan to result' });
    expect(within(origin).getByRole('link', { name: /msn-sd-plan-1/ })).toHaveAttribute('href', expect.stringContaining('/control?facet=execution&'));
    expect(within(origin).getByRole('link', { name: /Task/ })).toHaveAttribute('href', expect.stringContaining('task=task-sd-plan'));
  });

  it('never renders deliverable text as HTML', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?facet=deliverables&deliverable=dlv-discovery-1');
    const content = await screen.findByTestId('deliverable-content');
    expect(content.textContent).toContain('<script>alert(1)</script>');
    expect(content.querySelector('script')).toBeNull();
  });

  it('pages the deliverables index', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=deliverables');
    await user.click(screen.getByRole('button', { name: 'Deliverables index' }));
    const panel = within(screen.getByRole('complementary', { name: 'Deliverables index' }));
    await panel.findByRole('list', { name: 'Deliverables' });
    // The demo includes one objective-delivery run (11 tasks, 7 completed, 2 running; 2 decided approvals; 3 deliverables).
    expect(panel.getByTestId('page-status')).toHaveTextContent('Showing 50 of 96 deliverables');
    await user.click(panel.getByRole('button', { name: /Load more/ }));
    await waitFor(() => expect(panel.getByTestId('page-status')).toHaveTextContent('Showing 96 of 96 deliverables'));
  });

  it('ignores an unknown facet and invalid ids in the address', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?facet=%3Cscript%3E&task=%3Cimg%20src%3Dx%3E');
    expect(tab(/Process/)).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('region', { name: 'Current selection' })).toBeNull();
    expect(document.querySelector('img, script[src]')).toBeNull();
  });
});

describe('Control center degraded states (live runtime without the new endpoints)', () => {
  it('Process still draws the run, and says the template is not available', async () => {
    renderApp(new LiveLikeAdapter(), '/control?facet=process&run=run-sd-0142');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    const gap = await screen.findByTestId('backend-gap');
    expect(gap).toHaveTextContent('Not available from this runtime yet');
    expect(gap).toHaveTextContent('GET /workflows/{workflowId}/definition');
  });

  it('Execution shows real missions and a gap for logs, with no invented lines', async () => {
    renderApp(new LiveLikeAdapter(), '/control?facet=execution&task=task-sd-implement');
    const detail = await within(screen.getByRole('complementary', { name: 'Inspector' })).findByTestId('execution-detail');
    expect(within(detail).getByRole('list', { name: 'Missions' })).toHaveTextContent('msn-sd-impl-1');
    expect(await screen.findByTestId('backend-gap')).toHaveTextContent('GET /missions/{id}/log');
    expect(screen.queryByRole('list', { name: /Log of mission/ })).toBeNull();
  });

  it('Deliverables explains the missing index and falls back to the task deliverables the runtime reports', async () => {
    renderApp(new LiveLikeAdapter(), '/control?facet=deliverables&task=task-sd-plan');
    expect(await screen.findByTestId('backend-gap')).toHaveTextContent('GET /deliverables');
    const list = await screen.findByRole('list', { name: 'Task deliverables' });
    expect(list).toHaveTextContent('Implementation plan');
    expect(within(screen.getByRole('tabpanel')).queryByRole('list', { name: 'Deliverables' })).toBeNull();
  });

  it('a runtime that does not answer shows errors, not data, in every region', async () => {
    const user = userEvent.setup();
    const { adapter } = fakeHttp({});
    renderApp(adapter, '/control?facet=dependencies');
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0);
    expect(screen.queryByRole('group', { name: 'Task dependency graph' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Latest events' }));
    expect(await screen.findByText(/The runtime did not return its event timeline/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Latest events, newest first' })).toBeNull();
  });

  it('the HTTP adapter asks for the deliverables index once and reports a runtime without it as a gap', async () => {
    const { adapter, fetchImpl } = fakeHttp({});
    renderApp(adapter, '/control?facet=deliverables');
    expect(await screen.findByTestId('backend-gap')).toHaveTextContent('GET /deliverables');
    expect(fetchImpl.mock.calls.map((c) => String(c[0])).filter((u) => /\/deliverables(\?|$)/.test(u))).toHaveLength(1);
  });
});
