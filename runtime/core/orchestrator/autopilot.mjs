// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Autopilot: workflow runs that advance by themselves (docs/autopilot.md).
//
// The setting is persisted on the run (run.autopilot), so it survives restarts and is honored
// whichever channel changed the state: a web or CLI approval, a retry, a recovered interruption. A
// supervisor (Autopilot below) runs inside "bootstrap serve" or "bootstrap autopilot watch". Every
// intervalMs, and at once when asked, it looks at the runs whose autopilot is on and starts
// orchestrator.runWorkflow for those with ready tasks: the same loop as "bootstrap run --workflow".
// Every task still goes through runTask and the Execution Guard: no approval is ever skipped.
//
// It stops by itself, without ever looping on a failure:
//   - gates, reviews, failures and blocked tasks are not READY, so nothing starts;
//   - the run's spend reaching its budget pauses the autopilot (reason recorded, audited);
//   - a chain that completes nothing backs off (idleBackoffMs doubling), and after maxIdleChains
//     such chains in a row the autopilot is paused with the reason;
//   - pausing (web Stop, "bootstrap autopilot off") aborts the running chain and starts nothing more;
//   - AGENT_FIRST mode: the supervisor does nothing (an unconfined agent session drives).
import { BootstrapError } from '../util/errors.mjs';
import { now } from '../util/ids.mjs';
import { applyRetries } from './retry-policy.mjs';

const FINISHED = new Set(['COMPLETED', 'CANCELLED', 'FAILED']);
const WAITING = new Set(['BLOCKED', 'REVIEW', 'APPROVAL_REQUIRED', 'WAITING_APPROVAL']);
const MAX_REASON = 300;

export function autopilotConfig(rt) {
  const c = rt.config.autopilot ?? {};
  const num = (v, d, min, max) => (Number.isFinite(v) && v >= min && v <= max ? v : d);
  return {
    enabledByDefault: c.enabledByDefault !== false,
    budgetUsd: c.budgetUsd === null ? null : num(c.budgetUsd, 5, 0, 100000),
    intervalMs: num(c.intervalMs, 5000, 500, 3600000),
    maxIdleChains: num(c.maxIdleChains, 3, 1, 100),
    idleBackoffMs: num(c.idleBackoffMs, 30000, 0, 3600000),
    maxParallelRuns: num(c.maxParallelRuns, 2, 1, 20),
  };
}

/** The persisted autopilot of a run, normalized; null when it was never turned on. */
export function autopilotOf(run) {
  const a = run?.autopilot;
  if (!a || typeof a !== 'object') return null;
  return {
    enabled: a.enabled === true,
    by: typeof a.by === 'string' ? a.by : null,
    since: typeof a.since === 'string' ? a.since : null,
    budgetUsd: Number.isFinite(a.budgetUsd) && a.budgetUsd >= 0 ? a.budgetUsd : null,
    pausedReason: typeof a.pausedReason === 'string' ? a.pausedReason : null,
    pausedAt: typeof a.pausedAt === 'string' ? a.pausedAt : null,
  };
}

/**
 * A run created with its mandate pending (daemon mode, from the web) starts once the person decided
 * the mandate, on whichever channel (web, terminal): approved, the agents decide; rejected or
 * expired, the person decides each step. The autopilot is turned on only when nobody set it since
 * (a person who paused the run keeps it paused). Returns true when it was turned on here.
 */
export function startAfterMandate(rt, runId, by) {
  const run = rt.workflows.getRun(runId);
  const id = run.awaitingMandate;
  if (typeof id !== 'string') return false;
  const rec = rt.approvals.list().find((a) => a.id === id) ?? null;
  if (rec?.status === 'PENDING') return false;
  rt.state.update('workflowRuns', runId, (r) => { delete r.awaitingMandate; r.updatedAt = now(); return r; });
  if (FINISHED.has(run.status) || autopilotOf(run)) return false;
  setAutopilot(rt, runId, { enabled: true, by });
  rt.audit.record('autonomy.decided.start', { runId, approvalId: id, decision: rec?.status ?? 'MISSING' }, by);
  return true;
}

/** What the run's tasks cost so far: reported cost when the provider gave one, else Bootstrap's estimate. */
export function runSpend(rt, runId) {
  const ids = new Set(rt.tasks.list({ workflowRunId: runId }).map((t) => t.id));
  let usd = 0; let uncosted = 0; let calls = 0;
  for (const u of rt.state.list('usage')) {
    if (!ids.has(u.taskId)) continue;
    calls++;
    const c = Number.isFinite(u.reportedCostUsd) ? u.reportedCostUsd : Number.isFinite(u.estimatedCostUsd) ? u.estimatedCostUsd : null;
    if (c === null) uncosted++; else usd += c;
  }
  return { spentUsd: Math.round(usd * 1e6) / 1e6, calls, uncostedCalls: uncosted };
}

/** Why the autopilot must not start (or continue) now, or null. */
export function budgetReason(rt, runId, budgetUsd) {
  if (budgetUsd === null) return null;
  const { spentUsd } = runSpend(rt, runId);
  return spentUsd >= budgetUsd ? `Budget reached: $${spentUsd} spent of the $${budgetUsd} allowed for this run. Raise it with "bootstrap autopilot on ${runId} --budget USD", then turn the autopilot on again.` : null;
}

/** Turns the autopilot of a run on or off (persisted, audited). */
export function setAutopilot(rt, runId, { enabled, by, budgetUsd, reason } = {}) {
  const run = rt.workflows.getRun(runId);
  if (enabled && FINISHED.has(run.status)) throw new BootstrapError('CONFLICT', `Workflow run ${runId} is ${run.status}; the autopilot has nothing to do.`);
  if (budgetUsd !== undefined && budgetUsd !== null && !(Number.isFinite(budgetUsd) && budgetUsd >= 0 && budgetUsd <= 100000)) throw new BootstrapError('VALIDATION', 'The budget must be a number of US dollars between 0 and 100000.');
  const cfg = autopilotConfig(rt);
  const saved = rt.state.update('workflowRuns', runId, (r) => {
    const prev = autopilotOf(r);
    r.autopilot = {
      enabled: Boolean(enabled), by: by ?? 'system', since: enabled ? now() : (prev?.since ?? null),
      budgetUsd: budgetUsd !== undefined ? budgetUsd : (prev ? prev.budgetUsd : cfg.budgetUsd),
      pausedReason: enabled ? null : (reason ? String(reason).slice(0, MAX_REASON) : 'paused by a person'), pausedAt: enabled ? null : now(),
    };
    r.updatedAt = now();
    return r;
  });
  rt.audit.record(enabled ? 'autopilot.on' : 'autopilot.off', { runId, budgetUsd: saved.autopilot.budgetUsd, ...(enabled ? {} : { reason: saved.autopilot.pausedReason }) }, by ?? 'system');
  return autopilotOf(saved);
}

export class Autopilot {
  /**
   * runtime: () => a fresh runtime (state is re-read each time). One supervisor per process; two
   * processes never run the same task twice (task claims), so a CLI chain and the supervisor can
   * coexist.
   */
  constructor({ runtime, actor = 'autopilot', clock = () => Date.now(), onEvent = () => {} }) {
    this.runtime = runtime; this.actor = actor; this.clock = clock; this.onEvent = onEvent;
    this.chains = new Map();
    this.idle = new Map();
    this.timer = null; this.ticking = false; this.again = false; this.stopped = false;
  }

  start() {
    const rt = this.runtime();
    const { intervalMs } = autopilotConfig(rt);
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, intervalMs);
    this.timer.unref?.();
    this.tick().catch(() => {});
    return this;
  }

  close() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    for (const c of this.chains.values()) c.ac.abort();
  }

  /** Stops looking at runs (no new chain starts here); a chain already running finishes. */
  retire() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  chainOf(runId) { const c = this.chains.get(runId); return c ? { active: true, startedAt: c.startedAt, trigger: c.trigger } : null; }

  /** The runtimes running chains here (to find and cancel their executions). */
  holders() { return [...this.chains.values()].map((c) => ({ rt: c.rt, ac: c.ac })); }

  /** Pauses a run (persisted) and aborts its chain in this process. */
  pause(runId, by, reason) {
    const rt = this.runtime();
    const st = setAutopilot(rt, runId, { enabled: false, by, reason });
    this.chains.get(runId)?.ac.abort();
    this.idle.delete(runId);
    return st;
  }

  /** Turns a run on (persisted) and looks at it at once. */
  async resume(runId, by, { budgetUsd, only } = {}) {
    const rt = this.runtime();
    const st = setAutopilot(rt, runId, { enabled: true, by, budgetUsd });
    this.idle.delete(runId);
    await this.tick('request', { only });
    return st;
  }

  /**
   * One pass over the runs. Re-entrant calls are folded into one more pass. Returns the runs started.
   */
  async tick(trigger = 'tick', { only } = {}) {
    if (this.stopped) return [];
    // A pass for one run (a request, an approval) waits for a running pass instead of being folded.
    if (only) { while (this.ticking) await new Promise((r) => setTimeout(r, 10)); }
    else if (this.ticking) { this.again = true; return []; }
    this.ticking = true;
    const started = [];
    this.again = false;
    try {
      pass: {
        const rt = this.runtime();
        if (rt.config.interaction === 'AGENT_FIRST') break pass;
        const cfg = autopilotConfig(rt);
        for (let run of rt.workflows.runs()) {
          if (only && run.id !== only) continue;
          // A mandate decided in another process (a terminal) starts its run here.
          if (run.awaitingMandate && startAfterMandate(rt, run.id, this.actor)) run = rt.workflows.getRun(run.id);
          const ap = autopilotOf(run);
          if (!ap?.enabled || FINISHED.has(run.status) || this.chains.has(run.id)) continue;
          const idle = this.idle.get(run.id);
          if (idle && idle.until > this.clock()) continue;
          const over = budgetReason(rt, run.id, ap.budgetUsd);
          if (over) { this.pauseFor(rt, run.id, over); continue; }
          rt.orchestrator.unblockApproved(run.id);
          // Passing provider errors: due retries go back to READY (docs/autopilot.md).
          if (applyRetries(rt, run.id, { actor: this.actor, clock: this.clock }).length) rt.workflows.refresh(run.id);
          const ready = rt.tasks.ready(run.id).filter((t) => !(rt.orchestrator.executorFor(t) === 'agent' && rt.config.interaction === 'AGENT_FIRST'));
          if (!ready.length) continue;
          if (this.chains.size >= cfg.maxParallelRuns) break;
          this.launch(rt, run.id, trigger, cfg);
          started.push(run.id);
        }
      }
    } finally {
      this.ticking = false;
      // Passes asked for while this one ran are folded into one more full pass.
      if (this.again && !this.stopped) { this.again = false; setImmediate(() => { this.tick().catch(() => {}); }); }
    }
    return started;
  }

  pauseFor(rt, runId, reason) {
    try { setAutopilot(rt, runId, { enabled: false, by: this.actor, reason }); } catch { /* run removed */ }
    this.idle.delete(runId);
    this.onEvent({ type: 'paused', runId, reason });
  }

  launch(rt, runId, trigger, cfg) {
    const ac = new AbortController();
    const entry = { ac, rt, startedAt: new Date(this.clock()).toISOString(), trigger };
    this.chains.set(runId, entry);
    rt.audit.record('autopilot.chain.start', { runId, trigger }, this.actor);
    this.onEvent({ type: 'start', runId, trigger });
    // Before each batch: still on (a person may have paused it from another process), budget left.
    const shouldContinue = () => {
      const fresh = this.runtime();
      let ap = null; try { ap = autopilotOf(fresh.workflows.getRun(runId)); } catch { return 'the run no longer exists'; }
      if (!ap?.enabled) return `autopilot paused${ap?.pausedReason ? `: ${ap.pausedReason}` : ''}`;
      return budgetReason(fresh, runId, ap.budgetUsd);
    };
    const p = rt.orchestrator.runWorkflow(runId, { actor: this.actor, signal: ac.signal, shouldContinue });
    entry.promise = p.then((r) => {
      const counts = {};
      for (const o of r?.outcomes ?? []) counts[o.status] = (counts[o.status] ?? 0) + 1;
      rt.audit.record('autopilot.chain.end', { runId, trigger, aborted: ac.signal.aborted, stoppedBy: r?.stoppedBy ?? null, outcomes: counts }, this.actor);
      // Waiting for a person (approval, review) or for a blocker is not a failure: those tasks are not
      // READY, so nothing restarts them. Only failures and errors count towards the back-off.
      const waiting = Object.keys(counts).every((k) => WAITING.has(k));
      if (r?.stoppedBy?.startsWith('Budget reached')) this.pauseFor(this.runtime(), runId, r.stoppedBy);
      else if (counts.COMPLETED || waiting || ac.signal.aborted) this.idle.delete(runId);
      else this.noProgress(runId, cfg, counts);
    }, (e) => {
      rt.audit.record('autopilot.chain.end', { runId, trigger, error: String(e?.message ?? e).slice(0, MAX_REASON) }, this.actor);
      this.noProgress(runId, cfg, { ERROR: 1 });
    }).finally(() => {
      if (this.chains.get(runId) === entry) this.chains.delete(runId);
      this.onEvent({ type: 'end', runId });
      // Whatever just finished may have made other runs (or this one) ready.
      // Without the periodic supervisor (start() not called), only this run is looked at again.
      if (!this.stopped) this.tick('chain-end', this.timer ? {} : { only: runId }).catch(() => {});
    });
    return entry;
  }

  noProgress(runId, cfg, counts) {
    const prev = this.idle.get(runId)?.count ?? 0;
    const count = prev + 1;
    if (count >= cfg.maxIdleChains) {
      const what = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ');
      this.pauseFor(this.runtime(), runId, `No progress after ${count} attempts in a row (${what}). Look at the blocked or failed task, fix the cause, then turn the autopilot on again.`);
      return;
    }
    this.idle.set(runId, { count, until: this.clock() + cfg.idleBackoffMs * 2 ** (count - 1) });
  }
}
