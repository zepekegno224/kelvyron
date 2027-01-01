// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Autonomy: the agents decide between themselves, the person is asked only when they do not
// agree.
//
// Authority never comes from an agent. When a person starts an objective with "let the agents
// decide", they grant an autonomy mandate (run.autonomy on run:<id>) through a trusted channel (web
// passkey, or the terminal with the approver passphrase). Every step the agents then take on their own
// is a grant derived from that mandate (ApprovalEngine.grantDerived): it names the person, the channel
// and the mandate, and is audited. Revoking the mandate revokes what was derived from it.
//
// What the agents may do under a mandate: run the tasks of this objective in the sandbox
// (agent.execute), call the AI providers for them (ai.invoke.remote, bound to the task), search the
// web and read the pages found for its research tasks (research.web, one host and one task per
// grant, see Orchestrator.gatherWebSources), decide the
// gates of the run when the author and the critic agree, and settle a result the checks left
// undecided. Never: destructive operations, push, deploy or any other external operation, executable
// configuration changes (a new dependency among them), or a task that asks for a human review by
// policy. The technology choices of a plan are theirs only under a mandate that says so
// (TECHNOLOGY_GRANT). In daemon mode (separate
// approver identity) the person signs the mandate with the approval daemon (passphrase or passkey), and
// the daemon itself signs every grant derived from it, after checking the same limits in its own ledger.
//
// Deliberation (author and critic): at the plan gate (the plan and its tasks, or the implementation
// plan of a software delivery) the critic (product-owner, on another
// AI provider when one is configured) reviews the plan, and the task list when there is one, against
// the objective. When it agrees, the gate is approved from the mandate. When it asks for changes, the
// author revises with the critique (project-manager: the plan and the tasks; tech-lead: the
// implementation plan), at most MAX_REVISIONS times; if they still disagree, the person decides, with
// both positions summarized. At the acceptance gate the
// critic (qa-engineer when code changed, product-owner otherwise) reviews the delivered work; when it
// does not agree it names the tasks to redo, and the agents redo them (a new version of each task,
// with the critique and the previous result as context, then a new acceptance gate), at most
// MAX_REWORKS times; after that, or when the critic names no task, the person decides.
//
// A person can also send the plan back with a comment ("request changes"): the author revises it with
// the comment, then the agents deliberate again (mandate) or the person decides again. At the
// acceptance, "request changes" sends the delivered work back: the agents redo the tasks the person
// chose with the comment, then the work is accepted again (by the agents under a mandate, or by the
// person). A person can do so at most MAX_PERSON_REWORKS times per objective.
import { sentBackOf } from './task-review.mjs';
import { KelvyronError } from '../util/errors.mjs';
import { validate as schemaValidate } from '../util/schema.mjs';
import { now } from '../util/ids.mjs';
import { approvalText } from '../../security/approval-engine.mjs';
import { technologyIssues, technologyLine, TECHNOLOGY_LIMITS } from './work-schema.mjs';
import { RELAY_CLASSES } from '../execution/mission-service.mjs';
import { reportedFor } from '../validation/criteria-text.mjs';
import { isResultFormatFailure } from '../../adapters/agent-providers/base.mjs';

export const MAX_REVISIONS = 2;
export const MAX_REWORKS = 2;
export const MAX_PERSON_REWORKS = 5;
export const MANDATE_DAYS = 7;
export const DELIBERATED_GATES = new Set(['plan-and-tasks-approval', 'implementation-plan-approval', 'delivery-acceptance']);
// The plan of a generic plan is decided by the agents too (seen live: the page said they decide while
// the person was asked). Only there: in other workflows a "plan-approval" gate stays the person's.
export const isDeliberated = (run, gate) => DELIBERATED_GATES.has(gate) || (gate === 'plan-approval' && run?.workflowId === 'generic-plan');
const MAX_ENTRIES = 30;
const AGENT_TYPES = new Set(['implementation', 'code-change', 'test-fix', 'refactor', 'operation', 'code-review']);

// What a mandate must say for the agents to decide the technology choices of a plan: one signed
// before says they ask the person, and keeps its terms.
export const TECHNOLOGY_GRANT = 'decide its plan, task list, technology choices and acceptance';
export const MANDATE_SCOPE = 'The agents may run the tasks of this objective in the sandbox and within its budget, call the AI providers for them, '
  + 'search the web and read the pages found for its research tasks, '
  + `${TECHNOLOGY_GRANT} when the author and the critic agree, and settle results the checks left undecided. `
  + 'They may not delete or overwrite, push, deploy or take any other external action, nor accept executable configuration changes (such as a new dependency): those still ask you. '
  + 'You are asked whenever they do not agree.';

const CRITIC_SCHEMA = {
  type: 'object', required: ['verdict', 'summary', 'issues'],
  properties: {
    verdict: { type: 'string', enum: ['agree', 'revise'] },
    summary: { type: 'string', minLength: 1, maxLength: 1500 },
    issues: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 500 } },
  },
};
// The acceptance critic also names the tasks to redo (their keys), when it does not agree.
const WORK_CRITIC_SCHEMA = {
  ...CRITIC_SCHEMA,
  properties: { ...CRITIC_SCHEMA.properties, redo: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 80 } } },
};
const REVISION_SCHEMA = {
  type: 'object', required: ['plan', 'tasks', 'summary'],
  properties: {
    plan: { type: 'string', minLength: 1, maxLength: 40000 },
    tasks: { type: 'array' },
    technologies: { type: 'array' },
    summary: { type: 'string', minLength: 1, maxLength: 1500 },
  },
};

const READ_ONLY_REVIEW = 'A code review runs read-only: it cannot create a file or a temporary directory, start a server or use a browser.';
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}\n[...]` : t; };
const contentOf = (task) => (task?.result?.output?.content ?? '');
// A review's verdict and findings, for the tasks that depend on it (a fix task must see what to fix)
// and for the critic of the delivered work (a code review has no written content of its own).
export const reviewText = (o) => {
  const f = Array.isArray(o?.findings) ? o.findings.filter((x) => x && typeof x === 'object' && typeof x.issue === 'string').slice(0, 30) : [];
  if (!f.length && typeof o?.verdict !== 'string') return '';
  const line = (x) => `- [${String(x.severity ?? '?').slice(0, 10)}] ${String(x.file ?? '').slice(0, 200)}: ${x.issue.slice(0, 600)}${typeof x.recommendation === 'string' ? ` Recommendation: ${x.recommendation.slice(0, 400)}` : ''}`;
  return `${typeof o.verdict === 'string' ? `\nREVIEW VERDICT: ${o.verdict.slice(0, 40)}` : ''}${f.length ? `\nREVIEW FINDINGS:\n${f.map(line).join('\n')}` : ''}`;
};

// What a review concluded, for the person: a review can ask for changes and the work still be
// accepted, so its verdict and findings are shown wherever its result is (seen live: a task read
// "all criteria met, PASS" while its review asked for changes).
export const reviewOf = (o) => {
  const said = String(o?.verdict ?? '').toUpperCase();
  const verdict = said === 'APPROVE' || said === 'REQUEST_CHANGES' ? said : null;
  const findings = Array.isArray(o?.findings) ? o.findings.filter((x) => x && typeof x === 'object' && typeof x.issue === 'string') : [];
  return verdict || findings.length ? { verdict, findings } : null;
};

// What a task was asked to write down (outputs, values): for the tasks that depend on it and for
// whoever judges the work, in addition to its summary or evidence.
export const REPORT_LIMIT = 8000;
export const reportOf = (o) => {
  const r = o?.report;
  return typeof r === 'string' ? r.trim() : r && typeof r === 'object' ? JSON.stringify(r, null, 1) : '';
};
export const reportText = (o) => {
  const text = reportOf(o);
  return text ? `\nREPORT OF THE TASK:\n${clip(text, REPORT_LIMIT)}` : '';
};

// What the person answered to the agent's questions on a task: it amends the task for whoever does
// or judges its work (seen live: an authorized change of a test was judged as breaking a criterion).
export const decisionText = (task) => {
  const q = task?.question;
  const answered = [...(q?.earlier ?? []), ...(q?.answer ? [q] : [])];
  const back = sentBackOf(task);
  const sent = back.length ? `\nSENT BACK BY THE PERSON after reading the result; do what the last comment asks (takes precedence over the objective and the criteria where they conflict):\n${back.map((x) => `- comment ${x.round}: ${clip(x.text, 4000)}`).join('\n')}` : '';
  if (!answered.length) return sent;
  return `${sent}\nDECIDED BY THE PERSON (takes precedence over the criteria where they conflict):\n${answered.map((x) => `- asked: ${clip(x.text, 600)}\n  answered: ${clip(x.answer, 1000)}${x.filesAllowed?.length ? `\n  allowed to change: ${x.filesAllowed.join(', ')}` : ''}`).join('\n')}`;
};

// What an agent reported on each criterion and the commands run, for a task with no written content of
// its own (code, code review): with the summary alone, the critic sent back work whose proof existed.
export const evidenceText = (task) => {
  const o = task?.result?.output;
  const reported = Array.isArray(o?.criteria) ? o.criteria : [];
  if (contentOf(task) || !reported.length) return '';
  const criteria = task.acceptanceCriteria;
  const lines = criteria.map((c, i) => {
    const r = reportedFor(reported, criteria, i, { sameCount: true, numbered: true });
    if (!r) return `${i + 1}. not reported`;
    // A review already says in its evidence whether it found the criterion met, not met or unchecked.
    const state = o.assessedCriteria ? '' : r.met === true ? 'met: ' : r.met === null ? 'NOT CHECKED: ' : 'NOT met: ';
    return `${i + 1}. ${state}${String(r.evidence ?? '').slice(0, 600)}`;
  });
  const command = (x) => (typeof x === 'string' ? x : `\`${String(x?.command ?? '').slice(0, 200)}\`${x?.result ? ` ${x.result}` : ''}${Number.isInteger(x?.exitCode) ? ` (exit ${x.exitCode})` : ''}`);
  const list = (title, items) => (Array.isArray(items) && items.length ? `\n${title}: ${items.slice(0, 8).map(command).join('; ')}` : '');
  return `\nEVIDENCE BY CRITERION (same order as the criteria):\n${lines.join('\n')}${list('TESTS RUN BY KELVYRON', o.testsRunByKelvyron)}${list('COMMANDS REPORTED BY THE AGENT', o.testsRun)}${list('LIMITATIONS', o.limitations)}`;
};

// The delivered work as the critic reads it. The final deliverables (the tasks no other task of the
// run depends on, and what such a review checks: the note and its review) come first and whole, up to 12 000 characters each; the
// intermediate work shares what is left of 24 000 characters. Seen live: the work was cut at 24 000
// characters in task order, the research came first, and the critic sent the run back twice because
// "the note does not appear in the work provided".
export const DELIVERED_LIMITS = Object.freeze({ total: 24000, finalMax: 12000, finalMin: 4000, otherMin: 600 });
// A task counts by its key (a rework replaces the task it redoes): `all` (every task of the run, older
// versions included) maps a dependency on an older version to its key.
export function deliveredWork(work, { all = work, limits = DELIVERED_LIMITS } = {}) {
  const part = (t, n) => `## [${workBase(t.workflowKey)}] ${t.title} (${t.status})\nCriteria: ${t.acceptanceCriteria.join('; ')}\nValidation: ${t.validation?.status ?? 'UNKNOWN'}${decisionText(t)}\n${clip(`${contentOf(t) || t.result?.output?.summary || '(no written output)'}${reviewText(t.result?.output)}${evidenceText(t)}${reportText(t.result?.output)}`, n)}`;
  const baseOf = new Map(all.map((t) => [t.id, workBase(t.workflowKey)]));
  const depsOf = (t) => (t.dependencies ?? []).map((d) => baseOf.get(d)).filter((k) => k && k !== workBase(t.workflowKey));
  const needed = new Set(all.filter((t) => baseOf.has(t.id) && t.workflowKey?.startsWith('work:')).flatMap(depsOf));
  // The leaves, and what a leaf review checks (the note a review reads is a final deliverable too).
  const leaves = work.filter((t) => !needed.has(workBase(t.workflowKey)));
  const reviewed = new Set(all.filter((t) => ['review', 'code-review'].includes(t.type) && leaves.some((l) => workBase(l.workflowKey) === workBase(t.workflowKey))).flatMap(depsOf));
  const isFinal = (t) => !needed.has(workBase(t.workflowKey)) || reviewed.has(workBase(t.workflowKey));
  const finals = work.filter(isFinal);
  const others = work.filter((t) => !isFinal(t));
  const perFinal = Math.max(limits.finalMin, Math.min(limits.finalMax, Math.floor((limits.total * 2) / 3 / Math.max(1, finals.length))));
  const finalText = finals.map((t) => part(t, perFinal)).join('\n\n');
  const perOther = Math.max(limits.otherMin, Math.floor((limits.total - finalText.length) / Math.max(1, others.length)) - 200);
  const otherText = others.map((t) => part(t, perOther)).join('\n\n');
  return ['DELIVERED WORK:', `FINAL DELIVERABLES (the work the objective asked for):\n${finalText}`, ...(others.length ? [`INTERMEDIATE WORK (what the final deliverables are built on, shortened):\n${otherText}`] : [])].join('\n');
}

/** The valid autonomy mandate of a run (human, trusted channel, not expired), or null. */
export function mandateFor(rt, runId) {
  if (!runId) return null;
  return rt.approvals.list().find((a) => a.action === 'run.autonomy' && a.target === `run:${runId}` && a.status === 'APPROVED' && a.integrity === 'VALID'
    && a.approver?.kind === 'human' && !a.approver?.derivedFrom && Date.parse(a.expiresAt) > Date.now() && signedByDaemon(rt, a)) ?? null;
}
/** In daemon mode, only a record the approval daemon signed counts; otherwise always true. */
const signedByDaemon = (rt, a) => !rt.approvals.remote || Boolean(rt.approvals.remote.verifyGrant(a));

/** Asks for the autonomy mandate of a run (pending until the person confirms it with the approval daemon, web flow in daemon mode). */
// With startWhenDecided, the run waits for this decision (awaitingMandate) and starts once the person
// decides it, on any channel (see startAfterMandate in autopilot.mjs).
export function requestMandate(rt, runId, { requestedBy, budgetUsd = null, startWhenDecided = false }) {
  const run = rt.workflows.getRun(runId);
  const req = rt.approvals.request({ action: 'run.autonomy', target: `run:${run.id}`, environment: 'local', scope: `Agents decide for ${run.id}`,
    reason: `${MANDATE_SCOPE}${budgetUsd ? ` Budget: $${budgetUsd}.` : ''}`.slice(0, 1000), requestedBy });
  if (startWhenDecided) rt.state.update('workflowRuns', run.id, (r) => { r.awaitingMandate = req.id; r.updatedAt = now(); return r; });
  return req;
}

/**
 * The terms of a mandate decided in a terminal: always MANDATE_DAYS and one use, as on the web. A
 * lifetime or a number of uses given for it is refused rather than silently changed.
 */
export function mandateTerms({ expires, uses } = {}) {
  const minutes = MANDATE_DAYS * 24 * 60;
  if ((expires !== undefined && expires !== minutes) || (uses !== undefined && uses !== 1)) {
    throw new KelvyronError('USAGE', `A mandate for the agents is always granted for ${MANDATE_DAYS} days, once: leave out --expires and --uses.`);
  }
  return { expiresInMinutes: minutes, maxUses: 1 };
}

/** Grants the autonomy mandate of a run. The approver must be a human on a trusted channel (ApprovalEngine.grant checks it). */
// In daemon mode the approver carries the passphrase (terminal), which the daemon verifies.
export function grantMandate(rt, runId, { approver, budgetUsd = null }) {
  const req = requestMandate(rt, runId, { requestedBy: approver.name, budgetUsd });
  const rec = rt.approvals.grant(req.id, { approver, expiresInMinutes: MANDATE_DAYS * 24 * 60, maxUses: 1 });
  rt.audit.record('autonomy.granted', { runId, approvalId: rec.id, expiresAt: rec.expiresAt, ...(rt.approvals.remote ? { signedBy: 'approval-daemon' } : {}) }, approver.name);
  return rec;
}

/** What covers the operations of a task: the run's mandate, or for created work tasks the human approval of the plan and its tasks. */
export function coverParent(rt, task) {
  const runId = task.workflowRunId;
  if (!runId) return null;
  const m = mandateFor(rt, runId);
  if (m) return m;
  if (!String(task.workflowKey ?? '').startsWith('work:')) return null;
  return rt.approvals.list().find((a) => a.action === 'decision.approve' && a.target === `gate:${runId}:plan-and-tasks-approval` && ['APPROVED', 'CONSUMED'].includes(a.status)
    && a.approver?.kind === 'human' && !a.approver?.derivedFrom && signedByDaemon(rt, a)) ?? null;
}

/** Derives one grant when nothing usable covers the operation yet. Returns the grant, or null when already allowed. */
function derive(rt, parent, task, { action, target, context = null, deliberation = null }, actor) {
  if (rt.guard.check({ action, target, ...(context ? { context } : {}) }).allowed && action !== 'decision.approve') return null;
  const via = parent.action === 'run.autonomy' ? 'the autonomy mandate' : 'the approval of the plan and its tasks';
  const req = rt.approvals.request({ action, target, environment: 'local', reason: approvalText(`Covered by ${via} (${parent.id}): ${task.title}`), requestedBy: actor, ...(context ? { context } : {}) });
  return rt.approvals.grantDerived(req.id, { parentId: parent.id, runId: task.workflowRunId, by: actor, deliberation });
}

/** Remote providers an AI call with these requirements may use (primary, escalation, fallbacks). */
async function remoteProviders(rt, requirements) {
  if (!rt.ai.registry.discovered.size) await rt.ai.refresh();
  const sel = rt.ai.plan({ needsStructured: true, ...requirements });
  const chain = [sel.primary, ...(sel.escalation ?? []), ...(sel.fallbacks ?? [])].filter(Boolean);
  return [...new Set(chain.map((m) => m.provider))].filter((p) => rt.ai.providers.get(p)?.remote);
}

/**
 * Before a task runs: the grants its operations need, derived from what covers it (mandate, or the
 * plan and tasks approval for created work tasks). Best effort: when nothing can be derived the task
 * asks for its approval as before.
 */
export async function coverTask(orc, task, executor, actor, requirements = null) {
  const rt = orc.rt;
  const parent = coverParent(rt, task);
  if (!parent) return [];
  const granted = [];
  try {
    const agentRun = executor === 'agent' || (executor === 'ai' && orc.analysisPlan(task, { probe: false }).executor === 'agent');
    if (agentRun) { const g = derive(rt, parent, task, { action: 'agent.execute', target: `task:${task.id}` }, actor); if (g) granted.push(g.id); }
    if (executor === 'ai' || requirements) {
      const req = requirements ?? { complexity: orc.complexityOf(task), ...(task.executionPolicy?.modelRequirements ?? {}) };
      for (const p of await remoteProviders(rt, req)) {
        const g = derive(rt, parent, task, { action: 'ai.invoke.remote', target: `provider:${p}`, context: { taskId: task.id } }, actor);
        if (g) granted.push(g.id);
      }
    }
  } catch (e) {
    rt.audit.record('approval.derived.refused', { taskId: task.id, parent: parent.id, reason: String(e.message).slice(0, 200) }, actor);
  }
  return granted;
}

// ---------------------------------------------------------------- deliberation state (on the run)

function state(rt, runId, gate) {
  const run = rt.workflows.getRun(runId);
  return { revisions: 0, critiques: 0, escalated: false, revisedAt: null, pendingRevision: null, entries: [], ...(run.deliberation?.[gate] ?? {}) };
}
function save(rt, runId, gate, patch) {
  return rt.state.update('workflowRuns', runId, (r) => {
    const cur = { revisions: 0, critiques: 0, escalated: false, revisedAt: null, pendingRevision: null, entries: [], ...(r.deliberation?.[gate] ?? {}) };
    const next = { ...cur, ...patch, entries: [...cur.entries, ...(patch.add ?? [])].slice(-MAX_ENTRIES) };
    delete next.add;
    r.deliberation = { ...(r.deliberation ?? {}), [gate]: next };
    r.updatedAt = now();
    return r;
  });
}
export const deliberationOf = (run, gate) => run?.deliberation?.[gate] ?? null;

// ---------------------------------------------------------------- versions of the work (reworks)

// A work task is "work:<key>"; its reworks are "work:<key>~r<round>". The acceptance gate of a round is
// "delivery-acceptance~r<round>" (its gate stays "delivery-acceptance").
export const workBase = (wk) => String(wk ?? '').replace(/^work:/, '').replace(/~r\d+$/, '');
const roundOf = (wk) => Number(/~r(\d+)$/.exec(String(wk ?? ''))?.[1] ?? 0);
/** The current version of each work task of a run: a rework replaces the version it redoes. */
export function currentWork(rt, runId) {
  const latest = new Map();
  for (const t of rt.tasks.list({ workflowRunId: runId })) {
    if (!String(t.workflowKey ?? '').startsWith('work:')) continue;
    const k = workBase(t.workflowKey); const cur = latest.get(k);
    if (!cur || roundOf(t.workflowKey) > roundOf(cur.workflowKey)) latest.set(k, t);
  }
  return [...latest.values()].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

// ---------------------------------------------------------------- the critic and the author

/** The AI provider the critic uses: another one than the author's when one is configured; null when none can be planned. */
async function criticProvider(rt, authorProvider) {
  if (!rt.ai.registry.discovered.size) await rt.ai.refresh();
  let sel;
  // No usable AI provider: the call goes to an agent provider (judgementAgent) or fails with the reason.
  try { sel = rt.ai.plan({ needsStructured: true, complexity: 'high' }); } catch { return null; }
  const chain = [sel.primary, ...(sel.escalation ?? []), ...(sel.fallbacks ?? [])].filter(Boolean).map((m) => m.provider);
  return chain.find((p) => p !== authorProvider) ?? null;
}

function contractText(rt, id) {
  try {
    const c = rt.agents.contract(id);
    return `You act as the ${c.name}. Mission: ${c.mission}\nQuality criteria: ${c.qualityCriteria.join('; ')}`;
  } catch { return 'You are a careful reviewer working inside KELVYRON.'; }
}

/**
 * Who answers a deliberation call (providers.ai.useAgentsForAnalysis, as for analysis tasks): an AI
 * provider with an API key when one is configured ("auto") or always ("never"); otherwise a usable,
 * authenticated agent provider that supports read-only missions, another one than the author's
 * (avoid) when there is a choice. Returns null for the AI provider layer.
 */
export function judgementAgent(orc, avoid = null) {
  const mode = orc.analysisMode();
  if (mode === 'never' || (mode === 'auto' && orc.aiInventory().keyed.length)) return null;
  const ms = orc.rt.missions;
  const usable = [];
  for (const id of ms.providers.keys()) {
    try { if (ms.health(id).usable && ms.providers.get(id).supports('readOnlyMode')) usable.push(id); } catch { /* not usable */ }
  }
  return usable.find((id) => id !== avoid) ?? usable[0] ?? null;
}

// The JSON a judgement mission must print, from the schema of the call (field names and types).
function templateOf(schema) {
  const ex = (s) => (s?.enum ? s.enum.join(' or ') : s?.type === 'array' ? [ex(s.items)] : s?.type === 'object' ? Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, ex(v)])) : s?.type === 'string' ? (s.maxLength ? `... (at most ${s.maxLength} characters)` : '...') : s?.type === 'boolean' ? true : s?.type === 'number' || s?.type === 'integer' ? 0 : '...');
  return JSON.stringify(ex(schema));
}

// A deliberation call run as a read-only sandbox mission of the agent provider (no file change, the
// answer in the result block), validated against the same schema and rules as the AI path. An answer
// outside them gets one more attempt with the problems listed (the AI path escalates likewise).
export const JUDGEMENT_ATTEMPTS = 2;
async function invokeAgent(orc, gateTask, parent, { agent, provider, avoid = null, system, user, schema, template, validateOutput, actor }) {
  const rt = orc.rt;
  if (parent) await coverTask(orc, gateTask, 'agent', actor);
  const task = { ...gateTask, acceptanceCriteria: ['Answer with the JSON object described below, every required field filled'], executionPolicy: { ...(gateTask.executionPolicy ?? {}), requiredCapabilities: ['readOnlyMode'] } };
  let refused = null; let relayedFrom = null;
  for (let attempt = 1; ; attempt++) {
    const message = refused ? `${user}\n\nYOUR PREVIOUS ANSWER WAS REFUSED: ${refused.join('; ')}\nAnswer again with the corrected JSON object.` : user;
    const mission = rt.missions.create(task, { cwd: rt.root, isolation: 'none', kind: 'judgement', readOnly: true, provider, message, complexity: 'high' });
    Object.assign(mission, { instructions: `${contractText(rt, agent)}\n${system}`, resultTemplate: template ?? templateOf(schema) });
    const res = await rt.missions.execute(mission, { actor, task, preferredProvider: provider });
    const why = res.mission.history.at(-1)?.reason ?? '';
    // A failure of the provider on its side (a model refused, the connection, a quota, the login)
    // hands the judgement once to another provider (audited mission.provider.relay), even the one of
    // the author: the entry then says so (sameProviderAsAuthor), and the role model of a review
    // (tuning.mjs) is not the one that wrote the work unless the person set it so.
    if (['FAILED', 'TIMED_OUT'].includes(res.status) && !relayedFrom && RELAY_CLASSES.includes(res.mission.errorClass) && !res.verification?.readOnlyViolation) {
      const to = rt.missions.relayProvider(task, provider);
      if (to) {
        rt.audit.record('mission.provider.relay', { taskId: gateTask.id, missionId: mission.id, from: provider, to, errorClass: res.mission.errorClass, reason: why.slice(0, 300) }, actor);
        relayedFrom = provider; provider = to; attempt--;
        continue;
      }
    }
    // A mission that ended without its result block is asked again like a refused answer; any other
    // failure ends the deliberation step at once.
    const noBlock = res.status === 'FAILED' && res.mission.errorClass === 'INVALID_OUTPUT' && isResultFormatFailure(why) && !res.verification?.readOnlyViolation;
    if (res.status !== 'COLLECTED' && !(noBlock && attempt < JUDGEMENT_ATTEMPTS)) throw new KelvyronError('PROVIDER', `read-only ${provider} mission ${mission.id} ${res.status}: ${why}`.slice(0, 400));
    const json = res.status === 'COLLECTED' ? res.result : null;
    const issues = res.status === 'COLLECTED' ? [...schemaValidate(schema, json), ...(validateOutput?.({ json }) ?? [])] : [`${why}: end the answer with exactly one result block holding the JSON object`];
    if (!issues.length) return { json, provider, model: 'read-only mission', missionId: mission.id, ...(relayedFrom ? { relayedFrom, sameProviderAsAuthor: Boolean(avoid && provider === avoid) } : {}) };
    rt.audit.record('deliberation.answer.refused', { taskId: gateTask.id, missionId: mission.id, provider, attempt, issues: issues.slice(0, 5).map((i) => String(i).slice(0, 200)) }, actor);
    if (attempt >= JUDGEMENT_ATTEMPTS) throw new KelvyronError('PROVIDER', `the ${provider} read-only mission ${mission.id} answered outside the expected format: ${issues.slice(0, 3).join('; ')}`.slice(0, 400));
    refused = issues.slice(0, 10).map((i) => String(i).slice(0, 300));
  }
}

async function invoke(orc, gateTask, parent, { agent, provider, avoid = null, system, user, schema, template, validateOutput, actor }) {
  const rt = orc.rt;
  const viaAgent = judgementAgent(orc, avoid);
  if (viaAgent) return invokeAgent(orc, gateTask, parent, { agent, provider: viaAgent, avoid, system, user, schema, template, validateOutput, actor });
  const requirements = { complexity: 'high', ...(provider ? { provider } : {}) };
  if (parent) await coverTask(orc, gateTask, 'gate', actor, requirements);
  const res = await rt.ai.invoke({ purpose: `deliberation:${agent}`, taskId: gateTask.id, actor, schema, requirements, system: `${contractText(rt, agent)}\n\n${system}`,
    messages: [{ role: 'user', content: user }], maxTokens: 4000, validateOutput });
  return res;
}

function planMaterial(rt, run) {
  const plan = run.taskMap?.plan ? rt.tasks.get(run.taskMap.plan) : null;
  const breakdown = run.taskMap?.breakdown ? rt.tasks.get(run.taskMap.breakdown) : null;
  const technologies = plan?.result?.output?.technologies;
  return { plan, breakdown, planText: contentOf(plan), tasks: breakdown?.result?.output?.tasks ?? [], technologies: Array.isArray(technologies) ? technologies : [] };
}
/** The technology choices of the plan of a run (empty when none). */
export const planTechnologies = (rt, run) => planMaterial(rt, run).technologies;
const techBlock = (list) => (list.length ? `\n\nTECHNOLOGIES:\n${clip(JSON.stringify(list, null, 2), 6000)}` : '');

// What the critic of a plan checks. Seen live: a task asked for a text identical to its review and
// for renumbered sources at once, and failed on one of them; a go or no-go task failed the run.
export const PLAN_CRITIC_RULES = 'Review the plan, its technology choices and the task list proposed for the objective. Answer "agree" when they deliver the objective with checkable tasks and sensible dependencies, even if you would phrase things differently. Answer "revise" only for problems that matter: a missing part of the objective, a wrong order, a change that one agent can make in one session split into several implementation tasks, an unverifiable task, an unrealistic scope, a technology that does not fit the objective or the project, a task that needs a technology the plan does not list, a task whose acceptance criteria cannot all be met together (for example an unchanged copy of a text and a change to that text), a code review asked for a check that a read-only reviewer cannot make (creating a file or a temporary directory, starting a server, using a browser), a task that waits for an answer from the person or decides whether the tasks after it run (a go or no-go step), a criterion that only a shell script or a shell line typed as it is can show (agents run tests and Node scripts), or a research task that needs a site no task names a page of. Judge the plan at the size of the objective: never ask for personas, a product framing, a market study or any other task or document the objective does not need. A criterion written `<command>` passes (for example `node --test` passes) or <path> contains "<text>" is checked by KELVYRON itself, in a sandbox on a copy of the project: it is verifiable and no agent types it, so never ask to replace, reword or drop it. List each problem in "issues" as an instruction the author can apply. Respond only with the JSON object.';

// A software delivery has a plan and no task list to review.
export const IMPLEMENTATION_PLAN_CRITIC_RULES = 'Review the implementation plan proposed for the objective in a software project, and its technology choices. Answer "agree" when following it delivers the objective and the result can be checked, even if you would phrase things differently. Answer "revise" only for problems that matter: a missing or misread part of the objective, a risky or large change the objective did not ask for, an approach that does not fit the project, a technology that does not fit or is not needed, or no test of what the objective asks. A question the plan leaves open is fine when it states the default it will apply. Judge the plan at the size of the objective: never ask for personas, a market study or any other document the objective does not need. List each problem in "issues" as an instruction the author can apply. Respond only with the JSON object.';

// A generic plan: clarify and plan, nothing is executed after it.
export const PLAN_ONLY_CRITIC_RULES = 'Review the plan proposed for the objective, and its technology choices when it has any. Nothing is executed after it: the plan is what is delivered. Answer "agree" when it covers the objective with tasks that can be checked and sensible dependencies, even if you would phrase things differently. Answer "revise" only for problems that matter: a missing or misread part of the objective, a wrong order, a task that cannot be checked, an unrealistic scope. A question the plan leaves open is fine when it states the default it will apply. Judge the plan at the size of the objective: never ask for personas, a market study or any other document the objective does not need. List each problem in "issues" as an instruction the author can apply. Respond only with the JSON object.';

async function critiquePlan(orc, gateTask, run, parent, actor) {
  const rt = orc.rt;
  const m = planMaterial(rt, run);
  const author = m.plan?.result?.provider?.provider ?? null;
  const provider = await criticProvider(rt, author);
  const res = await invoke(orc, gateTask, parent, {
    agent: 'product-owner', provider, avoid: author, schema: CRITIC_SCHEMA, actor,
    system: m.breakdown ? PLAN_CRITIC_RULES : gateTask.gate === 'plan-approval' ? PLAN_ONLY_CRITIC_RULES : IMPLEMENTATION_PLAN_CRITIC_RULES,
    user: `OBJECTIVE: ${run.objective}\n\nPLAN:\n${clip(m.planText, 12000)}${techBlock(m.technologies)}${m.breakdown ? `\n\nTASKS:\n${clip(JSON.stringify(m.tasks, null, 2), 12000)}` : ''}`,
  });
  return { ...res.json, agent: 'product-owner', provider: res.provider, relayedFrom: res.relayedFrom ?? null, sameProviderAsAuthor: res.sameProviderAsAuthor ?? false };
}

async function critiqueWork(orc, gateTask, run, parent, actor) {
  const rt = orc.rt;
  const work = currentWork(rt, run.id);
  const code = work.some((t) => AGENT_TYPES.has(t.type));
  const agent = code ? 'qa-engineer' : 'product-owner';
  const authors = new Set(work.map((t) => t.result?.provider?.provider).filter(Boolean));
  const author = authors.size === 1 ? [...authors][0] : null;
  const provider = await criticProvider(rt, author);
  const res = await invoke(orc, gateTask, parent, {
    agent, provider, avoid: author, schema: WORK_CRITIC_SCHEMA, actor,
    system: WORK_CRITIC_RULES,
    user: `OBJECTIVE: ${run.objective}\n\n${deliveredWork(work, { all: rt.tasks.list({ workflowRunId: run.id }) })}`,
  });
  return { ...res.json, agent, provider: res.provider, relayedFrom: res.relayedFrom ?? null, sameProviderAsAuthor: res.sameProviderAsAuthor ?? false };
}

export const WORK_CRITIC_RULES = `Review the delivered work against the objective and each task's acceptance criteria. Answer "agree" when the objective is delivered and every criterion is met with evidence (a criterion that applies only under a condition is met when the condition does not arise). Answer "revise" when something required is missing or wrong, list each problem in "issues" as an instruction the author of the task can apply, and list in "redo" the keys (shown in brackets) of the tasks that must be redone, including a task that must change because a task it depends on changes. A code review of the delivered work that asks for changes (REVIEW VERDICT: REQUEST_CHANGES) does not leave the work finished: answer "revise" and redo the task it reviewed and that review, unless what it asks is wrong or outside the objective, and then say why in "summary". ${READ_ONLY_REVIEW} Do not redo a code review to obtain such a check: when it matters, redo the implementation task and ask it for a test that makes it. Respond only with the JSON object.`;

/** The author revises the plan and the task list with a critique or a person's comment, then both are saved as new versions. */
export async function revisePlan(orc, gateTask, run, { feedback, from }, parent, actor) {
  const rt = orc.rt;
  const m = planMaterial(rt, run);
  if (!m.plan) throw new KelvyronError('VALIDATION', 'This run has no plan to revise');
  if (!m.breakdown) return reviseImplementationPlan(orc, gateTask, run, m, { feedback, from }, parent, actor);
  const res = await invoke(orc, gateTask, parent, {
    agent: 'project-manager', provider: null, schema: REVISION_SCHEMA, template: REVISION_TEMPLATE, actor,
    system: `Revise the plan and the task list with the feedback below. Keep what is right; change what the feedback asks. "plan" is the full revised plan in Markdown; "technologies" is the full revised list of technology choices; "tasks" is the full revised task list; "summary" says what changed and, when you disagree with part of the feedback, why.\n\n${BREAKDOWN_RULES_HINT}\n\n${TECHNOLOGY_HINT}`,
    user: `OBJECTIVE: ${run.objective}\n\nFEEDBACK (${from}):\n${clip(feedback, 6000)}\n\nCURRENT PLAN:\n${clip(m.planText, 12000)}\n\nCURRENT TECHNOLOGIES:\n${clip(JSON.stringify(m.technologies, null, 2), 6000)}\n\nCURRENT TASKS:\n${clip(JSON.stringify(m.tasks, null, 2), 12000)}`,
    validateOutput: (r) => [...orc.breakdownIssues(r.json?.tasks), ...technologyIssues(r.json?.technologies)],
  });
  const { plan: planText, tasks, summary } = res.json;
  // A revision that leaves out the list keeps the current one.
  const technologies = Array.isArray(res.json.technologies) ? res.json.technologies : m.technologies;
  const list = ['## Tasks', '', ...tasks.map((t) => `- **${t.title}** (${t.type})${t.dependsOn?.length ? `, after ${t.dependsOn.join(', ')}` : ''}: ${t.objective ?? ''}`)].join('\n');
  const by = `project-manager via ${res.provider}/${res.model} (revision)`;
  const planOut = { ...(m.plan.result?.output ?? {}), content: planText, technologies, summary: `Revised: ${summary}` };
  const bdOut = { ...(m.breakdown.result?.output ?? {}), content: list, tasks, summary: `Revised: ${summary}` };
  const planDlv = rt.deliverables.save({ name: m.plan.deliverable ?? m.plan.title, taskId: m.plan.id, workflowRunId: run.id, content: planOut, producedBy: by, evidence: { revision: from } });
  const bdDlv = rt.deliverables.save({ name: m.breakdown.deliverable ?? m.breakdown.title, taskId: m.breakdown.id, workflowRunId: run.id, content: bdOut, producedBy: by, evidence: { revision: from } });
  rt.tasks.setResult(m.plan.id, { ...m.plan.result, output: planOut, deliverable: planDlv ?? m.plan.result?.deliverable ?? null });
  rt.tasks.setResult(m.breakdown.id, { ...m.breakdown.result, output: bdOut, deliverable: bdDlv ?? m.breakdown.result?.deliverable ?? null });
  rt.audit.record('deliberation.revised', { runId: run.id, from, tasks: tasks.length }, actor);
  return { summary, tasks: tasks.length, provider: res.provider, agent: 'project-manager' };
}

/** A plan with no task list (software delivery, generic plan), revised by its author. */
async function reviseImplementationPlan(orc, gateTask, run, m, { feedback, from }, parent, actor) {
  const rt = orc.rt;
  const author = m.plan.assignedAgent ?? 'tech-lead';
  const res = await invoke(orc, gateTask, parent, {
    agent: author, provider: null, schema: PLAN_REVISION_SCHEMA, template: PLAN_REVISION_TEMPLATE, actor,
    system: `Revise the ${gateTask.gate === 'implementation-plan-approval' ? 'implementation plan' : 'plan'} with the feedback below. Keep what is right; change what the feedback asks. "plan" is the full revised plan in Markdown; "technologies" is the full revised list of technology choices; "summary" says what changed and, when you disagree with part of the feedback, why.\n\n${TECHNOLOGY_HINT}`,
    user: `OBJECTIVE: ${run.objective}\n\nFEEDBACK (${from}):\n${clip(feedback, 6000)}\n\nCURRENT PLAN:\n${clip(m.planText, 12000)}\n\nCURRENT TECHNOLOGIES:\n${clip(JSON.stringify(m.technologies, null, 2), 6000)}`,
    validateOutput: (r) => technologyIssues(r.json?.technologies),
  });
  const { plan: planText, summary } = res.json;
  const technologies = Array.isArray(res.json.technologies) ? res.json.technologies : m.technologies;
  const planOut = { ...(m.plan.result?.output ?? {}), content: planText, technologies, summary: `Revised: ${summary}` };
  const dlv = rt.deliverables.save({ name: m.plan.deliverable ?? m.plan.title, taskId: m.plan.id, workflowRunId: run.id, content: planOut, producedBy: `${author} via ${res.provider}/${res.model} (revision)`, evidence: { revision: from } });
  rt.tasks.setResult(m.plan.id, { ...m.plan.result, output: planOut, deliverable: dlv ?? m.plan.result?.deliverable ?? null });
  rt.audit.record('deliberation.revised', { runId: run.id, from }, actor);
  return { summary, tasks: 0, provider: res.provider, agent: author };
}
const PLAN_REVISION_SCHEMA = {
  type: 'object', required: ['plan', 'summary'],
  properties: { plan: REVISION_SCHEMA.properties.plan, technologies: REVISION_SCHEMA.properties.technologies, summary: REVISION_SCHEMA.properties.summary },
};
const PLAN_REVISION_TEMPLATE = JSON.stringify({ plan: 'the full revised plan in Markdown', technologies: [{ name: '...', purpose: '...', reason: '...', alternatives: ['...'] }], summary: '... (at most 1500 characters)' });
export const BREAKDOWN_RULES_HINT = 'Each task: {"key": "lowercase-hyphenated-id", "title": "at most 200 characters", "type": one of analysis, research, document, deliverable, planning, review, implementation, code-review, "objective": "at most 2000 characters", "acceptanceCriteria": ["1 to 8 checkable criteria, each at most 500 characters"], "dependsOn": ["keys"], "files": ["relative paths, implementation tasks only"], "research": {"urls": ["up to 3 https addresses to read first"], "query": "short web search query, at most 120 characters, in the language of the pages"} (research tasks only, optional)}. 1 to 12 tasks, no cycle, as few as the work needs: a change one agent can make in one session is ONE implementation task (code, tests, documentation) and one code-review. Under the autonomy mandate, research reads without asking only the sites of the pages the tasks name: name a page of every site the research may use. No task waits for an answer from the person: they approve the plan and its tasks once, before the work starts, and a planning, analysis, research or document task cannot ask them anything. What must be decided (the audience, a length, a file name or location, a version) is written in the plan as a decision with a proposed default, which that approval confirms, and the tasks apply it. A review reports what it found and corrects what it can in its own result; it does not decide whether the tasks after it run (no go or no-go task, no criterion that waits for a verdict): they always run, and the acceptance of the delivered work decides. A task that writes or uses a text depends on the task that produces that text, not only on its review. The acceptance criteria of a task must all be possible together (not an unchanged copy of a text and a change to it). Only "research" tasks read the web: KELVYRON fetches their pages before they run. Every other type works only from the project and the results of the tasks it depends on, so a task that must consult a web page, check a fact online or find the current version of something is a "research" task (with its "research" hints), and the tasks that use its findings depend on it. Any change to files of the project (code, tests, configuration, README.md, docs/) is an "implementation" task. A "code-review" runs read-only (no file or temporary directory created, no server, no browser): its criteria only ask for what reading the code and running commands that write nothing can show; a check that needs more is a test the implementation task writes, asked for as `<command>` passes. KELVYRON checks two criteria forms itself, written in English whatever the project language: `<command>` passes (for example `node --test` passes) and <path> contains "<text>". When you revise a plan, keep these criteria even if a critic asks to replace them, and say that KELVYRON runs them.';
const TECHNOLOGY_HINT = `Each technology: {"name": "at most 100 characters", "purpose": "what it is used for", "reason": "why this one", "alternatives": ["options set aside"]}, at most ${TECHNOLOGY_LIMITS.maxTechnologies}: every language, runtime, framework, library, storage, test tool or external service the work uses or adds, and nothing the tasks do not need.`;
// What the author revising a plan as a read-only mission must print (the task list in full).
const REVISION_TEMPLATE = JSON.stringify({ plan: 'the full revised plan in Markdown', technologies: [{ name: '...', purpose: '...', reason: '...', alternatives: ['...'] }], tasks: [{ key: 'lowercase-hyphenated-id', title: '...', type: 'implementation', objective: '...', acceptanceCriteria: ['1 to 8 criteria, each at most 500 characters'], dependsOn: ['keys'], files: ['relative paths, implementation tasks only'] }], summary: '... (at most 1500 characters)' });

/**
 * The deliberation of a gate under a mandate. Returns { agreed, record } when the critic agrees,
 * { escalate, summary } when the person must decide.
 */
export async function deliberate(orc, gateTask, run, parent, actor) {
  const rt = orc.rt;
  const gate = gateTask.gate;
  let st = state(rt, run.id, gate);
  for (;;) {
    let c;
    try {
      c = gate === 'delivery-acceptance' ? await critiqueWork(orc, gateTask, run, parent, actor) : await critiquePlan(orc, gateTask, run, parent, actor);
    } catch (e) {
      const summary = `The critic could not review (${String(e.message).slice(0, 200)}): you decide.`;
      save(rt, run.id, gate, { escalated: true, add: [{ at: now(), role: 'system', summary }] });
      return { escalate: true, summary };
    }
    const entry = { at: now(), role: 'critic', agent: c.agent, provider: c.provider, ...(c.relayedFrom ? { relayedFrom: c.relayedFrom, sameProviderAsAuthor: c.sameProviderAsAuthor } : {}), verdict: c.verdict, summary: clip(c.summary, 1500), issues: (c.issues ?? []).slice(0, 10).map((i) => clip(i, 500)) };
    st = state(rt, run.id, gate);
    save(rt, run.id, gate, { critiques: st.critiques + 1, add: [entry] });
    rt.audit.record('deliberation.critique', { runId: run.id, gate, verdict: c.verdict, agent: c.agent, provider: c.provider }, actor);
    if (c.verdict === 'agree') {
      // Under a mandate that does not give them the technology choices, the agents agree and the person decides.
      const theirs = String(parent?.reason ?? '').includes(TECHNOLOGY_GRANT);
      const tech = gate !== 'delivery-acceptance' && !theirs ? planTechnologies(rt, rt.workflows.getRun(run.id)) : [];
      if (tech.length) {
        const summary = `The agents agree on the plan${gate === 'plan-and-tasks-approval' ? ' and its tasks' : ''} (${c.agent}: ${entry.summary}). The technology choices are yours to approve: ${tech.map(technologyLine).join('; ')}.`;
        save(rt, run.id, gate, { escalated: true, add: [{ at: now(), role: 'system', summary: 'The technology choices go to you.' }] });
        rt.audit.record('deliberation.escalated', { runId: run.id, gate, reason: 'technologies', technologies: tech.length }, actor);
        return { escalate: true, summary: clip(summary, 900) };
      }
      return { agreed: true, record: { runId: run.id, gate, critic: c.agent, provider: c.provider, critiques: st.critiques + 1, revisions: st.revisions, summary: entry.summary } };
    }
    // The delivered work: the agents redo the tasks the critic names, at most MAX_REWORKS times.
    let redo = [];
    if (gate === 'delivery-acceptance') {
      const known = new Map(currentWork(rt, run.id).filter((t) => t.status === 'COMPLETED').map((t) => [workBase(t.workflowKey), t]));
      redo = [...new Set((Array.isArray(c.redo) ? c.redo : []).map((k) => workBase(String(k).replace(/^\[|\]$/g, '').trim())))].filter((k) => known.has(k));
      if (redo.length && st.revisions < MAX_REWORKS) return { rework: { keys: redo, entry, critic: c.agent } };
    }
    if (gate === 'delivery-acceptance' || st.revisions >= MAX_REVISIONS) {
      const why = st.revisions >= MAX_REWORKS ? ` (after ${st.revisions} rework${st.revisions === 1 ? '' : 's'})` : !redo.length ? ' (it named no task to redo)' : '';
      // No revision follows this last critique: what the author wrote before it would read as its answer
      // (seen live: "the feedback is applied in full" under an objection nobody had answered).
      const summary = gate === 'delivery-acceptance'
        ? `The ${c.agent} does not accept the delivered work${why}: ${entry.summary}${entry.issues.length ? ` Issues: ${entry.issues.join('; ')}` : ''}`
        : `The agents did not agree after ${st.revisions} revision${st.revisions === 1 ? '' : 's'}, and the last objection has no answer (the plan has not changed since it). ${c.agent}: ${entry.summary}${entry.issues.length ? ` Issues: ${entry.issues.join('; ')}` : ''}`;
      save(rt, run.id, gate, { escalated: true, add: [{ at: now(), role: 'system', summary: 'Escalated to you.' }] });
      rt.audit.record('deliberation.escalated', { runId: run.id, gate }, actor);
      return { escalate: true, summary: clip(summary, 900) };
    }
    try {
      const r = await revisePlan(orc, gateTask, rt.workflows.getRun(run.id), { feedback: [entry.summary, ...entry.issues].join('\n- '), from: `critic ${c.agent}` }, parent, actor);
      st = state(rt, run.id, gate);
      save(rt, run.id, gate, { revisions: st.revisions + 1, revisedAt: now(), add: [{ at: now(), role: 'author', agent: r.agent, provider: r.provider, summary: clip(r.summary, 1500) }] });
    } catch (e) {
      const summary = `The author could not revise the plan (${String(e.message).slice(0, 200)}). Critic: ${entry.summary}`;
      save(rt, run.id, gate, { escalated: true, add: [{ at: now(), role: 'system', summary }] });
      return { escalate: true, summary: clip(summary, 900) };
    }
  }
}

/**
 * A software delivery has no acceptance step. What its final review says must be fixed ("mustFix") is
 * fixed by the agents under a mandate, then checked and reviewed again, at most MAX_REWORKS times
 * (seen live: a review asked for a fix before delivery and the run completed as it was). Without a
 * mandate, or once the rounds are used, the list stays in the review for the person. Best effort:
 * the review is complete either way.
 */
export function correctAfterReview(orc, reviewId, actor) {
  const rt = orc.rt;
  const review = rt.tasks.get(reviewId);
  const { fixStep, checkStep, mustFix: asked } = review.inputs ?? {};
  const fixes = (Array.isArray(review.result?.output?.mustFix) ? review.result.output.mustFix : []).filter((x) => typeof x === 'string' && x.trim()).slice(0, 10);
  if (!asked || !fixes.length || !review.workflowRunId || !mandateFor(rt, review.workflowRunId)) return null;
  const run = rt.workflows.getRun(review.workflowRunId);
  const round = Number(/~r(\d+)$/.exec(review.workflowKey)?.[1] ?? 0) + 1;
  if (run.status === 'CANCELLED' || round > MAX_REWORKS) {
    rt.audit.record('review.fixes.left', { runId: run.id, taskId: review.id, fixes: fixes.length }, actor);
    return null;
  }
  try {
    const at = (step, n) => rt.tasks.get(run.taskMap[n ? `${step}~r${n}` : step]);
    const [fix0, check0, review0] = [at(fixStep, 0), at(checkStep, 0), at(review.workflowKey.split('~')[0], 0)];
    const again = (first, extra) => rt.tasks.create({
      title: `${first.title} (rework ${round})`, type: first.type, mode: first.mode, assignedAgent: first.assignedAgent, owner: first.owner,
      acceptanceCriteria: first.acceptanceCriteria, files: first.files ?? [], workflowRunId: run.id, executionPolicy: first.executionPolicy, inputs: first.inputs,
      workflowKey: `${first.workflowKey}~r${round}`, idempotencyKey: `fix:${review.id}:${first.workflowKey}`, createdBy: actor, ...extra,
    });
    const fix = again(fix0, { objective: clip(`${fix0.objective}\n\nThe final review of the delivered work says what must be fixed:\n${fixes.map((f) => `- ${f}`).join('\n')}\nKeep what is right, fix what is listed.`, 4000),
      dependencies: [...new Set([...fix0.dependencies, at(fixStep, round - 1).id, review.id])] });
    const check = again(check0, { objective: check0.objective, dependencies: [fix.id] });
    // The next review reads the approved plan again, like the first one.
    const plans = review0.dependencies.filter((id) => rt.tasks.get(id).type === 'planning');
    const next = again(review0, { objective: review0.objective, dependencies: [...plans, fix.id, check.id, review.id], deliverable: review0.deliverable ?? review0.title });
    const steps = [fix, check, next];
    const keyOf = new Map([...Object.entries(run.taskMap).map(([k, id]) => [id, k]), ...steps.map((t) => [t.id, t.workflowKey])]);
    rt.workflows.addSteps(run.id, steps.map((t) => ({ key: t.workflowKey, taskId: t.id, title: t.title, type: t.type, agent: t.assignedAgent, dependsOn: t.dependencies.map((id) => keyOf.get(id)).filter(Boolean) })), actor);
    rt.audit.record('review.fixes.scheduled', { runId: run.id, round, fixes: fixes.length, tasks: steps.map((t) => t.id) }, actor);
    return { round, tasks: steps.map((t) => t.id) };
  } catch (e) {
    rt.audit.record('review.fixes.refused', { runId: run.id, taskId: review.id, reason: String(e.message).slice(0, 200) }, actor);
    return null;
  }
}

/**
 * The critic did not accept the delivered work: a new version of each task it named, with the critique
 * and the previous result (a dependency, so it is in the context), then a new acceptance gate after
 * them. The current gate is superseded (the caller cancels it). Returns { round, tasks, gateId }.
 */
export function scheduleRework(orc, gateTask, run, { keys, entry, critic, person = null }, actor) {
  const rt = orc.rt;
  const gate = gateTask.gate;
  const st0 = state(rt, run.id, gate);
  const round = st0.revisions + (st0.personReworks ?? 0) + 1;
  const byBase = new Map(currentWork(rt, run.id).map((t) => [workBase(t.workflowKey), t]));
  // The dependencies between the tasks, by key, come from their first version (a rework of a rework
  // depends only on the version it redoes), and the order they were created in follows them.
  const all = rt.tasks.list({ workflowRunId: run.id });
  const first = new Map(all.filter((t) => /^work:[^~]+$/.test(String(t.workflowKey ?? ''))).map((t) => [workBase(t.workflowKey), t]));
  const baseOfId = new Map(all.filter((t) => String(t.workflowKey ?? '').startsWith('work:')).map((t) => [t.id, workBase(t.workflowKey)]));
  const firstAt = (t) => String(first.get(workBase(t.workflowKey))?.createdAt ?? t.createdAt);
  const chosen = keys.map((k) => byBase.get(k)).filter((t) => t?.status === 'COMPLETED').sort((a, b) => firstAt(a).localeCompare(firstAt(b)));
  if (!chosen.length) throw new KelvyronError('VALIDATION', 'none of the tasks named by the critic can be redone');
  const feedback = clip([entry.summary, ...entry.issues.map((i) => `- ${i}`)].join('\n'), 2500);
  const keyOf = new Map(Object.entries(run.taskMap ?? {}).map(([k, id]) => [id, k]));
  const nextByBase = new Map(); const created = [];
  for (const t of chosen) {
    const base = workBase(t.workflowKey);
    const baseDeps = (first.get(base)?.dependencies ?? t.dependencies).map((d) => baseOfId.get(d)).filter((b) => b && b !== base);
    const key = `work:${base}~r${round}`;
    const origTitle = t.inputs?.originalTitle ?? t.title;
    const origObjective = t.inputs?.originalObjective ?? t.objective;
    // After the version it redoes, and after the current version of each task it depends on (the new
    // one when it is redone too). Seen live: a rework of "apply the review" depended only on its
    // previous version, so the review and its findings were no longer in its context.
    const deps = [...new Set([t.id, ...baseDeps.map((b) => nextByBase.get(b) ?? byBase.get(b)?.id).filter(Boolean)])];
    const n = rt.tasks.create({
      title: `${origTitle} (rework ${round})`, type: t.type, mode: t.mode, assignedAgent: t.assignedAgent, owner: t.owner,
      objective: clip(`${origObjective}\n\n${person ? `Rework ${round}: the person who accepts the work (${person}) sent it back.` : `Rework ${st0.revisions + 1} of ${MAX_REWORKS}: the ${critic} did not accept the delivered work.`}\n${feedback}\nThe previous result is in the context (task ${t.id}): keep what is right, fix what is listed.`, 4000),
      dependencies: deps, acceptanceCriteria: t.acceptanceCriteria, files: t.files ?? [], workflowKey: key, workflowRunId: run.id,
      executionPolicy: t.executionPolicy, ...(t.deliverable ? { deliverable: t.deliverable } : {}),
      inputs: { ...(t.inputs?.parentTask ? { parentTask: t.inputs.parentTask } : {}), ...(t.inputs?.research ? { research: t.inputs.research } : {}), reworkOf: t.id, round, originalTitle: origTitle, originalObjective: origObjective },
      idempotencyKey: `rework:${gateTask.id}:${base}`, createdBy: actor,
    });
    nextByBase.set(base, n.id); keyOf.set(n.id, key);
    created.push({ key, task: n, deps });
  }
  const gateKey = `${gate}~r${round}`;
  const newGate = rt.tasks.create({ title: gateTask.title, objective: gateTask.objective, type: 'gate', gate, mode: gateTask.mode, workflowRunId: run.id, workflowKey: gateKey,
    dependencies: [...new Set([...gateTask.dependencies, ...created.map((c) => c.task.id)])], acceptanceCriteria: gateTask.acceptanceCriteria,
    idempotencyKey: `rework:${gateTask.id}:${gate}`, createdBy: actor });
  rt.workflows.addSteps(run.id, [
    ...created.map((c) => ({ key: c.key, taskId: c.task.id, title: c.task.title, type: c.task.type, agent: c.task.assignedAgent, dependsOn: c.deps.map((id) => keyOf.get(id)).filter(Boolean) })),
    { key: gateKey, taskId: newGate.id, title: newGate.title, type: 'gate', gate, agent: null, dependsOn: newGate.dependencies.map((id) => keyOf.get(id)).filter(Boolean) },
  ], actor);
  const titles = chosen.map((t) => t.inputs?.originalTitle ?? t.title).join(', ');
  const them = chosen.length === 1 ? 'it' : 'them';
  const summary = person
    ? `Sent back by ${person}: ${titles}. The agents redo ${them} with the comment, then the work is accepted again.`
    : `Sent back for rework (${st0.revisions + 1} of ${MAX_REWORKS}): ${titles}. The agents redo ${them}, then the work is reviewed again.`;
  save(rt, run.id, gate, { ...(person ? { personReworks: (st0.personReworks ?? 0) + 1 } : { revisions: st0.revisions + 1 }), revisedAt: now(), add: [{ at: now(), role: 'system', summary: clip(summary, 1500) }] });
  rt.audit.record('deliberation.rework', { runId: run.id, gate, round, by: person ? 'person' : 'agents', tasks: created.map((c) => c.task.id), nextGate: newGate.id }, actor);
  return { round, tasks: created.map((c) => c.task.id), gateId: newGate.id, summary };
}

/**
 * A person sends work back with a comment instead of rejecting it. While the plan and its tasks wait
 * for a decision: the pending request is withdrawn, the author revises at the next run of the gate.
 * While the delivered work waits for acceptance: the pending request is withdrawn, the agents redo the
 * tasks named in `tasks` (their keys; every delivered task when none is named), and a new acceptance
 * follows them. Returns the run, with `sentBack` 'plan' or 'work'.
 */
export function requestChanges(orc, runId, { feedback, by, tasks }) {
  const rt = orc.rt;
  const text = String(feedback ?? '').trim();
  if (text.length < 3 || text.length > 4000) throw new KelvyronError('VALIDATION', 'Say what to change, in 3 to 4000 characters.');
  if (tasks !== undefined && tasks !== null && (!Array.isArray(tasks) || tasks.length > 12 || tasks.some((k) => typeof k !== 'string' || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(k)))) {
    throw new KelvyronError('VALIDATION', 'Name 1 to 12 delivered tasks to redo, by their keys.');
  }
  const run = rt.workflows.getRun(runId);
  const waiting = (gateTask) => {
    if (gateTask?.status !== 'BLOCKED') return [];
    const target = `gate:${run.id}:${gateTask.gate}`;
    return rt.approvals.list({ status: 'PENDING' }).filter((a) => a.action === 'decision.approve' && a.target === target);
  };
  const planId = run.taskMap?.['plan-and-tasks-approval'];
  const planGate = planId ? rt.tasks.get(planId) : null;
  const planPending = waiting(planGate);
  if (planPending.length) {
    if (tasks?.length) throw new KelvyronError('VALIDATION', 'Tasks to redo apply to the delivered work, not to the plan.');
    for (const a of planPending) rt.approvals.withdraw(a.id, { by, reason: `changes requested: ${text.slice(0, 200)}` });
    save(rt, run.id, 'plan-and-tasks-approval', { pendingRevision: { feedback: text, by, at: now() }, escalated: false, revisions: 0, add: [{ at: now(), role: 'person', agent: by, summary: clip(text, 1500) }] });
    rt.tasks.unblock(planId, by);
    rt.audit.record('objective.changes_requested', { runId: run.id, chars: text.length }, by);
    return { ...rt.workflows.getRun(run.id), sentBack: 'plan' };
  }
  const acceptance = rt.tasks.list({ workflowRunId: run.id }).filter((t) => t.type === 'gate' && t.gate === 'delivery-acceptance' && t.status === 'BLOCKED');
  const accGate = acceptance.at(-1) ?? null;
  const accPending = waiting(accGate);
  if (!accPending.length) {
    if (!planGate) throw new KelvyronError('VALIDATION', 'Only a plan and its tasks, or the delivered work, waiting for your decision can be sent back for changes.');
    throw new KelvyronError('CONFLICT', 'The plan, its tasks and the delivered work are not waiting for your decision.');
  }
  return { ...sendBackWork(orc, run, accGate, accPending, { text, by, tasks }), sentBack: 'work' };
}

/** "Request changes" at the acceptance: the agents redo the tasks the person chose, then a new acceptance follows. */
function sendBackWork(orc, run, gateTask, pending, { text, by, tasks }) {
  const rt = orc.rt;
  const gate = gateTask.gate;
  const st = state(rt, run.id, gate);
  if ((st.personReworks ?? 0) >= MAX_PERSON_REWORKS) throw new KelvyronError('CONFLICT', `The delivered work was already sent back ${MAX_PERSON_REWORKS} times: accept it or reject it.`);
  const delivered = new Map(currentWork(rt, run.id).filter((t) => t.status === 'COMPLETED').map((t) => [workBase(t.workflowKey), t]));
  const keys = tasks?.length ? [...new Set(tasks)] : [...delivered.keys()];
  const unknown = keys.filter((k) => !delivered.has(k));
  if (unknown.length) throw new KelvyronError('VALIDATION', `Not a delivered task of this objective: ${unknown.slice(0, 3).join(', ')}.`);
  if (!keys.length) throw new KelvyronError('CONFLICT', 'No delivered task of this objective can be redone.');
  save(rt, run.id, gate, { add: [{ at: now(), role: 'person', agent: by, summary: clip(text, 1500) }] });
  const r = scheduleRework(orc, gateTask, rt.workflows.getRun(run.id), { keys, entry: { summary: text, issues: [] }, person: by }, by);
  // Withdrawn only once the rework exists: a failure above leaves the acceptance waiting for the person.
  for (const a of pending) rt.approvals.withdraw(a.id, { by, reason: `changes requested: ${text.slice(0, 200)}` });
  // The acceptance that waited is superseded by the one after the rework (as an agents' rework).
  const superseded = `sent back by ${by} for rework (${r.round}); the acceptance follows in ${r.gateId}`;
  rt.tasks.setResult(gateTask.id, { executor: 'orchestrator', output: { summary: r.summary, decision: 'REWORK', decidedBy: 'person', reworkTasks: r.tasks, nextGate: r.gateId }, superseded, finishedAt: now() });
  rt.tasks.transition(gateTask.id, 'CANCELLED', { by, reason: superseded });
  // The new acceptance is reviewed again: by the agents under a mandate, by the person otherwise.
  save(rt, run.id, gate, { escalated: false });
  rt.audit.record('objective.rework_requested', { runId: run.id, chars: text.length, round: r.round, tasks: r.tasks, nextGate: r.gateId }, by);
  return rt.workflows.getRun(run.id);
}

/** Applies a pending "request changes" at the next run of the gate. */
export async function applyPendingRevision(orc, gateTask, run, parent, actor) {
  const rt = orc.rt;
  const st = state(rt, run.id, gateTask.gate);
  if (!st.pendingRevision) return null;
  const r = await revisePlan(orc, gateTask, run, { feedback: st.pendingRevision.feedback, from: `person ${st.pendingRevision.by}` }, parent, actor);
  save(rt, run.id, gateTask.gate, { pendingRevision: null, revisedAt: now(), add: [{ at: now(), role: 'author', agent: r.agent, provider: r.provider, summary: clip(r.summary, 1500) }] });
  return r;
}

/** Under a mandate, a result the checks left undecided is settled by the critic (never executable configuration changes, never a human-review policy). */
export async function agentReview(orc, task, actor) {
  const rt = orc.rt;
  const parent = mandateFor(rt, task.workflowRunId);
  if (!parent || task.executionPolicy?.humanReview) return null;
  const agent = AGENT_TYPES.has(task.type) ? 'qa-engineer' : 'product-owner';
  let res;
  try {
    const author = task.result?.provider?.provider ?? null;
    const provider = await criticProvider(rt, author);
    res = await invoke(orc, task, parent, {
      agent, provider, avoid: author, schema: CRITIC_SCHEMA, actor,
      system: 'The automatic checks could not decide whether this result meets its acceptance criteria. Answer "agree" when every criterion is met with evidence (a criterion that applies only under a condition is met when the condition does not arise), "revise" otherwise, listing what is missing in "issues".' + (task.type === 'code-review' ? ` ${READ_ONLY_REVIEW} For a criterion it could not check, answer "agree" only when the tests KELVYRON ran or what it did check already show it.` : '') + ' Respond only with the JSON object.',
      user: `TASK: ${task.title}\nOBJECTIVE: ${task.objective}\nCRITERIA:\n${task.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}${decisionText(task)}\n\nRESULT:\n${clip(`${contentOf(task) || task.result?.output?.summary || '(no written output)'}${reviewText(task.result?.output)}${evidenceText(task)}${reportText(task.result?.output)}`, 16000)}`,
    });
  } catch (e) {
    rt.audit.record('deliberation.review.unavailable', { taskId: task.id, reason: String(e.message).slice(0, 200) }, actor);
    return null;
  }
  const v = res.json;
  const evidence = { reviewer: `${agent} (agents, mandate ${parent.id})`, provider: res.provider, verdict: v.verdict, summary: clip(v.summary, 1000), issues: (v.issues ?? []).slice(0, 10) };
  rt.audit.record('deliberation.review', { taskId: task.id, verdict: v.verdict, agent, provider: res.provider, mandate: parent.id }, actor);
  return { accept: v.verdict === 'agree', evidence, note: clip(v.summary, 300) };
}
