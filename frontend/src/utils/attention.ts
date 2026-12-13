import type { Approval, AttentionSummary, SecurityCapability, SecurityReport } from '../types/domain';

export interface Attention {
  pending: Approval[];
  failing: SecurityCapability[];
  /** Pending approvals plus failed safety checks: one number for every badge. */
  count: number;
  /** Says what the number counts, for badges and their tooltips. */
  label: string;
  /** True when more approvals are pending than were listed (count stays exact). */
  truncated: boolean;
}

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/** What needs a person: pending approvals and failed safety checks. Shared by the header, sidebar and Home. */
export function needsAttention(approvals: Approval[] | undefined, security: SecurityReport | undefined): Attention {
  const pending = (approvals ?? []).filter((a) => a.status === 'PENDING');
  const failing = (security?.capabilities ?? []).filter((c) => c.status === 'FAIL');
  return build(pending, pending.length, failing, failing.length, false);
}

function build(pending: Approval[], pendingTotal: number, failing: SecurityCapability[], failedTotal: number, truncated: boolean): Attention {
  const parts = [n(pendingTotal, 'approval waiting', 'approvals waiting')];
  if (failedTotal) parts.push(n(failedTotal, 'safety check failed', 'safety checks failed'));
  return { pending, failing, count: pendingTotal + failedTotal, label: parts.join(', '), truncated };
}

/**
 * Same result from GET /attention, which is complete regardless of list paging: the header, the
 * sidebar and Home use this, never a page of /approvals. Counts use the server totals.
 */
export function attentionFromSummary(summary: AttentionSummary | undefined): Attention {
  if (!summary) return build([], 0, [], 0, false);
  const pending = summary.pendingApprovals.filter((a) => a.status === 'PENDING');
  const failing = summary.failedChecks.filter((c) => c.status === 'FAIL');
  return build(pending, Math.max(summary.pendingTotal, pending.length), failing, Math.max(summary.failedTotal, failing.length), summary.truncated);
}
