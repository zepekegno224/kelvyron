// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Agent Execution Provider contract, shared by Claude Code, Codex and configured command agents.
// Providers launch an external agent to carry out a mission and report what happened. They never
// decide success: KELVYRON validates the result independently. Capabilities are declared
// explicitly; an unsupported capability is reported as unsupported, never simulated.
//
// Contract (all providers):
//   detect()                      -> { available, version, detail }
//   authStatus()                  -> { authenticated: true|false|null, method, detail }   (no secrets, no identity)
//   capabilities()                -> CAPABILITY_KEYS, each { supported: boolean, ...details }
//   execute(mission, opts)        -> RawOutcome (see below)
//       opts: { dir, cwd, projectRoot, signal, timeoutMs, onSpawn, onEvent, resumeSessionId, readOnly }
//   interactiveCommand(mission)   -> { command, args, cwd } for a human-driven terminal session
//   classifyError(raw)            -> { class, retryable, detail }
// RawOutcome: { exitCode, signal, timedOut, cancelled, error, errorClass, text, sessionId, usage,
//               events: count, stderrTail }
import { envName, envPairs, envValue } from '../../core/util/env.mjs';
import { readUntrustedText } from '../../core/util/fs.mjs';
import { homedir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync, readdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { redactString } from '../../security/secret-redaction.mjs';
import { terminalText } from '../../core/util/terminal.mjs';
import { writingRules } from '../../core/util/writing.mjs';

export const RESULT_BEGIN = 'KELVYRON_RESULT_BEGIN';
export const RESULT_END = 'KELVYRON_RESULT_END';

export const CAPABILITY_KEYS = [
  'nonInteractiveExecution', 'interactiveExecution', 'structuredEvents', 'structuredResult', 'sessionTracking',
  'sessionContinuation', 'cancellation', 'usageReporting', 'costReporting', 'nativePermissions', 'kelvyronGuardHook',
  'readOnlyMode', 'worktreeIsolation', 'authDetection', 'sdk',
];
// What an independent review looks for beyond "the code does what the plan says" (seen live: a plan
// rounded to 12 significant digits, the code followed it, and the average shown was below the minimum;
// told only to try limit values, the reviewer tried them on an inner function, before the rounding).
export const REVIEW_RULES = `- Do not stop at checking that the code follows the plan. Try limit values: empty, zero, negative, very large and very small numbers, many digits, unusual text, missing or malformed input.
- Try them on the result the person gets: run the real command (or call the outermost function) and read what it prints or returns. Calling an inner function is not enough: formatting, rounding and units are applied after it. You cannot create files, but you can give the input through a pipe: \`printf '...' | <command> /dev/stdin\`. Without a way to run it, follow the value by hand up to the final text.
- For each result obtained, check that its parts agree with each other and with the input: an exact input comes back exact, an average is between the minimum and the maximum, parts add up to the total, a unit stays in its range.
- Question the decisions of the plan. Take one by one those that lose or change information (rounding, truncation, default value, limit, ignored case). For each, choose an ordinary input that shows the loss, run it, and compare the result with the exact one. A decision that gives a wrong or misleading result is a finding, even when the code applies it exactly and its tests pass: name the decision, the input, the result obtained and the result expected.
- You run read-only: you cannot create a file or a temporary directory, start a server or use a browser, so do not spend time trying. Rely on the code, on the TESTS RUN BY KELVYRON and on commands that write nothing.
- Do not stop at the first problem: read every value of each result, and report each cause separately.
- Report only problems you can show with an input and its result, or with the code itself; do not invent any. Say in the summary, for each decision you questioned, the input you tried and the result it gave.`;
// Seen live: a reviewer of 8 criteria answered with 12 rephrased entries (those of earlier tasks
// among them), none of which could be matched, and a good run stopped on "not assessed".
export const REVIEW_CRITERIA_RULE = '- In the result block, "criteria" holds exactly one entry for each of the ACCEPTANCE CRITERIA listed below, in the same order: its number in "n" and its text copied word for word, neither reworded, translated, merged nor split. Never add another entry: anything else you assessed goes in the evidence of the criterion it belongs to, or in "findings". "met" is true when you checked the criterion and it holds, false when you checked it and it does not hold, and null when you could not check it (say in "evidence" what prevented it): never true or false for what you did not check.';
// Seen live: a task was asked to copy the outputs and checksums of its checks into its report. The
// result block had no field for that text: it was lost, the criterion passed on "copied", and the
// review that depended on it got nothing.
export const REPORT_RULE = '- Nothing you write outside the result block is kept. When the objective or a criterion asks you to write something down (the output of a command, a list, a table, values), add "report": "<that text, in Markdown>" to the result block: the person and the tasks that depend on this one read it there. Never say that something is written down when it is not in the block. Otherwise leave "report" out.';
export const unsupported = (reason) => ({ supported: false, reason });

export const ERROR_CLASSES = ['NOT_INSTALLED', 'AUTH', 'RATE_LIMIT', 'BUDGET', 'TIMEOUT', 'NETWORK', 'CANCELLED', 'PERMISSION_DENIED', 'INVALID_OUTPUT', 'AGENT_ERROR', 'PROVIDER_ERROR', 'UNKNOWN'];
// Only provider-side transient failures are retryable. Agent errors may have changed files already.
const RETRYABLE = new Set(['RATE_LIMIT', 'PROVIDER_ERROR', 'NETWORK']);

// Result block of a read-only analysis mission: the same structured output the AI
// provider path requires (core/orchestrator/work-schema.mjs WORK_SCHEMA), validated the same way.
export const ANALYSIS_RESULT_TEMPLATE = '{"summary": "one paragraph", "content": "the deliverable in Markdown", "findings": [{"statement": "...", "level": "ASSUMPTION", "sourceId": "only when a SOURCES entry supports it", "confidence": "low|medium|high", "limitations": "..."}], "assumptions": ["..."], "recommendations": ["..."], "openQuestions": ["..."], "researchPlan": ["..."], "criteria": [{"criterion": "<criterion text>", "met": true, "evidence": "which section of content shows it"}]}';
const MUST_FIX_RESULT_TEMPLATE = ANALYSIS_RESULT_TEMPLATE.replace('"criteria":', '"mustFix": ["what has to change before the work is used; empty when nothing"], "criteria":');

// A breakdown answers with the same fields plus the task list (seen live: without it in the template,
// an agent wrote the tasks only as Markdown in content and the breakdown failed).
export const BREAKDOWN_RESULT_TEMPLATE = ANALYSIS_RESULT_TEMPLATE.replace(/\}$/, ', "tasks": [{"key": "lowercase-hyphenated-id", "title": "...", "type": "implementation", "objective": "...", "acceptanceCriteria": ["..."], "dependsOn": ["keys"], "files": ["relative paths, implementation tasks only"]}]}');
export const PLANNING_RESULT_TEMPLATE = ANALYSIS_RESULT_TEMPLATE.replace(/\}$/, ', "technologies": [{"name": "...", "purpose": "what it is used for", "reason": "why this one", "alternatives": ["options set aside"]}]}');

export function missionPrompt(mission) {
  const review = mission.kind === 'review';
  const analysis = mission.kind === 'analysis';
  // A judgement: the autonomy critic (or the author revising a plan) run as a read-only mission when
  // no AI provider has an API key. The caller gives its instructions and the JSON it expects.
  const judgement = mission.kind === 'judgement';
  return [
    'You are executing a mission dispatched by KELVYRON. KELVYRON enforces governance; follow these rules:',
    '- Work only within the stated scope and working directory.',
    '- Do NOT commit, push, merge, rebase, delete files, run migrations, deploy or contact external services. These require human approval through KELVYRON and are blocked.',
    '- Do not read secret files (.env, keys, credentials).',
    '- Report honestly. Never claim a test passed unless you ran it.',
    ...writingRules(mission.language).split('\n').map((r) => `- ${r}`),
    review ? '- This is an independent REVIEW. Do not modify any file. Inspect the work and report findings. When the context holds TESTS RUN BY KELVYRON BEFORE THIS REVIEW, use those results and say they were run by KELVYRON; list in testsRun only what you ran yourself.' : '',
    review ? REVIEW_RULES : '',
    review ? REVIEW_CRITERIA_RULE : '',
    !analysis && !judgement ? REPORT_RULE : '',
    review && mission.refused?.length ? `YOUR PREVIOUS ANSWER WAS REFUSED BY KELVYRON: ${mission.refused.join('; ')}\nReview again, and follow the rule on "criteria" above and the result format below exactly.` : '',
    analysis ? '- This is a read-only ANALYSIS. Do not modify, create or delete any file and do not run commands that change anything. Read what you need and write the deliverable in the result block only.' : '',
    analysis && mission.evidenceRules ? mission.evidenceRules : '',
    judgement ? '- This is a read-only JUDGEMENT. Do not modify, create or delete any file and do not run commands that change anything. Read what you need and answer in the result block only.' : '',
    judgement && mission.instructions ? `INSTRUCTIONS: ${mission.instructions}` : '',
    !review && !analysis && !judgement ? '- If you cannot go on without a decision only the person can make (a choice between options, a missing fact), do not guess: stop, report the work done so far, and add "question": "<one plain-text question>" to the result block. The person\'s answer resumes this session.' : '',
    !review && !analysis && !judgement && mission.files?.length ? '- When the answer you hope for needs you to change a file outside FILES IN SCOPE, also add "filesNeeded": ["relative path"] with your question: the person can then allow those files with the answer. An answer alone does not allow them.' : '',
    analysis ? (mission.researchAvailable ? '- SOURCES are provided in the context as sourceId entries. Only those may be cited.' : '- No research sources are available. You MUST NOT use VERIFIED_FACT or SOURCE_SUPPORTED_FINDING. Provide a researchPlan describing what must be researched and how.') : '',
    analysis && mission.taskType ? `TASK TYPE: ${mission.taskType}` : '',
    analysis && mission.refused?.length ? `YOUR PREVIOUS ANSWER WAS REFUSED BY KELVYRON: ${mission.refused.join('; ')}\nDo the work again and correct this: the result block must follow the format below exactly.` : '',
    '',
    `MISSION ID: ${mission.id}`,
    `TASK: ${mission.title}`,
    judgement ? `REQUEST:\n${mission.objective}` : `OBJECTIVE: ${mission.objective}`,
    mission.description ? `DETAILS: ${mission.description}` : '',
    mission.scope ? `SCOPE: ${mission.scope}` : '',
    `ACCEPTANCE CRITERIA:\n${mission.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
    mission.files?.length ? `FILES IN SCOPE: ${mission.files.join(', ')}\nChange only these files: any other file created or left in the project fails the scope check.` : '',
    mission.scratch ? `SCRATCH DIRECTORY: ${mission.scratch}/ in the working directory. Use it for anything temporary (trying a command, sample data, a scratch copy); write nowhere else outside the files in scope (other paths are refused). It is not checked and is deleted when the mission ends, so nothing you need to keep goes there. To run a sequence of commands (with environment variables, several steps, the outputs and exit codes), write a Node script there and run it with node (for example node ${mission.scratch}/try.mjs, child_process.spawnSync with its env option): shell scripts, bash -c, env and sh may need an approval a mission cannot get. Create and change files with your file tools, one by one, scripts of the scratch directory included, never with a shell command that carries their text (cat with <<, echo, sed -i): such a command is often refused.` : '',
    mission.context ? `CONTEXT:\n${mission.context}` : '',
    '',
    `When finished, print exactly one block with this format as the last thing in your answer:`,
    RESULT_BEGIN,
    judgement ? (mission.resultTemplate ?? '{}') : analysis ? (mission.taskType === 'breakdown' ? BREAKDOWN_RESULT_TEMPLATE : mission.taskType === 'planning' ? PLANNING_RESULT_TEMPLATE : mission.asksMustFix ? MUST_FIX_RESULT_TEMPLATE : ANALYSIS_RESULT_TEMPLATE) : review
      ? '{"summary": "what you reviewed", "verdict": "APPROVE or REQUEST_CHANGES", "criteria": [{"n": 1, "criterion": "<criterion text>", "met": true, "evidence": "what you checked"}], "findings": [{"severity": "high|medium|low", "file": "path", "issue": "...", "recommendation": "..."}], "filesChanged": [], "testsRun": [{"command": "...", "exitCode": 0}], "limitations": ["..."]}'
      : '{"summary": "what you did", "criteria": [{"criterion": "<criterion text>", "met": true, "evidence": "how you verified it"}], "filesChanged": ["path"], "testsRun": [{"command": "...", "exitCode": 0}], "limitations": ["..."]}',
    RESULT_END,
  ].filter(Boolean).join('\n');
}

// Why parseResultBlock gave nothing: no block at all, or a block that is not valid JSON (seen live: one
// bracket left open was reported as "no result block", which the agent had written).
export const NO_RESULT = 'no result block';
export const UNREADABLE_RESULT = 'unreadable result block (not valid JSON)';
export function missingResultReason(text) {
  const i = typeof text === 'string' ? text.lastIndexOf(RESULT_BEGIN) : -1;
  return i >= 0 && text.lastIndexOf(RESULT_END) > i ? UNREADABLE_RESULT : NO_RESULT;
}
export const isResultFormatFailure = (why) => why === NO_RESULT || why === UNREADABLE_RESULT;

export function parseResultBlock(text) {
  if (typeof text !== 'string') return null;
  const i = text.lastIndexOf(RESULT_BEGIN);
  const j = text.lastIndexOf(RESULT_END);
  if (i < 0 || j < i) return null;
  // Only a fence around the whole block is removed: a fence inside a JSON string is the agent's
  // Markdown (a code block in a note) and stays (seen live: every code block of a note was lost).
  const body = text.slice(i + RESULT_BEGIN.length, j).trim().replace(/^```(?:json)?[ \t]*\n?/, '').replace(/\n?```$/, '').trim();
  try { return JSON.parse(body); } catch { /* below */ }
  // Seen live: an agent left a raw line break inside a JSON string. Control characters inside a
  // string are escaped and the block is read again; nothing else is repaired.
  try { return JSON.parse(escapeRawControls(body)); } catch { return null; }
}

function escapeRawControls(json) {
  let out = ''; let inString = false; let escaped = false;
  for (const c of json) {
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      else if (c < ' ') { out += c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`; continue; }
    } else if (c === '"') inString = true;
    out += c;
  }
  return out;
}

// Runs a short command (version, auth status). Never uses a shell.
export function runQuick(command, args, { env, timeoutMs = 10000, cwd } = {}) {
  // TRUSTED_KELVYRON_EXECUTION: an installed CLI, fixed arguments, run from the home directory so
  // no workspace configuration is read.
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: timeoutMs, env, cwd: cwd ?? homedir(), shell: false });
  return { ok: !r.error && r.status === 0, status: r.status, error: r.error?.code ?? null, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export function detectCommand(command, versionArgs = ['--version'], { prefixArgs = [], env } = {}) {
  const r = runQuick(command, [...prefixArgs, ...versionArgs], { env });
  if (!r.ok) return { available: false, detail: r.error === 'ENOENT' ? `${command} not found` : (r.error ?? `exit ${r.status}`) };
  return { available: true, version: (r.stdout || r.stderr).trim().split('\n')[0] };
}

// Environment for agent subprocesses: the user's environment (so existing CLI logins work), minus
// markers of the calling agent session, plus the mission markers the guard hook relies on.
export function agentEnv(env, { missionId, projectRoot }) {
  const out = { ...env };
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED']) delete out[k];
  return Object.assign(out, envPairs({ PROJECT_ROOT: projectRoot, MISSION_ID: missionId, AGENT_SESSION: '1' }));
}

// Processes of one mission, found by the KELVYRON_MISSION_ID entry of their environment (Linux
// /proc). A signal sent while bubblewrap is still setting up its namespaces kills bwrap but can leave
// the process inside running, in its own session and PID namespace, out of reach of the process
// group: it is found here. Only processes of this user whose environment names exactly this mission
// are signalled; unreadable entries (other users) are skipped.
const MISSION_RE = /^msn-[A-Za-z0-9-]{1,80}$/;
export function missionProcesses(missionId) {
  if (process.platform !== 'linux' || !MISSION_RE.test(String(missionId ?? ''))) return [];
  const entries = [`${envName('MISSION_ID')}=${missionId}`];
  const out = [];
  let dirs = [];
  try { dirs = readdirSync('/proc'); } catch { return []; }
  for (const d of dirs) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    let env;
    try { env = readFileSync(`/proc/${d}/environ`, 'latin1'); } catch { continue; }
    const vars = env.split('\0');
    if (entries.some((e) => vars.includes(e))) out.push(Number(d));
  }
  return out;
}
export function signalMission(missionId, sig) {
  let n = 0;
  for (const pid of missionProcesses(missionId)) { try { process.kill(pid, sig); n++; } catch { /* gone or not ours */ } }
  return n;
}

// A gap this long between two ticks is time the computer slept or the process was stopped.
const SLEEP_GAP_MS = 30000;

// The time limit of an agent counts the time it could work. A tick that comes much later than it
// was set means the computer slept: that gap is not counted (seen live: a task cut one second after
// a 3 hour sleep, after 14 seconds of work). At the limit, an agent that wrote something lately is
// still working (seen live: a check of everything cut at 10 minutes in the middle of its 46th tool
// call): it goes on while it writes, up to `extension` times the limit.
export function awakeLimit({ timeoutMs, extension = 1, clock = Date.now }) {
  const tickMs = Math.max(20, Math.min(5000, Math.floor(timeoutMs / 20)));
  const idleMs = Math.min(180000, Math.floor(timeoutMs / 4));
  let last = clock(); let worked = 0; let heard = 0; let slept = 0;
  const count = () => {
    const now = clock(); const gap = Math.max(0, now - last); const kept = Math.min(gap, 2 * tickMs);
    last = now; worked += kept;
    if (gap - kept >= SLEEP_GAP_MS) slept += gap - kept;
  };
  return {
    tickMs,
    output() { count(); heard = worked; },
    expired() { count(); return worked >= timeoutMs * extension || (worked >= timeoutMs && worked - heard > idleMs); },
    get sleptMs() { return slept; },
  };
}

// Runs a provider process. Output streams to files (0600) and, line by line, to onLine for live
// event parsing. The child gets its own process group so cancellation and timeouts stop every
// process the agent started, not only the CLI.
// When `sandbox` is given (agent missions), the command is launched through it: see
// runtime/security/agent-sandbox.mjs. The provider never chooses whether it is sandboxed.
export function runProcess({ command, args, cwd, env, outFile, errFile, timeoutMs, extension, onSpawn, stdin, onLine, signal, sandbox }) {
  const missionId = envValue(env, 'MISSION_ID') ?? null;
  if (sandbox) ({ command, args, env } = sandbox.wrap({ command, args, cwd, env }));
  return new Promise((resolve) => {
    let child;
    try { child = spawn(command, args, { cwd, env, stdio: [stdin != null ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', shell: false }); } catch (e) { resolve({ exitCode: null, error: e.code ?? e.message, timedOut: false }); return; }
    let closed = false;
    const signalAll = (sig) => {
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, sig); else child.kill(sig); } catch { try { child.kill(sig); } catch { /* gone */ } }
      if (missionId) signalMission(missionId, sig);
    };
    // SIGTERM first; while the output is still open (something of the mission survived), SIGKILL
    // the group and every process of the mission, again a little later for a process still being
    // created when the first sweep ran.
    let escalated = false;
    const killTree = (sig = 'SIGTERM') => {
      signalAll(sig);
      if (sig === 'SIGKILL' || escalated) return;
      escalated = true;
      for (const ms of [2000, 5000, 8000]) setTimeout(() => { if (!closed) signalAll('SIGKILL'); }, ms).unref();
    };
    child.killTree = killTree;
    onSpawn?.(child);
    const out = createWriteStream(outFile, { mode: 0o600 }); const err = createWriteStream(errFile, { mode: 0o600 });
    child.stdout.pipe(out); child.stderr.pipe(err);
    if (onLine) {
      let buf = '';
      child.stdout.on('data', (d) => {
        buf += d.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) { try { onLine(line); } catch { /* a bad event never stops the run */ } } }
      });
      child.stdout.on('end', () => { if (buf.trim()) { try { onLine(buf); } catch { /* ignore */ } } });
    }
    if (stdin != null) { child.stdin.on('error', () => {}); child.stdin.write(stdin); child.stdin.end(); }
    let timedOut = false; let cancelled = false;
    const stop = () => killTree('SIGTERM');
    const limit = awakeLimit({ timeoutMs, extension });
    child.stdout.on('data', () => limit.output());
    const timer = setInterval(() => { if (limit.expired()) { clearInterval(timer); timedOut = true; stop(); } }, limit.tickMs);
    const onAbort = () => { cancelled = true; stop(); };
    signal?.addEventListener?.('abort', onAbort, { once: true });
    child.on('error', (e) => { clearInterval(timer); resolve({ exitCode: null, error: e.code ?? e.message, timedOut, cancelled, sleptMs: limit.sleptMs }); });
    child.on('close', (code, sig) => {
      closed = true;
      limit.expired(); // counts a sleep that ended just before the process did
      clearInterval(timer); signal?.removeEventListener?.('abort', onAbort);
      Promise.all([new Promise((r) => out.end(r)), new Promise((r) => err.end(r))]).then(() => resolve({ exitCode: code, signal: sig, timedOut, cancelled, sleptMs: limit.sleptMs }));
    });
  });
}

const NETWORK_ERROR = /econnreset|econnrefused|enotfound|eai_again|etimedout|ehostunreach|enetunreach|err_proxy_tunnel|couldn't connect through your proxy|connection (dropped|reset|refused|error|lost|closed)|network (error|is unreachable)|fetch failed|socket hang up|stream disconnected|could not resolve/i;
export function classifyFromText({ exitCode, error, timedOut, cancelled, stderr = '', text = '' }) {
  const s = `${error ?? ''}\n${stderr}\n${text}`.toLowerCase();
  if (cancelled) return 'CANCELLED';
  if (timedOut) return 'TIMEOUT';
  if (error === 'ENOENT') return 'NOT_INSTALLED';
  if (/not logged in|please (run )?.*login|unauthori[sz]ed|authentication|invalid api key|401\b|oauth token/.test(s)) return 'AUTH';
  if (/rate limit|429\b|too many requests|usage limit|quota/.test(s)) return 'RATE_LIMIT';
  if (/budget|max.?budget|spend limit/.test(s)) return 'BUDGET';
  if (/permission denied|not permitted|blocked by|denied by/.test(s)) return 'PERMISSION_DENIED';
  // The connection, not the provider: read from the error itself, not from what the agent wrote.
  if (NETWORK_ERROR.test(`${error ?? ''}\n${stderr}`)) return 'NETWORK';
  if (/overloaded|5\d\d\b|service unavailable/.test(s)) return 'PROVIDER_ERROR';
  if (exitCode !== 0 && exitCode != null) return 'AGENT_ERROR';
  return error ? 'UNKNOWN' : null;
}
// Why an agent process stopped with an error before giving its result, in one line from the end of its
// error output (already redacted): the line that names the error, else the last one. null when it
// ended normally, timed out or was cancelled.
const ERROR_LINE = /^(?:uncaught )?(?:[\w.]*(?:error|exception)(?: \[\w+\])?|fatal(?: error)?|panic(?:ked)?)\s*:/i;
export function earlyStopReason({ exitCode, signal, timedOut, cancelled, stderrTail = '' }) {
  if (timedOut || cancelled || exitCode === 0 || (exitCode == null && !signal)) return null;
  const how = exitCode == null ? `was stopped by ${signal}` : `stopped with exit code ${exitCode}`;
  const lines = terminalText(stderrTail.replace(/\x1b\[[0-9;]*m/g, '')).split('\n').map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => ERROR_LINE.test(l)) ?? lines.at(-1);
  return `the agent ${how} before giving its result${line ? `: ${line.slice(0, 300)}` : ' (it wrote no error message)'}`;
}
export const errorInfo = (cls, detail) => (cls ? { class: cls, retryable: RETRYABLE.has(cls), detail: detail ?? null } : null);

export class AgentProvider {
  constructor({ id, config = {}, env = process.env }) { this.id = id; this.config = config; this.env = env; this.version = '2.0.0'; }
  get kind() { return 'agent'; }
  // A configured command may be an interpreter plus a script (prefixArgs), as in the test fixtures.
  command() { return this.config.command; }
  prefixArgs() { return this.config.commandArgs ?? []; }
  detect() { return { available: false, detail: 'not implemented' }; }
  authStatus() { return { authenticated: null, method: null, detail: 'authentication status not reported by this provider' }; }
  capabilities() { return Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, unsupported('not declared')])); }
  supports(cap) { return this.capabilities()[cap]?.supported === true; }
  isConfigured() { return this.detect().available; }
  async health() {
    const d = this.detect();
    if (!d.available) return { status: 'UNAVAILABLE', detail: d.detail };
    const a = this.authStatus();
    if (a.authenticated === false) return { status: 'NOT_AUTHENTICATED', detail: a.detail, version: d.version };
    return { status: 'HEALTHY', detail: d.version, auth: a };
  }
  describe() { const d = this.detect(); return { id: this.id, kind: 'agent', version: this.version, available: d.available, detail: d.version ?? d.detail, capabilities: this.capabilities(), auth: d.available ? this.authStatus() : null }; }
  interactiveCommand() { return null; }
  // What the provider CLI needs inside the shared sandbox (runtime/security/provider-home.mjs):
  // egress destinations, environment variable names, config directories in the private home and
  // credentials. Unknown providers declare nothing: no network, no credentials.
  isolationProfile() { return {}; }
  classifyError(raw) { return errorInfo(classifyFromText(raw), raw.error); }
  async execute() { throw new Error(`${this.id} cannot execute missions`); }
}

// Exchange files are written by the sandboxed agent: never followed through a link, never blocking,
// bounded (audit A47-01).
export const readText = (f) => redactString(readUntrustedText(f));
export const missionFiles = (dir) => ({ out: join(dir, 'stdout.log'), err: join(dir, 'stderr.log'), last: join(dir, 'last-message.txt'), events: join(dir, 'events.jsonl') });
export const restrictFile = (f) => { try { chmodSync(f, 0o600); } catch { /* may not exist */ } };
