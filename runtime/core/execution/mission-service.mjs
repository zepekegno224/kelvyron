// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Agent execution lifecycle: mission creation, provider selection, health and authentication
// checks, authorization, execution with live event monitoring, result collection, independent
// verification, persistence, audit, continuation and cancellation. Success is never reported on
// the agent's word alone.
//
// Provider selection (first match wins; every decision is recorded on the mission):
//   1. task.executionPolicy.provider          (per task)
//   2. providers.agents.assignments[agentId]   (per agent role)
//   3. providers.agents.default                (project default)
//   4. capability-based: first provider in providers.agents.order that is available, authenticated
//      and supports every capability in task.executionPolicy.requiredCapabilities
// A provider chosen by 1 to 3 is never silently replaced. If it is unusable, the mission fails with
// a clear reason, unless providers.agents.fallback lists explicit alternatives; any fallback is
// recorded (selection.fellBackFrom) and audited.
// Failures of a provider on its side, after which a read-only mission is handed to another provider
// (relayProvider). Not a refused answer, a file change, a sandbox or approval refusal, or a budget.
export const RELAY_CLASSES = Object.freeze(['AUTH', 'RATE_LIMIT', 'TIMEOUT', 'UNAVAILABLE', 'PROVIDER_ERROR', 'NETWORK', 'NOT_INSTALLED', 'AGENT_ERROR', 'UNKNOWN']);
import { readUntrustedText } from '../util/fs.mjs';
import { timeoutExtension } from '../config/config.mjs';
import { join } from 'node:path';
import { existsSync, readFileSync, chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { ensureDir, atomicWriteJson } from '../util/fs.mjs';
import { newId, now } from '../util/ids.mjs';
import { KelvyronError } from '../util/errors.mjs';
import { earlyStopReason, missingResultReason, parseResultBlock, signalMission, UNREADABLE_RESULT } from '../../adapters/agent-providers/base.mjs';
import { CLAUDE_BYPASS_MODES } from '../../adapters/agent-providers/claude-code.mjs';
import { CODEX_BYPASS_SANDBOXES } from '../../adapters/agent-providers/codex.mjs';
import { tryLockName } from '../../security/workspace-lock.mjs';
import { acquireWorkspaceLease, DEFAULT_MAX_AGE_MS as DEFAULT_LOCK_MAX_AGE_MS, NON_GIT_LOCK_DIR, NON_GIT_LOCK_NAME } from '../../security/workspace-writer-lock.mjs';
// Only the exact lock file, and only when the mission's lease uses it (non-git workspace), is left
// out of the integrity manifest: never the directory, and never in a git workspace, where it is not
// bound read-only and an agent must not be able to hide a file there.
const WRITER_LOCK_FILE = [...NON_GIT_LOCK_DIR, NON_GIT_LOCK_NAME].join('/');
// Also left out: the short-lived files another KELVYRON process creates next to that lock while it
// waits for it (security/workspace-writer-lock.mjs and util/fs.mjs: <lock>.<pid>.<12 hex>.new for the
// atomic create, <lock>.reap for the reaper guard, <lock>.reap.<pid>.<12 hex>.new and .claim). Only
// these exact KELVYRON-generated names are excluded; the directory is bound read-only in the sandbox,
// and any other file appearing there is still reported.
export const WRITER_LOCK_TRANSIENT = new RegExp(`^${WRITER_LOCK_FILE.replace(/\./g, '\\.')}(?:\\.reap)?(?:\\.[1-9][0-9]*\\.[0-9a-f]{12}\\.(?:new|claim))?$`);
import { openAgentBoundary } from '../../security/execution-boundary.mjs';
import { takeManifest, diffManifests } from '../../security/workspace-manifest.mjs';
import { realpathSync } from 'node:fs';

// The scratch directory of a writing mission (seen live: agents trying their code on sample data had
// nowhere to put it; the project failed the scope check and anything outside it was refused by the
// guard and the provider). Created in the mission's working directory, so the guard and the provider
// accept it; left out of the manifest, so it is not a change; removed when the mission ends. Only a
// directory KELVYRON made (it holds the marker file) is ever reused or removed: anything else under
// that name is left alone and the mission runs without a scratch directory.
export const SCRATCH_DIR = '.kelvyron-scratch';
const SCRATCH_MARKER = '.made-by-kelvyron';
function ownScratch(path) {
  try {
    const st = lstatSync(path);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    const m = lstatSync(join(path, SCRATCH_MARKER));
    return m.isFile() && !m.isSymbolicLink();
  } catch { return false; }
}
export function openScratch(cwd) {
  const path = join(cwd, SCRATCH_DIR);
  try {
    let present = true; try { lstatSync(path); } catch { present = false; } // a dangling link counts
    if (present) {
      if (!ownScratch(path)) return null;
      rmSync(path, { recursive: true, force: true });
    }
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, SCRATCH_MARKER), 'Scratch directory of a KELVYRON mission, removed when it ends.\n', { mode: 0o600 });
    return path;
  } catch { return null; }
}
// rmSync removes a link itself, never what it points to.
export function closeScratch(path) { if (!path) return; try { rmSync(path, { recursive: true, force: true }); } catch { /* best effort, cleaned at the next mission */ } }
import { outOfScope as outOfScopeOf } from '../validation/scope.mjs';
import { envName } from '../util/env.mjs';
import { languageOf, runLanguage } from '../util/writing.mjs';

const realOf = (p) => { try { return realpathSync(p); } catch { return p; } };
// Writable workspaces held by missions of this process (H5): two writing missions never share one.

// Per-mission budget cap configured for the provider (USD), or null.
export function budgetCap(provider) { const c = Number(provider?.config?.maxBudgetUsd); return Number.isFinite(c) && c > 0 ? c : null; }
// Exceeded when the provider reported a cost over the cap, or stopped the run for its budget.
export function budgetCheck(provider, raw) {
  const capUsd = budgetCap(provider);
  const cost = Number(raw?.usage?.costUsdReportedByProvider);
  const reportedCostUsd = Number.isFinite(cost) ? cost : null;
  const stoppedByProvider = raw?.errorInfo?.class === 'BUDGET';
  const exceeded = Boolean((capUsd && reportedCostUsd !== null && reportedCostUsd > capUsd) || stoppedByProvider);
  return { exceeded, capUsd, reportedCostUsd, stoppedByProvider, enforcement: 'provider-soft-cap',
    reason: exceeded ? `budget exceeded: reported cost ${reportedCostUsd ?? 'unknown'} USD, cap ${capUsd ?? 'unknown'} USD (provider-enforced soft cap)` : null };
}

const ACTIVE = ['CREATED', 'VALIDATED', 'AUTHORIZED', 'RUNNING'];
// Refused only because nobody approved its agent.execute yet: it never started and is not a failure.
// Not ACTIVE: it holds nothing, and the run that follows the approval is a new mission that replaces it.
const AWAITING = 'AWAITING_APPROVAL';

// KELVYRON's own files in the project's workspace folder that the host writes while missions run:
// deliverables, their exports, reports and knowledge of other tasks, logs, ACTIVE.md. A parallel task saving its
// deliverable must not fail a read-only mission (only excluded when the agent cannot write there:
// sandboxed and read-only). config.json and everything else stay checked.
const HOST_WRITTEN = Object.freeze(['deliverables', 'exports', 'reports', 'knowledge', 'logs', 'ACTIVE.md']);
export const hostWritten = (paths) => HOST_WRITTEN.map((n) => `${paths.workspaceDir}/${n}`);

export class MissionService {
  constructor({ state, paths, providers, guard, audit, git, config, resources }) {
    Object.assign(this, { state, paths, providers, guard, audit, git, config, resources });
    this.children = new Map();
    this.healthCache = new Map();
  }

  agentsConfig() { return this.config.providers?.agents ?? {}; }

  // Health = installed + authenticated (when the provider can tell). Cached for one minute.
  health(id) {
    const hit = this.healthCache.get(id);
    if (hit && Date.now() - hit.at < 60000) return hit.value;
    const p = this.providers.get(id);
    let value;
    if (!p) value = { usable: false, reason: `provider ${id} is not registered` };
    else {
      const d = p.detect();
      if (!d.available) value = { usable: false, reason: `${id} is not available: ${d.detail}` };
      else if (!p.supports('nonInteractiveExecution')) value = { usable: false, reason: `${id} cannot execute missions` };
      else {
        const a = p.supports('authDetection') ? p.authStatus() : { authenticated: null, detail: 'not reported' };
        value = a.authenticated === false ? { usable: false, reason: `${id} is not authenticated: ${a.detail}`, auth: a } : { usable: true, version: d.version, auth: a };
      }
    }
    this.healthCache.set(id, { at: Date.now(), value });
    return value;
  }

  missingCapabilities(p, required = []) { return required.filter((c) => !p.supports(c)); }

  // The provider a read-only mission is handed to at once when its own provider failed on its side
  // (RELAY_CLASSES: a model refused, the connection, a quota, the login): another usable provider
  // that runs read-only missions. When a person chose the provider (the task, the agent assignment
  // or the project default), only the fallbacks configured for it (providers.agents.fallback), as
  // when a mission starts. A failed provider KELVYRON picked itself (a critic other than the author)
  // goes back to the chosen one. null when there is none.
  relayProvider(task = {}, failed) {
    const cfg = this.agentsConfig();
    const chosen = task.executionPolicy?.provider || (task.assignedAgent ? cfg.assignments?.[task.assignedAgent] : null) || cfg.default;
    const fallbacks = cfg.fallback?.[failed] ?? [];
    const candidates = !chosen ? [...new Set([...(cfg.order ?? []), ...this.providers.keys()])] : chosen === failed ? fallbacks : [chosen, ...fallbacks];
    for (const id of candidates) {
      if (id === failed || !this.providers.has(id)) continue;
      try { if (this.health(id).usable && this.providers.get(id).supports('readOnlyMode')) return id; } catch { /* not usable */ }
    }
    return null;
  }

  // A usable provider that runs read-only missions and is none of `avoid` (the providers that wrote
  // the work a review checks), so that the review is independent of its author. null when there is none.
  independentProvider(avoid = []) {
    const cfg = this.agentsConfig();
    for (const id of [...new Set([...(cfg.order ?? []), ...this.providers.keys()])]) {
      if (avoid.includes(id) || !this.providers.has(id)) continue;
      try { if (this.health(id).usable && this.providers.get(id).supports('readOnlyMode')) return id; } catch { /* not usable */ }
    }
    return null;
  }

  // Returns { provider, selection } or throws PROVIDER with every reason considered.
  // task.autoRetry.avoidProvider (an automatic retry after a passing error of that provider): the
  // provider is tried last, after the configured fallbacks or the other usable providers, unless a
  // person chose it for this mission or this task.
  resolveProvider({ task = {}, preferred } = {}) {
    const avoid = typeof task.autoRetry?.avoidProvider === 'string' ? task.autoRetry.avoidProvider : null;
    if (avoid) {
      try { return this.resolveProviderAvoiding({ task, preferred, avoid }); } catch { /* no other provider: the same one below */ }
    }
    return this.resolveProviderAvoiding({ task, preferred, avoid: null });
  }

  resolveProviderAvoiding({ task = {}, preferred, avoid = null } = {}) {
    const cfg = this.agentsConfig();
    const required = task.executionPolicy?.requiredCapabilities ?? [];
    const pinned = [
      ['explicit', preferred], ['task', task.executionPolicy?.provider], ['agent', task.assignedAgent ? cfg.assignments?.[task.assignedAgent] : null], ['default', cfg.default],
    ].find(([, v]) => v);
    const tried = [];
    const skip = pinned && ['explicit', 'task'].includes(pinned[0]) ? null : avoid;
    const usable = (id) => {
      if (skip && id === skip) { tried.push(`${id} failed with a passing error on the last attempt`); return null; }
      const p = this.providers.get(id);
      const h = this.health(id);
      if (!h.usable) { tried.push(h.reason); return null; }
      const missing = this.missingCapabilities(p, required);
      if (missing.length) { tried.push(`${id} lacks required capabilities: ${missing.join(', ')}`); return null; }
      return p;
    };
    if (pinned) {
      const [source, id] = pinned;
      const p = usable(id);
      if (p) return { provider: p, selection: { source, requested: id, provider: id, requiredCapabilities: required } };
      const fallbacks = (cfg.fallback?.[id] ?? []).filter((x) => x !== id);
      for (const alt of fallbacks) {
        const q = usable(alt);
        if (q) {
          this.audit?.record('mission.provider.fallback', { requested: id, used: alt, reason: tried[0], source }, 'orchestrator');
          return { provider: q, selection: { source, requested: id, provider: alt, fellBackFrom: id, fallbackReason: tried[0], requiredCapabilities: required } };
        }
      }
      throw new KelvyronError('PROVIDER', `Agent provider ${id} (selected by ${source}) cannot run this mission: ${tried.join('; ')}${fallbacks.length ? '' : '. No fallback is configured (providers.agents.fallback), so no other provider is used.'}`, { kind: 'NOT_CONFIGURED', requested: id, reasons: tried });
    }
    const order = [...new Set([...(cfg.order ?? []), ...this.providers.keys()])];
    for (const id of order) {
      const p = usable(id);
      if (p) return { provider: p, selection: { source: 'capability', provider: id, requiredCapabilities: required } };
    }
    throw new KelvyronError('PROVIDER', `No Agent Execution Provider is available: ${tried.join('; ') || 'none registered'}. Install and log in to Claude Code or Codex, or configure providers.agents.custom.`, { kind: 'NOT_CONFIGURED', reasons: tried });
  }

  // Kept for compatibility: returns the provider the policy would use, or null.
  selectProvider(preferred, task) { try { return this.resolveProvider({ task, preferred }).provider; } catch { return null; } }

  // Native permission settings that disable the provider's own safety checks are refused unless
  // the human allowed it in the GLOBAL security configuration.
  checkPermissionPolicy(provider) {
    if (this.config.security?.allowAgentPermissionBypass === true) return;
    const c = provider.config ?? {};
    if (provider.id === 'claude-code' && CLAUDE_BYPASS_MODES.has(c.permissionMode)) throw new KelvyronError('UNAUTHORIZED', `Claude Code permissionMode "${c.permissionMode}" disables its permission checks; refused (global security.allowAgentPermissionBypass is false)`);
    if (provider.id === 'codex' && CODEX_BYPASS_SANDBOXES.has(c.sandbox)) throw new KelvyronError('UNAUTHORIZED', `Codex sandbox "${c.sandbox}" disables sandboxing; refused (global security.allowAgentPermissionBypass is false)`);
  }

  create(task, { provider, context, cwd, isolation, kind = 'implementation', readOnly = false, parentMissionId = null, resumeSessionId = null, message = null, complexity = null } = {}) {
    if (!task.acceptanceCriteria?.length) throw new KelvyronError('VALIDATION', 'A mission requires acceptance criteria');
    const m = { id: newId('msn'), ownerPid: process.pid, taskId: task.id, kind, readOnly, title: task.title, objective: message ?? task.objective, description: task.description ?? '', acceptanceCriteria: task.acceptanceCriteria,
      files: task.files ?? [], agentRole: task.assignedAgent, provider: provider ?? null, status: 'CREATED', cwd: cwd ?? this.paths.root, isolation: isolation ?? 'none',
      parentMissionId, resumeSessionId, contextId: context?.id ?? null, complexity: complexity ?? null, createdAt: now(), updatedAt: now(), history: [{ at: now(), status: 'CREATED' }] };
    this.state.put('missions', m);
    return { ...m, context: context?.text };
  }

  setStatus(id, status, patch = {}) {
    return this.state.update('missions', id, (m) => {
      m.status = status; m.updatedAt = now();
      m.history.push({ at: now(), status, ...(patch.reason ? { reason: patch.reason } : {}) });
      for (const [k, v] of Object.entries(patch)) if (v !== undefined) m[k] = v;
      return m;
    });
  }

  // Ends the missions of a task that still wait for their approval: another mission replaces them, the
  // approval was refused, or the task is closed.
  closeAwaiting(taskId, reason, except = null) {
    for (const m of this.state.list('missions', (x) => x.taskId === taskId && x.status === AWAITING && x.id !== except)) this.setStatus(m.id, 'CANCELLED', { reason });
  }

  // Exclusive use of a writable workspace (H5). A writable workspace path is used by one mission at
  // a time; isolated worktrees have their own path and never wait for each other. Two locks
  // (security/workspace-writer-lock.mjs, acquireWorkspaceLease):
  //   - the per-user lock of audit N-04 (security/workspace-lock.mjs): in process and across the
  //     user's KELVYRON processes sharing a lock directory;
  //   - the workspace writer lock, stored with the workspace (.git, the worktree git
  //     dir, or .kelvyron/workspace-lock): across every KELVYRON process whatever its
  //     KELVYRON_HOME or lock directory. Read-only inside mission sandboxes.
  // Bounded wait (resources.workspaceWaitMs), then CONFLICT. Wait, acquire, reap, refusal and
  // conflict are audited (mission.workspace.*).
  async acquireWorkspace(mission, { signal, timeoutMs = 900000 } = {}) {
    return acquireWorkspaceLease({ workspace: mission.cwd, missionId: mission.id, home: this.paths.home, env: this.env ?? process.env, timeoutMs, signal,
      maxAgeMs: this.config.resources?.workspaceLockMaxAgeMs ?? DEFAULT_LOCK_MAX_AGE_MS,
      audit: (event, data) => this.audit?.record(event, { id: mission.id, ...data }, 'orchestrator') });
  }

  async execute(mission, { actor = 'orchestrator', preferredProvider, timeoutMs, signal, task, onEvent } = {}) {
    // One active mission per task at a time: a retry or a second runner cannot start duplicate work.
    // Atomic across processes (audit N-04): a per-task lock, then the state check.
    const taskLock = tryLockName(`${this.paths.state}\u0000${mission.taskId}`, { missionId: mission.id });
    if (!taskLock.release) { this.setStatus(mission.id, 'FAILED', { reason: `another mission is active for this task (${taskLock.held?.missionId ?? 'other process'})` }); throw new KelvyronError('CONFLICT', `Another mission (${taskLock.held?.missionId ?? 'other process'}) is active for task ${mission.taskId}`); }
    try {
    const dup = this.state.list('missions', (x) => x.taskId === mission.taskId && x.id !== mission.id && ACTIVE.includes(x.status) && x.status !== 'CREATED');
    if (dup.length) { this.setStatus(mission.id, 'FAILED', { reason: `another mission is active for this task (${dup[0].id})` }); throw new KelvyronError('CONFLICT', `Mission ${dup[0].id} is already ${dup[0].status} for task ${mission.taskId}`); }
    let provider; let selection;
    try {
      ({ provider, selection } = this.resolveProvider({ task: task ?? this.state.get('tasks', mission.taskId) ?? {}, preferred: preferredProvider ?? mission.provider }));
      this.checkPermissionPolicy(provider);
    } catch (e) {
      this.setStatus(mission.id, 'FAILED', { reason: e.message.slice(0, 300), errorClass: e.code === 'UNAUTHORIZED' ? 'PERMISSION_DENIED' : 'NOT_INSTALLED' });
      throw e;
    }
    if (mission.resumeSessionId && !provider.supports('sessionContinuation')) {
      this.setStatus(mission.id, 'FAILED', { reason: `${provider.id} does not support session continuation` });
      throw new KelvyronError('PROVIDER', `${provider.id} does not support session continuation`);
    }
    // Model and effort from the task complexity (runtime/adapters/tuning.mjs). A wrong setting fails
    // the mission here, before anything runs.
    let tuning = null;
    try { tuning = provider.tuning?.(mission) ?? null; } catch (e) { this.setStatus(mission.id, 'FAILED', { reason: e.message.slice(0, 300), errorClass: 'NOT_CONFIGURED' }); throw e; }
    // The project language (config "language"), else the language of the task's run, given to the
    // agent with the writing rules.
    try { const language = languageOf(this.config) ?? runLanguage(this.state, { taskId: mission.taskId }); if (language && !mission.language) mission.language = language; } catch (e) { this.setStatus(mission.id, 'FAILED', { reason: e.message.slice(0, 300), errorClass: 'NOT_CONFIGURED' }); throw e; }
    this.setStatus(mission.id, 'VALIDATED', { provider: provider.id, selection, providerVersion: this.health(provider.id).version ?? null, ...(tuning ? { model: tuning.model ?? null, effort: tuning.effort ?? null, role: tuning.role ?? null, modelSource: tuning.modelSource ?? null } : {}) });
    this.closeAwaiting(mission.taskId, `never started: replaced by mission ${mission.id}`, mission.id);
    try {
      this.guard.authorize({ action: 'agent.execute', target: `task:${mission.taskId}` }, actor);
    } catch (e) {
      // details.action: the guard found no approval (nobody decided yet). Anything else (an approval
      // that could not be used) is a refusal.
      if (e.code === 'UNAUTHORIZED' && e.details?.action === 'agent.execute') this.setStatus(mission.id, AWAITING, { reason: 'waiting for the approval of its agent run' });
      else this.setStatus(mission.id, 'FAILED', { reason: 'not authorized', errorClass: 'PERMISSION_DENIED' });
      throw e;
    }
    // Trust boundary: decided here, never by the provider, through the shared execution boundary
    // (sandbox self-test, broker, egress proxy, private home, minimal environment). Fails closed.
    let boundary;
    try {
      boundary = await openAgentBoundary({ config: this.config, paths: this.paths, audit: this.audit, guard: this.guard, mission, provider, hostEnv: provider.env ?? process.env, readOnly: Boolean(mission.readOnly) });
    } catch (e) {
      this.setStatus(mission.id, 'FAILED', { reason: e.message.slice(0, 300), errorClass: 'PERMISSION_DENIED' });
      this.audit?.record('mission.sandbox.refused', { id: mission.id, reason: e.message.slice(0, 300) }, actor);
      throw e;
    }
    // A writable workspace is used by one mission at a time (H5). A second writing mission in the
    // same directory waits (serialized execution); missions in their own worktree do not wait.
    let lease = null;
    try { lease = mission.readOnly ? null : await this.acquireWorkspace(mission, { signal, timeoutMs: this.config.resources?.workspaceWaitMs ?? 900000 }); } catch (e) {
      await boundary.close();
      // A refused lock (link, special file, not creatable) is a boundary refusal, not a conflict.
      this.setStatus(mission.id, 'FAILED', { reason: e.message.slice(0, 300), errorClass: e.code === 'CONFLICT' ? 'CONFLICT' : 'PERMISSION_DENIED' });
      throw e;
    }
    this.setStatus(mission.id, 'AUTHORIZED', { sandboxed: boundary.sandboxed, egress: boundary.info?.egress ?? [] });
    const dir = join(this.paths.missions, mission.id);
    ensureDir(dir);
    try { chmodSync(dir, 0o700); } catch { /* best effort */ }
    atomicWriteJson(join(dir, 'mission.json'), { ...mission, context: mission.context ? `[${mission.context.length} chars]` : null }, 0o600);
    // Integrity manifest (content hashes, ignored and hidden files included) before the run.
    // The writer lock file of a non-git workspace is KELVYRON's own and read-only in the sandbox; it
    // is released before the second manifest, so its removal is not a change made by the agent.
    // In a sandboxed read-only mission the whole workspace is read-only (agent-sandbox.mjs), so
    // KELVYRON's own files written meanwhile by the host (hostWritten) are not changes by the agent.
    const atRoot = realOf(mission.cwd) === realOf(this.paths.root);
    const scratch = mission.readOnly ? null : openScratch(mission.cwd);
    mission.scratch = scratch ? SCRATCH_DIR : null;
    const manifestExclude = [...(atRoot ? [`${this.paths.workspaceDir}/worktrees`] : []), ...(atRoot && mission.readOnly && boundary.sandboxed ? hostWritten(this.paths) : []), ...(lease?.kind === 'workspace' ? [WRITER_LOCK_FILE, WRITER_LOCK_TRANSIENT] : []), ...(scratch ? [SCRATCH_DIR] : [])];
    const manifestBefore = takeManifest(mission.cwd, { exclude: manifestExclude });
    this.setStatus(mission.id, 'RUNNING', { startedAt: now() });
    this.audit?.record('mission.started', { id: mission.id, taskId: mission.taskId, provider: provider.id, selection, resume: Boolean(mission.resumeSessionId), readOnly: mission.readOnly, complexity: mission.complexity ?? null, model: tuning?.model ?? null, effort: tuning?.effort ?? null, role: tuning?.role ?? null }, actor);
    const started = Date.now();
    // Live monitoring: progress is persisted at most once per second so status commands can follow it.
    const progress = { events: 0, lastEvent: null, tools: 0, filesChanged: [], sessionId: null };
    let lastSave = 0;
    const save = (force) => {
      if (!force && Date.now() - lastSave < 1000) return;
      lastSave = Date.now();
      try { this.state.update('missions', mission.id, (m) => { m.progress = { ...progress, updatedAt: now() }; if (progress.sessionId && !m.sessionId) m.sessionId = progress.sessionId; return m; }); } catch { /* monitoring never breaks execution */ }
    };
    const handle = (ev) => {
      progress.events++; progress.lastEvent = { type: ev.type, at: ev.at, ...(ev.tool ? { tool: ev.tool } : {}) };
      if (ev.type === 'session.started' && ev.sessionId) { progress.sessionId = ev.sessionId; save(true); }
      if (ev.type === 'tool.started') progress.tools++;
      if (ev.type === 'file.changed') for (const fc of ev.files ?? []) if (!progress.filesChanged.includes(fc.path)) progress.filesChanged.push(fc.path);
      save(false);
      onEvent?.(ev);
    };
    let raw;
    try {
      raw = await provider.execute(mission, {
        sandbox: boundary.sandbox,
        dir, cwd: mission.cwd, projectRoot: this.paths.root, signal, timeoutMs: timeoutMs ?? this.config.resources?.taskTimeoutMs ?? 600000, extension: timeoutExtension(this.config),
        resumeSessionId: mission.resumeSessionId ?? null, readOnly: Boolean(mission.readOnly), onEvent: handle,
        onSpawn: (child) => { this.children.set(mission.id, child); this.state.update('missions', mission.id, (m) => { m.pid = child.pid; return m; }); },
      });
    } finally {
      this.children.delete(mission.id);
      await boundary.close();
      // Removed while the workspace is still held: the next writing mission makes its own.
      closeScratch(scratch);
      lease?.release();
    }
    const diff = diffManifests(manifestBefore, takeManifest(mission.cwd, { exclude: manifestExclude }), { sensitiveExtra: this.config.security?.sensitiveWorkspacePaths ?? [] });
    // A mission that continues an interrupted one answers for what that one changed too.
    const workspaceDiff = withCarried(diff, mission.carried);
    save(true);
    // Changes are observed from the integrity manifest (content hashes; untracked, ignored and hidden
    // files included), not from git status, and never from the agent's own report.
    const observedChanges = workspaceDiff.files.filter((f) => !f.startsWith(`${this.paths.workspaceDir}/`) || workspaceDiff.sensitive.includes(f));
    const changes = {
      workspace: { added: workspaceDiff.added, deleted: workspaceDiff.deleted, modified: workspaceDiff.modified, renamed: workspaceDiff.renamed, special: workspaceDiff.special, complete: workspaceDiff.complete, limitations: workspaceDiff.limitations },
      // Executable configuration changed by the agent: never accepted without a human review (V-04).
      sensitiveConfigChanges: workspaceDiff.sensitive.length ? workspaceDiff.sensitive : null,
      observedChanges,
      // R-2: normalized directory matching, no prefix or link tricks (core/validation/scope.mjs).
      outOfScope: outOfScopeOf(observedChanges, mission.files, { root: mission.cwd, dirs: workspaceDiff.dirs ?? [] }),
      dirs: workspaceDiff.dirs ?? [],
    };
    const current = this.state.get('missions', mission.id);
    if (current.status === 'CANCELLED') return { mission: current, status: 'CANCELLED', raw };
    this.resources?.record({ kind: 'agent', provider: provider.id, model: tuning?.model ?? provider.config.model ?? 'provider-default', taskId: mission.taskId, missionId: mission.id, purpose: mission.kind, usage: raw.usage, pricing: null, durationMs: Date.now() - started, outcome: raw.error || raw.exitCode !== 0 ? 'error' : 'success' });
    const errorInfo = raw.errorInfo ?? null;
    const resumable = (sessionId) => Boolean(sessionId && provider.supports('sessionContinuation') && provider.config.sessionPersistence !== false);
    if (raw.cancelled) { this.setStatus(mission.id, 'CANCELLED', { reason: 'cancelled', sessionId: raw.sessionId, errorClass: 'CANCELLED', verification: changes, resumable: resumable(raw.sessionId) }); return { mission: this.state.get('missions', mission.id), status: 'CANCELLED', raw }; }
    if (raw.timedOut) {
      // The changes are kept with the mission: whoever continues it answers for them.
      this.setStatus(mission.id, 'TIMED_OUT', { reason: `execution timeout${sleptText(raw.sleptMs)}`, sessionId: raw.sessionId, errorClass: 'TIMEOUT', resumable: resumable(raw.sessionId), verification: changes });
      this.audit?.record('mission.finished', { id: mission.id, status: 'TIMED_OUT', sessionId: raw.sessionId }, actor);
      return { mission: this.state.get('missions', mission.id), status: 'TIMED_OUT', raw };
    }
    const result = parseResultBlock(raw.text);
    const verification = {
      ...changes,
      providerExitCode: raw.exitCode, providerError: raw.error ?? null, errorClass: errorInfo?.class ?? null, resultBlock: result ? 'PRESENT' : missingResultReason(raw.text) === UNREADABLE_RESULT ? 'UNREADABLE' : 'MISSING',
      claimedChanges: result?.filesChanged ?? null,
      unclaimedChanges: observedChanges && result?.filesChanged ? observedChanges.filter((f) => !result.filesChanged.includes(f)) : null,
      // A read-only mission (review) must not change anything.
      readOnlyViolation: mission.readOnly && workspaceDiff.changed ? workspaceDiff.files : null,
      costUsdReportedByProvider: raw.usage?.costUsdReportedByProvider ?? null,
    };
    atomicWriteJson(join(dir, 'result.json'), { raw: { exitCode: raw.exitCode, error: raw.error, errorInfo, sessionId: raw.sessionId, usage: raw.usage, events: raw.events }, result, verification, selection }, 0o600);
    // S-3: the provider's per-mission cap (claude --max-budget-usd) is a SOFT cap, checked
    // by the CLI after a model turn, so the reported cost can exceed it by about one turn. KELVYRON
    // marks such a mission BUDGET_EXCEEDED (never COLLECTED, whatever the agent reported) and refuses
    // continuations and further workflow steps after it.
    const budget = budgetCheck(provider, raw);
    if (budget.exceeded) verification.budget = budget;
    const ok = raw.exitCode === 0 && !raw.error && result && !verification.readOnlyViolation && !budget.exceeded;
    const status = ok ? 'COLLECTED' : budget.exceeded ? 'BUDGET_EXCEEDED' : 'FAILED';
    // An agent that stopped by itself without a result: its own error message, not "no result block".
    const early = !result && (!raw.error || raw.error === 'no result event in stream') ? earlyStopReason(raw) : null;
    // The network when the proxy could not reach the provider, whatever the agent concluded from it.
    const lost = !ok && !result && !budget.exceeded && (errorInfo?.class === 'NETWORK' || (boundary.info?.egressStats?.unreachable > 0 && [undefined, 'AGENT_ERROR', 'PROVIDER_ERROR', 'UNKNOWN'].includes(errorInfo?.class)));
    const errorClass = ok ? null : budget.exceeded ? 'BUDGET' : lost ? 'NETWORK' : (errorInfo?.class ?? (result ? 'AGENT_ERROR' : 'INVALID_OUTPUT'));
    // Its own words first, when it lost the network: an agent blames the proxy and its credentials.
    const reason = ok ? undefined : budget.exceeded ? budget.reason : (verification.readOnlyViolation ? `read-only mission changed files: ${verification.readOnlyViolation.join(', ')}` : lost ? `the network connection was lost before the agent finished (computer asleep or offline)${sleptText(raw.sleptMs)}. Your account and its credentials are not the cause. The agent reported: ${String(early ?? raw.error ?? 'no result').slice(0, 300)}` : early ?? raw.error ?? (result ? `exit ${raw.exitCode}` : missingResultReason(raw.text)));
    this.setStatus(mission.id, status, { sessionId: raw.sessionId, finishedAt: now(), verification, usage: raw.usage, errorClass, retryable: ok || budget.exceeded ? false : (lost || Boolean(errorInfo?.retryable)) && !observedChanges?.length, resumable: resumable(raw.sessionId), reason });
    if (budget.exceeded) this.audit?.record('mission.budget_exceeded', { id: mission.id, taskId: mission.taskId, provider: provider.id, capUsd: budget.capUsd, reportedCostUsd: budget.reportedCostUsd, enforcement: 'provider-soft-cap' }, actor);
    this.audit?.record('mission.finished', { id: mission.id, status, exitCode: raw.exitCode, sessionId: raw.sessionId, errorClass: errorInfo?.class ?? null, provider: provider.id }, actor);
    return { mission: this.state.get('missions', mission.id), status, result, verification, text: raw.text, raw };
    } finally { taskLock.release(); }
  }

  // Continues a finished mission's agent session with a follow-up message (same provider, same
  // working directory). Requires its own agent.execute authorization like any mission.
  async continue(missionId, message, { actor = 'human', timeoutMs, signal, onEvent, carry = false } = {}) {
    const prev = this.state.get('missions', missionId);
    if (!prev) throw new KelvyronError('NOT_FOUND', `Mission ${missionId} not found`);
    if (ACTIVE.includes(prev.status)) throw new KelvyronError('CONFLICT', `Mission ${missionId} is still ${prev.status}`);
    if (!prev.sessionId) throw new KelvyronError('VALIDATION', `Mission ${missionId} has no recorded session to continue`);
    if (!message?.trim()) throw new KelvyronError('USAGE', 'A follow-up message is required');
    const task = this.state.get('tasks', prev.taskId);
    // M3: only a task that is still open can be continued; its earlier validation no longer holds.
    if (!task) throw new KelvyronError('NOT_FOUND', `Task ${prev.taskId} of mission ${missionId} no longer exists; continuation refused`);
    if (['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(task.status)) throw new KelvyronError('CONFLICT', `Task ${task.id} is ${task.status}; a closed task cannot be continued. Create a new task instead.`);
    // S-3: no continuation after a budget overrun anywhere in the session chain, nor
    // once the chain's cumulative reported cost has reached the per-mission cap.
    const chain = this.sessionChain(prev);
    const over = chain.find((m) => m.status === 'BUDGET_EXCEEDED');
    if (over) throw new KelvyronError('CONFLICT', `Mission ${over.id} exceeded its budget (BUDGET_EXCEEDED); continuation refused. Create a new task, or raise the budget and start a new mission.`);
    const cap = budgetCap(this.providers.get(prev.provider));
    const spent = chain.reduce((a, m) => a + (Number(m.usage?.costUsdReportedByProvider) || 0), 0);
    if (cap && spent >= cap) throw new KelvyronError('CONFLICT', `Session chain of mission ${missionId} already reported ${spent.toFixed(4)} USD, at or over the ${cap} USD per-mission cap; continuation refused`);
    if (!existsSync(prev.cwd)) throw new KelvyronError('CONFLICT', `The working directory of mission ${missionId} no longer exists; continuation refused`);
    if (task.validation) this.state.update('tasks', task.id, (t) => { t.validation = { ...t.validation, stale: true, staleReason: `continued by mission after ${missionId}` }; return t; });
    const m = this.create(task, { provider: prev.provider, cwd: prev.cwd, isolation: prev.isolation, kind: prev.kind, readOnly: prev.readOnly, parentMissionId: prev.id, resumeSessionId: prev.sessionId, message, complexity: prev.complexity ?? null });
    // What an unfinished mission, or one that ended on a question (carry), changed was never accepted:
    // it is checked with this one.
    if ((carry || prev.status !== 'COLLECTED') && prev.verification?.observedChanges) m.carried = prev.verification;
    return this.execute(m, { actor, preferredProvider: prev.provider, timeoutMs, signal, task: { ...task, executionPolicy: { ...(task.executionPolicy ?? {}), provider: prev.provider } }, onEvent });
  }

  // The mission and its ancestors through parentMissionId (cycle-safe).
  sessionChain(m) {
    const out = []; const seen = new Set();
    for (let cur = m; cur && !seen.has(cur.id) && out.length < 1000; cur = cur.parentMissionId ? this.state.get('missions', cur.parentMissionId) : null) { seen.add(cur.id); out.push(cur); }
    return out;
  }

  // Human-driven interactive session (audit N-06). Same lifecycle as a managed mission, minus the
  // structured result: authorization, shared boundary (sandbox, broker, egress proxy, private home),
  // workspace lock, integrity manifest before and after, sensitive-change review, and cleanup on
  // every exit path. The session is spawned asynchronously so the broker and proxy (served by this
  // event loop) stay alive; a supervisor ends the session if either stops answering.
  async runInteractive(mission, { provider, command, actor = 'human', stdio = 'inherit', signal, hostEnv = process.env, superviseMs = 1000 } = {}) {
    // A refused session ends FAILED (PERMISSION_DENIED) like a managed mission, instead of staying CREATED.
    try {
      this.guard.authorize({ action: 'agent.execute', target: `task:${mission.taskId}` }, actor);
    } catch (e) { this.setStatus(mission.id, 'FAILED', { reason: 'not authorized', errorClass: 'PERMISSION_DENIED', interactive: true }); throw e; }
    this.setStatus(mission.id, 'VALIDATED', { provider: provider.id, interactive: true });
    const boundary = await openAgentBoundary({ config: this.config, paths: this.paths, audit: this.audit, guard: this.guard, mission, provider, hostEnv, readOnly: Boolean(mission.readOnly) })
      .catch((e) => { this.setStatus(mission.id, 'FAILED', { reason: e.message.slice(0, 300), errorClass: 'PERMISSION_DENIED' }); throw e; });
    if (!boundary.sandboxed) { await boundary.close(); this.setStatus(mission.id, 'FAILED', { reason: 'interactive sessions require the agent sandbox', errorClass: 'PERMISSION_DENIED' }); throw new KelvyronError('UNAUTHORIZED', 'Interactive sessions run only inside the agent sandbox'); }
    let lease = null; let child = null; let supervisor = null; let failure = null;
    const atRoot = realOf(mission.cwd) === realOf(this.paths.root);
    // Sandboxed (checked above): in a read-only session the host's own writes are not the agent's.
    const manifestExclude = atRoot ? [`${this.paths.workspaceDir}/worktrees`, ...(mission.readOnly ? hostWritten(this.paths) : [])] : [];
    try {
      lease = mission.readOnly ? null : await this.acquireWorkspace(mission, { signal, timeoutMs: this.config.resources?.workspaceWaitMs ?? 900000 });
      if (lease?.kind === 'workspace') manifestExclude.push(WRITER_LOCK_FILE, WRITER_LOCK_TRANSIENT);
      this.setStatus(mission.id, 'AUTHORIZED', { sandboxed: true, egress: boundary.info?.egress ?? [] });
      if (signal?.aborted) throw new KelvyronError('CONFLICT', 'cancelled before the session started');
      const before = takeManifest(mission.cwd, { exclude: manifestExclude });
      const w = boundary.sandbox.wrap({ command: command.command, args: command.args ?? [], cwd: mission.cwd });
      const { spawn } = await import('node:child_process');
      const { connect } = await import('node:net');
      child = spawn(w.command, w.args, { env: w.env, stdio });
      const killTree = (sig = 'SIGTERM') => {
        try { child.kill(sig); } catch { /* gone */ }
        signalMission(mission.id, sig);
        setTimeout(() => { if (child.exitCode === null && child.signalCode === null) { try { child.kill('SIGKILL'); } catch { /* gone */ } } signalMission(mission.id, 'SIGKILL'); }, 2000).unref();
      };
      child.killTree = killTree;
      this.children.set(mission.id, child);
      this.state.update('missions', mission.id, (m) => { m.pid = child.pid; return m; });
      this.setStatus(mission.id, 'RUNNING', { startedAt: now(), interactive: true });
      this.audit?.record('mission.started', { id: mission.id, taskId: mission.taskId, provider: provider.id, interactive: true }, actor);
      const sockets = [boundary.info?.brokerSocket, boundary.info?.egressSocket].filter(Boolean);
      const probe = (path) => new Promise((ok) => { const c = connect(path, () => { c.destroy(); ok(true); }); c.on('error', () => ok(false)); setTimeout(() => { c.destroy(); ok(false); }, 1500).unref(); });
      supervisor = setInterval(async () => {
        for (const sp of sockets) if (!(await probe(sp))) { failure = `supervision lost (${sp.endsWith('egress.sock') ? 'egress proxy' : 'approval broker'} not answering)`; killTree(); }
      }, superviseMs);
      const onAbort = () => { failure = failure ?? 'cancelled'; killTree(); };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort(); // cancelled before the session started
      const code = await new Promise((ok) => { child.on('close', (c, sig) => ok(c ?? (sig ? 128 : 1))); child.on('error', () => ok(127)); });
      signal?.removeEventListener('abort', onAbort);
      clearInterval(supervisor); supervisor = null;
      const diff = diffManifests(before, takeManifest(mission.cwd, { exclude: manifestExclude }), { sensitiveExtra: this.config.security?.sensitiveWorkspacePaths ?? [] });
      const verification = { workspace: { added: diff.added, modified: diff.modified, deleted: diff.deleted, renamed: diff.renamed, special: diff.special, complete: diff.complete }, observedChanges: diff.files, sensitiveConfigChanges: diff.sensitive.length ? diff.sensitive : null, readOnlyViolation: mission.readOnly && diff.changed ? diff.files : null };
      if (verification.sensitiveConfigChanges) this.audit?.record('task.sensitive_changes', { taskId: mission.taskId, missionId: mission.id, files: diff.sensitive.slice(0, 50) }, 'orchestrator');
      const current = this.state.get('missions', mission.id);
      const ok = code === 0 && !failure && !verification.readOnlyViolation && current.status !== 'CANCELLED';
      if (current.status !== 'CANCELLED') this.setStatus(mission.id, ok ? 'ENDED' : 'FAILED', { reason: ok ? 'interactive session ended; review changes, then submit results' : failure ?? `exit ${code}`, finishedAt: now(), verification, errorClass: ok ? null : (failure?.startsWith('supervision') ? 'SUPERVISION_LOST' : failure === 'cancelled' ? 'CANCELLED' : 'AGENT_ERROR') });
      else this.state.update('missions', mission.id, (m) => { m.verification = verification; return m; });
      this.audit?.record('mission.finished', { id: mission.id, interactive: true, exitCode: code, failure }, actor);
      return { mission: this.state.get('missions', mission.id), exitCode: code, verification };
    } catch (e) {
      if (child && child.exitCode === null) child.killTree?.('SIGKILL');
      const cur = this.state.get('missions', mission.id);
      if (cur && ACTIVE.includes(cur.status)) this.setStatus(mission.id, 'FAILED', { reason: e.message.slice(0, 300), errorClass: e.code === 'CONFLICT' ? 'CONFLICT' : 'AGENT_ERROR' });
      throw e;
    } finally {
      if (supervisor) clearInterval(supervisor);
      this.children.delete(mission.id);
      lease?.release();
      await boundary.close();
    }
  }

  cancel(id, by = 'human') {
    const m = this.state.get('missions', id);
    if (!m) throw new KelvyronError('NOT_FOUND', `Mission ${id} not found`);
    if (!ACTIVE.includes(m.status) && m.status !== AWAITING) throw new KelvyronError('CONFLICT', `Mission ${id} is ${m.status}`);
    const child = this.children.get(id);
    let signalled = false;
    if (child) { (child.killTree ?? ((s) => child.kill(s)))('SIGTERM'); signalled = true; } else {
      // Run by another process (CLI): its group when the pid is still one of our agents, then every
      // process of this mission, forced a little later if any survived.
      if (m.pid && isOurAgent(m.pid)) { try { process.kill(-m.pid, 'SIGTERM'); signalled = true; } catch { try { process.kill(m.pid, 'SIGTERM'); signalled = true; } catch { /* gone */ } } }
      if (signalMission(id, 'SIGTERM')) signalled = true;
      if (signalled) setTimeout(() => signalMission(id, 'SIGKILL'), 3000).unref();
    }
    this.setStatus(id, 'CANCELLED', { reason: `cancelled by ${by}`, signalled, errorClass: 'CANCELLED' });
    this.audit?.record('mission.cancelled', { id, signalled }, by);
    return this.state.get('missions', id);
  }

  events(id, { limit = 50 } = {}) {
    const f = join(this.paths.missions, id, 'events.jsonl');
    return readUntrustedText(f, 64 * 1024 * 1024).trim().split('\n').filter(Boolean).slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }

  list() { return this.state.list('missions').sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
}

// Only signal processes that carry the KELVYRON_MISSION_ID marker in their environment.
function isOurAgent(pid) {
  const f = `/proc/${pid}/environ`;
  if (!existsSync(f)) return false;
  try { const text = readFileSync(f, 'utf8'); return text.includes(`${envName('MISSION_ID')}=`); } catch { return false; }
}

// ", after the computer slept for N min" when it did, else nothing.
const sleptText = (ms) => (ms >= 60000 ? `, after the computer slept for ${Math.round(ms / 60000)} min during the run` : '');

// The changes of this run together with those of the unfinished mission it continues (verification).
function withCarried(diff, before) {
  if (!before) return diff;
  const both = (a, b) => [...new Set([...(a ?? []), ...(b ?? [])])];
  const w = before.workspace ?? {};
  const files = both(before.observedChanges, diff.files);
  return {
    ...diff, files, changed: diff.changed || files.length > 0,
    added: both(w.added, diff.added), modified: both(w.modified, diff.modified), deleted: both(w.deleted, diff.deleted),
    renamed: [...(w.renamed ?? []), ...(diff.renamed ?? [])], special: both(w.special, diff.special),
    complete: diff.complete && w.complete !== false, limitations: both(w.limitations, diff.limitations),
    sensitive: both(before.sensitiveConfigChanges, diff.sensitive), dirs: both(before.dirs, diff.dirs),
  };
}
