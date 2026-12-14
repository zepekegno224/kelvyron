// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { runtime, requireArg, table, agentContext } from './util.mjs';
import { Autopilot, autopilotConfig, autopilotOf, runSpend, setAutopilot } from '../../core/orchestrator/autopilot.mjs';
import { BootstrapError } from '../../core/util/errors.mjs';
import { terminalText } from '../../core/util/terminal.mjs';
import { attentionItems } from '../../core/orchestrator/retry-policy.mjs';

const ACTIVE = new Set(['COMPLETED', 'CANCELLED', 'FAILED']);
const humanOnly = (ctx, what) => {
  if (agentContext(ctx.env) || ctx.env.CLAUDECODE || ctx.env.CODEX_THREAD_ID) throw new BootstrapError('UNAUTHORIZED', `${what} is reserved to a person at the terminal or in the web UI, not an agent session.`);
};
const budgetFlag = (v) => {
  if (v === undefined) return undefined;
  if (v === 'none') return null;
  const n = Number(v);
  if (!/^\d+(\.\d+)?$/.test(String(v)) || !Number.isFinite(n) || n > 100000) throw new BootstrapError('USAGE', '--budget takes a number of US dollars (for example 5 or 12.5), or "none".');
  return n;
};
const money = (v) => (v === null ? 'none' : `$${v}`);

const KIND_LABEL = { stalled: 'STALLED', failed: 'FAILED', paused: 'PAUSED RUN', 'stale-approval': 'OLD APPROVAL', review: 'REVIEW', 'retry-scheduled': 'RETRY SCHEDULED' };

export const autopilotCommands = {
  attention: {
    group: 'Work', class: 'READ_ONLY', summary: 'What waits for you (approvals, failed tasks, reviews, paused runs, stalled executions) and the retries Bootstrap scheduled', agentRoot: true,
    usage: 'bootstrap attention',
    details: 'Each item says why and gives the command that handles it. Same list as the web Home page and the header bell.',
    async run(ctx) {
      const rt = runtime(ctx);
      const approvals = rt.approvals.list().filter((a) => a.status === 'PENDING');
      const items = attentionItems(rt);
      const needs = items.filter((i) => i.needsYou);
      const later = items.filter((i) => !i.needsYou);
      const t = (v) => terminalText(String(v ?? ''));
      const lines = [];
      lines.push(approvals.length ? `Approvals waiting for you (${approvals.length}):` : 'No approval waiting for you.');
      for (const a of approvals) lines.push(`  ${a.id}  ${t(a.action)} on ${t(a.target)}  ${t(a.reason ?? '').slice(0, 160)}\n    bootstrap approval grant ${a.id}`);
      lines.push('', needs.length ? `Other work waiting for you (${needs.length}):` : 'No other work waiting for you.');
      for (const i of needs) lines.push(`  ${KIND_LABEL[i.kind]}  ${t(i.taskId ?? i.runId)}  ${t(i.title)}\n    ${t(i.reason)}\n    ${i.command}`);
      if (later.length) {
        lines.push('', `Bootstrap retries by itself (${later.length}):`);
        for (const i of later) lines.push(`  ${t(i.taskId)}  ${t(i.title)}  next at ${i.until ?? '-'}\n    ${t(i.reason)}`);
      }
      return { data: { approvals: approvals.map((a) => ({ id: a.id, action: a.action, target: a.target, requestedAt: a.requestedAt })), items }, text: lines.join('\n') };
    },
  },

  'autopilot status': {
    group: 'Work', class: 'READ_ONLY', summary: 'Show which workflow runs advance by themselves, their budget and spend, and why one is paused', agentRoot: true,
    usage: 'bootstrap autopilot status [--all]',
    async run(ctx) {
      const rt = runtime(ctx);
      const cfg = autopilotConfig(rt);
      const rows = rt.workflows.runs().filter((r) => ctx.flags.all || !ACTIVE.has(r.status)).map((r) => {
        const ap = autopilotOf(r); const s = runSpend(rt, r.id);
        return { id: r.id, workflow: r.workflowId, status: r.status, autopilot: ap ? (ap.enabled ? 'ON' : 'PAUSED') : 'OFF', budget: money(ap?.budgetUsd ?? null), spent: `$${s.spentUsd}${s.uncostedCalls ? ` (+${s.uncostedCalls} uncosted)` : ''}`, why: ap?.pausedReason ?? '', ap, spend: s };
      });
      const head = `New runs: autopilot ${cfg.enabledByDefault ? 'on' : 'off'} by default, budget ${money(cfg.budgetUsd)} per run. It acts only while "bootstrap serve" or "bootstrap autopilot watch" runs.`;
      return { data: { defaults: cfg, runs: rows.map(({ ap, spend, ...r }) => ({ ...r, autopilot: ap, spend })) },
        text: `${head}\n\n${rows.length ? table(rows, [['id', 'RUN'], ['workflow', 'WORKFLOW'], ['status', 'STATUS'], ['autopilot', 'AUTOPILOT'], ['budget', 'BUDGET'], ['spent', 'SPENT'], ['why', 'PAUSED BECAUSE']]) : 'No workflow run in progress.'}` };
    },
  },
  'autopilot on': {
    group: 'Work', class: 'SENSITIVE', summary: 'Let a workflow run advance by itself (stops at approvals, reviews, failures; paused at its budget)', agentRoot: true,
    usage: 'bootstrap autopilot on RUN_ID [--budget USD|none]',
    async run(ctx) {
      humanOnly(ctx, 'Turning the autopilot on');
      const id = requireArg(ctx.args[0], 'RUN_ID', this.usage);
      const rt = runtime(ctx);
      const st = setAutopilot(rt, id, { enabled: true, by: 'human', budgetUsd: budgetFlag(ctx.flags.budget) });
      return { data: st, text: `Autopilot on for ${id} (budget ${money(st.budgetUsd)}). It advances while "bootstrap serve" or "bootstrap autopilot watch" runs.` };
    },
  },
  'autopilot off': {
    group: 'Work', class: 'LOCAL_WRITE', summary: 'Pause the autopilot of a workflow run (a running chain stops before its next step)', agentRoot: true,
    usage: 'bootstrap autopilot off RUN_ID',
    async run(ctx) {
      const id = requireArg(ctx.args[0], 'RUN_ID', this.usage);
      const rt = runtime(ctx);
      const st = setAutopilot(rt, id, { enabled: false, by: 'human', reason: 'paused from the CLI' });
      return { data: st, text: `Autopilot paused for ${id}. Start it by hand with: bootstrap run --workflow ${id}` };
    },
  },
  'autopilot watch': {
    group: 'Work', class: 'SENSITIVE', summary: 'Run the autopilot supervisor in this terminal until Ctrl+C (when "bootstrap serve" is not running)', agentRoot: true,
    usage: 'bootstrap autopilot watch',
    async run(ctx) {
      humanOnly(ctx, 'The autopilot supervisor');
      runtime(ctx); // validates the project
      const pilot = new Autopilot({ runtime: () => runtime(ctx), onEvent: (e) => ctx.io.err(terminalText(`[autopilot] ${e.type} ${e.runId}${e.reason ? `: ${e.reason}` : ''}${e.trigger ? ` (${e.trigger})` : ''}`)) });
      pilot.start();
      ctx.io.err('Autopilot supervisor running. Ctrl+C to stop (a running step is cancelled; nothing else starts).');
      await new Promise((resolve) => { const done = () => resolve(); process.once('SIGINT', done); process.once('SIGTERM', done); });
      pilot.close();
      return { data: { stopped: true }, text: 'Autopilot supervisor stopped.' };
    },
  },
};
