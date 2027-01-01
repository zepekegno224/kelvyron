// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Eye, Undo2 } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import type { PersonReviewWhy, ReadFile, TaskDetail, TaskReviewResult } from '../../types/domain';
import { ApiResponseError, describeError } from '../../services/api/errors';
import { dateTime } from '../../utils/format';
import { visibleText } from '../../utils/visible';
import { Mono } from '../shared/Card';
import { FileChanges } from './FileChanges';
import { useAdapterQuery } from '../control/useQuery';
import { N_, tr } from '../../i18n';
import { runtimeText } from '../../i18n/runtime';

const WHY: Record<PersonReviewWhy, string> = {
  SENSITIVE: N_('This work changed files that other tools run or obey, such as scripts or the settings of an editor or an agent. Read them before you accept: KELVYRON always asks a person for these, whatever the checks say.'),
  SENT_BACK: N_('You sent this work back and it was done again. Check that it does what you asked.'),
  POLICY: N_('This task asks for a person before it is finished.'),
  UNDECIDED: N_('The checks could not settle whether this result is right.'),
};

/** What the signed-in person may do here: accept needs a passkey session and a runtime that takes it. */
export function useTaskReview(): { accept: boolean; sendBack: boolean; read: boolean } {
  const { adapter } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const human = adapter.mode === 'live' && session.status === 'success' && session.data.kind === 'human';
  return { sendBack: human, read: human, accept: human && status.status === 'success' && status.data.capabilities.taskReview === true };
}

function Outcome({ r }: { r: TaskReviewResult }) {
  if (r.status !== 'SENT_BACK') return <>{tr('Result accepted.')} {r.workflowResumed ? tr('The work goes on.') : ''}</>;
  if (r.workflowResumed || r.started?.status === 'RUNNING') return <>{tr('Sent back. The agent does the work again with your comment, then the result comes back to you.')}</>;
  if (r.started?.approvalId) return <>{tr('Sent back. Starting it again needs an approval.')} <Link className="text-primary hover:underline" to={`/approvals?id=${encodeURIComponent(r.started.approvalId)}`}>{tr('Open the approval')}</Link></>;
  return <>{tr('Sent back with your comment. The work is not started yet: start it from its page.')}</>;
}

/**
 * The review of a task that waits for a person: why, what changed in the files to read first, what was
 * already asked, then accept (confirmed with the passkey over the result and the files read here) or send back with a comment the
 * agent receives. What the page cannot do is said, with the command.
 */
export function TaskReviewPanel({ detail, title = null }: { detail: TaskDetail; title?: string | null }) {
  const { adapter, refresh } = useRuntime();
  const may = useTaskReview();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'accept' | 'back' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TaskReviewResult | null>(null);
  const review = detail.personReview ?? null;
  const id = detail.task.id;
  // The files opened here, for this result only: another result, or a file that changed, is read again.
  const [round, setRound] = useState(0);
  const from = `${review?.resultSha256 ?? ''}:${round}`;
  const [read, setRead] = useState<{ from: string; files: ReadFile[] }>({ from, files: [] });
  const files = read.from === from ? read.files : [];
  const onRead = useCallback((f: ReadFile) => setRead((r) => ({ from, files: [...(r.from === from ? r.files : []).filter((x) => x.list !== f.list || x.index !== f.index), f] })), [from]);
  const onStale = useCallback(() => { setError(tr('The result changed since this page read it. Nothing was sent; read it again.')); refresh(); }, [refresh]);
  if (!review) return result ? <p role="status" data-testid="task-review-done" className="rounded-md border border-border bg-surface-2 p-3 text-[13px]"><Outcome r={result} /></p> : null;

  const act = async (kind: 'accept' | 'back', run: () => Promise<TaskReviewResult>) => {
    setBusy(kind); setError(null); setResult(null);
    try { setResult(await run()); setText(''); refresh(); } catch (e) {
      const info = describeError(e);
      const moved = e instanceof ApiResponseError && e.code === 'FILE_CHANGED';
      if (moved) setRound((n) => n + 1);
      setError(moved ? tr('A file changed since you read it here. Nothing was accepted; it is shown again as it is now.') : e instanceof ApiResponseError && (e.code === 'BINDING_CHANGED' || e.code === 'NOT_IN_REVIEW') ? tr('The result changed since this page read it. Nothing was sent; read it again.') : `${info.title}: ${info.message}`);
      refresh();
    } finally { setBusy(null); }
  };
  const accept = () => act('accept', async () => adapter.confirmTaskAccept(await adapter.prepareTaskAccept(id, { resultSha256: review.resultSha256, read: files }, '')));
  const back = () => act('back', () => adapter.sendTaskBack(id, review.resultSha256, text));
  const field = `send-back-${id}`;
  const failed = review.failedChecks.length > 0;
  const unread = review.sensitive.total - files.filter((f) => f.list === 'sensitive').length;
  const btn = 'flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-40';
  return (
    <section aria-label={title ?? tr('Your review')} data-testid="task-review" data-why={review.why} className="space-y-3 rounded-md border border-warning/50 bg-warning/[0.06] p-3 text-[13px]">
      <div>
        <p className="flex items-center gap-2 font-semibold"><Eye aria-hidden className="size-4 shrink-0 text-warning" />{title ?? tr('Your review')}</p>
        <p className="mt-1">{tr(WHY[review.why])}</p>
      </div>
      {detail.resultSummary && (
        <div>
          <p className="font-medium">{tr('What the agent says it did')}</p>
          <p className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words pl-4 text-text/85">{detail.resultSummary}</p>
        </div>
      )}
      <FileChanges key={`s:${from}`} taskId={id} review={review} list="sensitive" title={tr('To read before accepting')} startOpen mayRead={may.read} onRead={onRead} onStale={onStale} />
      <FileChanges key={`c:${from}`} taskId={id} review={review} list="changed" title={tr('Everything the last run changed')} startOpen={false} mayRead={may.read} onRead={onRead} onStale={onStale} />
      {(review.sensitive.total > 0 || review.changed.total > 0) && <p className="text-xs text-muted">{may.read
        ? tr('Each file is compared with the last version saved in git: what was already changed before this task, and not saved yet, is shown too.')
        : tr('Sign in to read what changed in these files, or open them in the project folder.')}</p>}
      {review.sentBack.length > 0 && (
        <div>
          <p className="font-medium">{tr('What you already asked')}</p>
          <ol aria-label={tr('What you already asked')} className="mt-1 space-y-1 pl-4">
            {review.sentBack.map((b) => <li key={b.round}><span className="whitespace-pre-wrap break-words">{b.text}</span>{b.at && <span className="ml-1 text-xs text-muted">({dateTime(b.at)})</span>}</li>)}
          </ol>
        </div>
      )}
      {failed && <p>{tr('Mandatory checks failed: {checks}. Send the work back, or accept a documented exception in a terminal:', { checks: review.failedChecks.join(', ') })} <Mono>{`kelvyron task review ${visibleText(id)} --exception --note "..."`}</Mono></p>}
      {may.accept && !failed && (
        <div>
          <button type="button" onClick={() => void accept()} disabled={busy !== null} className={`${btn} bg-primary-strong text-on-primary`}>
            <Check aria-hidden className="size-3.5" />{busy === 'accept' ? tr('Waiting for the passkey...') : tr('Accept this result')}
          </button>
          {unread > 0 && <p className="mt-1 text-xs text-warning">{tr('Files to read that you have not opened: {n}.', { n: unread })}</p>}
          <p className="mt-1 text-xs text-muted">{tr('Confirmed with your passkey.')}</p>
        </div>
      )}
      {may.sendBack && !review.cannotSendBack && (
        <div className="space-y-1.5">
          <label htmlFor={field} className="block font-medium">{tr('Or say what to change')}</label>
          <textarea id={field} value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={4000} disabled={busy !== null}
            className="block w-full rounded-md border border-border-strong bg-surface px-2 py-1.5 text-[13px] text-text" />
          <button type="button" onClick={() => void back()} disabled={busy !== null || text.trim().length < 3} className={`${btn} border border-border-strong bg-surface-2 hover:bg-surface-3`}>
            <Undo2 aria-hidden className="size-3.5" />{busy === 'back' ? tr('Sending...') : tr('Send back with this comment')}
          </button>
          <p className="text-xs text-muted">{tr('The agent receives your comment and does the work again. The new result comes back to you.')}</p>
        </div>
      )}
      {review.cannotSendBack && <p className="text-muted">{runtimeText(review.cannotSendBack)}</p>}
      {!may.accept && !failed && (
        <p className="text-xs text-muted">{adapter.mode !== 'live' ? tr('Demo mode: nothing is reviewed.') : may.sendBack ? tr('This runtime takes the acceptance of a result in a terminal only:') : tr('Sign in to review this result, or in a terminal:')}
          {adapter.mode === 'live' && <> <Mono>{`kelvyron task review ${visibleText(id)} --accept`}</Mono></>}</p>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {result && <p role="status"><Outcome r={result} /></p>}
    </section>
  );
}

/** The same panel where only the id of the task is known. */
export function TaskReviewById({ taskId, title = null }: { taskId: string; title?: string | null }) {
  const q = useAdapterQuery(`task-review:${taskId}`, (a) => a.getTask(taskId));
  return q.status === 'success' ? <TaskReviewPanel detail={q.data} title={title} /> : null;
}
