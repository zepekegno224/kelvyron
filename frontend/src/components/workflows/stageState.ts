// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { Approval, Task, WorkflowStage } from '../../types/domain';
import { N_ } from '../../i18n';

/**
 * Display state of a stage. The runtime reports one TaskStatus per stage and uses BLOCKED both for
 * "not started yet" and for "stuck", so the view derives the difference:
 * - waiting: BLOCKED, DRAFT or READY and nothing is wrong upstream (predecessors simply not done).
 * - blocked: a predecessor FAILED (directly or further upstream), the stage is a human gate
 *   waiting for a decision (REVIEW with a gate), or a run blocker names the stage's gate.
 *   Stages behind a pending gate are only waiting: the gate itself carries the attention.
 * - failed: FAILED. Anything unrecognized is unknown (neutral, dashed, never green).
 */
export type StageDisplay = 'done' | 'running' | 'review' | 'waiting' | 'ready' | 'blocked' | 'failed' | 'cancelled' | 'unknown';

/** English labels (N_): show them with tr(DISPLAY_LABEL[d]). */
export const DISPLAY_LABEL: Record<StageDisplay, string> = {
  done: N_('Done'), running: N_('Running'), review: N_('In review'), waiting: N_('Waiting'), ready: N_('Ready'),
  blocked: N_('Blocked'), failed: N_('Failed'), cancelled: N_('Cancelled'), unknown: N_('Unknown'),
};

export function deriveStageStates(stages: WorkflowStage[], blockers: string[] = []): Map<string, StageDisplay> {
  const byKey = new Map(stages.map((s) => [s.key, s]));
  const out = new Map<string, StageDisplay>();
  const visiting = new Set<string>();
  const failedUpstream = new Set<string>();
  const gateBlocked = (s: WorkflowStage) => !!s.gate && blockers.some((b) => b.includes(s.gate!));

  const resolve = (s: WorkflowStage): StageDisplay => {
    const known = out.get(s.key);
    if (known) return known;
    if (visiting.has(s.key)) return 'unknown';
    visiting.add(s.key);
    let d: StageDisplay;
    switch (s.status) {
      case 'COMPLETED': d = 'done'; break;
      case 'RUNNING': d = 'running'; break;
      case 'FAILED': d = 'failed'; break;
      case 'CANCELLED': d = 'cancelled'; break;
      case 'REVIEW': d = s.gate ? 'blocked' : 'review'; break;
      case 'BLOCKED': case 'DRAFT': case 'READY': {
        const preds = s.dependsOn.map((k) => byKey.get(k)).filter((p): p is WorkflowStage => !!p);
        const upstreamFailure = preds.some((p) => resolve(p) === 'failed' || failedUpstream.has(p.key));
        if (upstreamFailure) failedUpstream.add(s.key);
        if (upstreamFailure || gateBlocked(s)) d = 'blocked';
        else d = s.status === 'READY' ? 'ready' : 'waiting';
        break;
      }
      default: d = 'unknown';
    }
    visiting.delete(s.key);
    out.set(s.key, d);
    return d;
  };
  stages.forEach(resolve);
  return out;
}

/** Stepper columns: a stage sits one column after its deepest predecessor, so parallel stages share a column. */
export function stageColumns(stages: WorkflowStage[]): WorkflowStage[][] {
  const level = new Map<string, number>();
  for (const s of stages) {
    const deps = s.dependsOn.filter((k) => level.has(k)).map((k) => level.get(k)!);
    level.set(s.key, deps.length ? Math.max(...deps) + 1 : 0);
  }
  const cols: WorkflowStage[][] = [];
  for (const s of stages) (cols[level.get(s.key)!] ??= []).push(s);
  return cols.filter(Boolean);
}

/** Dependencies worth spelling out: anything other than "the single stage right before me". */
export function notableDependencies(stages: WorkflowStage[], index: number): string[] {
  const s = stages[index];
  const prev = stages[index - 1];
  if (s.dependsOn.length === 0) return [];
  if (s.dependsOn.length === 1 && prev && s.dependsOn[0] === prev.key) return [];
  return s.dependsOn;
}

export type GateState = 'approved' | 'pending' | 'rejected' | 'unknown';

/** A run's decision gates are approved on target "gate:<runId>:<gate>" (the bare gate name in older data). */
export function gateInfo(stage: WorkflowStage, approvals: Approval[], runId?: string | null): { state: GateState; approval: Approval | null } {
  const runTarget = runId && stage.gate ? `gate:${runId}:${stage.gate}` : null;
  const matches = approvals.filter((a) => a.target === stage.gate || (runTarget !== null && a.target === runTarget));
  // A request withdrawn by "request changes" is REVOKED; the pending or granted one counts.
  const approval = matches.find((a) => a.status === 'PENDING') ?? matches.find((a) => a.status === 'APPROVED' || a.status === 'CONSUMED') ?? matches[0] ?? null;
  if (approval) {
    const state: GateState = approval.status === 'PENDING' ? 'pending'
      : approval.status === 'APPROVED' || approval.status === 'CONSUMED' ? 'approved'
        : approval.status === 'REJECTED' ? 'rejected' : 'unknown';
    return { state, approval };
  }
  const state: GateState = stage.status === 'COMPLETED' ? 'approved' : stage.status === 'FAILED' ? 'rejected'
    : stage.status === 'REVIEW' ? 'pending' : 'unknown';
  return { state, approval: null };
}

/** Start and end of a stage from its tasks' history, when reported. */
export function stageTiming(stage: WorkflowStage, tasks: Task[]): { start: string | null; end: string | null } {
  const entries = tasks.filter((t) => stage.taskIds.includes(t.id)).flatMap((t) => t.history);
  const starts = entries.filter((e) => e.to === 'RUNNING').map((e) => e.at).sort();
  const ends = entries.filter((e) => e.to === 'COMPLETED' || e.to === 'FAILED').map((e) => e.at).sort();
  return { start: starts[0] ?? null, end: ends.at(-1) ?? null };
}

export function duration(start: string, end: string): string {
  const mins = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 60000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
