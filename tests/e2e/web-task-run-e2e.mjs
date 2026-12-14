#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// End-to-end check of starting an analysis task from the web UI (cycle 2.17). NOT part of "npm test".
//
// Same harness as web-e2e.mjs (headless Chrome over CDP, CDP virtual authenticator, approval daemon
// under a private temp home, everything in one temp directory, browser limited to localhost). The
// scenario is the one reported from real use: a project with no AI provider API key, an "analysis"
// task started from the task page. Expected: the plan says it runs as a read-only Claude Code mission
// (not on the local model), the start asks for the agent.execute approval, the approval is granted
// with a passkey step-up, the second start runs the mission, and the execution panel shows it live
// and then its outcome.
//
// Default: the scripted fake Claude Code CLI (no paid provider). --live: the real Claude Code CLI with
// the user's existing login (read-only copy made by KELVYRON), capped by maxBudgetUsd (default 1);
// only with explicit authorization, it spends real money.
//
// Usage: npm --prefix frontend run build && TMPDIR=/tmp node tests/e2e/web-task-run-e2e.mjs [--live] [--budget USD] [--out DIR] [--keep] [--chrome PATH]
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, rmSync, copyFileSync, lstatSync } from 'node:fs';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO, 'runtime', 'cli', 'index.mjs');
const APPROVERD = join(REPO, 'runtime', 'cli', 'approverd.mjs');
const FAKE_AGENT = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');
const FAKE_SECRET_TOOL = join(REPO, 'tests', 'fixtures', 'fake-bin', 'secret-tool');
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const KEEP = args.includes('--keep');
const CHROME = opt('--chrome', '/usr/bin/google-chrome');
const PASS = 'e2e passphrase: correct horse battery staple';
const LIVE = args.includes('--live');
const BUDGET = Number(opt('--budget', '1'));
void randomBytes;

if (!existsSync(join(REPO, 'frontend', 'dist', 'index.html'))) { console.error('Build the frontend first: npm --prefix frontend run build'); process.exit(2); }
if (!existsSync(CHROME)) { console.error(`Chrome not found at ${CHROME} (use --chrome PATH)`); process.exit(2); }

const base = mkdtempSync(join(tmpdir(), 'bs-e2e-'));
const OUT = resolve(opt('--out', join(base, 'out'))); mkdirSync(OUT, { recursive: true });
const dirs = { home: join(base, 'home'), project: join(base, 'project'), daemon: join(base, 'daemon'), etc: join(base, 'etc'), run: join(base, 'run'), chrome: join(base, 'chrome-profile'), logs: join(base, 'logs') };
for (const d of [dirs.home, dirs.project, dirs.logs]) mkdirSync(d, { recursive: true, mode: 0o700 });
mkdirSync(dirs.etc, { mode: 0o755 }); mkdirSync(dirs.run, { mode: 0o750 }); mkdirSync(dirs.chrome, { mode: 0o700 });

const result = { startedAt: new Date().toISOString(), base, out: OUT, chrome: null, port: null, steps: [], leaks: {}, ok: false };
const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let shot = 0;

// ---------------------------------------------------------------------------------------------
// Processes

const ENV = {
  PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', TMPDIR: process.env.TMPDIR || '/tmp',
  KELVYRON_HOME: dirs.home, CODEX_HOME: join(dirs.home, 'codex-home'),
  // No AI provider key in the environment (the reported situation). Live: the real Claude Code login
  // (CLAUDE_CONFIG_DIR only if the caller has one) and the local Ollama as configured on this host, so
  // the executor choice is made exactly as in real use. Default: no live provider at all.
  ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '', XAI_API_KEY: '', BRAVE_API_KEY: '',
  ...(LIVE ? (process.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR } : {}) : { CLAUDE_CONFIG_DIR: join(dirs.home, 'claude-config'), OLLAMA_HOST: 'http://127.0.0.1:9', FAKE_MODE: 'ok' }),
  KELVYRON_SECRET_TOOL: FAKE_SECRET_TOOL, FAKE_SECRET_TOOL_STORE: join(base, 'fake-keyring.json'),
};
function freePort() {
  return new Promise((ok, ko) => {
    const s = createServer(); s.once('error', ko);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
  });
}
function cli(argv, { json = true } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...argv, ...(json ? ['--json'] : [])], { cwd: dirs.project, env: ENV, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`kelvyron ${argv.join(' ')} failed (${r.status}): ${r.stderr || r.stdout}`);
  if (!json) return r.stdout;
  const parsed = JSON.parse(r.stdout);
  return parsed.data ?? parsed;
}
function start(name, cmd, argv, { cwd = REPO, env = ENV, ready = null } = {}) {
  const log = join(dirs.logs, `${name}.log`);
  const child = spawn(cmd, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let text = '';
  const onData = (d) => { text += d; writeFileSync(log, text); };
  child.stdout.on('data', onData); child.stderr.on('data', onData);
  const proc = { name, child, log, get text() { return text; }, exited: false };
  child.once('exit', () => { proc.exited = true; });
  children.push(proc);
  return (async () => {
    if (ready) {
      for (let i = 0; i < 400 && !ready.test(text); i++) { if (proc.exited) break; await sleep(25); }
      if (!ready.test(text)) throw new Error(`${name} did not start: ${text.slice(-800)}`);
    }
    return proc;
  })();
}
async function stop(proc) {
  if (!proc || proc.exited) return;
  const gone = new Promise((r) => proc.child.once('exit', r));
  try { process.kill(-proc.child.pid, 'SIGTERM'); } catch { /* already gone */ }
  const t = await Promise.race([gone.then(() => 'ok'), sleep(8000).then(() => 'timeout')]);
  if (t === 'timeout') { try { process.kill(-proc.child.pid, 'SIGKILL'); } catch { /* already gone */ } await gone; }
}

// ---------------------------------------------------------------------------------------------
// Chrome DevTools Protocol (flat sessions over one browser WebSocket)

class Cdp {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.listeners = []; }
  open() {
    return new Promise((ok, ko) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = () => ok();
      this.ws.onerror = (e) => ko(new Error(`CDP socket error: ${e.message ?? e.type}`));
      this.ws.onmessage = (m) => {
        const msg = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data).toString('utf8'));
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve: r, reject: j, method } = this.pending.get(msg.id); this.pending.delete(msg.id);
          if (msg.error) j(new Error(`${method}: ${msg.error.message}`)); else r(msg.result);
        } else if (msg.method) for (const l of this.listeners) l(msg);
      };
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((r, j) => { this.pending.set(id, { resolve: r, reject: j, method }); this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
  }
  on(fn) { this.listeners.push(fn); }
  close() { try { this.ws.close(); } catch { /* closed */ } }
}

let cdp; let sid; let origin;
const responses = []; // { url, status, body }
const consoleErrors = [];
const s = (method, params) => cdp.send(method, params, sid);
const SIGNED_IN = `fetch('/api/v1/session', { credentials: 'same-origin' }).then((r) => r.json()).then((x) => x.kind === 'human')`;

async function evaluate(expression) {
  const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(`page script failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
async function waitFor(what, expression, ms = 15000) {
  const end = Date.now() + ms; let last;
  for (;;) {
    try { last = await evaluate(expression); if (last) return last; } catch (e) { last = e.message; }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)?.slice(0, 300)})`);
    await sleep(150);
  }
}
async function goto(path) {
  await s('Page.navigate', { url: `${origin}${path}` });
  await waitFor(`page ${path}`, `document.readyState === 'complete' && !!document.querySelector('#root') && document.querySelector('#root').children.length > 0`);
  await sleep(400);
}
// Page helpers: find elements by visible text or label, type with real keyboard input events.
const HELPERS = `
  window.__e2e = {
    byText(sel, text) { return [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(text) && !e.closest('[hidden]')); },
    byLabel(text, scope) { const l = [...(scope ?? document).querySelectorAll('label')].find((x) => x.textContent.trim().startsWith(text)); return l && (l.querySelector('input,textarea,select') ?? (l.htmlFor && document.getElementById(l.htmlFor))); },
  }`;
async function click(sel, text) {
  await waitFor(`enabled "${text}"`, `(${HELPERS}, (() => { const e = window.__e2e.byText(${JSON.stringify(sel)}, ${JSON.stringify(text)}); return !!e && !e.disabled; })())`);
  await evaluate(`(() => { const e = window.__e2e.byText(${JSON.stringify(sel)}, ${JSON.stringify(text)}); e.scrollIntoView({ block: 'center' }); e.click(); return true; })()`);
}
async function type(label, value, { formLabel = null } = {}) {
  const scope = formLabel ? `document.querySelector('form[aria-label=${JSON.stringify(formLabel)}]')` : 'document';
  await waitFor(`field "${label}"`, `(${HELPERS}, (() => { const e = window.__e2e.byLabel(${JSON.stringify(label)}, ${scope}); return !!e && !e.disabled; })())`);
  await evaluate(`(() => { const e = window.__e2e.byLabel(${JSON.stringify(label)}, ${scope}); e.scrollIntoView({ block: 'center' }); e.focus(); if (e.select) e.select(); return true; })()`);
  await s('Input.insertText', { text: value });
}
async function screenshot(name) {
  const r = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const file = join(OUT, `${String(++shot).padStart(2, '0')}-${name}.png`);
  writeFileSync(file, Buffer.from(r.data, 'base64'));
  return file;
}
async function step(name, fn) {
  const t0 = Date.now(); const rec = { name, ok: false };
  result.steps.push(rec);
  process.stdout.write(`- ${name} ... `);
  try { rec.detail = (await fn()) ?? null; rec.ok = true; process.stdout.write('ok\n'); }
  catch (e) { rec.error = e.message; process.stdout.write(`FAILED: ${e.message}\n`); }
  rec.ms = Date.now() - t0;
  try { rec.screenshot = await screenshot(name); } catch { /* page gone */ }
  if (!rec.ok) throw Object.assign(new Error(`step "${name}" failed`), { step: true });
  return rec.detail;
}
// The approval as listed by the API (there is no single-approval GET).
const approvalJs = (id) => `fetch('/api/v1/approvals?limit=200', { credentials: 'same-origin' }).then((r) => r.json()).then((l) => (l.items ?? l.data ?? l).find((a) => a.id === ${JSON.stringify(id)}) ?? null)`;
async function apiSession() {
  return evaluate(`fetch('/api/v1/session', { credentials: 'same-origin' }).then((r) => r.json())`);
}


async function main() {
  const { initApproverHome, setDaemonPassphrase } = await import('../../runtime/security/approverd.mjs');
  const { createEnrollmentCode } = await import('../../runtime/security/web-credentials.mjs');
  let port; do port = await freePort(); while (port === 4173);
  origin = `http://localhost:${port}`; result.port = port; result.live = LIVE;

  const { publicKeyFile } = initApproverHome(dirs.daemon);
  setDaemonPassphrase(dirs.daemon, PASS);
  const pubFile = join(dirs.etc, 'approver.pub'); copyFileSync(publicKeyFile, pubFile);
  const socket = join(dirs.run, 'approverd.sock');
  await start('approverd', process.execPath, [APPROVERD, 'serve', '--home', dirs.daemon, '--socket', socket, '--rp-id', 'localhost', '--origin', origin], { ready: /listening/ });

  // Global config like the reported one (default agent provider claude-code, nothing else), plus the
  // test approver daemon. Live: the real CLI with a per-mission budget cap. Default: the fake CLI.
  const claude = LIVE ? { maxBudgetUsd: BUDGET } : { command: process.execPath, commandArgs: [FAKE_AGENT, 'claude'] };
  writeFileSync(join(dirs.home, 'config.json'), `${JSON.stringify({
    configVersion: '2.1',
    security: { approver: { mode: 'daemon', socket, publicKeyFile: pubFile, insecureAllowSameUid: true }, ...(LIVE ? {} : { agentEnvPassthrough: ['FAKE_*'] }) },
    providers: { agents: { default: 'claude-code', 'claude-code': claude } },
  }, null, 2)}\n`, { mode: 0o600 });

  writeFileSync(join(dirs.project, 'README.md'), '# Notes app\n\nA tiny command line notes app. Usage: `node notes.js add "text"` and `node notes.js list`.\n');
  writeFileSync(join(dirs.project, 'notes.js'), "const fs = require('fs');\nconst [cmd, ...rest] = process.argv.slice(2);\nconst file = 'notes.json';\nconst notes = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];\nif (cmd === 'add') { notes.push(rest.join(' ')); fs.writeFileSync(file, JSON.stringify(notes)); }\nelse if (cmd === 'list') notes.forEach((n, i) => console.log(`${i + 1}. ${n}`));\n");
  const git = (...a) => { const r = spawnSync('git', a, { cwd: dirs.project, encoding: 'utf8', env: { ...ENV, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' } }); if (r.status !== 0) throw new Error(r.stderr); };
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'Initial commit');
  cli(['init', '--name', 'e2e-task-run', '--objective', 'Start an analysis task from the web UI']);
  const task = cli(['task', 'create', '--title', 'Review the notes app', '--objective', 'Read README.md and notes.js and list at most three concrete weaknesses of notes.js (error handling, data safety, usability), each with a one-line fix. Keep the answer short. Do not modify any file.', '--type', 'analysis', '--criteria', 'At most three weaknesses, each with a one-line fix']);
  result.fixture = { taskId: task.id, type: 'analysis' };
  const filesBefore = spawnSync('git', ['status', '--porcelain'], { cwd: dirs.project, encoding: 'utf8' }).stdout;

  await start('serve', process.execPath, [CLI, 'serve', '--port', String(port), '--origin', origin], { cwd: dirs.project, ready: /KELVYRON API listening/ });

  const chrome = await start('chrome', CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dirs.chrome}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update',
    '--disable-domain-reliability', '--disable-client-side-phishing-detection', '--disable-features=Translate,OptimizationHints,MediaRouter,AutofillServerCommunication',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--password-store=basic', '--window-size=1400,1000', 'about:blank',
  ], { ready: /DevTools listening on ws:\/\// });
  cdp = new Cdp(chrome.text.match(/DevTools listening on (ws:\/\/\S+)/)[1]); await cdp.open();
  result.chrome = (await cdp.send('Browser.getVersion')).product;
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
  cdp.on((m) => { if (m.sessionId === sid && m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' ')); });
  await s('Page.enable'); await s('Runtime.enable');
  await s('WebAuthn.enable', { enableUI: false });
  await s('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });

  await step('enroll-passkey', async () => {
    const { code } = createEnrollmentCode(ENV);
    await goto('/login');
    await type('Enrollment code', code, { formLabel: 'Enroll a passkey' });
    await type('Approver passphrase', PASS, { formLabel: 'Enroll a passkey' });
    await type('Name for this passkey', 'cdp virtual authenticator', { formLabel: 'Enroll a passkey' });
    await click('button', 'Create passkey');
    await waitFor('a human session', SIGNED_IN);
  });

  const taskApi = `fetch('/api/v1/tasks/${task.id}', { credentials: 'same-origin' }).then((r) => r.json())`;
  await step('task-page-shows-plan', async () => {
    await goto(`/tasks?id=${encodeURIComponent(task.id)}`);
    const plan = await waitFor('the execution plan', `(() => { const e = document.querySelector('[data-testid=execution-plan]'); return e ? e.innerText : null; })()`, 30000);
    const label = await evaluate(`document.querySelector('[data-testid=start-task] button').innerText`);
    if (!/read-only Claude Code mission/i.test(plan)) throw new Error(`plan does not use Claude Code: ${plan}`);
    return { plan, button: label };
  });

  let approvalHref = null;
  await step('start-asks-for-approval', async () => {
    await click('[data-testid=start-task] button', 'Start');
    approvalHref = await waitFor('an approval link', `(() => { const a = [...document.querySelectorAll('[data-testid=task-insight] a[href*="/approvals?id="], [data-testid=task-run] a[href*="/approvals?id="]')][0]; return a ? a.getAttribute('href') : null; })()`, 60000);
    const t = await evaluate(taskApi);
    return { approvalHref, taskStatus: t.task?.status ?? t.status, startability: t.startability?.code ?? null };
  });

  await step('approve-with-passkey', async () => {
    const id = new URLSearchParams(approvalHref.split('?')[1]).get('id');
    await goto(approvalHref);
    await waitFor('the agent.execute approval', `document.body.innerText.includes('agent.execute') && !!document.querySelector('[data-testid=approval-decision]')`);
    await type('Reason', 'e2e: run the read-only analysis');
    await click('[data-testid=approval-decision] button', 'Approve');
    await waitFor('verified digest', `!!document.querySelector('[data-testid=decision-confirm] [data-testid=digest-ok]')`);
    await click('[data-testid=decision-confirm] button', 'Confirm with passkey');
    await waitFor('APPROVED', `${approvalJs(id)}.then((a) => a && a.status === 'APPROVED')`, 20000);
    return { approvalId: id };
  });

  let sawRunning = null;
  await step('start-runs-and-panel-is-live', async () => {
    await goto(`/tasks?id=${encodeURIComponent(task.id)}`);
    const prev = await evaluate(`${taskApi}.then((t) => (t.executions ?? [])[0]?.id ?? null)`);
    await click('[data-testid=start-task] button', 'Start');
    const x = await waitFor('a new execution', `${taskApi}.then((t) => { const x = (t.executions ?? [])[0]; return x && x.id !== ${JSON.stringify(prev)} ? x : null; })`, 60000);
    // The panel of the new run: live while it runs (headline with a spinner and Cancel run), or
    // already finished if it was very short.
    sawRunning = await waitFor('the panel of the new run', `(() => { const e = document.querySelector('[data-testid=execution-panel]'); if (!e) return null; const t = e.innerText; return /Stopped before running/.test(t) ? null : t; })()`, 60000);
    const cancelShown = /Cancel run/.test(sawRunning);
    await screenshot('running');
    return { executionId: x.id, statusAtStart: x.status, panel: sawRunning.replace(/\s+/g, ' ').slice(0, 400), cancelShown };
  });

  await step('run-finishes-with-outcome', async () => {
    const done = await waitFor('the run to finish', `${taskApi}.then((t) => { const x = (t.executions ?? [])[0]; return x && x.status !== 'RUNNING' ? x : null; })`, LIVE ? 600000 : 90000);
    await goto(`/tasks?id=${encodeURIComponent(task.id)}`);
    const panel = await waitFor('the finished panel', `(() => { const e = document.querySelector('[data-testid=execution-panel]'); return e ? e.innerText : null; })()`, 20000);
    const t = await evaluate(taskApi);
    const out = await evaluate(`(document.querySelector('main') ?? document.body).innerText`);
    result.execution = done;
    if (done.status !== 'SUCCEEDED') throw new Error(`run ${done.status}: ${done.error ?? ''} ${done.errorClass ?? ''}`);
    if (done.executor !== 'agent' || done.selection?.provider !== 'claude-code') throw new Error(`not executed by claude-code: ${JSON.stringify(done.selection)}`);
    return { status: done.status, executor: done.executor, provider: done.selection?.provider, missionId: done.missionId, taskStatus: t.task?.status ?? t.status, taskOutcome: done.taskOutcome ?? null, panel: panel.replace(/\s+/g, ' ').slice(0, 600), page: out.replace(/\s+/g, ' ').slice(0, 1500) };
  });

  await step('mission-console-and-usage', async () => {
    const x = result.execution;
    await goto(`/missions/${encodeURIComponent(x.missionId)}`);
    const m = await waitFor('the mission', `fetch('/api/v1/missions/${x.missionId}', { credentials: 'same-origin' }).then((r) => r.json()).then((m) => m.status ? m : null)`, 20000);
    await sleep(800);
    const filesAfter = spawnSync('git', ['status', '--porcelain'], { cwd: dirs.project, encoding: 'utf8' }).stdout;
    const changed = filesAfter.split('\n').filter((l) => l && !/\.(kelvyron|bootstrap)\b/.test(l));
    if (changed.length && filesBefore !== filesAfter) throw new Error(`the read-only mission changed project files: ${changed.join(', ')}`);
    await goto('/usage');
    await waitFor('usage page', `document.body.innerText.length > 200 && !document.body.innerText.includes('Loading')`);
    const usage = await evaluate(`(document.querySelector('main') ?? document.body).innerText`);
    return { missionStatus: m.status, readOnly: m.readOnly ?? null, usage: m.usage ?? null, projectFilesChanged: changed, usagePage: usage.replace(/\s+/g, ' ').slice(0, 400) };
  });
}

let exitCode = 1;
try {
  await main();
  result.ok = result.steps.every((x) => x.ok);
  exitCode = result.ok ? 0 : 1;
} catch (e) {
  if (!e.step) result.error = e.stack ?? e.message;
  console.error(e.step ? e.message : e);
} finally {
  result.consoleErrors = consoleErrors;
  result.finishedAt = new Date().toISOString();
  cdp?.close();
  for (const p of [...children].reverse()) await stop(p);
  for (const p of children) { try { copyFileSync(p.log, join(OUT, `${p.name}.log`)); } catch { /* none */ } }
  writeFileSync(join(OUT, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\n${result.ok ? 'PASS' : 'FAIL'}: ${result.steps.filter((x) => x.ok).length}/${result.steps.length} steps. Result: ${join(OUT, 'result.json')}`);
  if (!KEEP) {
    for (const d of Object.values(dirs)) rmSync(d, { recursive: true, force: true });
    rmSync(ENV.FAKE_SECRET_TOOL_STORE, { force: true });
    if (!OUT.startsWith(`${base}/`)) rmSync(base, { recursive: true, force: true });
  } else console.log(`Kept the temp tree: ${base}`);
  process.exit(exitCode);
}
