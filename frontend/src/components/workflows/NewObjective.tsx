// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Fingerprint, GitBranch, KeyRound, Plus, ShieldAlert, Sparkles } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { describeError } from '../../services/api/errors';
import type { EndingLogin, FolderState, PreparedObjective } from '../../services/api/adapter';
import { dateTime } from '../../utils/format';
import { stillChecking } from '../../utils/access';
import { N_, tr } from '../../i18n';

const BUTTON = 'h-8 rounded-md px-3 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
const FIELD = 'w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-[13.5px] text-text placeholder:text-faint focus:border-primary focus:outline-none';

/** What the mandate lets the agents do, as the runtime grants it (autonomy.mjs MANDATE_SCOPE). English (N_): show it with tr(MANDATE_TEXT). */
export const MANDATE_TEXT = N_('The agents run the tasks of this objective in the sandbox and within its budget, search the web and read the pages found for its research tasks, decide its plan, task list, technology choices and acceptance when the author and the critic agree, and settle results the checks left undecided. Deleting, pushing, deploying and executable configuration changes (such as a new dependency) still ask you, and you are asked whenever they do not agree.');

/** Why the form cannot be sent from this page, or null. */
function useWriteGate(agentsDecide: boolean): string | null {
  const { adapter } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  if (adapter.mode === 'demo') return tr('Demo mode: objectives cannot be started here.');
  const checking = stillChecking(status, session);
  if (checking) return checking;
  if (status.status !== 'success') return tr('The runtime API is unavailable.');
  if (session.status !== 'success' || session.data.kind !== 'human') return tr('Sign in with a passkey to start an objective. The read-only access can never start one.');
  if (agentsDecide) {
    if (status.data.capabilities.approverDaemonRequired || !status.data.capabilities.approvalDecisions) return tr('Letting the agents decide needs web decisions, which this runtime does not offer. Uncheck it, or use "kelvyron plan --agents-decide" in a terminal.');
    if (!session.data.canDecide) return tr('Letting the agents decide is confirmed with a passkey, and none is enrolled.');
  }
  return null;
}

const UNKNOWN_WHY = { TIMEOUT: N_('it did not answer in time'), ACCESS: N_('it refused access'), NETWORK: N_('the network is not available') } as const;

/**
 * Whether the project folder has the latest version of its git remote, asked when the form opens.
 * Agents that start from an old version give work that has to be done again. A failed request says
 * nothing: the check informs, it never prevents an objective.
 */
function useFolderState(active: boolean) {
  const { adapter } = useRuntime();
  const [folder, setFolder] = useState<FolderState | null>(null);
  const [checking, setChecking] = useState(false);
  const pending = useRef<Promise<FolderState | null> | null>(null);
  const check = useCallback(() => {
    setChecking(true);
    const asked: Promise<FolderState | null> = adapter.checkObjectiveFolder().catch(() => null).then((f) => {
      if (pending.current === asked) { pending.current = null; setFolder(f); setChecking(false); }
      return f;
    });
    pending.current = asked;
  }, [adapter]);
  useEffect(() => {
    if (!active) return undefined;
    check();
    return () => { pending.current = null; setFolder(null); setChecking(false); };
  }, [active, check]);
  return { folder, checking, check, pending };
}

function FolderNotice({ folder, checking, onCheck }: { folder: FolderState | null; checking: boolean; onCheck: () => void }) {
  if (!folder?.where || (folder.state !== 'BEHIND' && folder.state !== 'UNKNOWN')) return null;
  const again = (
    <button type="button" onClick={onCheck} disabled={checking} data-testid="folder-check-again" className="font-medium underline underline-offset-2 disabled:no-underline disabled:opacity-60">
      {checking ? tr('Checking...') : tr('Check again')}
    </button>
  );
  if (folder.state === 'UNKNOWN') {
    const why = folder.cause && folder.cause !== 'OTHER' ? tr(UNKNOWN_WHY[folder.cause]) : null;
    return (
      <p className="text-xs text-muted" data-testid="folder-unknown">
        {why ? tr('KELVYRON could not check whether this folder has the latest version on {where}: {why}.', { where: folder.where, why }) : tr('KELVYRON could not check whether this folder has the latest version on {where}.', { where: folder.where })} {again}
      </p>
    );
  }
  const missing = folder.branches.map((b) => (b.commits === null ? b.name : b.commits === 1 ? tr('{name} (1 commit)', { name: b.name }) : tr('{name} ({n} commits)', { name: b.name, n: b.commits }))).join(', ');
  return (
    <div role="alert" data-testid="folder-behind" className="space-y-1 rounded-md border border-warning/40 bg-warning/[0.06] p-3 text-[13px]">
      <p className="flex items-center gap-1.5 font-semibold text-warning"><GitBranch aria-hidden className="size-3.5" />{tr('This folder does not have the latest version of the project')}</p>
      <p>{tr('There is a newer version on {where}: {missing}. The agents would work on the older one, and the work may have to be done again.', { where: folder.where, missing })}</p>
      {folder.command && <p>{tr('To get it first, run this in the project folder:')} <code className="break-all font-mono text-[12.5px]">{folder.command}</code></p>}
      <p className="text-xs">{again}</p>
    </div>
  );
}

/**
 * The logins the agents need that end soon (Codex), asked when the form opens and again when it is
 * sent. Agents cannot renew a login: an objective started now would stop on it. It informs only.
 */
function useEndingLogins(active: boolean) {
  const { adapter } = useRuntime();
  const [logins, setLogins] = useState<EndingLogin[]>([]);
  const check = useCallback(async () => { const l = await adapter.checkObjectiveLogins().catch(() => []); setLogins(l); return l; }, [adapter]);
  useEffect(() => {
    if (!active) return undefined;
    let here = true;
    adapter.checkObjectiveLogins().catch(() => []).then((l) => { if (here) setLogins(l); });
    return () => { here = false; setLogins([]); };
  }, [active, adapter]);
  return { logins, check };
}

const PROVIDER_NAMES: Record<string, string> = { codex: 'Codex', 'claude-code': 'Claude Code' };
function LoginNotice({ logins, onCheck }: { logins: EndingLogin[]; onCheck: () => void }) {
  return (
    <>
      {logins.map((l) => {
        const name = PROVIDER_NAMES[l.provider] ?? l.provider;
        return (
          <div key={l.provider} role="alert" data-testid="login-ending" className="space-y-1 rounded-md border border-warning/40 bg-warning/[0.06] p-3 text-[13px]">
            <p className="flex items-center gap-1.5 font-semibold text-warning"><KeyRound aria-hidden className="size-3.5" />{l.expired ? tr('The login of {name} has ended', { name }) : tr('The login of {name} ends soon', { name })}</p>
            <p>{l.expired ? tr('It ended on {date}.', { date: dateTime(l.expiresAt) }) : tr('It ends on {date}.', { date: dateTime(l.expiresAt) })} {tr('The agents cannot renew it: the objective would stop and wait for you.')}</p>
            {l.command && <p>{tr('To renew it first, run this in a terminal:')} <code className="break-all font-mono text-[12.5px]">{l.command}</code></p>}
            <p className="text-xs"><button type="button" onClick={onCheck} data-testid="login-check-again" className="font-medium underline underline-offset-2">{tr('Check again')}</button></p>
          </div>
        );
      })}
    </>
  );
}

/**
 * Give KELVYRON a new objective from the web UI. "Let the agents decide between themselves"
 * (checked by default) grants the agents a mandate for this objective, confirmed with the passkey or
 * by the passkey used less than a few minutes ago: a critic reviews the plan and the tasks, the author
 * revises them, and the person is asked only when they do not agree.
 */
export function NewObjective({ startOpen = false }: { startOpen?: boolean }) {
  const { adapter, refresh } = useRuntime();
  const navigate = useNavigate();
  const [open, setOpen] = useState(startOpen);
  const [objective, setObjective] = useState('');
  const [agentsDecide, setAgentsDecide] = useState(true);
  const [budget, setBudget] = useState('');
  const [prepared, setPrepared] = useState<PreparedObjective | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const why = useWriteGate(agentsDecide);
  const session = useResource(selectors.session);
  const human = adapter.mode !== 'demo' && session.status === 'success' && session.data.kind === 'human';
  const { folder, checking, check, pending } = useFolderState(open && human);
  const behind = folder?.state === 'BEHIND';
  const { logins, check: checkLogins } = useEndingLogins(open && human);
  const text = objective.trim();
  const budgetUsd = budget.trim() ? Number(budget) : null;
  const budgetOk = budgetUsd === null || (Number.isFinite(budgetUsd) && budgetUsd > 0 && budgetUsd <= 10000);

  const done = (runId: string) => { setPrepared(null); setObjective(''); setBudget(''); setOpen(false); refresh(); navigate(`/objectives/${encodeURIComponent(runId)}`); };
  const fail = (e: unknown) => { const info = describeError(e); setError(`${info.title}: ${info.message}`); };
  const confirm = async (p: PreparedObjective) => {
    setBusy(true); setError(null);
    try { const r = await adapter.confirmObjective(p); done(r.runId); } catch (e) { setPrepared(null); fail(e); } finally { setBusy(false); }
  };
  const start = async () => {
    setBusy(true); setError(null);
    try {
      // Sent before the answer about the folder: a newer version is shown first, and starting again goes on.
      if (!behind && pending.current && (await pending.current)?.state === 'BEHIND') return;
      // The same for a login: one not shown yet stops this first try.
      if (!logins.length && (await checkLogins()).length) return;
      if (!agentsDecide) { const r = await adapter.createObjective({ objective: text, agentsDecide: false }); done(r.runId); return; }
      const p = await adapter.prepareObjective({ objective: text, agentsDecide: true, budgetUsd });
      // Daemon mode (confirmAfter): created now, the mandate is confirmed on the objective page.
      if (p.confirmAfter || (p.windowed && p.digestVerified)) { setBusy(false); await confirm(p); return; }
      setPrepared(p);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} data-testid="new-objective-open" className={`${BUTTON} inline-flex items-center gap-1.5 bg-primary-strong text-on-primary`}>
        <Plus aria-hidden className="size-3.5" />{tr('New objective')}
      </button>
    );
  }
  return (
    <section aria-labelledby="new-objective-h" data-testid="new-objective" className="space-y-3 rounded-[var(--radius-card)] border border-primary/30 bg-primary/[0.04] p-4">
      <h2 id="new-objective-h" className="text-[14px] font-semibold">{tr('New objective')}</h2>
      {!prepared?.binding ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!busy && !why && text.length >= 3 && budgetOk) void start(); }}>
          <label className="block space-y-1">
            <span className="text-[13px] font-medium">{tr('What do you want?')}</span>
            <textarea value={objective} onChange={(e) => setObjective(e.target.value)} rows={3} maxLength={2000} required data-testid="objective-input"
              placeholder={tr('For example: write an onboarding guide for new contributors')} className={FIELD} />
          </label>
          <label className="flex items-start gap-2.5 text-[13px]">
            <input type="checkbox" checked={agentsDecide} onChange={(e) => setAgentsDecide(e.target.checked)} data-testid="agents-decide" className="mt-0.5 size-4 accent-[var(--color-primary)]" />
            <span>
              <span className="inline-flex items-center gap-1 font-medium"><Sparkles aria-hidden className="size-3.5 text-primary" />{tr('Let the agents decide between themselves')}</span>
              <span className="block text-xs text-muted">{agentsDecide ? tr(MANDATE_TEXT) : tr('You approve the plan before any work starts. Outside software projects, you also approve the task list and accept the delivered work.')} {tr('Uncheck it for a sensitive objective.')}</span>
            </span>
          </label>
          {agentsDecide && (
            <label className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="font-medium">{tr('Budget')}</span>
              <input value={budget} onChange={(e) => setBudget(e.target.value)} inputMode="decimal" placeholder={tr('none')} aria-label={tr('Budget in USD')} data-testid="objective-budget"
                className="h-8 w-24 rounded-md border border-border-strong bg-surface px-2 text-[13px]" />
              <span className="text-xs text-muted">{tr("USD, optional; the run's autopilot budget still applies.")}</span>
              {!budgetOk && <span role="alert" className="text-xs text-danger">{tr('A number above 0 and at most 10000.')}</span>}
            </label>
          )}
          {why && <p className="text-xs text-warning" data-testid="new-objective-why">{why}</p>}
          <FolderNotice folder={folder} checking={checking} onCheck={check} />
          <LoginNotice logins={logins} onCheck={() => void checkLogins()} />
          <div className="flex gap-2">
            <button type="submit" disabled={busy || !!why || text.length < 3 || !budgetOk} data-testid="objective-start" className={`${BUTTON} bg-primary-strong text-on-primary`}>
              {busy ? tr('Starting...') : behind || logins.length ? tr('Start anyway') : tr('Start')}
            </button>
            <button type="button" onClick={() => { setOpen(false); setError(null); }} disabled={busy} className={`${BUTTON} border border-border-strong`}>{tr('Cancel')}</button>
          </div>
        </form>
      ) : (
        <div role="alertdialog" aria-modal="false" aria-labelledby="mandate-title" className="space-y-2 text-[13px]" data-testid="mandate-confirm">
          <p id="mandate-title" className="font-semibold">{tr('Confirm: let the agents decide for this objective')}</p>
          <blockquote className="border-l-2 border-primary/50 pl-3 text-text/90">{prepared.request.objective}</blockquote>
          <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            <dt className="text-faint">{tr('Action')}</dt><dd className="font-mono">{prepared.binding.action}</dd>
            <dt className="text-faint">{tr('Objective')}</dt><dd className="break-all font-mono">SHA-256 {prepared.binding.objective.sha256.slice(0, 16)}..., {tr('{n} characters', { n: prepared.binding.objective.length })}</dd>
            <dt className="text-faint">{tr('Budget')}</dt><dd className="font-mono">{prepared.binding.budgetUsd === null ? tr('none') : `$${prepared.binding.budgetUsd}`}</dd>
            <dt className="text-faint">{tr('Valid')}</dt><dd>{tr('7 days, or until you take the decisions back')}</dd>
            <dt className="text-faint">{tr('Confirm before')}</dt><dd className="font-mono">{dateTime(prepared.binding.notAfter)}</dd>
          </dl>
          <p className="text-xs text-muted">{tr(MANDATE_TEXT)}</p>
          {!prepared.digestVerified && <p role="alert" className="flex items-center gap-1.5 text-xs font-semibold text-danger"><ShieldAlert aria-hidden className="size-3.5" />{tr('The confirmation does not match your objective. Do not continue.')}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => void confirm(prepared)} disabled={busy || !prepared.digestVerified} className={`${BUTTON} inline-flex items-center gap-1.5 bg-primary-strong text-on-primary`}>
              <Fingerprint aria-hidden className="size-3.5" />{busy ? tr('Waiting for the passkey...') : tr('Confirm with passkey')}
            </button>
            <button type="button" onClick={() => setPrepared(null)} disabled={busy} className={`${BUTTON} border border-border-strong`}>{tr('Back')}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-[13px] text-danger" data-testid="new-objective-error">{error}</p>}
    </section>
  );
}
