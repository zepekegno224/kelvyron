// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runtime, requireArg, table, humanApprover, agentContext } from './util.mjs';
import { criteriaStatus, storedComments, interventionApprovalId } from '../../core/task-engine/task-annotations.mjs';
import { BootstrapError } from '../../core/util/errors.mjs';
import { terminalText } from '../../core/util/terminal.mjs';

// Who is writing an annotation: an agent session (by its environment markers) or the human at the CLI.
const annotationActor = (ctx) => (ctx.env.CLAUDECODE ? 'claude-code-session' : ctx.env.CODEX_THREAD_ID ? 'codex-session' : agentContext(ctx.env) ? 'agent-session' : 'human');
// Annotations are task.update operations (LOCAL_WRITE): authorized and audited by the execution guard.
function authorizeTaskUpdate(rt, id, actor) {
  rt.tasks.get(id);
  rt.guard.authorize({ action: 'task.update', target: `task:${id}` }, actor);
}

const readJsonArg = (ctx, v) => {
  const src = requireArg(v, '--result FILE (or - for stdin)', 'bootstrap task submit ID --result FILE');
  const text = src === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(ctx.cwd, src), 'utf8');
  try { return JSON.parse(text); } catch { throw new BootstrapError('VALIDATION', 'Result is not valid JSON'); }
};

export const workCommands = {
  'task list': {
    group: 'Tasks', class: 'READ_ONLY', summary: 'List tasks', agentRoot: true, usage: 'bootstrap task list [--status S] [--workflow RUN_ID]',
    async run(ctx) {
      const rt = runtime(ctx);
      const t = rt.tasks.list({ status: ctx.flags.status ? String(ctx.flags.status).toUpperCase().split(',') : undefined, workflowRunId: ctx.flags.workflow });
      return { data: t, text: table(t.map((x) => ({ ...x, agent: x.assignedAgent, v: x.validation?.status, p: x.priority.score })), [['id', 'TASK'], ['status', 'STATUS'], ['type', 'TYPE'], ['agent', 'AGENT'], ['p', 'PRIO'], ['v', 'VALID'], ['title', 'TITLE']]) };
    },
  },
  'task show': {
    group: 'Tasks', class: 'READ_ONLY', summary: 'Show a task with history, validation and result', agentRoot: true, usage: 'bootstrap task show TASK_ID',
    async run(ctx) {
      const rt = runtime(ctx); const t = rt.tasks.get(requireArg(ctx.args[0], 'TASK_ID', this.usage));
      const v = t.validation?.results ?? [];
      return { data: t, text: [`${t.id}  ${t.title}`, `Status: ${t.status}${t.blockedReason ? ` (${t.blockedReason})` : ''}   Type: ${t.type}   Agent: ${t.assignedAgent ?? '-'}   Attempts: ${t.attempts}/${t.retryPolicy.maxRetries + 1}`,
        `Objective: ${t.objective}`, `Dependencies: ${t.dependencies.join(', ') || 'none'}`, t.dueAt ? `Due: ${t.dueAt}` : '',
        interventionApprovalId(t) ? `Waiting for approval: ${interventionApprovalId(t)}` : '',
        'Acceptance criteria:', ...criteriaStatus(t).map((c) => `  ${c.index + 1}. [${c.status}] ${c.criterion}${c.note ? ` (${c.note})` : ''}`),
        ...(storedComments(t).length ? ['Comments:', ...storedComments(t).slice(-10).map((c) => `  ${c.at} ${c.kind === 'decision' ? 'DECISION ' : ''}${c.by}: ${c.text.replace(/\s+/g, ' ').slice(0, 300)}`)] : []),
        `Validation: ${t.validation?.status}`, ...v.map((r) => `  ${r.result.padEnd(7)} ${r.method} (${r.executionStatus})${r.limitations?.length ? ` limitations: ${r.limitations.join('; ')}` : ''}`),
        t.result?.provider ? `Provider: ${JSON.stringify(t.result.provider)}` : '', t.result?.deliverable ? `Deliverable: .bootstrap/${t.result.deliverable.files.markdown}` : '',
        t.result?.output?.summary ? `Summary: ${t.result.output.summary}` : '', t.result?.error ? `Error: ${t.result.error}` : '',
        'History:', ...t.history.slice(-8).map((h) => `  ${h.at} ${h.from ?? ''} -> ${h.to ?? h.event} ${h.by ?? ''} ${h.reason ?? ''}`)].filter(Boolean).join('\n') };
    },
  },
  'task create': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'Create an ad-hoc task', agentRoot: true,
    usage: 'bootstrap task create --title T --objective O [--type analysis] [--agent ID] [--criteria "a;b"] [--depends ID,ID] [--files a,b]',
    async run(ctx) {
      const rt = runtime(ctx); rt.orchestrator.requireProject();
      const t = rt.tasks.create({ title: requireArg(ctx.flags.title, '--title', this.usage), objective: requireArg(ctx.flags.objective, '--objective', this.usage), type: ctx.flags.type ?? 'analysis',
        assignedAgent: ctx.flags.agent ?? null, owner: ctx.flags.agent ?? null, acceptanceCriteria: ctx.flags.criteria ? String(ctx.flags.criteria).split(';').map((s) => s.trim()).filter(Boolean) : [],
        dependencies: ctx.flags.depends ? String(ctx.flags.depends).split(',') : [], files: ctx.flags.files ? String(ctx.flags.files).split(',') : [], mode: rt.config.mode, createdBy: 'cli' });
      if (t.assignedAgent && !rt.agents.inScope(t.assignedAgent, t.type)) throw new BootstrapError('UNAUTHORIZED', `Agent ${t.assignedAgent} is not scoped for ${t.type}`);
      return { data: t, text: `Created ${t.id} (${t.status})` };
    },
  },
  'task start': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'AGENT_FIRST: claim a task for the current agent session and print its mission brief', agentRoot: true, usage: 'bootstrap task start TASK_ID',
    async run(ctx) { const rt = runtime(ctx); const r = rt.orchestrator.startTask(requireArg(ctx.args[0], 'TASK_ID', this.usage), { by: ctx.env.CLAUDECODE ? 'claude-code-session' : ctx.env.CODEX_THREAD_ID ? 'codex-session' : 'agent-session' }); return { data: r, text: r.brief }; },
  },
  'task submit': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'AGENT_FIRST: submit the result of a started task for validation', agentRoot: true, usage: 'bootstrap task submit TASK_ID --result FILE|-',
    async run(ctx) {
      const rt = runtime(ctx); const id = requireArg(ctx.args[0], 'TASK_ID', this.usage);
      const r = await rt.orchestrator.submitResult(id, readJsonArg(ctx, ctx.flags.result), { by: ctx.env.CLAUDECODE ? 'claude-code-session' : 'agent-session' });
      return { data: r, text: `${id}: ${r.status} (validation ${r.validation})${r.failures ? `\n  ${r.failures.join('\n  ')}` : ''}${r.note ? `\n${r.note}` : ''}`, exitCode: r.status === 'FAILED' ? 1 : 0 };
    },
  },
  'task review': {
    group: 'Tasks', class: 'SENSITIVE', summary: 'Human review of a task in REVIEW (trusted terminal only)', usage: 'bootstrap task review TASK_ID --accept|--reject|--exception [--note TEXT]',
    async run(ctx) {
      const id = requireArg(ctx.args[0], 'TASK_ID', this.usage);
      const accept = Boolean(ctx.flags.accept); const exception = Boolean(ctx.flags.exception);
      if (!accept && !ctx.flags.reject && !exception) throw new BootstrapError('USAGE', this.usage);
      if (exception && !ctx.flags.note) throw new BootstrapError('USAGE', 'A documented exception requires --note with the reason');
      const rt = runtime(ctx);
      const approver = await humanApprover(ctx, id.slice(-6), () => `${exception ? 'Accept a documented quality exception for' : accept ? 'Accept' : 'Reject'} ${id}: ${rt.tasks.get(id).title}`);
      const t = rt.orchestrator.review(id, { accept, exception, approver, note: ctx.flags.note ?? '' });
      return { data: t, text: `${id}: ${t.status}` };
    },
  },
  'task due': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'Set or clear the due date of a task (ISO 8601)', agentRoot: true, usage: 'bootstrap task due TASK_ID DATE|none',
    details: 'DATE is YYYY-MM-DD or YYYY-MM-DDTHH:MM[:SS]Z (or with an offset such as +02:00). "none" clears the due date.',
    async run(ctx) {
      const id = requireArg(ctx.args[0], 'TASK_ID', this.usage); const value = requireArg(ctx.args[1], 'DATE', this.usage);
      const rt = runtime(ctx); const actor = annotationActor(ctx);
      authorizeTaskUpdate(rt, id, actor);
      const t = rt.tasks.setDueDate(id, value.toLowerCase() === 'none' ? null : value, actor);
      return { data: t, text: `${t.id}: due ${t.dueAt ?? 'none'}` };
    },
  },
  'task comment': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'Add a comment (or, from a human terminal, a decision) to a task', agentRoot: true,
    usage: 'bootstrap task comment TASK_ID --text TEXT [--kind comment|decision]',
    details: 'Text is plain text, at most 2000 characters, 200 comments per task; values that look like secrets are redacted before storage. A decision records what was decided; it is not an approval and grants nothing. Decisions cannot be recorded from inside an agent session.',
    async run(ctx) {
      const id = requireArg(ctx.args[0], 'TASK_ID', this.usage); const text = requireArg(ctx.flags.text, '--text', this.usage);
      const kind = ctx.flags.kind === undefined ? 'comment' : String(ctx.flags.kind).toLowerCase();
      if (!['comment', 'decision'].includes(kind)) throw new BootstrapError('USAGE', '--kind must be comment or decision');
      const inAgent = agentContext(ctx.env);
      if (kind === 'decision' && inAgent) throw new BootstrapError('UNAUTHORIZED', `Decisions cannot be recorded from inside an agent session (${inAgent} is set). Add a comment instead, or record the decision yourself in a terminal.`);
      const rt = runtime(ctx); const actor = annotationActor(ctx);
      authorizeTaskUpdate(rt, id, actor);
      const c = rt.tasks.addComment(id, { kind, text, by: actor });
      return { data: c, text: `${id}: ${kind} ${c.id} added` };
    },
  },
  'task criterion': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'Mark one acceptance criterion as met, not met or pending', agentRoot: true,
    usage: 'bootstrap task criterion TASK_ID N --status met|not-met|pending [--note TEXT]',
    details: 'N is the 1-based position shown by "bootstrap task show". The status is informational: it does not change task validation, which stays with "bootstrap task submit" and review.',
    async run(ctx) {
      const id = requireArg(ctx.args[0], 'TASK_ID', this.usage); const n = Number(requireArg(ctx.args[1], 'N', this.usage));
      if (!Number.isInteger(n) || n < 1 || n > 1000) throw new BootstrapError('USAGE', 'N must be a positive integer (1-based criterion position)');
      const status = requireArg(ctx.flags.status, '--status', this.usage);
      const rt = runtime(ctx); const actor = annotationActor(ctx);
      authorizeTaskUpdate(rt, id, actor);
      const t = rt.tasks.setCriterionStatus(id, n - 1, status, { note: ctx.flags.note === true ? undefined : ctx.flags.note, by: actor });
      const c = criteriaStatus(t)[n - 1];
      return { data: t, text: `${id}: criterion ${n} ${c.status}` };
    },
  },
  'task answer': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'Answer the question an agent asked; its session goes on with the answer',
    usage: 'bootstrap task answer TASK_ID --text ANSWER',
    details: 'Only for a task BLOCKED on an agent question (shown by "bootstrap task show" and "bootstrap attention"). The agent resumes its session in a new mission with the answer; the result is validated like any run. That mission needs its own agent.execute approval: without it, the request is created and nothing else changes. Refused inside an agent session: an agent cannot answer its own question.',
    async run(ctx) {
      const id = requireArg(ctx.args[0], 'TASK_ID', this.usage);
      const text = requireArg(ctx.flags.text, '--text', this.usage);
      const inAgent = agentContext(ctx.env);
      if (inAgent) throw new BootstrapError('UNAUTHORIZED', `An agent question is answered by the person, not from inside an agent session (${inAgent} is set).`);
      const out = await runtime(ctx).orchestrator.answerQuestion(id, String(text), { actor: 'human' });
      if (out.status === 'APPROVAL_REQUIRED') return { data: out, text: `The agent goes on in a new mission, which needs approval ${out.approval}: bootstrap approval grant ${out.approval}, then answer again.` };
      return { data: out, text: `${id}: ${out.status}${out.question ? `; the agent asks again: ${terminalText(out.question)}` : out.reason ? ` (${terminalText(String(out.reason))})` : ''}` };
    },
  },
  'task unblock': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'Re-evaluate a blocked task (after configuring a provider or granting an approval)', agentRoot: true, usage: 'bootstrap task unblock TASK_ID',
    async run(ctx) { const t = runtime(ctx).tasks.unblock(requireArg(ctx.args[0], 'TASK_ID', this.usage), 'human'); return { data: t, text: `${t.id}: ${t.status}` }; },
  },
  'task retry': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'Return a FAILED task to READY within its retry budget', agentRoot: true, usage: 'bootstrap task retry TASK_ID',
    async run(ctx) { const t = runtime(ctx).tasks.transition(requireArg(ctx.args[0], 'TASK_ID', this.usage), 'READY', { by: 'human', reason: 'manual retry' }); return { data: t, text: `${t.id}: ${t.status}` }; },
  },
  'task cancel': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'Cancel a task', usage: 'bootstrap task cancel TASK_ID',
    async run(ctx) { const t = runtime(ctx).tasks.transition(requireArg(ctx.args[0], 'TASK_ID', this.usage), 'CANCELLED', { by: 'human', reason: 'cancelled by user' }); return { data: t, text: `${t.id}: ${t.status}` }; },
  },
  'task prioritize': {
    group: 'Tasks', class: 'LOCAL_WRITE', summary: 'Set a human-locked priority score (0-5)', usage: 'bootstrap task prioritize TASK_ID SCORE',
    async run(ctx) { const score = Number(requireArg(ctx.args[1], 'SCORE', this.usage)); if (!(score >= 0 && score <= 5)) throw new BootstrapError('USAGE', 'SCORE must be 0-5'); const t = runtime(ctx).tasks.reprioritize(ctx.args[0], { score, authority: 'HUMAN_OWNER' }); return { data: t, text: `${t.id}: priority ${t.priority.score} (locked)` }; },
  },
  'workflow list': {
    group: 'Workflows', class: 'READ_ONLY', summary: 'List available workflow definitions', agentRoot: true, usage: 'bootstrap workflow list',
    async run(ctx) { const l = runtime(ctx).workflows.list(); return { data: l, text: table(l, [['id', 'ID'], ['version', 'VERSION'], ['mode', 'MODE'], ['steps', 'STEPS'], ['name', 'NAME']]) }; },
  },
  'workflow show': {
    group: 'Workflows', class: 'READ_ONLY', summary: 'Show a workflow definition', agentRoot: true, usage: 'bootstrap workflow show ID',
    async run(ctx) { const w = runtime(ctx).workflows.get(requireArg(ctx.args[0], 'ID', this.usage)); return { data: w, text: [`${w.id} v${w.version} (${w.mode}): ${w.description}`, ...w.tasks.map((t) => `  ${t.key.padEnd(18)} ${t.type.padEnd(12)} ${(t.agent ?? (t.gate ? 'HUMAN GATE' : t.subWorkflow ? `sub:${t.subWorkflow}` : '')).padEnd(26)} after: ${(t.dependsOn ?? []).join(',') || '-'}`)].join('\n') }; },
  },
  'workflow runs': {
    group: 'Workflows', class: 'READ_ONLY', summary: 'List workflow runs and their status', agentRoot: true, usage: 'bootstrap workflow runs',
    async run(ctx) { const rt = runtime(ctx); const l = rt.workflows.runs().map((r) => rt.workflows.refresh(r.id)); return { data: l, text: table(l.map((r) => ({ ...r, c: JSON.stringify(r.counts) })), [['id', 'RUN'], ['workflowId', 'WORKFLOW'], ['status', 'STATUS'], ['c', 'TASKS']]) }; },
  },
  'workflow cancel': {
    group: 'Workflows', class: 'LOCAL_WRITE', summary: 'Cancel a workflow run', usage: 'bootstrap workflow cancel RUN_ID',
    async run(ctx) { const rt = runtime(ctx); rt.workflows.cancel(requireArg(ctx.args[0], 'RUN_ID', this.usage), 'human'); return { text: 'Cancelled' }; },
  },
  'agent list': {
    group: 'Agents', class: 'READ_ONLY', summary: 'List agent roles and lifecycle status', agentRoot: true, usage: 'bootstrap agent list',
    async run(ctx) { const l = runtime(ctx).agents.list(); return { data: l, text: table(l.map((a) => ({ ...a, n: a.activeTasks.length })), [['id', 'AGENT'], ['domain', 'DOMAIN'], ['status', 'STATUS'], ['n', 'TASKS'], ['version', 'VERSION']]) }; },
  },
  'agent show': {
    group: 'Agents', class: 'READ_ONLY', summary: 'Show an agent contract', agentRoot: true, usage: 'bootstrap agent show AGENT_ID',
    async run(ctx) { const c = runtime(ctx).agents.contract(requireArg(ctx.args[0], 'AGENT_ID', this.usage)); return { data: c, text: [`${c.name} (${c.id} v${c.version}, ${c.domain})`, `Mission: ${c.mission}`, `Scope: ${c.scope.taskTypes.join(', ')}`, `Responsibilities: ${c.responsibilities.join('; ')}`, `Outputs: ${c.outputs.join('; ')}`, `Restrictions: ${c.restrictions.join('; ')}`, `Quality: ${c.qualityCriteria.join('; ')}`, `Escalates to: ${c.escalation.to}`, `Approvals: ${c.approvalRequirements.join('; ')}`].join('\n') }; },
  },
  'agent activate': {
    group: 'Agents', class: 'LOCAL_WRITE', summary: 'Activate an agent role', usage: 'bootstrap agent activate AGENT_ID',
    async run(ctx) { const a = runtime(ctx).agents.activate(requireArg(ctx.args[0], 'AGENT_ID', this.usage), 'human'); return { data: a, text: `${a.id}: ${a.status}` }; },
  },
  'agent deactivate': {
    group: 'Agents', class: 'LOCAL_WRITE', summary: 'Deactivate an agent role', usage: 'bootstrap agent deactivate AGENT_ID',
    async run(ctx) { const a = runtime(ctx).agents.deactivate(requireArg(ctx.args[0], 'AGENT_ID', this.usage), 'human'); return { data: a, text: `${a.id}: ${a.status}` }; },
  },
  delegate: {
    group: 'Work', class: 'LOCAL_WRITE', summary: 'Delegate a task into subtasks (from a JSON file or AI decomposition)', agentRoot: true, usage: 'bootstrap delegate TASK_ID (--file subtasks.json | --ai)',
    async run(ctx) {
      const rt = runtime(ctx); const parent = rt.tasks.get(requireArg(ctx.args[0], 'TASK_ID', this.usage));
      let subtasks;
      if (ctx.flags.file) subtasks = JSON.parse(readFileSync(resolve(ctx.cwd, String(ctx.flags.file)), 'utf8')).subtasks;
      else if (ctx.flags.ai) subtasks = await rt.delegation.decompose(parent, rt.ai);
      else throw new BootstrapError('USAGE', this.usage);
      const d = rt.delegation.delegate(parent, subtasks);
      return { data: d, text: `Delegation ${d.id}\n${table(d.children, [['taskId', 'TASK'], ['key', 'KEY'], ['owner', 'OWNER'], ['expectedOutput', 'EXPECTED']])}` };
    },
  },
  'delegation status': {
    group: 'Work', class: 'READ_ONLY', summary: 'Aggregate and evaluate a delegation', agentRoot: true, usage: 'bootstrap delegation status DELEGATION_ID',
    async run(ctx) { const s = runtime(ctx).delegation.aggregate(requireArg(ctx.args[0], 'DELEGATION_ID', this.usage)); return { data: s, text: JSON.stringify(s, null, 2) }; },
  },
  'mission list': {
    group: 'Work', class: 'READ_ONLY', summary: 'List agent missions', agentRoot: true, usage: 'bootstrap mission list',
    async run(ctx) { const l = runtime(ctx).missions.list(); return { data: l, text: table(l, [['id', 'MISSION'], ['taskId', 'TASK'], ['provider', 'PROVIDER'], ['status', 'STATUS'], ['sessionId', 'SESSION']]) }; },
  },
  'mission show': {
    group: 'Work', class: 'READ_ONLY', summary: 'Show a mission with its provider selection, live progress, error class and recent events', agentRoot: true, usage: 'bootstrap mission show MISSION_ID [--events N]',
    async run(ctx) {
      const rt = runtime(ctx); const id = requireArg(ctx.args[0], 'MISSION_ID', this.usage);
      const m = rt.state.get('missions', id);
      if (!m) return { data: null, text: `Mission ${id} not found`, exitCode: 5 };
      const events = rt.missions.events(id, { limit: Number(ctx.flags.events ?? 20) });
      const sel = m.selection ? `${m.selection.provider} (by ${m.selection.source}${m.selection.fellBackFrom ? `, fell back from ${m.selection.fellBackFrom}: ${m.selection.fallbackReason}` : ''})` : m.provider ?? 'none';
      const lines = [`${m.id} ${m.status} task ${m.taskId}`, `Provider: ${sel}`, `Session: ${m.sessionId ?? 'none'}${m.resumable ? ' (resumable: bootstrap mission continue ' + m.id + ' "message")' : ''}`,
        m.progress ? `Progress: ${m.progress.events} events, ${m.progress.tools} tool calls, last ${m.progress.lastEvent?.type ?? '-'} at ${m.progress.lastEvent?.at ?? '-'}` : 'Progress: none recorded',
        m.errorClass ? `Error: ${m.errorClass}${m.retryable ? ' (retryable)' : ''}: ${m.history.at(-1)?.reason ?? ''}` : '',
        '', 'Recent events:', ...events.map((e) => `  ${e.at} ${e.type}${e.tool ? ` ${e.tool}` : ''}${e.input?.command ? `: ${e.input.command}` : ''}${e.text ? `: ${e.text.slice(0, 120)}` : ''}`)];
      return { data: { mission: m, events }, text: lines.filter((l) => l !== '').join('\n') };
    },
  },
  'mission continue': {
    group: 'Work', class: 'SENSITIVE', summary: 'Continue a finished mission\'s agent session with a follow-up message (needs agent.execute approval for the task)', usage: 'bootstrap mission continue MISSION_ID "message"',
    async run(ctx) {
      const rt = runtime(ctx); const id = requireArg(ctx.args[0], 'MISSION_ID', this.usage);
      const r = await rt.missions.continue(id, ctx.args.slice(1).join(' '), { actor: ctx.env.CLAUDECODE ? 'agent' : 'human' });
      return { data: { mission: r.mission, status: r.status, verification: r.verification ?? null }, text: `${r.mission.id} ${r.status} (continued ${id}, session ${r.mission.sessionId ?? 'none'})`, exitCode: r.status === 'COLLECTED' ? 0 : 1 };
    },
  },
  'mission interactive': {
    group: 'Work', class: 'SENSITIVE', summary: 'Open an interactive agent session (Claude Code or Codex) in this terminal for a task, after authorization', usage: 'bootstrap mission interactive TASK_ID [--provider claude-code|codex]',
    async run(ctx) {
      const rt = runtime(ctx); const taskId = requireArg(ctx.args[0], 'TASK_ID', this.usage);
      const task = rt.tasks.get(taskId);
      if (!task) return { data: null, text: `Task ${taskId} not found`, exitCode: 5 };
      if (!process.stdin.isTTY || !process.stdout.isTTY) return { data: null, text: 'An interactive session needs a terminal.', exitCode: 2 };
      const { provider, selection } = rt.missions.resolveProvider({ task, preferred: ctx.flags.provider });
      rt.missions.checkPermissionPolicy(provider);
      if (!provider.supports('interactiveExecution')) return { data: null, text: `${provider.id} does not support interactive sessions`, exitCode: 2 };
      const mission = rt.missions.create(task, { provider: provider.id, cwd: rt.root, kind: 'interactive' });
      const cmd = provider.interactiveCommand(mission, { projectRoot: rt.root, cwd: rt.root });
      // Same lifecycle and boundary as managed missions (audit N-06): MissionService.runInteractive.
      const ac = new AbortController();
      const stop = () => ac.abort();
      process.once('SIGTERM', stop); process.once('SIGHUP', stop);
      let out;
      try { out = await rt.missions.runInteractive(mission, { provider, command: cmd, actor: 'human', signal: ac.signal, hostEnv: ctx.env }); } finally { process.off('SIGTERM', stop); process.off('SIGHUP', stop); }
      const changes = out.verification.sensitiveConfigChanges;
      if (changes) process.stdout.write(`${terminalText(`Review required: the session changed executable or sensitive files: ${changes.slice(0, 20).map((f) => JSON.stringify(f)).join(', ')}`)}\n`);
      return { data: { mission: rt.state.get('missions', mission.id) }, text: `Interactive session ended (${mission.id}). Interactive sessions return no structured result: record the outcome with bootstrap task start ${taskId} and bootstrap task submit ${taskId} --result FILE` };
    },
  },
  'mission cancel': {
    group: 'Work', class: 'LOCAL_WRITE', summary: 'Cancel a running mission', usage: 'bootstrap mission cancel MISSION_ID',
    async run(ctx) { const m = runtime(ctx).missions.cancel(requireArg(ctx.args[0], 'MISSION_ID', this.usage)); return { data: m, text: `${m.id}: ${m.status}` }; },
  },
};
