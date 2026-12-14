// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ErrorBoundary } from '../src/components/shared/ErrorBoundary';
import { layeredLayout, MAX_EDGES } from '../src/utils/layered';
import { visibleText } from '../src/utils/visible';
import { mapApproval, mapTask, mapTaskDetail, mapTaskGraph, mapActivity, mapWorkflowRun } from '../src/services/api/mappers';

const OPT = { nodeW: 216, nodeH: 56, gapX: 88, gapY: 16 };

describe('A412-03: error boundary resets when its reset key changes', () => {
  afterEach(() => vi.restoreAllMocks());
  it('clears the error panel on navigation (new resetKey) without pressing retry', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    const Child = () => { if (fail) throw new Error('boom'); return <p>recovered</p>; };
    const { rerender } = render(<ErrorBoundary resetKey="/control?facet=a"><Child /></ErrorBoundary>);
    expect(screen.getByTestId('error-boundary')).toBeInTheDocument();
    fail = false;
    rerender(<ErrorBoundary resetKey="/control?facet=a"><Child /></ErrorBoundary>);
    expect(screen.getByTestId('error-boundary')).toBeInTheDocument(); // same key: the panel stays
    rerender(<ErrorBoundary resetKey="/control?facet=b"><Child /></ErrorBoundary>);
    expect(screen.queryByTestId('error-boundary')).toBeNull();
    expect(screen.getByText('recovered')).toBeInTheDocument();
  });
});

describe('A412-03: layered layout caps', () => {
  it('more than MAX_EDGES edges degrade the layout even when no routing points are needed', () => {
    // Complete bipartite graph between two layers: 65 x 65 = 4225 edges, all of span 1 (0 dummies).
    const a = Array.from({ length: 65 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 65 }, (_, i) => `b${i}`);
    const edges = a.flatMap((x) => b.map((y) => ({ from: x, to: y })));
    expect(edges.length).toBeGreaterThan(MAX_EDGES);
    const r = layeredLayout([...a, ...b], edges, OPT);
    expect(r.degraded).toBe(`${edges.length} dependencies exceed the ${MAX_EDGES} the full layout handles`);
    expect(r.crossings).toBe(-1);
    expect(r.pos.size).toBe(130);
  });

  it('just under the cap the same shape keeps the full layout', () => {
    const a = Array.from({ length: 63 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 63 }, (_, i) => `b${i}`);
    const edges = a.flatMap((x) => b.map((y) => ({ from: x, to: y })));
    expect(edges.length).toBeLessThanOrEqual(MAX_EDGES);
    expect(layeredLayout([...a, ...b], edges, OPT).degraded).toBeUndefined();
  });

  it('finds the deepest layer without spreading every node into one call (300000 nodes)', () => {
    const ids = Array.from({ length: 300_000 }, (_, i) => `n${i}`);
    const r = layeredLayout(ids, [{ from: 'n0', to: 'n1' }], OPT);
    expect(r.layers.length).toBe(2);
    expect(r.pos.size).toBe(300_000);
  }, 30_000);
});

describe('runtime strings shown to people: invisible and reordering characters are marked', () => {
  const RLO = '\u202E';
  it('visibleText marks bidi, zero width, controls and blank fillers, keeps tab, newline and ordinary text', () => {
    expect(visibleText(`deploy ${RLO}txt.exe`)).toBe('deploy \\u{202E}txt.exe');
    expect(visibleText('a\u200Bb\u2066c\u2069\u00AD\uFEFF')).toBe('a\\u{200B}b\\u{2066}c\\u{2069}\\u{00AD}\\u{FEFF}');
    expect(visibleText('x\u001b[31my\u0085\u0000')).toBe('x\\u{001B}[31my\\u{0085}\\u{0000}');
    expect(visibleText('\u3164\u115F\u034F\u2028')).toBe('\\u{3164}\\u{115F}\\u{034F}\\u{2028}');
    expect(visibleText('line 1\n\tline 2 é 日本 🚀')).toBe('line 1\n\tline 2 é 日本 🚀');
  });

  it('mappers mark task titles, reasons, approval fields, activity messages and graph titles but keep ids', () => {
    const t = mapTask({ id: `task-1`, title: `Fix ${RLO}gnp.exe`, blockedReason: `wait\u200B`, history: [{ to: 'BLOCKED', reason: `r${RLO}` }] });
    expect(t.title).toBe('Fix \\u{202E}gnp.exe');
    expect(t.blockedReason).toBe('wait\\u{200B}');
    expect(t.history[0].reason).toBe('r\\u{202E}');
    const a = mapApproval({ id: `apr-x${RLO}`, action: `rm -rf ${RLO}/ tmp`, target: `t\u2067`, scope: 's\u0007', context: `c${RLO}` });
    expect(a.id).toBe(`apr-x${RLO}`); // ids are used for API calls and stay exact
    expect(a.action).toBe('rm -rf \\u{202E}/ tmp');
    expect(a.target).toBe('t\\u{2067}');
    expect(a.scope).toBe('s\\u{0007}');
    expect(a.context).toBe('c\\u{202E}');
    expect(mapActivity({ message: `m${RLO}` }).message).toBe('m\\u{202E}');
    expect(mapWorkflowRun({ name: `w${RLO}`, blockers: [`b${RLO}`], stages: [{ key: 'k', title: `s${RLO}` }] })).toMatchObject({ name: 'w\\u{202E}', blockers: ['b\\u{202E}'], stages: [{ title: 's\\u{202E}' }] });
    const g = mapTaskGraph({ nodes: [{ id: 'task-2', title: `g${RLO}`, blockedReason: `x${RLO}` }], edges: [] });
    expect(g.nodes[0]).toMatchObject({ id: 'task-2', title: 'g\\u{202E}', blockedReason: 'x\\u{202E}' });
    const d = mapTaskDetail({ task: { id: 'task-3', title: 'ok' }, dependsOn: [{ id: 'task-4', title: `d${RLO}` }], missions: [{ id: 'm1', reason: `q${RLO}` }], approvals: [{ id: 'apr-1', action: `z${RLO}` }] });
    expect(d.dependsOn[0].title).toBe('d\\u{202E}');
    expect(d.missions[0].reason).toBe('q\\u{202E}');
    expect(d.approvals[0].action).toBe('z\\u{202E}');
  });
});
