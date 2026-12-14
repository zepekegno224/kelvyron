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

function ProviderCard({ p }: { p: Provider }) {
  return (
    <article data-provider={p.id} className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-border bg-surface p-4">
      <header className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold">{p.name}</h3>
          <p className="font-mono text-[11.5px] text-faint">{p.id}</p>
        </div>
        <StatusBadge status={p.availability} />
      </header>
      <dl className="grid grid-cols-2 gap-3">
        <Field label="Version">{p.version ?? 'unknown'}</Field>
        <Field label="Authentication"><StatusBadge status={p.auth} /></Field>
        <Field label="Selection policy">{p.selectionPolicy ?? 'not reported'}</Field>
        <Field label="Active missions">{p.activeMissions ?? 'not reported'}</Field>
      </dl>
      <div>
        <p className="mb-1.5 text-xs font-medium text-faint">Capabilities</p>
        <div className="flex flex-wrap gap-1">{p.capabilities.length ? p.capabilities.map((c) => <span key={c} className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 text-xs">{c}</span>) : <span className="text-[13px] text-muted">not reported</span>}</div>
      </div>
      {p.limitations.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-medium text-faint">Known limitations</p>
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
      <ApproverIdentityNotice auth={auth.data} what="provider key and settings changes" />
      <PageIntro>
        Two separate kinds of providers. AI model providers answer direct API calls. Agent execution providers run missions through their CLI inside the Bootstrap sandbox. Keys are never shown here, only whether one is set; check providers with <Mono>bootstrap provider check</Mono>. Signed in with a passkey, you can set or remove AI provider keys and change provider settings below, each change confirmed with your passkey.
      </PageIntro>
      <Resource state={providers} label="Loading providers">
        {(list) => (
          <div className="space-y-6">
            {(['ai', 'agent'] as const).map((kind) => {
              const items = list.filter((p) => p.kind === kind);
              return (
                <section key={kind} aria-labelledby={`providers-${kind}`}>
                  <h2 id={`providers-${kind}`} className="mb-2 text-[13px] font-semibold">{kind === 'ai' ? 'AI model providers' : 'Agent execution providers'}</h2>
                  {items.length ? <div className="grid items-start gap-3 md:grid-cols-2 2xl:grid-cols-3">{items.map((p) => <ProviderCard key={p.id} p={p} />)}</div>
                    : <Card><EmptyState title="No provider of this kind is configured" /></Card>}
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
