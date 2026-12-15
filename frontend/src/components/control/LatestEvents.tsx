// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { History } from 'lucide-react';
import { selectors, useResource } from '../../hooks/useResource';
import { dateTime, relativeTime } from '../../utils/format';
import { useShowMore } from './ui';
import type { Trace } from './trace';
import { tr } from '../../i18n';

const MAX = 12;
const DOT: Record<string, string> = { error: 'bg-danger', critical: 'bg-danger', warning: 'bg-warning' };

/**
 * Live event ticker of the control room: the newest event of the current scope (selected task,
 * else selected run and its tasks, else everything) in one line, and a "Latest events" button that
 * opens the list upwards (5, then more up to 12). Closed by default; Escape or a click outside
 * closes it. Messages are plain text. The ticker line is not a live region (it would chatter).
 */
export function LatestEvents({ trace }: { trace: Trace }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const activity = useResource(selectors.activity);
  const tasks = useResource(selectors.tasks);
  const events = useMemo(() => {
    let keep: (s: string | null) => boolean = () => true;
    if (trace.task) keep = (s) => s === trace.task;
    else if (trace.run) {
      const ids = new Set((tasks.data ?? []).filter((t) => t.workflowRunId === trace.run).map((t) => t.id));
      keep = (s) => s === trace.run || (!!s && ids.has(s));
    }
    return (activity.data ?? []).filter((e) => keep(e.subject)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX);
  }, [activity.data, tasks.data, trace.task, trace.run]);
  const [shown, more] = useShowMore(events, 5, tr('more events'));
  const scope = trace.task ? tr('this task') : trace.run ? tr('this run') : tr('all work');

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey, true); };
  }, [open]);

  return (
    <div ref={box} className="cr-hud pointer-events-auto relative flex h-10 min-w-0 max-w-full items-center gap-2 pl-1 pr-3" data-testid="event-ticker">
      <button type="button" aria-expanded={open} aria-controls="cc-events" onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-[var(--cr-muted)] hover:bg-[var(--cr-ink)]/5 hover:text-[var(--cr-text)]">
        <History aria-hidden className="size-4" />{tr('Latest events')}
      </button>
      <p className="min-w-0 truncate text-[12.5px] text-[var(--cr-text)]" data-testid="ticker-line">
        {activity.status === 'success' ? (events[0] ? <><span aria-hidden className={`mr-1.5 inline-block size-1.5 rounded-full align-middle ${DOT[events[0].severity] ?? 'bg-[var(--cr-accent)]'}`} />{events[0].message} <time dateTime={events[0].at} className="text-[var(--cr-muted)]">{relativeTime(events[0].at)}</time></> : <span className="text-[var(--cr-muted)]">{tr('No recorded event for {scope}.', { scope })}</span>)
          : activity.status === 'error' ? <span className="text-[var(--cr-muted)]">{tr('Events unavailable.')}</span> : <span className="text-[var(--cr-muted)]">{tr('Reading events...')}</span>}
      </p>
      {open && (
        <section id="cc-events" aria-labelledby="cc-events-h" className="anim-pop absolute bottom-full left-0 z-30 mb-2 w-[min(360px,90vw)] rounded-lg bg-surface p-4 shadow-[var(--shadow-pop)]">
          <h2 id="cc-events-h" className="mb-3 text-[13px] font-semibold">{tr('Latest events, {scope}', { scope })}</h2>
          {activity.status === 'loading' && <p className="text-[13px] text-muted">{tr('Loading events...')}</p>}
          {activity.status === 'error' && <p className="text-[13px] text-muted">{tr('The runtime did not return its event timeline. Nothing is shown in its place.')}</p>}
          {activity.status === 'success' && (events.length === 0 ? <p className="text-[13px] text-muted">{tr('No recorded event for {scope}.', { scope })}</p> : (
            <>
              <ol aria-label={tr('Latest events, newest first')} className="space-y-3">
                {shown.map((e) => (
                  <li key={e.id} className="grid grid-cols-[8px_1fr] gap-x-3">
                    <span aria-hidden className={`mt-1.5 size-2 rounded-full ${DOT[e.severity] ?? (e.securityCritical ? 'bg-warning' : 'bg-border-strong')}`} />
                    <div className="min-w-0">
                      <p className="text-[13px]">{e.message}</p>
                      <time dateTime={e.at} title={dateTime(e.at)} className="text-xs tabular-nums text-muted">{relativeTime(e.at)}</time>
                    </div>
                  </li>
                ))}
              </ol>
              {more}
            </>
          ))}
          <p className="mt-3"><Link to="/activity" className="text-xs text-primary underline-offset-2 hover:underline">{tr('Full timeline in Activity')}</Link></p>
        </section>
      )}
    </div>
  );
}
