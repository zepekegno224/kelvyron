// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Agent Registry: discovery of contracts (built-in + project custom), registration, selective
// activation, lifecycle transitions, capability matching, workload-aware assignment and scope checks.
import { readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from '../core/util/fs.mjs';
import { validate } from '../core/util/schema.mjs';
import { loadSchema } from '../core/util/schemas.mjs';
import { BootstrapError } from '../core/util/errors.mjs';
import { now } from '../core/util/ids.mjs';

const BUILTIN = dirname(fileURLToPath(import.meta.url));
export const AGENT_LIFECYCLE = Object.freeze({
  CREATED: ['REGISTERED'], REGISTERED: ['AVAILABLE', 'DISABLED'], AVAILABLE: ['ASSIGNED', 'DISABLED'],
  ASSIGNED: ['RUNNING', 'AVAILABLE', 'WAITING', 'DISABLED'], RUNNING: ['WAITING', 'REVIEW', 'COMPLETED', 'FAILED'],
  WAITING: ['RUNNING', 'FAILED', 'AVAILABLE'], REVIEW: ['COMPLETED', 'FAILED', 'RUNNING'], COMPLETED: ['AVAILABLE', 'ASSIGNED'],
  FAILED: ['AVAILABLE', 'DISABLED'], DISABLED: ['REGISTERED'],
});

export class AgentRegistry {
  constructor({ state, audit, customDir }) { this.state = state; this.audit = audit; this.customDir = customDir; this.schema = loadSchema('agent'); }

  contracts() {
    const out = new Map();
    const load = (dir, custom) => {
      if (!existsSync(dir)) return;
      for (const ent of readdirSync(dir)) {
        const p = join(dir, ent);
        if (statSync(p).isDirectory()) { load(p, custom); continue; }
        if (!ent.endsWith('.json')) continue;
        const c = readJson(p);
        const errors = validate(this.schema, c);
        if (errors.length) throw new BootstrapError('VALIDATION', `Invalid agent contract ${p}`, { errors });
        out.set(c.id, { ...c, custom: custom || Boolean(c.custom), source: p });
      }
    };
    load(BUILTIN, false);
    if (this.customDir) load(this.customDir, true);
    return out;
  }
  contract(id) {
    const c = this.contracts().get(id);
    if (!c) throw new BootstrapError('NOT_FOUND', `Agent ${id} not found`);
    return c;
  }
  agentState(id) { return this.state.get('agents', id); }

  list() {
    return [...this.contracts().values()].map((c) => ({ id: c.id, name: c.name, domain: c.domain, version: c.version, custom: c.custom, status: this.agentState(c.id)?.status ?? 'CREATED', activeTasks: this.agentState(c.id)?.activeTasks ?? [] }));
  }

  transition(id, to, reason = '') {
    const c = this.contract(id);
    return this.state.transact(['agents'], (s) => {
      const a = s.agents[id] ?? { id, version: c.version, status: 'CREATED', activeTasks: [], history: [] };
      if (!AGENT_LIFECYCLE[a.status]?.includes(to)) throw new BootstrapError('CONFLICT', `Invalid agent transition ${a.status} -> ${to} for ${id}`);
      a.history.push({ at: now(), from: a.status, to, reason });
      a.status = to; s.agents[id] = a;
      return a;
    });
  }

  // Agents are activated selectively; nothing is active by default.
  activate(id, by = 'system') {
    const cur = this.agentState(id)?.status ?? 'CREATED';
    if (cur === 'AVAILABLE' || cur === 'ASSIGNED' || cur === 'RUNNING') return this.agentState(id);
    if (cur === 'CREATED') this.transition(id, 'REGISTERED', 'registered');
    if (cur === 'DISABLED') this.transition(id, 'REGISTERED', 're-registered');
    const r = this.transition(id, 'AVAILABLE', `activated by ${by}`);
    this.audit?.record('agent.activated', { id }, by);
    return r;
  }
  deactivate(id, by = 'system') {
    const r = this.transition(id, 'DISABLED', `deactivated by ${by}`);
    this.audit?.record('agent.deactivated', { id }, by);
    return r;
  }
  active() { return this.list().filter((a) => !['CREATED', 'REGISTERED', 'DISABLED'].includes(a.status)); }

  inScope(id, taskType) { return this.contract(id).scope.taskTypes.includes(taskType); }
  mayPerform(id, operation) { return (this.contract(id).allowedOperations ?? []).includes(operation); }

  // Capability matching: agents whose scope covers the task type and who hold required capabilities,
  // ordered by preferred agent, then current workload.
  match(taskType, { requiredCapabilities = [], preferred } = {}) {
    const all = [...this.contracts().values()].filter((c) => c.scope.taskTypes.includes(taskType) && requiredCapabilities.every((r) => c.requiredCapabilities.includes(r) || (c.allowedOperations ?? []).includes(r)));
    const load = (id) => this.agentState(id)?.activeTasks?.length ?? 0;
    return all.filter((c) => this.agentState(c.id)?.status !== 'DISABLED').sort((a, b) => (b.id === preferred) - (a.id === preferred) || load(a.id) - load(b.id)).map((c) => c.id);
  }

  assign(id, taskId, taskType, { authorizedOverride = false } = {}) {
    if (!this.inScope(id, taskType) && !authorizedOverride) throw new BootstrapError('UNAUTHORIZED', `Agent ${id} is not scoped for task type "${taskType}"`);
    this.activate(id);
    return this.state.transact(['agents'], (s) => {
      const a = s.agents[id];
      a.activeTasks = [...new Set([...(a.activeTasks ?? []), taskId])];
      if (a.status === 'AVAILABLE' || a.status === 'COMPLETED') { a.history.push({ at: now(), from: a.status, to: 'ASSIGNED', reason: taskId }); a.status = 'ASSIGNED'; }
      return a;
    });
  }
  release(id, taskId, outcome = 'COMPLETED') {
    return this.state.transact(['agents'], (s) => {
      const a = s.agents[id];
      if (!a) return null;
      a.activeTasks = (a.activeTasks ?? []).filter((t) => t !== taskId);
      if (!a.activeTasks.length && a.status !== 'DISABLED') { a.history.push({ at: now(), from: a.status, to: 'AVAILABLE', reason: `${taskId} ${outcome}` }); a.status = 'AVAILABLE'; }
      return a;
    });
  }
}
