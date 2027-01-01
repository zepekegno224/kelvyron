// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { createContext, useContext, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Check, CircleDashed, Hand, Loader2, PauseCircle, PartyPopper, PlayCircle, Radar, Target, XCircle } from 'lucide-react';
import type { Approval, Task, WorkflowRun } from '../types/domain';
import { selectors, useResource } from '../hooks/useResource';
import { useRuntime } from '../app/providers';
import { useAdapterQuery } from '../components/control/useQuery';
import { QueryView } from '../components/control/ui';
import { Card, ProgressBar } from '../components/shared/Card';
import { Resource } from '../components/shared/Resource';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { StatusBadge } from '../components/shared/StatusBadge';
import { ApprovalDecision } from '../components/approvals/ApprovalDecision';
import { DeliverableReader, latestDeliverable } from '../components/shared/DeliverableReader';
import { TicketDetail } from '../components/tasks/TicketDetail';
import { ReviewFindings } from '../components/tasks/ReviewOutcome';
import { TaskReviewById, useTaskReview } from '../components/tasks/TaskReviewPanel';
import { useSelection } from '../hooks/useSelection';
import { RunChain } from '../components/workflows/RunChain';
import { NewObjective } from '../components/workflows/NewObjective';
import { AutonomyBanner, DeliberationLog, RequestChanges } from '../components/workflows/Deliberation';
import { StatusIcon } from '../components/tasks/TicketList';
import { STATUS_META } from '../components/tasks/ticket';
import { runHref, validTraceId } from '../components/control/trace';
import { accepted, isFinished, journey, lastReview, nextStep, objectiveOrder, redoable, type NextStep, type Phase, type PhaseState } from '../utils/objective';
import { dateTime, relativeTime } from '../utils/format';
import { RetryTaskButton } from '../components/tasks/RetryTask';
import { N_, tr } from '../i18n';

const LINK = 'font-medium text-primary hover:underline';
const ticket = (id: string) => `/tasks?id=${encodeURIComponent(id)}`;

/** Opens a task in the side panel of this page (?task=), so its details are one click away. */
const OpenTask = createContext<((id: string) => void) | null>(null);

function TaskLink({ id, className = LINK, children }: { id: string; className?: string; children: ReactNode }) {
  const open = useContext(OpenTask);
  if (!open) return <Link to={ticket(id)} className={className}>{children}</Link>;
  return <button type="button" onClick={() => open(id)} data-testid="open-task" className={`text-left ${className}`}>{children}</button>;
}

/** Labels are English (N_), shown with tr(). */
const PHASE_STYLE: Record<PhaseState, { icon: ReactNode; ring: string; label: string }> = {
  done: { icon: <Check aria-hidden className="size-3.5" strokeWidth={3} />, ring: 'bg-success text-on-primary', label: N_('Done') },
  active: { icon: <Loader2 aria-hidden className="size-3.5 animate-spin" />, ring: 'bg-primary/15 text-primary ring-1 ring-primary/40', label: N_('In progress') },
  you: { icon: <Hand aria-hidden className="size-3.5" />, ring: 'bg-warning text-on-primary', label: N_('Waiting for you') },
  failed: { icon: <XCircle aria-hidden className="size-3.5" />, ring: 'bg-danger text-on-primary', label: N_('Failed') },
  waiting: { icon: <CircleDashed aria-hidden className="size-3.5" />, ring: 'bg-surface-3 text-faint', label: N_('Not started') },
};

/** Whether a run waits for a person: a pending gate or approval, a review, a failure. */
function needsYou(run: WorkflowRun, tasks: Task[], approvals: Approval[]): boolean {
  const own = tasks.filter((t) => t.workflowRunId === run.id);
  const ids = new Set(own.map((t) => t.id));
  return own.some((t) => t.status === 'REVIEW' || t.status === 'FAILED')
    || approvals.some((a) => a.status === 'PENDING' && ((a.taskId && ids.has(a.taskId)) || a.target.startsWith(`gate:${run.id}:`)));
}

// ---------------------------------------------------------------------------------------------
// /objectives: every run, those waiting for a person first.

export function ObjectivesPage() {
  const runs = useResource(selectors.workflows);
  const tasks = useResource(selectors.tasks);
  const approvals = useResource(selectors.approvals);
  return (
    <>
      <PageIntro>
        {tr('Each objective you gave KELVYRON, where it stands and what it needs from you. Give a new one here (or in a terminal with')}{' '}
        <code className="font-mono text-xs">kelvyron plan "your objective"</code>{tr('): KELVYRON plans it and breaks it into tasks; you approve them, or let the agents decide between themselves and step in only when they do not agree.')}
      </PageIntro>
      <div className="mb-4"><NewObjective /></div>
      <Resource state={runs} label={tr('Loading objectives')}>
        {(list) => {
          if (!list.length) return <Card><EmptyState title={tr('No objective yet')}>{tr('Give one with')} <strong>{tr('New objective')}</strong> {tr('above, or')} <code className="font-mono">kelvyron plan "your objective"</code>.</EmptyState></Card>;
          const t = tasks.data ?? [];
          const a = approvals.data ?? [];
          const ordered = objectiveOrder(list, (r) => needsYou(r, t, a));
          const open = ordered.filter((r) => !isFinished(r));
          const over = ordered.filter(isFinished);
          return (
            <div className="space-y-5">
              {open.length ? (
                <ul className="space-y-3" aria-label={tr('Objectives in progress')}>
                  {open.map((r) => <ObjectiveRow key={r.id} run={r} tasks={t} approvals={a} />)}
                </ul>
              ) : <Card><EmptyState title={tr('Nothing in progress')}>{tr('Every objective is finished. Give a new one with')} <strong>{tr('New objective')}</strong> {tr('above.')}</EmptyState></Card>}
              {over.length > 0 && (
                <details className="group" data-testid="objectives-finished">
                  <summary className="cursor-pointer text-[13px] font-medium text-muted hover:text-text">{tr('Finished ({n})', { n: over.length })}</summary>
                  <ul className="mt-3 space-y-3" aria-label={tr('Finished objectives')}>
                    {over.map((r) => <ObjectiveRow key={r.id} run={r} tasks={t} approvals={a} />)}
                  </ul>
                </details>
              )}
            </div>
          );
        }}
      </Resource>
    </>
  );
}

function ObjectiveRow({ run, tasks, approvals }: { run: WorkflowRun; tasks: Task[]; approvals: Approval[] }) {
  const phases = journey(run, tasks, approvals);
  const next = nextStep(run, phases, tasks, approvals);
  const you = next.kind === 'decide' || next.kind === 'review' || next.kind === 'failed' || next.kind === 'paused';
  return (
    <li>
      <Link to={`/objectives/${encodeURIComponent(run.id)}`} data-testid="objective-row" data-needs-you={you}
        className={`block rounded-[var(--radius-card)] border bg-surface p-4 transition-colors hover:border-border-strong ${you ? 'border-warning/50' : 'border-border'}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="min-w-0 flex-1 text-[14.5px] font-medium leading-snug text-text">{run.objective ?? run.name}</p>
          <StatusBadge status={run.status} />
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
          <PhaseDots phases={phases} />
          <span className={you ? 'font-medium text-warning' : ''}>{you ? `${tr('Needs you:')} ` : `${tr('Now:')} `}{next.title}</span>
          <span className="ml-auto">{run.name} · {tr('started {time}', { time: relativeTime(run.startedAt) })}</span>
        </div>
      </Link>
    </li>
  );
}

function PhaseDots({ phases }: { phases: Phase[] }) {
  return (
    <span className="inline-flex items-center gap-1" aria-label={phases.map((p) => `${p.title}: ${tr(PHASE_STYLE[p.state].label)}`).join(', ')}>
      {phases.map((p) => <span key={p.key} title={`${p.title}: ${tr(PHASE_STYLE[p.state].label)}`} className={`grid size-4 place-items-center rounded-full [&_svg]:size-2.5 ${PHASE_STYLE[p.state].ring}`}>{PHASE_STYLE[p.state].icon}</span>)}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// /objectives/:runId: one objective from start to end.

export function ObjectivePage() {
  const { runId } = useParams();
  if (!validTraceId(runId)) return <Navigate to="/objectives" replace />;
  return <ObjectiveView runId={runId} />;
}

function ObjectiveView({ runId }: { runId: string }) {
  const runs = useResource(selectors.workflows);
  const tasks = useResource(selectors.tasks);
  const approvals = useResource(selectors.approvals);
  const activity = useResource(selectors.activity);
  const [picked, setPicked] = useState<string | null>(null);
  const [openId, setOpenId] = useSelection('task');
  // Tasks opened from inside the panel (dependencies), so the panel can go back.
  const [trail, setTrail] = useState<string[]>([]);
  const open = (id: string) => { setTrail([]); setOpenId(id); };
  return (
    <OpenTask.Provider value={open}>
    <Resource state={runs} label={tr('Loading the objective')}>
      {(list) => {
        const run = list.find((r) => r.id === runId);
        if (!run) return <Card><EmptyState title={tr('Objective not found')}>{tr('No run with id')} <code className="font-mono">{runId}</code>. <Link to="/objectives" className={LINK}>{tr('All objectives')}</Link></EmptyState></Card>;
        const all = tasks.data ?? [];
        const apps = approvals.data ?? [];
        const phases = journey(run, all, apps);
        const next = nextStep(run, phases, all, apps);
        const focus = phases.find((p) => p.key === picked) ?? next.phase ?? phases.find((p) => p.state === 'you' || p.state === 'failed' || p.state === 'active') ?? [...phases].reverse().find((p) => p.state === 'done') ?? phases[0];
        const work = phases.find((p) => p.key === 'work');
        const current = openId ? all.find((t) => t.id === openId) ?? null : null;
        return (
          <div className="space-y-5" data-testid="objective-page">
            <Link to="/objectives" className="inline-flex items-center gap-1 text-xs text-muted hover:text-text"><ArrowLeft aria-hidden className="size-3" />{tr('All objectives')}</Link>
            <header className="space-y-2">
              <p className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.04em] text-faint"><Target aria-hidden className="size-3.5" />{tr('Objective')}</p>
              <h2 className="max-w-[80ch] text-[20px] font-semibold leading-snug tracking-[-0.01em]" data-testid="objective-text">{run.objective ?? run.name}</h2>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                <StatusBadge status={run.status} />
                <span>{run.name}</span>
                <span>{tr('Started')} <time dateTime={run.startedAt ?? undefined} title={dateTime(run.startedAt)}>{relativeTime(run.startedAt)}</time></span>
                <Link to={`/workflows/${encodeURIComponent(run.id)}`} className={LINK}>{tr('Run details')}</Link>
                <Link to={runHref(run.id)} className={`inline-flex items-center gap-1 ${LINK}`}><Radar aria-hidden className="size-3.5" />{tr('Control center')}</Link>
              </p>
            </header>

            <AutonomyBanner run={run} approvals={apps} />
            <NowCard run={run} next={next} phases={phases} />
            <RunChain run={run} />

            <Card title={tr('The journey')} bodyClassName="">
              {/* One row when the card is wide enough, else two rows, else two columns (container widths,
                  so the sidebar and the window size both count). Each cell draws its own right and bottom
                  border, and the wrapper hides the outer ones, so a short last row leaves no grey cells. */}
              <div className="@container overflow-hidden border-b border-border">
              <ol className="-mb-px -mr-px grid grid-cols-2 @lg:grid-cols-[repeat(var(--half),minmax(0,1fr))] @4xl:grid-cols-[repeat(var(--all),minmax(0,1fr))]"
                style={{ '--all': phases.length, '--half': Math.ceil(phases.length / 2) } as CSSProperties} aria-label={tr('Phases')}>
                {phases.map((p, i) => (
                  <li key={p.key} className="min-w-0 border-b border-r border-border bg-surface">
                    <button type="button" onClick={() => setPicked(p.key)} aria-pressed={p.key === focus.key} data-testid="phase" data-state={p.state}
                      className={`flex h-full w-full items-start gap-2.5 px-4 py-3 text-left transition-colors hover:bg-surface-2 ${p.key === focus.key ? 'bg-surface-2 shadow-[inset_0_-2px_0_var(--color-primary)]' : ''}`}>
                      <span className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full ${PHASE_STYLE[p.state].ring}`}>{PHASE_STYLE[p.state].icon}</span>
                      <span className="min-w-0">
                        <span className="block break-words text-[13px] font-semibold">{i + 1}. {p.title}</span>
                        <span className="block text-xs text-muted">{tr(PHASE_STYLE[p.state].label)}{p.key === 'work' && p.total ? `, ${tr('{done} of {total}', { done: p.done, total: p.total })}` : ''}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
              </div>
              <PhaseDetail phase={focus} run={run} />
            </Card>

            {work && (
              <Card title={work.total ? tr('The work ({done} of {total} done)', { done: work.done, total: work.total }) : tr('The work')} bodyClassName="">
                {work.total ? (
                  <>
                    <div className="border-b border-border px-4 py-3"><ProgressBar value={work.done / work.total} label={tr('Work done')} /></div>
                    <WorkList phase={work} />
                  </>
                ) : <EmptyState title={tr('No task yet')}>{tr('The tasks are created once the plan and its tasks are approved. Each then runs by itself.')}</EmptyState>}
              </Card>
            )}
            {current && (
              <TicketDetail task={current} all={all} runs={list} approvals={apps} events={activity.data ?? []}
                previous={trail.length ? all.find((t) => t.id === trail[trail.length - 1]) ?? null : null}
                onSelect={(id) => { setTrail((t) => [...t, current.id]); setOpenId(id); }}
                onBack={() => { const prev = trail[trail.length - 1]; setTrail((t) => t.slice(0, -1)); if (prev) setOpenId(prev); }}
                onClose={() => { setTrail([]); setOpenId(null); }} />
            )}
          </div>
        );
      }}
    </Resource>
    </OpenTask.Provider>
  );
}

const NOW_STYLE: Record<NextStep['kind'], { icon: ReactNode; box: string }> = {
  decide: { icon: <Hand aria-hidden className="size-5 text-warning" />, box: 'border-warning/50 bg-warning/[0.07]' },
  review: { icon: <Hand aria-hidden className="size-5 text-warning" />, box: 'border-warning/50 bg-warning/[0.07]' },
  failed: { icon: <AlertTriangle aria-hidden className="size-5 text-danger" />, box: 'border-danger/40 bg-danger/[0.06]' },
  paused: { icon: <PauseCircle aria-hidden className="size-5 text-warning" />, box: 'border-warning/50 bg-warning/[0.07]' },
  working: { icon: <Loader2 aria-hidden className="size-5 animate-spin text-primary" />, box: 'border-primary/30 bg-primary/[0.05]' },
  start: { icon: <PlayCircle aria-hidden className="size-5 text-primary" />, box: 'border-primary/30 bg-primary/[0.05]' },
  done: { icon: <PartyPopper aria-hidden className="size-5 text-success" />, box: 'border-success/40 bg-success/[0.06]' },
  cancelled: { icon: <XCircle aria-hidden className="size-5 text-muted" />, box: 'border-border bg-surface' },
  waiting: { icon: <CircleDashed aria-hidden className="size-5 text-muted" />, box: 'border-border bg-surface' },
};

/** What happens now, or what is expected from the person, with what to read and the action itself. */
function NowCard({ run, next, phases }: { run: WorkflowRun; next: NextStep; phases: Phase[] }) {
  const { refresh } = useRuntime();
  const reviewer = useTaskReview();
  const s = NOW_STYLE[next.kind];
  const gate = next.phase?.stages.find((x) => x.gate)?.gate ?? null;
  // What to read before deciding: the plan, the proposed task list (both, for the one decision of
  // 2.0.0), or the last result.
  const ofType = (type: string) => next.phase?.tasks.filter((t) => t.type === type) ?? [];
  const readTasks: Task[] = gate === 'plan-and-tasks-approval' ? [...ofType('planning'), ...ofType('breakdown')]
    : gate === 'plan-approval' ? ofType('planning')
      : gate === 'breakdown-approval' ? ofType('breakdown')
        // A software delivery reads as its steps: the plan is in the step before the gate.
        : gate === 'implementation-plan-approval' ? phases.flatMap((p) => p.tasks).filter((t) => t.type === 'planning')
        : gate === 'delivery-acceptance' ? [...(phases.find((p) => p.key === 'work')?.tasks ?? [])].reverse().filter((t) => t.status === 'COMPLETED').slice(0, 1) : [];
  // A review that asked for changes, or code nothing ran, does not stop the delivery: say it where
  // the work is accepted.
  const work = phases.find((p) => p.key === 'work')?.tasks ?? [];
  const accepting = next.kind === 'done' || gate === 'delivery-acceptance';
  const reviews = accepting
    ? work.filter((t) => (t.type === 'code-review' || t.type === 'review') && t.status === 'COMPLETED') : [];
  // Delivered but never accepted: the review is what there is to read before using it.
  const runTasks = phases.flatMap((p) => p.tasks);
  const unread = next.kind === 'done' && !accepted(run, runTasks) ? lastReview(run, runTasks) : null;
  return (
    <section aria-labelledby="now-h" data-testid="objective-now" data-kind={next.kind} className={`rounded-[var(--radius-card)] border p-4 ${s.box}`}>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 shrink-0">{s.icon}</span>
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-xs font-medium uppercase tracking-[0.04em] text-faint">{tr('Now')}</p>
          <h3 id="now-h" className="text-[16px] font-semibold leading-snug">{next.title}</h3>
          {next.detail && <p className="whitespace-pre-line text-[13px] text-muted">{next.detail}</p>}
          {next.tasks.length > 0 && (
            <ul className="space-y-1">
              {next.tasks.slice(0, 6).map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2 text-[13px]">
                  <StatusIcon status={t.status} className="size-3.5" />
                  <TaskLink id={t.id}>{t.title}</TaskLink>
                  {t.assignedAgent && <span className="text-xs text-muted">{t.assignedAgent}</span>}
                </li>
              ))}
            </ul>
          )}
          {accepting && run.commandsRunByKelvyron === false && (
            <p className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning/[0.07] p-3 text-[13px]" data-testid="nothing-run-notice">
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />{tr('KELVYRON ran no test and no command on this work: that it works rests only on what the agents report.')}
            </p>
          )}
          {reviews.map((t) => <ReviewNotice key={t.id} task={t} work={work} />)}
          {unread && (
            <details open className="rounded-md border border-border bg-surface p-3" data-testid="unaccepted-review">
              <summary className="cursor-pointer text-[13px] font-medium">{tr('Read before using it: {title}', { title: unread.title })}</summary>
              <div className="mt-2"><TaskOutput taskId={unread.id} /></div>
            </details>
          )}
          {readTasks.map((rt, i) => (
            <details key={rt.id} open={i === 0} className="rounded-md border border-border bg-surface p-3">
              <summary className="cursor-pointer text-[13px] font-medium">{tr('Read before deciding: {title}', { title: rt.title })}</summary>
              <div className="mt-2"><TaskOutput taskId={rt.id} /></div>
            </details>
          ))}
          {next.kind === 'decide' && gate && run.deliberation?.[gate] && <DeliberationLog d={run.deliberation[gate]} gate={gate} />}
          {next.kind === 'decide' && next.approval && <ApprovalDecision key={next.approval.id} approval={next.approval} onDecided={refresh} />}
          {next.kind === 'decide' && next.approval && gate === 'plan-and-tasks-approval' && <RequestChanges key={`rc-${next.approval.id}`} runId={run.id} />}
          {next.kind === 'decide' && next.approval && gate === 'delivery-acceptance' && <RequestChanges key={`rc-${next.approval.id}`} runId={run.id} work={redoable(phases)} />}
          {next.kind === 'review' && next.tasks.slice(0, 5).map((t) => <TaskReviewById key={t.id} taskId={t.id} title={next.tasks.length > 1 ? t.title : null} />)}
          {next.kind === 'failed' && next.tasks.length > 0 && (
            <div className="space-y-2">{next.tasks.slice(0, 5).map((t) => <RetryTaskButton key={t.id} taskId={t.id} title={next.tasks.length > 1 ? t.title : null} />)}</div>
          )}
          {next.command && !(next.kind === 'review' && reviewer.accept) && <p className="text-xs text-muted">{tr('In a terminal:')} <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px] text-text">{next.command}</code></p>}
          {next.kind === 'done' && <p className="text-[13px]"><Link to={runHref(run.id)} className={LINK}>{tr('See every deliverable in the Control center')}</Link></p>}
        </div>
      </div>
    </section>
  );
}

function PhaseDetail({ phase, run }: { phase: Phase; run: WorkflowRun }) {
  const ai = phase.tasks.filter((t) => (t.type === 'planning' || t.type === 'breakdown' || t.type === 'analysis') && t.status === 'COMPLETED');
  return (
    <div className="space-y-3 p-4" data-testid="phase-detail">
      <p className="text-[13px] text-muted">{phase.explain}</p>
      {phase.stages.length === 0 ? <p className="text-[13px] text-faint">{tr('Nothing here yet.')}</p> : (
        <ul className="space-y-1.5">
          {phase.stages.map((st) => {
            const t = phase.tasks.find((x) => st.taskIds.includes(x.id));
            const status = t?.status ?? st.status;
            return (
              <li key={st.key} className="flex flex-wrap items-center gap-2 text-[13px]">
                <StatusIcon status={status} className="size-3.5" />
                {t ? <TaskLink id={t.id} className="text-text hover:underline">{st.title}</TaskLink> : <span>{st.title}</span>}
                <span className="text-xs text-muted">{tr(STATUS_META[status].label)}{st.gate ? (phase.agentStages.includes(st.key) ? `, ${tr('the agents decide')}` : `, ${tr('your decision')}`) : t?.assignedAgent ? `, ${t.assignedAgent}` : ''}</span>
              </li>
            );
          })}
        </ul>
      )}
      {phase.stages.filter((st) => st.gate && run.deliberation?.[st.gate]).map((st) => <DeliberationLog key={st.key} d={run.deliberation![st.gate!]} gate={st.gate!} />)}
      {phase.approval && (
        <p className="text-xs text-muted" data-testid="phase-approval">
          {phase.approval.status === 'PENDING' ? tr('Waiting for your decision')
            : phase.approval.status === 'REVOKED' ? tr('Sent back for changes')
              : phase.approval.decidedByAgents ? `${tr('Approved by the agents (author and critic agreed)')}${phase.approval.decidedBy ? `, ${tr("on {name}'s mandate", { name: phase.approval.decidedBy })}` : ''}`
                : phase.approval.status === 'REJECTED'
                  ? (phase.approval.decidedBy ? tr('Rejected by {name}', { name: phase.approval.decidedBy }) : tr('Rejected'))
                  : (phase.approval.decidedBy ? tr('Approved by {name}', { name: phase.approval.decidedBy }) : tr('Approved'))}
          {' '}(<Link to={`/approvals?id=${encodeURIComponent(phase.approval.id)}`} className={LINK}>{phase.approval.id}</Link>)
        </p>
      )}
      {phase.key !== 'work' && ai.map((t) => (
        <details key={t.id} className="rounded-md border border-border p-3">
          <summary className="cursor-pointer text-[13px] font-medium">{tr('What the AI wrote: {title}', { title: t.title })}</summary>
          <div className="mt-2"><TaskOutput taskId={t.id} /></div>
        </details>
      ))}
      {phase.key === 'work' && phase.total > 0 && <p className="text-[13px]">{tr('The tasks are listed below.')} <Link to={runHref(run.id)} className={LINK}>{tr('See their dependencies in the Control center')}</Link></p>}
    </div>
  );
}

/** The work tasks in creation order, each with its description, agent, dependencies and result. */
function WorkList({ phase }: { phase: Phase }) {
  const titleOf = new Map(phase.stages.map((s) => [s.key, s.title]));
  return (
    <ol className="divide-y divide-border" aria-label={tr('Work tasks')}>
      {phase.stages.map((st) => {
        const t = phase.tasks.find((x) => st.taskIds.includes(x.id));
        if (!t) return null;
        const after = st.dependsOn.map((k) => titleOf.get(k)).filter(Boolean);
        return (
          <li key={st.key} className="px-4 py-3" data-testid="work-task">
            <div className="flex flex-wrap items-center gap-2">
              <StatusIcon status={t.status} />
              <TaskLink id={t.id} className="text-[13.5px] font-medium text-text hover:underline">{t.title}</TaskLink>
              <span className="text-xs text-muted">{tr(STATUS_META[t.status].label)}{t.assignedAgent ? `, ${t.assignedAgent}` : ''}</span>
            </div>
            {t.objective && t.objective !== t.title && <p className="mt-1 text-[13px] text-text/85 sm:pl-6">{t.objective}</p>}
            {after.length > 0 && <p className="mt-0.5 text-xs text-faint sm:pl-6">{tr('Starts after: {tasks}', { tasks: after.join(', ') })}</p>}
            {t.status === 'COMPLETED' && (
              <details className="mt-1.5 sm:pl-6">
                <summary className="cursor-pointer text-xs font-medium text-primary">{tr('Result')}</summary>
                <div className="mt-2"><TaskOutput taskId={t.id} /></div>
              </details>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** A review that asked for changes, with what it found and what ran after it. Nothing otherwise. */
function ReviewNotice({ task, work }: { task: Task; work: Task[] }) {
  const q = useAdapterQuery(`objective-task:${task.id}`, (a) => a.getTask(task.id));
  if (q.status === 'error') return <p role="note" className="text-[13px] text-muted">{tr('The verdict of this review could not be read: {title}', { title: task.title })} <TaskLink id={task.id}>{tr('Open the task')}</TaskLink></p>;
  const review = q.data?.review;
  if (review?.verdict !== 'REQUEST_CHANGES') return null;
  const after = work.filter((t) => t.dependencies.includes(task.id)).map((t) => t.title);
  return (
    <div className="space-y-2 rounded-md border border-warning/50 bg-warning/[0.07] p-3" data-testid="review-notice">
      <p className="flex items-start gap-2 text-[13px] font-semibold"><AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />{tr('A review asked for changes: {title}', { title: task.title })}</p>
      <p className="text-xs text-muted">{after.length ? tr('Tasks that ran after this review: {tasks}', { tasks: after.join(', ') }) : tr('No task ran after this review to act on it.')}</p>
      <ReviewFindings review={review} limit={3} />
      <p className="text-[13px]"><TaskLink id={task.id}>{tr('Open the review')}</TaskLink></p>
    </div>
  );
}

/** The latest deliverable a task wrote, laid out for reading; without one, what its result says it did. */
function TaskOutput({ taskId }: { taskId: string }) {
  const q = useAdapterQuery(`objective-task:${taskId}`, (a) => a.getTask(taskId));
  return (
    <QueryView q={q} label={tr('Reading what was written')}>
      {(d) => {
        const dl = latestDeliverable(d.deliverables);
        // A code task or a review writes no document: what it says it did is its result.
        if (!dl && d.resultSummary) return (
          <div className="space-y-1.5" data-testid="objective-result-summary">
            <p className="whitespace-pre-wrap break-words text-[13px] text-text/85">{d.resultSummary}</p>
            <p className="text-[13px]"><TaskLink id={taskId}>{tr('Open the task')}</TaskLink></p>
          </div>
        );
        if (!dl) return <p className="text-[13px] text-muted">{tr('Nothing was written down for this step.')} <TaskLink id={taskId}>{tr('Open the task')}</TaskLink></p>;
        return <DeliverableReader id={dl.id} version={dl.version} name={dl.name} testId="objective-deliverable" />;
      }}
    </QueryView>
  );
}
