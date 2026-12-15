// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { AlertOctagon, CloudOff, Inbox, Lock, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { describeError } from '../../services/api/errors';
import { tr } from '../../i18n';

/** Skeleton placeholder. The label stays available to assistive technology. */
export function Loading({ label, rows = 4 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3 p-4">
      <span className="sr-only">{label ?? tr('Loading')}...</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden className="flex items-center gap-3">
          <div className="skeleton h-3" style={{ width: `${[38, 52, 30, 44, 36][i % 5]}%` }} />
          <div className="skeleton ml-auto h-3 w-16" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <span className="grid size-9 place-items-center rounded-lg border border-border bg-surface-2"><Inbox aria-hidden className="size-4 text-faint" /></span>
      <p className="mt-1 text-[13px] font-medium text-text">{title}</p>
      {children && <p className="max-w-md text-[13px] text-muted">{children}</p>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const info = describeError(error);
  const Icon = info.kind === 'unavailable' ? CloudOff : info.kind === 'auth' ? Lock : AlertOctagon;
  return (
    <div role="alert" className="flex items-start gap-3 p-4">
      <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${info.kind === 'unavailable' ? 'bg-surface-3 text-muted' : 'bg-danger/12 text-danger'}`}>
        <Icon aria-hidden className="size-4" />
      </span>
      <div className="min-w-0 space-y-1">
        <p className="text-[13px] font-semibold text-text">{info.title}</p>
        <p className="text-[13px] text-muted">{info.message}</p>
        {info.kind === 'unavailable' && (
          <p className="text-xs text-faint">{tr('No data is shown, because none was received. The CLI')} (<code className="font-mono">kelvyron</code>) {tr('remains fully functional.')}</p>
        )}
        {onRetry && (
          <button type="button" onClick={onRetry} className="mt-1.5 inline-flex h-7 items-center gap-1.5 rounded-md border border-border-strong bg-surface-2 px-2.5 text-xs font-medium text-text transition-colors hover:bg-surface-3">
            <RefreshCw aria-hidden className="size-3" /> {tr('Retry')}
          </button>
        )}
      </div>
    </div>
  );
}

export function UnavailableNotice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="note" className="rounded-lg border border-dashed border-border-strong p-3 text-[13px]">
      <p className="font-medium text-text">{title}</p>
      <div className="mt-1 text-muted">{children}</div>
    </div>
  );
}
