// Orchestrator: interprets requests, selects mode and workflows, loads context, assigns agents,
// dispatches tasks to executors, validates results and enforces policy deterministically. AI may
// recommend; the Orchestrator decides what is allowed.
import { join } from 'node:path';
import { existsSync, writeFileSync, mkdirSync, chmodSync, realpathSync, lstatSync } from 'node:fs';
import { BootstrapError } from '../util/errors.mjs';
import { now, newId } from '../util/ids.mjs';
import { atomicWriteJson, readJson } from '../util/fs.mjs';
import { discover } from '../../discovery/discovery-engine.mjs';
import { gatesForTask } from '../validation/quality-gates.mjs';
import { planBatch, runPool } from '../parallelism/scheduler.mjs';
import { WORK_SCHEMA, EVIDENCE_RULES } from './work-schema.mjs';
import { checkFindingSources, researchCapability } from '../../adapters/research/research.mjs';
import { missionPrompt } from '../../adapters/agent-providers/base.mjs';
import { CONFIG_VERSION, readProjectConfigOnce, writeTrustedProjectConfig, fileDigest } from '../config/config.mjs';
import { renderActive } from '../reporting/reports.mjs';
import { outOfScope as outOfScopeOf } from '../validation/scope.mjs';

const AI_TYPES = new Set(['analysis', 'planning', 'document', 'deliverable', 'research', 'review']);
const AGENT_TYPES = new Set(['implementation', 'code-change', 'test-fix', 'refactor', 'operation', 'code-review']);
const COMPLEXITY = { planning: 'high', analysis: 'medium', review: 'medium', deliverable: 'medium', research: 'medium', document: 'low' };

// Worktree location (audit N-10): <root>/.bootstrap/worktrees/<taskId>, where every component is a
// real directory owned by this user (never a symbolic link an agent could have planted), the
// task id is a plain name, and the target does not exist yet. Returns the canonical path.
function safeWorktreePath(root, taskId) {
  if (!/^[A-Za-z0-9_.-]+$/.test(taskId) || taskId.startsWith('.')) throw new BootstrapError('INVALID_INPUT', `invalid task id for a worktree: ${taskId}`);
  const base = realpathSync(root);
  let cur = base;
  for (const part of ['.bootstrap', 'worktrees']) {
    cur = join(cur, part);
    if (!existsSync(cur)) mkdirSync(cur, { mode: 0o700 });
    const st = lstatSync(cur);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid()) throw new BootstrapError('UNAUTHORIZED', `${cur} is not a real directory owned by this user (possible symbolic link planted in the workspace); worktree refused`);
  }
  const target = join(cur, taskId);
  if (existsSync(target) || (() => { try { lstatSync(target); return true; } catch { return false; } })()) throw new BootstrapError('CONFLICT', `${target} already exists; worktree refused`);
  return target;
}

export class Orchestrator {
  constructor(rt) { this.rt = rt; }

  // ---------- project lifecycle ----------
  project() { return this.rt.state.getSingleton('project'); }
  requireProject() {
    const p = this.project();
    if (!p) throw new BootstrapError('NOT_FOUND', 'Bootstrap is not initialized in this directory. Run "bootstrap init".');
    return p;
  }
  profile() { return this.rt.state.getSingleton('profile'); }

  async init({ mode, name, objective, actor = 'human' } = {}) {
    const rt = this.rt;
    const existing = this.project();
    if (existing) return { project: existing, created: false };
    const quick = await discover(rt.root, { git: rt.git, probeTools: false, maxFiles: 2000 });
    const chosen = mode ?? (quick.classification.types.includes('EMPTY_WORKSPACE') ? 'GENERIC_MODE' : quick.recommendedMode);
    if (!['GENERIC_MODE', 'PROJECT_MODE', 'STARTUP_MODE', 'CUSTOM_MODE'].includes(chosen)) throw new BootstrapError('VALIDATION', `Unknown mode ${chosen}`);
    mkdirSync(rt.paths.base, { recursive: true });
    if (rt.paths.layout === 'protected') markProtectedBase(rt.paths);
    // Created now, so it is mounted read-only in every main-workspace mission (audit N-10).
    // Two processes may initialize the same workspace at once: an existing real directory is fine,
    // anything else (a link, a file) is refused.
    { const wt = join(rt.paths.base, 'worktrees');
      try { mkdirSync(wt, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      if (!lstatSync(wt).isDirectory()) throw new BootstrapError('INTEGRITY', `${wt} is not a directory`); }
    if (!existsSync(join(rt.paths.base, '.gitignore'))) writeFileSync(join(rt.paths.base, '.gitignore'), 'locks/\nlogs/\nmissions/\nbackups/\ncheckpoints/\nworktrees/\n');
    // The storage backend chosen now is pinned in the project config so it never changes silently.
    const storage = { backend: rt.config.storage?.resolved ?? 'file' };
    // Trust is never inferred from the files present (audit C41-02). Only a config file that this
    // init creates is trusted automatically (its content is Bootstrap's own). A file that already
    // existed (for example shipped by a cloned repository) keeps its current trust state: trusted
    // only if a human trusted exactly these bytes before; otherwise it stays untrusted until
    // "bootstrap config trust" (passphrase). "init --yes" does not change this.
    let initWarning = null;
    const once = readProjectConfigOnce(rt.root, rt.env);
    if (once.missing) {
      writeTrustedProjectConfig(rt.root, rt.env, { configVersion: CONFIG_VERSION, mode: chosen, storage });
    } else {
      const wasTrusted = once.trusted && existsSync(rt.paths.configIntegrity);
      const c = once.cfg && typeof once.cfg === 'object' && !Array.isArray(once.cfg) ? once.cfg : null;
      if (wasTrusted && c && (!c.mode || !c.storage?.backend)) {
        writeTrustedProjectConfig(rt.root, rt.env, { ...c, mode: c.mode ?? chosen, storage: { ...c.storage, backend: c.storage?.backend ?? storage.backend } });
      }
      if (!wasTrusted) initWarning = `The existing ${rt.paths.config} is not trusted: commands and executable settings in it are ignored. Review it, then run "bootstrap config trust" yourself.`;
    }
    if (initWarning) rt.audit.record('config.untrusted_at_init', { file: rt.paths.config, digest: fileDigest(rt.paths.config) }, 'system');
    rt.config.mode = chosen;
    const project = rt.state.setSingleton('project', { name: name ?? quick.identity.name.value, root: rt.root, mode: chosen, objective: objective ?? null, activeWorkflowRun: null, bootstrapVersion: rt.version, createdAt: now(), updatedAt: now() });
    rt.audit.record('project.initialized', { mode: chosen, classification: quick.classification.types }, actor);
    this.refreshActive();
    return { project, created: true, classification: quick.classification, ...(initWarning ? { warnings: [initWarning] } : {}) };
  }

  setMode(mode, actor = 'human') {
    this.requireProject();
    if (!['GENERIC_MODE', 'PROJECT_MODE', 'STARTUP_MODE', 'CUSTOM_MODE'].includes(mode)) throw new BootstrapError('VALIDATION', `Unknown mode ${mode}`);
    const once = readProjectConfigOnce(this.rt.root, this.rt.env);
    if (once.unreadable || (!once.missing && !once.cfg)) throw new BootstrapError('INTEGRITY', `${this.rt.paths.config} is unreadable or not valid JSON; fix it by hand`);
    const cfg = once.cfg ?? { configVersion: CONFIG_VERSION };
    if (once.trusted) writeTrustedProjectConfig(this.rt.root, this.rt.env, { ...cfg, mode });
    else atomicWriteJson(this.rt.paths.config, { ...cfg, mode });
    this.rt.config.mode = mode;
    this.rt.state.update('project', 'current', (p) => ({ ...p, mode, updatedAt: now() }));
    this.rt.audit.record('project.mode', { mode }, actor);
    this.refreshActive();
    return mode;
  }

  async discover({ probeTools = true, checkProviders = true } = {}) {
    const rt = this.rt;
    const aiProviders = [];
    if (checkProviders) {
      for (const [id, p] of rt.aiProviders) aiProviders.push({ id, remote: p.remote, configured: p.isConfigured(), health: p.isConfigured() ? await p.health() : { status: 'NOT_CONFIGURED' } });
    }
    const agentProviders = checkProviders ? [...rt.agentProviders.values()].map((p) => p.describe()) : [];
    const profile = await discover(rt.root, { git: rt.git, configuredMode: rt.config.mode, aiProviders, agentProviders, probeTools });
    profile.research = researchCapability({ sources: rt.sources });
    profile.mode = rt.config.mode;
    if (this.project()) {
      rt.state.setSingleton('profile', profile);
      rt.state.transact(['capabilities'], (s) => { s.capabilities = Object.fromEntries(profile.capabilities.map((c) => [c.id, { ...c, updatedAt: now() }])); });
      rt.audit.record('discovery.completed', { types: profile.classification.types, files: profile.stats.files });
      this.refreshActive();
    }
    return profile;
  }

  // ---------- planning ----------
  chooseWorkflow(profile) {
    const mode = this.rt.config.mode;
    if (mode === 'STARTUP_MODE') return 'startup-launch';
    if (mode === 'PROJECT_MODE') return profile?.classification?.types?.includes('SOFTWARE_PROJECT') ? 'software-delivery' : 'project-discovery';
    return 'generic-plan';
  }

  async plan(objective, { workflowId, actor = 'human', inputs = {} } = {}) {
    if (!objective || !String(objective).trim()) throw new BootstrapError('VALIDATION', 'An objective is required');
    this.requireProject();
    const profile = this.profile() ?? await this.discover({ probeTools: false, checkProviders: false });
    const wf = workflowId ?? this.chooseWorkflow(profile);
    const run = this.rt.workflows.start(wf, { inputs: { objective, ...inputs }, mode: this.rt.config.mode, profile, objective, startedBy: actor });
    this.rt.state.update('project', 'current', (p) => ({ ...p, objective, activeWorkflowRun: run.id, updatedAt: now() }));
    for (const id of new Set(this.rt.tasks.list({ workflowRunId: run.id }).map((t) => t.assignedAgent).filter(Boolean))) this.rt.agents.activate(id, 'orchestrator');
    this.refreshActive();
    return { run, tasks: this.rt.tasks.list({ workflowRunId: run.id }) };
  }

  // ---------- execution ----------
  executorFor(task) {
    if (task.type === 'gate') return 'gate';
    if (task.type === 'discovery') return 'discovery';
    if (task.type === 'validation') return 'validation';
    if (task.type === 'consolidation') return 'consolidation';
    if (AGENT_TYPES.has(task.type)) return 'agent';
    if (AI_TYPES.has(task.type)) return 'ai';
    return 'ai';
  }

  // Planned provider for scheduling only (no health check): explicit choices, else "auto".
  plannedAgentProvider(task) {
    const cfg = this.rt.config.providers?.agents ?? {};
    return task.executionPolicy?.provider ?? (task.assignedAgent ? cfg.assignments?.[task.assignedAgent] : null) ?? cfg.default ?? 'auto';
  }
  // Global agent session limit plus one limit per provider (providers.agents.<id>.maxConcurrent,
  // default 1), so missions on different providers can run in parallel when their files do not overlap.
  agentLimits() {
    const cfg = this.rt.config.providers?.agents ?? {};
    const limits = { agent: this.rt.config.resources.maxAgentSessions, 'agent:auto': 1 };
    for (const id of this.rt.agentProviders.keys()) limits[`agent:${id}`] = cfg[id]?.maxConcurrent ?? 1;
    return limits;
  }

  unblockApproved(runId) {
    for (const t of this.rt.tasks.list({ status: 'BLOCKED', workflowRunId: runId })) {
      const m = t.blockedReason?.match(/^awaiting approval (apr-[\w-]+)/);
      if (!m) continue;
      const a = this.rt.approvals.list().find((x) => x.id === m[1]);
      if (a?.status === 'APPROVED') this.rt.tasks.unblock(t.id, 'orchestrator');
      if (a && ['REJECTED', 'REVOKED', 'EXPIRED'].includes(a.status)) {
        this.rt.tasks.unblock(t.id, 'orchestrator');
      }
    }
  }

  async runTask(taskId, { actor = 'orchestrator', signal } = {}) {
    const rt = this.rt;
    let task = rt.tasks.get(taskId);
    if (task.status === 'BLOCKED') { this.unblockApproved(task.workflowRunId); task = rt.tasks.get(taskId); }
    if (task.status !== 'READY') throw new BootstrapError('CONFLICT', `Task ${taskId} is ${task.status}${task.blockedReason ? ` (${task.blockedReason})` : ''}; only READY tasks can run`);
    const executor = this.executorFor(task);
    if (executor === 'agent' && rt.config.interaction === 'AGENT_FIRST') {
      return { taskId, status: 'READY', note: 'AGENT_FIRST: claim this task in the agent session with "bootstrap task start"' };
    }
    if (task.assignedAgent && !rt.agents.inScope(task.assignedAgent, task.type)) throw new BootstrapError('UNAUTHORIZED', `Agent ${task.assignedAgent} is not scoped for task type ${task.type}`);
    const executionId = newId('exe');
    task = rt.tasks.claim(taskId, { by: actor, executionId });
    if (task.assignedAgent) rt.agents.assign(task.assignedAgent, taskId, task.type);
    const started = Date.now();
    let outcome;
    try {
      const out = await this[`exec_${executor}`](task, { actor, signal });
      if (out.blocked) {
        rt.tasks.block(taskId, out.blocked, actor);
        outcome = { taskId, status: 'BLOCKED', reason: out.blocked };
      } else if (out.failed) {
        rt.tasks.setResult(taskId, { executor, output: out.output ?? null, error: out.failed, finishedAt: now() });
        rt.tasks.transition(taskId, 'FAILED', { by: actor, reason: out.failed });
        outcome = { taskId, status: 'FAILED', reason: out.failed, ...(out.budgetExceeded ? { budgetExceeded: true } : {}) };
      } else {
        outcome = await this.finalize(task, executor, out, actor);
      }
    } catch (e) {
      outcome = this.handleError(task, e, actor);
    } finally {
      if (task.assignedAgent) rt.agents.release(task.assignedAgent, taskId, outcome?.status ?? 'FAILED');
    }
    rt.logger.metric('task.duration_ms', Date.now() - started, { taskId, executor, status: outcome.status });
    if (task.workflowRunId) rt.workflows.refresh(task.workflowRunId);
    this.refreshActive();
    return outcome;
  }

  handleError(task, e, actor) {
    const rt = this.rt;
    if (e.code === 'UNAUTHORIZED' && e.details?.action) {
      const req = rt.approvals.request({ action: e.details.action, target: e.details.target, environment: 'local', reason: `Required to run task ${task.id}: ${task.title}`, requestedBy: actor });
      rt.tasks.block(task.id, `awaiting approval ${req.id} (${e.details.action} on ${e.details.target})`, actor);
      return { taskId: task.id, status: 'BLOCKED', reason: `awaiting approval ${req.id}`, approval: req.id };
    }
    if (e.code === 'PROVIDER' && (e.details?.kind === 'NOT_CONFIGURED' || /No Agent Execution Provider/.test(e.message))) {
      rt.tasks.block(task.id, `provider unavailable: ${e.message}`, actor);
      return { taskId: task.id, status: 'BLOCKED', reason: e.message };
    }
    rt.tasks.setResult(task.id, { error: e.message, details: e.details ?? null, finishedAt: now() });
    rt.tasks.transition(task.id, 'FAILED', { by: actor, reason: e.message.slice(0, 300) });
    rt.audit.record('task.failed', { id: task.id, error: e.message }, actor);
    return { taskId: task.id, status: 'FAILED', reason: e.message };
  }

  // Moves an executed task through REVIEW and validation to COMPLETED/FAILED, or leaves it in REVIEW.
  async finalize(task, executor, out, actor) {
    const rt = this.rt;
    rt.tasks.setResult(task.id, { executor, output: out.output, deliverable: out.deliverable ?? null, provider: out.provider ?? null, verification: out.verification ?? null, finishedAt: now() });
    rt.tasks.transition(task.id, 'REVIEW', { by: actor, reason: 'execution finished' });
    const fresh = rt.tasks.get(task.id);
    const workdir = out.verification?.worktree ?? rt.root;
    const checks = [...gatesForTask(fresh, rt.config, this.profile()).map((c) => (c.method === 'command' ? { ...c, cwd: c.cwd ?? workdir } : c.method === 'files' && c.gateId === 'criteria:files-exist' ? { ...c, root: workdir } : c)), ...(out.checks ?? [])];
    const result = await rt.validation.run(`task:${task.id}`, checks, out.output);
    rt.tasks.setValidation(task.id, { status: result.status, results: result.results, validatedAt: now() });
    if (task.assignedAgent) rt.bus.send({ type: 'VALIDATION_RESULT', from: 'orchestrator', to: task.assignedAgent, taskId: task.id, payload: { status: result.status } });
    // Executable configuration changed by the agent (editor tasks, agent CLI settings, package
    // scripts, build or CI files...): never completed automatically, a human must review it (V-04).
    const sensitive = out.verification?.sensitiveConfigChanges ?? null;
    if (sensitive?.length && result.status !== 'FAIL') {
      rt.audit.record('task.sensitive_changes', { id: task.id, files: sensitive.slice(0, 50) }, actor);
      return { taskId: task.id, status: 'REVIEW', validation: result.status, sensitiveConfigChanges: sensitive, note: `executable configuration changed (${sensitive.slice(0, 5).join(', ')}${sensitive.length > 5 ? ', ...' : ''}): requires human review: bootstrap task review <id> --accept|--reject` };
    }
    if (result.status === 'PASS' && !fresh.executionPolicy?.humanReview) {
      rt.tasks.transition(task.id, 'COMPLETED', { by: actor, reason: 'validation PASS' });
      return { taskId: task.id, status: 'COMPLETED', validation: 'PASS', deliverable: out.deliverable?.id };
    }
    if (result.status === 'FAIL') {
      rt.tasks.transition(task.id, 'FAILED', { by: actor, reason: 'validation FAIL' });
      return { taskId: task.id, status: 'FAILED', validation: 'FAIL', failures: result.results.filter((r) => r.result === 'FAIL').map((r) => `${r.method}: ${JSON.stringify(r.evidence).slice(0, 300)}`) };
    }
    return { taskId: task.id, status: 'REVIEW', validation: result.status, note: 'requires human review: bootstrap task review <id> --accept|--reject' };
  }

  async runWorkflow(runId, { maxTasks = 100, actor = 'orchestrator', signal, onProgress } = {}) {
    const rt = this.rt;
    rt.workflows.getRun(runId);
    const recovery = rt.recovery.recover();
    const outcomes = [];
    let executed = 0;
    for (;;) {
      if (signal?.aborted) break;
      this.unblockApproved(runId);
      const ready = rt.tasks.ready(runId).filter((t) => !(this.executorFor(t) === 'agent' && rt.config.interaction === 'AGENT_FIRST'));
      if (!ready.length || executed >= maxTasks) break;
      const { selected } = planBatch(ready.slice(0, maxTasks - executed), [], {
        maxConcurrency: rt.config.resources.maxConcurrency,
        providerLimits: this.agentLimits(), providerOf: (t) => (this.executorFor(t) === 'agent' ? ['agent', `agent:${this.plannedAgentProvider(t)}`] : null),
      });
      const results = await runPool(selected, (t) => this.runTask(t.id, { actor, signal }), { concurrency: selected.length, signal });
      for (const r of results) {
        const o = r.status === 'fulfilled' ? r.value : { status: 'ERROR', reason: r.reason?.message };
        outcomes.push(o); onProgress?.(o);
      }
      executed += selected.length;
      // Cycle 2.14 (S-3): a budget overrun stops the workflow; no further step is started.
      if (results.some((r) => r.status === 'fulfilled' && r.value.budgetExceeded)) { rt.audit.record('workflow.stopped', { runId, reason: 'mission budget exceeded' }, actor); break; }
      if (!results.some((r) => r.status === 'fulfilled' && r.value.status === 'COMPLETED')) break;
    }
    const run = rt.workflows.refresh(runId);
    this.refreshActive();
    return { run, outcomes, recovery };
  }

  // ---------- executors ----------
  async exec_discovery() {
    const profile = await this.discover();
    const output = {
      summary: `Classified as ${profile.classification.types.join(', ')} (confidence ${profile.classification.confidence}); ${profile.stats.files} files scanned.`,
      content: JSON.stringify({ classification: profile.classification, stack: profile.stack, risks: profile.risks }, null, 2),
      criteria: [{ criterion: 'Project profile persisted', met: true, evidence: `profile stored in project state (${this.rt.state.storage.kind ?? 'file'} storage) at ${profile.generatedAt}` }],
      findings: [],
    };
    return { output, checks: [{ method: 'nonEmpty' }] };
  }

  async exec_gate(task, { actor }) {
    const rt = this.rt;
    const target = `gate:${task.workflowRunId ?? 'adhoc'}:${task.gate ?? task.id}`;
    const all = rt.approvals.list().filter((a) => a.action === 'decision.approve' && a.target === target);
    const rejected = all.find((a) => a.status === 'REJECTED' || a.status === 'REVOKED');
    const decision = rt.guard.check({ action: 'decision.approve', target });
    if (decision.allowed && decision.approvalId) {
      const used = rt.approvals.consume(decision.approvalId, actor);
      rt.knowledge.add({ kind: 'strategic-decision', statement: `${task.title}: approved`, provenance: { source: 'human', by: used.approver.name, approvalId: used.id, taskId: task.id } });
      rt.bus.send({ type: 'DECISION', from: used.approver.name, to: 'orchestrator', taskId: task.id, payload: { decision: 'APPROVED', rationale: used.history.find((h) => h.event === 'APPROVED')?.reason ?? 'approved by human owner' } });
      return { output: { summary: `Approved by ${used.approver.name} via ${used.approver.channel} (${used.id})`, decision: 'APPROVED', approvalId: used.id,
        criteria: task.acceptanceCriteria.map((c) => ({ criterion: c, met: true, evidence: `human approval ${used.id}` })) },
      checks: [{ method: 'human', review: { accepted: true, reviewer: used.approver.name, note: used.id } }] };
    }
    if (rejected && !all.some((a) => a.status === 'PENDING' || a.status === 'APPROVED')) return { failed: `decision gate ${task.gate} was ${rejected.status.toLowerCase()} by a human (${rejected.id})` };
    const req = rt.approvals.request({ action: 'decision.approve', target, environment: 'local', scope: task.title, reason: `Decision gate: ${task.title}`, requestedBy: actor });
    return { blocked: `awaiting approval ${req.id} (decision gate ${task.gate})` };
  }

  // Cross-provider consolidation: collects the implementation and the independent review, compares
  // them, and either completes with a consolidated report or escalates the conflicts to the human
  // owner. Nothing is applied automatically: the review is read-only and no change is merged.
  async exec_consolidation(task, { actor }) {
    const rt = this.rt;
    const deps = task.dependencies.map((id) => rt.tasks.get(id));
    const impl = deps.find((d) => d.type !== 'code-review' && d.result?.output);
    const rev = deps.find((d) => d.type === 'code-review' && d.result?.output);
    if (!impl || !rev) return { failed: 'consolidation needs a completed implementation task and a completed review task' };
    const io = impl.result.output; const ro = rev.result.output;
    const implProvider = impl.result.provider?.provider ?? null; const revProvider = rev.result.provider?.provider ?? null;
    const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const conflicts = [];
    for (const c of io.criteria ?? []) {
      const r = (ro.assessedCriteria ?? ro.criteria ?? []).find((x) => norm(x.criterion) === norm(c.criterion));
      if (r && c.met === true && r.met === false) conflicts.push({ kind: 'criterion-disagreement', criterion: c.criterion, implementer: c.evidence ?? 'met', reviewer: r.evidence ?? 'not met' });
    }
    // M2: agreement must be explicit. A missing or unrecognized verdict, an implementation criterion
    // the reviewer did not assess, or a review by the same provider is never read as agreement.
    const verdict = String(ro.verdict ?? '').toUpperCase();
    if (verdict === 'REQUEST_CHANGES') conflicts.push({ kind: 'review-verdict', detail: `reviewer (${revProvider}) requested changes` });
    else if (verdict !== 'APPROVE') conflicts.push({ kind: 'missing-verdict', detail: `reviewer (${revProvider}) gave no explicit APPROVE verdict (${ro.verdict == null ? 'none' : JSON.stringify(String(ro.verdict).slice(0, 40))})` });
    for (const c of io.criteria ?? []) if (!(ro.assessedCriteria ?? ro.criteria ?? []).some((x) => norm(x.criterion) === norm(c.criterion))) conflicts.push({ kind: 'criterion-not-assessed', criterion: c.criterion });
    if (implProvider && revProvider && implProvider === revProvider) conflicts.push({ kind: 'same-provider-review', detail: `implementation and review both by ${implProvider}: not an independent review` });
    for (const f of ro.findings ?? []) if (String(f.severity).toLowerCase() === 'high') conflicts.push({ kind: 'high-severity-finding', file: f.file ?? null, issue: f.issue, recommendation: f.recommendation ?? null });
    const independent = Boolean(implProvider && revProvider && implProvider !== revProvider);
    const report = {
      summary: conflicts.length ? `${conflicts.length} conflict(s) between implementation (${implProvider}) and review (${revProvider}); escalated to the human owner` : `Implementation (${implProvider}) and independent review (${revProvider}) agree`,
      implementation: { taskId: impl.id, provider: implProvider, missionId: impl.result.verification?.missionId ?? null, summary: io.summary ?? null, filesChanged: io.filesChanged ?? [], observedChanges: impl.result.verification?.observedChanges ?? null },
      review: { taskId: rev.id, provider: revProvider, missionId: rev.result.verification?.missionId ?? null, verdict: ro.verdict ?? null, findings: ro.findings ?? [] },
      independentProviders: independent, conflicts, appliedChanges: [],
    };
    const target = `conflict:${task.workflowRunId ?? 'adhoc'}:${task.id}`;
    if (conflicts.length) {
      const all = rt.approvals.list().filter((a) => a.action === 'decision.approve' && a.target === target);
      const decision = rt.guard.check({ action: 'decision.approve', target });
      if (decision.allowed && decision.approvalId) {
        const used = rt.approvals.consume(decision.approvalId, actor);
        report.resolution = { decision: 'ACCEPTED_BY_HUMAN', approvalId: used.id, approver: used.approver.name };
      } else {
        const rejected = all.find((a) => ['REJECTED', 'REVOKED'].includes(a.status));
        if (rejected && !all.some((a) => ['PENDING', 'APPROVED'].includes(a.status))) return { failed: `conflicts rejected by a human (${rejected.id})`, output: report };
        rt.tasks.setResult(task.id, { executor: 'consolidation', output: report, finishedAt: null });
        const pending = all.find((a) => a.status === 'PENDING') ?? rt.approvals.request({ action: 'decision.approve', target, environment: 'local', scope: task.title, reason: `Resolve ${conflicts.length} conflict(s) between ${implProvider} and ${revProvider}: ${conflicts.map((c) => c.kind).join(', ')}`, requestedBy: actor });
        if (task.assignedAgent) rt.bus.send({ type: 'ESCALATION', from: task.assignedAgent, to: 'human-owner', taskId: task.id, payload: { reason: `${conflicts.length} conflict(s) between ${implProvider} and ${revProvider}`, conflicts, approval: pending.id } });
        rt.audit.record('consolidation.conflicts', { taskId: task.id, count: conflicts.length, approval: pending.id }, actor);
        return { blocked: `awaiting approval ${pending.id} (conflicts between providers)` };
      }
    }
    const output = { ...report, content: renderConsolidation(report),
      criteria: task.acceptanceCriteria.map((c) => ({ criterion: c, met: true, evidence: report.resolution ? `conflicts resolved by human decision ${report.resolution.approvalId}` : 'implementation and review agree' })) };
    const deliverable = rt.deliverables.save({ name: task.deliverable ?? 'Cross-provider review report', taskId: task.id, workflowRunId: task.workflowRunId, content: output, producedBy: `${task.assignedAgent ?? 'orchestrator'} (consolidation)`, evidence: { implementation: impl.id, review: rev.id } });
    return { output, deliverable, provider: { provider: 'orchestrator' }, checks: [{ method: 'nonEmpty' }] };
  }

  async exec_validation(task) {
    const rt = this.rt;
    const configured = rt.config.qualityGates?.gates ?? [];
    const detected = (this.profile()?.stack?.testCommands ?? []).map((c) => ({ method: 'command', command: c.name, cwd: rt.root, gateId: `detected:${c.name}`, mandatory: true }));
    const checks = configured.length ? [] : detected;
    rt.guard.authorize({ action: 'test.execute', target: rt.root });
    if (!configured.length && !detected.length) {
      return { blocked: 'no quality gates configured and no test command detected; configure qualityGates.gates or review manually' };
    }
    const preview = await rt.validation.run(`task:${task.id}:gates`, [...configured.map((g) => ({ method: 'command', cwd: rt.root, ...g })), ...checks], null);
    const output = { summary: `Quality gates: ${preview.status}`, gates: preview.results.map((r) => ({ method: r.method, result: r.result, evidence: r.evidence })),
      criteria: task.acceptanceCriteria.map((c) => ({ criterion: c, met: preview.status === 'PASS', evidence: `quality gate results: ${preview.results.map((r) => r.result).join(', ')}` })) };
    return { output, checks: [], verification: preview };
  }

  buildContext(task) {
    const rt = this.rt;
    const items = [];
    const profile = this.profile();
    if (profile) items.push({ ref: 'state:profile', kind: 'profile', priority: 3, text: JSON.stringify({ name: profile.identity.name.value, classification: profile.classification.types, purpose: profile.purpose.value, stack: Object.fromEntries(Object.entries(profile.stack).map(([k, v]) => [k, v.map((x) => x.name)])), risks: profile.risks.map((r) => r.value), missing: profile.missingCapabilities }, null, 1) });
    for (const depId of task.dependencies) {
      const d = rt.tasks.get(depId);
      const o = d.result?.output;
      if (o) items.push({ ref: `task:${depId}`, kind: 'dependency', priority: 4, text: `${d.title}\n${o.summary ?? ''}\n${typeof o.content === 'string' ? o.content : ''}` });
    }
    if (task.inputs?.parentTask) { const p = rt.tasks.get(task.inputs.parentTask); items.push({ ref: `task:${p.id}`, kind: 'parent', priority: 4, text: `${p.title}: ${p.objective}` }); }
    for (const s of rt.sources.list()) items.push({ ref: `source:${s.id}`, kind: 'source', priority: 5, text: `sourceId=${s.id}\ntitle=${s.title}\nreference=${s.reference}\nretrieved=${s.retrievedAt}\nexcerpt=${s.excerpt}` });
    for (const k of rt.knowledge.facts()) items.push({ ref: `knowledge:${k.id}`, kind: 'knowledge', priority: 2, text: `[${k.kind}] ${k.statement}` });
    if (profile && ['analysis', 'planning', 'review'].includes(task.type)) {
      for (const doc of (profile.documentation ?? []).filter((d) => /^readme|architecture|design/i.test(d.split('/').pop())).slice(0, 4)) items.push(rt.context.fileItem(join(rt.root, doc), { priority: 2 }));
      const files = [...new Set(Object.values(profile.stack).flat().flatMap((x) => x.evidence).map((e) => e.split(' ')[0]).filter((e) => /\.(json|toml|ya?ml|xml|lock)$/.test(e) && !/lock/.test(e)))].slice(0, 5);
      for (const f of files) if (existsSync(join(rt.root, f))) items.push(rt.context.fileItem(join(rt.root, f), { priority: 1, maxChars: 3000 }));
    }
    return rt.context.build({ taskId: task.id, query: `${task.title} ${task.objective}`, items });
  }

  // Research tasks gather web sources first when a search provider is configured. Only hosts the
  // guard already allows (approval or global pre-authorization) are contacted; others are listed
  // in the task notes so a human can approve them. Nothing is fetched without authorization.
  async gatherWebSources(task, actor) {
    const rt = this.rt; const web = rt.webResearch;
    const sp = web.searchProvider();
    if (!sp.available) return null;
    const searchHost = new URL(sp.id === 'brave' ? 'https://api.search.brave.com' : rt.config.research.searxngUrl).hostname;
    const allowed = (host) => rt.guard.check({ action: 'research.web', target: `host:${host}` }).allowed;
    const report = { searched: false, fetched: [], needsApproval: [], errors: [] };
    if (!allowed(searchHost)) report.needsApproval.push(searchHost);
    else {
      try {
        const { results } = await web.search(`${task.title} ${task.objective}`.slice(0, 300), { limit: 5, actor });
        report.searched = true;
        for (const r of results.slice(0, rt.config.research.maxFetchPerTask ?? 3)) {
          const host = new URL(r.url).hostname;
          if (!allowed(host)) { report.needsApproval.push(host); continue; }
          try { report.fetched.push((await web.fetchSource(r.url, { query: task.objective, actor })).id); }
          catch (e) { report.errors.push(`${r.url}: ${e.message}`); }
        }
      } catch (e) { report.errors.push(e.message); }
    }
    rt.state.update('tasks', task.id, (t) => ({ ...t, webResearch: report }));
    rt.audit.record('research.web.gathered', { taskId: task.id, ...report }, actor);
    return report;
  }

  async exec_ai(task, { actor, signal }) {
    const rt = this.rt;
    if (task.type === 'research') await this.gatherWebSources(task, actor);
    const ctx = this.buildContext(task);
    const research = researchCapability({ sources: rt.sources });
    const contract = task.assignedAgent ? rt.agents.contract(task.assignedAgent) : null;
    const system = [
      contract ? `You act as the ${contract.name}. Mission: ${contract.mission}\nResponsibilities: ${contract.responsibilities.join('; ')}\nRestrictions: ${contract.restrictions.join('; ')}\nQuality criteria: ${contract.qualityCriteria.join('; ')}` : 'You are a careful analyst working inside Bootstrap Orchestrator.',
      EVIDENCE_RULES,
      research.available ? `SOURCES are provided in the context as sourceId entries. Only those may be cited.` : 'No research sources are available. You MUST NOT use VERIFIED_FACT or SOURCE_SUPPORTED_FINDING. Provide a researchPlan describing what must be researched and how.',
      'Respond only with the JSON object requested. Write the main deliverable in Markdown in "content".',
    ].join('\n\n');
    const user = `TASK: ${task.title}\nOBJECTIVE: ${task.objective}\nTYPE: ${task.type}${task.deliverable ? `\nDELIVERABLE: ${task.deliverable}` : ''}\nEXPECTED OUTPUTS: ${task.expectedOutputs.join('; ') || 'see objective'}\nACCEPTANCE CRITERIA:\n${task.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}\n\nCONTEXT:\n${ctx.text || '(none)'}`;
    const res = await rt.ai.invoke({
      purpose: `task:${task.type}`, taskId: task.id, actor, signal, schema: WORK_SCHEMA,
      requirements: { complexity: COMPLEXITY[task.type] ?? 'medium', ...(task.executionPolicy?.modelRequirements ?? {}) },
      system, messages: [{ role: 'user', content: user }], maxTokens: 6000,
      validateOutput: (r) => [...checkFindingSources(r.json?.findings, rt.sources), ...(!research.available && r.json?.findings?.some((f) => ['VERIFIED_FACT', 'SOURCE_SUPPORTED_FINDING'].includes(f.level)) ? ['sourced findings are not allowed without research sources'] : [])],
    });
    const output = { ...res.json, findings: (res.json.findings ?? []).map((f) => {
      const s = f.sourceId ? rt.sources.get(f.sourceId) : null;
      return s ? { ...f, source: s.title, reference: s.reference, retrievedAt: s.retrievedAt, excerpt: s.excerpt } : f;
    }) };
    const provider = { provider: res.provider, model: res.model, escalated: res.escalated, fellBack: res.fellBack, attempts: res.attempts.length, failedAttempts: res.attempts.filter((a) => a.outcome !== 'success').map((a) => ({ model: `${a.provider}/${a.model}`, outcome: a.outcome, issues: a.validation?.issues?.slice(0, 3) })), testDouble: res.provider === 'scripted' };
    let deliverable = null;
    if (task.deliverable || ['deliverable', 'research', 'document', 'planning', 'analysis'].includes(task.type)) {
      deliverable = rt.deliverables.save({ name: task.deliverable ?? task.title, taskId: task.id, workflowRunId: task.workflowRunId, content: output, producedBy: `${task.assignedAgent ?? 'orchestrator'} via ${res.provider}/${res.model}`, evidence: { contextId: ctx.id, sources: output.findings.filter((f) => f.sourceId).map((f) => f.sourceId) } });
      if (task.assignedAgent) rt.bus.send({ type: 'DELIVERABLE', from: task.assignedAgent, to: 'orchestrator', taskId: task.id, payload: { deliverableId: deliverable.id } });
    }
    return { output, deliverable, provider, checks: [{ method: 'schema', schema: WORK_SCHEMA }, { method: 'nonEmpty' }, { method: 'evidence' }] };
  }

  async exec_agent(task, { actor, signal }) {
    const rt = this.rt;
    const pre = rt.gitGuard.preflight();
    let cwd = rt.root;
    let isolation = 'none';
    if (task.executionPolicy?.isolation === 'worktree' && pre.repository) {
      const wt = safeWorktreePath(rt.root, task.id);
      rt.git.addWorktree(wt, `bootstrap/${task.id}`, actor);
      // The created worktree must be exactly where it was planned (no link followed on the way).
      if (realpathSync(wt) !== wt) throw new BootstrapError('UNAUTHORIZED', `worktree ${wt} resolved elsewhere; refused`);
      cwd = wt; isolation = 'worktree';
    }
    const ctx = this.buildContext(task);
    const review = task.type === 'code-review';
    const mission = rt.missions.create(task, { context: ctx, cwd, isolation, kind: review ? 'review' : 'implementation', readOnly: review || task.executionPolicy?.readOnly === true });
    const res = await rt.missions.execute(mission, { actor, signal, timeoutMs: task.timeoutMs, task });
    if (res.status === 'CANCELLED') return { failed: 'mission cancelled' };
    if (res.status === 'BUDGET_EXCEEDED') return { failed: `mission ${mission.id} BUDGET_EXCEEDED: ${res.mission.history.at(-1)?.reason ?? ''}`, output: res.result ?? null, budgetExceeded: true };
    if (res.status !== 'COLLECTED') return { failed: `mission ${mission.id} ${res.status}: ${res.mission.history.at(-1)?.reason ?? ''}`, output: res.result ?? null };
    const v = res.verification;
    const checks = [{ method: 'scope', mandatory: true, observedChanges: v.observedChanges, outOfScope: v.outOfScope }];
    if (review) {
      // A review succeeds when it was carried out and reported, whatever it found. Its judgement of
      // the implementation is kept as assessedCriteria for consolidation, not used to fail the review.
      const assessed = res.result.criteria ?? [];
      const output = { ...res.result, assessedCriteria: assessed,
        criteria: task.acceptanceCriteria.map((c) => { const a = assessed.find((x) => String(x.criterion).trim().toLowerCase() === c.trim().toLowerCase()); return { criterion: c, met: Boolean(a), evidence: a ? `assessed by the reviewer as ${a.met ? 'met' : 'NOT met'}: ${a.evidence ?? ''}` : 'not assessed by the reviewer' }; }) };
      return { output, verification: { ...v, missionId: mission.id }, provider: { provider: res.mission.provider, selection: res.mission.selection, sessionId: res.mission.sessionId ?? null, usage: res.mission.usage ?? null }, checks };
    }
    return { output: { ...res.result, unclaimedChanges: v.unclaimedChanges }, verification: { ...v, missionId: mission.id, worktree: isolation === 'worktree' ? cwd : null }, provider: { provider: res.mission.provider, selection: res.mission.selection, sessionId: res.mission.sessionId ?? null, usage: res.mission.usage ?? null }, checks };
  }

  // ---------- AGENT_FIRST: the current agent session executes the task ----------
  startTask(taskId, { by = 'agent-session' } = {}) {
    const rt = this.rt;
    const t0 = rt.tasks.get(taskId);
    if (t0.status === 'BLOCKED') this.unblockApproved(t0.workflowRunId);
    const baseline = rt.git.isRepo() ? rt.git.changedFiles() : null;
    const task = rt.tasks.claim(taskId, { by, executionId: newId('ses') });
    rt.state.update('tasks', taskId, (t) => { t.lease.baseline = baseline; t.lease.session = by; return t; });
    if (task.assignedAgent) rt.agents.assign(task.assignedAgent, taskId, task.type);
    const ctx = this.buildContext(task);
    this.refreshActive();
    return { task: rt.tasks.get(taskId), brief: missionPrompt({ id: taskId, title: task.title, objective: task.objective, description: task.description, acceptanceCriteria: task.acceptanceCriteria, files: task.files, context: ctx.text }) };
  }

  async submitResult(taskId, result, { by = 'agent-session' } = {}) {
    const rt = this.rt;
    const task = rt.tasks.get(taskId);
    if (task.status !== 'RUNNING') throw new BootstrapError('CONFLICT', `Task ${taskId} is ${task.status}; start it with "bootstrap task start" first`);
    if (!result || typeof result !== 'object') throw new BootstrapError('VALIDATION', 'Result must be a JSON object with summary and criteria');
    const baseline = new Set(task.lease?.baseline ?? []);
    const observed = task.lease?.baseline ? rt.git.changedFiles().filter((f) => !baseline.has(f) && !f.startsWith('.bootstrap/')) : null;
    const outOfScope = outOfScopeOf(observed, task.files, { root: rt.root });
    const out = { output: { content: result.summary ?? '', ...result }, verification: { observedChanges: observed, claimedChanges: result.filesChanged ?? null, outOfScope }, provider: { provider: by }, checks: [{ method: 'scope', observedChanges: observed, outOfScope }, { method: 'nonEmpty' }] };
    const outcome = await this.finalize(task, 'agent-session', out, by);
    if (task.assignedAgent) rt.agents.release(task.assignedAgent, taskId, outcome.status);
    if (task.workflowRunId) rt.workflows.refresh(task.workflowRunId);
    this.refreshActive();
    return outcome;
  }

  // ---------- human review ----------
  review(taskId, { accept, approver, note = '', exception = false }) {
    const rt = this.rt;
    rt.approvals.assertTrusted(approver);
    const task = rt.tasks.get(taskId);
    if (task.status !== 'REVIEW' && !(exception && task.status === 'FAILED')) throw new BootstrapError('CONFLICT', `Task ${taskId} is ${task.status}, not REVIEW`);
    if (exception) {
      if (task.status === 'FAILED') rt.tasks.transition(taskId, 'READY', { by: approver.name, reason: 'human exception' });
      rt.tasks.setValidation(taskId, { humanException: { by: approver.name, reason: note, at: now() } });
      rt.audit.record('quality.exception', { taskId, reason: note }, approver.name);
      if (rt.tasks.get(taskId).status === 'READY') { rt.tasks.claim(taskId, { by: approver.name, executionId: newId('exc') }); rt.tasks.transition(taskId, 'REVIEW', { by: approver.name }); }
      rt.tasks.transition(taskId, 'COMPLETED', { by: approver.name, reason: `documented exception: ${note}` });
    } else if (accept) {
      const results = [...(task.validation.results ?? []), { target: `task:${taskId}`, method: 'human', executionStatus: 'EXECUTED', result: 'PASS', evidence: { reviewer: approver.name, note }, timestamp: now(), validator: approver.name, limitations: [] }];
      const blocking = results.filter((r) => r.mandatory !== false && r.result === 'FAIL');
      if (blocking.length) throw new BootstrapError('VALIDATION', `Mandatory checks failed (${blocking.map((r) => r.method).join(', ')}); use --exception with a reason to accept a documented exception`);
      rt.tasks.setValidation(taskId, { status: 'PASS', results, reviewedBy: approver.name });
      rt.tasks.transition(taskId, 'COMPLETED', { by: approver.name, reason: `human review accepted${note ? `: ${note}` : ''}` });
    } else {
      rt.tasks.setValidation(taskId, { status: 'FAIL', reviewedBy: approver.name });
      rt.tasks.transition(taskId, 'FAILED', { by: approver.name, reason: `human review rejected${note ? `: ${note}` : ''}` });
    }
    rt.audit.record('task.reviewed', { taskId, accept, exception }, approver.name);
    if (task.workflowRunId) rt.workflows.refresh(task.workflowRunId);
    this.refreshActive();
    return rt.tasks.get(taskId);
  }

  refreshActive() {
    if (!this.project()) return null;
    try { return renderActive(this.rt); } catch (e) { this.rt.logger.warn('active.render.failed', { error: e.message }); return null; }
  }
}

function renderConsolidation(r) {
  const lines = [`# Cross-provider review`, '', r.summary, '', `- Implementation: ${r.implementation.provider} (task ${r.implementation.taskId})`, `- Review: ${r.review.provider} (task ${r.review.taskId}), verdict ${r.review.verdict ?? 'none'}`, `- Independent providers: ${r.independentProviders ? 'yes' : 'NO (same provider)'}`, ''];
  if (r.review.findings.length) { lines.push('## Findings'); for (const f of r.review.findings) lines.push(`- [${f.severity}] ${f.file ?? ''} ${f.issue}${f.recommendation ? ` (recommendation: ${f.recommendation})` : ''}`); lines.push(''); }
  if (r.conflicts.length) { lines.push('## Conflicts'); for (const c of r.conflicts) lines.push(`- ${c.kind}: ${c.criterion ?? c.issue ?? c.detail}`); lines.push(''); }
  if (r.resolution) lines.push(`Resolution: ${r.resolution.decision} by ${r.resolution.approver} (${r.resolution.approvalId}).`);
  lines.push('No change was applied automatically.');
  return lines.join('\n');
}

// Creates the protected project directory (0700) outside the workspace and records which project
// it belongs to. Its presence also marks the project as using the protected layout.
export function markProtectedBase(paths) {
  mkdirSync(paths.protectedBase, { recursive: true, mode: 0o700 });
  try { chmodSync(paths.protectedBase, 0o700); chmodSync(join(paths.protectedBase, '..'), 0o700); } catch { /* best effort */ }
  const marker = join(paths.protectedBase, 'project-root');
  if (!existsSync(marker)) writeFileSync(marker, `${paths.root}\n`, { mode: 0o600 });
}
