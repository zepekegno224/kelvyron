// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { PreparedTaskAccept, PreparedDeliverableApproval, ApprovalDecisionRequest, BatchDecisionRequest, BatchDecisionResult, PreparedBatchDecision, ConnectionState, EndingLogin, EnrollRequest, EventSubscription, FolderState, NewObjectiveRequest, PreparedObjective, PreparedDecision, PreparedProviderChange, ProviderChangeRequest, PreparedProjectSettingsChange, ProjectSettingsChange, RuntimeAdapter, TotpRequest, UsageQuery } from './adapter';
import { ApiAuthError, ApiResponseError, ApiUnavailableError, BackendGapError, OperationUnavailableError } from './errors';
import {
  DELIVERABLE_ID_RE, EXPORT_NAME_RE, MAX_PAGE_LIMIT, MISSION_ID_RE, TASK_ID_RE, WORKFLOW_ID_RE, mapActivity, mapAuditEntry, mapAuditIntegrity, mapKnowledge, mapPolicies, mapDeliverableContent, mapDeliverableRecord, mapExecutionLog, mapWorkflowDefinition, mapTaskDetail, mapTaskGraph, mapTaskHistoryItem, mapAgent, mapApproval, mapAttention, mapList, mapPage, mapProject, mapProvider, mapRuntimeStatus,
  mapSecurityReport, mapSession, mapTask, mapWorkflowRun, csrfFrom, mapWebAuthState, mapDecisionBinding, mapMissionAction, mapMissionDetail,
  mapUsageReport, mapProviderSettings, mapProviderConfigBinding, mapProjectSettings, mapProjectSettingsBinding, mapExecution, mapStartability, EXECUTION_ID_RE, mapChainResult, mapCreatedObjective, mapEndingLogins, mapFileChange, mapFolderState, mapProviderCheck,
} from './mappers';

const MANDATE_MINUTES = 7 * 24 * 60;
const RUN_ID_RE = /^run-[A-Za-z0-9-]{1,80}$/;
// A project id: the hash of its folder (runtime/core/paths.mjs).
const PROJECT_ID_RE = /^[0-9a-f]{20}$/;
// The key of a task of an objective's breakdown (runtime/core/orchestrator/work-schema.mjs).
const TASK_KEY_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
import type { BatchDecisionBinding, CreatedObjective, DeliverableApprovalBinding, FileChange, ProviderCheckRun, ReadFile, ReviewFileRef, TaskReviewBinding, TaskReviewResult, SelfTestRun, ObjectiveBinding, DecidedApproval, WorkflowChainResult, AttentionSummary, MissionActionResult, MissionDetail, Page, PageQuery, ProviderSettings, ProjectSettings, RuntimeStatus, Session, TaskExecution, UsageReport, WebAuthState } from '../../types/domain';
import type { RuntimeEvent } from '../../types/events';
import type { GeneratedExport } from '../../types/control';
import { connectEventStream } from '../events/event-stream';
import { bindingDigest, browserPasskeys, canonical, sha256Hex, type PasskeyClient } from '../auth/webauthn';
import { visibleText } from '../../utils/visible';
import { getLanguage } from '../../i18n';
import { runtimeText } from '../../i18n/runtime';

type Intent = 'auth' | 'approval-decision' | 'mission' | 'provider-config' | 'deliverable-export' | 'deliverable-approval' | 'task-review' | 'security-self-test' | 'provider-check' | 'settings';
const APPROVAL_ID_RE = /^apr-[A-Za-z0-9-]{1,80}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const KEY_VALUE_RE = /^[A-Za-z0-9._~+/=:-]{8,512}$/;
const KEY_PROVIDERS = ['anthropic', 'openai', 'gemini', 'xai', 'brave'];
// Same refusal as the runtime (web-layer cleanText): control and invisible formatting characters.
const UNSAFE_INPUT = /(?![\t\n\r])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export interface HttpAdapterOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  eventSourceFactory?: (url: string) => EventSource;
  /** Authenticator boundary (navigator.credentials by default; tests inject a fake). */
  passkeys?: PasskeyClient;
}

/**
 * Real HTTP adapter for the contract in docs/frontend-api-contract.md.
 * Authentication relies on an HttpOnly session cookie set by the backend; this adapter never reads,
 * stores or sends credentials itself. Write requests carry the session's CSRF token (kept in memory
 * only, read from the session response) and the X-Kelvyron-Intent header.
 */
/** Longest wait between two attempts to open the event stream. */
const STREAM_RETRY_MAX_MS = 30_000;

export class HttpRuntimeAdapter implements RuntimeAdapter {
  readonly mode = 'live' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly passkeys: PasskeyClient;
  private csrf: string | null = null;
  /** Multi-project: the project every request acts on (its id), or null for the server's own. */
  private project: string | null = null;
  /** Called when the server no longer knows the chosen project (it falls back to its own). */
  onProjectLost: (() => void) | null = null;
  onUnauthorized: (() => void) | null = null;

  get currentProject(): string | null { return this.project; }
  setProject(id: string | null): void {
    if (id !== null && !PROJECT_ID_RE.test(id)) throw new OperationUnavailableError('Invalid project id.');
    this.project = id;
  }
  private projectHeader(): Record<string, string> { return this.project ? { 'X-Kelvyron-Project': this.project } : {}; }
  /** The chosen project is unknown to the server: forget it, tell the page, and refuse this request. */
  private async projectLost(response: Response): Promise<void> {
    if (response.status !== 404 || !this.project) return;
    let body: unknown = null;
    try { body = await response.clone().json(); } catch { /* not JSON */ }
    if (obj(obj(body).error).code !== 'PROJECT_NOT_FOUND') return;
    this.project = null;
    this.onProjectLost?.();
    throw new ApiResponseError('This project is no longer known to the runtime: showing the project it serves.', 404, 'PROJECT_NOT_FOUND');
  }

  constructor(private readonly options: HttpAdapterOptions) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.passkeys = options.passkeys ?? browserPasskeys;
  }

  /**
   * POST with the browser write headers. Errors carry the runtime's message (shown as text) and code.
   * `session` routes need the CSRF token: read from GET /session when not known yet.
   */
  private async write(path: string, body: unknown, intent: Intent, { session = true, timeoutMs }: { session?: boolean; timeoutMs?: number } = {}): Promise<unknown> {
    if (session && !this.csrf) await this.getSession();
    // No human session (only the read-only token, or none): nothing is sent.
    if (session && !this.csrf) throw new ApiAuthError('Sign in with a passkey first: the read-only access used for viewing cannot act.', 401, 'SESSION_REQUIRED');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? Math.max(this.timeoutMs, 15000));
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(path), {
        method: 'POST', credentials: 'same-origin', signal: controller.signal, body: JSON.stringify(body ?? {}),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Kelvyron-Intent': intent, ...(session && this.csrf ? { 'X-CSRF-Token': this.csrf } : {}), ...this.projectHeader() },
      });
    } catch {
      throw new ApiUnavailableError('The runtime did not confirm the request. Reload the page to see whether it was applied.', path);
    } finally {
      clearTimeout(timer);
    }
    await this.projectLost(response);
    let raw: unknown = null;
    try { raw = await response.json(); } catch { /* not JSON */ }
    if (!response.ok) {
      const err = obj(obj(raw).error);
      const code = typeof err.code === 'string' && /^[A-Z_]{1,40}$/.test(err.code) ? err.code : undefined;
      // A runtime message in the interface language (only known texts are translated).
      const message = typeof err.message === 'string' ? runtimeText(visibleText(err.message).slice(0, 400)) : `The runtime answered with HTTP ${response.status}.`;
      if (response.status === 401 || response.status === 403) {
        if (code === 'SESSION_REQUIRED' || code === 'CSRF_REFUSED') this.csrf = null;
        // The session itself is gone (not a refused passkey confirmation): the page checks it again.
        if (response.status === 401 && (code === 'SESSION_REQUIRED' || code === 'UNAUTHORIZED')) this.onUnauthorized?.();
        throw new ApiAuthError(message, response.status, code);
      }
      if (response.status === 404 && !code) throw new ApiUnavailableError(`The runtime does not provide ${path} yet.`, path);
      throw new ApiResponseError(message, response.status, code, code === 'NOT_STARTABLE' ? mapStartability(obj(raw).startability) : null);
    }
    return raw;
  }

  private url(path: string): string {
    return `${this.options.baseUrl.replace(/\/$/, '')}${path}`;
  }

  /**
   * `gap` marks an endpoint added by a later runtime: a 404 "Unknown endpoint." (or a non-JSON 404)
   * means this runtime predates it and becomes a BackendGapError; any other 404 is a missing record.
   */
  private async request(path: string, init: RequestInit = {}, gap?: [feature: string, proposed: string]): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(path), {
        ...init,
        credentials: 'same-origin',
        headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers, ...this.projectHeader() },
        signal: controller.signal,
      });
    } catch {
      throw new ApiUnavailableError(
        'No KELVYRON runtime API answered. Check that the server is running ("kelvyron serve"), then retry.',
        path,
      );
    } finally {
      clearTimeout(timer);
    }
    await this.projectLost(response);
    if (response.status === 401) { this.csrf = null; this.onUnauthorized?.(); throw new ApiAuthError('Your session is missing or expired. Sign in again through the runtime.', 401); }
    if (response.status === 403) throw new ApiAuthError('The runtime refused this request for your session.', 403);
    if (gap && response.status === 404) {
      let body: unknown = null;
      try { body = await response.json(); } catch { /* not JSON: no runtime route */ }
      const err = body && typeof body === 'object' ? (body as { error?: { code?: unknown; message?: unknown } }).error : undefined;
      if (err?.code === 'NOT_FOUND' && err.message !== 'Unknown endpoint.') throw new ApiResponseError('The runtime has no such record.', 404);
      throw new BackendGapError(gap[0], gap[1]);
    }
    if (gap && response.status === 415) throw new ApiResponseError('The runtime refused to serve this content because it is not text.', 415);
    if (response.status === 404 || response.status === 501) {
      throw new ApiUnavailableError(`The runtime does not provide ${path} yet.`, path);
    }
    if (!response.ok) throw new ApiResponseError(`The runtime answered with HTTP ${response.status}.`, response.status);
    const type = response.headers.get('content-type') ?? '';
    if (!type.includes('application/json')) {
      throw new ApiUnavailableError(`${path} did not return JSON. No KELVYRON runtime API is serving this address.`, path);
    }
    try {
      return await response.json();
    } catch {
      throw new ApiResponseError('The runtime returned an invalid JSON payload.', response.status);
    }
  }

  private async list<T>(path: string, fn: (x: unknown) => T): Promise<T[]> {
    const raw = await this.request(path);
    try {
      return mapList(raw, fn);
    } catch {
      throw new ApiResponseError(`Unexpected payload shape from ${path}.`);
    }
  }

  private async page<T>(path: string, fn: (x: unknown) => T, query: PageQuery = {}): Promise<Page<T>> {
    const raw = await this.request(`${path}${pageSearch(query)}`);
    try {
      return mapPage(raw, fn);
    } catch {
      throw new ApiResponseError(`Unexpected payload shape from ${path}.`);
    }
  }

  getRuntimeStatus = async (): Promise<RuntimeStatus> => mapRuntimeStatus(await this.request('/runtime/status'));
  getSession = async (): Promise<Session> => {
    const raw = await this.request('/session');
    this.csrf = csrfFrom(raw);
    return mapSession(raw);
  };
  // First page only, at the largest page size (see RuntimeAdapter).
  listProjects = () => this.list(`/projects?limit=${MAX_PAGE_LIMIT}`, mapProject);
  listAgents = () => this.list(`/agents?limit=${MAX_PAGE_LIMIT}`, mapAgent);
  listTasks = () => this.list(`/tasks?limit=${MAX_PAGE_LIMIT}`, mapTask);
  listWorkflowRuns = () => this.list(`/workflow-runs?limit=${MAX_PAGE_LIMIT}`, mapWorkflowRun);
  listProviders = () => this.list('/providers', mapProvider);
  listApprovals = () => this.list(`/approvals?limit=${MAX_PAGE_LIMIT}`, mapApproval);
  getSecurityReport = async () => mapSecurityReport(await this.request('/security/report'));
  listActivity = () => this.list(`/activity?limit=${MAX_PAGE_LIMIT}`, mapActivity);
  pageTasks = (q?: PageQuery) => this.page('/tasks', mapTask, q);
  pageWorkflowRuns = (q?: PageQuery) => this.page('/workflow-runs', mapWorkflowRun, q);
  pageApprovals = (q?: PageQuery) => this.page('/approvals', mapApproval, q);
  pageActivity = (q?: PageQuery) => this.page('/activity', mapActivity, q);
  pageAudit = (q?: PageQuery) => this.page('/audit', mapAuditEntry, q);
  pageKnowledge = (q?: PageQuery) => this.page('/knowledge', mapKnowledge, q);
  getAuditIntegrity = async () => {
    const raw = await this.request('/audit/integrity');
    try { return mapAuditIntegrity(raw); } catch { throw new ApiResponseError('Unexpected payload shape from /audit/integrity.'); }
  };
  getPolicies = async () => {
    const raw = await this.request('/policies');
    try { return mapPolicies(raw); } catch { throw new ApiResponseError('Unexpected payload shape from /policies.'); }
  };
  getAttention = async (): Promise<AttentionSummary> => {
    const raw = await this.request('/attention');
    try {
      return mapAttention(raw);
    } catch {
      throw new ApiResponseError('Unexpected payload shape from /attention.');
    }
  };

  private checkId(id: string): string {
    if (!TASK_ID_RE.test(id)) throw new OperationUnavailableError('Invalid task id.');
    return encodeURIComponent(id);
  }

  getTask = async (id: string) => {
    const raw = await this.request(`/tasks/${this.checkId(id)}`);
    try { return mapTaskDetail(raw); } catch { throw new ApiResponseError('Unexpected payload shape from /tasks/{id}.'); }
  };
  pageTaskHistory = (id: string, q?: PageQuery) => this.page(`/tasks/${this.checkId(id)}/history`, mapTaskHistoryItem, q);
  getTaskGraph = async (q: { focus?: string | null; depth?: number } = {}) => {
    const p = new URLSearchParams();
    if (q.focus) { this.checkId(q.focus); p.set('focus', q.focus); p.set('depth', String(Math.min(5, Math.max(1, Math.trunc(q.depth ?? 2))))); }
    const raw = await this.request(`/tasks/graph${p.size ? `?${p}` : ''}`);
    try { return mapTaskGraph(raw); } catch { throw new ApiResponseError('Unexpected payload shape from /tasks/graph.'); }
  };

  // ---------------------------------------------------------------- web sign-in

  getAuthState = async (): Promise<WebAuthState> => mapWebAuthState(await this.request('/auth/status'));

  private signedIn(raw: unknown): Session {
    const session = obj(raw).session;
    this.csrf = csrfFrom(session);
    return mapSession(session);
  }

  signInWithPasskey = async (options: { passphrase?: string } = {}): Promise<Session> => {
    const o = obj(await this.write('/auth/login/options', {}, 'auth', { session: false }));
    const credential = await this.passkeys.get(obj(o.publicKey));
    const passphrase = typeof options.passphrase === 'string' && options.passphrase ? { passphrase: options.passphrase } : {};
    return this.signedIn(await this.write('/auth/login', { loginId: o.loginId, credential, ...passphrase }, 'auth', { session: false, timeoutMs: 30000 }));
  };

  unlockPasskeyStore = async (passphrase: string): Promise<void> => {
    if (typeof passphrase !== 'string' || !passphrase || passphrase.length > 1024) throw new OperationUnavailableError('The approver passphrase is required.');
    await this.write('/auth/unlock', { passphrase }, 'auth', { timeoutMs: 30000 });
  };

  enrollPasskey = async ({ code, passphrase, label }: EnrollRequest): Promise<Session> => {
    const o = obj(await this.write('/auth/enroll/options', { code: code.trim() }, 'auth', { session: false }));
    const credential = await this.passkeys.create(obj(o.publicKey));
    return this.signedIn(await this.write('/auth/enroll', { enrollId: o.enrollId, code: code.trim(), passphrase, label: label.trim() || 'passkey', credential }, 'auth', { session: false, timeoutMs: 30000 }));
  };

  signInWithTotp = async ({ code, passphrase }: TotpRequest): Promise<Session> =>
    this.signedIn(await this.write('/auth/totp/login', { code: code.trim(), passphrase }, 'auth', { session: false, timeoutMs: 30000 }));

  signOut = async (): Promise<void> => {
    try { await this.write('/auth/logout', {}, 'auth'); } finally { this.csrf = null; }
  };

  // ---------------------------------------------------------------- approval decisions

  private decisionBody(req: ApprovalDecisionRequest) {
    const reason = req.reason.replace(/\r\n?/g, '\n').trim();
    if (reason.length < 3 || reason.length > 500) throw new OperationUnavailableError('A reason between 3 and 500 characters is required.');
    if (UNSAFE_INPUT.test(reason)) throw new OperationUnavailableError('The reason contains control or invisible formatting characters.');
    if (!APPROVAL_ID_RE.test(req.approvalId)) throw new OperationUnavailableError('Invalid approval id.');
    if (req.decision !== 'APPROVE') return { decision: req.decision, reason };
    const expiresInMinutes = req.expiresInMinutes ?? 60; const maxUses = req.maxUses ?? 1;
    if (req.mandate) {
      // An autonomy mandate: the runtime grants it for 7 days, once; the page asks for exactly that.
      if (expiresInMinutes !== MANDATE_MINUTES || maxUses !== 1) throw new OperationUnavailableError('A mandate is granted for 7 days, once.');
      return { decision: req.decision, reason, expiresInMinutes, maxUses };
    }
    if (!Number.isInteger(expiresInMinutes) || expiresInMinutes < 1 || expiresInMinutes > 1440) throw new OperationUnavailableError('The grant lifetime must be 1 to 1440 minutes.');
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 10) throw new OperationUnavailableError('The number of uses must be 1 to 10.');
    return { decision: req.decision, reason, expiresInMinutes, maxUses };
  }

  prepareDecision = async (req: ApprovalDecisionRequest): Promise<PreparedDecision> => {
    const body = this.decisionBody(req);
    const status = await this.getRuntimeStatus();
    if (!status.capabilities.approvalDecisions) throw new OperationUnavailableError('The runtime does not accept approval decisions over HTTP. Use the trusted CLI channel.');
    const raw = obj(await this.write(`/approvals/${encodeURIComponent(req.approvalId)}/decision/options`, body, 'approval-decision'));
    let binding;
    try { binding = mapDecisionBinding(raw.binding); } catch { throw new ApiResponseError('The runtime returned an invalid decision confirmation.'); }
    const publicKey = obj(raw.publicKey);
    // The page checks, before any passkey prompt, that what will be signed is what was asked for.
    const g = binding.grant;
    const same = binding.approval.id === req.approvalId && binding.decision === body.decision && binding.reason === body.reason
      && (body.decision === 'APPROVE' ? !!g && g.expiresInMinutes === body.expiresInMinutes && g.maxUses === body.maxUses : g === null);
    // Windowed: no passkey prompt, so there is no challenge; the binding must still match.
    const windowed = raw.windowed === true;
    const digestVerified = same && (windowed || (typeof publicKey.challenge === 'string' && (await bindingDigest(binding)) === publicKey.challenge));
    return { request: { ...req, reason: body.reason }, stepUpId: String(raw.stepUpId ?? ''), binding, publicKey, digestVerified, windowed };
  };

  confirmDecision = async (p: PreparedDecision): Promise<DecidedApproval> => {
    if (!p.digestVerified) throw new OperationUnavailableError('The confirmation prepared by the runtime does not match your decision. Nothing was signed or sent.');
    const assertion = p.windowed ? undefined : await this.passkeys.get(p.publicKey);
    const raw = await this.write(`/approvals/${encodeURIComponent(p.request.approvalId)}/decision`, { ...this.decisionBody(p.request), stepUpId: p.stepUpId, ...(assertion ? { assertion } : {}) }, 'approval-decision', { timeoutMs: 30000 });
    // The UI only reflects the state the backend returns; nothing is updated optimistically.
    const resumed = (raw as { workflowResumed?: unknown } | null)?.workflowResumed;
    return { ...mapApproval(raw), workflowResumed: typeof resumed === 'string' && RUN_ID_RE.test(resumed) ? resumed : null };
  };

  // Several pending requests approved with one confirmation (one passkey, or none inside
  // the decision window when every request is SENSITIVE). The page checks the signed list first.
  private batchBody(req: BatchDecisionRequest) {
    const ids = [...new Set(req.approvalIds)];
    if (ids.length < 1 || ids.length > 20 || ids.some((id) => !APPROVAL_ID_RE.test(id))) throw new OperationUnavailableError('Choose 1 to 20 valid approval requests.');
    const { reason, expiresInMinutes, maxUses } = this.decisionBody({ approvalId: ids[0], decision: 'APPROVE', reason: req.reason, expiresInMinutes: req.expiresInMinutes, maxUses: req.maxUses });
    return { ids, reason, expiresInMinutes: expiresInMinutes!, maxUses: maxUses! };
  }

  prepareBatchDecision = async (req: BatchDecisionRequest): Promise<PreparedBatchDecision> => {
    const body = this.batchBody(req);
    const status = await this.getRuntimeStatus();
    if (!status.capabilities.approvalDecisions) throw new OperationUnavailableError('The runtime does not accept approval decisions over HTTP. Use the trusted CLI channel.');
    const raw = obj(await this.write('/approvals/batch/options', body, 'approval-decision'));
    const binding = obj(raw.binding) as unknown as BatchDecisionBinding;
    const list = Array.isArray(binding.approvals) ? binding.approvals : [];
    const g = obj(binding.grant);
    const same = binding.v === 1 && binding.decision === 'APPROVE' && binding.reason === body.reason && g.expiresInMinutes === body.expiresInMinutes && g.maxUses === body.maxUses
      && list.length === body.ids.length && list.every((a, i) => obj(a).id === body.ids[i]);
    const publicKey = obj(raw.publicKey);
    const windowed = raw.windowed === true;
    const digestVerified = same && (windowed || (typeof publicKey.challenge === 'string' && (await bindingDigest(binding)) === publicKey.challenge));
    return { request: { ...req, approvalIds: body.ids, reason: body.reason }, stepUpId: String(raw.stepUpId ?? ''), binding, publicKey, digestVerified, windowed };
  };

  confirmBatchDecision = async (p: PreparedBatchDecision): Promise<BatchDecisionResult> => {
    if (!p.digestVerified) throw new OperationUnavailableError('The confirmation prepared by the runtime does not match your selection. Nothing was signed or sent.');
    const assertion = p.windowed ? undefined : await this.passkeys.get(p.publicKey);
    const raw = obj(await this.write('/approvals/batch/decide', { ...this.batchBody(p.request), stepUpId: p.stepUpId, ...(assertion ? { assertion } : {}) }, 'approval-decision', { timeoutMs: 60000 }));
    const decided = Array.isArray(raw.decided) ? raw.decided.map((a) => ({ ...mapApproval(a), workflowResumed: null })) : [];
    const workflowsResumed = Array.isArray(raw.workflowsResumed) ? raw.workflowsResumed.filter((r): r is string => typeof r === 'string' && RUN_ID_RE.test(r)) : [];
    return { decided, workflowsResumed };
  };

  // ---------------------------------------------------------------- missions

  private checkMission(id: string): string {
    if (!MISSION_ID_RE.test(id)) throw new OperationUnavailableError('Invalid mission id.');
    return encodeURIComponent(id);
  }

  // Starts a task from the web: an agent mission, an AI-provider run (or its read-only agent mission),
  // or a decision gate. A task that cannot start rejects with ApiResponseError code NOT_STARTABLE and
  // its startability (the precise reason and what blocks it).
  startTaskMission = async (taskId: string): Promise<MissionActionResult> =>
    mapMissionAction(await this.write(`/tasks/${this.checkId(taskId)}/run`, {}, 'mission', { timeoutMs: 20000 }));

  answerTaskQuestion = async (taskId: string, text: string, allowFiles = false): Promise<MissionActionResult> => {
    const t = text.replace(/\r\n?/g, '\n').trim();
    if (t.length < 1 || t.length > 4000) throw new OperationUnavailableError('An answer of 1 to 4000 characters is required.');
    if (UNSAFE_INPUT.test(t)) throw new OperationUnavailableError('The answer contains control or invisible formatting characters.');
    return mapMissionAction(await this.write(`/tasks/${this.checkId(taskId)}/answer`, { text: t, ...(allowFiles ? { allowFiles: true } : {}) }, 'mission', { timeoutMs: 20000 }));
  };

  // A task in review: accepted with the passkey, or sent back to its agent with a comment.
  private taskReviewed(raw: unknown): TaskReviewResult {
    const r = obj(raw);
    return { status: String(r.status ?? ''), workflowResumed: typeof r.workflowResumed === 'string' ? r.workflowResumed : null, started: r.started ? mapMissionAction(r.started) : null };
  }

  readTaskChange = async (taskId: string, resultSha256: string, { list, index }: ReviewFileRef): Promise<FileChange> =>
    mapFileChange(await this.write(`/tasks/${this.checkId(taskId)}/change`, { resultSha256, list, index }, 'task-review', { timeoutMs: 20000 }), { list, index });

  prepareTaskAccept = async (taskId: string, expected: { resultSha256: string; read?: ReadFile[] }, note: string): Promise<PreparedTaskAccept> => {
    const id = this.checkId(taskId);
    const n = this.approvalNote(note);
    const read = (expected.read ?? []).map(({ list, index, sha256 }) => ({ list, index, sha256 }));
    const raw = obj(await this.write(`/tasks/${id}/accept/options`, { ...(n ? { note: n } : {}), ...(read.length ? { read } : {}) }, 'task-review'));
    const binding = obj(raw.binding) as unknown as TaskReviewBinding;
    const t = obj(binding.task);
    // Before any passkey prompt: what will be signed names exactly this task, the result and the files the page read and this note.
    const files = read.length ? binding.read?.files === read.length && binding.read.sha256 === (await sha256Hex(canonical(read))) : !binding.read;
    const same = binding.v === 1 && binding.action === 'task.accept' && t.id === taskId && expected.resultSha256 !== '' && t.resultSha256 === expected.resultSha256 && binding.note === n && files;
    const publicKey = obj(raw.publicKey);
    const digestVerified = same && typeof publicKey.challenge === 'string' && (await bindingDigest(binding)) === publicKey.challenge;
    return { taskId, note: n, stepUpId: String(raw.stepUpId ?? ''), binding, publicKey, digestVerified };
  };

  confirmTaskAccept = async (p: PreparedTaskAccept): Promise<TaskReviewResult> => {
    if (!p.digestVerified) throw new OperationUnavailableError('The result changed since this page read it, or the confirmation does not match it. Nothing was signed or sent; read the result again.');
    const assertion = await this.passkeys.get(p.publicKey);
    return this.taskReviewed(await this.write(`/tasks/${this.checkId(p.taskId)}/accept`, { ...(p.note ? { note: p.note } : {}), stepUpId: p.stepUpId, assertion }, 'task-review', { timeoutMs: 30000 }));
  };

  sendTaskBack = async (taskId: string, resultSha256: string, text: string): Promise<TaskReviewResult> => {
    const t = text.replace(/\r\n?/g, '\n').trim();
    if (t.length < 3 || t.length > 4000) throw new OperationUnavailableError('A comment of 3 to 4000 characters is required.');
    if (UNSAFE_INPUT.test(t)) throw new OperationUnavailableError('The comment contains control or invisible formatting characters.');
    return this.taskReviewed(await this.write(`/tasks/${this.checkId(taskId)}/send-back`, { text: t, resultSha256 }, 'mission', { timeoutMs: 30000 }));
  };

  runWorkflow = async (runId: string): Promise<WorkflowChainResult> => this.chain(runId, 'run');
  stopWorkflow = async (runId: string): Promise<WorkflowChainResult> => this.chain(runId, 'stop');
  // ---------------------------------------------------------------- objectives

  /** The objective as the runtime will read it (line endings, trimmed), checked before anything is sent. */
  private objectiveBody(req: NewObjectiveRequest) {
    const objective = String(req.objective ?? '').replace(/\r\n?/g, '\n').trim();
    if (objective.length < 3 || objective.length > 2000) throw new OperationUnavailableError('The objective must be 3 to 2000 characters.');
    if (UNSAFE_INPUT.test(objective)) throw new OperationUnavailableError('The objective contains control or invisible formatting characters.');
    const b = req.budgetUsd ?? null;
    if (b !== null && !(Number.isFinite(b) && b > 0 && b <= 10000)) throw new OperationUnavailableError('The budget must be above 0 and at most 10000 USD.');
    // The interface language: the agents write in it when the project has no language of its own.
    return { objective, agentsDecide: req.agentsDecide === true, budgetUsd: b === null ? null : Math.round(b * 100) / 100, language: getLanguage() };
  }
  private createdObjective(raw: unknown): CreatedObjective {
    try { return mapCreatedObjective(raw); } catch { throw new ApiResponseError('The runtime returned an unexpected answer for the new objective.'); }
  }

  checkObjectiveFolder = async (): Promise<FolderState> => mapFolderState(await this.write('/objectives/folder', {}, 'mission'));
  checkObjectiveLogins = async (): Promise<EndingLogin[]> => mapEndingLogins(await this.write('/objectives/logins', {}, 'mission'));

  createObjective = async (req: NewObjectiveRequest): Promise<CreatedObjective> => {
    const body = this.objectiveBody({ ...req, agentsDecide: false });
    return this.createdObjective(await this.write('/objectives', body, 'mission', { timeoutMs: 30000 }));
  };

  prepareObjective = async (req: NewObjectiveRequest): Promise<PreparedObjective> => {
    const body = this.objectiveBody({ ...req, agentsDecide: true });
    const raw = obj(await this.write('/objectives/options', body, 'mission'));
    // Daemon mode: nothing to sign yet; the mandate is confirmed once the objective exists.
    if (raw.confirmAfter === true) return { request: { ...req, objective: body.objective, agentsDecide: true, budgetUsd: body.budgetUsd }, stepUpId: '', binding: null, confirmAfter: true, publicKey: {}, digestVerified: false, windowed: false };
    const binding = obj(raw.binding) as unknown as ObjectiveBinding;
    const o = obj(binding.objective);
    // Before any passkey prompt: what will be signed names exactly this objective and this budget.
    const same = binding.v === 1 && binding.action === 'run.autonomy' && o.sha256 === (await sha256Hex(body.objective)) && o.length === body.objective.length
      && (binding.budgetUsd ?? null) === body.budgetUsd;
    const publicKey = obj(raw.publicKey);
    const windowed = raw.windowed === true;
    const digestVerified = same && (windowed || (typeof publicKey.challenge === 'string' && (await bindingDigest(binding)) === publicKey.challenge));
    return { request: { ...req, objective: body.objective, agentsDecide: true, budgetUsd: body.budgetUsd }, stepUpId: String(raw.stepUpId ?? ''), binding, confirmAfter: false, publicKey, digestVerified, windowed };
  };

  confirmObjective = async (p: PreparedObjective): Promise<CreatedObjective> => {
    if (p.confirmAfter) return this.createdObjective(await this.write('/objectives', this.objectiveBody(p.request), 'mission', { timeoutMs: 30000 }));
    if (!p.digestVerified) throw new OperationUnavailableError('The confirmation prepared by the runtime does not match your objective. Nothing was signed or sent.');
    const assertion = p.windowed ? undefined : await this.passkeys.get(p.publicKey);
    const raw = await this.write('/objectives', { ...this.objectiveBody(p.request), stepUpId: p.stepUpId, ...(assertion ? { assertion } : {}) }, 'mission', { timeoutMs: 30000 });
    return this.createdObjective(raw);
  };

  requestChanges = async (runId: string, feedback: string, tasks?: string[]): Promise<void> => {
    if (!RUN_ID_RE.test(runId)) throw new OperationUnavailableError('Invalid workflow run id.');
    const text = String(feedback ?? '').replace(/\r\n?/g, '\n').trim();
    if (text.length < 3 || text.length > 4000) throw new OperationUnavailableError('Say what to change, in 3 to 4000 characters.');
    if (UNSAFE_INPUT.test(text)) throw new OperationUnavailableError('The comment contains control or invisible formatting characters.');
    if (tasks !== undefined && (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > 12 || !tasks.every((k) => TASK_KEY_RE.test(k)))) throw new OperationUnavailableError('Choose 1 to 12 delivered tasks to redo.');
    await this.write(`/workflow-runs/${encodeURIComponent(runId)}/revise`, tasks ? { feedback: text, tasks: [...new Set(tasks)] } : { feedback: text }, 'mission', { timeoutMs: 20000 });
  };

  private async chain(runId: string, op: 'run' | 'stop'): Promise<WorkflowChainResult> {
    if (!RUN_ID_RE.test(runId)) throw new OperationUnavailableError('Invalid workflow run id.');
    const raw = await this.write(`/workflow-runs/${encodeURIComponent(runId)}/${op}`, {}, 'mission', { timeoutMs: 20000 });
    try { return mapChainResult(raw); } catch { throw new ApiResponseError('The runtime returned an unexpected workflow answer.'); }
  }

  cancelExecution = async (executionId: string): Promise<TaskExecution> => {
    if (!EXECUTION_ID_RE.test(executionId)) throw new OperationUnavailableError('Invalid execution id.');
    return mapExecution(await this.write(`/executions/${encodeURIComponent(executionId)}/cancel`, {}, 'mission'));
  };

  pageExecutions = async (q?: PageQuery): Promise<Page<TaskExecution>> => {
    const raw = await this.request(`/executions${pageSearch(q)}`, {}, ['Task runs', 'GET /executions']);
    try { return mapPage(raw, mapExecution); } catch { throw new ApiResponseError('Unexpected payload shape from /executions.'); }
  };

  sendMissionMessage = async (missionId: string, text: string): Promise<MissionActionResult> => {
    const t = text.replace(/\r\n?/g, '\n').trim();
    if (t.length < 1 || t.length > 4000) throw new OperationUnavailableError('A message of 1 to 4000 characters is required.');
    if (UNSAFE_INPUT.test(t)) throw new OperationUnavailableError('The message contains control or invisible formatting characters.');
    return mapMissionAction(await this.write(`/missions/${this.checkMission(missionId)}/messages`, { text: t }, 'mission', { timeoutMs: 20000 }));
  };

  cancelMission = async (missionId: string): Promise<MissionDetail> =>
    mapMissionDetail(await this.write(`/missions/${this.checkMission(missionId)}/cancel`, {}, 'mission'));

  getMission = async (missionId: string): Promise<MissionDetail> =>
    this.control(`/missions/${this.checkMission(missionId)}`, ['Mission detail', 'GET /missions/{id}'], mapMissionDetail);

  subscribeMission(missionId: string, after: number | null, onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription {
    const id = this.checkMission(missionId);
    const q = `?mission=${id}${after !== null && Number.isInteger(after) && after >= 0 ? `&after=${after}` : ''}`;
    return this.stream(q, onEvent, onState);
  }

  // ---------------------------------------------------------------- usage and provider configuration

  getUsage = async (q: UsageQuery = {}): Promise<UsageReport> => {
    const p = new URLSearchParams();
    for (const k of ['from', 'to'] as const) { const v = q[k]; if (v) { if (!DAY_RE.test(v)) throw new OperationUnavailableError('Dates are YYYY-MM-DD.'); p.set(k, v); } }
    if (q.groupBy) p.set('groupBy', q.groupBy);
    if (q.scope === 'all') p.set('scope', 'all');
    const qs = p.toString();
    return this.control(`/usage${qs ? `?${qs}` : ''}`, ['Usage', 'GET /usage'], mapUsageReport);
  };

  getProviderSettings = async (): Promise<ProviderSettings> => this.control('/providers/settings', ['Provider configuration', 'GET /providers/settings'], mapProviderSettings);

  /** The change as the runtime receives it: a key is replaced by its SHA-256, length and last 4 characters. */
  private async providerChangeBody(req: ProviderChangeRequest): Promise<Record<string, unknown>> {
    if (req.type === 'SETTINGS') {
      const n = Object.keys(req.values).length;
      if (n < 1 || n > 12) throw new OperationUnavailableError('Change 1 to 12 settings at a time.');
      return { type: 'SETTINGS', values: req.values };
    }
    if (!KEY_PROVIDERS.includes(req.provider)) throw new OperationUnavailableError('This provider has no key managed from the web UI.');
    if (req.type === 'REMOVE_KEY') return { type: 'REMOVE_KEY', provider: req.provider };
    const v = req.value.trim();
    if (!KEY_VALUE_RE.test(v)) throw new OperationUnavailableError('A key is 8 to 512 characters: letters, digits and . _ ~ + / = : - only.');
    return { type: 'SET_KEY', provider: req.provider, valueSha256: await sha256Hex(v), length: v.length, last4: v.length >= 20 ? v.slice(-4) : null };
  }

  prepareProviderChange = async (req: ProviderChangeRequest): Promise<PreparedProviderChange> => {
    const change = await this.providerChangeBody(req);
    const status = await this.getRuntimeStatus();
    if (!status.capabilities.providerConfig) throw new OperationUnavailableError('The runtime does not accept provider changes over HTTP. Use the global config and environment variables.');
    const raw = obj(await this.write('/providers/config/options', { change }, 'provider-config'));
    let binding;
    try { binding = mapProviderConfigBinding(raw.binding); } catch { throw new ApiResponseError('The runtime returned an invalid change confirmation.'); }
    const publicKey = obj(raw.publicKey);
    const got = binding.change as Record<string, unknown>;
    // Before any passkey prompt: what will be signed is exactly what was asked for (the runtime adds
    // the variable name; settings may come back normalized, which the dialog shows).
    let same = got.type === change.type;
    if (same && change.type !== 'SETTINGS') same = got.provider === change.provider && (change.type === 'REMOVE_KEY' || (got.valueSha256 === change.valueSha256 && got.length === change.length && got.last4 === change.last4));
    if (same && change.type === 'SETTINGS') same = canonical(Object.keys(obj(got.values)).sort()) === canonical(Object.keys(req.type === 'SETTINGS' ? req.values : {}).sort());
    const digestVerified = same && typeof publicKey.challenge === 'string' && (await bindingDigest(binding)) === publicKey.challenge;
    return { request: req, stepUpId: String(raw.stepUpId ?? ''), binding, publicKey, digestVerified };
  };

  confirmProviderChange = async (p: PreparedProviderChange): Promise<ProviderSettings> => {
    if (!p.digestVerified) throw new OperationUnavailableError('The confirmation prepared by the runtime does not match your change. Nothing was signed or sent.');
    const assertion = await this.passkeys.get(p.publicKey);
    const change = await this.providerChangeBody(p.request);
    const body = { change: p.binding.change.type === 'SETTINGS' ? p.binding.change : change, stepUpId: p.stepUpId, assertion, ...(p.request.type === 'SET_KEY' ? { value: p.request.value.trim() } : {}) };
    return mapProviderSettings(await this.write('/providers/config', body, 'provider-config', { timeoutMs: 30000 }));
  };

  getProjectSettings = async (): Promise<ProjectSettings> => this.control('/settings', ['Project settings', 'GET /settings'], mapProjectSettings);

  private projectChangeBody(c: ProjectSettingsChange): Record<string, unknown> {
    const nv = Object.keys(c.values).length; const na = Object.keys(c.agents).length;
    if (nv + na < 1) throw new OperationUnavailableError('Nothing to change.');
    if (nv > 12 || na > 40) throw new OperationUnavailableError('Change at most 12 settings and 40 agents at a time.');
    return { type: 'PROJECT_SETTINGS', ...(nv ? { values: c.values } : {}), ...(na ? { agents: c.agents } : {}) };
  }

  prepareProjectSettingsChange = async (req: ProjectSettingsChange): Promise<PreparedProjectSettingsChange> => {
    const change = this.projectChangeBody(req);
    const status = await this.getRuntimeStatus();
    if (!status.capabilities.projectSettings) throw new OperationUnavailableError('The runtime does not accept settings changes over HTTP. Use the CLI.');
    const raw = obj(await this.write('/settings/options', { change }, 'settings'));
    let binding;
    try { binding = mapProjectSettingsBinding(raw.binding); } catch { throw new ApiResponseError('The runtime returned an invalid change confirmation.'); }
    const publicKey = obj(raw.publicKey);
    // Before any passkey prompt: what will be signed is exactly what was asked for, value by value.
    const got = binding.change as Record<string, unknown>;
    const same = got.type === 'PROJECT_SETTINGS'
      && canonical(obj(got.values)) === canonical(Object.fromEntries(Object.entries(req.values).sort(([a], [b]) => (a < b ? -1 : 1))))
      && canonical(obj(got.agents)) === canonical(Object.fromEntries(Object.entries(req.agents).sort(([a], [b]) => (a < b ? -1 : 1))));
    const digestVerified = same && typeof publicKey.challenge === 'string' && (await bindingDigest(binding)) === publicKey.challenge;
    return { request: req, stepUpId: String(raw.stepUpId ?? ''), binding, publicKey, digestVerified };
  };

  confirmProjectSettingsChange = async (p: PreparedProjectSettingsChange): Promise<ProjectSettings> => {
    if (!p.digestVerified) throw new OperationUnavailableError('The confirmation prepared by the runtime does not match your change. Nothing was signed or sent.');
    const assertion = await this.passkeys.get(p.publicKey);
    return mapProjectSettings(await this.write('/settings', { change: p.binding.change, stepUpId: p.stepUpId, assertion }, 'settings', { timeoutMs: 30000 }));
  };

  // Control center read models. Ids are checked before any request; a runtime that predates these
  // endpoints answers 404 "Unknown endpoint.", reported as a BackendGapError (docs/frontend.md).
  private control<T>(path: string, gap: [string, string], fn: (x: unknown) => T): Promise<T> {
    return this.request(path, {}, gap).then((raw) => {
      try { return fn(raw); } catch { throw new ApiResponseError(`Unexpected payload shape from ${gap[1].replace(/^GET /, '')}.`); }
    });
  }

  getWorkflowDefinition = async (workflowId: string) => {
    if (!WORKFLOW_ID_RE.test(workflowId)) throw new OperationUnavailableError('Invalid workflow id.');
    return this.control(`/workflows/${encodeURIComponent(workflowId)}/definition`, ['The workflow definition', 'GET /workflows/{workflowId}/definition'], mapWorkflowDefinition);
  };
  getExecutionLog = async (missionId: string, q: { cursor?: string | null; limit?: number } = {}) => {
    if (!MISSION_ID_RE.test(missionId)) throw new OperationUnavailableError('Invalid mission id.');
    const p = new URLSearchParams();
    if (q.limit !== undefined) p.set('limit', String(Math.min(2000, Math.max(1, Math.trunc(q.limit)))));
    if (q.cursor) p.set('cursor', q.cursor);
    return this.control(`/missions/${encodeURIComponent(missionId)}/log${p.size ? `?${p}` : ''}`, ['Mission logs', 'GET /missions/{id}/log'], mapExecutionLog);
  };
  pageDeliverables = async (q?: PageQuery) => {
    const raw = await this.request(`/deliverables${pageSearch({ ...q, status: undefined })}`, {}, ['The deliverables index', 'GET /deliverables']);
    try { return mapPage(raw, mapDeliverableRecord); } catch { throw new ApiResponseError('Unexpected payload shape from /deliverables.'); }
  };
  getDeliverable = async (id: string) => {
    if (!DELIVERABLE_ID_RE.test(id)) throw new OperationUnavailableError('Invalid deliverable id.');
    return this.control(`/deliverables/${encodeURIComponent(id)}`, ['Deliverable history', 'GET /deliverables/{id}'], mapDeliverableRecord);
  };
  getDeliverableContent = async (id: string, version: number) => {
    if (!DELIVERABLE_ID_RE.test(id)) throw new OperationUnavailableError('Invalid deliverable id.');
    if (!Number.isInteger(version) || version < 1 || version > 999999) throw new OperationUnavailableError('Invalid version number.');
    return this.control(`/deliverables/${encodeURIComponent(id)}/versions/${version}/content`, ['Deliverable content', 'GET /deliverables/{id}/versions/{n}/content'], mapDeliverableContent);
  };

  generateDeliverableExport = async (id: string, version: number, format: 'pdf' | 'html', draft: boolean): Promise<GeneratedExport> => {
    if (!DELIVERABLE_ID_RE.test(id)) throw new OperationUnavailableError('Invalid deliverable id.');
    if (!Number.isInteger(version) || version < 1 || version > 999999) throw new OperationUnavailableError('Invalid version number.');
    if (format !== 'pdf' && format !== 'html') throw new OperationUnavailableError('Invalid format.');
    // Printing a PDF starts a headless browser on the runtime host: allow it time.
    const raw = await this.write(`/deliverables/${encodeURIComponent(id)}/versions/${version}/export`, { format, draft: draft === true }, 'deliverable-export', { timeoutMs: 180000 });
    const r = (raw ?? {}) as Record<string, unknown>;
    const name = typeof r.name === 'string' && EXPORT_NAME_RE.test(r.name) ? r.name : null;
    if (!name || (r.format !== 'pdf' && r.format !== 'html')) throw new ApiResponseError('The runtime returned an unexpected export answer.');
    return { name, format: r.format, draft: r.draft === true, approved: r.approved === true,
      sizeBytes: typeof r.sizeBytes === 'number' && Number.isInteger(r.sizeBytes) && r.sizeBytes >= 0 ? r.sizeBytes : null,
      fallback: typeof r.fallback === 'string' ? r.fallback.slice(0, 400) : null };
  };

  private checkVersion(id: string, version: number) {
    if (!DELIVERABLE_ID_RE.test(id)) throw new OperationUnavailableError('Invalid deliverable id.');
    if (!Number.isInteger(version) || version < 1 || version > 999999) throw new OperationUnavailableError('Invalid version number.');
  }
  private approvalNote(note: string): string {
    const n = String(note ?? '').replace(/\r\n?/g, '\n').trim();
    if (n.length > 500) throw new OperationUnavailableError('The note is at most 500 characters.');
    if (UNSAFE_INPUT.test(n)) throw new OperationUnavailableError('The note contains control or invisible formatting characters.');
    return n;
  }

  prepareDeliverableApproval = async (id: string, version: number, expected: { sha256: string | null }, note: string): Promise<PreparedDeliverableApproval> => {
    this.checkVersion(id, version);
    const n = this.approvalNote(note);
    const raw = obj(await this.write(`/deliverables/${encodeURIComponent(id)}/versions/${version}/approve/options`, n ? { note: n } : {}, 'deliverable-approval'));
    const binding = obj(raw.binding) as unknown as DeliverableApprovalBinding;
    const d = obj(binding.deliverable);
    // Before any passkey prompt: what will be signed names exactly this version, the content the page
    // read (its SHA-256 from the runtime) and this note.
    const same = binding.v === 1 && binding.action === 'deliverable.approve' && d.version === version && typeof d.contentSha256 === 'string'
      && expected.sha256 !== null && d.contentSha256 === expected.sha256 && binding.note === n;
    const publicKey = obj(raw.publicKey);
    const digestVerified = same && typeof publicKey.challenge === 'string' && (await bindingDigest(binding)) === publicKey.challenge;
    return { id, version, note: n, stepUpId: String(raw.stepUpId ?? ''), binding, publicKey, digestVerified };
  };

  confirmDeliverableApproval = async (p: PreparedDeliverableApproval): Promise<void> => {
    if (!p.digestVerified) throw new OperationUnavailableError('The confirmation prepared by the runtime does not match this version. Nothing was signed or sent.');
    this.checkVersion(p.id, p.version);
    const assertion = await this.passkeys.get(p.publicKey);
    await this.write(`/deliverables/${encodeURIComponent(p.id)}/versions/${p.version}/approve`, { ...(p.note ? { note: p.note } : {}), stepUpId: p.stepUpId, assertion }, 'deliverable-approval', { timeoutMs: 30000 });
  };

  checkProviders = async (): Promise<ProviderCheckRun> => mapProviderCheck(await this.write('/providers/check', {}, 'provider-check', { timeoutMs: 60000 }));

  runSecuritySelfTest = async (): Promise<SelfTestRun> => {
    const r = obj(await this.write('/security/self-test', {}, 'security-self-test', { timeoutMs: 180000 }));
    const at = typeof r.at === 'string' && !Number.isNaN(Date.parse(r.at)) ? r.at : null;
    if (!at) throw new ApiResponseError('The runtime returned an unexpected self-test answer.');
    const results: SelfTestRun['results'] = {};
    for (const [k, v] of Object.entries(obj(r.results))) if (/^[a-z-]{1,40}$/.test(k) && (v === 'PASS' || v === 'FAIL' || v === 'SKIP')) results[k] = v;
    return { at, recorded: r.recorded === true, detail: typeof r.detail === 'string' ? r.detail.slice(0, 300) : null, results };
  };

  /**
   * A recorded publication export as a Blob. The file is not JSON, so it is read here instead of
   * through request(): same credentials and project header, a longer timeout, and a check that the
   * runtime answered with the file type of the name asked for.
   */
  downloadDeliverableExport = async (id: string, version: number, name: string) => {
    if (!DELIVERABLE_ID_RE.test(id)) throw new OperationUnavailableError('Invalid deliverable id.');
    if (!Number.isInteger(version) || version < 1 || version > 999999) throw new OperationUnavailableError('Invalid version number.');
    if (!EXPORT_NAME_RE.test(name)) throw new OperationUnavailableError('Invalid export name.');
    const path = `/deliverables/${encodeURIComponent(id)}/versions/${version}/exports/${encodeURIComponent(name)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.url(path), { credentials: 'same-origin', headers: { Accept: 'application/pdf, text/html', ...this.projectHeader() }, signal: controller.signal });
      } catch { throw new ApiUnavailableError('No KELVYRON runtime API answered.', path); }
      await this.projectLost(response);
      if (response.status === 401) { this.csrf = null; this.onUnauthorized?.(); throw new ApiAuthError('Your session is missing or expired. Sign in again through the runtime.', 401); }
      if (response.status === 403) throw new ApiAuthError('The runtime refused this request for your session.', 403);
      if (!response.ok) {
        let code: string | undefined;
        try { const b = await response.json() as { error?: { code?: unknown } }; code = typeof b?.error?.code === 'string' ? b.error.code : undefined; } catch { /* not JSON */ }
        if (response.status === 404) throw new ApiResponseError('The file is no longer there. Export it again: kelvyron deliverable export.', 404, code);
        if (code === 'INTEGRITY') throw new ApiResponseError('The file changed after it was exported, so it is not served. Export it again: kelvyron deliverable export.', response.status, code);
        throw new ApiResponseError(`The runtime answered with HTTP ${response.status}.`, response.status, code);
      }
      const type = response.headers.get('content-type') ?? '';
      if (!type.startsWith(name.endsWith('.pdf') ? 'application/pdf' : 'text/html')) throw new ApiResponseError('The runtime did not answer with the exported file.');
      return await response.blob();
    } finally { clearTimeout(timer); }
  };

  /** Events of the project shown, plus "projects.changed" when another project changes (the list of projects). */
  subscribe(onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription {
    return this.stream('?projects=all', onEvent, onState);
  }

  private stream(query: string, onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription {
    let inner: EventSubscription | null = null;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    const start = () => {
      this.getRuntimeStatus()
        .then((status) => {
          if (closed) return;
          if (!status.capabilities.events) return onState('unsupported');
          // A browser opens an event stream without headers: the project goes in the query.
          const withProject = this.project ? `${query}${query ? '&' : '?'}project=${encodeURIComponent(this.project)}` : query;
          inner = connectEventStream(this.url(`/events${withProject}`), onEvent, onState, this.options.eventSourceFactory);
        })
        .catch(() => {
          if (closed) return;
          // Not signed in yet (the page opened before the sign-in) or the runtime is restarting: try
          // again, so live updates start by themselves. Giving up here left a page frozen until reloaded.
          attempt += 1;
          onState('reconnecting');
          timer = setTimeout(start, Math.min(STREAM_RETRY_MAX_MS, 1000 * 2 ** Math.min(attempt, 5)));
        });
    };
    start();
    return { close: () => { closed = true; if (timer) clearTimeout(timer); inner?.close(); onState('closed'); } };
  }
}

/** Query string for a page request. Values are validated here too, so nothing odd reaches the URL. */
export function pageSearch(q: PageQuery = {}): string {
  const p = new URLSearchParams();
  if (q.limit !== undefined) p.set('limit', String(Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.trunc(q.limit)))));
  if (q.status?.length) p.set('status', q.status.filter((s) => /^[A-Z_]{1,32}$/.test(s)).join(','));
  if (q.run && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(q.run)) p.set('run', q.run);
  if (q.type && /^[a-z][a-z0-9._-]{0,79}$/.test(q.type)) p.set('type', q.type);
  if (q.actor && /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(q.actor)) p.set('actor', q.actor);
  if (q.kind && /^[a-z][a-z-]{0,40}$/.test(q.kind)) p.set('kind', q.kind);
  if (q.cursor) p.set('cursor', q.cursor);
  const s = p.toString();
  return s ? `?${s}` : '';
}
