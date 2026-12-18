// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { layeredLayout } from '../src/utils/layered';
import { layoutTaskGraph } from '../src/components/control/room/graphLayout';
import { GraphScene } from '../src/components/control/room/GraphScene';
import { CanvasSkeleton } from '../src/components/control/room/RoomUi';
import { Viewport } from '../src/components/control/room/Viewport';
import { fitProcessLayout, handoffPath, layoutProcess } from '../src/components/control/ProcessCanvas';
import { blockerChains, criticalPath } from '../src/components/control/flow';
import { buildTaskGraph } from '../src/utils/taskGraph';
import type { Task, WorkflowStage } from '../src/types/domain';
import { renderApp } from './helpers';

const mk = (id: string, deps: string[] = [], extra: Partial<Task> = {}): Task => ({
  id, title: `Task ${id}`, objective: '', projectId: 'p', type: 'generic', mode: 'GENERIC_MODE', status: 'READY', priority: 50,
  assignedAgent: null, provider: null, dependencies: deps, expectedOutputs: [], acceptanceCriteria: [], workflowRunId: null,
  attempts: 0, history: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01', ...extra,
});

describe('layered layout', () => {
  const opt = { nodeW: 100, nodeH: 40, gapX: 60, gapY: 20 };

  it('puts every edge left to right on longest-path layers', () => {
    const l = layeredLayout(['a', 'b', 'c', 'd'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'c' }, { from: 'c', to: 'd' }], opt);
    expect(['a', 'b', 'c', 'd'].map((id) => l.pos.get(id)!.layer)).toEqual([0, 1, 2, 3]);
    expect(l.routes.get('a>c')!.length).toBeGreaterThan(2);
  });

  it('removes avoidable crossings', () => {
    // Two chains whose input order crosses: a1 -> b2, a2 -> b1.
    const l = layeredLayout(['a1', 'a2', 'b1', 'b2'], [{ from: 'a1', to: 'b2' }, { from: 'a2', to: 'b1' }], opt);
    expect(l.crossings).toBe(0);
  });

  it('straightens a long chain', () => {
    const ids = ['s', 'm1', 'm2', 'm3', 'e', 'x'];
    const l = layeredLayout(ids, [{ from: 's', to: 'm1' }, { from: 'm1', to: 'm2' }, { from: 'm2', to: 'm3' }, { from: 'm3', to: 'e' }, { from: 's', to: 'x' }], opt);
    const ys = ['s', 'm1', 'm2', 'm3', 'e'].map((id) => l.pos.get(id)!.y);
    expect(new Set(ys.slice(1)).size).toBe(1);
  });

  it('survives cycles and reports the reversed edges', () => {
    const l = layeredLayout(['a', 'b'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }], opt);
    expect(l.reversed.size).toBe(1);
    expect(l.pos.size).toBe(2);
  });
});

describe('task graph clustering', () => {
  const runs = (n: number, run: string) => Array.from({ length: n }, (_, i) => mk(`${run}-${i}`, [], { workflowRunId: run }));

  it('frames each run, and folds many unlinked tasks into one cluster that can be expanded', () => {
    const tasks = [...runs(20, 'run-a'), mk('l1', [], { workflowRunId: 'run-b' }), mk('l2', ['l1'], { workflowRunId: 'run-b' })];
    const graph = buildTaskGraph(tasks);
    const folded = layoutTaskGraph(graph, { groupByRun: true });
    const a = folded.groups.find((g) => g.key === 'run-a')!;
    expect(a.folded).toBe(20);
    expect(folded.pos.has('run-a-0')).toBe(false);
    const open = layoutTaskGraph(graph, { groupByRun: true, expanded: new Set(['run-a']) });
    expect(open.pos.has('run-a-0')).toBe(true);

    render(<svg><GraphScene graph={graph} layout={folded} mode="dependencies" selected={null} onOpen={() => {}} marks={{}} onToggleGroup={() => {}} /></svg>);
    expect(document.querySelector('[data-cluster]')).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('critical path and blocker chains', () => {
  const graph = buildTaskGraph([
    mk('a'), mk('b', ['a']), mk('c', ['b']), mk('c2', ['c']), mk('d', ['a']),
    mk('done', [], { status: 'COMPLETED' }), mk('e', ['done']),
    mk('blk', [], { status: 'BLOCKED' }), mk('f', ['blk']), mk('g', ['f']),
  ]);

  it('follows the longest unfinished chain', () => {
    const cp = criticalPath(graph);
    expect([...cp.nodes].sort()).toEqual(['a', 'b', 'c', 'c2']);
    expect(cp.edges.has('a>b')).toBe(true);
    expect(cp.nodes.has('done')).toBe(false);
  });

  it('lights what each blocker holds back', () => {
    const bc = blockerChains(graph);
    expect(bc.nodes.has('blk')).toBe(true);
    expect(bc.nodes.has('g')).toBe(true);
  });
});

describe('process map v3', () => {
  const stage = (key: string, dependsOn: string[], extra: Partial<WorkflowStage> = {}): WorkflowStage =>
    ({ key, title: key, kind: 'SEQUENTIAL', status: 'DRAFT', taskIds: [`t-${key}`], agents: [], dependsOn, ...extra } as WorkflowStage);

  it('lays a gate without tasks as a diamond and parallel stages in one lane', () => {
    const l = layoutProcess([stage('a', []), stage('gate', ['a'], { taskIds: [], gate: 'g' }), stage('b', ['gate']), stage('c', ['gate'])]);
    expect(l.boxes.get('gate')!.gate).toBe(true);
    expect(l.boxes.get('b')!.col).toBe(l.boxes.get('c')!.col);
    expect(l.lanes.find((x) => x.stages.length === 2)).toBeTruthy();
  });

  it('wraps a long process into balanced rows that read left to right, top to bottom', () => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((k, i, all) => stage(k, i ? [all[i - 1]] : []));
    const one = layoutProcess(six);
    expect(one.rows).toHaveLength(1);
    const two = layoutProcess(six, 4); // 6 lanes, at most 4 a row: balanced as 3 + 3
    expect(two.rows).toHaveLength(2);
    expect(two.lanes.filter((l) => l.row === 0).map((l) => l.stages[0])).toEqual(['a', 'b', 'c']);
    expect(two.boxes.get('d')!.row).toBe(1);
    expect(two.boxes.get('d')!.x).toBe(two.boxes.get('a')!.x);
    expect(two.boxes.get('d')!.y).toBeGreaterThan(two.boxes.get('c')!.y + two.boxes.get('c')!.h);
    expect(two.width).toBeLessThan(one.width);
    // End follows the last lane of the last row; Start stays on the first row.
    expect(two.end.y).toBeGreaterThan(two.start.y);
    expect(two.end.x).toBeGreaterThan(two.boxes.get('f')!.x);
    // A hand-off to the next row goes down through the gap between the rows, not across cards.
    const rowEnd = two.rows[0].y + two.rows[0].h;
    const d = handoffPath({ x: 10, y: 30, row: 0, side: 20 }, { x: 5, y: rowEnd + 80, row: 1, side: 0 }, two);
    expect(d).toContain(`${rowEnd + 24}`);
  });

  it('picks the row count that shows the whole process largest in the free area', () => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((k, i, all) => stage(k, i ? [all[i - 1]] : []));
    expect(fitProcessLayout(six, 4000, 400).rows).toHaveLength(1); // wide screen: one row
    expect(fitProcessLayout(six, 1000, 700).rows.length).toBeGreaterThan(1); // narrower: wraps
  });

  it('counts the followed run\'s deliverables, not every deliverable', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?facet=deliverables&run=run-cr-0031');
    // The page is loaded when first opened: wait for it.
    const summary = await screen.findByRole('region', { name: 'Deliverables summary' });
    expect(await within(summary).findByText(/from Cross-provider implementation and review/)).toBeInTheDocument();
    expect(within(summary).getByText(/in all/)).toBeInTheDocument();
  });

  it('shows a progress fill and marks the current stage', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?run=run-sd-0142');
    const map = await screen.findByTestId('process-canvas');
    expect(map.querySelector('[data-current]')).toHaveAttribute('data-stage', 'implement');
    expect(map.querySelectorAll('[data-progress]').length).toBeGreaterThan(0);
  });
});

describe('room HUD and camera', () => {
  it('puts the facet context in the HUD, not over the canvas', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?run=run-sd-0142');
    const status = await screen.findByRole('region', { name: 'Run status' });
    expect(within(screen.getByTestId('room-context')).getByRole('region', { name: 'Run status' })).toBe(status);
  });

  it('moves the camera to a selected task', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies&run=run-sd-0142');
    const canvas = await screen.findByTestId('room-canvas');
    const before = canvas.getAttribute('data-pan');
    const g = await screen.findByRole('group', { name: 'Task dependency graph' });
    const last = [...g.querySelectorAll('[data-node]')].at(-1)!;
    fireEvent.click(last);
    await waitFor(() => expect(canvas.getAttribute('data-pan')).not.toBe(before));
  });

  it('switches to simplified shapes when zoomed far out', async () => {
    render(<Viewport label="v" width={4000} height={3000} mini={[]} fitKey="k" help=""><g /></Viewport>);
    const canvas = screen.getByTestId('room-canvas');
    for (let i = 0; i < 12; i++) fireEvent.click(screen.getByRole('button', { name: /Zoom out/ }));
    expect(canvas).toHaveAttribute('data-lod', 'far');
  });

  it('shows a skeleton while loading', () => {
    render(<CanvasSkeleton label="Loading the dependency graph" />);
    expect(screen.getByRole('status', { name: 'Loading the dependency graph' })).toHaveAttribute('aria-busy', 'true');
  });

  it('offers critical path and blocker highlights on the dependency map', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies&run=run-sd-0142');
    const select = await screen.findByRole('combobox', { name: /Highlight/ });
    fireEvent.change(select, { target: { value: 'critical' } });
    const g = await screen.findByRole('group', { name: 'Task dependency graph' });
    await waitFor(() => expect(g).toHaveAttribute('data-highlight', 'on'));
  });
});
