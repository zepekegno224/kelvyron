// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Claude Code Agent Execution Provider (the `claude` CLI, not the Anthropic API provider).
// Non-interactive missions run `claude -p --output-format stream-json --verbose`; events are parsed
// live. KELVYRON's PreToolUse guard hook is injected through --settings, so protected operations
// attempted by the agent are checked by the same Execution Guard. Authentication is whatever the CLI
// already uses (claude.ai login, API key, or a cloud provider); KELVYRON never needs a key for it.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { DEFAULT_EGRESS } from '../../security/egress-proxy.mjs';
import { appendFileSync } from 'node:fs';
import { AgentProvider, detectCommand, runProcess, missionPrompt, readText, missionFiles, runQuick, agentEnv, classifyFromText, errorInfo, unsupported } from './base.mjs';
import { redactString } from '../../security/secret-redaction.mjs';
import { envPairs } from '../../core/util/env.mjs';
import { agentTuning, EFFORT_LEVELS, roleOf } from '../tuning.mjs';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'integrations', 'claude-code', 'hooks', 'pretooluse-guard.mjs');
// Modes that skip Claude Code's own permission checks. Refused unless the global security config
// sets security.allowAgentPermissionBypass (never from project config).
export const CLAUDE_BYPASS_MODES = new Set(['bypassPermissions']);

// Verification commands (campaign finding R-1). In the default acceptEdits mode Claude
// Code asks before any Bash command, and a non-interactive mission cannot answer, so an agent could
// not run the tests that prove its own work. Inside the KELVYRON sandbox only, a small explicit set
// of test runners and the project type check is pre-approved through --allowedTools (seen live: an
// agent could run `npm test` but not `npm run typecheck`, which KELVYRON ran on its work anyway), and
// so is reading its own change (git diff, git status: refused live with an option such as -U0). Trade-off: "Bash(node:*)" lets the agent
// run arbitrary JavaScript with node. That code runs with the agent's own rights inside the sandbox
// (private home and /tmp, read-only .git and .kelvyron, no network except the egress proxy), and
// the KELVYRON PreToolUse guard hook still classifies every Bash command before Claude Code's
// permission check, so the enforcement layers are unchanged; only Claude Code's own prompt is skipped
// for these commands. Without the sandbox (or for read-only missions) nothing is pre-approved.
// Configurable with providers.agents["claude-code"].verificationTools ([] disables it). Entries
// outside VERIFICATION_TOOL_PATTERN are ignored and reported, never passed.
export const DEFAULT_VERIFICATION_TOOLS = Object.freeze(['Bash(node --test:*)', 'Bash(node:*)', 'Bash(npm test:*)', 'Bash(npm run test:*)', 'Bash(npx vitest:*)', 'Bash(npx jest:*)', 'Bash(pnpm test:*)', 'Bash(yarn test:*)', 'Bash(npm run typecheck:*)', 'Bash(npm run type-check:*)', 'Bash(git diff:*)', 'Bash(git status:*)']);
export const VERIFICATION_TOOL_PATTERN = /^Bash\((node|node --test|npm test|npm run test(:[\w-]+)?|npm run (typecheck|type-check)|npx (vitest|jest|mocha|tsc)|pnpm test|yarn test|pytest|python3? -m pytest|go test|cargo test|git (diff|status))(:\*)?\)$/;
export function verificationTools(config = {}) {
  const list = Array.isArray(config.verificationTools) ? config.verificationTools : DEFAULT_VERIFICATION_TOOLS;
  const allowed = []; const rejected = [];
  for (const t of list) (typeof t === 'string' && VERIFICATION_TOOL_PATTERN.test(t) ? allowed : rejected).push(String(t).slice(0, 80));
  return { allowed: [...new Set(allowed)], rejected };
}

// Normalizes one stream-json line into a KELVYRON event (or null for noise).
export function normalizeClaudeEvent(e) {
  if (!e || typeof e !== 'object') return null;
  if (e.type === 'system' && e.subtype === 'init') return { type: 'session.started', sessionId: e.session_id, model: e.model, permissionMode: e.permissionMode, version: e.claude_code_version, authSource: e.apiKeySource ?? null };
  if (e.type === 'assistant') {
    const out = [];
    for (const c of e.message?.content ?? []) {
      if (c.type === 'text' && c.text) out.push({ type: 'message', text: c.text.slice(0, 2000) });
      if (c.type === 'tool_use') out.push({ type: 'tool.started', tool: c.name, id: c.id, input: summarizeInput(c.name, c.input) });
    }
    return out.length ? out : null;
  }
  if (e.type === 'user') {
    const out = [];
    for (const c of e.message?.content ?? []) if (c.type === 'tool_result') out.push({ type: 'tool.completed', id: c.tool_use_id, isError: Boolean(c.is_error) });
    return out.length ? out : null;
  }
  if (e.type === 'rate_limit_event') return { type: 'rate_limit', status: e.rate_limit_info?.status ?? null, resetsAt: e.rate_limit_info?.resetsAt ?? null };
  if (e.type === 'result') {
    return { type: 'result', isError: Boolean(e.is_error), subtype: e.subtype, sessionId: e.session_id, numTurns: e.num_turns ?? null, durationMs: e.duration_ms ?? null,
      permissionDenials: (e.permission_denials ?? []).length, apiErrorStatus: e.api_error_status ?? null };
  }
  return null;
}

function summarizeInput(tool, input = {}) {
  if (tool === 'Bash') return { command: String(input.command ?? '').slice(0, 300) };
  if (input.file_path) return { file: input.file_path };
  return {};
}

export class ClaudeCodeProvider extends AgentProvider {
  constructor(opts) { super({ id: 'claude-code', ...opts }); }
  command() { return this.config.command ?? 'claude'; }
  detect() { return detectCommand(this.command(), ['--version'], { prefixArgs: this.prefixArgs(), env: this.env }); }

  // `claude auth status --json`. Only non-identifying fields are kept (no email, organization or ids).
  authStatus() {
    const r = runQuick(this.command(), [...this.prefixArgs(), 'auth', 'status', '--json'], { env: agentEnv(this.env, { missionId: 'auth-check', projectRoot: process.cwd() }) });
    let j = null; try { j = JSON.parse(r.stdout); } catch { /* not json */ }
    if (j && typeof j.loggedIn === 'boolean') {
      return { authenticated: j.loggedIn, method: j.authMethod ?? null, apiProvider: j.apiProvider ?? null, subscription: j.subscriptionType ?? null, detail: j.loggedIn ? `logged in (${j.authMethod ?? 'unknown method'})` : 'not logged in: run "claude auth login"' };
    }
    if (this.env.ANTHROPIC_API_KEY) return { authenticated: null, method: 'api-key-env', detail: 'ANTHROPIC_API_KEY is set; CLI login status could not be read' };
    return { authenticated: null, method: null, detail: `authentication status unavailable (${r.error ?? `exit ${r.status}`})` };
  }

  capabilities() {
    return {
      nonInteractiveExecution: { supported: true, via: 'claude -p (stdin prompt)' },
      interactiveExecution: { supported: true, via: 'claude "<prompt>" in a terminal (human driven)' },
      structuredEvents: { supported: true, via: 'stream-json events, parsed live' },
      structuredResult: { supported: true, via: 'result event + KELVYRON_RESULT block' },
      sessionTracking: { supported: true, via: 'session_id' },
      sessionContinuation: this.config.sessionPersistence === false ? unsupported('sessionPersistence is false in config') : { supported: true, via: 'claude -p --resume <session_id>' },
      cancellation: { supported: true, via: 'signal to the process group' },
      usageReporting: { supported: true, via: 'result.usage tokens' },
      costReporting: { supported: true, via: 'result.total_cost_usd (as reported by the CLI; on a subscription it is an estimate, not a charge)' },
      nativePermissions: { supported: true, via: `--permission-mode ${this.config.permissionMode ?? 'acceptEdits'}` },
      kelvyronGuardHook: { supported: true, via: 'PreToolUse hook injected with --settings' },
      readOnlyMode: { supported: true, via: '--permission-mode plan' },
      worktreeIsolation: { supported: true, via: 'runs in the mission working directory (KELVYRON creates the git worktree)' },
      authDetection: { supported: true, via: 'claude auth status --json' },
      sdk: unsupported('the Claude Agent SDK package is not installed or bundled; KELVYRON uses the CLI stream-json protocol, which the SDK also wraps'),
    };
  }

  // Claude Code in the sandbox: a private CLAUDE_CONFIG_DIR (no user hooks, settings, agents,
  // commands, plugins, transcripts), only the short-lived OAuth access token from the host login
  // (never the refresh token), or ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN when set on the host.
  isolationProfile(hostEnv = this.env) {
    const configDir = hostEnv.CLAUDE_CONFIG_DIR || join(hostEnv.HOME || homedir(), '.claude');
    return {
      egress: DEFAULT_EGRESS['claude-code'],
      env: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL'],
      sessionState: ['.claude/projects'],
      homeEnv: { CLAUDE_CONFIG_DIR: '.claude' },
      setEnv: { DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' },
      credentials: [{ kind: 'json-field-env', label: 'Claude Code OAuth access token', file: join(configDir, '.credentials.json'), field: ['claudeAiOauth', 'accessToken'], expiresField: ['claudeAiOauth', 'expiresAt'], env: 'CLAUDE_CODE_OAUTH_TOKEN', skipIfEnv: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'], optional: true }],
    };
  }

  settings(projectRoot) {
    return JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: `node ${JSON.stringify(HOOK).slice(1, -1)}`, timeout: 30 }] }] }, env: envPairs({ PROJECT_ROOT: projectRoot }) });
  }

  permissionMode(readOnly) {
    if (readOnly) return 'plan';
    return this.config.permissionMode ?? 'acceptEdits';
  }

  // Model and effort by task complexity (runtime/adapters/tuning.mjs): --model and --effort.
  tuningSupport() { return { models: true, efforts: EFFORT_LEVELS['claude-code'] }; }
  tuning(mission) { return agentTuning(this.config, mission?.complexity, { id: this.id, role: roleOf(mission) }); }

  args(mission, { projectRoot, cwd, resumeSessionId, readOnly, sandboxed = false }) {
    const args = [...this.prefixArgs(), '-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', this.permissionMode(readOnly), '--settings', this.settings(projectRoot ?? cwd)];
    // Pre-approved verification commands: only inside the KELVYRON sandbox, never read-only.
    if (sandboxed && !readOnly) { const { allowed } = verificationTools(this.config); if (allowed.length) args.push('--allowedTools', allowed.join(',')); }
    if (this.config.sessionPersistence === false) args.push('--no-session-persistence');
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    const { model, effort } = this.tuning(mission);
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (this.config.maxBudgetUsd) args.push('--max-budget-usd', String(this.config.maxBudgetUsd));
    return args;
  }

  interactiveCommand(mission, { projectRoot, cwd } = {}) {
    return { command: this.command(), args: [...this.prefixArgs(), '--permission-mode', this.permissionMode(false), '--settings', this.settings(projectRoot ?? cwd), missionPrompt(mission)], cwd };
  }

  async execute(mission, { dir, cwd, projectRoot, signal, timeoutMs, extension, onSpawn, onEvent, resumeSessionId, readOnly, sandbox }) {
    const f = missionFiles(dir);
    let resultEvent = null; let sessionId = null; let lastText = ''; let count = 0;
    const onLine = (line) => {
      let e; try { e = JSON.parse(line); } catch { return; }
      if (e.session_id && !sessionId) sessionId = e.session_id;
      if (e.type === 'result') resultEvent = e;
      if (e.type === 'assistant') for (const c of e.message?.content ?? []) if (c.type === 'text') lastText = c.text;
      const norm = normalizeClaudeEvent(e);
      for (const ev of [norm].flat().filter(Boolean)) {
        count++;
        const safe = JSON.parse(redactString(JSON.stringify({ at: new Date().toISOString(), provider: this.id, ...ev })));
        appendFileSync(f.events, `${JSON.stringify(safe)}\n`, { mode: 0o600 });
        onEvent?.(safe);
      }
    };
    const run = await runProcess({ command: this.command(), args: this.args(mission, { projectRoot, cwd, resumeSessionId, readOnly, sandboxed: Boolean(sandbox) }), cwd, env: agentEnv(this.env, { missionId: mission.id, projectRoot: projectRoot ?? cwd }), outFile: f.out, errFile: f.err, timeoutMs, extension, onSpawn, stdin: missionPrompt(mission), onLine, signal, sandbox });
    const stderr = readText(f.err);
    const text = redactString(resultEvent?.result ?? lastText ?? '');
    const u = resultEvent?.usage;
    const agentError = resultEvent?.is_error ? (resultEvent.subtype === 'success' ? (resultEvent.result ?? 'agent reported error') : resultEvent.subtype) : null;
    const raw = {
      exitCode: run.exitCode, signal: run.signal ?? null, timedOut: run.timedOut, cancelled: run.cancelled, sleptMs: run.sleptMs, error: run.error ?? agentError ?? (resultEvent || run.timedOut || run.cancelled ? null : 'no result event in stream'),
      text, sessionId: resultEvent?.session_id ?? sessionId, events: count,
      usage: u ? { inputTokens: u.input_tokens ?? null, outputTokens: u.output_tokens ?? null, cacheReadTokens: u.cache_read_input_tokens ?? null, cacheWriteTokens: u.cache_creation_input_tokens ?? null, reported: true, costUsdReportedByProvider: resultEvent.total_cost_usd ?? null, numTurns: resultEvent.num_turns ?? null } : { reported: false },
      permissionDenials: resultEvent?.permission_denials?.length ?? 0,
      stderrTail: stderr.slice(-2000),
    };
    raw.errorInfo = this.classifyError({ ...raw, stderr, apiErrorStatus: resultEvent?.api_error_status });
    return raw;
  }

  classifyError(raw) {
    if (!raw.error && raw.exitCode === 0 && !raw.timedOut && !raw.cancelled) return null;
    if (raw.error === 'error_max_budget_usd' || /budget/i.test(String(raw.error))) return errorInfo('BUDGET', raw.error);
    if (raw.apiErrorStatus === 401 || raw.apiErrorStatus === 403) return errorInfo('AUTH', `API status ${raw.apiErrorStatus}`);
    if (raw.apiErrorStatus === 429) return errorInfo('RATE_LIMIT', 'API status 429');
    if (raw.apiErrorStatus >= 500) return errorInfo('PROVIDER_ERROR', `API status ${raw.apiErrorStatus}`);
    if (raw.error === 'no result event in stream' && raw.exitCode === 0) return errorInfo('INVALID_OUTPUT', raw.error);
    return errorInfo(classifyFromText({ ...raw, stderr: raw.stderr ?? raw.stderrTail }) ?? 'UNKNOWN', raw.error);
  }
}
