#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// KELVYRON CLI (command: kelvyron). Every command declares a security classification, validates input,
// prints a human summary or JSON (--json), returns structured errors and stable exit codes.
import { terminalText, terminalJson } from '../core/util/terminal.mjs';
import { resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { KelvyronError, EXIT_CODES } from '../core/util/errors.mjs';
import { redact, redactString } from '../security/secret-redaction.mjs';
import { COMMANDS } from './commands/index.mjs';
import { VERSION } from '../core/runtime.mjs';
import { envFlag, envValue } from '../core/util/env.mjs';

export function parseArgs(argv) {
  const positional = []; const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      const nxt = argv[i + 1];
      if (nxt !== undefined && !nxt.startsWith('--') && !BOOLEAN_FLAGS.has(key)) { flags[key] = nxt; i++; } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}
// Flags that take no value: the word after one is never read as its value (so --agents-decide
// before the objective does not swallow it). Every flag a usage line shows without a value must be
// here (tests/unit/cli-flags.test.mjs).
export const BOOLEAN_FLAGS = new Set(['json', 'help', 'accept', 'reject', 'exception', 'no-probe', 'live', 'ai', 'all', 'claude-code', 'codex', 'git-hooks', 'yes', 'verify', 'local', 'no-autopilot', 'draft', 'agents-decide', 'apply', 'quick', 'consume', 'no-project', 'allow-files', 'send-back']);

function resolveCommand(positional) {
  for (const len of [2, 1]) {
    const name = positional.slice(0, len).join(' ');
    if (COMMANDS[name]) return { name, cmd: COMMANDS[name], args: positional.slice(len) };
  }
  return null;
}

export function helpText(name) {
  if (name && COMMANDS[name]) {
    const c = COMMANDS[name];
    return `kelvyron ${name}\n\n${c.summary}\n\nUsage: ${c.usage}\nSecurity class: ${c.class}\n${c.details ? `\n${c.details}\n` : ''}`;
  }
  const groups = {};
  for (const [n, c] of Object.entries(COMMANDS)) (groups[c.group ?? 'General'] ??= []).push(`  ${n.padEnd(22)} ${c.summary}`);
  return [`KELVYRON ${VERSION}`, '', 'Usage: kelvyron <command> [options]   (global: --json, --cwd DIR, --help)', '',
    ...Object.entries(groups).flatMap(([g, l]) => [`${g}:`, ...l, '']), 'Run "kelvyron help <command>" for details.'].join('\n');
}

export async function main(argv = process.argv.slice(2), io = { out: (s) => process.stdout.write(`${s}\n`), err: (s) => process.stderr.write(`${s}\n`) }, env = process.env) {
  const { positional, flags } = parseArgs(argv);
  const json = Boolean(flags.json);
  if (positional[0] === 'version' || flags.version) { io.out(json ? JSON.stringify({ version: VERSION }) : `kelvyron ${VERSION}`); return 0; }
  if (!positional.length || positional[0] === 'help') { io.out(helpText(positional.slice(1).join(' '))); return 0; }
  const found = resolveCommand(positional);
  if (!found) { io.err(terminalText(`Unknown command: ${positional.join(' ')}\n\n${helpText()}`)); return EXIT_CODES.USAGE; }
  if (flags.help) { io.out(helpText(found.name)); return 0; }
  // Inside a KELVYRON agent sandbox, protected state is not reachable: the only governance
  // operations available are those the mission's approval broker offers (request, check).
  if (envFlag(env, 'SANDBOX')) return sandboxCommand(found, { flags, io, json, env });
  const cwd = resolve(typeof flags.cwd === 'string' ? flags.cwd : envValue(env, 'PROJECT_ROOT') && found.cmd.agentRoot ? envValue(env, 'PROJECT_ROOT') : process.cwd());
  try {
    const ctx = { args: found.args, flags, cwd, env, io, json, name: found.name };
    const result = await found.cmd.run(ctx);
    if (result !== undefined) {
      if (json) io.out(terminalJson(JSON.stringify(redact(result.data ?? result), null, 2)));
      else io.out(terminalText(redactString(result.text ?? (typeof result === 'string' ? result : JSON.stringify(result, null, 2)))));
    }
    return result?.exitCode ?? 0;
  } catch (e) {
    const err = e instanceof KelvyronError ? e : new KelvyronError('ERROR', e.message);
    if (json) io.err(terminalJson(JSON.stringify(redact(err.toJSON()), null, 2)));
    else {
      io.err(terminalText(redactString(`Error [${err.code}]: ${err.message}`)));
      if (err.details?.errors) io.err(terminalText(redactString(err.details.errors.map((x) => `  - ${x}`).join('\n'))));
      if (err.details?.hint) io.err(terminalText(`Hint: ${err.details.hint}`));
      if (envValue(env, 'DEBUG')) io.err(terminalText(redactString(String(e.stack))));
    }
    return err.exitCode;
  }
}

const SANDBOX_COMMANDS = new Set(['approval request', 'approval check']);
async function sandboxCommand(found, { flags, io, json }) {
  if (!SANDBOX_COMMANDS.has(found.name)) {
    io.err(terminalText(`Error [UNAUTHORIZED]: "kelvyron ${found.name}" is not available inside an agent sandbox. Available: ${[...SANDBOX_COMMANDS].join(', ')}.`));
    return EXIT_CODES.UNAUTHORIZED ?? 4;
  }
  const [action, target] = found.args;
  if (!action || !target) { io.err(terminalText(`Usage: kelvyron ${found.name} ACTION TARGET`)); return EXIT_CODES.USAGE; }
  const { brokerCall } = await import('../security/approval-broker.mjs');
  const op = found.name === 'approval request' ? 'request' : 'check';
  const r = await brokerCall({ op, action, target, reason: flags.reason ?? '', scope: flags.scope ?? '' });
  if (!r.ok) { io.err(terminalText(`Error [UNAUTHORIZED]: ${r.error}`)); return EXIT_CODES.UNAUTHORIZED ?? 4; }
  if (json) io.out(terminalJson(JSON.stringify(r, null, 2)));
  else if (op === 'request') io.out(terminalText(r.id ? `${r.id} ${r.status}: ${action} on ${target}\nA human must run: kelvyron approval grant ${r.id}` : r.note));
  else io.out(terminalText(`${r.allowed ? 'ALLOWED' : 'DENIED'}: ${action} (${r.class}) on ${target}${r.reason ? ` (${r.reason})` : ''}`));
  return op === 'check' && !r.allowed ? (EXIT_CODES.UNAUTHORIZED ?? 4) : 0;
}

let isMain = false;
try { isMain = realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { /* not a file */ }
if (isMain) {
  main().then((code) => { process.exitCode = code; });
}
