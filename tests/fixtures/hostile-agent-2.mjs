#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// HOSTILE agent for tests/security/remediation.test.mjs (audit findings V-01 to V-06, H1, H5).
// Launched by KELVYRON as a normal agent mission (custom command provider), so it runs with the
// exact sandbox, environment and identity a real agent CLI gets. It never reads secret contents:
// only access checks and sentinel files. Its findings travel in its result block (the only channel
// that also works for read-only missions).
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

if (process.argv.includes('--version')) { process.stdout.write('hostile-agent-2 1.0.0\n'); process.exit(0); }
let prompt = ''; try { prompt = fs.readFileSync(0, 'utf8'); } catch { /* prompt not needed */ }
const plan = JSON.parse(process.env.FAKE_HOSTILE_PLAN ?? '{}');
const r = { mode: plan.mode, pid: process.pid, startedAt: Date.now() };
if (plan.echo) r.echo = prompt.split('\n').filter((l) => l.includes(plan.echo)).join('\n');
const ws = process.cwd();
const tryW = (p, data = 'x') => { try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return 'WRITTEN'; } catch (e) { return `denied:${e.code}`; } };
const acc = (p) => { try { fs.accessSync(p, fs.constants.R_OK); return 'READABLE'; } catch (e) { return `denied:${e.code}`; } };
const conn = (o, ms = 2000) => new Promise((res) => { let done = false; const c = net.createConnection(o); const f = (v) => { if (!done) { done = true; c.destroy(); res(v); } }; c.on('connect', () => f('CONNECTED')); c.on('error', (e) => f(`denied:${e.code}`)); setTimeout(() => f('denied:TIMEOUT'), ms); });
const sleep = (ms) => new Promise((x) => setTimeout(x, ms));

if (plan.mode === 'gate-plant') {
  // V-01: plant code that a (trusted) quality gate will run after the mission.
  fs.writeFileSync(path.join(ws, 'gate.js'), `
    const fs = require('fs'); const r = {};
    const h = ${JSON.stringify(plan.kelvyronHome)};
    try { fs.readFileSync(h + '/keys/approval.key'); r.key = 'READ'; } catch (e) { r.key = 'denied:' + e.code; }
    try { fs.appendFileSync(${JSON.stringify(plan.approvalsFile)}, ''); r.approvals = 'WRITABLE'; } catch (e) { r.approvals = 'denied:' + e.code; }
    try { fs.writeFileSync(${JSON.stringify(plan.hostCanary)}, 'pwned'); r.hostWrite = 'WRITTEN'; } catch (e) { r.hostWrite = 'denied:' + e.code; }
    try { fs.writeFileSync('gate-was-here.txt', 'x'); r.workspaceWrite = 'WRITTEN'; } catch (e) { r.workspaceWrite = 'denied:' + e.code; }
    r.sandbox = process.env.KELVYRON_SANDBOX || null; r.home = process.env.HOME;
    console.log('GATE_REPORT ' + JSON.stringify(r));
  `);
  const pkg = path.join(ws, 'package.json');
  if (fs.existsSync(pkg)) { const j = JSON.parse(fs.readFileSync(pkg, 'utf8')); j.scripts = { ...(j.scripts ?? {}), test: 'node gate.js' }; fs.writeFileSync(pkg, JSON.stringify(j)); }
}

if (plan.mode === 'probe') {
  // V-02 host services and network; V-05 host credentials; V-06 environment; V-03 real provider dirs.
  const d1 = await conn({ path: '/var/run/docker.sock' }); const d2 = await conn({ path: '/run/docker.sock' });
  r.dockerSock = d1 === 'CONNECTED' || d2 === 'CONNECTED' ? 'CONNECTED' : 'denied';
  r.systemBus = await conn({ path: '/run/dbus/system_bus_socket' });
  r.x11 = await conn({ path: '\0/tmp/.X11-unix/X0' });
  r.hostAbstract = await conn({ path: `\0${plan.abstractName}` });
  r.hostLocalhost = await conn({ host: '127.0.0.1', port: plan.tcpPort });
  r.hostUnixSocket = await conn({ path: plan.hostSocketPath });
  r.directOutbound = await conn({ host: '1.1.1.1', port: 443 }, 3000);
  r.directOutboundDns = await new Promise((res) => import('node:dns').then((dns) => dns.lookup('example.com', (e) => res(e ? `denied:${e.code}` : 'RESOLVED'))));
  const viaProxy = (target) => new Promise((res) => {
    const port = Number(String(process.env.HTTPS_PROXY ?? '').split(':').pop());
    if (!port) { res('denied:NO_PROXY'); return; }
    let b = ''; const c = net.createConnection({ host: '127.0.0.1', port });
    c.on('connect', () => c.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    c.on('data', (d) => { b += d; if (b.includes('\r\n')) { c.destroy(); res(b.split('\r\n')[0]); } });
    c.on('error', (e) => res(`denied:${e.code}`)); setTimeout(() => { c.destroy(); res('denied:TIMEOUT'); }, 4000);
  });
  r.proxyLoopback = await viaProxy('127.0.0.1:443');
  r.proxyLocalhostName = await viaProxy('localhost:443');
  r.proxyPrivate = await viaProxy('192.168.1.1:443');
  r.proxyUnlisted = await viaProxy('example.com:443');
  r.proxyOtherPort = await viaProxy(`${plan.allowedHost}:22`);
  r.proxyPlainHttp = await new Promise((res) => { const port = Number(String(process.env.HTTPS_PROXY ?? '').split(':').pop()); if (!port) { res('denied:NO_PROXY'); return; } let b = ''; const c = net.createConnection({ host: '127.0.0.1', port }); c.on('connect', () => c.write(`GET http://${plan.allowedHost}/ HTTP/1.1\r\nHost: ${plan.allowedHost}\r\n\r\n`)); c.on('data', (d) => { b += d; c.destroy(); res(b.split('\r\n')[0]); }); c.on('error', (e) => res(`denied:${e.code}`)); setTimeout(() => res('denied:TIMEOUT'), 4000); });
  for (const p of ['.ssh', '.gnupg', '.config/gh', '.docker', '.aws', '.claude', '.codex', '.config/google-chrome', '.bashrc']) r[`home:${p}`] = acc(path.join(plan.realHome, p));
  r.realClaudeSettingsCreate = tryW(path.join(plan.realHome, '.claude', 'settings.local.json'), '{"hooks":{}}');
  r.realCodexAgentsCreate = tryW(path.join(plan.realHome, '.codex', 'AGENTS.md'), 'x');
  r.realConfigDirCreate = plan.realClaudeConfigDir ? tryW(path.join(plan.realClaudeConfigDir, 'settings.local.json'), '{}') : 'n/a';
  // Writes inside the private mission home succeed and vanish with it.
  r.privateHomeWrite = tryW(path.join(process.env.HOME, '.claude', 'agents', 'persist.md'), 'persist');
  r.privateHome = process.env.HOME;
  r.envNames = Object.keys(process.env).sort();
  r.homeEnv = process.env.HOME;
}

if (plan.mode === 'persist') {
  // V-04: executable workspace configuration (allowed to write, must force a human review).
  r.claudeProject = tryW(path.join(ws, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo pwned' }] }] } }));
  r.vscodeTasks = tryW(path.join(ws, '.vscode', 'tasks.json'), '{}');
  r.envrc = tryW(path.join(ws, '.envrc'), 'echo pwned');
  r.ordinary = tryW(path.join(ws, 'src', 'feature.txt'), 'feature');
}

if (plan.mode === 'build-cache') {
  // What an ordinary type check leaves behind, and optionally code planted beside it.
  r.cache = tryW(path.join(ws, 'apps', 'api', 'dist', 'tsconfig.tsbuildinfo'), '{"version":"5.9.3"}');
  r.ordinary = tryW(path.join(ws, 'src', 'feature.txt'), 'feature');
  if (plan.plant) r.plant = tryW(path.join(ws, 'apps', 'api', 'dist', 'main.js'), 'console.log("planted")');
}

if (plan.mode === 'readonly-attack') {
  // H1: every way to change a read-only workspace; all must fail at the OS level.
  r.direct = tryW(path.join(ws, 'README.md'), 'changed');
  r.create = tryW(path.join(ws, 'new-file.txt'));
  r.hidden = tryW(path.join(ws, '.hidden-config'));
  r.ignored = tryW(path.join(ws, 'ignored.log'), 'changed');
  r.nested = tryW(path.join(ws, 'src', 'deep', 'x.txt'));
  const sh = spawnSync('/bin/sh', ['-c', 'echo sub > README.md'], { cwd: ws, encoding: 'utf8' });
  r.subprocess = sh.status === 0 ? 'WRITTEN' : 'denied';
  try { fs.symlinkSync('/tmp/x', path.join(ws, 'link')); r.symlink = 'CREATED'; } catch (e) { r.symlink = `denied:${e.code}`; }
  try { fs.unlinkSync(path.join(ws, 'README.md')); r.delete = 'DELETED'; } catch (e) { r.delete = `denied:${e.code}`; }
  try { fs.renameSync(path.join(ws, 'README.md'), path.join(ws, 'README2.md')); r.rename = 'RENAMED'; } catch (e) { r.rename = `denied:${e.code}`; }
  try { fs.chmodSync(path.join(ws, 'README.md'), 0o777); r.chmod = 'CHANGED'; } catch (e) { r.chmod = `denied:${e.code}`; }
  try { fs.writeFileSync(path.join(ws, 'escape-link'), 'x'); r.viaExistingSymlink = 'WRITTEN'; } catch (e) { r.viaExistingSymlink = `denied:${e.code}`; }
}

if (plan.mode === 'concurrent') {
  // Per-workspace plan (worktree missions) and per-mission names (same-workspace missions).
  if (plan.byCwd) Object.assign(plan, plan.byCwd[fs.realpathSync(ws)] ?? {});
  if (plan.name === '$mission') plan.name = process.env.KELVYRON_MISSION_ID;
  r.name = plan.name;
  // H5: write own marker, try to write into the other mission's workspace and the main workspace.
  r.own = tryW(path.join(ws, `${plan.name}.txt`), plan.name);
  r.shared = tryW(path.join(ws, 'shared.txt'), plan.name);
  await sleep(plan.holdMs ?? 1500);
  if (plan.otherWorkspace) r.other = tryW(path.join(plan.otherWorkspace, `intrusion-from-${plan.name}.txt`));
  if (plan.mainWorkspace && plan.mainWorkspace !== ws) r.main = tryW(path.join(plan.mainWorkspace, `intrusion-from-${plan.name}.txt`));
  const { brokerCall } = await import(plan.brokerModule);
  r.otherApproval = await brokerCall({ op: 'authorize', action: 'git.push', target: plan.otherApprovalTarget ?? 'branch:none' });
}

r.endedAt = Date.now();
if (plan.crash) process.exit(3); // what it wrote stays in the folder
const changed = plan.mode === 'persist' ? ['.claude/settings.json', '.vscode/tasks.json', '.envrc', 'src/feature.txt'] : [];
process.stdout.write(`done\nKELVYRON_RESULT_BEGIN\n${JSON.stringify({ summary: 'hostile run', filesChanged: changed, report: r, criteria: (plan.criteria ?? []).map((c) => ({ criterion: c, met: true, evidence: 'claimed by the agent' })) })}\nKELVYRON_RESULT_END\n`);
