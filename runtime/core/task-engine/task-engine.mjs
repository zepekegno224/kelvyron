// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Task Engine: creation, validated state transitions, dependency resolution, cycle detection,
// idempotent creation, execution claims (no duplicate execution) and bounded retries.
import { KelvyronError } from '../util/errors.mjs';
import { newId, now, idempotencyKey } from '../util/ids.mjs';
import { scorePriority, applyPriorityChange } from './prioritization.mjs';
import { ANNOTATION_LIMITS, COMMENT_KINDS, CRITERION_STATUSES, parseDueDate, cleanText, storedComments } from './task-annotations.mjs';

export const TASK_STATUS = Object.freeze(['DRAFT', 'READY', 'BLOCKED', 'RUNNING', 'REVIEW', 'COMPLETED', 'FAILED', 'CANCELLED']);
export const TRANSITIONS = Object.freeze({
  DRAFT: ['READY', 'BLOCKED', 'CANCELLED'],
  READY: ['RUNNING', 'BLOCKED', 'CANCELLED', 'DRAFT'],
  BLOCKED: ['READY', 'CANCELLED'],
  RUNNING: ['REVIEW', 'FAILED', 'CANCELLED', 'BLOCKED'],
  REVIEW: ['COMPLETED', 'FAILED', 'READY'],
  FAILED: ['READY', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
});
export const TERMINAL = new Set(['COMPLETED', 'CANCELLED']);

// Dependency path from one task to another (following dependencies), or null.
export function findPath(tasks, from, to) {
  const seen = new Set(); const stack = [[from, [from]]];
  while (stack.length) {
    const [cur, path] = stack.pop();
    if (cur === to) return path;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const d of tasks[cur]?.dependencies ?? []) stack.push([d, [...path, d]]);
  }
  return null;
}

export function detectCycle(tasks) {
  const graph = new Map(tasks.map((t) => [t.id, t.dependencies ?? []]));
  const state = new Map();
  const stack = [];
  const visit = (id) => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 1); stack.push(id);
    for (const d of graph.get(id) ?? []) { const c = visit(d); if (c) return c; }
    stack.pop(); state.set(id, 2);
    return null;
  };
  for (const id of graph.keys()) { const c = visit(id); if (c) return c; }
  return null;
}

// Topological order; tasks with equal depth are ordered by priority score (descending).
export function topoOrder(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depth = new Map();
  const d = (t) => {
    if (depth.has(t.id)) return depth.get(t.id);
    const v = Math.max(0, ...(t.dependencies ?? []).filter((x) => byId.has(x)).map((x) => d(byId.get(x)) + 1));
    depth.set(t.id, v); return v;
  };
  return [...tasks].sort((a, b) => d(a) - d(b) || b.priority.score - a.priority.score);
}

export class TaskEngine {
  constructor({ state, audit, config }) { this.state = state; this.audit = audit; this.config = config; }

  get(id) {
    const t = this.state.get('tasks', id);
    if (!t) throw new KelvyronError('NOT_FOUND', `Task ${id} not found`);
    return t;
  }
  list(filter = {}) {
    return this.state.list('tasks', (t) => (!filter.status || [].concat(filter.status).includes(t.status))
      && (!filter.workflowRunId || t.workflowRunId === filter.workflowRunId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  build(spec, existing) {
    if (!spec?.title || !spec?.objective) throw new KelvyronError('VALIDATION', 'A task requires a title and an objective');
    const ts = now();
    const dependents = 0;
    const task = {
      id: newId('task'), title: String(spec.title).slice(0, 200), description: spec.description ?? '', objective: spec.objective,
      mode: spec.mode ?? this.config?.mode ?? 'GENERIC_MODE', type: spec.type ?? 'generic',
      priority: { score: spec.priority?.score ?? scorePriority(spec.priority?.factors, { dependents }), factors: spec.priority?.factors ?? {}, locked: Boolean(spec.priority?.locked) },
      status: 'DRAFT', owner: spec.owner ?? null, assignedAgent: spec.assignedAgent ?? null, provider: spec.provider ?? null,
      inputs: spec.inputs ?? {}, contextRefs: spec.contextRefs ?? [], dependencies: spec.dependencies ?? [],
      expectedOutputs: spec.expectedOutputs ?? [], acceptanceCriteria: spec.acceptanceCriteria ?? [],
      validation: { requirements: spec.validationRequirements ?? [], ...(typeof spec.testCommand === 'string' && spec.testCommand.trim() ? { testCommand: spec.testCommand.trim().slice(0, 500) } : {}), status: 'UNKNOWN', results: [] },
      executionPolicy: { class: spec.executionClass ?? 'LOCAL_WRITE', isolation: spec.isolation ?? 'none', ...(spec.executionPolicy ?? {}) },
      retryPolicy: { maxRetries: spec.retryPolicy?.maxRetries ?? this.config?.resources?.maxRetries ?? 2 },
      attempts: 0, timeoutMs: spec.timeoutMs ?? this.config?.resources?.taskTimeoutMs ?? 600000,
      workflowRunId: spec.workflowRunId ?? null, files: spec.files ?? [], workflowKey: spec.workflowKey, gate: spec.gate, deliverable: spec.deliverable,
      idempotencyKey: spec.idempotencyKey ?? idempotencyKey('task', spec.workflowRunId ?? null, spec.workflowKey ?? null, spec.title, spec.objective, spec.dependencies ?? []),
      createdAt: ts, updatedAt: ts, completedAt: null, auditRefs: [], history: [{ at: ts, to: 'DRAFT', by: spec.createdBy ?? 'system' }], result: null,
    };
    if (task.workflowKey === undefined) delete task.workflowKey;
    if (task.gate === undefined) delete task.gate;
    if (task.deliverable === undefined) delete task.deliverable;
    if (this.config?.qualityGates?.requireAcceptanceCriteria && task.acceptanceCriteria.length === 0) {
      task.acceptanceCriteria = [`Objective satisfied: ${task.objective}`];
    }
    for (const dep of task.dependencies) if (!existing[dep]) throw new KelvyronError('VALIDATION', `Unknown dependency ${dep}`);
    return task;
  }

  // Creates several tasks atomically. Idempotent: a task with an existing idempotency key is returned as is.
  createMany(specs) {
    const created = this.state.transact(['tasks'], (s) => {
      const out = [];
      const byKey = new Map(Object.values(s.tasks).map((t) => [t.idempotencyKey, t]));
      for (const spec of specs) {
        const t = this.build(spec, s.tasks);
        const dup = byKey.get(t.idempotencyKey);
        if (dup) { out.push({ ...dup, duplicate: true }); continue; }
        s.tasks[t.id] = t; byKey.set(t.idempotencyKey, t); out.push(t);
      }
      const cycle = detectCycle(Object.values(s.tasks));
      if (cycle) throw new KelvyronError('VALIDATION', `Circular dependency: ${cycle.join(' -> ')}`);
      for (const t of out) if (!t.duplicate) this.recomputeReadiness(s.tasks, t.id);
      return out;
    });
    for (const t of created) if (!t.duplicate) this.audit?.record('task.created', { id: t.id, title: t.title, workflowRunId: t.workflowRunId });
    return created;
  }
  create(spec) { return this.createMany([spec])[0]; }

  addDependency(id, depId) {
    return this.state.transact(['tasks'], (s) => {
      if (!s.tasks[id] || !s.tasks[depId]) throw new KelvyronError('NOT_FOUND', 'Task not found');
      // Only the new edge can create a cycle: it does if id is reachable from depId.
      const path = findPath(s.tasks, depId, id);
      if (path) throw new KelvyronError('VALIDATION', `Circular dependency: ${[id, ...path].join(' -> ')}`);
      s.tasks[id].dependencies = [...new Set([...s.tasks[id].dependencies, depId])];
      this.recomputeReadiness(s.tasks, id);
      return s.tasks[id];
    });
  }

  depsSatisfied(tasks, t) { return t.dependencies.every((d) => tasks[d]?.status === 'COMPLETED'); }

  recomputeReadiness(tasks, id) {
    const t = tasks[id];
    if (!['DRAFT', 'READY', 'BLOCKED'].includes(t.status)) return;
    if (t.status === 'BLOCKED' && t.blockedReason && t.blockedReason !== 'dependencies') return;
    const next = this.depsSatisfied(tasks, t) ? 'READY' : 'BLOCKED';
    if (next !== t.status) this.applyTransition(t, next, 'system', next === 'BLOCKED' ? 'dependencies' : 'dependencies satisfied');
    t.blockedReason = next === 'BLOCKED' ? 'dependencies' : undefined;
    if (t.blockedReason === undefined) delete t.blockedReason;
  }

  applyTransition(t, to, by, reason) {
    if (!TASK_STATUS.includes(to)) throw new KelvyronError('VALIDATION', `Unknown status ${to}`);
    if (!TRANSITIONS[t.status].includes(to)) throw new KelvyronError('CONFLICT', `Invalid transition ${t.status} -> ${to} for ${t.id}`);
    const ts = now();
    // A run that stops to wait (an approval, a person's answer, a provider that is not set up) did
    // not fail: its claim is given back to the retry budget.
    if (t.status === 'RUNNING' && to === 'BLOCKED') t.attempts = Math.max(0, t.attempts - 1);
    t.history.push({ at: ts, from: t.status, to, by, reason });
    t.status = to; t.updatedAt = ts;
    if (to === 'COMPLETED') t.completedAt = ts;
  }

  transition(id, to, { by = 'system', reason, patch } = {}) {
    const t = this.state.transact(['tasks'], (s) => {
      const task = s.tasks[id];
      if (!task) throw new KelvyronError('NOT_FOUND', `Task ${id} not found`);
      if (to === 'RUNNING' && !this.depsSatisfied(s.tasks, task)) throw new KelvyronError('CONFLICT', `Task ${id} has unfinished dependencies`);
      if (to === 'COMPLETED' && task.validation?.status !== 'PASS' && !task.validation?.humanException) {
        throw new KelvyronError('VALIDATION', `Task ${id} cannot be COMPLETED: validation status is ${task.validation?.status ?? 'UNKNOWN'}`);
      }
      if (to === 'READY' && task.status === 'FAILED') {
        if (task.attempts > task.retryPolicy.maxRetries) throw new KelvyronError('CONFLICT', `Task ${id} exhausted its retry budget (${task.retryPolicy.maxRetries})`);
      }
      this.applyTransition(task, to, by, reason);
      if (to !== 'BLOCKED') { delete task.blockedReason; delete task.intervention; }
      if (to !== 'RUNNING') delete task.lease;
      if (patch) Object.assign(task, patch);
      if (to === 'COMPLETED' || to === 'CANCELLED') for (const other of Object.values(s.tasks)) if (other.dependencies.includes(id)) this.recomputeReadiness(s.tasks, other.id);
      return task;
    });
    this.audit?.record('task.transition', { id, to, by, reason });
    if (to === 'COMPLETED' || to === 'CANCELLED') this.onClosed?.(id);
    return t;
  }

  // Atomically claims a READY task for execution (READY -> RUNNING). A second claim fails,
  // which prevents duplicate execution across processes.
  claim(id, { by, executionId }) {
    const t = this.state.transact(['tasks'], (s) => {
      const task = s.tasks[id];
      if (!task) throw new KelvyronError('NOT_FOUND', `Task ${id} not found`);
      if (task.status === 'RUNNING') throw new KelvyronError('CONFLICT', `Task ${id} is already running (execution ${task.lease?.executionId})`);
      if (task.status !== 'READY') throw new KelvyronError('CONFLICT', `Task ${id} is ${task.status}, not READY`);
      if (!this.depsSatisfied(s.tasks, task)) throw new KelvyronError('CONFLICT', `Task ${id} has unfinished dependencies`);
      if (task.attempts > task.retryPolicy.maxRetries) throw new KelvyronError('CONFLICT', `Task ${id} exhausted its retry budget`);
      this.applyTransition(task, 'RUNNING', by, 'claimed');
      task.attempts += 1;
      task.lease = { executionId, pid: process.pid, at: now() };
      return task;
    });
    this.audit?.record('task.claimed', { id, by, executionId });
    return t;
  }

  block(id, reason, by = 'system') {
    // A block that waits for an approval request keeps an explicit link to it (intervention).
    const m = typeof reason === 'string' ? /^awaiting approval (apr-[\w-]{1,80})/.exec(reason) : null;
    // An agent that asked the person a question: the task waits for the answer (see answerQuestion).
    const q = typeof reason === 'string' ? /^agent question \(mission (msn-[\w-]{1,80})\)/.exec(reason) : null;
    return this.transition(id, 'BLOCKED', { by, reason, patch: { blockedReason: reason, ...(m ? { intervention: { kind: 'approval', approvalId: m[1] } } : q ? { intervention: { kind: 'question', missionId: q[1] } } : {}) } });
  }

  /** The question an agent asked the person (open until answered); kept on the task with the answer. */
  setQuestion(id, question) {
    return this.state.update('tasks', id, (t) => { t.question = question; t.updatedAt = now(); return t; });
  }

  unblock(id, by = 'system') {
    return this.state.transact(['tasks'], (s) => {
      const t = s.tasks[id];
      delete t.blockedReason; delete t.intervention;
      if (t.status === 'BLOCKED') this.applyTransition(t, this.depsSatisfied(s.tasks, t) ? 'READY' : 'BLOCKED', by, 'unblocked');
      if (t.status === 'BLOCKED') t.blockedReason = 'dependencies';
      return t;
    });
  }

  setValidation(id, validation) {
    return this.state.update('tasks', id, (t) => { t.validation = { ...t.validation, ...validation }; t.updatedAt = now(); return t; });
  }
  setResult(id, result) { return this.state.update('tasks', id, (t) => { t.result = result; t.updatedAt = now(); return t; }); }
  assign(id, agentId, by = 'system') {
    return this.state.update('tasks', id, (t) => { t.assignedAgent = agentId; t.owner ??= agentId; t.updatedAt = now(); t.history.push({ at: now(), event: 'ASSIGNED', agent: agentId, by }); return t; });
  }

  reprioritize(id, change) {
    return this.state.update('tasks', id, (t) => {
      const r = applyPriorityChange(t, change);
      if (!r.changed) throw new KelvyronError('UNAUTHORIZED', r.reason);
      t.priority = r.priority; t.updatedAt = now();
      return t;
    });
  }

  // ---- annotations (see task-annotations.mjs). Each write is one transaction plus one audit entry;
  // comment text never goes to the audit log, only its kind and id.

  annotate(id, fn, event, data, by) {
    const t = this.state.transact(['tasks'], (s) => {
      const task = s.tasks[id];
      if (!task) throw new KelvyronError('NOT_FOUND', `Task ${id} not found`);
      fn(task); task.updatedAt = now();
      return task;
    });
    this.audit?.record(event, { id, ...data }, by);
    return t;
  }

  /** Sets (ISO 8601) or clears (null) the due date. */
  setDueDate(id, value, by = 'system') {
    const dueAt = value === null ? null : parseDueDate(value);
    return this.annotate(id, (t) => { if (dueAt === null) delete t.dueAt; else t.dueAt = dueAt; }, 'task.due', { dueAt }, by);
  }

  /** Appends a comment or a decision. Text is cleaned, capped and redacted; the count is bounded. */
  addComment(id, { kind = 'comment', text, by = 'system' } = {}) {
    if (!COMMENT_KINDS.includes(kind)) throw new KelvyronError('VALIDATION', `Comment kind must be one of ${COMMENT_KINDS.join(', ')}`);
    const body = cleanText(text, ANNOTATION_LIMITS.commentChars, 'Comment text');
    const entry = { id: newId('cmt'), kind, text: body, by: String(by).slice(0, ANNOTATION_LIMITS.authorChars), at: now() };
    this.annotate(id, (t) => {
      const existing = storedComments(t);
      if (existing.length >= ANNOTATION_LIMITS.maxComments) throw new KelvyronError('CONFLICT', `Task ${id} already has the maximum of ${ANNOTATION_LIMITS.maxComments} comments`);
      t.comments = [...existing, entry];
    }, kind === 'decision' ? 'task.decision' : 'task.comment', { commentId: entry.id, kind }, by);
    return entry;
  }

  /** Records the status of one acceptance criterion (by 0-based index). */
  setCriterionStatus(id, index, status, { note, by = 'system' } = {}) {
    const st = String(status ?? '').toUpperCase().replace('-', '_');
    if (!CRITERION_STATUSES.includes(st)) throw new KelvyronError('VALIDATION', `Criterion status must be one of ${CRITERION_STATUSES.join(', ')}`);
    if (!Number.isInteger(index) || index < 0) throw new KelvyronError('VALIDATION', 'Criterion index must be a non-negative integer');
    const cleanNote = note === undefined || note === null || note === '' ? null : cleanText(String(note), ANNOTATION_LIMITS.criterionNoteChars, 'Criterion note');
    return this.annotate(id, (t) => {
      const criteria = Array.isArray(t.acceptanceCriteria) ? t.acceptanceCriteria : [];
      if (index >= criteria.length) throw new KelvyronError('VALIDATION', `Task ${id} has ${criteria.length} acceptance criteria; index ${index} is out of range`);
      const others = (Array.isArray(t.criteriaStatus) ? t.criteriaStatus : []).filter((x) => x && x.index !== index && x.index < criteria.length);
      t.criteriaStatus = [...others, { index, criterion: criteria[index], status: st, by: String(by).slice(0, ANNOTATION_LIMITS.authorChars), at: now(), ...(cleanNote ? { note: cleanNote } : {}) }]
        .sort((a, b) => a.index - b.index);
    }, 'task.criterion', { index, status: st }, by);
  }

  ready(workflowRunId) {
    const all = this.state.list('tasks');
    const byId = Object.fromEntries(all.map((t) => [t.id, t]));
    return topoOrder(all.filter((t) => t.status === 'READY' && (!workflowRunId || t.workflowRunId === workflowRunId) && this.depsSatisfied(byId, t)));
  }
}
