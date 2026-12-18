// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runtime, requireArg, intFlag, table, humanApprover, agentContext, sessionLabel } from './util.mjs';
import { isApproverConfigured, verifyApproverPassphrase, setApproverPassphrase, readSecretFromTty, MIN_LENGTH } from '../../security/approver-secret.mjs';
import { grantRefusal } from '../../security/decision-policy.mjs';
import { resealWebStore } from '../../security/web-credentials.mjs';
import { KelvyronError } from '../../core/util/errors.mjs';
import { classify, OPERATIONS, REQUIRES_APPROVAL } from '../../security/classification.mjs';
import { checkCommitMessage } from '../../adapters/git/git-guard.mjs';
import { researchCapability } from '../../adapters/research/research.mjs';
import { exportDeliverable } from '../../../company/deliverables/export.mjs';
import { mandateTerms } from '../../core/orchestrator/autonomy.mjs';
import { startAfterMandate } from '../../core/orchestrator/autopilot.mjs';
import { approverInstallation } from '../../security/approver-names.mjs';

/** The daemon's passkey address against security.web of the configuration, and the command that aligns them. */
export function daemonWebMatch(remote, web, env = process.env) {
  let daemon; try { daemon = remote.webauthnConfig(); } catch { return null; }
  const config = { rpId: typeof web?.rpId === 'string' && web.rpId ? web.rpId : daemon.rpId, origins: Array.isArray(web?.origins) && web.origins.length ? web.origins.map(String) : daemon.origins };
  const same = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
  const matches = config.rpId === daemon.rpId && same(config.origins, daemon.origins);
  const user = env.USER || env.LOGNAME || 'YOUR_USER';
  const script = new URL('../../../scripts/install-approver-identity.sh', import.meta.url).pathname;
  return { matches, daemon, config, ...(matches ? {} : { command: `sudo ${script} --client-user ${user} --node ${process.execPath} --rp-id ${config.rpId} --origin ${config.origins.join(',')}` }) };
}

// A mandate decided in the terminal: the objective that waited for it starts (its autopilot is turned
// on; the process running the autopilot, "kelvyron serve" or "kelvyron autopilot watch", runs it).
function mandateStarted(rt, rec, who) {
  const runId = /^run:(run-[A-Za-z0-9-]+)$/.exec(String(rec.target ?? ''))?.[1];
  if (!runId) return '';
  let started = false;
  try { started = startAfterMandate(rt, runId, 'human'); } catch { return ''; }
  return started ? `\nThe objective ${runId} starts: ${who}. The autopilot runs it while "kelvyron serve" (the web UI) or "kelvyron autopilot watch" runs; otherwise: kelvyron run --workflow ${runId}` : '';
}

// Trusted labels are written by KELVYRON; every value that came from the request is shown as a
// JSON string literal (quotes and escapes visible), so no request text can imitate a prompt line.
export function approvalPrompt(a) {
  const q = (v) => JSON.stringify(String(v ?? ''));
  return [
    '=== KELVYRON approval request (labels below are KELVYRON\'s; quoted values come from the requester) ===',
    `Operation class : ${a.class}`,
    `Action          : ${q(a.action)}`,
    `Target          : ${q(a.target)}`,
    `Environment     : ${q(a.environment)}`,
    `Bound to        : ${a.context?.taskId ? `task ${q(a.context.taskId)}${a.context.missionId ? `, mission ${q(a.context.missionId)}` : ''}` : 'no task (usable by KELVYRON and human commands only, never by agents)'}`,
    `Requested by    : ${q(a.requestedBy)}`,
    `Reason (unverified requester text): ${q(a.reason || 'none given')}`,
  ].join('\n');
}

export const governanceCommands = {
  'approval list': {
    group: 'Governance', class: 'READ_ONLY', summary: 'List approval requests and records', agentRoot: true, usage: 'kelvyron approval list [--status PENDING|APPROVED|...]',
    async run(ctx) { const l = runtime(ctx).approvals.list({ status: ctx.flags.status ? String(ctx.flags.status).toUpperCase() : undefined }); return { data: l, text: table(l.map((a) => ({ ...a, who: a.approver?.name ?? a.requestedBy, exp: a.expiresAt ?? '' })), [['id', 'APPROVAL'], ['status', 'STATUS'], ['action', 'ACTION'], ['target', 'TARGET'], ['environment', 'ENV'], ['who', 'BY'], ['exp', 'EXPIRES'], ['integrity', 'INTEGRITY']]) }; },
  },
  'approval request': {
    group: 'Governance', class: 'LOCAL_WRITE', summary: 'Request approval for a specific action on a specific target (agents may request)', agentRoot: true,
    usage: 'kelvyron approval request ACTION TARGET [--env ENV] [--reason TEXT] [--task TASK_ID] [--mission MISSION_ID]',
    details: 'An approval meant for an agent mission must name its task (--task, optionally --mission): agents can only use approvals bound to their own task. Approvals without a task are usable by KELVYRON and human commands only.',
    async run(ctx) {
      const action = requireArg(ctx.args[0], 'ACTION', this.usage); const target = requireArg(ctx.args[1], 'TARGET', this.usage);
      const context = ctx.flags.task ? { taskId: String(ctx.flags.task), ...(ctx.flags.mission ? { missionId: String(ctx.flags.mission) } : {}) } : null;
      const r = runtime(ctx).approvals.request({ action, target, environment: ctx.flags.env ?? 'local', reason: ctx.flags.reason ?? '', requestedBy: sessionLabel(ctx.env) ?? 'cli', context });
      return { data: r, text: `${r.id} PENDING: ${action} (${classify(action)}) on ${target} [${r.environment}]\nA human must run: kelvyron approval grant ${r.id}` };
    },
  },
  'approval check': {
    group: 'Governance', class: 'READ_ONLY', summary: 'Check whether an action on a target currently has a valid approval (does not consume it)', agentRoot: true,
    usage: 'kelvyron approval check ACTION TARGET [--env ENV]',
    async run(ctx) {
      const action = requireArg(ctx.args[0], 'ACTION', this.usage); const target = requireArg(ctx.args[1], 'TARGET', this.usage);
      const d = runtime(ctx).guard.check({ action, target, environment: ctx.flags.env ?? 'local' });
      return { data: d, text: `${d.allowed ? 'ALLOWED' : 'DENIED'}: ${action} (${d.class}) on ${target}${d.reason ? ` (${d.reason})` : ''}`, exitCode: d.allowed ? 0 : 4 };
    },
  },
  'approval grant': {
    group: 'Governance', class: 'SENSITIVE', summary: 'Grant a pending approval (human, interactive terminal only)', usage: 'kelvyron approval grant APPROVAL_ID [--expires MINUTES] [--uses N]',
    details: 'Refused inside agent sessions and when input is not an interactive terminal. The approval covers exactly the requested action, target and environment. A mandate for the agents (run.autonomy) is always granted for 7 days, once (--expires and --uses are refused for it); deciding a mandate asked for with an objective starts that objective.',
    async run(ctx) {
      const id = requireArg(ctx.args[0], 'APPROVAL_ID', this.usage);
      const rt = runtime(ctx); let a;
      a = rt.approvals.store.get(id);
      // AGENT_FIRST (audit N-05) and untrusted project config: one policy for every channel
      // (runtime/security/decision-policy.mjs, also enforced by the web decision endpoint).
      const refusal = grantRefusal(rt, a, ctx.env);
      if (refusal) throw new KelvyronError('UNAUTHORIZED', refusal);
      // A mandate for the agents (run.autonomy) is always MANDATE_DAYS, once, as on the web.
      const mandate = a.action === 'run.autonomy';
      const terms = mandate ? mandateTerms({ expires: intFlag(ctx.flags.expires, 'expires') ?? undefined, uses: intFlag(ctx.flags.uses, 'uses', { max: 100 }) ?? undefined })
        : { expiresInMinutes: intFlag(ctx.flags.expires, 'expires') ?? 60, maxUses: intFlag(ctx.flags.uses, 'uses', { max: 100 }) ?? 1 };
      const approver = await humanApprover(ctx, id.slice(-6), () => approvalPrompt(a), { remote: rt.approvals.remote });
      const r = rt.approvals.grant(id, { approver, ...terms });
      rt.orchestrator.refreshActive();
      return { data: r, text: `${id} APPROVED until ${r.expiresAt} (${r.maxUses} use(s))${mandate ? mandateStarted(rt, a, 'the agents decide between themselves') : ''}` };
    },
  },
  // Separate approver identity: "kelvyron approve" is the human client of the approval daemon.
  approve: {
    group: 'Governance', class: 'SENSITIVE', summary: 'Grant a pending approval through the separate approval daemon (human, interactive terminal only)', usage: 'kelvyron approve APPROVAL_ID [--expires MINUTES] [--uses N]',
    details: 'Requires security.approver.mode = "daemon" in the global config. The passphrase is verified by the approval daemon (kelvyron-approverd), which signs the grant; KELVYRON only holds its public key. Fails closed when the daemon is unreachable.',
    async run(ctx) {
      if (!runtime(ctx).approvals.remote) throw new KelvyronError('USAGE', 'kelvyron approve needs security.approver.mode = "daemon"; in the default mode use: kelvyron approval grant');
      return governanceCommands['approval grant'].run.call(governanceCommands['approval grant'], ctx);
    },
  },
  'approver status': {
    group: 'Governance', class: 'READ_ONLY', summary: 'Show the approver mode and whether the approval daemon is reachable and matches the pinned key', usage: 'kelvyron approver status',
    async run(ctx) {
      const remote = runtime(ctx).approvals.remote;
      if (!remote) return { data: { mode: 'in-process' }, text: 'approver mode: in-process (single user, default)' };
      const s = remote.status();
      // In daemon mode the web UI uses the daemon's passkey address (rpId, origins): one that differs
      // from security.web means passkeys from the configured address are refused.
      const web = s.ok ? daemonWebMatch(remote, runtime(ctx).config.security?.web, ctx.env) : null;
      const webLine = !web ? '' : web.matches ? `\nweb UI passkeys: ${web.daemon.rpId} (${web.daemon.origins.join(', ')})`
        : `\nweb UI passkeys: the daemon accepts ${web.daemon.rpId} (${web.daemon.origins.join(', ')}), the configuration (security.web) has ${web.config.rpId} (${web.config.origins.join(', ')}): passkeys from that address are refused. Update the daemon: ${web.command}`;
      return { data: { mode: 'daemon', ...s, ...(web ? { webauthn: web } : {}) }, text: s.ok ? `approver mode: daemon\nsocket: ${s.socket}\npublic key: ${s.publicKeyFile} (key ${s.keyId})\ndaemon uid: ${s.daemonUid}\nstatus: reachable, key matches${webLine}` : `approver mode: daemon\nstatus: UNAVAILABLE (${s.error}); protected approvals fail closed`, exitCode: s.ok ? 0 : 4 };
    },
  },
  'approval passphrase': {
    group: 'Governance', class: 'SENSITIVE', summary: 'Set or change the approver passphrase (human, interactive terminal only)', usage: 'kelvyron approval passphrase',
    details: 'Every protected decision (grant, reject, revoke, review, config trust) asks for this passphrase on the terminal. Changing it requires the current one. It is stored as a scrypt hash in the KELVYRON home, never in a project.',
    async run(ctx) {
      const inAgent = ['KELVYRON_SANDBOX', 'BOOTSTRAP_SANDBOX', 'KELVYRON_BROKER_SOCKET', 'BOOTSTRAP_BROKER_SOCKET', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'KELVYRON_MISSION_ID', 'BOOTSTRAP_MISSION_ID', 'KELVYRON_AGENT_SESSION', 'BOOTSTRAP_AGENT_SESSION', 'CODEX_SANDBOX', 'CODEX_THREAD_ID'].find((k) => ctx.env[k]);
      if (inAgent || !process.stdin.isTTY || !process.stdout.isTTY) throw new KelvyronError('UNAUTHORIZED', 'The approver passphrase can only be set by you, in an interactive terminal outside any agent session');
      if (runtime(ctx).approvals.remote) throw new KelvyronError('USAGE', `In daemon mode the approver passphrase belongs to the approval daemon: run "${approverInstallation().setPassphrase}" instead`);
      let current = null;
      if (isApproverConfigured(ctx.env)) { current = readSecretFromTty('Current approver passphrase: '); verifyApproverPassphrase(ctx.env, current); }
      const p1 = readSecretFromTty(`New approver passphrase (at least ${MIN_LENGTH} characters): `);
      const p2 = readSecretFromTty('Repeat: ');
      if (p1 !== p2) throw new KelvyronError('INVALID_INPUT', 'The two entries differ; nothing was changed');
      setApproverPassphrase(ctx.env, p1);
      // The web passkey store is sealed with a key derived from this passphrase. A seal
      // that opens with the current passphrase is moved to the new one; any other state is left as it
      // is and reported (it is re-sealed only by "kelvyron web credentials seal", after review).
      const web = resealWebStore(ctx.env, current, p1);
      runtime(ctx).audit.record('approver.passphrase.set', { webStoreSeal: web }, 'human');
      const note = web === 'resealed' ? ' The web passkey store was re-sealed with it.' : ['TAMPERED', 'UNSEALED'].includes(web) ? ` WARNING: the web passkey store seal is ${web}; review "kelvyron web credentials list", then run "kelvyron web credentials seal".` : '';
      return { data: { configured: true, webStoreSeal: web }, text: `Approver passphrase set.${note}` };
    },
  },
  'approval reject': {
    group: 'Governance', class: 'SENSITIVE', summary: 'Reject a pending approval (human, interactive terminal only)', usage: 'kelvyron approval reject APPROVAL_ID [--reason TEXT]',
    async run(ctx) {
      const id = requireArg(ctx.args[0], 'APPROVAL_ID', this.usage); const rt = runtime(ctx);
      const approver = await humanApprover(ctx, id.slice(-6), `Reject ${id}`);
      const r = rt.approvals.reject(id, { approver, reason: ctx.flags.reason ?? '' });
      return { data: r, text: `${id} REJECTED${r.action === 'run.autonomy' ? mandateStarted(rt, r, 'you decide each step') : ''}` };
    },
  },
  'approval revoke': {
    group: 'Governance', class: 'SENSITIVE', summary: 'Revoke an approval (human, interactive terminal only)', usage: 'kelvyron approval revoke APPROVAL_ID',
    async run(ctx) { const id = requireArg(ctx.args[0], 'APPROVAL_ID', this.usage); const rt = runtime(ctx); const approver = await humanApprover(ctx, id.slice(-6), `Revoke ${id}`); const r = rt.approvals.revoke(id, { approver, reason: ctx.flags.reason ?? '' }); return { data: r, text: `${id} REVOKED` }; },
  },
  'policy list': {
    group: 'Governance', class: 'READ_ONLY', summary: 'List the operations the Execution Guard knows, their class and whether they need a person\'s approval', agentRoot: true, usage: 'kelvyron policy list',
    async run(ctx) {
      const pre = runtime(ctx).guard.preAuthorized;
      const rows = Object.entries(OPERATIONS).sort(([a], [b]) => a.localeCompare(b)).map(([action, cls]) => ({ action, class: cls, approval: pre.has(action) ? 'pre-authorized' : REQUIRES_APPROVAL.has(cls) ? 'required' : 'no' }));
      return { data: { operations: rows, preAuthorized: [...pre].sort(), unknownClass: 'SENSITIVE' },
        text: `${table(rows, [['action', 'OPERATION'], ['class', 'CLASS'], ['approval', 'APPROVAL']])}\n\nAny operation not listed is SENSITIVE and needs an approval. DESTRUCTIVE operations can never be pre-authorized (security.preAuthorized, global config only).` };
    },
  },
  'guard check': {
    group: 'Governance', class: 'READ_ONLY', summary: 'Check whether an operation is currently allowed (no side effects)', agentRoot: true, usage: 'kelvyron guard check ACTION [TARGET] [--env ENV]',
    async run(ctx) { const d = runtime(ctx).guard.check({ action: requireArg(ctx.args[0], 'ACTION', this.usage), target: ctx.args[1], environment: ctx.flags.env ?? 'local' }); return { data: d, text: `${d.allowed ? 'ALLOWED' : 'DENIED'} [${d.class}] ${d.reason}`, exitCode: d.allowed ? 0 : 4 }; },
  },
  'git status': {
    group: 'Git', class: 'READ_ONLY', summary: 'Read-only git inspection with Git Guard warnings', agentRoot: true, usage: 'kelvyron git status',
    async run(ctx) { const rt = runtime(ctx); const p = rt.gitGuard.preflight(); return { data: { ...p, branches: rt.git.branches(), worktrees: rt.git.worktrees(), recent: rt.git.log(5) }, text: p.repository ? [`Branch: ${p.branch} (${rt.gitGuard.isProtected(p.branch) ? 'protected' : 'unprotected'})`, `Clean: ${p.clean}`, ...p.warnings.map((w) => `WARNING: ${w}`)].join('\n') : 'Not a git repository' }; },
  },
  'git check-commit-msg': {
    group: 'Git', class: 'READ_ONLY', summary: 'Validate a commit message against the commit policy (used by commit-msg hook)', usage: 'kelvyron git check-commit-msg FILE',
    async run(ctx) { const msg = readFileSync(resolve(ctx.cwd, requireArg(ctx.args[0], 'FILE', this.usage)), 'utf8'); const r = checkCommitMessage(msg); return { data: r, text: r.valid ? 'Commit message OK' : `Commit message rejected:\n${r.problems.map((p) => `  - ${p}`).join('\n')}`, exitCode: r.valid ? 0 : 4 }; },
  },
  'git check': {
    group: 'Git', class: 'READ_ONLY', summary: 'Git Guard decision for commit|push|merge|rebase|cherry-pick (used by hooks)', usage: 'kelvyron git check OPERATION [--branch B] [--consume]',
    async run(ctx) {
      const op = requireArg(ctx.args[0], 'OPERATION', this.usage);
      if (!['commit', 'push', 'merge', 'rebase', 'cherry-pick'].includes(op)) throw new KelvyronError('USAGE', this.usage);
      const rt = runtime(ctx); const branch = ctx.flags.branch ?? rt.git.status().branch;
      const r = rt.gitGuard.evaluate({ operation: op, branch, actor: 'git-hook', consume: Boolean(ctx.flags.consume) });
      return { data: r, text: r.allowed ? `ALLOWED git ${op} on ${branch}` : `DENIED git ${op} on ${branch}:\n${r.reasons.map((x) => `  - ${x}`).join('\n')}\nRequest approval: kelvyron approval request git.${op} branch:${branch}`, exitCode: r.allowed ? 0 : 4 };
    },
  },
  'research add': {
    group: 'Company', class: 'LOCAL_WRITE', summary: 'Record a research source you verified (title, URL, excerpt)', usage: 'kelvyron research add --title T (--url U | --reference R) --excerpt E [--retrieved YYYY-MM-DD] [--limitations L]',
    async run(ctx) { const s = runtime(ctx).sources.add({ title: ctx.flags.title, url: ctx.flags.url, reference: ctx.flags.reference, excerpt: ctx.flags.excerpt, retrievedAt: ctx.flags.retrieved, limitations: ctx.flags.limitations, addedBy: 'human' }); return { data: s, text: `Source ${s.id} recorded` }; },
  },
  'research list': {
    group: 'Company', class: 'READ_ONLY', summary: 'List recorded research sources and research capability', agentRoot: true, usage: 'kelvyron research list',
    async run(ctx) { const rt = runtime(ctx); const l = rt.sources.list(); const cap = researchCapability({ sources: rt.sources, web: rt.webResearch }); return { data: { capability: cap, sources: l }, text: `${cap.detail}\n${table(l, [['id', 'SOURCE'], ['title', 'TITLE'], ['reference', 'REFERENCE'], ['retrievedAt', 'RETRIEVED']])}` }; },
  },
  'research search': {
    group: 'Company', class: 'EXTERNAL', summary: 'Search the web with the configured provider (needs approval for the provider host)', usage: 'kelvyron research search "query" [--limit N]',
    async run(ctx) {
      const rt = runtime(ctx); const q = requireArg(ctx.args.join(' '), 'query', this.usage);
      const r = await rt.webResearch.search(q, { limit: Number(ctx.flags.limit ?? 8), actor: sessionLabel(ctx.env) ? 'agent' : 'human' });
      return { data: r, text: r.results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}\n   ${x.snippet.slice(0, 200)}`).join('\n') || 'No results' };
    },
  },
  'research fetch': {
    group: 'Company', class: 'EXTERNAL', summary: 'Fetch a web page and record it as a source (needs approval for the host)', usage: 'kelvyron research fetch URL [--query "terms for the excerpt"]',
    async run(ctx) {
      const rt = runtime(ctx); const url = requireArg(ctx.args[0], 'URL', this.usage);
      const s = await rt.webResearch.fetchSource(url, { query: ctx.flags.query, actor: sessionLabel(ctx.env) ? 'agent' : 'human' });
      return { data: s, text: `Source ${s.id} recorded: ${s.title}\n${s.excerpt.slice(0, 400)}` };
    },
  },
  'knowledge list': {
    group: 'Company', class: 'READ_ONLY', summary: 'List company knowledge entries with status and provenance', agentRoot: true, usage: 'kelvyron knowledge list [--status VERIFIED|UNVERIFIED|DEPRECATED]',
    async run(ctx) { const l = runtime(ctx).knowledge.list({ status: ctx.flags.status }); return { data: l, text: table(l.map((k) => ({ ...k, src: k.provenance.source })), [['id', 'ID'], ['kind', 'KIND'], ['status', 'STATUS'], ['src', 'SOURCE'], ['statement', 'STATEMENT']]) }; },
  },
  'knowledge add': {
    group: 'Company', class: 'LOCAL_WRITE', summary: 'Add a knowledge entry, UNVERIFIED until "kelvyron knowledge verify"', usage: 'kelvyron knowledge add KIND "statement"',
    details: 'The entry is UNVERIFIED whoever adds it: nothing here proves a person typed it. A person makes it VERIFIED with "kelvyron knowledge verify ID" (interactive terminal, approver passphrase). The source recorded ("human", or "ai" inside an agent session) is a label from environment markers, not a proof.',
    async run(ctx) {
      const agent = agentContext(ctx.env);
      const k = runtime(ctx).knowledge.add({ kind: requireArg(ctx.args[0], 'KIND', this.usage), statement: requireArg(ctx.args.slice(1).join(' '), 'statement', this.usage), provenance: { source: agent ? 'ai' : 'human', by: agent ? 'agent-session' : 'cli' } });
      return { data: k, text: `${k.id} ${k.status}${k.status === 'UNVERIFIED' ? ` (to verify it: kelvyron knowledge verify ${k.id})` : ''}` };
    },
  },
  'knowledge verify': {
    group: 'Company', class: 'SENSITIVE', summary: 'Mark a knowledge entry VERIFIED (human, interactive terminal only)', usage: 'kelvyron knowledge verify ID',
    async run(ctx) { const id = requireArg(ctx.args[0], 'ID', this.usage); const rt = runtime(ctx); const approver = await humanApprover(ctx, id.slice(-6), `Verify knowledge ${id}`); const k = rt.knowledge.verify(id, approver); return { data: k, text: `${id} VERIFIED` }; },
  },
  'deliverable list': {
    group: 'Company', class: 'READ_ONLY', summary: 'List versioned deliverables and their evidence levels', agentRoot: true, usage: 'kelvyron deliverable list [--all]',
    async run(ctx) { const rt = runtime(ctx); const l = ctx.flags.all ? rt.deliverables.list() : rt.deliverables.latest(); return { data: l, text: table(l.map((d) => ({ ...d, ev: JSON.stringify(d.evidence.levels), f: `${runtime(ctx).paths.workspaceDir}/${d.files.markdown}` })), [['name', 'DELIVERABLE'], ['slug', 'SLUG'], ['version', 'V'], ['status', 'STATUS'], ['ev', 'EVIDENCE'], ['f', 'FILE']]) }; },
  },
  'deliverable approve': {
    group: 'Company', class: 'SENSITIVE', summary: 'Approve a deliverable version for publication (human, interactive terminal only)', usage: 'kelvyron deliverable approve SLUG [--version N] [--note "text"]',
    details: 'Approves the latest version, or --version N. The content is first checked against the hash recorded when it was saved: a file changed since is refused. Only an APPROVED version is exported without --draft while deliverables.export.requireApproval is true (the default). A new version of the deliverable starts as DRAFT again.',
    async run(ctx) {
      const rt = runtime(ctx); const slug = requireArg(ctx.args[0], 'SLUG', this.usage);
      const rec = rt.deliverables.find(slug, intFlag(ctx.flags.version, 'version'));
      if (rec.status === 'APPROVED') return { data: rec, text: `${rec.name} v${rec.version} is already APPROVED (by ${rec.approvedBy}).` };
      const approver = await humanApprover(ctx, rec.id.slice(-6), `Approve "${rec.name}" v${rec.version} for publication (content sha256 ${String(rec.contentHash).slice(0, 12)}).\nRead it first: ${rt.paths.workspaceDir}/${rec.files.markdown}`);
      const r = rt.deliverables.approve(rec.id, approver, { note: ctx.flags.note ?? '' });
      return { data: r, text: `${r.name} v${r.version} APPROVED. Export it: kelvyron deliverable export ${r.slug}` };
    },
  },
  'deliverable export': {
    group: 'Company', class: 'LOCAL_WRITE', summary: 'Export a deliverable as a publication PDF or HTML (no internal ids, agents or draft notes)', usage: 'kelvyron deliverable export SLUG [--version N] [--format pdf|html] [--draft]',
    details: 'Writes <workspace>/exports/SLUG-vN.pdf (or .html): a title page (deliverables.export.organization, logo, accentColor), the content in the project language (deliverables.export.language, else "language"), and the evidence levels in an annex (deliverables.export.evidence: annex, inline or none). The PDF is printed by Chrome or Chromium in headless mode (KELVYRON_CHROME, else found on PATH); without one, the HTML is written instead. A version that is not APPROVED is refused unless --draft, which marks the copy as a working draft. The content must still match the hash recorded when it was saved.',
    async run(ctx) {
      const rt = runtime(ctx); const slug = requireArg(ctx.args[0], 'SLUG', this.usage);
      const format = ctx.flags.format ?? 'pdf';
      if (!['pdf', 'html'].includes(format)) throw new KelvyronError('USAGE', '--format must be pdf or html');
      const rec = rt.deliverables.find(slug, intFlag(ctx.flags.version, 'version'));
      const r = await exportDeliverable({ paths: rt.paths, config: rt.config, rec, format, draft: ctx.flags.draft === true, env: ctx.env });
      const by = sessionLabel(ctx.env) ?? 'human';
      rt.deliverables.recordExport(rec.id, r, by);
      rt.audit.record('deliverable.exported', { id: rec.id, slug: rec.slug, version: rec.version, format: r.format, draft: r.draft, file: r.relative, sha256: r.sha256 }, by);
      return { data: r, text: `${r.fallback ? `${r.fallback}\n` : ''}${r.draft ? 'Working draft ' : ''}${r.format.toUpperCase()} written: ${r.file}` };
    },
  },
};
