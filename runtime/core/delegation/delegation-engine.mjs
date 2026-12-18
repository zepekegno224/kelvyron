// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Delegation Engine: decomposes a task into subtasks, matches agents by capability and workload,
// records delegation contracts, aggregates results, detects conflicts and escalates or reassigns.
// The delegator stays responsible: a delegated result is accepted only after validation.
import { newId, now } from '../util/ids.mjs';
import { KelvyronError } from '../util/errors.mjs';

export const SUBTASKS_SCHEMA = {
  type: 'object', required: ['subtasks'],
  properties: {
    subtasks: { type: 'array', minItems: 1, items: { type: 'object', required: ['key', 'title', 'type', 'acceptanceCriteria'],
      properties: { key: { type: 'string' }, title: { type: 'string' }, type: { type: 'string' }, agent: { type: 'string' }, dependsOn: { type: 'array', items: { type: 'string' } },
        acceptanceCriteria: { type: 'array', items: { type: 'string' }, minItems: 1 }, files: { type: 'array', items: { type: 'string' } }, expectedOutput: { type: 'string' } } } },
  },
};

export class DelegationEngine {
  constructor({ state, tasks, agents, bus, audit }) { Object.assign(this, { state, tasks, agents, bus, audit }); }

  // AI-assisted decomposition; the AI only proposes, the engine validates and enforces scope.
  async decompose(parent, ai) {
    const res = await ai.invoke({
      purpose: 'decomposition', taskId: parent.id, requirements: { complexity: 'medium' }, schema: SUBTASKS_SCHEMA,
      system: 'You decompose work into small, verifiable subtasks. Use only these task types: analysis, planning, document, deliverable, research, implementation, validation, review. Keys are lowercase-hyphenated. Every subtask needs testable acceptance criteria.',
      messages: [{ role: 'user', content: `Decompose this task into 2 to 8 subtasks.\nTitle: ${parent.title}\nObjective: ${parent.objective}\nAcceptance criteria: ${parent.acceptanceCriteria.join('; ')}` }],
    });
    return res.json.subtasks;
  }

  // rootDependencies: tasks every subtask without an internal dependency also waits for (they give it
  // context, e.g. the approved plan). keyPrefix: subtasks get workflowKey <prefix><key> in the run.
  delegate(parent, subtasks, { delegator = parent.assignedAgent ?? 'project-manager', limits = {}, deadline = null, rootDependencies = [], keyPrefix = null } = {}) {
    const keys = new Set(subtasks.map((s) => s.key));
    for (const s of subtasks) for (const d of s.dependsOn ?? []) if (!keys.has(d)) throw new KelvyronError('VALIDATION', `Subtask ${s.key} depends on unknown ${d}`);
    const keyToId = {};
    const contracts = [];
    const pending = [...subtasks];
    while (pending.length) {
      const idx = pending.findIndex((s) => (s.dependsOn ?? []).every((d) => keyToId[d]));
      if (idx < 0) throw new KelvyronError('VALIDATION', 'Circular subtask dependencies');
      const s = pending.splice(idx, 1)[0];
      const candidates = this.agents.match(s.type, { preferred: s.agent });
      if (!candidates.length) throw new KelvyronError('VALIDATION', `No agent is scoped for subtask type "${s.type}" (${s.key})`);
      const owner = candidates[0];
      const t = this.tasks.create({
        title: s.title, objective: s.objective ?? s.expectedOutput ?? s.title, type: s.type, mode: parent.mode, assignedAgent: owner, owner,
        dependencies: (s.dependsOn ?? []).length ? s.dependsOn.map((d) => keyToId[d]) : [...rootDependencies], acceptanceCriteria: s.acceptanceCriteria, files: s.files ?? [],
        ...(keyPrefix ? { workflowKey: `${keyPrefix}${s.key}` } : {}),
        workflowRunId: parent.workflowRunId, inputs: { parentTask: parent.id, ...(s.research ? { research: s.research } : {}) }, idempotencyKey: `delegation:${parent.id}:${s.key}`, createdBy: delegator,
      });
      keyToId[s.key] = t.id;
      this.agents.assign(owner, t.id, s.type);
      const contract = { owner, expectedOutput: s.expectedOutput ?? s.title, acceptanceCriteria: s.acceptanceCriteria, scope: { type: s.type, files: s.files ?? [] },
        context: { parentTask: parent.id, contextRefs: parent.contextRefs }, dependencies: (s.dependsOn ?? []).map((d) => keyToId[d]),
        executionLimits: { timeoutMs: t.timeoutMs, maxRetries: t.retryPolicy.maxRetries, ...limits }, deadline, validationMethod: 'acceptance+secrets+quality-gates', alternatives: candidates.slice(1) };
      contracts.push({ taskId: t.id, key: s.key, ...contract });
      this.bus?.send({ type: 'TASK_ASSIGNMENT', from: delegator, to: owner, taskId: t.id, payload: { taskId: t.id, acceptanceCriteria: s.acceptanceCriteria, expectedOutput: contract.expectedOutput } });
    }
    const record = { id: newId('dlg'), parentTask: parent.id, delegator, createdAt: now(), status: 'ACTIVE', children: contracts };
    this.state.put('delegations', record);
    this.audit?.record('delegation.created', { id: record.id, parent: parent.id, children: contracts.length }, delegator);
    return record;
  }

  get(id) { const d = this.state.get('delegations', id); if (!d) throw new KelvyronError('NOT_FOUND', `Delegation ${id} not found`); return d; }
  forParent(taskId) { return this.state.list('delegations', (d) => d.parentTask === taskId); }

  // Aggregates child results. Accepted only when all children are COMPLETED (i.e. validated).
  aggregate(id) {
    const d = this.get(id);
    const children = d.children.map((c) => ({ ...c, task: this.tasks.get(c.taskId) }));
    const failed = children.filter((c) => c.task.status === 'FAILED');
    const incomplete = children.filter((c) => !['COMPLETED', 'CANCELLED'].includes(c.task.status));
    const fileOwners = new Map();
    const conflicts = [];
    for (const c of children) {
      for (const f of c.task.result?.verification?.observedChanges ?? c.task.result?.output?.filesChanged ?? []) {
        if (fileOwners.has(f)) conflicts.push({ file: f, tasks: [fileOwners.get(f), c.taskId] }); else fileOwners.set(f, c.taskId);
      }
    }
    const status = conflicts.length ? 'CONFLICT' : failed.length ? 'NEEDS_ESCALATION' : incomplete.length ? 'IN_PROGRESS' : 'ACCEPTED';
    const summary = { id, parentTask: d.parentTask, status, conflicts, failed: failed.map((c) => c.taskId), incomplete: incomplete.map((c) => c.taskId),
      results: children.filter((c) => c.task.status === 'COMPLETED').map((c) => ({ taskId: c.taskId, owner: c.owner, summary: c.task.result?.output?.summary ?? null, validation: c.task.validation?.status })) };
    this.state.update('delegations', id, (x) => { x.status = status; x.aggregatedAt = now(); return x; });
    if (status === 'CONFLICT' || status === 'NEEDS_ESCALATION') {
      this.bus?.send({ type: 'ESCALATION', from: d.delegator, to: 'human-owner', taskId: d.parentTask, payload: { reason: status === 'CONFLICT' ? `conflicting changes: ${conflicts.map((c) => c.file).join(', ')}` : `failed subtasks: ${summary.failed.join(', ')}` } });
    }
    return summary;
  }

  // Reassigns a failed child to the next matching agent and resets it for retry.
  reassign(id, taskId) {
    const d = this.get(id);
    const c = d.children.find((x) => x.taskId === taskId);
    if (!c) throw new KelvyronError('NOT_FOUND', `${taskId} is not part of delegation ${id}`);
    const next = c.alternatives.find((a) => a !== c.owner);
    if (!next) throw new KelvyronError('CONFLICT', `No alternative agent for ${taskId}; escalate to the delegator`);
    const t = this.tasks.get(taskId);
    this.agents.release(c.owner, taskId, 'REASSIGNED');
    this.tasks.assign(taskId, next, d.delegator);
    this.agents.assign(next, taskId, t.type);
    if (t.status === 'FAILED') this.tasks.transition(taskId, 'READY', { by: d.delegator, reason: `reassigned to ${next}` });
    this.state.update('delegations', id, (x) => { const ch = x.children.find((y) => y.taskId === taskId); ch.alternatives = ch.alternatives.filter((a) => a !== next); ch.owner = next; return x; });
    this.audit?.record('delegation.reassigned', { id, taskId, from: c.owner, to: next }, d.delegator);
    return next;
  }
}
