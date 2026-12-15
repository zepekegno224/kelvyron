// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { CircleDot, CircleSlash, CircleX, ShieldQuestion, type LucideIcon } from 'lucide-react';
import { selectors, useResource } from '../../../hooks/useResource';
import { TONE_COLOR, type Tone } from './tone';
import type { Trace } from '../trace';
import { tr } from '../../../i18n';

interface Kpi { key: string; label: string; icon: LucideIcon; tone: Tone; value: number | null; to?: string }

/**
 * Key figures of the current scope (the selected run, else all work), from data already loaded:
 * running, blocked, awaiting approval, failed. Each chip has an icon and a word, not only a color.
 */
export function KpiChips({ trace }: { trace: Trace }) {
  const tasks = useResource(selectors.tasks);
  const approvals = useResource(selectors.approvals);
  const kpis = useMemo<Kpi[]>(() => {
    const scoped = tasks.data ? tasks.data.filter((t) => !trace.run || t.workflowRunId === trace.run) : null;
    const ids = scoped ? new Set(scoped.map((t) => t.id)) : null;
    const count = (s: string) => (scoped ? scoped.filter((t) => t.status === s).length : null);
    const pending = approvals.data && (!trace.run || ids)
      ? approvals.data.filter((a) => a.status === 'PENDING' && (!trace.run || (!!a.taskId && ids!.has(a.taskId)))).length : null;
    return [
      { key: 'running', label: tr('running'), icon: CircleDot, tone: 'run', value: count('RUNNING') },
      { key: 'blocked', label: tr('blocked'), icon: CircleSlash, tone: 'block', value: count('BLOCKED') },
      { key: 'approval', label: tr('awaiting approval'), icon: ShieldQuestion, tone: 'hold', value: pending, to: '/approvals' },
      { key: 'failed', label: tr('failed'), icon: CircleX, tone: 'fail', value: count('FAILED') },
    ];
  }, [tasks.data, approvals.data, trace.run]);
  const failed = tasks.status === 'error';
  return (
    <ul aria-label={tr('Key figures, {scope}', { scope: trace.run ? tr('this run') : tr('all work') })} className="flex flex-wrap items-center gap-1" data-testid="kpi-chips">
      {kpis.map((k) => {
        const body = (
          <>
            <k.icon aria-hidden className="size-3.5" color={TONE_COLOR[k.tone]} />
            <span className="text-[14px] font-semibold tabular-nums" data-value>{k.value ?? (failed ? '?' : '…')}</span>
            <span className="sr-only text-[12px] text-[var(--cr-muted)] 2xl:not-sr-only">{k.label}</span>
          </>
        );
        const cls = `flex h-8 items-center gap-1.5 rounded-lg border border-transparent px-2 ${k.value ? 'bg-[var(--cr-ink)]/[0.03]' : 'opacity-75'}`;
        const style = k.value ? { borderColor: `color-mix(in srgb, ${TONE_COLOR[k.tone]} 50%, transparent)` } : undefined;
        return (
          <li key={k.key} data-kpi={k.key}>
            {k.to ? <Link to={k.to} style={style} className={`${cls} transition-colors hover:bg-[var(--cr-ink)]/[0.07]`} title={tr('{n} awaiting approval: decide on the Approvals page', { n: k.value ?? '' })}>{body}</Link> : <span style={style} className={cls} title={`${k.value ?? ''} ${k.label}`}>{body}</span>}
          </li>
        );
      })}
    </ul>
  );
}
