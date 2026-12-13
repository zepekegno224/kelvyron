// Mapping from untrusted backend JSON to domain read models.
// Unknown enum values collapse to a safe default (UNKNOWN for security and provider status).
// Only whitelisted fields are copied, so credentials or extra fields are never carried to the UI.
import {
  APPROVAL_CLASSES, APPROVAL_STATUSES, PROJECT_TYPES, TASK_STATUSES, VERIFICATION_STATUSES,
  type ActivityEvent, type Agent, type Approval, type ApprovalClass, type AuthStatus, type Availability,
  type EventCategory, type OperatingMode, type Project, type Provider, type RuntimeStatus, type SecurityCapability,
  type AttentionSummary, type CriterionStatus, type TaskComment, type TaskIntervention, CRITERION_STATUSES, type Deliverable, type Mission, type Page, type TaskDetail, type TaskGraph, type TaskHistoryItem, type TaskRef, type SecurityReport, type Session, type Severity, type Task, type TaskStatus, type VerificationStatus, type WorkflowRun,
  type WorkflowRunStatus, type WorkflowStage,
} from '../../types/domain';
import type { DeliverableContent, DeliverableRecord, DeliverableVersion, ExecutionLog, WorkflowDefinition } from '../../types/control';
import { visibleText } from '../../utils/visible';

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
/** Display text: invisible and reordering characters become visible markers (see utils/visible). */
const shown = (v: unknown, fallback = ''): string => visibleText(str(v, fallback));
const shownOrNull = (v: unknown): string | null => { const x = strOrNull(v); return x == null ? null : visibleText(x); };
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
    capabilities: { events: caps.events === true, approvalDecisions: caps.approvalDecisions === true },
    warnings: strList(r.warnings),
    checkedAt: str(r.checkedAt, new Date().toISOString()),
  };
}

export function mapSession(raw: unknown): Session {
  const r = obj(raw);
  return { authenticated: r.authenticated === true, principal: strOrNull(r.principal), expiresAt: strOrNull(r.expiresAt) };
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
  };
}

export function mapTask(raw: unknown): Task {
  const r = obj(raw);
  const priority = obj(r.priority);
  return {
    id: str(r.id), title: shown(r.title), objective: shown(r.objective), projectId: str(r.projectId),
    type: str(r.type), mode: oneOf(MODES, r.mode, 'GENERIC_MODE'), status: toTaskStatus(r.status),
    priority: num(priority.score, num(r.priority)),
    assignedAgent: strOrNull(r.assignedAgent), provider: strOrNull(r.provider),
    dependencies: strList(r.dependencies), expectedOutputs: strList(r.expectedOutputs),
    acceptanceCriteria: strList(r.acceptanceCriteria), workflowRunId: strOrNull(r.workflowRunId),
    attempts: num(r.attempts),
    history: list(r.history).map((h) => ({
      at: str(h.at), from: h.from == null ? null : toTaskStatus(h.from), to: toTaskStatus(h.to),
      by: str(h.by, 'unknown'), reason: typeof h.reason === 'string' ? visibleText(h.reason) : undefined,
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
    index: whole(raw.index ?? i), criterion: text(raw.criterion, 500), status: oneOf(CRITERION_STATUSES, raw.status, 'PENDING'),
    by: strOrNull(raw.by), at: strOrNull(raw.at), note: raw.note == null ? null : text(raw.note, 500) || null,
  };
}

function mapIntervention(v: unknown): TaskIntervention | null {
  const r = obj(v);
  const approvalId = approvalRef(r.approvalId);
  if (!approvalId) return null;
  return { kind: 'approval', approvalId, found: r.found === true, status: strOrNull(r.status), action: shownOrNull(r.action), target: shownOrNull(r.target) };
}

function mapStage(raw: Json): WorkflowStage {
  return {
    key: str(raw.key), title: shown(raw.title, str(raw.key)),
    kind: raw.kind === 'PARALLEL' ? 'PARALLEL' : 'SEQUENTIAL',
    status: toTaskStatus(raw.status), taskIds: strList(raw.taskIds), agents: strList(raw.agents),
    dependsOn: strList(raw.dependsOn), gate: strOrNull(raw.gate),
  };
}

export function mapWorkflowRun(raw: unknown): WorkflowRun {
  const r = obj(raw);
  return {
    id: str(r.id), workflowId: str(r.workflowId), name: shown(r.name, str(r.workflowId)), projectId: str(r.projectId),
    status: oneOf(RUN_STATUS, r.status, 'PENDING'),
    progress: Math.min(1, Math.max(0, num(r.progress))),
    currentStage: strOrNull(r.currentStage), stages: list(r.stages).map(mapStage),
    validation: list(r.validation).map((v) => ({ rule: str(v.rule), status: toVerification(v.status), detail: typeof v.detail === 'string' ? v.detail : undefined })),
    blockers: strList(r.blockers).map(visibleText), startedAt: strOrNull(r.startedAt), updatedAt: str(r.updatedAt),
  };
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
    activeMissions: numOrNull(r.activeMissions), limitations: strList(r.limitations),
  };
}

export function mapApproval(raw: unknown): Approval {
  const r = obj(raw);
  return {
    id: str(r.id), status: oneOf(APPROVAL_STATUSES, r.status, 'PENDING'), action: shown(r.action),
    class: toApprovalClass(r.class), target: shown(r.target), environment: shown(r.environment), scope: shown(r.scope),
    requestedBy: shown(r.requestedBy, 'unknown'), requestedAt: str(r.requestedAt), expiresAt: strOrNull(r.expiresAt),
    taskId: strOrNull(r.taskId), context: shownOrNull(r.context), auditRef: strOrNull(r.auditRef), decidedBy: strOrNull(r.decidedBy),
    integrity: oneOf(['VALID', 'TAMPERED', 'UNKNOWN'] as const, r.integrity, 'UNKNOWN'),
  };
}

function mapCapability(raw: Json): SecurityCapability {
  return {
    id: str(raw.id), name: str(raw.name, str(raw.id)), area: str(raw.area, 'general'),
    status: toVerification(raw.status), detail: str(raw.detail), verifiedAt: strOrNull(raw.verifiedAt),
  };
}

export function mapSecurityReport(raw: unknown): SecurityReport {
  const r = obj(raw);
  return {
    capabilities: list(r.capabilities).map(mapCapability),
    knownVulnerabilities: strList(r.knownVulnerabilities), residualRisks: strList(r.residualRisks),
    selfTestAt: strOrNull(r.selfTestAt),
  };
}

export function mapActivity(raw: unknown): ActivityEvent {
  const r = obj(raw);
  const category = oneOf(CATEGORY, r.category, 'runtime');
  return {
    id: str(r.id), type: str(r.type), category, severity: oneOf(SEVERITY, r.severity, 'info'),
    securityCritical: r.securityCritical === true || category === 'security',
    message: shown(r.message), subject: strOrNull(r.subject), at: str(r.at),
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
  return {
    pendingApprovals, pendingTotal: whole(r.pendingTotal, pendingApprovals.length),
    failedChecks, failedTotal: whole(r.failedTotal, failedChecks.length),
    truncated: r.truncated === true, generatedAt: str(r.generatedAt),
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
    id: str(raw.id), title: shownOrNull(raw.title), status: raw.status == null ? null : toTaskStatus(raw.status),
    assignedAgent: strOrNull(raw.assignedAgent), blockedReason: shownOrNull(raw.blockedReason), dependencies: strList(raw.dependencies),
    missing: raw.missing === true, depth: numOrNull(raw.depth),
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
    missions: list(r.missions).map((m): Mission => ({ id: str(m.id), status: str(m.status, 'UNKNOWN'), provider: strOrNull(m.provider), kind: strOrNull(m.kind), reason: shownOrNull(m.reason), createdAt: strOrNull(m.createdAt), updatedAt: strOrNull(m.updatedAt) })),
    missionsTotal: num(r.missionsTotal),
    deliverables: list(r.deliverables).map((d): Deliverable => ({ id: str(d.id), name: str(d.name), version: numOrNull(d.version), status: str(d.status, 'UNKNOWN'), producedBy: strOrNull(d.producedBy), createdAt: strOrNull(d.createdAt) })),
    comments: list(r.comments).slice(-200).map(mapTaskComment),
    commentsTotal: whole(r.commentsTotal),
    acceptanceCriteriaStatus: list(r.acceptanceCriteriaStatus).slice(0, 500).map(mapCriterionStatus),
    intervention: mapIntervention(r.intervention),
    notTracked: strList(r.notTracked),
  };
}

export function mapTaskHistoryItem(raw: unknown): TaskHistoryItem {
  const r = obj(raw);
  return {
    id: str(r.id), at: str(r.at), kind: r.kind === 'transition' ? 'transition' : r.kind === 'comment' ? 'comment' : 'audit',
    from: r.from == null ? null : toTaskStatus(r.from), to: r.to == null ? null : toTaskStatus(r.to), by: strOrNull(r.by), reason: shownOrNull(r.reason),
    type: strOrNull(r.type), message: shownOrNull(r.message), severity: oneOf(SEVERITY, r.severity, 'info'),
  };
}

export function mapTaskGraph(raw: unknown): TaskGraph {
  const r = obj(raw);
  if (!Array.isArray(r.nodes)) throw new TypeError('expected a task graph');
  const edge = (e: Json) => ({ from: str(e.from), to: str(e.to) });
  return {
    nodes: list(r.nodes).map((n) => ({ id: str(n.id), title: shown(n.title, str(n.id)), status: toTaskStatus(n.status), priority: num(n.priority),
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
    id: r.id, name: shown(r.name, r.id), version: strOrNull(r.version), description: shown(r.description), source: shownOrNull(r.source),
    stages: list(r.stages).slice(0, 500).map((s) => ({
      key: str(s.key), title: shown(s.title, str(s.key)), kind: s.kind === 'PARALLEL' ? 'PARALLEL' : 'SEQUENTIAL',
      dependsOn: strList(s.dependsOn), gate: shownOrNull(s.gate), roles: strList(s.roles),
      expectedOutputs: strList(s.expectedOutputs).map((x) => visibleText(x)), purpose: shownOrNull(s.purpose),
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
  };
}

export function mapDeliverableRecord(raw: unknown): DeliverableRecord {
  const r = obj(raw);
  if (typeof r.id !== 'string' || !r.id) throw new TypeError('expected a deliverable');
  return {
    id: r.id, name: shown(r.name), kind: strOrNull(r.kind), status: str(r.status, 'UNKNOWN'), latestVersion: numOrNull(r.latestVersion),
    taskId: str(r.taskId), taskTitle: shownOrNull(r.taskTitle), workflowRunId: strOrNull(r.workflowRunId), stageKey: strOrNull(r.stageKey),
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
