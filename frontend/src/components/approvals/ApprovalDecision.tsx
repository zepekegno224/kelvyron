// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { Fingerprint, Lock, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { describeError } from '../../services/api/errors';
import type { PreparedDecision } from '../../services/api/adapter';
import type { Approval, ApprovalDecisionKind } from '../../types/domain';
import { Mono } from '../shared/Card';
import { visibleText } from '../../utils/visible';
import { dateTime } from '../../utils/format';
import { stillChecking } from '../../utils/access';
import { N_, tr, trn } from '../../i18n';

const EXPIRY_CHOICES = [15, 60, 240, 1440] as const;
const MANDATE_MINUTES = 7 * 24 * 60;
const LABEL: Record<ApprovalDecisionKind, string> = { APPROVE: N_('Approve'), REJECT: N_('Reject'), REVOKE: N_('Revoke') };
const BUTTON = 'h-8 rounded-md px-3 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
// Recorded in the audit log as the reason: kept in English, like every reason the runtime records.
const DEFAULT_APPROVE_REASON = 'Approved in the web console after review';

/** Why decisions are unavailable here, or null when they can be made. */
export function useDecisionGate(approval: Approval): { why: string | null; signIn: boolean } {
  const { adapter } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  if (adapter.mode === 'demo') return { why: tr('Demo mode: approval decisions are disabled. Nothing can be approved or rejected here.'), signIn: false };
  const checking = stillChecking(status, session);
  if (checking) return { why: checking, signIn: false };
  if (status.status !== 'success') return { why: tr('The runtime API is unavailable, so decisions cannot be sent.'), signIn: false };
  if (status.data.capabilities.approverDaemonRequired) return { why: tr('Read-only: web decisions need the separate approver identity (see the notice at the top of this page). Decide in your terminal meanwhile.'), signIn: false };
  if (!status.data.capabilities.approvalDecisions) return { why: tr('The runtime does not offer web approval decisions (turned off, or an older runtime). Decide on the CLI.'), signIn: false };
  if (session.status !== 'success' || session.data.kind !== 'human') return { why: tr('Sign in with a passkey to decide. The read-only access used for viewing can never decide.'), signIn: true };
  if (!session.data.canDecide) return { why: tr('No passkey is enrolled, so a decision cannot be confirmed. Enroll one first (kelvyron web enroll in a terminal).'), signIn: false };
  if (approval.integrity === 'TAMPERED') return { why: tr('This record failed its signature check: nothing can be decided on it.'), signIn: false };
  return { why: null, signIn: false };
}

/** Exactly what the passkey will sign, field by field, as the runtime prepared it. */
function SignedFields({ p }: { p: PreparedDecision }) {
  const b = p.binding;
  const rows: [string, string][] = [
    [tr('Decision'), b.decision], [tr('Approval'), b.approval.id], [tr('Action'), b.approval.action], [tr('Target'), b.approval.target],
    [tr('Environment'), b.approval.environment], [tr('Scope'), b.approval.scope], [tr('Class'), b.approval.class],
    ...(b.approval.context?.taskId ? [[tr('Task'), b.approval.context.taskId] as [string, string]] : []),
    ...(b.grant ? [[tr('Valid for'), tr('{n} minutes', { n: b.grant.expiresInMinutes })], [tr('Uses'), String(b.grant.maxUses)]] as [string, string][] : []),
    [tr('Reason'), b.reason], [tr('Site (RP id)'), b.rpId], [tr('Confirm before'), dateTime(b.notAfter)],
  ];
  return (
    <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1.5 text-[13px]" data-testid="signed-fields">
      {rows.map(([k, v]) => (<Fragment key={k}><dt className="text-faint">{k}</dt><dd className="min-w-0 break-all font-mono text-[12.5px]">{visibleText(v)}</dd></Fragment>))}
    </dl>
  );
}

/**
 * Decision controls. A decision needs a signed-in human session AND a passkey
 * confirmation (user verification) over the exact decision: the runtime prepares a binding, this
 * page shows it and recomputes its digest, then the authenticator signs it. Only the backend outcome
 * is shown; nothing is updated optimistically.
 */
export function ApprovalDecision({ approval, onDecided }: { approval: Approval; onDecided: () => void }) {
  const { adapter } = useRuntime();
  const gate = useDecisionGate(approval);
  const [reason, setReason] = useState('');
  // An autonomy mandate (run.autonomy) is always granted for 7 days, once: no choice to make.
  const mandate = approval.action === 'run.autonomy';
  const [expires, setExpires] = useState<number>(mandate ? MANDATE_MINUTES : 60);
  const [uses, setUses] = useState(1);
  const [prepared, setPrepared] = useState<PreparedDecision | null>(null);
  const [busy, setBusy] = useState<'prepare' | 'confirm' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [resumed, setResumed] = useState<string | null>(null);
  const [storeLocked, setStoreLocked] = useState(false);
  const [unlockPass, setUnlockPass] = useState('');

  const enabled = gate.why === null;
  const unlock = async () => {
    setBusy('confirm'); setError(null);
    try { await adapter.unlockPasskeyStore(unlockPass); setStoreLocked(false); setDone(tr('Passkey store unlocked: prepare the decision again.')); } catch (e) { const info = describeError(e); setError(`${info.title}: ${info.message}`); } finally { setUnlockPass(''); setBusy(null); }
  };
  // Approving needs no typed reason: a default one is recorded. Rejecting or revoking does.
  const reasonOk = reason.trim().length >= 3 && reason.trim().length <= 500;
  const canChoose = (d: ApprovalDecisionKind) => (d === 'APPROVE' && reason.trim().length === 0) || reasonOk;
  const choices: ApprovalDecisionKind[] = approval.status === 'APPROVED' ? ['REVOKE'] : ['APPROVE', 'REJECT'];

  const prepare = async (decision: ApprovalDecisionKind) => {
    setBusy('prepare'); setError(null); setDone(null); setResumed(null);
    try {
      const why = reason.trim() || (decision === 'APPROVE' ? DEFAULT_APPROVE_REASON : reason);
      const p = await adapter.prepareDecision({ approvalId: approval.id, decision, reason: why, ...(decision === 'APPROVE' ? { expiresInMinutes: expires, maxUses: uses, ...(mandate ? { mandate: true } : {}) } : {}) });
      // Inside the decision window the click on the button is the confirmation: no passkey prompt.
      if (p.windowed && p.digestVerified) { setBusy(null); await confirm(p); return; }
      setPrepared(p);
    } catch (e) {
      const info = describeError(e); setError(`${info.title}: ${info.message}`);
    } finally { setBusy((b) => (b === 'prepare' ? null : b)); }
  };
  const confirm = async (p: PreparedDecision | null = prepared) => {
    if (!p) return;
    setBusy('confirm'); setError(null);
    try {
      const result = await adapter.confirmDecision(p);
      setPrepared(null); setReason('');
      setDone(p.windowed ? tr('The runtime recorded: {status} (confirmed by your recent passkey, no new prompt).', { status: result.status }) : tr('The runtime recorded: {status}.', { status: result.status }));
      setResumed(result.workflowResumed);
      onDecided();
    } catch (e) {
      const info = describeError(e); setError(`${info.title}: ${info.message}`);
      if ((e as { code?: string })?.code === 'PASSKEY_STORE_LOCKED') setStoreLocked(true);
      setPrepared(null); // a confirmation is single use: prepare again
    } finally { setBusy(null); }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-3.5" data-testid="approval-decision">
      <p className="text-[13px] font-semibold">{tr('Decision')}</p>
      {!enabled && (
        <p className="flex gap-2 rounded-md bg-surface-2 p-2.5 text-[13px] text-muted" data-testid="decision-unavailable">
          <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>{gate.why}{gate.signIn && <> <Link to={`/login?next=${encodeURIComponent(`/approvals?id=${encodeURIComponent(approval.id)}`)}`} className="font-medium text-primary hover:underline">{tr('Sign in')}</Link></>}</span>
        </p>
      )}
      <label className="block text-xs text-muted">
        {tr('Reason (recorded in the audit log; optional to approve, at least 3 characters to reject or revoke)')}
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} disabled={!enabled || !!busy || !!prepared} maxLength={500} rows={2}
          className="mt-1.5 w-full rounded-md border border-border bg-surface-2 px-2.5 py-2 text-[13px] text-text focus:border-primary focus:outline-none disabled:cursor-not-allowed disabled:opacity-50" />
      </label>
      {approval.status === 'PENDING' && mandate && <p className="text-xs text-muted" data-testid="mandate-terms">{tr('If approved, the agents decide for this objective for 7 days, or until you take the decisions back.')}</p>}
      {approval.status === 'PENDING' && !mandate && (
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-xs text-muted">{tr('If approved, valid for')}
            <select value={expires} onChange={(e) => setExpires(Number(e.target.value))} disabled={!enabled || !!busy || !!prepared}
              className="mt-1 h-8 w-full rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text disabled:opacity-50">
              {EXPIRY_CHOICES.map((m) => <option key={m} value={m}>{m < 60 ? tr('{n} minutes', { n: m }) : trn(m / 60, '{n} hour', '{n} hours')}</option>)}
            </select>
          </label>
          <label className="block text-xs text-muted">{tr('Uses')}
            <select value={uses} onChange={(e) => setUses(Number(e.target.value))} disabled={!enabled || !!busy || !!prepared}
              className="mt-1 h-8 w-full rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text disabled:opacity-50">
              {[1, 2, 3, 5, 10].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
      )}
      {prepared ? (
        <div role="alertdialog" aria-modal="false" aria-labelledby="confirm-decision-title" aria-describedby="confirm-decision-desc" data-testid="decision-confirm"
          className="space-y-3 rounded-md border border-warning/35 bg-warning/[0.06] p-3 text-[13px]">
          <p id="confirm-decision-title" className="font-semibold">{tr('Confirm:')} {tr(LABEL[prepared.binding.decision])} <span className="font-mono">{visibleText(prepared.binding.approval.action)}</span></p>
          <p id="confirm-decision-desc" className="text-muted">{tr('Your passkey will sign exactly these fields. Check them, then confirm on your authenticator (fingerprint, face or PIN).')}</p>
          <SignedFields p={prepared} />
          {prepared.digestVerified ? (
            <p className="flex items-center gap-1.5 text-xs text-success" data-testid="digest-ok"><ShieldCheck aria-hidden className="size-3.5" />{tr('Checked in this browser: the passkey challenge is the digest of these fields.')}</p>
          ) : (
            <p role="alert" className="flex items-center gap-1.5 text-xs font-semibold text-danger"><ShieldAlert aria-hidden className="size-3.5" />{tr('The confirmation does not match your decision. Do not continue.')}</p>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={() => void confirm()} disabled={!!busy || !prepared.digestVerified} className={`${BUTTON} flex items-center gap-1.5 bg-primary-strong text-on-primary`}>
              <Fingerprint aria-hidden className="size-3.5" />{busy === 'confirm' ? tr('Waiting for the passkey...') : tr('Confirm with passkey')}
            </button>
            <button type="button" onClick={() => setPrepared(null)} disabled={busy === 'confirm'} className={`${BUTTON} border border-border-strong`}>{tr('Cancel')}</button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          {choices.map((d) => (
            <button key={d} type="button" disabled={!enabled || !canChoose(d) || !!busy} onClick={() => prepare(d)}
              className={`${BUTTON} ${d === 'APPROVE' ? 'bg-primary-strong text-on-primary' : 'border border-danger/40 text-danger'}`}>{tr(LABEL[d])}</button>
          ))}
        </div>
      )}
      {storeLocked && (
        <form className="space-y-2 rounded-md border border-border p-2.5" aria-label={tr('Unlock the passkey store')} onSubmit={(e) => { e.preventDefault(); void unlock(); }}>
          <label className="block text-xs text-muted">{tr('Approver passphrase (the server restarted: it unlocks the passkey store)')}
            <input type="password" value={unlockPass} onChange={(e) => setUnlockPass(e.target.value)} autoComplete="current-password" maxLength={1024} required disabled={!!busy}
              className="mt-1 h-8 w-full rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text focus:border-primary focus:outline-none" />
          </label>
          <button type="submit" disabled={!!busy || !unlockPass} className={`${BUTTON} border border-border-strong`}>{tr('Unlock')}</button>
        </form>
      )}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {done && <p role="status" className="text-[13px] text-success">{done}</p>}
      {resumed && (
        <p role="status" className="text-[13px]" data-testid="workflow-resumed">
          {tr('The workflow continues by itself: the tasks this approval unblocked are starting.')} <Link to={`/workflows/${encodeURIComponent(resumed)}`} className="font-medium text-primary hover:underline">{tr('Follow the run')}</Link>
        </p>
      )}
      <p className="text-xs leading-relaxed text-faint">{tr('Also in a terminal:')} <Mono>kelvyron approval grant {visibleText(approval.id)}</Mono> {tr('or')} <Mono>kelvyron approval reject {visibleText(approval.id)} --reason TEXT</Mono></p>
    </div>
  );
}
