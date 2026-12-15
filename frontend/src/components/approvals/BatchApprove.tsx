// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { CheckCheck, Fingerprint, ShieldAlert } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { describeError } from '../../services/api/errors';
import type { PreparedBatchDecision } from '../../services/api/adapter';
import type { Approval } from '../../types/domain';
import { visibleText } from '../../utils/visible';
import { useDecisionGate } from './ApprovalDecision';
import { tr, trn } from '../../i18n';

const BUTTON = 'h-8 rounded-md px-3 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
const MAX = 20;
// Recorded in the audit log as the reason: kept in English, like every reason the runtime records.
const REASON = 'Approved together in the web console after review';

/**
 * Approve every pending request that can be approved together, with one confirmation. The
 * runtime signs the exact list (one passkey, or none inside the decision window when every request is
 * SENSITIVE). Destructive requests are never part of it: they are decided one by one.
 */
export function BatchApprove({ pending, onDecided }: { pending: Approval[]; /** Called with what the runtime recorded; the page keeps the message (the list reloads). */ onDecided: (message: string) => void }) {
  const { adapter } = useRuntime();
  const eligible = pending.filter((a) => a.status === 'PENDING' && a.class !== 'DESTRUCTIVE' && a.integrity !== 'TAMPERED').slice(0, MAX);
  const gate = useDecisionGate(eligible[0] ?? pending[0]);
  const [prepared, setPrepared] = useState<PreparedBatchDecision | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (eligible.length < 2 || gate.why) return null;
  const skipped = pending.length - eligible.length;

  const confirm = async (p: PreparedBatchDecision) => {
    setBusy(true); setError(null);
    try {
      const r = await adapter.confirmBatchDecision(p);
      setPrepared(null);
      const n = r.decided.length;
      const head = p.windowed ? tr('{n} approved (confirmed by your recent passkey, no new prompt).', { n }) : tr('{n} approved.', { n });
      onDecided(r.workflowsResumed.length ? `${head} ${tr('The workflows they unblocked go on by themselves.')}` : head);
    } catch (e) { const info = describeError(e); setError(`${info.title}: ${info.message}`); setPrepared(null); } finally { setBusy(false); }
  };
  const start = async () => {
    setBusy(true); setError(null);
    try {
      const p = await adapter.prepareBatchDecision({ approvalIds: eligible.map((a) => a.id), reason: REASON, expiresInMinutes: 60, maxUses: 1 });
      if (p.windowed && p.digestVerified) { await confirm(p); return; }
      setPrepared(p);
    } catch (e) { const info = describeError(e); setError(`${info.title}: ${info.message}`); } finally { setBusy(false); }
  };

  return (
    <div className="mb-3 space-y-2 rounded-[var(--radius-card)] border border-primary/30 bg-primary/[0.04] p-3" data-testid="batch-approve">
      {!prepared ? (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => void start()} disabled={busy} className={`${BUTTON} inline-flex items-center gap-1.5 bg-primary-strong text-on-primary`}>
            <CheckCheck aria-hidden className="size-3.5" />{busy ? tr('Approving...') : tr('Approve all {n}', { n: eligible.length })}
          </button>
          <p className="text-xs text-muted">{skipped > 0
            ? trn(skipped, 'One confirmation for the {count} requests below, each valid one hour for one use; {n} other (destructive, or beyond {max}) must be decided one by one.', 'One confirmation for the {count} requests below, each valid one hour for one use; {n} others (destructive, or beyond {max}) must be decided one by one.', { count: eligible.length, max: MAX })
            : tr('One confirmation for the {count} requests below, each valid one hour for one use.', { count: eligible.length })}</p>
        </div>
      ) : (
        <div role="alertdialog" aria-modal="false" aria-labelledby="batch-title" className="space-y-2 text-[13px]">
          <p id="batch-title" className="font-semibold">{tr('Confirm: approve these {n} requests', { n: prepared.binding.approvals.length })}</p>
          <ul className="max-h-48 space-y-0.5 overflow-auto font-mono text-[12px]" aria-label={tr('Requests to approve')}>
            {prepared.binding.approvals.map((a) => <li key={a.id}>{visibleText(a.action)} <span className="text-faint">{tr('on {target} ({cls})', { target: visibleText(a.target), cls: a.class })}</span></li>)}
          </ul>
          {!prepared.digestVerified && <p role="alert" className="flex items-center gap-1.5 text-xs font-semibold text-danger"><ShieldAlert aria-hidden className="size-3.5" />{tr('The confirmation does not match your selection. Do not continue.')}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => void confirm(prepared)} disabled={busy || !prepared.digestVerified} className={`${BUTTON} inline-flex items-center gap-1.5 bg-primary-strong text-on-primary`}>
              <Fingerprint aria-hidden className="size-3.5" />{busy ? tr('Waiting for the passkey...') : tr('Confirm with passkey')}
            </button>
            <button type="button" onClick={() => setPrepared(null)} disabled={busy} className={`${BUTTON} border border-border-strong`}>{tr('Cancel')}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}
