// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import type { ChangedLine, FileChange, PersonReview, ReadFile, ReviewFileRef } from '../../types/domain';
import { ApiResponseError, describeError } from '../../services/api/errors';
import { N_, tr } from '../../i18n';

/** Opened without a click: what has to be read first, within reason. */
const OPEN_FIRST = 5;

const NO_TEXT: Partial<Record<FileChange['content'], string>> = {
  SECRET: N_('This kind of file often holds passwords or keys: its content is not shown here. Open it in the project folder.'),
  TOO_LARGE: N_('This file is too large to be shown here. Open it in the project folder.'),
  BINARY: N_('This file is not text. Open it in the project folder.'),
  UNREADABLE: N_('KELVYRON could not read this file safely. Look at it in the project folder.'),
  NOTE: N_('This is a remark of KELVYRON, not a file: some changes are not in this list.'),
};

/** What there is to know about the file besides its lines. */
function notes(c: FileChange): string[] {
  const plain = NO_TEXT[c.content];
  if (c.content === 'NOTE') return [tr(plain!)];
  const out: string[] = [];
  if (!c.after) out.push(c.before ? tr('This file was deleted.') : tr('KELVYRON does not find this file in the folder, nor in the last saved version.'));
  else if (c.base === 'NEW') out.push(tr('New: the last version saved in git does not have it.'));
  else if (c.base !== 'GIT') out.push(tr('There is no earlier version to compare with: the file is shown as it is now.'));
  if (c.after?.kind === 'LINK') out.push(tr('It is a link to {target}. KELVYRON does not follow it.', { target: c.after.target ?? '?' }));
  if (c.after?.kind === 'FOLDER') out.push(tr('It is a folder.'));
  if (c.after?.kind === 'SPECIAL' && c.content !== 'UNREADABLE') out.push(tr('It is not an ordinary file: KELVYRON does not read it.'));
  const was = c.before?.executable === true; const is = c.after?.executable === true;
  if (is && !was && c.base !== 'NO_GIT' && c.base !== 'UNKNOWN') out.push(tr('It can now be run as a program.'));
  if (was && !is && c.after) out.push(tr('It can no longer be run as a program.'));
  if (plain) out.push(tr(plain));
  if (c.lastBreak) out.push(tr('The line break at the end of the file came or went.'));
  if (c.content === 'TEXT' && c.base === 'GIT' && c.after?.kind === 'FILE' && !c.hunks.length && !c.lastBreak && was === is) out.push(tr('Same content as the last saved version.'));
  if (c.masked) out.push(tr('Hidden values: {n}. Known forms of passwords and keys are never shown; open the file to check them.', { n: c.masked }));
  if (c.notShown) out.push(tr('Lines not shown here: {n}. Open the file in the project folder to read them.', { n: c.notShown }));
  return out;
}

function Text({ line }: { line: ChangedLine }) {
  return (
    <>
      {line.text.split(/(\[REDACTED:[A-Z_]+\])/).map((part, i) => (i % 2 ? <mark key={i} className="rounded-sm bg-warning/25 px-1 text-text">{tr('hidden')}</mark> : part))}
      {line.cut > 0 && <span className="text-warning"> ({tr('{n} more characters', { n: line.cut })})</span>}
    </>
  );
}

const LOOK = { '+': 'bg-success/15', '-': 'bg-danger/15', ' ': '' } as const;
function Lines({ change, name }: { change: FileChange; name: string }) {
  return (
    <div role="region" aria-label={tr('Content of {file}', { file: name })} tabIndex={0} className="max-h-96 overflow-auto rounded-md border border-border bg-surface font-mono text-[12px] leading-5">
      <table className="w-full border-collapse">
        <tbody>
          {change.hunks.map((h, i) => h.lines.map((l, j) => (
            <tr key={`${i}-${j}`} data-op={l.op} className={`${LOOK[l.op]} ${i > 0 && j === 0 ? 'border-t-2 border-border-strong' : ''}`}>
              <td className="w-px select-none px-1.5 text-right align-top text-faint">{l.before ?? ''}</td>
              <td className="w-px select-none px-1.5 text-right align-top text-faint">{l.after ?? ''}</td>
              <td className="w-px select-none px-1 align-top font-semibold">{l.op === '+' ? <><span aria-hidden>+</span><span className="sr-only">{tr('added')}</span></> : l.op === '-' ? <><span aria-hidden>-</span><span className="sr-only">{tr('removed')}</span></> : null}</td>
              <td className="whitespace-pre-wrap break-all pr-2 align-top [tab-size:4]"><Text line={l} /></td>
            </tr>
          )))}
        </tbody>
      </table>
    </div>
  );
}

function Row({ taskId, resultSha256, place, name, startOpen, onRead, onStale }: { taskId: string; resultSha256: string; place: ReviewFileRef; name: string; startOpen: boolean; onRead: (f: ReadFile) => void; onStale: () => void }) {
  const { adapter } = useRuntime();
  const [open, setOpen] = useState(startOpen);
  const [change, setChange] = useState<FileChange | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { list, index } = place;
  const wanted = open && !change;
  useEffect(() => {
    if (!wanted) return undefined;
    let here = true;
    setError(null);
    adapter.readTaskChange(taskId, resultSha256, { list, index }).then((c) => {
      if (!here) return;
      setChange(c); onRead({ list, index, sha256: c.sha256 });
    }, (e: unknown) => {
      if (!here) return;
      if (e instanceof ApiResponseError && (e.code === 'BINDING_CHANGED' || e.code === 'NOT_IN_REVIEW')) { onStale(); return; }
      const info = describeError(e); setError(`${info.title}: ${info.message}`);
    });
    return () => { here = false; };
  }, [adapter, wanted, attempt, taskId, resultSha256, list, index, onRead, onStale]);
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-start gap-1 rounded px-1 py-0.5 text-left hover:bg-surface-2">
        <ChevronRight aria-hidden className={`mt-0.5 size-3.5 shrink-0 transition ${open ? 'rotate-90' : ''}`} />
        <span className="min-w-0 break-all font-mono text-[12px]">{name}</span>
        {change && (change.added > 0 || change.removed > 0) && <span className="ml-auto shrink-0 pl-2 text-xs"><span className="text-success">+{change.added}</span> <span className="text-danger">-{change.removed}</span></span>}
      </button>
      {open && (
        <div className="mb-2 mt-1 space-y-1.5 pl-5">
          {!change && !error && <p className="text-xs text-muted">{tr('Reading the file...')}</p>}
          {error && <p role="alert" className="text-xs text-danger">{error} <button type="button" onClick={() => setAttempt(attempt + 1)} className="font-medium underline underline-offset-2">{tr('Try again')}</button></p>}
          {change && notes(change).map((n) => <p key={n} className="break-words text-xs">{n}</p>)}
          {change && change.hunks.length > 0 && <Lines change={change} name={name} />}
        </div>
      )}
    </li>
  );
}

/** The changed files of a review; each one opens on what changed in it, when the person may read it. */
export function FileChanges({ taskId, review, list, title, startOpen, mayRead, onRead, onStale }: { taskId: string; review: PersonReview; list: ReviewFileRef['list']; title: string; startOpen: boolean; mayRead: boolean; onRead: (f: ReadFile) => void; onStale: () => void }) {
  const { files, total } = review[list];
  if (!total) return null;
  return (
    <details open={startOpen}>
      <summary className="cursor-pointer text-[13px] font-medium">{title} ({total})</summary>
      <ul aria-label={title} className={`mt-1 space-y-0.5 ${mayRead ? '' : 'max-h-56 overflow-auto pl-4'}`}>
        {files.map((f, index) => (mayRead
          ? <Row key={`${index}:${f}`} taskId={taskId} resultSha256={review.resultSha256} place={{ list, index }} name={f} startOpen={startOpen && index < OPEN_FIRST} onRead={onRead} onStale={onStale} />
          : <li key={`${index}:${f}`} className="break-all font-mono text-[12px]">{f}</li>))}
        {total > files.length && <li className="text-xs text-muted">{tr('and {n} more', { n: total - files.length })}</li>}
      </ul>
    </details>
  );
}
