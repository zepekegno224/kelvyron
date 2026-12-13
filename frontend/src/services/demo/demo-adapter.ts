// DEMO ADAPTER. Isolated from production services. Serves static demonstration data,
// never executes operations and never emits a fake live event stream.
import type { ApprovalDecisionRequest, ConnectionState, EventSubscription, RuntimeAdapter } from '../api/adapter';
import { ApiUnavailableError, OperationUnavailableError } from '../api/errors';
import { MAX_PAGE_LIMIT } from '../api/mappers';
import { SORTS, paginate } from '../api/paging';
import { buildTaskDetail, buildTaskGraph } from '../../utils/taskGraph';
import type { AttentionSummary, PageQuery } from '../../types/domain';
import type { RuntimeEvent } from '../../types/events';
import * as data from './demo-data';
import { demoContent, demoDeliverableIndex, demoExecutionLogs, demoWorkflowDefinitions } from './demo-control';
import type { DeliverableRecord, ExecutionLog } from '../../types/control';

const DELIVERABLE_SORT = { tag: 'd', dirs: [-1, -1] as (1 | -1)[], key: (d: DeliverableRecord) => [d.updatedAt ?? '', d.id], status: (d: DeliverableRecord) => d.status };

const clone = <T>(value: T): T => structuredClone(value);
// Annotation summaries are derived from demoTaskNotes, as the runtime derives them from the task.
const tasks = [...data.demoTasks, ...data.demoArchiveTasks].map((t) => {
  const n = data.demoTaskNotes[t.id];
  const crit = n?.criteria ?? [];
  return {
    ...t, dueAt: t.dueAt ?? null, commentCount: n?.comments.length ?? 0, decisionCount: n?.comments.filter((c) => c.kind === 'decision').length ?? 0,
    criteriaSummary: { total: t.acceptanceCriteria.length, met: crit.filter((s) => s === 'MET').length, notMet: crit.filter((s) => s === 'NOT_MET').length },
    interventionApprovalId: t.interventionApprovalId ?? null,
  };
});
const runs = [...data.demoWorkflowRuns, ...data.demoArchiveWorkflowRuns];
const approvals = [...data.demoApprovals, ...data.demoArchiveApprovals];
const activity = [...data.demoActivity, ...data.demoArchiveActivity];
const FIRST = { limit: MAX_PAGE_LIMIT };

/** Same paging, sort orders and envelope as the live API, over the demo data. */
export class DemoRuntimeAdapter implements RuntimeAdapter {
  readonly mode = 'demo' as const;
  getRuntimeStatus = async () => clone(data.demoRuntimeStatus);
  getSession = async () => ({ authenticated: false, principal: null, expiresAt: null });
  listProjects = async () => clone(data.demoProjects);
  listAgents = async () => clone(data.demoAgents);
  listTasks = async () => clone(paginate(tasks, SORTS.tasks, FIRST).items);
  listWorkflowRuns = async () => clone(paginate(runs, SORTS.workflowRuns, FIRST).items);
  listProviders = async () => clone(data.demoProviders);
  listApprovals = async () => clone(paginate(approvals, SORTS.approvals, FIRST).items);
  getSecurityReport = async () => clone(data.demoSecurityReport);
  listActivity = async () => clone(paginate(activity, SORTS.activity, FIRST).items);
  pageTasks = async (q?: PageQuery) => clone(paginate(tasks, SORTS.tasks, q));
  pageWorkflowRuns = async (q?: PageQuery) => clone(paginate(runs, SORTS.workflowRuns, q));
  pageApprovals = async (q?: PageQuery) => clone(paginate(approvals, SORTS.approvals, q));
  pageActivity = async (q?: PageQuery) => clone(paginate(activity, SORTS.activity, q));
  getAttention = async (): Promise<AttentionSummary> => {
    const pending = approvals.filter((a) => a.status === 'PENDING').sort((x, y) => y.requestedAt.localeCompare(x.requestedAt));
    const failed = data.demoSecurityReport.capabilities.filter((c) => c.status === 'FAIL');
    return clone({ pendingApprovals: pending, pendingTotal: pending.length, failedChecks: failed, failedTotal: failed.length, truncated: false, generatedAt: new Date().toISOString() });
  };

  getTask = async (id: string) => {
    try { return clone(buildTaskDetail(tasks, id, { approvals, missions: data.demoMissions, deliverables: data.demoDeliverables, notes: data.demoTaskNotes })); }
    catch { throw new ApiUnavailableError('This task is not in the demonstration data.', '/tasks/{id}'); }
  };
  pageTaskHistory = async (id: string, q?: PageQuery) => {
    const t = tasks.find((x) => x.id === id);
    const rows = [
      ...(t?.history ?? []).map((h, i) => ({ id: `${id}:h${String(i).padStart(5, '0')}`, at: h.at, kind: 'transition' as const, from: h.from, to: h.to, by: h.by, reason: h.reason ?? null, type: null, message: null, severity: 'info' as const })),
      ...(data.demoTaskNotes[id]?.comments ?? []).map((c, i) => ({ id: `${id}:c${String(i).padStart(5, '0')}`, at: c.at ?? '', kind: 'comment' as const, from: null, to: null, by: c.by, reason: null, type: c.kind, message: c.text.slice(0, 300), severity: 'info' as const })),
      ...activity.filter((e) => e.subject === id).map((e) => ({ id: e.id, at: e.at, kind: 'audit' as const, from: null, to: null, by: null, reason: null, type: e.type, message: e.message, severity: e.severity })),
    ];
    return clone(paginate(rows, { tag: `h${id}`, dirs: [-1, -1], key: (h) => [h.at, h.id] }, q));
  };
  getTaskGraph = async (q: { focus?: string | null; depth?: number } = {}) => clone(buildTaskGraph(tasks, q));

  async decideApproval(_request: ApprovalDecisionRequest): Promise<never> {
    throw new OperationUnavailableError('Demo mode cannot decide approvals. Nothing was approved or rejected.');
  }

  getWorkflowDefinition = async (workflowId: string) => {
    const d = demoWorkflowDefinitions.get(workflowId);
    if (!d) throw new ApiUnavailableError('This workflow definition is not in the demonstration data.', '/workflows/{id}/definition');
    return clone(d);
  };
  getExecutionLog = async (missionId: string): Promise<ExecutionLog> => {
    const lines = demoExecutionLogs[missionId];
    if (!lines) throw new ApiUnavailableError('No log for this mission in the demonstration data.', '/missions/{id}/log');
    return clone({ missionId, lines, nextCursor: null, truncated: false });
  };
  pageDeliverables = async (q?: PageQuery) => clone(paginate(demoDeliverableIndex, DELIVERABLE_SORT, q));
  getDeliverable = async (id: string) => {
    const d = demoDeliverableIndex.find((x) => x.id === id);
    if (!d) throw new ApiUnavailableError('This deliverable is not in the demonstration data.', '/deliverables/{id}');
    return clone(d);
  };
  getDeliverableContent = async (id: string, version: number) => {
    const d = await this.getDeliverable(id);
    return clone(demoContent(d, version));
  };

  subscribe(_onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription {
    onState('unsupported');
    return { close: () => undefined };
  }
}
