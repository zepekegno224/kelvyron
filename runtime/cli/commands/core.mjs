// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { readFileSync, existsSync, mkdirSync, renameSync, readdirSync } from 'node:fs';
import { runtime, requireArg, intFlag, table, humanApprover, agentContext } from './util.mjs';
import { MANDATE_SCOPE, MANDATE_DAYS } from '../../core/orchestrator/autonomy.mjs';
import { statusSummary, buildReport, reportToMarkdown, renderActive } from '../../core/reporting/reports.mjs';
import { getPath, setProjectConfig, trustProjectConfig, readRegularFile, describeExecutableSettings, MODES } from '../../core/config/config.mjs';
import { KelvyronError } from '../../core/util/errors.mjs';
import { LANGUAGES } from '../../core/util/writing.mjs';
import { remoteState, remoteStateText } from '../../adapters/git/remote-state.mjs';
import { redactString } from '../../security/secret-redaction.mjs';
import { endingLogins, endingLoginText } from '../../security/provider-home.mjs';
import { terminalText, terminalVisible } from '../../core/util/terminal.mjs';
import { atomicWrite } from '../../core/util/fs.mjs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createStorage } from '../../core/runtime.mjs';
import { copyStorage } from '../../core/state-manager/sqlite-storage.mjs';
import { runIsolationSelfTest, writeSelfTestRecord, ISOLATION_CAPABILITIES } from '../../security/isolation-self-test.mjs';
import { envFlag } from '../../core/util/env.mjs';

const MODE_ALIASES = { generic: 'GENERIC_MODE', project: 'PROJECT_MODE', startup: 'STARTUP_MODE', custom: 'CUSTOM_MODE' };
const normMode = (m) => (m ? MODE_ALIASES[String(m).toLowerCase()] ?? String(m).toUpperCase() : undefined);

function profileText(p) {
  const st = Object.entries(p.stack).map(([k, v]) => `  ${k}: ${v.map((x) => `${x.name}${x.status === 'ASSUMED' ? ' [ASSUMED]' : ''}`).join(', ')}`);
  return [
    `Project: ${p.identity.name.value}`,
    `Classification: ${p.classification.types.join(', ')} (confidence ${p.classification.confidence})`,
    ...Object.entries(p.classification.evidence).map(([k, v]) => `  evidence ${k}: ${v.join('; ')}`),
    `Recommended mode: ${p.recommendedMode}`,
    `Purpose: ${p.purpose.value ?? 'UNKNOWN'} [${p.purpose.status}]`,
    `Git: ${p.identity.git.status === 'VERIFIED' ? `branch ${p.identity.git.value.branch}, ${p.identity.git.value.clean ? 'clean' : 'uncommitted changes'}` : 'UNAVAILABLE'}`,
    'Stack:', ...(st.length ? st : ['  (nothing detected)']),
    'Capabilities:', ...(p.capabilities.length ? p.capabilities.map((c) => `  ${c.id.padEnd(18)} ${c.verification.padEnd(11)} ${c.detail ?? ''}`) : ['  (none)']),
    `Missing capabilities: ${p.missingCapabilities.join(', ') || 'none'}`,
    'Risks:', ...(p.risks.length ? p.risks.map((r) => `  - ${r.value} [${r.status}]`) : ['  - none detected']),
    `Research: ${p.research?.detail ?? 'unknown'}`,
    `Recommended workflows: ${p.recommendedWorkflows.join(', ')}`,
    `Files scanned: ${p.stats.files}${p.stats.truncated ? ' (truncated)' : ''}; secret files excluded from AI context: ${p.secretFilesExcluded}`,
  ].join('\n');
}

export const coreCommands = {
  init: {
    group: 'Project', class: 'LOCAL_WRITE', summary: 'Initialize KELVYRON state in the current workspace (never modifies existing files)',
    usage: 'kelvyron init [--mode generic|project|startup|custom] [--name NAME] [--objective TEXT]',
    async run(ctx) {
      const mode = normMode(ctx.flags.mode);
      if (mode && !MODES.includes(mode)) throw new KelvyronError('USAGE', `Unknown mode ${ctx.flags.mode}`);
      const rt = runtime(ctx);
      const r = await rt.orchestrator.init({ mode, name: ctx.flags.name, objective: ctx.flags.objective });
      return { data: r, text: r.created ? `Initialized ${r.project.name} in ${r.project.mode} (detected: ${r.classification.types.join(', ')}).\nState: ${rt.paths.base}\nNext: kelvyron discover${r.warnings?.length ? `\nWarning: ${r.warnings.join('\nWarning: ')}` : ''}` : `Already initialized (${r.project.mode}).` };
    },
  },
  discover: {
    group: 'Project', class: 'READ_ONLY', summary: 'Read-only discovery: classify the workspace, detect stack, verify capabilities', agentRoot: true,
    usage: 'kelvyron discover [--no-probe] [--json]',
    async run(ctx) {
      const rt = runtime(ctx);
      const p = await rt.orchestrator.discover({ probeTools: !ctx.flags['no-probe'] });
      return { data: p, text: `${profileText(p)}${rt.orchestrator.project() ? '' : '\n\n(not initialized: profile not persisted; run "kelvyron init")'}` };
    },
  },
  inspect: {
    group: 'Project', class: 'READ_ONLY', summary: 'Show the persisted project profile (runs discovery if none exists)', agentRoot: true,
    usage: 'kelvyron inspect [--json]',
    async run(ctx) {
      const rt = runtime(ctx);
      const p = rt.orchestrator.profile() ?? await rt.orchestrator.discover();
      return { data: p, text: profileText(p) };
    },
  },
  status: {
    group: 'Project', class: 'READ_ONLY', summary: 'Current mode, workflow, tasks, blocked items, approvals and next actions', agentRoot: true,
    usage: 'kelvyron status [--json]',
    async run(ctx) {
      const rt = runtime(ctx);
      const s = statusSummary(rt);
      if (!s.project) return { data: { initialized: false }, text: 'Not initialized. Run: kelvyron init', exitCode: 0 };
      const text = [
        `Project: ${s.project.name}   Mode: ${s.mode}   Interaction: ${s.interaction}`,
        `Objective: ${s.project.objective ?? 'not set'}`,
        `Workflow: ${s.run ? `${s.run.workflowId} (${s.run.id}) ${s.run.status}` : 'none'}`,
        `Tasks: ${Object.entries(s.counts).map(([k, v]) => `${k}=${v}`).join(' ') || 'none'}`,
        '', table(s.tasks.filter((t) => t.status !== 'COMPLETED').slice(0, 25).map((t) => ({ ...t, agent: t.assignedAgent, why: t.blockedReason ?? '' })), [['id', 'TASK'], ['status', 'STATUS'], ['agent', 'AGENT'], ['title', 'TITLE'], ['why', 'NOTE']]),
        '', `Pending approvals: ${s.pending.length}`, ...s.pending.map((a) => `  ${a.id} ${a.action} on ${a.target}`),
        '', 'Next:', ...s.next.map((n) => `  - ${n}`),
      ].join('\n');
      return { data: { ...s, tasks: s.tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, agent: t.assignedAgent, blockedReason: t.blockedReason, validation: t.validation?.status })) }, text };
    },
  },
  plan: {
    group: 'Work', class: 'LOCAL_WRITE', summary: 'Create a workflow run and task plan for an objective', agentRoot: true,
    usage: 'kelvyron plan "objective" [--workflow ID] [--language en|fr] [--no-autopilot] [--agents-decide]',
    details: 'New runs advance by themselves (autopilot, on by default: autopilot.enabledByDefault) while "kelvyron serve" or "kelvyron autopilot watch" runs. They stop at every approval, review and failure, and pause at the run budget (autopilot.budgetUsd). --no-autopilot leaves the run to be started by hand. Warns first when the project folder does not have the latest version of its git remote (git.checkRemote, docs/objective-delivery.md), or when the login of an agent CLI ends within two hours. --agents-decide grants the agents an autonomy mandate for this objective (approver passphrase, interactive terminal): a critic reviews the plan and the tasks, the author revises them, and you are asked only when they do not agree. With the separate approver identity the approval daemon verifies the passphrase, signs the mandate and signs every grant derived from it. --language en|fr sets the language the agents write in for this run (the project language, when set, wins); without it an objective written in French makes the run French.',
    async run(ctx) {
      const objective = requireArg(ctx.args.join(' ').trim(), 'objective', this.usage);
      const rt = runtime(ctx);
      // Said before anything is confirmed or created.
      const folder = rt.config.git?.checkRemote === false ? null : await remoteState(rt.root, { env: ctx.env });
      const notice = folder && remoteStateText(folder);
      if (notice) ctx.io.err(terminalText(redactString(`${folder.state === 'BEHIND' ? 'Warning: ' : ''}${notice}`)));
      const logins = endingLogins(rt.agentProviders, ctx.env ?? process.env);
      for (const l of logins) ctx.io.err(terminalText(`Warning: ${endingLoginText(l)}`));
      let approver = null;
      if (ctx.flags['agents-decide']) {
        approver = await humanApprover(ctx, 'mandate', `Let the agents decide for: ${objective.slice(0, 300)}\n${MANDATE_SCOPE}\nValid ${MANDATE_DAYS} days; revoke it with "kelvyron approval revoke ID".`);
      }
      if (ctx.flags.language !== undefined && !LANGUAGES.includes(ctx.flags.language)) throw new KelvyronError('USAGE', `--language must be one of ${LANGUAGES.join(', ')}`);
      const { run, tasks, autopilot } = await rt.orchestrator.plan(objective, { workflowId: typeof ctx.flags.workflow === 'string' ? ctx.flags.workflow : undefined, ...(ctx.flags.language ? { language: ctx.flags.language } : {}), ...(ctx.flags['no-autopilot'] ? { autopilot: false } : {}) });
      if (folder?.remote) rt.audit.record('git.remote.checked', { remote: folder.remote, host: folder.host, state: folder.state });
      const mandate = approver ? rt.orchestrator.grantMandate(run.id, { approver }) : null;
      const next = (mandate ? `The agents decide for this objective (mandate ${mandate.id}, until ${mandate.expiresAt}); you are asked when they do not agree.\n` : '') + (autopilot?.enabled
        ? `Autopilot on (budget ${autopilot.budgetUsd === null ? 'none' : `$${autopilot.budgetUsd}`}): the run advances by itself while "kelvyron serve" or "kelvyron autopilot watch" runs, and waits for you at each approval.\nBy hand instead: kelvyron autopilot off ${run.id}, then kelvyron run --workflow ${run.id}`
        : `Next: kelvyron run --workflow ${run.id}`);
      return { data: { run, autopilot, folder, logins, autonomy: mandate ? { approvalId: mandate.id, until: mandate.expiresAt } : null, tasks: tasks.map((t) => ({ id: t.id, key: t.workflowKey, title: t.title, type: t.type, status: t.status, agent: t.assignedAgent, dependencies: t.dependencies })) },
        text: `Workflow ${run.workflowId} v${run.version} started: ${run.id}\n\n${table(tasks.map((t) => ({ ...t, agent: t.assignedAgent ?? (t.type === 'gate' ? 'HUMAN' : '-') })), [['id', 'TASK'], ['type', 'TYPE'], ['status', 'STATUS'], ['agent', 'OWNER'], ['title', 'TITLE']])}\n\n${next}` };
    },
  },
  'objective revise': {
    group: 'Work', class: 'LOCAL_WRITE', summary: 'Send the plan and its tasks, or the delivered work, back with a comment (instead of rejecting them)',
    usage: 'kelvyron objective revise RUN_ID --text "what to change" [--tasks KEY,KEY]',
    details: 'While the plan and its tasks wait for your decision: the pending request is withdrawn; the author (project-manager) revises the plan and the task list with your comment, then you decide again (or the agents deliberate, under a mandate). While the delivered work waits for your acceptance: the agents redo the tasks named with --tasks (every delivered task without it) with your comment and their previous result, then the work is accepted again (by the agents, under a mandate). At most 5 times per objective. Not from inside an agent session.',
    async run(ctx) {
      const id = requireArg(ctx.args[0], 'RUN_ID', this.usage);
      const text = typeof ctx.flags.text === 'string' ? ctx.flags.text : '';
      if (!text.trim()) throw new KelvyronError('USAGE', this.usage);
      const inAgent = agentContext(ctx.env);
      if (inAgent) throw new KelvyronError('UNAUTHORIZED', `The plan is sent back by a person, not from inside an agent session (${inAgent} is set).`);
      const rt = runtime(ctx);
      const tasks = typeof ctx.flags.tasks === 'string' ? ctx.flags.tasks.split(',').map((k) => k.trim()).filter(Boolean) : undefined;
      if (ctx.flags.tasks !== undefined && !tasks?.length) throw new KelvyronError('USAGE', this.usage);
      const run = rt.orchestrator.requestChanges(id, { feedback: text, by: 'human', tasks });
      const next = `(autopilot, or kelvyron run --workflow ${run.id})`;
      return run.sentBack === 'work'
        ? { data: { runId: run.id, status: 'REWORKING' }, text: `${run.id}: the delivered work goes back to the agents with your comment. They redo the tasks at the next step of the run ${next}, then the work comes back for your acceptance.` }
        : { data: { runId: run.id, status: 'REVISING' }, text: `${run.id}: sent back to the author with your comment. The plan and its tasks are revised at the next step of the run ${next}.` };
    },
  },
  run: {
    group: 'Work', class: 'SENSITIVE', summary: 'Execute a task, or all ready tasks of a workflow run (guarded per operation)', agentRoot: true,
    usage: 'kelvyron run TASK_ID | kelvyron run --workflow RUN_ID [--max N]',
    details: 'Each operation inside a task is classified and checked by the Execution Guard. Tasks needing approval are BLOCKED with a pending approval request.',
    async run(ctx) {
      const rt = runtime(ctx);
      if (ctx.flags.workflow) {
        const runId = ctx.flags.workflow === true ? rt.orchestrator.requireProject().activeWorkflowRun : String(ctx.flags.workflow);
        if (!runId) throw new KelvyronError('USAGE', 'No active workflow run; pass --workflow RUN_ID');
        const lines = [];
        const r = await rt.orchestrator.runWorkflow(runId, { maxTasks: intFlag(ctx.flags.max, 'max') ?? 100, onProgress: (o) => { if (!ctx.json) ctx.io.out(terminalText(`  ${o.taskId ?? '?'} -> ${o.status}${o.reason ? ` (${o.reason})` : ''}`)); lines.push(o); } });
        return { data: r, text: `Workflow ${r.run.id}: ${r.run.status} ${JSON.stringify(r.run.counts)}${r.recovery.tasks.length ? `\nRecovered ${r.recovery.tasks.length} interrupted task(s)` : ''}`, exitCode: r.run.status === 'FAILED' ? 1 : 0 };
      }
      const id = requireArg(ctx.args[0], 'TASK_ID', this.usage);
      const r = await rt.orchestrator.runTask(id);
      return { data: r, text: `${id}: ${r.status}${r.reason ? ` (${r.reason})` : ''}${r.failures ? `\n  ${r.failures.join('\n  ')}` : ''}${r.note ? `\n${r.note}` : ''}`, exitCode: r.status === 'FAILED' ? 1 : 0 };
    },
  },
  report: {
    group: 'Reporting', class: 'READ_ONLY', summary: 'Generate a report: project|workflow|task|agent|provider|resource|security|validation|startup', agentRoot: true,
    usage: 'kelvyron report [KIND] [--format md|json] [--out FILE]',
    async run(ctx) {
      const rt = runtime(ctx);
      rt.orchestrator.requireProject();
      const r = buildReport(rt, ctx.args[0] ?? 'project');
      const md = reportToMarkdown(r);
      if (ctx.flags.out) {
        const out = resolve(ctx.cwd, String(ctx.flags.out));
        atomicWrite(out, ctx.flags.format === 'json' ? JSON.stringify(r, null, 2) : md);
        return { data: { written: out }, text: `Report written to ${out}` };
      }
      return { data: r, text: ctx.flags.format === 'json' ? JSON.stringify(r, null, 2) : md };
    },
  },
  active: {
    group: 'Reporting', class: 'LOCAL_WRITE', summary: 'Regenerate ACTIVE.md from canonical state', agentRoot: true, usage: 'kelvyron active',
    async run(ctx) { const rt = runtime(ctx); rt.orchestrator.requireProject(); const f = renderActive(rt); return { data: { file: f }, text: readFileSync(f, 'utf8') }; },
  },
  'mode set': {
    group: 'Project', class: 'LOCAL_WRITE', summary: 'Switch operating mode (generic, project, startup, custom)', usage: 'kelvyron mode set MODE',
    async run(ctx) { const m = normMode(requireArg(ctx.args[0], 'MODE', this.usage)); const rt = runtime(ctx); rt.orchestrator.setMode(m); return { data: { mode: m }, text: `Mode set to ${m}` }; },
  },
  config: {
    group: 'Project', class: 'READ_ONLY', summary: 'Show effective configuration (sources, warnings) or one key', usage: 'kelvyron config [KEY]',
    async run(ctx) {
      const rt = runtime(ctx);
      const v = ctx.args[0] ? getPath(rt.config, ctx.args[0]) : rt.config;
      return { data: { value: v, sources: rt.configSources, warnings: rt.configWarnings }, text: `${JSON.stringify(v, null, 2)}${rt.configWarnings.length ? `\nWarnings:\n${rt.configWarnings.map((w) => `  - ${w}`).join('\n')}` : ''}\nPrecedence: defaults < global (${rt.configSources.globalFile}) < project (${rt.configSources.projectFile}); security only from global.` };
    },
  },
  'storage status': {
    group: 'Project', class: 'READ_ONLY', summary: 'Show the state storage backend and its collections', agentRoot: true, usage: 'kelvyron storage status',
    async run(ctx) {
      const rt = runtime(ctx); const st = rt.state.storage;
      const cols = st.listCollections().map((c) => ({ collection: c, items: rt.state.list(c).length, revision: rt.state.revision(c) }));
      return { data: { backend: st.kind ?? 'file', location: st.file ?? rt.paths.state, collections: cols }, text: `Backend: ${st.kind ?? 'file'} (${st.file ?? rt.paths.state})\n${table(cols, [['collection', 'COLLECTION'], ['items', 'ITEMS'], ['revision', 'REVISION']])}` };
    },
  },
  'storage migrate': {
    group: 'Project', class: 'LOCAL_WRITE', summary: 'Copy all state to another backend (file or sqlite) and switch to it; old data is moved to a backup, never deleted', usage: 'kelvyron storage migrate --to sqlite|file',
    async run(ctx) {
      const to = ctx.flags.to;
      if (!['sqlite', 'file'].includes(to)) throw new KelvyronError('USAGE', this.usage);
      const rt = runtime(ctx); const from = rt.state.storage; const fromKind = from.kind ?? 'file';
      if (fromKind === to) throw new KelvyronError('VALIDATION', `State already uses ${to} storage`);
      const integrity = rt.state.verifyIntegrity().filter((r) => r.status !== 'PASS');
      if (integrity.length) throw new KelvyronError('INTEGRITY', `Fix state integrity before migrating: ${integrity.map((r) => r.collection).join(', ')}`);
      const checkpoint = rt.state.checkpoint(`before-storage-migrate-${to}`);
      const result = from.lock(() => {
        // Leftover data of the target backend (for example the copy kept by an earlier migration)
        // is moved into a backup folder, never overwritten or deleted.
        const backupDir = join(rt.paths.protectedBase, 'backups', `storage-${new Date().toISOString().replace(/[:.]/g, '-')}`);
        const moved = [];
        const moveAside = (src, name) => { if (!existsSync(src)) return; mkdirSync(backupDir, { recursive: true }); renameSync(src, join(backupDir, name)); moved.push(name); };
        if (to === 'file' && existsSync(rt.paths.state) && readdirSync(rt.paths.state).some((f) => f.endsWith('.json'))) moveAside(rt.paths.state, 'state');
        if (to === 'sqlite') for (const f of ['state.db', 'state.db-wal', 'state.db-shm']) moveAside(join(rt.paths.stateDb, '..', f), f);
        const target = createStorage(to, rt.paths);
        const copied = copyStorage(from, target);
        for (const c of copied) {
          const back = target.readCollection(c.collection);
          if (Object.keys(back.items).length !== c.items) throw new KelvyronError('INTEGRITY', `Copy check failed for ${c.collection}`);
        }
        target.close?.();
        return { copied, moved, backupDir: moved.length ? backupDir : null };
      });
      setProjectConfig(ctx.cwd, 'storage.backend', to, { env: ctx.env });
      rt.audit.record('state.storage.migrated', { from: fromKind, to, collections: result.copied.length, checkpoint: checkpoint.id, movedAside: result.moved }, 'human');
      const note = result.backupDir ? ` Earlier ${to} data was moved to ${result.backupDir}.` : '';
      return { data: { from: fromKind, to, ...result, checkpoint: checkpoint.id, keptOldCopy: true }, text: `Migrated ${result.copied.length} collections from ${fromKind} to ${to}. Checkpoint ${checkpoint.id}. The ${fromKind} copy was kept and is no longer used.${note}` };
    },
  },
  'config set': {
    group: 'Project', class: 'LOCAL_WRITE', summary: 'Set a project configuration key (JSON value); security keys are refused', usage: 'kelvyron config set KEY VALUE',
    async run(ctx) {
      const key = requireArg(ctx.args[0], 'KEY', this.usage); const raw = requireArg(ctx.args[1], 'VALUE', this.usage);
      let value; try { value = JSON.parse(raw); } catch { value = raw; }
      setProjectConfig(ctx.cwd, key, value, { env: ctx.env });
      runtime(ctx).audit.record('config.changed', { key }, 'human');
      return { data: { key, value }, text: `Set ${key}` };
    },
  },
  'config trust': {
    group: 'Project', class: 'SENSITIVE', summary: 'Trust the current project config.json, including commands it defines (human, interactive terminal only)', usage: 'kelvyron config trust',
    details: 'Executable settings in the workspace config (quality gate commands, agent CLI commands) run outside the agent sandbox. When the file changes outside KELVYRON, they are ignored until a human reviews the file and runs this command.',
    async run(ctx) {
      const rt = runtime(ctx);
      const f = readRegularFile(rt.paths.config);
      if (f.unreadable) throw new KelvyronError('VALIDATION', `${rt.paths.config} is ${f.notRegular ? 'not a regular file' : f.tooLarge ? 'too large' : 'unreadable'}; nothing to trust`);
      const bytes = f.buf ?? null;
      const raw = bytes ? bytes.toString('utf8') : '{}';
      const shown = bytes ? createHash('sha256').update(bytes).digest('hex') : null;
      await humanApprover(ctx, 'trust', `Project config ${rt.paths.config} (sha256 ${shown ?? 'none'}):\n${terminalVisible(raw)}\n${terminalVisible(describeExecutableSettings(raw))}\nInvisible, format and control characters (other than newline and tab) are shown as \\u{HEX}. Trust this file, including every command it defines?`);
      const digest = trustProjectConfig(ctx.cwd, ctx.env, shown);
      rt.audit.record('config.trusted', { digest }, 'human');
      return { data: { digest }, text: digest ? `Trusted project config (sha256 ${digest.slice(0, 16)})` : 'Nothing to trust' };
    },
  },
  doctor: {
    group: 'Project', class: 'READ_ONLY', summary: 'Check runtime health (node, state integrity, audit chain, providers, git) and run the isolation self-test', agentRoot: true, usage: 'kelvyron doctor [--quick] [--json]',
    details: 'The isolation self-test starts the real agent sandbox and checks the six isolation capabilities (sandbox, filesystem isolation, egress proxy, environment allowlist, workspace manifest, approval broker); it takes a few seconds. Its result is recorded, keyed with the audit signing key, in the KELVYRON home (security/self-test.json) and in the audit log; the security report of the web UI reads it for 7 days. --quick skips the self-test and records nothing.',
    async run(ctx) {
      const rt = runtime(ctx);
      const checks = [];
      const add = (name, result, detail) => checks.push({ name, result, detail });
      const major = Number(process.versions.node.split('.')[0]);
      add('node >= 20', major >= 20 ? 'PASS' : 'FAIL', process.version);
      add('initialized', rt.orchestrator.project() ? 'PASS' : 'SKIP', rt.paths.base);
      for (const r of rt.state.verifyIntegrity()) add(`state:${r.collection}`, r.status, r.errors?.join('; ') || `revision ${r.revision}`);
      const a = rt.audit.verify(); add('audit chain', a.valid ? 'PASS' : 'FAIL', a.valid ? `${a.entries} entries` : `${a.reason} at line ${a.brokenAt}`);
      const tampered = rt.approvals.list().filter((x) => x.integrity === 'TAMPERED'); add('approval signatures', tampered.length ? 'FAIL' : 'PASS', tampered.length ? tampered.map((x) => x.id).join(', ') : `${rt.approvals.list().length} records`);
      add('config', 'PASS', rt.configWarnings.join('; ') || 'valid');
      for (const [id, p] of rt.aiProviders) { const h = p.isConfigured() ? await p.health() : { status: 'NOT_CONFIGURED' }; add(`ai:${id}`, h.status === 'HEALTHY' ? 'PASS' : 'SKIP', `${h.status} ${h.detail ?? ''}`.trim()); }
      for (const [id, p] of rt.agentProviders) { const d = p.detect(); add(`agent:${id}`, d.available ? 'PASS' : 'SKIP', d.version ?? d.detail); }
      add('git', rt.git.available() ? 'PASS' : 'SKIP', rt.git.isRepo() ? 'repository' : 'not a repository');
      let selfTest = null;
      if (ctx.flags.quick) add('isolation self-test', 'SKIP', '--quick: not run, nothing recorded');
      else if (envFlag(ctx.env, 'SANDBOX')) add('isolation self-test', 'SKIP', 'inside an agent sandbox: run "kelvyron doctor" in a terminal');
      else {
        const r = await runIsolationSelfTest(rt, { env: ctx.env });
        if (r.mode === 'disabled-unsafe') add('sandbox mode', 'SKIP', 'security.agentSandbox = disabled-unsafe: agent missions run WITHOUT the sandbox');
        for (const [id] of ISOLATION_CAPABILITIES) add(`isolation:${id}`, r.capabilities[id].status, r.capabilities[id].detail);
        const w = writeSelfTestRecord(rt.paths.home, rt.audit.key, r);
        add('self-test record', w.recorded ? 'PASS' : 'SKIP', w.recorded ? `recorded at ${w.at} in ${w.file}` : w.detail);
        if (w.recorded && rt.orchestrator.project()) rt.audit.record('security.selftest', { at: r.at, kernel: r.kernel, results: Object.fromEntries(ISOLATION_CAPABILITIES.map(([id]) => [id, r.capabilities[id].status])) }, 'human');
        selfTest = { at: r.at, recorded: w.recorded, capabilities: r.capabilities };
      }
      const failed = checks.some((c) => c.result === 'FAIL');
      return { data: { checks, healthy: !failed, selfTest }, text: table(checks, [['result', 'RESULT'], ['name', 'CHECK'], ['detail', 'DETAIL']]), exitCode: failed ? 1 : 0 };
    },
  },
  recover: {
    group: 'Work', class: 'LOCAL_WRITE', summary: 'Detect interrupted executions and restore a safe state', usage: 'kelvyron recover',
    async run(ctx) { const r = runtime(ctx).recovery.recover({ actor: 'human' }); return { data: r, text: `Tasks: ${r.tasks.map((t) => `${t.id} ${t.action}`).join(', ') || 'none'}\nMissions: ${r.missions.map((m) => `${m.id} ${m.action}`).join(', ') || 'none'}\nOperations: ${r.operations.map((o) => `${o.id} ${o.action}`).join(', ') || 'none'}` }; },
  },
  checkpoint: {
    group: 'Work', class: 'LOCAL_WRITE', summary: 'Create, list or restore state checkpoints', usage: 'kelvyron checkpoint [create LABEL | list | restore ID]',
    async run(ctx) {
      const rt = runtime(ctx); const [sub = 'list', arg] = ctx.args;
      if (sub === 'create') { const c = rt.state.checkpoint(arg ?? 'manual'); return { data: c, text: `Checkpoint ${c.id}` }; }
      if (sub === 'restore') { const id = requireArg(arg, 'ID', this.usage); const pre = rt.state.checkpoint(`before-restore-${id}`); rt.state.restoreCheckpoint(id); return { data: { restored: id, safety: pre.id }, text: `Restored ${id} (previous state saved as ${pre.id})` }; }
      const l = rt.state.listCheckpoints(); return { data: l, text: table(l, [['id', 'ID'], ['label', 'LABEL'], ['createdAt', 'CREATED']]) };
    },
  },
  'audit verify': {
    group: 'Governance', class: 'READ_ONLY', summary: 'Verify the hash chain of the audit log', usage: 'kelvyron audit verify',
    async run(ctx) { const r = runtime(ctx).audit.verify(); return { data: r, text: r.valid ? `PASS: ${r.entries} entries, chain intact` : `FAIL: ${r.reason} at entry ${r.brokenAt}`, exitCode: r.valid ? 0 : 9 }; },
  },
  'audit acknowledge': {
    group: 'Governance', class: 'SENSITIVE', summary: 'Acknowledge a recorded audit integrity violation (human, interactive terminal only)', usage: 'kelvyron audit acknowledge --reason TEXT',
    details: 'Keeps the incident in the signed audit state and writes it to the log. It does not restore lost entries. When the log no longer chains, it is moved aside (never deleted) and a new segment starts.',
    async run(ctx) {
      const rt = runtime(ctx);
      const v = rt.audit.verify();
      if (v.valid) return { data: { acknowledged: false }, text: 'No audit integrity violation is recorded.' };
      const reason = ctx.flags.reason;
      if (typeof reason !== 'string' || !reason.trim()) throw new KelvyronError('USAGE', 'A --reason is required');
      const approver = await humanApprover(ctx, 'acknowledge', `Audit log integrity violation: ${v.reason}\nAcknowledge it? The incident stays recorded; lost entries are NOT restored.`);
      const r = rt.audit.acknowledge({ reason, actor: approver?.name ?? 'human' });
      return { data: r, text: r.acknowledged ? `Acknowledged: ${r.incident.problem}${r.incident.archived ? ` (log moved to ${r.incident.archived})` : ''}` : r.detail };
    },
  },
  'audit tail': {
    group: 'Governance', class: 'READ_ONLY', summary: 'Show recent audit events', usage: 'kelvyron audit tail [--limit N] [--type PREFIX]',
    async run(ctx) { const rows = runtime(ctx).audit.read({ limit: intFlag(ctx.flags.limit, 'limit') ?? 20, type: ctx.flags.type }); return { data: rows, text: rows.map((r) => `${r.at} ${r.type} ${r.actor} ${JSON.stringify(r.data).slice(0, 140)}`).join('\n') || '(empty)' }; },
  },
};
