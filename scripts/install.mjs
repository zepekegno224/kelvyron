#!/usr/bin/env node
// Simple, repeatable installation of KELVYRON for one user (no root, no sudo).
//
//   node scripts/install.mjs            install or update (safe to run again at any time)
//   node scripts/install.mjs --check    diagnose only, changes nothing
//   node scripts/install.mjs --uninstall  remove the command and the web service (never your data)
//
// What it does, each step checked first and skipped when already done:
//   1. prerequisites: Node.js, git, bubblewrap (and that it works), Claude Code / Codex (optional);
//   2. the web UI: builds frontend/dist when it is missing or older than the sources;
//   3. the "kelvyron" command and "bootstrap", its former name kept as an alias: small launchers in ~/.local/bin (never replaces a file it did not write);
//   4. the global config (KELVYRON_HOME/config.json): merged, never overwritten, backed up first;
//      approval mode "simple" (approvals from the web UI with your passphrase and a passkey) or
//      "daemon" (the separate approval identity, installed with sudo by you);
//   5. the approver passphrase (asked on your terminal if none is set);
//   6. the web UI as a systemd user service (starts at login, restarts on failure, logs in journalctl);
//   7. a health check of the running web UI, then the passkey enrollment code if none is enrolled.
// Systems: Linux (systemd for the service). On macOS it sets up what works there (no agent missions:
// the sandbox is Linux only; no service). On Windows, run it inside WSL2.
//
// The web UI service runs without a project of its own ("kelvyron serve --no-project") and shows
// every project registered on this machine ("kelvyron init" in a folder registers it).
// Options: --yes (no questions, defaults), --project DIR (serve that folder's project by default), --port N,
// --approver simple|daemon, --no-service, --no-build, --bin-dir DIR, --dry-run, --force.
// Never: sudo, editing shell rc files, touching ~/.claude or ~/.codex, deleting KELVYRON_HOME.

// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, readdirSync, renameSync, chmodSync, copyFileSync, unlinkSync, accessSync, constants } from 'node:fs';
import { join, resolve, dirname, delimiter, basename } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { envValue, envPairs } from '../runtime/core/util/env.mjs';
import { globalHome } from '../runtime/core/paths.mjs';
import { approverInstallation } from '../runtime/security/approver-names.mjs';
import { RemoteApprover } from '../runtime/security/approver-client.mjs';
import { daemonWebMatch } from '../runtime/cli/commands/governance.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(REPO, 'runtime', 'cli', 'index.mjs');
// Kept as written: it is how existing installs are recognized. Renaming it would make the installer treat them as foreign.
const MARKER = '# Installed by KELVYRON scripts/install.mjs';
// The marker written before the rename: a file carrying it is also this installer's (updated, removed on uninstall).
const LEGACY_MARKER = '# Installed by Bootstrap Orchestrator scripts/install.mjs';
const ours = (text) => text.includes(MARKER) || text.includes(LEGACY_MARKER);
const UNIT = 'kelvyron-web.service';
// The service under its former name: replaced by kelvyron-web.service when this installer wrote it.
const LEGACY_UNIT = 'bootstrap-web.service';
const AGENT_ENV = ['KELVYRON_SANDBOX', 'BOOTSTRAP_SANDBOX', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'KELVYRON_MISSION_ID', 'BOOTSTRAP_MISSION_ID', 'KELVYRON_AGENT_SESSION', 'BOOTSTRAP_AGENT_SESSION', 'CODEX_SANDBOX', 'CODEX_THREAD_ID'];

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const KNOWN = ['--check', '--uninstall', '--yes', '--project', '--port', '--approver', '--no-service', '--no-build', '--bin-dir', '--dry-run', '--force', '--help', '-h'];
for (let i = 0; i < argv.length; i++) {
  if (!KNOWN.includes(argv[i])) { console.error(`Unknown option: ${argv[i]} (see --help)`); process.exit(2); }
  if (['--project', '--port', '--approver', '--bin-dir'].includes(argv[i])) i++;
}
if (has('--help') || has('-h')) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1).filter((l, i, all) => all.slice(0, i + 1).every((x) => x.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }

// Configuration format version, as in runtime/core/config/config.mjs (this script imports nothing from the runtime).
const CONFIG_VERSION = '1';
const HOME = process.env.HOME || homedir();
// KELVYRON_HOME, else ~/.kelvyron, or ~/.bootstrap (its former name) when that one exists; both existing is refused.
let BHOME;
try { BHOME = globalHome(process.env); } catch (e) { console.error(e.message); process.exit(1); }
const BIN_DIR = resolve(opt('--bin-dir', join(HOME, '.local', 'bin')));
const LAUNCHER = join(BIN_DIR, 'kelvyron');
// The same CLI under its former name. Optional: a foreign file there is reported, never blocks the install.
const ALIAS = join(BIN_DIR, 'bootstrap');
const UNIT_DIR = join(process.env.XDG_CONFIG_HOME || join(HOME, '.config'), 'systemd', 'user');
const UNIT_FILE = join(UNIT_DIR, UNIT);
const LEGACY_UNIT_FILE = join(UNIT_DIR, LEGACY_UNIT);
const PORT = Number(opt('--port', '7878'));
const DRY = has('--dry-run');
const YES = has('--yes');
const CHECK = has('--check');
const NO_SYSTEMCTL = envValue(process.env, 'INSTALL_NO_SYSTEMCTL') === '1'; // tests only
const OS = envValue(process.env, 'INSTALL_PLATFORM') || process.platform; // override: tests only
const LINUX = OS === 'linux';
const OS_NAME = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' }[OS] ?? OS;
const inAgent = AGENT_ENV.find((k) => process.env[k]);
const interactive = !YES && process.stdin.isTTY && process.stdout.isTTY && !inAgent;
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) { console.error('--port must be 1..65535'); process.exit(2); }

// ---------------------------------------------------------------------------------------------
const results = [];
const C = process.stdout.isTTY ? { ok: '\x1b[32m', warn: '\x1b[33m', bad: '\x1b[31m', dim: '\x1b[2m', off: '\x1b[0m', b: '\x1b[1m' } : { ok: '', warn: '', bad: '', dim: '', off: '', b: '' };
const report = (level, what, detail = '') => {
  results.push({ level, what, detail });
  const tag = { ok: `${C.ok}OK  ${C.off}`, warn: `${C.warn}WARN${C.off}`, bad: `${C.bad}FAIL${C.off}`, info: `${C.dim}INFO${C.off}`, todo: `${C.warn}TODO${C.off}` }[level];
  console.log(`  ${tag}  ${what}${detail ? `${C.dim}: ${detail}${C.off}` : ''}`);
};
const section = (t) => console.log(`\n${C.b}${t}${C.off}`);
const run = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 600000, ...o });
const which = (bin) => {
  for (const d of (process.env.PATH || '').split(delimiter)) {
    if (!d) continue;
    const p = join(d, bin);
    try { accessSync(p, constants.X_OK); if (statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return null;
};
let rl = null;
async function ask(question, dflt) {
  if (!interactive) return dflt;
  rl ??= createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`  ? ${question} ${C.dim}[${dflt}]${C.off} `)).trim();
  return a || dflt;
}
const yesNo = async (q, d = true) => /^(y|yes|o|oui)$/i.test(await ask(`${q} (y/n)`, d ? 'y' : 'n'));
const bootstrapCli = (args, o = {}) => run(process.execPath, [CLI, ...args], { env: cleanEnv(), ...o });
function cleanEnv() { const e = { ...process.env }; for (const k of AGENT_ENV) delete e[k]; return e; }
function writeFileAtomic(file, content, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode });
  renameSync(tmp, file);
  chmodSync(file, mode);
}
const systemctl = (...a) => (NO_SYSTEMCTL ? { status: 0, stdout: '', stderr: '' } : run('systemctl', ['--user', ...a]));
async function health(port, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) {
        let ui = false;
        try { const h = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }); ui = h.ok && (h.headers.get('content-type') || '').includes('text/html'); } catch { /* API only */ }
        return { up: true, ui };
      }
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { up: false, ui: false };
}

// ---------------------------------------------------------------------------------------------
// KELVYRON is built for Linux: agent missions run in a bubblewrap sandbox (Linux namespaces) and the
// web UI service is a systemd user service. Elsewhere the installer says so first, then sets up
// what can work (macOS), or stops (Windows outside WSL2, where the launcher cannot run).
const isWsl = () => Boolean(process.env.WSL_DISTRO_NAME) || (() => { try { return /microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8')); } catch { return false; } })();
function system() {
  section('0. System');
  if (LINUX) {
    const wsl = isWsl();
    report('ok', wsl ? 'Linux (WSL2)' : 'Linux', wsl ? 'supported; the web UI service needs systemd in WSL2 ([boot] systemd=true in /etc/wsl.conf)' : 'supported');
    return true;
  }
  if (OS === 'win32') {
    report('bad', `${OS_NAME}: not supported`, 'install inside WSL2 (for example Ubuntu) and run this installer there: everything then works as on Linux');
    return false;
  }
  report('warn', `${OS_NAME}: partly supported`, 'KELVYRON is built for Linux');
  report('info', 'what works', 'the "kelvyron" command, approvals, reports, and the web UI started by hand (kelvyron serve --no-project)');
  report('info', 'what does not', 'agent missions (they need the bubblewrap sandbox, Linux only; they are refused, never run without it) and the web UI service (systemd)');
  return true;
}

function prerequisites() {
  section('1. Prerequisites');
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) report('bad', `Node.js ${process.versions.node}`, 'Node.js 20 or newer is required (24 recommended)');
  else report(major >= 24 ? 'ok' : 'warn', `Node.js ${process.versions.node}`, major >= 24 ? process.execPath : 'works, but 24 is the tested version');
  const git = which('git');
  report(git ? 'ok' : 'warn', 'git', git ?? 'not found: repository features, worktrees and the Git Guard are unavailable');
  const bwrap = LINUX ? which('bwrap') : null;
  if (!LINUX) report('warn', 'agent sandbox', `not available on ${OS_NAME}: agent missions are refused`);
  else if (!bwrap) report('bad', 'bubblewrap (bwrap)', 'not found: agent missions are refused without the sandbox. Install the "bubblewrap" package');
  else {
    const t = run(bwrap, ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-all', '--die-with-parent', 'true'], { timeout: 20000 });
    report(t.status === 0 ? 'ok' : 'bad', 'bubblewrap sandbox', t.status === 0 ? bwrap : `bwrap cannot create a sandbox here (${(t.stderr || '').trim().split('\n')[0] || `exit ${t.status}`}); see docs/security.md, "Codex nested sandbox" for the AppArmor profile`);
  }
  const claude = which('claude'); const codex = which('codex');
  report(claude ? 'ok' : 'info', 'Claude Code', claude ?? 'not found (optional)');
  report(codex ? 'ok' : 'info', 'Codex', codex ?? 'not found (optional)');
  if (!claude && !codex) report('warn', 'agent providers', 'neither Claude Code nor Codex is installed: missions and analysis tasks need one of them (or an AI provider API key)');
  if (!LINUX) { /* no nested sandbox to check */ } else if (existsSync('/usr/local/lib/bootstrap/bwrap')) report('ok', 'Codex nested sandbox', '/usr/local/lib/bootstrap/bwrap (dedicated AppArmor profile)');
  else if (codex) report('info', 'Codex nested sandbox', 'not installed; only needed when Codex runs inside KELVYRON\'s sandbox: sudo scripts/install-codex-nested-sandbox.sh');
  return { claude, codex, fatal: results.some((r) => r.level === 'bad') };
}

function newestMtime(dir) {
  let m = 0;
  const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); if (n.isDirectory()) walk(p); else m = Math.max(m, statSync(p).mtimeMs); } };
  try { walk(dir); } catch { /* missing */ }
  return m;
}
function frontend() {
  section('2. Web UI build');
  const index = join(REPO, 'frontend', 'dist', 'index.html');
  const built = existsSync(index) ? statSync(index).mtimeMs : 0;
  const src = Math.max(newestMtime(join(REPO, 'frontend', 'src')), ...['index.html', 'package.json', 'vite.config.ts'].map((f) => { try { return statSync(join(REPO, 'frontend', f)).mtimeMs; } catch { return 0; } }));
  if (built && built >= src) { report('ok', 'frontend/dist is up to date'); return true; }
  const why = built ? 'sources are newer than the build' : 'not built yet';
  if (CHECK || has('--no-build')) { report('warn', 'frontend/dist', `${why}; run: node scripts/install.mjs (or npm --prefix frontend ci && npm --prefix frontend run build)`); return Boolean(built); }
  const npm = which('npm');
  if (!npm) { report('bad', 'npm', 'not found: needed once to build the web UI'); return Boolean(built); }
  if (DRY) { report('info', `would build the web UI (${why})`); return Boolean(built); }
  if (!existsSync(join(REPO, 'frontend', 'node_modules'))) {
    console.log(`  ${C.dim}installing the web UI build tools (npm ci, needs the network once)...${C.off}`);
    const r = run(npm, ['--prefix', join(REPO, 'frontend'), 'ci', '--no-audit', '--no-fund'], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) { report('bad', 'npm ci (frontend)', (r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ')); return Boolean(built); }
  }
  console.log(`  ${C.dim}building the web UI...${C.off}`);
  const b = run(npm, ['--prefix', join(REPO, 'frontend'), 'run', 'build'], { stdio: ['ignore', 'pipe', 'pipe'] });
  if (b.status !== 0 || !existsSync(index)) { report('bad', 'web UI build', (b.stderr || b.stdout || '').trim().split('\n').slice(-3).join(' | ')); return Boolean(built); }
  report('ok', 'web UI built', 'frontend/dist');
  return true;
}

function launcherText(name) {
  return `#!/bin/sh
${MARKER}
# Runs the KELVYRON CLI from ${REPO}. Re-run "node scripts/install.mjs" after moving the repository.
NODE="${process.execPath}"
[ -x "$NODE" ] || NODE="$(command -v node)" || { echo "${name}: Node.js not found (install Node.js 20+ or re-run scripts/install.mjs)" >&2; exit 127; }
exec "$NODE" "${CLI}" "$@"
`;
}
// Writes one launcher. Returns its state before the call; "foreign" is left untouched without --force.
function installLauncher(file, { required }) {
  const want = launcherText(basename(file));
  let state = 'missing';
  if (existsSync(file)) {
    const cur = readFileSync(file, 'utf8');
    state = cur === want ? 'current' : ours(cur) ? 'ours-old' : 'foreign';
  }
  if (state === 'current') report('ok', file);
  else if (state === 'foreign' && !has('--force')) report(required ? 'bad' : 'warn', file, 'a file not written by this installer is already there; it is left untouched (move it away, or use --bin-dir DIR, or --force to replace it with a backup)');
  else if (CHECK) report('warn', file, state === 'missing' ? 'not installed' : 'out of date');
  else if (DRY) report('info', `would ${state === 'missing' ? 'create' : 'update'} ${file}`);
  else {
    mkdirSync(BIN_DIR, { recursive: true, mode: 0o755 });
    if (state === 'foreign') { const bak = `${file}.bak-${Date.now()}`; copyFileSync(file, bak); report('info', 'previous file backed up', bak); }
    writeFileAtomic(file, want, 0o755);
    report('ok', `${state === 'missing' ? 'created' : 'updated'} ${file}`);
  }
  return state;
}
function command() {
  section('3. The "kelvyron" command (alias "bootstrap", its former name)');
  const state = installLauncher(LAUNCHER, { required: true });
  installLauncher(ALIAS, { required: false });
  const onPath = (process.env.PATH || '').split(delimiter).some((d) => d && resolve(d) === BIN_DIR);
  if (!onPath) report('todo', `${BIN_DIR} is not on your PATH`, `add to ~/.bashrc: export PATH="${BIN_DIR}:$PATH"`);
  try {
    const rc = readFileSync(join(HOME, '.bashrc'), 'utf8');
    if (/^\s*alias\s+bootstrap=/m.test(rc)) report('todo', 'an "alias bootstrap=..." line is in ~/.bashrc', 'remove it so the installed command is used (open a new terminal after)');
  } catch { /* no bashrc */ }
  return state !== 'foreign' || has('--force');
}

// ---------------------------------------------------------------------------------------------
function readConfig() {
  const file = join(BHOME, 'config.json');
  if (!existsSync(file)) return { file, cfg: { configVersion: CONFIG_VERSION }, existed: false };
  const raw = readFileSync(file, 'utf8');
  try { const cfg = JSON.parse(raw); if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('not an object'); return { file, cfg, existed: true, raw }; }
  catch (e) { return { file, error: `${file} is not valid JSON (${e.message}); fix it by hand, it is never overwritten` }; }
}
const getPath = (o, p) => p.split('.').reduce((a, k) => (a && typeof a === 'object' ? a[k] : undefined), o);
const setPath = (o, p, v) => { const ks = p.split('.'); let a = o; for (const k of ks.slice(0, -1)) { if (!a[k] || typeof a[k] !== 'object' || Array.isArray(a[k])) a[k] = {}; a = a[k]; } a[ks.at(-1)] = v; };
// The approval daemon: kelvyron-approver for a new installation; one installed before the rename keeps
// its bootstrap names and paths (runtime/security/approver-names.mjs), and so does its configuration.
const DAEMON = approverInstallation();

async function configure(found) {
  section('4. Global configuration');
  const c = readConfig();
  if (c.error) { report('bad', 'config.json', c.error); return null; }
  const current = getPath(c.cfg, 'security.approver.mode') === 'daemon' ? 'daemon' : 'simple';
  let mode = opt('--approver', null);
  if (mode && !['simple', 'daemon'].includes(mode)) { report('bad', '--approver', 'must be simple or daemon'); return null; }
  if (!mode && !CHECK) {
    if (interactive && current !== 'daemon') {
      console.log(`  Approvals from the web UI:\n    ${C.b}simple${C.off}  your approver passphrase + a passkey, checked by KELVYRON itself (no root needed)\n    ${C.b}daemon${C.off}  a separate system user holds the approval key (stronger; you run one sudo script)`);
    }
    mode = await ask('Approval mode (simple/daemon)', current);
    if (!['simple', 'daemon'].includes(mode)) mode = 'simple';
  }
  mode ??= current;
  const changes = [];
  const want = (p, v) => { if (JSON.stringify(getPath(c.cfg, p)) !== JSON.stringify(v)) { changes.push(`${p} = ${JSON.stringify(v)}`); setPath(c.cfg, p, v); } };
  // "2.1" is the former name of the same format (runtime/core/config/config.mjs): updated here, with the backup.
  if (!c.cfg.configVersion || c.cfg.configVersion === '2.1') want('configVersion', CONFIG_VERSION);
  if (mode === 'simple') {
    if (getPath(c.cfg, 'security.approver.mode') === 'daemon') want('security.approver.mode', 'in-process');
    want('security.web.allowInProcessDecisions', true);
  } else {
    let installed = existsSync(DAEMON.publicKeyFile);
    const groups = run('id', ['-nG']).stdout?.split(/\s+/) ?? [];
    const user = process.env.USER || run('id', ['-un']).stdout.trim();
    const script = join(REPO, 'scripts', 'install-approver-identity.sh');
    if (!installed && interactive && !CHECK && !DRY && await yesNo('The approval daemon is not installed. Install it now? (runs sudo: your password is asked)', true)) {
      // sudo resets PATH (secure_path), so a Node.js installed with nvm is not found: pass it explicitly
      // (the script copies it root-owned into /opt; the daemon never runs a binary the user can change).
      // The web UI address for passkeys (security.web), so that the daemon accepts the configured address.
      const web = getPath(c.cfg, 'security.web') ?? {};
      const webArgs = [...(typeof web.rpId === 'string' && web.rpId ? ['--rp-id', web.rpId] : []), ...(Array.isArray(web.origins) && web.origins.length ? ['--origin', web.origins.join(',')] : [])];
      const r = run('sudo', [script, '--client-user', user, '--node', process.execPath, ...webArgs], { stdio: 'inherit', timeout: 0 });
      installed = r.status === 0 && existsSync(DAEMON.publicKeyFile);
      report(installed ? 'ok' : 'bad', installed ? 'approval daemon installed' : 'approval daemon installation failed', installed ? '' : `exit ${r.status}; you can run it yourself: sudo ${script} --client-user ${user} --node ${process.execPath}`);
      if (installed) {
        console.log('  Now choose the approval daemon passphrase (asked for every protected decision; the daemon keeps it, KELVYRON never sees its hash):');
        const p = run('sudo', ['-u', DAEMON.user, DAEMON.node, DAEMON.cli, 'set-passphrase', '--home', DAEMON.home], { stdio: 'inherit', timeout: 0 });
        report(p.status === 0 ? 'ok' : 'todo', p.status === 0 ? 'approval daemon passphrase set' : 'approval daemon passphrase not set', p.status === 0 ? '' : `run: ${DAEMON.setPassphrase}`);
      }
    }
    if (!installed || !groups.includes(DAEMON.group)) {
      report('todo', installed ? `last step for the daemon: log out of your desktop session and log back in (your account was added to the "${DAEMON.group}" group), then run this installer again with --approver daemon` : 'approval daemon not installed',
        installed ? 'a new terminal is not enough: the group applies from the next login' : `run this installer in your terminal and answer yes, or: sudo ${script} --client-user ${user} --node ${process.execPath}, then ${DAEMON.setPassphrase}, log out and back in, and run this installer again with --approver daemon`);
      mode = current;
      if (getPath(c.cfg, 'security.web.allowInProcessDecisions') !== true && interactive && !CHECK && !DRY && await yesNo('Until then, allow approvals from the web UI in simple mode? (switched to the daemon on the next run)', true)) want('security.web.allowInProcessDecisions', true);
    } else {
      want('security.approver.mode', 'daemon'); want('security.approver.socket', DAEMON.socket); want('security.approver.publicKeyFile', DAEMON.publicKeyFile);
      // The daemon decides the passkey address of the web UI: one that differs from security.web refuses
      // the passkeys of the configured address (seen: a daemon installed with the default localhost).
      const web = daemonWebMatch(new RemoteApprover({ socket: DAEMON.socket, publicKeyFile: DAEMON.publicKeyFile }), getPath(c.cfg, 'security.web'), process.env);
      if (web && !web.matches) report('todo', `the approval daemon accepts passkeys for ${web.daemon.rpId} (${web.daemon.origins.join(', ')}), the web UI is configured for ${web.config.rpId} (${web.config.origins.join(', ')})`, `update the daemon: ${web.command}`);
      if (getPath(c.cfg, 'security.web.allowInProcessDecisions') === true) want('security.web.allowInProcessDecisions', false);
      mode = 'daemon';
    }
  }
  if (!getPath(c.cfg, 'providers.agents.default')) {
    if (found.claude) want('providers.agents.default', 'claude-code');
    else if (found.codex) want('providers.agents.default', 'codex');
  }
  // What the web UI can actually do with this configuration (not what was asked for).
  const webState = getPath(c.cfg, 'security.approver.mode') === 'daemon' ? 'daemon' : getPath(c.cfg, 'security.web.allowInProcessDecisions') === true ? 'simple' : null;
  if (!changes.length) report('ok', `${c.file}`, 'nothing to change');

  else if (CHECK) report('warn', `${c.file} would change`, changes.join('; '));
  else if (DRY) report('info', `would set in ${c.file}`, changes.join('; '));
  else {
    mkdirSync(BHOME, { recursive: true, mode: 0o700 });
    if (c.existed) { const bak = `${c.file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`; writeFileSync(bak, c.raw, { mode: 0o600 }); report('info', 'backup', bak); }
    writeFileAtomic(c.file, `${JSON.stringify(c.cfg, null, 2)}\n`, 0o600);
    report('ok', `updated ${c.file}`, changes.join('; '));
  }
  report(webState ? 'ok' : 'todo', webState ? `approvals from the web UI: ${webState === 'daemon' ? 'enabled, checked by the approval daemon' : 'enabled (simple mode: passphrase + passkey)'}` : 'approvals from the web UI are OFF (read only)', webState ? '' : 'run this installer again and choose an approval mode');
  return { mode: webState === 'daemon' ? 'daemon' : 'simple', changed: changes.length > 0 };
}

// Passkey store of the simple (in-process) mode: a store enrolled by an older version is not sealed and
// its passkeys are refused until it is sealed with the approver passphrase. Only labels and dates are
// shown; the seal itself is done by "kelvyron web credentials seal" (asks the passphrase).
async function passkeyStore(mode) {
  if (mode === 'daemon') return;
  let state; let creds = [];
  try {
    const { readWebStore, storeIntegrity } = await import('../runtime/security/web-credentials.mjs');
    const s = readWebStore({ ...process.env, ...envPairs({ HOME: BHOME }) });
    state = storeIntegrity(s); creds = (s.credentials ?? []).map((c) => `${c.label} (enrolled ${String(c.createdAt).slice(0, 16).replace('T', ' ')})`);
  } catch (e) { report('warn', 'passkey store', `could not be read: ${e.message}`); return; }
  if (state === 'EMPTY') { report('info', 'no passkey enrolled yet'); return; }
  if (state === 'LOCKED') { report('ok', `passkey store sealed (${creds.length} passkey(s))`); return; }
  if (state === 'TAMPERED') { report('bad', 'the passkey store fails its seal check', 'review: kelvyron web credentials list, revoke what you do not recognise, then: kelvyron web credentials seal'); return; }
  // UNSEALED
  console.log(`  The passkey store is not sealed yet (enrolled before sealing existed); passkeys are refused until it is.\n  Passkeys in it: ${creds.join('; ')}`);
  if (CHECK || DRY || !interactive || !(await yesNo('Do you recognise every passkey above, and seal the store now? (asks your approver passphrase)', true))) {
    report('todo', 'passkey store not sealed', 'review: kelvyron web credentials list, then run: kelvyron web credentials seal'); return;
  }
  const r = run(process.execPath, [CLI, 'web', 'credentials', 'seal'], { stdio: 'inherit', env: cleanEnv(), timeout: 0 });
  report(r.status === 0 ? 'ok' : 'todo', r.status === 0 ? 'passkey store sealed' : 'passkey store not sealed', r.status === 0 ? 'sign in again in the web UI' : 'run: kelvyron web credentials seal');
}

async function passphrase(mode) {
  section('5. Approver passphrase');
  if (mode === 'daemon') { report('info', 'held by the approval daemon', `change it with: ${DAEMON.setPassphrase}`); return; }
  let set = false;
  try { const { isApproverConfigured } = await import('../runtime/security/approver-secret.mjs'); set = isApproverConfigured({ ...process.env, ...envPairs({ HOME: BHOME }) }); } catch (e) { report('warn', 'could not read the passphrase state', e.message); }
  if (set) { report('ok', 'an approver passphrase is set'); return; }
  if (CHECK || DRY || !interactive) { report('todo', 'no approver passphrase yet', 'run in your terminal: kelvyron approval passphrase'); return; }
  console.log('  Choose the approver passphrase: it is asked for every protected decision (and when enrolling a passkey).');
  const p = run(process.execPath, [CLI, 'approval', 'passphrase'], { stdio: 'inherit', env: cleanEnv() });
  report(p.status === 0 ? 'ok' : 'todo', p.status === 0 ? 'approver passphrase set' : 'passphrase not set', p.status === 0 ? '' : 'run later: kelvyron approval passphrase');
}

// ---------------------------------------------------------------------------------------------
// A server without a project keeps its own data here (the same folder "kelvyron serve --no-project" uses).
const SERVER_DIR = join(BHOME, 'server');
function unitText(project) {
  const env = [`PATH=${process.env.PATH}`];
  if (envValue(process.env, 'HOME')) env.push(`KELVYRON_HOME=${envValue(process.env, 'HOME')}`);
  if (process.env.CLAUDE_CONFIG_DIR) env.push(`CLAUDE_CONFIG_DIR=${process.env.CLAUDE_CONFIG_DIR}`);
  if (process.env.CODEX_HOME) env.push(`CODEX_HOME=${process.env.CODEX_HOME}`);
  const q = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return `${MARKER}
[Unit]
Description=KELVYRON web UI (local only, http://localhost:${PORT}/)
Documentation=file://${REPO}/docs/frontend.md

[Service]
Type=simple
WorkingDirectory=${project ?? HOME}
ExecStart=${q(process.execPath)} ${q(CLI)} serve --port ${PORT}${project ? '' : ' --no-project'}
${env.map((e) => `Environment=${q(e)}`).join('\n')}
Restart=on-failure
RestartSec=3
TimeoutStopSec=20

[Install]
WantedBy=default.target
`;
}
// The service installed before the rename (bootstrap-web.service): stopped, disabled and removed when
// this installer wrote it, so the new one can take its port. A unit someone else wrote is left alone.
// Returns false when the install must stop.
function replaceLegacyUnit() {
  if (!existsSync(LEGACY_UNIT_FILE)) return true;
  if (!ours(readFileSync(LEGACY_UNIT_FILE, 'utf8'))) { report('warn', LEGACY_UNIT_FILE, 'not written by this installer; left untouched (stop it yourself if it uses the same port)'); return true; }
  if (CHECK) { report('warn', LEGACY_UNIT_FILE, `the service under its former name; the installer replaces it with ${UNIT}`); return true; }
  if (DRY) { report('info', `would stop, disable and remove ${LEGACY_UNIT}, replaced by ${UNIT}`); return true; }
  const r = systemctl('disable', '--now', LEGACY_UNIT);
  if (r.status !== 0) { report('bad', `systemctl --user disable --now ${LEGACY_UNIT}`, (r.stderr || '').trim()); return false; }
  unlinkSync(LEGACY_UNIT_FILE); systemctl('daemon-reload');
  report('ok', `stopped and removed ${LEGACY_UNIT}`, `replaced by ${UNIT}`);
  return true;
}

async function service() {
  section('6. Web UI service');
  if (!LINUX) { report('info', `no service on ${OS_NAME}`, `start it by hand: kelvyron serve --no-project --port ${PORT}`); return null; }
  if (has('--no-service')) { report('info', 'skipped (--no-service)', `start it by hand: kelvyron serve --no-project --port ${PORT}`); return null; }
  const sysd = NO_SYSTEMCTL || (which('systemctl') && run('systemctl', ['--user', 'show-environment']).status === 0);
  if (!sysd) { report('warn', 'systemd user services are not available here', `start it by hand: kelvyron serve --no-project --port ${PORT}`); return null; }
  // Without --project the service has no project of its own: every registered project is shown.
  let project = opt('--project', null);
  const serves = () => (project ? `serves ${project} and every registered project` : 'serves every registered project');
  if (project) project = resolve(project.replace(/^~(?=\/|$)/, HOME));
  if (project && !existsSync(project)) { report('bad', project, 'folder not found'); return null; }
  if (project && !['.kelvyron', '.bootstrap'].some((n) => existsSync(join(project, n)))) {
    if (CHECK || DRY || !(await yesNo(`${project} is not a KELVYRON project yet. Run "kelvyron init" there?`, true))) { report('todo', `${project} is not initialized`, `run: cd ${project} && kelvyron init`); return null; }
    const r = run(process.execPath, [CLI, 'init'], { cwd: project, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) { report('bad', 'kelvyron init', (r.stderr || r.stdout).trim().split('\n').slice(-2).join(' | ')); return null; }
    report('ok', `initialized ${project}`);
  }
  const want = unitText(project);
  const cur = existsSync(UNIT_FILE) ? readFileSync(UNIT_FILE, 'utf8') : null;
  if (cur && !ours(cur) && !has('--force')) { report('bad', UNIT_FILE, 'exists and was not written by this installer; left untouched'); return null; }
  if (!replaceLegacyUnit()) return null;
  const active = !NO_SYSTEMCTL && run('systemctl', ['--user', 'is-active', UNIT]).stdout.trim() === 'active';
  if (CHECK) {
    report(cur === want ? 'ok' : 'warn', UNIT_FILE, cur === want ? serves() : cur ? 'out of date (re-run the installer)' : 'not installed');
    report(active ? 'ok' : 'warn', `service ${UNIT}`, active ? 'running' : 'not running');
    return { project: project ?? SERVER_DIR, port: PORT, started: active };
  }
  if (DRY) { report('info', `would write ${UNIT_FILE} and start it`, `${serves()} on port ${PORT}`); return null; }
  // Another "kelvyron serve" (started by hand) holding the port is never stopped by this script.
  if (!active) {
    const h = await health(PORT, 1500);
    if (h.up) { report('bad', `port ${PORT} is already used by another "kelvyron serve"`, 'stop it (Ctrl+C in its terminal), then run this installer again'); return null; }
  }
  mkdirSync(UNIT_DIR, { recursive: true, mode: 0o755 });
  if (!project) mkdirSync(SERVER_DIR, { recursive: true, mode: 0o700 });
  if (cur !== want) { writeFileAtomic(UNIT_FILE, want, 0o644); report('ok', `${cur ? 'updated' : 'created'} ${UNIT_FILE}`, serves()); }
  else report('ok', UNIT_FILE, serves());
  for (const a of [['daemon-reload'], ['enable', UNIT]]) {
    const r = systemctl(...a);
    if (r.status !== 0) { report('bad', `systemctl --user ${a.join(' ')}`, (r.stderr || '').trim()); return null; }
  }
  // Restart (not just start) so an update of the code or the config is picked up.
  const r = systemctl('restart', UNIT);
  if (r.status !== 0) { report('bad', `systemctl --user restart ${UNIT}`, (r.stderr || '').trim()); return null; }
  report('ok', `service ${UNIT} enabled and (re)started`, 'starts at login, restarts on failure; logs: journalctl --user -u kelvyron-web -f');
  if (!project) report('info', 'projects', 'add one with "kelvyron init" in its folder: it appears in the web UI');
  return { project: project ?? SERVER_DIR, port: PORT, started: true };
}

async function verify(svc, mode) {
  section('7. Check');
  const v = bootstrapCli(['version']);
  report(v.status === 0 ? 'ok' : 'bad', 'kelvyron version', (v.stdout || v.stderr).trim());
  if (!svc?.started || NO_SYSTEMCTL) return;
  const h = await health(svc.port, CHECK ? 3000 : 20000);
  if (!h.up) { report('bad', `web UI not answering on http://localhost:${svc.port}/`, 'see: journalctl --user -u kelvyron-web -n 50'); return; }
  report(h.ui ? 'ok' : 'warn', `web UI: http://localhost:${svc.port}/`, h.ui ? 'answering' : 'API up but the UI is not built');
  const st = bootstrapCli(['web', 'status', '--json'], { cwd: svc.project });
  let ws = null; try { ws = JSON.parse(st.stdout); ws = ws.data ?? ws; } catch { /* below */ }
  if (!ws) { report('warn', 'web status', (st.stderr || '').trim().split('\n')[0]); return; }
  report(ws.decisions ? 'ok' : 'warn', 'approvals from the web UI', ws.decisions ? `enabled (${ws.mode})` : 'read only: re-run the installer and choose an approval mode');
  if (ws.enrolledCount > 0) { report('ok', `${ws.enrolledCount} passkey(s) enrolled`); return; }
  if (CHECK || !interactive) { report('todo', 'no passkey enrolled yet', 'run: kelvyron web enroll, then open the web UI and choose "Enroll a passkey"'); return; }
  if (await yesNo('No passkey yet. Open an enrollment now?', true)) {
    run(process.execPath, [CLI, 'web', 'enroll'], { cwd: svc.project, stdio: 'inherit', env: cleanEnv() });
    console.log(`  Open ${C.b}http://localhost:${svc.port}/login${C.off}, choose "Enroll a passkey", type the code above and your ${mode === 'daemon' ? 'approval daemon' : 'approver'} passphrase.`);
  }
}

// ---------------------------------------------------------------------------------------------
async function uninstall() {
  section('Uninstall (your projects, KELVYRON_HOME and the global config are kept)');
  let any = false;
  for (const [unit, file] of [[UNIT, UNIT_FILE], [LEGACY_UNIT, LEGACY_UNIT_FILE]]) {
    if (!existsSync(file)) continue;
    any = true;
    if (!ours(readFileSync(file, 'utf8'))) report('warn', file, 'not written by this installer; left untouched');
    else if (DRY) report('info', `would stop, disable and remove ${unit}`);
    else {
      systemctl('disable', '--now', unit);
      unlinkSync(file); systemctl('daemon-reload');
      report('ok', `removed ${unit}`);
    }
  }
  if (!any) report('ok', 'no web UI service installed');
  for (const file of [LAUNCHER, ALIAS]) {
    if (existsSync(file)) {
      if (!ours(readFileSync(file, 'utf8'))) report('warn', file, 'not written by this installer; left untouched');
      else if (DRY) report('info', `would remove ${file}`);
      else { unlinkSync(file); report('ok', `removed ${file}`); }
    } else report('ok', `no ${basename(file)} launcher installed`);
  }
  report('info', 'the approval daemon (if installed) is removed separately', `sudo ${join(REPO, 'scripts', 'uninstall-approver-identity.sh')}`);
}

async function main() {
  console.log(`${C.b}KELVYRON installer${C.off} ${C.dim}(${REPO}; KELVYRON_HOME ${BHOME})${C.off}${CHECK ? ' -- check only, nothing is changed' : DRY ? ' -- dry run' : ''}`);
  if (inAgent && !CHECK && !DRY) {
    console.error(`\nRun the installer in your own terminal, not inside an agent session (${inAgent} is set): it asks for your passphrase and starts the web UI.`);
    return 2;
  }
  if (has('--uninstall')) { await uninstall(); return 0; }
  if (!system()) { section(`${C.bad}Nothing was installed${C.off}`); return 1; }
  const found = prerequisites();
  if (found.fatal) report('warn', 'some prerequisites are missing', 'the installation continues; fix the FAIL lines above for agent missions');
  frontend();
  command();
  const cfg = await configure(found);
  if (cfg) { await passphrase(cfg.mode); await passkeyStore(cfg.mode); }
  const svc = cfg ? await service() : null;
  await verify(svc, cfg?.mode ?? 'simple');
  rl?.close();
  const bad = results.filter((r) => r.level === 'bad').length; const todo = results.filter((r) => r.level === 'todo' || r.level === 'warn').length;
  section(bad ? `${C.bad}Done with ${bad} problem(s)${C.off}` : todo ? `${C.warn}Done; ${todo} item(s) to look at above${C.off}` : `${C.ok}Everything is in place${C.off}`);
  if (svc?.started) console.log(`  Web UI: http://localhost:${svc.port}/   (service: systemctl --user status kelvyron-web)\n  Update after a code change: node scripts/install.mjs   Diagnose: node scripts/install.mjs --check`);
  return bad ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (e) => { console.error(e?.stack ?? e); process.exitCode = 1; });
