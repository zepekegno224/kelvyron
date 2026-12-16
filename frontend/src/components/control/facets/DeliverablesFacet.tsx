// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Search } from 'lucide-react';
import { usePaged } from '../../../hooks/usePaged';
import { PageFooter, SearchScope } from '../../shared/Paging';
import { StatusBadge } from '../../shared/StatusBadge';
import { EmptyState, ErrorState, Loading } from '../../shared/states';
import { GapNotice, QueryView, LINK } from '../ui';
import { useAdapterQuery } from '../useQuery';
import { RichText } from '../../shared/RichText';
import { ExportDownloads } from '../../shared/ExportDownloads';
import { traceHref, useTrace, type Trace } from '../trace';
import { isBackendGap } from '../../../services/api/errors';
import { dateTime, matches, relativeTime } from '../../../utils/format';
import { CanvasNotice, CanvasSkeleton, SlideOver, useRoom } from '../room/RoomUi';
import { FacetCard, RunCanvas, useRunScene } from './ProcessFacet';
import { GraphCanvas } from './DependenciesFacet';
import { useAllTasksGraph } from './ExecutionFacet';
import type { DeliverableMark } from '../ProcessCanvas';
import type { RuntimeAdapter } from '../../../services/api/adapter';
import type { PageQuery } from '../../../types/domain';
import type { DeliverableRecord } from '../../../types/control';
import { tr, trn } from '../../../i18n';

const loadDeliverables = (a: RuntimeAdapter, q: PageQuery) => a.pageDeliverables(q);
const INPUT = 'h-8 rounded-md border border-[var(--cr-line)] bg-[var(--cr-node)] px-2 text-[13px] text-[var(--cr-text)]';

/**
 * Deliverables facet: each deliverable is placed on the canvas at the task (and so the stage) that
 * produced it: a document marker with a count, which opens the deliverable in the inspector. The
 * searchable, paged index slides in from the left. When the runtime has no deliverables index, the
 * canvas says so (no request is sent) and falls back to what it reports for the selected task.
 */
export function DeliverablesFacet() {
  const [trace, update] = useTrace();
  const room = useRoom();
  const index = usePaged(loadDeliverables, { limit: 50 });
  const scene = useRunScene(trace.run);
  const all = useAllTasksGraph();
  const gap = index.status === 'error' && isBackendGap(index.error);
  const marks = useMemo(() => {
    const m = new Map<string, DeliverableMark[]>();
    for (const d of index.items) m.set(d.taskId, [...(m.get(d.taskId) ?? []), { id: d.id, name: d.name }]);
    return m;
  }, [index.items]);
  const graphMarks = useMemo(() => ({ deliverables: marks }), [marks]);
  // With a run followed, the headline counts that run's deliverables (the canvas shows only it).
  const runId = scene.run?.id;
  const runCount = useMemo(() => (runId ? index.items.filter((d) => d.workflowRunId === runId).length : 0), [index.items, runId]);
  const byId = useMemo(() => new Map(index.items.map((d) => [d.id, d])), [index.items]);
  const pickDeliverable = useCallback((taskId: string, id: string) => {
    const d = byId.get(id);
    update({ deliverable: id, task: taskId, run: d?.workflowRunId ?? trace.run ?? null, agent: d?.producedBy ?? null, mission: d?.missionId ?? null });
  }, [byId, update, trace.run]);
  const pickTask = useCallback((id: string) => {
    const t = all.tasks.data?.find((x) => x.id === id);
    update({ task: id, run: t?.workflowRunId ?? trace.run ?? null, agent: t?.assignedAgent ?? null, mission: null, deliverable: marks.get(id)?.[0]?.id ?? null });
  }, [all.tasks.data, update, trace.run, marks]);

  return (
    <>
      {trace.run
        ? <RunCanvas scene={scene} mode="deliverables" trace={trace} onSelectTask={pickTask} deliverables={marks} onSelectDeliverable={pickDeliverable} />
        : all.tasks.status === 'loading' ? <CanvasSkeleton label={tr('Loading tasks')} />
          : all.tasks.status === 'error' ? <CanvasNotice><ErrorState error={all.tasks.error} onRetry={all.tasks.reload} /></CanvasNotice>
            : all.graph && <GraphCanvas graph={all.graph} mode="deliverables" selected={trace.task ?? null} onOpen={pickTask} marks={graphMarks} selectedDeliverable={trace.deliverable ?? null} onSelectDeliverable={pickDeliverable} label={tr('Deliverables map')} groupByRun />}

      <FacetCard label={tr('Deliverables summary')}>
        {index.status === 'loading' && <p className="text-[13px] text-[var(--cr-muted)]">{tr('Reading deliverables...')}</p>}
        {index.status === 'success' && (scene.run ? (
          <>
            <h2 className="text-[15px] font-semibold leading-snug">
              {runCount === 0
                ? (index.hasMore ? tr('No deliverable from {run} among those loaded.', { run: scene.run.name }) : tr('No deliverable from {run} yet.', { run: scene.run.name }))
                : index.hasMore ? trn(runCount, '{n} deliverable from {run} among those loaded.', '{n} deliverables from {run} among those loaded.', { run: scene.run.name })
                  : trn(runCount, '{n} deliverable from {run}.', '{n} deliverables from {run}.', { run: scene.run.name })}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--cr-muted)]">{index.hasMore
                ? tr('{total} in all, {n} loaded; the index lists the rest. Document markers sit on the task that produced them; select one to read it.', { total: index.total, n: index.items.length })
                : tr('{total} in all. Document markers sit on the task that produced them; select one to read it.', { total: index.total })}</p>
          </>
        ) : (
          <>
            <h2 className="text-[15px] font-semibold leading-snug">{trn(index.total, '{n} deliverable produced.', '{n} deliverables produced.')}</h2>
            <p className="mt-0.5 text-xs text-[var(--cr-muted)]">{index.hasMore
                ? tr('Document markers sit on the task that produced them; {n} loaded, the index lists the rest. Select one to read it.', { n: index.items.length })
                : tr('Document markers sit on the task that produced them. Select one to read it.')}</p>
          </>
        ))}
        {index.status === 'error' && (gap
          ? <div className="space-y-3"><GapNotice error={index.error}>{tr('Deliverables of one task are available: select a task on the canvas to see what the runtime reports for it.')}</GapNotice>{trace.task && <TaskDeliverables taskId={trace.task} trace={trace} />}</div>
          : <ErrorState error={index.error} onRetry={index.reload} />)}
      </FacetCard>

      {room.lists && (
        <SlideOver side="left" label={tr('Deliverables index')} title={tr('Deliverables index')} closeLabel={tr('Close the deliverables index')} onClose={() => room.setLists(false)} testId="lists-sheet">
          <Index index={index} gap={gap} trace={trace} onPick={(d) => update({ deliverable: d.id, task: d.taskId, run: d.workflowRunId, agent: d.producedBy, mission: d.missionId })} />
        </SlideOver>
      )}
    </>
  );
}

function Index({ index, gap, trace, onPick }: { index: ReturnType<typeof usePaged<DeliverableRecord>>; gap: boolean; trace: Trace; onPick: (d: DeliverableRecord) => void }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [onlyTask, setOnlyTask] = useState(true);
  const taskFilter = onlyTask ? trace.task ?? null : null;
  const rows = useMemo(() => index.items.filter((d) => (!taskFilter || d.taskId === taskFilter) && (!status || d.status === status) && matches(q, d.name, d.taskTitle, d.producedBy, d.id)), [index.items, taskFilter, status, q]);
  const statuses = useMemo(() => [...new Set(index.items.map((d) => d.status))].sort(), [index.items]);
  if (index.status === 'loading') return <Loading label={tr('Loading deliverables')} />;
  if (index.status === 'error') return gap ? <p className="text-[13px] text-[var(--cr-muted)]">{tr('The runtime does not list deliverables across tasks yet.')}</p> : <ErrorState error={index.error} onRetry={index.reload} />;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative min-w-[160px] flex-1">
          <span className="sr-only">{tr('Search deliverables')}</span>
          <Search aria-hidden className="pointer-events-none absolute left-2 top-2 size-4 text-[var(--cr-faint)]" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Name, task, agent')} className={`${INPUT} w-full pl-8`} />
        </label>
        <label><span className="sr-only">{tr('Status')}</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={INPUT}><option value="">{tr('Any status')}</option>{statuses.map((s) => <option key={s} value={s}>{s}</option>)}</select>
        </label>
        {trace.task && (
          <label className="inline-flex w-full items-center gap-2 text-xs text-[var(--cr-muted)]">
            <input type="checkbox" checked={onlyTask} onChange={(e) => setOnlyTask(e.target.checked)} className="size-4 accent-[var(--cr-accent)]" />
            {tr('Only from task')} <span className="font-mono text-[var(--cr-text)]">{trace.task}</span>
          </label>
        )}
      </div>
      <SearchScope paged={index} noun={tr('deliverables')} active={!!q || !!status || !!taskFilter} />
      {rows.length === 0 ? <EmptyState title={tr('No deliverable matches')}>{taskFilter ? tr('This task has not produced a deliverable in the loaded list.') : tr('Change the search or the status filter.')}</EmptyState> : (
        <ul aria-label={tr('Deliverables')} className="space-y-0.5">
          {rows.map((d) => (
            <li key={d.id}>
              <button type="button" aria-pressed={trace.deliverable === d.id} onClick={() => onPick(d)}
                className={`flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors ${trace.deliverable === d.id ? 'bg-[var(--cr-accent)]/15' : 'hover:bg-[var(--cr-ink)]/5'}`}>
                <FileText aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--cr-faint)]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px]">{d.name}</span>
                  <span className="block truncate text-[11.5px] text-[var(--cr-faint)]">v{d.latestVersion ?? '?'}, {d.producedBy ?? tr('unknown agent')}, {relativeTime(d.updatedAt)}</span>
                </span>
                <StatusBadge status={d.status} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2"><PageFooter paged={index} noun={tr('deliverables')} shown={rows.length} /></div>
    </>
  );
}

/** Live fallback: the deliverables GET /tasks/{id} reports for the selected task (no history, no content). */
function TaskDeliverables({ taskId, trace }: { taskId: string; trace: Trace }) {
  const detail = useAdapterQuery(`task:${taskId}`, (a) => a.getTask(taskId));
  return (
    <div>
      <p className="mb-1.5 text-xs text-[var(--cr-faint)]">{tr('From task')} <span className="font-mono">{taskId}</span>{tr(', as the runtime reports it')}</p>
      <QueryView q={detail} label={tr('Reading the task')}>
        {(d) => d.deliverables.length === 0 ? <p className="text-[13px] text-[var(--cr-muted)]">{tr('This task has not produced a deliverable.')}</p> : (
          <ul aria-label={tr('Task deliverables')} className="space-y-1">
            {d.deliverables.map((x) => (
              <li key={x.id} className="flex items-center gap-2 py-1 text-[13px]">
                <FileText aria-hidden className="size-4 text-[var(--cr-faint)]" />
                <span className="min-w-0 flex-1"><span className="block truncate">{x.name}</span><span className="block text-[11px] text-[var(--cr-faint)]">v{x.version ?? '?'}, {x.producedBy ?? tr('unknown agent')}, {dateTime(x.createdAt)}</span></span>
                <StatusBadge status={x.status} />
              </li>
            ))}
          </ul>
        )}
      </QueryView>
      <p className="mt-2 text-xs"><Link className={LINK} to={traceHref('execution', trace)}>{tr('Back to its execution')}</Link></p>
    </div>
  );
}

/** One deliverable: origin chain, content of the chosen version (as text), version history. Shown in the inspector. */
export function DeliverableDetail({ id }: { id: string }) {
  const rec = useAdapterQuery(`dlv:${id}`, (a) => a.getDeliverable(id));
  return (
    <QueryView q={rec} label={tr('Loading the deliverable')}
      gap={<>{tr('Open the task this deliverable came from in the Execution facet to see what the runtime reports about it.')}</>}>
      {(d) => <DetailBody d={d} />}
    </QueryView>
  );
}

function DetailBody({ d }: { d: DeliverableRecord }) {
  const [version, setVersion] = useState<number | null>(null);
  const v = version ?? d.latestVersion ?? d.versions[0]?.version ?? null;
  const origin: Trace = { run: d.workflowRunId ?? undefined, task: d.taskId, agent: d.producedBy ?? undefined, mission: d.missionId ?? undefined, deliverable: d.id };
  return (
    <div className="min-w-0 space-y-5" data-testid="deliverable-detail">
      <div>
        <div className="flex flex-wrap items-center gap-3"><h3 className="text-[15px] font-semibold">{d.name}</h3><StatusBadge status={d.status} /></div>
        <h4 className="mb-2 mt-3 text-xs text-muted">{tr('Where it came from')}</h4>
        <ol aria-label={tr('Origin, from plan to result')} className="flex flex-wrap items-stretch gap-1.5 text-[12.5px]">
          {d.workflowRunId && <OriginStep label={tr('Workflow run')} value={d.workflowRunId} to={traceHref('process', origin)} />}
          {d.stageKey && <OriginStep label={tr('Stage')} value={d.stageKey} to={traceHref('process', origin)} />}
          <OriginStep label={tr('Task')} value={d.taskTitle ?? d.taskId} to={traceHref('dependencies', origin)} />
          {d.producedBy && <OriginStep label={tr('Agent')} value={d.producedBy} to={traceHref('execution', { ...origin, mission: undefined })} />}
          {d.missionId && <OriginStep label={tr('Mission')} value={d.missionId} to={traceHref('execution', origin)} />}
          <OriginStep label={tr('Deliverable')} value={tr('version {n}', { n: v ?? '?' })} current />
        </ol>
      </div>
      {v !== null ? <ContentView id={d.id} version={v} /> : <p className="text-[13px] text-muted">{tr('No version stored.')}</p>}
      <section aria-labelledby="cr-versions-h">
        <h3 id="cr-versions-h" className="mb-1.5 text-[13px] font-semibold">{tr('Version history')} <span className="font-normal text-muted">{trn(d.versions.length, '{n} version', '{n} versions')}</span></h3>
        <ol aria-label={tr('Versions, newest first')} className="space-y-0.5">
          {d.versions.map((x) => (
            <li key={x.version}>
              <button type="button" aria-pressed={x.version === v} onClick={() => setVersion(x.version)}
                className={`w-full rounded-md px-2.5 py-2 text-left transition-colors ${x.version === v ? 'bg-primary/15' : 'hover:bg-[var(--cr-ink)]/5'}`}>
                <span className="block text-[13px] font-medium">{tr('Version {n}, {status}', { n: x.version, status: x.status.toLowerCase() })}</span>
                <span className="block text-[11.5px] text-faint">{dateTime(x.createdAt)}{x.producedBy ? `, ${x.producedBy}` : ''}</span>
                {x.summary && <span className="block text-xs text-muted">{x.summary}</span>}
              </button>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function OriginStep({ label, value, to, current }: { label: string; value: string; to?: string; current?: boolean }) {
  const body = <><span className="block text-[10.5px] text-faint">{label}</span><span className="block max-w-[320px] break-words">{value}</span></>;
  return (
    <li className="flex items-center">
      {to ? <Link to={to} className="rounded-md bg-surface-2 px-2.5 py-1 transition-colors hover:bg-surface-3">{body}</Link>
        : <span aria-current={current ? 'step' : undefined} className="rounded-md bg-primary/15 px-2.5 py-1">{body}</span>}
    </li>
  );
}

function ContentView({ id, version }: { id: string; version: number }) {
  const c = useAdapterQuery(`content:${id}@${version}`, (a) => a.getDeliverableContent(id, version));
  const [raw, setRaw] = useState(false);
  return (
    <section aria-labelledby="cr-content-h">
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <h3 id="cr-content-h" className="text-[13px] font-semibold">{tr('Content of version {n}', { n: version })} {c.status === 'success' && <span className="font-normal text-muted">{c.data.contentType}</span>}</h3>
        <button type="button" onClick={() => setRaw((v) => !v)} aria-pressed={raw} className="ml-auto rounded px-1.5 py-0.5 text-xs font-medium text-muted hover:bg-surface-3 hover:text-text">{raw ? tr('Formatted') : tr('Raw text')}</button>
      </div>
      <QueryView q={c} label={tr('Loading the content')}>
        {(x) => (
          <div className="rounded-md border border-border bg-surface-2">
            {/* Laid out for reading (RichText) or raw: markup in a deliverable is never interpreted. */}
            <div data-testid="deliverable-content" tabIndex={0} className="max-h-[480px] overflow-auto p-3.5">
              {raw ? <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-text">{x.text}</pre> : <RichText text={x.text} />}
            </div>
            {x.truncated && <p className="px-3 pb-2 text-xs text-warning">{tr('Only the beginning is shown: the runtime truncated this content.')}</p>}
          </div>
        )}
      </QueryView>
      <ExportDownloads id={id} version={version} />
    </section>
  );
}
