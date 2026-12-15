// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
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
        {tr('Two separate kinds of providers. AI model providers answer direct API calls. Agent execution providers run missions through their CLI inside the KELVYRON sandbox. Keys are never shown here, only whether one is set; check providers with')} <Mono>kelvyron provider check</Mono>{tr(': a status reads "Not checked" until it has run once. "Last run" is the last recorded call or mission, history rather than a live test. Signed in with a passkey, you can set or remove AI provider keys and change provider settings below, each change confirmed with your passkey.')}
      </PageIntro>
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
