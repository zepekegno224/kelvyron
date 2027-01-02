// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Per-mission provider home and environment (audit findings V-03, V-05, V-06). Shared by every
// Agent Execution Provider: an adapter only DECLARES its needs through isolationProfile():
//   { egress: [hosts], env: [variable names passed through when set on the host],
//     homeEnv: { VAR: 'relative/dir' } (provider config directories inside the private home),
//     credentials: [ ... see CREDENTIAL KINDS below ] }
// and this module applies them.
//
// - The agent's HOME is a fresh private directory, deleted after the mission. The user's real
//   provider directories (~/.claude, ~/.codex, ...) are never mounted, so the agent cannot create
//   or change hooks, settings, agents, commands, prompts or plugins used by the user's own
//   sessions, nor read their transcripts.
// - Credentials are injected minimally, never copied back:
//     { kind: 'json-field-env', file, field: [path], env: 'NAME', expiresField: [path] }
//         reads one field (for example a short-lived OAuth access token) from a host credential
//         file and passes it as one environment variable. The rest of the file (refresh token,
//         account data) never enters the sandbox.
//     { kind: 'file-copy', file, to: 'relative/path' } copies one credential file into the
//         private home (used only when the CLI supports nothing narrower).
//     { kind: 'json-minimal-copy', file, to, drop: [[path]], blank: [[path]], requireField,
//       alternativeField, set } writes a 0600 copy of a JSON credential with its long-lived
//         fields removed (drop) or emptied (blank, when the CLI requires the field to exist).
//         renew: the command that signs in again on the host, shown to the person before the login
//         ends (endingLogins).
//     { kind: 'env', names: [...] } passes explicitly named host variables (API keys).
// - The environment is built from an allowlist. Nothing else from the host is inherited.
import { readRegularFile } from '../core/util/fs.mjs';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, chmodSync, lstatSync, readdirSync , realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { makePrivateDir, RELAY_PORT } from './agent-sandbox.mjs';
import { KelvyronError } from '../core/util/errors.mjs';

export const BASE_ENV = ['PATH', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TERM', 'COLORTERM', 'TZ', 'NO_COLOR', 'FORCE_COLOR', 'USER', 'LOGNAME'];
// Never passed, whatever a profile or the configuration says.
export const NEVER_PASS = /^(SSH_AUTH_SOCK|SSH_AGENT_PID|GPG_AGENT_INFO|XAUTHORITY|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|KELVYRON_HOME|DOCKER_HOST|KUBECONFIG|AWS_.*|GOOGLE_APPLICATION_CREDENTIALS|AZURE_.*|GH_TOKEN|GITHUB_TOKEN|GIT_ASKPASS|SSH_ASKPASS|NPM_TOKEN|ORCA_.*|CLAUDE_CODE_MESSAGING_TOKEN|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CODEX_THREAD_ID|CODEX_SANDBOX.*|LD_PRELOAD|LD_LIBRARY_PATH|NODE_OPTIONS)$/;

const pick = (obj, path) => path.reduce((o, k) => (o == null ? undefined : o[k]), obj);
const nameMatches = (name, pattern) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

export function createMissionHome() {
  const d = makePrivateDir('bsh');
  return d;
}

// Applies a provider isolation profile. Returns { env, notes }. Throws (fail closed) when a
// declared credential cannot be provided safely.
// The one environment passthrough policy (audit N-11), used for agents and for workspace-derived
// commands alike: a listed name (or PREFIX*) is passed only if it is not on the never-pass list.
// Campaign finding S-2: a wildcard (PREFIX*) never matches a secret-like name or a host Claude
// Code session variable; such a variable passes only when listed by its exact name. Host Claude Code
// variables carrying a credential (CLAUDE_CODE_*TOKEN*, *KEY*, *SECRET*) pass only when the provider
// profile itself declares them (explicit allowlist: CLAUDE_CODE_OAUTH_TOKEN for claude-code).
export const SECRETISH = /TOKEN|SECRET|PASSW|CREDENTIAL|COOKIE|SESSION|(^|_)(API_?)?KEY($|_)|^CLAUDE_CODE_|^CLAUDECODE/i;
export const CLAUDE_CODE_CREDENTIAL = /^CLAUDE_CODE_.*(TOKEN|SECRET|KEY|PASSW|CREDENTIAL|SESSION)/i;
export function passthroughEnv(hostEnv, names = [], { allowCredentialNames = [] } = {}) {
  const out = {};
  const matches = (k, p) => (p.endsWith('*') ? !SECRETISH.test(k) && nameMatches(k, p) : k === p);
  for (const [k, v] of Object.entries(hostEnv)) {
    if (v == null || NEVER_PASS.test(k) || !names.some((p) => matches(k, p))) continue;
    if (CLAUDE_CODE_CREDENTIAL.test(k) && !allowCredentialNames.includes(k)) continue;
    out[k] = v;
  }
  return out;
}

export function buildIsolatedEnv({ hostEnv, profile = {}, missionHome, config, markers = {}, minValidityMs = 10 * 60 * 1000 }) {
  const env = {};
  const notes = [];
  for (const k of BASE_ENV) if (hostEnv[k] != null) env[k] = hostEnv[k];
  env.HOME = missionHome; env.TMPDIR = '/tmp';
  const passthrough = [...(profile.env ?? []), ...(config?.security?.agentEnvPassthrough ?? [])];
  Object.assign(env, passthroughEnv(hostEnv, passthrough, { allowCredentialNames: (profile.env ?? []).filter((n) => !n.endsWith('*')) }));
  for (const [k, rel] of Object.entries(profile.homeEnv ?? {})) { const d = join(missionHome, rel); mkdirSync(d, { recursive: true, mode: 0o700 }); env[k] = d; }
  for (const c of profile.credentials ?? []) {
    if (c.kind === 'env') { for (const n of c.names) if (hostEnv[n] && !NEVER_PASS.test(n)) env[n] = hostEnv[n]; continue; }
    if (!c.file || !existsSync(c.file)) { if (c.optional) continue; notes.push(`credential file not found: ${c.label ?? c.kind}`); continue; }
    if (c.kind === 'json-field-env') {
      if (c.skipIfEnv && c.skipIfEnv.some((n) => env[n])) continue;
      let j; try { j = JSON.parse(readFileSync(c.file, 'utf8')); } catch { throw new KelvyronError('UNAUTHORIZED', `credential file for ${c.label ?? c.env} is not readable JSON; mission refused`); }
      const value = pick(j, c.field);
      if (typeof value !== 'string' || !value) { notes.push(`no ${c.label ?? c.env} in the credential file`); continue; }
      const exp = c.expiresField ? Number(pick(j, c.expiresField)) : null;
      if (exp && exp - Date.now() < minValidityMs) throw new KelvyronError('UNAUTHORIZED', `${c.label ?? c.env} expires in less than ${Math.round(minValidityMs / 60000)} minutes. KELVYRON never passes the refresh token to an agent: refresh the login on the host (run the provider CLI once), then retry.`);
      env[c.env] = value;
    } else if (c.kind === 'json-minimal-copy') {
      // Audit N-07: copy a JSON credential without its long-lived fields (refresh tokens). The
      // short-lived token kept must be valid for the mission (JWT "exp" claim when decodable).
      let j; try { j = JSON.parse(readFileSync(c.file, 'utf8')); } catch { throw new KelvyronError('UNAUTHORIZED', `credential file for ${c.label ?? 'the provider'} is not readable JSON; mission refused`); }
      // drop: the field is removed. blank: the field is kept with an empty string value, for CLIs whose
      // credential schema requires the field (Codex 0.177 refuses an auth.json without
      // tokens.refresh_token: "failed to deserialize CLI auth", reported as "Not logged in").
      const removed = [];
      for (const path of c.drop ?? []) { const parent = pick(j, path.slice(0, -1)); if (parent && typeof parent === 'object') { removed.push(parent[path.at(-1)]); delete parent[path.at(-1)]; } }
      for (const path of c.blank ?? []) { const parent = pick(j, path.slice(0, -1)); if (parent && typeof parent === 'object' && path.at(-1) in parent) { removed.push(parent[path.at(-1)]); parent[path.at(-1)] = ''; } }
      const token = c.requireField ? pick(j, c.requireField) : null;
      const apiKey = c.alternativeField ? pick(j, c.alternativeField) : null;
      if (c.requireField && (typeof token !== 'string' || !token) && !(typeof apiKey === 'string' && apiKey)) { if (c.optional) continue; throw new KelvyronError('UNAUTHORIZED', `no usable ${c.label ?? 'credential'}; mission refused`); }
      if (typeof token === 'string' && token) {
        const exp = jwtExpiry(token);
        if (exp !== null && exp - Date.now() < minValidityMs) throw new KelvyronError('UNAUTHORIZED', `${c.label ?? 'access token'} expires in less than ${Math.round(minValidityMs / 60000)} minutes. KELVYRON never passes the refresh token to an agent: refresh the login on the host${c.renew ? ` (run "${c.renew}")` : ''}, then retry.`);
      }
      for (const [k, v] of Object.entries(c.set ?? {})) j[k] = v === '$now' ? new Date().toISOString() : v;
      const out = JSON.stringify(j);
      // Fail closed if a removed long-lived value still appears anywhere in the copy.
      if (removed.some((v) => typeof v === 'string' && v.length >= 8 && out.includes(v))) throw new KelvyronError('UNAUTHORIZED', `${c.label ?? 'credential'} copy would still contain a removed long-lived field; mission refused`);
      const to = join(missionHome, c.to);
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      writeFileSync(to, out, { mode: 0o600 });
      chmodSync(to, 0o600);
    } else if (c.kind === 'file-copy') {
      const to = join(missionHome, c.to);
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      writeFileSync(to, readFileSync(c.file), { mode: 0o600 });
      chmodSync(to, 0o600);
    }
  }
  Object.assign(env, markers);
  return { env, notes };
}

function jwtExpiry(token) {
  try { const p = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); return Number.isFinite(p.exp) ? p.exp * 1000 : null; } catch { return null; }
}

// A mission cannot renew a login (the refresh token stays out of the sandbox): once the login is about
// to end, the missions of that provider are refused and the run stops on the person. They are told
// before they start an objective, early enough for an objective of ordinary length.
export const LOGIN_NOTICE_MS = 2 * 60 * 60 * 1000;
/** When the login of an agent CLI ends, for those that say how to renew it: [{ endsAt, command }]. */
export function loginEnds(provider, hostEnv) {
  const out = [];
  for (const c of provider.isolationProfile?.(hostEnv)?.credentials ?? []) {
    if (!c.renew || !c.requireField) continue;
    let end = null;
    try { const token = pick(JSON.parse(readFileSync(c.file, 'utf8')), c.requireField); end = typeof token === 'string' ? jwtExpiry(token) : null; } catch { /* no login to speak of */ }
    if (end !== null) out.push({ endsAt: new Date(end).toISOString(), command: c.renew });
  }
  return out;
}
/**
 * The logins of installed agent CLIs that end soon or have ended: [{ provider, expiresAt, expired, command }].
 * Only the end date is read from the credential file; nothing of it is returned or kept. A file that
 * is missing or unreadable says nothing here: the provider's own status does.
 */
export function endingLogins(providers, hostEnv, { now = Date.now(), withinMs = LOGIN_NOTICE_MS } = {}) {
  const out = [];
  for (const [id, p] of providers) {
    for (const { endsAt, command } of loginEnds(p, hostEnv)) {
      const end = Date.parse(endsAt);
      if (end - now >= withinMs || !p.detect().available) continue;
      out.push({ provider: id, expiresAt: endsAt, expired: end <= now, command });
    }
  }
  return out;
}
/** One English sentence for the terminal. */
export const endingLoginText = (l, now = Date.now()) => `The login of ${l.provider} on this computer ${l.expired ? 'has ended' : `ends in ${Math.max(1, Math.round((Date.parse(l.expiresAt) - now) / 60000))} minutes`}. The agents cannot renew it: the objective would stop and wait for you. To renew it first: ${l.command}`;

export function proxyEnv(port = RELAY_PORT) {
  const url = `http://127.0.0.1:${port}`;
  return { HTTPS_PROXY: url, https_proxy: url, HTTP_PROXY: url, http_proxy: url, ALL_PROXY: url, NO_PROXY: '', no_proxy: '' };
}

export function removeMissionHome(dir) { if (dir) rmSync(dir, { recursive: true, force: true }); }

// Session state for continuations (M3). The private home is deleted after every mission, so a
// provider's own session transcript would be lost and "continue" could not resume it. An adapter
// may DECLARE sessionState: ['relative/dir', ...] inside the private home. Only those directories
// are saved, into a protected per-task store under KELVYRON_HOME (unreachable from the sandbox),
// and restored only into a later mission of the SAME task that resumes a session. The content is
// agent-written: it is never placed in the user's real provider directories and never read by
// KELVYRON itself. Copy rules: lstat traversal, regular files and directories only (symlinks,
// hard links and special files are skipped), explicit modes 0700/0600, size and count caps.
const STATE_MAX_BYTES = 64 * 1024 * 1024;
const STATE_MAX_FILES = 5000;

function safeCopyTree(src, dst, budget) {
  let st;
  try { st = lstatSync(src); } catch { return; }
  if (st.isDirectory()) {
    mkdirSync(dst, { recursive: true, mode: 0o700 }); chmodSync(dst, 0o700);
    for (const n of readdirSync(src)) safeCopyTree(join(src, n), join(dst, n), budget);
  } else if (st.isFile() && st.nlink === 1) {
    if (budget.files + 1 > STATE_MAX_FILES || budget.bytes + st.size > STATE_MAX_BYTES) { budget.truncated = true; return; }
    // Opened without following links and re-checked on the descriptor, so a file swapped for a
    // link or a FIFO after the lstat is never read (audit A48-01).
    const r = readRegularFile(src, { maxBytes: STATE_MAX_BYTES - budget.bytes, noFollow: true });
    if (!r.buf) { budget.skipped += 1; return; }
    budget.files += 1; budget.bytes += r.buf.length;
    writeFileSync(dst, r.buf, { mode: 0o600, flag: 'wx' });
  } else budget.skipped += 1;
}

// The declared directory must be reached from the private home WITHOUT any symbolic link in any
// component (audit A48-01): an agent could otherwise point `.claude` or `.codex` at a host directory
// and have its content saved, then restored into a later mission where it reads it.
export function confinedStateDir(base, rel) {
  if (typeof rel !== 'string' || !rel || rel.startsWith('/') || rel.split('/').some((p) => p === '..' || p === '')) return null;
  let realBase; try { realBase = realpathSync(base); } catch { return null; }
  let cur = realBase;
  for (const part of rel.split('/')) {
    cur = join(cur, part);
    let st; try { st = lstatSync(cur); } catch { return null; }
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
  }
  let real; try { real = realpathSync(cur); } catch { return null; }
  return real === cur && real.startsWith(`${realBase}/`) ? cur : null;
}

export function saveSessionState(missionHome, dirs, store) {
  if (!dirs?.length || !store) return null;
  rmSync(store, { recursive: true, force: true });
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const budget = { files: 0, bytes: 0, skipped: 0, truncated: false };
  for (const d of dirs) {
    const src = confinedStateDir(missionHome, d);
    if (!src) continue; // not a plain directory reached without links: nothing is saved
    safeCopyTree(src, join(store, d), budget);
  }
  return budget;
}

export function restoreSessionState(store, missionHome, dirs) {
  if (!dirs?.length || !store || !existsSync(store)) return null;
  const budget = { files: 0, bytes: 0, skipped: 0, truncated: false };
  for (const d of dirs) {
    const src = confinedStateDir(store, d);
    if (!src) continue;
    safeCopyTree(src, join(missionHome, d), budget);
  }
  return budget;
}
