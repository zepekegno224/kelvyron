// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Pure functions for the cross-cutting task view: dependency graph building (same rules as
// GET /tasks/graph and GET /tasks/{id}, used by the demo adapter), cycle detection, a layered DAG
// layout for the SVG graph, upstream and downstream paths, and the "why is it blocked" explanation.
import type { Approval, CriterionStatusValue, Deliverable, Mission, Task, TaskComment, TaskDetail, TaskGraph, TaskGraphNode, TaskIntervention, TaskRef } from '../types/domain';
import { tr } from '../i18n';
import { statusWord } from './format';
import { runtimeText } from '../i18n/runtime';

export const GRAPH_MAX_NODES = 500;
export const MAX_RELATED = 200;
const FINISHED = new Set(['COMPLETED', 'CANCELLED']);
type Edge = { from: string; to: string };

function index(all: Task[]) {
  const byId = new Map(all.map((t) => [t.id, t]));
  const dependents = new Map<string, string[]>();
  for (const t of all) for (const d of t.dependencies) dependents.set(d, [...(dependents.get(d) ?? []), t.id]);
  return { byId, up: (id: string) => byId.get(id)?.dependencies ?? [], down: (id: string) => dependents.get(id) ?? [] };
}

/** Breadth-first walk; returns ids with their distance, nearest first. */
export function walk(start: string, next: (id: string) => string[], maxDepth: number, max = MAX_RELATED) {
  const depth = new Map<string, number>(); let frontier = [start]; let truncated = false;
  for (let d = 1; d <= maxDepth && frontier.length; d++) {
    const out: string[] = [];
    for (const id of frontier) for (const n of next(id)) {
      if (n === start || depth.has(n)) continue;
      if (depth.size >= max) { truncated = true; break; }
      depth.set(n, d); out.push(n);
    }
    frontier = out;
  }
  return { ids: [...depth.keys()], depth, truncated };
}

const ref = (t: Task | undefined, id: string, depth: number | null = null): TaskRef => (t
  ? { id: t.id, title: t.title, status: t.status, assignedAgent: t.assignedAgent, blockedReason: t.blockedReason ?? null, dependencies: t.dependencies, missing: false, depth }
  : { id, title: null, status: null, assignedAgent: null, blockedReason: null, dependencies: [], missing: true, depth });
const node = (t: Task): TaskGraphNode => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, assignedAgent: t.assignedAgent, blockedReason: t.blockedReason ?? null, dependencies: t.dependencies, workflowRunId: t.workflowRunId, dueAt: t.dueAt ?? null, interventionApprovalId: t.interventionApprovalId ?? null });

/** Same contract as GET /tasks/graph. */
export function buildTaskGraph(all: Task[], { focus = null, depth = 2 }: { focus?: string | null; depth?: number } = {}): TaskGraph {
  const ix = index(all);
  let ids: string[]; let truncated = false;
  if (focus) {
    if (!ix.byId.has(focus)) throw new Error(tr('Task not found.'));
    const up = walk(focus, ix.up, depth, GRAPH_MAX_NODES); const down = walk(focus, ix.down, depth, GRAPH_MAX_NODES);
    ids = [focus, ...new Set([...up.ids, ...down.ids])].filter((i) => ix.byId.has(i));
    truncated = up.truncated || down.truncated || ids.length > GRAPH_MAX_NODES;
    ids = ids.slice(0, GRAPH_MAX_NODES);
  } else {
    const ordered = [...all].sort((a, b) => (Number(FINISHED.has(a.status)) - Number(FINISHED.has(b.status))) || b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : -1));
    truncated = ordered.length > GRAPH_MAX_NODES;
    ids = ordered.slice(0, GRAPH_MAX_NODES).map((t) => t.id);
  }
  const inGraph = new Set(ids);
  const edges: Edge[] = []; const missing: Edge[] = []; let hiddenEdges = 0;
  for (const id of ids) for (const d of ix.up(id)) {
    if (!ix.byId.has(d)) missing.push({ from: d, to: id });
    else if (inGraph.has(d)) edges.push({ from: d, to: id });
    else hiddenEdges++;
  }
  for (const id of ids) for (const d of ix.down(id)) if (!inGraph.has(d)) hiddenEdges++;
  return { nodes: ids.map((i) => node(ix.byId.get(i)!)), edges, missing, hiddenEdges, focus: focus ?? null, depth: focus ? depth : null, total: all.length, truncated, limit: GRAPH_MAX_NODES };
}

/** The approval a BLOCKED task waits for: the stored link, else the one named in its blocked reason. */
export function interventionFor(t: Pick<Task, 'status' | 'blockedReason' | 'interventionApprovalId'>, approvals: Approval[]): TaskIntervention | null {
  if (t.status !== 'BLOCKED') return null;
  const id = t.interventionApprovalId ?? /^awaiting approval (apr-[A-Za-z0-9_-]+)/.exec(t.blockedReason ?? '')?.[1];
  if (!id) return null;
  const a = approvals.find((x) => x.id === id);
  return { kind: 'approval', approvalId: id, found: Boolean(a), status: a?.status ?? null, action: a?.action ?? null, target: a?.target ?? null };
}

/** Same contract as GET /tasks/{id}. */
export function buildTaskDetail(all: Task[], id: string, related: { approvals: Approval[]; missions: Mission[]; deliverables: (Deliverable & { taskId: string })[]; maxRetries?: number; notes?: Record<string, { comments: TaskComment[]; criteria?: CriterionStatusValue[] }> }): TaskDetail {
  const ix = index(all);
  const t = ix.byId.get(id);
  if (!t) throw new Error(tr('Task not found.'));
  const up = walk(id, ix.up, 50); const down = walk(id, ix.down, 50);
  const notes = related.notes?.[id];
  return {
    task: { ...t, validation: { status: t.status === 'FAILED' ? 'FAIL' : t.status === 'COMPLETED' ? 'PASS' : 'UNKNOWN', requirements: [] }, maxRetries: related.maxRetries ?? 2, gate: t.type === 'gate' ? t.title : null, deliverable: null, files: [], completedAt: t.status === 'COMPLETED' ? t.updatedAt : null },
    dependsOn: t.dependencies.map((d) => ref(ix.byId.get(d), d)),
    upstream: up.ids.map((u) => ref(ix.byId.get(u), u, up.depth.get(u) ?? null)), upstreamTruncated: up.truncated,
    blocks: ix.down(id).map((d) => ref(ix.byId.get(d), d)),
    downstream: down.ids.map((d) => ref(ix.byId.get(d), d, down.depth.get(d) ?? null)), downstreamTruncated: down.truncated,
    approvals: related.approvals.filter((a) => a.taskId === id).sort((x, y) => Number(x.status !== 'PENDING') - Number(y.status !== 'PENDING') || y.requestedAt.localeCompare(x.requestedAt)),
    missions: related.missions.filter((m) => (m as Mission & { taskId?: string }).taskId === id),
    missionsTotal: related.missions.filter((m) => (m as Mission & { taskId?: string }).taskId === id).length,
    deliverables: related.deliverables.filter((d) => d.taskId === id).map(({ taskId: _t, ...d }) => d),
    comments: notes?.comments ?? [],
    commentsTotal: notes?.comments.length ?? 0,
    acceptanceCriteriaStatus: t.acceptanceCriteria.map((criterion, index) => ({ index, criterion, status: notes?.criteria?.[index] ?? 'PENDING', by: notes?.criteria?.[index] ? 'human' : null, at: null, note: null })),
    intervention: interventionFor(t, related.approvals),
    startability: null, executionPlan: null, executions: [], executionsTotal: 0,
    notTracked: [],
  };
}

// ---------------------------------------------------------------- cycles and layout

/** Strongly connected components with more than one node (or a self loop): the dependency cycles. Tarjan, iterative. */
export function detectCycles(ids: string[], edges: Edge[]): string[][] {
  const out = new Map<string, string[]>();
  for (const id of ids) out.set(id, []);
  const self = new Set<string>();
  for (const e of edges) { if (out.has(e.from) && out.has(e.to)) out.get(e.from)!.push(e.to); if (e.from === e.to) self.add(e.from); }
  let counter = 0; const idx = new Map<string, number>(); const low = new Map<string, number>(); const stack: string[] = []; const on = new Set<string>();
  const cycles: string[][] = [];
  for (const start of ids) {
    if (idx.has(start)) continue;
    const work: [string, number][] = [[start, 0]];
    idx.set(start, counter); low.set(start, counter); counter++; stack.push(start); on.add(start);
    while (work.length) {
      const [v, i] = work[work.length - 1];
      const next = out.get(v)!;
      if (i < next.length) {
        work[work.length - 1][1]++;
        const w = next[i];
        if (!idx.has(w)) { idx.set(w, counter); low.set(w, counter); counter++; stack.push(w); on.add(w); work.push([w, 0]); }
        else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
      } else {
        work.pop();
        if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p)!, low.get(v)!)); }
        if (low.get(v) === idx.get(v)) {
          const comp: string[] = [];
          let w: string;
          do { w = stack.pop()!; on.delete(w); comp.push(w); } while (w !== v);
          if (comp.length > 1 || self.has(v)) cycles.push(comp.sort());
        }
      }
    }
  }
  return cycles;
}

export interface Layout {
  pos: Map<string, { x: number; y: number; layer: number; order: number }>;
  layers: string[][];
  width: number; height: number;
  cycles: string[][];
  /** Edges inside a cycle, keyed "from>to". */
  cycleEdges: Set<string>;
}

export const NODE_W = 188; export const NODE_H = 52; const GAP_X = 64; const GAP_Y = 18; const PAD = 16;

/**
 * Layered layout: dependencies on the left, dependents on the right. Each cycle is collapsed to one
 * layer slot (its members stack in the same layer), layers come from the longest path, and the
 * order inside a layer follows the average position of the dependencies (one barycenter pass), then id.
 */
export function layoutGraph(ids: string[], edges: Edge[]): Layout {
  const cycles = detectCycles(ids, edges);
  const comp = new Map<string, string>();
  for (const id of ids) comp.set(id, id);
  for (const c of cycles) for (const id of c) comp.set(id, c[0]);
  const cycleEdges = new Set(edges.filter((e) => comp.has(e.from) && comp.get(e.from) === comp.get(e.to)).map((e) => `${e.from}>${e.to}`));
  const preds = new Map<string, Set<string>>();
  for (const id of ids) preds.set(comp.get(id)!, preds.get(comp.get(id)!) ?? new Set());
  for (const e of edges) {
    const a = comp.get(e.from); const b = comp.get(e.to);
    if (a && b && a !== b) preds.get(b)!.add(a);
  }
  const layerOf = new Map<string, number>();
  const visiting = new Set<string>();
  // Iterative post-order walk over the predecessors (no recursion: deep chains must not overflow).
  const layer = (start: string): number => {
    const stack: { c: string; it: Iterator<string> }[] = [];
    const enter = (c: string) => { visiting.add(c); stack.push({ c, it: (preds.get(c) ?? new Set<string>()).values() }); };
    if (!layerOf.has(start)) enter(start);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const nx = top.it.next();
      if (!nx.done) {
        const p = nx.value;
        if (!layerOf.has(p) && !visiting.has(p)) enter(p); // a visiting p cannot happen after condensation
        continue;
      }
      let l = 0;
      for (const p of preds.get(top.c) ?? []) l = Math.max(l, (layerOf.get(p) ?? -1) + 1);
      visiting.delete(top.c); layerOf.set(top.c, l); stack.pop();
    }
    return layerOf.get(start)!;
  };
  const layers: string[][] = [];
  for (const id of [...ids].sort()) { const l = layer(comp.get(id)!); (layers[l] ??= []).push(id); }
  const order = new Map<string, number>();
  layers.forEach((ls, li) => {
    if (li > 0) {
      const bary = (id: string) => {
        const ps = edges.filter((e) => e.to === id && order.has(e.from)).map((e) => order.get(e.from)!);
        return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : Number.MAX_SAFE_INTEGER;
      };
      ls.sort((a, b) => bary(a) - bary(b) || (a < b ? -1 : 1));
    }
    ls.forEach((id, i) => order.set(id, i));
  });
  const pos = new Map<string, { x: number; y: number; layer: number; order: number }>();
  layers.forEach((ls, li) => ls.forEach((id, i) => pos.set(id, { x: PAD + li * (NODE_W + GAP_X), y: PAD + i * (NODE_H + GAP_Y), layer: li, order: i })));
  let tallest = 0;
  for (const l of layers) if (l && l.length > tallest) tallest = l.length;
  return { pos, layers, cycles, cycleEdges, width: PAD * 2 + Math.max(1, layers.length) * (NODE_W + GAP_X) - GAP_X, height: PAD * 2 + Math.max(1, tallest) * (NODE_H + GAP_Y) - GAP_Y };
}

/** Every task the given one depends on (upstream) and every task that depends on it (downstream), transitively. */
export function paths(id: string, edges: Edge[]): { upstream: Set<string>; downstream: Set<string> } {
  const ups = new Map<string, string[]>(); const downs = new Map<string, string[]>();
  for (const e of edges) { ups.set(e.to, [...(ups.get(e.to) ?? []), e.from]); downs.set(e.from, [...(downs.get(e.from) ?? []), e.to]); }
  const reach = (m: Map<string, string[]>) => new Set(walk(id, (x) => m.get(x) ?? [], Number.MAX_SAFE_INTEGER, 10_000).ids);
  return { upstream: reach(ups), downstream: reach(downs) };
}

export interface TextNode { id: string; title: string; status: string; repeat: boolean; children: TextNode[] }

/**
 * The same graph as nested lists, for the text alternative: roots are tasks with no dependency in
 * the graph (or one member per cycle); children are the tasks that depend on them. A task reached
 * a second time is listed once more as a reference ("see above"), so the tree stays finite.
 */
export function graphAsTree(graph: Pick<TaskGraph, 'nodes' | 'edges'>): TextNode[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const kids = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const e of graph.edges) { kids.set(e.from, [...(kids.get(e.from) ?? []), e.to]); hasParent.add(e.to); }
  const seen = new Set<string>();
  const build = (id: string): TextNode => {
    const n = byId.get(id)!;
    if (seen.has(id)) return { id, title: n.title, status: n.status, repeat: true, children: [] };
    seen.add(id);
    return { id, title: n.title, status: n.status, repeat: false, children: (kids.get(id) ?? []).sort().map(build) };
  };
  const roots = graph.nodes.filter((n) => !hasParent.has(n.id)).map((n) => build(n.id));
  // Nodes only reachable through a cycle have no root: start from them too.
  for (const n of graph.nodes) if (!seen.has(n.id)) roots.push(build(n.id));
  return roots;
}

// ---------------------------------------------------------------- why is it blocked

export type ReasonKind = 'dependencies' | 'missing-dependency' | 'approval' | 'question' | 'human-review' | 'validation' | 'mission' | 'provider' | 'retries-exhausted' | 'failed' | 'other';

export interface Reason {
  kind: ReasonKind;
  /** Plain sentence. */
  text: string;
  /** Tasks involved (unmet dependencies), with their status. */
  tasks?: TaskRef[];
  /** Approval to decide, when one is involved. */
  approvalId?: string;
  /** Equivalent CLI command for the person who can act (the web UI is read only). */
  command?: string;
  /** True when a person must act (an intervention request). */
  needsPerson: boolean;
}

export interface Explanation {
  /** The task cannot progress right now. */
  stuck: boolean;
  reasons: Reason[];
  /** Unfinished upstream tasks that are not themselves waiting on another unfinished task: where to look first. */
  rootCauses: TaskRef[];
}

const done = (s: string | null) => s === 'COMPLETED';

/**
 * Explains, from what the runtime actually records, why a task cannot progress: unmet dependencies
 * (with the transitive root causes), missing dependencies, a pending approval, a human review, a
 * failed validation, a failed mission, an unavailable provider, an exhausted retry budget, or the raw
 * blocked reason when it matches none of these. Pure: the drawer and the tests use the same code.
 */
export function explainTask(d: Pick<TaskDetail, 'task' | 'dependsOn' | 'upstream' | 'approvals' | 'missions'> & { intervention?: TaskIntervention | null; question?: TaskDetail['question'] }): Explanation {
  const t = d.task;
  const reasons: Reason[] = [];
  const raw = t.blockedReason ?? '';
  const unmet = d.dependsOn.filter((x) => !x.missing && !done(x.status));
  const missing = d.dependsOn.filter((x) => x.missing);
  if (unmet.length) reasons.push({ kind: 'dependencies', needsPerson: false, tasks: unmet,
    text: unmet.length === 1 ? tr('Waiting for one dependency to complete.') : tr('Waiting for {n} dependencies to complete.', { n: unmet.length }) });
  if (missing.length) reasons.push({ kind: 'missing-dependency', needsPerson: true, tasks: missing,
    text: missing.length === 1
      ? tr('A dependency names a task that no longer exists: {ids}. The task cannot become ready until this is fixed in the runtime.', { ids: missing.map((m) => m.id).join(', ') })
      : tr('{n} dependencies name tasks that no longer exist: {ids}. The task cannot become ready until this is fixed in the runtime.', { n: missing.length, ids: missing.map((m) => m.id).join(', ') }) });
  const pending = d.approvals.filter((a) => a.status === 'PENDING');
  const fromReason = d.intervention?.approvalId ?? /awaiting approval (apr-[A-Za-z0-9-]+)/.exec(raw)?.[1];
  const approvalIds = [...new Set([...pending.map((a) => a.id), ...(fromReason ? [fromReason] : [])])];
  for (const id of approvalIds) {
    const a = pending.find((x) => x.id === id);
    const iv = d.intervention?.approvalId === id ? d.intervention : null;
    if (!a && iv?.found && iv.status && iv.status !== 'PENDING') {
      // The request was decided but the task was not re-evaluated yet.
      reasons.push({ kind: 'approval', needsPerson: false, approvalId: id, command: `kelvyron task unblock ${t.id}`,
        text: iv.action
          ? tr('The approval request was {status} ({action}); the task is re-evaluated on the next run or with the command below.', { status: statusWord(iv.status), action: iv.action })
          : tr('The approval request was {status}; the task is re-evaluated on the next run or with the command below.', { status: statusWord(iv.status) }) });
      continue;
    }
    reasons.push({ kind: 'approval', needsPerson: true, approvalId: id, command: `kelvyron approval grant ${id}`,
      text: a ? tr('Waiting for a human decision on {action} ({target}).', { action: a.action, target: a.target }) : tr('Waiting for a human decision on an approval request.') });
  }
  const asked = t.status === 'BLOCKED' && Boolean(d.question?.open);
  if (asked) reasons.push({ kind: 'question', needsPerson: true, command: `kelvyron task answer ${t.id} --text ANSWER${d.question!.filesNeeded.length ? ' [--allow-files]' : ''}`,
    text: tr('The agent asked a question and waits for your answer.') });
  if (t.status === 'REVIEW') reasons.push({ kind: 'human-review', needsPerson: true, command: `kelvyron task review ${t.id} --accept`,
    text: t.type === 'gate' || t.gate ? tr('Waiting for a human decision at this gate.') : tr('Waiting for a human review of the result.') });
  if (t.validation.status === 'FAIL') reasons.push({ kind: 'validation', needsPerson: false, text: tr('The last validation or quality gate failed.') });
  const lastMission = d.missions[0];
  if (lastMission && /FAILED|CANCELLED|INTERRUPTED|TIMED_OUT|ABORTED/.test(lastMission.status) && !done(t.status)) {
    reasons.push({ kind: 'mission', needsPerson: false, command: `kelvyron mission show ${lastMission.id}`,
      text: lastMission.reason
        ? tr('The last mission {status}: {reason}', { status: statusWord(lastMission.status), reason: lastMission.reason })
        : tr('The last mission {status}.', { status: statusWord(lastMission.status) }) });
  }
  if (/^provider unavailable/i.test(raw)) reasons.push({ kind: 'provider', needsPerson: true, command: 'kelvyron provider check',
    text: tr('No usable provider: {reason}.', { reason: raw.replace(/^provider unavailable:\s*/i, '') || tr('not configured') }) });
  if (t.status === 'FAILED') {
    if (t.maxRetries !== null && t.attempts > t.maxRetries) reasons.push({ kind: 'retries-exhausted', needsPerson: true, text: tr('The retry budget is used up ({attempts} attempts, {max} retries allowed).', { attempts: t.attempts, max: t.maxRetries }) });
    else reasons.push({ kind: 'failed', needsPerson: true, command: `kelvyron task retry ${t.id}`, text: tr('The task failed and can be retried.') });
  }
  if (t.status === 'BLOCKED' && !asked && raw && raw !== 'dependencies' && !fromReason && !/^provider unavailable/i.test(raw)) {
    reasons.push({ kind: 'other', needsPerson: false, text: tr('The runtime recorded: {reason}.', { reason: runtimeText(raw) }) });
  }
  if (t.status === 'BLOCKED' && !reasons.length) reasons.push({ kind: 'other', needsPerson: false, text: tr('Blocked, but the runtime recorded no reason and no unmet dependency was found.') });
  if (t.status === 'BLOCKED') for (const r of reasons) if (!r.command && (r.kind === 'other' || r.kind === 'dependencies')) r.command = `kelvyron task unblock ${t.id}`;

  // Root causes: unfinished upstream tasks none of whose own dependencies are unfinished.
  const upById = new Map(d.upstream.map((u) => [u.id, u]));
  const unfinished = (u: TaskRef) => !u.missing && !done(u.status);
  const rootCauses = unmet.length ? d.upstream.filter((u) => unfinished(u) && !u.dependencies.some((x) => { const y = upById.get(x); return y ? unfinished(y) : false; })) : [];
  const stuck = t.status === 'BLOCKED' || t.status === 'FAILED' || t.status === 'REVIEW' || reasons.some((r) => r.needsPerson);
  return { stuck, reasons, rootCauses };
}

/** Number of loaded tasks that depend on each task (for "Blocks N" badges on cards and rows). */
export function dependentCounts(tasks: Pick<Task, 'id' | 'dependencies' | 'status'>[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tasks) if (!FINISHED.has(t.status)) for (const d of t.dependencies) m.set(d, (m.get(d) ?? 0) + 1);
  return m;
}

/** A task counts as blocked for the "blocked only" filter when it is BLOCKED or waits on an unfinished loaded dependency. */
export function isBlocked(t: Pick<Task, 'status' | 'dependencies'>, byId: Map<string, Pick<Task, 'status'>>): boolean {
  if (FINISHED.has(t.status)) return false;
  // Only loaded dependencies are judged here; the drawer asks the runtime for the complete picture.
  return t.status === 'BLOCKED' || t.dependencies.some((d) => { const x = byId.get(d); return !!x && x.status !== 'COMPLETED'; });
}
