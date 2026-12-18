// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { Viewport } from '../src/components/control/room/Viewport';
import { GraphScene, layoutTaskGraph } from '../src/components/control/room/GraphScene';
import { buildTaskGraph } from '../src/utils/taskGraph';
import type { Task } from '../src/types/domain';
import { renderApp } from './helpers';

const room = () => screen.getByTestId('control-room');
const canvas = () => screen.getByTestId('room-canvas');
const zoom = () => Number(canvas().getAttribute('data-zoom'));
const panX = () => Number(canvas().getAttribute('data-pan')!.split(',')[0]);

class LiveLikeAdapter extends DemoRuntimeAdapter {
  // A runtime that predates the control center endpoints: every request answers 404 "Unknown endpoint.".
  private readonly http = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: (async () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } }), { status: 404, headers: { 'content-type': 'application/json' } })) as typeof fetch });
  getWorkflowDefinition = (id: string) => this.http.getWorkflowDefinition(id);
  getExecutionLog = (id: string) => this.http.getExecutionLog(id);
  pageDeliverables = () => this.http.pageDeliverables();
  getDeliverable = (id: string) => this.http.getDeliverable(id);
}

afterEach(() => vi.unstubAllGlobals());

describe('control room canvas, per facet', () => {
  it('Process: the run is a process map on the canvas, stages as nodes and every task a focusable button', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?facet=process&run=run-sd-0142');
    const map = await screen.findByTestId('process-canvas');
    expect(map.tagName.toLowerCase()).toBe('g');
    expect(map).toHaveAttribute('data-mode', 'process');
    expect(canvas()).toContainElement(map);
    expect(map.querySelectorAll('[data-stage]')).toHaveLength(6);
    const tasks = [...map.querySelectorAll('[data-task]')];
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((t) => t.getAttribute('tabindex') === '0' && t.getAttribute('role') === 'button')).toBe(true);
    expect(map.querySelector('[data-flow="done"]')).not.toBeNull();
  });

  it('Dependencies: the task graph with waves and blockers marked in words, one node in the Tab order', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies');
    const g = await screen.findByRole('group', { name: 'Task dependency graph' });
    expect(g).toHaveAttribute('data-mode', 'dependencies');
    const nodes = [...g.querySelectorAll('[data-node]')];
    expect(nodes.filter((n) => n.getAttribute('tabindex') === '0')).toHaveLength(1);
    expect(nodes.some((n) => /can start now/.test(n.getAttribute('aria-label') ?? ''))).toBe(true);
    expect(nodes.some((n) => /, (holds \d+|blocker)/.test(n.getAttribute('aria-label') ?? ''))).toBe(true);
  });

  it('Execution: live work mapped on the process (running pulses) or on the task graph without a run', async () => {
    const first = renderApp(new DemoRuntimeAdapter(), '/control?facet=execution&run=run-sd-0142');
    const map = await screen.findByTestId('process-canvas');
    expect(map).toHaveAttribute('data-mode', 'execution');
    const running = map.querySelector('[data-task="task-sd-implement"]')!;
    expect(running.querySelector('.cr-pulse')).not.toBeNull();
    first.unmount();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=execution');
    const g = await screen.findByRole('group', { name: 'Task dependency graph' });
    expect(g).toHaveAttribute('data-mode', 'execution');
    expect(g.querySelector('[data-status="RUNNING"] .cr-pulse')).not.toBeNull();
  });

  it('Deliverables: placed at the task that produced them; a marker opens the deliverable in the inspector', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=deliverables&run=run-sd-0142');
    const map = await screen.findByTestId('process-canvas');
    expect(map).toHaveAttribute('data-mode', 'deliverables');
    const mark = await waitFor(() => { const m = map.querySelector<SVGGElement>('[data-deliverable-mark="task-sd-plan"]'); expect(m).not.toBeNull(); return m!; });
    expect(mark.getAttribute('aria-label')).toMatch(/deliverable.* from Plan invoice export implementation: Implementation plan/);
    await user.click(mark);
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    expect(await within(inspector).findByTestId('deliverable-content')).toHaveTextContent('Implementation plan');
  });

  it('a live runtime without the index says so over the canvas and sends no request for it', async () => {
    renderApp(new LiveLikeAdapter(), '/control?facet=deliverables&run=run-sd-0142');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    const gap = await within(screen.getByRole('region', { name: 'Deliverables summary' })).findByTestId('backend-gap');
    expect(gap).toHaveTextContent('GET /deliverables');
    expect(document.querySelector('[data-deliverable-mark]')).toBeNull();
  });
});

describe('control room overlays', () => {
  it('shows KPI chips with icon, number and word for the scope, a legend, a ticker and zoom controls', async () => {
    const adapter = new DemoRuntimeAdapter();
    const tasks = (await adapter.listTasks()).filter((t) => t.workflowRunId === 'run-sd-0142');
    renderApp(adapter, '/control?run=run-sd-0142');
    const chips = screen.getByRole('list', { name: 'Key figures, this run' });
    const value = (k: string) => chips.querySelector(`[data-kpi="${k}"] [data-value]`)!.textContent;
    await waitFor(() => expect(value('running')).toBe(String(tasks.filter((t) => t.status === 'RUNNING').length)));
    expect(value('blocked')).toBe(String(tasks.filter((t) => t.status === 'BLOCKED').length));
    expect(value('failed')).toBe(String(tasks.filter((t) => t.status === 'FAILED').length));
    expect(within(chips).getByText('awaiting approval')).toBeInTheDocument();
    expect(within(chips).getByRole('link', { name: /awaiting approval/ })).toHaveAttribute('href', '/approvals');
    const legend = screen.getByRole('region', { name: 'Legend' });
    const toggle = within(legend).getByRole('button', { name: /Legend/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(within(legend).getByRole('list', { name: 'States' }).children).toHaveLength(6);
    expect(within(screen.getByTestId('event-ticker')).getByRole('button', { name: 'Latest events' })).toBeInTheDocument();
    await screen.findByTestId('room-canvas');
    expect(screen.getByRole('group', { name: 'Zoom' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /^Minimap/ })).toBeInTheDocument();
  });

  it('is dark whatever the app theme, and the run status sits over the canvas', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?run=run-sd-0142');
    expect(room()).toHaveAttribute('data-theme', 'dark');
    expect(room()).toHaveClass('cr-room');
    expect(await screen.findByRole('region', { name: 'Run status' })).toHaveTextContent('Software delivery');
  });

  it('collapses the sidebar to an icon rail on the control room only', async () => {
    const first = renderApp(new DemoRuntimeAdapter(), '/control');
    expect(screen.getByRole('complementary', { name: 'Primary' }).className).toMatch(/lg:w-\[60px\]/);
    expect(within(screen.getByRole('complementary', { name: 'Primary' })).getByRole('link', { name: 'Workflows' })).toHaveAttribute('title', 'Workflows');
    first.unmount();
    renderApp(new DemoRuntimeAdapter(), '/workflows');
    expect(screen.getByRole('complementary', { name: 'Primary' }).className).not.toMatch(/lg:w-\[60px\]/);
  });
});

describe('control room slide-overs', () => {
  it('lists open from the left with the button or L and close with Esc; the inspector opens on selection and Esc closes it first', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies');
    await screen.findByRole('group', { name: 'Task dependency graph' });
    await user.keyboard('l');
    const sheet = screen.getByRole('complementary', { name: 'Waves and blockers' });
    expect(sheet).toHaveAttribute('data-side', 'left');
    expect(screen.getByRole('button', { name: 'Waves and blockers' })).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Waves and blockers' })).toBeNull();

    const node = document.querySelector<SVGGElement>('[data-node="task-sd-implement"]')!;
    await user.click(node);
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    expect(inspector).toHaveAttribute('data-side', 'right');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Current selection' }).querySelector('[data-trace="task"]')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show details' }));
    await user.click(within(screen.getByRole('complementary', { name: 'Inspector' })).getByRole('button', { name: 'Close the inspector' }));
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
  });

  it('switching facet closes the lists of the previous facet', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=execution');
    await user.click(screen.getByRole('button', { name: 'Execution queue' }));
    expect(await screen.findByRole('list', { name: 'Execution queue' })).toBeInTheDocument();
    await user.keyboard('2');
    expect(screen.queryByRole('complementary', { name: 'Execution queue' })).toBeNull();
  });
});

describe('control room pan and zoom', () => {
  it('pans with arrows, zooms with + and -, fits with 0, and the buttons do the same', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=process&run=run-sd-0142');
    await screen.findByTestId('process-canvas');
    // The first view keeps labels readable (85% or more); 0 then fits the whole map.
    const first = zoom();
    expect(first).toBeGreaterThanOrEqual(0.85);
    canvas().focus();
    await user.keyboard('+');
    expect(zoom()).toBeGreaterThan(first);
    await user.keyboard('-');
    await user.keyboard('-');
    expect(zoom()).toBeLessThan(first);
    const x = panX();
    await user.keyboard('{ArrowLeft}');
    expect(panX()).toBeGreaterThan(x);
    await user.keyboard('0');
    const fit = zoom();
    expect(fit).toBeLessThanOrEqual(first);
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(zoom()).toBeGreaterThan(fit);
    expect(screen.getByTestId('zoom-level')).toHaveTextContent(`${Math.round(zoom() * 100)}%`);
    await user.click(screen.getByRole('button', { name: 'Fit to screen' }));
    expect(zoom()).toBeCloseTo(fit, 3);
  });

  it('Ctrl + wheel zooms, a plain wheel pans; graph arrows move between tasks instead of panning', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies');
    await screen.findByRole('group', { name: 'Task dependency graph' });
    // The graph can be on screen before its viewport's effects ran (camera fit, wheel listener):
    // let them run, as they do in a browser before anyone can scroll.
    await act(async () => {});
    const fit = zoom();
    fireEvent.wheel(canvas(), { deltaY: -200, ctrlKey: true });
    expect(zoom()).toBeGreaterThan(fit);
    const x = panX();
    fireEvent.wheel(canvas(), { deltaX: 50, deltaY: 0 });
    expect(panX()).toBe(x - 50);
    const verify = document.querySelector<SVGGElement>('[data-node="task-sd-verify"]')!;
    act(() => verify.focus());
    const before = canvas().getAttribute('data-pan');
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement?.getAttribute('data-node')).toBe('task-sd-implement');
    expect(canvas().getAttribute('data-pan')).toBe(before);
  });
});

describe('control room text alternative and motion', () => {
  it('the Text view (button or T) replaces the canvas with the same content as lists', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=process&run=run-sd-0142');
    await screen.findByTestId('process-canvas');
    await user.keyboard('t');
    expect(screen.queryByTestId('room-canvas')).toBeNull();
    const text = screen.getByTestId('room-text-view');
    const stages = within(text).getByRole('list', { name: 'Stages of Software delivery, in order' });
    expect(stages.children).toHaveLength(6);
    // It starts below the HUD (its measured height, not a fixed margin) and keeps clear of an open sheet.
    expect(text.style.paddingTop).toBe('calc(var(--cr-top, 176px) + 16px)');
    expect(parseInt(text.style.paddingLeft, 10)).toBeLessThan(100);
    await user.click(screen.getByRole('button', { name: 'Run details' }));
    expect(parseInt(screen.getByTestId('room-text-view').style.paddingLeft, 10)).toBeGreaterThanOrEqual(400);
    await user.click(screen.getByRole('button', { name: 'Close run details' }));
    await user.click(within(text).getByRole('button', { name: /Implement invoice export endpoint/ }));
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Text view' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Text view' }));
    expect(screen.getByTestId('room-canvas')).toBeInTheDocument();
  });

  it('adds the reduced motion class when the system asks for it, and not otherwise', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    const first = renderApp(new DemoRuntimeAdapter(), '/control');
    expect(room()).toHaveClass('cr-reduced-motion');
    first.unmount();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    renderApp(new DemoRuntimeAdapter(), '/control');
    expect(room()).not.toHaveClass('cr-reduced-motion');
  });
});

describe('control room performance', () => {
  const mk = (i: number): Task => ({
    id: `task-n${i}`, title: `Task ${i}`, objective: '', projectId: 'p', type: 'generic', mode: 'GENERIC_MODE', status: i % 7 === 0 ? 'RUNNING' : i % 5 === 0 ? 'BLOCKED' : 'READY', priority: 50,
    assignedAgent: null, provider: null, dependencies: i > 3 ? [`task-n${i - 3}`, `task-n${Math.floor(i / 2)}`] : [], expectedOutputs: [], acceptanceCriteria: [], workflowRunId: null,
    attempts: 0, history: [], createdAt: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`, updatedAt: '2026-01-01',
  });

  it('draws a 500 node graph once and pans without re-laying it out', async () => {
    const graph = buildTaskGraph(Array.from({ length: 500 }, (_, i) => mk(i)));
    const layout = layoutTaskGraph(graph);
    const user = userEvent.setup();
    const t0 = performance.now();
    render(
      <Viewport label="Big graph" width={layout.width} height={layout.height} mini={[]} fitKey="big" help="">
        <GraphScene graph={graph} layout={layout} mode="dependencies" selected={null} onOpen={() => {}} marks={{}} />
      </Viewport>,
    );
    expect(document.querySelectorAll('[data-node]')).toHaveLength(500);
    expect(performance.now() - t0).toBeLessThan(5000);
    const first = document.querySelector('[data-node]')!;
    canvas().focus();
    await user.keyboard('{ArrowUp}{ArrowUp}+');
    expect(document.querySelector('[data-node]')).toBe(first);
  });
});
