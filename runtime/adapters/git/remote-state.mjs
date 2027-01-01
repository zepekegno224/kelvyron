// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Does the project folder hold the latest version of its remote?
//
// Asked before an objective starts: agents that work on an old version give work that has to be
// done again. Only `git ls-remote` contacts the remote, the one the folder already uses, with the
// credentials git already has for it. Nothing is downloaded and no file, branch or ref changes.
// Nothing is ever asked (no password, no passphrase, no window), the whole check is bounded in time,
// and what git prints is never returned: an address can hold a token.
import { spawn } from 'node:child_process';

export const REMOTE_CHECK_MS = 8000;
const MAX_OUTPUT = 64 * 1024;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
// Shown in a command to copy: nothing a shell would read as more than a name.
const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;

const QUIET = {
  LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', SSH_ASKPASS: 'true', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never',
  GIT_OPTIONAL_LOCKS: '0',
};
// ls-remote alone may contact the remote, never through a helper that runs a command given in the
// address (ext::). Every other command is refused any transport, so a partial clone fetches nothing.
const transports = (args) => ({ GIT_ALLOW_PROTOCOL: args[0] === 'ls-remote' ? 'file:git:http:https:ssh' : 'none' });

function git(args, { cwd, env, until }) {
  return new Promise((done) => {
    const left = until - Date.now();
    if (left <= 0) { done({ status: null, out: '', err: '', timeout: true }); return; }
    let out = ''; let err = ''; let timeout = false;
    // Its own session: no terminal to ask on, and the helpers it starts end with it.
    const c = spawn('git', args, { cwd, env: { ...env, ...QUIET, ...transports(args) }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const kill = () => { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* already gone */ } };
    const t = setTimeout(() => { timeout = true; kill(); }, left);
    c.stdout.on('data', (d) => { if (out.length < MAX_OUTPUT) out += d; });
    c.stderr.on('data', (d) => { if (err.length < MAX_OUTPUT) err += d; });
    c.on('error', (e) => { clearTimeout(t); done({ status: null, out: '', err: '', missing: e.code === 'ENOENT' }); });
    c.on('close', (status) => { clearTimeout(t); done({ status: timeout ? null : status, out, err, timeout }); });
  });
}

/** The host of a remote address, never the user name or password it can hold. null for a local path. */
export function remoteHost(url) {
  const u = String(url ?? '').trim();
  const full = /^[a-z][a-z0-9+.-]*:\/\/([^/]*)/i.exec(u);
  // user:password@host:port, or the short ssh form user@host:path.
  const place = full ? full[1].slice(full[1].lastIndexOf('@') + 1).replace(/:\d*$/, '') : /^(?:[^/:@]+@)?([^/:@]+):/.exec(u)?.[1] ?? '';
  const host = place.toLowerCase();
  return /^[a-z0-9.-]{1,253}$|^\[[0-9a-f:]+\]$/.test(host) ? host : null;
}

const failure = (r) => (r.timeout ? 'TIMEOUT'
  : /authentication failed|could not read (username|password)|permission denied|access denied|host key verification|repository not found|terminal prompts disabled|returned error: 40[13]/i.test(r.err) ? 'ACCESS'
    : /could not resolve|unable to access|connection|timed out|network|unreachable/i.test(r.err) ? 'NETWORK' : 'OTHER');

/**
 * { state, remote, host, branches, command, cause }
 * state: NONE (no git repository, or no remote), CURRENT, BEHIND, UNKNOWN (cause: TIMEOUT, ACCESS,
 * NETWORK, OTHER). branches: what the folder misses, [{ name, commits }], commits null when git does
 * not know how many (the new version was never downloaded). command: how to get it, or null.
 */
export async function remoteState(root, { env = process.env, timeoutMs = REMOTE_CHECK_MS } = {}) {
  const until = Date.now() + timeoutMs;
  const run = (...args) => git(args, { cwd: root, env, until });
  const answer = (state, more = {}) => ({ state, remote: null, host: null, branches: [], command: null, cause: null, ...more });
  const inside = await run('rev-parse', '--is-inside-work-tree');
  if (inside.missing || (inside.status !== 0 && !inside.timeout)) return answer('NONE');
  const names = (await run('remote')).out.split('\n').filter(Boolean);
  if (!names.length) return answer('NONE');
  const current = (await run('symbolic-ref', '-q', '--short', 'HEAD')).out.trim();
  const conf = async (key) => (current ? (await run('config', '--get', `branch.${current}.${key}`)).out.trim() : '');
  const tracked = await conf('remote');
  const remote = names.includes(tracked) ? tracked : names.includes('origin') ? 'origin' : names[0];
  const merge = tracked === remote ? await conf('merge') : '';
  const followed = merge.startsWith('refs/heads/') ? merge : null;
  const host = remoteHost((await run('remote', 'get-url', '--', remote)).out);
  const at = { remote, host };

  const asked = await run('ls-remote', '--symref', '--upload-pack=git-upload-pack', '--', remote, 'HEAD', ...(followed ? [followed] : []));
  if (asked.status !== 0) return answer('UNKNOWN', { ...at, cause: failure(asked) });
  const tips = new Map(); let main = null;
  for (const line of asked.out.split('\n')) {
    const [value, ref] = line.split('\t');
    if (ref === 'HEAD' && value.startsWith('ref: refs/heads/')) main = value.slice('ref: '.length);
    else if (SHA.test(value) && ref) tips.set(ref, value);
  }
  // The version everybody shares, then the branch this one follows.
  const wanted = new Map();
  if (tips.has('HEAD')) wanted.set(main ?? 'HEAD', tips.get('HEAD'));
  if (followed && tips.has(followed)) wanted.set(followed, tips.get(followed));
  const branches = [];
  for (const [ref, sha] of wanted) {
    const known = (await run('cat-file', '-e', `${sha}^{commit}`)).status === 0;
    if (known && (await run('merge-base', '--is-ancestor', sha, 'HEAD')).status === 0) continue;
    // A shallow copy does not know its own past: an unknown version may be an older one.
    if (!known && (await run('rev-parse', '--is-shallow-repository')).out.trim() === 'true') return answer('UNKNOWN', { ...at, cause: 'OTHER' });
    const n = known ? Number((await run('rev-list', '--count', `HEAD..${sha}`)).out.trim()) : 0;
    branches.push({ name: ref.replace(/^refs\/heads\//, ''), commits: n > 0 ? n : null });
  }
  if (Date.now() >= until) return answer('UNKNOWN', { ...at, cause: 'TIMEOUT' });
  if (!branches.length) return answer('CURRENT', at);
  const plain = [remote, ...branches.map((b) => b.name)].every((x) => PLAIN.test(x));
  return answer('BEHIND', { ...at, branches, command: plain ? branches.map((b) => `git pull --no-rebase ${remote} ${b.name}`).join(' && ') : null });
}

/** One English sentence for the terminal, or null when there is nothing to say. */
export function remoteStateText(s) {
  const where = s.host ?? s.remote;
  if (s.state === 'BEHIND') {
    const what = s.branches.map((b) => (b.commits ? `${b.name} (${b.commits} commit${b.commits > 1 ? 's' : ''})` : b.name)).join(', ');
    return `This folder does not have the latest version on ${where}: ${what}. The agents would work on an older version.${s.command ? ` To get it first: ${s.command}` : ''}`;
  }
  if (s.state === 'UNKNOWN') return `KELVYRON could not check whether this folder has the latest version on ${where}.`;
  return null;
}
