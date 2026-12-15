// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import type { Deliverable } from '../../types/domain';
import { useAdapterQuery } from '../control/useQuery';
import { QueryView } from '../control/ui';
import { RichText } from './RichText';
import { tr } from '../../i18n';

/** The newest written version among a task's deliverables, or null when nothing was written. */
export function latestDeliverable(list: readonly Deliverable[]): (Deliverable & { version: number }) | null {
  const written = list.filter((d): d is Deliverable & { version: number } => d.version !== null);
  return written.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || b.version - a.version)[0] ?? null;
}

/**
 * One deliverable version, readable by a person: Markdown and JSON are laid out (RichText), with a
 * switch to the raw text. Nothing in the content is ever interpreted as markup.
 */
export function DeliverableReader({ id, version, name, testId = 'deliverable-reader', maxHeight = 'max-h-[420px]' }: {
  id: string; version: number; name: string; testId?: string; maxHeight?: string;
}) {
  const [raw, setRaw] = useState(false);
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
          <div tabIndex={0} className={`${maxHeight} overflow-auto rounded-md border border-border bg-surface-2 p-3.5`}>
            {raw
              ? <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-text">{c.text}</pre>
              : <RichText text={c.text} />}
          </div>
          {c.truncated && <p className="mt-1 text-xs text-warning">{tr('Only the beginning is shown: the runtime truncated this text.')}</p>}
        </div>
      )}
    </QueryView>
  );
}
