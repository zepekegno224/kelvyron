// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Local HTTP API for the web frontend (docs/frontend-api-contract.md).
// node:http only, no dependencies. Reads are a thin read model over the same runtime the CLI builds,
// authorized by the bearer token or a signed-in human session. A small write side
// (runtime/api/web-layer.mjs) accepts approval decisions, mission start, follow-up and cancel, only
// from a human web session (passkey or TOTP sign-in) with CSRF protection, and every approval
// decision needs its own passkey assertion with user verification bound to that decision. The bearer
// token never authorizes a write. docs/security.md, "Web authentication and decisions".
import { knownProjects, resolveProject } from '../core/projects-registry.mjs';
import { createServer } from 'node:http';
import { attentionItems, pendingRetries } from '../core/orchestrator/retry-policy.mjs';
import { autopilotOf } from '../core/orchestrator/autopilot.mjs';
import { MANDATE_SCOPE } from '../core/orchestrator/autonomy.mjs';
import { randomBytes, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import { lstatSync, statSync, mkdirSync, chmodSync, unlinkSync, openSync, fstatSync, readSync, closeSync, realpathSync, constants as fsConstants } from 'node:fs';
import { join, basename, sep, extname } from 'node:path';
import { createRuntime, VERSION } from '../core/runtime.mjs';
import { globalHome, projectPaths, WORKSPACE_DIR } from '../core/paths.mjs';
import { homedir } from 'node:os';
import { CLASSES, OPERATIONS, REQUIRES_APPROVAL } from '../security/classification.mjs';
import { atomicWrite, confinedPath } from '../core/util/fs.mjs';
import { terminalText } from '../core/util/terminal.mjs';
import { redact, redactString } from '../security/secret-redaction.mjs';
import { answered } from '../core/execution/provider-check.mjs';
import { reportOf, reviewOf } from '../core/orchestrator/autonomy.mjs';
import { personReview } from '../core/orchestrator/task-review.mjs';
import { isApproverConfigured } from '../security/approver-secret.mjs';
import { readSelfTestRecord } from '../security/isolation-self-test.mjs';
import { sandboxMode } from '../security/agent-sandbox.mjs';
import { criteriaStatus, shownStatus, storedComments, interventionApprovalId } from '../core/task-engine/task-annotations.mjs';
import { createWebLayer } from './web-layer.mjs';
import { EXPORT_NAME } from '../../company/deliverables/deliverable-store.mjs';
import { parseUsageQuery, usageReport, UsageQueryError } from './usage.mjs';
import { providerSettingsView } from './provider-settings.mjs';
import { runtimeSettingsView } from './runtime-settings.mjs';
import { EXECUTION_ID, EXECUTION_STATUSES, executionView } from '../core/execution/execution-tracker.mjs';

export const API_BASE = '/api/v1';
export const DEFAULT_PORT = 7878;
export const LIMITS = Object.freeze({
  // 32 KiB: on localhost every port shares the cookie jar, and the cookies of other local apps
  // (single sign-on tokens of several KiB each) come with every request; 8 KiB refused whole pages.
  maxHeaderBytes: 32 * 1024, requestTimeoutMs: 10_000, headersTimeoutMs: 3_000, keepAliveTimeoutMs: 5_000,
  idleSocketMs: 5_000, connectionsCheckMs: 500,
  maxConnections: 64, hardMaxConnections: 256, maxInFlight: 4, maxRequestsPerSocket: 100,
});
// Cursor pagination of the list endpoints (docs/frontend-api-contract.md, "Pagination").
// maxActivityScan bounds how many of the newest audit entries /activity pages over; beyond it the
// page says truncated:true instead of dropping entries silently. maxAttention bounds the pending
// approvals returned by /attention (pendingTotal and truncated always tell the full count).
export const PAGING = Object.freeze({
  defaultLimit: 100, maxLimit: 500, maxCursorChars: 512, maxCursorKeyChars: 200, maxActivityScan: 50_000, maxAttention: 1000,
});
// Defaults; the live values come from the web layer (security.web.decisions can turn decisions off).
export const CAPABILITIES = Object.freeze({ events: true, approvalDecisions: true, missions: true, webAuth: true, agentQuestions: false, usage: true, providerConfig: true, projectSettings: true, taskRuns: true, executionCancel: true, workflowRuns: true, deliverableExport: true, deliverableApproval: true, taskReview: true, securitySelfTest: true });

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
export const isLoopbackAddress = (h) => LOOPBACK_HOSTS.has(String(h).toLowerCase()) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(h));
/**
 * A name under .localhost, such as kelvyron.localhost (RFC 6761): browsers resolve every one of them
 * to the loopback address themselves, never through DNS, so a page can reach this server under its
 * own name and keep its own cookies (localhost shares one cookie jar across ports). Never a bare
 * "localhost" and never a name that only starts with one.
 */
export const isLocalhostName = (h) => /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+localhost$/i.test(String(h)) && String(h).length <= 253;

// ---------------------------------------------------------------- token

// A fresh random token per server start, stored 0600 in KELVYRON_HOME/api/token (directory 0700).
// The token is never printed or logged; only its file path is.
export function tokenFile(env = process.env) { return join(globalHome(env), 'api', 'token'); }
export function createToken(env = process.env, token) {
  const dir = join(globalHome(env), 'api');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('the API token directory is not a plain directory; refusing to write the token');
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error('the API token directory is owned by another user; refusing to write the token');
  chmodSync(dir, 0o700);
  token ??= randomBytes(32).toString('base64url');
  const file = tokenFile(env);
  atomicWrite(file, `${token}\n`, 0o600);
  chmodSync(file, 0o600);
  return { token, file };
}

const digest = (s) => createHash('sha256').update(String(s)).digest();
// Constant time: both sides are hashed to a fixed length first, so neither length nor content leaks.
export function tokenMatches(header, token) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  return timingSafeEqual(digest(header.slice(7).trim()), digest(token));
}

// ---------------------------------------------------------------- read models

const iso = (v) => (typeof v === 'string' && v ? v : null);
const strs = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const RUN_STATUS = { RUNNING: 'RUNNING', COMPLETED: 'COMPLETED', FAILED: 'FAILED', CANCELLED: 'CANCELLED', WAITING_APPROVAL: 'BLOCKED', BLOCKED: 'BLOCKED', PENDING: 'PENDING' };
const AGENT_STATUS = { CREATED: 'INACTIVE', REGISTERED: 'INACTIVE', DISABLED: 'INACTIVE', AVAILABLE: 'IDLE', COMPLETED: 'IDLE', FAILED: 'IDLE', ASSIGNED: 'ACTIVE', RUNNING: 'ACTIVE', WAITING: 'ACTIVE', REVIEW: 'ACTIVE' };

function status(rt, capabilities = CAPABILITIES) {
  const project = rt.state.getSingleton('project');
  const warnings = [...(rt.configWarnings ?? []).map(String)];
  if (!project) warnings.push('Workspace not initialized: run "kelvyron init".');
  warnings.push(capabilities.approvalDecisions
    ? 'The bearer token is read-only. Approval decisions and mission actions need a signed-in human web session, and every decision a passkey confirmation.'
    : capabilities.approverDaemonRequired
      ? 'Web approval decisions and provider key changes need the separate approver identity (in-process web decisions are off by default): decide on the CLI, or install the approver identity.'
      : 'Web approval decisions are turned off (security.web.decisions is false): decide on the CLI.');
  return {
    version: VERSION, available: true, storage: rt.state.storage.kind === 'sqlite' ? 'sqlite' : 'file',
    interactionModel: rt.config.interaction === 'AGENT_FIRST' ? 'AGENT_FIRST' : rt.config.interaction === 'CLI_FIRST' ? 'CLI_FIRST' : null,
    // Project language (config "language"): the default language of the web interface.
    language: rt.config.language === 'en' || rt.config.language === 'fr' ? rt.config.language : null,
    capabilities: { ...capabilities }, warnings, checkedAt: new Date().toISOString(),
  };
}

// Multi-project: every project this server knows (runtime/core/projects-registry.mjs), its own first.
// "served": the folder the server was started in (none when it runs without a project); "current":
// the project this request acts on; "waiting": how many things wait for a person there.
// Each row is kept by the server (rt.projectRow) while nothing changed in that project, so the
// list, read again at every live event, does not open every project each time.
function projects(rt) {
  const known = rt.knownProjects?.() ?? [{ id: rt.paths.projectId, root: rt.paths.root, served: true }];
  const rows = [];
  const cached = rt.projectRow ?? ((k, build) => build());
  for (const k of known) {
    const row = cached(k, () => projectRow(rt, k));
    if (row) rows.push({ ...row, current: k.id === rt.paths.projectId });
  }
  return rows;
}

/** Every project the server knows, opened for the usage report of all projects (scope=all). */
function usageSources(rt) {
  const out = [];
  for (const k of rt.knownProjects?.() ?? []) {
    let prt; try { prt = k.id === rt.paths.projectId ? rt : rt.openProject(k.root); } catch { continue; }
    let name = null; try { name = prt.state.getSingleton('project')?.name ?? null; } catch { /* unnamed */ }
    out.push({ id: k.id, name, rt: prt });
  }
  return out;
}

/** One row of GET /projects (without "current", which depends on the request). */
function projectRow(rt, k) {
  let prt = null;
  try { prt = k.id === rt.paths.projectId ? rt : rt.openProject(k.root); } catch { return null; }
  const p = prt.state.getSingleton('project');
  if (!p) return null;
  const profile = prt.state.getSingleton('profile');
  const types = profile?.classification?.types ?? [];
  // What waits for a person there (pending approvals, reviews, failures...), for the list of projects.
  let waiting = null;
  try { waiting = prt.approvals.list().filter((a) => a.status === 'PENDING').length + attentionItems(prt).filter((i) => i.needsYou).length; } catch { /* unknown */ }
  return {
    id: k.id, name: String(p.name ?? k.id), root: prt.paths.root, mode: p.mode ?? null,
    type: types.length === 1 ? types[0] : types.length > 1 ? 'MIXED_PROJECT' : 'UNKNOWN_PROJECT',
    classificationConfidence: typeof profile?.classification?.confidence === 'number' ? profile.classification.confidence : null,
    status: p.activeWorkflowRun ? 'ACTIVE' : 'IDLE', objective: p.objective ?? null,
    activeWorkflowRun: p.activeWorkflowRun ?? null, lastActivityAt: iso(p.updatedAt),
    served: k.served === true, waiting,
  };
}

// How long a project row may be reused at most, even when nothing changed on disk: what waits for a
// person also depends on the time (an execution running beyond its limit).
const PROJECT_ROW_TTL_MS = 30_000;
const PROJECT_ROW_MAX = 256;
/** Changes whenever the project's state, approvals or audit change (sizes and modification times). */
function projectStamp(root, env) {
  const p = projectPaths(root, env);
  return [p.state, p.stateDb, `${p.stateDb}-wal`, p.approvals, p.audit].map((f) => { try { const st = statSync(f); return `${st.size}:${st.mtimeMs}`; } catch { return '-'; } }).join('|');
}

// Annotation summaries carried by every task read model (lists, detail, graph nodes).
const dueAt = (t) => (typeof t.dueAt === 'string' && t.dueAt.length <= 40 ? t.dueAt : null);
const annotationSummary = (t) => {
  const crit = criteriaStatus(t).map(shownStatus); const comments = storedComments(t);
  return {
    dueAt: dueAt(t), commentCount: comments.length, decisionCount: comments.filter((c) => c.kind === 'decision').length,
    criteriaSummary: { total: crit.length, met: crit.filter((s) => s === 'MET').length, notMet: crit.filter((s) => s === 'NOT_MET').length },
    interventionApprovalId: interventionApprovalId(t),
  };
};

const fileList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 20).map((x) => x.slice(0, 300)) : []);

// What the agent was asked to write down (untrusted text): redacted before it is cut.
const REPORT_VIEW_LIMIT = 20_000;
const reportView = (t) => {
  const text = homeless(redactString(reportOf(t.result?.output)));
  return text ? { text: text.slice(0, REPORT_VIEW_LIMIT), truncated: text.length > REPORT_VIEW_LIMIT } : null;
};

// The verdict and findings of a review (untrusted agent text): redacted before it is cut.
const REVIEW_VIEW_FINDINGS = 30;
// A task that waits for a person: why, what it changed, what they already asked. File names come from
// the workspace: cleaned, cut, and the real number is given with the list.
const personReviewView = (t, executor) => {
  const r = personReview(t, executor);
  if (!r) return null;
  const files = (l) => ({ total: l.length, files: l.slice(0, 50).map((f) => terminalText(f).slice(0, 300)) });
  return { why: r.why, sensitive: files(r.sensitive), changed: files(r.changed), failedChecks: r.failed.slice(0, 20).map((m) => m.slice(0, 80)), resultSha256: r.digest,
    sentBack: r.sentBack.map((x) => ({ round: x.round, text: homeless(redactString(x.text)), by: String(x.by), at: iso(x.at) })), cannotSendBack: r.cannotSendBack };
};
const reviewView = (t) => {
  const r = reviewOf(t.result?.output);
  if (!r) return null;
  const said = (v, n) => (typeof v === 'string' && v ? homeless(redactString(v)).slice(0, n) : null);
  return { verdict: r.verdict, total: r.findings.length,
    findings: r.findings.slice(0, REVIEW_VIEW_FINDINGS).map((f) => ({ severity: said(f.severity, 10), file: said(f.file, 300), issue: said(f.issue, 2000) ?? '', recommendation: said(f.recommendation, 1000) })) };
};

const taskView = (t, projectId) => ({
  id: t.id, title: t.title, objective: t.objective ?? '', projectId, type: t.type, mode: t.mode, status: t.status,
  priority: { score: typeof t.priority?.score === 'number' ? t.priority.score : 0 },
  assignedAgent: t.assignedAgent ?? null, provider: typeof t.provider === 'string' ? t.provider : null,
  dependencies: strs(t.dependencies), expectedOutputs: strs(t.expectedOutputs), acceptanceCriteria: strs(t.acceptanceCriteria),
  workflowRunId: t.workflowRunId ?? null, attempts: Number.isFinite(t.attempts) ? t.attempts : 0,
  history: (Array.isArray(t.history) ? t.history : []).slice(-100).map((h) => ({ at: h.at, from: h.from ?? null, to: h.to, by: h.by ?? 'unknown', ...(typeof h.reason === 'string' ? { reason: h.reason } : {}) })),
  blockedReason: typeof t.blockedReason === 'string' ? t.blockedReason : null,
  ...annotationSummary(t),
  createdAt: t.createdAt, updatedAt: t.updatedAt,
});

// Run status recomputed without writing (WorkflowEngine.refresh would persist a change).
function runStatus(run, list) {
  if (run.status === 'CANCELLED') return 'CANCELLED';
  if (list.length && list.every((t) => t.status === 'COMPLETED' || t.status === 'CANCELLED')) return 'COMPLETED';
  if (list.some((t) => t.status === 'FAILED' && t.attempts > (t.retryPolicy?.maxRetries ?? 0)) && run.failurePolicy === 'STOP') return 'FAILED';
  if (list.some((t) => t.status === 'BLOCKED' && String(t.blockedReason ?? '').startsWith('awaiting approval'))) return 'BLOCKED';
  return RUN_STATUS[run.status] ?? 'PENDING';
}
// Spend per task from the usage ledger, read once per runtime (one request).
function spendOf(rt, taskIds) {
  if (!rt.__spendByTask) {
    const m = new Map();
    try {
      for (const u of rt.state.list('usage')) {
        if (typeof u.taskId !== 'string') continue;
        const e = m.get(u.taskId) ?? { usd: 0, uncosted: 0 };
        const c = Number.isFinite(u.reportedCostUsd) ? u.reportedCostUsd : Number.isFinite(u.estimatedCostUsd) ? u.estimatedCostUsd : null;
        if (c === null) e.uncosted++; else e.usd += c;
        m.set(u.taskId, e);
      }
    } catch { /* ledger unreadable: no spend shown */ }
    rt.__spendByTask = m;
  }
  let usd = 0; let uncosted = 0;
  for (const id of taskIds) { const e = rt.__spendByTask.get(id); if (e) { usd += e.usd; uncosted += e.uncosted; } }
  return { usd: Math.round(usd * 1e6) / 1e6, uncosted };
}

// Whether KELVYRON itself ran a test or a command on the code of a run (a criterion it checks, or
// the tests before a review); else that it works is only what the agents report (seen live: a run
// delivered with PASS and nothing run). null: the run changed no code.
const CODE_TYPES = new Set(['implementation', 'code-change', 'test-fix', 'refactor']);
export function commandsRunByKelvyron(tasks) {
  if (!tasks.some((t) => CODE_TYPES.has(t.type) && t.status === 'COMPLETED')) return null;
  // The quality gates of a validation task are recorded in its result, not in its own validation.
  const ran = (checks) => (checks ?? []).some((r) => r.method === 'command' && r.executionStatus === 'EXECUTED');
  return tasks.some((t) => ran(t.validation?.results) || ran(t.result?.verification?.results)
    || (Array.isArray(t.result?.output?.testsRunByKelvyron) && t.result.output.testsRunByKelvyron.some((r) => r?.result === 'PASS' || r?.result === 'FAIL')));
}

const failureText = (t) => {
  const why = t.result?.error ?? [...(t.history ?? [])].reverse().find((h) => h.to === 'FAILED')?.reason;
  return typeof why === 'string' && why ? homeless(redactString(why)).slice(0, 400) : null;
};

function runView(rt, all, run, autonomy = () => []) {
  const list = all.filter((t) => t.workflowRunId === run.id);
  let def = null; try { def = rt.workflows.get(run.workflowId); } catch { /* definition removed */ }
  const byId = new Map(list.map((t) => [t.id, t]));
  // Steps of the definition, then those created while the run executes (tasks of an approved
  // breakdown, objective-delivery workflow).
  const dynamic = Array.isArray(run.dynamicSteps) ? run.dynamicSteps.filter((s) => typeof s?.key === 'string').slice(0, 50) : [];
  // Steps of the run absent from the current definition (a run started with an older version, such
  // as objective-delivery 1.0.0 and its two gates) are kept, from their task, in the run's order.
  const known = def ? [...def.tasks, ...dynamic] : dynamic;
  const keyOf = new Map(Object.entries(run.taskMap ?? {}).map(([k, id]) => [id, k]));
  const fromTask = (key) => {
    const t = byId.get(run.taskMap[key]);
    return { key, title: t?.title, gate: t?.gate ?? null, dependsOn: (t?.dependencies ?? []).map((id) => keyOf.get(id)).filter(Boolean) };
  };
  const steps = def && Object.keys(run.taskMap ?? {}).every((k) => known.some((s) => s.key === k))
    ? known
    : Object.keys(run.taskMap ?? {}).map((key) => known.find((s) => s.key === key) ?? fromTask(key));
  const stages = steps.filter((s) => run.taskMap?.[s.key]).map((s) => {
    const t = byId.get(run.taskMap[s.key]);
    return { key: s.key, title: s.title ?? t?.title ?? s.key, kind: s.parallel ? 'PARALLEL' : 'SEQUENTIAL', status: t?.status ?? 'DRAFT',
      taskIds: t ? [t.id] : [], agents: t?.assignedAgent ? [t.assignedAgent] : s.agent ? [s.agent] : [], dependsOn: strs(s.dependsOn), gate: s.gate ?? null };
  });
  const done = list.filter((t) => t.status === 'COMPLETED' || t.status === 'CANCELLED').length;
  return {
    id: run.id, workflowId: run.workflowId, name: def?.name ?? run.workflowId, projectId: rt.paths.projectId,
    // What the person asked for ("kelvyron plan OBJECTIVE"); the definition's description when none was given.
    objective: typeof run.objective === 'string' && run.objective.trim() ? homeless(run.objective.slice(0, 2000)) : null,
    status: runStatus(run, list), progress: list.length ? done / list.length : 0,
    currentStage: stages.find((s) => s.status !== 'COMPLETED' && s.status !== 'CANCELLED')?.key ?? null, stages,
    validation: list.filter((t) => t.validation?.status && t.validation.status !== 'UNKNOWN').map((t) => ({ rule: `task ${t.id}`, status: ['PASS', 'FAIL', 'SKIP'].includes(t.validation.status) ? t.validation.status : 'UNKNOWN' })),
    blockers: list.filter((t) => t.status === 'BLOCKED' && !/depend/i.test(String(t.blockedReason ?? ''))).map((t) => `${t.id}: ${t.blockedReason ?? 'blocked'}`),
    startedAt: iso(run.startedAt), updatedAt: run.updatedAt ?? run.startedAt ?? '',
    // A chain the autopilot runs in this server right now; null otherwise (a CLI "kelvyron run
    // --workflow" is not seen here).
    chain: (() => { try { return rt.workflowChain?.(run.id) ?? null; } catch { return null; } })(),
    // The persisted autopilot of the run (null: never set) with what the run has spent so far.
    autopilot: (() => {
      const ap = autopilotOf(run);
      if (!ap) return null;
      const spent = spendOf(rt, list.map((t) => t.id));
      return { ...ap, spentUsd: spent.usd, uncostedCalls: spent.uncosted };
    })(),
    // The autonomy mandate of the run (the latest one; null: the person decides) and the
    // deliberation of its gates (critiques, revisions, escalation), for the Objectives page.
    autonomy: (() => {
      const m = autonomy().filter((a) => a.target === `run:${run.id}`).at(-1);
      if (!m) return null;
      const active = m.status === 'APPROVED' && m.integrity === 'VALID' && Date.parse(m.expiresAt) > Date.now() && (!rt.approvals.remote || Boolean(rt.approvals.remote.verifyGrant(m)));
      return { approvalId: m.id, status: active ? 'ACTIVE' : m.status === 'APPROVED' ? 'EXPIRED' : m.status, until: m.expiresAt ?? null, by: m.approver?.name ? homeless(String(m.approver.name).slice(0, 80)) : null, grantedAt: m.decidedAt ?? null };
    })(),
    deliberation: deliberationView(run),
    commandsRunByKelvyron: commandsRunByKelvyron(list),
    // Failed tasks KELVYRON will try again by itself: the page says so instead of asking the person.
    autoRetries: (() => { try { return pendingRetries(rt, run, list); } catch { return []; } })(),
    // Why each failed task failed, so the page of the objective can say it.
    failures: list.filter((t) => t.status === 'FAILED').map((t) => ({ taskId: t.id, reason: failureText(t) })).filter((f) => f.reason),
  };
}

function deliberationView(run) {
  const d = run.deliberation;
  if (!d || typeof d !== 'object') return null;
  const out = {};
  for (const [gate, v] of Object.entries(d).slice(0, 5)) {
    if (!v || typeof v !== 'object') continue;
    out[gate] = {
      revisions: Number(v.revisions) || 0, critiques: Number(v.critiques) || 0, escalated: v.escalated === true, revisionPending: Boolean(v.pendingRevision),
      entries: (Array.isArray(v.entries) ? v.entries : []).slice(-30).map((e) => ({
        at: e?.at ?? null, role: ['critic', 'author', 'person', 'system'].includes(e?.role) ? e.role : 'system', agent: e?.agent ? homeless(String(e.agent).slice(0, 80)) : null,
        provider: e?.provider ? String(e.provider).slice(0, 40) : null, verdict: ['agree', 'revise'].includes(e?.verdict) ? e.verdict : null,
        relayedFrom: e?.relayedFrom ? String(e.relayedFrom).slice(0, 40) : null, sameProviderAsAuthor: e?.sameProviderAsAuthor === true,
        summary: homeless(redactString(String(e?.summary ?? '')).slice(0, 1600)), issues: (Array.isArray(e?.issues) ? e.issues : []).slice(0, 10).map((i) => homeless(redactString(String(i)).slice(0, 500))),
      })),
    };
  }
  return Object.keys(out).length ? out : null;
}

function agentView(contracts, all, a) {
  const c = contracts.get(a.id) ?? {};
  const results = all.filter((t) => t.assignedAgent === a.id && (t.status === 'COMPLETED' || t.status === 'FAILED'))
    .sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt))).slice(0, 5)
    .map((t) => ({ taskId: t.id, status: t.status, at: t.completedAt ?? t.updatedAt }));
  return { id: a.id, name: a.name, domain: a.domain, mission: c.mission ?? '', status: AGENT_STATUS[a.status] ?? 'INACTIVE',
    lifecycle: a.status, requiredCapabilities: strs(c.requiredCapabilities), provider: null, assignedTaskIds: strs(a.activeTasks), recentResults: results };
}

// Provider status comes only from what is already known: configuration presence (environment
// variable set or not, never its value) and the result persisted by the last "kelvyron provider
// check" or by "Check now" on the Providers page. Reading never runs a health check, a network probe
// or a provider binary.
function providers(rt) {
  const persisted = Object.fromEntries(rt.state.list('providers').map((p) => [p.id, p]));
  const missions = (() => { try { return rt.missions.list(); } catch { return []; } })();
  const active = (id) => missions.filter((m) => m.provider === id && /RUNNING|STARTING|WAITING/.test(String(m.status))).length;
  // Last recorded call per provider, from the usage ledger (one entry per AI call or agent mission).
  // It is history, not a probe: a call that worked yesterday says nothing certain about today.
  const runs = {};
  try {
    for (const u of rt.state.list('usage')) {
      if (typeof u.provider !== 'string' || typeof u.at !== 'string') continue;
      const r = runs[u.provider] ??= { lastSuccessAt: null, lastFailureAt: null };
      const k = u.outcome === 'success' ? 'lastSuccessAt' : 'lastFailureAt';
      if (!r[k] || u.at > r[k]) r[k] = u.at;
    }
  } catch { /* ledger unreadable: no history shown */ }
  const history = (id) => ({ checkedAt: null, lastSuccessAt: runs[id]?.lastSuccessAt ?? null, lastFailureAt: runs[id]?.lastFailureAt ?? null });
  // What the card cannot show otherwise: never checked, or why the last check found the provider
  // unusable (its own error text, redacted when it was kept).
  const notes = (h, id) => {
    const ok = runs[id]?.lastSuccessAt;
    if (!h?.at) return [ok ? `Not checked yet. Its last recorded call succeeded at ${ok}.` : 'Not checked yet.'];
    return answered(h.status) || ['AVAILABLE', 'NOT_CONFIGURED'].includes(h.status) || !h.detail ? [] : [`The last check says: ${homeless(redactString(String(h.detail))).slice(0, 300)}`];
  };
  const login = (h) => (typeof h?.login?.endsAt === 'string' ? { endsAt: h.login.endsAt, command: String(h.login.command ?? '') } : null);
  const out = [];
  for (const [id, p] of rt.aiProviders) {
    const h = persisted[id]?.health;
    const configured = (() => { try { return p.isConfigured(); } catch { return false; } })();
    const availability = h ? (answered(h.status) ? 'AVAILABLE' : h.status === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'UNAVAILABLE') : configured ? 'UNKNOWN' : 'NOT_CONFIGURED';
    out.push({ id, name: id, kind: 'ai', availability, version: null,
      auth: !p.remote ? 'NOT_REQUIRED' : h && answered(h.status) ? 'AUTHENTICATED' : 'UNKNOWN',
      capabilities: Object.entries(p.capabilities?.() ?? {}).filter(([, v]) => v).map(([k]) => k),
      selectionPolicy: null, activeMissions: null, ...history(id), checkedAt: h?.at ?? null, limitations: notes(h, id), login: login(h) });
  }
  for (const [id, p] of rt.agentProviders) {
    const h = persisted[id]?.health;
    const availability = !h ? 'UNKNOWN' : h.status === 'AVAILABLE' || h.status === 'NOT_AUTHENTICATED' ? 'AVAILABLE' : 'UNAVAILABLE';
    const caps = (() => { try { return p.capabilities(); } catch { return {}; } })();
    out.push({ id, name: id, kind: 'agent', availability,
      version: h?.status === 'AVAILABLE' && typeof h.detail === 'string' ? h.detail.split(';')[0].slice(0, 80) : null,
      auth: h?.status === 'NOT_AUTHENTICATED' ? 'NOT_AUTHENTICATED' : h?.authenticated === true ? 'AUTHENTICATED' : 'UNKNOWN',
      capabilities: Object.entries(caps).filter(([, v]) => v?.supported).map(([k]) => k),
      selectionPolicy: null, activeMissions: active(id), ...history(id), checkedAt: h?.at ?? null, limitations: notes(h, id), login: login(h) });
  }
  return out;
}

function approvalAuditRefs(rt) {
  const auditRefs = new Map();
  try { for (const e of rt.audit.read({ type: 'approval.requested' })) if (e.data?.id) auditRefs.set(e.data.id, e.id); } catch { /* audit unreadable */ }
  return auditRefs;
}
// The task an approval is about: its context, else a target task:<id> (agent.execute names the task
// only in its target).
const approvalTaskId = (a) => a.context?.taskId ?? (/^task:(task-[A-Za-z0-9-]{1,80})$/.exec(String(a.target ?? ''))?.[1] ?? null);
const AGENT_WRITE_TYPES = new Set(['implementation', 'code-change', 'test-fix', 'refactor', 'operation']);
const clipText = (v, n) => (typeof v === 'string' && v ? terminalText(v).slice(0, n) : null);
const textList = (v, n, len) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x).slice(0, n).map((x) => terminalText(x).slice(0, len)) : []);
/** Looks tasks and runs up once per response (an approval list can be long). */
const GATE_SUBJECT = { maxReviewed: 12, maxDeliverables: 5, maxUnlocks: 12, maxSummary: 800 };
export function approvalSubjects(rt) {
  let tasks = null; let runs = null;
  const task = (id) => { if (!tasks) { tasks = new Map(); try { for (const t of rt.tasks.list()) tasks.set(t.id, t); } catch { /* unreadable */ } } return tasks.get(id) ?? null; };
  const run = (id) => { if (!runs) runs = new Map(); if (!runs.has(id)) { let r = null; try { r = rt.workflows.getRun(id); } catch { /* unknown */ } runs.set(id, r); } return runs.get(id); };
  const agents = rt.config?.providers?.agents ?? {};
  let byDep = null; let dlvByTask = null;
  const allTasks = () => { task(''); return tasks; };
  const dependents = (id) => {
    if (!byDep) { byDep = new Map(); for (const t of allTasks().values()) for (const d of t.dependencies ?? []) { if (!byDep.has(d)) byDep.set(d, []); byDep.get(d).push(t); } }
    return byDep.get(id) ?? [];
  };
  const deliverablesOf = (taskId) => {
    if (!dlvByTask) {
      dlvByTask = new Map();
      // A document keeps its slug from one objective to the next: each version belongs to the task
      // that wrote it, and the newest version of a task is the one to read.
      for (const group of deliverableGroups(rt)) {
        const newest = new Map();
        for (const d of group) if (typeof d.taskId === 'string' && Number.isInteger(Number(d.version))) newest.set(d.taskId, d);
        for (const [tid, d] of newest) {
          if (!dlvByTask.has(tid)) dlvByTask.set(tid, []);
          dlvByTask.get(tid).push({ id: group[0].id, name: clipText(d.name, 200) ?? d.slug, version: Number(d.version), status: typeof d.status === 'string' ? d.status : null });
        }
      }
    }
    return (dlvByTask.get(taskId) ?? []).slice(0, GATE_SUBJECT.maxDeliverables);
  };
  // The decision step an approval belongs to. Work sent back is followed by a new step with the same
  // name, so the same target: the one whose record names this approval, else the latest.
  const gateTask = (a) => {
    const g = /^gate:(run-[A-Za-z0-9-]{1,80}):([A-Za-z0-9._-]{1,120})$/.exec(String(a.target ?? ''));
    if (!g) return null;
    const [, runId, key] = g;
    const steps = [...allTasks().values()].filter((t) => t.workflowRunId === runId && t.type === 'gate' && (t.gate === key || t.id === key));
    const names = (t) => t.intervention?.approvalId === a.id || t.result?.output?.approvalId === a.id || [t.blockedReason, ...(t.history ?? []).map((h) => h.reason)].some((x) => typeof x === 'string' && x.startsWith(`awaiting approval ${a.id} `));
    const gt = steps.find(names) ?? steps.sort((x, y) => str0(y.createdAt).localeCompare(str0(x.createdAt)))[0] ?? null;
    return { runId, key, gt };
  };
  // A decision gate of a run: what it decides, the work it validates (the tasks since the previous
  // gate, with their result summary and deliverables) and the tasks its approval starts. Without
  // this, a person was asked to approve "Business idea validation" with nothing to read.
  const gateSubject = ({ runId, key, gt }) => {
    const r = run(runId);
    if (!gt) return { kind: 'gate', id: r?.taskMap?.[key] ?? runId, missing: true };
    const reviewed = []; const seen = new Set([gt.id]); const queue = [...(gt.dependencies ?? [])];
    while (queue.length && reviewed.length < GATE_SUBJECT.maxReviewed) {
      const id = queue.shift();
      if (seen.has(id)) continue;
      seen.add(id);
      const t = task(id);
      if (!t || t.type === 'gate' || t.workflowRunId !== gt.workflowRunId) continue; // the work before an earlier gate was decided there
      reviewed.push(t);
      queue.push(...(t.dependencies ?? []));
    }
    reviewed.sort((x, y) => str0(x.completedAt ?? x.createdAt).localeCompare(str0(y.completedAt ?? y.createdAt)));
    const summaryOf = (t) => clipText(typeof t.result?.output?.summary === 'string' ? t.result.output.summary : null, GATE_SUBJECT.maxSummary);
    return { kind: 'gate', id: gt.id, gate: key, title: clipText(gt.title, 200), objective: clipText(gt.objective, 1500), status: gt.status ?? null,
      acceptanceCriteria: textList(gt.acceptanceCriteria, 8, 400), files: [], runId: gt.workflowRunId ?? runId, workflowId: r?.workflowId ?? null,
      runObjective: clipText(r?.objective, 1500),
      reviewed: reviewed.map((t) => ({ id: t.id, title: clipText(t.title, 200), type: t.type ?? null, status: t.status ?? null, summary: summaryOf(t), deliverables: deliverablesOf(t.id) })),
      unlocks: dependents(gt.id).slice(0, GATE_SUBJECT.maxUnlocks).map((t) => ({ id: t.id, title: clipText(t.title, 200), type: t.type ?? null })) };
  };
  // What the approval lets happen, read from the task or run it targets (never from the request).
  const subjectOf = (a) => {
    const taskId = approvalTaskId(a);
    if (taskId) {
      const t = task(taskId);
      if (!t) return { kind: 'task', id: taskId, missing: true };
      const readOnly = !AGENT_WRITE_TYPES.has(t.type) || t.executionPolicy?.readOnly === true;
      const provider = t.executionPolicy?.provider ?? (t.assignedAgent ? agents.assignments?.[t.assignedAgent] : null) ?? agents.default ?? null;
      return { kind: 'task', id: t.id, title: clipText(t.title, 200), objective: clipText(t.objective, 1500), type: t.type ?? null, status: t.status ?? null,
        agent: t.assignedAgent ?? null, plannedProvider: typeof provider === 'string' ? provider : null, readOnly,
        deliverable: clipText(t.deliverable, 200), files: textList(t.files, 20, 300), acceptanceCriteria: textList(t.acceptanceCriteria, 8, 400), runId: t.workflowRunId ?? null };
    }
    const g = gateTask(a);
    if (g) return gateSubject(g);
    const runId = /^run:(run-[A-Za-z0-9-]{1,80})$/.exec(String(a.target ?? ''))?.[1];
    if (runId) {
      const r = run(runId);
      if (!r) return { kind: 'run', id: runId, missing: true };
      return { kind: 'run', id: r.id, workflowId: r.workflowId ?? null, objective: clipText(r.objective, 1500), status: r.status ?? null,
        budgetUsd: typeof autopilotOf(r)?.budgetUsd === 'number' ? autopilotOf(r).budgetUsd : null, tasks: Object.keys(r.taskMap ?? {}).length,
        mandateScope: a.action === 'run.autonomy' ? MANDATE_SCOPE : null };
    }
    return null;
  };
  // The task an approval is about, the decision step included (its page said no approval was linked).
  subjectOf.taskId = (a) => approvalTaskId(a) ?? gateTask(a)?.gt?.id ?? null;
  return subjectOf;
}
function approvalView(auditRefs, a, subjectOf = null) {
  return {
    id: a.id, status: a.status, action: a.action, class: a.class, target: a.target, environment: a.environment, scope: a.scope,
    requestedBy: a.requestedBy, requestedAt: a.requestedAt, expiresAt: a.expiresAt ?? null, taskId: subjectOf ? subjectOf.taskId(a) : approvalTaskId(a),
    subject: subjectOf ? subjectOf(a) : null,
    context: a.reason ? `Requester reason (unverified): ${a.reason}` : null, auditRef: auditRefs.get(a.id) ?? null,
    decidedBy: a.approver?.name ?? null, integrity: a.integrity ?? 'UNKNOWN',
    // A grant derived from a person's approval or mandate (never a decision of its own), and
    // whether the agents decided it under that mandate.
    derivedFrom: a.approver?.derivedFrom ?? null, decidedByAgents: a.approver?.decidedBy === 'agents',
  };
}

function securityReport(rt, web = null) {
  const now = new Date().toISOString();
  const caps = [];
  const add = (id, name, area, st, detail, at = now) => caps.push({ id, name, area, status: st, detail, verifiedAt: st === 'UNKNOWN' ? null : at });
  const a = rt.audit.verify();
  add('keyed-audit', 'Keyed audit log', 'audit', !a.valid ? 'FAIL' : rt.audit.key ? 'PASS' : 'UNKNOWN', a.valid ? `${a.entries} entries, chain intact${rt.audit.key ? ', signed' : ', no signing key loaded'}` : `integrity problem: ${a.reason}`);
  const list = rt.approvals.list();
  const tampered = list.filter((x) => x.integrity === 'TAMPERED');
  add('approval-signatures', 'Approval record signatures', 'approvals', tampered.length ? 'FAIL' : 'PASS', tampered.length ? `${tampered.length} tampered record(s)` : `${list.length} record(s) verified`);
  // Daemon mode: the passphrase lives with the approval daemon, not in KELVYRON_HOME, so the local
  // check would report a false failure (found by the browser e2e run).
  const remote = rt.approvals.remote;
  const daemon = remote ? remote.status() : null;
  const configured = remote ? daemon.ok : isApproverConfigured(rt.env);
  add('approval-identity', 'Approver passphrase', 'approvals', configured ? 'PASS' : 'FAIL',
    remote ? (daemon.ok ? 'held by the separate approval daemon (reachable, key matches the pinned public key)' : `approval daemon unavailable: ${String(daemon.error).slice(0, 200)}; approvals fail closed`)
      : configured ? 'configured (secret not exposed)' : 'not configured: run "kelvyron approval passphrase" in a terminal');
  const integ = rt.state.verifyIntegrity();
  const bad = integ.filter((r) => r.status !== 'PASS');
  add('state-integrity', 'State integrity', 'state', bad.length ? 'FAIL' : 'PASS', bad.length ? `invalid collections: ${bad.map((r) => r.collection).join(', ')}` : `${integ.length} collection(s) valid`);
  // Isolation: the read-only API starts no sandbox; it reads the keyed record of the last
  // "kelvyron doctor" self-test on this machine (runtime/security/isolation-self-test.mjs).
  const rec = readSelfTestRecord(rt.paths.home, rt.audit.key);
  const disabled = sandboxMode(rt.config) === 'disabled-unsafe';
  for (const [id, name, area] of [['sandbox', 'Agent sandbox', 'isolation'], ['egress-proxy', 'Egress proxy', 'network'], ['filesystem-isolation', 'Filesystem isolation', 'isolation'], ['env-allowlist', 'Environment allowlist', 'isolation'], ['workspace-manifest', 'Workspace manifest', 'workspace'], ['approval-broker', 'Sandbox approval broker', 'approvals']]) {
    if (id === 'sandbox' && disabled) add(id, name, area, 'FAIL', 'Disabled: security.agentSandbox = disabled-unsafe, so agent missions run without isolation.');
    else if (rec.state === 'none') add(id, name, area, 'UNKNOWN', 'Never verified on this machine. Run "kelvyron doctor" in a terminal: it runs the isolation self-test and records the result.');
    else if (rec.state === 'invalid') add(id, name, area, 'FAIL', `The recorded self-test cannot be trusted: ${rec.detail}. Run "kelvyron doctor" again.`);
    else if (rec.state === 'unverifiable') add(id, name, area, 'UNKNOWN', `${rec.detail}.`);
    else if (rec.stale) add(id, name, area, 'UNKNOWN', `Last self-test ${rec.record.at} (${rec.record.capabilities[id].status}) is out of date: ${rec.stale}. Run "kelvyron doctor" again.`);
    else add(id, name, area, rec.record.capabilities[id].status, rec.record.capabilities[id].detail, rec.record.at);
  }
  const webInfo = web?.report() ?? null;
  if (webInfo?.approverDaemonRequired) add('web-approval-channel', 'Web approval channel', 'approvals', 'SKIP', 'Read-only: web decisions and provider key changes need the separate approver identity (security.approver.mode = "daemon"); in-process web decisions are off by default (security.web.allowInProcessDecisions). Decide on the CLI meanwhile.');
  else if (!webInfo || !webInfo.decisions) add('web-approval-channel', 'Web approval channel', 'approvals', 'SKIP', 'Disabled: approval decisions are only accepted on the trusted CLI channel.');
  else if (!webInfo.credentials) add('web-approval-channel', 'Web approval channel', 'approvals', 'SKIP', 'Enabled, but no passkey is enrolled, so no web decision can be confirmed ("kelvyron web enroll").');
  else add('web-approval-channel', 'Web approval channel', 'approvals', 'PASS', `Enabled: a human session plus a passkey assertion with user verification per decision, bound to the approval (${webInfo.credentials} passkey(s), verified ${webInfo.mode === 'daemon' ? 'by the approval daemon' : 'in this process'}).`);
  return {
    capabilities: caps, knownVulnerabilities: [],
    residualRisks: [
      'The API token file is readable by any process running as the same OS user.',
      'Provider status reflects the last "kelvyron provider check", not a live probe.',
      'Isolation capabilities come from the last "kelvyron doctor" self-test on this machine (a keyed record, trusted for 7 days), not from a live probe.',
      'Web sessions survive a restart in a 0600 file of the KELVYRON home (hashed ids only); the session cookie is not marked Secure on plain http://localhost.',
      ...(webInfo?.mode === 'in-process' ? ['In-process mode: the passkey store is a file of this OS user; a same-user process could add a key. The approver daemon mode keeps passkeys under a separate identity.'] : []),
    ],
    selfTestAt: rec.state === 'valid' ? rec.record.at : null,
  };
}

const CATEGORY = [[/^(task|delegation|mission)\./, 'task'], [/^workflow\./, 'workflow'], [/^agent\./, 'agent'], [/^approval\./, 'approval'], [/^(provider|ai|model)\./, 'provider'], [/^(security|guard|sandbox|audit|integrity|egress|authority|web)\./, 'security']];
const SUBJECT_KEYS = ['id', 'taskId', 'runId', 'missionId', 'approvalId'];
const SAFE_KEYS = ['id', 'taskId', 'runId', 'missionId', 'workflowId', 'action', 'target', 'status', 'from', 'to', 'class', 'environment', 'provider', 'executionId', 'model', 'attempt', 'executor'];
function activityView(e) {
  const type = String(e.type ?? 'unknown');
  const category = CATEGORY.find(([re]) => re.test(type))?.[1] ?? 'runtime';
  const severity = /tamper|integrity|violation/.test(type) ? 'critical' : /denied|reject|fail|error/.test(type) ? 'error' : /block|revok|expire|cancel/.test(type) ? 'warning' : 'info';
  const d = e.data && typeof e.data === 'object' ? e.data : {};
  const facts = SAFE_KEYS.filter((k) => ['string', 'number', 'boolean'].includes(typeof d[k])).map((k) => `${k}=${String(d[k]).slice(0, 120)}`);
  return { id: e.id, type, category, severity, securityCritical: category === 'security' || severity === 'critical',
    message: `${type} by ${String(e.actor ?? 'unknown').slice(0, 120)}${facts.length ? ` (${facts.join(', ')})` : ''}`,
    subject: SUBJECT_KEYS.map((k) => d[k]).find((v) => typeof v === 'string') ?? null, at: e.at };
}

// ---------------------------------------------------------------- pagination
//
// Every list endpoint answers { items, page: { limit, nextCursor, total, truncated } }.
// Each list has a fixed, total sort order on a key tuple that ends with the record id, so the order
// is deterministic. The cursor is the key tuple of the last item of the previous page; the next page
// starts strictly after it, so a deleted cursor item never breaks paging and no item is repeated.
// Cursors are opaque: base64url(JSON) "." base64url(HMAC-SHA256 truncated to 16 bytes) under a
// random key held in memory by this server instance (no server-side state, nothing persisted). A
// tampered, foreign, malformed or over-long cursor is refused with 400 and never echoed. Cursors are
// bound to the endpoint and its filter, and stop working when the server restarts.

const TASK_STATUSES = ['DRAFT', 'READY', 'BLOCKED', 'RUNNING', 'REVIEW', 'COMPLETED', 'FAILED', 'CANCELLED'];
const APPROVAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'REVOKED', 'CONSUMED', 'EXPIRED'];
const str0 = (v) => (typeof v === 'string' ? v : '');

const cmpVal = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// dirs: one entry per key position, 1 ascending or -1 descending.
const tupleCmp = (dirs) => (a, b) => { for (let i = 0; i < dirs.length; i++) { const c = cmpVal(a[i], b[i]); if (c) return c * dirs[i]; } return 0; };

/**
 * List specs. key(raw) returns the sort tuple (strings and numbers only, id last), dirs the direction
 * per position, view(ctx, raw) the whitelisted read model, status(raw) the value filtered by ?status=.
 */
export const LISTS = {
  '/projects': {
    tag: 'p', dirs: [1], key: (p) => [str0(p.id)], load: (rt) => ({ rows: projects(rt), view: (x) => x }),
  },
  '/tasks': {
    // Newest created first, then id descending. Tasks created during a walk sort before the cursor:
    // they appear on the next load from the first page, and the walk neither repeats nor skips items.
    tag: 't', dirs: [-1, -1], statuses: TASK_STATUSES, status: (t) => t.status,
    key: (t) => [str0(t.createdAt), str0(t.id)],
    load: (rt) => ({ rows: rt.tasks.list(), view: (t) => taskView(t, rt.paths.projectId) }),
  },
  '/workflow-runs': {
    // Newest started first, then id descending.
    tag: 'w', dirs: [-1, -1], key: (r) => [str0(r.startedAt), str0(r.id)],
    load: (rt) => {
      const all = rt.tasks.list();
      let mandates = null;
      const autonomy = () => (mandates ??= (() => { try { return rt.approvals.list().filter((a) => a.action === 'run.autonomy'); } catch { return []; } })());
      return { rows: rt.workflows.runs(), view: (r) => runView(rt, all, r, autonomy) };
    },
  },
  '/agents': {
    tag: 'g', dirs: [1], key: (a) => [str0(a.id)],
    load: (rt) => { const contracts = rt.agents.contracts(); const all = rt.tasks.list(); return { rows: rt.agents.list(), view: (a) => agentView(contracts, all, a) }; },
  },
  '/approvals': {
    // PENDING first, then newest requested first, then id descending.
    tag: 'a', dirs: [1, -1, -1], statuses: APPROVAL_STATUSES, status: (a) => a.status,
    key: (a) => [a.status === 'PENDING' ? 0 : 1, str0(a.requestedAt), str0(a.id)],
    load: (rt) => { const refs = approvalAuditRefs(rt); const subj = approvalSubjects(rt); return { rows: rt.approvals.list(), view: (a) => approvalView(refs, a, subj) }; },
  },
  '/missions': {
    // Newest created first, then id descending.
    tag: 'm', dirs: [-1, -1], key: (m) => [str0(m.createdAt), str0(m.id)],
    load: (rt) => { let rows = []; try { rows = rt.missions.list(); } catch { rows = []; } return { rows: rows.filter((m) => m && typeof m.id === 'string'), view: missionView }; },
  },
  '/deliverables': {
    // Most recently updated (newest version) first, then id descending. One row per deliverable.
    tag: 'd', dirs: [-1, -1], key: (g) => [str0(g[g.length - 1].createdAt), str0(g[0].id)],
    load: (rt) => { const ctx = deliverableContext(rt); return { rows: deliverableGroups(rt), view: (g) => deliverableView(ctx, g) }; },
  },
  '/executions': {
    // Runs of the AI executor: newest started first, then id descending.
    tag: 'x', dirs: [-1, -1], statuses: EXECUTION_STATUSES, status: (r) => executionView(r).status,
    key: (r) => [str0(r.startedAt), str0(r.id)],
    load: (rt) => ({ rows: rt.state.list('executions').filter((r) => r && typeof r.id === 'string'), view: (r) => executionView(r, { held: rt.executionHeld ?? (() => false) }) }),
  },
  '/activity': {
    // Newest first, then id descending. Pages over the newest PAGING.maxActivityScan audit entries.
    // ?run=ID keeps the events of one workflow run: those naming the run or one of its tasks in any
    // subject field (id, taskId, runId, missionId, approvalId), so a run's history is complete and
    // paged on the server instead of picked out of the newest events of the whole runtime.
    tag: 'e', dirs: [-1, -1], key: (e) => [str0(e.at), str0(e.id)], scopes: ['run'],
    load: (rt, query) => {
      const all = rt.audit.read();
      let rows = all.length > PAGING.maxActivityScan ? all.slice(-PAGING.maxActivityScan) : all;
      if (query?.run) {
        const ids = new Set([query.run, ...rt.tasks.list().filter((t) => t.workflowRunId === query.run).map((t) => t.id)]);
        rows = rows.filter((e) => { const d = e?.data && typeof e.data === 'object' ? e.data : {}; return SUBJECT_KEYS.some((k) => typeof d[k] === 'string' && ids.has(d[k])); });
      }
      return { rows, truncated: all.length > PAGING.maxActivityScan, view: activityView };
    },
  },
  '/audit': {
    // The audit log itself, newest first: every entry with its position in the chain, who, what and
    // its data. ?type= keeps a type and its sub-types (task keeps task.*), ?actor= one actor, ?run=
    // the entries naming a run or one of its tasks. Pages over the newest PAGING.maxActivityScan.
    tag: 'a', dirs: [-1], key: (e) => [String(e.seq).padStart(12, '0')], scopes: ['type', 'actor', 'run'],
    load: (rt, query) => {
      const all = rt.audit.read().map((e, i) => ({ ...e, seq: i + 1 }));
      let rows = all.length > PAGING.maxActivityScan ? all.slice(-PAGING.maxActivityScan) : all;
      const sc = query?.scopes ?? {};
      if (sc.type) rows = rows.filter((e) => e.type === sc.type || String(e.type).startsWith(`${sc.type}.`));
      if (sc.actor) rows = rows.filter((e) => e.actor === sc.actor);
      if (sc.run) {
        const ids = new Set([sc.run, ...rt.tasks.list().filter((t) => t.workflowRunId === sc.run).map((t) => t.id)]);
        rows = rows.filter((e) => { const d = e?.data && typeof e.data === 'object' ? e.data : {}; return SUBJECT_KEYS.some((k) => typeof d[k] === 'string' && ids.has(d[k])); });
      }
      return { rows, truncated: all.length > PAGING.maxActivityScan, view: auditView };
    },
  },
  '/knowledge': {
    // Decisions and operational memory (company/knowledge): most recently updated first, ?kind= one
    // kind, ?status= VERIFIED (stated or confirmed by a person), UNVERIFIED (from an AI), DEPRECATED.
    tag: 'k', dirs: [-1, -1], key: (e) => [str0(e.updatedAt), str0(e.id)], scopes: ['kind'],
    statuses: ['VERIFIED', 'UNVERIFIED', 'DEPRECATED'], status: (e) => e.status,
    load: (rt, query) => {
      const kind = query?.scopes?.kind;
      const runOf = new Map(rt.tasks.list().map((t) => [t.id, t.workflowRunId ?? null]));
      return { rows: rt.knowledge.list(kind ? { kind } : {}), view: (e) => knowledgeView(e, runOf) };
    },
  },
};

// Absolute paths under the user's home are shown from "~".
const HOME = (() => { try { return homedir(); } catch { return null; } })();
const homeless = (text) => (HOME && HOME.length > 1 ? text.split(HOME).join('~') : text);

function auditView(e) {
  let data = '';
  try { data = JSON.stringify(e.data ?? {}); } catch { data = '"(unreadable)"'; }
  if (data.length > 4000) data = `${data.slice(0, 4000)}...`;
  return { id: typeof e.id === 'string' ? e.id : `seq-${e.seq}`, seq: e.seq, at: e.at, type: String(e.type ?? 'unknown').slice(0, 120), actor: String(e.actor ?? 'unknown').slice(0, 200),
    data: homeless(data), hash: typeof e.hash === 'string' ? e.hash.slice(0, 16) : null, prev: typeof e.prev === 'string' ? e.prev.slice(0, 16) : null, signed: typeof e.mac === 'string' };
}

function knowledgeView(e, runOf) {
  const p = e.provenance && typeof e.provenance === 'object' ? e.provenance : {};
  const taskId = typeof p.taskId === 'string' ? p.taskId : null;
  return { id: e.id, kind: e.kind, statement: homeless(String(e.statement ?? '').slice(0, 4000)), status: e.status,
    source: typeof p.source === 'string' ? p.source : 'unknown', by: typeof p.by === 'string' ? p.by.slice(0, 200) : null,
    approvalId: typeof p.approvalId === 'string' ? p.approvalId : null, taskId, runId: taskId ? runOf.get(taskId) ?? null : null,
    verifiedBy: typeof e.verifiedBy === 'string' ? e.verifiedBy : null, version: Number.isInteger(e.version) ? e.version : 1, createdAt: e.createdAt, updatedAt: e.updatedAt,
    history: (Array.isArray(e.history) ? e.history : []).slice(-20).map((h) => ({ at: h.at, event: String(h.event ?? ''), by: String(h.by ?? '').slice(0, 200), version: h.version ?? null })) };
}

// The audit chain check of "kelvyron audit verify", with what it covers.
function auditIntegrity(rt) {
  const v = rt.audit.verify();
  const last = rt.audit.read({ limit: 1 })[0] ?? null;
  return { valid: v.valid === true, entries: v.entries ?? 0, reason: v.reason ?? null, brokenAt: Number.isInteger(v.brokenAt) ? v.brokenAt + 1 : null,
    signed: Boolean(rt.audit.key), anchored: v.anchored === true, unauthenticatedLegacyEntries: v.unauthenticatedLegacyEntries ?? 0,
    acknowledgedIncidents: v.acknowledgedIncidents ?? 0, pendingRecovery: Boolean(v.pendingRecovery), lastEntryAt: last?.at ?? null, checkedAt: new Date().toISOString() };
}

const CLASS_TEXT = Object.freeze({
  READ_ONLY: 'Reads only. Runs without approval.',
  LOCAL_WRITE: 'Changes project files or state on this computer. Runs without approval, inside the guards (sandbox, scope).',
  SENSITIVE: 'Can change what runs or what is decided (commits, agent executions, decisions). Needs a person\'s approval.',
  DESTRUCTIVE: 'Deletes or overwrites what may not come back. Needs a person\'s approval and can never be pre-authorized.',
  EXTERNAL: 'Reaches outside this computer (push, deploy, remote AI call, payment). Needs a person\'s approval.',
});

// The Execution Guard rules (runtime/security/classification.mjs) and the global pre-authorizations.
function policies(rt) {
  const pre = new Set(rt.guard?.preAuthorized ?? []);
  return {
    unknownClass: CLASSES.SENSITIVE, neverPreauthorizable: [CLASSES.DESTRUCTIVE],
    classes: Object.values(CLASSES).map((c) => ({ class: c, requiresApproval: REQUIRES_APPROVAL.has(c), description: CLASS_TEXT[c], operations: Object.values(OPERATIONS).filter((x) => x === c).length })),
    operations: Object.entries(OPERATIONS).sort(([a], [b]) => a.localeCompare(b)).map(([action, cls]) => ({ action, class: cls, requiresApproval: REQUIRES_APPROVAL.has(cls) && !pre.has(action), preAuthorized: pre.has(action) })),
    preAuthorized: [...pre].sort(),
  };
}

export class PagingError extends Error {
  constructor(message) { super(message); this.code = 'VALIDATION'; }
}

export function createCursorCodec(key = randomBytes(32)) {
  const mac = (body) => createHmac('sha256', key).update(body).digest().subarray(0, 16);
  return {
    encode(tag, filter, k) {
      const body = Buffer.from(JSON.stringify({ v: 1, r: tag, f: filter, k })).toString('base64url');
      return `${body}.${mac(body).toString('base64url')}`;
    },
    decode(cursor, tag, filter, arity) {
      if (cursor.length > PAGING.maxCursorChars || !/^[A-Za-z0-9_-]{1,600}\.[A-Za-z0-9_-]{22}$/.test(cursor)) throw new PagingError('The cursor is malformed.');
      const [body, sig] = cursor.split('.');
      const given = Buffer.from(sig, 'base64url');
      // Canonical encodings only: base64url ignores the low bits of the last character, so a
      // non-canonical signature or body would be a second accepted spelling of the same cursor.
      if (given.toString('base64url') !== sig || Buffer.from(body, 'base64url').toString('base64url') !== body) throw new PagingError('The cursor is malformed.');
      if (given.length !== 16 || !timingSafeEqual(given, mac(body))) throw new PagingError('The cursor is invalid or was issued by another server instance. Reload from the first page.');
      let c; try { c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { throw new PagingError('The cursor is malformed.'); }
      if (!c || c.v !== 1 || c.r !== tag || c.f !== filter || !Array.isArray(c.k) || c.k.length !== arity
        || !c.k.every((x) => (typeof x === 'string' && x.length <= PAGING.maxCursorKeyChars) || Number.isInteger(x))) throw new PagingError('The cursor does not belong to this list or filter.');
      return c.k;
    },
  };
}

/** Ids accepted as a list scope (?run=): the id alphabet of the web interface, bounded. */
const SCOPE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
// Filters a list may declare (spec.scopes), each with its accepted values.
const SCOPES = Object.freeze({
  run: [SCOPE_ID, 'run must be a workflow run id.'],
  type: [/^[a-z][a-z0-9._-]{0,79}$/, 'type must be an event type, for example task or task.retry.'],
  actor: [/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/, 'actor must be an actor name, for example human or autopilot.'],
  kind: [/^[a-z][a-z-]{0,40}$/, 'kind must be a knowledge kind, for example strategic-decision.'],
});

/** Strict query validation for a list endpoint. Unknown, repeated or out-of-range parameters are refused. */
export function parseListQuery(spec, searchParams) {
  const allowed = new Set(['limit', 'cursor', ...(spec.statuses ? ['status'] : []), ...(spec.scopes ?? [])]);
  const seen = new Set();
  for (const name of searchParams.keys()) {
    if (!allowed.has(name)) throw new PagingError(`Unknown query parameter. Allowed: ${[...allowed].join(', ')}.`);
    if (seen.has(name)) throw new PagingError('A query parameter is repeated.');
    seen.add(name);
  }
  let limit = PAGING.defaultLimit;
  if (searchParams.has('limit')) {
    const raw = searchParams.get('limit');
    if (!/^[0-9]{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > PAGING.maxLimit) throw new PagingError(`limit must be an integer from 1 to ${PAGING.maxLimit}.`);
    limit = Number(raw);
  }
  let statuses = null;
  if (searchParams.has('status')) {
    const parts = searchParams.get('status').split(',');
    if (parts.length > spec.statuses.length || !parts.every((x) => spec.statuses.includes(x))) throw new PagingError(`status must be a comma separated list of: ${spec.statuses.join(', ')}.`);
    statuses = [...new Set(parts)].sort();
  }
  const scopes = {};
  for (const name of spec.scopes ?? []) {
    if (!searchParams.has(name)) continue;
    const [re, message] = SCOPES[name];
    const value = searchParams.get(name);
    if (!re.test(value)) throw new PagingError(message);
    scopes[name] = value;
  }
  const cursor = searchParams.has('cursor') ? searchParams.get('cursor') : null;
  if (cursor !== null && cursor.length === 0) throw new PagingError('The cursor is malformed.');
  return { limit, statuses, cursor, run: scopes.run ?? null, scopes };
}

/** One page of a list. Pure over the loaded rows: views are built only for the returned slice. */
export function pageOf(spec, loaded, query, codec) {
  // The filter is bound into the cursor: a cursor of one status set or run never pages another.
  const scoped = query.scopes ?? (query.run ? { run: query.run } : {});
  const filter = [query.statuses ? query.statuses.join(',') : '', ...Object.keys(scoped).sort().map((k) => `${k}=${scoped[k]}`)].filter(Boolean).join(';');
  const cmp = tupleCmp(spec.dirs);
  const counts = spec.statuses ? Object.fromEntries(spec.statuses.map((s) => [s, 0])) : null;
  if (counts) for (const r of loaded.rows) if (Object.hasOwn(counts, spec.status(r))) counts[spec.status(r)]++;
  const keyed = loaded.rows.filter((r) => !query.statuses || query.statuses.includes(spec.status(r))).map((r) => [spec.key(r), r]);
  keyed.sort((x, y) => cmp(x[0], y[0]));
  let start = 0;
  if (query.cursor !== null) {
    const after = codec.decode(query.cursor, spec.tag, filter, spec.dirs.length);
    start = keyed.findIndex(([k]) => cmp(k, after) > 0);
    if (start < 0) start = keyed.length;
  }
  const slice = keyed.slice(start, start + query.limit);
  const more = start + query.limit < keyed.length;
  return {
    items: slice.map(([, r]) => loaded.view(r)),
    page: {
      limit: query.limit, nextCursor: more && slice.length ? codec.encode(spec.tag, filter, slice[slice.length - 1][0]) : null,
      total: keyed.length, truncated: loaded.truncated === true,
      ...(counts ? { statusCounts: counts } : {}),
    },
  };
}

/**
 * What needs a person, complete regardless of list paging: every pending approval (newest first, at
 * most PAGING.maxAttention, with the exact total and truncated:true beyond) and every failed check.
 */
function attention(rt) {
  const refs = approvalAuditRefs(rt); const subjects = approvalSubjects(rt);
  const pending = rt.approvals.list().filter((a) => a.status === 'PENDING');
  const cmp = tupleCmp([-1, -1]);
  pending.sort((x, y) => cmp([str0(x.requestedAt), str0(x.id)], [str0(y.requestedAt), str0(y.id)]));
  const failed = securityReport(rt).capabilities.filter((c) => c.status === 'FAIL');
  // Work waiting for a person besides approvals (failed tasks, reviews, paused autopilots, stalled
  // executions, old approvals) and the automatic retries KELVYRON scheduled, with each run's spend.
  const tasks = rt.tasks.list();
  const work = attentionItems(rt, { tasks });
  const idsOf = new Map();
  for (const t of tasks) if (t.workflowRunId) idsOf.set(t.workflowRunId, [...(idsOf.get(t.workflowRunId) ?? []), t.id]);
  const spent = new Map();
  const spendFor = (runId) => { if (!runId) return null; if (!spent.has(runId)) spent.set(runId, spendOf(rt, idsOf.get(runId) ?? []).usd); return spent.get(runId); };
  return {
    pendingApprovals: pending.slice(0, PAGING.maxAttention).map((a) => approvalView(refs, a, subjects)), pendingTotal: pending.length,
    work: work.slice(0, PAGING.maxAttention).map((i) => ({ ...i, runSpentUsd: spendFor(i.runId) })), workTotal: work.length,
    needsYouTotal: work.filter((i) => i.needsYou).length,
    failedChecks: failed, failedTotal: failed.length, truncated: pending.length > PAGING.maxAttention,
    limit: PAGING.maxAttention, generatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------- task detail, history and graph
//
// Read models for the cross-cutting task view. Ids are validated against the runtime's id format
// before anything is read; unknown ids answer 404 without echoing the request. Only allowlisted
// fields are returned (never task inputs or results), lists are bounded, and every body is redacted.

export const TASK_ID = /^task-[A-Za-z0-9-]{1,80}$/;
export const GRAPH = Object.freeze({ maxNodes: 500, maxDepth: 5, defaultDepth: 2, maxRelated: 200, maxMissions: 20, maxComments: 200 });
const FINISHED = new Set(['COMPLETED', 'CANCELLED']);
const label = (v) => (typeof v === 'string' ? v.slice(0, 200) : v && typeof v === 'object' && typeof v.name === 'string' ? v.name.slice(0, 200) : v ? 'yes' : null);
const brief = (t) => ({ id: t.id, title: t.title, status: t.status, assignedAgent: t.assignedAgent ?? null,
  blockedReason: typeof t.blockedReason === 'string' ? t.blockedReason.slice(0, 300) : null, dependencies: strs(t.dependencies) });
export class NotFoundError extends Error { constructor(m) { super(m); this.code = 'NOT_FOUND'; } }

/** Breadth-first walk over dependency edges ('up': what a task depends on, 'down': what depends on it). */
function walk(startIds, next, maxDepth, max) {
  const seen = new Map(); let frontier = [...startIds]; let truncated = false;
  for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
    const out = [];
    for (const id of frontier) for (const n of next(id)) {
      if (seen.has(n) || startIds.includes(n)) continue;
      if (seen.size >= max) { truncated = true; break; }
      seen.set(n, depth); out.push(n);
    }
    frontier = out;
  }
  return { ids: [...seen.keys()], depthOf: seen, truncated };
}
function dependencyIndex(all) {
  const byId = new Map(all.map((t) => [t.id, t]));
  const dependents = new Map();
  for (const t of all) for (const d of strs(t.dependencies)) { if (!dependents.has(d)) dependents.set(d, []); dependents.get(d).push(t.id); }
  return { byId, up: (id) => strs(byId.get(id)?.dependencies), down: (id) => dependents.get(id) ?? [] };
}

function taskDetail(rt, id) {
  const all = rt.tasks.list();
  const ix = dependencyIndex(all);
  const t = ix.byId.get(id);
  if (!t) throw new NotFoundError('Task not found.');
  const up = walk([id], ix.up, 50, GRAPH.maxRelated);
  const down = walk([id], ix.down, 50, GRAPH.maxRelated);
  const refs = approvalAuditRefs(rt);
  const subjects = approvalSubjects(rt);
  const approvals = rt.approvals.list().filter((a) => subjects.taskId(a) === id)
    .sort((x, y) => tupleCmp([1, -1])([x.status === 'PENDING' ? 0 : 1, str0(x.requestedAt)], [y.status === 'PENDING' ? 0 : 1, str0(y.requestedAt)]))
    .slice(0, GRAPH.maxRelated).map((a) => approvalView(refs, a, subjects));
  let missions = [];
  try { missions = rt.missions.list().filter((m) => m.taskId === id); } catch { /* missions unreadable */ }
  let deliverables = [];
  try { deliverables = rt.deliverables.list().filter((d) => d.taskId === id); } catch { /* deliverables unreadable */ }
  const comments = storedComments(t);
  const apId = interventionApprovalId(t);
  const allApprovals = rt.approvals.list();
  const ap = apId ? allApprovals.find((a) => a.id === apId) : null;
  // Whether the task can be started from the web UI now, and if not, why (no provider is
  // probed), plus the AI-executor runs of the task with their attempts.
  let startability = null;
  try { startability = rt.orchestrator.startability(t, { via: 'web', tasks: ix.byId, approvals: allApprovals }); } catch { startability = null; }
  let plan = null;
  try { if (rt.orchestrator.executorFor(t) === 'ai') { const p = rt.orchestrator.analysisPlan(t, { probe: false }); plan = { executor: p.executor, provider: p.provider ?? null, mode: p.mode, reason: String(p.reason ?? '').slice(0, 400), keyedProviders: p.keyedProviders, localProviders: p.localProviders }; } } catch { plan = null; }
  let executions = [];
  try { executions = rt.state.list('executions', (x) => x.taskId === id).sort((x, y) => str0(y.startedAt).localeCompare(str0(x.startedAt))); } catch { executions = []; }
  const held = rt.executionHeld ?? (() => false);
  return {
    task: {
      ...taskView(t, rt.paths.projectId),
      validation: { status: ['PASS', 'FAIL', 'SKIP'].includes(t.validation?.status) ? t.validation.status : 'UNKNOWN', requirements: strs(t.validation?.requirements).slice(0, 50) },
      maxRetries: Number.isInteger(t.retryPolicy?.maxRetries) ? t.retryPolicy.maxRetries : null,
      gate: label(t.gate), deliverable: label(t.deliverable), files: strs(t.files).slice(0, 50), completedAt: iso(t.completedAt),
    },
    dependsOn: strs(t.dependencies).map((d) => (ix.byId.has(d) ? { ...brief(ix.byId.get(d)), missing: false } : { id: d, title: null, status: null, assignedAgent: null, blockedReason: null, dependencies: [], missing: true })),
    upstream: up.ids.map((u) => ({ ...brief(ix.byId.get(u) ?? { id: u, title: null, status: null }), missing: !ix.byId.has(u), depth: up.depthOf.get(u) })),
    upstreamTruncated: up.truncated,
    blocks: ix.down(id).map((d) => brief(ix.byId.get(d))),
    downstream: down.ids.map((d) => ({ ...brief(ix.byId.get(d)), depth: down.depthOf.get(d) })),
    downstreamTruncated: down.truncated,
    approvals,
    missions: missions.sort((x, y) => str0(y.createdAt).localeCompare(str0(x.createdAt))).slice(0, GRAPH.maxMissions).map((m) => ({
      id: m.id, status: String(m.status ?? 'UNKNOWN'), provider: typeof m.provider === 'string' ? m.provider : null, kind: typeof m.kind === 'string' ? m.kind : null,
      reason: typeof m.reason === 'string' ? m.reason.slice(0, 300) : null, createdAt: iso(m.createdAt), updatedAt: iso(m.updatedAt),
    })),
    missionsTotal: missions.length,
    deliverables: deliverables.slice(-GRAPH.maxRelated).map((d) => ({ id: d.id, name: String(d.name ?? ''), version: Number.isFinite(d.version) ? d.version : null, status: String(d.status ?? 'UNKNOWN'), producedBy: d.producedBy ?? null, createdAt: iso(d.createdAt) })),
    // Comments and decisions are untrusted plain text (cleaned, capped and redacted at write time),
    // oldest first, at most GRAPH.maxComments (the newest ones).
    comments: comments.slice(-GRAPH.maxComments).map((c) => ({ id: String(c.id ?? ''), kind: c.kind, text: c.text.slice(0, 2000), by: String(c.by ?? 'unknown').slice(0, 120), at: iso(c.at) })),
    commentsTotal: comments.length,
    // What the task says it did, in its result (a code task or a review writes no document).
    resultSummary: clipText(t.result?.output?.summary, 4000),
    report: reportView(t),
    review: reviewView(t),
    personReview: personReviewView(t, rt.orchestrator.executorFor(t)),
    // The question an agent asked the person (untrusted agent text, cleaned and redacted when stored).
    question: t.question && typeof t.question.text === 'string' ? {
      text: t.question.text.slice(0, 2000), filesNeeded: fileList(t.question.filesNeeded), filesAllowed: fileList(t.question.filesAllowed), missionId: typeof t.question.missionId === 'string' ? t.question.missionId : null, askedAt: iso(t.question.askedAt),
      open: t.status === 'BLOCKED' && t.intervention?.kind === 'question' && !t.question.answeredAt,
      answer: typeof t.question.answer === 'string' ? t.question.answer.slice(0, 4000) : null, answeredAt: iso(t.question.answeredAt), answeredBy: typeof t.question.answeredBy === 'string' ? t.question.answeredBy.slice(0, 120) : null,
    } : null,
    acceptanceCriteriaStatus: criteriaStatus(t).map((c) => ({ ...c, criterion: c.criterion.slice(0, 500), note: c.note ? c.note.slice(0, 500) : null })),
    // The approval request a blocked task waits for. found:false when the id names no stored request.
    intervention: apId ? { kind: 'approval', approvalId: apId, found: Boolean(ap), status: ap ? String(ap.status ?? 'UNKNOWN') : null,
      action: ap && typeof ap.action === 'string' ? ap.action : null, target: ap && typeof ap.target === 'string' ? ap.target.slice(0, 300) : null } : null,
    startability: startability ? {
      canStart: startability.canStart === true, code: String(startability.code), reason: startability.reason ? String(startability.reason).slice(0, 600) : null, action: startability.action === 'retry' ? 'retry' : 'start',
      executor: String(startability.executor), blockingTasks: (startability.blockingTasks ?? []).slice(0, GRAPH.maxRelated), approvalId: startability.approvalId ?? null,
      executionId: startability.executionId ?? null, missionId: startability.missionId ?? null, command: startability.command ?? null,
    } : null,
    executionPlan: plan,
    executions: executions.slice(0, GRAPH.maxMissions).map((x) => executionView(x, { held })),
    executionsTotal: executions.length,
    // Fields the runtime does not store. Reported explicitly so the UI never invents them (now empty).
    notTracked: [],
  };
}

/** Paged history of one task: its state transitions plus the audit entries that name it. */
function taskHistorySpec(id) {
  return {
    tag: `h${id}`, dirs: [-1, -1], key: (h) => [str0(h.at), str0(h.id)],
    load: (rt) => {
      const t = rt.tasks.list().find((x) => x.id === id);
      if (!t) throw new NotFoundError('Task not found.');
      const transitions = (Array.isArray(t.history) ? t.history : []).map((h, i) => ({ id: `${id}:h${String(i).padStart(5, '0')}`, at: str0(h.at), kind: 'transition',
        from: h.from ?? null, to: h.to ?? null, by: String(h.by ?? 'unknown').slice(0, 120), ...(typeof h.reason === 'string' ? { reason: h.reason.slice(0, 300) } : {}) }));
      const notes = storedComments(t).map((c, i) => ({ id: `${id}:c${String(i).padStart(5, '0')}`, at: str0(c.at), kind: 'comment', type: c.kind,
        by: String(c.by ?? 'unknown').slice(0, 120), message: c.text.slice(0, 300) }));
      const audit = rt.audit.read().filter((e) => e.data && (e.data.id === id || e.data.taskId === id))
        .map((e) => { const v = activityView(e); return { id: v.id, at: str0(v.at), kind: 'audit', type: v.type, category: v.category, severity: v.severity, message: v.message }; });
      return { rows: [...transitions, ...notes, ...audit], view: (x) => x };
    },
  };
}

function parseGraphQuery(searchParams) {
  const seen = new Set();
  for (const name of searchParams.keys()) {
    if (!['focus', 'depth'].includes(name)) throw new PagingError('Unknown query parameter. Allowed: focus, depth.');
    if (seen.has(name)) throw new PagingError('A query parameter is repeated.');
    seen.add(name);
  }
  const focus = searchParams.get('focus');
  if (focus !== null && !TASK_ID.test(focus)) throw new PagingError('focus must be a task id.');
  let depth = GRAPH.defaultDepth;
  if (searchParams.has('depth')) {
    const raw = searchParams.get('depth');
    if (!/^[0-9]$/.test(raw) || Number(raw) < 1 || Number(raw) > GRAPH.maxDepth) throw new PagingError(`depth must be an integer from 1 to ${GRAPH.maxDepth}.`);
    depth = Number(raw);
  }
  if (searchParams.has('depth') && focus === null) throw new PagingError('depth needs focus.');
  return { focus, depth };
}

/**
 * Dependency graph: nodes, edges (from a dependency to the task that needs it) and missing
 * dependencies. At most GRAPH.maxNodes nodes: beyond that unfinished tasks are kept first, newest
 * first, and truncated:true says so; ?focus=ID&depth=N returns one task's neighbourhood instead.
 */
export function taskGraph(all, { focus, depth }) {
  const ix = dependencyIndex(all);
  let ids; let truncated = false;
  if (focus) {
    if (!ix.byId.has(focus)) throw new NotFoundError('Task not found.');
    const up = walk([focus], ix.up, depth, GRAPH.maxNodes); const down = walk([focus], ix.down, depth, GRAPH.maxNodes);
    ids = [focus, ...new Set([...up.ids, ...down.ids])].filter((i) => ix.byId.has(i));
    truncated = up.truncated || down.truncated || ids.length > GRAPH.maxNodes;
    ids = ids.slice(0, GRAPH.maxNodes);
  } else {
    const ordered = [...all].sort((a, b) => (FINISHED.has(a.status) - FINISHED.has(b.status)) || str0(b.createdAt).localeCompare(str0(a.createdAt)) || cmpVal(b.id, a.id));
    truncated = ordered.length > GRAPH.maxNodes;
    ids = ordered.slice(0, GRAPH.maxNodes).map((t) => t.id);
  }
  const inGraph = new Set(ids);
  const edges = []; const missing = []; let hiddenEdges = 0;
  for (const id of ids) for (const d of ix.up(id)) {
    if (!ix.byId.has(d)) missing.push({ from: d, to: id });
    else if (inGraph.has(d)) edges.push({ from: d, to: id });
    else hiddenEdges++;
  }
  for (const id of ids) for (const d of ix.down(id)) if (!inGraph.has(d)) hiddenEdges++;
  return {
    nodes: ids.map((i) => { const t = ix.byId.get(i); return { ...brief(t), priority: typeof t.priority?.score === 'number' ? t.priority.score : 0, workflowRunId: t.workflowRunId ?? null, dueAt: dueAt(t), interventionApprovalId: interventionApprovalId(t) }; }),
    edges, missing, hiddenEdges, focus: focus ?? null, depth: focus ? depth : null,
    total: all.length, truncated, limit: GRAPH.maxNodes,
  };
}

// ---------------------------------------------------------------- control center read models
//
// Workflow definitions, the mission index and mission logs, and deliverables. Same rules as the task
// read models: ids are validated against the runtime's id formats before anything is read and are
// never echoed, unknown ids answer 404, only allowlisted fields are returned, every list and text is
// bounded, and every body is redacted. Text that comes from agents or the workspace is made
// terminal-safe (control, format and invisible characters become "?").
//
// Deliverables model: the runtime stores one record per version (DeliverableStore, collection
// "deliverables": id, slug, name, version, taskId, workflowRunId, producedBy, status, contentHash,
// files). A deliverable is the group of versions that share a slug; its id is the id of its first
// stored version, and any version id of the group is accepted on the read endpoints (task detail
// links name a version id). Version content is the rendered Markdown view the store wrote under
// <root>/.kelvyron/deliverables/<slug>/v<n>.md. The path is rebuilt from the validated slug and
// version number (never taken from a request or a stored path), confined to the workspace store,
// opened without following links, and read up to CONTROL.maxContentBytes.

export const WORKFLOW_ID = /^[a-z][a-z0-9-]{0,79}$/;
export const MISSION_ID = /^msn-[A-Za-z0-9-]{1,80}$/;
export const DELIVERABLE_ID = /^dlv-[A-Za-z0-9-]{1,80}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
export const CONTROL = Object.freeze({
  maxStages: 500, maxText: 2000, maxVersions: 100,
  logDefaultLines: 500, logMaxLines: 2000, logWindowBytes: 256 * 1024, maxLogLineChars: 2000,
  maxContentBytes: 512 * 1024, maxExportBytes: 64 * 1024 * 1024,
});
const safeText = (v, max = CONTROL.maxText) => (typeof v === 'string' ? terminalText(v).slice(0, max) : null);

function workflowSource(def) {
  const file = basename(String(def.source ?? ''));
  if (!file) return null;
  if (def.company) return `company/workflows/${file}`;
  return String(def.source).includes(`${sep}${WORKSPACE_DIR}${sep}`) ? `${WORKSPACE_DIR}/workflows/${file}` : `builtin/${file}`;
}

function workflowDefinition(rt, id) {
  let def;
  try { def = rt.workflows.get(id); } catch (e) { if (e?.code === 'NOT_FOUND') throw new NotFoundError('Workflow not found.'); throw e; }
  const steps = Array.isArray(def.tasks) ? def.tasks : [];
  return {
    id: def.id, name: safeText(def.name, 200) ?? def.id, version: safeText(def.version, 40), description: safeText(def.description) ?? '',
    source: workflowSource(def),
    stages: steps.slice(0, CONTROL.maxStages).map((s) => ({
      key: String(s.key), title: safeText(s.title, 200) ?? String(s.key), kind: s.parallel ? 'PARALLEL' : 'SEQUENTIAL',
      dependsOn: strs(s.dependsOn), gate: safeText(s.gate, 200), roles: typeof s.agent === 'string' ? [s.agent] : [],
      expectedOutputs: [...strs(s.outputs), ...(typeof s.deliverable === 'string' ? [s.deliverable] : [])].map((x) => safeText(x, 300)),
      purpose: safeText(s.description) ?? safeText(s.subWorkflow ? `Runs the sub-workflow ${s.subWorkflow}.` : null),
    })),
    stagesTotal: steps.length, truncated: steps.length > CONTROL.maxStages,
  };
}

const missionView = (m) => ({
  id: m.id, taskId: typeof m.taskId === 'string' ? m.taskId : null, title: safeText(m.title, 200), status: String(m.status ?? 'UNKNOWN'),
  kind: typeof m.kind === 'string' ? m.kind : null, provider: typeof m.provider === 'string' ? m.provider : null,
  agentRole: typeof m.agentRole === 'string' ? m.agentRole : null, readOnly: m.readOnly === true, isolation: typeof m.isolation === 'string' ? m.isolation : null,
  reason: safeText(m.reason, 300), errorClass: typeof m.errorClass === 'string' ? m.errorClass : null,
  events: Number.isInteger(m.progress?.events) ? m.progress.events : null,
  createdAt: iso(m.createdAt), startedAt: iso(m.startedAt), updatedAt: iso(m.updatedAt),
});

const ACTIVE_MISSION = new Set(['CREATED', 'VALIDATED', 'AUTHORIZED', 'RUNNING']);
function missionDetail(rt, id) {
  const m = rt.state.get('missions', id);
  if (!m) throw new NotFoundError('Mission not found.');
  return {
    ...missionView(m), parentMissionId: typeof m.parentMissionId === 'string' ? m.parentMissionId : null,
    active: ACTIVE_MISSION.has(m.status), resumable: m.resumable === true && Boolean(m.sessionId),
    finishedAt: iso(m.finishedAt), interactive: m.interactive === true,
  };
}

// Reads [start, end) of a file opened without following links; regular files only, bounded. With
// `tail`, start is end - tail (end defaults to the file size).
function readRange(file, start, end, tail = null) {
  let fd;
  try { fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW); } catch (e) { return e.code === 'ENOENT' ? { missing: true } : { unreadable: true }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { unreadable: true };
    const size = st.size;
    if (end === null || end > size) end = size;
    if (tail !== null) start = end - tail;
    start = Math.max(0, Math.min(start, end));
    const buf = Buffer.alloc(end - start);
    let n = 0;
    while (n < buf.length) { const r = readSync(fd, buf, n, buf.length - n, start + n); if (r === 0) break; n += r; }
    return { buf: buf.subarray(0, n), start, end: start + n, size };
  } catch { return { unreadable: true }; } finally { closeSync(fd); }
}

function logLine(seq, raw, env) {
  let e; try { e = JSON.parse(raw); } catch { return { seq, at: '', stream: 'system', level: 'warning', text: 'Unreadable log entry.' }; }
  if (!e || typeof e !== 'object') return { seq, at: '', stream: 'system', level: 'warning', text: 'Unreadable log entry.' };
  const type = typeof e.type === 'string' ? e.type.slice(0, 60) : 'event';
  const err = e.isError === true;
  let text; let stream = 'system';
  if (type === 'message') { stream = 'stdout'; text = String(e.text ?? ''); }
  else if (type === 'tool.started') text = `tool started: ${String(e.tool ?? 'unknown').slice(0, 120)}`;
  else if (type === 'tool.completed') text = `tool completed${err ? ' with an error' : ''}`;
  else if (type === 'session.started') text = `session started${typeof e.model === 'string' ? ` (model ${e.model.slice(0, 80)})` : ''}`;
  else if (type === 'result') {
    // Said for a person: "finished (3 turns, 66 s)", or "finished with an error (error_max_turns)".
    const sub = typeof e.subtype === 'string' && e.subtype !== 'success' ? e.subtype.slice(0, 60) : null;
    const facts = [Number.isInteger(e.numTurns) ? `${e.numTurns} turn${e.numTurns === 1 ? '' : 's'}` : null, Number.isFinite(e.durationMs) ? `${Math.round(e.durationMs / 1000)} s` : null, sub].filter(Boolean);
    text = `finished${err ? ' with an error' : ''}${facts.length ? ` (${facts.join(', ')})` : ''}`;
  } else if (type === 'rate_limit') {
    // The provider's usage limit, as the agent CLI reports it ("allowed" is the normal case).
    const resets = Number.isFinite(e.resetsAt) && e.resetsAt > 0 ? ` (resets ${new Date(e.resetsAt * 1000).toISOString().slice(11, 16)} UTC)` : '';
    text = e.status === 'allowed' ? 'provider usage limit: not reached'
      : e.status === 'allowed_warning' ? `provider usage limit: nearly reached${resets}`
        : e.status === 'rejected' ? `provider usage limit reached: the provider refuses for now${resets}`
          : 'provider usage limit reported';
  }
  else if (type === 'file.changed') text = `files changed: ${(Array.isArray(e.files) ? e.files : []).slice(0, 20).map((f) => String(f?.path ?? '')).join(', ')}`;
  else text = type;
  return {
    seq, at: typeof e.at === 'string' ? e.at.slice(0, 40) : '', stream,
    level: err || /error|fail/i.test(type) || (type === 'rate_limit' && e.status === 'rejected') ? 'error'
      : (type === 'rate_limit' && e.status !== 'allowed') || /warn/.test(type) ? 'warning' : 'info',
    text: terminalText(redactString(text, { env })).slice(0, CONTROL.maxLogLineChars),
  };
}

export function parseLogQuery(searchParams) {
  const seen = new Set();
  for (const name of searchParams.keys()) {
    if (!['limit', 'cursor'].includes(name)) throw new PagingError('Unknown query parameter. Allowed: limit, cursor.');
    if (seen.has(name)) throw new PagingError('A query parameter is repeated.');
    seen.add(name);
  }
  let limit = CONTROL.logDefaultLines;
  if (searchParams.has('limit')) {
    const raw = searchParams.get('limit');
    if (!/^[0-9]{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > CONTROL.logMaxLines) throw new PagingError(`limit must be an integer from 1 to ${CONTROL.logMaxLines}.`);
    limit = Number(raw);
  }
  const cursor = searchParams.has('cursor') ? searchParams.get('cursor') : null;
  if (cursor !== null && cursor.length === 0) throw new PagingError('The cursor is malformed.');
  return { limit, cursor };
}

/**
 * Tail of a mission's normalized event log (<missions>/<id>/events.jsonl, written redacted by the
 * provider adapters). The newest `limit` lines come first, oldest first within the page; nextCursor
 * pages towards older lines. seq is the byte offset of the line in the file, so it is stable while
 * the file grows. Each request reads at most CONTROL.logWindowBytes.
 */
function missionLog(rt, id, query, codec, env) {
  const m = rt.state.get('missions', id);
  if (!m) throw new NotFoundError('Mission not found.');
  const dir = join(rt.paths.missions, id);
  let dst = null; try { dst = lstatSync(dir); } catch { /* no output yet */ }
  if (dst && (dst.isSymbolicLink() || !dst.isDirectory())) throw Object.assign(new Error('The mission output directory is not a plain directory.'), { code: 'INTEGRITY' });
  let end = null;
  if (query.cursor !== null) [end] = codec.decode(query.cursor, `l${id}`, '', 1);
  const r = dst ? readRange(join(dir, 'events.jsonl'), 0, end, CONTROL.logWindowBytes) : { missing: true };
  if (r.unreadable) throw Object.assign(new Error('The mission log could not be read.'), { code: 'INTEGRITY' });
  if (r.missing) return { missionId: id, lines: [], nextCursor: null, truncated: false };
  if (end !== null && end > r.size) throw new PagingError('The cursor does not belong to this log.');
  let pos = 0; let truncated = false;
  if (r.start > 0) {
    const nl = r.buf.indexOf(0x0a);
    if (nl < 0) { truncated = true; pos = r.buf.length; } else pos = nl + 1;
  }
  const lines = [];
  let off = pos;
  const body = r.buf.subarray(pos);
  for (const part of body.toString('utf8').split('\n')) {
    const len = Buffer.byteLength(part) + 1;
    if (part.trim()) lines.push([r.start + off, part]);
    off += len;
  }
  const page = lines.slice(-query.limit);
  // A single line longer than the window: skip to the window start so paging always moves back.
  const first = page.length ? page[0][0] : r.start;
  const nextCursor = first > 0 ? codec.encode(`l${id}`, '', [first]) : null;
  return { missionId: id, lines: page.map(([seq, raw]) => logLine(seq, raw, env)), nextCursor, truncated };
}

/** Deliverable groups (by slug), oldest version first within a group. */
function deliverableGroups(rt) {
  let recs = [];
  try { recs = rt.deliverables.list(); } catch { recs = []; }
  const groups = new Map();
  for (const d of recs) {
    if (!d || typeof d.id !== 'string' || typeof d.slug !== 'string') continue;
    if (!groups.has(d.slug)) groups.set(d.slug, []);
    groups.get(d.slug).push(d);
  }
  for (const g of groups.values()) g.sort((a, b) => (Number(a.version) || 0) - (Number(b.version) || 0) || cmpVal(str0(a.id), str0(b.id)));
  return [...groups.values()];
}
const missionOf = (d) => (typeof d.evidence?.missionId === 'string' && MISSION_ID.test(d.evidence.missionId) ? d.evidence.missionId : null);

function deliverableContext(rt) {
  const tasks = new Map(rt.tasks.list().map((t) => [t.id, t]));
  const stageOf = new Map();
  try { for (const run of rt.workflows.runs()) for (const [key, tid] of Object.entries(run.taskMap ?? {})) stageOf.set(tid, key); } catch { /* runs unreadable */ }
  return { tasks, stageOf, projectId: rt.paths.projectId };
}

function deliverableView(ctx, group) {
  const first = group[0]; const last = group[group.length - 1];
  const versions = [...group].reverse().slice(0, CONTROL.maxVersions).map((d) => ({
    version: Number.isInteger(d.version) ? d.version : 0, status: String(d.status ?? 'UNKNOWN'), createdAt: iso(d.createdAt),
    producedBy: typeof d.producedBy === 'string' ? d.producedBy : null, missionId: missionOf(d), summary: null,
    contentType: 'text/markdown', sizeBytes: null, sha256: typeof d.contentHash === 'string' && /^[0-9a-f]{64}$/.test(d.contentHash) ? d.contentHash : null,
    exports: exportsOf(d),
  }));
  const taskId = typeof last.taskId === 'string' ? last.taskId : '';
  return {
    id: first.id, name: safeText(last.name, 200) ?? '', kind: null, status: String(last.status ?? 'UNKNOWN'),
    latestVersion: Number.isInteger(last.version) ? last.version : null, taskId, taskTitle: safeText(ctx.tasks.get(taskId)?.title, 200),
    workflowRunId: typeof last.workflowRunId === 'string' ? last.workflowRunId : null, stageKey: ctx.stageOf.get(taskId) ?? null,
    projectId: ctx.projectId, producedBy: typeof last.producedBy === 'string' ? last.producedBy : null, missionId: missionOf(last),
    createdAt: iso(first.createdAt), updatedAt: iso(last.createdAt), versions, versionsTotal: group.length,
  };
}

/** Publication exports recorded for a version (kelvyron deliverable export), newest first. */
function exportsOf(d) {
  return (Array.isArray(d.exports) ? d.exports : []).filter((e) => e && EXPORT_NAME.test(String(e.name)) && /^[0-9a-f]{64}$/.test(String(e.sha256)))
    .slice(-8).reverse().map((e) => ({ name: e.name, format: e.format === 'html' ? 'html' : 'pdf', draft: e.draft === true,
      sizeBytes: Number.isInteger(e.bytes) && e.bytes >= 0 ? e.bytes : null, sha256: e.sha256, exportedAt: iso(e.at) }));
}

function findGroup(rt, id) {
  const group = deliverableGroups(rt).find((g) => g.some((d) => d.id === id));
  if (!group) throw new NotFoundError('Deliverable not found.');
  return group;
}

function deliverableDetail(rt, id) { return deliverableView(deliverableContext(rt), findGroup(rt, id)); }

// The store is the workspace folder (<root>/.kelvyron): a plain directory inside the project, not a link.
function workspaceBase(rt) {
  try {
    const st = lstatSync(rt.paths.base);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('not a directory');
    const base = realpathSync(rt.paths.base);
    if (rt.paths.workspaceDir !== WORKSPACE_DIR || base !== join(realpathSync(rt.paths.root), rt.paths.workspaceDir)) throw new Error('outside');
    return base;
  } catch { throw Object.assign(new Error('The deliverable store is not a plain directory in the project.'), { code: 'INTEGRITY' }); }
}

/**
 * A recorded publication export of a version, as bytes: only a file name the protected state
 * recorded for that version, read from <workspace>/exports without following a link, bounded, and
 * served only while its sha256 still matches the one recorded when it was written.
 */
function deliverableExport(rt, id, version, name) {
  const group = findGroup(rt, id);
  const rec = group.find((d) => d.version === version);
  if (!rec) throw new NotFoundError('Deliverable version not found.');
  const entry = (Array.isArray(rec.exports) ? rec.exports : []).find((e) => e?.name === name);
  if (!entry || !EXPORT_NAME.test(name) || !/^[0-9a-f]{64}$/.test(String(entry.sha256))) throw new NotFoundError('Export not found.');
  let file;
  try { file = confinedPath(workspaceBase(rt), join('exports', name)); } catch (e) { if (e?.code === 'INTEGRITY') throw e; throw Object.assign(new Error('The export path is refused.'), { code: 'INTEGRITY' }); }
  const r = readRange(file, 0, CONTROL.maxExportBytes + 1);
  if (r.missing) throw new NotFoundError('The export file is missing; export it again.');
  if (r.unreadable) throw Object.assign(new Error('The export file could not be read.'), { code: 'INTEGRITY' });
  if (r.size > CONTROL.maxExportBytes) throw Object.assign(new Error('The export file is too large to be served.'), { code: 'TOO_LARGE' });
  if (createHash('sha256').update(r.buf).digest('hex') !== entry.sha256) throw Object.assign(new Error('The export file changed after it was written; export it again.'), { code: 'INTEGRITY' });
  return { buf: r.buf, name, format: name.endsWith('.pdf') ? 'pdf' : 'html' };
}

function deliverableContent(rt, id, version, env) {
  const group = findGroup(rt, id);
  const rec = group.find((d) => d.version === version);
  if (!rec) throw new NotFoundError('Deliverable version not found.');
  if (!SLUG.test(String(rec.slug))) throw Object.assign(new Error('The deliverable record has an invalid slug.'), { code: 'INTEGRITY' });
  const rel = join('deliverables', rec.slug, `v${version}.md`);
  if (rec.files?.markdown !== undefined && rec.files.markdown !== rel) throw Object.assign(new Error('The deliverable record names an unexpected file.'), { code: 'INTEGRITY' });
  const base = workspaceBase(rt);
  let file;
  try { file = confinedPath(base, rel); } catch { throw Object.assign(new Error('The deliverable path is refused.'), { code: 'INTEGRITY' }); }
  const r = readRange(file, 0, CONTROL.maxContentBytes);
  if (r.missing) throw new NotFoundError('Deliverable content not found.');
  if (r.unreadable) throw Object.assign(new Error('The deliverable content could not be read.'), { code: 'INTEGRITY' });
  let buf = r.buf;
  if (buf.includes(0)) throw Object.assign(new Error('The deliverable content is not text.'), { code: 'UNSUPPORTED_MEDIA_TYPE' });
  const truncated = r.size > buf.length;
  // A cut in the middle of a multi-byte character is dropped instead of shown as a replacement.
  if (truncated) { let k = buf.length; while (k > 0 && (buf[k - 1] & 0xc0) === 0x80) k--; if (k > 0 && buf[k - 1] >= 0xc0) buf = buf.subarray(0, k - 1); }
  return {
    deliverableId: group[0].id, version, contentType: 'text/markdown',
    text: terminalText(redactString(buf.toString('utf8'), { env })), truncated, sizeBytes: r.size,
  };
}

export const ROUTES = {
  '/runtime/status': status,
  '/session': () => null, // answered from the request context, see handle()
  '/providers': providers, '/security/report': securityReport, '/attention': attention,
  '/audit/integrity': auditIntegrity, '/policies': policies,
  '/usage': null, '/providers/settings': null, '/settings': null, // answered in handle() (query validation, web layer state)
  // List endpoints are served through LISTS (paged); they are listed here for discovery only.
  ...Object.fromEntries(Object.keys(LISTS).map((k) => [k, null])),
};

// ---------------------------------------------------------------- HTTP layer

const SECURITY_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin', 'Permissions-Policy': 'interest-cohort=()',
};
const HOST_RE = /^(?<name>\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(?<port>\d{1,5}))?$/i;

export function hostAllowed(hostHeader, allowedNames) {
  if (typeof hostHeader !== 'string') return false;
  const m = HOST_RE.exec(hostHeader.trim());
  return Boolean(m && allowedNames.has(m.groups.name.toLowerCase()));
}

// Errors carry a code and a sanitized message: no stack, no secret values, no home path.
function safeMessage(e, env) {
  let msg = redactString(String(e?.message ?? 'error'), { env });
  const home = globalHome(env);
  if (home) msg = msg.split(home).join('$KELVYRON_HOME');
  return msg.slice(0, 300);
}

// web: { enabled = true, origins, rpId, secureCookies }; uiDir: built frontend to serve
// (startApiServer passes frontend/dist when it exists); clock: injectable for session expiry tests.
/**
 * Reads that do not belong to a project, answered by a server without one. Its own audit log (sign-ins,
 * sign-outs, sessions made outside any project) is read the same way as a project's.
 */
const PROJECT_FREE_READS = new Set(['/session', '/projects', '/audit', '/audit/integrity']);

/** Where a server without a project keeps what is its own (created 0700 on first use). */
export function serverHome(env = process.env) {
  const dir = join(globalHome(env), 'server');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* best effort */ }
  return dir;
}

const rawAnswer = (status, body) => `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${JSON.stringify(body)}`;
const BAD_REQUEST = rawAnswer('400 Bad Request', { error: { code: 'BAD_REQUEST', message: 'Bad request.' } });
const HEADERS_TOO_LARGE = rawAnswer('431 Request Header Fields Too Large', { error: { code: 'HEADERS_TOO_LARGE',
  message: `The request headers are larger than ${LIMITS.maxHeaderBytes / 1024} KiB. In a browser these are mostly cookies: on localhost every port shares them, so the cookies of other local apps come with each request. Delete the localhost cookies of the other apps (browser settings, site data for localhost), then reload.` } });

export function createApiServer({ root: served = null, env = process.env, token, allowedHosts = [], overrides = {}, log = () => {}, web: webOptions = {}, uiDir = null, clock = () => Date.now() } = {}) {
  if (!token || typeof token !== 'string') throw new Error('createApiServer requires a token');
  const allowed = new Set(['localhost', '127.0.0.1', '[::1]', ...allowedHosts.map((h) => String(h).toLowerCase())]);
  let inFlight = 0;
  const codec = createCursorCodec();
  // Without a project of its own ("kelvyron serve --no-project"), the server still needs a place
  // for what belongs to it and not to a project: the global configuration (read through a runtime)
  // and the audit of sign-ins. That is <KELVYRON_HOME>/server, which holds no task and is never
  // listed as a project (it has no registry entry). Every other request names its project.
  const root = served ?? serverHome(env);
  const viewRuntime = () => createRuntime(root, { env, overrides });
  let servedReal = root; try { servedReal = realpathSync(root); } catch { /* not created yet */ }
  const web = webOptions.enabled === false ? null : createWebLayer({
    root, served, env, overrides, clock, log, logLine, safeMessage, options: webOptions,
    approvalView: (a, rt) => { const r = rt ?? viewRuntime(); return redact(approvalView(approvalAuditRefs(r), a, approvalSubjects(r)), { env }); },
    missionView: (m) => redact(missionView(m), { env }),
  });
  const ui = uiDir ? createStaticUi(uiDir) : null;
  // Host names served: the loopback ones, plus the .localhost names of the allowed web origins (only
  // those: an origin such as http://kelvyron.localhost:7878 is configured, never guessed).
  const hostNames = () => {
    let origins = [];
    try { origins = web?.authority?.origins ?? []; } catch { /* daemon unreachable: loopback names only */ }
    const out = new Set(allowed);
    for (const o of origins) { try { const h = new URL(String(o)).hostname.toLowerCase(); if (isLocalhostName(h)) out.add(h); } catch { /* not a URL */ } }
    return out;
  };
  // Rows of GET /projects, by project id: { stamp, at, row }. The stamp is taken before the row is
  // built, so a change made meanwhile is seen at the next read.
  const projectRows = new Map();
  const projectRow = (k, build) => {
    let stamp = null;
    try { stamp = projectStamp(k.root, env); } catch { /* not kept */ }
    const hit = projectRows.get(k.id);
    if (stamp && hit && hit.stamp === stamp && clock() - hit.at < PROJECT_ROW_TTL_MS) return hit.row;
    const row = build();
    if (stamp && row) {
      if (!projectRows.has(k.id) && projectRows.size >= PROJECT_ROW_MAX) projectRows.clear();
      projectRows.set(k.id, { stamp, at: clock(), row });
    } else projectRows.delete(k.id);
    return row;
  };

  // Open sockets, oldest first, and whether each has presented the token (audit A49-02).
  const sockets = new Map();
  const send = (res, code, body, extra = {}) => {
    const payload = JSON.stringify(body);
    // Only a token holder keeps a connection open: every other response closes it, so an
    // unauthenticated client cannot hold slots with keep-alive requests.
    const close = sockets.get(res.req.socket)?.authed ? {} : { Connection: 'close' };
    res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Length': Buffer.byteLength(payload), ...close, ...extra });
    res.end(res.req.method === 'HEAD' ? undefined : payload);
  };
  // A file to save: same protective headers as the JSON answers, plus a sandbox (an HTML export is
  // never run as a page of this origin) and Content-Disposition: attachment.
  const sendFile = (res, { buf, name, format }) => {
    const close = sockets.get(res.req.socket)?.authed ? {} : { Connection: 'close' };
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': format === 'pdf' ? 'application/pdf' : 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox", 'Content-Disposition': `attachment; filename="${name}"`,
      'Content-Length': buf.length, ...close });
    res.end(res.req.method === 'HEAD' ? undefined : buf);
  };
  const fail = (res, code, errCode, message, extra) => send(res, code, { error: { code: errCode, message } }, extra);

  function handle(req, res) {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return fail(res, 400, 'BAD_REQUEST', 'Invalid request target.'); }
    // DNS rebinding: the Host header must name a loopback host, a .localhost name of an allowed web
    // origin (security.web.origins or --origin), or an explicitly allowed one.
    const names = hostNames();
    if (!hostAllowed(req.headers.host, names)) return fail(res, 421, 'HOST_REFUSED', 'Host header not allowed.');
    // Same origin only: a browser Origin, when present, must be loopback too. No CORS headers are ever sent.
    if (req.headers.origin !== undefined) {
      let o = null; try { o = new URL(req.headers.origin); } catch { /* invalid */ }
      if (!o || !names.has(o.hostname.toLowerCase()) && !names.has(`[${o.hostname.toLowerCase()}]`)) return fail(res, 403, 'ORIGIN_REFUSED', 'Cross-origin requests are not allowed.');
    }
    if (url.pathname === `${API_BASE}/health`) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET and HEAD are allowed.', { Allow: 'GET, HEAD' });
      return send(res, 200, { status: 'ok' });
    }
    if (!url.pathname.startsWith(`${API_BASE}/`)) {
      if (ui && (req.method === 'GET' || req.method === 'HEAD') && url.pathname !== API_BASE) return ui(req, res, url.pathname);
      return fail(res, 404, 'NOT_FOUND', 'Unknown endpoint.');
    }
    const meta = sockets.get(req.socket);
    const markAuthed = () => { if (meta) meta.authed = true; };
    const path = url.pathname.slice(API_BASE.length);
    // Multi-project: the project this request acts on, named by its id (X-Kelvyron-Project; the
    // "project" query parameter on the event stream, which a browser opens without headers). Only a
    // project of the registry is opened; without one, the server's own.
    let projectRoot = root;
    const named = path === '/events' && url.searchParams.has('project') ? url.searchParams.get('project') : req.headers['x-kelvyron-project'];
    if (named !== undefined) {
      const r = resolveProject(served, String(named), env);
      if (!r) return fail(res, 404, 'PROJECT_NOT_FOUND', 'This server does not know that project.');
      // The server's own project keeps the folder it was started with (one autopilot per project).
      projectRoot = r === servedReal ? root : r;
    }
    const tokenOk = tokenMatches(req.headers.authorization, token);

    // Write side and sign-in ceremonies (web-layer.mjs). The bearer token never authorizes a write.
    const webRoute = web?.route(req.method, path) ?? null;
    // A server without a project answers only what is not about a project (sign-in, the session,
    // the list of projects, its own event stream) until the request names one.
    // The usage of every project (scope=all) is not about one project either.
    const projectFree = webRoute ? web.projectFree(webRoute) : PROJECT_FREE_READS.has(path) || (path === '/usage' && url.searchParams.getAll('scope').join() === 'all');
    if (!served && named === undefined && !projectFree) {
      return fail(res, 400, 'PROJECT_REQUIRED', 'This server serves no project of its own: name one (X-Kelvyron-Project, the id from /projects).');
    }
    if (webRoute) {
      const ctx = { tokenOk, markAuthed, projectRoot, send: (code, body, extra) => send(res, code, body, extra) };
      return web.dispatch(webRoute, req, res, url, ctx).catch((e) => {
        if (res.headersSent) { res.destroy(); return; }
        const h = web.errorStatus(e);
        const close = req.method === 'POST' && !req.complete ? { Connection: 'close' } : {};
        if (h) return send(res, h.status, { error: { code: h.code, message: h.message }, ...(h.body && typeof h.body === 'object' ? h.body : {}) }, { ...h.headers, ...close });
        log(`web request failed: ${e?.code ?? 'ERROR'}`);
        return fail(res, 500, e?.code && /^[A-Z_]+$/.test(e.code) ? e.code : 'ERROR', safeMessage(e, env), close);
      });
    }
    if (!web && /^\/approvals\/[^/]+\/decision$/.test(path) && tokenOk) return fail(res, 403, 'DECISIONS_DISABLED', 'Web approval decisions are disabled on this server; decide in your own terminal: kelvyron approval grant ID.', { Connection: 'close' });
    // Reads: the bearer token or a signed-in human session cookie.
    const session = tokenOk ? null : web?.readSession(req) ?? null;
    if (!tokenOk && !session) return fail(res, 401, 'UNAUTHORIZED', 'A valid bearer token or a signed-in session is required.', { 'WWW-Authenticate': 'Bearer realm="kelvyron"' });
    markAuthed();
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET and HEAD are allowed on this endpoint.', { Allow: 'GET, HEAD' });
    if (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding']) return fail(res, 413, 'BODY_NOT_ALLOWED', 'Request bodies are not accepted.', { Connection: 'close' });
    if (path === '/session') {
      // A browser behind the dev proxy sends both; the human session wins (it is what can act).
      const human = session ?? web?.readSession(req) ?? null;
      if (human) return send(res, 200, human.view());
      return send(res, 200, { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null });
    }
    // Task detail, history and graph. The id is validated before anything is read and never echoed.
    const taskPath = /^\/tasks\/([^/]+)(\/history)?$/.exec(path);
    let list = Object.hasOwn(LISTS, path) ? LISTS[path] : null;
    let route = list ? null : Object.hasOwn(ROUTES, path) ? ROUTES[path] : null;
    let usageQuery = null;
    if (path === '/usage') {
      try { usageQuery = parseUsageQuery(url.searchParams, clock()); } catch (e) { return fail(res, 400, 'VALIDATION', e instanceof UsageQueryError ? e.message : 'Invalid query.'); }
      route = (r) => usageReport(r, usageQuery, env, usageQuery.scope === 'all' ? usageSources(r) : null);
    }
    if (path === '/providers/settings') {
      if ([...url.searchParams.keys()].length) return fail(res, 400, 'VALIDATION', 'This endpoint takes no query parameters.');
      route = (r) => providerSettingsView(r, { writable: web ? web.providerWritable(r) : { ok: false, reason: 'The web layer is disabled on this server.' } });
    }
    if (path === '/settings') {
      if ([...url.searchParams.keys()].length) return fail(res, 400, 'VALIDATION', 'This endpoint takes no query parameters.');
      route = (r) => runtimeSettingsView(r, { writable: web ? web.settingsWritable(r) : { ok: false, reason: 'The web layer is disabled on this server.' } });
    }
    if (taskPath) {
      if (taskPath[1] === 'graph' && !taskPath[2]) {
        let gq; try { gq = parseGraphQuery(url.searchParams); } catch (e) { return fail(res, 400, 'VALIDATION', e.message); }
        route = (rt) => taskGraph(rt.tasks.list(), gq);
      } else {
        let id = null; try { id = decodeURIComponent(taskPath[1]); } catch { /* invalid escape */ }
        if (!id || !TASK_ID.test(id)) return fail(res, 400, 'VALIDATION', 'Invalid task id.');
        if (taskPath[2]) list = taskHistorySpec(id);
        else route = (rt) => taskDetail(rt, id);
      }
    }
    // A recorded publication export of a deliverable version, served as a file to save (not shown).
    const exp = /^\/deliverables\/([^/]+)\/versions\/([^/]+)\/exports\/([^/]+)$/.exec(path);
    let download = null;
    if (exp) {
      let id = null; let name = null; try { id = decodeURIComponent(exp[1]); name = decodeURIComponent(exp[3]); } catch { /* invalid escape */ }
      if (!id || !DELIVERABLE_ID.test(id)) return fail(res, 400, 'VALIDATION', 'Invalid deliverable id.');
      if (!/^[1-9][0-9]{0,5}$/.test(exp[2])) return fail(res, 400, 'VALIDATION', 'Invalid version number.');
      if (!name || !EXPORT_NAME.test(name)) return fail(res, 400, 'VALIDATION', 'Invalid export name.');
      if ([...url.searchParams.keys()].length) return fail(res, 400, 'VALIDATION', 'This endpoint takes no query parameters.');
      const version = Number(exp[2]);
      download = (rt) => deliverableExport(rt, id, version, name);
      route = download;
    }
    // Control center read models. Ids are validated (after one URL decoding) before anything is read.
    const ctl = taskPath || exp ? null : /^\/(workflows|missions|deliverables|executions)\/([^/]+)(?:\/(definition|log|versions)(?:\/([^/]+)\/(content))?)?$/.exec(path);
    let logQuery = null;
    if (ctl) {
      const [, kind, rawId, sub, rawVersion, content] = ctl;
      let id = null; try { id = decodeURIComponent(rawId); } catch { /* invalid escape */ }
      if (kind === 'workflows' && sub === 'definition' && !content) {
        if (!id || !WORKFLOW_ID.test(id)) return fail(res, 400, 'VALIDATION', 'Invalid workflow id.');
        route = (rt) => workflowDefinition(rt, id);
      } else if (kind === 'missions' && sub === 'log' && !content) {
        if (!id || !MISSION_ID.test(id)) return fail(res, 400, 'VALIDATION', 'Invalid mission id.');
        try { logQuery = parseLogQuery(url.searchParams); } catch (e) { return fail(res, 400, 'VALIDATION', e instanceof PagingError ? e.message : 'Invalid query.'); }
        route = (rt) => missionLog(rt, id, logQuery, codec, env);
      } else if (kind === 'missions' && !sub) {
        if (!id || !MISSION_ID.test(id)) return fail(res, 400, 'VALIDATION', 'Invalid mission id.');
        route = (rt) => missionDetail(rt, id);
      } else if (kind === 'executions' && !sub) {
        if (!id || !EXECUTION_ID.test(id)) return fail(res, 400, 'VALIDATION', 'Invalid execution id.');
        route = (rt) => { const r = rt.state.get('executions', id); if (!r) throw new NotFoundError('Execution not found.'); return executionView(r, { held: rt.executionHeld ?? (() => false) }); };
      } else if (kind === 'deliverables' && !sub) {
        if (!id || !DELIVERABLE_ID.test(id)) return fail(res, 400, 'VALIDATION', 'Invalid deliverable id.');
        route = (rt) => deliverableDetail(rt, id);
      } else if (kind === 'deliverables' && sub === 'versions' && content) {
        if (!id || !DELIVERABLE_ID.test(id)) return fail(res, 400, 'VALIDATION', 'Invalid deliverable id.');
        if (!/^[1-9][0-9]{0,5}$/.test(rawVersion)) return fail(res, 400, 'VALIDATION', 'Invalid version number.');
        const version = Number(rawVersion);
        route = (rt) => deliverableContent(rt, id, version, env);
      } else return fail(res, 404, 'NOT_FOUND', 'Unknown endpoint.');
      if (!logQuery && [...url.searchParams.keys()].length) return fail(res, 400, 'VALIDATION', 'This endpoint takes no query parameters.');
    }
    if (!list && !route) return fail(res, 404, 'NOT_FOUND', 'Unknown endpoint.');
    let query = null;
    if (list) {
      // Validated before any state is read. Error messages are fixed strings: the request is never echoed.
      try { query = parseListQuery(list, url.searchParams); } catch (e) { return fail(res, 400, 'VALIDATION', e instanceof PagingError ? e.message : 'Invalid query.'); }
    }
    if (inFlight >= LIMITS.maxInFlight) return fail(res, 503, 'BUSY', 'Too many concurrent requests.', { 'Retry-After': '1' });
    inFlight++;
    try {
      const rt = createRuntime(projectRoot, { env, overrides });
      // A signed-in person looking at another project: its autopilot runs from now on.
      if (session) web?.openProject(projectRoot);
      rt.knownProjects = () => knownProjects(served, env);
      rt.projectRow = projectRow;
      rt.openProject = (r) => createRuntime(r, { env, overrides });
      rt.executionHeld = (id) => web?.executionHeld(id) ?? false;
      rt.workflowChain = (id) => web?.chainOf(id) ?? null;
      if (path === '/runtime/status') route = (r) => status(r, web?.capabilities() ?? { ...CAPABILITIES, events: false, approvalDecisions: false, missions: false, webAuth: false, providerConfig: false, projectSettings: false, taskRuns: false, executionCancel: false, workflowRuns: false, deliverableExport: false, deliverableApproval: false, securitySelfTest: false });
      if (path === '/security/report') route = (r) => securityReport(r, web);
      if (usageQuery) return send(res, 200, route(rt));
      if (download) return sendFile(res, download(rt));
      // Untrusted workspace content is returned as data; values that look like secrets are redacted as the CLI does.
      if (logQuery) {
        let body;
        try { body = route(rt); } catch (e) { if (e instanceof PagingError) return fail(res, 400, 'VALIDATION', e.message); throw e; }
        // The cursor is built by the server and kept out of the redaction, like list page blocks.
        return send(res, 200, { ...redact({ missionId: body.missionId, lines: body.lines, truncated: body.truncated }, { env }), nextCursor: body.nextCursor });
      }
      if (!list) return send(res, 200, redact(route(rt), { env }));
      let body;
      try { body = pageOf(list, list.load(rt, query), query, codec); } catch (e) { if (e instanceof PagingError) return fail(res, 400, 'VALIDATION', e.message); throw e; }
      // Items are redacted; the page block is built by the server (counts and an opaque cursor), so
      // the cursor is never mangled by the redaction patterns.
      return send(res, 200, { items: redact(body.items, { env }), page: body.page });
    } catch (e) {
      if (e instanceof NotFoundError) return fail(res, 404, 'NOT_FOUND', e.message);
      if (e?.code === 'UNSUPPORTED_MEDIA_TYPE') return fail(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'The content is not text.');
      log(`request ${taskPath ? '/tasks/{id}' : exp ? '/deliverables/{id}/versions/{n}/exports/{name}' : ctl ? `/${ctl[1]}/{id}` : path} failed: ${e?.code ?? 'ERROR'}`);
      return fail(res, 500, e?.code && /^[A-Z_]+$/.test(e.code) ? e.code : 'ERROR', safeMessage(e, env));
    } finally { inFlight--; }
  }

  // Slow clients are cut off quickly (audit A48-02): timeouts are checked every 500 ms instead of
  // Node's default 30 s, and an idle socket is destroyed after 5 s, so a slowloris cannot hold
  // every connection slot for long.
  const server = createServer({ maxHeaderSize: LIMITS.maxHeaderBytes, requestTimeout: LIMITS.requestTimeoutMs, headersTimeout: LIMITS.headersTimeoutMs, keepAliveTimeout: LIMITS.keepAliveTimeoutMs, connectionsCheckingInterval: LIMITS.connectionsCheckMs }, (req, res) => {
    req.on('error', () => {});
    // Read endpoints never read a body (a request carrying one is refused and the connection closed);
    // only the web write routes read a bounded JSON body.
    try { handle(req, res); } catch { if (!res.headersSent) fail(res, 500, 'ERROR', 'Internal error.'); else res.destroy(); }
  });
  server.kelvyronWeb = web;
  server.on('close', () => web?.close());
  // Connection slots (audit A49-02): past maxConnections, a new connection evicts the oldest one
  // that has not presented the token, instead of being refused. A local client without the token
  // can no longer lock out the token holder by keeping every slot busy; the hard cap only bounds
  // file descriptors.
  server.maxConnections = LIMITS.hardMaxConnections;
  server.on('connection', (socket) => {
    socket.setTimeout(LIMITS.idleSocketMs, () => socket.destroy());
    sockets.set(socket, { authed: false });
    socket.on('close', () => sockets.delete(socket));
    if (sockets.size <= LIMITS.maxConnections) return;
    for (const [s, m] of sockets) if (!m.authed && s !== socket) { s.destroy(); sockets.delete(s); return; }
    socket.destroy();
  });
  server.maxRequestsPerSocket = LIMITS.maxRequestsPerSocket;
  // A client error (bad request, header timeout, oversized headers) is answered, then the socket is
  // destroyed: end() alone waits for the client to close its side, which a slowloris never does, so
  // the connection slot used to stay taken forever (audit A48-02).
  // Headers over the limit get 431 and say why: in a browser it is nearly always the cookies of
  // other local apps (localhost shares one cookie jar across ports).
  server.on('clientError', (e, socket) => {
    const answer = e?.code === 'HPE_HEADER_OVERFLOW' ? HEADERS_TOO_LARGE : BAD_REQUEST;
    try { if (socket.writable) socket.end(answer); } catch { /* destroyed below */ }
    setTimeout(() => socket.destroy(), 100).unref();
  });
  return server;
}

// Starts the server, on a loopback address only (audit A48-07: there is no remote mode; the API
// is plain HTTP with a bearer token and is meant for this machine). The token file is written
// only once the port is bound (A48-06: a failed start leaves no token behind).
export async function startApiServer({ root, env = process.env, host = '127.0.0.1', port = DEFAULT_PORT, overrides, log = () => {}, web, uiDir = defaultUiDir() } = {}) {
  if (!isLoopbackAddress(host)) throw Object.assign(new Error(`refusing to bind to non-loopback address ${host}; the API is local only`), { code: 'USAGE' });
  const token = randomBytes(32).toString('base64url');
  const server = createApiServer({ root, env, token, allowedHosts: [], overrides, log, web, uiDir });
  await new Promise((ok, ko) => { server.once('error', ko); server.listen(port, host, () => { server.off('error', ko); ok(); }); });
  server.kelvyronWeb?.setPort(server.address().port);
  let file;
  try { ({ file } = createToken(env, token)); } catch (e) { server.close(); throw e; }
  const close = () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections?.(); try { unlinkSync(file); } catch { /* gone */ } });
  return { server, port: server.address().port, host, tokenFile: file, token, close, uiDir: uiDir ?? null };
}

// ---------------------------------------------------------------- built web UI

const UI_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
// Same policy as the page's meta CSP, plus framing and form restrictions only a header can carry.
export const UI_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const UI_MAX_BYTES = 8 * 1024 * 1024;

export function defaultUiDir() {
  const dir = new URL('../../frontend/dist/', import.meta.url).pathname;
  try { return lstatSync(join(dir, 'index.html')).isFile() ? dir : null; } catch { return null; }
}

// Serves files from the built frontend, confined to its directory (no links out, no dot files),
// with a strict CSP; unknown paths without an extension get index.html (client-side routes).
function createStaticUi(dir) {
  let base;
  try { base = realpathSync(dir); } catch { return null; }
  const read = (file) => {
    let fd;
    try { fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW); } catch { return null; }
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > UI_MAX_BYTES) return null;
      const buf = Buffer.alloc(st.size); let n = 0;
      while (n < st.size) { const r = readSync(fd, buf, n, st.size - n, n); if (r === 0) break; n += r; }
      return buf.subarray(0, n);
    } catch { return null; } finally { closeSync(fd); }
  };
  const resolve = (rel) => {
    if (!/^[A-Za-z0-9._\/-]{0,300}$/.test(rel) || rel.split('/').some((p) => p.startsWith('.'))) return null;
    let real; try { real = realpathSync(join(base, rel)); } catch { return null; }
    return real === base || real.startsWith(base + sep) ? real : null;
  };
  return (req, res, pathname) => {
    let rel; try { rel = decodeURIComponent(pathname).replace(/^\/+/, ''); } catch { rel = null; }
    let file = rel === null ? null : rel === '' ? resolve('index.html') : resolve(rel);
    let type = file ? UI_TYPES[extname(file).toLowerCase()] : null;
    if ((!file || !type) && rel !== null && !extname(rel)) { file = resolve('index.html'); type = UI_TYPES['.html']; }
    const body = file && type ? read(file) : null;
    if (!body) {
      const msg = JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } });
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Length': Buffer.byteLength(msg), Connection: 'close' });
      return res.end(req.method === 'HEAD' ? undefined : msg);
    }
    const html = type.startsWith('text/html');
    res.writeHead(200, {
      ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Length': body.length, 'Content-Security-Policy': UI_CSP,
      'Cache-Control': html ? 'no-store' : /\/assets\//.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache',
      'Cross-Origin-Resource-Policy': 'same-origin', Connection: 'close',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}
