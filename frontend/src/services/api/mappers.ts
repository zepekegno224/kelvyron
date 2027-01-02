// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Mapping from untrusted backend JSON to domain read models.
// Unknown enum values collapse to a safe default (UNKNOWN for security and provider status).
// Only whitelisted fields are copied, so credentials or extra fields are never carried to the UI.
import {
  APPROVAL_CLASSES, APPROVAL_STATUSES, PROJECT_TYPES, TASK_STATUSES, VERIFICATION_STATUSES,
  type ActivityEvent, type Agent, type Approval, type ApprovalClass, type ApprovalSubject, type AuthStatus, type Availability,
  type EventCategory, type OperatingMode, type Project, type Provider, type RuntimeStatus, type SecurityCapability,
  type AttentionSummary, type AttentionWorkItem, ATTENTION_KINDS, type AuditEntry, type AuditIntegrity, type KnowledgeEntry, KNOWLEDGE_STATUSES, type PolicySet, type CriterionStatus, type TaskComment, type TaskIntervention, type TaskQuestion, CRITERION_STATUSES, type Deliverable, type Mission, type Page, type TaskDetail, type TaskGraph, type TaskHistoryItem, type TaskRef, type SecurityReport, type Session, type WebAuthState, type DecisionBinding, type MissionActionResult, type MissionDetail, type Severity, type Task, type TaskStatus, type VerificationStatus, type WorkflowRun,
  type WorkflowRunStatus, type WorkflowStage, type WorkflowChain, type WorkflowChainResult, type RunAutopilot, type RunAutonomy, type GateDeliberation, type CreatedObjective,
  ATTEMPT_STATUSES, EXECUTION_STATUSES, STARTABILITY_CODES, type ExecutionAttempt, type ExecutionPlan, type TaskExecution, type TaskStartability,
  type UsageGroupBy, type UsageTotals, type UsageReport, type BudgetLevel, type ProviderSettings, type ProviderSettingKind, type ProviderConfigBinding, type ProjectSettings, type ProjectSettingKind, type ProjectSettingsBinding,
  type PersonReview, ProviderCheckRun, FileChange, FileState, ReviewFileRef, ReviewOutcome,
} from '../../types/domain';
import type {
  DeliverableContent, DeliverableExport, DeliverableRecord, DeliverableVersion, ExecutionLog, WorkflowDefinition } from '../../types/control';
import type { EndingLogin, FolderState } from './adapter';
import { visibleText } from '../../utils/visible';
import { runtimeText } from '../../i18n/runtime';

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const isoOrNull = (v: unknown): string | null => (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? v : null);
/** Display text: invisible and reordering characters become visible markers (see utils/visible). */
const shown = (v: unknown, fallback = ''): string => visibleText(str(v, fallback));
const shownOrNull = (v: unknown): string | null => { const x = strOrNull(v); return x == null ? null : visibleText(x); };
// A text written by the runtime, in the interface language (i18n/runtime.ts): only known runtime texts
// change. Not for texts the interface parses (blockedReason, run blockers): those are translated
// where they are shown.
const said = (v: unknown, fallback = ''): string => runtimeText(shown(v, fallback));
const saidOrNull = (v: unknown): string | null => { const x = shownOrNull(v); return x == null ? null : runtimeText(x); };
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
function oneOf<T extends string>(values: readonly T[], v: unknown, fallback: T): T {
  return typeof v === 'string' && (values as readonly string[]).includes(v) ? (v as T) : fallback;
}

const MODES: readonly OperatingMode[] = ['GENERIC_MODE', 'PROJECT_MODE', 'STARTUP_MODE', 'CUSTOM_MODE'];
const AVAILABILITY: readonly Availability[] = ['AVAILABLE', 'UNAVAILABLE', 'NOT_CONFIGURED', 'UNKNOWN'];
const AUTH: readonly AuthStatus[] = ['AUTHENTICATED', 'NOT_AUTHENTICATED', 'NOT_REQUIRED', 'UNKNOWN'];
const RUN_STATUS: readonly WorkflowRunStatus[] = ['PENDING', 'RUNNING', 'BLOCKED', 'COMPLETED', 'FAILED', 'CANCELLED'];
const SEVERITY: readonly Severity[] = ['info', 'warning', 'error', 'critical'];
const CATEGORY: readonly EventCategory[] = ['runtime', 'agent', 'task', 'workflow', 'provider', 'approval', 'security'];

export const toVerification = (v: unknown): VerificationStatus => oneOf(VERIFICATION_STATUSES, v, 'UNKNOWN');
export const toTaskStatus = (v: unknown): TaskStatus => oneOf(TASK_STATUSES, v, 'DRAFT');
export const toApprovalClass = (v: unknown): ApprovalClass => oneOf(APPROVAL_CLASSES, v, 'SENSITIVE');

export function mapRuntimeStatus(raw: unknown): RuntimeStatus {
  const r = obj(raw);
  const caps = obj(r.capabilities);
  return {
    version: str(r.version, 'unknown'),
    available: r.available === true,
    storage: oneOf(['sqlite', 'file', 'unknown'] as const, r.storage, 'unknown'),
    interactionModel: r.interactionModel === 'CLI_FIRST' || r.interactionModel === 'AGENT_FIRST' ? r.interactionModel : null,
    language: r.language === 'en' || r.language === 'fr' ? r.language : null,
    capabilities: {
      events: caps.events === true, approvalDecisions: caps.approvalDecisions === true,
      missions: caps.missions === true, webAuth: caps.webAuth === true, agentQuestions: caps.agentQuestions === true,
      usage: caps.usage === true, providerConfig: caps.providerConfig === true, projectSettings: caps.projectSettings === true, ...(caps.approverDaemonRequired === true ? { approverDaemonRequired: true } : {}),
      taskRuns: caps.taskRuns === true, executionCancel: caps.executionCancel === true, workflowRuns: caps.workflowRuns === true, deliverableExport: caps.deliverableExport === true, deliverableApproval: caps.deliverableApproval === true, taskReview: caps.taskReview === true, securitySelfTest: caps.securitySelfTest === true,
    },
    warnings: strList(r.warnings),
    checkedAt: str(r.checkedAt, new Date().toISOString()),
  };
}

export function mapSession(raw: unknown): Session {
  const r = obj(raw);
  const kind = r.kind === 'human' ? 'human' : r.kind === 'token' || r.principal === 'local-token' ? 'token' : 'none';
  return {
    authenticated: r.authenticated === true, principal: shownOrNull(r.principal), expiresAt: strOrNull(r.expiresAt),
    kind, method: oneOf(['webauthn', 'totp', 'bearer'] as const, r.method, kind === 'token' ? 'bearer' : 'webauthn') as Session['method'],
    canDecide: kind === 'human' && r.canDecide === true, idleExpiresAt: strOrNull(r.idleExpiresAt),
  };
}

/** The CSRF token of a human session (kept in memory by the HTTP adapter, never stored). */
export const csrfFrom = (raw: unknown): string | null => {
  const t = obj(raw).csrfToken;
  return typeof t === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(t) ? t : null;
};

export function mapWebAuthState(raw: unknown): WebAuthState {
  const r = obj(raw);
  return {
    mode: r.mode === 'daemon' ? 'daemon' : 'in-process', rpId: strOrNull(r.rpId), enrolled: r.enrolled === true,
    enrollmentOpen: r.enrollmentOpen === true, totp: r.totp === true, decisions: r.decisions !== false, signedIn: r.signedIn === true,
    storeIntegrity: oneOf<WebAuthState['storeIntegrity']>(['EMPTY', 'UNSEALED', 'LOCKED', 'VALID', 'TAMPERED', 'DAEMON'], r.storeIntegrity, 'UNKNOWN'),
    storeLocked: r.storeLocked === true, approverDaemonRequired: r.approverDaemonRequired === true,
    readOnlyReason: typeof r.readOnlyReason === 'string' ? visibleText(r.readOnlyReason).slice(0, 800) : null,
    installSteps: Array.isArray(r.installSteps) ? r.installSteps.filter((x): x is string => typeof x === 'string').slice(0, 10).map((x) => visibleText(x).slice(0, 300)) : [],
  };
}

/**
 * The binding a decision step-up signs. Kept byte for byte as the server sent it (its digest is
 * the challenge); only its shape is checked here. Fields are shown through visibleText.
 */
export function mapDecisionBinding(raw: unknown): DecisionBinding {
  const r = obj(raw); const a = obj(r.approval);
  const strings = [r.kind, r.rpId, r.nonce, r.issuedAt, r.notAfter, r.reason, a.id, a.action, a.target, a.environment, a.scope, a.class];
  if (r.v !== 1 || !['APPROVE', 'REJECT', 'REVOKE'].includes(r.decision as string) || strings.some((x) => typeof x !== 'string')) throw new TypeError('expected a decision binding');
  if (r.grant !== null && !(typeof obj(r.grant).expiresInMinutes === 'number' && typeof obj(r.grant).maxUses === 'number')) throw new TypeError('expected a grant or null');
  return raw as DecisionBinding;
}

export function mapMissionAction(raw: unknown): MissionActionResult {
  const r = obj(raw);
  return {
    status: str(r.status, 'UNKNOWN'), missionId: typeof r.missionId === 'string' && MISSION_ID_RE.test(r.missionId) ? r.missionId : null,
    approvalId: typeof r.approvalId === 'string' && /^apr-[A-Za-z0-9-]{1,80}$/.test(r.approvalId) ? r.approvalId : null,
    taskId: typeof r.taskId === 'string' && TASK_ID_RE.test(r.taskId) ? r.taskId : null, reason: saidOrNull(r.reason),
    executionId: typeof r.executionId === 'string' && EXECUTION_ID_RE.test(r.executionId) ? r.executionId : null,
    executor: strOrNull(r.executor), cancelled: r.cancelled === true,
  };
}

// ---------------------------------------------------------------- runs and startability

export const EXECUTION_ID_RE = /^exe-[A-Za-z0-9-]{1,80}$/;

function mapAttempt(raw: Json): ExecutionAttempt {
  return {
    attempt: numOrNull(raw.attempt), provider: shownOrNull(raw.provider), model: shownOrNull(raw.model), role: str(raw.role, 'primary'),
    status: oneOf(ATTEMPT_STATUSES, raw.status, 'failed'), startedAt: strOrNull(raw.startedAt), finishedAt: strOrNull(raw.finishedAt),
    durationMs: numOrNull(raw.durationMs), errorClass: strOrNull(raw.errorClass), error: shownOrNull(raw.error), issues: strList(raw.issues).slice(0, 3).map((x) => visibleText(x)),
  };
}

/** One execution record (GET /executions/{id}, items of GET /executions, TaskDetail.executions). */
export function mapExecution(raw: unknown): TaskExecution {
  const r = obj(raw);
  if (typeof r.id !== 'string' || !EXECUTION_ID_RE.test(r.id)) throw new TypeError('expected an execution');
  const sel = r.selection && typeof r.selection === 'object' ? obj(r.selection) : null;
  const cur = r.current && typeof r.current === 'object' ? obj(r.current) : null;
  const cr = r.cancelRequested && typeof r.cancelRequested === 'object' ? obj(r.cancelRequested) : null;
  return {
    id: r.id, taskId: typeof r.taskId === 'string' && TASK_ID_RE.test(r.taskId) ? r.taskId : null, taskTitle: saidOrNull(r.taskTitle), taskType: strOrNull(r.taskType),
    executor: r.executor === 'agent' ? 'agent' : 'ai', status: oneOf(EXECUTION_STATUSES, r.status, 'FAILED'),
    startedAt: strOrNull(r.startedAt), updatedAt: strOrNull(r.updatedAt), finishedAt: strOrNull(r.finishedAt), actor: shownOrNull(r.actor),
    selection: sel ? { executor: sel.executor === 'agent' ? 'agent' : sel.executor === 'none' ? 'none' : 'ai', provider: shownOrNull(sel.provider), mode: strOrNull(sel.mode), reason: saidOrNull(sel.reason),
      keyedProviders: strList(sel.keyedProviders), localProviders: strList(sel.localProviders), agentUnavailable: shownOrNull(sel.agentUnavailable) } : null,
    maxAttempts: numOrNull(r.maxAttempts),
    current: cur ? { attempt: numOrNull(cur.attempt), provider: shownOrNull(cur.provider), model: shownOrNull(cur.model), role: str(cur.role, 'primary'), startedAt: strOrNull(cur.startedAt) } : null,
    attempts: list(r.attempts).slice(-50).map(mapAttempt),
    missionId: typeof r.missionId === 'string' && MISSION_ID_RE.test(r.missionId) ? r.missionId : null,
    cancellable: r.cancellable === true, cancelUnavailableReason: shownOrNull(r.cancelUnavailableReason),
    cancelRequested: cr ? { by: shownOrNull(cr.by), at: strOrNull(cr.at) } : null,
    errorClass: strOrNull(r.errorClass), error: shownOrNull(r.error), taskOutcome: strOrNull(r.taskOutcome), approvalId: approvalRef(r.approvalId),
  };
}

export function mapStartability(raw: unknown): TaskStartability | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = obj(raw);
  return {
    canStart: r.canStart === true, code: oneOf(STARTABILITY_CODES, r.code, 'UNKNOWN'), reason: saidOrNull(r.reason), action: r.action === 'retry' ? 'retry' : 'start',
    executor: str(r.executor, 'unknown'),
    blockingTasks: list(r.blockingTasks).slice(0, 200).filter((b) => typeof b.id === 'string' && TASK_ID_RE.test(b.id)).map((b) => ({ id: str(b.id), title: saidOrNull(b.title), status: b.status == null ? null : toTaskStatus(b.status), missing: b.missing === true })),
    approvalId: approvalRef(r.approvalId), executionId: typeof r.executionId === 'string' && EXECUTION_ID_RE.test(r.executionId) ? r.executionId : null,
    missionId: typeof r.missionId === 'string' && MISSION_ID_RE.test(r.missionId) ? r.missionId : null, command: shownOrNull(r.command),
  };
}

function mapExecutionPlan(raw: unknown): ExecutionPlan | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = obj(raw);
  return { executor: r.executor === 'agent' ? 'agent' : r.executor === 'blocked' ? 'blocked' : 'ai', provider: shownOrNull(r.provider), mode: strOrNull(r.mode), reason: said(r.reason), keyedProviders: strList(r.keyedProviders), localProviders: strList(r.localProviders) };
}

export function mapMissionDetail(raw: unknown): MissionDetail {
  const r = obj(raw);
  if (typeof r.id !== 'string' || !MISSION_ID_RE.test(r.id)) throw new TypeError('expected a mission');
  return {
    id: r.id, taskId: typeof r.taskId === 'string' && TASK_ID_RE.test(r.taskId) ? r.taskId : null, title: saidOrNull(r.title),
    status: str(r.status, 'UNKNOWN'), provider: shownOrNull(r.provider), kind: shownOrNull(r.kind), reason: saidOrNull(r.reason),
    errorClass: strOrNull(r.errorClass), parentMissionId: typeof r.parentMissionId === 'string' && MISSION_ID_RE.test(r.parentMissionId) ? r.parentMissionId : null,
    active: r.active === true, resumable: r.resumable === true, createdAt: strOrNull(r.createdAt), updatedAt: strOrNull(r.updatedAt), finishedAt: strOrNull(r.finishedAt),
  };
}

export function mapProject(raw: unknown): Project {
  const r = obj(raw);
  return {
    id: str(r.id), name: str(r.name, str(r.id)), root: str(r.root),
    mode: oneOf(MODES, r.mode, 'GENERIC_MODE'),
    type: oneOf(PROJECT_TYPES, r.type, 'UNKNOWN_PROJECT'),
    classificationConfidence: numOrNull(r.classificationConfidence),
    status: oneOf(['ACTIVE', 'IDLE', 'ARCHIVED'] as const, r.status, 'IDLE'),
    objective: strOrNull(r.objective), activeWorkflowRun: strOrNull(r.activeWorkflowRun),
    lastActivityAt: strOrNull(r.lastActivityAt ?? r.updatedAt),
    // Older runtimes serve one project and send neither: it is both.
    served: r.served === undefined ? true : r.served === true,
    current: r.current === undefined ? true : r.current === true,
    waiting: typeof r.waiting === 'number' && Number.isInteger(r.waiting) && r.waiting >= 0 ? r.waiting : null,
  };
}

export function mapTask(raw: unknown): Task {
  const r = obj(raw);
  const priority = obj(r.priority);
  return {
    id: str(r.id), title: said(r.title), objective: said(r.objective), projectId: str(r.projectId),
    type: str(r.type), mode: oneOf(MODES, r.mode, 'GENERIC_MODE'), status: toTaskStatus(r.status),
    priority: num(priority.score, num(r.priority)),
    assignedAgent: strOrNull(r.assignedAgent), provider: strOrNull(r.provider),
    dependencies: strList(r.dependencies), expectedOutputs: strList(r.expectedOutputs).map(runtimeText),
    acceptanceCriteria: strList(r.acceptanceCriteria).map(runtimeText), workflowRunId: strOrNull(r.workflowRunId),
    attempts: num(r.attempts),
    history: list(r.history).map((h) => ({
      at: str(h.at), from: h.from == null ? null : toTaskStatus(h.from), to: toTaskStatus(h.to),
      by: str(h.by, 'unknown'), reason: typeof h.reason === 'string' ? runtimeText(visibleText(h.reason)) : undefined,
    })),
    createdAt: str(r.createdAt), updatedAt: str(r.updatedAt),
    blockedReason: shownOrNull(r.blockedReason),
    ...mapAnnotationSummary(r),
  };
}

const APPROVAL_REF_RE = /^apr-[A-Za-z0-9_-]{1,80}$/;
const approvalRef = (v: unknown): string | null => (typeof v === 'string' && APPROVAL_REF_RE.test(v) ? v : null);
/** Caps untrusted text. React renders it as text, never as HTML. */
const text = (v: unknown, max: number): string => str(v).slice(0, max);
const whole = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
/** Accepts an ISO 8601 date or date-time; anything else maps to null. */
export function dueDate(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 40) return null;
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/.test(v)) return null;
  return Number.isNaN(Date.parse(v)) ? null : v;
}

function mapAnnotationSummary(r: Json) {
  const c = obj(r.criteriaSummary);
  return {
    dueAt: dueDate(r.dueAt), commentCount: whole(r.commentCount), decisionCount: whole(r.decisionCount),
    criteriaSummary: r.criteriaSummary ? { total: whole(c.total), met: whole(c.met), notMet: whole(c.notMet) } : null,
    interventionApprovalId: approvalRef(r.interventionApprovalId),
  };
}

export function mapTaskComment(raw: Json): TaskComment {
  return { id: str(raw.id), kind: raw.kind === 'decision' ? 'decision' : 'comment', text: text(raw.text, 2000), by: text(raw.by, 120) || 'unknown', at: strOrNull(raw.at) };
}

export function mapCriterionStatus(raw: Json, i: number): CriterionStatus {
  return {
    index: whole(raw.index ?? i), criterion: runtimeText(text(raw.criterion, 500)), status: oneOf(CRITERION_STATUSES, raw.status, 'PENDING'),
    by: strOrNull(raw.by), at: strOrNull(raw.at), note: raw.note == null ? null : text(raw.note, 500) || null,
    outcome: (['MET', 'NOT_MET', 'NOT_CHECKED'] as const).find((v) => v === raw.outcome) ?? null, checked: raw.checked === true,
  };
}

const fileNames = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, 20).map((x) => shownOrNull(x)?.slice(0, 300)).filter((x): x is string => Boolean(x)) : []);

function mapQuestion(v: unknown): TaskQuestion | null {
  const q = obj(v);
  const text = shownOrNull(q.text);
  if (!text) return null;
  return { text: text.slice(0, 2000), filesNeeded: fileNames(q.filesNeeded), filesAllowed: fileNames(q.filesAllowed), missionId: strOrNull(q.missionId), askedAt: strOrNull(q.askedAt), open: q.open === true,
    answer: shownOrNull(q.answer), answeredAt: strOrNull(q.answeredAt), answeredBy: strOrNull(q.answeredBy) };
}

function mapIntervention(v: unknown): TaskIntervention | null {
  const r = obj(v);
  const approvalId = approvalRef(r.approvalId);
  if (!approvalId) return null;
  return { kind: 'approval', approvalId, found: r.found === true, status: strOrNull(r.status), action: shownOrNull(r.action), target: shownOrNull(r.target) };
}

function mapStage(raw: Json): WorkflowStage {
  return {
    key: str(raw.key), title: said(raw.title, str(raw.key)),
    kind: raw.kind === 'PARALLEL' ? 'PARALLEL' : 'SEQUENTIAL',
    status: toTaskStatus(raw.status), taskIds: strList(raw.taskIds), agents: strList(raw.agents),
    dependsOn: strList(raw.dependsOn), gate: strOrNull(raw.gate),
  };
}

export function mapWorkflowRun(raw: unknown): WorkflowRun {
  const r = obj(raw);
  return {
    id: str(r.id), workflowId: str(r.workflowId), name: said(r.name, str(r.workflowId)), projectId: str(r.projectId),
    status: oneOf(RUN_STATUS, r.status, 'PENDING'),
    progress: Math.min(1, Math.max(0, num(r.progress))),
    currentStage: strOrNull(r.currentStage), stages: list(r.stages).map(mapStage),
    validation: list(r.validation).map((v) => ({ rule: str(v.rule), status: toVerification(v.status), detail: typeof v.detail === 'string' ? runtimeText(v.detail) : undefined })),
    blockers: strList(r.blockers).map(visibleText), startedAt: strOrNull(r.startedAt), updatedAt: str(r.updatedAt),
    chain: mapChain(r.chain),
    autopilot: mapRunAutopilot(r.autopilot),
    objective: typeof r.objective === 'string' && r.objective.trim() ? visibleText(r.objective).slice(0, 2000) : null,
    autonomy: mapAutonomy(r.autonomy),
    deliberation: mapDeliberation(r.deliberation),
    commandsRunByKelvyron: typeof r.commandsRunByKelvyron === 'boolean' ? r.commandsRunByKelvyron : null,
    autoRetries: list(r.autoRetries).slice(0, 50).map((x) => ({ taskId: str(x.taskId), retry: num(x.retry), of: num(x.of), at: isoOrNull(x.at), errorClass: str(x.errorClass) })).filter((x) => x.taskId),
    failures: list(r.failures).slice(0, 50).map((x) => ({ taskId: str(x.taskId), reason: shown(x.reason) })).filter((x) => x.taskId && x.reason),
  };
}

const AUTONOMY_STATUS = ['ACTIVE', 'EXPIRED', 'REVOKED', 'CONSUMED', 'REJECTED', 'PENDING'] as const;
function mapAutonomy(raw: unknown): RunAutonomy | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = obj(raw);
  if (!str(a.approvalId)) return null;
  return {
    approvalId: str(a.approvalId), status: oneOf(AUTONOMY_STATUS, a.status, 'EXPIRED'), until: isoOrNull(a.until),
    by: strOrNull(a.by) ? visibleText(str(a.by)).slice(0, 80) : null, grantedAt: isoOrNull(a.grantedAt),
  };
}

const ROLES = ['critic', 'author', 'person', 'system'] as const;
function mapDeliberation(raw: unknown): Record<string, GateDeliberation> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, GateDeliberation> = {};
  for (const [gate, v] of Object.entries(raw as Record<string, unknown>).slice(0, 5)) {
    if (!v || typeof v !== 'object') continue;
    const d = obj(v);
    out[gate] = {
      revisions: Math.max(0, Math.floor(num(d.revisions))), critiques: Math.max(0, Math.floor(num(d.critiques))),
      escalated: d.escalated === true, revisionPending: d.revisionPending === true,
      entries: list(d.entries).slice(-30).map((e) => ({
        at: isoOrNull(e.at), role: oneOf(ROLES, e.role, 'system'), agent: strOrNull(e.agent) ? visibleText(str(e.agent)).slice(0, 80) : null,
        provider: strOrNull(e.provider) ? visibleText(str(e.provider)).slice(0, 40) : null,
        verdict: e.verdict === 'agree' || e.verdict === 'revise' ? e.verdict : null,
        relayedFrom: strOrNull(e.relayedFrom) ? visibleText(str(e.relayedFrom)).slice(0, 40) : null, sameProviderAsAuthor: e.sameProviderAsAuthor === true,
        summary: visibleText(str(e.summary)).slice(0, 1600), issues: strList(e.issues).slice(0, 10).map((i) => visibleText(i).slice(0, 500)),
      })),
    };
  }
  return Object.keys(out).length ? out : null;
}

export function mapEndingLogins(raw: unknown): EndingLogin[] {
  return (Array.isArray(obj(raw).logins) ? (obj(raw).logins as unknown[]) : []).slice(0, 10).map(obj).flatMap((l) => {
    const expiresAt = isoOrNull(l.expiresAt);
    if (!expiresAt || !str(l.provider)) return [];
    return [{ provider: visibleText(str(l.provider)).slice(0, 60), expiresAt, expired: l.expired === true, command: loginCommand(l.command) }];
  });
}

export function mapFolderState(raw: unknown): FolderState {
  const r = obj(raw);
  const one = <T extends string>(v: unknown, known: readonly T[]): T | null => known.find((k) => k === v) ?? null;
  const name = (v: unknown, max: number) => visibleText(str(v)).slice(0, max);
  const branches = (Array.isArray(r.branches) ? r.branches : []).slice(0, 5).map(obj).filter((b) => str(b.name))
    .map((b) => ({ name: name(b.name, 120), commits: typeof b.commits === 'number' && Number.isInteger(b.commits) && b.commits > 0 ? b.commits : null }));
  const state = one(r.state, ['OFF', 'NONE', 'CURRENT', 'BEHIND', 'UNKNOWN'] as const) ?? 'UNKNOWN';
  return {
    state, where: name(r.host, 253) || name(r.remote, 120) || null, branches,
    command: typeof r.command === 'string' && /^git pull [A-Za-z0-9_./& -]{1,400}$/.test(r.command) ? r.command : null,
    cause: one(r.cause, ['TIMEOUT', 'ACCESS', 'NETWORK', 'OTHER'] as const),
  };
}

export function mapCreatedObjective(raw: unknown): CreatedObjective {
  const r = obj(raw);
  if (!str(r.runId)) throw new Error('not a created objective');
  const a = r.autonomy && typeof r.autonomy === 'object' ? obj(r.autonomy) : null;
  let started: WorkflowChainResult | null = null;
  try { started = r.started ? mapChainResult(r.started) : null; } catch { started = null; }
  return {
    runId: str(r.runId), workflowId: str(r.workflowId),
    autonomy: a && str(a.approvalId) ? { approvalId: str(a.approvalId), status: a.status === 'PENDING' ? 'PENDING' : 'ACTIVE', until: isoOrNull(a.until) } : null,
    started, warning: strOrNull(r.warning) ? visibleText(str(r.warning)).slice(0, 400) : null,
  };
}

function mapRunAutopilot(raw: unknown): RunAutopilot | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = obj(raw);
  const money = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  return {
    enabled: a.enabled === true, by: strOrNull(a.by) ? visibleText(str(a.by)).slice(0, 80) : null,
    since: isoOrNull(a.since), budgetUsd: money(a.budgetUsd),
    pausedReason: strOrNull(a.pausedReason) ? runtimeText(visibleText(str(a.pausedReason)).slice(0, 300)) : null, pausedAt: isoOrNull(a.pausedAt),
    spentUsd: money(a.spentUsd) ?? 0, uncostedCalls: Math.max(0, Math.floor(num(a.uncostedCalls))),
  };
}

function mapChain(raw: unknown): WorkflowChain | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = obj(raw);
  if (c.active !== true) return null;
  return { active: true, startedAt: isoOrNull(c.startedAt), trigger: c.trigger === 'approval' ? 'approval' : c.trigger === 'request' ? 'button' : 'autopilot' };
}

export function mapChainResult(raw: unknown): WorkflowChainResult {
  const r = obj(raw);
  if (r.status !== 'RUNNING' && r.status !== 'WAITING' && r.status !== 'PAUSED') throw new Error('not a workflow chain result');
  return { status: r.status, runId: str(r.runId), startedAt: isoOrNull(r.startedAt), reason: strOrNull(r.reason) ? runtimeText(visibleText(str(r.reason)).slice(0, 400)) : null };
}

export function mapAgent(raw: unknown): Agent {
  const r = obj(raw);
  return {
    id: str(r.id), name: str(r.name, str(r.id)), domain: str(r.domain), mission: str(r.mission),
    status: oneOf(['ACTIVE', 'IDLE', 'INACTIVE'] as const, r.status, 'INACTIVE'),
    requiredCapabilities: strList(r.requiredCapabilities), provider: strOrNull(r.provider),
    assignedTaskIds: strList(r.assignedTaskIds),
    recentResults: list(r.recentResults).map((x) => ({ taskId: str(x.taskId), status: toTaskStatus(x.status), at: str(x.at) })),
  };
}

/** Credentials are never part of this model: only whitelisted fields are copied. */
export function mapProvider(raw: unknown): Provider {
  const r = obj(raw);
  return {
    id: str(r.id), name: str(r.name, str(r.id)), kind: r.kind === 'agent' ? 'agent' : 'ai',
    availability: oneOf(AVAILABILITY, r.availability, 'UNKNOWN'),
    version: strOrNull(r.version), auth: oneOf(AUTH, r.auth, 'UNKNOWN'),
    capabilities: strList(r.capabilities), selectionPolicy: strOrNull(r.selectionPolicy),
    activeMissions: numOrNull(r.activeMissions), limitations: strList(r.limitations).map((l) => runtimeText(visibleText(l))),
    checkedAt: isoOrNull(r.checkedAt), lastSuccessAt: isoOrNull(r.lastSuccessAt), lastFailureAt: isoOrNull(r.lastFailureAt),
    login: isoOrNull(obj(r.login).endsAt) ? { endsAt: String(obj(r.login).endsAt), command: loginCommand(obj(r.login).command) } : null,
  };
}

/** Shown to be copied in a terminal: words only, nothing a shell would read as more. */
const loginCommand = (v: unknown): string | null => (typeof v === 'string' && /^[a-z][a-z0-9 -]{1,60}$/.test(v) ? v : null);

export function mapProviderCheck(raw: unknown): ProviderCheckRun {
  const r = obj(raw); const at = isoOrNull(r.at);
  if (!at || !Array.isArray(r.providers)) throw new TypeError('expected the result of a provider check');
  return { at, providers: list(r.providers).slice(0, 50).map((p) => ({ id: shown(p.id).slice(0, 60), kind: p.kind === 'agent' ? 'agent' : 'ai', status: shown(p.status).slice(0, 40) })) };
}

function mapApprovalSubject(raw: unknown): ApprovalSubject | null {
  const r = obj(raw);
  if (r.kind !== 'task' && r.kind !== 'run' && r.kind !== 'gate') return null;
  const id = str(r.id);
  if (!/^(task|run)-[\w-]{1,80}$/.test(id)) return null;
  const taskRef = (x: unknown) => { const t = obj(x); const tid = str(t.id); return /^task-[\w-]{1,80}$/.test(tid) ? { id: tid, title: saidOrNull(t.title), type: shownOrNull(t.type) } : null; };
  const runId = str(r.runId);
  return {
    kind: r.kind, id, missing: r.missing === true,
    title: saidOrNull(r.title), objective: saidOrNull(r.objective), type: shownOrNull(r.type), status: shownOrNull(r.status),
    agent: shownOrNull(r.agent), plannedProvider: shownOrNull(r.plannedProvider), readOnly: typeof r.readOnly === 'boolean' ? r.readOnly : null,
    deliverable: shownOrNull(r.deliverable), files: strList(r.files).map((x) => visibleText(x)), acceptanceCriteria: strList(r.acceptanceCriteria).map((x) => runtimeText(visibleText(x))),
    runId: /^run-[\w-]{1,80}$/.test(runId) ? runId : null, workflowId: shownOrNull(r.workflowId), budgetUsd: numOrNull(r.budgetUsd), tasks: numOrNull(r.tasks),
    mandateScope: shownOrNull(r.mandateScope),
    ...(r.kind === 'gate' ? {
      runObjective: shownOrNull(r.runObjective),
      reviewed: list(r.reviewed).slice(0, 20).flatMap((x) => {
        const ref = taskRef(x);
        if (!ref) return [];
        const t = obj(x);
        const deliverables = list(t.deliverables).slice(0, 10).flatMap((y) => {
          const d = obj(y);
          const did = str(d.id);
          return /^dlv-[A-Za-z0-9-]{1,80}$/.test(did) && Number.isInteger(d.version) && (d.version as number) >= 1
            ? [{ id: did, name: said(d.name, did), version: d.version as number, status: shownOrNull(d.status) }] : [];
        });
        return [{ ...ref, status: shownOrNull(t.status), summary: saidOrNull(t.summary), deliverables }];
      }),
      unlocks: list(r.unlocks).slice(0, 20).flatMap((x) => { const ref = taskRef(x); return ref ? [ref] : []; }),
    } : {}),
  };
}

export function mapApproval(raw: unknown): Approval {
  const r = obj(raw);
  return {
    id: str(r.id), status: oneOf(APPROVAL_STATUSES, r.status, 'PENDING'), action: shown(r.action),
    class: toApprovalClass(r.class), target: shown(r.target), environment: shown(r.environment), scope: said(r.scope),
    requestedBy: shown(r.requestedBy, 'unknown'), requestedAt: str(r.requestedAt), expiresAt: strOrNull(r.expiresAt),
    taskId: strOrNull(r.taskId), context: saidOrNull(r.context), auditRef: strOrNull(r.auditRef), decidedBy: strOrNull(r.decidedBy),
    integrity: oneOf(['VALID', 'TAMPERED', 'UNKNOWN'] as const, r.integrity, 'UNKNOWN'),
    derivedFrom: /^apr-[\w-]{1,80}$/.test(str(r.derivedFrom)) ? str(r.derivedFrom) : null, decidedByAgents: r.decidedByAgents === true,
    subject: mapApprovalSubject(r.subject),
  };
}

function mapCapability(raw: Json): SecurityCapability {
  return {
    id: str(raw.id), name: runtimeText(str(raw.name, str(raw.id))), area: str(raw.area, 'general'),
    status: toVerification(raw.status), detail: runtimeText(str(raw.detail)), verifiedAt: strOrNull(raw.verifiedAt),
  };
}

export function mapSecurityReport(raw: unknown): SecurityReport {
  const r = obj(raw);
  return {
    capabilities: list(r.capabilities).map(mapCapability),
    knownVulnerabilities: strList(r.knownVulnerabilities), residualRisks: strList(r.residualRisks).map(runtimeText),
    selfTestAt: strOrNull(r.selfTestAt),
  };
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
const hex16 = (v: unknown): string | null => (typeof v === 'string' && /^[0-9a-f]{1,64}$/.test(v) ? v : null);

/** One audit entry (GET /audit). Text is display text; the data stays JSON text, shown as text. */
export function mapAuditEntry(raw: unknown): AuditEntry {
  const r = obj(raw);
  const seq = count(r.seq);
  return {
    id: strOrNull(r.id) ?? `seq-${seq}`, seq, at: isoOrNull(r.at) ?? '', type: shown(r.type, 'unknown').slice(0, 120), actor: shown(r.actor, 'unknown').slice(0, 200),
    data: shown(r.data).slice(0, 4100), hash: hex16(r.hash), prev: hex16(r.prev), signed: r.signed === true,
  };
}

/** GET /audit/integrity. Anything not reported as valid is invalid. */
export function mapAuditIntegrity(raw: unknown): AuditIntegrity {
  const r = obj(raw);
  if (typeof r.valid !== 'boolean') throw new TypeError('expected an audit integrity report');
  return {
    valid: r.valid === true, entries: count(r.entries), reason: saidOrNull(r.reason), brokenAt: typeof r.brokenAt === 'number' && Number.isInteger(r.brokenAt) && r.brokenAt > 0 ? r.brokenAt : null,
    signed: r.signed === true, anchored: r.anchored === true, unauthenticatedLegacyEntries: count(r.unauthenticatedLegacyEntries),
    acknowledgedIncidents: count(r.acknowledgedIncidents), pendingRecovery: r.pendingRecovery === true, lastEntryAt: isoOrNull(r.lastEntryAt), checkedAt: isoOrNull(r.checkedAt) ?? '',
  };
}

/** One decision or memory entry (GET /knowledge). */
export function mapKnowledge(raw: unknown): KnowledgeEntry {
  const r = obj(raw);
  const ref = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : null);
  return {
    id: str(r.id), kind: typeof r.kind === 'string' && /^[a-z][a-z-]{0,40}$/.test(r.kind) ? r.kind : 'unknown',
    statement: said(r.statement).slice(0, 4000), status: oneOf(KNOWLEDGE_STATUSES, r.status, 'UNVERIFIED'),
    source: typeof r.source === 'string' && /^[a-z]{1,20}$/.test(r.source) ? r.source : 'unknown', by: shownOrNull(r.by),
    approvalId: ref(r.approvalId, APPROVAL_REF_RE), taskId: ref(r.taskId, TASK_ID_RE), runId: ref(r.runId, /^run-[A-Za-z0-9-]{1,80}$/),
    verifiedBy: shownOrNull(r.verifiedBy), version: Math.max(1, count(r.version)), createdAt: isoOrNull(r.createdAt), updatedAt: isoOrNull(r.updatedAt),
    history: list(r.history).slice(0, 20).map((h) => ({ at: isoOrNull(h.at), event: shown(h.event).slice(0, 40), by: shown(h.by).slice(0, 200) })),
  };
}

/** GET /policies. An unknown class reads as SENSITIVE, as the guard does. */
export function mapPolicies(raw: unknown): PolicySet {
  const r = obj(raw);
  if (!Array.isArray(r.operations) || !Array.isArray(r.classes)) throw new TypeError('expected a policy set');
  const action = (v: unknown) => (typeof v === 'string' && /^[a-z][a-z0-9._-]{0,80}$/.test(v) ? v : null);
  return {
    unknownClass: toApprovalClass(r.unknownClass), neverPreauthorizable: strList(r.neverPreauthorizable).map(toApprovalClass),
    classes: list(r.classes).map((c) => ({ class: toApprovalClass(c.class), requiresApproval: c.requiresApproval !== false, description: runtimeText(shown(c.description).slice(0, 400)), operations: count(c.operations) })),
    operations: list(r.operations).flatMap((o) => { const a = action(o.action); return a ? [{ action: a, class: toApprovalClass(o.class), requiresApproval: o.requiresApproval !== false, preAuthorized: o.preAuthorized === true }] : []; }),
    preAuthorized: strList(r.preAuthorized).map((x) => action(x)).filter((x): x is string => x !== null),
  };
}

export function mapActivity(raw: unknown): ActivityEvent {
  const r = obj(raw);
  const category = oneOf(CATEGORY, r.category, 'runtime');
  return {
    id: str(r.id), type: str(r.type), category, severity: oneOf(SEVERITY, r.severity, 'info'),
    securityCritical: r.securityCritical === true || category === 'security',
    message: said(r.message), subject: strOrNull(r.subject), at: str(r.at),
  };
}

/** Maximum page size the API accepts. */
export const MAX_PAGE_LIMIT = 500;
const CURSOR_RE = /^[A-Za-z0-9_-]{1,600}\.[A-Za-z0-9_-]{1,64}$/;

/**
 * Maps a list response to a Page. Accepts the envelope { items, page } and, for older servers, a bare
 * array or { items } (then the page is complete: total = items, no cursor). Page fields are untrusted:
 * a cursor that is not base64url is dropped, counts that are not non-negative integers fall back.
 */
export function mapPage<T>(raw: unknown, fn: (x: unknown) => T): Page<T> {
  const items = mapList(raw, fn);
  const page = obj(obj(raw).page);
  const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  const cursor = typeof page.nextCursor === 'string' && page.nextCursor.length <= 700 && CURSOR_RE.test(page.nextCursor) ? page.nextCursor : null;
  const counts = obj(page.statusCounts);
  const statusCounts = Object.keys(counts).length
    ? Object.fromEntries(Object.entries(counts).filter(([k, v]) => /^[A-Z_]{1,32}$/.test(k) && count(v) !== null) as [string, number][])
    : null;
  return {
    items,
    limit: Math.min(MAX_PAGE_LIMIT, count(page.limit) ?? items.length),
    nextCursor: cursor,
    // Never report fewer than what was received, so "Showing N of M" cannot read N > M.
    total: Math.max(count(page.total) ?? items.length, items.length),
    truncated: page.truncated === true,
    statusCounts,
  };
}

export function mapAttention(raw: unknown): AttentionSummary {
  const r = obj(raw);
  if (!Array.isArray(r.pendingApprovals)) throw new TypeError('expected an attention summary');
  const pendingApprovals = list(r.pendingApprovals).map(mapApproval).filter((a) => a.status === 'PENDING');
  const failedChecks = list(r.failedChecks).map(mapCapability).filter((c) => c.status === 'FAIL');
  const whole = (v: unknown, min: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min ? v : min);
  const work = list(r.work).map(mapWorkItem).filter((w): w is AttentionWorkItem => w !== null);
  return {
    pendingApprovals, pendingTotal: whole(r.pendingTotal, pendingApprovals.length),
    work, workTotal: whole(r.workTotal, work.length), needsYouTotal: whole(r.needsYouTotal, work.filter((w) => w.needsYou).length),
    failedChecks, failedTotal: whole(r.failedTotal, failedChecks.length),
    truncated: r.truncated === true, generatedAt: str(r.generatedAt),
  };
}

const ATTENTION_RUN_RE = /^run-[A-Za-z0-9-]{1,80}$/;
// Terminal commands shown to copy: printable ASCII only, bounded.
const commandOrNull = (v: unknown): string | null => (typeof v === 'string' && /^kelvyron [\x20-\x7e]{1,200}$/.test(v) ? v : null);

/** One attention work item, or null when its kind is unknown (never shown as something else). */
export function mapWorkItem(raw: Json): AttentionWorkItem | null {
  if (!(ATTENTION_KINDS as readonly unknown[]).includes(raw.kind)) return null;
  const runId = typeof raw.runId === 'string' && ATTENTION_RUN_RE.test(raw.runId) ? raw.runId : null;
  const taskId = typeof raw.taskId === 'string' && TASK_ID_RE.test(raw.taskId) ? raw.taskId : null;
  const spent = numOrNull(raw.runSpentUsd);
  return {
    kind: raw.kind as AttentionWorkItem['kind'], needsYou: raw.kind === 'retry-scheduled' ? false : raw.needsYou !== false,
    runId, taskId, title: saidOrNull(raw.title), reason: runtimeText(shown(raw.reason).slice(0, 600)),
    since: isoOrNull(raw.since), until: isoOrNull(raw.until), command: commandOrNull(raw.command), runSpentUsd: spent !== null && spent >= 0 ? spent : null,
  };
}

export const mapList = <T>(raw: unknown, fn: (x: unknown) => T): T[] => {
  const items = Array.isArray(raw) ? raw : Array.isArray(obj(raw).items) ? (obj(raw).items as unknown[]) : null;
  if (!items) throw new TypeError('expected a list payload');
  return items.map(fn);
};

export const TASK_ID_RE = /^task-[A-Za-z0-9-]{1,80}$/;

function mapTaskRef(raw: Json): TaskRef {
  return {
    id: str(raw.id), title: saidOrNull(raw.title), status: raw.status == null ? null : toTaskStatus(raw.status),
    assignedAgent: strOrNull(raw.assignedAgent), blockedReason: shownOrNull(raw.blockedReason), dependencies: strList(raw.dependencies),
    missing: raw.missing === true, depth: numOrNull(raw.depth),
  };
}

function mapReview(raw: unknown): ReviewOutcome | null {
  const r = obj(raw);
  const verdict = r.verdict === 'APPROVE' || r.verdict === 'REQUEST_CHANGES' ? r.verdict : null;
  const findings = list(r.findings).slice(0, 30).map((x) => { const f = obj(x); return { severity: shownOrNull(f.severity), file: shownOrNull(f.file), issue: shown(f.issue), recommendation: shownOrNull(f.recommendation) }; });
  return verdict || findings.length ? { verdict, findings, total: Math.max(whole(r.total), findings.length) } : null;
}

function mapPersonReview(raw: unknown): PersonReview | null {
  const r = obj(raw);
  if (typeof r.resultSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(r.resultSha256)) return null;
  const files = (v: unknown) => { const f = obj(v); const names = strList(f.files).slice(0, 50).map(visibleText); return { total: Math.max(whole(f.total), names.length), files: names }; };
  return {
    why: oneOf(['SENSITIVE', 'SENT_BACK', 'POLICY', 'UNDECIDED'] as const, r.why, 'UNDECIDED'),
    sensitive: files(r.sensitive), changed: files(r.changed), failedChecks: strList(r.failedChecks).slice(0, 20).map(visibleText), resultSha256: r.resultSha256,
    sentBack: list(r.sentBack).slice(-10).map((x) => { const b = obj(x); return { round: whole(b.round), text: shown(b.text), by: shown(b.by), at: strOrNull(b.at) }; }),
    cannotSendBack: strOrNull(r.cannotSendBack),
  };
}

/** What changed in one file. Its lines are untrusted: what is invisible in them becomes visible. */
export function mapFileChange(raw: unknown, { list: from, index }: ReviewFileRef): FileChange {
  const r = obj(raw);
  // Another file than the one asked, or an unknown answer, is never shown as its content.
  if (r.list !== from || r.index !== index || typeof r.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(r.sha256)) throw new TypeError('expected the change of a file');
  const state = (v: unknown): FileState | null => { if (!v) return null; const s = obj(v); return { kind: oneOf(['FILE', 'LINK', 'FOLDER', 'SPECIAL'] as const, s.kind, 'SPECIAL'), executable: s.executable === true, target: shownOrNull(s.target) }; };
  return {
    list: from, index, sha256: r.sha256,
    base: oneOf(['GIT', 'NEW', 'NO_GIT', 'UNKNOWN'] as const, r.base, 'UNKNOWN'), before: state(r.before), after: state(r.after),
    content: oneOf(['TEXT', 'SECRET', 'TOO_LARGE', 'BINARY', 'UNREADABLE', 'NONE', 'NOTE'] as const, r.content, 'UNREADABLE'),
    hunks: list(r.hunks).map((h) => ({ lines: list(obj(h).lines).map((x) => { const l = obj(x); return { op: oneOf([' ', '+', '-'] as const, l.op, ' '), before: numOrNull(l.before), after: numOrNull(l.after), text: visibleText(str(l.text)), cut: whole(l.cut) }; }) })),
    added: whole(r.added), removed: whole(r.removed), notShown: whole(r.notShown), masked: whole(r.masked), lastBreak: r.lastBreak === true,
  };
}

export function mapTaskDetail(raw: unknown): TaskDetail {
  const r = obj(raw);
  const t = obj(r.task);
  if (!t.id) throw new TypeError('expected a task detail');
  const v = obj(t.validation);
  return {
    task: {
      ...mapTask(t),
      validation: { status: toVerification(v.status), requirements: strList(v.requirements) },
      maxRetries: numOrNull(t.maxRetries), gate: strOrNull(t.gate), deliverable: strOrNull(t.deliverable),
      files: strList(t.files), completedAt: strOrNull(t.completedAt),
    },
    dependsOn: list(r.dependsOn).map(mapTaskRef), upstream: list(r.upstream).map(mapTaskRef), upstreamTruncated: r.upstreamTruncated === true,
    blocks: list(r.blocks).map(mapTaskRef), downstream: list(r.downstream).map(mapTaskRef), downstreamTruncated: r.downstreamTruncated === true,
    approvals: list(r.approvals).map(mapApproval),
    missions: list(r.missions).map((m): Mission => ({ id: str(m.id), status: str(m.status, 'UNKNOWN'), provider: strOrNull(m.provider), kind: strOrNull(m.kind), reason: saidOrNull(m.reason), createdAt: strOrNull(m.createdAt), updatedAt: strOrNull(m.updatedAt) })),
    missionsTotal: num(r.missionsTotal),
    deliverables: list(r.deliverables).map((d): Deliverable => ({ id: str(d.id), name: said(d.name), version: numOrNull(d.version), status: str(d.status, 'UNKNOWN'), producedBy: strOrNull(d.producedBy), createdAt: strOrNull(d.createdAt) })),
    comments: list(r.comments).slice(-200).map(mapTaskComment),
    commentsTotal: whole(r.commentsTotal),
    acceptanceCriteriaStatus: list(r.acceptanceCriteriaStatus).slice(0, 500).map(mapCriterionStatus),
    intervention: mapIntervention(r.intervention),
    resultSummary: saidOrNull(r.resultSummary),
    report: obj(r.report).text ? { text: shown(obj(r.report).text), truncated: obj(r.report).truncated === true } : null,
    review: mapReview(r.review),
    personReview: mapPersonReview(r.personReview),
    question: mapQuestion(r.question),
    startability: mapStartability(r.startability),
    executionPlan: mapExecutionPlan(r.executionPlan),
    executions: list(r.executions).slice(0, 20).flatMap((x) => { try { return [mapExecution(x)]; } catch { return []; } }),
    executionsTotal: whole(r.executionsTotal),
    notTracked: strList(r.notTracked),
  };
}

export function mapTaskHistoryItem(raw: unknown): TaskHistoryItem {
  const r = obj(raw);
  return {
    id: str(r.id), at: str(r.at), kind: r.kind === 'transition' ? 'transition' : r.kind === 'comment' ? 'comment' : 'audit',
    from: r.from == null ? null : toTaskStatus(r.from), to: r.to == null ? null : toTaskStatus(r.to), by: strOrNull(r.by), reason: saidOrNull(r.reason),
    type: strOrNull(r.type), message: shownOrNull(r.message), severity: oneOf(SEVERITY, r.severity, 'info'),
  };
}

export function mapTaskGraph(raw: unknown): TaskGraph {
  const r = obj(raw);
  if (!Array.isArray(r.nodes)) throw new TypeError('expected a task graph');
  const edge = (e: Json) => ({ from: str(e.from), to: str(e.to) });
  return {
    nodes: list(r.nodes).map((n) => ({ id: str(n.id), title: said(n.title, str(n.id)), status: toTaskStatus(n.status), priority: num(n.priority),
      assignedAgent: strOrNull(n.assignedAgent), blockedReason: shownOrNull(n.blockedReason), dependencies: strList(n.dependencies), workflowRunId: strOrNull(n.workflowRunId),
      dueAt: dueDate(n.dueAt), interventionApprovalId: approvalRef(n.interventionApprovalId) })),
    edges: list(r.edges).map(edge), missing: list(r.missing).map(edge), hiddenEdges: num(r.hiddenEdges),
    focus: strOrNull(r.focus), depth: numOrNull(r.depth), total: num(r.total), truncated: r.truncated === true, limit: num(r.limit),
  };
}

// Control center read models (GET /workflows/{id}/definition, /missions/{id}/log, /deliverables).
// Ids sent to these endpoints are checked first; payloads are untrusted and mapped field by field.
export const WORKFLOW_ID_RE = /^[a-z][a-z0-9-]{0,79}$/;
export const MISSION_ID_RE = /^msn-[A-Za-z0-9-]{1,80}$/;
export const DELIVERABLE_ID_RE = /^dlv-[A-Za-z0-9-]{1,80}$/;

export function mapWorkflowDefinition(raw: unknown): WorkflowDefinition {
  const r = obj(raw);
  if (typeof r.id !== 'string' || !Array.isArray(r.stages)) throw new TypeError('expected a workflow definition');
  return {
    id: r.id, name: said(r.name, r.id), version: strOrNull(r.version), description: said(r.description), source: shownOrNull(r.source),
    stages: list(r.stages).slice(0, 500).map((s) => ({
      key: str(s.key), title: said(s.title, str(s.key)), kind: s.kind === 'PARALLEL' ? 'PARALLEL' : 'SEQUENTIAL',
      dependsOn: strList(s.dependsOn), gate: shownOrNull(s.gate), roles: strList(s.roles),
      expectedOutputs: strList(s.expectedOutputs).map((x) => runtimeText(visibleText(x))), purpose: saidOrNull(s.purpose),
    })),
  };
}

export function mapExecutionLog(raw: unknown): ExecutionLog {
  const r = obj(raw);
  if (typeof r.missionId !== 'string' || !Array.isArray(r.lines)) throw new TypeError('expected a mission log');
  const cursor = typeof r.nextCursor === 'string' && r.nextCursor.length <= 700 && CURSOR_RE.test(r.nextCursor) ? r.nextCursor : null;
  return {
    missionId: r.missionId,
    lines: list(r.lines).slice(-5000).map((l, i) => ({
      seq: typeof l.seq === 'number' && Number.isFinite(l.seq) ? l.seq : i, at: str(l.at),
      stream: oneOf(['stdout', 'stderr', 'system'] as const, l.stream, 'system'), level: oneOf(SEVERITY, l.level, 'info'), text: shown(l.text),
    })),
    nextCursor: cursor, truncated: r.truncated === true,
  };
}

function mapDeliverableVersion(v: Json): DeliverableVersion {
  return {
    version: num(v.version), status: str(v.status, 'UNKNOWN'), createdAt: strOrNull(v.createdAt), producedBy: strOrNull(v.producedBy),
    missionId: strOrNull(v.missionId), summary: shownOrNull(v.summary), contentType: str(v.contentType, 'text/plain'),
    sizeBytes: numOrNull(v.sizeBytes), sha256: typeof v.sha256 === 'string' && /^[0-9a-f]{64}$/.test(v.sha256) ? v.sha256 : null,
    exports: list(v.exports).slice(0, 8).flatMap((e): DeliverableExport[] => {
      if (typeof e.name !== 'string' || !EXPORT_NAME_RE.test(e.name) || typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) return [];
      return [{ name: e.name, format: e.name.endsWith('.pdf') ? 'pdf' : 'html', draft: e.draft === true, sizeBytes: numOrNull(e.sizeBytes), sha256: e.sha256, exportedAt: strOrNull(e.exportedAt) }];
    }),
  };
}

/** exports/SLUG-vN[-draft].pdf|html, as the runtime names a publication export. */
export const EXPORT_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?-v[1-9][0-9]{0,5}(?:-draft)?\.(?:pdf|html)$/;

export function mapDeliverableRecord(raw: unknown): DeliverableRecord {
  const r = obj(raw);
  if (typeof r.id !== 'string' || !r.id) throw new TypeError('expected a deliverable');
  return {
    id: r.id, name: said(r.name), kind: strOrNull(r.kind), status: str(r.status, 'UNKNOWN'), latestVersion: numOrNull(r.latestVersion),
    taskId: str(r.taskId), taskTitle: saidOrNull(r.taskTitle), workflowRunId: strOrNull(r.workflowRunId), stageKey: strOrNull(r.stageKey),
    projectId: strOrNull(r.projectId), producedBy: strOrNull(r.producedBy), missionId: strOrNull(r.missionId),
    createdAt: strOrNull(r.createdAt), updatedAt: strOrNull(r.updatedAt),
    versions: list(r.versions).slice(0, 100).map(mapDeliverableVersion),
  };
}

/** Only plain text and Markdown (shown as text) are accepted; anything else is refused instead of being shown. */
export function mapDeliverableContent(raw: unknown): DeliverableContent {
  const r = obj(raw);
  const contentType = str(r.contentType);
  if (typeof r.deliverableId !== 'string' || typeof r.text !== 'string' || !['text/plain', 'text/markdown'].includes(contentType)) throw new TypeError('expected text content');
  return { deliverableId: r.deliverableId, version: num(r.version), contentType, text: visibleText(r.text), truncated: r.truncated === true };
}

// ---------------------------------------------------------------- usage and provider configuration

const GROUP_BY: readonly UsageGroupBy[] = ['day', 'provider', 'project', 'task', 'mission', 'model'];
// Counts and money: a finite non-negative number, else null ("not reported"); never defaulted to 0.
const amount = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
function mapTotals(r: Json): UsageTotals {
  return {
    calls: whole(r.calls), failures: whole(r.failures), usageReportedCalls: whole(r.usageReportedCalls), usageUnreportedCalls: whole(r.usageUnreportedCalls),
    inputTokens: amount(r.inputTokens), outputTokens: amount(r.outputTokens), cacheReadTokens: amount(r.cacheReadTokens), cacheWriteTokens: amount(r.cacheWriteTokens),
    reportedCostUsd: amount(r.reportedCostUsd), reportedCostCalls: whole(r.reportedCostCalls),
    estimatedCostUsd: amount(r.estimatedCostUsd), estimatedCostCalls: whole(r.estimatedCostCalls),
  };
}
const LEVELS: readonly BudgetLevel[] = ['none', 'ok', 'warning', 'exceeded'];
export function mapUsageReport(raw: unknown): UsageReport {
  const r = obj(raw);
  if (!r.totals || !Array.isArray(r.groups)) throw new Error('not a usage report');
  return {
    from: text(r.from, 10), to: text(r.to, 10), groupBy: oneOf(GROUP_BY, r.groupBy, 'day'), totals: mapTotals(obj(r.totals)),
    groups: list(r.groups).slice(0, 500).map((g) => ({ ...mapTotals(g), key: shownOrNull(g.key), label: shown(g.label).slice(0, 160) })),
    truncated: r.truncated === true,
    budgets: list(r.budgets).slice(0, 50).map((b) => ({
      scope: b.scope === 'mission' ? 'mission' : 'project', subject: shown(b.subject).slice(0, 120), capUsd: amount(b.capUsd), actualUsd: amount(b.actualUsd),
      basis: b.basis === 'reported' ? 'reported' : 'estimated', reportedUsd: amount(b.reportedUsd), level: oneOf(LEVELS, b.level, 'none'), enforcement: shown(b.enforcement).slice(0, 300),
    })),
    alerts: list(r.alerts).slice(0, 50).map((a) => ({
      level: a.level === 'exceeded' ? 'exceeded' : 'warning', scope: a.scope === 'mission' ? 'mission' : 'project', subject: shown(a.subject).slice(0, 120),
      provider: shownOrNull(a.provider), capUsd: amount(a.capUsd), actualUsd: amount(a.actualUsd), basis: a.basis === 'reported' ? 'reported' : 'estimated', message: shown(a.message).slice(0, 300),
    })),
    notes: strList(r.notes).slice(0, 10).map((n) => visibleText(n)),
  };
}

const KINDS: readonly ProviderSettingKind[] = ['order', 'choice', 'int', 'usd', 'model', 'loopbackUrl'];
const boolOrNull = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
function settingValue(v: unknown): string | number | string[] | null {
  if (typeof v === 'string') return visibleText(v).slice(0, 200);
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (Array.isArray(v)) return strList(v).map((x) => visibleText(x));
  return null;
}
export function mapProviderSettings(raw: unknown): ProviderSettings {
  const r = obj(raw);
  if (!Array.isArray(r.providers) || !Array.isArray(r.settings)) throw new Error('not provider settings');
  return {
    providers: list(r.providers).slice(0, 50).map((p) => {
      const k = obj(p.key);
      return {
        id: shown(p.id).slice(0, 60), kind: oneOf(['ai', 'agent', 'research'] as const, p.kind, 'ai'), detected: boolOrNull(p.detected), authenticated: boolOrNull(p.authenticated),
        method: shown(p.method).slice(0, 200), lastCheckAt: strOrNull(p.lastCheckAt),
        key: p.key && typeof p.key === 'object' ? {
          provider: shown(k.provider).slice(0, 60), variable: shown(k.variable).slice(0, 64), stored: k.stored === true,
          // At most 4 characters are ever shown, whatever the runtime sends.
          last4: typeof k.last4 === 'string' && k.last4.length === 4 ? visibleText(k.last4) : null,
          updatedAt: strOrNull(k.updatedAt), environmentSet: k.environmentSet === true, source: oneOf(['environment', 'store', 'none'] as const, k.source, 'none'),
          protection: k.protection === 'daemon' || k.protection === 'keyring' || k.protection === 'file' ? k.protection : null,
        } : null,
      };
    }),
    // 40 settings were already sent with two agent providers (a model per role): room for more.
    settings: list(r.settings).slice(0, 120).filter((s) => typeof s.path === 'string' && KINDS.includes(s.kind as ProviderSettingKind)).map((s) => ({
      path: str(s.path).slice(0, 120), label: shown(s.label).slice(0, 120), kind: s.kind as ProviderSettingKind, options: strList(s.options).slice(0, 20),
      min: numOrNull(s.min), max: numOrNull(s.max), nullable: s.nullable === true, value: settingValue(s.value),
      // The model used when the field is empty (a model per role), shown as its hint.
      ...(typeof s.builtin === 'string' && s.builtin ? { builtin: shown(s.builtin).slice(0, 80) } : {}),
    })),
    writable: r.writable === true, notWritableReason: saidOrNull(r.notWritableReason), storeError: shownOrNull(r.storeError), note: runtimeText(shown(r.note).slice(0, 600)),
    storeWarning: shownOrNull(r.storeWarning), keyStorage: shownOrNull(r.keyStorage), warning: shownOrNull(r.warning),
  };
}

const PROJECT_KINDS: ProjectSettingKind[] = ['choice', 'int', 'minutes', 'color', 'text'];
const PROJECT_SECTIONS = ['project', 'execution', 'deliverables'] as const;
export function mapProjectSettings(raw: unknown): ProjectSettings {
  const r = obj(raw);
  if (!Array.isArray(r.settings) || !Array.isArray(r.agents)) throw new Error('not project settings');
  return {
    settings: list(r.settings).slice(0, 40).filter((s) => typeof s.path === 'string' && PROJECT_KINDS.includes(s.kind as ProjectSettingKind)).map((s) => ({
      path: str(s.path).slice(0, 120), section: oneOf(PROJECT_SECTIONS, s.section, 'project'), label: shown(s.label).slice(0, 120), kind: s.kind as ProjectSettingKind,
      options: strList(s.options).slice(0, 20), min: numOrNull(s.min), max: numOrNull(s.max), maxLength: numOrNull(s.maxLength), nullable: s.nullable === true,
      value: typeof s.value === 'number' && Number.isFinite(s.value) ? s.value : typeof s.value === 'string' ? shown(s.value).slice(0, 200) : null,
    })),
    agents: list(r.agents).slice(0, 100).filter((a) => typeof a.id === 'string').map((a) => ({
      id: shown(a.id).slice(0, 80), name: shown(a.name ?? a.id).slice(0, 120), domain: shownOrNull(a.domain), custom: a.custom === true,
      status: shown(a.status).slice(0, 20), on: a.on === true, busy: a.busy === true,
    })),
    writable: r.writable === true, notWritableReason: saidOrNull(r.notWritableReason), note: runtimeText(shown(r.note).slice(0, 600)),
  };
}

export function mapProjectSettingsBinding(raw: unknown): ProjectSettingsBinding {
  const b = obj(raw); const c = obj(b.change);
  if (b.v !== 1 || b.kind !== 'kelvyron.web.provider-config' || typeof b.nonce !== 'string' || typeof b.rpId !== 'string' || c.type !== 'PROJECT_SETTINGS') throw new Error('not a settings change binding');
  // Kept as received: the digest is computed over exactly these fields.
  return raw as ProjectSettingsBinding;
}

export function mapProviderConfigBinding(raw: unknown): ProviderConfigBinding {
  const b = obj(raw); const c = obj(b.change);
  if (b.v !== 1 || b.kind !== 'kelvyron.web.provider-config' || typeof b.nonce !== 'string' || typeof b.rpId !== 'string') throw new Error('not a provider change binding');
  if (!['SET_KEY', 'REMOVE_KEY', 'SETTINGS'].includes(String(c.type))) throw new Error('unknown change');
  // Kept as received: the digest is computed over exactly these fields.
  return raw as ProviderConfigBinding;
}
