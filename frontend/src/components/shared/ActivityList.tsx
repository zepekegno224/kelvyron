// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { ShieldAlert } from 'lucide-react';
import type { ActivityEvent } from '../../types/domain';
import { dateTime, relativeTime } from '../../utils/format';
import { StatusBadge } from './StatusBadge';
import { tr } from '../../i18n';

const DOT: Record<string, string> = { info: 'bg-faint', warning: 'bg-warning', error: 'bg-danger', critical: 'bg-danger' };

/** Event timeline. Messages are rendered as plain text (backend and agent content is untrusted). */
export function ActivityList({ events, compact = false }: { events: ActivityEvent[]; compact?: boolean }) {
  return (
    <ol className="divide-y divide-border">
      {events.map((e) => (
        <li key={e.id} data-security-critical={e.securityCritical} className={`relative flex gap-3 px-4 py-3 ${e.securityCritical ? 'bg-warning/[0.04]' : ''}`}>
          {e.securityCritical && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-warning" />}
          <span aria-hidden className={`mt-[7px] size-1.5 shrink-0 rounded-full ${DOT[e.severity] ?? 'bg-faint'}`} />
          <div className="min-w-0 flex-1">
            <p className="break-words text-[13px] leading-snug">{e.message}</p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-faint">
              <span className="font-mono text-[11.5px]">{e.type}</span>
              {!compact && e.subject && <span className="font-mono text-[11.5px]">{e.subject}</span>}
              <time dateTime={e.at} title={dateTime(e.at)} className="tabular-nums">{relativeTime(e.at)}</time>
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            {e.severity === 'info'
              ? <span className="sr-only">{tr('Severity: info')}</span>
              : <StatusBadge status={e.severity} label={tr(e.severity.charAt(0).toUpperCase() + e.severity.slice(1))} />}
            {e.securityCritical && <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warning"><ShieldAlert aria-hidden className="size-3" />{tr('Security')}</span>}
          </div>
        </li>
      ))}
    </ol>
  );
}
