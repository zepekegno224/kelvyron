// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Link } from 'react-router-dom';
import type { AttentionWorkItem } from '../../types/domain';
import { WORK_KIND_LABEL, workHref } from '../../utils/attention';
import { dateTime, relativeTime } from '../../utils/format';
import { tr } from '../../i18n';
import { RetryTaskButton } from '../tasks/RetryTask';

const EDGE: Record<AttentionWorkItem['kind'], string> = {
  stalled: 'border-danger', question: 'border-primary', failed: 'border-danger', paused: 'border-warning', 'stale-approval': 'border-warning', review: 'border-border-strong', 'retry-scheduled': 'border-border',
};
const LINK = 'font-medium text-primary underline underline-offset-2 hover:no-underline';
const usd = (v: number) => `$${v < 10 ? v.toFixed(2) : v.toFixed(0)}`;

/**
 * Work waiting for a person besides approvals (GET /attention "work"), or the retries KELVYRON
 * scheduled: what it is, why, since when, where to handle it and the equivalent terminal command.
 * With `actions`, a failed task has its Retry button (inside the runtime provider).
 */
export function WorkItemList({ items, label, actions = false }: { items: AttentionWorkItem[]; label: string; actions?: boolean }) {
  return (
    <ol aria-label={label} className="space-y-4">
      {items.map((w) => {
        const href = workHref(w);
        return (
          <li key={`${w.kind}:${w.taskId ?? w.runId ?? w.reason}`} data-kind={w.kind} className={`border-l-[3px] pl-4 ${EDGE[w.kind]}`}>
            <p>
              <strong className="font-semibold">{tr(WORK_KIND_LABEL[w.kind])}:</strong>{' '}
              {href ? <Link to={href} className={LINK}>{w.title ?? w.taskId ?? w.runId ?? tr('open')}</Link> : <span>{w.title ?? tr('untitled')}</span>}
            </p>
            <p className="mt-0.5 text-[14.5px] text-muted">{w.reason}</p>
            <p className="mt-0.5 flex flex-wrap gap-x-3 text-[13px] text-faint">
              {w.kind === 'retry-scheduled' && w.until && <span title={dateTime(w.until)}>{tr('Next attempt {time}', { time: relativeTime(w.until) })}</span>}
              {w.kind !== 'retry-scheduled' && w.since && <span title={dateTime(w.since)}>{tr('Since {time}', { time: relativeTime(w.since).replace(/^(in|dans) /, '') })}</span>}
              {w.runSpentUsd !== null && <span>{tr('Run spend {amount}', { amount: usd(w.runSpentUsd) })}</span>}
              {w.command && <code className="break-all font-mono text-[12px]">{w.command}</code>}
            </p>
            {actions && w.kind === 'failed' && w.taskId && <div className="mt-2 print:hidden"><RetryTaskButton taskId={w.taskId} /></div>}
          </li>
        );
      })}
    </ol>
  );
}
