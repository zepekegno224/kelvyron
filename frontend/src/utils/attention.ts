// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { Approval, AttentionSummary, AttentionWorkItem, SecurityCapability, SecurityReport } from '../types/domain';
import { N_, trn } from '../i18n';

export interface Attention {
  pending: Approval[];
  failing: SecurityCapability[];
  /** Other work waiting for a person (failed tasks, reviews, paused runs, stalled executions, old approvals). */
  work: AttentionWorkItem[];
  /** Exact number of approvals waiting (the Approvals badge). */
  approvalsCount: number;
  /** Pending approvals, failed safety checks and other work waiting for a person: one number for every badge. */
  count: number;
  /** Says what the number counts, for badges and their tooltips. */
  label: string;
  /** True when more approvals are pending than were listed (count stays exact). */
  truncated: boolean;
}

/** What needs a person: pending approvals and failed safety checks. Shared by the header, sidebar and Home. */
export function needsAttention(approvals: Approval[] | undefined, security: SecurityReport | undefined): Attention {
  const pending = (approvals ?? []).filter((a) => a.status === 'PENDING');
  const failing = (security?.capabilities ?? []).filter((c) => c.status === 'FAIL');
  return build(pending, pending.length, failing, failing.length, false, [], 0);
}

function build(pending: Approval[], pendingTotal: number, failing: SecurityCapability[], failedTotal: number, truncated: boolean, work: AttentionWorkItem[], workTotal: number): Attention {
  // Built while rendering (the header, the sidebar, Home), so the words follow the interface language.
  const parts = [trn(pendingTotal, '{n} approval waiting', '{n} approvals waiting')];
  if (failedTotal) parts.push(trn(failedTotal, '{n} safety check failed', '{n} safety checks failed'));
  if (workTotal) parts.push(trn(workTotal, '{n} other item waiting', '{n} other items waiting'));
  return { pending, failing, work, approvalsCount: pendingTotal, count: pendingTotal + failedTotal + workTotal, label: parts.join(', '), truncated };
}

/**
 * Same result from GET /attention, which is complete regardless of list paging: the header, the
 * sidebar and Home use this, never a page of /approvals. Counts use the server totals.
 */
export function attentionFromSummary(summary: AttentionSummary | undefined): Attention {
  if (!summary) return build([], 0, [], 0, false, [], 0);
  const pending = summary.pendingApprovals.filter((a) => a.status === 'PENDING');
  const failing = summary.failedChecks.filter((c) => c.status === 'FAIL');
  const work = (summary.work ?? []).filter((w) => w.needsYou);
  return build(pending, Math.max(summary.pendingTotal, pending.length), failing, Math.max(summary.failedTotal, failing.length), summary.truncated, work, Math.max(summary.needsYouTotal ?? 0, work.length));
}

/** Plain label of each kind of work item (English, shown with tr()). */
export const WORK_KIND_LABEL: Record<AttentionWorkItem['kind'], string> = {
  stalled: N_('Stalled execution'), question: N_('Agent question'), failed: N_('Failed task'), paused: N_('Autopilot paused'), 'stale-approval': N_('Approval waiting for long'), review: N_('Review needed'), 'retry-scheduled': N_('Retry scheduled'),
};

/** Where a work item is handled in the interface: its ticket, else its run page. */
export function workHref(w: AttentionWorkItem): string | null {
  if (w.kind === 'stale-approval') return '/approvals';
  if (w.taskId) return `/tasks?id=${encodeURIComponent(w.taskId)}`;
  if (w.runId) return `/workflows/${encodeURIComponent(w.runId)}`;
  return null;
}
