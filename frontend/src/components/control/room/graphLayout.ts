// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { TaskGraph, TaskGraphNode } from '../../../types/domain';
import { detectCycles } from '../../../utils/taskGraph';
import { layeredLayout, type Point } from '../../../utils/layered';
import { tr } from '../../../i18n';

export const NODE_W = 216; export const NODE_H = 56;
const GAP_X = 88; const GAP_Y = 16;
const PAD = 24; const LABEL_H = 40; const GROUP_GAP = 56;
/** Unlinked tasks of a group beyond this count are folded into one cluster node until expanded. */
export const FOLD_AT = 12;
export const CLUSTER_W = 280; export const CLUSTER_H = 72;
const GRID_COLS = 4;

export interface GraphGroup {
  key: string; label: string; x: number; y: number; w: number; h: number;
  /** Tasks in the group. */
  count: number;
  /** Unlinked tasks folded into a cluster node (0 when shown). */
  folded: number; foldedSummary: string;
  cluster: { x: number; y: number } | null;
  framed: boolean;
  /** Unfolded on request and can be folded again. */
  foldable: boolean;
}

export interface GraphLayout {
  pos: Map<string, { x: number; y: number }>;
  /** Keyboard neighbours: up and down in the same column, left a dependency, right a dependent. */
  nav: Map<string, { up?: string; down?: string; left?: string; right?: string }>;
  routes: Map<string, Point[]>;
  groups: GraphGroup[];
  width: number; height: number;
  cycles: string[][]; cycleEdges: Set<string>;
  /** Crossings left by the layered layout (sum over groups; -1 when not counted). */
  crossings: number;
  /** Set when a group was too large for the full layered layout (simplified routing). */
  degraded?: string;
}

export interface GraphLayoutOptions {
  /** Cluster tasks by workflow run (used when no run is selected). */
  groupByRun?: boolean;
  runNames?: Map<string, string>;
  /** Group keys whose unlinked tasks are unfolded. */
  expanded?: ReadonlySet<string>;
}

const FINISHED = new Set(['COMPLETED', 'CANCELLED']);
const summary = (nodes: TaskGraphNode[]) => {
  const c = new Map<string, number>();
  for (const n of nodes) c.set(n.status, (c.get(n.status) ?? 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1]).map(([s, k]) => `${k} ${s.toLowerCase()}`).join(', ');
};

/**
 * Lays out a task graph for the canvas: optional clusters per workflow run, each cluster laid out
 * by the layered algorithm (src/utils/layered.ts), its unlinked tasks in a compact grid (or folded
 * into one cluster node when many), clusters stacked with the busiest first. Pure; memoize it.
 */
export function layoutTaskGraph(graph: Pick<TaskGraph, 'nodes' | 'edges'>, opt: GraphLayoutOptions = {}): GraphLayout {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const groupOf = (n: TaskGraphNode) => (opt.groupByRun ? n.workflowRunId ?? '' : 'all');
  const groups = new Map<string, TaskGraphNode[]>();
  for (const n of graph.nodes) (groups.get(groupOf(n)) ?? groups.set(groupOf(n), []).get(groupOf(n))!).push(n);
  const linked = new Set<string>();
  for (const e of graph.edges) if (byId.has(e.from) && byId.has(e.to)) { linked.add(e.from); linked.add(e.to); }
  const open = (ns: TaskGraphNode[]) => ns.filter((n) => !FINISHED.has(n.status)).length;
  const order = [...groups.keys()].sort((a, b) => (a === '' ? 1 : 0) - (b === '' ? 1 : 0) || open(groups.get(b)!) - open(groups.get(a)!) || a.localeCompare(b));

  const pos = new Map<string, { x: number; y: number }>();
  const nav = new Map<string, { up?: string; down?: string; left?: string; right?: string }>();
  const routes = new Map<string, Point[]>();
  const out: GraphGroup[] = [];
  let top = 0; let width = 0; let crossings = 0; let degraded: string | undefined;
  const framed = !!opt.groupByRun;

  for (const g of order) {
    const nodes = groups.get(g)!;
    const ids = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
    const withLinks = nodes.filter((n) => linked.has(n.id)).map((n) => n.id);
    const alone = nodes.filter((n) => !linked.has(n.id));
    const fold = alone.length > FOLD_AT && !opt.expanded?.has(g);
    const ox = framed ? PAD : 0; let oy = top + (framed ? LABEL_H : 0);
    let w = 0;
    if (withLinks.length) {
      const L = layeredLayout(withLinks, edges, { nodeW: NODE_W, nodeH: NODE_H, gapX: GAP_X, gapY: GAP_Y });
      crossings = crossings < 0 || L.crossings < 0 ? -1 : crossings + L.crossings;
      if (L.degraded) degraded ??= L.degraded;
      for (const [id, p] of L.pos) pos.set(id, { x: ox + p.x, y: oy + p.y });
      for (const [k, pts] of L.routes) routes.set(k, pts.map((p) => ({ x: ox + p.x, y: oy + p.y })));
      L.layers.forEach((layer) => layer.forEach((id, i) => nav.set(id, { up: layer[i - 1], down: layer[i + 1] })));
      w = L.width; oy += L.height + (alone.length ? 32 : 0);
    }
    let cluster: GraphGroup['cluster'] = null;
    if (fold) { cluster = { x: ox, y: oy }; oy += CLUSTER_H; w = Math.max(w, CLUSTER_W); }
    else if (alone.length) {
      const sorted = [...alone].sort((a, b) => Number(FINISHED.has(a.status)) - Number(FINISHED.has(b.status)) || b.priority - a.priority || a.id.localeCompare(b.id));
      const cols = Math.min(GRID_COLS, sorted.length);
      sorted.forEach((n, i) => {
        const c = i % cols; const r = Math.floor(i / cols);
        pos.set(n.id, { x: ox + c * (NODE_W + GAP_X / 2), y: oy + r * (NODE_H + GAP_Y) });
        nav.set(n.id, { up: sorted[i - cols]?.id, down: sorted[i + cols]?.id, left: c > 0 ? sorted[i - 1].id : undefined, right: c < cols - 1 ? sorted[i + 1]?.id : undefined });
      });
      const rows = Math.ceil(sorted.length / cols);
      oy += rows * NODE_H + (rows - 1) * GAP_Y; w = Math.max(w, cols * NODE_W + (cols - 1) * (GAP_X / 2));
    }
    const h = oy - top + (framed ? PAD : 0);
    const label = !opt.groupByRun ? '' : g === '' ? tr('Not in a workflow run') : opt.runNames?.get(g) ?? g;
    out.push({ key: g || '(none)', label, x: 0, y: top, w: w + (framed ? PAD * 2 : 0), h, count: nodes.length, folded: fold ? alone.length : 0, foldedSummary: fold ? summary(alone) : '', cluster, framed, foldable: !fold && alone.length > FOLD_AT });
    width = Math.max(width, w + (framed ? PAD * 2 : 0));
    top += h + GROUP_GAP;
  }
  // Left and right follow links (first dependency, first dependent) where there are some.
  for (const e of graph.edges) {
    if (!pos.has(e.from) || !pos.has(e.to)) continue;
    const a = nav.get(e.from) ?? {}; const b = nav.get(e.to) ?? {};
    if (!a.right) a.right = e.to;
    if (!b.left) b.left = e.from;
    nav.set(e.from, a); nav.set(e.to, b);
  }
  // Cross-cluster edges (rare): a soft curve between the two cards.
  for (const e of graph.edges) {
    const k = `${e.from}>${e.to}`;
    if (routes.has(k)) continue;
    const a = pos.get(e.from); const b = pos.get(e.to);
    if (a && b) routes.set(k, [{ x: a.x + NODE_W, y: a.y + NODE_H / 2 }, { x: b.x, y: b.y + NODE_H / 2 }]);
  }
  const visibleIds = graph.nodes.filter((n) => pos.has(n.id)).map((n) => n.id);
  const cycles = detectCycles(visibleIds, graph.edges.filter((e) => pos.has(e.from) && pos.has(e.to)));
  const cycleEdges = new Set<string>();
  for (const c of cycles) { const s = new Set(c); for (const e of graph.edges) if (s.has(e.from) && s.has(e.to)) cycleEdges.add(`${e.from}>${e.to}`); }
  return { pos, nav, routes, groups: out, width: Math.max(width, NODE_W), height: Math.max(NODE_H, top - GROUP_GAP), cycles, cycleEdges, crossings, ...(degraded ? { degraded } : {}) };
}
