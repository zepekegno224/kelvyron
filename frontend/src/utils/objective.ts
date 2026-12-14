// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The "Objective" page (phase 6): one run read as the journey of what a person asked for. Pure
// functions over the run, its tasks and approvals, so the page and its tests share one reading.
import type { Approval, Task, WorkflowRun, WorkflowStage } from '../types/domain';
import { gateInfo } from '../components/workflows/stageState';

export type PhaseKey = 'understand' | 'plan' | 'breakdown' | 'work' | 'accept' | string;
/** done; active: KELVYRON works on it; you: waits for a person; failed; waiting: not started yet. */
export type PhaseState = 'done' | 'active' | 'you' | 'failed' | 'waiting';

export interface Phase {
  key: PhaseKey;
  title: string;
  /** What happens in this phase, in one sentence. */
  explain: string;
  state: PhaseState;
  stages: WorkflowStage[];
  tasks: Task[];
  /** The pending (or else latest) approval of this phase's gate, if it has one. */
  approval: Approval | null;
  done: number;
  total: number;
}

export const OBJECTIVE_WORKFLOW = 'objective-delivery';

const GROUPS: { key: PhaseKey; title: string; explain: string; match: (k: string) => boolean }[] = [
  { key: 'understand', title: 'Understand', explain: 'The AI restates your objective and lists the scope, constraints and open questions.', match: (k) => k === 'clarify' },
  { key: 'plan', title: 'Plan', explain: 'The AI writes a plan. You read it and approve it (or reject it).', match: (k) => k === 'plan' || k === 'plan-approval' },
  { key: 'breakdown', title: 'Tasks', explain: 'The AI turns the approved plan into at most 12 tasks. You approve the list, then KELVYRON creates them.', match: (k) => k === 'breakdown' || k === 'breakdown-approval' || k === 'create-tasks' },
  { key: 'work', title: 'Work', explain: 'The created tasks run by themselves, in the order of their dependencies, independent ones in parallel.', match: (k) => k.startsWith('work:') },
  { key: 'accept', title: 'Acceptance', explain: 'You accept the delivered work, or send it back.', match: (k) => k === 'delivery-acceptance' || k.startsWith('delivery-acceptance~') },
];

// Objective delivery 2.0.0 (phase 7): one decision covers the plan and its tasks, so the run reads
// as four phases. Runs of 1.0.0 keep the five phases above.
const GROUPS_V2: typeof GROUPS = [
  GROUPS[0],
  { key: 'plan', title: 'Plan and tasks', explain: 'The AI writes a plan and turns it into at most 12 tasks. You read both and approve them in one decision: the tasks are then created and run by themselves.', match: (k) => k === 'plan' || k === 'breakdown' || k === 'plan-and-tasks-approval' || k === 'create-tasks' },
  GROUPS[3],
  GROUPS[4],
];
export const ONE_DECISION_GATE = 'plan-and-tasks-approval';

export const GATE_ACTION: Record<string, string> = {
  'plan-and-tasks-approval': 'Approve the plan and its tasks',
  'plan-approval': 'Approve the plan',
  'breakdown-approval': 'Approve the task list',
  'delivery-acceptance': 'Accept the delivered work',
};

const finished = (s: string) => s === 'COMPLETED' || s === 'CANCELLED';

function phaseOf(key: PhaseKey, title: string, explain: string, stages: WorkflowStage[], byId: Map<string, Task>, approvals: Approval[], runId: string): Phase {
  const tasks = stages.flatMap((s) => s.taskIds.map((id) => byId.get(id)).filter((t): t is Task => !!t));
  const gates = stages.filter((s) => s.gate).map((s) => gateInfo(s, approvals, runId));
  const approval = gates.find((g) => g.state === 'pending')?.approval ?? gates.find((g) => g.approval)?.approval ?? null;
  const statuses = stages.map((s) => byId.get(s.taskIds[0] ?? '')?.status ?? s.status);
  const done = statuses.filter(finished).length;
  let state: PhaseState = 'waiting';
  if (stages.length && done === stages.length) state = 'done';
  else if (gates.some((g) => g.state === 'pending') || statuses.includes('REVIEW')) state = 'you';
  else if (statuses.includes('FAILED') || gates.some((g) => g.state === 'rejected')) state = 'failed';
  else if (statuses.some((s) => s === 'RUNNING' || s === 'READY')) state = 'active';
  return { key, title, explain, state, stages, tasks, approval, done, total: stages.length };
}

/**
 * The phases of a run. An objective-delivery run reads as Understand, Plan and tasks, Work, Acceptance
 * (2.0.0, one decision) or Understand, Plan, Tasks, Work, Acceptance (1.0.0); Work and Acceptance stay
 * empty until the tasks are approved. Any other workflow reads as its stages.
 */
export function journey(run: WorkflowRun, tasks: Task[], approvals: Approval[]): Phase[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  if (run.workflowId !== OBJECTIVE_WORKFLOW) {
    return run.stages.map((s) => phaseOf(s.key, s.title, s.gate ? 'A person decides before the run goes on.' : 'KELVYRON runs this step with its assigned agent.', [s], byId, approvals, run.id));
  }
  const groups = run.stages.some((s) => s.key === ONE_DECISION_GATE) ? GROUPS_V2 : GROUPS;
  return groups.map((g) => phaseOf(g.key, g.title, g.explain, run.stages.filter((s) => g.match(s.key)), byId, approvals, run.id));
}

/**
 * The delivered tasks a person can send back at the acceptance: the latest version of each task of
 * the Work phase (`work:<key>` then `work:<key>~r<n>` for its reworks), when it completed.
 */
export function redoable(phases: Phase[]): { key: string; title: string }[] {
  const work = phases.find((p) => p.key === 'work');
  if (!work) return [];
  const round = (k: string) => Number(/~r(\d+)$/.exec(k)?.[1] ?? 0);
  const latest = new Map<string, WorkflowStage>();
  for (const st of work.stages) {
    if (!st.key.startsWith('work:')) continue;
    const base = st.key.slice(5).replace(/~r\d+$/, '');
    const cur = latest.get(base);
    if (!cur || round(st.key) > round(cur.key)) latest.set(base, st);
  }
  const out: { key: string; title: string }[] = [];
  for (const [key, st] of latest) {
    const t = work.tasks.find((x) => st.taskIds.includes(x.id));
    if ((t?.status ?? st.status) === 'COMPLETED') out.push({ key, title: (t?.title ?? st.title).replace(/ \(rework \d+\)$/, '') });
  }
  return out;
}

export type NextKind = 'decide' | 'review' | 'failed' | 'paused' | 'working' | 'start' | 'done' | 'cancelled' | 'waiting';
export interface NextStep {
  kind: NextKind;
  /** One sentence: what happens now, or what is expected from the person. */
  title: string;
  detail: string | null;
  approval: Approval | null;
  /** The phase concerned (decide: the gate's phase). */
  phase: Phase | null;
  tasks: Task[];
  /** Equivalent terminal command, when a person acts. */
  command: string | null;
}

/** The one thing that matters now for this run, most urgent first. */
export function nextStep(run: WorkflowRun, phases: Phase[], tasks: Task[], approvals: Approval[]): NextStep {
  const own = tasks.filter((t) => t.workflowRunId === run.id);
  const ids = new Set(own.map((t) => t.id));
  const base = { detail: null, approval: null, phase: null, tasks: [] as Task[], command: null };
  if (run.status === 'CANCELLED') return { ...base, kind: 'cancelled', title: 'Cancelled', detail: 'This run was stopped; nothing more will run in it. Give the objective again to start over.' };
  const gatePhase = phases.find((p) => p.approval?.status === 'PENDING');
  if (gatePhase?.approval) {
    const gate = gatePhase.stages.find((s) => s.gate)?.gate ?? '';
    const disagreed = run.deliberation?.[gate]?.escalated === true;
    const action = GATE_ACTION[gate] ?? `Decide: ${gatePhase.title}`;
    return { ...base, kind: 'decide', title: disagreed ? `The agents did not agree. ${action}` : action, detail: gatePhase.approval.context || null, approval: gatePhase.approval, phase: gatePhase, command: `bootstrap approval grant ${gatePhase.approval.id}` };
  }
  const other = approvals.find((a) => a.status === 'PENDING' && a.taskId && ids.has(a.taskId));
  if (other) {
    const t = own.find((x) => x.id === other.taskId)!;
    return { ...base, kind: 'decide', title: `Approve ${other.action} for "${t.title}"`, detail: other.context || other.scope, approval: other, tasks: [t], command: `bootstrap approval grant ${other.id}` };
  }
  const review = own.filter((t) => t.status === 'REVIEW');
  if (review.length) return { ...base, kind: 'review', title: review.length === 1 ? `Review the result of "${review[0].title}"` : `Review ${review.length} results`, tasks: review, command: `bootstrap task review ${review[0].id} --accept|--reject` };
  const failed = own.filter((t) => t.status === 'FAILED');
  if (failed.length) return { ...base, kind: 'failed', title: failed.length === 1 ? `"${failed[0].title}" failed` : `${failed.length} tasks failed`, detail: failed[0].blockedReason ?? null, tasks: failed, command: `bootstrap task retry ${failed[0].id}` };
  const ap = run.autopilot;
  if (ap && !ap.enabled && ap.pausedReason && run.status !== 'COMPLETED') return { ...base, kind: 'paused', title: 'The autopilot is paused', detail: ap.pausedReason, command: `bootstrap autopilot on ${run.id}` };
  const running = own.filter((t) => t.status === 'RUNNING');
  // Phase 8: under a mandate a running gate is the agents deliberating.
  const deliberating = running.find((t) => t.type === 'gate');
  if (deliberating && run.autonomy?.status === 'ACTIVE') {
    const g = run.stages.find((s) => s.taskIds.includes(deliberating.id))?.gate ?? '';
    const phase = phases.find((p) => p.tasks.some((t) => t.id === deliberating.id)) ?? null;
    return { ...base, kind: 'working', phase, tasks: [deliberating],
      title: g === 'delivery-acceptance' ? 'The agents are checking the delivered work against the objective' : 'The agents are reviewing the plan and the task list',
      detail: 'A critic reviews; the author revises when needed (at most twice). You are asked only if they do not agree.' };
  }
  if (running.length) return { ...base, kind: 'working', title: running.length === 1 ? `KELVYRON is working on "${running[0].title}"` : `KELVYRON is working on ${running.length} tasks`, tasks: running };
  if (run.status === 'COMPLETED' || (own.length > 0 && own.every((t) => finished(t.status)))) return { ...base, kind: 'done', title: 'Delivered and accepted' };
  const ready = own.filter((t) => t.status === 'READY');
  if (ready.length && !ap?.enabled) return { ...base, kind: 'start', title: 'Ready to go on: turn the autopilot on, or run the next step', tasks: ready, command: `bootstrap autopilot on ${run.id}` };
  if (ready.length) return { ...base, kind: 'working', title: `Starting "${ready[0].title}"`, tasks: ready };
  return { ...base, kind: 'waiting', title: 'Waiting', detail: run.blockers[0] ?? 'Nothing can start now: the next steps wait for earlier ones.' };
}

/** Whether a run is over (nothing more will happen in it). */
export const isFinished = (r: WorkflowRun) => r.status === 'COMPLETED' || r.status === 'CANCELLED';

/** Runs that wait for a person first, then running ones, newest first within each. */
export function objectiveOrder(runs: WorkflowRun[], needsYou: (r: WorkflowRun) => boolean): WorkflowRun[] {
  const rank = (r: WorkflowRun) => (needsYou(r) ? 0 : r.status === 'RUNNING' ? 1 : r.status === 'BLOCKED' || r.status === 'FAILED' ? 2 : 3);
  return [...runs].sort((a, b) => rank(a) - rank(b) || (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
}
