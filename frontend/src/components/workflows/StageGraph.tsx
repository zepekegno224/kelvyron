// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { ArrowRight, Check, ChevronRight, CircleHelp, Eye, GitFork, Lock, Minus, Pause, ShieldCheck, ShieldX, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Approval, Task, WorkflowStage } from '../../types/domain';
import { StatusBadge } from '../shared/StatusBadge';
import { relativeTime } from '../../utils/format';
import {
  DISPLAY_LABEL, deriveStageStates, duration, gateInfo, notableDependencies, stageColumns, stageTiming,
  type GateState, type StageDisplay,
} from './stageState';
import { N_, tr } from '../../i18n';

const TEXT_TONE: Record<StageDisplay, string> = {
  done: 'text-success', running: 'text-primary', review: 'text-warning', waiting: 'text-faint', ready: 'text-muted',
  blocked: 'text-warning', failed: 'text-danger', cancelled: 'text-faint', unknown: 'text-muted',
};

function Node({ state, gate, size = 'md' }: { state: StageDisplay; gate?: boolean; size?: 'sm' | 'md' }) {
  const dim = size === 'md' ? 'size-6' : 'size-5';
  const icon = size === 'md' ? 'size-3.5' : 'size-3';
  const base = `relative z-10 grid ${dim} shrink-0 place-items-center rounded-full`;
  switch (state) {
    case 'done': return <span className={`${base} bg-success text-bg`}><Check aria-hidden className={icon} strokeWidth={3} /></span>;
    case 'failed': return <span className={`${base} bg-danger text-bg`}><X aria-hidden className={icon} strokeWidth={3} /></span>;
    case 'blocked': {
      const Icon = gate ? Lock : Pause;
      return <span className={`${base} border border-warning bg-warning/15 text-warning`}><Icon aria-hidden className="size-3" strokeWidth={2.5} /></span>;
    }
    case 'review': return <span className={`${base} border border-warning bg-surface text-warning`}><Eye aria-hidden className="size-3" strokeWidth={2.5} /></span>;
    case 'running': return (
      <span className={`${base} border-2 border-primary bg-surface`}>
        <span className="size-2 rounded-full bg-primary" />
        <span aria-hidden className="absolute -inset-[5px] rounded-full border border-primary/40 motion-safe:animate-pulse" />
      </span>
    );
    case 'cancelled': return <span className={`${base} border border-border-strong bg-surface-3 text-faint`}><Minus aria-hidden className="size-3" strokeWidth={2.5} /></span>;
    case 'unknown': return <span className={`${base} border border-dashed border-muted/70 bg-surface text-muted`}><CircleHelp aria-hidden className="size-3" /></span>;
    default: return <span className={`${base} border-[1.5px] border-border-strong bg-surface`} />;
  }
}

function StateText({ state, className = '' }: { state: StageDisplay; className?: string }) {
  return <span data-state={state} className={`text-xs font-medium ${TEXT_TONE[state]} ${className}`}>{tr(DISPLAY_LABEL[state])}</span>;
}

/** Horizontal overview (lg and up): one column per dependency level, parallel stages stacked. */
function Stepper({ stages, states, currentKey }: { stages: WorkflowStage[]; states: Map<string, StageDisplay>; currentKey: string | null }) {
  const cols = stageColumns(stages);
  const ROW = 52;
  return (
    <ol aria-label={tr('Workflow stages')} className="flex min-w-0 flex-1">
      {cols.map((col, ci) => {
        const prevDone = ci > 0 && cols[ci - 1].every((s) => states.get(s.key) === 'done');
        const selfDone = col.every((s) => states.get(s.key) === 'done');
        const nextDone = ci < cols.length - 1 && selfDone;
        const stacked = col.length > 1;
        const items = col.map((s) => {
          const st = states.get(s.key)!;
          const isCurrent = s.key === currentKey;
          return (
            <li key={s.key} data-stage={s.key} data-kind={s.kind} aria-current={isCurrent ? 'step' : undefined}
              className={`flex flex-col items-center ${stacked ? '' : 'min-w-0 flex-1'}`} style={{ height: ROW }}>
              <div className="flex h-7 w-full items-center">
                <span aria-hidden className={`h-0.5 flex-1 ${ci === 0 ? 'invisible' : prevDone ? 'bg-success/60' : 'bg-border-strong'}`} />
                <Node state={st} gate={!!s.gate} />
                <span aria-hidden className={`h-0.5 flex-1 ${ci === cols.length - 1 ? 'invisible' : nextDone ? 'bg-success/60' : 'bg-border-strong'}`} />
              </div>
              <span title={s.title}
                className={`mt-1 max-w-full truncate px-1 text-xs ${isCurrent ? 'font-semibold text-text' : st === 'waiting' || st === 'ready' ? 'text-faint' : 'text-muted'}`}>
                {s.title}<span className="sr-only">, {tr(DISPLAY_LABEL[st])}{isCurrent ? `, ${tr('current stage')}` : ''}</span>
              </span>
            </li>
          );
        });
        if (!stacked) return items[0];
        const span = (col.length - 1) * ROW;
        return (
          <li key={ci} className="relative min-w-0 flex-1" data-parallel>
            <span className="sr-only">{tr('In parallel:')}</span>
            {/* fork and join brackets */}
            <span aria-hidden className={`absolute left-0 top-[14px] w-0.5 ${prevDone ? 'bg-success/60' : 'bg-border-strong'}`} style={{ height: span }} />
            <span aria-hidden className={`absolute right-0 top-[14px] w-0.5 ${nextDone ? 'bg-success/60' : 'bg-border-strong'}`} style={{ height: span }} />
            <ol>{items}</ol>
          </li>
        );
      })}
    </ol>
  );
}

const GATE_STYLE: Record<GateState, { icon: typeof Lock; tone: string; label: string; badge: string }> = {
  approved: { icon: ShieldCheck, tone: 'text-success', label: N_('Approved'), badge: 'APPROVED' },
  pending: { icon: Lock, tone: 'text-warning', label: N_('Pending decision'), badge: 'PENDING' },
  rejected: { icon: ShieldX, tone: 'text-danger', label: N_('Rejected'), badge: 'REJECTED' },
  unknown: { icon: Lock, tone: 'text-muted', label: N_('Not reported'), badge: 'UNKNOWN' },
};

function GateRow({ stage, approvals, runId }: { stage: WorkflowStage; approvals: Approval[]; runId?: string | null }) {
  const { state, approval } = gateInfo(stage, approvals, runId);
  const g = GATE_STYLE[state];
  return (
    <div data-gate={stage.gate} className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-md border border-border bg-surface-2 px-2.5 py-2 text-xs">
      <g.icon aria-hidden className={`size-3.5 shrink-0 ${g.tone}`} />
      <span className="text-muted">{tr('Decision step')}</span>
      <span className="font-mono text-[11.5px] text-text">{stage.gate}</span>
      <StatusBadge status={g.badge} label={tr(g.label)} />
      {state === 'pending' && (approval
        ? <Link to={`/approvals?id=${encodeURIComponent(approval.id)}`} className="ml-auto inline-flex items-center gap-1 font-medium text-primary hover:underline">{tr('Review in Approvals')}<ArrowRight aria-hidden className="size-3" /></Link>
        : <span className="ml-auto text-faint">{tr('No matching approval request')}</span>)}
    </div>
  );
}

function timingText(state: StageDisplay, t: { start: string | null; end: string | null }): { text: string; title?: string } | null {
  if (state === 'done' && t.start && t.end) return { text: tr('took {duration}', { duration: duration(t.start, t.end) }), title: t.end };
  if (state === 'running' && t.start) return { text: tr('started {time}', { time: relativeTime(t.start) }), title: t.start };
  if (state === 'failed' && t.end) return { text: tr('failed {time}', { time: relativeTime(t.end) }), title: t.end };
  return null;
}

/**
 * Stage overview: a compact stepper (lg and up) or a progress line (smaller screens), then a
 * vertical timeline with one row per stage. Completed and later stages start collapsed; the
 * current stage and the next one start expanded. `expandAll` (the workflow run page, where
 * everything is shown) starts with every stage expanded.
 */
export function StageGraph({ stages, tasks, current, approvals = [], blockers = [], expandAll = false, runId = null, agentGates }: {
  stages: WorkflowStage[]; tasks: Task[]; current: string | null; approvals?: Approval[]; blockers?: string[]; expandAll?: boolean; runId?: string | null;
  /** The keys of the gate stages the agents decide, or decided; the others are the person's. */
  agentGates?: ReadonlySet<string>;
}) {
  const states = deriveStageStates(stages, blockers);
  const currentKey = (current && stages.some((s) => s.key === current) ? current : null)
    ?? stages.find((s) => states.get(s.key) !== 'done')?.key ?? null;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    if (expandAll) return new Set();
    // Completed stages and future stages start collapsed, except the first future stage after the
    // current one, so the page opens on what is happening now and what comes next.
    const isFuture = (k: string) => { const st = states.get(k); return st === 'waiting' || st === 'ready'; };
    const from = currentKey ? stages.findIndex((s) => s.key === currentKey) + 1 : 0;
    const next = stages.slice(from).find((s) => isFuture(s.key))?.key;
    return new Set(stages.filter((s) => states.get(s.key) === 'done' || (isFuture(s.key) && s.key !== next)).map((s) => s.key));
  });
  const toggle = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const doneCount = stages.filter((s) => states.get(s.key) === 'done').length;
  const pct = stages.length ? Math.round((doneCount / stages.length) * 100) : 0;
  const currentIndex = currentKey ? stages.findIndex((s) => s.key === currentKey) : -1;
  const currentStage = currentIndex >= 0 ? stages[currentIndex] : null;

  return (
    <div>
      {/* lg and up: stepper */}
      <div className="hidden items-start gap-6 border-b border-border px-4 pb-4 pt-5 lg:flex">
        <Stepper stages={stages} states={states} currentKey={currentKey} />
        <p className="shrink-0 pt-1 text-right text-xs text-muted">
          <span className="block text-[13px] font-semibold tabular-nums text-text">{tr('{done} of {total} stages', { done: doneCount, total: stages.length })}</span>
          <span className="tabular-nums">{tr('{pct}% of the stages', { pct })}</span>
        </p>
      </div>
      {/* below lg: compact progress */}
      <div className="border-b border-border px-4 py-3.5 lg:hidden">
        <div className="flex items-baseline justify-between gap-3 text-[13px]">
          <p className="min-w-0 truncate">
            {currentStage
              ? <>{tr('Stage {n} of {total}:', { n: currentIndex + 1, total: stages.length })} <span className="font-semibold">{currentStage.title}</span></>
              : <>{tr('All {n} stages done', { n: stages.length })}</>}
          </p>
          <span className="shrink-0 text-xs tabular-nums text-muted">{pct}%</span>
        </div>
        <div role="progressbar" aria-label={tr('Stages completed')} aria-valuemin={0} aria-valuemax={stages.length} aria-valuenow={doneCount}
          className="mt-2 flex h-1.5 gap-0.5 overflow-hidden rounded-full">
          {stages.map((s) => {
            const st = states.get(s.key)!;
            const fill = st === 'done' ? 'bg-success/70' : st === 'running' ? 'bg-primary' : st === 'failed' ? 'bg-danger' : st === 'blocked' ? 'bg-warning' : 'bg-surface-3';
            return <span key={s.key} className={`flex-1 ${fill}`} />;
          })}
        </div>
      </div>

      <ol aria-label={tr('Stage details')} className="px-4 py-3">
        {stages.map((s, i) => {
          const st = states.get(s.key)!;
          const isCurrent = s.key === currentKey;
          const last = i === stages.length - 1;
          const isCollapsed = collapsed.has(s.key);
          const future = st === 'waiting' || st === 'ready';
          const deps = notableDependencies(stages, i);
          const stageTasks = s.taskIds.map((id) => ({ id, task: tasks.find((t) => t.id === id) ?? null }));
          const timing = timingText(st, stageTiming(s, tasks));
          const bodyId = `stage-body-${s.key}`;
          const agents = s.agents.length ? s.agents.join(', ') : s.gate ? (agentGates?.has(s.key) ? tr('decision of the agents') : tr('human decision')) : null;
          const rail = isCurrent && st !== 'failed' ? 'bg-primary' : st === 'done' ? 'bg-success/50' : 'bg-border-strong';
          return (
            <li key={s.key} data-row={s.key} data-state={st} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3">
              <div aria-hidden className="flex flex-col items-center pt-[11px]">
                <Node state={st} gate={!!s.gate} size="sm" />
                {!last && <span className={`mt-1 w-0.5 flex-1 rounded-full ${rail}`} />}
              </div>
              <div className={`mb-1 min-w-0 rounded-lg px-3 py-2 ${isCurrent ? (st === 'failed' ? 'bg-danger/[0.06] ring-1 ring-danger/30' : 'bg-primary/[0.06] ring-1 ring-primary/25') : ''}`}>
                <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
                  <h3 className="min-w-0">
                    <button type="button" onClick={() => toggle(s.key)} aria-expanded={!isCollapsed} aria-controls={bodyId}
                      className={`-ml-1 inline-flex items-center gap-1 rounded px-1 text-left text-[13.5px] font-semibold leading-snug hover:text-primary ${future ? 'text-muted' : 'text-text'}`}>
                      <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-faint transition-transform ${isCollapsed ? '' : 'rotate-90'}`} />
                      {s.title}
                    </button>
                  </h3>
                  <StateText state={st} />
                  {isCurrent && <span className="text-xs text-primary">{tr('Current')}</span>}
                  {s.kind === 'PARALLEL' && <span className="inline-flex items-center gap-1 text-xs text-muted"><GitFork aria-hidden className="size-3" />{tr('{n} in parallel', { n: s.taskIds.length })}</span>}
                  <span className="flex min-w-0 basis-full items-center gap-3 pl-5 text-xs text-faint sm:ml-auto sm:basis-auto sm:pl-0">
                    {timing && <time dateTime={timing.title} title={timing.title} className="tabular-nums">{timing.text}</time>}
                    {agents && <span className="truncate font-mono text-[11.5px]" title={agents}>{agents}</span>}
                  </span>
                </div>
                {!isCollapsed && (
                  <div id={bodyId} className={`space-y-2 pb-1 pl-5 ${stageTasks.length || s.gate || deps.length ? 'pt-1.5' : ''}`}>
                    {deps.length > 0 && <p className="text-xs text-faint">{tr('Depends on {stages}', { stages: deps.map((k) => stages.find((x) => x.key === k)?.title ?? k).join(', ') })}</p>}
                    {s.gate && <GateRow stage={s} approvals={approvals} runId={runId} />}
                    {stageTasks.length > 0 && (
                      <ul className={`space-y-px ${s.kind === 'PARALLEL' ? 'border-l-2 border-border-strong pl-2' : ''}`}>
                        {stageTasks.map(({ id, task }) => (
                          <li key={id} className={`relative flex items-start justify-between gap-3 rounded-md px-2 py-1.5 transition-colors hover:bg-surface-2 ${future ? 'opacity-80' : ''}`}>
                            <div className="min-w-0">
                              <Link to={`/tasks?id=${encodeURIComponent(id)}`} title={task?.title ?? id}
                                className="line-clamp-2 text-[13px] leading-snug text-text after:absolute after:inset-0 after:rounded-md hover:text-primary">
                                {task?.title ?? id}
                              </Link>
                              <p className="mt-0.5 font-mono text-[11.5px] text-faint">{task?.assignedAgent ?? tr('unassigned')}</p>
                            </div>
                            {task && task.status !== s.status && <StatusBadge status={task.status} />}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
