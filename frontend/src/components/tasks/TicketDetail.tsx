// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { ReactNode } from 'react';
import { runHref } from '../control/trace';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import type { ActivityEvent, Approval, Task, WorkflowRun } from '../../types/domain';
import { DetailPanel } from '../shared/DetailPanel';
import { StatusBadge } from '../shared/StatusBadge';
import { RiskTag } from '../approvals/ApprovalCard';
import { dateTime, dueInfo, humanize, relativeTime } from '../../utils/format';
import { taskKind } from '../../utils/status';
import { StatusIcon } from './TicketList';
import { TaskDescription, TaskInsight } from './TaskInsight';
import { STATUS_META, ticketContext, ticketKey, ticketTimeline } from './ticket';
import { tr } from '../../i18n';
import { runtimeText } from '../../i18n/runtime';
import { ProjectRef } from '../shared/ProjectRef';

const LINK = 'text-primary hover:underline';

function Block({ title, note, children, dup }: { title: string; note?: string; children: ReactNode; dup?: string }) {
  return (
    <section data-dup={dup}>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.04em] text-faint">{title}{note && <span className="ml-2 font-normal normal-case tracking-normal">({note})</span>}</h3>
      {children}
    </section>
  );
}

/** One property: its label above its value, in the property grid at the top of the ticket. */
function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="mt-0.5 min-w-0 break-words text-[13px]">{children}</dd>
    </div>
  );
}

const PROP_GRID = 'grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3 md:grid-cols-4';

/** Ticket view of a task: header, properties, description, checklist, links and history. Read only. */
export function TicketDetail({ task, all, runs, approvals, events, previous = null, onSelect, onBack, onClose }: {
  task: Task; all: Task[]; runs: WorkflowRun[]; approvals: Approval[]; events: ActivityEvent[];
  /** Ticket this one was opened from inside the drawer, if any. */
  previous?: Task | null;
  onSelect: (id: string) => void; onBack?: () => void; onClose: () => void;
}) {
  const ctx = ticketContext(task, all, runs, approvals);
  const timeline = ticketTimeline(task, events);
  const due = dueInfo(task.dueAt, task.status === 'COMPLETED' || task.status === 'CANCELLED');
  const depRow = (id: string, t: Task | null) => (
    <li key={id} className="flex items-start gap-2 py-1">
      <span className="mt-[3px] shrink-0">{t ? <StatusIcon status={t.status} className="size-3.5" /> : <span className="block size-3.5" />}</span>
      <span className="min-w-0 flex-1 break-words">
        <span className="mr-2 whitespace-nowrap font-mono text-[11px] text-faint">{ticketKey(id)}</span>
        <button type="button" onClick={() => onSelect(id)} className={`text-left text-[13px] ${LINK}`}>{t?.title ?? id}</button>
      </span>
    </li>
  );

  return (
    <DetailPanel wide onClose={onClose} title={task.title}
      subtitle={<span className="inline-flex items-center gap-2"><span className="font-mono">{ticketKey(task.id)}</span><StatusIcon status={task.status} className="size-3.5" /><span className="text-muted">{tr(STATUS_META[task.status].label)}</span></span>}>
      {previous && onBack && (
        <button type="button" onClick={onBack} className="-mt-1 mb-4 inline-flex max-w-full items-center gap-1.5 text-[12.5px] text-muted hover:text-text">
          <ArrowLeft aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{tr('Back to')} <span className="font-mono">{ticketKey(previous.id)}</span> {previous.title}</span>
        </button>
      )}
      {/* Properties first, across the panel, so that the content below (description, latest result)
          keeps the whole width: the main ones always shown, the others one click away. */}
      <aside aria-label={tr('Ticket properties')} className="rounded-md border border-border bg-surface-2/50 px-3.5 py-3">
        <dl className={PROP_GRID}>
          <Prop label={tr('Status')}><StatusBadge status={task.status} /></Prop>
          <Prop label={tr('Assignee')}>{task.assignedAgent ? <Link className={LINK} to={`/agents?id=${encodeURIComponent(task.assignedAgent)}`}>{task.assignedAgent}</Link> : <span className="text-faint">{tr('Unassigned')}</span>}</Prop>
          <Prop label={tr('Provider')}>{task.provider ?? <span className="text-faint" title={tr('No provider is pinned on this task: the runtime chooses one for each run (see Run)')}>{tr('Automatic')}</span>}</Prop>
          <Prop label={tr('Workflow')}>{ctx.run ? <Link className={LINK} to={runHref(ctx.run.id)}>{ctx.run.name}</Link> : <span className="text-faint">{tr('None')}</span>}</Prop>
          {ctx.stage && <Prop label={tr('Stage')}>{ctx.stage.title}</Prop>}
          {due && <Prop label={tr('Due')}><span title={due.title} className={due.overdue ? 'font-medium text-danger' : ''}>{due.label}</span></Prop>}
          {task.interventionApprovalId && <Prop label={tr('Waiting for')}><Link className={LINK} to={`/approvals?id=${encodeURIComponent(task.interventionApprovalId)}`}>{task.interventionApprovalId}</Link></Prop>}
          <Prop label={tr('Updated')}><span title={dateTime(task.updatedAt)}>{relativeTime(task.updatedAt)}</span></Prop>
        </dl>
        <details className="group mt-2.5" data-testid="more-properties">
          <summary className="cursor-pointer text-xs font-medium text-muted hover:text-text">{tr('More properties')}</summary>
          <dl className={`mt-2.5 ${PROP_GRID}`}>
            <Prop label={tr('Priority')}><span className="tabular-nums">P{task.priority}</span></Prop>
            <Prop label={tr('Type')}>{taskKind(task.type)}</Prop>
            <Prop label={tr('Mode')}>{tr(humanize(task.mode))}</Prop>
            <Prop label={tr('Project')}><ProjectRef id={task.projectId} /></Prop>
            {!due && <Prop label={tr('Due')}><span className="text-faint">{tr('None')}</span></Prop>}
            <Prop label={tr('Attempts')}><span className="tabular-nums">{task.attempts}</span></Prop>
            <Prop label={tr('Created')}><span title={dateTime(task.createdAt)}>{relativeTime(task.createdAt)}</span></Prop>
            <Prop label={tr('Id')}><span className="break-all font-mono text-[11.5px] text-muted">{task.id}</span></Prop>
          </dl>
        </details>
      </aside>
      {/* The runtime detail (TaskInsight) has its own change history: when it shows it, the
          ticket's activity below (the same transitions and events) is not repeated. */}
      <div className="min-w-0 space-y-6 [&:has(#hist-h)_[data-dup=activity]]:hidden">
        {/* What the task is about comes first; run controls, blockers and history follow. */}
        <TaskDescription objective={task.objective} expectedOutputs={task.expectedOutputs} />
        <TaskInsight taskId={task.id} onSelect={onSelect} />

        {task.acceptanceCriteria.length === 0 && (
          <Block title={tr('Acceptance criteria')}><p className="text-[13px] text-muted">{tr('No acceptance criteria recorded.')}</p></Block>
        )}
        {task.acceptanceCriteria.length > 0 && !task.criteriaSummary && (
          <Block title={tr('Acceptance criteria')} note={tr('status not reported')}>
            <ul aria-label={tr('Acceptance criteria')} className="space-y-1.5">
              {task.acceptanceCriteria.map((c) => (
                <li key={c} className="flex gap-2.5 text-[13.5px]"><span aria-hidden className="mt-[9px] size-1.5 shrink-0 rounded-full bg-faint" />{c}</li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-faint">{tr('This runtime does not report which criteria are met, so none is ticked.')}</p>
          </Block>
        )}

        <Block title={tr('Dependencies')}>
          <p className="mb-1 text-xs text-muted">{tr('Blocked by')}</p>
          {ctx.dependencies.length ? <ul>{ctx.dependencies.map((d) => depRow(d.id, d.task))}</ul> : <p className="text-[13px] text-muted">{tr('Nothing.')}</p>}
          <p className="mb-1 mt-3 text-xs text-muted">{tr('Blocks')}</p>
          {ctx.blocking.length ? <ul>{ctx.blocking.map((t) => depRow(t.id, t))}</ul> : <p className="text-[13px] text-muted">{tr('Nothing.')}</p>}
        </Block>

        <Block title={tr('Linked approvals')}>
          {ctx.approvals.length ? (
            <ul className="space-y-2">
              {ctx.approvals.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2 text-[13px]">
                  <RiskTag cls={a.class} />
                  <span className="font-mono text-[12px]">{a.action}</span>
                  <StatusBadge status={a.status} />
                  <Link to={`/approvals?id=${encodeURIComponent(a.id)}`} className={`ml-auto text-xs ${LINK}`}>{tr('Open approval')}</Link>
                </li>
              ))}
            </ul>
          ) : <p className="text-[13px] text-muted">{tr('No approval was requested for this task.')}</p>}
        </Block>

        <Block title={tr('Activity')} dup="activity">
          {timeline.length ? (
            <ol aria-label={tr('Ticket activity')} className="space-y-3 border-l border-border pl-4">
              {timeline.map((e, i) => (
                <li key={i} className="relative text-[13px]">
                  <span aria-hidden className="absolute -left-[21px] top-1.5 size-2 rounded-full border border-border-strong bg-surface" />
                  {e.kind === 'transition'
                    ? <p><span className="font-medium">{e.by}</span> {e.from ? <>{tr('moved it from {from} to', { from: tr(humanize(e.from)) })}</> : <>{tr('created it as')}</>} <span className="font-medium">{tr(humanize(e.to))}</span>{e.reason ? <span className="text-muted">: {runtimeText(e.reason)}</span> : null}</p>
                    : <p className="break-words">{e.event.message} <span className="font-mono text-[11px] text-faint">{e.event.type}</span></p>}
                  <time dateTime={e.at} title={dateTime(e.at)} className="text-xs text-faint">{relativeTime(e.at)}</time>
                </li>
              ))}
            </ol>
          ) : <p className="text-[13px] text-muted">{tr('No activity recorded.')}</p>}
        </Block>
      </div>
    </DetailPanel>
  );
}
