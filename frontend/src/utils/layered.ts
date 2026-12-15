// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Layered graph layout (Sugiyama style), written for the control room; no dependency library.
//
// 1. Cycle breaking: a DFS reverses back edges (marked, so they are drawn as cycles).
// 2. Layer assignment by longest path from the sources (dependencies on the left).
// 3. Edges spanning several layers get dummy nodes, one per crossed layer.
// 4. Crossing reduction: alternating barycenter sweeps (down using predecessors, up using
//    successors), keeping the ordering with the fewest crossings.
// 5. Coordinate assignment: in each layer, the vertical positions minimise the weighted squared
//    distance to the neighbours' centres under the order and spacing constraints. That is a
//    weighted isotonic regression, solved exactly with pool adjacent violators. Dummy nodes weigh
//    more, so long edges straighten. A few down and up passes converge.
// 6. Routing: each edge leaves from a port on the right of its source and enters a port on the left
//    of its target (ports spread and sorted by the other end, so edges do not cross at the node),
//    passes through its dummy points, and is drawn orthogonally with rounded corners.
//
// Robustness (A411-05): every step is iterative (no recursion, no Math.max(...spread) over large
// arrays). Inputs past MAX_EDGES edges or MAX_DUMMIES dummy nodes switch to a degraded mode: long
// edges get no dummy chain (drawn as a direct curve), crossing reduction runs a single sweep and
// crossings are not counted. The result says so in `degraded`, and the canvas shows a notice.
import { tr } from '../i18n';

/** Above these sizes the layout degrades instead of growing without bound. */
export const MAX_EDGES = 4000;
export const MAX_DUMMIES = 20000;
/** Pairwise crossing counting is quadratic; above this many segments per layer gap it is skipped.
 * Today this guard cannot trigger: counting only runs on a full (not degraded) layout, which has at
 * most MAX_EDGES unique edges, and each edge adds at most one segment to a given layer gap. It stays
 * as a safety net in case MAX_EDGES is raised above it. */
const MAX_COUNT_SEGS = 4000;

export interface LEdge { from: string; to: string }
export interface Point { x: number; y: number }
export interface LayeredOptions { nodeW: number; nodeH: number; gapX: number; gapY: number }
export interface LayeredResult {
  pos: Map<string, { x: number; y: number; layer: number; order: number }>;
  /** Real nodes per layer, top to bottom. */
  layers: string[][];
  /** Route of each edge (key "from>to"), from the dependency to the dependent. */
  routes: Map<string, Point[]>;
  width: number; height: number;
  /** Edges reversed to break cycles. */
  reversed: Set<string>;
  crossings: number;
  /** Set when the graph was too large for the full layout; a short human readable reason. */
  degraded?: string;
}

const key = (a: string, b: string) => `${a}>${b}`;

function breakCycles(ids: string[], edges: LEdge[]): { dag: LEdge[]; reversed: Set<string> } {
  const out = new Map<string, string[]>(ids.map((i) => [i, []]));
  for (const e of edges) out.get(e.from)?.push(e.to);
  const state = new Map<string, 0 | 1 | 2>();
  const reversed = new Set<string>();
  for (const root of ids) {
    if (state.get(root)) continue;
    // Iterative DFS (graphs can be deep).
    const stack: { id: string; i: number }[] = [{ id: root, i: 0 }];
    state.set(root, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const next = out.get(top.id)![top.i++];
      if (next === undefined) { state.set(top.id, 2); stack.pop(); continue; }
      const s = state.get(next) ?? 0;
      if (s === 1) reversed.add(key(top.id, next));
      else if (s === 0) { state.set(next, 1); stack.push({ id: next, i: 0 }); }
    }
  }
  const dag = edges.filter((e) => e.from !== e.to).map((e) => (reversed.has(key(e.from, e.to)) ? { from: e.to, to: e.from } : e));
  return { dag, reversed };
}

function longestPathLayers(ids: string[], dag: LEdge[]): Map<string, number> {
  const indeg = new Map(ids.map((i) => [i, 0]));
  const out = new Map<string, string[]>(ids.map((i) => [i, []]));
  for (const e of dag) { indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1); out.get(e.from)!.push(e.to); }
  const layer = new Map(ids.map((i) => [i, 0]));
  const queue = ids.filter((i) => indeg.get(i) === 0);
  for (let q = 0; q < queue.length; q++) {
    const v = queue[q];
    for (const w of out.get(v)!) {
      layer.set(w, Math.max(layer.get(w)!, layer.get(v)! + 1));
      indeg.set(w, indeg.get(w)! - 1);
      if (indeg.get(w) === 0) queue.push(w);
    }
  }
  return layer;
}

/** Crossings between two adjacent layers, from the positions of each segment's ends. */
function countCrossings(segs: [number, number][]): number {
  if (segs.length > MAX_COUNT_SEGS) return -1;
  segs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let c = 0;
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) if (segs[j][1] < segs[i][1] && segs[j][0] > segs[i][0]) c++;
  return c;
}

/** Weighted isotonic regression (pool adjacent violators): nondecreasing z closest to targets. */
function pava(target: number[], weight: number[]): number[] {
  const blocks: { v: number; w: number; n: number }[] = [];
  for (let i = 0; i < target.length; i++) {
    blocks.push({ v: target[i], w: weight[i], n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].v > blocks[blocks.length - 1].v) {
      const b = blocks.pop()!; const a = blocks.pop()!;
      const w = a.w + b.w;
      blocks.push({ v: (a.v * a.w + b.v * b.w) / w, w, n: a.n + b.n });
    }
  }
  const out: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.n; k++) out.push(b.v);
  return out;
}

export function layeredLayout(ids: string[], edges: LEdge[], o: LayeredOptions): LayeredResult {
  const idSet = new Set(ids);
  const inner = edges.filter((e) => idSet.has(e.from) && idSet.has(e.to));
  // Duplicate edges add nothing to the drawing and only cost work.
  const seen = new Set<string>();
  const unique = inner.filter((e) => { const k = key(e.from, e.to); if (seen.has(k)) return false; seen.add(k); return true; });
  let degraded: string | undefined;
  if (unique.length > MAX_EDGES) degraded = tr('{n} dependencies exceed the {max} the full layout handles', { n: unique.length, max: MAX_EDGES });
  const { dag, reversed } = breakCycles(ids, unique);
  const layerOf = longestPathLayers(ids, dag);
  if (!degraded) {
    let need = 0;
    for (const e of dag) need += Math.max(0, layerOf.get(e.to)! - layerOf.get(e.from)! - 1);
    if (need > MAX_DUMMIES) degraded = tr('long dependencies would need {n} routing points (limit {max})', { n: need, max: MAX_DUMMIES });
  }

  // Dummy chains for long edges.
  const isDummy = new Set<string>();
  const preds = new Map<string, string[]>(); const succs = new Map<string, string[]>();
  const link = (a: string, b: string) => { (succs.get(a) ?? succs.set(a, []).get(a)!).push(b); (preds.get(b) ?? preds.set(b, []).get(b)!).push(a); };
  const chain = new Map<string, string[]>(); // dag edge key -> node sequence
  const ends = new Map<string, LEdge>(); // dag edge key -> its ends (ids may contain '>')
  let n = 0;
  for (const e of dag) {
    const la = layerOf.get(e.from)!; const lb = layerOf.get(e.to)!;
    const seq = [e.from];
    ends.set(key(e.from, e.to), e);
    if (degraded) { seq.push(e.to); if (lb - la === 1) link(e.from, e.to); chain.set(key(e.from, e.to), seq); continue; }
    for (let l = la + 1; l < lb; l++) { let d = `\u0000d${n++}`; while (idSet.has(d)) d = `\u0000d${n++}`; isDummy.add(d); layerOf.set(d, l); seq.push(d); }
    seq.push(e.to);
    for (let i = 0; i + 1 < seq.length; i++) link(seq[i], seq[i + 1]);
    chain.set(key(e.from, e.to), seq);
  }
  let maxLayer = 0;
  for (const l of layerOf.values()) if (l > maxLayer) maxLayer = l;
  const L = maxLayer + 1;
  const layers: string[][] = Array.from({ length: L }, () => []);
  for (const id of ids) layers[layerOf.get(id)!].push(id);
  for (const d of isDummy) layers[layerOf.get(d)!].push(d);

  // Crossing reduction.
  const index = new Map<string, number>();
  const reindex = () => layers.forEach((l) => l.forEach((v, i) => index.set(v, i)));
  reindex();
  const total = () => {
    let c = 0;
    for (let l = 0; l + 1 < L; l++) {
      const segs: [number, number][] = [];
      for (const v of layers[l]) for (const w of succs.get(v) ?? []) segs.push([index.get(v)!, index.get(w)!]);
      const k = countCrossings(segs);
      if (k < 0) return -1;
      c += k;
    }
    return c;
  };
  const big = ids.length > 300 || !!degraded;
  const c0 = big ? -1 : total();
  const uncounted = c0 < 0;
  let best = layers.map((l) => [...l]); let bestC = uncounted ? 1 : c0;
  const iterations = degraded ? 1 : big ? 6 : 16;
  for (let it = 0; it < iterations && bestC > 0; it++) {
    const down = it % 2 === 0;
    const range = down ? [...Array(L).keys()].slice(1) : [...Array(L).keys()].reverse().slice(1);
    for (const l of range) {
      const nb = down ? preds : succs;
      const bc = new Map<string, number>();
      for (const v of layers[l]) {
        const ns = nb.get(v) ?? [];
        bc.set(v, ns.length ? ns.reduce((a, w) => a + index.get(w)!, 0) / ns.length : index.get(v)!);
      }
      layers[l].sort((a, b) => bc.get(a)! - bc.get(b)! || index.get(a)! - index.get(b)!);
      layers[l].forEach((v, i) => index.set(v, i));
    }
    const c = uncounted ? 0 : total();
    if (uncounted || c < bestC) { bestC = uncounted ? 1 : c; best = layers.map((x) => [...x]); }
  }
  for (let l = 0; l < L; l++) layers[l] = best[l];
  reindex();
  const crossings = uncounted ? -1 : total();

  // Coordinate assignment.
  const h = (v: string) => (isDummy.has(v) ? 2 : o.nodeH);
  const gap = (v: string) => (isDummy.has(v) ? o.gapY / 2 : o.gapY);
  const y = new Map<string, number>();
  for (const l of layers) { let acc = 0; for (const v of l) { y.set(v, acc); acc += h(v) + gap(v); } }
  const centre = (v: string) => y.get(v)! + h(v) / 2;
  const place = (l: string[], nb: Map<string, string[]>, weightBoth?: Map<string, string[]>) => {
    if (!l.length) return;
    const offs: number[] = []; let acc = 0;
    for (const v of l) { offs.push(acc); acc += h(v) + gap(v); }
    const target: number[] = []; const weight: number[] = [];
    l.forEach((v, i) => {
      const ns = [...(nb.get(v) ?? []), ...(weightBoth?.get(v) ?? [])];
      const desired = ns.length ? ns.reduce((a, w) => a + centre(w), 0) / ns.length - h(v) / 2 : y.get(v)!;
      target.push(desired - offs[i]);
      weight.push(isDummy.has(v) ? 8 : ns.length ? 1 + ns.length * 0.25 : 0.05);
    });
    const z = pava(target, weight);
    l.forEach((v, i) => y.set(v, z[i] + offs[i]));
  };
  for (let pass = 0; pass < 4; pass++) {
    for (let l = 1; l < L; l++) place(layers[l], preds);
    for (let l = L - 2; l >= 0; l--) place(layers[l], succs);
  }
  for (let l = 0; l < L; l++) place(layers[l], preds, succs);
  // Straightening: a one-to-one link (single successor meeting a single predecessor) is snapped
  // level when the neighbours in the layer leave room, so chains read as straight lines.
  const fits = (l: string[], i: number, ny: number) => {
    const v = l[i];
    if (i > 0 && ny < y.get(l[i - 1])! + h(l[i - 1]) + gap(l[i - 1])) return false;
    if (i + 1 < l.length && ny + h(v) + gap(v) > y.get(l[i + 1])!) return false;
    return true;
  };
  const snap = (dir: 1 | -1) => {
    for (let l = dir === 1 ? 1 : L - 2; dir === 1 ? l < L : l >= 0; l += dir) {
      layers[l].forEach((v, i) => {
        const from = dir === 1 ? preds.get(v) : succs.get(v);
        if (from?.length !== 1) return;
        const u = from[0];
        const back = dir === 1 ? succs.get(u) : preds.get(u);
        if (back?.length !== 1) return;
        const ny = centre(u) - h(v) / 2;
        if (fits(layers[l], i, ny)) y.set(v, ny);
      });
    }
  };
  snap(1); snap(-1); snap(1);
  let minY = 0;
  for (const val of y.values()) if (val < minY) minY = val;
  for (const [v, val] of y) y.set(v, val - minY);

  const colX = (l: number) => l * (o.nodeW + o.gapX);
  const pos = new Map<string, { x: number; y: number; layer: number; order: number }>();
  const realLayers = layers.map((l) => l.filter((v) => !isDummy.has(v)));
  realLayers.forEach((l, li) => l.forEach((v, oi) => pos.set(v, { x: colX(li), y: y.get(v)!, layer: li, order: oi })));

  // Ports, then routes.
  const outOrder = new Map<string, string[]>(); const inOrder = new Map<string, string[]>();
  for (const [k, seq] of chain) {
    const [a, b] = [seq[0], seq[seq.length - 1]];
    (outOrder.get(a) ?? outOrder.set(a, []).get(a)!).push(k);
    (inOrder.get(b) ?? inOrder.set(b, []).get(b)!).push(k);
  }
  // Each port list is sorted once (by the other end's centre) and indexed, so a node with a
  // large fan-in or fan-out costs O(d log d) rather than O(d^2 log d).
  const portIndex = new Map<string, number>(); // `${end}\u0000${edge key}` -> slot
  const sortPorts = (m: Map<string, string[]>, end: 'first' | 'last') => {
    for (const list of m.values()) {
      const c = new Map(list.map((k) => { const sp = chain.get(k)!; return [k, centre(end === 'first' ? sp[1] : sp[sp.length - 2])]; }));
      list.sort((p, q) => c.get(p)! - c.get(q)!);
      list.forEach((k, i) => portIndex.set(`${end}\u0000${k}`, i));
    }
  };
  sortPorts(outOrder, 'first'); sortPorts(inOrder, 'last');
  const port = (list: string[] | undefined, k: string, v: string, end: 'first' | 'last') => {
    const i = portIndex.get(`${end}\u0000${k}`) ?? 0; const m = list?.length ?? 1;
    const span = Math.min(o.nodeH * 0.6, (m - 1) * 8);
    return y.get(v)! + o.nodeH / 2 - span / 2 + (m > 1 ? (span * i) / (m - 1) : 0);
  };
  const routes = new Map<string, Point[]>();
  for (const [k, seq] of chain) {
    const a = seq[0]; const b = seq[seq.length - 1];
    const pts: Point[] = [{ x: colX(layerOf.get(a)!) + o.nodeW, y: port(outOrder.get(a), k, a, 'first') }];
    for (const d of seq.slice(1, -1)) { const cy = centre(d); const lx = colX(layerOf.get(d)!); pts.push({ x: lx, y: cy }, { x: lx + o.nodeW, y: cy }); }
    pts.push({ x: colX(layerOf.get(b)!), y: port(inOrder.get(b), k, b, 'last') });
    // Report under the original direction.
    const { from: f, to: t } = ends.get(k)!;
    if (reversed.has(key(t, f))) routes.set(key(t, f), [...pts].reverse()); else routes.set(k, pts);
  }
  let height = o.nodeH;
  for (const v of ids) height = Math.max(height, y.get(v)! + o.nodeH);
  const width = Math.max(o.nodeW, L * o.nodeW + (L - 1) * o.gapX);
  return { pos, layers: realLayers, routes, width, height, reversed, crossings, ...(degraded ? { degraded } : {}) };
}

/** SVG path through route points: horizontal runs, vertical turns half way, rounded corners. */
export function orthogonalPath(pts: Point[], radius = 10): string {
  if (pts.length < 2) return '';
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]; const b = pts[i + 1];
    const dy = b.y - a.y; const dx = b.x - a.x;
    if (Math.abs(dy) < 0.5) { d += ` L${b.x},${b.y}`; continue; }
    if (dx <= 1) { // backwards or vertical: soft curve
      d += ` C${a.x + 40},${a.y} ${b.x - 40},${b.y} ${b.x},${b.y}`; continue;
    }
    const mx = a.x + dx / 2; const r = Math.min(radius, Math.abs(dy) / 2, dx / 2); const s = Math.sign(dy);
    d += ` L${mx - r},${a.y} Q${mx},${a.y} ${mx},${a.y + s * r} L${mx},${b.y - s * r} Q${mx},${b.y} ${mx + r},${b.y} L${b.x},${b.y}`;
  }
  return d;
}
