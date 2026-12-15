// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { userInfo } from 'node:os';
import { createRuntime } from '../../core/runtime.mjs';
import { KelvyronError } from '../../core/util/errors.mjs';
import { terminalText } from '../../core/util/terminal.mjs';
import { isApproverConfigured, verifyApproverPassphrase, readSecretFromTty } from '../../security/approver-secret.mjs';
import { envValue } from '../../core/util/env.mjs';

export function runtime(ctx) {
  const overrides = {};
  if (ctx.flags.interaction) overrides.interaction = String(ctx.flags.interaction).toUpperCase().replace('-', '_');
  else if (envValue(ctx.env, 'INTERACTION')) overrides.interaction = envValue(ctx.env, 'INTERACTION');
  return createRuntime(ctx.cwd, { env: ctx.env, overrides });
}

export function requireArg(v, name, usage) {
  if (v === undefined || v === null || v === '' || v === true) throw new KelvyronError('USAGE', `Missing ${name}. Usage: ${usage}`);
  return String(v);
}
export function intFlag(v, name, { min = 1, max = 100000 } = {}) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new KelvyronError('USAGE', `--${name} must be an integer between ${min} and ${max}`);
  return n;
}

export function table(rows, cols) {
  if (!rows.length) return '(none)';
  const w = cols.map(([k, h]) => Math.min(60, Math.max(h.length, ...rows.map((r) => String(r[k] ?? '').length))));
  const line = (vals) => vals.map((v, i) => String(v ?? '').slice(0, w[i]).padEnd(w[i])).join('  ');
  return [line(cols.map((c) => c[1])), line(w.map((n) => '-'.repeat(n))), ...rows.map((r) => line(cols.map(([k]) => r[k])))].join('\n');
}

const AGENT_ENV = ['KELVYRON_SANDBOX', 'BOOTSTRAP_SANDBOX', 'KELVYRON_BROKER_SOCKET', 'BOOTSTRAP_BROKER_SOCKET', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'KELVYRON_MISSION_ID', 'BOOTSTRAP_MISSION_ID', 'KELVYRON_AGENT_SESSION', 'BOOTSTRAP_AGENT_SESSION', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID'];

/** The first agent-session environment marker that is set, or null. */
export const agentContext = (env) => AGENT_ENV.find((k) => env[k]) ?? null;
/**
 * Label of the agent session running the command (Claude Code, Codex or another agent), or null.
 * For audit and history labels only: markers can be cleared, so it never grants anything.
 */
export const sessionLabel = (env) => (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT ? 'claude-code-session' : env.CODEX_THREAD_ID || env.CODEX_SANDBOX ? 'codex-session' : agentContext(env) ? 'agent-session' : null);

// The trusted approval channel: an interactive terminal, outside any agent session, with an explicit
// typed confirmation. This is a channel attestation, not cryptographic proof of identity.
// Protected decisions (audit N-05). Environment markers and terminal checks only reject obvious
// agent contexts; they prove nothing. Authority comes from the approver passphrase, which only the
// human knows, read from the controlling terminal without echo (runtime/security/approver-secret.mjs).
export async function humanApprover(ctx, _confirmToken, prompt, { remote } = {}) {
  const inAgent = AGENT_ENV.find((k) => ctx.env[k]);
  if (inAgent) throw new KelvyronError('UNAUTHORIZED', `Protected decisions cannot be made from inside an agent session (${inAgent} is set). Run this command yourself in a separate terminal.`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new KelvyronError('UNAUTHORIZED', 'Protected decisions require an interactive terminal (trusted channel). Piped or scripted input is refused.');
  // Separate approver identity (security.approver.mode = "daemon"): the passphrase is verified by
  // the approval daemon, never against a local hash; it is kept on the approver object (not
  // enumerable, never stored) so that a grant or revocation can be sent to the daemon.
  const daemon = remote === undefined ? runtime(ctx).approvals.remote : remote;
  if (daemon) {
    process.stdout.write(`${terminalText(typeof prompt === 'function' ? prompt() : prompt)}\n`);
    const passphrase = readSecretFromTty('Approver passphrase (verified by the approval daemon, not echoed): ');
    daemon.authenticate(passphrase);
    const approver = { name: userInfo().username, channel: 'cli-tty', kind: 'human' };
    Object.defineProperty(approver, 'passphrase', { value: passphrase, enumerable: false });
    return approver;
  }
  if (!isApproverConfigured(ctx.env)) throw new KelvyronError('UNAUTHORIZED', 'No approver passphrase is configured. Run "kelvyron approval passphrase" yourself in a terminal first.');
  const text = typeof prompt === 'function' ? prompt() : prompt;
  // The prompt shows requester- or agent-written text (task titles, config content, approval
  // fields): it goes through the terminal filter like every other CLI output (audit A411-01).
  process.stdout.write(`${terminalText(text)}\n`);
  const passphrase = readSecretFromTty('Approver passphrase (not echoed): ');
  verifyApproverPassphrase(ctx.env, passphrase);
  // Kept on the approver (not enumerable, never stored) so that a command can re-seal the web
  // passkey store.
  const approver = { name: userInfo().username, channel: 'cli-tty', kind: 'human' };
  Object.defineProperty(approver, 'passphrase', { value: passphrase, enumerable: false });
  return approver;
}
