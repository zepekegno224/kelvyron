// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Play } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { describeError } from '../../services/api/errors';
import type { MissionActionResult } from '../../types/domain';
import { tr } from '../../i18n';

/** Outcome of a start or message request, in words, with the next step. */
export function ActionOutcome({ result }: { result: MissionActionResult }) {
  if (result.status === 'APPROVAL_REQUIRED' && result.approvalId) {
    return (
      <p role="status" className="rounded-md border border-warning/40 bg-warning/[0.06] p-2.5 text-[13px]">
        {tr('An approval is needed first.')} {result.reason ?? ''} <Link to={`/approvals?id=${encodeURIComponent(result.approvalId)}`} className="font-medium text-primary hover:underline">{tr('Open approval {id}', { id: result.approvalId })}</Link>
      </p>
    );
  }
  return (
    <p role="status" className="rounded-md bg-surface-2 p-2.5 text-[13px]">
      {tr('The runtime answered: {status}.', { status: result.status })}{result.reason ? ` ${result.reason}` : ''}
      {result.missionId && <> <Link to={`/missions/${encodeURIComponent(result.missionId)}`} className="font-medium text-primary hover:underline">{tr('Open mission {id}', { id: result.missionId })}</Link></>}
    </p>
  );
}

/**
 * Starts the agent mission of a task from a signed-in web session (POST /tasks/{id}/run). The first
 * attempt usually asks for the agent.execute approval; the outcome links to it.
 */
export function StartMission({ taskId }: { taskId: string }) {
  const { adapter, refresh } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MissionActionResult | null>(null);
  const human = session.status === 'success' && session.data.kind === 'human';
  const offered = status.status === 'success' && status.data.capabilities.missions;
  if (adapter.mode !== 'live' || !offered) return null;
  const start = async () => {
    setBusy(true); setError(null); setResult(null);
    try { setResult(await adapter.startTaskMission(taskId)); refresh(); }
    catch (e) { const info = describeError(e); setError(`${info.title}: ${info.message}`); } finally { setBusy(false); }
  };
  return (
    <div className="mt-2 space-y-2" data-testid="start-mission">
      <div className="flex items-center gap-2">
        <button type="button" onClick={start} disabled={!human || busy}
          className="flex h-8 items-center gap-1.5 rounded-md bg-primary-strong px-3 text-[13px] font-medium text-on-primary disabled:cursor-not-allowed disabled:opacity-40">
          <Play aria-hidden className="size-3.5" />{busy ? tr('Starting...') : tr('Start mission')}
        </button>
        {!human && <span className="text-xs text-muted">{tr('Sign in to start missions.')} <Link to={`/login?next=${encodeURIComponent(`/tasks?id=${encodeURIComponent(taskId)}`)}`} className="text-primary hover:underline">{tr('Sign in')}</Link></span>}
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {result && <ActionOutcome result={result} />}
    </div>
  );
}
