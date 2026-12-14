// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { ActivityEvent, Agent, Approval, ApprovalClass, Project, Provider, SecurityCapability, SecurityReport, WorkflowRun } from '../types/domain';
import { deriveStageStates } from '../components/workflows/stageState';

const RISK_ORDER: Record<ApprovalClass, number> = { DESTRUCTIVE: 0, EXTERNAL: 1, SENSITIVE: 2, LOCAL_WRITE: 3, READ_ONLY: 4 };

/** Highest risk first, then the request that expires soonest; requests without expiry last. */
export function decisionOrder(a: Approval, b: Approval): number {
  const risk = RISK_ORDER[a.class] - RISK_ORDER[b.class];
  if (risk) return risk;
  const ea = a.expiresAt ? Date.parse(a.expiresAt) : Infinity;
  const eb = b.expiresAt ? Date.parse(b.expiresAt) : Infinity;
  return ea - eb;
}

/** Plain-language wording for each risk class: no jargon, says what could happen. */
export const PLAIN_RISK: Record<ApprovalClass, string> = {
  READ_ONLY: 'only reads information',
  LOCAL_WRITE: 'changes files on this computer',
  SENSITIVE: 'touches protected settings or a decision',
  DESTRUCTIVE: 'deletes data and usually cannot be undone',
  EXTERNAL: 'sends something outside this computer',
};

/** Only a timestamp is stored: when this page was last opened in this browser. Not sensitive. */
export const LAST_VISIT_KEY = 'bootstrap.brief.lastVisit';
export const DAY = 24 * 60 * 60 * 1000;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One sentence describing where a workflow run stands. */
export function runSentence(run: WorkflowRun): string {
  const total = run.stages.length;
  const idx = run.stages.findIndex((s) => s.key === run.currentStage);
  const stage = idx >= 0 ? run.stages[idx] : null;
  const where = stage ? `is at step ${idx + 1} of ${total}, "${stage.title}"` : `is ${Math.round(run.progress * 100)}% done`;
  switch (run.status) {
    case 'COMPLETED': return `${run.name} is finished.`;
    case 'FAILED': return `${run.name} stopped with a problem${stage ? ` during "${stage.title}"` : ''}.`;
    case 'BLOCKED': return `${run.name} ${where} and is waiting${run.blockers[0] ? `: ${run.blockers[0]}` : '.'}`.replace(/\.?$/, '.');
    case 'CANCELLED': return `${run.name} was cancelled.`;
    default: return `${run.name} ${where}.`;
  }
}

/** The next one or two steps after the current one, and what each will need. */
export function nextSteps(run: WorkflowRun, max = 2): string[] {
  if (run.status === 'COMPLETED' || run.status === 'CANCELLED') return [];
  const states = deriveStageStates(run.stages, run.blockers);
  const idx = run.stages.findIndex((s) => s.key === run.currentStage);
  return run.stages.slice(idx + 1).filter((s) => states.get(s.key) !== 'done').slice(0, max).map((s) => {
    if (s.gate) return `"${s.title}" will need a human decision before work continues.`;
    if (s.agents.length) return `"${s.title}" will be handled by ${s.agents.join(' and ')}; no human step is planned.`;
    return `"${s.title}" has no assigned agent yet.`;
  });
}

/** Event types that describe a change worth reporting since the last visit. */
const CHANGE_TYPES = /^(approval\.resolved|task\.status\.changed|workflow\.|agent\.(completed|failed))/;
export const changesSince = (events: ActivityEvent[], since: number) =>
  events.filter((e) => CHANGE_TYPES.test(e.type) && Date.parse(e.at) > since);

/** Agent events, keeping routine info only when it says an agent started or finished something. */
export const agentHighlights = (events: ActivityEvent[], max = 4) =>
  events.filter((e) => e.category === 'agent' && (e.severity !== 'info' || /\.(started|completed)$/.test(e.type))).slice(0, max);

export const sentence = (s: string) => {
  const t = s.trim();
  // Capitalise plain words only: identifiers such as "qa-engineer" or "plan.approve" keep their case.
  const first = t.split(/\s/, 1)[0];
  const head = /^[a-z]+$/.test(first) ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  return head.replace(/([^.!?])$/, '$1.');
};


/** Everything the Brief reads. `undefined` means the runtime could not be read for that part. */
export interface BriefInput {
  /** Pending approvals from GET /attention (complete), or any approval list (filtered to PENDING). */
  approvals?: Approval[];
  /** Exact number of pending approvals when the list above is capped (attention summary truncated). */
  pendingTotal?: number;
  projects?: Project[];
  runs?: WorkflowRun[];
  security?: SecurityReport;
  events?: ActivityEvent[];
  agents?: Agent[];
  providers?: Provider[];
  /** Last visit timestamp, or null on a first visit. */
  lastVisit: number | null;
  now?: number;
}

export interface BriefModel {
  pending: Approval[] | null;
  /** Pending approvals counted by the runtime; larger than pending.length only when the list was capped. */
  pendingTotal: number;
  failing: SecurityCapability[];
  unknown: SecurityCapability[];
  securityRead: boolean;
  projects: Project[] | null;
  running: { p: Project; run: WorkflowRun }[];
  idle: Project[];
  upcoming: { p: Project; run: WorkflowRun; next: string[] }[];
  changes: ActivityEvent[] | null;
  agentEvents: ActivityEvent[] | null;
  resources: string | null;
  needCount: number;
  summary: string;
  lastVisit: number | null;
}

/** Derives every section of the Brief from the read models. Pure, so the page and the text export agree. */
export function buildBrief(input: BriefInput): BriefModel {
  const { approvals, projects, runs, security, events, agents, providers, lastVisit } = input;
  const now = input.now ?? Date.now();
  const pending = approvals ? approvals.filter((a) => a.status === 'PENDING').sort(decisionOrder) : null;
  const pendingTotal = Math.max(input.pendingTotal ?? 0, pending?.length ?? 0);
  const failing = security?.capabilities.filter((c) => c.status === 'FAIL') ?? [];
  const unknown = security?.capabilities.filter((c) => c.status === 'UNKNOWN') ?? [];
  const allRuns = runs ?? [];
  const active = allRuns.filter((r) => r.status !== 'COMPLETED' && r.status !== 'CANCELLED');
  const troubled = active.filter((r) => r.status === 'BLOCKED' || r.status === 'FAILED');
  const runById = new Map(allRuns.map((r) => [r.id, r]));
  const withRun = (projects ?? []).map((p) => ({ p, run: p.activeWorkflowRun ? runById.get(p.activeWorkflowRun) : undefined }));
  const running = withRun.filter((x): x is { p: Project; run: WorkflowRun } => !!x.run);
  const idle = runs ? withRun.filter((x) => !x.run).map((x) => x.p) : [];
  const upcoming = running.map(({ p, run }) => ({ p, run, next: nextSteps(run) })).filter((x) => x.next.length);
  const since = lastVisit ?? now - DAY;

  let resources: string | null = null;
  if (agents && providers) {
    const busy = agents.filter((a) => a.status === 'ACTIVE').length;
    const missions = providers.reduce((n, p) => n + (p.activeMissions ?? 0), 0);
    const usable = providers.filter((p) => p.availability === 'AVAILABLE').length;
    resources = `${plural(busy, 'agent')} of ${agents.length} ${busy === 1 ? 'is' : 'are'} working, with ${plural(missions, 'mission')} running. `
      + `${usable} of ${plural(providers.length, 'provider')} can take work right now.`;
  }

  const summary = [
    !pending ? 'Requests waiting for a decision could not be read'
      : pendingTotal ? `${plural(pendingTotal, 'request')} ${pendingTotal === 1 ? 'needs' : 'need'} your decision` : 'Nothing needs your decision',
    !runs ? 'workflow progress could not be read'
      : `${plural(active.length, 'workflow')} ${active.length === 1 ? 'is' : 'are'} in progress${troubled.length ? `, ${troubled.length} of them stuck` : ''}`,
    !security ? 'safety checks could not be read'
      : failing.length ? `${plural(failing.length, 'safety check')} failed` : 'all safety checks that ran passed',
  ].join('; ') + '.';

  return {
    pending, pendingTotal, failing, unknown, securityRead: !!security, projects: projects ?? null, running, idle, upcoming,
    changes: events ? changesSince(events, since) : null,
    agentEvents: events ? agentHighlights(events) : null,
    resources,
    // Same count as the header bell (utils/attention): pending approvals plus failed checks.
    needCount: (pending ? pendingTotal : 0) + failing.length,
    summary, lastVisit,
  };
}

const COST_NOTE = 'The runtime does not report cost or budget, so spending is not shown here.';

/** Plain-text version of the whole Brief, built from data (not the DOM): complete lists, no button labels. */
export function briefToText(m: BriefModel, printedAt: string): string {
  const out: string[] = ['Brief', `Generated ${printedAt}.`, '', m.summary];
  const section = (title: string, lines: string[]) => { out.push('', title, ...lines); };
  const bullet = (s: string) => `- ${s}`;

  const needs: string[] = [];
  if (!m.pending) needs.push('Requests waiting for a decision could not be read.');
  else m.pending.forEach((a) => needs.push(bullet(`${a.requestedBy} asks to run ${a.action} on ${a.target}. This ${PLAIN_RISK[a.class]}.`)));
  if (m.pending && m.pendingTotal > m.pending.length) needs.push(`${m.pendingTotal - m.pending.length} more requests are waiting; see the Approvals page.`);
  if (m.failing.length) needs.push(bullet(`Safety: ${m.failing.length === 1 ? 'one check failed' : `${m.failing.length} checks failed`} (${m.failing.map((c) => c.name).join(', ')}).`));
  if (!needs.length) needs.push('Nothing needs you right now.');
  if (m.unknown.length) needs.push(`Not verified yet: ${m.unknown.map((c) => c.name).join(', ')}.`);
  section('Needs you now', needs);

  const proj: string[] = [];
  if (!m.projects) proj.push('Projects could not be read.');
  else if (!m.projects.length) proj.push('No project is registered yet.');
  else {
    m.running.forEach(({ p, run }) => proj.push(bullet(`${p.name}: ${runSentence(run)}${p.objective ? ` Goal: ${p.objective}.` : ''}`)));
    if (m.idle.length) proj.push(`Nothing running in ${m.idle.map((p) => p.name).join(', ')}.`);
  }
  section('Where projects stand', proj);

  section('What changed', !m.changes ? ['Recent activity could not be read.']
    : m.changes.length ? m.changes.map((e) => bullet(sentence(e.message))) : ['Nothing has changed since then.']);

  section('Coming up', m.upcoming.length ? m.upcoming.flatMap(({ p, next }) => [`${p.name}:`, ...next.map(bullet)]) : ['No next step is planned in the running workflows.']);

  const agentLines = [m.resources ? `${m.resources} ${COST_NOTE}` : 'Agent and provider information is not available right now.'];
  if (m.agentEvents?.length) agentLines.push(...m.agentEvents.map((e) => bullet(sentence(e.message))));
  section('Agents and resources', agentLines);
  return out.join('\n');
}
