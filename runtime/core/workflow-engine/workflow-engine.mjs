// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Workflow Engine: versioned, schema-validated workflow definitions instantiated into task graphs.
// Supports sequential and parallel steps (via dependsOn), conditional steps, human approval gates,
// nested/reusable sub-workflows and resumable runs (run state is persisted; tasks are idempotent).
import { readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from '../util/fs.mjs';
import { validate } from '../util/schema.mjs';
import { loadSchema } from '../util/schemas.mjs';
import { KelvyronError } from '../util/errors.mjs';
import { newId, now } from '../util/ids.mjs';

const CORE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'definitions');
const COMPANY_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'company', 'workflows');
const BUILTIN_DIRS = [CORE_DIR, COMPANY_DIR];

// Conditions: "inputs.x", "!inputs.x", "profile.types includes SOFTWARE_PROJECT", "true".
export function evaluateCondition(expr, ctx) {
  if (!expr || expr === 'true') return true;
  const neg = expr.startsWith('!');
  const body = neg ? expr.slice(1).trim() : expr.trim();
  const m = body.match(/^([\w.]+)\s+includes\s+(\S+)$/);
  const get = (p) => p.split('.').reduce((o, k) => o?.[k], ctx);
  const value = m ? [].concat(get(m[1]) ?? []).includes(m[2]) : Boolean(get(body));
  return neg ? !value : value;
}

export class WorkflowEngine {
  constructor({ state, tasks, audit, extraDirs = [], companyOs = { enabled: true, domains: [] }, approvals = null }) {
    this.approvals = approvals; this.state = state; this.tasks = tasks; this.audit = audit; this.companyOs = companyOs;
    this.dirs = [...BUILTIN_DIRS, ...extraDirs];
    this.schema = loadSchema('workflow');
  }

  definitions() {
    const defs = new Map();
    for (const dir of this.dirs) {
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
        const def = readJson(join(dir, f));
        const errors = validate(this.schema, def);
        if (errors.length) throw new KelvyronError('VALIDATION', `Invalid workflow ${f}`, { errors });
        defs.set(def.id, { ...def, source: join(dir, f), company: dir === COMPANY_DIR });
      }
    }
    return defs;
  }
  list() { return [...this.definitions().values()].map(({ id, name, version, mode, description, tasks, company }) => ({ id, name, version, mode, description, steps: tasks.length, layer: company ? 'company-os' : 'core' })); }
  get(id) {
    const d = this.definitions().get(id);
    if (!d) throw new KelvyronError('NOT_FOUND', `Workflow ${id} not found`);
    return d;
  }

  // Expands sub-workflows and conditions into a flat list of step specs with resolved keys.
  expand(def, ctx, prefix = '', seen = new Set()) {
    if (seen.has(def.id)) throw new KelvyronError('VALIDATION', `Recursive sub-workflow ${def.id}`);
    seen = new Set([...seen, def.id]);
    const keys = new Set(def.tasks.map((t) => t.key));
    for (const t of def.tasks) for (const d of t.dependsOn ?? []) if (!keys.has(d)) throw new KelvyronError('VALIDATION', `Workflow ${def.id}: step ${t.key} depends on unknown step ${d}`);
    const out = [];
    const leaves = new Map(); // step key -> resolved keys that dependents must wait for
    for (const step of def.tasks) {
      const key = `${prefix}${step.key}`;
      const deps = (step.dependsOn ?? []).flatMap((d) => leaves.get(d) ?? []);
      if (!evaluateCondition(step.condition, ctx)) { leaves.set(step.key, deps); out.push({ key, skipped: true, step }); continue; }
      if (step.subWorkflow) {
        const sub = this.expand(this.get(step.subWorkflow), ctx, `${key}.`, seen);
        const subKeys = new Set(sub.filter((s) => !s.skipped).map((s) => s.key));
        for (const s of sub) if (!s.skipped && s.deps.every((d) => !subKeys.has(d))) s.deps = [...new Set([...s.deps, ...deps])];
        const dependedOn = new Set(sub.flatMap((s) => s.deps));
        leaves.set(step.key, [...subKeys].filter((k) => !dependedOn.has(k)));
        out.push(...sub);
        continue;
      }
      out.push({ key, deps, step });
      leaves.set(step.key, [key]);
    }
    return out;
  }

  // language: the project language. A step with a translation in it ("translations": {"fr": {title,
  // deliverable, acceptanceCriteria}}) gets its tasks and deliverables named in that language; the
  // step key, type, agent and dependencies do not change.
  start(workflowId, { inputs = {}, mode, profile = null, objective, startedBy = 'system', language = null } = {}) {
    const def = this.get(workflowId);
    // The Company Operating System is optional: its workflows run in STARTUP_MODE or when enabled.
    if (def.company && mode !== 'STARTUP_MODE') {
      if (!this.companyOs.enabled) throw new KelvyronError('VALIDATION', `Workflow ${workflowId} belongs to the Company OS, which is disabled. Enable it with: kelvyron config set companyOs.enabled true`);
      if (this.companyOs.domains?.length && !this.companyOs.domains.includes(workflowId)) throw new KelvyronError('VALIDATION', `Company OS workflow ${workflowId} is not in companyOs.domains`);
    }
    if (def.mode !== 'ANY' && mode && def.mode !== mode) throw new KelvyronError('VALIDATION', `Workflow ${workflowId} is for ${def.mode}, current mode is ${mode}`);
    const runId = newId('run');
    const ctx = { inputs, profile: profile?.classification ?? {}, mode };
    const steps = this.expand(def, ctx).filter((s) => !s.skipped);
    const keyToId = {};
    // Pre-assign ids by creating in topological (definition) order, mapping keys to created ids.
    const run = { id: runId, workflowId, version: def.version, status: 'RUNNING', inputs, objective: objective ?? inputs.objective ?? def.description, mode: mode ?? (def.mode === 'ANY' ? 'GENERIC_MODE' : def.mode), startedAt: now(), updatedAt: now(), startedBy, taskMap: keyToId, approvalGates: def.approvalGates ?? [], failurePolicy: def.failurePolicy ?? 'STOP', ...(language ? { language } : {}) };
    this.state.put('workflowRuns', run);
    for (const s of steps) {
      const missing = s.deps.filter((k) => !keyToId[k]);
      if (missing.length) throw new KelvyronError('VALIDATION', `Workflow ${workflowId}: step ${s.key} must be declared after its dependencies (${missing.join(', ')})`);
      const tr = (language && s.step.translations?.[language]) || {};
      const title = tr.title ?? s.step.title;
      const [t] = this.tasks.createMany([{
        title, objective: `${title}${run.objective ? ` (for: ${run.objective})` : ''}`, description: s.step.description ?? '',
        type: s.step.type, mode: run.mode, assignedAgent: s.step.agent ?? null, owner: s.step.agent ?? null,
        dependencies: s.deps.map((k) => keyToId[k]), acceptanceCriteria: tr.acceptanceCriteria ?? s.step.acceptanceCriteria ?? [], expectedOutputs: s.step.outputs ?? [],
        workflowRunId: runId, workflowKey: s.key, gate: s.step.gate, deliverable: s.step.deliverable ? tr.deliverable ?? s.step.deliverable : s.step.deliverable, inputs: { ...inputs, ...(s.step.inputs ?? {}) },
        files: s.step.files ?? [], executionClass: s.step.executionClass, validationRequirements: s.step.validation ?? [], createdBy: startedBy,
        priority: s.step.priority,
        executionPolicy: stepPolicy(s.step, s.key, inputs),
      }]);
      keyToId[s.key] = t.id;
    }
    const saved = this.state.update('workflowRuns', runId, (r) => { r.taskMap = keyToId; return r; });
    this.audit?.record('workflow.started', { runId, workflowId, version: def.version, tasks: Object.keys(keyToId).length }, startedBy);
    return saved;
  }

  // Steps created while the run executes (objective delivery: the tasks of an approved breakdown),
  // recorded with the run so its views list them after the steps of the definition.
  addSteps(runId, steps, by = 'system') {
    const saved = this.state.update('workflowRuns', runId, (r) => {
      r.taskMap = { ...r.taskMap, ...Object.fromEntries(steps.map((s) => [s.key, s.taskId])) };
      const known = new Set((r.dynamicSteps ?? []).map((s) => s.key));
      r.dynamicSteps = [...(r.dynamicSteps ?? []), ...steps.filter((s) => !known.has(s.key))];
      r.updatedAt = now();
      return r;
    });
    this.audit?.record('workflow.steps.added', { runId, steps: steps.length }, by);
    return saved;
  }

  getRun(id) {
    const r = this.state.get('workflowRuns', id);
    if (!r) throw new KelvyronError('NOT_FOUND', `Workflow run ${id} not found`);
    return r;
  }
  runs() { return this.state.list('workflowRuns').sort((a, b) => a.startedAt.localeCompare(b.startedAt)); }

  // Recomputes run status from its tasks.
  refresh(runId) {
    const tasks = this.tasks.list({ workflowRunId: runId });
    const run = this.getRun(runId);
    let status = 'RUNNING';
    if (run.status === 'CANCELLED') status = 'CANCELLED';
    else if (tasks.every((t) => t.status === 'COMPLETED' || t.status === 'CANCELLED')) status = 'COMPLETED';
    else if (tasks.some((t) => t.status === 'FAILED' && t.attempts > t.retryPolicy.maxRetries) && run.failurePolicy === 'STOP') status = 'FAILED';
    else if (tasks.some((t) => t.status === 'BLOCKED' && t.blockedReason?.startsWith('awaiting approval'))) status = 'WAITING_APPROVAL';
    if (status !== run.status) {
      this.state.update('workflowRuns', runId, (r) => { r.status = status; r.updatedAt = now(); if (status === 'COMPLETED') r.completedAt = now(); return r; });
      this.audit?.record('workflow.status', { runId, status });
    }
    const counts = tasks.reduce((a, t) => ({ ...a, [t.status]: (a[t.status] ?? 0) + 1 }), {});
    return { ...this.getRun(runId), counts };
  }

  // What the run still asked a person (its gates, its tasks, its mandate) is taken back.
  withdrawRequests(runId, by) {
    const ids = new Set(this.tasks.list({ workflowRunId: runId }).map((t) => t.id));
    for (const a of this.approvals?.list({ status: 'PENDING' }) ?? []) {
      const own = a.target === `run:${runId}` || String(a.target).startsWith(`gate:${runId}:`) || ids.has(a.context?.taskId) || ids.has(/^task:(.+)$/.exec(a.target ?? '')?.[1]);
      if (!own) continue;
      try { this.approvals.withdraw(a.id, { by, reason: 'workflow cancelled' }); } catch { /* decided meanwhile */ }
    }
  }

  cancel(runId, by = 'system') {
    for (const t of this.tasks.list({ workflowRunId: runId })) {
      if (!['COMPLETED', 'CANCELLED', 'RUNNING'].includes(t.status) || t.status === 'RUNNING') {
        try { this.tasks.transition(t.id, 'CANCELLED', { by, reason: 'workflow cancelled' }); } catch { /* terminal */ }
      }
    }
    this.state.update('workflowRuns', runId, (r) => { r.status = 'CANCELLED'; r.updatedAt = now(); return r; });
    this.withdrawRequests(runId, by);
    this.audit?.record('workflow.cancelled', { runId }, by);
  }
}

// Step execution policy from the definition, with per-run provider choices from the run inputs:
// inputs.providers = { <stepKey>: <agentProviderId> }.
function stepPolicy(step, key, inputs) {
  const policy = { ...(step.executionPolicy ?? {}) };
  const chosen = inputs?.providers?.[key];
  if (chosen) policy.provider = chosen;
  return Object.keys(policy).length ? policy : undefined;
}
