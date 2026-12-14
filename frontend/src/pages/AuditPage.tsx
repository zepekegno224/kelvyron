// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState, type FormEvent } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type { AuditEntry, AuditIntegrity } from '../types/domain';
import { pagedSelectors, usePaged } from '../hooks/usePaged';
import { selectors, useResource } from '../hooks/useResource';
import { PageFooter, SearchScope } from '../components/shared/Paging';
import { Card, Field } from '../components/shared/Card';
import { SearchInput, SelectFilter, Toolbar } from '../components/shared/Filters';
import { Resource } from '../components/shared/Resource';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { StatusBadge } from '../components/shared/StatusBadge';
import { dateTime, relativeTime, matches } from '../utils/format';

// Event families of the audit log; the server keeps sub-types (task keeps task.*).
const TYPES = ['workflow', 'task', 'mission', 'approval', 'knowledge', 'agent', 'provider', 'autopilot', 'config', 'research', 'git', 'egress', 'web', 'security', 'recovery'] as const;
type AuditType = (typeof TYPES)[number];
// Same rule as the API (runtime/api/server.mjs, SCOPES.actor).
const ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

function IntegrityPanel({ v, onCheck }: { v: AuditIntegrity; onCheck: () => void }) {
  const Icon = v.valid ? ShieldCheck : ShieldAlert;
  return (
    <div data-testid="audit-integrity" data-valid={v.valid} className="space-y-4">
      <div className={`flex items-start gap-3 rounded-lg p-3 ${v.valid ? 'bg-success/8' : 'bg-danger/10'}`}>
        <Icon aria-hidden className={`mt-0.5 size-5 shrink-0 ${v.valid ? 'text-success' : 'text-danger'}`} />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-text">
            {v.valid ? `The chain is intact: ${v.entries} entries, each linked to the previous one${v.signed ? ' and signed' : ''}.`
              : `The chain is broken${v.brokenAt ? ` at entry ${v.brokenAt}` : ''}.`}
          </p>
          <p className="mt-0.5 text-[13px] text-muted">
            {v.valid ? 'No entry was changed, removed or inserted since it was written.' : (v.reason ?? 'The runtime could not verify the log.')}
            {' '}Same check as <code className="font-mono text-xs">bootstrap audit verify</code>.
          </p>
        </div>
        <button type="button" onClick={onCheck} className="h-8 shrink-0 rounded-md border border-border-strong bg-surface-2 px-3 text-[13px] font-medium transition-colors hover:bg-surface-3">Check again</button>
      </div>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Field label="Signature">{v.signed ? 'Signed with the audit key' : 'Not signed'}</Field>
        <Field label="Anchor">{v.anchored ? 'Anchored: the end of the log cannot be cut' : 'Not anchored'}</Field>
        <Field label="Last entry">{v.lastEntryAt ? <time dateTime={v.lastEntryAt} title={dateTime(v.lastEntryAt)}>{relativeTime(v.lastEntryAt)}</time> : 'None'}</Field>
        <Field label="Checked">{<time dateTime={v.checkedAt} title={dateTime(v.checkedAt)}>{relativeTime(v.checkedAt)}</time>}</Field>
        {v.unauthenticatedLegacyEntries > 0 && <Field label="Older unsigned entries">{v.unauthenticatedLegacyEntries}, written before signing was on</Field>}
        {v.acknowledgedIncidents > 0 && <Field label="Acknowledged incidents">{v.acknowledgedIncidents}</Field>}
        {v.pendingRecovery && <Field label="Recovery">A recovery is pending: see <code className="font-mono text-xs">bootstrap audit verify</code></Field>}
      </dl>
    </div>
  );
}

function AuditRow({ e }: { e: AuditEntry }) {
  return (
    <li className="px-4 py-3" data-testid="audit-entry">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="w-14 shrink-0 text-xs tabular-nums text-faint">#{e.seq}</span>
        <span className="font-mono text-[12.5px] text-text">{e.type}</span>
        <span className="text-xs text-muted">by <span className="font-mono">{e.actor}</span></span>
        <time dateTime={e.at} title={dateTime(e.at)} className="text-xs tabular-nums text-faint">{relativeTime(e.at)}</time>
        <span className="ml-auto">{e.signed ? <StatusBadge status="PASS" label="Signed" /> : <StatusBadge status="UNKNOWN" label="Unsigned" />}</span>
      </div>
      {e.data && e.data !== '{}' && (
        <details className="mt-1.5 sm:ml-[68px]">
          <summary className="cursor-pointer truncate font-mono text-[11.5px] text-muted">{e.data.slice(0, 160)}</summary>
          <pre className="mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-surface-2 p-2 font-mono text-[11.5px] text-text">{e.data}</pre>
          {(e.hash || e.prev) && <p className="mt-1 font-mono text-[11px] text-faint">hash {e.hash ?? 'none'} · previous {e.prev ?? 'none'}</p>}
        </details>
      )}
    </li>
  );
}

const PROJECT_INTRO = 'Every action the runtime recorded, newest first, in a log where each entry is chained to the previous one. Read only: nothing here changes the log.';

/** `intro`: the server's own log (outside any project) says what it holds. */
export function AuditPage({ intro = PROJECT_INTRO }: { intro?: string } = {}) {
  const integrity = useResource(selectors.auditIntegrity);
  const [type, setType] = useState<AuditType | 'ALL'>('ALL');
  const [actorDraft, setActorDraft] = useState('');
  const [actor, setActor] = useState('');
  const audit = usePaged(pagedSelectors.audit, { type: type === 'ALL' ? undefined : type, actor: actor || undefined });
  const [query, setQuery] = useState('');
  const actorInvalid = actorDraft !== '' && !ACTOR_RE.test(actorDraft);
  const filtered = useMemo(() => audit.items.filter((e) => matches(query, e.type, e.actor, e.data)), [audit.items, query]);
  const applyActor = (ev: FormEvent) => { ev.preventDefault(); if (!actorInvalid) setActor(actorDraft.trim()); };

  return (
    <>
      <PageIntro>{intro}</PageIntro>
      <div className="space-y-5">
        <Card title="Integrity" bodyClassName="p-4">
          <Resource state={integrity} label="Checking the audit log">{(v) => <IntegrityPanel v={v} onCheck={integrity.reload} />}</Resource>
        </Card>
        <Card title="Log" bodyClassName="">
          <Toolbar>
            <SelectFilter label="Type" value={type} onChange={setType} options={TYPES.map((t) => ({ value: t, label: t }))} />
            <form onSubmit={applyActor} className="flex items-center gap-1.5 text-xs text-muted">
              <label className="flex items-center gap-2">
                <span>Actor</span>
                <input value={actorDraft} onChange={(e) => setActorDraft(e.target.value)} maxLength={128} placeholder="for example cli" aria-invalid={actorInvalid}
                  className="h-8 w-36 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text placeholder:text-faint focus:border-primary focus:outline-none aria-[invalid=true]:border-danger" />
              </label>
              <button type="submit" disabled={actorInvalid} className="h-8 rounded-md border border-border-strong bg-surface-2 px-2.5 text-[13px] font-medium text-text hover:bg-surface-3 disabled:opacity-50">Apply</button>
              {actor && <button type="button" onClick={() => { setActor(''); setActorDraft(''); }} className="h-8 px-1.5 text-[13px] text-muted hover:text-text">Clear</button>}
            </form>
            <SearchInput value={query} onChange={setQuery} label="Search loaded entries" />
            <button type="button" onClick={audit.reload} className="ml-auto h-8 rounded-md border border-border-strong bg-surface-2 px-3 text-[13px] font-medium transition-colors hover:bg-surface-3">Refresh</button>
          </Toolbar>
          {actorInvalid && <p role="alert" className="px-4 pt-2 text-xs text-danger">An actor name starts with a letter or digit and has letters, digits and . _ @ : - only.</p>}
          <SearchScope paged={audit} noun="entries" active={!!query} />
          <Resource state={audit} label="Loading the audit log">
            {(all) => all.length === 0 ? <EmptyState title={type !== 'ALL' || actor ? 'No entry matches this type or actor' : 'The audit log is empty'} />
              : filtered.length === 0 ? <EmptyState title="No loaded entry matches this search" />
              : <ol className="divide-y divide-border">{filtered.map((e) => <AuditRow key={e.id} e={e} />)}</ol>}
          </Resource>
          <PageFooter paged={audit} noun="entries" shown={query ? filtered.length : undefined} />
        </Card>
      </div>
    </>
  );
}
