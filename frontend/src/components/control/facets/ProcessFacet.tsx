// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useMemo, type ReactNode } from 'react';
import { RunChain } from '../../workflows/RunChain';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { selectors, useResource } from '../../../hooks/useResource';
import { pagedSelectors, usePaged } from '../../../hooks/usePaged';
import { StatusBadge } from '../../shared/StatusBadge';
import { ErrorState, Loading } from '../../shared/states';
import { DefinitionPanel, RunEventsPanel, ValidationList } from '../../workflows/RunPanels';
import { ProcessScene, fitProcessLayout, processFocusRect, processMini, type DeliverableMark, type ProcessMode } from '../ProcessCanvas';
import { Viewport } from '../room/Viewport';
import { CanvasNotice, CanvasSkeleton, ContextLine, ProcessText, SlideOver, TextSurface, useRoom } from '../room/RoomUi';
import { isBackendGap } from '../../../services/api/errors';
import { useAdapterQuery } from '../useQuery';
import { GapNotice, useShowMore } from '../ui';
import { useControlNav, useTrace, type Trace } from '../trace';
import { dateTime, relativeTime, statusWord } from '../../../utils/format';
import type { Task, WorkflowRun } from '../../../types/domain';
import { tr } from '../../../i18n';
import { runtimeText } from '../../../i18n/runtime';
import { ProjectRef } from '../../shared/ProjectRef';

/** Run progress is a 0 to 1 ratio. */
export const pct = (ratio: number) => Math.round(Math.min(1, Math.max(0, ratio)) * 100);

/** The facet's context line, shown in the second row of the room HUD (never over the canvas). */
export function FacetCard({ children, label }: { children: ReactNode; label: string }) {
  return <ContextLine label={label}>{children}</ContextLine>;
}

/** Loads a run, its tasks and approvals (shared by the Process, Execution and Deliverables canvases). */
export function useRunScene(runId: string | undefined) {
  const runs = useResource(selectors.workflows);
  const tasks = useResource(selectors.tasks);
  const approvals = useResource(selectors.approvals);
  const run = runId ? runs.data?.find((r) => r.id === runId) ?? null : null;
  const runTasks = useMemo(() => (run ? (tasks.data ?? []).filter((t) => t.workflowRunId === run.id) : []), [run, tasks.data]);
  // Lanes wrap to the free area (side margins only: opening a sheet never reflows the map).
  const { width, height, insets } = useRoom();
  const aw = Math.max(240, width - 48); const ah = Math.max(160, height - insets.top - insets.bottom);
  const layout = useMemo(() => (run ? fitProcessLayout(run.stages, aw, ah) : null), [run, aw, ah]);
  const mini = useMemo(() => (run && layout ? processMini(run, layout) : []), [run, layout]);
  return { runs, tasks, approvals, run, runTasks, layout, mini };
}

/**
 * The process map of one run on the room canvas, or its text view. Shared by three facets: the
 * mode decides what is emphasised (plan, live execution, deliverables).
 */
export function RunCanvas({ scene, mode, trace, onSelectTask, deliverables, onSelectDeliverable }: {
  scene: ReturnType<typeof useRunScene>; mode: ProcessMode; trace: Trace; onSelectTask: (id: string) => void;
  deliverables?: Map<string, DeliverableMark[]>; onSelectDeliverable?: (taskId: string, id: string) => void;
}) {
  const room = useRoom();
  const { runs, run, runTasks, layout, mini, approvals } = scene;
  if (runs.status === 'loading') return <CanvasSkeleton label={tr('Loading workflow run')} />;
  if (runs.status === 'error') return <CanvasNotice><ErrorState error={runs.error} onRetry={runs.reload} /></CanvasNotice>;
  if (!run || !layout) return <CanvasNotice><h2 className="text-[15px] font-semibold">{tr('Workflow run not found')}</h2><p className="mt-1 text-[13px] text-[var(--cr-muted)]">{tr('No run with id')} <code className="font-mono">{trace.run}</code> {tr('was returned by the runtime.')}</p></CanvasNotice>;
  if (!run.stages.length) return <CanvasNotice><p className="text-[13px]">{tr('The runtime reported no stages for this run.')}</p></CanvasNotice>;
  if (room.textView) {
    return <TextSurface title={tr('Process of {name}, as text', { name: run.name })}><ProcessText run={run} tasks={runTasks} selected={trace.task ?? null} onSelect={onSelectTask} deliverables={deliverables} /></TextSurface>;
  }
  const rect = processFocusRect(run, layout, trace.task ?? null);
  return (
    <Viewport label={tr('Process map of {name}', { name: run.name })} width={layout.width} height={layout.height} mini={mini} fitKey={`${run.id}:${mode}`}
      focus={rect ? { key: `${run.id}:${trace.task}`, ...rect } : null}
      help={tr('Stages run from Start on the left to End, in rows read top to bottom when the process is long; each task is a button.')}>
      <ProcessScene run={run} layout={layout} tasks={runTasks} approvals={approvals.data ?? []} mode={mode} selectedTask={trace.task ?? null}
        onSelectTask={onSelectTask} deliverables={deliverables} selectedDeliverable={trace.deliverable ?? null} onSelectDeliverable={onSelectDeliverable} />
    </Viewport>
  );
}

/**
 * Process facet: the process map of the selected run fills the canvas; a card says where the run
 * stands; "Run details" (agents per stage, validation, events, template) slides in from the left.
 * Without a run, the canvas invites a choice.
 */
export function ProcessFacet() {
  const [trace, update] = useTrace();
  const scene = useRunScene(trace.run);
  const room = useRoom();
  const onSelectTask = useCallback((id: string) => {
    update({ task: id, agent: scene.runTasks.find((t) => t.id === id)?.assignedAgent ?? null, mission: null, deliverable: null });
  }, [update, scene.runTasks]);
  if (!trace.run) {
    return (
      <>
        <CanvasNotice><RunChooser /></CanvasNotice>
        {room.lists && <SlideOver side="left" label={tr('Workflow runs')} title={tr('Workflow runs')} closeLabel={tr('Close the run list')} onClose={() => room.setLists(false)}><RunChooser all /></SlideOver>}
      </>
    );
  }
  const { run, runTasks } = scene;
  return (
    <>
      <RunCanvas scene={scene} mode="process" trace={trace} onSelectTask={onSelectTask} />
      {run && <RunCard run={run} />}
      {run && room.lists && (
        <SlideOver side="left" label={tr('Run details')} title={tr('Run details, {name}', { name: run.name })} closeLabel={tr('Close run details')} onClose={() => room.setLists(false)} testId="lists-sheet">
          <RunDetails run={run} tasks={runTasks} trace={trace} onSelectAgent={(a) => update({ agent: a })} />
        </SlideOver>
      )}
    </>
  );
}

function RunCard({ run }: { run: WorkflowRun }) {
  const stage = run.stages.find((s) => s.key === run.currentStage);
  return (
    <FacetCard label={tr('Run status')}>
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 className="text-[16px] font-semibold leading-snug">{run.name}</h2>
        <StatusBadge status={run.status} />
      </div>
      <p className="mt-1 text-[12.5px] text-[var(--cr-muted)]">
        {tr('{where}, {pct}% done, {n} stages. Project', { where: stage ? tr('At {stage}', { stage: stage.title }) : tr('No current stage'), pct: pct(run.progress), n: run.stages.length })}{' '}
        <ProjectRef id={run.projectId} className="text-[var(--cr-accent)] underline-offset-2 hover:underline" />{tr(', started')} <span title={dateTime(run.startedAt)}>{relativeTime(run.startedAt)}</span>.
      </p>
      <div aria-hidden className="mt-2 h-1 overflow-hidden rounded-full bg-[var(--cr-ink)]/10"><div className="h-full rounded-full bg-[var(--cr-accent)]" style={{ width: `${pct(run.progress)}%` }} /></div>
      {run.blockers.length > 0 && (
        <ul aria-label={tr('Run blockers')} className="mt-2 space-y-0.5">
          {run.blockers.map((b) => <li key={b} className="flex gap-1.5 text-[12.5px] text-[var(--cr-hold)]"><AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />{runtimeText(b)}</li>)}
        </ul>
      )}
      <TemplateGap run={run} />
      <p className="mt-2 text-xs"><Link to={`/workflows/${encodeURIComponent(run.id)}`} className="text-[var(--cr-accent)] underline-offset-2 hover:underline">{tr('Open the full run page')}</Link></p>
    </FacetCard>
  );
}

/** Says on the canvas when the runtime cannot serve the process template (no request is sent for it). */
function TemplateGap({ run }: { run: WorkflowRun }) {
  const def = useAdapterQuery(`def:${run.workflowId}`, (a) => a.getWorkflowDefinition(run.workflowId));
  if (def.status !== 'error' || !isBackendGap(def.error)) return null;
  return <div className="mt-3"><GapNotice error={def.error}>{tr('The map is built from the run itself, which the runtime does serve.')}</GapNotice></div>;
}

function Section({ title, meta, children }: { title: string; meta?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-t border-[var(--cr-line)] py-4 first:border-t-0 first:pt-1">
      <h3 className="mb-2 text-[13px] font-semibold">{title}{meta && <span className="ml-2 font-normal text-[var(--cr-muted)]">{meta}</span>}</h3>
      {children}
    </section>
  );
}

function RunDetails({ run, tasks, trace, onSelectAgent }: { run: WorkflowRun; tasks: Task[]; trace: Trace; onSelectAgent: (id: string) => void }) {
  return (
    <div>
      <div className="pb-3"><RunChain run={run} /></div>
      <Section title={tr('Agents across the process')} meta={tr('{n} agents', { n: runAgents(run, tasks).length })}>
        <AgentList run={run} tasks={tasks} onSelectAgent={onSelectAgent} selectedAgent={trace.agent ?? null} />
      </Section>
      <Section title={tr('Validation results')} meta={run.validation.length ? `${run.validation.length}` : tr('none yet')}><ValidationList run={run} /></Section>
      <Section title={tr('Execution events')}><div className="-mx-1 overflow-hidden rounded-md border border-[var(--cr-line)]"><RunEventsPanel run={run} pageSize={10} /></div></Section>
      <Section title={tr('Process template')} meta={run.workflowId}><DefinitionPanel run={run} /></Section>
      <p className="pt-2 text-xs"><Link to={`/workflows/${encodeURIComponent(run.id)}`} className="text-[var(--cr-accent)] underline-offset-2 hover:underline">{tr('Stage graph, timeline and every task on the run page')}</Link></p>
    </div>
  );
}

/** The agents of a run: those its stages name, then those assigned to its tasks. */
function runAgents(run: WorkflowRun, tasks: Task[]) {
  return [...new Set([...run.stages.flatMap((s) => s.agents), ...tasks.map((t) => t.assignedAgent).filter((a): a is string => !!a)])];
}

/**
 * The agents of the run as a compact list for the narrow sheet: one line per agent with its tasks
 * done out of its tasks, and the stage it works on now. The map already shows the agents of each
 * stage; the full table per stage is on the run page, where it has room.
 */
function AgentList({ run, tasks, selectedAgent, onSelectAgent }: { run: WorkflowRun; tasks: Task[]; selectedAgent: string | null; onSelectAgent: (id: string) => void }) {
  const agents = runAgents(run, tasks);
  if (!agents.length) return <p className="text-[13px] text-[var(--cr-muted)]">{tr('No agent assigned in this run.')}</p>;
  const inRun = (t: Task) => run.stages.some((s) => s.taskIds.includes(t.id));
  return (
    <>
      <ul aria-label={tr('Agents of {name}', { name: run.name })} className="space-y-0.5">
        {agents.map((a) => {
          const mine = tasks.filter((t) => t.assignedAgent === a && inRun(t));
          const done = mine.filter((t) => t.status === 'COMPLETED').length;
          const failed = mine.filter((t) => t.status === 'FAILED').length;
          const running = mine.find((t) => t.status === 'RUNNING');
          const stage = running ? run.stages.find((s) => s.taskIds.includes(running.id)) : undefined;
          const selected = selectedAgent === a;
          const initials = a.split(/[-_\s.]+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
          return (
            <li key={a}>
              <button type="button" onClick={() => onSelectAgent(a)} aria-pressed={selected}
                className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-[var(--cr-ink)]/5 ${selected ? 'bg-[var(--cr-accent)]/10' : ''}`}>
                <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--cr-ink)]/10 text-[10.5px] font-semibold text-[var(--cr-muted)]">{initials}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[12.5px] font-medium">{a}</span>
                  <span className="block truncate text-[11.5px] text-[var(--cr-muted)]">
                    {mine.length ? tr('{done} of {n} tasks done', { done, n: mine.length }) : tr('assigned')}
                    {failed > 0 && <span className="text-[var(--cr-hold)]">{tr(', {n} failed', { n: failed })}</span>}
                    {stage && <>{tr(', now at {stage}', { stage: stage.title })}</>}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs"><Link to={`/workflows/${encodeURIComponent(run.id)}`} className="text-[var(--cr-accent)] underline-offset-2 hover:underline">{tr('Full table of agents per stage, on the run page')}</Link></p>
    </>
  );
}

function RunChooser({ all = false }: { all?: boolean }) {
  const runs = usePaged(pagedSelectors.workflows, { limit: 25 });
  const go = useControlNav();
  const [shown, more] = useShowMore(runs.items, all ? 25 : 5, tr('more runs'));
  return (
    <div>
      {!all && <h2 className="text-[16px] font-semibold">{tr('Choose a workflow run')}</h2>}
      {!all && <p className="mt-1 text-[13px] text-[var(--cr-muted)]">{tr('Its process map fills this canvas; the other facets follow the same run.')}</p>}
      <div className={all ? '' : 'mt-4'}>
        {runs.status === 'loading' && <Loading label={tr('Loading workflow runs')} rows={3} />}
        {runs.status === 'error' && <ErrorState error={runs.error} onRetry={runs.reload} />}
        {runs.status === 'success' && (runs.items.length === 0 ? <p className="text-[13px] text-[var(--cr-muted)]">{tr('No workflow run yet. Start one with the CLI.')}</p> : (
          <>
            <ul aria-label={all ? tr('Workflow runs') : tr('Recent workflow runs')} className="space-y-0.5">
              {shown.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => go({ run: r.id, task: null, mission: null, deliverable: null, agent: null }, 'process')}
                    className="flex w-full items-baseline justify-between gap-4 rounded-md px-2.5 py-2 text-left hover:bg-[var(--cr-ink)]/5">
                    <span className="text-[13.5px]">{r.name}</span>
                    <span className="shrink-0 text-xs text-[var(--cr-muted)]">{tr('{pct}% done, {status}', { pct: pct(r.progress), status: statusWord(r.status) })}</span>
                  </button>
                </li>
              ))}
            </ul>
            {more}
            <p className="mt-2 text-xs"><Link to="/workflows" className="text-[var(--cr-accent)] underline-offset-2 hover:underline">{tr('All workflow runs, with search and filters')}</Link></p>
          </>
        ))}
      </div>
    </div>
  );
}
