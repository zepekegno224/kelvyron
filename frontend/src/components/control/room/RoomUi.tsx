// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useRoom } from './context';
import { X } from 'lucide-react';
import type { Task, TaskGraph, WorkflowRun } from '../../../types/domain';
import { graphAsTree, type TextNode } from '../../../utils/taskGraph';
import { DISPLAY_LABEL, deriveStageStates } from '../../workflows/stageState';
import { STATUS_META } from '../../tasks/ticket';
import { humanize } from '../../../utils/format';
import type { DeliverableMark } from '../ProcessCanvas';
import { tr, trn } from '../../../i18n';

export { RoomContext, useRoom, type RoomState } from './context';

/** True when the system asks for reduced motion (kept in sync with the setting). */
export function useReducedMotion(): boolean {
  const q = '(prefers-reduced-motion: reduce)';
  const get = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && !!window.matchMedia(q)?.matches;
  const [on, setOn] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(q);
    if (!mq?.addEventListener) return;
    const fn = () => setOn(mq.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);
  return on;
}

/**
 * A sheet that slides over the canvas from the left (lists) or the right (details). Not modal: the
 * canvas stays usable behind it. Closed sheets are not rendered. Escape is handled by the page so
 * the topmost sheet closes first.
 */
export function SlideOver({ side, label, title, onClose, children, closeLabel, testId }: {
  side: 'left' | 'right'; label: string; title: ReactNode; onClose: () => void; children: ReactNode; closeLabel: string; testId?: string;
}) {
  return (
    <aside aria-label={label} data-testid={testId} data-side={side}
      className={`cr-sheet absolute bottom-3 top-[var(--cr-top,176px)] z-30 flex flex-col rounded-xl shadow-[var(--shadow-pop)] ${side === 'right' ? 'cr-in-right right-3 w-[min(var(--cr-sheet-w,440px),calc(100%-24px))]' : 'cr-in-left left-3 w-[min(440px,calc(100%-24px))] sm:w-[min(400px,calc(100%-24px))]'}`}>
      <header className="flex shrink-0 items-center justify-between gap-2 px-5 pb-2 pt-4">
        <h2 className="text-[12.5px] font-medium text-[var(--cr-muted)]">{title}</h2>
        <button type="button" onClick={onClose} aria-label={closeLabel} title={`${closeLabel} (Esc)`} aria-keyshortcuts="Escape"
          className="grid size-8 place-items-center rounded-md text-[var(--cr-muted)] hover:bg-[var(--cr-ink)]/5 hover:text-[var(--cr-text)]"><X aria-hidden className="size-4" /></button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">{children}</div>
    </aside>
  );
}

/** A message placed over the canvas (empty, loading, error, not available). */
export function CanvasNotice({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  // Centered in the part of the canvas left free by the open sheets (insets), not under them.
  const { insets } = useRoom();
  return (
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center p-6" style={{ paddingTop: 'calc(var(--cr-top, 176px) + 8px)', paddingBottom: 88, paddingLeft: Math.max(24, insets.left - 16), paddingRight: Math.max(24, insets.right - 16) }}>
      <div className={`cr-hud cr-rise pointer-events-auto w-full ${wide ? 'max-w-[560px]' : 'max-w-[440px]'} p-6`}>{children}</div>
    </div>
  );
}

/** Small translucent card pinned over the canvas. */
export function Hud({ children, className = '', label }: { children: ReactNode; className?: string; label?: string }) {
  return <section aria-label={label} className={`cr-hud pointer-events-auto ${className}`}>{children}</section>;
}

const ROW = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-[var(--cr-ink)]/5';

/** Text view of a process map: stages in order, each with its tasks as buttons. */
export function ProcessText({ run, tasks, selected, onSelect, deliverables }: { run: WorkflowRun; tasks: Task[]; selected: string | null; onSelect: (id: string) => void; deliverables?: Map<string, DeliverableMark[]> }) {
  const states = deriveStageStates(run.stages, run.blockers);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return (
    <ol aria-label={tr('Stages of {name}, in order', { name: run.name })} className="space-y-4">
      {run.stages.map((s, i) => (
        <li key={s.key} data-stage={s.key}>
          <h3 className="text-[13.5px] font-semibold">{tr('Stage {n}: {title}', { n: i + 1, title: s.title })} <span className="font-normal text-[var(--cr-muted)]">({tr(DISPLAY_LABEL[states.get(s.key) ?? 'unknown'])}{run.currentStage === s.key ? tr(', current') : ''}{s.gate ? tr(', decision step') : ''})</span></h3>
          <p className="text-xs text-[var(--cr-muted)]">{tr('Agents: {agents}.', { agents: s.agents.join(', ') || tr('none') })} {s.dependsOn.length ? tr('After {stages}.', { stages: s.dependsOn.join(', ') }) : tr('Starts the run.')}</p>
          <ul aria-label={tr('Tasks in {title}', { title: s.title })} className="mt-1">
            {s.taskIds.length === 0 && <li className="px-2 py-1 text-xs text-[var(--cr-muted)]">{tr('No task reported')}</li>}
            {s.taskIds.map((id) => {
              const t = byId.get(id); const m = t ? STATUS_META[t.status] : null; const d = deliverables?.get(id) ?? [];
              return (
                <li key={id}>
                  <button type="button" onClick={() => onSelect(id)} aria-pressed={selected === id} className={`${ROW} ${selected === id ? 'bg-[var(--cr-ink)]/10' : ''}`}>
                    {m && <m.icon aria-hidden className={`size-3.5 shrink-0 ${m.tone}`} />}
                    <span className="flex-1">{t?.title ?? id}</span>
                    <span className="text-xs text-[var(--cr-muted)]">{m ? tr(m.label) : tr('not loaded')}{t?.assignedAgent ? `, ${t.assignedAgent}` : ''}{d.length ? trn(d.length, ', {n} deliverable', ', {n} deliverables') : ''}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ol>
  );
}

function TreeList({ nodes, onOpen, label }: { nodes: TextNode[]; onOpen: (id: string) => void; label?: string }) {
  return (
    <ul aria-label={label} className="ml-4 list-disc space-y-0.5">
      {nodes.map((n, i) => (
        <li key={`${n.id}-${i}`} className="text-[13px]">
          <button type="button" onClick={() => onOpen(n.id)} className="text-[var(--cr-accent)] underline-offset-2 hover:underline">{n.title}</button>
          <span className="text-[var(--cr-muted)]"> ({tr(humanize(n.status))}{n.repeat ? tr(', listed above') : ''})</span>
          {!n.repeat && n.children.length > 0 && <><span className="sr-only">{tr(', needed by:')}</span><TreeList nodes={n.children} onOpen={onOpen} /></>}
        </li>
      ))}
    </ul>
  );
}

/** Text view of a task graph: each task lists the tasks that need it. */
export function GraphText({ graph, onOpen }: { graph: TaskGraph; onOpen: (id: string) => void }) {
  return (
    <div>
      <p className="mb-2 text-xs text-[var(--cr-muted)]">{tr('Each task lists the tasks that need it. Tasks with no dependency in this view are at the top level.')}</p>
      <TreeList nodes={graphAsTree(graph)} onOpen={onOpen} label={tr('Dependency graph as a list')} />
    </div>
  );
}

/** Scrollable reading surface that replaces the canvas in text view. */
export function TextSurface({ title, children }: { title: string; children: ReactNode }) {
  // Starts below the HUD, whose height varies with the context line (--cr-top, measured), and keeps
  // clear of the open sheets (insets), so no line of the text view is hidden under them.
  const { insets } = useRoom();
  return (
    <section aria-label={title} data-testid="room-text-view" className="absolute inset-0 overflow-y-auto"
      style={{ paddingTop: 'calc(var(--cr-top, 176px) + 16px)', paddingBottom: 104, paddingLeft: Math.max(16, insets.left - 8), paddingRight: Math.max(16, insets.right - 8) }}>
      <div className="mx-auto max-w-[760px]">
        <h2 className="mb-4 text-[15px] font-semibold">{title}</h2>
        {children}
      </div>
    </section>
  );
}

/**
 * The facet's context line (what the canvas shows, its scope controls, alerts and gaps), rendered
 * into the HUD's context slot so it is part of the one HUD and the camera keeps clear of it.
 */
export function ContextLine({ label, children }: { label: string; children: ReactNode }) {
  const { slot } = useRoom();
  const body = <section aria-label={label} className="min-w-0">{children}</section>;
  return slot ? createPortal(body, slot) : null;
}

/** Skeleton of a canvas while its data loads: ghost nodes and links where the scene will be. */
export function CanvasSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="absolute inset-0 grid place-items-center" style={{ paddingTop: 'var(--cr-top, 176px)', paddingBottom: 80 }}>
      <svg aria-hidden width="760" height="220" viewBox="0 0 760 220" className="max-w-[90%]">
        {[0, 1, 2, 3].map((i) => (
          <g key={i} transform={`translate(${i * 196},${i % 2 ? 110 : 40})`}>
            <rect width="160" height="64" rx="12" className="cr-ghost" />
            {i < 3 && <path d={`M160,32 h18 V${i % 2 ? -38 : 102} h18`} fill="none" stroke="var(--cr-line-strong)" strokeDasharray="4 4" />}
          </g>
        ))}
      </svg>
      <span className="sr-only">{label}</span>
    </div>
  );
}
