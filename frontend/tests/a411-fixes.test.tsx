// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import * as demoData from '../src/services/demo/demo-data';
import { facetFrom } from '../src/components/control/trace';
import { layeredLayout, MAX_DUMMIES } from '../src/utils/layered';
import { layoutTaskGraph } from '../src/components/control/room/graphLayout';
import { layoutGraph } from '../src/utils/taskGraph';
import { ErrorBoundary } from '../src/components/shared/ErrorBoundary';
import type { TaskGraph, TaskGraphNode } from '../src/types/domain';
import { renderApp } from './helpers';

const OPT = { nodeW: 216, nodeH: 56, gapX: 88, gapY: 16 };

/** 500 nodes: a chain (so layers span 0..499) plus many long skip edges and back edges. */
function adversarial(n = 500) {
  const ids = Array.from({ length: n }, (_, i) => `t${i}`);
  const edges: { from: string; to: string }[] = [];
  for (let i = 0; i + 1 < n; i++) edges.push({ from: ids[i], to: ids[i + 1] });
  for (let i = 0; i < n / 2; i++) edges.push({ from: ids[i], to: ids[i + n / 2] });
  for (let i = 0; i < n; i += 3) for (let k = 7; k < n; k += 37) edges.push({ from: ids[i], to: ids[(i + k) % n] });
  return { ids, edges };
}

describe('A411-04: facet lookups ignore inherited properties', () => {
  it('facetFrom maps prototype member names to null and keeps real facets and aliases', () => {
    for (const v of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) expect(facetFrom(v)).toBeNull();
    expect(facetFrom('process')).toBe('process');
    expect(facetFrom('graph')).toBe('dependencies');
  });

  for (const v of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    it(`/control?facet=${v} renders the default facet`, async () => {
      renderApp(new DemoRuntimeAdapter(), `/control?facet=${v}`);
      const room = await screen.findByTestId('control-room');
      expect(room.getAttribute('data-facet')).toBe('process');
      expect(screen.queryByTestId('error-boundary')).toBeNull();
      expect(screen.queryByText(/Unexpected Application Error/)).toBeNull();
    });
  }
});

describe('A411-05: layered layout survives dense long-edge graphs', () => {
  it('lays out 500 nodes with long edges without throwing, degraded and in reasonable time', () => {
    const { ids, edges } = adversarial();
    const t0 = performance.now();
    const r = layeredLayout(ids, edges, OPT);
    const ms = performance.now() - t0;
    expect(r.degraded).toMatch(/limit|exceed/);
    expect(r.pos.size).toBe(500);
    expect(r.routes.size).toBeGreaterThan(0);
    for (const p of r.pos.values()) { expect(Number.isFinite(p.x)).toBe(true); expect(Number.isFinite(p.y)).toBe(true); }
    expect(ms).toBeLessThan(10_000);
  });

  it('handles a dense cyclic graph (every node to many others) and a too-many-edges graph', () => {
    const ids = Array.from({ length: 200 }, (_, i) => `c${i}`);
    const edges = ids.flatMap((a, i) => ids.filter((_, j) => j !== i && (i * 7 + j) % 5 === 0).map((b) => ({ from: a, to: b })));
    expect(edges.length).toBeGreaterThan(4000);
    const r = layeredLayout(ids, edges, OPT);
    expect(r.degraded).toBeTruthy();
    expect(r.pos.size).toBe(200);
  });

  it('keeps the full layout (not degraded) for an ordinary graph, and dummy ids never collide with real ids', () => {
    const ids = ['a', 'b', 'c', 'd', '\u0000d0'];
    const r = layeredLayout(ids, [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'c' }, { from: 'c', to: 'd' }, { from: 'a', to: '\u0000d0' }], OPT);
    expect(r.degraded).toBeUndefined();
    expect(r.crossings).toBeGreaterThanOrEqual(0);
    expect(r.routes.get('a>c')!.length).toBe(4); // one dummy point pair on the long edge
    expect(r.pos.size).toBe(5);
    expect(MAX_DUMMIES).toBeGreaterThan(0);
  });

  it('routes ids that contain the ">" separator under their own key', () => {
    const r = layeredLayout(['p>q', 'r', 's'], [{ from: 'p>q', to: 'r' }, { from: 'r', to: 's' }, { from: 's', to: 'p>q' }], OPT);
    expect([...r.routes.keys()].sort()).toEqual(['p>q>r', 'r>s', 's>p>q']);
    expect(r.reversed.size).toBe(1);
  });

  it('layoutGraph handles a 20000 long chain without recursion', () => {
    const ids = Array.from({ length: 20000 }, (_, i) => `n${i}`);
    const edges = ids.slice(1).map((id, i) => ({ from: ids[i], to: id }));
    expect(layoutGraph(ids, edges).layers.length).toBe(20000);
  });

  it('the dependencies facet shows a notice instead of crashing on the adversarial graph', async () => {
    const { ids, edges } = adversarial();
    const nodes: TaskGraphNode[] = ids.map((id) => ({ id, title: id, status: 'READY', priority: 50, assignedAgent: null, blockedReason: null, dependencies: [], workflowRunId: null }));
    const graph: TaskGraph = { nodes, edges, missing: [], hiddenEdges: 0, focus: null, depth: null, total: nodes.length, truncated: false, limit: 500 };
    expect(layoutTaskGraph(graph).degraded).toBeTruthy();
    class Dense extends DemoRuntimeAdapter { getTaskGraph = async () => structuredClone(graph); }
    renderApp(new Dense(), '/control?facet=dependencies&scope=all');
    expect(await screen.findByTestId('layout-degraded', {}, { timeout: 15_000 })).toHaveTextContent(/Simplified layout/);
    expect(screen.queryByTestId('error-boundary')).toBeNull();
    expect(screen.queryByText(/Maximum call stack/)).toBeNull();
  }, 30_000);
});

describe('error boundary', () => {
  afterEach(() => vi.restoreAllMocks());
  it('catches a thrown child, shows an in-page panel and retries', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    const Child = () => { if (fail) throw new Error('boom'); return <p>recovered</p>; };
    function Host() { const [n] = useState(0); return <div><p>outside {n}</p><ErrorBoundary label="Control center"><Child /></ErrorBoundary></div>; }
    render(<Host />);
    expect(screen.getByTestId('error-boundary')).toHaveTextContent('Control center could not be displayed');
    expect(screen.getByText('boom')).toBeInTheDocument();
    expect(screen.getByText('outside 0')).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('recovered')).toBeInTheDocument();
  });
});

describe('A411-09: ids are encoded in links', () => {
  it('an approval task id with query metacharacters is encoded in the href', async () => {
    const a = demoData.demoApprovals[0];
    const saved = a.taskId;
    a.taskId = 'task&x=1#h';
    try {
      renderApp(new DemoRuntimeAdapter(), `/approvals?id=${a.id}`);
      await waitFor(() => expect(screen.getAllByText('task&x=1#h').some((el) => el.closest('a'))).toBe(true));
      const link = screen.getAllByText('task&x=1#h').map((el) => el.closest('a')).find(Boolean)!;
      expect(link.getAttribute('href')).toBe('/tasks?id=task%26x%3D1%23h');
    } finally { a.taskId = saved; }
  });

  it('no source file interpolates a raw id into a link query', () => {
    const sources = import.meta.glob('../src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    const bad = Object.entries(sources).flatMap(([f, text]) => text.split('\n').filter((l) => /\?id=\$\{(?!encodeURIComponent)/.test(l) || /to=\{`\/workflows\/\$\{(?!encodeURIComponent)/.test(l)).map((l) => `${f}: ${l.trim()}`));
    expect(bad).toEqual([]);
  });
});
