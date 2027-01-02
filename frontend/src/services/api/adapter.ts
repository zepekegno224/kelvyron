// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type {
  ActivityEvent, Agent, FileChange, ProviderCheckRun, ReadFile, ReviewFileRef, TaskReviewBinding, TaskReviewResult, Approval, ApprovalDecisionKind, DecidedApproval, WorkflowChainResult, ProviderConfigBinding, ProviderSettings, ProjectSettings, ProjectSettingsBinding, UsageGroupBy, UsageReport, AttentionSummary, AuditEntry, AuditIntegrity, KnowledgeEntry, PolicySet, DecisionBinding, BatchDecisionBinding, ObjectiveBinding, DeliverableApprovalBinding, SelfTestRun, CreatedObjective, MissionActionResult, MissionDetail, Page, PageQuery, TaskDetail, TaskExecution, TaskGraph, TaskHistoryItem, Project, Provider, RuntimeStatus, SecurityReport, Session, Task, WebAuthState, WorkflowRun,
} from '../../types/domain';
import type { RuntimeEvent } from '../../types/events';
import type { DeliverableContent, DeliverableRecord, ExecutionLog, GeneratedExport, WorkflowDefinition } from '../../types/control';

export type AdapterMode = 'live' | 'demo';

export interface ApprovalDecisionRequest {
  approvalId: string;
  decision: ApprovalDecisionKind;
  /** Human justification, sent to the backend for the audit log. */
  reason: string;
  /** APPROVE only: grant lifetime (1 to 1440 minutes) and number of uses (1 to 10). */
  expiresInMinutes?: number;
  maxUses?: number;
  /** An autonomy mandate (run.autonomy): always 7 days (10080 minutes) and one use. */
  mandate?: boolean;
}

/** A prepared decision: the binding the passkey will sign and whether this browser verified its digest. */
export interface PreparedDecision {
  request: ApprovalDecisionRequest;
  stepUpId: string;
  binding: DecisionBinding;
  /** WebAuthn request options from the runtime (challenge = digest of the binding). */
  publicKey: Record<string, unknown>;
  /** The challenge equals SHA-256 of the canonical binding, recomputed in this browser (windowed: the binding matches the request). */
  digestVerified: boolean;
  /**
   * A passkey confirmed this session less than security.web.decisionWindowMinutes ago and the
   * request is SENSITIVE: the runtime records the decision without a new passkey prompt.
   */
  windowed: boolean;
}

/** Approve several pending requests with one confirmation. Destructive ones are refused. */
export interface BatchDecisionRequest {
  approvalIds: string[];
  reason: string;
  expiresInMinutes?: number;
  maxUses?: number;
}

export interface PreparedBatchDecision {
  request: BatchDecisionRequest;
  stepUpId: string;
  binding: BatchDecisionBinding;
  publicKey: Record<string, unknown>;
  digestVerified: boolean;
  windowed: boolean;
}

export interface BatchDecisionResult {
  decided: DecidedApproval[];
  /** Workflow runs that went on by themselves after the grants. */
  workflowsResumed: string[];
}

/** A new objective from the web UI. agentsDecide also grants the autonomy mandate (passkey, or the decision window). */
export interface NewObjectiveRequest {
  objective: string;
  agentsDecide: boolean;
  /** Spending limit shown in the mandate (USD), or null. */
  budgetUsd?: number | null;
}

/** Whether the project folder holds the latest version of its git remote (POST /objectives/folder). */
export interface FolderState {
  /** OFF: turned off in the settings. NONE: no git remote. UNKNOWN: the remote could not be asked. */
  state: 'OFF' | 'NONE' | 'CURRENT' | 'BEHIND' | 'UNKNOWN';
  /** The remote as a person knows it: its host, or its git name for a local address. */
  where: string | null;
  /** What the folder misses; commits is null when their number is not known. */
  branches: { name: string; commits: number | null }[];
  /** The git command that gets the latest version, or null. */
  command: string | null;
  cause: 'TIMEOUT' | 'ACCESS' | 'NETWORK' | 'OTHER' | null;
}

/** The login of an agent CLI on the computer of the runtime that ends soon (POST /objectives/logins). */
export interface EndingLogin {
  provider: string;
  expiresAt: string;
  expired: boolean;
  /** The command that signs in again. */
  command: string | null;
}

export interface PreparedTaskAccept {
  taskId: string;
  note: string;
  stepUpId: string;
  binding: TaskReviewBinding;
  publicKey: Record<string, unknown>;
  /** The binding names exactly this task, the result and the files the page read and this note, and the challenge is its digest. */
  digestVerified: boolean;
}

export interface PreparedDeliverableApproval {
  id: string;
  version: number;
  note: string;
  stepUpId: string;
  binding: DeliverableApprovalBinding;
  publicKey: Record<string, unknown>;
  /** The binding names exactly this version and content (SHA-256 shown by the runtime) and note, and the challenge is its digest. */
  digestVerified: boolean;
}

export interface PreparedObjective {
  request: NewObjectiveRequest;
  stepUpId: string;
  /** null when confirmAfter: nothing is signed before the objective exists. */
  binding: ObjectiveBinding | null;
  /**
   * Separate approver identity (daemon mode): the objective is created with the mandate pending, and
   * the person confirms the mandate next, like any decision (passkey checked by the approval daemon).
   */
  confirmAfter: boolean;
  publicKey: Record<string, unknown>;
  /** The binding names exactly this objective (SHA-256 recomputed here) and budget, and the challenge is its digest. */
  digestVerified: boolean;
  windowed: boolean;
}

/** A provider change from the web UI. The key (SET_KEY) stays in this object only until it is confirmed. */
export type ProviderChangeRequest =
  | { type: 'SET_KEY'; provider: string; value: string }
  | { type: 'REMOVE_KEY'; provider: string }
  | { type: 'SETTINGS'; values: Record<string, string | number | string[] | null> };

export interface PreparedProviderChange {
  request: ProviderChangeRequest;
  stepUpId: string;
  binding: ProviderConfigBinding;
  publicKey: Record<string, unknown>;
  /** The binding names exactly the requested change and the challenge is its digest, both checked in this browser. */
  digestVerified: boolean;
}

/** A change on the Settings page: settings by path (the task timeout in minutes) and agents to turn on or off. */
export interface ProjectSettingsChange { values: Record<string, string | number | null>; agents: Record<string, boolean> }

export interface PreparedProjectSettingsChange {
  request: ProjectSettingsChange;
  stepUpId: string;
  binding: ProjectSettingsBinding;
  publicKey: Record<string, unknown>;
  /** The binding names exactly the requested change and the challenge is its digest, both checked in this browser. */
  digestVerified: boolean;
}

/** `scope: 'all'`: every project of the runtime (workspaces), instead of the project shown. */
export interface UsageQuery { from?: string; to?: string; groupBy?: UsageGroupBy; scope?: 'project' | 'all' }

export interface EnrollRequest { code: string; passphrase: string; label: string }
export interface TotpRequest { code: string; passphrase: string }

export interface EventSubscription {
  close(): void;
}

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'unsupported';

/**
 * Stable boundary between UI components and the KELVYRON Runtime.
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
  // Visible governance: the audit log and its integrity, decisions and memory, the guard rules.
  pageAudit(query?: PageQuery): Promise<Page<AuditEntry>>;
  getAuditIntegrity(): Promise<AuditIntegrity>;
  pageKnowledge(query?: PageQuery): Promise<Page<KnowledgeEntry>>;
  getPolicies(): Promise<PolicySet>;
  /** One task with dependencies both ways, approvals, missions and deliverables. */
  getTask(id: string): Promise<TaskDetail>;
  pageTaskHistory(id: string, query?: PageQuery): Promise<Page<TaskHistoryItem>>;
  /** Dependency graph, bounded; with focus, one task's neighbourhood up to `depth` (1 to 5). */
  getTaskGraph(query?: { focus?: string | null; depth?: number }): Promise<TaskGraph>;
  // Web sign-in. Passkeys are created and used through the browser authenticator; the
  // adapter never stores a credential, and keeps the CSRF token of the session in memory only.
  getAuthState(): Promise<WebAuthState>;
  /** passphrase: the approver passphrase, needed for the first sign-in after a start when the in-process passkey store is locked. */
  signInWithPasskey(options?: { passphrase?: string }): Promise<Session>;
  /** In-process mode, signed in: opens the locked passkey store with the approver passphrase. */
  unlockPasskeyStore(passphrase: string): Promise<void>;
  enrollPasskey(request: EnrollRequest): Promise<Session>;
  signInWithTotp(request: TotpRequest): Promise<Session>;
  signOut(): Promise<void>;
  /**
   * Approval decisions: prepare (the runtime returns the exact binding to sign), show it, then
   * confirm with a passkey assertion over that binding. Only the backend result is shown.
   */
  prepareDecision(request: ApprovalDecisionRequest): Promise<PreparedDecision>;
  confirmDecision(prepared: PreparedDecision): Promise<DecidedApproval>;
  prepareBatchDecision(request: BatchDecisionRequest): Promise<PreparedBatchDecision>;
  confirmBatchDecision(prepared: PreparedBatchDecision): Promise<BatchDecisionResult>;
  // Missions from the web (human session only).
  /** Starts a task (agent mission, AI-provider run or decision gate); NOT_STARTABLE carries the reason. */
  startTaskMission(taskId: string): Promise<MissionActionResult>;
  /** Answers the question an agent asked about a task; its session goes on with the answer (POST /tasks/{id}/answer). allowFiles also lets it change the files its question names. */
  answerTaskQuestion(taskId: string, text: string, allowFiles?: boolean): Promise<MissionActionResult>;
  // The review of a task by a person. Accepting is confirmed with the passkey over a binding that
  // names the result the page read; sending back gives the comment to the agent and approves nothing.
  /** The content of one changed file of a task in review (POST /tasks/{id}/change). */
  readTaskChange(taskId: string, resultSha256: string, file: ReviewFileRef): Promise<FileChange>;
  /** expected.read: the files the page showed; what is signed covers their content. */
  prepareTaskAccept(taskId: string, expected: { resultSha256: string; read?: ReadFile[] }, note: string): Promise<PreparedTaskAccept>;
  confirmTaskAccept(prepared: PreparedTaskAccept): Promise<TaskReviewResult>;
  sendTaskBack(taskId: string, resultSha256: string, text: string): Promise<TaskReviewResult>;
  /** Chains a workflow run: ready tasks start, and each finished task starts the next ones, until a gate, review, failure or nothing is ready. */
  runWorkflow(runId: string): Promise<WorkflowChainResult>;
  /** Stops a chain started from the web: the running step is cancelled and no further one starts. */
  stopWorkflow(runId: string): Promise<WorkflowChainResult>;
  /** Asks the git remote of the folder whether it has a newer version. Changes nothing in the folder. */
  checkObjectiveFolder(): Promise<FolderState>;
  /** The logins the agents need that end soon: an objective started now would stop on them. */
  checkObjectiveLogins(): Promise<EndingLogin[]>;
  /** Starts an objective the person decides (no confirmation needed). */
  createObjective(request: NewObjectiveRequest): Promise<CreatedObjective>;
  /** "Let the agents decide": prepare the mandate confirmation, then confirm it (passkey, or none inside the window). */
  prepareObjective(request: NewObjectiveRequest): Promise<PreparedObjective>;
  confirmObjective(prepared: PreparedObjective): Promise<CreatedObjective>;
  /**
   * Sends the plan and its tasks back to the author with a comment (instead of rejecting them).
   * At the acceptance of the delivered work, `tasks` names the tasks the agents redo (their keys).
   */
  requestChanges(runId: string, feedback: string, tasks?: string[]): Promise<void>;
  /**
   * Multi-project: chooses the project every request acts on (its id; null: the server's own).
   * Absent in demo mode. `onProjectLost` is called when the server no longer knows the chosen one.
   */
  setProject?(id: string | null): void;
  readonly currentProject?: string | null;
  onProjectLost?: (() => void) | null;
  /** Called when the runtime answers 401 for the session (missing or expired): the page re-checks it. Absent in demo mode. */
  onUnauthorized?: (() => void) | null;
  /** Cancels a running AI-provider run held by the serving runtime (POST /executions/{id}/cancel). */
  cancelExecution(executionId: string): Promise<TaskExecution>;
  /** Runs of the AI executor, newest first (GET /executions). */
  pageExecutions(query?: PageQuery): Promise<Page<TaskExecution>>;
  sendMissionMessage(missionId: string, text: string): Promise<MissionActionResult>;
  cancelMission(missionId: string): Promise<MissionDetail>;
  getMission(missionId: string): Promise<MissionDetail>;
  /** Live output of one mission (SSE ?mission=ID), resuming after `after` (a log sequence number). */
  subscribeMission(missionId: string, after: number | null, onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription;
  subscribe(onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription;

  /** Token and cost consumption (GET /usage); null fields mean not reported. */
  getUsage(query?: UsageQuery): Promise<UsageReport>;
  /** Providers with key state (never a key) and the editable settings (GET /providers/settings). */
  getProviderSettings(): Promise<ProviderSettings>;
  /** Provider keys and settings: prepare (the runtime returns the binding), show it, confirm with a passkey. */
  prepareProviderChange(request: ProviderChangeRequest): Promise<PreparedProviderChange>;
  confirmProviderChange(prepared: PreparedProviderChange): Promise<ProviderSettings>;
  /** GET /settings: the project settings the Settings page may change, and the agent roles. */
  getProjectSettings(): Promise<ProjectSettings>;
  prepareProjectSettingsChange(change: ProjectSettingsChange): Promise<PreparedProjectSettingsChange>;
  confirmProjectSettingsChange(prepared: PreparedProjectSettingsChange): Promise<ProjectSettings>;

  // Control center read models. The HTTP adapter reads them from the runtime and throws
  // BackendGapError when the runtime predates the endpoint; the demo adapter serves demonstration data.
  /** Process template of a workflow (GET /workflows/{id}/definition). */
  getWorkflowDefinition(workflowId: string): Promise<WorkflowDefinition>;
  /** Bounded mission output (GET /missions/{id}/log). */
  getExecutionLog(missionId: string, query?: { cursor?: string | null; limit?: number }): Promise<ExecutionLog>;
  /** Index of every deliverable, newest first (GET /deliverables). */
  pageDeliverables(query?: PageQuery): Promise<Page<DeliverableRecord>>;
  /** One deliverable with origin and version history (GET /deliverables/{id}). */
  getDeliverable(id: string): Promise<DeliverableRecord>;
  /** Text content of one version (GET /deliverables/{id}/versions/{n}/content). */
  getDeliverableContent(id: string, version: number): Promise<DeliverableContent>;
  /** A recorded publication export, as a file to save (GET /deliverables/{id}/versions/{n}/exports/{name}). */
  downloadDeliverableExport(id: string, version: number, name: string): Promise<Blob>;
  /** Generates the publication export of a version (POST /deliverables/{id}/versions/{n}/export); a version that is not approved is exported as a working draft. */
  generateDeliverableExport(id: string, version: number, format: 'pdf' | 'html', draft: boolean): Promise<GeneratedExport>;
  /** Approve a version for publication: prepare the passkey confirmation (it names the version and its content hash), then confirm it. */
  prepareDeliverableApproval(id: string, version: number, expected: { sha256: string | null }, note: string): Promise<PreparedDeliverableApproval>;
  confirmDeliverableApproval(prepared: PreparedDeliverableApproval): Promise<void>;
  /** Runs the isolation self-test on the runtime host and records it (POST /security/self-test). */
  runSecuritySelfTest(): Promise<SelfTestRun>;
  /** Asks every provider whether it is there and accepts this computer. Sends no prompt; changes no setting. */
  checkProviders(): Promise<ProviderCheckRun>;
}
