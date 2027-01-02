// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Domain types for the KELVYRON Runtime, aligned with schemas/*.schema.json in the repository.
// These are read models for display. The frontend never computes orchestration decisions.

export type OperatingMode = 'GENERIC_MODE' | 'PROJECT_MODE' | 'STARTUP_MODE' | 'CUSTOM_MODE';
export type InteractionModel = 'CLI_FIRST' | 'AGENT_FIRST';

export const PROJECT_TYPES = [
  'SOFTWARE_PROJECT', 'BUSINESS_PROJECT', 'STARTUP_PROJECT', 'DOCUMENTATION_PROJECT',
  'INFRASTRUCTURE_PROJECT', 'MIXED_PROJECT', 'EMPTY_WORKSPACE', 'UNKNOWN_PROJECT',
] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];

export const TASK_STATUSES = ['DRAFT', 'READY', 'BLOCKED', 'RUNNING', 'REVIEW', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const APPROVAL_CLASSES = ['READ_ONLY', 'LOCAL_WRITE', 'SENSITIVE', 'DESTRUCTIVE', 'EXTERNAL'] as const;
export type ApprovalClass = (typeof APPROVAL_CLASSES)[number];

export const APPROVAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'REVOKED', 'CONSUMED', 'EXPIRED'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** Explicit verification status. Anything not verified is UNKNOWN, never PASS. */
export const VERIFICATION_STATUSES = ['PASS', 'FAIL', 'SKIP', 'UNKNOWN'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export type WorkflowRunStatus = 'PENDING' | 'RUNNING' | 'BLOCKED' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export type StageKind = 'SEQUENTIAL' | 'PARALLEL';
export type AgentStatus = 'ACTIVE' | 'IDLE' | 'INACTIVE';
export type Availability = 'AVAILABLE' | 'UNAVAILABLE' | 'NOT_CONFIGURED' | 'UNKNOWN';
export type AuthStatus = 'AUTHENTICATED' | 'NOT_AUTHENTICATED' | 'NOT_REQUIRED' | 'UNKNOWN';
export type ProviderKind = 'ai' | 'agent';
export type Severity = 'info' | 'warning' | 'error' | 'critical';
export type EventCategory = 'runtime' | 'agent' | 'task' | 'workflow' | 'provider' | 'approval' | 'security';

export interface RuntimeCapabilities {
  /** Server pushes typed events (SSE). */
  events: boolean;
  /** Approval decisions are accepted through the authenticated approval service. */
  approvalDecisions: boolean;
  /** In-process mode without the opt-in, web decisions and key changes need the separate approver identity. */
  approverDaemonRequired?: boolean;
  /** Missions can be started, messaged and cancelled from a signed-in web session. */
  missions: boolean;
  /** The runtime serves web sign-in (passkeys, optional TOTP). */
  webAuth: boolean;
  /** Answering, from the web, the question an agent asked about its task (POST /tasks/{id}/answer). */
  agentQuestions: boolean;
  /** GET /usage: token and cost consumption from the usage ledger. */
  usage: boolean;
  /** Provider keys and settings can be changed from a signed-in session with a passkey per change. */
  providerConfig: boolean;
  /** Project settings and agent roles can be changed from the Settings page (passkey per change). */
  projectSettings: boolean;
  /** AI-provider tasks (and decision gates) can be started from a signed-in session, not only agent missions. */
  taskRuns: boolean;
  /** A running AI-provider call can be cancelled from a signed-in session (POST /executions/{id}/cancel). */
  executionCancel: boolean;
  /** A whole workflow run can be chained from a signed-in session (POST /workflow-runs/{id}/run and /stop). */
  workflowRuns: boolean;
  /** Generate the publication export (PDF or HTML) of a deliverable version from the web UI. */
  deliverableExport: boolean;
  /** Approve a deliverable version from the web UI (passkey per approval). */
  deliverableApproval: boolean;
  /** Accept the result of a task in review from the web UI (passkey per result). */
  taskReview: boolean;
  /** Run the isolation self-test from the Security page. */
  securitySelfTest: boolean;
}

export interface RuntimeStatus {
  version: string;
  available: boolean;
  storage: 'sqlite' | 'file' | 'unknown';
  interactionModel: InteractionModel | null;
  /** Project language (config "language"), or null when not set: the default of the interface language. */
  language: 'en' | 'fr' | null;
  capabilities: RuntimeCapabilities;
  warnings: string[];
  checkedAt: string;
}

export interface Session {
  authenticated: boolean;
  principal: string | null;
  expiresAt: string | null;
  /** human: signed in in the browser (can act); token: the read-only bearer token; none: demo or unknown. */
  kind: 'human' | 'token' | 'none';
  method: 'webauthn' | 'totp' | 'bearer' | null;
  /** A passkey is enrolled and web decisions are on: decisions can be confirmed from this session. */
  canDecide: boolean;
  idleExpiresAt: string | null;
}

/** GET /auth/status: public sign-in state (no secret). */
export interface WebAuthState {
  mode: 'in-process' | 'daemon' | 'demo';
  rpId: string | null;
  enrolled: boolean;
  enrollmentOpen: boolean;
  totp: boolean;
  decisions: boolean;
  signedIn: boolean;
  /**
   * In-process mode: integrity of the local passkey store, sealed with a key derived from
   * the approver passphrase. LOCKED: the first passkey sign-in after a server start also needs the
   * passphrase. 'DAEMON' in daemon mode, 'UNKNOWN' from older runtimes.
   */
  storeIntegrity: 'EMPTY' | 'UNSEALED' | 'LOCKED' | 'VALID' | 'TAMPERED' | 'DAEMON' | 'UNKNOWN';
  storeLocked: boolean;
  /** In-process mode without security.web.allowInProcessDecisions: decisions and key changes are read-only. */
  approverDaemonRequired: boolean;
  readOnlyReason: string | null;
  /** Exact commands to install the separate approver identity (shown when approverDaemonRequired). */
  installSteps: string[];
}

export type ApprovalDecisionKind = 'APPROVE' | 'REJECT' | 'REVOKE';

/** Exactly what a decision step-up signs (the server binding, shown to the person before signing). */
export interface DecisionBinding {
  v: 1;
  kind: string;
  rpId: string;
  nonce: string;
  issuedAt: string;
  notAfter: string;
  decision: ApprovalDecisionKind;
  approval: { id: string; action: string; target: string; environment: string; scope: string; class: string; context: { taskId?: string; missionId?: string } | null };
  grant: { expiresInMinutes: number; maxUses: number } | null;
  reason: string;
}

/** What one passkey signs to approve several requests at once: the exact list, one grant. */
/** What the passkey signs to let the agents decide for a new objective (the autonomy mandate). */
export interface ObjectiveBinding {
  v: 1;
  kind: string;
  rpId: string;
  nonce: string;
  issuedAt: string;
  notAfter: string;
  action: 'run.autonomy';
  objective: { sha256: string; length: number };
  budgetUsd: number | null;
}

/** What the passkey signs when a person approves a deliverable version for publication. */
export interface DeliverableApprovalBinding {
  v: 1;
  kind: string;
  rpId: string;
  nonce: string;
  issuedAt: string;
  notAfter: string;
  action: 'deliverable.approve';
  deliverable: { id: string; slug: string; version: number; name: string; contentSha256: string };
  note: string;
}

/** What the passkey signs when a person accepts the result of a task in review. */
export interface TaskReviewBinding {
  v: 1;
  kind: string;
  rpId: string;
  nonce: string;
  issuedAt: string;
  notAfter: string;
  action: 'task.accept';
  task: { id: string; title: string; resultSha256: string; sensitiveFiles: number };
  /** The files opened on the page: how many, and the SHA-256 of their list (ReadFile[]). null: none. */
  read: { files: number; sha256: string } | null;
  note: string;
}

/** A file of a review is named by its place in one of its two lists, never by a path. */
export interface ReviewFileRef { list: 'sensitive' | 'changed'; index: number }
/** A file as the page read it. Accepting is refused when it changed since. */
export interface ReadFile extends ReviewFileRef { sha256: string }

export interface FileState { kind: 'FILE' | 'LINK' | 'FOLDER' | 'SPECIAL'; executable: boolean; target: string | null }
export interface ChangedLine {
  op: ' ' | '+' | '-';
  /** Line numbers in the saved version and now; null on the side that does not have the line. */
  before: number | null;
  after: number | null;
  /** Masked values are written [REDACTED:KIND]. */
  text: string;
  /** Characters at the end of the line that are not in text. */
  cut: number;
}
/** What changed in one file, against the last version saved in git. */
export interface FileChange extends ReadFile {
  /** NEW: that version does not have the file. NO_GIT: nothing was ever saved. UNKNOWN: git did not answer. */
  base: 'GIT' | 'NEW' | 'NO_GIT' | 'UNKNOWN';
  before: FileState | null;
  after: FileState | null;
  /** NONE: no text on either side. NOTE: a remark of KELVYRON in the list, not a file. */
  content: 'TEXT' | 'SECRET' | 'TOO_LARGE' | 'BINARY' | 'UNREADABLE' | 'NONE' | 'NOTE';
  hunks: { lines: ChangedLine[] }[];
  added: number;
  removed: number;
  /** Lines left out of the hunks. */
  notShown: number;
  masked: number;
  /** Only the line break at the end of the file came or went. */
  lastBreak: boolean;
}

export type PersonReviewWhy = 'SENSITIVE' | 'SENT_BACK' | 'POLICY' | 'UNDECIDED';
/** What a person has to know to review a task that waits for them. */
export interface PersonReview {
  /** SENSITIVE: files that tools run or obey changed; SENT_BACK: redone as they asked; POLICY: the task asks for a person; UNDECIDED: the checks could not settle it. */
  why: PersonReviewWhy;
  /** The list is cut at 50 names; total is the real number. */
  sensitive: { total: number; files: string[] };
  changed: { total: number; files: string[] };
  /** Mandatory checks that failed: then the page cannot accept. */
  failedChecks: string[];
  /** Names the result that was read; accepting or sending back another one is refused. */
  resultSha256: string;
  sentBack: Array<{ round: number; text: string; by: string; at: string | null }>;
  /** Why the work cannot be sent back, or null. */
  cannotSendBack: string | null;
}

/** What followed a review: the run that went on, or the start of a task that belongs to no run. */
export interface TaskReviewResult {
  status: string;
  workflowResumed: string | null;
  started: MissionActionResult | null;
}

/** Result of "Check now" (POST /providers/check): what each provider answered. */
export interface ProviderCheckRun { at: string; providers: { id: string; kind: ProviderKind; status: string }[] }

/** Result of "Run the self-test" (POST /security/self-test). */
export interface SelfTestRun {
  at: string;
  recorded: boolean;
  detail: string | null;
  results: Record<string, 'PASS' | 'FAIL' | 'SKIP'>;
}

export interface BatchDecisionBinding {
  v: 1;
  kind: string;
  rpId: string;
  nonce: string;
  issuedAt: string;
  notAfter: string;
  decision: 'APPROVE';
  approvals: DecisionBinding['approval'][];
  grant: { expiresInMinutes: number; maxUses: number };
  reason: string;
}

/** Result of POST /tasks/{id}/run and /missions/{id}/messages. */
export interface MissionActionResult {
  status: string;
  missionId: string | null;
  approvalId: string | null;
  taskId: string | null;
  reason: string | null;
  /** The execution record of an AI-executor run (null for agent missions). */
  executionId?: string | null;
  /** ai | agent | gate ... as the runtime classifies the task. */
  executor?: string | null;
  /** The run was cancelled before it finished. */
  cancelled?: boolean;
}

/** Why a task can or cannot be started now (GET /tasks/{id} startability, POST /tasks/{id}/run 409 NOT_STARTABLE). */
export const STARTABILITY_CODES = ['READY', 'RETRY', 'PROVIDER_UNAVAILABLE', 'APPROVAL_DECIDED', 'RUNNING', 'DEPENDENCIES', 'APPROVAL_PENDING', 'BLOCKED', 'REVIEW', 'FINISHED', 'DRAFT', 'RETRIES_EXHAUSTED', 'AGENT_FIRST', 'AGENT_SCOPE', 'CLI_ONLY', 'QUESTION', 'UNKNOWN'] as const;
export type StartabilityCode = (typeof STARTABILITY_CODES)[number];
export interface StartBlocker { id: string; title: string | null; status: TaskStatus | null; missing: boolean }
export interface TaskStartability {
  canStart: boolean;
  code: StartabilityCode;
  /** The precise reason in words (null when it simply can start). */
  reason: string | null;
  /** retry: starting first returns a FAILED task to READY. */
  action: 'start' | 'retry';
  executor: string;
  blockingTasks: StartBlocker[];
  approvalId: string | null;
  executionId: string | null;
  missionId: string | null;
  /** The CLI command for whoever acts in a terminal. */
  command: string | null;
}

/** Who would execute an AI-type task now (hint, no provider probed): the AI provider layer or a read-only agent mission. */
export interface ExecutionPlan {
  executor: 'ai' | 'agent' | 'blocked';
  provider: string | null;
  mode: string | null;
  reason: string;
  keyedProviders: string[];
  localProviders: string[];
}

export const EXECUTION_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'BLOCKED', 'INTERRUPTED'] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];
export const ATTEMPT_STATUSES = ['running', 'succeeded', 'invalid-output', 'failed', 'cancelled'] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

/** One model call (or one read-only mission) of an execution. Errors are redacted and short. */
export interface ExecutionAttempt {
  attempt: number | null;
  provider: string | null;
  model: string | null;
  /** primary, escalation or fallback. */
  role: string;
  status: AttemptStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  errorClass: string | null;
  error: string | null;
  issues: string[];
}

/** A run of the AI executor (GET /tasks/{id} executions, GET /executions, GET /executions/{id}). */
export interface TaskExecution {
  id: string;
  taskId: string | null;
  taskTitle: string | null;
  taskType: string | null;
  /** ai: the AI provider layer; agent: a read-only agent mission. */
  executor: 'ai' | 'agent';
  status: ExecutionStatus;
  startedAt: string | null;
  updatedAt: string | null;
  finishedAt: string | null;
  actor: string | null;
  selection: { executor: 'ai' | 'agent' | 'none'; provider: string | null; mode: string | null; reason: string | null; keyedProviders: string[]; localProviders: string[]; agentUnavailable: string | null } | null;
  /** Upper bound of attempts (every model of the chain retried as often as allowed). */
  maxAttempts: number | null;
  current: { attempt: number | null; provider: string | null; model: string | null; role: string; startedAt: string | null } | null;
  attempts: ExecutionAttempt[];
  missionId: string | null;
  cancellable: boolean;
  cancelUnavailableReason: string | null;
  cancelRequested: { by: string | null; at: string | null } | null;
  errorClass: string | null;
  error: string | null;
  taskOutcome: string | null;
  approvalId: string | null;
}

/** GET /missions/{id}. */
export interface MissionDetail {
  id: string;
  taskId: string | null;
  title: string | null;
  status: string;
  provider: string | null;
  kind: string | null;
  reason: string | null;
  errorClass: string | null;
  parentMissionId: string | null;
  active: boolean;
  resumable: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  finishedAt: string | null;
}

export interface Project {
  id: string;
  name: string;
  /** Workspace reference, as provided by the backend. May be redacted. */
  root: string;
  mode: OperatingMode;
  type: ProjectType;
  classificationConfidence: number | null;
  status: 'ACTIVE' | 'IDLE' | 'ARCHIVED';
  objective: string | null;
  activeWorkflowRun: string | null;
  lastActivityAt: string | null;
  /** Multi-project: the project the server was started in (none when it runs without a project). */
  served: boolean;
  /** Multi-project: the project the page is showing (the one requests act on). */
  current: boolean;
  /** How many things wait for a person in this project (approvals, reviews, failures), when known. */
  waiting: number | null;
}

export interface Task {
  id: string;
  title: string;
  objective: string;
  projectId: string;
  type: string;
  mode: OperatingMode;
  status: TaskStatus;
  priority: number;
  assignedAgent: string | null;
  provider: string | null;
  dependencies: string[];
  expectedOutputs: string[];
  acceptanceCriteria: string[];
  workflowRunId: string | null;
  attempts: number;
  history: TaskHistoryEntry[];
  createdAt: string;
  updatedAt: string;
  /** Why the runtime blocked the task, as it recorded it ("dependencies", "awaiting approval ...", ...). */
  blockedReason?: string | null;
  /** Due date, ISO 8601 (YYYY-MM-DD or a zoned date-time). Absent or null when none is set. */
  dueAt?: string | null;
  /** Number of comments and decisions recorded on the task. */
  commentCount?: number;
  decisionCount?: number;
  /** Acceptance criteria status counts (the per-criterion list is in TaskDetail). */
  criteriaSummary?: CriteriaSummary | null;
  /** The approval request a BLOCKED task waits for, if any. */
  interventionApprovalId?: string | null;
}

export interface CriteriaSummary { total: number; met: number; notMet: number }

export const CRITERION_STATUSES = ['PENDING', 'MET', 'NOT_MET'] as const;
export type CriterionStatusValue = (typeof CRITERION_STATUSES)[number];

/** One acceptance criterion with its recorded status (index is 0-based). */
export interface CriterionStatus {
  index: number; criterion: string; status: CriterionStatusValue; by: string | null; at: string | null; note: string | null;
  /** What the last attempt says of it, shown when nothing is marked. Absent from older runtimes. */
  outcome?: 'MET' | 'NOT_MET' | 'NOT_CHECKED' | null;
  /** KELVYRON verified the outcome itself (a command, a file), rather than the executor reporting it. */
  checked?: boolean;
}

/** A comment or decision on a task. The text is untrusted: always render it as plain text. */
export interface TaskComment {
  id: string; kind: 'comment' | 'decision'; text: string; by: string; at: string | null;
}

/** Link from a BLOCKED task to the approval request it waits for. */
export interface TaskIntervention {
  kind: 'approval'; approvalId: string; found: boolean; status: string | null; action: string | null; target: string | null;
}

export interface TaskHistoryEntry {
  at: string;
  from: TaskStatus | null;
  to: TaskStatus;
  by: string;
  reason?: string;
}

export interface WorkflowStage {
  key: string;
  title: string;
  kind: StageKind;
  status: TaskStatus;
  taskIds: string[];
  agents: string[];
  dependsOn: string[];
  gate?: string | null;
}

export interface ValidationResult {
  rule: string;
  status: VerificationStatus;
  detail?: string;
}

export interface AutoRetry {
  taskId: string;
  retry: number;
  of: number;
  at: string | null;
  errorClass: string;
}

/** Why a failed task of a run failed, as the runtime recorded it. */
export interface TaskFailure {
  taskId: string;
  reason: string;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  name: string;
  projectId: string;
  status: WorkflowRunStatus;
  progress: number;
  currentStage: string | null;
  stages: WorkflowStage[];
  validation: ValidationResult[];
  blockers: string[];
  startedAt: string | null;
  updatedAt: string;
  /** What the person asked for (kelvyron plan "objective"); null from an older runtime. */
  objective?: string | null;
  /**
   * A chain started from the web ("Run the workflow", or resumed after a web approval) still running
   * in the server: each finished task starts the ready ones after it. Null when none (a chain run
   * with "kelvyron run --workflow" in a terminal is not reported).
   */
  chain?: WorkflowChain | null;
  /** The run's autopilot, persisted (null: never set, the run is started by hand). */
  autopilot?: RunAutopilot | null;
  /** The autonomy mandate of the run ("let the agents decide"); null: the person decides. */
  autonomy?: RunAutonomy | null;
  /** false: the run changed code and KELVYRON ran no test or command on it itself. null or absent: not applicable or not reported. */
  commandsRunByKelvyron?: boolean | null;
  /** Failed tasks KELVYRON will try again by itself (autopilot on), with when the next attempt is due. */
  autoRetries?: AutoRetry[] | null;
  failures?: TaskFailure[] | null;
  /** How the agents deliberated at each gate (critiques, revisions, escalation), by gate key. */
  deliberation?: Record<string, GateDeliberation> | null;
}

export interface RunAutonomy {
  approvalId: string;
  /** ACTIVE: the agents decide; otherwise the mandate was revoked, expired or rejected. */
  status: 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'CONSUMED' | 'REJECTED' | 'PENDING';
  until: string | null;
  by: string | null;
  grantedAt: string | null;
}

export interface DeliberationEntry {
  at: string | null;
  /** critic: reviewed; author: revised the plan; person: sent it back with a comment; system: escalation or error. */
  role: 'critic' | 'author' | 'person' | 'system';
  agent: string | null;
  provider: string | null;
  verdict: 'agree' | 'revise' | null;
  /** The provider that failed before this one took the review over (a relay), if any. */
  relayedFrom?: string | null;
  /** The relayed review was done by the provider that wrote the work. */
  sameProviderAsAuthor?: boolean;
  summary: string;
  issues: string[];
}

export interface GateDeliberation {
  revisions: number;
  critiques: number;
  escalated: boolean;
  /** A person sent the plan back; the author revises it at the next step of the run. */
  revisionPending: boolean;
  entries: DeliberationEntry[];
}

/** POST /objectives: the run created, and its mandate when the agents decide. */
export interface CreatedObjective {
  runId: string;
  workflowId: string;
  /** ACTIVE: granted with the objective. PENDING (daemon mode): the person confirms it next, which starts the run. */
  autonomy: { approvalId: string; status: 'ACTIVE' | 'PENDING'; until: string | null } | null;
  started: WorkflowChainResult | null;
  warning: string | null;
}

export interface RunAutopilot {
  enabled: boolean;
  by: string | null;
  since: string | null;
  budgetUsd: number | null;
  pausedReason: string | null;
  pausedAt: string | null;
  spentUsd: number;
  uncostedCalls: number;
}

/** The approval as decided, and the workflow run that continued by itself because of it (if any). */
export type DecidedApproval = Approval & { workflowResumed: string | null };

export interface WorkflowChain {
  active: boolean;
  startedAt: string | null;
  /** button: a person pressed it; approval: resumed by an approval; autopilot: the supervisor's own pass. */
  trigger: 'button' | 'approval' | 'autopilot';
}

/** POST /workflow-runs/{id}/run and /stop. */
export interface WorkflowChainResult {
  /** RUNNING: a chain started; WAITING: autopilot on, nothing ready yet (reason says why); PAUSED. */
  status: 'RUNNING' | 'WAITING' | 'PAUSED';
  runId: string;
  startedAt: string | null;
  reason: string | null;
}

export interface Agent {
  id: string;
  name: string;
  domain: string;
  mission: string;
  status: AgentStatus;
  requiredCapabilities: string[];
  provider: string | null;
  assignedTaskIds: string[];
  recentResults: { taskId: string; status: TaskStatus; at: string }[];
}

export interface Provider {
  id: string;
  name: string;
  kind: ProviderKind;
  availability: Availability;
  version: string | null;
  auth: AuthStatus;
  capabilities: string[];
  selectionPolicy: string | null;
  activeMissions: number | null;
  limitations: string[];
  /** When it was last checked ("Check now", or "kelvyron provider check"); null when never checked. */
  checkedAt: string | null;
  /** When the login of an agent CLI ends, as of the last check, and the command that renews it. null: not known. */
  login: { endsAt: string; command: string | null } | null;
  /** Last recorded call (AI call or agent mission) that succeeded or failed. History, not a live probe. */
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
}

export interface Approval {
  id: string;
  status: ApprovalStatus;
  action: string;
  class: ApprovalClass;
  target: string;
  environment: string;
  scope: string;
  requestedBy: string;
  requestedAt: string;
  expiresAt: string | null;
  taskId: string | null;
  context: string | null;
  auditRef: string | null;
  decidedBy: string | null;
  /** Signature check of the stored record by the runtime. TAMPERED: never act on it. */
  integrity: ApprovalIntegrity;
  /** Granted from this approval or mandate of a person (not decided on its own). */
  derivedFrom?: string | null;
  /** The agents decided it (author and critic agreed) under the person's mandate. */
  decidedByAgents?: boolean;
  /** What the approval lets happen, read by the runtime from the task or run it targets. */
  subject?: ApprovalSubject | null;
}

/** A task whose work a decision gate validates, with what it produced. */
export interface GateReviewedTask {
  id: string;
  title: string | null;
  type: string | null;
  status: string | null;
  /** The result summary the task recorded (agent or person). */
  summary: string | null;
  deliverables: { id: string; name: string; version: number; status: string | null }[];
}

/** The task or run (or decision gate of a run) an approval is about (never taken from the request itself). */
export interface ApprovalSubject {
  kind: 'task' | 'run' | 'gate';
  id: string;
  /** The task or run is no longer in this project. */
  missing: boolean;
  title: string | null;
  objective: string | null;
  type: string | null;
  status: string | null;
  agent: string | null;
  /** The agent provider configured for this task (the run may still fall back to another). */
  plannedProvider: string | null;
  /** The agent cannot change files (analysis, review, read-only policy). */
  readOnly: boolean | null;
  deliverable: string | null;
  files: string[];
  acceptanceCriteria: string[];
  runId: string | null;
  workflowId: string | null;
  budgetUsd: number | null;
  tasks: number | null;
  /** For a mandate: what the agents may and may not do under it. */
  mandateScope: string | null;
  /** For a gate: the objective of its run. */
  runObjective?: string | null;
  /** For a gate: the work it validates (the tasks since the previous gate), with their deliverables. */
  reviewed?: GateReviewedTask[];
  /** For a gate: the tasks that start once it is approved. */
  unlocks?: { id: string; title: string | null; type: string | null }[];
}

export type ApprovalIntegrity = 'VALID' | 'TAMPERED' | 'UNKNOWN';

export interface SecurityCapability {
  id: string;
  name: string;
  area: string;
  status: VerificationStatus;
  detail: string;
  verifiedAt: string | null;
}

export interface SecurityReport {
  capabilities: SecurityCapability[];
  knownVulnerabilities: string[];
  residualRisks: string[];
  selfTestAt: string | null;
}

export interface ActivityEvent {
  id: string;
  type: string;
  category: EventCategory;
  severity: Severity;
  securityCritical: boolean;
  message: string;
  subject: string | null;
  at: string;
}

/** Query for one page of a list endpoint (docs/frontend-api-contract.md, "Pagination"). */
export interface PageQuery {
  /** Page size, 1 to 500. The server default is 100. */
  limit?: number;
  /** Opaque cursor from the previous page's `nextCursor`. */
  cursor?: string | null;
  /** Server-side status filter (tasks and approvals only). */
  status?: readonly string[];
  /** Server-side scope to one workflow run (activity and audit): the run's events and its tasks'. */
  run?: string;
  /** Audit only: an event type and its sub-types (task keeps task.*). */
  type?: string;
  /** Audit only: one actor. */
  actor?: string;
  /** Knowledge only: one kind. */
  kind?: string;
}

/** One page of a list, with the server's count of every item matching the query. */
export interface Page<T> {
  items: T[];
  limit: number;
  nextCursor: string | null;
  /** Items matching the query on the server, across all pages. */
  total: number;
  /** True when the server hit a hard cap and some items are not reachable at all. */
  truncated: boolean;
  /** Count per status over the unfiltered list, when the endpoint provides it. */
  statusCounts: Record<string, number> | null;
}

export const ATTENTION_KINDS = ['stalled', 'question', 'failed', 'paused', 'stale-approval', 'review', 'retry-scheduled'] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];
/** Work waiting for a person besides approvals, or a retry KELVYRON scheduled (needsYou false). */
export interface AttentionWorkItem {
  kind: AttentionKind;
  needsYou: boolean;
  runId: string | null;
  taskId: string | null;
  title: string | null;
  reason: string;
  since: string | null;
  /** retry-scheduled: when the retry runs. */
  until: string | null;
  /** Equivalent terminal command. */
  command: string | null;
  /** Spend of the item's run so far (US dollars), null outside a run. */
  runSpentUsd: number | null;
}

/** GET /attention: what needs a person, complete regardless of list paging. */
export interface AttentionSummary {
  pendingApprovals: Approval[];
  pendingTotal: number;
  /** Empty with a runtime that predates work items. */
  work: AttentionWorkItem[];
  workTotal: number;
  /** Work items that need a person (exact, even when work is truncated). */
  needsYouTotal: number;
  failedChecks: SecurityCapability[];
  failedTotal: number;
  /** True when more approvals are pending than the summary returns (pendingTotal stays exact). */
  truncated: boolean;
  generatedAt: string;
}

/** Short reference to a related task (dependency or dependent). `missing` marks a dependency id that no longer exists. */
export interface TaskRef {
  id: string;
  title: string | null;
  status: TaskStatus | null;
  assignedAgent: string | null;
  blockedReason: string | null;
  dependencies: string[];
  missing: boolean;
  /** Distance from the task, for transitive lists. */
  depth: number | null;
}

export interface Mission {
  id: string; status: string; provider: string | null; kind: string | null; reason: string | null; createdAt: string | null; updatedAt: string | null;
}

export interface Deliverable {
  id: string; name: string; version: number | null; status: string; producedBy: string | null; createdAt: string | null;
}

/** GET /tasks/{id}. */
/** A question an agent asked the person (untrusted agent text); open until answered. */
export interface TaskQuestion {
  text: string;
  missionId: string | null;
  askedAt: string | null;
  open: boolean;
  /** Files outside the task the agent asks to change; allowed only if the person says so. */
  filesNeeded: string[];
  filesAllowed: string[];
  answer: string | null;
  answeredAt: string | null;
  answeredBy: string | null;
}

export interface ReviewFinding { severity: string | null; file: string | null; issue: string; recommendation: string | null }
export interface ReviewOutcome {
  verdict: 'APPROVE' | 'REQUEST_CHANGES' | null;
  findings: ReviewFinding[];
  /** How many findings the review wrote; more than findings.length when the list was cut. */
  total: number;
}

export interface TaskDetail {
  task: Task & {
    validation: { status: VerificationStatus; requirements: string[] };
    maxRetries: number | null; gate: string | null; deliverable: string | null; files: string[]; completedAt: string | null;
  };
  dependsOn: TaskRef[];
  upstream: TaskRef[];
  upstreamTruncated: boolean;
  blocks: TaskRef[];
  downstream: TaskRef[];
  downstreamTruncated: boolean;
  approvals: Approval[];
  missions: Mission[];
  missionsTotal: number;
  deliverables: Deliverable[];
  /** Comments and decisions, oldest first (at most the 200 newest). */
  comments: TaskComment[];
  commentsTotal: number;
  acceptanceCriteriaStatus: CriterionStatus[];
  intervention: TaskIntervention | null;
  /** What the task says it did, in its result. null or absent: not reported. */
  resultSummary?: string | null;
  /** What the task was asked to write down (outputs, values). null or absent: nothing was written. */
  report?: { text: string; truncated: boolean } | null;
  /** What a review concluded. null or absent: the task is not a review, or it concluded nothing. */
  review?: ReviewOutcome | null;
  /** The task waits for a person to review it. null or absent: it does not, or an older runtime. */
  personReview?: PersonReview | null;
  /** The last question an agent asked about this task, with the answer once given. */
  question?: TaskQuestion | null;
  /** Whether the task can be started now and why not. null: an older runtime (or demo). */
  startability: TaskStartability | null;
  /** Who would execute this AI-type task (null for other executors). */
  executionPlan: ExecutionPlan | null;
  /** Runs of the AI executor, newest first (at most 20). */
  executions: TaskExecution[];
  executionsTotal: number;
  /** Fields the runtime does not store (empty with a current runtime; older runtimes listed "deadline", "comments"). */
  notTracked: string[];
}

/** One entry of GET /tasks/{id}/history. */
export interface TaskHistoryItem {
  id: string; at: string; kind: 'transition' | 'audit' | 'comment';
  from: TaskStatus | null; to: TaskStatus | null; by: string | null; reason: string | null;
  type: string | null; message: string | null; severity: Severity;
}

export interface TaskGraphNode {
  id: string; title: string; status: TaskStatus; priority: number; assignedAgent: string | null;
  blockedReason: string | null; dependencies: string[]; workflowRunId: string | null;
  dueAt?: string | null; interventionApprovalId?: string | null;
}

/** GET /tasks/graph. Edges go from a dependency to the task that needs it. */
export interface TaskGraph {
  nodes: TaskGraphNode[];
  edges: { from: string; to: string }[];
  /** Dependencies that name a task that does not exist. */
  missing: { from: string; to: string }[];
  /** Edges to tasks outside the returned nodes. */
  hiddenEdges: number;
  focus: string | null;
  depth: number | null;
  total: number;
  truncated: boolean;
  limit: number;
}

// ---------------------------------------------------------------- usage (GET /usage)

export type UsageGroupBy = 'day' | 'provider' | 'project' | 'task' | 'mission' | 'model';

/** Totals of a set of calls. null means not reported: no call in the set reported that quantity. */
export interface UsageTotals {
  calls: number; failures: number; usageReportedCalls: number; usageUnreportedCalls: number;
  inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null;
  /** Cost the provider itself reported (USD). */
  reportedCostUsd: number | null; reportedCostCalls: number;
  /** KELVYRON's estimate from reported tokens and configured pricing (USD). */
  estimatedCostUsd: number | null; estimatedCostCalls: number;
}
export interface UsageGroup extends UsageTotals { key: string | null; label: string }
export type BudgetLevel = 'none' | 'ok' | 'warning' | 'exceeded';
export interface UsageBudget {
  scope: 'project' | 'mission'; subject: string; capUsd: number | null; actualUsd: number | null;
  basis: 'estimated' | 'reported'; reportedUsd: number | null; level: BudgetLevel; enforcement: string;
}
export interface UsageAlert {
  level: 'warning' | 'exceeded'; scope: 'project' | 'mission'; subject: string; provider: string | null;
  capUsd: number | null; actualUsd: number | null; basis: 'estimated' | 'reported'; message: string;
}
export interface UsageReport {
  from: string; to: string; groupBy: UsageGroupBy; totals: UsageTotals; groups: UsageGroup[]; truncated: boolean;
  budgets: UsageBudget[]; alerts: UsageAlert[]; notes: string[];
}

// ---------------------------------------------------------------- provider configuration

/** State of a provider key. Never the key: only whether it is set, at most its last 4 characters and when it changed. */
export interface ProviderKeyState {
  provider: string; variable: string; stored: boolean; last4: string | null; updatedAt: string | null;
  environmentSet: boolean; source: 'environment' | 'store' | 'none';
  /** Where a stored key is kept: 'daemon' (approval daemon), 'keyring' (encrypted at rest), 'file' (clear text, 0600). */
  protection: 'daemon' | 'keyring' | 'file' | null;
}
export interface ProviderConfigRow {
  id: string; kind: 'ai' | 'agent' | 'research'; detected: boolean | null; authenticated: boolean | null;
  method: string; lastCheckAt: string | null; key: ProviderKeyState | null;
}
export type ProviderSettingKind = 'order' | 'choice' | 'int' | 'usd' | 'model' | 'loopbackUrl';
export interface ProviderSetting {
  path: string; label: string; kind: ProviderSettingKind; options: string[]; min: number | null; max: number | null; nullable: boolean;
  value: string | number | string[] | null;
  /** The model used when the field is empty (a built-in model of a role), if any. */
  builtin?: string | null;
}
export interface ProviderSettings {
  providers: ProviderConfigRow[]; settings: ProviderSetting[]; writable: boolean; notWritableReason: string | null;
  storeError: string | null; note: string;
  /** Warning about the key store (clear-text fallback without a keyring, ignored local keys in daemon mode). */
  storeWarning: string | null;
  /** How stored keys are protected, in one sentence from the runtime. */
  keyStorage: string | null;
  /** Warning returned by the last change (for example: stored without encryption). */
  warning?: string | null;
}
/** What a provider change step-up signs (the key itself never appears: only its digest, length and last 4). */
export interface ProviderConfigBinding {
  v: 1; kind: 'kelvyron.web.provider-config'; rpId: string; nonce: string; issuedAt: string; notAfter: string;
  change:
    | { type: 'SET_KEY'; provider: string; variable: string; valueSha256: string; length: number; last4: string | null }
    | { type: 'REMOVE_KEY'; provider: string; variable: string }
    | { type: 'SETTINGS'; values: Record<string, string | number | string[] | null> };
}

/** The same binding kind for a change on the Settings page (project settings and agents). */
export interface ProjectSettingsBinding extends Omit<ProviderConfigBinding, 'change'> {
  change: { type: 'PROJECT_SETTINGS'; values?: Record<string, string | number | null>; agents?: Record<string, boolean> };
}

export type ProjectSettingKind = 'choice' | 'int' | 'minutes' | 'color' | 'text';
/** GET /settings: one project setting the Settings page may change. */
export interface ProjectSetting {
  path: string;
  section: 'project' | 'execution' | 'deliverables';
  label: string;
  kind: ProjectSettingKind;
  options: string[];
  min: number | null;
  max: number | null;
  maxLength: number | null;
  nullable: boolean;
  /** Current effective value (the task timeout in minutes); null when not set. */
  value: string | number | null;
}
/** An agent role of the project and whether it is on (activated). */
export interface ProjectAgent { id: string; name: string; domain: string | null; custom: boolean; status: string; on: boolean; busy: boolean }
export interface ProjectSettings {
  settings: ProjectSetting[];
  agents: ProjectAgent[];
  writable: boolean;
  notWritableReason: string | null;
  note: string;
}

/** GET /audit: one entry of the hash-chained audit log, newest first. */
export interface AuditEntry {
  id: string;
  /** Position in the log, from 1 (oldest). */
  seq: number;
  at: string;
  type: string;
  actor: string;
  /** The entry's data as recorded (redacted), JSON text. */
  data: string;
  hash: string | null;
  prev: string | null;
  /** Authenticated with the audit key. */
  signed: boolean;
}

/** GET /audit/integrity: the chain check of "kelvyron audit verify". */
export interface AuditIntegrity {
  valid: boolean;
  entries: number;
  reason: string | null;
  /** Position of the first broken entry, from 1. */
  brokenAt: number | null;
  signed: boolean;
  anchored: boolean;
  unauthenticatedLegacyEntries: number;
  acknowledgedIncidents: number;
  pendingRecovery: boolean;
  lastEntryAt: string | null;
  checkedAt: string;
}

export const KNOWLEDGE_STATUSES = ['VERIFIED', 'UNVERIFIED', 'DEPRECATED'] as const;
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number];
/** GET /knowledge: a decision or an entry of the operational memory. */
export interface KnowledgeEntry {
  id: string;
  kind: string;
  statement: string;
  status: KnowledgeStatus;
  /** human, ai, research, or unknown. */
  source: string;
  by: string | null;
  approvalId: string | null;
  taskId: string | null;
  runId: string | null;
  verifiedBy: string | null;
  version: number;
  createdAt: string | null;
  updatedAt: string | null;
  history: { at: string | null; event: string; by: string }[];
}

/** GET /policies: the Execution Guard rules and the global pre-authorizations. */
export interface PolicySet {
  unknownClass: ApprovalClass;
  neverPreauthorizable: ApprovalClass[];
  classes: { class: ApprovalClass; requiresApproval: boolean; description: string; operations: number }[];
  operations: { action: string; class: ApprovalClass; requiresApproval: boolean; preAuthorized: boolean }[];
  preAuthorized: string[];
}
