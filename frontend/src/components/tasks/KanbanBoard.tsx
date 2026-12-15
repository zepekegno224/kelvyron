// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { ChevronsLeftRight, Link2, ShieldAlert, UserX } from 'lucide-react';
import type { Approval, Task } from '../../types/domain';
import { COLLAPSED_BY_DEFAULT, GROUP_ORDER, STATUS_META, ticketKey } from './ticket';
import { StatusIcon, TaskBadges, priorityTier, tierPhrase } from './TicketList';
import { tr } from '../../i18n';
import { runtimeText } from '../../i18n/runtime';

/**
 * Kanban of the loaded tasks: one column per status, display only (statuses change in the runtime,
 * never by dragging here). Each card is a button that opens the ticket drawer.
 *
 * Layout: the board has a fixed height (the viewport minus the page chrome) and every column scrolls
 * on its own, so a long column (Completed) never stretches the page and the horizontal scrollbar stays
 * in view. Columns share the available width (shrinking to a minimum before the board scrolls
 * sideways). Empty columns, and the finished ones (Completed, Cancelled) until opened, are narrow rails
 * showing their count, so the active work fits on one screen.
 */
export function KanbanBoard({ tasks, approvals, blocksCount, selected, onOpen, statuses = GROUP_ORDER }: {
  tasks: Task[]; approvals: Approval[]; blocksCount: Map<string, number>; selected: string | null; onOpen: (id: string) => void; statuses?: readonly Task['status'][];
}) {
  const pendingByTask = new Set(approvals.filter((a) => a.status === 'PENDING' && a.taskId).map((a) => a.taskId));
  const [opened, setOpened] = useState<ReadonlySet<Task['status']>>(new Set());
  const byStatus = new Map<Task['status'], Task[]>();
  for (const t of tasks) { const l = byStatus.get(t.status); if (l) l.push(t); else byStatus.set(t.status, [t]); }
  const single = statuses.length === 1;
  const columns = statuses.map((s) => {
    const list = (byStatus.get(s) ?? []).slice().sort((a, b) => b.priority - a.priority);
    const rail = !single && (list.length === 0 || (COLLAPSED_BY_DEFAULT.includes(s) && !opened.has(s)));
    return { s, list, rail };
  });
  const toggle = (s: Task['status']) => setOpened((o) => { const n = new Set(o); if (n.has(s)) n.delete(s); else n.add(s); return n; });
  // Grid: full columns share the width (min 11rem), rails are 2.5rem.
  const template = columns.map((c) => (c.rail ? '2.5rem' : 'minmax(11rem, 1fr)')).join(' ');

  return (
    <div role="region" aria-label={tr('Kanban board')} tabIndex={0}
      className="relative h-[max(24rem,calc(100dvh-24rem))] overflow-x-auto overscroll-x-contain p-3 focus-visible:outline-2 focus-visible:outline-primary">
      <div className="grid h-full gap-2" style={{ gridTemplateColumns: template }}>
        {columns.map(({ s, list, rail }) => rail ? (
          <section key={s} aria-labelledby={`kanban-${s}`} className="flex min-h-0 flex-col items-center rounded-lg border border-border bg-surface-2/60 py-2">
            {list.length > 0 ? (
              <button type="button" onClick={() => toggle(s)} aria-expanded="false" aria-label={tr('Show the {status} column ({n})', { status: tr(STATUS_META[s].label), n: list.length })} title={tr('Show the {status} column', { status: tr(STATUS_META[s].label) })}
                className="flex h-full w-full flex-col items-center gap-2 rounded-md px-1 text-muted hover:bg-surface-3 hover:text-text">
                <RailLabel s={s} count={list.length} />
                <ChevronsLeftRight aria-hidden className="mt-auto size-3.5" />
              </button>
            ) : <div className="flex flex-col items-center gap-2 px-1 text-faint"><RailLabel s={s} count={0} /></div>}
          </section>
        ) : (
          <section key={s} aria-labelledby={`kanban-${s}`} className="flex min-h-0 min-w-0 flex-col rounded-lg border border-border bg-surface-2/60">
            <h3 id={`kanban-${s}`} className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2 text-[12.5px] font-semibold">
              <StatusIcon status={s} className="size-3.5" />{tr(STATUS_META[s].label)}<span className="font-normal tabular-nums text-faint">{list.length}</span>
              {COLLAPSED_BY_DEFAULT.includes(s) && !single && (
                <button type="button" onClick={() => toggle(s)} aria-expanded="true" className="ml-auto rounded px-1.5 text-xs font-normal text-muted hover:bg-surface-3 hover:text-text">{tr('Collapse')}</button>
              )}
            </h3>
            {list.length === 0 ? <p className="px-3 py-3 text-xs text-faint">{tr('None loaded.')}</p> : (
              <ul aria-label={tr('{status} column', { status: tr(STATUS_META[s].label) })} className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-2 [scrollbar-width:thin]">
                {list.map((t) => <Card key={t.id} t={t} blocks={blocksCount.get(t.id) ?? 0} pending={pendingByTask.has(t.id)} selected={selected === t.id} onOpen={onOpen} />)}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function RailLabel({ s, count }: { s: Task['status']; count: number }) {
  return (
    <>
      <StatusIcon status={s} className="size-3.5 shrink-0" />
      <span id={`kanban-${s}`} className="text-[12px] font-semibold [writing-mode:vertical-rl]">{tr(STATUS_META[s].label)} <span className="font-normal tabular-nums">{count}</span></span>
    </>
  );
}

function Card({ t, blocks, pending, selected, onOpen }: { t: Task; blocks: number; pending: boolean; selected: boolean; onOpen: (id: string) => void }) {
  const tier = priorityTier(t.priority);
  return (
    // content-visibility lets the browser skip off-screen cards of a long column (Completed).
    <li className="[contain-intrinsic-size:auto_6rem] [content-visibility:auto]">
      <button type="button" data-kanban-card={t.id} onClick={() => onOpen(t.id)} aria-current={selected ? 'true' : undefined}
        aria-label={`${ticketKey(t.id)} ${t.title}, ${tr(STATUS_META[t.status].label)}, ${tierPhrase(tier.label)}${blocks ? tr(', blocks {n}', { n: blocks }) : ''}`}
        className={`w-full rounded-md border border-border bg-surface p-2.5 text-left text-[13px] transition-colors hover:border-border-strong ${selected ? 'ring-1 ring-primary' : ''}`}>
        <span className="flex items-center justify-between gap-2 font-mono text-[11px] text-faint"><span className="truncate">{ticketKey(t.id)}</span><span className="tabular-nums">P{t.priority}</span></span>
        <span className="mt-0.5 line-clamp-2 font-medium" title={t.title}>{t.title}</span>
        {t.objective && t.objective !== t.title && <span data-testid="card-description" className="mt-0.5 line-clamp-2 text-xs text-muted" title={t.objective}>{t.objective}</span>}
        {t.status === 'BLOCKED' && t.blockedReason && <span className="mt-1 block truncate text-xs text-warning" title={runtimeText(t.blockedReason)}>{tr('Blocked: {reason}', { reason: runtimeText(t.blockedReason) })}</span>}
        <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          {t.assignedAgent ? <span className="truncate">{t.assignedAgent}</span> : <span className="inline-flex items-center gap-1 italic text-faint"><UserX aria-hidden className="size-3" />{tr('Unassigned')}</span>}
          {t.dependencies.length > 0 && <span className="inline-flex items-center gap-1"><Link2 aria-hidden className="size-3" />{t.dependencies.length}</span>}
          {blocks > 0 && <span className="rounded bg-surface-3 px-1">{tr('Blocks {n}', { n: blocks })}</span>}
          {pending && <span className="inline-flex items-center gap-1 text-warning"><ShieldAlert aria-hidden className="size-3" />{tr('Approval pending')}</span>}
          {!pending && t.interventionApprovalId && <span className="inline-flex items-center gap-1 text-warning"><ShieldAlert aria-hidden className="size-3" />{tr('Waiting for {id}', { id: t.interventionApprovalId })}</span>}
          <TaskBadges task={t} />
        </span>
      </button>
    </li>
  );
}
