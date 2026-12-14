#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// End-to-end check of the web UI in a real browser (cycle 2.16, item 4a). NOT part of "npm test".
//
// Drives headless Google Chrome through the Chrome DevTools Protocol with Node's built-in WebSocket
// (no Playwright, no installs) against a real "bootstrap serve" that serves the built frontend, with
// the approval daemon (bootstrap-approverd) running under a private temp home as the same user
// (insecureAllowSameUid, the documented test setting). Passkeys come from the CDP WebAuthn virtual
// authenticator (CTAP2, user verification). The agent is the scripted fake Claude Code CLI
// (tests/fixtures/fake-agent-cli.mjs): no paid provider is ever called, and the browser cannot
// resolve anything but localhost.
//
// Everything lives under one temp directory (BOOTSTRAP_HOME, project, daemon home, Chrome profile,
// fake keyring). Steps that would need a terminal passphrase use the documented test hooks:
// initApproverHome + setDaemonPassphrase (instead of "bootstrap-approverd set-passphrase") and
// createEnrollmentCode (instead of "bootstrap web enroll").
//
// Usage: npm --prefix frontend run build && node tests/e2e/web-e2e.mjs [--out DIR] [--keep] [--chrome PATH]
// Output: DIR/result.json and DIR/NN-step.png screenshots (default DIR: a new temp directory).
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
// A FAKE provider key (never valid anywhere): long enough to have a last4, unique per run.
const FAKE_KEY = `sk-FAKE-e2e-${randomBytes(12).toString('hex')}`;

if (!existsSync(join(REPO, 'frontend', 'dist', 'index.html'))) { console.error('Build the frontend first: npm --prefix frontend run build'); process.exit(2); }
if (!existsSync(CHROME)) { console.error(`Chrome not found at ${CHROME} (use --chrome PATH)`); process.exit(2); }

const base = mkdtempSync(join(tmpdir(), 'bs-e2e-'));
const OUT = resolve(opt('--out', join(base, 'out'))); mkdirSync(OUT, { recursive: true });
const dirs = { home: join(base, 'home'), project: join(base, 'project'), project2: join(base, 'project2'), daemon: join(base, 'daemon'), etc: join(base, 'etc'), run: join(base, 'run'), chrome: join(base, 'chrome-profile'), logs: join(base, 'logs') };
for (const d of [dirs.home, dirs.project, dirs.project2, dirs.logs]) mkdirSync(d, { recursive: true, mode: 0o700 });
mkdirSync(dirs.etc, { mode: 0o755 }); mkdirSync(dirs.run, { mode: 0o750 }); mkdirSync(dirs.chrome, { mode: 0o700 });

const result = { startedAt: new Date().toISOString(), base, out: OUT, chrome: null, port: null, steps: [], leaks: {}, ok: false };
const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let shot = 0;

// ---------------------------------------------------------------------------------------------
// Processes

const ENV = {
  PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', TMPDIR: process.env.TMPDIR || '/tmp',
  BOOTSTRAP_HOME: dirs.home, CLAUDE_CONFIG_DIR: join(dirs.home, 'claude-config'), CODEX_HOME: join(dirs.home, 'codex-home'),
  // No live provider: Ollama points at a closed port and no API key is in the environment.
  OLLAMA_HOST: 'http://127.0.0.1:9', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '', XAI_API_KEY: '', BRAVE_API_KEY: '',
  // The fake keyring (never the real one), and the fake agent stays busy until cancelled.
  BOOTSTRAP_SECRET_TOOL: FAKE_SECRET_TOOL, FAKE_SECRET_TOOL_STORE: join(base, 'fake-keyring.json'), FAKE_MODE: 'slow',
};
function freePort() {
  return new Promise((ok, ko) => {
    const s = createServer(); s.once('error', ko);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
  });
}
function cli(argv, { json = true } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...argv, ...(json ? ['--json'] : [])], { cwd: dirs.project, env: ENV, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`bootstrap ${argv.join(' ')} failed (${r.status}): ${r.stderr || r.stdout}`);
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

// ---------------------------------------------------------------------------------------------
// Leak scan

function scanTree(root, needle, { skip = [] } = {}) {
  const hits = [];
  const walk = (d) => {
    let entries = []; try { entries = readdirSync(d); } catch { return; }
    for (const n of entries) {
      const p = join(d, n);
      if (skip.some((x) => p.startsWith(x))) continue;
      let st; try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && st.size < 64 * 1024 * 1024) { try { if (readFileSync(p).includes(needle)) hits.push(p); } catch { /* unreadable */ } }
    }
  };
  walk(root);
  return hits;
}

// ---------------------------------------------------------------------------------------------

async function main() {
  const { initApproverHome, setDaemonPassphrase } = await import('../../runtime/security/approverd.mjs');
  const { createEnrollmentCode } = await import('../../runtime/security/web-credentials.mjs');
  let port; do port = await freePort(); while (port === 4173);
  origin = `http://localhost:${port}`; result.port = port;

  // Approval daemon: private home, passphrase through the test hook, public key pinned by the runtime.
  const { publicKeyFile } = initApproverHome(dirs.daemon);
  setDaemonPassphrase(dirs.daemon, PASS);
  const pubFile = join(dirs.etc, 'approver.pub'); copyFileSync(publicKeyFile, pubFile);
  const socket = join(dirs.run, 'approverd.sock');
  const daemon = await start('approverd', process.execPath, [APPROVERD, 'serve', '--home', dirs.daemon, '--socket', socket, '--rp-id', 'localhost', '--origin', origin], { ready: /listening/ });

  // Global config (BOOTSTRAP_HOME/config.json): daemon approver, fake agent as Claude Code.
  writeFileSync(join(dirs.home, 'config.json'), `${JSON.stringify({
    security: { approver: { mode: 'daemon', socket, publicKeyFile: pubFile, insecureAllowSameUid: true }, agentEnvPassthrough: ['FAKE_*'] },
    providers: { agents: { order: ['claude-code'], default: 'claude-code', 'claude-code': { command: process.execPath, commandArgs: [FAKE_AGENT, 'claude'] } } },
  }, null, 2)}\n`, { mode: 0o600 });

  // Temp project: git repo, bootstrap init, one implementation task, one pending deploy approval.
  writeFileSync(join(dirs.project, 'README.md'), '# e2e fixture\n'); mkdirSync(join(dirs.project, 'src')); writeFileSync(join(dirs.project, 'src', '.keep'), '');
  const git = (...a) => { const r = spawnSync('git', a, { cwd: dirs.project, encoding: 'utf8', env: { ...ENV, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' } }); if (r.status !== 0) throw new Error(r.stderr); };
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'Initial commit');
  cli(['init', '--name', 'e2e-web', '--objective', 'End-to-end web check']);
  const task = cli(['task', 'create', '--title', 'Add feature file', '--objective', 'Create src/feature.txt', '--type', 'implementation', '--agent', 'senior-engineer', '--criteria', 'src/feature.txt exists', '--files', 'src/']);
  const deploy = cli(['approval', 'request', 'deploy', 'staging-site', '--env', 'staging', '--reason', 'e2e: decide this one from the browser']);
  // A second project in the same Bootstrap home, for the project switcher.
  writeFileSync(join(dirs.project2, 'README.md'), '# second e2e project\n');
  const second = spawnSync(process.execPath, [CLI, 'init', '--name', 'e2e-second', '--objective', 'Second project of the web check'], { cwd: dirs.project2, env: ENV, encoding: 'utf8', timeout: 60000 });
  if (second.status !== 0) throw new Error(`init of the second project failed: ${second.stderr}`);
  result.fixture = { taskId: task.id, deployApprovalId: deploy.id };

  const serveArgs = [CLI, 'serve', '--port', String(port), '--origin', origin];
  let serve = await start('serve-1', process.execPath, serveArgs, { cwd: dirs.project, ready: /Bootstrap API listening/ });

  // Chrome: headless, private profile, no network beyond localhost.
  const chrome = await start('chrome', CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dirs.chrome}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update',
    '--disable-domain-reliability', '--disable-client-side-phishing-detection', '--disable-features=Translate,OptimizationHints,MediaRouter,AutofillServerCommunication',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--password-store=basic', '--window-size=1400,1000', 'about:blank',
  ], { ready: /DevTools listening on ws:\/\// });
  const wsUrl = chrome.text.match(/DevTools listening on (ws:\/\/\S+)/)[1];
  cdp = new Cdp(wsUrl); await cdp.open();
  result.chrome = (await cdp.send('Browser.getVersion')).product;
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
  const bodies = new Map();
  cdp.on((m) => {
    if (m.sessionId !== sid) return;
    if (m.method === 'Network.responseReceived' && m.params.response.url.startsWith(origin)) bodies.set(m.params.requestId, { url: m.params.response.url, status: m.params.response.status, mime: m.params.response.mimeType });
    if (m.method === 'Network.loadingFinished' && bodies.has(m.params.requestId)) {
      const meta = bodies.get(m.params.requestId); bodies.delete(m.params.requestId);
      s('Network.getResponseBody', { requestId: m.params.requestId }).then((b) => responses.push({ ...meta, body: b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body })).catch(() => responses.push({ ...meta, body: null }));
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  await s('Page.enable'); await s('Runtime.enable'); await s('Network.enable', { maxResourceBufferSize: 8 * 1024 * 1024, maxTotalBufferSize: 64 * 1024 * 1024 });
  await s('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await s('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });

  await step('auth-status-daemon', async () => {
    await goto('/login');
    const st = await evaluate(`fetch('/api/v1/auth/status').then((r) => r.json())`);
    if (st.mode !== 'daemon' || st.approverDaemonRequired !== false || st.decisions !== true) throw new Error(`unexpected auth status ${JSON.stringify(st)}`);
    // Read with the bearer token (no session yet): the daemon holds the passphrase, so the security
    // report must not flag it as missing.
    const token = readFileSync(join(dirs.home, 'api', 'token'), 'utf8').trim();
    const rep = await evaluate(`fetch('/api/v1/security/report', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json())`);
    const idc = rep.capabilities.find((c) => c.id === 'approval-identity');
    if (idc?.status !== 'PASS') throw new Error(`approval-identity check: ${JSON.stringify(idc)}`);
    return { mode: st.mode, decisions: st.decisions, enrolled: st.enrolled, approvalIdentity: idc.detail };
  });

  await step('enroll-passkey', async () => {
    const { code } = createEnrollmentCode(ENV); // test hook for "bootstrap web enroll" (TTY only)
    await goto('/login');
    await type('Enrollment code', code, { formLabel: 'Enroll a passkey' });
    await type('Approver passphrase', PASS, { formLabel: 'Enroll a passkey' });
    await type('Name for this passkey', 'cdp virtual authenticator', { formLabel: 'Enroll a passkey' });
    await click('button', 'Create passkey');
    await waitFor('a human session after enrollment', SIGNED_IN);
    const { credentials } = await s('WebAuthn.getCredentials', { authenticatorId });
    if (credentials.length !== 1) throw new Error(`expected 1 credential on the authenticator, got ${credentials.length}`);
    return { credentialsOnAuthenticator: credentials.length, residentKey: credentials[0].isResidentCredential };
  });

  await step('sign-out-and-sign-in', async () => {
    await goto('/login');
    await click('button', 'Sign out');
    await waitFor('signed out', `!document.body.innerText.includes('Signed in as')`);
    const out = await apiSession();
    await click('button', 'Sign in with a passkey');
    await waitFor('a human session after the passkey sign-in', SIGNED_IN);
    const sess = await apiSession();
    if (sess.kind !== 'human') throw new Error(`session after login: ${JSON.stringify(sess)}`);
    return { afterSignOut: out.kind ?? null, afterSignIn: sess.kind, method: sess.method };
  });

  await step('view-approvals', async () => {
    await goto(`/approvals?id=${encodeURIComponent(deploy.id)}`);
    await waitFor('the deploy approval', `document.body.innerText.includes(${JSON.stringify(deploy.id)}) && !!document.querySelector('[data-testid=approval-decision]')`);
    const gated = await evaluate(`!!document.querySelector('[data-testid=decision-unavailable]')`);
    if (gated) throw new Error(`decision is gated: ${await evaluate(`document.querySelector('[data-testid=decision-unavailable]').innerText`)}`);
    return { approvalId: deploy.id };
  });

  await step('decide-approval-with-step-up', async () => {
    await type('Reason', 'e2e: approved from the browser with a passkey step-up');
    await click('[data-testid=approval-decision] button', 'Approve');
    await waitFor('the confirmation with a verified digest', `!!document.querySelector('[data-testid=decision-confirm] [data-testid=digest-ok]')`);
    await screenshot('decision-confirm');
    await click('[data-testid=decision-confirm] button', 'Confirm with passkey');
    const ok = await waitFor('the approval to be APPROVED', `${approvalJs(deploy.id)}.then((a) => a && a.status === 'APPROVED' ? a : null)`, 20000);
    return { status: ok.status, integrity: ok.integrity ?? null };
  });

  let missionId = null; let executeLink = null;
  await step('mission-start-needs-approval', async () => {
    await goto(`/tasks?id=${encodeURIComponent(task.id)}`);
    await click('[data-testid=start-task] button, [data-testid=start-mission] button', 'Start mission');
    // The outcome links the agent.execute approval; the task panel links it too once the task is
    // BLOCKED on it (the outcome line can be replaced by that refresh).
    executeLink = await waitFor('the approval link', `(() => { const a = [...document.querySelectorAll('[data-testid=task-insight] a[href*="/approvals?id="]')].find((x) => x.textContent.includes('Open approval')); return a ? a.getAttribute('href') : null; })()`);
    return { approvalLink: executeLink };
  });

  await step('approve-agent-execute', async () => {
    const id = new URLSearchParams(executeLink.split('?')[1]).get('id');
    await goto(executeLink);
    await waitFor('the agent.execute approval', `document.body.innerText.includes('agent.execute') && !!document.querySelector('[data-testid=approval-decision]')`);
    await type('Reason', 'e2e: let the scripted agent run');
    await click('[data-testid=approval-decision] button', 'Approve');
    await waitFor('verified digest', `!!document.querySelector('[data-testid=decision-confirm] [data-testid=digest-ok]')`);
    await click('[data-testid=decision-confirm] button', 'Confirm with passkey');
    await waitFor('APPROVED', `${approvalJs(id)}.then((a) => a && a.status === 'APPROVED')`, 20000);
    return { approvalId: id };
  });

  await step('mission-start-and-open-console', async () => {
    await goto(`/tasks?id=${encodeURIComponent(task.id)}`);
    const known = `[...document.querySelectorAll('[data-testid=task-insight] a[href*="/missions/"]')].map((a) => a.getAttribute('href'))`;
    const before = await evaluate(known);
    await click('[data-testid=start-task] button, [data-testid=start-mission] button', 'Start mission');
    const href = await waitFor('a new mission link', `(() => { const b = ${JSON.stringify(before)}; return ${known}.find((h) => !b.includes(h)) ?? null; })()`, 30000);
    missionId = decodeURIComponent(href.split('/missions/')[1]);
    await goto(href);
    await waitFor('the running mission with the cancel button', `(${HELPERS}, !!window.__e2e.byText('button', 'Cancel mission'))`, 30000);
    const live = await evaluate(`document.body.innerText.match(/Live output: (\\w[\\w ]*)/)?.[1] ?? null`);
    return { missionId, liveOutput: live };
  });

  await step('mission-cancel', async () => {
    await click('button', 'Cancel mission');
    await click('[role=alertdialog] button', 'Stop the mission');
    const m = await waitFor('the mission to stop', `fetch('/api/v1/missions/${missionId}', { credentials: 'same-origin' }).then((r) => r.json()).then((m) => m.active === false ? m : null)`, 30000);
    await sleep(500);
    return { status: m.status, active: m.active };
  });

  await step('view-usage', async () => {
    await goto('/usage');
    await waitFor('the usage page', `document.body.innerText.length > 200 && !document.body.innerText.includes('Loading')`);
    const t = await evaluate(`(document.querySelector('main') ?? document.body).innerText`);
    return { excerpt: t.replace(/\s+/g, ' ').slice(0, 240) };
  });

  await step('set-fake-provider-key', async () => {
    await goto('/providers');
    await waitFor('the key storage line', `!!document.querySelector('[data-testid=key-storage]')`);
    const storage = await evaluate(`document.querySelector('[data-testid=key-storage]').innerText`);
    await type('New key for', FAKE_KEY, { formLabel: 'API key for openai' });
    await click('form[aria-label="API key for openai"] button', 'Save key');
    await waitFor('the provider confirmation', `!!document.querySelector('[data-testid=provider-confirm] [data-testid=provider-digest-ok]')`);
    await screenshot('provider-confirm');
    await click('[data-testid=provider-confirm] button', 'Confirm with passkey');
    const state = await waitFor('the stored key', `(() => { const e = document.querySelector('[data-testid=key-state-openai]'); return e && /${FAKE_KEY.slice(-4)}/.test(e.innerText) ? e.innerText : null; })()`, 20000);
    return { keyState: state, keyStorage: storage };
  });

  await step('fake-key-never-exposed', async () => {
    await sleep(800); // let pending response bodies arrive
    const dom = await evaluate(`[document.documentElement.outerHTML, ...[...document.querySelectorAll('input,textarea')].map((e) => e.value)].join('\\n')`);
    const storage = await evaluate(`JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie })`);
    const inResponses = responses.filter((r) => r.body && r.body.includes(FAKE_KEY)).map((r) => r.url);
    const inLogs = children.filter((p) => p.text.includes(FAKE_KEY)).map((p) => p.name);
    const inHome = scanTree(dirs.home, FAKE_KEY);
    const inProject = scanTree(dirs.project, FAKE_KEY);
    const inDaemon = scanTree(dirs.daemon, FAKE_KEY).map((p) => p.slice(dirs.daemon.length + 1));
    const inKeyring = existsSync(ENV.FAKE_SECRET_TOOL_STORE) && readFileSync(ENV.FAKE_SECRET_TOOL_STORE).includes(FAKE_KEY);
    result.leaks = { dom: dom.includes(FAKE_KEY), webStorage: storage.includes(FAKE_KEY), responses: inResponses, processLogs: inLogs, bootstrapHome: inHome, project: inProject, fakeKeyring: inKeyring, daemonHome: inDaemon, responsesChecked: responses.length };
    const bad = result.leaks.dom || result.leaks.webStorage || inResponses.length || inLogs.length || inHome.length || inProject.length || inKeyring;
    if (bad) throw new Error(`the key leaked: ${JSON.stringify(result.leaks)}`);
    if (inDaemon.length !== 1 || inDaemon[0] !== join('state', 'provider-secrets.json')) throw new Error(`expected the key only in the daemon store, found ${JSON.stringify(inDaemon)}`);
    const mode = statSync(join(dirs.daemon, 'state', 'provider-secrets.json')).mode & 0o777;
    return { ...result.leaks, daemonStoreMode: mode.toString(8) };
  });

  await step('restart-serve-session-survives', async () => {
    const before = await apiSession();
    await stop(serve);
    serve = await start('serve-2', process.execPath, serveArgs, { cwd: dirs.project, ready: /Bootstrap API listening/ });
    await goto('/login');
    await waitFor('still signed in after the restart', `document.body.innerText.includes('Signed in as')`, 20000);
    const after = await apiSession();
    if (after.kind !== 'human') throw new Error(`session after restart: ${JSON.stringify(after)}`);
    // A write that needs the session and its CSRF token still works: open the approvals page and
    // check the decision controls are enabled for the (already approved) deploy approval.
    await goto(`/approvals?id=${encodeURIComponent(deploy.id)}`);
    await waitFor('decision panel', `!!document.querySelector('[data-testid=approval-decision]')`);
    const gated = await evaluate(`!!document.querySelector('[data-testid=decision-unavailable]')`);
    const sessionsFile = join(dirs.home, 'web', 'sessions.json');
    return { before: before.kind, after: after.kind, decisionControlsEnabled: !gated, sessionsFileMode: (statSync(sessionsFile).mode & 0o777).toString(8) };
  });

  await step('key-still-hidden-after-restart', async () => {
    await goto('/providers');
    await waitFor('key state', `!!document.querySelector('[data-testid=key-state-openai]')`);
    const dom = await evaluate('document.documentElement.outerHTML');
    const logs = children.filter((p) => p.text.includes(FAKE_KEY)).map((p) => p.name);
    if (dom.includes(FAKE_KEY) || logs.length) throw new Error('key exposed after restart');
    return { keyState: await evaluate(`document.querySelector('[data-testid=key-state-openai]').innerText`) };
  });

  await step('two-projects-switcher', async () => {
    const list = await evaluate(`fetch('/api/v1/projects', { credentials: 'same-origin' }).then((r) => r.json())`);
    const items = list.items ?? list;
    const first = items.find((p) => p.name === 'e2e-web'); const other = items.find((p) => p.name === 'e2e-second');
    if (!first || !other) throw new Error(`projects listed: ${JSON.stringify(items.map((p) => p.name))}`);
    await goto('/');
    await waitFor('both projects on the list of projects', `document.querySelectorAll('[data-testid=workspace]').length >= 2`);
    await goto(`/p/${first.id}/tasks`);
    await waitFor('the project switcher', `document.querySelector('[data-testid=project-switcher]')?.getAttribute('aria-label')?.includes('e2e-web')`);
    await evaluate(`(document.querySelector('[data-testid=project-switcher]').click(), true)`);
    await waitFor('the project menu', `document.querySelectorAll('[data-testid=project-option]').length >= 2`);
    await sleep(400); // past the menu's opening animation
    await screenshot('project-switcher-open');
    await evaluate(`([...document.querySelectorAll('[data-testid=project-option]')].find((a) => a.textContent.includes('e2e-second')).click(), true)`);
    await waitFor('the second project', `location.pathname.startsWith('/p/${other.id}/') && !!document.querySelector('[data-testid=project-switcher]')?.getAttribute('aria-label')?.includes('e2e-second')`);
    // Reads now name the second project: its task list is empty, the first one has the fixture task.
    const count = (id) => evaluate(`fetch('/api/v1/tasks', { credentials: 'same-origin', headers: { 'x-bootstrap-project': ${JSON.stringify(id)} } }).then((r) => r.json()).then((x) => (x.items ?? []).length)`);
    const [n1, n2] = [await count(first.id), await count(other.id)];
    if (n1 < 1 || n2 !== 0) throw new Error(`tasks per project: ${n1}, ${n2}`);
    return { projects: items.length, path: await evaluate('location.pathname'), tasksFirst: n1, tasksSecond: n2 };
  });

  await step('usage-all-projects', async () => {
    await goto('/usage');
    await waitFor('the usage of every project', `document.body.innerText.includes('every project this server knows (2)')`);
    return { excerpt: (await evaluate(`(document.querySelector('main') ?? document.body).innerText`)).replace(/\s+/g, ' ').slice(0, 200) };
  });

  await step('expired-session-goes-to-sign-in', async () => {
    const list = await evaluate(`fetch('/api/v1/projects', { credentials: 'same-origin' }).then((r) => r.json())`);
    const first = (list.items ?? list).find((p) => p.name === 'e2e-web');
    // The session cookie disappears, as when the session expires.
    await s('Network.clearBrowserCookies');
    await goto(`/p/${first.id}/approvals`);
    await waitFor('the sign-in page instead of the approvals', `location.pathname === '/p/${first.id}/login' && location.search.includes('next=') && !!(${HELPERS}, window.__e2e.byText('button', 'Sign in with a passkey'))`);
    const shown = await evaluate(`(document.querySelector('main') ?? document.body).innerText`);
    if (/deploy|staging-site/.test(shown)) throw new Error('approval data shown without a session');
    const at = await evaluate('location.pathname + location.search');
    await click('button', 'Sign in with a passkey');
    await waitFor('back on the approvals after signing in', `location.pathname === '/p/${first.id}/approvals'`, 20000);
    return { redirectedTo: at, backTo: await evaluate('location.pathname') };
  });

  void daemon;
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
  result.responsesCaptured = responses.length;
  result.finishedAt = new Date().toISOString();
  result.logs = Object.fromEntries(children.map((p) => [p.name, p.log]));
  cdp?.close();
  for (const p of [...children].reverse()) await stop(p);
  // Logs are copied next to the screenshots (they never contain the key: checked above).
  for (const p of children) { try { copyFileSync(p.log, join(OUT, `${p.name}.log`)); } catch { /* none */ } }
  writeFileSync(join(OUT, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\n${result.ok ? 'PASS' : 'FAIL'}: ${result.steps.filter((x) => x.ok).length}/${result.steps.length} steps. Result: ${join(OUT, 'result.json')}`);
  if (!KEEP) {
    for (const d of Object.values(dirs)) rmSync(d, { recursive: true, force: true });
    rmSync(ENV.FAKE_SECRET_TOOL_STORE, { force: true });
    if (!OUT.startsWith(`${base}/`)) rmSync(base, { recursive: true, force: true });
  }
  else console.log(`Kept the temp tree: ${base}`);
  process.exit(exitCode);
}
