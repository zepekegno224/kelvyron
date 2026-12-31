// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { ActivityEvent, Agent, Approval, ApprovalClass, Project, Provider, SecurityCapability, SecurityReport, WorkflowRun } from '../types/domain';
import { deriveStageStates } from '../components/workflows/stageState';
import { N_, tr, trn } from '../i18n';
import { runtimeText } from '../i18n/runtime';
import { byAgents } from './objective';

const RISK_ORDER: Record<ApprovalClass, number> = { DESTRUCTIVE: 0, EXTERNAL: 1, SENSITIVE: 2, LOCAL_WRITE: 3, READ_ONLY: 4 };

/** Highest risk first, then the request that expires soonest; requests without expiry last. */
export function decisionOrder(a: Approval, b: Approval): number {
  const risk = RISK_ORDER[a.class] - RISK_ORDER[b.class];
  if (risk) return risk;
  const ea = a.expiresAt ? Date.parse(a.expiresAt) : Infinity;
  const eb = b.expiresAt ? Date.parse(b.expiresAt) : Infinity;
  return ea - eb;
}

/** Plain-language wording for each risk class: no jargon, says what could happen (English, shown with tr()). */
export const PLAIN_RISK: Record<ApprovalClass, string> = {
  READ_ONLY: N_('only reads information'),
  LOCAL_WRITE: N_('changes files on this computer'),
  SENSITIVE: N_('touches protected settings or a decision'),
  DESTRUCTIVE: N_('deletes data and usually cannot be undone'),
  EXTERNAL: N_('sends something outside this computer'),
};

/** Only a timestamp is stored: when this page was last opened in this browser. Not sensitive. */
export const LAST_VISIT_KEY = 'kelvyron.brief.lastVisit';
export const DAY = 24 * 60 * 60 * 1000;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One sentence describing where a workflow run stands (in the interface language; names and titles as written). */
export function runSentence(run: WorkflowRun): string {
  const total = run.stages.length;
  const idx = run.stages.findIndex((s) => s.key === run.currentStage);
  const stage = idx >= 0 ? run.stages[idx] : null;
  const name = run.name;
  const where = stage ? tr('is at step {n} of {total}, "{title}"', { n: idx + 1, total, title: stage.title }) : tr('is {pct}% done', { pct: Math.round(run.progress * 100) });
  switch (run.status) {
    case 'COMPLETED': return tr('{name} is finished.', { name });
    case 'FAILED': return stage ? tr('{name} stopped with a problem during "{title}".', { name, title: stage.title }) : tr('{name} stopped with a problem.', { name });
    case 'BLOCKED': return (run.blockers[0] ? tr('{name} {where} and is waiting: {blocker}', { name, where, blocker: runtimeText(run.blockers[0]) }) : tr('{name} {where} and is waiting.', { name, where })).replace(/\.?$/, '.');
    case 'CANCELLED': return tr('{name} was cancelled.', { name });
    default: return tr('{name} {where}.', { name, where });
  }
}

/** The next one or two steps after the current one, and what each will need. */
export function nextSteps(run: WorkflowRun, max = 2): string[] {
  if (run.status === 'COMPLETED' || run.status === 'CANCELLED') return [];
  const states = deriveStageStates(run.stages, run.blockers);
  const idx = run.stages.findIndex((s) => s.key === run.currentStage);
  return run.stages.slice(idx + 1).filter((s) => states.get(s.key) !== 'done').slice(0, max).map((s) => {
    if (s.gate && byAgents(run, s.gate, null)) return tr('"{title}" will be decided by the agents; you are asked only when they do not agree.', { title: s.title });
    if (s.gate) return tr('"{title}" will need a human decision before work continues.', { title: s.title });
    if (s.agents.length) return tr('"{title}" will be handled by {agents}; no human step is planned.', { title: s.title, agents: s.agents.join(tr(' and ')) });
    return tr('"{title}" has no assigned agent yet.', { title: s.title });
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
    resources = `${trn(busy, '{n} agent of {total} is working', '{n} agents of {total} are working', { total: agents.length })}, ${trn(missions, 'with {n} mission running', 'with {n} missions running')}. `
      + trn(providers.length, '{usable} of {n} provider can take work right now.', '{usable} of {n} providers can take work right now.', { usable });
  }

  const summary = [
    !pending ? tr('Requests waiting for a decision could not be read')
      : pendingTotal ? trn(pendingTotal, '{n} request needs your decision', '{n} requests need your decision') : tr('Nothing needs your decision'),
    !runs ? tr('workflow progress could not be read')
      : `${trn(active.length, '{n} workflow is in progress', '{n} workflows are in progress')}${troubled.length ? tr(', {n} of them stuck', { n: troubled.length }) : ''}`,
    !security ? tr('safety checks could not be read')
      : failing.length ? trn(failing.length, '{n} safety check failed', '{n} safety checks failed') : tr('all safety checks that ran passed'),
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

const COST_NOTE = N_('The runtime does not report cost or budget, so spending is not shown here.');

/** Plain-text version of the whole Brief, built from data (not the DOM): complete lists, no button labels. */
export function briefToText(m: BriefModel, printedAt: string): string {
  const out: string[] = [tr('Brief'), tr('Generated {date}.', { date: printedAt }), '', m.summary];
  const section = (title: string, lines: string[]) => { out.push('', title, ...lines); };
  const bullet = (s: string) => `- ${s}`;

  const needs: string[] = [];
  if (!m.pending) needs.push(tr('Requests waiting for a decision could not be read.'));
  else m.pending.forEach((a) => needs.push(bullet(tr('{who} asks to run {action} on {target}. This {risk}.', { who: a.requestedBy, action: a.action, target: a.target, risk: tr(PLAIN_RISK[a.class]) }))));
  if (m.pending && m.pendingTotal > m.pending.length) needs.push(tr('{n} more requests are waiting; see the Approvals page.', { n: m.pendingTotal - m.pending.length }));
  if (m.failing.length) {
    const names = m.failing.map((c) => c.name).join(', ');
    needs.push(bullet(m.failing.length === 1 ? tr('Safety: one check failed ({names}).', { names }) : tr('Safety: {n} checks failed ({names}).', { n: m.failing.length, names })));
  }
  if (!needs.length) needs.push(tr('Nothing needs you right now.'));
  if (m.unknown.length) needs.push(tr('Not verified yet: {names}.', { names: m.unknown.map((c) => c.name).join(', ') }));
  section(tr('Needs you now'), needs);

  const proj: string[] = [];
  if (!m.projects) proj.push(tr('Projects could not be read.'));
  else if (!m.projects.length) proj.push(tr('No project is registered yet.'));
  else {
    m.running.forEach(({ p, run }) => proj.push(bullet(`${p.name}: ${runSentence(run)}${p.objective ? ` ${tr('Goal: {objective}.', { objective: p.objective })}` : ''}`)));
    if (m.idle.length) proj.push(tr('Nothing running in {names}.', { names: m.idle.map((p) => p.name).join(', ') }));
  }
  section(tr('Where projects stand'), proj);

  section(tr('What changed'), !m.changes ? [tr('Recent activity could not be read.')]
    : m.changes.length ? m.changes.map((e) => bullet(sentence(e.message))) : [tr('Nothing has changed since then.')]);

  section(tr('Coming up'), m.upcoming.length ? m.upcoming.flatMap(({ p, next }) => [`${p.name}:`, ...next.map(bullet)]) : [tr('No next step is planned in the running workflows.')]);

  const agentLines = [m.resources ? `${m.resources} ${tr(COST_NOTE)}` : tr('Agent and provider information is not available right now.')];
  if (m.agentEvents?.length) agentLines.push(...m.agentEvents.map((e) => bullet(sentence(e.message))));
  section(tr('Agents and resources'), agentLines);
  return out.join('\n');
}
