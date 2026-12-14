import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, PlayCircle, Square } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { describeError } from '../../services/api/errors';
import type { WorkflowRun } from '../../types/domain';
import { relativeTime } from '../../utils/format';

const LINK = 'font-medium text-primary hover:underline';

/**
 * "Run the workflow": the same chain as "bootstrap run --workflow RUN_ID". The ready tasks start,
 * and each finished task starts the ones that depend on it, with their assigned agent. The chain
 * stops by itself at an approval or decision gate, a human review, a failure, a budget overrun, or
 * when nothing is ready. A web approval that unblocks the run resumes it by itself.
 */
export function RunChain({ run }: { run: WorkflowRun }) {
  const { adapter, refresh } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const [busy, setBusy] = useState<'run' | 'stop' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const finished = run.status === 'COMPLETED' || run.status === 'CANCELLED';
  const chain = run.chain?.active ? run.chain : null;
  if (finished && !chain) return null;
  const caps = status.status === 'success' ? status.data.capabilities : null;
  const offered = adapter.mode === 'live' && Boolean(caps?.workflowRuns);
  const human = session.status === 'success' && session.data.kind === 'human';
  const act = async (op: 'run' | 'stop') => {
    setBusy(op); setError(null); setNote(null);
    try {
      const r = op === 'run' ? await adapter.runWorkflow(run.id) : await adapter.stopWorkflow(run.id);
      setNote(op === 'run'
        ? `Started: ${r.readyTaskIds.length} ready task${r.readyTaskIds.length === 1 ? '' : 's'} now, the next ones as their dependencies finish.`
        : 'Stopping: the running step is cancelled and no further step starts.');
    } catch (e) {
      const info = describeError(e);
      setError((e as { code?: string })?.code === 'NOT_STARTABLE' ? `Cannot run the workflow now: ${info.message}` : `${info.title}: ${info.message}`);
    } finally { setBusy(null); refresh(); }
  };
  const why = adapter.mode !== 'live' ? 'Demo mode: nothing is started.'
    : !offered ? 'This runtime does not chain workflows from the web UI; use bootstrap run --workflow in a terminal.' : null;

  return (
    <div className="space-y-2" data-testid="run-chain">
      {chain ? (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-primary/40 bg-primary/[0.05] p-2.5 text-[13px]">
          <Loader2 aria-hidden className="size-4 shrink-0 text-primary motion-safe:animate-spin" />
          <span className="min-w-0 flex-1">
            <span className="font-medium">Running the workflow</span>
            {chain.trigger === 'approval' ? ', resumed after an approval' : ''}{chain.startedAt ? ` (started ${relativeTime(chain.startedAt)})` : ''}.
            {' '}Each finished task starts the next ones. It stops by itself at an approval, a review, a failure, or when nothing is ready.
          </span>
          {human && offered && (
            <button type="button" onClick={() => act('stop')} disabled={busy !== null}
              className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-[13px] font-medium hover:bg-surface-2 disabled:opacity-50">
              <Square aria-hidden className="size-3.5" />{busy === 'stop' ? 'Stopping...' : 'Stop'}
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button type="button" onClick={() => act('run')} disabled={!offered || !human || busy !== null} aria-describedby={`chain-why-${run.id}`}
            className="flex h-9 items-center gap-2 rounded-md border border-primary/50 bg-surface px-3.5 text-[13px] font-medium text-primary hover:bg-primary/[0.06] disabled:cursor-not-allowed disabled:opacity-40">
            <PlayCircle aria-hidden className="size-4" />{busy === 'run' ? 'Starting...' : 'Run the workflow'}
          </button>
          <span id={`chain-why-${run.id}`} className="text-xs text-muted">
            {why ?? (!human ? <>Sign in to run the workflow. <Link to={`/login?next=${encodeURIComponent(`/workflows/${encodeURIComponent(run.id)}`)}`} className={LINK}>Sign in</Link></>
              : 'Starts the ready tasks, then each next one as soon as its dependencies finish, with its assigned agent. Stops at approvals, reviews and failures.')}
          </span>
        </div>
      )}
      {note && <p role="status" className="text-[13px] text-success">{note}</p>}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}
