// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Circle, Gavel, Hand, MessageSquare, XCircle } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import type { CriterionStatus, Page, TaskDetail, TaskHistoryItem, TaskRef } from '../../types/domain';
import { explainTask } from '../../utils/taskGraph';
import { dateTime, dueInfo, humanize, relativeTime, statusWord } from '../../utils/format';
import { describeError } from '../../services/api/errors';
import { StatusBadge } from '../shared/StatusBadge';
import { Mono } from '../shared/Card';
import { StatusIcon } from './TicketList';
import { ticketKey } from './ticket';
import { visibleText } from '../../utils/visible';
import { TaskRunControl } from './TaskRun';
import { DeliverableReader, latestDeliverable, ReportReader } from '../shared/DeliverableReader';
import { TaskReviewPanel, useTaskReview } from './TaskReviewPanel';
import { ReviewFindings, ReviewVerdict } from './ReviewOutcome';
import { N_, tr, trn } from '../../i18n';
import { runtimeText } from '../../i18n/runtime';

const LINK = 'text-primary hover:underline';
// Only shown when connected to an older runtime that still reports these gaps. English (N_), shown with tr().
const NOT_TRACKED: Record<string, string> = {
  deadline: N_('Deadlines are not tracked by this runtime version (only a per-attempt timeout).'),
  comments: N_('Comments are not tracked by this runtime version. Decisions are recorded as approvals and reviews, listed here.'),
  acceptanceCriteriaStatus: N_('Whether each acceptance criterion is met is not tracked by this runtime version.'),
};

const CRITERION: Record<CriterionStatus['status'], { label: string; icon: ReactNode }> = {
  MET: { label: N_('Met'), icon: <CheckCircle2 aria-hidden className="size-3.5 shrink-0 text-success" /> },
  NOT_MET: { label: N_('Not met'), icon: <XCircle aria-hidden className="size-3.5 shrink-0 text-danger" /> },
  PENDING: { label: N_('Not checked'), icon: <Circle aria-hidden className="size-3.5 shrink-0 text-faint" /> },
};

// A mark set by a person or an agent ("pending" included), else what the result of the task says.
const isMarked = (c: CriterionStatus) => c.status !== 'PENDING' || Boolean(c.by);
const shownStatus = (c: CriterionStatus): CriterionStatus['status'] => (isMarked(c) ? c.status : c.outcome === 'MET' || c.outcome === 'NOT_MET' ? c.outcome : 'PENDING');

function Block({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="mb-2 text-xs font-semibold uppercase tracking-[0.04em] text-faint">{title}</h3>
      {children}
    </section>
  );
}

/**
 * What the task is about: its objective (the description), what it must produce and which files it
 * may touch. Shown first wherever a task is opened, before run controls and history.
 */
export function TaskDescription({ objective, expectedOutputs, files = [] }: { objective: string; expectedOutputs: string[]; files?: string[] }) {
  return (
    <section aria-labelledby="desc-h" data-testid="task-description" className="space-y-3">
      <h3 id="desc-h" className="text-xs font-semibold uppercase tracking-[0.04em] text-faint">{tr('Description')}</h3>
      <p className="whitespace-pre-line text-[14px] leading-relaxed text-text">{objective || tr('No description recorded.')}</p>
      {expectedOutputs.length > 0 && (
        <div>
          <p className="mb-1 text-xs text-muted">{tr('Must produce')}</p>
          <ul className="list-disc space-y-0.5 pl-5 text-[13.5px]">{expectedOutputs.map((o) => <li key={o}>{o}</li>)}</ul>
        </div>
      )}
      {files.length > 0 && (
        <div>
          <p className="mb-1 text-xs text-muted">{tr('Files it may change')}</p>
          <ul className="flex flex-wrap gap-1.5">{files.map((f) => <li key={f} className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11.5px]">{f}</li>)}</ul>
        </div>
      )}
    </section>
  );
}

function RefRow({ r, onSelect }: { r: TaskRef; onSelect: (id: string) => void }) {
  return (
    // The key stays on one line and the title wraps after it, so a narrow panel shows the whole title.
    <li className="flex items-start gap-2 py-0.5 text-[13px]">
      <span className="mt-[3px] shrink-0">{r.status ? <StatusIcon status={r.status} className="size-3.5" /> : <AlertTriangle aria-hidden className="size-3.5 text-danger" />}</span>
      <span className="min-w-0 flex-1 break-words">
        <span className="mr-2 whitespace-nowrap font-mono text-[11px] text-faint">{ticketKey(r.id)}</span>
        {r.missing ? <span className="text-danger">{tr('missing task {id}', { id: r.id })}</span>
          : <button type="button" onClick={() => onSelect(r.id)} className={`text-left ${LINK}`}>{r.title}</button>}
      </span>
      {r.status && <span className="shrink-0 text-xs text-muted">{tr(humanize(r.status))}</span>}
    </li>
  );
}

/**
 * Loads GET /tasks/{id} for the ticket drawer. Refreshes on every runtime event without blanking the
 * drawer (a run reports progress often), and polls every 5 s while a run is under way and the event
 * stream is not open, so the live run panel keeps moving.
 */
function useTaskDetail(id: string) {
  const { adapter, revision, connection } = useRuntime();
  const [state, setState] = useState<{ id?: string; detail?: TaskDetail; error?: unknown }>({});
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let off = false;
    setState((prev) => (prev.id === id ? prev : { id }));
    adapter.getTask(id).then((detail) => !off && setState({ id, detail }), (error: unknown) => !off && setState((prev) => (prev.id === id && prev.detail ? prev : { id, error })));
    return () => { off = true; };
  }, [adapter, id, revision, tick]);
  const running = state.id === id && Boolean(state.detail && (state.detail.task.status === 'RUNNING' || state.detail.executions.some((x) => x.status === 'RUNNING')));
  useEffect(() => {
    if (!running || connection === 'open') return undefined;
    const t = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [running, connection]);
  return state.id === id ? state : {};
}

function History({ id }: { id: string }) {
  const { adapter, revision } = useRuntime();
  const [items, setItems] = useState<TaskHistoryItem[]>([]);
  const [page, setPage] = useState<Page<TaskHistoryItem> | null>(null);
  const [error, setError] = useState<unknown>();
  const load = useCallback(async (cursor: string | null) => {
    try {
      const p = await adapter.pageTaskHistory(id, { limit: 20, cursor });
      setItems((prev) => (cursor ? [...prev, ...p.items] : p.items)); setPage(p); setError(undefined);
    } catch (e) { setError(e); }
  }, [adapter, id]);
  useEffect(() => { setItems([]); setPage(null); void load(null); }, [load, revision]);
  if (error && !page) return <p className="text-[13px] text-muted">{tr('The change history could not be read: {error}', { error: describeError(error).message })}</p>;
  if (!page) return <p className="text-[13px] text-muted">{tr('Reading the change history...')}</p>;
  if (!items.length) return <p className="text-[13px] text-muted">{tr('No change recorded.')}</p>;
  return (
    <>
      <ol aria-label={tr('Change history')} className="space-y-2 border-l border-border pl-4">
        {items.map((h) => (
          <li key={h.id} className="text-[13px]">
            {h.kind === 'comment'
              ? <p className="whitespace-pre-line break-words"><span className="font-medium">{h.by}</span> {h.type === 'decision' ? tr('recorded a decision') : tr('commented')}: <span className="text-muted">{h.message}</span></p>
              : h.kind === 'transition'
              ? <p><span className="font-medium">{h.by}</span> {h.from ? <>{tr('moved it from {from} to', { from: tr(humanize(h.from)) })}</> : <>{tr('created it as')}</>} <span className="font-medium">{h.to ? tr(humanize(h.to)) : tr('unknown')}</span>{h.reason && <span className="text-muted">: {runtimeText(h.reason)}</span>}</p>
              : <p className="break-words">{h.message} <span className="font-mono text-[11px] text-faint">{h.type}</span></p>}
            <time dateTime={h.at} title={dateTime(h.at)} className="text-xs text-faint">{relativeTime(h.at)}</time>
          </li>
        ))}
      </ol>
      <p role="status" aria-live="polite" className="mt-2 text-xs text-muted">{tr('Showing {n} of {total} changes', { n: items.length, total: page.total })}</p>
      {page.nextCursor && <button type="button" onClick={() => void load(page.nextCursor)} className="mt-1 h-8 rounded-md border border-border-strong bg-surface-2 px-3 text-[13px] font-medium hover:bg-surface-3">{tr('Load more changes')}</button>}
    </>
  );
}

/**
 * The runtime's complete picture of one task, for the ticket drawer: why it cannot progress (with
 * root causes and the CLI command for whoever can act), the tasks it blocks, validation and retries,
 * missions, deliverables, decisions, gaps the runtime does not track, and the paged change history.
 */
export function TaskInsight({ taskId, onSelect, hideRun = false, showDescription = false }: { taskId: string; onSelect: (id: string) => void; hideRun?: boolean; /** Show the description first (where nothing else shows it). */ showDescription?: boolean }) {
  const { detail, error } = useTaskDetail(taskId);
  const { adapter } = useRuntime();
  const reviewer = useTaskReview();
  if (error) return <p role="note" className="text-[13px] text-muted">{tr('The runtime detail of this task could not be read: {error}', { error: describeError(error).message })}</p>;
  if (!detail) return <p role="status" className="text-[13px] text-muted">{tr('Reading the task from the runtime...')}</p>;
  const ex = explainTask(detail);
  const t = detail.task;
  const people = ex.reasons.filter((r) => r.needsPerson);
  const due = dueInfo(t.dueAt, t.status === 'COMPLETED' || t.status === 'CANCELLED');
  const iv = detail.intervention;
  const result = latestDeliverable(detail.deliverables);
  return (
    <div className="space-y-6" data-testid="task-insight">
      {showDescription && <TaskDescription objective={t.objective} expectedOutputs={t.expectedOutputs} files={t.files} />}
      <TaskReviewPanel key={`review:${taskId}`} detail={detail} />
      {!hideRun && (detail.startability || (adapter.mode === 'live' && (t.status === 'READY' || t.status === 'BLOCKED'))) && (
        <Block title={t.status === 'RUNNING' ? tr('Run (in progress)') : tr('Run')} id="run-h">
          <TaskRunControl detail={detail} onSelect={onSelect} />
        </Block>
      )}

      {result && (
        <Block title={tr('Latest result')} id="result-h">
          <DeliverableReader key={`${result.id}@${result.version}`} id={result.id} version={result.version} name={result.name} testId="task-result" maxHeight="max-h-[min(60vh,640px)]" />
        </Block>
      )}

      {detail.review && (
        <Block title={tr('Review conclusion')} id="review-h">
          <div className="space-y-2.5"><ReviewVerdict review={detail.review} /><ReviewFindings review={detail.review} /></div>
        </Block>
      )}

      {detail.report && (
        <Block title={tr('Report')} id="report-h">
          <ReportReader key={taskId} text={detail.report.text} truncated={detail.report.truncated} />
        </Block>
      )}

      {ex.reasons.length > 0 && (
        <section aria-labelledby="why-h" className={`rounded-lg border p-3.5 ${people.length ? 'border-warning/40 bg-warning/[0.06]' : 'border-border bg-surface-2'}`}>
          <h3 id="why-h" className="mb-2 flex items-center gap-2 text-[13px] font-semibold">
            {people.length ? <Hand aria-hidden className="size-4 text-warning" /> : <AlertTriangle aria-hidden className="size-4 text-muted" />}
            {t.status === 'BLOCKED' ? tr('Why this task is blocked') : people.length ? tr('Needs a person') : tr('Why this task is not progressing')}
          </h3>
          <ul aria-label={tr('Reasons')} className="space-y-2.5">
            {ex.reasons.map((r, i) => (
              <li key={i} className="text-[13px]">
                <p>{r.needsPerson && <span className="mr-1.5 rounded bg-warning/15 px-1.5 text-[11px] font-semibold text-warning">{tr('Intervention needed')}</span>}{r.text}</p>
                {r.tasks && <ul className="mt-1 pl-1">{r.tasks.map((x) => <RefRow key={x.id} r={x} onSelect={onSelect} />)}</ul>}
                {r.approvalId && <p className="mt-0.5"><Link to={`/approvals?id=${encodeURIComponent(r.approvalId)}`} className={`text-xs ${LINK}`}>{tr('Open approval {id}', { id: r.approvalId })}</Link>
                  {iv && iv.approvalId === r.approvalId && <span data-testid="intervention" className="ml-2 text-xs text-muted">{iv.found ? `${tr('Request {status}', { status: statusWord(iv.status ?? 'unknown') })}${iv.action ? `: ${iv.action}` : ''}${iv.target ? ` ${tr('on {target}', { target: iv.target })}` : ''}` : tr('The linked approval request was not found in the runtime.')}</span>}</p>}
                {r.command && !(r.kind === 'human-review' && reviewer.accept && detail.personReview) && <p className="mt-1 text-xs text-muted">{tr('In a terminal:')} <Mono>{visibleText(r.command)}</Mono></p>}
              </li>
            ))}
          </ul>
          {ex.rootCauses.length > 0 && (
            <div className="mt-3 border-t border-border pt-2">
              <p className="text-xs font-medium text-muted">{trn(ex.rootCauses.length, 'Root cause upstream (the first unfinished tasks in the chain)', 'Root causes upstream (the first unfinished tasks in the chain)')}</p>
              <ul aria-label={tr('Root causes')}>{ex.rootCauses.map((x) => <RefRow key={x.id} r={x} onSelect={onSelect} />)}</ul>
            </div>
          )}
        </section>
      )}

      <Block title={trn(detail.downstream.length, 'Blocks {n} task', 'Blocks {n} tasks')} id="blocks-h">
        {detail.downstream.length === 0 ? <p className="text-[13px] text-muted">{tr('No task depends on this one.')}</p> : (
          <>
            <p className="mb-1 text-xs text-muted">{detail.downstreamTruncated
              ? tr('{direct} directly, {indirect} through other tasks (list capped).', { direct: detail.blocks.length, indirect: detail.downstream.length - detail.blocks.length })
              : tr('{direct} directly, {indirect} through other tasks.', { direct: detail.blocks.length, indirect: detail.downstream.length - detail.blocks.length })}</p>
            <ul aria-label={tr('Downstream tasks')}>{detail.downstream.map((x) => <RefRow key={x.id} r={x} onSelect={onSelect} />)}</ul>
          </>
        )}
      </Block>

      <Block title={tr('Validation and retries')} id="val-h">
        <dl className="grid grid-cols-[8rem_1fr] gap-y-1 text-[13px]">
          <dt className="text-faint">{tr('Validation')}</dt><dd><StatusBadge status={t.validation.status} /></dd>
          <dt className="text-faint">{tr('Attempts')}</dt><dd className="tabular-nums">{t.attempts}{t.maxRetries !== null ? ` ${tr('(up to {n})', { n: t.maxRetries + 1 })}` : ''}</dd>
          {t.gate && <><dt className="text-faint">{tr('Gate')}</dt><dd>{t.gate}</dd></>}
          <dt className="text-faint">{tr('Deadline')}</dt>
          <dd data-testid="deadline">{due ? <span title={due.title} className={due.overdue ? 'font-medium text-danger' : ''}>{due.label} <span className="text-xs text-faint">({due.title})</span></span>
            : <span className="text-muted">{detail.notTracked.includes('deadline') ? tr('Not tracked') : tr('None set')}</span>}</dd>
          {t.completedAt && <><dt className="text-faint">{tr('Completed')}</dt><dd>{dateTime(t.completedAt)}</dd></>}
        </dl>
      </Block>

      {detail.acceptanceCriteriaStatus.length > 0 && (
        <Block title={tr('Acceptance criteria ({met} of {total} met)', { met: detail.acceptanceCriteriaStatus.filter((c) => shownStatus(c) === 'MET').length, total: detail.acceptanceCriteriaStatus.length })} id="crit-h">
          <ul aria-label={tr('Acceptance criteria status')} className="space-y-1.5">
            {detail.acceptanceCriteriaStatus.map((c) => (
              <li key={c.index} className="flex gap-2 text-[13px]">
                <span className="mt-0.5">{CRITERION[shownStatus(c)].icon}</span>
                <span className="min-w-0 break-words"><span className="sr-only">{tr(CRITERION[shownStatus(c)].label)}: </span>{c.criterion}
                  {!isMarked(c) && c.checked && <span className="block text-xs text-muted">{tr('Checked by KELVYRON')}</span>}
                  {(c.by || c.note) && <span className="block text-xs text-muted">{tr(CRITERION[c.status].label)}{c.by ? ` ${tr('by {name}', { name: c.by })}` : ''}{c.at ? `, ${relativeTime(c.at)}` : ''}{c.note ? `: ${c.note}` : ''}</span>}
                </span>
              </li>
            ))}
          </ul>
          {detail.acceptanceCriteriaStatus.some((c) => !isMarked(c) && c.outcome) && <p className="mt-1.5 text-xs text-faint">{tr('A criterion nobody marked shows what the result of the task reports, unless KELVYRON checked it itself.')}</p>}
          <p className="mt-1.5 text-xs text-faint">{tr('Informational: marking a criterion does not change validation. In a terminal:')} <Mono>{`kelvyron task criterion ${visibleText(t.id)} N --status met`}</Mono></p>
        </Block>
      )}

      <Block title={`${tr('Comments and decisions')}${detail.commentsTotal ? ` (${detail.commentsTotal})` : ''}`} id="cmt-h">
        {detail.comments.length === 0 ? <p className="text-[13px] text-muted">{detail.notTracked.includes('comments') ? tr('This runtime version does not track comments.') : tr('No comment or decision recorded.')}</p> : (
          <ol aria-label={tr('Comments')} className="space-y-3">
            {detail.comments.map((c) => (
              <li key={c.id} className={`rounded-md border p-2.5 text-[13px] ${c.kind === 'decision' ? 'border-primary/40 bg-primary/[0.05]' : 'border-border'}`}>
                <p className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  {c.kind === 'decision' ? <Gavel aria-hidden className="size-3.5" /> : <MessageSquare aria-hidden className="size-3.5" />}
                  <span className="font-medium text-text">{c.by}</span>
                  {c.kind === 'decision' && <span className="rounded bg-primary/15 px-1.5 text-[11px] font-semibold text-primary">{tr('Decision')}</span>}
                  {c.at && <time dateTime={c.at} title={dateTime(c.at)} className="text-faint">{relativeTime(c.at)}</time>}
                </p>
                {/* Untrusted text: rendered as a text node only, never as HTML. */}
                <p className="whitespace-pre-line break-words">{c.text}</p>
              </li>
            ))}
          </ol>
        )}
        {detail.commentsTotal > detail.comments.length && <p className="mt-1 text-xs text-faint">{tr('Showing the {n} newest of {total}.', { n: detail.comments.length, total: detail.commentsTotal })}</p>}
        <p className="mt-1.5 text-xs text-faint">{tr('A decision records what was decided; it is not an approval. In a terminal:')} <Mono>{`kelvyron task comment ${visibleText(t.id)} --text "..."`}</Mono></p>
      </Block>

      <Block title={tr('Missions')} id="msn-h">
        {detail.missions.length === 0 ? <p className="text-[13px] text-muted">{tr('No mission was run for this task.')}</p> : (
          <ul aria-label={tr('Missions')} className="space-y-1">
            {detail.missions.map((m) => (
              <li key={m.id} className="text-[13px]"><Link to={`/missions/${encodeURIComponent(m.id)}`} className={`font-mono text-[12.5px] ${LINK}`}>{m.id}</Link> <StatusBadge status={m.status} /> {m.provider && <span className="text-muted">{m.provider}</span>}{m.reason && <span className="block text-xs text-muted">{m.reason}</span>}</li>
            ))}
          </ul>
        )}
      </Block>

      <Block title={tr('Deliverables')} id="dlv-h">
        {detail.deliverables.length === 0 ? <p className="text-[13px] text-muted">{tr('No deliverable is associated with this task.')}</p> : (
          <ul aria-label={tr('Deliverables')} className="space-y-1">
            {detail.deliverables.map((d) => <li key={d.id} className="text-[13px]">{d.name}{d.version !== null && <span className="text-muted"> v{d.version}</span>} <StatusBadge status={d.status} /></li>)}
          </ul>
        )}
      </Block>

      <Block title={tr('Approvals')} id="dec-h">
        {detail.approvals.length === 0 ? <p className="text-[13px] text-muted">{tr('No approval is linked to this task.')}</p> : (
          <ul aria-label={tr('Approvals')} className="space-y-1">
            {detail.approvals.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2 text-[13px]"><Mono>{a.action}</Mono><StatusBadge status={a.status} />{a.decidedBy && <span className="text-muted">{tr('by {name}', { name: a.decidedBy })}</span>}<Link to={`/approvals?id=${encodeURIComponent(a.id)}`} className={`ml-auto text-xs ${LINK}`}>{tr('Open')}</Link></li>
            ))}
          </ul>
        )}
        {detail.notTracked.length > 0 && <ul className="mt-2 space-y-0.5 text-xs text-faint">{detail.notTracked.filter((k) => k !== 'deadline').map((k) => <li key={k}>{NOT_TRACKED[k] ? tr(NOT_TRACKED[k]) : tr('{key}: not tracked.', { key: k })}</li>)}</ul>}
      </Block>

      <Block title={tr('Change history')} id="hist-h"><History id={taskId} /></Block>
    </div>
  );
}
