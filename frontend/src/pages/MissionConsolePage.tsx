// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CircleStop, Lock, Send } from 'lucide-react';
import { useRuntime } from '../app/providers';
import { selectors, useResource } from '../hooks/useResource';
import { describeError } from '../services/api/errors';
import { MISSION_ID_RE } from '../services/api/mappers';
import type { ConnectionState } from '../services/api/adapter';
import type { ExecutionLogLine } from '../types/control';
import type { MissionActionResult, MissionDetail } from '../types/domain';
import { Card, Field, Mono } from '../components/shared/Card';
import { StatusBadge } from '../components/shared/StatusBadge';
import { dateTime } from '../utils/format';
import { ActionOutcome } from '../components/missions/ActionOutcome';
import { MissionResult, readableOutput } from '../components/missions/MissionResult';
import { visibleText } from '../utils/visible';
import { stillChecking } from '../utils/access';
import { N_, tr } from '../i18n';

const MAX_LINES = 1000;
const MAX_MESSAGE = 4000;
/** State of the live output stream, as shown after "Live output:". */
const CONN_TEXT: Record<ConnectionState, string> = {
  connecting: N_('connecting'), open: N_('connected'), reconnecting: N_('reconnecting'), closed: N_('closed'), unsupported: N_('not available'),
};
const BUTTON = 'flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40';

/**
 * Mission console: live output over the authenticated event stream, a follow-up
 * message box (each follow-up runs as a new mission in the same agent session and needs its own
 * agent.execute approval), and cancel. Answering a question a running agent asks is not supported
 * by the runtime; the page says so instead of pretending.
 */
export function MissionConsolePage() {
  const { missionId = '' } = useParams();
  const valid = MISSION_ID_RE.test(missionId);
  const { adapter, refresh } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const navigate = useNavigate();
  const [mission, setMission] = useState<MissionDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lines, setLines] = useState<ExecutionLogLine[]>([]);
  const [conn, setConn] = useState<ConnectionState>('connecting');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'send' | 'cancel' | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MissionActionResult | null>(null);
  const lastSeq = useRef<number | null>(null);
  const feed = useRef<HTMLOListElement>(null);

  const load = useCallback(async () => {
    if (!valid) return;
    try { setMission(await adapter.getMission(missionId)); setLoadError(null); } catch (e) { setLoadError(describeError(e).message); }
  }, [adapter, missionId, valid]);

  useEffect(() => {
    if (!valid) return undefined;
    let closed = false;
    let sub: { close(): void } | null = null;
    setLines([]); lastSeq.current = null;
    void load();
    // History first (bounded), then the live stream resumes after the last line read.
    adapter.getExecutionLog(missionId, { limit: 200 }).then((log) => {
      if (closed) return;
      setLines(log.lines);
      lastSeq.current = log.lines.length ? log.lines[log.lines.length - 1].seq : null;
    }).catch(() => undefined).finally(() => {
      if (closed) return;
      sub = adapter.subscribeMission(missionId, lastSeq.current, (ev) => {
        if (ev.type === 'mission.output') {
          const d = ev.data;
          const line: ExecutionLogLine = {
            seq: typeof d.seq === 'number' ? d.seq : Date.now(), at: typeof d.at === 'string' ? d.at : ev.at,
            stream: d.stream === 'stderr' ? 'stderr' : d.stream === 'stdout' ? 'stdout' : 'system',
            level: d.level === 'error' || d.level === 'warning' || d.level === 'critical' ? d.level : 'info',
            text: visibleText(typeof d.text === 'string' ? d.text : ''),
          };
          setLines((prev) => (prev.some((l) => l.seq === line.seq) ? prev : [...prev, line].slice(-MAX_LINES)));
        } else if (ev.subject === missionId) void load();
      }, setConn);
    });
    return () => { closed = true; sub?.close(); };
  }, [adapter, missionId, valid, load]);

  useEffect(() => { feed.current?.lastElementChild?.scrollIntoView?.({ block: 'nearest' }); }, [lines.length]);

  if (!valid) return <p role="alert" className="text-[13px] text-danger">{tr('Invalid mission id.')}</p>;

  const human = session.status === 'success' && session.data.kind === 'human';
  const canAct = adapter.mode === 'live' && status.status === 'success' && status.data.capabilities.missions && human;
  const why = adapter.mode === 'demo' ? tr('Demo mode: missions cannot be messaged or cancelled.')
    : stillChecking(status, session) ?? (status.status !== 'success' ? tr('The runtime API is unavailable.')
    : !status.data.capabilities.missions ? tr('This runtime does not accept mission actions over HTTP.')
    : !human ? tr('Sign in to message or cancel missions. The read-only access used for viewing cannot act.') : null);
  const canSend = canAct && !!mission && !mission.active && mission.resumable && text.trim().length > 0 && text.length <= MAX_MESSAGE;

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSend) return;
    setBusy('send'); setError(null); setResult(null);
    try {
      const r = await adapter.sendMissionMessage(missionId, text);
      setResult(r);
      if (r.status !== 'APPROVAL_REQUIRED') setText('');
      refresh();
      if (r.missionId && r.missionId !== missionId && r.status === 'RUNNING') navigate(`/missions/${encodeURIComponent(r.missionId)}`);
    } catch (err) { const info = describeError(err); setError(`${info.title}: ${info.message}`); } finally { setBusy(null); }
  };
  const cancel = async () => {
    setBusy('cancel'); setError(null);
    try { setMission(await adapter.cancelMission(missionId)); setConfirmCancel(false); refresh(); void load(); }
    catch (err) { const info = describeError(err); setError(`${info.title}: ${info.message}`); } finally { setBusy(null); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-mono text-[15px] font-semibold">{missionId}</h2>
        {mission && <StatusBadge status={mission.status} />}
        <span className="text-xs text-faint" aria-live="polite">{tr('Live output: {state}', { state: tr(CONN_TEXT[conn] ?? conn) })}</span>
      </div>
      {loadError && <p role="alert" className="text-[13px] text-danger">{loadError}</p>}
      {mission && (
        <Card title={tr('Mission')}>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Field label={tr('Task')}>{mission.taskId ? <Link to={`/tasks?id=${encodeURIComponent(mission.taskId)}`} className="font-mono text-[12.5px] text-primary hover:underline">{mission.taskId}</Link> : tr('none')}</Field>
            <Field label={tr('Provider')}>{mission.provider ?? tr('unknown')}</Field>
            <Field label={tr('Started')}>{mission.createdAt ? dateTime(mission.createdAt) : tr('unknown')}</Field>
            <Field label={tr('Continues')}>{mission.parentMissionId ? <Link to={`/missions/${encodeURIComponent(mission.parentMissionId)}`} className="font-mono text-[12.5px] text-primary hover:underline">{mission.parentMissionId}</Link> : tr('first mission')}</Field>
          </dl>
          {mission.reason && <p className="mt-3 text-[13px] text-muted">{mission.reason}</p>}
        </Card>
      )}
      <Card title={tr('Output')} bodyClassName="p-0">
        <ol ref={feed} aria-label={tr('Mission output')} aria-live="polite" className="max-h-[50vh] overflow-y-auto px-4 py-3 font-mono text-[12px] leading-relaxed">
          {lines.length === 0 && <li className="text-faint">{tr('No output yet.')}</li>}
          {lines.map((l) => {
            const out = l.stream === 'stdout' ? readableOutput(l.text) : { text: l.text, result: false };
            return (
              <li key={l.seq} className={l.level === 'error' || l.stream === 'stderr' ? 'text-danger' : l.level === 'warning' ? 'text-warning' : l.stream === 'system' ? 'text-muted' : ''}>
                <span className="mr-2 text-faint">{l.at ? l.at.slice(11, 19) : ''}</span>
                {out.text && <span className="whitespace-pre-wrap break-words">{out.text}</span>}
                {out.result && <span className="block font-sans text-muted" data-testid="output-result-pointer">{mission?.taskId && !mission.active ? tr('The agent returned its result: it is shown, formatted, under Result.') : tr('The agent returned its result.')}</span>}
              </li>
            );
          })}
        </ol>
      </Card>
      {mission?.taskId && !mission.active && (
        <Card title={tr('Result')}>
          <MissionResult missionId={missionId} taskId={mission.taskId} />
        </Card>
      )}
      <Card title={tr('Talk to the agent')}>
        {why && <p className="mb-3 flex gap-2 rounded-md bg-surface-2 p-2.5 text-[13px] text-muted" data-testid="mission-unavailable"><Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />{why}{!human && adapter.mode === 'live' && <> <Link to={`/login?next=${encodeURIComponent(`/missions/${encodeURIComponent(missionId)}`)}`} className="font-medium text-primary hover:underline">{tr('Sign in')}</Link></>}</p>}
        <form onSubmit={send} className="space-y-2" aria-label={tr('Follow-up message')}>
          <label className="block text-xs text-muted">{tr('Follow-up message (runs as a new mission in the same agent session, after its own approval)')}
            <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_MESSAGE} rows={3} disabled={!canAct || !!busy}
              className="mt-1.5 w-full rounded-md border border-border bg-surface-2 px-2.5 py-2 text-[13px] text-text focus:border-primary focus:outline-none disabled:opacity-50" />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={!canSend || !!busy} className={`${BUTTON} bg-primary-strong text-on-primary`}><Send aria-hidden className="size-3.5" />{busy === 'send' ? tr('Sending...') : tr('Send')}</button>
            {mission?.active && <span className="text-xs text-faint">{tr('A follow-up can be sent once this mission has finished.')}</span>}
            {mission && !mission.active && !mission.resumable && <span className="text-xs text-faint">{tr('This mission has no agent session to continue.')}</span>}
            <span className="ml-auto text-xs tabular-nums text-faint">{text.length}/{MAX_MESSAGE}</span>
          </div>
        </form>
        {mission?.active && (
          <div className="mt-4 border-t border-border pt-3">
            {confirmCancel ? (
              <div role="alertdialog" aria-labelledby="cancel-title" className="space-y-2 rounded-md border border-danger/35 bg-danger/[0.05] p-3 text-[13px]">
                <p id="cancel-title">{tr('Stop mission')} <span className="font-mono">{missionId}</span>{tr('? The agent process is terminated; its partial work stays in the workspace.')}</p>
                <div className="flex gap-2">
                  <button type="button" onClick={cancel} disabled={!!busy} className={`${BUTTON} bg-danger text-bg`}>{busy === 'cancel' ? tr('Stopping...') : tr('Stop the mission')}</button>
                  <button type="button" onClick={() => setConfirmCancel(false)} disabled={!!busy} className={`${BUTTON} border border-border-strong`}>{tr('Keep running')}</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmCancel(true)} disabled={!canAct || !!busy} className={`${BUTTON} border border-danger/40 text-danger`}><CircleStop aria-hidden className="size-3.5" />{tr('Cancel mission')}</button>
            )}
          </div>
        )}
        {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
        {result && <div className="mt-3"><ActionOutcome result={result} /></div>}
        <p className="mt-3 text-xs text-faint">{tr("A running agent is not interrupted: when it needs a decision from you, it stops and asks, and its question is answered on its task's page. Also in a terminal:")} <Mono>kelvyron mission continue {missionId} "message"</Mono>, <Mono>kelvyron mission cancel {missionId}</Mono>.</p>
      </Card>
    </div>
  );
}
