// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// OpenAI Codex CLI Agent Execution Provider (the `codex` CLI, not the OpenAI API provider).
// Non-interactive missions run `codex exec --json`; JSONL events are parsed live and the final
// message is captured with --output-last-message. Continuation uses `codex exec resume <thread_id>`.
// Codex has native hooks (hooks.json, PreToolUse and others), but KELVYRON does not inject them:
// Codex runs a hook only once its hash is recorded as trusted in config.toml (an internal,
// undocumented format) or with --dangerously-bypass-hook-trust, which would also run any project
// hook an agent wrote. Protection relies on the Codex sandbox inside the KELVYRON sandbox, the
// mission rules, git hooks, and KELVYRON's post-execution verification of observed changes.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { DEFAULT_EGRESS } from '../../security/egress-proxy.mjs';
import { AgentProvider, detectCommand, runProcess, missionPrompt, readText, missionFiles, runQuick, agentEnv, classifyFromText, errorInfo, unsupported } from './base.mjs';
import { redactString } from '../../security/secret-redaction.mjs';
import { agentTuning, EFFORT_LEVELS, MODEL_NAME, roleOf } from '../tuning.mjs';

export const CODEX_SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'];
// Refused unless the global security config sets security.allowAgentPermissionBypass.
export const CODEX_BYPASS_SANDBOXES = new Set(['danger-full-access']);

export function normalizeCodexEvent(e) {
  if (!e || typeof e !== 'object') return null;
  switch (e.type) {
    case 'thread.started': return { type: 'session.started', sessionId: e.thread_id };
    case 'turn.started': return { type: 'turn.started' };
    case 'turn.completed': return { type: 'usage', inputTokens: e.usage?.input_tokens ?? null, cachedInputTokens: e.usage?.cached_input_tokens ?? null, outputTokens: e.usage?.output_tokens ?? null, reasoningTokens: e.usage?.reasoning_output_tokens ?? null };
    case 'turn.failed': return { type: 'error', message: e.error?.message ?? 'turn failed' };
    case 'error': return { type: 'error', message: e.message ?? 'error' };
    case 'item.started': case 'item.updated': case 'item.completed': {
      const it = e.item ?? {}; const done = e.type === 'item.completed';
      if (it.type === 'agent_message') return done ? { type: 'message', text: String(it.text ?? '').slice(0, 2000) } : null;
      if (it.type === 'command_execution') return { type: done ? 'tool.completed' : 'tool.started', tool: 'command', id: it.id, input: { command: String(it.command ?? '').slice(0, 300) }, exitCode: it.exit_code ?? null, status: it.status ?? null };
      if (it.type === 'file_change') return done ? { type: 'file.changed', id: it.id, files: (it.changes ?? []).map((c) => ({ path: c.path, kind: c.kind })), status: it.status ?? null } : null;
      if (it.type === 'mcp_tool_call') return { type: done ? 'tool.completed' : 'tool.started', tool: `mcp:${it.server ?? '?'}:${it.tool ?? '?'}`, id: it.id, status: it.status ?? null };
      if (it.type === 'web_search') return done ? { type: 'tool.completed', tool: 'web_search', id: it.id } : null;
      if (it.type === 'error') return { type: 'error', message: it.message ?? 'item error' };
      return null;
    }
    default: return null;
  }
}

export class CodexProvider extends AgentProvider {
  constructor(opts) { super({ id: 'codex', ...opts }); }
  command() { return this.config.command ?? 'codex'; }
  detect() { return detectCommand(this.command(), ['--version'], { prefixArgs: this.prefixArgs(), env: this.env }); }

  // `codex login status` prints a short line (for example "Logged in using ChatGPT") and exits 0
  // when logged in. Only the method is kept.
  authStatus() {
    const r = runQuick(this.command(), [...this.prefixArgs(), 'login', 'status'], { env: agentEnv(this.env, { missionId: 'auth-check', projectRoot: process.cwd() }) });
    const text = `${r.stdout}\n${r.stderr}`;
    if (r.ok && /logged in/i.test(text)) {
      const method = /chatgpt/i.test(text) ? 'chatgpt' : /api key/i.test(text) ? 'api-key' : /access token/i.test(text) ? 'access-token' : 'unknown';
      return { authenticated: true, method, detail: `logged in (${method})` };
    }
    if (/not logged in/i.test(text) || (r.status != null && r.status !== 0 && !r.error)) return { authenticated: false, method: null, detail: 'not logged in: run "codex login"' };
    return { authenticated: null, method: null, detail: `authentication status unavailable (${r.error ?? `exit ${r.status}`})` };
  }

  capabilities() {
    return {
      nonInteractiveExecution: { supported: true, via: 'codex exec (stdin prompt)' },
      interactiveExecution: { supported: true, via: 'codex "<prompt>" in a terminal (human driven)' },
      structuredEvents: { supported: true, via: 'codex exec --json JSONL events, parsed live' },
      structuredResult: { supported: true, via: '--output-last-message + KELVYRON_RESULT block' },
      sessionTracking: { supported: true, via: 'thread_id' },
      sessionContinuation: this.config.sessionPersistence === false ? unsupported('sessionPersistence is false in config (runs use --ephemeral)') : { supported: true, via: 'codex exec resume <thread_id>' },
      cancellation: { supported: true, via: 'signal to the process group' },
      usageReporting: { supported: true, via: 'turn.completed usage tokens' },
      costReporting: unsupported('codex exec does not report cost'),
      nativePermissions: { supported: true, via: `--sandbox ${this.config.sandbox ?? 'workspace-write'}` },
      kelvyronGuardHook: unsupported('Codex hooks exist but are not injected by KELVYRON (they run only once trusted in config.toml, or with a trust bypass that would also run project hooks); enforcement is the Codex sandbox plus post-execution verification'),
      readOnlyMode: { supported: true, via: '--sandbox read-only' },
      worktreeIsolation: { supported: true, via: 'runs with -C in the mission working directory (KELVYRON creates the git worktree)' },
      authDetection: { supported: true, via: 'codex login status' },
      sdk: unsupported('no Codex SDK is installed or bundled; KELVYRON uses the codex exec JSONL protocol'),
    };
  }

  sandbox(readOnly) { return readOnly ? 'read-only' : (this.config.sandbox ?? 'workspace-write'); }

  // Model and effort by task complexity (runtime/adapters/tuning.mjs): -m and -c model_reasoning_effort.
  tuningSupport() { return { models: true, efforts: EFFORT_LEVELS.codex }; }
  tuning(mission) { return agentTuning(this.config, mission?.complexity, { id: this.id, role: roleOf(mission) }); }

  // The model of the person's own Codex configuration (the top-level "model" of
  // $CODEX_HOME/config.toml, read only, never written). A mission runs with a private CODEX_HOME
  // without that file, so without a model set in KELVYRON it got the Codex default (seen live on
  // 2026-12-18: "gpt-6.3-astra", refused for a ChatGPT account, so every Codex mission failed).
  // A model set in KELVYRON (providers.agents.codex.model or .models) comes first.
  userModel(hostEnv = this.env) {
    try {
      const home = hostEnv.CODEX_HOME || join(hostEnv.HOME || homedir(), '.codex');
      const top = readFileSync(join(home, 'config.toml'), 'utf8').split(/^\s*\[/m)[0];
      const m = top.match(/^\s*model\s*=\s*"([^"\n]*)"\s*(?:#.*)?$/m);
      return m && MODEL_NAME.test(m[1]) ? m[1] : null;
    } catch { return null; }
  }

  args(mission, { cwd, lastFile, resumeSessionId, readOnly }) {
    const sb = this.sandbox(readOnly);
    const common = ['--json', '--skip-git-repo-check', '-o', lastFile];
    if (this.config.sessionPersistence === false) common.push('--ephemeral');
    const { model: tuned, effort } = this.tuning(mission);
    const model = tuned ?? this.userModel();
    if (model) common.push('-m', model);
    // A TOML string; the effort is one of a fixed list of words (checked by agentTuning).
    if (effort) common.push('-c', `model_reasoning_effort="${effort}"`);
    // "exec resume" has no --sandbox or -C option: the sandbox is set through a config override and
    // the working directory through the process cwd.
    if (resumeSessionId) return [...this.prefixArgs(), 'exec', 'resume', ...common, '-c', `sandbox_mode="${sb}"`, resumeSessionId, '-'];
    return [...this.prefixArgs(), 'exec', ...common, '--sandbox', sb, '-C', cwd, '-'];
  }

  // Codex in the sandbox: a private CODEX_HOME (no user config.toml, hooks, rules, prompts,
  // plugins, AGENTS.md, sessions). Codex has no narrower credential mechanism than its auth.json, so
  // a minimal copy of that file is written (0600) into the private home: the refresh token is
  // replaced by an empty string (Codex requires the field to parse the file) and last_refresh is set
  // so the CLI does not try to refresh. The copy is never written back to the user's ~/.codex. See
  // docs/security.md. OPENAI_API_KEY is passed when set on the host.
  isolationProfile(hostEnv = this.env) {
    const home = hostEnv.CODEX_HOME || join(hostEnv.HOME || homedir(), '.codex');
    return {
      egress: DEFAULT_EGRESS.codex,
      env: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
      sessionState: ['.codex/sessions'],
      // Codex starts its own bubblewrap sandbox inside KELVYRON's: run it through the dedicated
      // bubblewrap path (security.sandbox.bwrapPath) when configured. See docs/security.md.
      nestedSandbox: true,
      homeEnv: { CODEX_HOME: '.codex' },
      credentials: [{ kind: 'json-minimal-copy', label: 'Codex access token', file: join(home, 'auth.json'), to: '.codex/auth.json', optional: true, blank: [['tokens', 'refresh_token']], requireField: ['tokens', 'access_token'], alternativeField: ['OPENAI_API_KEY'], set: { last_refresh: '$now' },
        // Codex renews its token by itself only in its last 5 minutes (codex-cli 0.180), too late for a mission.
        renew: 'codex login' }],
    };
  }

  interactiveCommand(mission, { cwd } = {}) {
    return { command: this.command(), args: [...this.prefixArgs(), '--sandbox', this.sandbox(false), '-C', cwd, missionPrompt(mission)], cwd };
  }

  async execute(mission, { dir, cwd, projectRoot, signal, timeoutMs, extension, onSpawn, onEvent, resumeSessionId, readOnly, sandbox }) {
    const f = missionFiles(dir);
    // Inside the sandbox the mission directory is hidden: the agent writes its last message to the
    // exchange directory instead.
    if (sandbox?.exchangeDir) f.last = join(sandbox.exchangeDir, 'last-message.txt');
    let sessionId = null; let usage = null; const errors = []; let count = 0; let lastMessage = ''; let nestedSandboxBlocked = false;
    const onLine = (line) => {
      let e; try { e = JSON.parse(line); } catch { return; }
      if (e.type === 'thread.started') sessionId = e.thread_id;
      if (e.type === 'turn.completed' && e.usage) {
        usage = { inputTokens: (usage?.inputTokens ?? 0) + (e.usage.input_tokens ?? 0), outputTokens: (usage?.outputTokens ?? 0) + (e.usage.output_tokens ?? 0), cachedInputTokens: (usage?.cachedInputTokens ?? 0) + (e.usage.cached_input_tokens ?? 0), reported: true };
      }
      if (e.type === 'turn.failed') errors.push(e.error?.message ?? 'turn failed');
      if (e.type === 'error') errors.push(e.message ?? 'error');
      if (e.type === 'item.completed' && e.item?.type === 'agent_message') lastMessage = e.item.text ?? '';
      // Codex's own sandbox (bubblewrap on Linux) cannot start inside another user namespace on
      // hosts that forbid nesting. Its commands then all fail: report it instead of a vague failure.
      if (sandbox && e.item?.type === 'command_execution' && /No permissions to create new namespace|creating new namespace failed|bwrap: .*namespace/i.test(e.item.aggregated_output ?? '')) nestedSandboxBlocked = true;
      const ev = normalizeCodexEvent(e);
      if (!ev) return;
      count++;
      const safe = JSON.parse(redactString(JSON.stringify({ at: new Date().toISOString(), provider: this.id, ...ev })));
      appendFileSync(f.events, `${JSON.stringify(safe)}\n`, { mode: 0o600 });
      onEvent?.(safe);
    };
    const run = await runProcess({ command: this.command(), args: this.args(mission, { cwd, lastFile: f.last, resumeSessionId, readOnly }), cwd, env: agentEnv(this.env, { missionId: mission.id, projectRoot: projectRoot ?? cwd }), outFile: f.out, errFile: f.err, timeoutMs, extension, onSpawn, stdin: missionPrompt(mission), onLine, signal, sandbox });
    const stderr = readText(f.err);
    const raw = {
      exitCode: run.exitCode, signal: run.signal ?? null, timedOut: run.timedOut, cancelled: run.cancelled, sleptMs: run.sleptMs,
      error: run.error ?? (errors.length ? errors.at(-1) : null),
      text: readText(f.last) || redactString(lastMessage), sessionId: sessionId ?? resumeSessionId ?? null, events: count,
      usage: usage ?? { reported: false },
      stderrTail: stderr.slice(-2000),
    };
    if (nestedSandboxBlocked) {
      raw.error = 'Codex could not start its own command sandbox inside the KELVYRON agent sandbox (nested user namespaces are not permitted on this host). Its commands did not run. KELVYRON does not disable the Codex sandbox automatically. To enable nesting for KELVYRON only, install the dedicated AppArmor profile and set security.sandbox.bwrapPath; see docs/security.md, "Codex nested sandbox (dedicated AppArmor profile)".';
      raw.errorInfo = errorInfo('PERMISSION_DENIED', raw.error);
      return raw;
    }
    raw.errorInfo = raw.error || raw.exitCode !== 0 || raw.timedOut || raw.cancelled ? errorInfo(classifyFromText({ ...raw, stderr }) ?? 'UNKNOWN', raw.error) : null;
    return raw;
  }
}
