// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { CircleCheck, CircleDashed, CircleDot, Circle, CircleMinus, CircleSlash, CircleX, Eye, type LucideIcon } from 'lucide-react';
import type { ActivityEvent, Approval, Task, TaskStatus, WorkflowRun, WorkflowStage } from '../../types/domain';
import { N_ } from '../../i18n';

/** Short ticket key derived from the task id: "task-sd-implement" reads "SD-IMPLEMENT". */
export function ticketKey(id: string): string {
  return id.replace(/^task[-_]/i, '').toUpperCase();
}

/** Labels are English (N_): show them with tr(STATUS_META[s].label). */
export const STATUS_META: Record<TaskStatus, { icon: LucideIcon; tone: string; label: string }> = {
  REVIEW: { icon: Eye, tone: 'text-warning', label: N_('In review') },
  BLOCKED: { icon: CircleSlash, tone: 'text-warning', label: N_('Blocked') },
  RUNNING: { icon: CircleDot, tone: 'text-primary', label: N_('Running') },
  READY: { icon: Circle, tone: 'text-muted', label: N_('Ready') },
  DRAFT: { icon: CircleDashed, tone: 'text-faint', label: N_('Draft') },
  FAILED: { icon: CircleX, tone: 'text-danger', label: N_('Failed') },
  COMPLETED: { icon: CircleCheck, tone: 'text-success', label: N_('Completed') },
  CANCELLED: { icon: CircleMinus, tone: 'text-faint', label: N_('Cancelled') },
};

/** Group order: what needs attention first, finished work last. */
export const GROUP_ORDER: TaskStatus[] = ['REVIEW', 'BLOCKED', 'RUNNING', 'READY', 'DRAFT', 'FAILED', 'COMPLETED', 'CANCELLED'];
/** Groups collapsed when the page opens. */
export const COLLAPSED_BY_DEFAULT: TaskStatus[] = ['COMPLETED', 'CANCELLED'];

export interface TicketContext {
  run: WorkflowRun | null;
  stage: WorkflowStage | null;
  dependencies: { id: string; task: Task | null }[];
  blocking: Task[];
  approvals: Approval[];
}

export function ticketContext(task: Task, all: Task[], runs: WorkflowRun[], approvals: Approval[]): TicketContext {
  const run = task.workflowRunId ? runs.find((r) => r.id === task.workflowRunId) ?? null : null;
  return {
    run,
    stage: run?.stages.find((s) => s.taskIds.includes(task.id)) ?? null,
    dependencies: task.dependencies.map((id) => ({ id, task: all.find((t) => t.id === id) ?? null })),
    blocking: all.filter((t) => t.dependencies.includes(task.id)),
    approvals: approvals.filter((a) => a.taskId === task.id),
  };
}

export type TimelineEntry =
  | { kind: 'transition'; at: string; from: TaskStatus | null; to: TaskStatus; by: string; reason?: string }
  | { kind: 'event'; at: string; event: ActivityEvent };

/** Status history and runtime events about the task, newest first. */
export function ticketTimeline(task: Task, events: ActivityEvent[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [
    ...task.history.map((h) => ({ kind: 'transition' as const, ...h })),
    ...events.filter((e) => e.subject === task.id).map((e) => ({ kind: 'event' as const, at: e.at, event: e })),
  ];
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
