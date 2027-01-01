// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Pause, PlayCircle } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { describeError } from '../../services/api/errors';
import type { RunAutopilot, WorkflowRun } from '../../types/domain';
import { relativeTime } from '../../utils/format';
import { stillChecking } from '../../utils/access';
import { tr, trn } from '../../i18n';

const LINK = 'font-medium text-primary hover:underline';
const BUTTON = 'flex h-8 items-center gap-1.5 rounded-md border px-3 text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-40';

export const money = (v: number) => `$${v < 10 ? v.toFixed(2).replace(/\.00$/, '') : Math.round(v * 100) / 100}`;

/** "Budget $5, spent $0.42" with the calls that had no cost. */
export function budgetLine(a: RunAutopilot): string {
  const spent = `${tr('spent {amount}', { amount: money(a.spentUsd) })}${a.uncostedCalls ? ` ${trn(a.uncostedCalls, '(+{n} call without a cost)', '(+{n} calls without a cost)')}` : ''}`;
  return a.budgetUsd === null ? tr('No budget, {spent}', { spent }) : tr('Budget {amount}, {spent}', { amount: money(a.budgetUsd), spent });
}

/**
 * Autopilot of a run. On, the run advances by itself: each finished task starts the ones that depend
 * on it with their assigned agent, independent ones in parallel. It waits for a person at each
 * approval and review, stops at a failure, and is paused at its budget. Pause stops it (the running
 * step is cancelled); "Turn autopilot on" resumes it. The setting is kept by the runtime, so it
 * survives restarts and follows approvals given from the CLI too.
 */
export function RunChain({ run }: { run: WorkflowRun }) {
  const { adapter, refresh } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const [busy, setBusy] = useState<'run' | 'stop' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const finished = run.status === 'COMPLETED' || run.status === 'CANCELLED';
  const chain = run.chain?.active ? run.chain : null;
  const ap = run.autopilot ?? null;
  if (finished && !chain) return null;
  const caps = status.status === 'success' ? status.data.capabilities : null;
  const offered = adapter.mode === 'live' && Boolean(caps?.workflowRuns);
  const human = session.status === 'success' && session.data.kind === 'human';
  const act = async (op: 'run' | 'stop') => {
    setBusy(op); setError(null); setNote(null);
    try {
      const r = op === 'run' ? await adapter.runWorkflow(run.id) : await adapter.stopWorkflow(run.id);
      setNote(r.status === 'RUNNING' ? tr('Autopilot on: the ready tasks are starting.')
        : r.status === 'WAITING' ? `${tr('Autopilot on.')} ${r.reason ?? tr('It continues as soon as a task is ready.')}`
          : tr('Autopilot paused: the running step is cancelled and nothing else starts.'));
    } catch (e) {
      const info = describeError(e);
      setError((e as { code?: string })?.code === 'NOT_STARTABLE' ? tr('Cannot turn the autopilot on: {error}', { error: info.message }) : `${info.title}: ${info.message}`);
    } finally { setBusy(null); refresh(); }
  };
  const why = adapter.mode !== 'live' ? tr('Demo mode: nothing is started.')
    : stillChecking(status, session) ?? (!offered ? tr('This runtime does not run workflows from the web UI; use kelvyron autopilot on in a terminal.') : null);
  const on = Boolean(chain || ap?.enabled);
  const canAct = offered && human && busy === null;

  let headline: React.ReactNode;
  if (chain) {
    headline = <><span className="font-medium">{tr('Autopilot is running this workflow')}</span>{chain.trigger === 'approval' ? `, ${tr('resumed after an approval')}` : ''}{chain.startedAt ? ` ${tr('(since {time})', { time: relativeTime(chain.startedAt) })}` : ''}. {tr('Each finished task starts the next ones.')}</>;
  } else if (ap?.enabled) {
    headline = <><span className="font-medium">{tr('Autopilot on.')}</span> {tr('It continues by itself as soon as a task is ready: after your approvals and reviews, or a retry.')}</>;
  } else if (ap) {
    headline = <><span className="font-medium">{tr('Autopilot paused')}</span>{ap.pausedReason ? `: ${ap.pausedReason}` : '.'}</>;
  } else {
    headline = <><span className="font-medium">{tr('Autopilot off.')}</span> {tr('Turn it on and the run advances by itself, waiting for you at each approval.')}</>;
  }

  return (
    <div className="space-y-2" data-testid="run-chain" data-autopilot={chain ? 'running' : ap?.enabled ? 'on' : ap ? 'paused' : 'off'}>
      <div role="status" className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border p-2.5 text-[13px] ${on ? 'border-primary/40 bg-primary/[0.05]' : 'border-border bg-surface'}`}>
        {chain ? <Loader2 aria-hidden className="size-4 shrink-0 text-primary motion-safe:animate-spin" /> : <PlayCircle aria-hidden className={`size-4 shrink-0 ${on ? 'text-primary' : 'text-muted'}`} />}
        <span className="min-w-0 flex-[1_1_16rem]">
          {headline}
          {ap && <span className="mt-0.5 block text-xs text-muted" data-testid="run-budget">{budgetLine(ap)}. {tr('It stops by itself at approvals, reviews and failures.')}</span>}
        </span>
        {on ? (
          <button type="button" onClick={() => act('stop')} disabled={!canAct} className={`${BUTTON} border-border bg-surface hover:bg-surface-2`}>
            <Pause aria-hidden className="size-3.5" />{busy === 'stop' ? tr('Pausing...') : tr('Pause autopilot')}
          </button>
        ) : (
          <button type="button" onClick={() => act('run')} disabled={!canAct} aria-describedby={`chain-why-${run.id}`} className={`${BUTTON} border-primary/50 bg-surface text-primary hover:bg-primary/[0.06]`}>
            <PlayCircle aria-hidden className="size-3.5" />{busy === 'run' ? tr('Starting...') : tr('Turn autopilot on')}
          </button>
        )}
      </div>
      {(why || !human) && (
        <p id={`chain-why-${run.id}`} className="text-xs text-muted">
          {why ?? <>{tr('Sign in to change the autopilot.')} <Link to={`/login?next=${encodeURIComponent(`/workflows/${encodeURIComponent(run.id)}`)}`} className={LINK}>{tr('Sign in')}</Link></>}
        </p>
      )}
      {note && <p role="status" className="text-[13px] text-muted">{note}</p>}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}
