import { Link2, ShieldAlert, UserX } from 'lucide-react';
import type { Approval, Task } from '../../types/domain';
import { GROUP_ORDER, STATUS_META, ticketKey } from './ticket';
import { StatusIcon, TaskBadges, priorityTier } from './TicketList';

/**
 * Kanban of the loaded tasks: one column per status, display only (statuses change in the runtime,
 * never by dragging here). Columns scroll horizontally on small screens. Each card is a button that
 * opens the ticket drawer.
 */
export function KanbanBoard({ tasks, approvals, blocksCount, selected, onOpen, statuses = GROUP_ORDER }: {
  tasks: Task[]; approvals: Approval[]; blocksCount: Map<string, number>; selected: string | null; onOpen: (id: string) => void; statuses?: readonly Task['status'][];
}) {
  const pendingByTask = new Set(approvals.filter((a) => a.status === 'PENDING' && a.taskId).map((a) => a.taskId));
  return (
    <div role="region" aria-label="Kanban board" className="flex snap-x gap-3 overflow-x-auto p-3" tabIndex={0}>
      {statuses.map((s) => {
        const list = tasks.filter((t) => t.status === s).sort((a, b) => b.priority - a.priority);
        return (
          <section key={s} aria-labelledby={`kanban-${s}`} className="flex w-72 shrink-0 snap-start flex-col rounded-lg border border-border bg-surface-2/60">
            <h3 id={`kanban-${s}`} className="flex items-center gap-2 px-3 py-2 text-[12.5px] font-semibold">
              <StatusIcon status={s} className="size-3.5" />{STATUS_META[s].label}<span className="font-normal tabular-nums text-faint">{list.length}</span>
            </h3>
            {list.length === 0 ? <p className="px-3 pb-3 text-xs text-faint">None loaded.</p> : (
              <ul aria-label={`${STATUS_META[s].label} column`} className="space-y-2 px-2 pb-2">
                {list.map((t) => {
                  const tier = priorityTier(t.priority);
                  const blocks = blocksCount.get(t.id) ?? 0;
                  return (
                    <li key={t.id}>
                      <button type="button" data-kanban-card={t.id} onClick={() => onOpen(t.id)} aria-current={selected === t.id ? 'true' : undefined}
                        aria-label={`${ticketKey(t.id)} ${t.title}, ${STATUS_META[t.status].label}, ${tier.label} priority${blocks ? `, blocks ${blocks}` : ''}`}
                        className={`w-full rounded-md border border-border bg-surface p-2.5 text-left text-[13px] transition-colors hover:border-border-strong ${selected === t.id ? 'ring-1 ring-primary' : ''}`}>
                        <span className="flex items-center justify-between gap-2 font-mono text-[11px] text-faint"><span>{ticketKey(t.id)}</span><span className="tabular-nums">P{t.priority}</span></span>
                        <span className="mt-0.5 block font-medium">{t.title}</span>
                        {t.status === 'BLOCKED' && t.blockedReason && <span className="mt-1 block truncate text-xs text-warning">Blocked: {t.blockedReason}</span>}
                        <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                          {t.assignedAgent ? <span>{t.assignedAgent}</span> : <span className="inline-flex items-center gap-1 italic text-faint"><UserX aria-hidden className="size-3" />Unassigned</span>}
                          {t.dependencies.length > 0 && <span className="inline-flex items-center gap-1"><Link2 aria-hidden className="size-3" />{t.dependencies.length}</span>}
                          {blocks > 0 && <span className="rounded bg-surface-3 px-1">Blocks {blocks}</span>}
                          {pendingByTask.has(t.id) && <span className="inline-flex items-center gap-1 text-warning"><ShieldAlert aria-hidden className="size-3" />Approval pending</span>}
                          {!pendingByTask.has(t.id) && t.interventionApprovalId && <span className="inline-flex items-center gap-1 text-warning"><ShieldAlert aria-hidden className="size-3" />Waiting for {t.interventionApprovalId}</span>}
                          <TaskBadges task={t} />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
