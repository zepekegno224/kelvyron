// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { useRuntime } from '../app/providers';
import { AlertCircle, AlertOctagon } from 'lucide-react';
import type { UsageBudget, UsageGroup, UsageGroupBy, UsageReport } from '../types/domain';
import { useAdapterQuery } from '../components/control/useQuery';
import { Card, Mono } from '../components/shared/Card';
import { EmptyState, ErrorState, Loading } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { N_, getLanguage, locale, tr } from '../i18n';

// Usage: tokens and money from the runtime's usage ledger (GET /usage). Nothing is
// computed here beyond formatting: a value the runtime sends as null is shown as "not reported", and
// the provider-reported cost and KELVYRON's estimate are kept apart and labelled.

const GROUPS: { id: UsageGroupBy; label: string }[] = [
  { id: 'day', label: N_('Day') }, { id: 'provider', label: N_('Provider') }, { id: 'task', label: N_('Task') },
  { id: 'mission', label: N_('Mission') }, { id: 'model', label: N_('Model') }, { id: 'project', label: N_('Project') },
];
const RANGES = [7, 30, 90] as const;
const NOT_REPORTED = N_('not reported');
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const tokens = (n: number | null): string => (n === null ? tr(NOT_REPORTED) : n.toLocaleString(locale()));
/** US dollars: "$1.50" in English, "1,50 $" in French. */
export const usd = (n: number | null): string => {
  if (n === null) return tr(NOT_REPORTED);
  const digits = n < 0.01 && n > 0 ? 6 : 2;
  return getLanguage() === 'en' ? `$${n.toFixed(digits)}` : `${n.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })} $`;
};
const sumOrNull = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0 rounded-[var(--radius-card)] border border-border bg-surface p-3.5">
      <p className="text-xs text-faint">{label}</p>
      <p className={`mt-1 font-semibold leading-tight tabular-nums [overflow-wrap:anywhere] ${value === tr(NOT_REPORTED) ? 'text-[13px] text-muted' : 'text-[18px] text-text'}`}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
    </div>
  );
}

/**
 * One measure per chart (no second axis), one hue: a horizontal bar per group, anchored at zero,
 * with its value written in text ink. A group that reported nothing shows "not reported" and no bar.
 * The table below the charts is the accessible view of the same numbers.
 */
function BarChart({ title, groups, value, format, id }: { title: string; groups: UsageGroup[]; value: (g: UsageGroup) => number | null; format: (n: number | null) => string; id: string }) {
  const values = groups.map(value);
  const max = Math.max(0, ...values.filter((v): v is number => v !== null));
  const shown = groups.slice(0, 30);
  return (
    <figure className="min-w-0" aria-labelledby={`${id}-title`}>
      <figcaption id={`${id}-title`} className="mb-2 text-[13px] font-semibold">{title}</figcaption>
      {max === 0 && values.every((v) => v === null) ? <p className="text-[13px] text-muted">{tr('Not reported for any group in this range.')}</p> : (
        <ul className="space-y-1.5" role="list">
          {shown.map((g, i) => {
            const v = values[i];
            const pct = v === null || max === 0 ? 0 : Math.max(1, Math.round((v / max) * 100));
            const label = g.label || g.key || tr('none');
            return (
              <li key={`${g.key ?? 'none'}-${i}`} className="grid grid-cols-[minmax(6rem,11rem)_1fr] items-center gap-2 text-[12.5px]" title={`${label}: ${format(v)}`}>
                <span className="truncate text-muted">{label}</span>
                <span className="flex min-w-0 items-center gap-2">
                  {v === null ? <span className="text-faint">{tr(NOT_REPORTED)}</span> : (
                    <>
                      <span aria-hidden className="h-3 rounded-r-[4px] bg-primary" style={{ width: `${pct}%`, maxWidth: 'calc(100% - 6rem)' }} />
                      <span className="shrink-0 tabular-nums text-text">{format(v)}</span>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {groups.length > shown.length && <p className="mt-1.5 text-xs text-faint">{tr('First {shown} groups shown; the table lists all {total}.', { shown: shown.length, total: groups.length })}</p>}
    </figure>
  );
}

function BudgetRow({ b }: { b: UsageBudget }) {
  const ratio = b.capUsd && b.actualUsd !== null ? Math.min(1, b.actualUsd / b.capUsd) : 0;
  const pct = Math.round(ratio * 100);
  const tone = b.level === 'exceeded' ? 'bg-danger' : b.level === 'warning' ? 'bg-warning' : 'bg-primary';
  return (
    <tr className="border-t border-border align-top">
      <td className="py-2 pr-3">{b.scope === 'project' ? tr('Project') : tr('Per mission')} <span className="font-mono text-xs text-muted">{b.subject}</span></td>
      <td className="py-2 pr-3 tabular-nums">{b.capUsd === null ? tr('no cap') : usd(b.capUsd)}</td>
      <td className="py-2 pr-3 tabular-nums">{usd(b.actualUsd)} <span className="text-xs text-muted">({b.basis === 'estimated' ? tr('estimate') : b.scope === 'mission' ? tr('highest reported by the provider') : tr('reported by the provider')})</span></td>
      <td className="w-40 py-2 pr-3">
        {b.capUsd === null ? <span className="text-xs text-faint">{tr('no cap')}</span> : (
          <div className="flex items-center gap-2">
            <div role="meter" aria-label={tr('{subject} budget used', { subject: b.subject })} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
              <div className={`h-full rounded-full ${tone}`} style={{ width: `${pct}%` }} />
            </div>
            <span className="w-16 shrink-0 text-xs tabular-nums text-muted">{b.actualUsd === null ? tr(NOT_REPORTED) : `${pct}%`}</span>
          </div>
        )}
      </td>
      <td className="py-2 text-xs text-muted">{b.level === 'exceeded' ? `${tr('Cap reached.')} ` : b.level === 'warning' ? `${tr('Near the cap.')} ` : ''}{b.enforcement}</td>
    </tr>
  );
}

function Report({ r }: { r: UsageReport }) {
  const t = r.totals;
  const groupLabel = GROUPS.find((g) => g.id === r.groupBy)?.label;
  return (
    <div className="space-y-4">
      {r.alerts.length > 0 && (
        <ul className="space-y-2" aria-label={tr('Budget alerts')}>
          {r.alerts.map((a, i) => {
            const Icon = a.level === 'exceeded' ? AlertOctagon : AlertCircle;
            return (
              <li key={i} role={a.level === 'exceeded' ? 'alert' : 'status'} className={`flex items-start gap-2 rounded-md border p-2.5 text-[13px] ${a.level === 'exceeded' ? 'border-danger/40 bg-danger/[0.06]' : 'border-warning/40 bg-warning/[0.06]'}`}>
                <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${a.level === 'exceeded' ? 'text-danger' : 'text-warning'}`} />
                <span><span className="font-semibold">{a.level === 'exceeded' ? tr('Cap reached') : tr('Near the cap')}:</span> {a.message} {tr('{actual} of {cap}', { actual: usd(a.actualUsd), cap: usd(a.capUsd) })} ({a.basis === 'estimated' ? tr('estimate') : tr('reported by the provider')}){a.scope === 'mission' && <> {tr('for')} <span className="font-mono">{a.subject}</span></>}.</span>
              </li>
            );
          })}
        </ul>
      )}
      <section aria-label={tr('Totals')} className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Tile label={tr('Calls')} value={t.calls.toLocaleString(locale())} sub={tr('{failed} failed, {unreported} without usage', { failed: t.failures, unreported: t.usageUnreportedCalls })} />
        <Tile label={tr('Input tokens')} value={tokens(t.inputTokens)} />
        <Tile label={tr('Output tokens')} value={tokens(t.outputTokens)} />
        <Tile label={tr('Cache tokens (read / write)')} value={t.cacheReadTokens === null && t.cacheWriteTokens === null ? tr(NOT_REPORTED) : `${tokens(t.cacheReadTokens)} / ${tokens(t.cacheWriteTokens)}`} />
        <Tile label={tr('Cost reported by providers')} value={usd(t.reportedCostUsd)} sub={tr('{reported} of {calls} calls reported a cost', { reported: t.reportedCostCalls, calls: t.calls })} />
        <Tile label={tr('Estimated cost (KELVYRON estimate)')} value={usd(t.estimatedCostUsd)} sub={tr('{n} calls with configured pricing', { n: t.estimatedCostCalls })} />
      </section>
      <Card title={tr('Budgets against actuals')}>
        <div className="relative overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="text-xs text-faint"><tr><th scope="col" className="pb-1.5 pr-3 font-medium">{tr('Budget')}</th><th scope="col" className="pb-1.5 pr-3 font-medium">{tr('Cap')}</th><th scope="col" className="pb-1.5 pr-3 font-medium">{tr('Actual')}</th><th scope="col" className="pb-1.5 pr-3 font-medium">{tr('Used')}</th><th scope="col" className="pb-1.5 font-medium">{tr('Enforcement')}</th></tr></thead>
            <tbody>{r.budgets.map((b, i) => <BudgetRow key={i} b={b} />)}</tbody>
          </table>
        </div>
      </Card>
      {r.groups.length === 0 ? (
        <Card>
          {t.calls > 0
            // The totals count calls but no group came back: say that, never "no call" under a non-zero total.
            ? <EmptyState title={tr('No breakdown for this grouping')}>{tr('The totals above count {n} calls, but the runtime returned no group for this grouping. Try another Group by.', { n: t.calls.toLocaleString(locale()) })}</EmptyState>
            : <EmptyState title={tr('No provider call in this range')}>{tr('Calls appear here once AI providers or agent missions run.')}</EmptyState>}
        </Card>
      ) : (
        <>
          <Card bodyClassName="grid gap-6 p-4 lg:grid-cols-2">
            <BarChart id="chart-tokens" title={tr('Tokens reported (input + output)')} groups={r.groups} value={(g) => sumOrNull(g.inputTokens, g.outputTokens)} format={tokens} />
            <BarChart id="chart-cost" title={tr('Cost reported by the provider (USD)')} groups={r.groups} value={(g) => g.reportedCostUsd} format={usd} />
          </Card>
          <Card title={tr('By {group}', { group: groupLabel ? tr(groupLabel).toLowerCase() : r.groupBy })}>
            <div className="relative overflow-x-auto">
              <table className="w-full text-left text-[13px]" data-testid="usage-table">
                <caption className="sr-only">{tr('Usage by {group}, {from} to {to}', { group: r.groupBy, from: r.from, to: r.to })}</caption>
                <thead className="text-xs text-faint">
                  <tr>{[N_('Group'), N_('Calls'), N_('Input tokens'), N_('Output tokens'), N_('Cache read'), N_('Cache write'), N_('Reported cost'), N_('Estimated cost')].map((h) => <th key={h} scope="col" className="pb-1.5 pr-3 font-medium">{tr(h)}</th>)}</tr>
                </thead>
                <tbody>
                  {r.groups.map((g, i) => (
                    <tr key={`${g.key ?? 'none'}-${i}`} className="border-t border-border">
                      <th scope="row" className="max-w-[16rem] truncate py-1.5 pr-3 font-normal">{g.label}{g.key && g.key !== g.label && <span className="ml-1.5 font-mono text-xs text-faint">{g.key}</span>}</th>
                      <td className="py-1.5 pr-3 tabular-nums">{g.calls}</td>
                      {[tokens(g.inputTokens), tokens(g.outputTokens), tokens(g.cacheReadTokens), tokens(g.cacheWriteTokens), usd(g.reportedCostUsd), usd(g.estimatedCostUsd)].map((v, j) => (
                        <td key={j} className={`py-1.5 pr-3 tabular-nums ${v === tr(NOT_REPORTED) ? 'text-faint' : ''}`}>{v}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {r.truncated && <p className="mt-2 text-xs text-faint">{tr('Only the largest groups are listed.')}</p>}
          </Card>
        </>
      )}
      <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </div>
  );
}

/**
 * `everyProject`: the page outside any project (/usage from the list of projects) always covers every
 * project. In a project (workspaces), a choice switches between that project and every project.
 */
export function UsagePage({ everyProject = false }: { everyProject?: boolean } = {}) {
  const { workspaces } = useRuntime();
  const [groupBy, setGroupBy] = useState<UsageGroupBy>(everyProject ? 'project' : 'day');
  const [days, setDays] = useState<number>(30);
  const [chosen, setScope] = useState<'project' | 'all'>('project');
  const scope = everyProject ? 'all' : chosen;
  const to = day(Date.now());
  const from = day(Date.now() - (days - 1) * 86_400_000);
  const q = useAdapterQuery(`${groupBy}|${from}|${to}|${scope}`, (a) => a.getUsage({ groupBy, from, to, scope }));
  return (
    <>
      <PageIntro>
        {tr("Tokens and money per day, provider, task, mission, model or project, from the runtime's usage ledger.")} <strong>{tr('Reported cost')}</strong> {tr('is what a provider itself reported; an')} <strong>{tr('estimate')}</strong> {tr('is computed by KELVYRON from reported tokens and the pricing you configured. Anything a provider did not report is shown as "not reported", never as zero. Summary on the CLI:')} <Mono>kelvyron usage</Mono>.
      </PageIntro>
      <div className="mb-4 flex flex-wrap items-end gap-3" role="group" aria-label={tr('Usage filters')}>
        {workspaces && !everyProject && (
          <label className="text-xs text-muted">{tr('Projects')}
            <select value={scope} onChange={(e) => { const v = e.target.value as 'project' | 'all'; setScope(v); if (v === 'all') setGroupBy('project'); }} data-testid="usage-scope" className="mt-1 block h-8 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text">
              <option value="project">{tr('This project')}</option>
              <option value="all">{tr('All projects')}</option>
            </select>
          </label>
        )}
        <label className="text-xs text-muted">{tr('Group by')}
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as UsageGroupBy)} className="mt-1 block h-8 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text">
            {GROUPS.map((g) => <option key={g.id} value={g.id}>{tr(g.label)}</option>)}
          </select>
        </label>
        <label className="text-xs text-muted">{tr('Range')}
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="mt-1 block h-8 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text">
            {RANGES.map((d) => <option key={d} value={d}>{tr('Last {n} days', { n: d })}</option>)}
          </select>
        </label>
        <p className="pb-1.5 text-xs text-faint">{tr('{from} to {to} (UTC)', { from, to })}</p>
      </div>
      {q.status === 'loading' || q.status === 'idle' ? <Card><Loading label={tr('Loading usage')} /></Card>
        : q.status === 'error' ? <Card><ErrorState error={q.error} onRetry={q.reload} /></Card>
          : <Report r={q.data} />}
    </>
  );
}
