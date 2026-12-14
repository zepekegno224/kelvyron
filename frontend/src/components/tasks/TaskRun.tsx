// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Ban, Loader2, MessageCircleQuestionMark, Play, RotateCcw } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { ApiResponseError, describeError } from '../../services/api/errors';
import type { ExecutionAttempt, MissionActionResult, TaskDetail, TaskExecution, TaskStartability } from '../../types/domain';
import { dateTime } from '../../utils/format';
import { visibleText } from '../../utils/visible';
import { ActionOutcome, StartMission } from '../missions/ActionOutcome';
import { Mono } from '../shared/Card';

const LINK = 'text-primary hover:underline';
const PROVIDER_NAMES: Record<string, string> = {
  ollama: 'Ollama', anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Gemini', xai: 'xAI (Grok)', 'claude-code': 'Claude Code', codex: 'Codex', scripted: 'the scripted test double',
};
/** Display name of a provider id ("ollama" -> "Ollama", "claude-code" -> "Claude Code"). */
export const providerName = (id: string | null | undefined): string => (id ? PROVIDER_NAMES[id] ?? id : 'an unknown provider');

/** "45 s", "1 min 30 s", "2 h 5 min". */
export function durationText(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'unknown time';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60); const r = s % 60;
  if (m < 60) return r ? `${m} min ${r} s` : `${m} min`;
  const h = Math.floor(m / 60); const rm = m % 60;
  return rm ? `${h} h ${rm} min` : `${h} h`;
}

const since = (iso: string | null | undefined, now: number): number | null => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? Math.max(0, now - t) : null; };

/** Wall clock that ticks every second while `active` (for elapsed times). */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/** The one-line state of a running execution: provider, model, attempt and elapsed time. */
export function runningHeadline(x: TaskExecution, now: number): string {
  if (x.executor === 'agent') {
    const p = providerName(x.current?.provider ?? x.selection?.provider);
    const el = since(x.current?.startedAt ?? x.startedAt, now);
    return x.current ? `Running as a read-only ${p} mission, ${durationText(el)}` : `Preparing the read-only ${p} mission, ${durationText(el)}`;
  }
  const c = x.current;
  if (!c) return `Preparing the run (choosing a provider and model), ${durationText(since(x.startedAt, now))}`;
  const of = x.maxAttempts ? ` of up to ${x.maxAttempts}` : '';
  return `Running with ${providerName(c.provider)}${c.model ? ` ${c.model}` : ''}, attempt ${c.attempt ?? '?'}${of}, ${durationText(since(c.startedAt, now))}`;
}

const ATTEMPT_WORDS: Record<ExecutionAttempt['status'], string> = { running: 'running', succeeded: 'succeeded', 'invalid-output': 'invalid output', failed: 'failed', cancelled: 'cancelled' };
const ATTEMPT_TONE: Record<ExecutionAttempt['status'], string> = { running: 'text-primary', succeeded: 'text-success', 'invalid-output': 'text-warning', failed: 'text-danger', cancelled: 'text-muted' };

function AttemptRow({ a, now }: { a: ExecutionAttempt; now: number }) {
  const took = a.status === 'running' ? since(a.startedAt, now) : a.durationMs;
  return (
    <li className="text-[13px]">
      <span className="font-medium">Attempt {a.attempt ?? '?'}</span>{' '}
      <span className="text-muted">{providerName(a.provider)}{a.model ? ` ${a.model}` : ''}{a.role !== 'primary' ? ` (${a.role})` : ''}:</span>{' '}
      <span className={`font-medium ${ATTEMPT_TONE[a.status]}`}>{ATTEMPT_WORDS[a.status]}</span>
      <span className="text-muted"> {a.status === 'running' ? 'for' : 'after'} {durationText(took)}</span>
      {a.errorClass && a.status !== 'succeeded' && <span className="ml-1 font-mono text-[11px] text-faint">{a.errorClass}</span>}
      {a.error && <span className="block break-words text-xs text-muted">{a.error}</span>}
    </li>
  );
}

const FINISHED_TEXT: Record<Exclude<TaskExecution['status'], 'RUNNING'>, string> = {
  SUCCEEDED: 'Finished: the output was produced', FAILED: 'Failed', CANCELLED: 'Cancelled', BLOCKED: 'Stopped before running', INTERRUPTED: 'Interrupted: the process running it stopped',
};

/**
 * One run of the AI executor (provider calls, or a read-only agent mission instead): live headline
 * while it runs, why this executor and provider were chosen, cancel, and the outcome of every attempt.
 */
export function ExecutionPanel({ execution: x, canAct, onChanged }: { execution: TaskExecution; canAct: boolean; onChanged?: () => void }) {
  const { adapter } = useRuntime();
  const running = x.status === 'RUNNING';
  const now = useNow(running);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = async () => {
    setBusy(true); setError(null);
    try { await adapter.cancelExecution(x.id); onChanged?.(); }
    catch (e) { const info = describeError(e); setError(`${info.title}: ${info.message}`); } finally { setBusy(false); }
  };
  const cancelBlocked = !x.cancellable ? x.cancelUnavailableReason ?? 'This run cannot be cancelled from here.' : !canAct ? 'Sign in to cancel runs.' : null;
  return (
    <div data-testid="execution-panel" className={`space-y-2 rounded-lg border p-3 ${running ? 'border-primary/50 bg-primary/[0.05]' : 'border-border bg-surface-2'}`}>
      {running ? (
        <p className="flex items-center gap-2 text-[13px] font-semibold" data-testid="execution-headline">
          <Loader2 aria-hidden className="size-4 shrink-0 text-primary motion-safe:animate-spin" />
          <span>{runningHeadline(x, now)}</span>
        </p>
      ) : (
        <p className="text-[13px] font-semibold" data-testid="execution-headline">
          {FINISHED_TEXT[x.status as keyof typeof FINISHED_TEXT]}{x.finishedAt && x.startedAt ? ` after ${durationText(Date.parse(x.finishedAt) - Date.parse(x.startedAt))}` : ''}
          {x.status !== 'SUCCEEDED' && x.errorClass ? <span className="ml-1 font-mono text-[11px] font-normal text-faint">{x.errorClass}</span> : null}
          {x.status === 'SUCCEEDED' && x.taskOutcome && x.taskOutcome !== 'COMPLETED' ? <span className="font-normal text-muted"> (task {x.taskOutcome.toLowerCase()} after validation)</span> : null}
        </p>
      )}
      {!running && x.error && <p className="break-words text-xs text-muted">{x.error}</p>}
      {x.status === 'BLOCKED' && x.approvalId && <p className="text-xs"><Link className={LINK} to={`/approvals?id=${encodeURIComponent(x.approvalId)}`}>Open approval {x.approvalId}</Link></p>}
      <p className="text-xs text-muted">
        {x.executor === 'agent' ? <>Executed as a <span className="font-medium text-text">read-only {providerName(x.selection?.provider)} mission</span></> : <>Executed by the <span className="font-medium text-text">AI provider layer</span></>}
        {x.selection?.reason ? <>: {x.selection.reason}.</> : '.'}
        {x.startedAt && <> Started {dateTime(x.startedAt)}{x.actor ? ` by ${x.actor}` : ''}.</>}
      </p>
      {x.missionId && <p className="text-xs"><Link className={LINK} to={`/missions/${encodeURIComponent(x.missionId)}`}>Open mission {x.missionId}</Link></p>}
      {x.cancelRequested && running && <p role="status" className="text-xs text-warning">Cancellation requested by {x.cancelRequested.by ?? 'someone'}; stopping the call.</p>}
      {running && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={cancel} disabled={busy || Boolean(cancelBlocked) || Boolean(x.cancelRequested)} aria-describedby={cancelBlocked ? `cancel-why-${x.id}` : undefined}
            className="flex h-8 items-center gap-1.5 rounded-md border border-danger/50 px-3 text-[13px] font-medium text-danger hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-40">
            <Ban aria-hidden className="size-3.5" />{busy ? 'Cancelling...' : 'Cancel run'}
          </button>
          {cancelBlocked && <span id={`cancel-why-${x.id}`} className="text-xs text-muted">{cancelBlocked}</span>}
        </div>
      )}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {x.attempts.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-medium text-faint">Outcome history</p>
          <ol aria-label="Attempts" className="space-y-1">{x.attempts.map((a, i) => <AttemptRow key={`${a.attempt}-${i}`} a={a} now={now} />)}</ol>
        </div>
      )}
    </div>
  );
}

function startLabel(s: TaskStartability, d: TaskDetail): string {
  if (s.action === 'retry') return 'Retry task';
  if (s.executor === 'agent') return 'Start mission';
  if (s.executor === 'gate') return 'Request the decision';
  if (s.executor === 'ai' && d.executionPlan?.executor === 'agent') return `Start (read-only ${d.executionPlan.provider ? providerName(d.executionPlan.provider) : 'agent'} mission)`;
  return 'Start task';
}

/** Why a task cannot start, with links to what blocks it (tasks, approval) and the CLI command. */
export function StartReason({ s, onSelect, id }: { s: TaskStartability; onSelect?: (id: string) => void; id?: string }) {
  if (!s.reason && !s.blockingTasks.length && !s.approvalId) return null;
  return (
    <div id={id} data-testid="start-reason" className="space-y-1 text-[13px]">
      {s.reason && <p className={s.canStart ? 'text-muted' : ''}>{s.reason}</p>}
      {s.blockingTasks.length > 0 && (
        <ul aria-label="Blocking tasks" className="pl-1">
          {s.blockingTasks.map((b) => (
            <li key={b.id} className="text-[13px]">
              {b.missing ? <span className="text-danger">missing task {b.id}</span>
                : onSelect ? <button type="button" onClick={() => onSelect(b.id)} className={`text-left ${LINK}`}>{b.title ?? b.id}</button>
                  : <Link className={LINK} to={`/tasks?id=${encodeURIComponent(b.id)}`}>{b.title ?? b.id}</Link>}
              {b.status && <span className="ml-1 text-xs text-muted">({b.status.toLowerCase()})</span>}
            </li>
          ))}
        </ul>
      )}
      {s.approvalId && <p><Link className={`text-xs ${LINK}`} to={`/approvals?id=${encodeURIComponent(s.approvalId)}`}>Open approval {s.approvalId}</Link></p>}
      {s.command && !s.canStart && <p className="text-xs text-muted">In a terminal: <Mono>{visibleText(s.command)}</Mono></p>}
    </div>
  );
}

/**
 * Start, retry and follow a task from the web (cycle 2.17): the live run when one is under way, else
 * a Start button that is disabled with the runtime's precise reason (dependencies, pending approval,
 * already running, CLI-only...) instead of failing silently, then the last run's outcome history.
 * With a runtime older than 2.17 (no startability), the earlier agent-only button is shown.
 */
/**
 * The question an agent asked instead of guessing. Open: the person answers here and the agent's
 * session goes on with the answer in a new mission (its own agent.execute approval first).
 * Answered: what was asked and what was answered stay visible.
 */
function AgentQuestion({ detail, canAnswer }: { detail: TaskDetail; canAnswer: boolean }) {
  const { adapter, refresh } = useRuntime();
  const q = detail.question!;
  const t = detail.task;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MissionActionResult | null>(null);
  const send = async () => {
    setBusy(true); setError(null); setResult(null);
    try { const r = await adapter.answerTaskQuestion(t.id, text); setResult(r); if (r.status !== 'APPROVAL_REQUIRED') setText(''); refresh(); }
    catch (e) { const info = describeError(e); setError(`${info.title}: ${info.message}`); } finally { setBusy(false); }
  };
  const fieldId = `answer-${t.id}`;
  return (
    <section aria-label="Agent question" data-testid="agent-question" className={`space-y-2 rounded-md border p-3 text-[13px] ${q.open ? 'border-primary/50 bg-primary/[0.05]' : 'border-border bg-surface-2'}`}>
      <p className="flex items-start gap-2">
        <MessageCircleQuestionMark aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
        <span><span className="font-medium">{q.open ? 'The agent asks, and waits for your answer:' : 'The agent asked:'}</span> <span className="whitespace-pre-wrap">{q.text}</span>
          {q.askedAt && <span className="ml-1 text-xs text-muted">({dateTime(q.askedAt)}{q.missionId ? <>, <Link className={LINK} to={`/missions/${encodeURIComponent(q.missionId)}`}>mission {q.missionId}</Link></> : null})</span>}</span>
      </p>
      {!q.open && q.answer && <p className="pl-6"><span className="font-medium">Answer:</span> <span className="whitespace-pre-wrap">{q.answer}</span>{q.answeredBy && <span className="ml-1 text-xs text-muted">({q.answeredBy}{q.answeredAt ? `, ${dateTime(q.answeredAt)}` : ''})</span>}</p>}
      {q.open && (canAnswer ? (
        <div className="space-y-2 pl-6">
          <label htmlFor={fieldId} className="block text-xs text-muted">Your answer (plain text). The agent goes on in the same session; the result is checked like any run.</label>
          <textarea id={fieldId} value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={4000}
            className="block w-full rounded-md border border-border bg-surface-1 px-2 py-1.5 text-[13px] text-text" />
          <button type="button" onClick={send} disabled={busy || !text.trim()}
            className="flex h-8 items-center gap-1.5 rounded-md bg-primary-strong px-3 text-[13px] font-medium text-on-primary disabled:cursor-not-allowed disabled:opacity-40">
            <Play aria-hidden className="size-3.5" />{busy ? 'Sending...' : 'Answer and resume'}
          </button>
        </div>
      ) : <p className="pl-6 text-xs text-muted">{adapter.mode !== 'live' ? 'Demo mode: nothing is answered.' : <>Sign in to answer, or in a terminal: <Mono>{`bootstrap task answer ${t.id} --text ANSWER`}</Mono></>}</p>)}
      {error && <p role="alert" className="pl-6 text-danger">{error}</p>}
      {result && <div className="pl-6"><ActionOutcome result={result} /></div>}
    </section>
  );
}

export function TaskRunControl({ detail, onSelect }: { detail: TaskDetail; onSelect?: (id: string) => void }) {
  const { adapter, refresh } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; startability: TaskStartability | null } | null>(null);
  const [result, setResult] = useState<MissionActionResult | null>(null);
  const t = detail.task;
  const s = detail.startability;
  const live = detail.executions.find((x) => x.status === 'RUNNING') ?? null;
  const last = live ? null : detail.executions[0] ?? null;
  const human = session.status === 'success' && session.data.kind === 'human';
  const caps = status.status === 'success' ? status.data.capabilities : null;
  const question = detail.question ? <AgentQuestion detail={detail} canAnswer={human && adapter.mode === 'live' && Boolean(caps?.agentQuestions)} /> : null;
  if (!s) return <>{question}{!detail.question?.open && (t.status === 'READY' || t.status === 'BLOCKED') && <StartMission taskId={t.id} />}</>;
  const offered = adapter.mode === 'live' && Boolean(caps && (s.executor === 'agent' ? caps.missions : caps.taskRuns));
  const start = async () => {
    setBusy(true); setError(null); setResult(null);
    try { setResult(await adapter.startTaskMission(t.id)); refresh(); }
    catch (e) {
      const info = describeError(e);
      setError({ text: e instanceof ApiResponseError && e.code === 'NOT_STARTABLE' ? `Cannot start: ${info.message}` : `${info.title}: ${info.message}`, startability: e instanceof ApiResponseError ? e.startability : null });
      refresh();
    } finally { setBusy(false); }
  };
  const whyDisabled = !s.canStart ? null : adapter.mode !== 'live' ? 'Demo mode: nothing is started.' : !offered ? 'This runtime does not start this kind of task from the web UI; use the CLI.' : null;
  const reasonId = `start-why-${t.id}`;
  return (
    <div className="space-y-3" data-testid="task-run">
      {live && <ExecutionPanel execution={live} canAct={human && Boolean(caps?.executionCancel)} onChanged={refresh} />}
      {!live && t.status === 'RUNNING' && s.code === 'RUNNING' && (
        <p role="status" className="flex items-center gap-2 rounded-md border border-primary/40 bg-primary/[0.05] p-2.5 text-[13px]">
          <Loader2 aria-hidden className="size-4 text-primary motion-safe:animate-spin" />
          <span>{s.reason}{s.missionId && <> <Link className={LINK} to={`/missions/${encodeURIComponent(s.missionId)}`}>Open mission {s.missionId}</Link></>}</span>
        </p>
      )}
      {question}
      {s.code !== 'RUNNING' && s.code !== 'FINISHED' && s.code !== 'QUESTION' && (
        <div className="space-y-2" data-testid="start-task">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={start} disabled={!s.canStart || !offered || !human || busy} aria-describedby={reasonId}
              className="flex h-8 items-center gap-1.5 rounded-md bg-primary-strong px-3 text-[13px] font-medium text-on-primary disabled:cursor-not-allowed disabled:opacity-40">
              {s.action === 'retry' ? <RotateCcw aria-hidden className="size-3.5" /> : <Play aria-hidden className="size-3.5" />}{busy ? 'Starting...' : startLabel(s, detail)}
            </button>
            {s.canStart && offered && !human && <span className="text-xs text-muted">Sign in to start tasks. <Link to={`/login?next=${encodeURIComponent(`/tasks?id=${encodeURIComponent(t.id)}`)}`} className={LINK}>Sign in</Link></span>}
            {whyDisabled && <span className="text-xs text-muted">{whyDisabled}</span>}
          </div>
          <StartReason s={s} onSelect={onSelect} id={reasonId} />
          {s.canStart && t.type && detail.executionPlan && (
            <p className="text-xs text-muted" data-testid="execution-plan">
              Will run {detail.executionPlan.executor === 'agent' ? <>as a <span className="font-medium text-text">read-only {detail.executionPlan.provider ? providerName(detail.executionPlan.provider) : 'agent'} mission</span> (it needs its agent.execute approval)</> : <>with the <span className="font-medium text-text">AI provider layer</span></>}: {detail.executionPlan.reason}.
            </p>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="space-y-1 text-[13px] text-danger">
          <p>{error.text}</p>
          {error.startability && <StartReason s={{ ...error.startability, reason: null }} onSelect={onSelect} />}
        </div>
      )}
      {result && <ActionOutcome result={result} />}
      {last && <ExecutionPanel execution={last} canAct={false} />}
      {detail.executionsTotal > 1 && <p className="text-xs text-faint">{detail.executionsTotal} runs recorded for this task; the latest is shown.</p>}
    </div>
  );
}
