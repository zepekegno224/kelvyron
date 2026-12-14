import { useState } from 'react';
import { MessageSquareText, PenLine, ShieldCheck, Sparkles, UserRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { useRuntime } from '../../app/providers';
import { describeError } from '../../services/api/errors';
import type { Approval, DeliberationEntry, GateDeliberation, WorkflowRun } from '../../types/domain';
import { ApprovalDecision } from '../approvals/ApprovalDecision';
import { dateTime, relativeTime } from '../../utils/format';

const BUTTON = 'h-8 rounded-md px-3 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40';

/**
 * Phase 8: the agents decide for this objective (mandate), or they did until the person took the
 * decisions back. In daemon mode the mandate is first PENDING: the person approves it here. "Take back the decisions" revokes the mandate (passkey, as every revocation): what
 * was derived from it is revoked with it, and the next decisions ask the person again.
 */
export function AutonomyBanner({ run, approvals }: { run: WorkflowRun; approvals: Approval[] }) {
  const { refresh } = useRuntime();
  const [taking, setTaking] = useState(false);
  const a = run.autonomy;
  if (!a) return null;
  const mandate = approvals.find((x) => x.id === a.approvalId) ?? null;
  // Daemon mode: the mandate asked for with the objective waits for the person; the run starts once
  // they decide (approved: the agents decide; rejected: the person decides each step).
  if (a.status === 'PENDING') {
    return (
      <section className="space-y-2 rounded-[var(--radius-card)] border border-primary/30 bg-primary/[0.05] p-3" data-testid="autonomy-banner" data-status="PENDING">
        <div className="flex items-start gap-3">
          <Sparkles aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
          <p className="min-w-0 flex-1 text-[13px]">
            <span className="font-semibold">Let the agents decide for this objective?</span>{' '}
            <span className="text-muted">Approve the mandate with your passkey: the agents then decide between themselves and ask you only when they do not agree, and for deleting, pushing or deploying. Reject it to decide each step yourself. The objective starts once you choose.</span>
          </p>
        </div>
        {mandate ? <ApprovalDecision approval={mandate} onDecided={refresh} /> : <p className="text-xs text-muted">The request {a.approvalId} is waiting in Approvals.</p>}
      </section>
    );
  }
  if (a.status !== 'ACTIVE') {
    return (
      <p className="flex items-center gap-2 text-xs text-muted" data-testid="autonomy-banner" data-status={a.status}>
        <UserRound aria-hidden className="size-3.5" />
        {a.status === 'REVOKED' ? 'You took the decisions back: every decision of this objective asks you.' : a.status === 'REJECTED' ? 'You chose to decide each step of this objective yourself.' : 'The agents\' mandate for this objective ended: every decision asks you.'}
      </p>
    );
  }
  return (
    <section className="space-y-2 rounded-[var(--radius-card)] border border-primary/30 bg-primary/[0.05] p-3" data-testid="autonomy-banner" data-status="ACTIVE">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Sparkles aria-hidden className="size-4 text-primary" />
        <p className="min-w-0 flex-1 text-[13px]">
          <span className="font-semibold">The agents decide between themselves.</span>{' '}
          <span className="text-muted">You are asked only when they do not agree, and for deleting, pushing or deploying. Until <time dateTime={a.until ?? undefined} title={dateTime(a.until)}>{relativeTime(a.until)}</time>{a.by ? `, on ${a.by}'s mandate` : ''}.</span>
        </p>
        {mandate && !taking && <button type="button" onClick={() => setTaking(true)} data-testid="take-back" className={`${BUTTON} border border-border-strong`}>Take back the decisions</button>}
      </div>
      {mandate && taking && (
        <div className="rounded-md border border-border bg-surface p-3">
          <p className="mb-2 text-xs text-muted">Revoking the mandate also revokes what the agents were granted from it. The run goes on, and its next decisions ask you.</p>
          <ApprovalDecision approval={mandate} onDecided={() => { setTaking(false); refresh(); }} />
          <button type="button" onClick={() => setTaking(false)} className="mt-2 text-xs text-muted hover:text-text">Keep the agents deciding</button>
        </div>
      )}
    </section>
  );
}

/** Phase 8: instead of rejecting the plan and its tasks, send them back to the author with a comment. */
export function RequestChanges({ runId }: { runId: string }) {
  const { adapter, refresh } = useRuntime();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  if (adapter.mode === 'demo') return null;
  if (sent) return <p role="status" className="text-[13px] text-success" data-testid="changes-sent">Sent back to the author with your comment. The revised plan and task list come back here for your decision.</p>;
  if (!open) return <button type="button" onClick={() => setOpen(true)} data-testid="request-changes" className={`${BUTTON} inline-flex items-center gap-1.5 border border-border-strong`}><PenLine aria-hidden className="size-3.5" />Request changes</button>;
  const send = async () => {
    setBusy(true); setError(null);
    try { await adapter.requestChanges(runId, text); setSent(true); refresh(); } catch (e) { const info = describeError(e); setError(`${info.title}: ${info.message}`); } finally { setBusy(false); }
  };
  return (
    <form className="space-y-2 rounded-md border border-border bg-surface p-3" data-testid="request-changes-form" onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3 && !busy) void send(); }}>
      <label className="block space-y-1">
        <span className="text-[13px] font-medium">What should change?</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={4000} data-testid="changes-input"
          placeholder="For example: add an FAQ before the draft, and drop the market notes" className="w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-[13px]" />
      </label>
      <p className="text-xs text-muted">The author revises the plan and the task list with your comment; nothing is created meanwhile. No passkey is needed: sending it back grants nothing.</p>
      <div className="flex gap-2">
        <button type="submit" disabled={busy || text.trim().length < 3} className={`${BUTTON} bg-primary-strong text-on-primary`}>{busy ? 'Sending...' : 'Send to the author'}</button>
        <button type="button" onClick={() => setOpen(false)} disabled={busy} className={`${BUTTON} border border-border-strong`}>Cancel</button>
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </form>
  );
}

const ROLE: Record<DeliberationEntry['role'], { icon: ReactNode; label: (e: DeliberationEntry) => string }> = {
  critic: { icon: <ShieldCheck aria-hidden className="size-3.5 text-primary" />, label: (e) => `${e.agent ?? 'Critic'} ${e.verdict === 'agree' ? 'agrees' : 'asks for changes'}` },
  author: { icon: <PenLine aria-hidden className="size-3.5 text-success" />, label: (e) => `${e.agent ?? 'Author'} revised the plan and the tasks` },
  person: { icon: <UserRound aria-hidden className="size-3.5 text-warning" />, label: (e) => `${e.agent ?? 'You'} asked for changes` },
  system: { icon: <MessageSquareText aria-hidden className="size-3.5 text-muted" />, label: () => 'Bootstrap' },
};

/** How the agents (and the person) discussed a gate: critiques, revisions, escalation. */
export function DeliberationLog({ d, gate }: { d: GateDeliberation; gate: string }) {
  if (!d.entries.length) return null;
  const outcome = d.escalated ? 'They did not agree: you decide.' : d.revisionPending ? 'The author is revising with your comment.'
    : d.entries.at(-1)?.verdict === 'agree' ? 'They agreed.' : null;
  return (
    <details className="rounded-md border border-border p-3" open={d.escalated} data-testid="deliberation" data-gate={gate}>
      <summary className="cursor-pointer text-[13px] font-medium">
        How the agents decided: {d.critiques} review{d.critiques === 1 ? '' : 's'}, {d.revisions} revision{d.revisions === 1 ? '' : 's'}{outcome ? `. ${outcome}` : ''}
      </summary>
      <ol className="mt-2 space-y-2">
        {d.entries.map((e, i) => (
          <li key={`${e.at}-${i}`} className="text-[13px]" data-testid="deliberation-entry" data-role={e.role}>
            <p className="flex flex-wrap items-center gap-1.5 font-medium">
              {ROLE[e.role].icon}{ROLE[e.role].label(e)}
              {e.provider && <span className="text-xs font-normal text-faint">via {e.provider}</span>}
              {e.at && <time className="text-xs font-normal text-faint" dateTime={e.at} title={dateTime(e.at)}>{relativeTime(e.at)}</time>}
            </p>
            {e.summary && <p className="mt-0.5 whitespace-pre-line pl-5 text-text/85">{e.summary}</p>}
            {e.issues.length > 0 && <ul className="mt-0.5 list-disc pl-10 text-text/85">{e.issues.map((x, j) => <li key={j}>{x}</li>)}</ul>}
          </li>
        ))}
      </ol>
    </details>
  );
}
