// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Execution records of task runs that are not agent missions (cycle 2.17): tasks executed by the AI
// provider layer, and analysis tasks executed as a read-only agent mission instead. One record per
// run (the task's execution id), in the "executions" collection, with the executor chosen and why,
// every attempt (provider, model, role, status, timings, error class and a short redacted error)
// and the final status. Each change is also audited (task.execution.*), which feeds the live event
// stream of the web UI.
//
// Cancellation: the process that runs the execution holds an AbortController for it. cancel()
// aborts it (the HTTP request of the provider, or the agent process tree of the mission) and records
// who asked. A run started by another process cannot be cancelled from here (the controller is not
// shared across processes); the record says so.
import { BootstrapError } from '../util/errors.mjs';
import { newId, now } from '../util/ids.mjs';
import { terminalText } from '../util/terminal.mjs';
import { redactString } from '../../security/secret-redaction.mjs';

export const EXECUTION_STATUSES = Object.freeze(['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'BLOCKED', 'INTERRUPTED']);
export const ATTEMPT_STATUSES = Object.freeze(['running', 'succeeded', 'invalid-output', 'failed', 'cancelled']);
export const EXECUTION_LIMITS = Object.freeze({ maxAttempts: 50, errorChars: 300, reasonChars: 400, maxIssues: 3, issueChars: 200 });
export const EXECUTION_ID = /^exe-[A-Za-z0-9-]{1,80}$/;

/** Short, single-line, redacted, terminal-safe text (errors and reasons may quote provider output). */
export function shortText(s, env, max = EXECUTION_LIMITS.errorChars) {
  if (s === null || s === undefined || s === '') return null;
  return terminalText(redactString(String(s), { env })).replace(/\s+/g, ' ').trim().slice(0, max) || null;
}

// invalid-output: the model answered, but not with the required structured output (schema or
// evidence rules failed, or no parsable JSON).
const attemptStatus = (outcome) => (outcome === 'success' ? 'succeeded' : outcome === 'invalid-output' || outcome === 'error:INVALID_OUTPUT' ? 'invalid-output' : outcome === 'error:CANCELLED' ? 'cancelled' : 'failed');
const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

export class ExecutionTracker {
  constructor({ state, audit, env = process.env }) {
    this.state = state; this.audit = audit; this.env = env;
    this.controllers = new Map();
  }

  record(type, rec, data, actor) {
    try { this.audit?.record(type, { executionId: rec.id, taskId: rec.taskId, ...data }, actor); } catch { /* auditing never breaks execution */ }
  }
  update(id, fn) {
    try { return this.state.update('executions', id, (r) => { fn(r); r.updatedAt = now(); return r; }); } catch { return null; }
  }

  /** Opens the record of a run and returns the signal the run must use (aborted by cancel()). */
  start({ id = newId('exe'), task, actor = 'orchestrator', signal } = {}) {
    const ac = new AbortController();
    const onAbort = () => ac.abort(new Error('cancelled'));
    if (signal?.aborted) ac.abort(new Error('cancelled'));
    else signal?.addEventListener?.('abort', onAbort, { once: true });
    const ts = now();
    const rec = {
      id, taskId: task.id, taskTitle: String(task.title ?? '').slice(0, 200), taskType: String(task.type ?? ''), executor: 'ai',
      status: 'RUNNING', actor: String(actor).slice(0, 120), ownerPid: process.pid, startedAt: ts, updatedAt: ts, finishedAt: null,
      selection: null, maxAttempts: null, current: null, attempts: [], missionId: null, cancelRequested: null,
      errorClass: null, error: null, taskOutcome: null, approvalId: null,
    };
    this.state.put('executions', rec);
    this.controllers.set(id, { ac, cleanup: () => signal?.removeEventListener?.('abort', onAbort) });
    this.record('task.execution.started', rec, { status: 'RUNNING' }, actor);
    return { id, signal: ac.signal };
  }

  /** Executor chosen for the run (AI provider layer or a read-only agent mission) and why. */
  select(id, plan, actor) {
    const selection = {
      executor: plan.executor === 'agent' ? 'agent' : plan.executor === 'blocked' ? 'none' : 'ai',
      provider: plan.provider ?? null, mode: plan.mode ?? null, reason: shortText(plan.reason, this.env, EXECUTION_LIMITS.reasonChars),
      keyedProviders: (plan.keyedProviders ?? []).slice(0, 10), localProviders: (plan.localProviders ?? []).slice(0, 10),
      agentUnavailable: shortText(plan.agentUnavailable, this.env, EXECUTION_LIMITS.reasonChars),
    };
    const rec = this.update(id, (r) => { r.selection = selection; r.executor = selection.executor === 'agent' ? 'agent' : 'ai'; });
    if (rec) this.record('task.execution.selected', rec, { executor: selection.executor, provider: selection.provider, mode: selection.mode, reason: selection.reason }, actor);
  }

  /** Attempt progress from AIService.invoke (onAttempt) or from an agent-backed run. */
  attempt(id, ev, actor) {
    if (ev.phase === 'start') {
      const entry = { attempt: ev.attempt, provider: ev.provider, model: ev.model ?? null, role: ev.role ?? 'primary', status: 'running', startedAt: now(), finishedAt: null, durationMs: null, errorClass: null, error: null, issues: [] };
      const rec = this.update(id, (r) => {
        r.maxAttempts = ev.maxAttempts ?? r.maxAttempts;
        r.current = { attempt: entry.attempt, provider: entry.provider, model: entry.model, role: entry.role, startedAt: entry.startedAt };
        if (r.attempts.length < EXECUTION_LIMITS.maxAttempts) r.attempts.push(entry);
      });
      if (rec) this.record('task.execution.attempt', rec, { provider: entry.provider, model: entry.model, attempt: entry.attempt, maxAttempts: rec.maxAttempts, role: entry.role, status: 'running' }, actor);
      return;
    }
    const status = ev.status ?? attemptStatus(ev.outcome);
    const errorClass = status === 'succeeded' ? null : (ev.errorKind ?? (status === 'invalid-output' ? 'INVALID_OUTPUT' : status === 'cancelled' ? 'CANCELLED' : 'UNKNOWN'));
    const error = status === 'succeeded' ? null : shortText(ev.error ?? (ev.issues?.length ? `output rejected: ${ev.issues.slice(0, EXECUTION_LIMITS.maxIssues).join('; ')}` : null), this.env);
    const rec = this.update(id, (r) => {
      const a = [...r.attempts].reverse().find((x) => x.attempt === ev.attempt && x.status === 'running');
      if (a) {
        a.status = status; a.finishedAt = now(); a.durationMs = Number.isFinite(ev.durationMs) ? ev.durationMs : Date.parse(a.finishedAt) - Date.parse(a.startedAt);
        a.errorClass = errorClass; a.error = error;
        a.issues = (ev.issues ?? []).slice(0, EXECUTION_LIMITS.maxIssues).map((x) => shortText(x, this.env, EXECUTION_LIMITS.issueChars)).filter(Boolean);
      }
      r.current = null;
    });
    if (rec) this.record('task.execution.attempt', rec, { provider: ev.provider, model: ev.model ?? null, attempt: ev.attempt, maxAttempts: rec.maxAttempts, role: ev.role ?? 'primary', status, errorClass, durationMs: ev.durationMs ?? null }, actor);
  }

  /** Links the read-only agent mission of an agent-backed run. */
  linkMission(id, missionId, actor) {
    const rec = this.update(id, (r) => { r.missionId = missionId; });
    if (rec) this.record('task.execution.selected', rec, { executor: 'agent', missionId, provider: rec.selection?.provider ?? null, mode: rec.selection?.mode ?? null }, actor);
  }

  /** Closes the record. status: SUCCEEDED | FAILED | CANCELLED | BLOCKED. */
  finish(id, { status, errorClass = null, error = null, taskOutcome = null, approvalId = null } = {}, actor) {
    const c = this.controllers.get(id);
    this.controllers.delete(id);
    try { c?.cleanup(); } catch { /* listener already gone */ }
    const rec = this.update(id, (r) => {
      if (r.status !== 'RUNNING') return;
      r.status = EXECUTION_STATUSES.includes(status) ? status : 'FAILED';
      r.finishedAt = now(); r.current = null;
      r.errorClass = r.status === 'SUCCEEDED' ? null : errorClass ?? r.attempts.at(-1)?.errorClass ?? null;
      r.error = r.status === 'SUCCEEDED' ? null : shortText(error, this.env) ?? r.attempts.at(-1)?.error ?? null;
      r.taskOutcome = taskOutcome; r.approvalId = approvalId;
      for (const a of r.attempts) if (a.status === 'running') { a.status = r.status === 'CANCELLED' ? 'cancelled' : 'failed'; a.finishedAt = r.finishedAt; a.durationMs = Date.parse(a.finishedAt) - Date.parse(a.startedAt); a.errorClass ??= r.status === 'CANCELLED' ? 'CANCELLED' : r.errorClass; }
    });
    if (rec) this.record('task.execution.finished', rec, { status: rec.status, errorClass: rec.errorClass, attempts: rec.attempts.length, executor: rec.executor, ...(rec.approvalId ? { approvalId: rec.approvalId } : {}) }, actor);
    return rec;
  }

  /** True when this process runs the execution and can cancel it. */
  holds(id) { return this.controllers.has(id); }

  cancel(id, by = 'human') {
    const rec = this.state.get('executions', id);
    if (!rec) throw new BootstrapError('NOT_FOUND', `Execution ${id} not found`);
    if (rec.status !== 'RUNNING') throw new BootstrapError('CONFLICT', `Execution ${id} is ${rec.status}; only a running execution can be cancelled`);
    const c = this.controllers.get(id);
    if (!c) throw new BootstrapError('CONFLICT', `Execution ${id} runs in another process (pid ${rec.ownerPid}); cancel it there`);
    const at = now();
    this.update(id, (r) => { r.cancelRequested = { by: String(by).slice(0, 120), at }; });
    this.record('task.execution.cancelled', rec, { by: String(by).slice(0, 120) }, by);
    c.ac.abort(new Error('cancelled'));
    return this.state.get('executions', id);
  }

  get(id) { return this.state.get('executions', id); }
  list(filter = {}) {
    return this.state.list('executions', (r) => (!filter.taskId || r.taskId === filter.taskId) && (!filter.status || [].concat(filter.status).includes(r.status)))
      .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  }
}

const iso = (v) => (typeof v === 'string' && v ? v.slice(0, 40) : null);
const s = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : null);
const n = (v) => (Number.isFinite(v) ? v : null);

/**
 * Whitelisted read model of an execution record. A RUNNING record whose process is gone is reported
 * INTERRUPTED. `held(id)` tells whether the serving process can cancel it.
 */
export function executionView(r, { held = () => false } = {}) {
  const running = r.status === 'RUNNING';
  const interrupted = running && !alive(r.ownerPid) && !held(r.id);
  const status = interrupted ? 'INTERRUPTED' : EXECUTION_STATUSES.includes(r.status) ? r.status : 'FAILED';
  const sel = r.selection && typeof r.selection === 'object' ? r.selection : null;
  const attempts = (Array.isArray(r.attempts) ? r.attempts : []).slice(-EXECUTION_LIMITS.maxAttempts).map((a) => ({
    attempt: n(a.attempt), provider: s(a.provider, 80), model: s(a.model, 120), role: s(a.role, 20) ?? 'primary',
    status: ATTEMPT_STATUSES.includes(a.status) ? (interrupted && a.status === 'running' ? 'failed' : a.status) : 'failed',
    startedAt: iso(a.startedAt), finishedAt: iso(a.finishedAt), durationMs: n(a.durationMs), errorClass: s(a.errorClass, 40), error: s(a.error, EXECUTION_LIMITS.errorChars),
    issues: (Array.isArray(a.issues) ? a.issues : []).filter((x) => typeof x === 'string').slice(0, EXECUTION_LIMITS.maxIssues).map((x) => x.slice(0, EXECUTION_LIMITS.issueChars)),
  }));
  const cur = r.current && typeof r.current === 'object' && status === 'RUNNING' ? r.current : null;
  const canCancel = status === 'RUNNING' && held(r.id);
  return {
    id: r.id, taskId: s(r.taskId, 100), taskTitle: s(r.taskTitle), taskType: s(r.taskType, 40), executor: r.executor === 'agent' ? 'agent' : 'ai', status,
    startedAt: iso(r.startedAt), updatedAt: iso(r.updatedAt), finishedAt: iso(r.finishedAt), actor: s(r.actor, 120),
    selection: sel ? { executor: ['ai', 'agent', 'none'].includes(sel.executor) ? sel.executor : 'ai', provider: s(sel.provider, 80), mode: s(sel.mode, 20), reason: s(sel.reason, EXECUTION_LIMITS.reasonChars),
      keyedProviders: (Array.isArray(sel.keyedProviders) ? sel.keyedProviders : []).filter((x) => typeof x === 'string').slice(0, 10),
      localProviders: (Array.isArray(sel.localProviders) ? sel.localProviders : []).filter((x) => typeof x === 'string').slice(0, 10),
      agentUnavailable: s(sel.agentUnavailable, EXECUTION_LIMITS.reasonChars) } : null,
    maxAttempts: n(r.maxAttempts),
    current: cur ? { attempt: n(cur.attempt), provider: s(cur.provider, 80), model: s(cur.model, 120), role: s(cur.role, 20) ?? 'primary', startedAt: iso(cur.startedAt) } : null,
    attempts, missionId: s(r.missionId, 100),
    cancellable: canCancel,
    cancelUnavailableReason: status !== 'RUNNING' ? null : canCancel ? null : 'This run was started by another process (the CLI or another server): stop it there.',
    cancelRequested: r.cancelRequested && typeof r.cancelRequested === 'object' ? { by: s(r.cancelRequested.by, 120), at: iso(r.cancelRequested.at) } : null,
    errorClass: s(r.errorClass, 40), error: s(r.error, EXECUTION_LIMITS.errorChars), taskOutcome: s(r.taskOutcome, 20), approvalId: s(r.approvalId, 100),
  };
}
