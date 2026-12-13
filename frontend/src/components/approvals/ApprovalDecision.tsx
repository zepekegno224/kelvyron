import { useState } from 'react';
import { Lock } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { describeError } from '../../services/api/errors';
import type { Approval } from '../../types/domain';
import { Mono } from '../shared/Card';
import { visibleText } from '../../utils/visible';

/**
 * Decision controls. Enabled only when the live runtime advertises approval decisions AND the
 * session is authenticated. The outcome shown is always the one returned by the backend.
 */
export function ApprovalDecision({ approval, onDecided }: { approval: Approval; onDecided: () => void }) {
  const { adapter } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState<'APPROVE' | 'REJECT' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enabled = adapter.mode === 'live' && status.data?.capabilities.approvalDecisions === true && session.data?.authenticated === true;
  const why = adapter.mode === 'demo'
    ? 'Demo mode: approval decisions are disabled. Nothing can be approved or rejected here.'
    : status.status !== 'success' ? 'The runtime API is unavailable, so decisions cannot be sent.'
    : !status.data.capabilities.approvalDecisions ? 'The runtime does not offer an authenticated approval service over HTTP yet.'
    : 'Sign in through the runtime authentication service to decide approvals.';
  const reasonOk = reason.trim().length >= 3 && reason.trim().length <= 500;

  const submit = async () => {
    if (!confirm) return;
    setBusy(true); setError(null);
    try {
      await adapter.decideApproval({ approvalId: approval.id, decision: confirm, reason });
      setConfirm(null); setReason('');
      onDecided();
    } catch (e) {
      const info = describeError(e);
      setError(`${info.title}: ${info.message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-3.5" data-testid="approval-decision">
      <p className="text-[13px] font-semibold">Decision</p>
      {!enabled && (
        <p className="flex gap-2 rounded-md bg-surface-2 p-2.5 text-[13px] text-muted" data-testid="decision-unavailable"><Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />{why}</p>
      )}
      <label className="block text-xs text-muted">
        Reason (recorded in the audit log)
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} disabled={!enabled || busy} maxLength={500} rows={2}
          className="mt-1.5 w-full rounded-md border border-border bg-surface-2 px-2.5 py-2 text-[13px] text-text focus:border-primary focus:outline-none disabled:cursor-not-allowed disabled:opacity-50" />
      </label>
      {confirm ? (
        <div className="space-y-2.5 rounded-md border border-warning/35 bg-warning/[0.06] p-3 text-[13px]">
          <p>Confirm <strong>{confirm === 'APPROVE' ? 'approval' : 'rejection'}</strong> of <span className="font-mono">{approval.action}</span> on <span className="font-mono">{approval.target}</span> ({approval.class}).</p>
          <div className="flex gap-2">
            <button type="button" onClick={submit} disabled={busy} className="h-8 rounded-md bg-primary-strong px-3 text-[13px] font-medium text-on-primary disabled:opacity-50">{busy ? 'Sending...' : 'Confirm'}</button>
            <button type="button" onClick={() => setConfirm(null)} disabled={busy} className="h-8 rounded-md border border-border-strong px-3 text-[13px]">Cancel</button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <button type="button" disabled={!enabled || !reasonOk} onClick={() => setConfirm('APPROVE')} className="h-8 rounded-md bg-primary-strong px-3 text-[13px] font-medium text-on-primary transition disabled:cursor-not-allowed disabled:opacity-40">Approve</button>
          <button type="button" disabled={!enabled || !reasonOk} onClick={() => setConfirm('REJECT')} className="h-8 rounded-md border border-danger/40 px-3 text-[13px] font-medium text-danger transition disabled:cursor-not-allowed disabled:opacity-40">Reject</button>
        </div>
      )}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <p className="text-xs leading-relaxed text-faint">Trusted channel today: <Mono>bootstrap approval grant {visibleText(approval.id)}</Mono> or <Mono>bootstrap approval reject {visibleText(approval.id)} --reason TEXT</Mono></p>
    </div>
  );
}
