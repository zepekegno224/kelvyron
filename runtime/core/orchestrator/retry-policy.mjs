// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Automatic retries and attention (docs/autopilot.md, "Errors, retries and what waits for you").
//
// A task of a run on autopilot that failed for a passing reason (the provider was rate limited,
// timed out or unavailable, or the network was lost) is put back to READY by the supervisor after a
// growing delay, up to autopilot.retry.maxAuto times and within the task's own retry budget. Tasks
// that change nothing (AI tasks, or a read-only agent mission instead, and code reviews) are started
// again. An agent task that writes is never started again on top of what it may have changed: its
// agent session is continued, and what it changed before stays checked against its scope (without
// a session, it is started again only when it changed nothing). An output the model could not get
// right, a failed validation, a change that needs a review or an exhausted budget waits for a
// person. A retried read-only mission avoids the agent provider that just failed when another one
// can run it.
//
// attentionItems lists what waits for a person besides the approvals (failed tasks, human
// reviews, paused autopilots, stalled executions, old approvals) and the retries scheduled.
import { now } from '../util/ids.mjs';
import { autopilotOf } from './autopilot.mjs';
import { timeoutExtension } from '../config/config.mjs';

export const TRANSIENT_CLASSES = Object.freeze(['RATE_LIMIT', 'TIMEOUT', 'UNAVAILABLE', 'PROVIDER_ERROR', 'NETWORK']);
const TRANSIENT = new Set(TRANSIENT_CLASSES);
const num = (v, d, min, max) => (Number.isFinite(v) && v >= min && v <= max ? v : d);

export function retryConfig(rt) {
  const a = rt.config.autopilot ?? {};
  const c = a.retry ?? {};
  return {
    enabled: c.enabled !== false,
    resumeWrites: c.resumeWrites !== false,
    maxAuto: num(c.maxAuto, 2, 0, 10),
    baseDelayMs: num(c.baseDelayMs, 60000, 0, 86400000),
    maxDelayMs: num(c.maxDelayMs, 900000, 0, 86400000),
    stallGraceMs: num(a.stallGraceMs, 300000, 0, 86400000),
    staleApprovalHours: num(a.staleApprovalHours, 24, 1, 8760),
  };
}

/** Why a FAILED task failed: { errorClass, transient, provider }. */
export function failureOf(task) {
  const r = task.result ?? {};
  if (task.validation?.status === 'FAIL') return { errorClass: 'VALIDATION', transient: false, provider: null };
  if (r.cancelled) return { errorClass: 'CANCELLED', transient: false, provider: null };
  const attempts = Array.isArray(r.details?.attempts) ? r.details.attempts : null;
  if (attempts?.length) {
    const kinds = attempts.map((a) => /^error:([A-Z_]+)$/.exec(String(a?.outcome ?? ''))?.[1] ?? (a?.outcome === 'invalid-output' ? 'INVALID_OUTPUT' : 'UNKNOWN'));
    return { errorClass: kinds.at(-1), transient: kinds.every((k) => TRANSIENT.has(k)), provider: typeof attempts.at(-1)?.provider === 'string' ? attempts.at(-1).provider : null };
  }
  const cls = typeof r.errorClass === 'string' ? r.errorClass : null;
  return { errorClass: cls ?? 'UNKNOWN', transient: Boolean(cls && TRANSIENT.has(cls)), provider: typeof r.provider?.provider === 'string' ? r.provider.provider : null };
}

/** Tasks that change nothing: retrying them cannot repeat a change. */
export function changesNothing(rt, task) {
  const ex = rt.orchestrator.executorFor(task);
  return ex === 'ai' || (ex === 'agent' && (task.type === 'code-review' || task.executionPolicy?.readOnly === true));
}

const failedAt = (task) => [...(task.history ?? [])].reverse().find((h) => h.to === 'FAILED')?.at ?? task.updatedAt ?? null;
// A network takes longer to come back than a busy provider: 1 then 5 minutes by default.
const delayFor = (cfg, count, errorClass) => Math.min(cfg.maxDelayMs, cfg.baseDelayMs * (errorClass === 'NETWORK' ? 5 : 2) ** count);

/** How to retry a task that writes: { resume: mission id or null (start again) }, or { reason }. */
function writingRetry(rt, task, cfg) {
  const waits = { reason: 'it may have changed files' };
  if (!cfg.resumeWrites || rt.orchestrator.executorFor(task) !== 'agent') return waits;
  const mission = task.result?.missionId ? rt.state.get('missions', task.result.missionId) : null;
  const v = mission?.verification;
  if (!v || !Array.isArray(v.observedChanges)) return waits;
  if (v.sensitiveConfigChanges?.length || v.outOfScope?.length) return { reason: 'it changed files that need your review' };
  if (mission.resumable && mission.sessionId) return { resume: mission.id };
  return v.observedChanges.length ? { reason: 'it changed files and its agent session cannot be continued' } : { resume: null };
}

/**
 * The automatic retry of a FAILED task: { eligible, reason, failure, count, nextAt }. reason says
 * why it is not retried automatically (shown to the person).
 */
export function retryPlan(rt, task, cfg = retryConfig(rt)) {
  const failure = failureOf(task);
  const count = task.autoRetry?.count ?? 0;
  const no = (reason) => ({ eligible: false, reason, failure, count, nextAt: null });
  if (task.status !== 'FAILED') return no('not failed');
  if (!cfg.enabled) return no('automatic retries are off (autopilot.retry.enabled)');
  if (!failure.transient) return no(failure.errorClass === 'VALIDATION' ? 'its validation failed' : failure.errorClass === 'INVALID_OUTPUT' ? 'the model did not produce a valid output' : `the error (${failure.errorClass}) is not a passing one`);
  const writing = changesNothing(rt, task) ? { resume: null } : writingRetry(rt, task, cfg);
  if (writing.reason) return no(writing.reason);
  if (task.attempts > task.retryPolicy.maxRetries) return no(`its retry budget (${task.retryPolicy.maxRetries}) is used`);
  if (count >= cfg.maxAuto) return no(`${count} automatic ${count === 1 ? 'retry' : 'retries'} already made`);
  const at = failedAt(task);
  const base = at ? Date.parse(at) : Date.now();
  return { eligible: true, reason: null, failure, count, resume: writing.resume, nextAt: new Date(base + delayFor(cfg, count, failure.errorClass)).toISOString() };
}

/**
 * One supervisor pass over a run: schedules the retries of new transient failures (audited
 * task.retry.scheduled) and puts back to READY those that are due (task.retry.auto). Returns the
 * ids put back to READY.
 */
export function applyRetries(rt, runId, { actor = 'autopilot', clock = () => Date.now() } = {}) {
  const cfg = retryConfig(rt);
  const retried = [];
  for (const task of rt.tasks.list({ workflowRunId: runId, status: 'FAILED' })) {
    const plan = retryPlan(rt, task, cfg);
    if (!plan.eligible) continue;
    const at = failedAt(task);
    if (task.autoRetry?.failedAt !== at) {
      rt.state.update('tasks', task.id, (t) => { t.autoRetry = { ...(t.autoRetry ?? {}), count: plan.count, failedAt: at, nextAt: plan.nextAt, errorClass: plan.failure.errorClass, provider: plan.failure.provider }; return t; });
      rt.audit.record('task.retry.scheduled', { taskId: task.id, runId, errorClass: plan.failure.errorClass, at: plan.nextAt, retry: plan.count + 1, of: cfg.maxAuto }, actor);
    }
    if (Date.parse(plan.nextAt) > clock()) continue;
    const reason = `automatic retry ${plan.count + 1} of ${cfg.maxAuto} after a passing error (${plan.failure.errorClass})${plan.resume ? ', continuing the agent session' : ''}`;
    try {
      rt.tasks.transition(task.id, 'READY', { by: actor, reason, patch: { autoRetry: { count: plan.count + 1, failedAt: at, nextAt: null, errorClass: plan.failure.errorClass, retriedAt: now(), avoidProvider: plan.failure.provider, ...(plan.resume ? { resumeMissionId: plan.resume } : {}) } } });
    } catch { continue; /* changed meanwhile (retried by a person, budget) */ }
    rt.audit.record('task.retry.auto', { taskId: task.id, runId, errorClass: plan.failure.errorClass, retry: plan.count + 1, of: cfg.maxAuto, avoidProvider: plan.failure.provider, ...(plan.resume ? { resumes: plan.resume } : {}) }, actor);
    retried.push(task.id);
  }
  return retried;
}

/** When a retry is due: what was scheduled for this failure, else what the plan says. */
const dueAt = (task, plan) => (task.autoRetry?.failedAt === failedAt(task) ? task.autoRetry.nextAt ?? plan.nextAt : plan.nextAt);

/**
 * The retries a run waits for: its failed tasks KELVYRON will try again by itself, as
 * { taskId, retry, of, at, errorClass }. None without the autopilot, which applies them.
 */
export function pendingRetries(rt, run, tasks) {
  const failed = tasks.filter((t) => t.status === 'FAILED');
  if (!failed.length || !autopilotOf(run)?.enabled) return [];
  const cfg = retryConfig(rt);
  return failed.flatMap((t) => {
    const plan = retryPlan(rt, t, cfg);
    return plan.eligible ? [{ taskId: t.id, retry: plan.count + 1, of: cfg.maxAuto, at: dueAt(t, plan), errorClass: plan.failure.errorClass }] : [];
  });
}

const cut = (s, n = 300) => (typeof s === 'string' ? s.slice(0, n) : null);
const lastReason = (task) => cut([...(task.history ?? [])].reverse().find((h) => h.reason)?.reason ?? null);

/**
 * What waits for a person besides pending approvals, and what KELVYRON will do by itself. Items:
 * { kind, needsYou, runId, taskId, title, reason, since, until, command }. Kinds: failed, review,
 * paused, stalled, stale-approval (need a person); retry-scheduled (informational).
 */
export function attentionItems(rt, { clock = () => Date.now(), tasks = rt.tasks.list(), runs = rt.workflows.runs(), approvals = rt.approvals.list() } = {}) {
  const cfg = retryConfig(rt);
  const nowMs = clock();
  const items = [];
  const runOn = new Map(runs.map((r) => [r.id, autopilotOf(r)]));
  for (const t of tasks) {
    const base = { runId: t.workflowRunId ?? null, taskId: t.id, title: cut(t.title, 200) };
    if (t.status === 'FAILED') {
      const plan = retryPlan(rt, t, cfg);
      const onAutopilot = Boolean(t.workflowRunId && runOn.get(t.workflowRunId)?.enabled);
      if (plan.eligible && onAutopilot) {
        items.push({ ...base, kind: 'retry-scheduled', needsYou: false, reason: `Failed with a passing error (${plan.failure.errorClass}); retried by itself (retry ${plan.count + 1} of ${cfg.maxAuto}).`, since: failedAt(t), until: dueAt(t, plan), command: `kelvyron task retry ${t.id}` });
      } else {
        const why = plan.eligible ? 'its run is not on autopilot' : plan.reason;
        items.push({ ...base, kind: 'failed', needsYou: true, reason: `Failed: ${lastReason(t) ?? plan.failure.errorClass}. Not retried automatically: ${why}.`.slice(0, 600), since: failedAt(t), until: null,
          command: t.attempts > t.retryPolicy.maxRetries ? `kelvyron task show ${t.id}` : `kelvyron task retry ${t.id}` });
      }
    } else if (t.status === 'BLOCKED' && t.intervention?.kind === 'question' && t.question && !t.question.answeredAt) {
      items.push({ ...base, kind: 'question', needsYou: true, reason: `An agent asks: ${cut(t.question.text, 500)}`, since: t.question.askedAt ?? null, until: null, command: `kelvyron task answer ${t.id} --text ANSWER${t.question.filesNeeded?.length ? ' [--allow-files]' : ''}` });
    } else if (t.status === 'REVIEW') {
      items.push({ ...base, kind: 'review', needsYou: true, reason: 'Waiting for a human review of its result.', since: t.updatedAt ?? null, until: null, command: `kelvyron task review ${t.id} --accept|--reject` });
    } else if (t.status === 'RUNNING' && t.lease?.at) {
      const limit = (t.timeoutMs ?? 600000) * timeoutExtension(rt.config) + cfg.stallGraceMs;
      const ran = nowMs - Date.parse(t.lease.at);
      if (Number.isFinite(ran) && ran > limit) items.push({ ...base, kind: 'stalled', needsYou: true, reason: `Running for ${Math.round(ran / 60000)} min, beyond its ${Math.round((t.timeoutMs ?? 600000) / 60000)} min limit: the execution may be stuck.`, since: t.lease.at, until: null, command: `kelvyron task show ${t.id}` });
    }
  }
  for (const r of runs) {
    const ap = runOn.get(r.id);
    if (ap && !ap.enabled && ap.pausedReason && !['COMPLETED', 'CANCELLED'].includes(r.status)) {
      items.push({ kind: 'paused', needsYou: true, runId: r.id, taskId: null, title: cut(r.objective, 200), reason: `Autopilot paused: ${cut(ap.pausedReason, 400)}`, since: ap.pausedAt ?? null, until: null, command: `kelvyron autopilot on ${r.id}` });
    }
  }
  const staleMs = cfg.staleApprovalHours * 3600000;
  for (const a of approvals) {
    if (a.status !== 'PENDING' || !a.requestedAt) continue;
    const age = nowMs - Date.parse(a.requestedAt);
    if (age > staleMs) items.push({ kind: 'stale-approval', needsYou: true, runId: /^gate:(run-[\w-]+):/.exec(a.target ?? '')?.[1] ?? null, taskId: null, title: cut(a.scope ?? a.action, 200), reason: `Approval ${a.id} has waited ${Math.floor(age / 3600000)} h for a decision.`, since: a.requestedAt, until: null, command: `kelvyron approval grant ${a.id}` });
  }
  const order = { stalled: 0, question: 1, failed: 2, paused: 3, 'stale-approval': 4, review: 5, 'retry-scheduled': 6 };
  return items.sort((x, y) => order[x.kind] - order[y.kind] || String(y.since ?? '').localeCompare(String(x.since ?? '')));
}
