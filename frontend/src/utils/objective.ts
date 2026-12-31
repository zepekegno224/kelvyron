// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The "Objective" page: one run read as the journey of what a person asked for. Pure
// functions over the run, its tasks and approvals, so the page and its tests share one reading.
import type { Approval, Task, WorkflowRun, WorkflowStage } from '../types/domain';
import { gateInfo } from '../components/workflows/stageState';
import { N_, tr } from '../i18n';
import { runtimeText } from '../i18n/runtime';
import { relativeTime } from './format';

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
  /** The keys of its gate stages that the agents decide, or decided; the others are the person's. */
  agentStages: string[];
  done: number;
  total: number;
}

export const OBJECTIVE_WORKFLOW = 'objective-delivery';

/** `agents` explains a phase whose gate (`gate`) the agents decide under a mandate. */
interface Group { key: PhaseKey; title: string; explain: string; gate?: string; agents?: string; match: (k: string) => boolean }
const GROUPS: Group[] = [
  { key: 'understand', title: N_('Understand'), explain: N_('The AI restates your objective and lists the scope, constraints and open questions.'), match: (k) => k === 'clarify' },
  { key: 'plan', title: N_('Plan'), explain: N_('The AI writes a plan. You read it and approve it (or reject it).'), match: (k) => k === 'plan' || k === 'plan-approval' },
  { key: 'breakdown', title: N_('Tasks'), explain: N_('The AI turns the approved plan into at most 12 tasks. You approve the list, then KELVYRON creates them.'), match: (k) => k === 'breakdown' || k === 'breakdown-approval' || k === 'create-tasks' },
  { key: 'work', title: N_('Work'), explain: N_('The created tasks run by themselves, in the order of their dependencies, independent ones in parallel.'), match: (k) => k.startsWith('work:') },
  { key: 'accept', title: N_('Acceptance'), explain: N_('You accept the delivered work, or send it back.'), gate: 'delivery-acceptance', agents: N_('The agents check the delivered work and accept it, or redo it. You are asked only when they do not agree.'), match: (k) => k === 'delivery-acceptance' || k.startsWith('delivery-acceptance~') },
];

// Objective delivery 2.0.0: one decision covers the plan and its tasks, so the run reads
// as four phases. Runs of 1.0.0 keep the five phases above.
const GROUPS_V2: Group[] = [
  GROUPS[0],
  { key: 'plan', title: N_('Plan and tasks'), explain: N_('The AI writes a plan and turns it into at most 12 tasks. You read both and approve them in one decision: the tasks are then created and run by themselves.'), gate: 'plan-and-tasks-approval', agents: N_('The AI writes a plan and turns it into at most 12 tasks. The agents review both and approve them: the tasks are then created and run by themselves. You are asked only when they do not agree.'), match: (k) => k === 'plan' || k === 'breakdown' || k === 'plan-and-tasks-approval' || k === 'create-tasks' },
  GROUPS[3],
  GROUPS[4],
];
export const ONE_DECISION_GATE = 'plan-and-tasks-approval';

/** The decision of each gate, as a request to the person (English, shown with tr()). */
export const GATE_ACTION: Record<string, string> = {
  'plan-and-tasks-approval': N_('Approve the plan and its tasks'),
  'plan-approval': N_('Approve the plan'),
  'implementation-plan-approval': N_('Approve the plan'),
  'breakdown-approval': N_('Approve the task list'),
  'delivery-acceptance': N_('Accept the delivered work'),
};

const finished = (s: string) => s === 'COMPLETED' || s === 'CANCELLED';

/** The gates the agents decide under a mandate (DELIBERATED_GATES of the runtime): any other stays with the person. */
const AGENT_GATES = new Set(['plan-and-tasks-approval', 'implementation-plan-approval', 'delivery-acceptance']);

/** Whether the agents decide a gate of a run, or decided it: the approval says so once there is one. */
export function byAgents(run: WorkflowRun, gate: string, approval: Approval | null, done = false): boolean {
  // A request sent back for changes (REVOKED) decided nothing.
  if (approval && approval.status !== 'REVOKED') return approval.decidedByAgents === true;
  // Decided, but its approval is older than the ones listed: the critic agreed, and nobody took over.
  if (done) {
    const d = run.deliberation?.[gate];
    return !!d && !d.escalated && d.entries.filter((e) => e.role !== 'system').at(-1)?.verdict === 'agree';
  }
  const theirs = AGENT_GATES.has(gate) || (gate === 'plan-approval' && run.workflowId === 'generic-plan');
  return run.autonomy?.status === 'ACTIVE' && theirs && run.deliberation?.[gate]?.escalated !== true;
}

/** The keys of the gate stages of a run that the agents decide, or decided. */
export function agentGateKeys(run: WorkflowRun, approvals: Approval[]): Set<string> {
  return new Set(run.stages.filter((s) => s.gate && byAgents(run, s.gate, gateInfo(s, approvals, run.id).approval, s.status === 'COMPLETED')).map((s) => s.key));
}

function phaseOf(run: WorkflowRun, key: PhaseKey, title: string, explain: { person: string; agents?: string; gate?: string }, stages: WorkflowStage[], byId: Map<string, Task>, approvals: Approval[]): Phase {
  const tasks = stages.flatMap((s) => s.taskIds.map((id) => byId.get(id)).filter((t): t is Task => !!t));
  const gateStages = stages.filter((s) => s.gate);
  const gates = gateStages.map((s) => gateInfo(s, approvals, run.id));
  const agentStages = gateStages.filter((s, i) => byAgents(run, s.gate!, gates[i].approval, s.status === 'COMPLETED')).map((s) => s.key);
  // The latest gate of the phase says who decides it; before the phase has one (the acceptance of a
  // run whose tasks are not created yet), the mandate does.
  const latest = gateStages.at(-1);
  const agents = latest ? agentStages.includes(latest.key) : !!explain.gate && byAgents(run, explain.gate, null);
  const approval = gates.find((g) => g.state === 'pending')?.approval ?? gates.find((g) => g.approval)?.approval ?? null;
  const statuses = stages.map((s) => byId.get(s.taskIds[0] ?? '')?.status ?? s.status);
  const done = statuses.filter(finished).length;
  let state: PhaseState = 'waiting';
  if (stages.length && done === stages.length) state = 'done';
  else if (gates.some((g) => g.state === 'pending') || statuses.includes('REVIEW')) state = 'you';
  else if (statuses.includes('FAILED') || gates.some((g) => g.state === 'rejected')) state = 'failed';
  else if (statuses.some((s) => s === 'RUNNING' || s === 'READY')) state = 'active';
  return { key, title, explain: agents && explain.agents ? explain.agents : explain.person, state, stages, tasks, approval, agentStages, done, total: stages.length };
}

/**
 * The phases of a run. An objective-delivery run reads as Understand, Plan and tasks, Work, Acceptance
 * (2.0.0, one decision) or Understand, Plan, Tasks, Work, Acceptance (1.0.0); Work and Acceptance stay
 * empty until the tasks are approved. Any other workflow reads as its stages.
 */
export function journey(run: WorkflowRun, tasks: Task[], approvals: Approval[]): Phase[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  if (run.workflowId !== OBJECTIVE_WORKFLOW) {
    return run.stages.map((s) => phaseOf(run, s.key, s.title, s.gate
      ? { person: tr('A person decides before the run goes on.'), agents: tr('The agents decide before the run goes on. You are asked only when they do not agree.') }
      : { person: tr('KELVYRON runs this step with its assigned agent.') }, [s], byId, approvals));
  }
  const groups = run.stages.some((s) => s.key === ONE_DECISION_GATE) ? GROUPS_V2 : GROUPS;
  return groups.map((g) => phaseOf(run, g.key, tr(g.title), { person: tr(g.explain), agents: g.agents && tr(g.agents), gate: g.gate }, run.stages.filter((s) => g.match(s.key)), byId, approvals));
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
    if ((t?.status ?? st.status) === 'COMPLETED') out.push({ key, title: (t?.title ?? st.title).replace(/ \((?:rework|reprise) \d+\)$/, '') });
  }
  return out;
}

/** Why a task failed, for the person: the mission that carried it is left out of the sentence. */
function failureDetail(task: Task, run: WorkflowRun): string | null {
  const why = task.blockedReason ?? run.failures?.find((f) => f.taskId === task.id)?.reason;
  return why ? runtimeText(why.replace(/^(?:read-only \S+ )?mission \S+ [A-Z_]+: /, '')) : null;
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

/** Whether the delivered work of a run was accepted, by the person or by the agents under a mandate. */
export function accepted(run: WorkflowRun, tasks: Task[]): boolean {
  return run.stages.some((s) => s.gate === 'delivery-acceptance' && (tasks.find((t) => t.id === s.taskIds[0])?.status ?? s.status) === 'COMPLETED');
}

/** The latest completed review of a run, in any workflow, or null. */
export function lastReview(run: WorkflowRun, tasks: Task[]): Task | null {
  const reviewing = new Set(run.stages.filter((s) => /(^|:)review([-~]|$)/.test(s.key)).flatMap((s) => s.taskIds));
  return [...tasks].reverse().find((t) => t.workflowRunId === run.id && t.status === 'COMPLETED' && (t.type === 'review' || t.type === 'code-review' || reviewing.has(t.id))) ?? null;
}

/** The one thing that matters now for this run, most urgent first. */
export function nextStep(run: WorkflowRun, phases: Phase[], tasks: Task[], approvals: Approval[]): NextStep {
  const own = tasks.filter((t) => t.workflowRunId === run.id);
  const ids = new Set(own.map((t) => t.id));
  const base = { detail: null, approval: null, phase: null, tasks: [] as Task[], command: null };
  if (run.status === 'CANCELLED') return { ...base, kind: 'cancelled', title: tr('Cancelled'), detail: tr('This run was stopped; nothing more will run in it. Give the objective again to start over.') };
  const gatePhase = phases.find((p) => p.approval?.status === 'PENDING');
  if (gatePhase?.approval) {
    const gate = gatePhase.stages.find((s) => s.gate)?.gate ?? '';
    const disagreed = run.deliberation?.[gate]?.escalated === true;
    const action = Object.hasOwn(GATE_ACTION, gate) ? tr(GATE_ACTION[gate]) : tr('Decide: {phase}', { phase: gatePhase.title });
    // A plan whose last critique nothing followed: said in one sentence, the exchange is read below.
    // (Escalated also covers agents who agree and leave the technology choices to the person.)
    const last = run.deliberation?.[gate]?.entries.filter((e) => e.role !== 'system').at(-1);
    const unanswered = disagreed && gate !== 'delivery-acceptance' && last?.role === 'critic' && last.verdict !== 'agree';
    return { ...base, kind: 'decide', title: disagreed ? tr('The agents did not agree. {action}', { action }) : action, detail: unanswered ? tr('The last objection of {name} has no answer: the plan has not changed since. Read it below before you decide.', { name: last.agent ?? tr('Critic') }) : gatePhase.approval.context || null, approval: gatePhase.approval, phase: gatePhase, command: `kelvyron approval grant ${gatePhase.approval.id}` };
  }
  const other = approvals.find((a) => a.status === 'PENDING' && a.taskId && ids.has(a.taskId));
  if (other) {
    const t = own.find((x) => x.id === other.taskId)!;
    return { ...base, kind: 'decide', title: tr('Approve {action} for "{title}"', { action: other.action, title: t.title }), detail: other.context || other.scope, approval: other, tasks: [t], command: `kelvyron approval grant ${other.id}` };
  }
  const review = own.filter((t) => t.status === 'REVIEW');
  if (review.length) return { ...base, kind: 'review', title: review.length === 1 ? tr('Review the result of "{title}"', { title: review[0].title }) : tr('Review {n} results', { n: review.length }), tasks: review, command: `kelvyron task review ${review[0].id} --accept|--reject` };
  // A task KELVYRON will try again by itself asks nothing of the person (seen live: a lost
  // connection read as a failure to retry by hand while a retry was already scheduled).
  const retries = new Map((run.autoRetries ?? []).map((r) => [r.taskId, r]));
  const stopped = own.filter((t) => t.status === 'FAILED');
  const failed = stopped.filter((t) => !retries.has(t.id));
  if (failed.length) return { ...base, kind: 'failed', title: failed.length === 1 ? tr('"{title}" failed', { title: failed[0].title }) : tr('{n} tasks failed', { n: failed.length }), detail: failureDetail(failed[0], run), tasks: failed, command: `kelvyron task retry ${failed[0].id}` };
  const ap = run.autopilot;
  if (ap && !ap.enabled && ap.pausedReason && run.status !== 'COMPLETED') return { ...base, kind: 'paused', title: tr('The autopilot is paused'), detail: ap.pausedReason, command: `kelvyron autopilot on ${run.id}` };
  const running = own.filter((t) => t.status === 'RUNNING');
  // Under a mandate a running gate is the agents deliberating.
  const deliberating = running.find((t) => t.type === 'gate');
  if (deliberating && run.autonomy?.status === 'ACTIVE') {
    const g = run.stages.find((s) => s.taskIds.includes(deliberating.id))?.gate ?? '';
    const phase = phases.find((p) => p.tasks.some((t) => t.id === deliberating.id)) ?? null;
    return { ...base, kind: 'working', phase, tasks: [deliberating],
      title: g === 'delivery-acceptance' ? tr('The agents are checking the delivered work against the objective') : g === 'implementation-plan-approval' ? tr('The agents are reviewing the plan') : tr('The agents are reviewing the plan and the task list'),
      detail: tr('A critic reviews; the author revises when needed (at most twice). You are asked only if they do not agree.') };
  }
  if (running.length) return { ...base, kind: 'working', title: running.length === 1 ? tr('KELVYRON is working on "{title}"', { title: running[0].title }) : tr('KELVYRON is working on {n} tasks', { n: running.length }), tasks: running };
  if (stopped.length) {
    const next = retries.get(stopped[0].id)!;
    const due = next.at && Date.parse(next.at) > Date.now() ? relativeTime(next.at) : tr('shortly');
    const cause = next.errorClass === 'NETWORK' ? tr('The connection was lost.') : tr('It stopped on a passing error.');
    return { ...base, kind: 'waiting', tasks: stopped,
      title: stopped.length === 1 ? tr('"{title}" stopped: KELVYRON will try again by itself', { title: stopped[0].title }) : tr('{n} tasks stopped: KELVYRON will try them again by itself', { n: stopped.length }),
      detail: `${cause} ${tr('Retry {retry} of {of} {time}. You have nothing to do.', { retry: next.retry, of: next.of, time: due })}` };
  }
  if (run.status === 'COMPLETED' || (own.length > 0 && own.every((t) => finished(t.status)))) {
    if (accepted(run, own)) return { ...base, kind: 'done', title: tr('Delivered and accepted') };
    // Only objective delivery has an acceptance step (seen live: a software delivery read
    // "accepted" while its review asked for a decision first).
    return { ...base, kind: 'done', title: tr('Delivered'), detail: tr('Nobody has accepted this result: this run has no acceptance step. Check it before using it.') };
  }
  const ready = own.filter((t) => t.status === 'READY');
  if (ready.length && !ap?.enabled) return { ...base, kind: 'start', title: tr('Ready to go on: turn the autopilot on, or run the next step'), tasks: ready, command: `kelvyron autopilot on ${run.id}` };
  if (ready.length) return { ...base, kind: 'working', title: tr('Starting "{title}"', { title: ready[0].title }), tasks: ready };
  return { ...base, kind: 'waiting', title: tr('Waiting'), detail: run.blockers[0] ? runtimeText(run.blockers[0]) : tr('Nothing can start now: the next steps wait for earlier ones.') };
}

/** Whether a run is over (nothing more will happen in it). */
export const isFinished = (r: WorkflowRun) => r.status === 'COMPLETED' || r.status === 'CANCELLED';

/** Runs that wait for a person first, then running ones, newest first within each. */
export function objectiveOrder(runs: WorkflowRun[], needsYou: (r: WorkflowRun) => boolean): WorkflowRun[] {
  const rank = (r: WorkflowRun) => (needsYou(r) ? 0 : r.status === 'RUNNING' ? 1 : r.status === 'BLOCKED' || r.status === 'FAILED' ? 2 : 3);
  return [...runs].sort((a, b) => rank(a) - rank(b) || (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
}
