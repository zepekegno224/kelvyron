// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState, type KeyboardEvent } from 'react';
import { CalendarClock, ChevronRight, Link2, ListChecks, MessageSquare, ShieldAlert, UserX } from 'lucide-react';
import type { Approval, Task, TaskStatus, WorkflowRun } from '../../types/domain';
import { relativeTime, dateTime, dueInfo } from '../../utils/format';
import { COLLAPSED_BY_DEFAULT, GROUP_ORDER, STATUS_META, ticketKey } from './ticket';
import { N_, tr } from '../../i18n';
import { runtimeText } from '../../i18n/runtime';

export function StatusIcon({ status, className = 'size-4' }: { status: TaskStatus; className?: string }) {
  const m = STATUS_META[status];
  return <m.icon aria-hidden className={`${className} shrink-0 ${m.tone}`} strokeWidth={2} />;
}

function Initials({ name }: { name: string }) {
  const letters = name.split(/[-_\s]+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
  return <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-3 text-[9.5px] font-semibold text-muted">{letters}</span>;
}

/**
 * Index of the row to focus after a navigation key, or null when the key is not handled.
 * `current` is -1 when focus is not on a row; `fromHeader` is then the first row of that group.
 */
export function nextRowIndex(key: string, current: number, count: number, fromHeader: number | null = null): number | null {
  if (!count) return null;
  switch (key) {
    case 'Home': return 0;
    case 'End': return count - 1;
    case 'ArrowDown': return current < 0 ? (fromHeader ?? 0) : Math.min(count - 1, current + 1);
    case 'ArrowUp': return current < 0 ? null : Math.max(0, current - 1);
    default: return null;
  }
}

/** Moves focus between ticket rows with the arrow keys, Home and End; ArrowDown on a group header enters that group. */
function onListKey(e: KeyboardEvent<HTMLDivElement>) {
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-ticket-row]')];
  const active = document.activeElement as HTMLElement | null;
  const i = rows.indexOf(active as HTMLElement);
  let fromHeader: number | null = null;
  if (i < 0 && active?.hasAttribute('data-group-toggle')) {
    const first = active.closest('section')?.querySelector<HTMLElement>('[data-ticket-row]');
    if (!first) return;
    fromHeader = rows.indexOf(first);
  }
  const next = nextRowIndex(e.key, i, rows.length, fromHeader);
  if (next === null) return;
  e.preventDefault();
  rows[next].focus();
}

/** Priority shown as a tier with its number: high (80 and up), medium (50 and up), low. */
/** Due date, comment count and criteria progress for a task row or card. Text only. */
export function TaskBadges({ task }: { task: Pick<Task, 'dueAt' | 'status' | 'commentCount' | 'criteriaSummary'> }) {
  const due = dueInfo(task.dueAt, task.status === 'COMPLETED' || task.status === 'CANCELLED');
  const c = task.criteriaSummary;
  return (
    <>
      {due && <span data-testid="due" title={due.title} className={`inline-flex items-center gap-1 ${due.overdue ? 'font-medium text-danger' : ''}`}><CalendarClock aria-hidden className="size-3" />{due.label}</span>}
      {(task.commentCount ?? 0) > 0 && <span className="inline-flex items-center gap-1" title={tr('Comments and decisions')}><MessageSquare aria-hidden className="size-3" />{task.commentCount}<span className="sr-only"> {tr('comments')}</span></span>}
      {c && c.total > 0 && (c.met > 0 || c.notMet > 0) && <span className="inline-flex items-center gap-1" title={tr('Acceptance criteria met')}><ListChecks aria-hidden className="size-3" />{c.met}/{c.total}<span className="sr-only"> {tr('criteria met')}</span></span>}
    </>
  );
}

/** The tier label is English (a filter value too): show it with tr(label), or tierPhrase(label). */
export function priorityTier(p: number): { label: string; bars: number; tone: string } {
  if (p >= 80) return { label: N_('High'), bars: 3, tone: 'bg-danger' };
  if (p >= 50) return { label: N_('Medium'), bars: 2, tone: 'bg-warning' };
  return { label: N_('Low'), bars: 1, tone: 'bg-faint' };
}

const TIER_PHRASE: Record<string, string> = { High: N_('High priority'), Medium: N_('Medium priority'), Low: N_('Low priority') };
/** "High priority" for the tier label "High", in the interface language. */
export const tierPhrase = (label: string): string => tr(TIER_PHRASE[label] ?? label);

function Priority({ value }: { value: number }) {
  const t = priorityTier(value);
  return (
    <span className="inline-flex items-center gap-1.5 tabular-nums" title={tr('{priority} ({n}); higher runs first', { priority: tierPhrase(t.label), n: value })}>
      <span aria-hidden className="inline-flex h-3 items-end gap-px">
        {[1, 2, 3].map((b) => <span key={b} className={`w-[3px] rounded-[1px] ${b <= t.bars ? t.tone : 'bg-surface-3'}`} style={{ height: `${b * 4}px` }} />)}
      </span>
      P{value}<span className="sr-only"> {tierPhrase(t.label)}</span>
    </span>
  );
}

function TicketRow({ task, run, stageTitle, approvals, selected, tabbable, onFocus, onOpen, blocks = 0 }: {
  task: Task; run: WorkflowRun | null; stageTitle: string | null; approvals: Approval[]; selected: boolean; tabbable: boolean; onFocus: () => void; onOpen: () => void; blocks?: number;
}) {
  const pendingApproval = approvals.find((a) => a.status === 'PENDING');
  const due = dueInfo(task.dueAt, task.status === 'COMPLETED' || task.status === 'CANCELLED');
  const c = task.criteriaSummary;
  const where = run ? `${run.name}${stageTitle ? ` / ${stageTitle}` : ''}` : null;
  // One line of details, never wrapping: what needs attention first (blocked reason, approval,
  // overdue, blocks), then context. What does not fit is clipped; the ticket drawer shows it all.
  return (
    <li>
      <button type="button" data-ticket-row={task.id} tabIndex={tabbable ? 0 : -1} onFocus={onFocus} onClick={onOpen} aria-current={selected ? 'true' : undefined}
        aria-label={`${ticketKey(task.id)} ${task.title}, ${tr(STATUS_META[task.status].label)}`}
        className={`group grid w-full grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2 text-left transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-offset-[-2px] md:grid-cols-[1rem_6.5rem_minmax(0,1fr)_auto] ${selected ? 'bg-primary/[0.06]' : ''}`}>
        <StatusIcon status={task.status} />
        <span className="hidden truncate font-mono text-[11.5px] text-faint md:block" title={task.id}>{ticketKey(task.id)}</span>
        <span className="min-w-0">
          <span className="block truncate text-[13.5px] font-medium leading-5 text-text" title={task.title}>{task.title}</span>
          {task.objective && task.objective !== task.title && <span data-testid="row-description" className="block truncate text-[12.5px] leading-5 text-muted" title={task.objective}>{task.objective}</span>}
          <span className="relative mt-0.5 flex h-[18px] items-center gap-x-2.5 overflow-hidden whitespace-nowrap text-xs leading-[18px] text-muted [mask-image:linear-gradient(to_right,black_calc(100%-1.25rem),transparent)]">
            <span className="font-mono text-[11px] text-faint md:hidden">{ticketKey(task.id)}</span>
            {task.status === 'BLOCKED' && task.blockedReason && <span className="max-w-[16rem] shrink-0 truncate text-warning" title={runtimeText(task.blockedReason)}>{tr('Blocked: {reason}', { reason: runtimeText(task.blockedReason) })}</span>}
            {pendingApproval && <span className="inline-flex shrink-0 items-center gap-1 text-warning"><ShieldAlert aria-hidden className="size-3" />{tr('Approval pending')}</span>}
            {due?.overdue && <span data-testid="due" title={due.title} className="inline-flex shrink-0 items-center gap-1 font-medium text-danger"><CalendarClock aria-hidden className="size-3" />{due.label}</span>}
            {blocks > 0 && <span className="shrink-0 rounded bg-surface-3 px-1">{tr('Blocks {n}', { n: blocks })}</span>}
            <span className="shrink-0 rounded border border-border px-1.5 leading-4">{task.type}</span>
            {where && <span className="min-w-[4rem] max-w-[20rem] shrink truncate" title={where}>{where}</span>}
            {task.dependencies.length > 0 && <span className="inline-flex shrink-0 items-center gap-1" title={tr('Dependencies')}><Link2 aria-hidden className="size-3" />{task.dependencies.length}<span className="sr-only"> {tr('dependencies')}</span></span>}
            {due && !due.overdue && <span data-testid="due" title={due.title} className="inline-flex shrink-0 items-center gap-1"><CalendarClock aria-hidden className="size-3" />{due.label}</span>}
            {(task.commentCount ?? 0) > 0 && <span className="inline-flex shrink-0 items-center gap-1" title={tr('Comments and decisions')}><MessageSquare aria-hidden className="size-3" />{task.commentCount}<span className="sr-only"> {tr('comments')}</span></span>}
            {c && c.total > 0 && (c.met > 0 || c.notMet > 0) && <span className="inline-flex shrink-0 items-center gap-1" title={tr('Acceptance criteria met')}><ListChecks aria-hidden className="size-3" />{c.met}/{c.total}<span className="sr-only"> {tr('criteria met')}</span></span>}
          </span>
        </span>
        <span className="flex items-center gap-3 text-xs text-muted">
          <span className="w-12"><Priority value={task.priority} /></span>
          <span className="hidden min-w-0 items-center gap-1.5 sm:inline-flex lg:w-36" title={task.assignedAgent ?? tr('Unassigned')}>
            {task.assignedAgent ? <><Initials name={task.assignedAgent} /><span className="hidden truncate lg:inline">{task.assignedAgent}</span></> : <><UserX aria-hidden className="size-4 shrink-0 text-faint" /><span className="hidden italic text-faint lg:inline">{tr('Unassigned')}</span></>}
          </span>
          <time dateTime={task.updatedAt} title={dateTime(task.updatedAt)} className="hidden w-16 whitespace-nowrap text-right tabular-nums text-faint md:block">{relativeTime(task.updatedAt)}</time>
        </span>
      </button>
    </li>
  );
}

/**
 * Issue-tracker style list: one group per status (attention first), collapsible headers, one row
 * per ticket. Arrow keys move between rows, Enter opens the ticket.
 */
export function TicketList({ tasks, runs, approvals, selected, onOpen, collapseFinished = true, blocksCount }: {
  tasks: Task[]; runs: WorkflowRun[]; approvals: Approval[]; selected: string | null; onOpen: (id: string) => void; collapseFinished?: boolean;
  /** Unfinished tasks depending on each task, for the "Blocks N" badge. */
  blocksCount?: Map<string, number>;
}) {
  const [collapsed, setCollapsed] = useState<Set<TaskStatus>>(() => new Set(collapseFinished ? COLLAPSED_BY_DEFAULT : []));
  const toggle = (s: TaskStatus) => setCollapsed((prev) => { const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n; });
  const runById = new Map(runs.map((r) => [r.id, r]));
  const [focused, setFocused] = useState<string | null>(null);
  const groups = GROUP_ORDER.map((s) => [s, tasks.filter((t) => t.status === s).sort((a, b) => b.priority - a.priority)] as const).filter(([, list]) => list.length);

  // Roving tabindex: one row is in the Tab order (last focused, else the selected, else the first visible).
  const visible = groups.flatMap(([status, list]) => (collapsed.has(status) ? [] : list.map((t) => t.id)));
  const tabbable = [focused, selected].find((id) => id && visible.includes(id)) ?? visible[0] ?? null;

  return (
    <div onKeyDown={onListKey} aria-label={tr('Tasks')} aria-describedby="ticket-list-help" role="region">
      <p id="ticket-list-help" className="sr-only">{tr('Arrow keys move between tickets, Home and End jump to the first and last, Enter opens a ticket.')}</p>
      {groups.map(([status, list]) => {
        const open = !collapsed.has(status);
        const id = `ticket-group-${status}`;
        return (
          <section key={status} aria-labelledby={`${id}-h`} className="border-t border-border first:border-t-0">
            <h3 id={`${id}-h`} className="sticky top-12 z-[5] bg-surface-2/95 backdrop-blur">
              <button type="button" data-group-toggle onClick={() => toggle(status)} aria-expanded={open} aria-controls={id}
                className="flex h-9 w-full items-center gap-2 px-4 text-left text-[12.5px] font-semibold text-text hover:bg-surface-3">
                <ChevronRight aria-hidden className={`size-3.5 text-faint transition-transform ${open ? 'rotate-90' : ''}`} />
                <StatusIcon status={status} className="size-3.5" />
                {tr(STATUS_META[status].label)}
                <span className="font-normal tabular-nums text-faint">{list.length}</span>
              </button>
            </h3>
            {open && (
              <ul id={id} aria-label={tr('{status} tasks', { status: tr(STATUS_META[status].label) })} className="divide-y divide-border">
                {list.map((t) => {
                  const run = t.workflowRunId ? runById.get(t.workflowRunId) ?? null : null;
                  return <TicketRow key={t.id} task={t} run={run} stageTitle={run?.stages.find((s) => s.taskIds.includes(t.id))?.title ?? null}
                    approvals={approvals.filter((a) => a.taskId === t.id)} selected={selected === t.id} tabbable={tabbable === t.id} blocks={blocksCount?.get(t.id) ?? 0} onFocus={() => setFocused(t.id)} onOpen={() => onOpen(t.id)} />;
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
