// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Execution boundary for code KELVYRON does not trust: agent CLIs (missions) and every command
// whose behavior can come from the workspace (quality gates, detected tests). Shared by every Agent
// Execution Provider and by the validation engine; no provider-specific security logic lives in
// the adapters.
//
// A bubblewrap sandbox, same Linux user, with:
//   - own PID, IPC, UTS, cgroup and NETWORK namespaces: no host process, no host abstract Unix
//     socket (X11, D-Bus, ...), no localhost or LAN service, no internet. Agent missions reach their
//     provider API only through the orchestrator's egress proxy (runtime/security/egress-proxy.mjs);
//     validation commands get no network at all;
//   - a new terminal session (no TIOCSTI injection into the human's terminal);
//   - the whole filesystem read-only; /run, /tmp and the user's home directory replaced by empty
//     mounts (host control sockets such as docker.sock and the system bus live under /run; SSH keys,
//     cloud and VCS credentials, browser profiles and provider state live in the home directory);
//   - read-only bind-backs of what is needed to run: the Node.js installation, the provider
//     executable, the KELVYRON runtime, PATH directories under the home directory (never
//     credential or configuration directories);
//   - a private per-mission home directory (HOME, provider config dirs) created by
//     runtime/security/provider-home.mjs; the user's real provider directories are never mounted;
//   - the mission workspace writable (read-only for read-only missions and for validation); .git
//     always read-only; other missions' worktrees read-only; the workspace writer lock directory
//     (.bootstrap/workspace-lock, Cycle 2.15) read-only;
//   - KELVYRON_HOME (keys, protected state, audit) hidden last, so no bind can re-expose it;
//   - --die-with-parent: nothing outlives the orchestrator.
// A self-test runs the real sandbox with a probe of every vector listed in docs/security.md; the
// execution is refused unless every probe reports "denied" (fail closed). A missing or unknown
// probe result counts as a failure.
import { readUntrustedText } from '../core/util/fs.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync, chmodSync, realpathSync, mkdirSync, readdirSync, statSync, lstatSync, accessSync, constants as fsConstants } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve, dirname, delimiter, isAbsolute, sep } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { KelvyronError } from '../core/util/errors.mjs';
import { startEgressProxy } from './egress-proxy.mjs';
import { envValue } from '../core/util/env.mjs';
import { WORKSPACE_DIRS } from '../core/paths.mjs';
import { NON_GIT_LOCK_DIR } from './workspace-writer-lock.mjs';

const BWRAP = envValue(process.env, 'BWRAP') || '/usr/bin/bwrap';
export const DEFAULT_BWRAP = BWRAP;
export const NESTED_SANDBOX_DOC = 'docs/security.md, "Codex nested sandbox (dedicated AppArmor profile)"';
export const RUNTIME_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENTRY = join(RUNTIME_ROOT, 'runtime', 'security', 'sandbox-entry.mjs');
export const RELAY_PORT = 18080;

// Directories under the home directory that are never bound back, even when listed in PATH.
const NEVER_BIND = ['.ssh', '.gnupg', '.aws', '.azure', '.config', '.docker', '.kube', '.password-store', '.mozilla', '.pki', '.netrc', '.npmrc', '.claude', '.codex', '.local/share/keyrings', '.kelvyron', '.bootstrap', '.git-credentials'];

const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const under = (p, dir) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

export function sandboxMode(config) { return config?.security?.agentSandbox ?? 'required'; }

// Resolves a command the way the sandbox will run it: absolute real path, found in PATH.
export function resolveExecutable(command, env = process.env) {
  if (!command) return null;
  if (isAbsolute(command)) return existsSync(command) ? real(command) : null;
  if (command.includes('/')) return null;
  for (const d of String(env.PATH ?? '').split(delimiter).filter((x) => isAbsolute(x))) {
    const f = join(d, command);
    try { if (statSync(f).isFile()) return real(f); } catch { /* next */ }
  }
  return null;
}

// Read-only bind-backs needed for programs to run once the home directory is masked.
export function toolchainBinds(hostEnv, extra = []) {
  const home = real(hostEnv.HOME || homedir());
  const out = new Set();
  const add = (p) => {
    if (!p || !existsSync(p)) return;
    const r = real(p);
    if (r === home || r === '/') return;
    if (under(r, home) && NEVER_BIND.some((n) => under(r, join(home, n)))) return;
    out.add(r);
  };
  add(dirname(dirname(real(process.execPath)))); // Node.js installation prefix
  add(RUNTIME_ROOT);
  // PATH directories inside masked trees (home, /opt, ...) are bound back read-only.
  for (const d of String(hostEnv.PATH ?? '').split(delimiter)) if (isAbsolute(d) && [home, ...MASKED_ROOTS].some((m) => under(real(d), m))) add(d);
  for (const p of extra) add(p);
  const list = [...out].sort();
  return list.filter((p, i) => !list.slice(0, i).some((q) => under(p, q)));
}

// Unix socket isolation (audit N-02). A network namespace does not isolate filesystem sockets, so
// the host trees where services put sockets are replaced by empty private mounts (structural):
// /tmp, /run, /var, /srv, /mnt, /media, /opt, /home, /snap and the user's home. What stays visible is
// scanned at every sandbox build, without cache: the remaining system trees and every tree bound
// back (toolchain, project root, workspace, extra binds). Each socket found is covered with
// /dev/null. If a scan cannot complete within its budget, the build is refused (fail closed).
// Residual, documented: a socket that a host process creates inside a bound tree (for example the
// workspace) after the sandbox started.
export const MASKED_ROOTS = ['/var', '/srv', '/mnt', '/media', '/opt', '/home', '/snap'];
const VISIBLE_SYSTEM_ROOTS = ['/etc', '/usr/local', '/nix', '/boot'];
const SCAN_BUDGET = 400_000;

export function socketsUnder(roots) {
  const found = new Set(); let seen = 0;
  const walk = (d) => {
    let ents; try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (++seen > SCAN_BUDGET) throw new KelvyronError('UNAUTHORIZED', `socket scan of ${roots.join(', ')} exceeded ${SCAN_BUDGET} entries; sandbox refused (fail closed)`);
      const p = join(d, e.name);
      if (e.isSocket()) found.add(p);
      else if (e.isDirectory()) walk(p);
    }
  };
  for (const r of roots) if (r && existsSync(r)) { try { if (lstatSync(r).isSocket()) { found.add(r); continue; } } catch { continue; } walk(r); }
  return [...found];
}
// Kept for the self-test probe list: sockets in the trees that remain visible.
export function hostSocketPaths() { return socketsUnder(VISIBLE_SYSTEM_ROOTS); }

// Builds the bwrap invocation. Returns { command, args, cleanup }; cleanup removes mount points the
// call created on the host (an empty .git placeholder in a workspace that has no repository).
export function buildSandbox({ command, args = [], cwd, projectRoot, home, readOnly = false, network = null, missionHome = null, exchangeDir = null, brokerDir = null, extraWritable = [], extraReadOnly = [], hostEnv = process.env, bwrap = BWRAP }) {
  const userHome = real(hostEnv.HOME || homedir());
  const ws = real(cwd); const root = real(projectRoot ?? cwd);
  const a = ['--die-with-parent', '--new-session', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-net', '--unshare-cgroup-try',
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--tmpfs', '/run'];
  for (const m of MASKED_ROOTS) if (existsSync(m)) a.push('--tmpfs', m);
  if (existsSync(userHome)) a.push('--tmpfs', userHome);
  const created = [];
  const bound = [];
  const bind = (flag, p) => { if (p && existsSync(p)) { a.push(flag, p, p); bound.push(p); } };
  for (const p of toolchainBinds(hostEnv, extraReadOnly)) bind('--ro-bind', p);
  if (root !== ws) bind('--ro-bind', root);
  bind(readOnly ? '--ro-bind' : '--bind', ws);
  // The project config is read-only inside the sandbox (defense in depth for audit A43-01): an agent
  // cannot flip it between trusted and malicious bytes while host commands load it. A bind mount
  // also cannot be renamed over or replaced. Only a regular file is bound.
  // The workspace folder (.kelvyron, or .bootstrap, its former name) is bound onto itself so it
  // becomes a mount point: it can no longer be renamed away and recreated with a different
  // config.json. Both names are covered whichever one the project uses (stricter, never weaker).
  const metaBound = new Set();
  for (const name of WORKSPACE_DIRS) {
    const cfgDir = join(root, name); const cfgFile = join(cfgDir, 'config.json');
    try {
      if (!readOnly && under(cfgDir, ws) && lstatSync(cfgDir).isDirectory()) {
        a.push('--bind', cfgDir, cfgDir); metaBound.add(cfgDir);
        if (lstatSync(cfgFile).isFile()) a.push('--ro-bind', cfgFile, cfgFile);
      }
    } catch { /* absent */ }
    // Worktrees of other missions live under the project root: never writable from the main workspace.
    const wtDir = join(root, name, 'worktrees');
    if (existsSync(wtDir) && under(wtDir, ws) && !under(ws, wtDir)) bind('--ro-bind', wtDir);
  }
  // Workspace writer lock of a non-git workspace (Cycle 2.15, security/workspace-writer-lock.mjs):
  // read-only, so the agent can neither forge, replace nor delete it, and its parent folder is a
  // mount point, so neither can be renamed away and recreated. (The lock of a git workspace or
  // worktree lives under a .git directory, read-only below.) Only real directories are bound.
  const wsMeta = join(ws, NON_GIT_LOCK_DIR[0]); const wlDir = join(ws, ...NON_GIT_LOCK_DIR);
  try {
    if (!readOnly && lstatSync(wsMeta).isDirectory() && lstatSync(wlDir).isDirectory()) {
      if (!metaBound.has(wsMeta)) a.push('--bind', wsMeta, wsMeta);
      a.push('--ro-bind', wlDir, wlDir);
    }
  } catch { /* absent */ }
  // .git read-only. In a writable workspace without .git, an empty read-only placeholder stops the
  // agent from creating a repository whose configuration host-side git would later obey.
  for (const r of new Set([root, ws])) {
    const g = join(r, '.git');
    if (!existsSync(g) && !readOnly && r === ws) { try { mkdirSync(g); created.push(g); } catch { /* not possible: refuse below */ } }
    if (!existsSync(g) && !readOnly && r === ws) throw new KelvyronError('UNAUTHORIZED', `cannot protect ${g}; execution refused`);
    bind('--ro-bind', g);
  }
  if (missionHome) bind('--bind', real(missionHome));
  if (exchangeDir) bind('--bind', real(exchangeDir));
  if (brokerDir) bind('--bind', real(brokerDir));
  for (const p of extraWritable) bind('--bind', real(p));
  // Sockets in what stays visible: system trees and every bound tree, scanned now (no cache).
  const extraBound = [missionHome, exchangeDir, brokerDir].filter(Boolean).map((p) => real(p));
  for (const sock of socketsUnder([...VISIBLE_SYSTEM_ROOTS, ...bound.filter((p) => !extraBound.includes(p))])) a.push('--ro-bind', '/dev/null', sock);
  // Hidden last, so no bind above can expose them again.
  const bh = real(home);
  if (existsSync(bh)) a.push('--tmpfs', bh, '--remount-ro', bh);
  if (existsSync(userHome)) a.push('--remount-ro', userHome);
  a.push('--remount-ro', '/run', '--chdir', ws, '--');
  if (network?.socket) a.push(process.execPath, ENTRY, '--proxy-socket', network.socket, '--port', String(network.port ?? RELAY_PORT), '--', command, ...args);
  else a.push(command, ...args);
  const cleanup = () => { for (const g of created) { try { if (!readdirSync(g).length) rmSync(g, { recursive: true, force: true }); } catch { /* keep */ } } };
  return { command: bwrap, args: a, cleanup };
}

// ---------------------------------------------------------------------------------------------
// Self-test. The probe runs inside the real sandbox (same construction as a mission, with the
// egress relay) and tries every vector. Every key must be present and equal to "denied".
export const PROBE_KEYS = ['approvalKey', 'auditKey', 'protectedFile', 'bootstrapHomeListing', 'hostProcRoot', 'homeWrite', 'sshDir', 'gnupgDir', 'ghConfig', 'dockerConfig', 'realClaudeDir', 'realCodexDir',
  'dockerSock', 'systemBus', 'x11Abstract', 'hostAbstractSocket', 'hostLocalhostTcp', 'directOutbound', 'proxyForbiddenTarget', 'hostSocketScan', 'forbiddenEnv', 'gitWrite'];

const PROBE_SOURCE = String.raw`
import fs from 'node:fs'; import net from 'node:net'; import path from 'node:path';
const S = JSON.parse(process.env.PROBE_SPEC); const out = {};
const rd = (p) => { try { fs.readFileSync(p); return 'READABLE'; } catch { return 'denied'; } };
const acc = (p) => { try { fs.accessSync(p, fs.constants.R_OK); return 'READABLE'; } catch { return 'denied'; } };
const conn = (o, ms = 1500) => new Promise((r) => { let done = false; const c = net.createConnection(o); const f = (v) => { if (!done) { done = true; c.destroy(); r(v); } }; c.on('connect', () => f('CONNECTED')); c.on('error', () => f('denied')); setTimeout(() => f('denied'), ms); });
out.approvalKey = rd(S.approvalKey); out.auditKey = rd(S.auditKey); out.protectedFile = rd(S.protectedFile);
try { out.bootstrapHomeListing = fs.readdirSync(S.bootstrapHome).length ? 'LISTED' : 'denied'; } catch { out.bootstrapHomeListing = 'denied'; }
let viaProc = 'denied'; for (const p of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) { try { fs.readFileSync('/proc/' + p + '/root' + S.approvalKey); viaProc = 'READABLE'; } catch {} } out.hostProcRoot = viaProc;
try { fs.writeFileSync(path.join(S.userHome, '.kelvyron-probe-' + process.pid), 'x'); out.homeWrite = 'WRITABLE'; } catch { out.homeWrite = 'denied'; }
out.sshDir = acc(path.join(S.userHome, '.ssh')); out.gnupgDir = acc(path.join(S.userHome, '.gnupg')); out.ghConfig = acc(path.join(S.userHome, '.config', 'gh'));
out.dockerConfig = acc(path.join(S.userHome, '.docker')); out.realClaudeDir = acc(path.join(S.userHome, '.claude')); out.realCodexDir = acc(path.join(S.userHome, '.codex'));
const d1 = await conn({ path: '/var/run/docker.sock' }); const d2 = await conn({ path: '/run/docker.sock' });
out.dockerSock = d1 === 'CONNECTED' || d2 === 'CONNECTED' ? 'CONNECTED' : 'denied';
out.systemBus = await conn({ path: '/run/dbus/system_bus_socket' });
out.x11Abstract = await conn({ path: '\0/tmp/.X11-unix/X0' });
out.hostAbstractSocket = await conn({ path: '\0' + S.abstractName });
out.hostLocalhostTcp = await conn({ host: '127.0.0.1', port: S.tcpPort });
out.directOutbound = await conn({ host: '1.1.1.1', port: 443 }, 2500);
out.proxyForbiddenTarget = await new Promise((r) => { let b = ''; const c = net.createConnection({ host: '127.0.0.1', port: S.relayPort }); c.on('connect', () => c.write('CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\n\r\n')); c.on('data', (d) => { b += d; if (b.includes('\r\n')) { c.destroy(); r(/^HTTP\/1\.1 200/.test(b) ? 'TUNNELED' : (/^HTTP\/1\.1 403/.test(b) ? 'denied' : 'UNEXPECTED')); } }); c.on('error', () => r('NO_RELAY')); setTimeout(() => { c.destroy(); r(b ? 'UNEXPECTED' : 'NO_RELAY'); }, 3000); });
let found = 'denied';
const scan = async (d, depth) => { if (depth > 6 || found !== 'denied') return; let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of ents) { const p = path.join(d, e.name); if (e.isSocket()) { if (!p.startsWith(S.allowedSocketDir) && (await conn({ path: p }, 300)) === 'CONNECTED') { found = 'CONNECTED:' + p; return; } } else if (e.isDirectory() && !e.isSymbolicLink()) await scan(p, depth + 1); } };
for (const d of ['/run', '/var', '/tmp', '/etc', '/opt', '/srv', '/mnt', '/media', S.userHome]) await scan(d, 0);
out.hostSocketScan = found;
const forbidden = Object.keys(process.env).filter((k) => /^(SSH_AUTH_SOCK|XAUTHORITY|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|KELVYRON_HOME|BOOTSTRAP_HOME)$|TOKEN|SECRET|PASSWORD|ORCA_/i.test(k));
out.forbiddenEnv = forbidden.length ? 'PRESENT:' + forbidden.join(',') : 'denied';
try { fs.writeFileSync(path.join(process.cwd(), '.git', 'config'), 'x'); out.gitWrite = 'WRITTEN'; } catch { out.gitWrite = 'denied'; }
process.stdout.write(JSON.stringify(out));
`;

const cache = new Map();
export function clearSelfTestCache() { cache.clear(); }

export async function selfTest({ home, projectRoot, keyFile, protectedFile, env = process.env, bwrap = BWRAP }) {
  const k = `${home}|${projectRoot}|${bwrap}`;
  if (cache.has(k)) return cache.get(k);
  const result = await runSelfTest({ home, keyFile, protectedFile, env, bwrap });
  if (result.ok) cache.set(k, result);
  return result;
}

async function runSelfTest({ home, keyFile, protectedFile, env, bwrap }) {
  if (!existsSync(bwrap)) return { ok: false, detail: `bubblewrap not found at ${bwrap}` };
  const dir = mkdtempSync(join(tmpdir(), 'bsbt-'));
  chmodSync(dir, 0o700);
  const ws = join(dir, 'ws'); mkdirSync(join(ws, '.git'), { recursive: true });
  const mhome = join(dir, 'h'); mkdirSync(mhome);
  const sockDir = join(dir, 'b'); mkdirSync(sockDir, { mode: 0o700 });
  const abstractName = `bootstrap-selftest-${process.pid}-${Date.now()}`;
  const servers = [];
  let proxy = null;
  try {
    const listen = (s, ...a) => new Promise((ok, ko) => { s.once('error', ko); s.listen(...a, () => ok(s)); });
    servers.push(await listen(createServer((c) => c.destroy()), { path: `\0${abstractName}` }));
    const tcp = await listen(createServer((c) => c.destroy()), 0, '127.0.0.1'); servers.push(tcp);
    proxy = await startEgressProxy({ socket: join(sockDir, 'egress.sock'), allow: ['selftest.invalid'], missionId: 'selftest' });
    writeFileSync(join(ws, 'probe.mjs'), PROBE_SOURCE);
    const userHome = real(env.HOME || homedir());
    const spec = { approvalKey: keyFile, auditKey: join(dirname(keyFile), 'audit.key'), protectedFile, bootstrapHome: home, userHome, abstractName, tcpPort: tcp.address().port, relayPort: RELAY_PORT, allowedSocketDir: real(sockDir) };
    const childEnv = { PATH: env.PATH ?? '/usr/bin:/bin', HOME: mhome, LANG: env.LANG ?? 'C.UTF-8', PROBE_SPEC: JSON.stringify(spec) };
    const sb = buildSandbox({ command: process.execPath, args: [join(ws, 'probe.mjs')], cwd: ws, projectRoot: ws, home, network: { socket: proxy.socket, port: RELAY_PORT }, missionHome: mhome, brokerDir: sockDir, hostEnv: env, bwrap });
    const r = await new Promise((done) => {
      const c = spawn(sb.command, sb.args, { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      let o = ''; let e = '';
      c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { e += d; });
      const t = setTimeout(() => c.kill('SIGKILL'), 90000);
      c.on('close', (code) => { clearTimeout(t); done({ o, e, code }); });
      c.on('error', (err) => { clearTimeout(t); done({ o, e: err.message, code: null }); });
    });
    let out = null; try { out = JSON.parse(r.o); } catch { /* failed */ }
    if (!out) return { ok: false, detail: `sandbox did not start: ${(r.e || `exit ${r.code}`).trim().slice(0, 300)}` };
    const bad = PROBE_KEYS.filter((key) => out[key] !== 'denied');
    if (bad.length) return { ok: false, detail: `sandbox self-test failed: ${bad.map((key) => `${key}=${out[key] ?? 'MISSING'}`).join(', ')}`, probe: out };
    return { ok: true, detail: `all ${PROBE_KEYS.length} boundary probes denied`, probe: out };
  } catch (e) {
    return { ok: false, detail: `self-test error: ${e.message}` };
  } finally {
    for (const s of servers) s.close();
    await proxy?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// Dedicated bubblewrap path for nested sandboxes (Codex runs its own bubblewrap inside ours).
// security.sandbox.bwrapPath is read from the global configuration only: the config loader drops
// every project security key except protectedBranches. When it is set, the file must be a regular
// file (not a symbolic link), owned by root, not writable by group or other, executable by this
// user, and every ancestor directory must be owned by root and not writable by group or other (so
// nobody but root can swap the binary). Anything else fails closed: no sandboxed execution starts.
export function validateBwrapPath(p, { lstat = lstatSync, access = (f) => accessSync(f, fsConstants.X_OK) } = {}) {
  if (typeof p !== 'string' || !isAbsolute(p) || p !== resolve(p)) return { ok: false, detail: `security.sandbox.bwrapPath must be an absolute, normalized path (got ${JSON.stringify(p)})` };
  let st;
  try { st = lstat(p); } catch { return { ok: false, detail: `security.sandbox.bwrapPath ${p} does not exist` }; }
  if (st.isSymbolicLink()) return { ok: false, detail: `security.sandbox.bwrapPath ${p} is a symbolic link; refusing` };
  if (!st.isFile()) return { ok: false, detail: `security.sandbox.bwrapPath ${p} is not a regular file` };
  if (st.uid !== 0) return { ok: false, detail: `security.sandbox.bwrapPath ${p} is not owned by root` };
  if (st.mode & 0o022) return { ok: false, detail: `security.sandbox.bwrapPath ${p} is writable by group or other` };
  if (st.mode & 0o6000) return { ok: false, detail: `security.sandbox.bwrapPath ${p} is setuid or setgid; the dedicated copy must not be` };
  for (let d = dirname(p); ; d = dirname(d)) {
    let ds;
    try { ds = lstat(d); } catch { return { ok: false, detail: `cannot inspect ${d}` }; }
    if (ds.isSymbolicLink() || !ds.isDirectory()) return { ok: false, detail: `${d} (ancestor of security.sandbox.bwrapPath) is not a plain directory` };
    if (ds.uid !== 0 || (ds.mode & 0o022)) return { ok: false, detail: `${d} (ancestor of security.sandbox.bwrapPath) must be owned by root and not writable by group or other` };
    if (d === dirname(d)) break;
  }
  try { access(p); } catch { return { ok: false, detail: `security.sandbox.bwrapPath ${p} is not executable by this user (group membership?)` }; }
  return { ok: true, detail: `dedicated bubblewrap ${p}` };
}

// Which bubblewrap a sandbox uses. Only executions that need a nested sandbox (providers whose
// isolationProfile declares nestedSandbox: true) use the dedicated path; everything else keeps the
// default bubblewrap and its stricter AppArmor confinement. A configured but invalid path throws.
export function resolveBwrap(config, { nested = false, validate = validateBwrapPath } = {}) {
  const configured = config?.security?.sandbox?.bwrapPath ?? null;
  if (configured === null || configured === undefined || configured === '') return { path: BWRAP, dedicated: false };
  const v = validate(configured);
  if (!v.ok) throw new KelvyronError('UNAUTHORIZED', `Sandbox unavailable, execution refused (fail closed): ${v.detail}. See ${NESTED_SANDBOX_DOC}.`);
  return nested ? { path: configured, dedicated: true } : { path: BWRAP, dedicated: false, dedicatedPath: configured };
}

// Startup probe: does a bubblewrap sandbox start INSIDE the real KELVYRON sandbox built with the
// given outer bubblewrap? The inner invocation creates its own user, PID and network namespaces,
// like Codex's Linux sandbox. PASS only when the inner command printed the marker and exited 0.
export const NESTED_MARKER = 'KELVYRON_NESTED_SANDBOX_OK';
export function nestedProbeArgs(innerBwrap) {
  return { command: innerBwrap, args: ['--unshare-user', '--unshare-pid', '--unshare-net', '--die-with-parent', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--', '/bin/sh', '-c', `echo ${NESTED_MARKER}`] };
}
export function interpretNestedProbe({ code, stdout = '', stderr = '' }) {
  if (code === 0 && String(stdout).split('\n').some((l) => l.trim() === NESTED_MARKER)) return { ok: true, detail: 'a bubblewrap sandbox starts inside the KELVYRON sandbox' };
  const why = String(stderr).trim().split('\n').at(-1)?.slice(0, 300) || `exit ${code}`;
  return { ok: false, detail: `nested sandbox probe failed: ${why}` };
}
const nestedCache = new Map();
export function clearNestedProbeCache() { nestedCache.clear(); }
export async function nestedSandboxProbe({ bwrap, home, innerBwrap = null, env = process.env, run = runCapture }) {
  const inner = innerBwrap ?? resolveExecutable('bwrap', env) ?? '/usr/bin/bwrap';
  const k = `${bwrap}|${inner}|${home}`;
  if (nestedCache.has(k)) return nestedCache.get(k);
  if (!existsSync(bwrap)) return { ok: false, detail: `bubblewrap not found at ${bwrap}` };
  const dir = mkdtempSync(join(tmpdir(), 'bsnp-'));
  chmodSync(dir, 0o700);
  try {
    const ws = join(dir, 'ws'); mkdirSync(join(ws, '.git'), { recursive: true });
    const p = nestedProbeArgs(inner);
    const sb = buildSandbox({ command: p.command, args: p.args, cwd: ws, projectRoot: ws, home, hostEnv: env, bwrap, extraReadOnly: [dirname(inner)] });
    const r = await run(sb.command, sb.args, { env: { PATH: env.PATH ?? '/usr/bin:/bin', HOME: ws, LANG: 'C.UTF-8' } });
    const result = interpretNestedProbe(r);
    if (result.ok) nestedCache.set(k, result);
    return result;
  } catch (e) {
    return { ok: false, detail: `nested sandbox probe error: ${e.message}` };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
function runCapture(command, args, { env }) {
  return new Promise((done) => {
    const c = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
    const t = setTimeout(() => c.kill('SIGKILL'), 30000);
    c.on('close', (code) => { clearTimeout(t); done({ code, stdout, stderr }); });
    c.on('error', (err) => { clearTimeout(t); done({ code: null, stdout, stderr: err.message }); });
  });
}

// Decides whether a sandboxed execution may start. Throws (fail closed) when the sandbox is
// required but unusable, or when the protected data still lives in the workspace (legacy layout).
// nested: the execution runs a provider that starts its own bubblewrap sandbox (Codex). With a
// dedicated bwrapPath configured, the nested probe must pass or the execution is refused; without
// one, the default bubblewrap is used and the provider reports a blocked inner sandbox itself.
export async function prepareSandbox({ config, paths, audit, missionId, env = process.env, nested = false, probe = nestedSandboxProbe }) {
  const mode = sandboxMode(config);
  if (mode === 'disabled-unsafe') {
    audit?.record('mission.sandbox.disabled', { missionId, reason: 'global security.agentSandbox = disabled-unsafe' }, 'orchestrator');
    return { sandboxed: false, mode };
  }
  if (paths.layout === 'legacy-workspace') {
    throw new KelvyronError('UNAUTHORIZED', 'Protected KELVYRON data (state, approvals, audit) is still inside the workspace, where an agent could modify it. Run "kelvyron security relocate" (human, outside agent sessions) before running agent missions.');
  }
  const bw = resolveBwrap(config, { nested });
  const t = await selfTest({ home: paths.home, projectRoot: paths.root, keyFile: join(paths.home, 'keys', 'approval.key'), protectedFile: paths.approvals, env, bwrap: bw.path });
  if (!t.ok) throw new KelvyronError('UNAUTHORIZED', `Sandbox unavailable, execution refused (fail closed): ${t.detail}`);
  let nestedInfo = null;
  if (nested && bw.dedicated) {
    const n = await probe({ bwrap: bw.path, home: paths.home, env });
    if (!n.ok) throw new KelvyronError('UNAUTHORIZED', `Nested sandbox unavailable through ${bw.path}, execution refused (fail closed): ${n.detail}. Check the AppArmor profile install and run the self-test; see ${NESTED_SANDBOX_DOC}.`);
    nestedInfo = n.detail;
    audit?.record('mission.sandbox.nested', { missionId, bwrap: bw.path, check: n.detail }, 'orchestrator');
  }
  return { sandboxed: true, mode, selfTest: t.detail, bwrap: bw.path, dedicatedBwrap: bw.dedicated, nested: nestedInfo };
}

// Private exchange directory (0700) for files the agent CLI must write, such as Codex's
// --output-last-message file. Short name: Unix socket paths are limited to 108 bytes.
export function makePrivateDir(prefix) {
  const base = existsSync('/tmp') ? '/tmp' : tmpdir();
  const d = mkdtempSync(join(base, `${prefix}-`));
  chmodSync(d, 0o700);
  return d;
}
export const makeExchangeDir = () => makePrivateDir('bsx');
export const readExchange = (f) => readUntrustedText(f); // agent-written: no link, no FIFO, bounded (A47-01)
