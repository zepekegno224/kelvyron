// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { memo, useCallback, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { FileText, Layers } from 'lucide-react';
import type { TaskGraph, TaskGraphNode } from '../../../types/domain';
import { paths } from '../../../utils/taskGraph';
import { orthogonalPath } from '../../../utils/layered';
import { STATUS_META, ticketKey } from '../../tasks/ticket';
import { SceneDefs, type DeliverableMark } from '../ProcessCanvas';
import type { Highlight } from '../flow';
import { useReveal, type MiniItem } from './Viewport';
import { CLUSTER_H, CLUSTER_W, NODE_H, NODE_W, type GraphLayout } from './graphLayout';
import { TASK_TONE, TONE_COLOR, clip, dashedTask, initials } from './tone';
import { tr, trn } from '../../../i18n';

export { layoutTaskGraph } from './graphLayout';
export type GraphMode = 'dependencies' | 'execution' | 'deliverables';
const ACTIVE = new Set(['RUNNING', 'REVIEW', 'BLOCKED', 'FAILED']);

export function graphMini(g: Pick<TaskGraph, 'nodes'>, layout: GraphLayout): MiniItem[] {
  const items: MiniItem[] = layout.groups.filter((x) => x.framed).map((x) => ({ x: x.x, y: x.y, w: x.w, h: x.h, tone: 'var(--cr-line)' }));
  for (const n of g.nodes) { const p = layout.pos.get(n.id); if (p) items.push({ x: p.x, y: p.y, w: NODE_W, h: NODE_H, tone: TONE_COLOR[TASK_TONE[n.status]] }); }
  for (const x of layout.groups) if (x.cluster) items.push({ x: x.cluster.x, y: x.cluster.y, w: CLUSTER_W, h: CLUSTER_H, tone: 'var(--cr-idle)' });
  return items;
}

export interface GraphMarks {
  /** Wave index of unfinished tasks (0: can start now). */
  waves?: Map<string, number>;
  /** Unfinished tasks held back by each blocker. */
  holds?: Map<string, number>;
  deliverables?: Map<string, DeliverableMark[]>;
}

/**
 * Task graph drawn for the control room canvas. Layout from graphLayout (layered, clustered by run
 * when no run is selected); edges routed orthogonally with rounded corners through ports. One node
 * is in the Tab order (roving tabindex); arrows move (Left to a dependency, Right to a dependent,
 * Up and Down in a column), Enter or Space selects, F focuses the graph on the node. Hover or
 * focus lights the upstream and downstream paths and shows the full title; a highlight (critical
 * path, blocker chains) dims everything else. Zoomed out, cards turn into plain state shapes
 * (level of detail, by CSS on the viewport, so zooming re-renders nothing).
 */
export const GraphScene = memo(function GraphScene({ graph, layout, mode, selected, onOpen, onFocusNode, marks, selectedDeliverable, onSelectDeliverable, highlight, onToggleGroup }: {
  graph: TaskGraph; layout: GraphLayout; mode: GraphMode; selected: string | null; onOpen: (id: string) => void; onFocusNode?: (id: string) => void;
  marks: GraphMarks; selectedDeliverable?: string | null; onSelectDeliverable?: (taskId: string, id: string) => void;
  highlight?: Highlight | null; onToggleGroup?: (key: string) => void;
}) {
  const ref = useRef<SVGGElement>(null);
  const reveal = useReveal();
  const [active, setActive] = useState<string | null>(null);
  const shown = useMemo(() => graph.nodes.filter((n) => layout.pos.has(n.id)), [graph.nodes, layout]);
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
  const hl = active ?? selected;
  const p = useMemo(() => (hl && layout.pos.has(hl) ? paths(hl, graph.edges) : null), [hl, graph.edges, layout]);
  const inCycle = useMemo(() => new Set(layout.cycles.flat()), [layout]);
  const missingFor = useMemo(() => { const m = new Map<string, number>(); for (const e of graph.missing) m.set(e.to, (m.get(e.to) ?? 0) + 1); return m; }, [graph.missing]);
  const tabStop = selected && layout.pos.has(selected) ? selected : shown[0]?.id;

  const focusNode = (id: string | undefined) => { if (id) ref.current?.querySelector<SVGGElement>(`[data-node="${CSS.escape(id)}"]`)?.focus(); };
  const onKey = useCallback((e: KeyboardEvent<SVGGElement>, id: string) => {
    const nb = layout.nav.get(id) ?? {};
    let next: string | undefined;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(id); return; }
    if (e.key === 'ArrowDown') next = nb.down;
    else if (e.key === 'ArrowUp') next = nb.up;
    else if (e.key === 'ArrowRight') next = nb.right;
    else if (e.key === 'ArrowLeft') next = nb.left;
    else if ((e.key === 'f' || e.key === 'F') && onFocusNode) { e.preventDefault(); onFocusNode(id); return; }
    else return;
    e.preventDefault(); focusNode(next);
  }, [layout, onOpen, onFocusNode]);
  const onEnter = useCallback((id: string) => { setActive(id); const q = layout.pos.get(id); if (q) reveal(q.x, q.y, NODE_W, NODE_H); }, [layout, reveal]);
  const onLeave = useCallback(() => setActive(null), []);

  const edges = useMemo(() => graph.edges.map((e) => {
    const k = `${e.from}>${e.to}`;
    const pts = layout.routes.get(k);
    if (!pts) return null;
    const cyc = layout.cycleEdges.has(k);
    const onPath = !!p && ((p.upstream.has(e.from) && (p.upstream.has(e.to) || e.to === hl)) || (p.downstream.has(e.to) && (p.downstream.has(e.from) || e.from === hl)));
    const lit = !p && !!highlight?.edges.has(k);
    const from = byId.get(e.from);
    const live = mode === 'execution' && from?.status === 'COMPLETED' && byId.get(e.to)?.status === 'RUNNING';
    const dim = (p && !onPath && !cyc) || (!p && highlight && !lit && !cyc);
    const stroke = cyc ? 'var(--cr-fail)' : onPath || live ? 'var(--cr-run)' : lit ? 'var(--cr-hold)' : from?.status === 'COMPLETED' ? 'var(--cr-done)' : 'var(--cr-edge)';
    const marker = onPath || live ? 'cr-arrow-run' : lit ? 'cr-arrow-hold' : from?.status === 'COMPLETED' ? 'cr-arrow-done' : 'cr-arrow';
    return <path key={k} data-edge={k} data-lit={onPath || lit ? 'true' : undefined} d={orthogonalPath(pts)} fill="none" stroke={stroke} className={live ? 'cr-flow' : 'cr-edge'}
      strokeWidth={onPath || lit ? 2.25 : cyc ? 1.75 : 1.25} strokeDasharray={cyc ? '5 3' : live ? '8 6' : undefined} opacity={dim ? 0.14 : 0.95} markerEnd={`url(#${marker})`} />;
  }), [graph.edges, layout, p, hl, byId, mode, highlight]);

  const activeNode = active ? byId.get(active) : null;
  const activePos = active ? layout.pos.get(active) : null;

  return (
    <g ref={ref} role="group" aria-label={tr('Task dependency graph')} data-mode={mode} data-highlight={highlight && highlight.nodes.size ? 'on' : undefined}>
      <SceneDefs />
      {layout.groups.map((gr) => (
        <g key={gr.key} data-group={gr.key}>
          {gr.framed && (
            <g aria-hidden>
              <rect x={gr.x} y={gr.y} width={gr.w} height={gr.h} rx={16} fill="var(--cr-lane)" stroke="var(--cr-line)" />
              <text className="cr-detail" x={gr.x + 24} y={gr.y + 26} fontSize={13} fontWeight={600} fill="var(--cr-text)">{clip(gr.label, 48)}<tspan fill="var(--cr-muted)" fontWeight={400}>{`  ${trn(gr.count, '{n} task', '{n} tasks')}`}</tspan></text>
              <text className="cr-far" x={gr.x + 24} y={gr.y + 48} fontSize={40} fontWeight={600} fill="var(--cr-text)">{clip(gr.label, 28)}</text>
            </g>
          )}
          {gr.cluster && (
            <g className="cr-node" role="button" tabIndex={0} aria-expanded={false} data-cluster={gr.key} transform={`translate(${gr.cluster.x},${gr.cluster.y})`}
              aria-label={gr.label ? tr('{n} unlinked tasks in {group}: {summary}. Show them', { n: gr.folded, group: gr.label, summary: gr.foldedSummary }) : tr('{n} unlinked tasks: {summary}. Show them', { n: gr.folded, summary: gr.foldedSummary })}
              onClick={() => onToggleGroup?.(gr.key)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggleGroup?.(gr.key); } }}>
              <rect x={8} y={-6} width={CLUSTER_W - 16} height={CLUSTER_H} rx={10} fill="var(--cr-node)" stroke="var(--cr-line)" opacity={0.5} />
              <rect width={CLUSTER_W} height={CLUSTER_H} rx={10} fill="var(--cr-node)" stroke="var(--cr-line)" />
              <rect className="cr-focus" x={-3} y={-3} width={CLUSTER_W + 6} height={CLUSTER_H + 6} rx={12} />
              <Layers aria-hidden x={14} y={14} width={16} height={16} color="var(--cr-muted)" />
              <text aria-hidden x={38} y={27} fontSize={13} fontWeight={600} fill="var(--cr-text)">{tr('{n} unlinked tasks', { n: gr.folded })}</text>
              <text aria-hidden x={14} y={52} fontSize={11.5} fill="var(--cr-muted)">{clip(gr.foldedSummary, 40)}{tr(', show')}</text>
            </g>
          )}
          {gr.foldable && (
            <g className="cr-node cr-detail" role="button" tabIndex={0} aria-expanded data-fold={gr.key} transform={`translate(${gr.x + gr.w - 132},${gr.y + 10})`}
              aria-label={gr.label ? tr('Fold the unlinked tasks of {group}', { group: gr.label }) : tr('Fold the unlinked tasks')} onClick={() => onToggleGroup?.(gr.key)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggleGroup?.(gr.key); } }}>
              <rect width={116} height={24} rx={12} fill="var(--cr-node-hi)" stroke="var(--cr-line)" />
              <rect className="cr-focus" x={-2} y={-2} width={120} height={28} rx={14} />
              <text aria-hidden x={58} y={16} fontSize={11.5} textAnchor="middle" fill="var(--cr-muted)">{tr('Fold unlinked')}</text>
            </g>
          )}
        </g>
      ))}
      <g aria-hidden>{edges}</g>
      {shown.map((n) => {
        const q = layout.pos.get(n.id)!;
        const inHl = !!highlight?.nodes.has(n.id);
        return (
          <GraphNode key={n.id} n={n} x={q.x} y={q.y} mode={mode}
            tab={n.id === tabStop} selected={selected === n.id}
            dim={p ? n.id !== hl && !p.upstream.has(n.id) && !p.downstream.has(n.id) : !!highlight && highlight.nodes.size > 0 && !inHl}
            lit={!p && inHl} cycle={inCycle.has(n.id)} missing={missingFor.get(n.id) ?? 0} wave={marks.waves?.get(n.id)} holds={marks.holds?.get(n.id)}
            pathNote={n.id === hl && p ? tr('{up} upstream, {down} downstream', { up: p.upstream.size, down: p.downstream.size }) : null}
            dlv={mode === 'deliverables' ? marks.deliverables?.get(n.id) : undefined} selectedDeliverable={selectedDeliverable ?? null}
            onOpen={onOpen} onKey={onKey} onEnter={onEnter} onLeave={onLeave} onSelectDeliverable={onSelectDeliverable} />
        );
      })}
      {activeNode && activePos && activeNode.title.length > 27 && (
        <g aria-hidden pointerEvents="none" transform={`translate(${activePos.x},${activePos.y - 34})`} className="cr-detail">
          <rect width={Math.min(560, activeNode.title.length * 7 + 20)} height={26} rx={6} fill="var(--cr-node-hi)" stroke="var(--cr-line)" />
          <text x={10} y={17} fontSize={12.5} fill="var(--cr-text)">{activeNode.title}</text>
        </g>
      )}
    </g>
  );
});

const GraphNode = memo(function GraphNode({ n, x, y, mode, tab, selected, dim, lit, cycle, missing, wave, holds, pathNote, dlv, selectedDeliverable, onOpen, onKey, onEnter, onLeave, onSelectDeliverable }: {
  n: TaskGraphNode; x: number; y: number; mode: GraphMode; tab: boolean; selected: boolean; dim: boolean; lit: boolean; cycle: boolean; missing: number;
  wave: number | undefined; holds: number | undefined; pathNote: string | null; dlv: DeliverableMark[] | undefined; selectedDeliverable: string | null;
  onOpen: (id: string) => void; onKey: (e: KeyboardEvent<SVGGElement>, id: string) => void; onEnter: (id: string) => void; onLeave: () => void;
  onSelectDeliverable?: (taskId: string, id: string) => void;
}) {
  const meta = STATUS_META[n.status];
  const tone = cycle ? 'var(--cr-fail)' : TONE_COLOR[TASK_TONE[n.status]];
  const blocker = mode === 'dependencies' && holds !== undefined;
  const faded = dim || (mode === 'execution' && !ACTIVE.has(n.status));
  const tag = blocker ? (holds ? tr('holds {n}', { n: holds }) : tr('blocker')) : mode === 'dependencies' && wave !== undefined ? (wave === 0 ? tr('can start now') : tr('wave {n}', { n: wave + 1 })) : null;
  const label = `${ticketKey(n.id)} ${n.title}, ${tr(meta.label)}${n.assignedAgent ? `, ${n.assignedAgent}` : ''}${n.interventionApprovalId ? tr(', waiting for approval {id}', { id: n.interventionApprovalId }) : ''}${cycle ? tr(', in a dependency cycle') : ''}${missing ? trn(missing, ', {n} missing dependency', ', {n} missing dependencies') : ''}${tag ? `, ${tag}` : ''}${lit ? tr(', highlighted') : ''}${pathNote ? `, ${pathNote}` : ''}`;
  const Icon = meta.icon;
  const tagW = tag ? tag.length * 6.2 + 14 : 0;
  return (
    <g transform={`translate(${x},${y})`} opacity={faded ? (dim ? 0.22 : 0.55) : 1} className="cr-node-wrap">
      <g className="cr-node" role="button" data-node={n.id} data-status={n.status} tabIndex={tab ? 0 : -1} aria-label={label} aria-pressed={selected}
        onClick={() => onOpen(n.id)} onKeyDown={(e) => onKey(e, n.id)} onFocus={() => onEnter(n.id)} onBlur={onLeave} onMouseEnter={() => onEnter(n.id)} onMouseLeave={onLeave}>
        {mode === 'execution' && n.status === 'RUNNING' && <rect aria-hidden className="cr-pulse" x={-4} y={-4} width={NODE_W + 8} height={NODE_H + 8} rx={12} fill="none" stroke="var(--cr-run)" strokeWidth={2} />}
        <rect className="cr-far" width={NODE_W} height={NODE_H} rx={10} fill={tone} fillOpacity={0.55} />
        <g className="cr-detail">
          <rect className="cr-card" width={NODE_W} height={NODE_H} rx={10} fill={blocker ? 'url(#cr-hatch)' : 'var(--cr-node)'} />
          {blocker && <rect width={NODE_W} height={NODE_H} rx={10} fill="var(--cr-node)" fillOpacity={0.6} />}
          <rect width={NODE_W} height={NODE_H} rx={10} fill={selected ? 'var(--cr-select)' : 'none'}
            stroke={selected ? 'var(--cr-accent)' : lit ? 'var(--cr-hold)' : blocker || ACTIVE.has(n.status) ? tone : 'var(--cr-line-strong)'}
            strokeWidth={selected || lit ? 2 : blocker ? 1.75 : 1} strokeDasharray={cycle ? '5 3' : dashedTask(n.status) ? '4 3' : undefined} />
          <rect x={0} y={10} width={3} height={NODE_H - 20} rx={1.5} fill={tone} />
          {n.status === 'REVIEW' && <rect x={3} y={3} width={NODE_W - 6} height={NODE_H - 6} rx={8} fill="none" stroke={tone} strokeOpacity={0.45} />}
          <Icon aria-hidden x={14} y={10} width={14} height={14} color={tone} strokeWidth={2.2} />
          <text aria-hidden x={34} y={21.5} fontSize={11} fill="var(--cr-faint)" className="cr-mono">{clip(`${ticketKey(n.id)}  ${tr(meta.label)}${missing ? tr(', missing dep') : ''}`, n.assignedAgent ? 24 : 28)}</text>
          <text aria-hidden x={14} y={43} fontSize={13} fontWeight={500} fill="var(--cr-text)">{clip(n.title, 27)}</text>
          {n.assignedAgent && (
            <g aria-hidden transform={`translate(${NODE_W - 22},16)`}>
              <circle r={10} fill="var(--cr-node-hi)" stroke="var(--cr-line-strong)" />
              <text y={3.5} fontSize={9} fontWeight={600} textAnchor="middle" fill="var(--cr-muted)">{initials(n.assignedAgent)}</text>
            </g>
          )}
          {tag && (
            <g aria-hidden transform={`translate(${NODE_W - tagW - 8},-10)`}>
              <rect width={tagW} height={20} rx={10} fill={blocker ? 'var(--cr-block)' : wave === 0 ? 'var(--cr-done)' : 'var(--cr-node-hi)'} stroke={blocker || wave === 0 ? 'none' : 'var(--cr-line-strong)'} />
              <text x={tagW / 2} y={14} fontSize={11} fontWeight={600} textAnchor="middle" fill={blocker || wave === 0 ? 'var(--cr-on-tone)' : 'var(--cr-muted)'}>{tag}</text>
            </g>
          )}
        </g>
        <rect className="cr-focus" x={-3} y={-3} width={NODE_W + 6} height={NODE_H + 6} rx={12} />
      </g>
      {dlv && dlv.length > 0 && (
        <g className="cr-node cr-detail" role="button" tabIndex={0} data-deliverable-mark={n.id} transform={`translate(${NODE_W - 46},${NODE_H - 14})`}
          aria-pressed={dlv.some((d) => d.id === selectedDeliverable)} aria-label={trn(dlv.length, '{n} deliverable from {title}: {names}', '{n} deliverables from {title}: {names}', { title: n.title, names: dlv.map((d) => d.name).join(', ') })}
          onClick={() => onSelectDeliverable?.(n.id, dlv[0].id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectDeliverable?.(n.id, dlv[0].id); } }}>
          <rect width={40} height={24} rx={12} fill={dlv.some((d) => d.id === selectedDeliverable) ? 'var(--cr-select)' : 'var(--cr-node-hi)'} stroke="var(--cr-accent)" strokeOpacity={0.7} />
          <rect className="cr-focus" x={-2} y={-2} width={44} height={28} rx={14} />
          <FileText aria-hidden x={7} y={5.5} width={13} height={13} color="var(--cr-accent)" />
          <text aria-hidden x={24} y={16.5} fontSize={11} fontWeight={600} fill="var(--cr-text)">{dlv.length}</text>
        </g>
      )}
    </g>
  );
});
