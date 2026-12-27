// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Recovery Engine: detects interrupted executions (dead owner process or expired lease), returns
// tasks to a safe state within their retry budget, marks interrupted missions and operations, and
// reports what it did. It never re-runs a completed external operation (see IdempotencyStore).
import { now } from '../util/ids.mjs';
import { timeoutExtension } from '../config/config.mjs';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export class RecoveryEngine {
  constructor({ state, tasks, audit, config }) { this.state = state; this.tasks = tasks; this.audit = audit; this.config = config; }

  isInterrupted(lease, timeoutMs) {
    if (!lease) return true;
    if (lease.pid === process.pid) return false;
    if (!alive(lease.pid)) return true;
    // An agent still at work may go past its limit (timeoutExtension).
    return Date.now() - Date.parse(lease.at) > timeoutMs * (timeoutExtension(this.config) + 1);
  }

  recover({ actor = 'recovery' } = {}) {
    const report = { at: now(), tasks: [], missions: [], operations: [] };
    for (const t of this.tasks.list({ status: 'RUNNING' })) {
      if (!this.isInterrupted(t.lease, t.timeoutMs)) continue;
      // Interrupted while its result was checked: the work is done and kept, a person reviews it.
      if (t.lease?.checking) {
        this.tasks.transition(t.id, 'REVIEW', { by: actor, reason: 'interrupted while its result was checked' });
        report.tasks.push({ id: t.id, title: t.title, action: 'REVIEW (checks interrupted)' });
        continue;
      }
      this.tasks.transition(t.id, 'FAILED', { by: actor, reason: 'interrupted: owner process not running' });
      let action = 'FAILED';
      try { this.tasks.transition(t.id, 'READY', { by: actor, reason: 'recovered for retry' }); action = 'READY (retry)'; } catch { action = 'FAILED (retry budget exhausted)'; }
      report.tasks.push({ id: t.id, title: t.title, action });
    }
    // Missions stuck before execution (VALIDATED, AUTHORIZED) whose owner process is gone never
    // started their agent: they are failed so the task is not blocked forever (M4). A RUNNING
    // mission is interrupted when its owner (orchestrator) process is gone, even if its recorded
    // agent pid now belongs to another process (the sandbox dies with its owner).
    const ownerGone = (m) => (m.ownerPid ? !alive(m.ownerPid) : Date.now() - Date.parse(m.updatedAt ?? m.createdAt ?? 0) > 60 * 60 * 1000);
    for (const m of this.state.list('missions', (x) => ['VALIDATED', 'AUTHORIZED'].includes(x.status) && ownerGone(x))) {
      this.state.update('missions', m.id, (x) => { x.status = 'FAILED'; x.errorClass = 'INTERRUPTED'; x.updatedAt = now(); x.history.push({ at: now(), status: 'FAILED', reason: `interrupted before execution (was ${m.status})` }); return x; });
      report.missions.push({ id: m.id, action: `FAILED (interrupted while ${m.status}; the agent never started)` });
    }
    for (const m of this.state.list('missions', (x) => x.status === 'RUNNING')) {
      if (m.pid && alive(m.pid) && !(m.ownerPid && !alive(m.ownerPid))) continue;
      // The agent session id (captured live from the event stream) lets a human continue the work
      // with "kelvyron mission continue" instead of starting over. It is never resumed automatically.
      const sessionId = m.sessionId ?? m.progress?.sessionId ?? null;
      this.state.update('missions', m.id, (x) => { x.status = 'FAILED'; x.errorClass = 'INTERRUPTED'; x.sessionId = sessionId; x.resumable = Boolean(sessionId); x.updatedAt = now(); x.history.push({ at: now(), status: 'FAILED', reason: 'interrupted' }); return x; });
      report.missions.push({ id: m.id, action: `FAILED (interrupted); changes left in place for review${sessionId ? `; session ${sessionId} can be continued with kelvyron mission continue ${m.id} "message"` : ''}` });
    }
    for (const o of this.state.list('operations', (x) => x.status === 'STARTED' && !alive(x.pid))) {
      const status = o.external ? 'UNCERTAIN' : 'FAILED';
      this.state.update('operations', o.id, (x) => ({ ...x, status, updatedAt: now() }));
      report.operations.push({ id: o.id, operation: o.operation, action: status });
    }
    for (const r of this.state.list('workflowRuns', (x) => x.status === 'RUNNING' || x.status === 'WAITING_APPROVAL')) {
      if (report.tasks.some((t) => this.tasks.get(t.id).workflowRunId === r.id)) this.audit?.record('workflow.recovered', { runId: r.id });
    }
    if (report.tasks.length || report.missions.length || report.operations.length) {
      this.state.put('recoveryReports', { id: `rec-${Date.now()}`, ...report });
      this.audit?.record('recovery.performed', { tasks: report.tasks.length, missions: report.missions.length, operations: report.operations.length }, actor);
    }
    return report;
  }
}
