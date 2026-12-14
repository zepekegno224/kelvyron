// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { selectors, useResource } from '../../../hooks/useResource';
import { StatusIcon } from '../../tasks/TicketList';
import { STATUS_META } from '../../tasks/ticket';
import { ErrorState } from '../../shared/states';
import { isBackendGap } from '../../../services/api/errors';
import { useAdapterQuery } from '../useQuery';
import { GapNotice } from '../ui';
import { blockerChains, computeWaves, criticalPath, rankBlockers, type Highlight } from '../flow';
import { detectCycles } from '../../../utils/taskGraph';
import { useTrace, validTraceId } from '../trace';
import { GraphScene, graphMini, layoutTaskGraph, type GraphMarks } from '../room/GraphScene';
import { Viewport } from '../room/Viewport';
import { CanvasNotice, CanvasSkeleton, GraphText, SlideOver, TextSurface, useRoom } from '../room/RoomUi';
import { FacetCard } from './ProcessFacet';
import type { TaskGraph, TaskGraphNode } from '../../../types/domain';

const SELECT = 'h-7 rounded-md border border-[var(--cr-line)] bg-[var(--cr-node)] px-1.5 text-[12.5px] text-[var(--cr-text)]';
const LINKBTN = 'text-[var(--cr-accent)] underline-offset-2 hover:underline';

/** Restricts a graph to one workflow run's tasks (edges between kept nodes only). */
export function scopeGraph(g: TaskGraph, runId: string | null): TaskGraph {
  if (!runId) return g;
  const nodes = g.nodes.filter((n) => n.workflowRunId === runId);
  const ids = new Set(nodes.map((n) => n.id));
  return { ...g, nodes, edges: g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)), missing: g.missing.filter((m) => ids.has(m.to)) };
}

/**
 * A task graph on the room canvas (or as text): the layout is memoized per graph, so pan, zoom and
 * selection never recompute it. Shared by the Dependencies, Execution and Deliverables facets.
 */
export function GraphCanvas({ graph, mode, selected, onOpen, onFocusNode, marks, selectedDeliverable, onSelectDeliverable, label, groupByRun = false, highlight = null }: {
  graph: TaskGraph; mode: 'dependencies' | 'execution' | 'deliverables'; selected: string | null; onOpen: (id: string) => void; onFocusNode?: (id: string) => void;
  marks: GraphMarks; selectedDeliverable?: string | null; onSelectDeliverable?: (taskId: string, id: string) => void; label: string;
  /** Cluster by workflow run (when no run scopes the graph). */
  groupByRun?: boolean; highlight?: Highlight | null;
}) {
  const room = useRoom();
  const runs = useResource(selectors.workflows);
  const runNames = useMemo(() => new Map((runs.data ?? []).map((r) => [r.id, r.name])), [runs.data]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const onToggleGroup = useCallback((key: string) => setExpanded((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; }), []);
  const layout = useMemo(() => layoutTaskGraph(graph, { groupByRun, runNames, expanded }), [graph, groupByRun, runNames, expanded]);
  const at = selected ? layout.pos.get(selected) : undefined;
  const focus = at ? { key: `${selected}`, x: at.x, y: at.y, w: 216, h: 56 } : null;
  const mini = useMemo(() => graphMini(graph, layout), [graph, layout]);
  if (room.textView) return <TextSurface title={`${label}, as text`}><GraphText graph={graph} onOpen={onOpen} /></TextSurface>;
  return (
    <>
    {layout.degraded && (
      <p role="status" data-testid="layout-degraded" className="pointer-events-none absolute bottom-24 left-1/2 z-10 max-w-xl -translate-x-1/2 rounded-md border border-[var(--cr-line)] bg-[var(--cr-panel)] px-3 py-1.5 text-xs">
        Simplified layout: {layout.degraded}. Long links are drawn directly; focus on a task to see its neighbourhood in full.
      </p>
    )}
    <Viewport label={label} width={layout.width} height={layout.height} mini={mini} fitKey={`${mode}:${groupByRun}:${graph.focus ?? ''}:${graph.nodes.length}:${graph.edges.length}`} focus={focus}
      help={`Dependencies are on the left. On a task: arrow keys move along the links, Enter selects${onFocusNode ? ', F focuses the graph on it' : ''}.`}>
      <GraphScene graph={graph} layout={layout} mode={mode} selected={selected} onOpen={onOpen} onFocusNode={onFocusNode} marks={marks}
        selectedDeliverable={selectedDeliverable} onSelectDeliverable={onSelectDeliverable} highlight={highlight} onToggleGroup={onToggleGroup} />
    </Viewport>
    </>
  );
}

/**
 * Dependencies facet: the GET /tasks/graph graph fills the canvas, scoped to the run by default,
 * with waves ("can start now", "wave 2") and blockers ("holds 3", hatched) marked on the nodes.
 * Focus and depth live in the URL (?focus=&depth=, validated). The ranked lists of waves and
 * blockers slide in from the left.
 */
export function DependenciesFacet() {
  const [trace, update] = useTrace();
  const room = useRoom();
  const [params, setParams] = useSearchParams();
  const runs = useResource(selectors.workflows);
  const focusParam = params.get('focus');
  const focusOn = validTraceId(focusParam) ? focusParam : null;
  const depth = Math.min(5, Math.max(1, Math.trunc(Number(params.get('depth'))) || 2));
  const scoped = params.get('scope') !== 'all';
  const setParam = useCallback((patch: Record<string, string | null>) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(patch)) { if (v === null) next.delete(k); else next.set(k, v); }
    return next;
  }), [setParams]);
  const setFocusOn = useCallback((id: string | null) => setParam(id ? { focus: id } : { focus: null, depth: null }), [setParam]);
  const graph = useAdapterQuery(`graph:${focusOn ?? ''}:${depth}`, (a) => a.getTaskGraph(focusOn ? { focus: focusOn, depth } : {}));
  const runScope = scoped && !focusOn ? trace.run ?? null : null;
  const view = useMemo(() => (graph.status === 'success' ? scopeGraph(graph.data, runScope) : null), [graph.status, graph.data, runScope]);
  const byId = useMemo(() => new Map((view?.nodes ?? []).map((n) => [n.id, n])), [view]);
  const select = useCallback((id: string) => {
    const n = byId.get(id);
    update({ task: id, run: n?.workflowRunId ?? trace.run ?? null, agent: n?.assignedAgent ?? null, mission: null, deliverable: null });
  }, [byId, update, trace.run]);
  const onFocusNode = useCallback((id: string) => { select(id); setFocusOn(id); }, [select, setFocusOn]);
  const runName = runs.data?.find((r) => r.id === trace.run)?.name ?? trace.run;

  const flow = useMemo(() => (view ? { ...computeWaves(view), blockers: rankBlockers(view) } : null), [view]);
  const marks = useMemo<GraphMarks>(() => {
    if (!flow) return {};
    const waves = new Map<string, number>();
    flow.waves.forEach((w, i) => w.forEach((n) => waves.set(n.id, i)));
    return { waves, holds: new Map(flow.blockers.map((b) => [b.node.id, b.holds])) };
  }, [flow]);
  const now = flow?.waves[0]?.length ?? 0;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const cycles = useMemo(() => (view ? detectCycles(view.nodes.map((n) => n.id), view.edges) : []), [view]);
  const [hlMode, setHlMode] = useState<'off' | 'critical' | 'blockers'>('off');
  const highlight = useMemo(() => (!view || hlMode === 'off' ? null : hlMode === 'critical' ? criticalPath(view) : blockerChains(view)), [view, hlMode]);

  return (
    <>
      {graph.status === 'loading' && <CanvasSkeleton label="Loading the dependency graph" />}
      {graph.status === 'error' && <CanvasNotice>{isBackendGap(graph.error) ? <GapNotice error={graph.error} /> : <ErrorState error={graph.error} onRetry={graph.reload} />}</CanvasNotice>}
      {view && view.nodes.length === 0 && (
        <CanvasNotice>
          <h2 className="text-[15px] font-semibold">{runScope ? 'No task of this run is in the graph' : 'No tasks yet'}</h2>
          <p className="mt-1 text-[13px] text-[var(--cr-muted)]">{runScope ? 'Untick the run filter to see every task.' : 'Tasks appear here once the runtime plans work.'}</p>
        </CanvasNotice>
      )}
      {view && view.nodes.length > 0 && (
        <GraphCanvas graph={view} mode="dependencies" selected={trace.task ?? null} onOpen={select} onFocusNode={onFocusNode} marks={marks} label="Dependency map" groupByRun={!runScope && !focusOn} highlight={highlight} />
      )}

      <FacetCard label="Dependencies summary">
        {flow && view && view.nodes.length > 0 && (
          <>
            <h2 className="text-[15px] font-semibold leading-snug">
              {plural(now, 'task')} can start now{flow.blockers.length ? `; ${plural(flow.blockers.length, 'task')} ${flow.blockers.length === 1 ? 'holds' : 'hold'} others back` : ', nothing is held back'}.
            </h2>
            <p className="mt-0.5 text-xs text-[var(--cr-muted)]">{view.nodes.length} tasks, {view.edges.length} links{view.hiddenEdges ? `, ${view.hiddenEdges} to tasks outside this view` : ''}{view.truncated ? `, capped at ${view.limit} of ${view.total}: focus on a task to see its neighbourhood` : ''}.</p>
          </>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px] text-[var(--cr-muted)]" role="group" aria-label="Graph scope">
          {trace.run && !focusOn && (
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" checked={scoped} onChange={(e) => setParam({ scope: e.target.checked ? null : 'all' })} className="size-4 accent-[var(--cr-accent)]" />
              Only tasks of <span className="font-medium text-[var(--cr-text)]">{runName}</span>
            </label>
          )}
          <label className="inline-flex items-center gap-1.5">Highlight
            <select className={SELECT} value={hlMode} onChange={(e) => setHlMode(e.target.value as typeof hlMode)}>
              <option value="off">Off</option><option value="critical">Critical path</option><option value="blockers">Blocker chains</option>
            </select>
          </label>
          {highlight && <span aria-live="polite">{highlight.nodes.size ? `${highlight.nodes.size} tasks highlighted` : 'Nothing to highlight'}</span>}
          {trace.task && !focusOn && <button type="button" className={LINKBTN} onClick={() => setFocusOn(trace.task!)}>Focus on the selected task</button>}
          {focusOn && (
            <>
              <span>Neighbourhood of <span className="font-mono text-[12px] text-[var(--cr-text)]">{focusOn}</span></span>
              <label className="inline-flex items-center gap-1.5">Depth
                <select className={SELECT} value={depth} onChange={(e) => setParam({ depth: e.target.value })}>{[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{d}</option>)}</select>
              </label>
              <button type="button" className={LINKBTN} onClick={() => setFocusOn(null)}>Show the whole graph</button>
            </>
          )}
        </div>
        {view && (cycles.length > 0 || view.missing.length > 0) && (
          <div role="alert" className="mt-2 space-y-1 rounded-md border border-[var(--cr-fail)]/40 bg-[var(--cr-fail)]/10 px-2.5 py-1.5 text-xs">
            {cycles.map((c, i) => <p key={i}><strong>Dependency cycle:</strong> {c.map((x) => byId.get(x)?.title ?? x).join(', ')}. These tasks can never become ready until the cycle is broken.</p>)}
            {view.missing.length > 0 && <p><strong>Missing dependencies:</strong> {view.missing.map((m) => `${byId.get(m.to)?.title ?? m.to} needs ${m.from}, which does not exist`).join('; ')}.</p>}
          </div>
        )}
      </FacetCard>

      {flow && room.lists && (
        <SlideOver side="left" label="Waves and blockers" title="Waves and blockers" closeLabel="Close waves and blockers" onClose={() => room.setLists(false)} testId="lists-sheet">
          <FlowPanels flow={flow} selected={trace.task ?? null} onSelect={select} />
        </SlideOver>
      )}
    </>
  );
}

function NodeButton({ n, selected, onSelect, note }: { n: TaskGraphNode; selected: boolean; onSelect: (id: string) => void; note?: string }) {
  return (
    <button type="button" onClick={() => onSelect(n.id)} aria-pressed={selected}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors ${selected ? 'bg-[var(--cr-accent)]/15 ring-1 ring-[var(--cr-accent)]/60' : 'hover:bg-white/5'}`}>
      <StatusIcon status={n.status} className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{n.title}<span className="sr-only">, {STATUS_META[n.status].label}</span></span>
      {note && <span className="shrink-0 text-[11px] text-[var(--cr-muted)]">{note}</span>}
    </button>
  );
}

const STUCK_LABEL = { cycle: 'in a cycle', missing: 'missing dependency', 'failed-upstream': 'behind a failure' } as const;

function FlowPanels({ flow: { waves, stuck, blockers }, selected, onSelect }: { flow: ReturnType<typeof computeWaves> & { blockers: ReturnType<typeof rankBlockers> }; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <>
      <section aria-labelledby="cr-waves-h" className="pb-4">
        <h3 id="cr-waves-h" className="mb-2 text-[13px] font-semibold">What can progress in parallel <span className="font-normal text-[var(--cr-muted)]">{waves.length ? `${waves.length} wave${waves.length > 1 ? 's' : ''}` : ''}</span></h3>
        {waves.length === 0 && stuck.length === 0 && <p className="text-[13px] text-[var(--cr-muted)]">Every task in this view is finished.</p>}
        <ol aria-label="Execution waves" className="space-y-3">
          {waves.map((w, i) => (
            <li key={i}>
              <p className="px-2 pb-0.5 text-xs text-[var(--cr-faint)]">{i === 0 ? `Now: ${w.length} task${w.length > 1 ? 's' : ''} with nothing unfinished upstream` : `Wave ${i + 1}: after wave ${i}, ${w.length} together`}</p>
              <ul>{w.map((n) => <li key={n.id}><NodeButton n={n} selected={selected === n.id} onSelect={onSelect} note={n.assignedAgent ?? undefined} /></li>)}</ul>
            </li>
          ))}
        </ol>
        {stuck.length > 0 && (
          <div className="mt-3">
            <p className="px-2 pb-0.5 text-xs text-[var(--cr-hold)]">Cannot start from this graph: {stuck.length}</p>
            <ul>{stuck.map(({ node, why }) => <li key={node.id}><NodeButton n={node} selected={selected === node.id} onSelect={onSelect} note={STUCK_LABEL[why]} /></li>)}</ul>
          </div>
        )}
        <p className="px-2 pt-2 text-[11.5px] text-[var(--cr-faint)]">Waves only count links visible in this view. Approvals, gates and agent availability can still hold a task back.</p>
      </section>
      <section aria-labelledby="cr-blockers-h" className="border-t border-[var(--cr-line)] pt-4">
        <h3 id="cr-blockers-h" className="mb-2 text-[13px] font-semibold">Blockers <span className="font-normal text-[var(--cr-muted)]">{blockers.length ? `${blockers.length}` : 'none'}</span></h3>
        {blockers.length === 0 ? <p className="text-[13px] text-[var(--cr-muted)]">Nothing is blocked, failed or waiting for review here.</p> : (
          <ul aria-label="Blockers, most impact first">
            {blockers.map((b) => <li key={b.node.id}><NodeButton n={b.node} selected={selected === b.node.id} onSelect={onSelect} note={b.holds ? `holds ${b.holds}` : b.reason} /></li>)}
          </ul>
        )}
      </section>
    </>
  );
}
