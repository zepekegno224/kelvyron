// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import type { ExecutionLog } from '../../types/control';
import { tr } from '../../i18n';

const WINDOW = 200;
const STREAM_TONE = { stdout: 'text-text', stderr: 'text-danger', system: 'text-info' } as const;

/**
 * Mission output as plain text lines (React text nodes, never HTML). Only the last 200 lines are
 * rendered at first; earlier lines are revealed on request, so a long log cannot freeze the page.
 */
export function LogView({ log }: { log: ExecutionLog }) {
  const [shown, setShown] = useState(WINDOW);
  const lines = log.lines.slice(Math.max(0, log.lines.length - shown));
  const hidden = log.lines.length - lines.length;
  if (!log.lines.length) return <p className="p-3 text-[13px] text-muted">{tr('The mission has not written anything yet.')}</p>;
  return (
    <div>
      {(hidden > 0 || log.truncated) && (
        <p className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted">
          {log.truncated && <span className="text-warning">{tr('The runtime kept only the most recent lines.')}</span>}
          {hidden > 0 && <button type="button" className="text-primary underline" onClick={() => setShown((s) => s + WINDOW)}>{tr('Show {n} earlier lines ({hidden} hidden)', { n: Math.min(WINDOW, hidden), hidden })}</button>}
        </p>
      )}
      <ol aria-label={tr('Log of mission {id}', { id: log.missionId })} className="max-h-[340px] overflow-auto bg-bg/60 py-1.5 font-mono text-[11.5px] leading-[1.6]" tabIndex={0}>
        {lines.map((l) => (
          <li key={l.seq} className="grid grid-cols-[72px_52px_1fr] gap-2 px-3">
            <time dateTime={l.at} className="whitespace-nowrap text-faint tabular-nums">{new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</time>
            <span className={`${STREAM_TONE[l.stream]} opacity-80`}>{l.stream}</span>
            <span className={`whitespace-pre-wrap break-words ${l.level === 'error' || l.level === 'critical' ? 'text-danger' : l.level === 'warning' ? 'text-warning' : 'text-text'}`}>{l.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
