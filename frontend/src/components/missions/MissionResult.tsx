// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Link } from 'react-router-dom';
import { useAdapterQuery } from '../control/useQuery';
import { QueryView } from '../control/ui';
import { DeliverableReader } from '../shared/DeliverableReader';
import type { Deliverable } from '../../types/domain';
import { tr } from '../../i18n';

/**
 * What a mission delivered, laid out for reading: the deliverable its task saved from this mission's
 * result (named in `producedBy`). The live output shows only the beginning of the agent's result
 * block, as raw JSON; this is the full text, formatted.
 */
export function MissionResult({ missionId, taskId }: { missionId: string; taskId: string }) {
  const q = useAdapterQuery(`mission-result:${missionId}:${taskId}`, (a) => a.getTask(taskId));
  return (
    <QueryView q={q} label={tr('Reading the result')}>
      {(d) => {
        const dl = ofMission(d.deliverables, missionId);
        if (!dl) return <p className="text-[13px] text-muted" data-testid="mission-result-none">{tr('This mission saved no deliverable.')} <Link to={`/tasks?id=${encodeURIComponent(taskId)}`} className="font-medium text-primary hover:underline">{tr('Open the task')}</Link> {tr('to see its result.')}</p>;
        return <DeliverableReader id={dl.id} version={dl.version} name={dl.name} testId="mission-result" maxHeight="max-h-[70vh]" />;
      }}
    </QueryView>
  );
}

/** The newest written deliverable produced by this mission. */
export function ofMission(list: readonly Deliverable[], missionId: string): (Deliverable & { version: number }) | null {
  const mine = list.filter((x): x is Deliverable & { version: number } => x.version !== null && (x.producedBy ?? '').includes(`mission ${missionId}`));
  return mine.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || b.version - a.version)[0] ?? null;
}

// KELVYRON_RESULT_BEGIN, or BOOTSTRAP_RESULT_BEGIN (its former name) in older missions.
const RESULT_BEGIN = /\b(KELVYRON|BOOTSTRAP)_RESULT_BEGIN\b/;

/**
 * A line of the agent's output, for a person: the result block the agent ends with (raw JSON, cut by
 * the runtime) is replaced by a pointer to the formatted result.
 */
export function readableOutput(text: string): { text: string; result: boolean } {
  const at = text.search(RESULT_BEGIN);
  if (at < 0) return { text, result: false };
  return { text: text.slice(0, at).trimEnd(), result: true };
}
