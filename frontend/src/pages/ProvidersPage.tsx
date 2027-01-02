// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useRuntime } from '../app/providers';
import { describeError } from '../services/api/errors';
import type { Provider } from '../types/domain';
import { selectors, useResource } from '../hooks/useResource';
import { Card, Field, Mono } from '../components/shared/Card';
import { Resource } from '../components/shared/Resource';
import { StatusBadge } from '../components/shared/StatusBadge';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { ProviderConfig } from '../components/providers/ProviderConfig';
import { ApproverIdentityNotice } from '../components/security/ApproverIdentityNotice';
import { useAuthState } from '../hooks/useAuthState';
import { dateTime, relativeTime } from '../utils/format';
import { tr } from '../i18n';

/**
 * The last recorded call of a provider, from the usage ledger. It is history, not a live probe, so it
 * is shown next to the check status and never replaces it.
 */
export function lastRun(p: Pick<Provider, 'lastSuccessAt' | 'lastFailureAt'>): { text: string; title?: string; failed: boolean } {
  const ok = p.lastSuccessAt, ko = p.lastFailureAt;
  if (!ok && !ko) return { text: tr('none recorded'), failed: false };
  if (ok && (!ko || ok >= ko)) return { text: tr('Succeeded {when}', { when: relativeTime(ok) }), title: dateTime(ok), failed: false };
  return { text: ok ? tr('Failed {when}, last success {success}', { when: relativeTime(ko), success: relativeTime(ok) }) : tr('Failed {when}', { when: relativeTime(ko) }), title: dateTime(ko), failed: true };
}

/** Older than this, or never made, a check is made again when a signed-in person opens the page. */
export const CHECK_MAX_AGE_MS = 60 * 60 * 1000;
const LOGIN_SOON_MS = 24 * 60 * 60 * 1000;

/**
 * "Check now", and the check made by itself when the last one is old: once per visit, so a check that
 * fails is not repeated in a loop. Only for a signed-in person: a check starts the agent CLIs and
 * contacts the configured AI services. It sends no prompt and changes no setting.
 */
function CheckPanel({ providers }: { providers: Provider[] | null }) {
  const { adapter, refresh } = useRuntime();
  const session = useResource(selectors.session);
  const can = adapter.mode === 'live' && session.status === 'success' && session.data.kind === 'human';
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<{ error: boolean; text: string } | null>(null);
  const opened = useRef(false);
  const check = useCallback(async () => {
    setRunning(true); setOutcome(null);
    try { await adapter.checkProviders(); setOutcome({ error: false, text: tr('Checked just now.') }); refresh(); } catch (e) {
      setOutcome({ error: true, text: tr('The providers could not be checked: {error}', { error: describeError(e).message }) });
    } finally { setRunning(false); }
  }, [adapter, refresh]);
  useEffect(() => {
    if (!can || !providers?.length || opened.current) return;
    opened.current = true;
    if (providers.some((p) => !p.checkedAt || Date.now() - Date.parse(p.checkedAt) > CHECK_MAX_AGE_MS)) void check();
  }, [can, providers, check]);
  if (!can) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3" data-testid="provider-check">
      <button type="button" onClick={() => void check()} disabled={running} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-strong bg-surface-2 px-3 text-[13px] font-medium hover:bg-surface-3 disabled:opacity-60">
        <RefreshCw aria-hidden className={`size-3.5 shrink-0 ${running ? 'animate-spin' : ''}`} />{running ? tr('Checking...') : tr('Check now')}
      </button>
      {outcome && <p role={outcome.error ? 'alert' : 'status'} className={`text-xs ${outcome.error ? 'text-danger' : 'text-muted'}`}>{outcome.text}</p>}
    </div>
  );
}

/** When the login of an agent CLI ends, as of the last check; the last day, with the command that renews it. */
function Login({ login }: { login: NonNullable<Provider['login']> }) {
  const left = Date.parse(login.endsAt) - Date.now();
  return (
    <div data-testid="provider-login">
      <Field label={left > 0 ? tr('Login valid until') : tr('Login ended on')}><span className={left > LOGIN_SOON_MS ? undefined : 'font-medium text-warning'}>{dateTime(login.endsAt)}</span></Field>
      {left <= LOGIN_SOON_MS && login.command && <p className="mt-1 text-xs">{tr('To renew it, run this in a terminal:')} <code className="font-mono">{login.command}</code></p>}
    </div>
  );
}

function ProviderCard({ p }: { p: Provider }) {
  const run = lastRun(p);
  return (
    <article data-provider={p.id} className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-border bg-surface p-4">
      <header className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold">{p.name}</h3>
          <p className="font-mono text-[11.5px] text-faint">{p.id}</p>
        </div>
        <StatusBadge status={p.availability} label={p.availability === 'UNKNOWN' && !p.checkedAt ? tr('Not checked') : undefined} />
      </header>
      <dl className="grid grid-cols-2 gap-3">
        <Field label={tr('Version')}>{p.version ?? tr('unknown')}</Field>
        <Field label={tr('Authentication')}><StatusBadge status={p.auth} label={p.auth === 'UNKNOWN' ? (p.checkedAt ? tr('Not reported') : tr('Not checked')) : undefined} /></Field>
        <Field label={tr('Last check')}><span title={p.checkedAt ? dateTime(p.checkedAt) : undefined}>{p.checkedAt ? relativeTime(p.checkedAt) : tr('never')}</span></Field>
        <Field label={tr('Last run')}><span data-testid="provider-last-run" title={run.title} className={run.failed ? 'text-danger' : undefined}>{run.text}</span></Field>
        <Field label={tr('Selection policy')}>{p.selectionPolicy ?? tr('not reported')}</Field>
        <Field label={tr('Active missions')}>{p.activeMissions ?? tr('not reported')}</Field>
      </dl>
      {p.login && <Login login={p.login} />}
      <div>
        <p className="mb-1.5 text-xs font-medium text-faint">{tr('Capabilities')}</p>
        <div className="flex flex-wrap gap-1">{p.capabilities.length ? p.capabilities.map((c) => <span key={c} className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 text-xs">{c}</span>) : <span className="text-[13px] text-muted">{tr('not reported')}</span>}</div>
      </div>
      {p.limitations.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-medium text-faint">{tr('Known limitations')}</p>
          <ul className="list-disc space-y-0.5 pl-4 text-[13px] text-muted">{p.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      )}
    </article>
  );
}

export function ProvidersPage() {
  const providers = useResource(selectors.providers);
  const auth = useAuthState();
  return (
    <>
      <ApproverIdentityNotice auth={auth.data} what={tr('provider key and settings changes')} />
      <PageIntro>
        {tr('Two separate kinds of providers. AI model providers answer direct API calls. Agent execution providers run missions through their CLI inside the KELVYRON sandbox. Keys are never shown here, only whether one is set. Signed in, the providers are checked when you open this page if the last check is more than an hour old, and with "Check now"; in a terminal, with')} <Mono>kelvyron provider check</Mono>{tr('. A check sends nothing to the models and costs nothing. "Last run" is the last recorded call or mission, history rather than a live test. Signed in with a passkey, you can set or remove AI provider keys and change provider settings below, each change confirmed with your passkey.')}
      </PageIntro>
      <CheckPanel providers={providers.status === 'success' ? providers.data : null} />
      <Resource state={providers} label={tr('Loading providers')}>
        {(list) => (
          <div className="space-y-6">
            {(['ai', 'agent'] as const).map((kind) => {
              const items = list.filter((p) => p.kind === kind);
              return (
                <section key={kind} aria-labelledby={`providers-${kind}`}>
                  <h2 id={`providers-${kind}`} className="mb-2 text-[13px] font-semibold">{kind === 'ai' ? tr('AI model providers') : tr('Agent execution providers')}</h2>
                  {items.length ? <div className="grid items-start gap-3 md:grid-cols-2 2xl:grid-cols-3">{items.map((p) => <ProviderCard key={p.id} p={p} />)}</div>
                    : <Card><EmptyState title={tr('No provider of this kind is configured')} /></Card>}
                </section>
              );
            })}
            <ProviderConfig />
          </div>
        )}
      </Resource>
    </>
  );
}
