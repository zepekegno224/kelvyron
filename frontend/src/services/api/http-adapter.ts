import type { ApprovalDecisionRequest, ConnectionState, EventSubscription, RuntimeAdapter } from './adapter';
import { ApiAuthError, ApiResponseError, ApiUnavailableError, BackendGapError, OperationUnavailableError } from './errors';
import {
  MAX_PAGE_LIMIT, TASK_ID_RE, mapActivity, mapTaskDetail, mapTaskGraph, mapTaskHistoryItem, mapAgent, mapApproval, mapAttention, mapList, mapPage, mapProject, mapProvider, mapRuntimeStatus,
  mapSecurityReport, mapSession, mapTask, mapWorkflowRun,
} from './mappers';
import type { Approval, AttentionSummary, Page, PageQuery, RuntimeStatus, Session } from '../../types/domain';
import type { RuntimeEvent } from '../../types/events';
import { connectEventStream } from '../events/event-stream';

export interface HttpAdapterOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  eventSourceFactory?: (url: string) => EventSource;
}

/**
 * Real HTTP adapter for the contract in docs/frontend-api-contract.md.
 * Authentication relies on an HttpOnly session cookie set by the backend; this adapter
 * never reads, stores or sends credentials itself.
 */
export class HttpRuntimeAdapter implements RuntimeAdapter {
  readonly mode = 'live' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: HttpAdapterOptions) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  private url(path: string): string {
    return `${this.options.baseUrl.replace(/\/$/, '')}${path}`;
  }

  private async request(path: string, init: RequestInit = {}): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(path), {
        ...init,
        credentials: 'same-origin',
        headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
        signal: controller.signal,
      });
    } catch {
      throw new ApiUnavailableError(
        'No Bootstrap Runtime API answered. The runtime currently has no HTTP server; use the CLI or start the frontend in demo mode.',
        path,
      );
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 401) throw new ApiAuthError('Your session is missing or expired. Sign in again through the runtime.', 401);
    if (response.status === 403) throw new ApiAuthError('The runtime refused this request for your session.', 403);
    if (response.status === 404 || response.status === 501) {
      throw new ApiUnavailableError(`The runtime does not provide ${path} yet.`, path);
    }
    if (!response.ok) throw new ApiResponseError(`The runtime answered with HTTP ${response.status}.`, response.status);
    const type = response.headers.get('content-type') ?? '';
    if (!type.includes('application/json')) {
      throw new ApiUnavailableError(`${path} did not return JSON. No Bootstrap Runtime API is serving this address.`, path);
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
  getSession = async (): Promise<Session> => mapSession(await this.request('/session'));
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

  async decideApproval(req: ApprovalDecisionRequest): Promise<Approval> {
    const [status, session] = await Promise.all([this.getRuntimeStatus(), this.getSession()]);
    if (!status.capabilities.approvalDecisions) {
      throw new OperationUnavailableError('The runtime does not accept approval decisions over HTTP. Use the trusted CLI channel.');
    }
    if (!session.authenticated) throw new ApiAuthError('An authenticated session is required to decide approvals.', 401);
    const reason = req.reason.trim();
    if (reason.length < 3 || reason.length > 500) throw new OperationUnavailableError('A reason between 3 and 500 characters is required.');
    if (!/^apr-[A-Za-z0-9-]+$/.test(req.approvalId)) throw new OperationUnavailableError('Invalid approval id.');
    const raw = await this.request(`/approvals/${encodeURIComponent(req.approvalId)}/decision`, {
      method: 'POST',
      headers: { 'X-Bootstrap-Intent': 'approval-decision' },
      body: JSON.stringify({ decision: req.decision, reason }),
    });
    // The UI only reflects the state the backend returns; nothing is updated optimistically.
    return mapApproval(raw);
  }

  // Control center read models: the runtime API does not serve them yet (docs/frontend.md,
  // "Control center backend gaps"). No request is sent and no placeholder data is returned.
  getWorkflowDefinition = async (_workflowId: string): Promise<never> => { throw new BackendGapError('The workflow definition', 'GET /workflows/{workflowId}/definition'); };
  getExecutionLog = async (_missionId: string): Promise<never> => { throw new BackendGapError('Mission logs', 'GET /missions/{id}/log'); };
  pageDeliverables = async (_q?: PageQuery): Promise<never> => { throw new BackendGapError('The deliverables index', 'GET /deliverables'); };
  getDeliverable = async (_id: string): Promise<never> => { throw new BackendGapError('Deliverable history', 'GET /deliverables/{id}'); };
  getDeliverableContent = async (_id: string, _version: number): Promise<never> => { throw new BackendGapError('Deliverable content', 'GET /deliverables/{id}/versions/{n}/content'); };

  subscribe(onEvent: (event: RuntimeEvent) => void, onState: (state: ConnectionState) => void): EventSubscription {
    let inner: EventSubscription | null = null;
    let closed = false;
    this.getRuntimeStatus()
      .then((status) => {
        if (closed) return;
        if (!status.capabilities.events) return onState('unsupported');
        inner = connectEventStream(this.url('/events'), onEvent, onState, this.options.eventSourceFactory);
      })
      .catch(() => !closed && onState('unsupported'));
    return { close: () => { closed = true; inner?.close(); onState('closed'); } };
  }
}

/** Query string for a page request. Values are validated here too, so nothing odd reaches the URL. */
export function pageSearch(q: PageQuery = {}): string {
  const p = new URLSearchParams();
  if (q.limit !== undefined) p.set('limit', String(Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.trunc(q.limit)))));
  if (q.status?.length) p.set('status', q.status.filter((s) => /^[A-Z_]{1,32}$/.test(s)).join(','));
  if (q.cursor) p.set('cursor', q.cursor);
  const s = p.toString();
  return s ? `?${s}` : '';
}
