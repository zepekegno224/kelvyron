// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Pure analysis of a dependency graph for the Dependency Explorer: execution waves (which
// unfinished tasks can progress together) and blockers ranked by how much work they hold back.
import type { TaskGraph, TaskGraphNode } from '../../types/domain';
import { detectCycles, paths } from '../../utils/taskGraph';
import { tr } from '../../i18n';
import { runtimeText } from '../../i18n/runtime';

const FINISHED = new Set(['COMPLETED', 'CANCELLED']);

export interface Waves {
  /** waves[0]: unfinished tasks with no unfinished dependency, so they can progress now, in parallel. */
  waves: TaskGraphNode[][];
  /** Unfinished tasks that can never start from this graph alone: in a cycle, behind a missing dependency, or behind a failed task. */
  stuck: { node: TaskGraphNode; why: 'cycle' | 'missing' | 'failed-upstream' }[];
}

/**
 * Waves over the unfinished part of the graph. A task's wave is one more than the deepest wave of
 * its unfinished dependencies. Dependencies outside the returned graph (hidden edges) are not known
 * here, so this is an upper bound on parallelism, stated as such in the UI.
 */
export function computeWaves(graph: Pick<TaskGraph, 'nodes' | 'edges' | 'missing'>): Waves {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const open = graph.nodes.filter((n) => !FINISHED.has(n.status));
  const openIds = new Set(open.map((n) => n.id));
  const inCycle = new Set(detectCycles(open.map((n) => n.id), graph.edges.filter((e) => openIds.has(e.from) && openIds.has(e.to))).flat());
  const missing = new Set(graph.missing.map((m) => m.to));
  const preds = new Map<string, string[]>();
  for (const e of graph.edges) if (openIds.has(e.to)) preds.set(e.to, [...(preds.get(e.to) ?? []), e.from]);

  const stuck = new Map<string, Waves['stuck'][number]['why']>();
  const level = new Map<string, number>();
  const visit = (id: string, trail: Set<string>): number => {
    if (level.has(id)) return level.get(id)!;
    if (stuck.has(id) || trail.has(id)) return -1;
    if (inCycle.has(id)) { stuck.set(id, 'cycle'); return -1; }
    if (missing.has(id)) { stuck.set(id, 'missing'); return -1; }
    trail.add(id);
    let l = 0;
    for (const p of preds.get(id) ?? []) {
      const pn = byId.get(p);
      if (!pn || FINISHED.has(pn.status)) continue;
      if (pn.status === 'FAILED') { stuck.set(id, 'failed-upstream'); trail.delete(id); return -1; }
      const pl = visit(p, trail);
      if (pl < 0) { if (!stuck.has(id)) stuck.set(id, stuck.get(p) === 'failed-upstream' || stuck.get(p) === 'missing' || stuck.get(p) === 'cycle' ? stuck.get(p)! : 'failed-upstream'); trail.delete(id); return -1; }
      l = Math.max(l, pl + 1);
    }
    trail.delete(id);
    level.set(id, l);
    return l;
  };
  for (const n of open) if (n.status !== 'FAILED') visit(n.id, new Set());
  const waves: TaskGraphNode[][] = [];
  for (const n of open) { const l = level.get(n.id); if (l !== undefined) (waves[l] ??= []).push(n); }
  for (const w of waves) w?.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return { waves: waves.filter(Boolean), stuck: [...stuck].map(([id, why]) => ({ node: byId.get(id)!, why })) };
}

export interface Blocker { node: TaskGraphNode; holds: number; reason: string }

/** Tasks that hold others back (blocked, failed, in review), ranked by unfinished downstream tasks. */
export function rankBlockers(graph: Pick<TaskGraph, 'nodes' | 'edges'>): Blocker[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return graph.nodes
    .filter((n) => n.status === 'BLOCKED' || n.status === 'FAILED' || n.status === 'REVIEW')
    .map((n) => {
      const down = [...paths(n.id, graph.edges).downstream].filter((id) => { const d = byId.get(id); return d && !FINISHED.has(d.status); });
      // Interface words (tr, called while rendering); a blockedReason from the runtime is shown as written.
      const reason = n.status === 'FAILED' ? tr('failed') : n.status === 'REVIEW' ? tr('waiting for a review or decision') : (n.blockedReason ? runtimeText(n.blockedReason) : tr('blocked'));
      return { node: n, holds: down.length, reason };
    })
    .sort((a, b) => b.holds - a.holds || a.node.id.localeCompare(b.node.id));
}

/** Nodes and edges to light on the canvas. */
export interface Highlight { nodes: Set<string>; edges: Set<string> }

/**
 * Critical path: the longest chain of unfinished tasks (by task count) through the dependency
 * graph, i.e. the sequence that bounds how soon the remaining work can finish. Edges inside a
 * cycle are ignored (a cycle has no finish). Ties keep the higher priority start.
 */
export function criticalPath(graph: Pick<TaskGraph, 'nodes' | 'edges'>): Highlight {
  const open = new Map(graph.nodes.filter((n) => !FINISHED.has(n.status)).map((n) => [n.id, n]));
  const cyc = new Set(detectCycles([...open.keys()], graph.edges.filter((e) => open.has(e.from) && open.has(e.to))).flat());
  const edges = graph.edges.filter((e) => open.has(e.from) && open.has(e.to) && !(cyc.has(e.from) && cyc.has(e.to)));
  const succ = new Map<string, string[]>();
  for (const e of edges) (succ.get(e.from) ?? succ.set(e.from, []).get(e.from)!).push(e.to);
  const memo = new Map<string, { len: number; next: string | null }>();
  const visit = (id: string, trail: Set<string>): number => {
    const m = memo.get(id); if (m) return m.len;
    if (trail.has(id)) return 0;
    trail.add(id);
    let best = { len: 1, next: null as string | null };
    for (const s of succ.get(id) ?? []) { const l = visit(s, trail) + 1; if (l > best.len) best = { len: l, next: s }; }
    trail.delete(id); memo.set(id, best); return best.len;
  };
  let start: string | null = null; let len = 0;
  for (const id of open.keys()) { const l = visit(id, new Set()); if (l > len || (l === len && start && open.get(id)!.priority > open.get(start)!.priority)) { len = l; start = id; } }
  const nodes = new Set<string>(); const lit = new Set<string>();
  for (let c = start; c; c = memo.get(c)?.next ?? null) { const nx = memo.get(c)?.next; nodes.add(c); if (nx) lit.add(`${c}>${nx}`); }
  return len > 1 ? { nodes, edges: lit } : { nodes: new Set(), edges: new Set() };
}

/** Blocker chains: every blocked, failed or in-review task with the unfinished work it holds back. */
export function blockerChains(graph: Pick<TaskGraph, 'nodes' | 'edges'>): Highlight {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const nodes = new Set<string>(); const edges = new Set<string>();
  for (const b of rankBlockers(graph)) {
    nodes.add(b.node.id);
    const down = paths(b.node.id, graph.edges).downstream;
    for (const id of down) if (!FINISHED.has(byId.get(id)?.status ?? 'COMPLETED')) nodes.add(id);
  }
  for (const e of graph.edges) if (nodes.has(e.from) && nodes.has(e.to)) edges.add(`${e.from}>${e.to}`);
  return { nodes, edges };
}
