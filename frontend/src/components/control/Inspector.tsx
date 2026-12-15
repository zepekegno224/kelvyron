// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Link } from 'react-router-dom';
import { selectors, useResource } from '../../hooks/useResource';
import { StatusBadge } from '../shared/StatusBadge';
import { TaskInsight } from '../tasks/TaskInsight';
import { ticketKey } from '../tasks/ticket';
import { FacetJumps } from './TaskLinks';
import { ENTITY_META, useEntityName } from './SelectionThread';
import { ExecutionDetail } from './facets/ExecutionFacet';
import { DeliverableDetail } from './facets/DeliverablesFacet';
import { SlideOver } from './room/RoomUi';
import { LINK } from './ui';
import type { FacetKey, Trace, TraceKey } from './trace';
import { tr, trn } from '../../i18n';

/** What the inspector is about: the most specific selected entity. */
export function inspectorSubject(trace: Trace): TraceKey | null {
  if (trace.task) return 'task';
  if (trace.deliverable) return 'deliverable';
  if (trace.agent) return 'agent';
  return null;
}

/**
 * Details of the selection, sliding over the canvas from the right. The same sheet in every facet,
 * with what the current facet adds first: on Execution the task's missions, mission log, events and
 * results; on Deliverables the chosen deliverable's origin, content and versions. Then, for a task,
 * the runtime's explanation (why it is held, what it blocks, history). Opens on each new selection;
 * Esc or the close button closes it without losing the selection.
 */
export function Inspector({ trace, facet, update, open, onClose }: {
  trace: Trace; facet: FacetKey; update: (p: Partial<Record<TraceKey, string | null>>) => void; open: boolean; onClose: () => void;
}) {
  const subject = inspectorSubject(trace);
  const name = useEntityName();
  const tasks = useResource(selectors.tasks);
  const agents = useResource(selectors.agents);
  const selectTask = (id: string) => {
    const t = tasks.data?.find((x) => x.id === id);
    update({ task: id, run: t?.workflowRunId ?? trace.run ?? null, agent: t?.assignedAgent ?? null, mission: null, deliverable: null });
  };

  if (!subject || !open) return null;
  return (
    <SlideOver side="right" label={tr('Inspector')} title={tr(ENTITY_META[subject].label)} closeLabel={tr('Close the inspector')} onClose={onClose} testId="inspector">
      <div className="space-y-5">
        {subject === 'task' && trace.task && (() => {
          const t = tasks.data?.find((x) => x.id === trace.task);
          return (
            <>
              <div>
                <p className="font-mono text-[11px] text-faint">{ticketKey(trace.task)}</p>
                <p className="text-[17px] font-semibold leading-snug">{t?.title ?? trace.task}</p>
                {t && <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted"><StatusBadge status={t.status} /><span>{t.assignedAgent ?? tr('unassigned')}</span></div>}
              </div>
              <FacetJumps trace={trace} exclude={facet} />
              {facet === 'deliverables' && trace.deliverable && <DeliverableDetail id={trace.deliverable} />}
              {facet === 'execution' && <ExecutionDetail taskId={trace.task} missionId={trace.mission ?? null} onMission={(m) => update({ mission: m })} onSelectTask={selectTask} />}
              <p className="text-xs"><Link className={LINK} to={`/tasks?id=${encodeURIComponent(trace.task)}`}>{tr('Open its ticket in Tasks')}</Link></p>
              <TaskInsight taskId={trace.task} onSelect={selectTask} hideRun={facet === 'execution'} showDescription />
            </>
          );
        })()}
        {subject === 'deliverable' && trace.deliverable && (
          <>
            <DeliverableDetail id={trace.deliverable} />
            <FacetJumps trace={trace} exclude={facet} />
          </>
        )}
        {subject === 'agent' && trace.agent && (() => {
          const a = agents.data?.find((x) => x.id === trace.agent);
          return (
            <>
              <div>
                <p className="text-[15px] font-semibold">{name('agent', trace.agent) ?? trace.agent}</p>
                {a ? <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted"><StatusBadge status={a.status} /><span>{a.domain}</span><span>{a.provider ?? tr('no provider')}</span></div>
                  : <p className="text-xs text-muted">{tr('Not in the agent directory the runtime returned.')}</p>}
              </div>
              {a && <p className="text-[13px] text-muted">{a.mission}</p>}
              {a && <p className="text-xs text-muted">{trn(a.assignedTaskIds.length, '{n} assigned task. The Execution facet lists its queue.', '{n} assigned tasks. The Execution facet lists its queue.')}</p>}
              <FacetJumps trace={trace} exclude={facet} />
              <p className="text-xs"><Link className={LINK} to={`/agents?id=${encodeURIComponent(trace.agent)}`}>{tr('Open in the agent directory')}</Link></p>
            </>
          );
        })()}
      </div>
    </SlideOver>
  );
}
