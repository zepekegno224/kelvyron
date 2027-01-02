// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// DEMO ADAPTER. Isolated from production services. Serves static demonstration data,
// never executes operations and never emits a fake live event stream.
import type { ConnectionState, EventSubscription, RuntimeAdapter, UsageQuery } from '../api/adapter';
import { ApiUnavailableError, OperationUnavailableError } from '../api/errors';
import { MAX_PAGE_LIMIT } from '../api/mappers';
import { SORTS, paginate } from '../api/paging';
import { buildTaskDetail, buildTaskGraph } from '../../utils/taskGraph';
import type { AttentionSummary, MissionDetail, PageQuery, Session, TaskExecution, UsageGroup, UsageReport, WebAuthState } from '../../types/domain';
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
  getSession = async (): Promise<Session> => ({ authenticated: false, principal: null, expiresAt: null, kind: 'none', method: null, canDecide: false, idleExpiresAt: null });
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
  pageActivity = async (q?: PageQuery) => {
    // Scope to a run as the runtime does: events about the run or one of its tasks.
    const ids = q?.run ? new Set([q.run, ...tasks.filter((t) => t.workflowRunId === q.run).map((t) => t.id)]) : null;
    return clone(paginate(ids ? activity.filter((e) => !!e.subject && ids.has(e.subject)) : activity, SORTS.activity, q));
  };
  // Visible governance: same order and filters as GET /audit and GET /knowledge.
  pageAudit = async (q: PageQuery = {}) => {
    const rows = data.demoAudit.filter((e) => (!q.type || e.type === q.type || e.type.startsWith(`${q.type}.`)) && (!q.actor || e.actor === q.actor)
      && (!q.run || e.data.includes(`"${q.run}"`)));
    return clone(paginate(rows, { tag: `a${q.type ?? ''}|${q.actor ?? ''}|${q.run ?? ''}`, dirs: [-1], key: (e) => [e.seq] }, q));
  };
  getAuditIntegrity = async () => clone({ ...data.demoAuditIntegrity, checkedAt: new Date().toISOString() });
  pageKnowledge = async (q: PageQuery = {}) => clone(paginate(data.demoKnowledge.filter((k) => !q.kind || k.kind === q.kind),
    { tag: `k${q.kind ?? ''}`, dirs: [-1, -1], key: (k) => [k.updatedAt ?? '', k.id], status: (k) => k.status }, q));
  getPolicies = async () => clone(data.demoPolicies);
  getAttention = async (): Promise<AttentionSummary> => {
    const pending = approvals.filter((a) => a.status === 'PENDING').sort((x, y) => y.requestedAt.localeCompare(x.requestedAt));
    const failed = data.demoSecurityReport.capabilities.filter((c) => c.status === 'FAIL');
    const work = data.demoAttentionWork;
    return clone({ pendingApprovals: pending, pendingTotal: pending.length, work, workTotal: work.length, needsYouTotal: work.filter((w) => w.needsYou).length, failedChecks: failed, failedTotal: failed.length, truncated: false, generatedAt: new Date().toISOString() });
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

  // Demo mode never signs anyone in and never changes anything.
  getAuthState = async (): Promise<WebAuthState> => ({ mode: 'demo', rpId: null, enrolled: false, enrollmentOpen: false, totp: false, decisions: false, signedIn: false, storeIntegrity: 'UNKNOWN', storeLocked: false, approverDaemonRequired: false, readOnlyReason: null, installSteps: [] });
  private refuse(what: string): never { throw new OperationUnavailableError(`Demo mode cannot ${what}. Nothing was changed.`); }
  signInWithPasskey = async (_o?: unknown): Promise<never> => this.refuse('sign in');
  unlockPasskeyStore = async (_p?: unknown): Promise<never> => this.refuse('unlock the passkey store');
  enrollPasskey = async (_r?: unknown): Promise<never> => this.refuse('enroll a passkey');
  signInWithTotp = async (_r?: unknown): Promise<never> => this.refuse('sign in');
  signOut = async (): Promise<void> => undefined;
  prepareDecision = async (_r?: unknown): Promise<never> => { throw new OperationUnavailableError('Demo mode cannot decide approvals. Nothing was approved or rejected.'); };
  confirmDecision = async (_p?: unknown): Promise<never> => { throw new OperationUnavailableError('Demo mode cannot decide approvals. Nothing was approved or rejected.'); };
  prepareBatchDecision = async (_r?: unknown): Promise<never> => { throw new OperationUnavailableError('Demo mode cannot decide approvals. Nothing was approved.'); };
  confirmBatchDecision = async (_p?: unknown): Promise<never> => { throw new OperationUnavailableError('Demo mode cannot decide approvals. Nothing was approved.'); };
  startTaskMission = async (_taskId?: string): Promise<never> => this.refuse('start missions');
  answerTaskQuestion = async (_taskId?: string, _text?: string, _allowFiles?: boolean): Promise<never> => this.refuse('answer agent questions');
  runWorkflow = async (_runId?: string): Promise<never> => this.refuse('run workflows');
  stopWorkflow = async (_runId?: string): Promise<never> => this.refuse('stop workflows');
  checkObjectiveFolder = async (): Promise<never> => this.refuse('check the folder');
  checkObjectiveLogins = async (): Promise<never> => this.refuse('check the logins');
  createObjective = async (_r?: unknown): Promise<never> => this.refuse('start objectives');
  prepareObjective = async (_r?: unknown): Promise<never> => this.refuse('start objectives');
  confirmObjective = async (_p?: unknown): Promise<never> => this.refuse('start objectives');
  requestChanges = async (_id?: string, _f?: string, _t?: string[]): Promise<never> => this.refuse('send a plan back');
  cancelExecution = async (_executionId?: string): Promise<never> => this.refuse('cancel runs');
  // The demonstration data records no AI-provider run.
  pageExecutions = async (q?: PageQuery) => clone(paginate([] as TaskExecution[], { tag: 'x', dirs: [-1, -1], key: (x: TaskExecution) => [x.startedAt ?? '', x.id], status: (x: TaskExecution) => x.status }, q));
  sendMissionMessage = async (_missionId?: string, _text?: string): Promise<never> => this.refuse('message agents');
  cancelMission = async (_missionId?: string): Promise<never> => this.refuse('cancel missions');
  getUsage = async (q: UsageQuery = {}): Promise<UsageReport> => {
    const to = q.to ?? new Date().toISOString().slice(0, 10);
    const from = q.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
    const groups: UsageGroup[] = q.groupBy && q.groupBy !== 'provider' ? [] : clone(data.demoUsageGroups);
    const sum = (k: 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'reportedCostUsd' | 'estimatedCostUsd') => {
      const vals = data.demoUsageGroups.map((g) => g[k]).filter((v): v is number => v !== null);
      return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) * 1e6) / 1e6 : null;
    };
    const count = (k: 'calls' | 'failures' | 'usageReportedCalls' | 'usageUnreportedCalls' | 'reportedCostCalls' | 'estimatedCostCalls') => data.demoUsageGroups.reduce((a, g) => a + g[k], 0);
    return {
      from, to, groupBy: q.groupBy ?? 'provider', groups, truncated: false,
      totals: { calls: count('calls'), failures: count('failures'), usageReportedCalls: count('usageReportedCalls'), usageUnreportedCalls: count('usageUnreportedCalls'), inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), cacheReadTokens: sum('cacheReadTokens'), cacheWriteTokens: sum('cacheWriteTokens'), reportedCostUsd: sum('reportedCostUsd'), reportedCostCalls: count('reportedCostCalls'), estimatedCostUsd: sum('estimatedCostUsd'), estimatedCostCalls: count('estimatedCostCalls') },
      budgets: [{ scope: 'mission', subject: 'claude-code', capUsd: 2, actualUsd: 1.7, basis: 'reported', reportedUsd: null, level: 'warning', enforcement: 'per-mission cap passed to the agent CLI (demonstration)' }],
      alerts: [{ level: 'warning', scope: 'mission', subject: 'msn-demo-1', provider: 'claude-code', capUsd: 2, actualUsd: 1.7, basis: 'reported', message: 'Mission at 85% of its claude-code budget cap (demonstration).' }],
      notes: ['Demonstration data: not measured. Only the provider grouping is available in demo mode.'],
    };
  };
  getProviderSettings = async () => clone(data.demoProviderSettings);
  prepareProviderChange = async (_r?: unknown): Promise<never> => this.refuse('change provider keys or settings');
  confirmProviderChange = async (_p?: unknown): Promise<never> => this.refuse('change provider keys or settings');
  getProjectSettings = async () => clone(data.demoProjectSettings);
  prepareProjectSettingsChange = async (_c?: unknown): Promise<never> => this.refuse('change settings');
  confirmProjectSettingsChange = async (_p?: unknown): Promise<never> => this.refuse('change settings');
  getMission = async (missionId: string): Promise<MissionDetail> => {
    const m = data.demoMissions.find((x) => x.id === missionId);
    if (!m) throw new ApiUnavailableError('This mission is not in the demonstration data.', '/missions/{id}');
    const active = ['CREATED', 'VALIDATED', 'AUTHORIZED', 'RUNNING'].includes(m.status);
    return clone({ id: m.id, taskId: m.taskId, title: null, status: m.status, provider: m.provider, kind: m.kind, reason: m.reason, errorClass: null, parentMissionId: null, active, resumable: false, createdAt: m.createdAt, updatedAt: m.updatedAt, finishedAt: active ? null : m.updatedAt });
  };
  subscribeMission(_id: string, _after: number | null, _onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription {
    onState('unsupported');
    return { close: () => undefined };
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
  readTaskChange = async (_t?: string, _s?: string, _f?: unknown): Promise<never> => this.refuse('read the changed files');
  prepareTaskAccept = async (_t?: string, _e?: unknown, _n?: string): Promise<never> => this.refuse('review tasks');
  confirmTaskAccept = async (_p?: unknown): Promise<never> => this.refuse('review tasks');
  sendTaskBack = async (_t?: string, _s?: string, _c?: string): Promise<never> => this.refuse('review tasks');
  prepareDeliverableApproval = async (_i?: string, _v?: number, _e?: unknown, _n?: string): Promise<never> => this.refuse('approve deliverables');
  confirmDeliverableApproval = async (_p?: unknown): Promise<never> => this.refuse('approve deliverables');
  checkProviders = async (): Promise<never> => this.refuse('check the providers');
  runSecuritySelfTest = async (): Promise<never> => this.refuse('run the self-test');
  generateDeliverableExport = async (_id?: string, _version?: number, _format?: string, _draft?: boolean): Promise<never> => this.refuse('generate documents');
  downloadDeliverableExport = async (_id: string, _version: number, _name: string): Promise<Blob> => {
    throw new OperationUnavailableError('The demonstration data has no exported files.');
  };

  subscribe(_onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription {
    onState('unsupported');
    return { close: () => undefined };
  }
}
