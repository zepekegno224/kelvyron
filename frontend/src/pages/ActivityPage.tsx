// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState } from 'react';
import type { EventCategory, Severity } from '../types/domain';
import { pagedSelectors, usePaged } from '../hooks/usePaged';
import { PageFooter, SearchScope } from '../components/shared/Paging';
import { Card } from '../components/shared/Card';
import { SearchInput, SelectFilter, Toolbar } from '../components/shared/Filters';
import { Resource } from '../components/shared/Resource';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { ActivityList } from '../components/shared/ActivityList';
import { useRuntime } from '../app/providers';
import { humanize, matches } from '../utils/format';
import { tr } from '../i18n';

const CATEGORIES: EventCategory[] = ['runtime', 'agent', 'task', 'workflow', 'provider', 'approval', 'security'];
const SEVERITIES: Severity[] = ['info', 'warning', 'error', 'critical'];

export function ActivityPage() {
  // Newest first, paged; filters run on the loaded events and say so.
  const activity = usePaged(pagedSelectors.activity);
  const { connection } = useRuntime();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<EventCategory | 'ALL'>('ALL');
  const [severity, setSeverity] = useState<Severity | 'ALL'>('ALL');
  const [securityOnly, setSecurityOnly] = useState(false);
  const filtering = !!query || category !== 'ALL' || severity !== 'ALL' || securityOnly;
  const filtered = useMemo(() => [...activity.items]
    .sort((a, b) => b.at.localeCompare(a.at))
    .filter((e) => (category === 'ALL' || e.category === category) && (severity === 'ALL' || e.severity === severity)
      && (!securityOnly || e.securityCritical) && matches(query, e.message, e.type, e.subject)), [activity.items, category, severity, securityOnly, query]);

  return (
    <>
      <PageIntro>{tr('Chronological events from the runtime. Security critical events are marked and outlined.')} {connection === 'open' ? tr('Live updates are on.') : tr('Live updates are not available: the list reflects the last load.')}</PageIntro>
      <Card bodyClassName="">
        <Toolbar>
          <SearchInput value={query} onChange={setQuery} label={tr('Search events')} />
          <SelectFilter label={tr('Category')} value={category} onChange={setCategory} options={CATEGORIES.map((c) => ({ value: c, label: tr(humanize(c)) }))} />
          <SelectFilter label={tr('Severity')} value={severity} onChange={setSeverity} options={SEVERITIES.map((s) => ({ value: s, label: tr(humanize(s)) }))} />
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={securityOnly} onChange={(e) => setSecurityOnly(e.target.checked)} className="accent-[var(--color-primary)]" />
            {tr('Security critical only')}
          </label>
          <button type="button" onClick={activity.reload} className="ml-auto h-8 rounded-md border border-border-strong bg-surface-2 px-3 text-[13px] font-medium transition-colors hover:bg-surface-3">{tr('Refresh')}</button>
        </Toolbar>
        <SearchScope paged={activity} noun={tr('events')} active={filtering} />
        <Resource state={activity} label={tr('Loading activity')}>
          {(all) => all.length === 0 ? <EmptyState title={tr('No events recorded')} /> : filtered.length === 0 ? <EmptyState title={tr('No loaded event matches these filters')} /> : <ActivityList events={filtered} />}
        </Resource>
        <PageFooter paged={activity} noun={tr('events')} shown={filtering ? filtered.length : undefined} />
      </Card>
    </>
  );
}
