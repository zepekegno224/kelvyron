// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { FileText } from 'lucide-react';
import { pagedSelectors, usePaged } from '../../../hooks/usePaged';
import { selectors, useResource } from '../../../hooks/useResource';
import { PageFooter } from '../../shared/Paging';
import { StatusBadge } from '../../shared/StatusBadge';
import { ErrorState, Loading } from '../../shared/states';
import { StatusIcon } from '../../tasks/TicketList';
import { STATUS_META } from '../../tasks/ticket';
import { buildTaskGraph } from '../../../utils/taskGraph';
import { LogView } from '../LogView';
import { QueryView, LINK } from '../ui';
import { useAdapterQuery } from '../useQuery';
import { traceHref, useTrace } from '../trace';
import { CanvasNotice, CanvasSkeleton, SlideOver, useRoom } from '../room/RoomUi';
import { FacetCard, RunCanvas, useRunScene } from './ProcessFacet';
import { GraphCanvas } from './DependenciesFacet';
import { dateTime, relativeTime } from '../../../utils/format';
import { ExecutionPanel, providerName, TaskRunControl } from '../../tasks/TaskRun';
import { useRuntime } from '../../../app/providers';
import type { Page, Task, TaskDetail, TaskExecution, TaskStatus } from '../../../types/domain';
import { tr, trn } from '../../../i18n';

/** Statuses of work that is moving or should be: what an operator follows. */
export const EXECUTION_STATUSES: TaskStatus[] = ['RUNNING', 'REVIEW', 'BLOCKED', 'FAILED', 'READY'];
const loadExecutionTasks = (a: Parameters<typeof pagedSelectors.tasks>[0], q: Parameters<typeof pagedSelectors.tasks>[1]) => a.pageTasks(q);
const NO_MARKS = {};

/** The task graph of all loaded tasks (no extra request), for canvases without a run. */
export function useAllTasksGraph() {
  const tasks = useResource(selectors.tasks);
  const graph = useMemo(() => (tasks.data ? buildTaskGraph(tasks.data) : null), [tasks.data]);
  return { tasks, graph };
}

/**
 * Execution facet: live work mapped onto the canvas. With a run, its process map with running
 * tasks pulsing, agent initials on each task and idle work dimmed; without one, the graph of all
 * tasks in the same live mode. The execution queue (filter by agent, paged from the server) slides
 * in from the left; a selected task's missions, log, events and results open in the inspector.
 */
export function ExecutionFacet() {
  const [trace, update] = useTrace();
  const room = useRoom();
  const queue = usePaged(loadExecutionTasks, { status: EXECUTION_STATUSES, limit: 50 });
  const scene = useRunScene(trace.run);
  const all = useAllTasksGraph();
  const pick = useCallback((id: string, t?: Pick<Task, 'workflowRunId' | 'assignedAgent'>) => {
    const task = t ?? all.tasks.data?.find((x) => x.id === id);
    update({ task: id, run: task?.workflowRunId ?? trace.run ?? null, agent: trace.agent ? task?.assignedAgent ?? null : null, mission: null, deliverable: null });
  }, [all.tasks.data, update, trace.run, trace.agent]);
  const onSelectTask = useCallback((id: string) => pick(id), [pick]);

  // With a run, figures follow the run (like the KPI chips); otherwise the server's queue counts.
  const c = queue.statusCounts;
  const n = (st: TaskStatus) => (trace.run ? scene.runTasks.filter((t) => t.status === st).length : c ? c[st] ?? 0 : queue.items.filter((t) => t.status === st).length);

  return (
    <>
      {trace.run
        ? <RunCanvas scene={scene} mode="execution" trace={trace} onSelectTask={onSelectTask} />
        : all.tasks.status === 'loading' ? <CanvasSkeleton label={tr('Loading tasks')} />
          : all.tasks.status === 'error' ? <CanvasNotice><ErrorState error={all.tasks.error} onRetry={all.tasks.reload} /></CanvasNotice>
            : all.graph && <GraphCanvas graph={all.graph} mode="execution" selected={trace.task ?? null} onOpen={onSelectTask} marks={NO_MARKS} label={tr('Live execution map')} groupByRun />}

      <FacetCard label={tr('Execution summary')}>
        <h2 className="text-[15px] font-semibold leading-snug">
          {queue.status === 'success' ? tr('{running} running, {review} in review, {blocked} blocked or failed.', { running: n('RUNNING'), review: n('REVIEW'), blocked: n('BLOCKED') + n('FAILED') }) : queue.status === 'error' ? tr('The execution queue could not be read.') : tr('Reading the execution queue...')}
        </h2>
        <p className="mt-0.5 text-xs text-[var(--cr-muted)]">{tr('Running work pulses; initials name the agent; finished and idle work is dimmed.')} {trace.run ? tr('Mapped on the run’s process.') : tr('Mapped on the task graph; choose a run to see its process.')}</p>
        <RunningAiRuns onPick={onSelectTask} />
      </FacetCard>

      {room.lists && (
        <SlideOver side="left" label={tr('Execution queue')} title={tr('Execution queue')} closeLabel={tr('Close the execution queue')} onClose={() => room.setLists(false)} testId="lists-sheet">
          <Queue queue={queue} selected={trace.task ?? null} agent={trace.agent ?? null} onAgent={(a) => update({ agent: a })} onPick={(t) => pick(t.id, t)} />
        </SlideOver>
      )}
    </>
  );
}

function Queue({ queue, selected, agent, onAgent, onPick }: { queue: ReturnType<typeof usePaged<Task>>; selected: string | null; agent: string | null; onAgent: (a: string | null) => void; onPick: (t: Task) => void }) {
  const agents = useResource(selectors.agents);
  const visible = useMemo(() => queue.items.filter((t) => !agent || t.assignedAgent === agent), [queue.items, agent]);
  const ordered = useMemo(() => EXECUTION_STATUSES.flatMap((st) => visible.filter((t) => t.status === st)), [visible]);
  const onDuty = useMemo(() => {
    const running = new Map<string, number>();
    for (const t of queue.items) if (t.assignedAgent && t.status === 'RUNNING') running.set(t.assignedAgent, (running.get(t.assignedAgent) ?? 0) + 1);
    return (agents.data ?? []).filter((a) => a.status === 'ACTIVE' || queue.items.some((t) => t.assignedAgent === a.id))
      .map((a) => ({ a, running: running.get(a.id) ?? 0, queued: queue.items.filter((t) => t.assignedAgent === a.id).length }));
  }, [agents.data, queue.items]);
  return (
    <div>
      {agents.status === 'error' ? <p className="mb-3 text-xs text-[var(--cr-muted)]">{tr('Agents unavailable.')}</p> : (
        <label className="mb-3 inline-flex items-center gap-2 text-[12.5px] text-[var(--cr-muted)]">{tr('Agent')}
          <select value={agent ?? ''} onChange={(e) => onAgent(e.target.value || null)} className="h-8 rounded-md border border-[var(--cr-line)] bg-[var(--cr-node)] px-2 text-[13px] text-[var(--cr-text)]">
            <option value="">{tr('Any')}</option>
            {onDuty.map(({ a, running, queued }) => <option key={a.id} value={a.id}>{a.name} ({running ? tr('{n} running', { n: running }) : tr('{n} queued', { n: queued })})</option>)}
          </select>
        </label>
      )}
      {queue.status === 'loading' && <Loading label={tr('Loading the execution queue')} />}
      {queue.status === 'error' && <ErrorState error={queue.error} onRetry={queue.reload} />}
      {queue.status === 'success' && (visible.length === 0
        ? <p className="text-[13px] text-[var(--cr-muted)]">{agent ? tr('Nothing queued for this agent.') : tr('Nothing is executing.')} {tr('Running, blocked, failed, ready and in-review tasks appear here.')}</p>
        : (
          <ul aria-label={tr('Execution queue')} className="space-y-0.5">
            {ordered.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => onPick(t)} aria-pressed={selected === t.id}
                  className={`flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors ${selected === t.id ? 'bg-[var(--cr-accent)]/15' : 'hover:bg-[var(--cr-ink)]/5'}`}>
                  <StatusIcon status={t.status} className="mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px]">{t.title}</span>
                    <span className="block truncate text-xs text-[var(--cr-muted)]">{tr(STATUS_META[t.status].label)}, {t.assignedAgent ?? tr('unassigned')}, {relativeTime(t.updatedAt)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ))}
      {queue.status === 'success' && queue.hasMore && <div className="mt-2 text-xs"><PageFooter paged={queue} noun={tr('tasks')} shown={visible.length} /></div>}
    </div>
  );
}

/** A task status as a word (an unknown status is shown as written; none gives an empty text). */
const statusWord = (s: TaskStatus | string | null | undefined): string => (!s ? '' : Object.hasOwn(STATUS_META, s) ? tr(STATUS_META[s as TaskStatus].label) : s);

/** Runs other than the one TaskRunControl shows (the live run, else the latest), newest first, at most 5. */
function earlierRuns(d: TaskDetail): TaskExecution[] {
  const shown = d.executions.find((x) => x.status === 'RUNNING') ?? d.executions[0];
  return d.executions.filter((x) => x !== shown).slice(0, 5);
}

const loadRunningRuns = (a: Parameters<typeof pagedSelectors.tasks>[0]): Promise<Page<TaskExecution>> => a.pageExecutions({ status: ['RUNNING'], limit: 5 });

/**
 * Task runs of the AI executor in progress (GET /executions?status=RUNNING), one line each with the
 * provider, model and attempt; a click selects the task. Silent with an older runtime.
 */
function RunningAiRuns({ onPick }: { onPick: (taskId: string) => void }) {
  const { adapter } = useRuntime();
  const status = useResource(selectors.status);
  const live = adapter.mode === 'live' && status.status === 'success' && status.data.capabilities.taskRuns;
  const q = useAdapterQuery(live ? 'executions:running' : null, loadRunningRuns);
  if (q.status !== 'success' || q.data.items.length === 0) return null;
  return (
    <div className="mt-2 border-t border-[var(--cr-line)] pt-2" data-testid="running-ai-runs">
      <p className="text-xs font-medium text-[var(--cr-muted)]">{trn(q.data.total, '{n} AI task run in progress', '{n} AI task runs in progress')}</p>
      <ul aria-label={tr('AI task runs in progress')} className="mt-1 space-y-0.5">
        {q.data.items.map((x) => (
          <li key={x.id}>
            <button type="button" onClick={() => x.taskId && onPick(x.taskId)} className={`text-left text-[12.5px] ${LINK}`}>
              {x.taskTitle ?? x.taskId ?? x.id}
            </button>
            <span className="text-xs text-[var(--cr-muted)]"> {x.executor === 'agent' ? tr('read-only {provider} mission', { provider: providerName(x.selection?.provider) }) : x.current ? `${providerName(x.current.provider)}${x.current.model ? ` ${x.current.model}` : ''}${tr(', attempt {n}', { n: x.current.attempt ?? '?' })}${x.maxAttempts ? tr(' of up to {n}', { n: x.maxAttempts }) : ''}` : tr('choosing a provider')}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The run of one task (live AI run panel with cancel, or Start disabled with the reason), its
 * earlier AI runs, missions, mission log, event timeline and results (inspector on Execution).
 */
export function ExecutionDetail({ taskId, missionId, onMission, onSelectTask }: { taskId: string; missionId: string | null; onMission: (id: string) => void; onSelectTask?: (id: string) => void }) {
  const detail = useAdapterQuery(`task:${taskId}`, (a) => a.getTask(taskId));
  const history = useAdapterQuery(`hist:${taskId}`, (a) => a.pageTaskHistory(taskId, { limit: 50 }));
  return (
    <QueryView q={detail} label={tr('Reading the task from the runtime')}>
      {(d) => {
        const mission = d.missions.find((m) => m.id === missionId) ?? d.missions[0] ?? null;
        return (
          <div className="min-w-0 space-y-5" data-testid="execution-detail">
            <p className="text-xs text-muted">{tr('{agent} with {provider}, attempt {n}', { agent: d.task.assignedAgent ?? tr('unassigned'), provider: d.task.provider ?? tr('no provider yet'), n: d.task.attempts })}{d.task.maxRetries !== null ? tr(' of {n}', { n: d.task.maxRetries + 1 }) : ''}</p>
            {(d.startability || d.executions.length > 0) && (
              <section aria-labelledby="cr-run-h">
                <h3 id="cr-run-h" className="mb-1.5 text-[13px] font-semibold">{tr('Run')}</h3>
                <TaskRunControl detail={d} onSelect={onSelectTask} />
              </section>
            )}
            {earlierRuns(d).length > 0 && (
              <section aria-labelledby="cr-runs-h">
                <h3 id="cr-runs-h" className="mb-1.5 text-[13px] font-semibold">{tr('Earlier AI runs')} <span className="font-normal text-muted">{d.executionsTotal - 1}</span></h3>
                <div className="space-y-2">{earlierRuns(d).map((x) => <ExecutionPanel key={x.id} execution={x} canAct={false} />)}</div>
              </section>
            )}
            <section aria-labelledby="cr-missions-h">
              <h3 id="cr-missions-h" className="mb-1.5 text-[13px] font-semibold">{tr('Missions')} <span className="font-normal text-muted">{d.missionsTotal}</span></h3>
              {d.missions.length === 0 ? <p className="text-[13px] text-muted">{tr('No mission started for this task yet.')}</p> : (
                <ul aria-label={tr('Missions')} className="space-y-0.5">
                  {d.missions.map((m) => (
                    <li key={m.id}>
                      <button type="button" aria-pressed={mission?.id === m.id} onClick={() => onMission(m.id)}
                        className={`grid w-full grid-cols-[1fr_auto] gap-x-3 rounded-md px-2.5 py-2 text-left transition-colors ${mission?.id === m.id ? 'bg-primary/15' : 'hover:bg-[var(--cr-ink)]/5'}`}>
                        <span className="min-w-0"><span className="block truncate text-[13px]">{tr('{kind} with {provider}', { kind: m.kind ?? tr('mission'), provider: m.provider ?? tr('unknown provider') })}</span>
                          <span className="block font-mono text-[11px] text-faint">{m.id}</span>
                          {m.reason && <span className="block text-xs text-danger">{m.reason}</span>}</span>
                        <span className="text-right"><StatusBadge status={m.status} /><span className="block text-[11px] text-faint">{relativeTime(m.updatedAt)}</span></span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {mission && <MissionLog missionId={mission.id} />}
            <section aria-labelledby="cr-events-h">
              <h3 id="cr-events-h" className="mb-1.5 text-[13px] font-semibold">{tr('Event timeline')}</h3>
              <QueryView q={history} label={tr('Loading the task history')}>
                {(page) => page.items.length === 0 ? <p className="text-[13px] text-muted">{tr('No recorded event.')}</p> : (
                  <>
                    <ol aria-label={tr('Task events, newest first')} className="space-y-1">
                      {page.items.map((h) => (
                        <li key={h.id} className="grid grid-cols-[84px_12px_1fr] gap-2 py-1 text-[12.5px]">
                          <time dateTime={h.at} className="text-[11.5px] tabular-nums text-faint" title={dateTime(h.at)}>{relativeTime(h.at)}</time>
                          <span aria-hidden className={`mt-1.5 size-2 rounded-full ${h.severity === 'error' || h.severity === 'critical' ? 'bg-danger' : h.severity === 'warning' ? 'bg-warning' : h.kind === 'transition' ? 'bg-primary' : 'bg-border-strong'}`} />
                          <span className="min-w-0">
                            {h.kind === 'transition'
                              ? <>{h.from ? tr('{from} to {to}', { from: statusWord(h.from), to: statusWord(h.to) }) : tr('Created as {to}', { to: statusWord(h.to) })}{h.by && <span className="text-muted"> {tr('by {who}', { who: h.by })}</span>}{h.reason && <span className="block text-xs text-muted">{h.reason}</span>}</>
                              : <>{h.message}<span className="block font-mono text-[10.5px] text-faint">{h.type}</span></>}
                          </span>
                        </li>
                      ))}
                    </ol>
                    {page.nextCursor && <p className="pt-2 text-xs text-muted">{tr('Showing the {n} most recent of {total} events.', { n: page.items.length, total: page.total })} <Link className={LINK} to={`/tasks?id=${encodeURIComponent(taskId)}`}>{tr('Full history in Tasks')}</Link></p>}
                  </>
                )}
              </QueryView>
            </section>
            <Results d={d} />
          </div>
        );
      }}
    </QueryView>
  );
}

function MissionLog({ missionId }: { missionId: string }) {
  const log = useAdapterQuery(`log:${missionId}`, (a) => a.getExecutionLog(missionId));
  return (
    <section aria-labelledby="cr-log-h">
      <h3 id="cr-log-h" className="mb-1.5 text-[13px] font-semibold">{tr('Mission log')} <span className="font-mono text-[11px] font-normal text-muted">{missionId}</span></h3>
      <div className={log.status === 'error' ? '' : 'rounded-md border border-border bg-[var(--cr-log)]'}>
        <QueryView q={log} label={tr('Loading the mission log')} gap={<>{tr('Mission status, provider and failure reason above come from the runtime and stay accurate.')}</>}>
          {(l) => <LogView log={l} />}
        </QueryView>
      </div>
    </section>
  );
}

function Results({ d }: { d: TaskDetail }) {
  const [trace] = useTrace();
  return (
    <section aria-labelledby="cr-results-h" className="space-y-3 text-[13px]">
      <h3 id="cr-results-h" className="text-[13px] font-semibold">{tr('Results')} <span className="font-normal text-muted">{trn(d.deliverables.length, '{n} deliverable', '{n} deliverables')}</span></h3>
      {d.deliverables.length === 0 ? <p className="text-muted">{d.task.expectedOutputs.length ? tr('No deliverable produced yet. Expected: {outputs}.', { outputs: d.task.expectedOutputs.join(', ') }) : tr('No deliverable produced yet.')}</p> : (
        <ul aria-label={tr('Deliverables of this task')} className="space-y-1">
          {d.deliverables.map((x) => (
            <li key={x.id}>
              <Link to={traceHref('deliverables', { ...trace, deliverable: x.id })} className="flex items-center gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-[var(--cr-ink)]/5">
                <FileText aria-hidden className="size-4 shrink-0 text-faint" />
                <span className="min-w-0 flex-1"><span className="block truncate">{x.name}</span><span className="block text-[11px] text-faint">v{x.version ?? '?'}, {x.producedBy ?? tr('unknown agent')}</span></span>
                <StatusBadge status={x.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {d.task.acceptanceCriteria.length > 0 && (
        <div>
          <p className="mb-1 text-xs text-faint">{tr('Acceptance criteria')}</p>
          <ul className="list-disc space-y-0.5 pl-4 text-[12.5px]">{d.task.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}</ul>
        </div>
      )}
      {d.approvals.length > 0 && (
        <div>
          <p className="mb-1 text-xs text-faint">{tr('Approvals on this task')}</p>
          <ul className="space-y-1">{d.approvals.map((a) => <li key={a.id} className="flex items-center justify-between gap-2 text-[12.5px]"><Link className={LINK} to={`/approvals?id=${encodeURIComponent(a.id)}`}>{a.action}</Link><StatusBadge status={a.status} /></li>)}</ul>
        </div>
      )}
    </section>
  );
}
