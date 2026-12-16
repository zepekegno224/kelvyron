// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { RotateCcw } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { ApiResponseError, describeError } from '../../services/api/errors';
import type { MissionActionResult } from '../../types/domain';
import { ActionOutcome } from '../missions/ActionOutcome';
import { tr } from '../../i18n';

/**
 * Retry a failed task where it is reported (Home, an objective), without opening its ticket first.
 * Same request as Retry task in the task panel (POST /tasks/{id}/run): the runtime returns the task
 * to READY within its retry budget and starts it, or says why it cannot (budget spent, approval
 * needed...). Shown only to a signed-in person on a live runtime that starts tasks from the web UI.
 */
export function RetryTaskButton({ taskId, title }: { taskId: string; title?: string | null }) {
  const { adapter, refresh } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MissionActionResult | null>(null);
  const caps = status.status === 'success' ? status.data.capabilities : null;
  const human = session.status === 'success' && session.data.kind === 'human';
  const live = adapter.mode === 'live';
  if (live && !caps?.taskRuns && !caps?.missions) return null;
  const retry = async () => {
    setBusy(true); setError(null); setResult(null);
    try { setResult(await adapter.startTaskMission(taskId)); refresh(); }
    catch (e) {
      const info = describeError(e);
      setError(e instanceof ApiResponseError && e.code === 'NOT_STARTABLE' ? tr('Cannot retry: {error}', { error: info.message }) : `${info.title}: ${info.message}`);
      refresh();
    } finally { setBusy(false); }
  };
  const label = title ? tr('Retry "{title}"', { title }) : tr('Retry');
  return (
    <div className="space-y-1.5" data-testid="retry-task">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => { void retry(); }} disabled={!live || !human || busy}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-strong bg-surface-2 px-3 text-[13px] font-medium text-text hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50">
          <RotateCcw aria-hidden className="size-3.5" />{busy ? tr('Starting...') : label}
        </button>
        {!live && <span className="text-xs text-muted">{tr('Demo mode: nothing is started.')}</span>}
        {live && !human && <span className="text-xs text-muted">{tr('Sign in to start tasks.')} <Link to={`/login?next=${encodeURIComponent(`/tasks?id=${encodeURIComponent(taskId)}`)}`} className="text-primary hover:underline">{tr('Sign in')}</Link></span>}
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {result && <ActionOutcome result={result} />}
    </div>
  );
}
