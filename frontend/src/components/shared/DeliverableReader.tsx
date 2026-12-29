// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Deliverable } from '../../types/domain';
import { useAdapterQuery } from '../control/useQuery';
import { QueryView } from '../control/ui';
import { RichText } from './RichText';
import { ExportDownloads } from './ExportDownloads';
import { tr } from '../../i18n';

/** The newest written version among a task's deliverables, or null when nothing was written. */
export function latestDeliverable(list: readonly Deliverable[]): (Deliverable & { version: number }) | null {
  const written = list.filter((d): d is Deliverable & { version: number } => d.version !== null);
  return written.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || b.version - a.version)[0] ?? null;
}

/**
 * One deliverable version, readable by a person: Markdown and JSON are laid out (RichText), with a
 * switch to the raw text. Nothing in the content is ever interpreted as markup. A text taller than
 * its box can be shown in full ("Show all"), so a long result is read in the page, not in a small
 * box that scrolls inside a scrolling panel.
 */
export function DeliverableReader({ id, version, name, testId = 'deliverable-reader', maxHeight = 'max-h-[420px]' }: {
  id: string; version: number; name: string; testId?: string; maxHeight?: string;
}) {
  const [raw, setRaw] = useState(false);
  const [full, setFull] = useState(false);
  const q = useAdapterQuery(`deliverable-content:${id}@${version}`, (a) => a.getDeliverableContent(id, version));
  return (
    <QueryView q={q} label={tr('Loading the text')}>
      {(c) => (
        <div data-testid={testId}>
          <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs text-faint">
            <span className="min-w-0 truncate">{tr('{name}, version {version}', { name, version })}</span>
            <button type="button" onClick={() => setRaw((v) => !v)} aria-pressed={raw}
              className="ml-auto rounded px-1.5 py-0.5 font-medium text-muted hover:bg-surface-3 hover:text-text">
              {raw ? tr('Formatted') : tr('Raw text')}
            </button>
          </div>
          <Clipped maxHeight={maxHeight} full={full} setFull={setFull}>
            {raw
              ? <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-text">{c.text}</pre>
              : <RichText text={c.text} />}
          </Clipped>
          {c.truncated && <p className="mt-1 text-xs text-warning">{tr('Only the beginning is shown: the runtime truncated this text.')}</p>}
          <ExportDownloads id={id} version={version} />
        </div>
      )}
    </QueryView>
  );
}

/** What a task was asked to write down: command outputs keep their lines, with the raw text at hand. */
export function ReportReader({ text, truncated }: { text: string; truncated: boolean }) {
  const [raw, setRaw] = useState(false);
  const [full, setFull] = useState(false);
  return (
    <div data-testid="task-report">
      <div className="mb-1.5 flex text-xs">
        <button type="button" onClick={() => setRaw((v) => !v)} aria-pressed={raw}
          className="ml-auto rounded px-1.5 py-0.5 font-medium text-muted hover:bg-surface-3 hover:text-text">
          {raw ? tr('Formatted') : tr('Raw text')}
        </button>
      </div>
      <Clipped maxHeight="max-h-[420px]" full={full} setFull={setFull}>
        {raw ? <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-text">{text}</pre> : <RichText text={text} keepLines />}
      </Clipped>
      {truncated && <p className="mt-1 text-xs text-warning">{tr('Only the beginning is shown: the runtime truncated this text.')}</p>}
    </div>
  );
}

/** The text box: capped at `maxHeight`, with "Show all" / "Show less" when the text is taller. */
function Clipped({ maxHeight, full, setFull, children }: { maxHeight: string; full: boolean; setFull: (v: boolean) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [taller, setTaller] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const check = () => { if (!full) setTaller(el.scrollHeight > el.clientHeight + 4); };
    check();
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [full, children]);
  return (
    <>
      <div ref={box} tabIndex={0} className={`${full ? '' : maxHeight} overflow-auto rounded-md border border-border bg-surface-2 p-3.5`}>{children}</div>
      {(taller || full) && (
        <button type="button" onClick={() => setFull(!full)} aria-expanded={full} data-testid="deliverable-full"
          className="mt-1.5 rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-surface-3">
          {full ? tr('Show less') : tr('Show all')}
        </button>
      )}
    </>
  );
}
