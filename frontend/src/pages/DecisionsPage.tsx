// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { KNOWLEDGE_STATUSES, type KnowledgeEntry, type KnowledgeStatus } from '../types/domain';
import { pagedSelectors, usePaged } from '../hooks/usePaged';
import { PageFooter, SearchScope } from '../components/shared/Paging';
import { Card } from '../components/shared/Card';
import { Chip, SearchInput, Toolbar } from '../components/shared/Filters';
import { Resource } from '../components/shared/Resource';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { StatusBadge } from '../components/shared/StatusBadge';
import { dateTime, humanize, matches, relativeTime } from '../utils/format';
import { N_, tr } from '../i18n';

/** A decision is a knowledge entry whose kind ends in "-decision" (strategic-decision, product-decision...). */
export const isDecision = (k: KnowledgeEntry) => /(^|-)decision$/.test(k.kind);
/** The kind the runtime gives the decisions of its gates, in words: marked for translation, shown with tr(humanize(kind)). */
export const DECISION_KIND = N_('Strategic decision');
type View = 'all' | 'decisions' | 'memory';
const VIEWS: { value: View; label: string }[] = [{ value: 'all', label: N_('All') }, { value: 'decisions', label: N_('Decisions') }, { value: 'memory', label: N_('Operational memory') }];
const STATUS_TEXT: Record<KnowledgeStatus, string> = {
  VERIFIED: N_('Verified: agents receive it as context.'),
  UNVERIFIED: N_('Not verified: stated by an AI or changed since; agents do not rely on it.'),
  DEPRECATED: N_('Deprecated: kept for the record only.'),
};
const SOURCE: Record<string, string> = { human: N_('a person'), ai: N_('an AI'), research: N_('research') };

function Entry({ k }: { k: KnowledgeEntry }) {
  return (
    <li className="px-4 py-3" data-testid="knowledge-entry" data-kind={k.kind}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 break-words text-[13px] leading-snug text-text">{k.statement}</p>
        <span title={tr(STATUS_TEXT[k.status])}><StatusBadge status={k.status} /></span>
      </div>
      <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-faint">
        <span className={`rounded px-1.5 py-px font-medium ${isDecision(k) ? 'bg-primary/12 text-primary' : 'bg-surface-3 text-muted'}`}>{tr(humanize(k.kind.replace(/-/g, ' ')))}</span>
        {k.source === 'agents' ? <span>{tr('Decision of the agents')}{k.by ? `, ${tr("on {name}'s mandate", { name: k.by })}` : ''}</span>
          : <span>{tr('Stated by {source}', { source: tr(SOURCE[k.source] ?? N_('an unknown source')) })}{k.by ? <> (<span className="font-mono">{k.by}</span>)</> : null}</span>}
        {k.verifiedBy && <span>{tr('verified by')} <span className="font-mono">{k.verifiedBy}</span></span>}
        {k.approvalId && <Link to="/approvals" className="font-mono hover:text-text">{k.approvalId}</Link>}
        {k.runId && <Link to={`/workflows/${encodeURIComponent(k.runId)}`} className="font-mono hover:text-text">{k.runId}</Link>}
        {k.taskId && !k.runId && <span className="font-mono">{k.taskId}</span>}
        {k.version > 1 && <span>{tr('version {n}', { n: k.version })}</span>}
        {k.updatedAt && <time dateTime={k.updatedAt} title={dateTime(k.updatedAt)} className="tabular-nums">{relativeTime(k.updatedAt)}</time>}
      </p>
      {k.history.length > 1 && (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-xs text-muted">{tr('History ({n})', { n: k.history.length })}</summary>
          <ol className="mt-1 space-y-0.5 text-xs text-muted">
            {k.history.map((h, i) => <li key={i}><span className="font-medium">{tr(humanize(h.event))}</span> {tr('by')} <span className="font-mono">{h.by}</span>{h.at && <> · <time dateTime={h.at} title={dateTime(h.at)}>{relativeTime(h.at)}</time></>}</li>)}
          </ol>
        </details>
      )}
    </li>
  );
}

export function DecisionsPage() {
  const [statuses, setStatuses] = useState<KnowledgeStatus[]>([]);
  const knowledge = usePaged(pagedSelectors.knowledge, { status: statuses.length ? statuses : undefined });
  const [view, setView] = useState<View>('all');
  const [query, setQuery] = useState('');
  const toggle = (s: KnowledgeStatus) => setStatuses((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s].sort()));
  const filtering = view !== 'all' || !!query;
  const filtered = useMemo(() => knowledge.items.filter((k) => (view === 'all' || (view === 'decisions') === isDecision(k)) && matches(query, k.statement, k.kind, k.by)), [knowledge.items, view, query]);
  const counts = knowledge.statusCounts;

  return (
    <>
      <PageIntro>
        {tr('What was decided and what the runtime has learned, with who stated it and whether a person verified it. Approving a plan records a decision here.')}{' '}
        {tr('Add an entry with')} <code className="font-mono text-xs">kelvyron knowledge add KIND "statement"</code> {tr('and verify one with')} <code className="font-mono text-xs">kelvyron knowledge verify ID</code>.
      </PageIntro>
      <Card bodyClassName="">
        <Toolbar>
          <div role="group" aria-label={tr('Show')} className="flex flex-wrap gap-1">
            {VIEWS.map((v) => <Chip key={v.value} active={view === v.value} onClick={() => setView(v.value)}>{tr(v.label)}</Chip>)}
          </div>
          <div role="group" aria-label={tr('Status')} className="flex flex-wrap gap-1">
            {KNOWLEDGE_STATUSES.map((s) => (
              <Chip key={s} active={statuses.includes(s)} onClick={() => toggle(s)}>
                {tr(humanize(s))}{counts && <span className="tabular-nums text-faint">{counts[s] ?? 0}</span>}
              </Chip>
            ))}
          </div>
          <SearchInput value={query} onChange={setQuery} label={tr('Search loaded entries')} />
        </Toolbar>
        <SearchScope paged={knowledge} noun={tr('entries')} active={filtering} />
        <Resource state={knowledge} label={tr('Loading decisions and memory')}>
          {(all) => all.length === 0
            ? <EmptyState title={statuses.length ? tr('No entry has this status') : tr('Nothing decided or learned yet')}>{tr('Decisions appear when a person approves a plan; memory grows as tasks run and people add entries.')}</EmptyState>
            : filtered.length === 0 ? <EmptyState title={tr('No loaded entry matches these filters')} />
            : <ol className="divide-y divide-border">{filtered.map((k) => <Entry key={k.id} k={k} />)}</ol>}
        </Resource>
        <PageFooter paged={knowledge} noun={tr('entries')} shown={filtering ? filtered.length : undefined} />
      </Card>
    </>
  );
}
