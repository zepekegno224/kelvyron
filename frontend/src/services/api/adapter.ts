import type {
  ActivityEvent, Agent, Approval, AttentionSummary, Page, PageQuery, TaskDetail, TaskGraph, TaskHistoryItem, Project, Provider, RuntimeStatus, SecurityReport, Session, Task, WorkflowRun,
} from '../../types/domain';
import type { RuntimeEvent } from '../../types/events';
import type { DeliverableContent, DeliverableRecord, ExecutionLog, WorkflowDefinition } from '../../types/control';

export type AdapterMode = 'live' | 'demo';

export interface ApprovalDecisionRequest {
  approvalId: string;
  decision: 'APPROVE' | 'REJECT';
  /** Human justification, sent to the backend for the audit log. */
  reason: string;
}

export interface EventSubscription {
  close(): void;
}

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'unsupported';

/**
 * Stable boundary between UI components and the Bootstrap Runtime.
 * Components never build requests themselves: they call this interface through hooks.
 * Implementations must not invent backend functionality: missing endpoints throw
 * ApiUnavailableError or OperationUnavailableError, never a fake success.
 */
export interface RuntimeAdapter {
  readonly mode: AdapterMode;
  getRuntimeStatus(): Promise<RuntimeStatus>;
  getSession(): Promise<Session>;
  /**
   * The list* methods return the first page only (up to 500 items, newest or most urgent first).
   * They serve context lookups (dashboards, detail drawers, the command palette). Pages that show a
   * list use the page* methods, and counters use getAttention, which is complete.
   */
  listProjects(): Promise<Project[]>;
  listAgents(): Promise<Agent[]>;
  listTasks(): Promise<Task[]>;
  listWorkflowRuns(): Promise<WorkflowRun[]>;
  listProviders(): Promise<Provider[]>;
  listApprovals(): Promise<Approval[]>;
  getSecurityReport(): Promise<SecurityReport>;
  listActivity(): Promise<ActivityEvent[]>;
  pageTasks(query?: PageQuery): Promise<Page<Task>>;
  pageWorkflowRuns(query?: PageQuery): Promise<Page<WorkflowRun>>;
  pageApprovals(query?: PageQuery): Promise<Page<Approval>>;
  pageActivity(query?: PageQuery): Promise<Page<ActivityEvent>>;
  /** Every pending approval and failed safety check, for the Brief, header and sidebar counters. */
  getAttention(): Promise<AttentionSummary>;
  /** One task with dependencies both ways, approvals, missions and deliverables. */
  getTask(id: string): Promise<TaskDetail>;
  pageTaskHistory(id: string, query?: PageQuery): Promise<Page<TaskHistoryItem>>;
  /** Dependency graph, bounded; with focus, one task's neighbourhood up to `depth` (1 to 5). */
  getTaskGraph(query?: { focus?: string | null; depth?: number }): Promise<TaskGraph>;
  /** Only succeeds through an authenticated backend approval service. */
  decideApproval(request: ApprovalDecisionRequest): Promise<Approval>;
  subscribe(onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription;

  // Control center read models. Not served by the current runtime API: the HTTP adapter throws
  // BackendGapError without sending a request, the demo adapter serves demonstration data.
  /** Process template of a workflow (proposed GET /workflows/{id}/definition). */
  getWorkflowDefinition(workflowId: string): Promise<WorkflowDefinition>;
  /** Bounded mission output (proposed GET /missions/{id}/log). */
  getExecutionLog(missionId: string, query?: { cursor?: string | null; limit?: number }): Promise<ExecutionLog>;
  /** Index of every deliverable, newest first (proposed GET /deliverables). */
  pageDeliverables(query?: PageQuery): Promise<Page<DeliverableRecord>>;
  /** One deliverable with origin and version history (proposed GET /deliverables/{id}). */
  getDeliverable(id: string): Promise<DeliverableRecord>;
  /** Text content of one version (proposed GET /deliverables/{id}/versions/{n}/content). */
  getDeliverableContent(id: string, version: number): Promise<DeliverableContent>;
}
