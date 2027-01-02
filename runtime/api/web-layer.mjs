// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Write side of the local API: human web sessions, approval decisions with a passkey
// step-up per decision, mission start, follow-up and cancel, and the authenticated SSE stream.
// docs/security.md "Web authentication and decisions" and docs/frontend-api-contract.md.
//
// Every write endpoint requires: an allowed exact Origin, Sec-Fetch-Site same-origin when sent, the
// X-Kelvyron-Intent header, a JSON body of at most 16 KiB, and (except the sign-in ceremonies) a
// human session cookie plus a CSRF token bound to that session sent both as a header and a cookie.
// The bearer token is read-only and never authorizes a write.
import { openSync, fstatSync, readSync, closeSync, lstatSync, constants as fsConstants } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Autopilot, autopilotOf, setAutopilot } from '../core/orchestrator/autopilot.mjs';
import { MANDATE_DAYS } from '../core/orchestrator/autonomy.mjs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { userInfo } from 'node:os';
import { createRuntime } from '../core/runtime.mjs';
import { projectPaths, projectId } from '../core/paths.mjs';
import { knownProjects } from '../core/projects-registry.mjs';
import { canonical } from '../core/util/ids.mjs';
import { TERMINAL_UNSAFE, terminalText } from '../core/util/terminal.mjs';
import { redact } from '../security/secret-redaction.mjs';
import { WEB_CHANNEL } from '../security/approval-engine.mjs';
import { grantRefusal } from '../security/decision-policy.mjs';
import { WebAuthnError, sameString, readAssertionBody } from '../security/webauthn.mjs';
import { decisionBinding, batchBinding, configBinding, objectiveBinding, deliverableBinding, taskReviewBinding, bindingChallenge, DECISIONS, STEP_UP_MS, BATCH_MAX } from '../security/web-binding.mjs';
import { setProviderSecret, removeProviderSecret } from '../security/provider-secrets.mjs';
import { normalizeChange, keyMatches, applySettings, providerSettingsView } from './provider-settings.mjs';
import { normalizeProjectChange, applyProjectChange, runtimeSettingsView } from './runtime-settings.mjs';
import { checkEnrollmentCode, enrollmentOpen } from '../security/web-credentials.mjs';
import { EXECUTION_ID, executionView } from '../core/execution/execution-tracker.mjs';
import { SessionManager, LoginLimiter, LocalWebAuthority, DaemonWebAuthority, RateLimitedError, parseCookies, WebStatePersistence } from './web-auth.mjs';
import { approverInstallation } from '../security/approver-names.mjs';
import { exportDeliverable } from '../../company/deliverables/export.mjs';
import { runIsolationSelfTest, writeSelfTestRecord, ISOLATION_CAPABILITIES } from '../security/isolation-self-test.mjs';
import { personReview, SEND_BACK_CHARS } from '../core/orchestrator/task-review.mjs';
import { LANGUAGES } from '../core/util/writing.mjs';
import { remoteState } from '../adapters/git/remote-state.mjs';
import { endingLogins } from '../security/provider-home.mjs';
import { checkProviders } from '../core/execution/provider-check.mjs';
import { fileChange, fileMark, reviewFile, reviewRoot } from '../core/orchestrator/review-changes.mjs';

// Shown by the API and the web UI when web decisions need the separate approver identity
// (security.web.allowInProcessDecisions false, the default, in in-process mode). The commands name
// the approver identity of this host.
const APPROVER_HOST = approverInstallation();
export const APPROVER_INSTALL_STEPS = Object.freeze([
  'scripts/install-approver-identity.sh --dry-run --client-user "$USER"',
  'sudo scripts/install-approver-identity.sh --client-user "$USER"',
  APPROVER_HOST.setPassphrase,
  `log out and back in (group ${APPROVER_HOST.group}), then add to the global config.json (~/.kelvyron): "security": { "approver": { "mode": "daemon" } }`,
  'restart "kelvyron serve" and enroll a passkey again (the daemon holds the passkeys)',
]);
const DAEMON_REQUIRED = 'Web approval decisions and provider key changes need the separate approver identity (security.approver.mode = "daemon"): in the default in-process mode any program running as your account could add its own passkey. Install the approver identity (docs/security.md, "Separate approver identity"), or decide in your terminal with "kelvyron approval grant ID". To accept the in-process risk instead, set security.web.allowInProcessDecisions to true in the global config.';

export const WEB = Object.freeze({
  maxBodyBytes: 16 * 1024, maxMessageChars: 4000, minReasonChars: 3, maxReasonChars: 500,
  webMaxExpiryMin: 24 * 60, webMaxUses: 10, maxStepUps: 32, maxRuns: 2, startWaitMs: 3000,
  maxStreams: 8, streamLifetimeMs: 30 * 60 * 1000, heartbeatMs: 15_000, tickMs: 1000,
  maxEventBytes: 8 * 1024, maxLinesPerTick: 200, maxReadPerTick: 256 * 1024, maxBufferedBytes: 256 * 1024,
  // How long the action of a signed-in person may run before its connection is dropped; the
  // longest the web UI waits for one (the isolation self-test).
  actionSocketMs: 180_000,
});
const TASK_ID = /^task-[A-Za-z0-9-]{1,80}$/;
const MISSION_ID = /^msn-[A-Za-z0-9-]{1,80}$/;
const STARTABILITY_KEYS = ['taskId', 'status', 'executor', 'canStart', 'code', 'reason', 'action', 'blockingTasks', 'approvalId', 'executionId', 'missionId', 'command'];
const APPROVAL_ID = /^apr-[A-Za-z0-9-]{1,80}$/;
const RUN_ID = /^run-[A-Za-z0-9-]{1,80}$/;
const DELIVERABLE_ID = /^dlv-[A-Za-z0-9-]{1,80}$/;
const UNSAFE_ONE = new RegExp(TERMINAL_UNSAFE.source, 'v');
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
// Agent-session markers: a serve process started from inside an agent session never changes provider configuration.
const AGENT_ENV = ['KELVYRON_SANDBOX', 'KELVYRON_BROKER_SOCKET', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'KELVYRON_MISSION_ID', 'KELVYRON_AGENT_SESSION', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID'];

export class HttpError extends Error {
  // body: extra top-level fields of the error answer (the startability of a task that
  // cannot be started), next to { error: { code, message } }.
  constructor(status, code, message, headers = {}, body = null) { super(message); this.status = status; this.code = code; this.headers = headers; this.body = body; }
}
const http = (status, code, message, headers, body) => new HttpError(status, code, message, headers, body);
const configBindingProof = (binding, assertion) => ({ nonce: binding.nonce, binding, assertion });

/** Plain text a person typed: bounded, no control or invisible characters (newline and tab allowed). */
export function cleanText(v, { min = 1, max, what }) {
  if (typeof v !== 'string') throw http(422, 'VALIDATION', `${what} must be text.`);
  const s = v.replace(/\r\n?/g, '\n').trim();
  if (s.length < min || s.length > max) throw http(422, 'VALIDATION', `${what} must be ${min} to ${max} characters.`);
  if (CONTROL.test(s) || UNSAFE_ONE.test(s)) throw http(422, 'VALIDATION', `${what} contains control or invisible formatting characters; refused.`);
  return s;
}

function readBody(req, max = WEB.maxBodyBytes) {
  const type = String(req.headers['content-type'] ?? '');
  if (!/^application\/json(\s*;\s*charset=utf-8)?$/i.test(type)) return Promise.reject(http(415, 'UNSUPPORTED_MEDIA_TYPE', 'Write requests must be application/json.'));
  if (Number(req.headers['content-length'] ?? 0) > max) return Promise.reject(http(413, 'BODY_TOO_LARGE', `Request bodies are limited to ${max} bytes.`, { Connection: 'close' }));
  return new Promise((ok, ko) => {
    const chunks = []; let n = 0; let done = false;
    req.on('data', (c) => { if (done) return; n += c.length; if (n > max) { done = true; ko(http(413, 'BODY_TOO_LARGE', `Request bodies are limited to ${max} bytes.`, { Connection: 'close' })); req.resume(); return; } chunks.push(c); });
    req.on('end', () => {
      if (done) return; done = true;
      let j; try { j = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { ko(http(400, 'BAD_REQUEST', 'The body is not valid JSON.')); return; }
      if (!j || typeof j !== 'object' || Array.isArray(j)) { ko(http(400, 'BAD_REQUEST', 'The body must be a JSON object.')); return; }
      ok(j);
    });
    req.on('error', () => { if (!done) { done = true; ko(http(400, 'BAD_REQUEST', 'The request body could not be read.')); } });
  });
}

// Bounded read of [start, start + max) of a file opened without following links (regular files only).
function readFrom(file, start, max) {
  let fd;
  try { fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    if (start > st.size) return { size: st.size, buf: Buffer.alloc(0), reset: true };
    const len = Math.min(max, st.size - start);
    const buf = Buffer.alloc(len);
    let n = 0;
    while (n < len) { const r = readSync(fd, buf, n, len - n, start + n); if (r === 0) break; n += r; }
    return { size: st.size, buf: buf.subarray(0, n) };
  } catch { return null; } finally { closeSync(fd); }
}
const fileSize = (file) => { try { const st = lstatSync(file); return st.isFile() ? st.size : 0; } catch { return 0; } };

// ------------------------------------------------------------------ audit to live events

const SAFE = ['id', 'taskId', 'runId', 'missionId', 'workflowId', 'action', 'target', 'status', 'from', 'to', 'class', 'environment', 'provider', 'decision', 'exitCode', 'errorClass'];
// Extra fields of the execution progress events; reason and errors are already
// redacted and shortened when recorded, and cut again below.
const EXECUTION_SAFE = ['executionId', 'model', 'attempt', 'maxAttempts', 'role', 'executor', 'mode', 'reason', 'durationMs', 'attempts', 'approvalId', 'by'];
const SUBJECTS = ['id', 'missionId', 'taskId', 'runId']; // the record's own id first (mission, task, approval)
function eventType(type, data) {
  if (type === 'mission.started') return 'agent.started';
  if (type === 'mission.finished') return ['COLLECTED', 'ENDED'].includes(data.status) || (data.interactive && data.exitCode === 0 && !data.failure) ? 'agent.completed' : 'agent.failed';
  if (type === 'mission.cancelled' || type === 'mission.budget_exceeded') return 'agent.failed';
  if (type === 'task.execution.started') return 'execution.started';
  if (type === 'task.execution.finished') return 'execution.finished';
  if (/^task\.execution\.(selected|attempt|cancelled)$/.test(type)) return 'execution.progress';
  if (type === 'task.created') return 'task.created';
  if (/^task\.(transition|claimed|failed|reviewed|sent_back|sensitive_changes)$/.test(type)) return 'task.status.changed';
  if (type === 'workflow.started') return 'workflow.started';
  if (type === 'workflow.status' || type === 'workflow.recovered') return 'workflow.progress.changed';
  if (type === 'workflow.stopped' || type === 'workflow.cancelled') return 'workflow.completed';
  if (type === 'approval.requested') return 'approval.requested';
  if (/^approval\.(granted|rejected|revoked)$/.test(type)) return 'approval.resolved';
  if (/^(guard\.denied|egress\.denied|broker\.refused|mission\.sandbox\.refused|web\.login\.failed|web\.step_up\.failed)$/.test(type) || /integrity|violation|tamper/.test(type)) return 'security.alert.created';
  return null;
}
export function auditToEvent(e, env) {
  if (!e || typeof e !== 'object' || typeof e.type !== 'string') return null;
  const d = e.data && typeof e.data === 'object' ? e.data : {};
  const type = eventType(e.type, d);
  if (!type) return null;
  const data = { source: e.type.slice(0, 60) };
  for (const k of type.startsWith('execution.') ? [...SAFE, ...EXECUTION_SAFE] : SAFE) if (['string', 'number', 'boolean'].includes(typeof d[k])) data[k] = typeof d[k] === 'string' ? terminalText(d[k]).slice(0, k === 'reason' ? 400 : 200) : d[k];
  const subject = SUBJECTS.map((k) => d[k]).find((v) => typeof v === 'string') ?? null;
  return redact({ id: String(e.id ?? '').slice(0, 80), type, at: String(e.at ?? '').slice(0, 40), subject: subject ? terminalText(subject).slice(0, 120) : null, data }, { env });
}

// ------------------------------------------------------------------ the layer

export function createWebLayer({ root, served = root, env = process.env, overrides = {}, clock = () => Date.now(), log = () => {}, logLine, approvalView, missionView, safeMessage, options = {} }) {
  // Multi-project: each request acts on the project it names (resolved by the server from the
  // registry, never from a client path), kept for the whole request, its awaits included. Sessions,
  // passkeys and the decision window belong to the server, not to a project.
  const scope = new AsyncLocalStorage();
  const here = () => scope.getStore()?.root ?? root;
  const runtime = () => createRuntime(here(), { env, overrides });
  let cfgRt = null;
  try { cfgRt = runtime(); } catch (e) { log(`web authentication unavailable: ${e?.code ?? 'ERROR'}`); }
  const webCfg = cfgRt?.config.security?.web ?? {};
  const remote = cfgRt?.approvals?.remote ?? null;
  // In in-process mode, web decisions and provider key changes are off unless the human
  // accepted the in-process risk (security.web.allowInProcessDecisions, global config, default false).
  const daemonRequired = !remote && webCfg.allowInProcessDecisions !== true;
  const decisionsEnabled = webCfg.decisions !== false && !daemonRequired;
  let persistence = null;
  if (options.persistSessions !== false) { try { persistence = new WebStatePersistence({ env, log }); } catch (e) { log(`web sessions are not persisted: ${e?.code ?? 'ERROR'}`); } }
  const sessions = new SessionManager({ clock, env, secure: options.secureCookies ?? webCfg.secureCookies === true, persistence });
  const limiter = new LoginLimiter({ clock, persistence });
  let port = null;
  const localOrigins = () => {
    const list = options.origins ?? (Array.isArray(webCfg.origins) && webCfg.origins.length ? webCfg.origins : null);
    if (list) return list.map(String);
    return [...new Set([port ? `http://localhost:${port}` : null, 'http://localhost:5173'].filter(Boolean))];
  };
  const authority = remote
    ? new DaemonWebAuthority({ remote, env, clock })
    : new LocalWebAuthority({ env, clock, log, rpId: String(options.rpId ?? webCfg.rpId ?? 'localhost'), origins: [] });
  // The default origins depend on the bound port, known only after listen().
  if (!remote) Object.defineProperty(authority, 'origins', { get: localOrigins, configurable: true });
  const principal = (() => { try { return userInfo().username.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'owner'; } catch { return 'owner'; } })();
  const stepUps = new Map();
  // Decision window (in-process mode only): for security.web.decisionWindowMinutes after a
  // passkey assertion in a session (sign-in or a decision), SENSITIVE decisions in that session are
  // recorded without a new passkey prompt. Destructive and external requests always ask, a window is
  // never extended by a decision it allowed, and it lives in memory only (a restart closes it). In
  // daemon mode every grant is signed by the separate approver, so there is no window.
  const windowMin = Number.isInteger(webCfg.decisionWindowMinutes) && webCfg.decisionWindowMinutes >= 0 && webCfg.decisionWindowMinutes <= 60 ? webCfg.decisionWindowMinutes : 15;
  const windows = new Map();
  const openWindow = (hash) => { if (authority.mode === 'in-process' && windowMin > 0 && decisionsEnabled) windows.set(hash, clock() + windowMin * 60_000); };
  const windowOpen = (hash) => authority.mode === 'in-process' && windowMin > 0 && (windows.get(hash) ?? 0) > clock();
  const inWindow = (s, rec) => rec.class === 'SENSITIVE' && windowOpen(s.rec.hash);
  const runs = new Set();
  let credCache = null;
  const credentials = () => {
    if (credCache && clock() - credCache.at < 5000) return credCache.list;
    const list = authority.credentials();
    credCache = { at: clock(), list };
    return list;
  };
  const audit = (type, data, actor = `web:${principal}`) => { try { runtime().audit.record(type, data, actor); } catch (e) { log(`audit ${type} failed: ${e?.code ?? 'ERROR'}`); } };
  if (persistence?.rejected) audit('web.sessions.tampered', { file: 'web/sessions.json' }, 'system');

  // ---------------------------------------------------------------- request checks

  const allowedOrigins = () => { try { return authority.origins; } catch { return []; } };
  function browserWrite(req, intents) {
    if (req.method !== 'POST') throw http(405, 'METHOD_NOT_ALLOWED', 'Only POST is allowed.', { Allow: 'POST' });
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !allowedOrigins().includes(origin)) throw http(403, 'ORIGIN_REFUSED', 'Write requests must come from the KELVYRON web UI origin.');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') throw http(403, 'ORIGIN_REFUSED', 'Cross-site write requests are refused.');
    if (!intents.includes(req.headers['x-kelvyron-intent'])) throw http(403, 'INTENT_REQUIRED', 'The X-Kelvyron-Intent header is missing or wrong.');
  }
  function humanSession(req, markAuthed) {
    const raw = sessions.rawFrom(req);
    const rec = raw ? sessions.lookup(raw) : null;
    if (!rec) throw http(401, 'SESSION_REQUIRED', 'A signed-in human session is required. The bearer token is read-only and never authorizes a write.');
    markAuthed();
    const header = req.headers['x-csrf-token'];
    const cookie = require1(req, sessions.names.csrf);
    const expected = sessions.csrf(raw);
    if (!sameString(header, expected) || !sameString(cookie, expected)) throw http(403, 'CSRF_REFUSED', 'The CSRF token is missing or does not match this session.');
    return { raw, rec };
  }
  const require1 = (req, name) => { const v = parseCookies(req.headers.cookie).get(name) ?? []; return v.length === 1 ? v[0] : null; };

  // ---------------------------------------------------------------- auth

  const canDecide = () => { try { return decisionsEnabled && credentials().length > 0; } catch { return false; } };
  function newSession(req, res, { method, credentialId }) {
    sessions.destroy(sessions.rawFrom(req)); // rotation: a pre-existing id is never reused
    const { raw, rec } = sessions.create({ principal, method, credentialId });
    if (method === 'webauthn') openWindow(rec.hash);
    res.setHeader('Set-Cookie', sessions.setCookies(raw));
    return sessions.view(raw, rec, { canDecide: canDecide() });
  }
  function authStatus(req) {
    let list = []; let error = null;
    try { list = credentials(); } catch (e) { error = safeMessage(e, env); }
    const raw = sessions.rawFrom(req);
    const rec = raw ? sessions.lookup(raw, { touch: false }) : null;
    const integrity = authority.integrity();
    return {
      mode: authority.mode, rpId: (() => { try { return authority.rpId; } catch { return null; } })(), enrolled: list.length > 0, credentials: list.length,
      enrollmentOpen: enrollmentOpen(env, clock()), totp: authority.totpEnabled(), passphraseConfigured: authority.passphraseConfigured(),
      decisions: decisionsEnabled, signedIn: Boolean(rec),
      // Minutes of the decision window (0: off or daemon mode), and until when this session's is open.
      decisionWindowMinutes: authority.mode === 'in-process' && decisionsEnabled ? windowMin : 0,
      decisionWindowUntil: rec && windowOpen(rec.hash) ? new Date(windows.get(rec.hash)).toISOString() : null,
      // The in-process passkey store is sealed with a key derived from the approver
      // passphrase; LOCKED means the first passkey sign-in after a start also needs the passphrase.
      storeIntegrity: integrity, storeLocked: integrity === 'LOCKED',
      approverDaemonRequired: daemonRequired, readOnlyReason: daemonRequired ? DAEMON_REQUIRED : null, installSteps: daemonRequired ? [...APPROVER_INSTALL_STEPS] : [],
      ...(error ? { error } : {}),
    };
  }
  const regOptions = (nonce) => {
    const creds = credentials();
    return {
      challenge: nonce, rp: { id: authority.rpId, name: 'KELVYRON' },
      user: { id: authority.userHandle(), name: 'kelvyron-owner', displayName: principal },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' }, attestation: 'none', timeout: 120_000,
      excludeCredentials: creds.map((c) => ({ type: 'public-key', id: c.id })),
    };
  };
  // Every ceremony step counts toward the burst limit; only a completed sign-in clears the failures.
  const guardCeremony = async (fn, { signIn = false } = {}) => {
    limiter.check();
    try { const r = await fn(); if (signIn) limiter.success(); return r; } catch (e) {
      if (e instanceof WebAuthnError || e?.code === 'UNAUTHORIZED' || (e instanceof HttpError && e.status === 401)) limiter.fail();
      throw e;
    }
  };

  async function enrollOptions(req, body) {
    return guardCeremony(async () => {
      const c = checkEnrollmentCode(env, String(body.code ?? ''), { now: clock() });
      if (!c.ok) throw http(401, 'ENROLLMENT_REFUSED', c.reason);
      const ch = authority.challenge('register');
      return { enrollId: ch.nonce, publicKey: regOptions(ch.nonce) };
    });
  }
  async function enroll(req, res, body) {
    return guardCeremony(async () => {
      const code = String(body.code ?? '');
      const c = checkEnrollmentCode(env, code, { now: clock() });
      if (!c.ok) throw http(401, 'ENROLLMENT_REFUSED', c.reason);
      if (typeof body.passphrase !== 'string' || !body.passphrase || body.passphrase.length > 1024) throw http(422, 'VALIDATION', 'The approver passphrase is required.');
      let cred;
      try { cred = authority.register({ passphrase: body.passphrase, nonce: body.enrollId, credential: body.credential, label: body.label }); } catch (e) {
        audit('web.enroll.failed', { reason: String(e.message).slice(0, 200) });
        throw e;
      }
      checkEnrollmentCode(env, code, { consume: true, now: clock() });
      credCache = null;
      audit('web.enrolled', { keyRef: String(cred.id).slice(0, 16), label: cred.label, mode: authority.mode });
      return { credential: cred, session: newSession(req, res, { method: 'webauthn', credentialId: cred.id }) };
    }, { signIn: true });
  }
  async function loginOptions() {
    return guardCeremony(async () => {
      const creds = credentials();
      if (!creds.length) throw http(409, 'NOT_ENROLLED', 'No passkey is enrolled. Run "kelvyron web enroll" in your terminal, then enroll on the sign-in page.');
      const ch = authority.challenge('login');
      return { loginId: ch.nonce, publicKey: { challenge: ch.nonce, rpId: authority.rpId, allowCredentials: creds.map((c) => ({ type: 'public-key', id: c.id })), userVerification: 'required', timeout: 120_000 } };
    });
  }
  async function login(req, res, body) {
    return guardCeremony(async () => {
      let r;
      try {
        // In-process mode: a sealed store whose key this process does not know yet is opened with the
        // approver passphrase sent with the first sign-in after a start.
        if (authority.mode === 'in-process' && authority.integrity() === 'LOCKED') {
          if (typeof body.passphrase !== 'string' || !body.passphrase || body.passphrase.length > 1024) throw http(423, 'PASSKEY_STORE_LOCKED', 'The passkey store is locked since the server started: sign in with your passkey and your approver passphrase.');
          authority.verifyPassphrase(body.passphrase);
        }
        r = authority.assert({ purpose: 'login', nonce: body.loginId, credential: body.credential });
      } catch (e) {
        audit('web.login.failed', { method: 'webauthn', reason: String(e.message).slice(0, 200) });
        throw e;
      }
      credCache = null;
      audit('web.login', { method: 'webauthn', keyRef: r.credentialId.slice(0, 16) });
      return { session: newSession(req, res, { method: 'webauthn', credentialId: r.credentialId }) };
    }, { signIn: true });
  }
  async function totpLogin(req, res, body) {
    return guardCeremony(async () => {
      if (!authority.totpEnabled()) throw http(409, 'TOTP_DISABLED', 'TOTP sign-in is not enabled (kelvyron web totp enable).');
      if (typeof body.passphrase !== 'string' || !body.passphrase || body.passphrase.length > 1024) throw http(422, 'VALIDATION', 'The approver passphrase is required.');
      // The passphrase first: in in-process mode it also opens the seal that covers the TOTP secret.
      try { authority.verifyPassphrase(body.passphrase); } catch (e) { audit('web.login.failed', { method: 'totp', reason: 'passphrase refused' }); throw e; }
      const okCode = authority.verifyTotp(String(body.code ?? ''));
      if (!okCode) { audit('web.login.failed', { method: 'totp', reason: 'wrong or reused code' }); throw http(401, 'TOTP_REFUSED', 'Wrong or already used code.'); }
      audit('web.login', { method: 'totp' });
      return { session: newSession(req, res, { method: 'totp' }) };
    }, { signIn: true });
  }

  // ---------------------------------------------------------------- approval decisions

  function parseDecision(body, maxExpiryMin = WEB.webMaxExpiryMin) {
    const decision = String(body.decision ?? '');
    if (!DECISIONS.includes(decision)) throw http(422, 'VALIDATION', 'decision must be APPROVE, REJECT or REVOKE.');
    const reason = cleanText(body.reason, { min: WEB.minReasonChars, max: WEB.maxReasonChars, what: 'The reason' });
    if (decision !== 'APPROVE') return { decision, reason, expiresInMinutes: null, maxUses: null };
    const expiresInMinutes = body.expiresInMinutes ?? 60; const maxUses = body.maxUses ?? 1;
    if (!(Number.isInteger(expiresInMinutes) && expiresInMinutes >= 1 && expiresInMinutes <= maxExpiryMin)) throw http(422, 'VALIDATION', `expiresInMinutes must be an integer from 1 to ${maxExpiryMin}.`);
    if (!(Number.isInteger(maxUses) && maxUses >= 1 && maxUses <= WEB.webMaxUses)) throw http(422, 'VALIDATION', `maxUses must be an integer from 1 to ${WEB.webMaxUses}.`);
    return { decision, reason, expiresInMinutes, maxUses };
  }
  function decidable(rt, rec, d) {
    if (rec.integrity !== 'VALID') throw http(409, 'INTEGRITY', 'This approval record fails its signature check (TAMPERED); nothing can be decided on it.');
    if (d.decision === 'REVOKE' ? !['APPROVED', 'PENDING'].includes(rec.status) : rec.status !== 'PENDING') throw http(409, 'CONFLICT', `This approval is ${rec.status}; ${d.decision === 'REVOKE' ? 'only a pending or approved request can be revoked' : 'it was already decided'}.`);
    if (d.decision === 'APPROVE') { const refusal = grantRefusal(rt, rec, env); if (refusal) throw http(403, 'POLICY_REFUSED', refusal); }
  }
  // An autonomy mandate (run.autonomy) is always granted for MANDATE_DAYS, as one mandate, whatever the
  // form sent: the same terms as when it is given with the objective (in-process mode). The passkey
  // signs exactly these terms (they are part of the decision binding).
  const MANDATE_MIN = MANDATE_DAYS * 24 * 60;
  const termsFor = (rec, d) => (rec.action === 'run.autonomy' && d.decision === 'APPROVE' ? { ...d, expiresInMinutes: MANDATE_MIN, maxUses: 1 } : d);
  const parseFor = (rec, body) => termsFor(rec, parseDecision(body, rec.action === 'run.autonomy' ? MANDATE_MIN : WEB.webMaxExpiryMin));
  const getApproval = (rt, id) => { try { return rt.approvals.store.get(id); } catch (e) { if (e?.code === 'NOT_FOUND') throw http(404, 'NOT_FOUND', 'Approval not found.'); throw e; } };

  const decisionsOff = () => (daemonRequired
    ? http(403, 'APPROVER_DAEMON_REQUIRED', DAEMON_REQUIRED)
    : http(403, 'DECISIONS_DISABLED', 'Web approval decisions are turned off (security.web.decisions is false). Use the CLI.'));
  function decisionOptions(s, id, body) {
    if (!decisionsEnabled) throw decisionsOff();
    const rt = runtime();
    const rec = getApproval(rt, id);
    const d = parseFor(rec, body);
    decidable(rt, rec, d);
    const creds = credentials();
    if (!creds.length) throw http(409, 'NOT_ENROLLED', 'A passkey is required to confirm decisions; none is enrolled.');
    const ch = authority.challenge('decision');
    const now = clock();
    const notAfter = Math.min(now + STEP_UP_MS, Date.parse(ch.expiresAt) || now + STEP_UP_MS);
    const binding = decisionBinding({ approval: rec, ...d, nonce: ch.nonce, rpId: authority.rpId, issuedAt: new Date(now).toISOString(), notAfter: new Date(notAfter).toISOString() });
    const windowed = inWindow(s, rec);
    keepStepUp(ch.nonce, { session: s.rec.hash, approvalId: id, binding, expiresAt: notAfter, windowed });
    if (windowed) return { stepUpId: ch.nonce, binding, windowed: true, windowExpiresAt: new Date(windows.get(s.rec.hash)).toISOString() };
    return { stepUpId: ch.nonce, binding, windowed: false, publicKey: { challenge: bindingChallenge(binding), rpId: authority.rpId, allowCredentials: creds.map((c) => ({ type: 'public-key', id: c.id })), userVerification: 'required', timeout: STEP_UP_MS } };
  }
  function keepStepUp(nonce, entry) {
    const now = clock();
    for (const [k, v] of stepUps) if (v.expiresAt <= now) stepUps.delete(k);
    while (stepUps.size >= WEB.maxStepUps) stepUps.delete(stepUps.keys().next().value);
    stepUps.set(nonce, { ...entry, root: here() });
  }
  // A step-up is used only in the project it was prepared for.
  const stepUpOf = (id) => { const p = stepUps.get(id); return p && p.root === here() ? p : null; };

  async function decide(s, id, body) {
    if (!decisionsEnabled) throw decisionsOff();
    const d = parseDecision(body, MANDATE_MIN);
    const stepUpId = typeof body.stepUpId === 'string' ? body.stepUpId : '';
    const p = stepUpOf(stepUpId);
    stepUps.delete(stepUpId); // single use, whatever happens next
    if (!p || p.session !== s.rec.hash || p.approvalId !== id || p.expiresAt <= clock()) {
      audit('web.step_up.failed', { id, decision: d.decision, reason: 'missing, expired, reused or foreign step-up' });
      throw http(401, 'STEP_UP_REQUIRED', 'The passkey confirmation is missing, expired, already used, or belongs to another approval or session. Nothing was decided.');
    }
    const rt = runtime();
    const rec = getApproval(rt, id);
    Object.assign(d, parseFor(rec, body));
    decidable(rt, rec, d);
    // What the user signed must still be exactly what would be decided now.
    const binding = decisionBinding({ approval: rec, ...d, nonce: p.binding.nonce, rpId: p.binding.rpId, issuedAt: p.binding.issuedAt, notAfter: p.binding.notAfter });
    if (canonical(binding) !== canonical(p.binding)) {
      audit('web.step_up.failed', { id, decision: d.decision, reason: 'decision or approval changed after the confirmation was prepared' });
      throw http(409, 'BINDING_CHANGED', 'The approval or the decision changed after the confirmation was prepared. Nothing was decided; prepare it again.');
    }
    // Windowed: the window must still be open and the request still SENSITIVE; otherwise the person
    // confirms with the passkey (prepare again).
    if (p.windowed && !inWindow(s, rec)) {
      audit('web.step_up.failed', { id, decision: d.decision, reason: 'decision window closed' });
      throw http(401, 'WINDOW_CLOSED', 'The passkey window closed before the decision was sent. Nothing was decided; decide again and confirm with your passkey.');
    }
    let assertion = null;
    if (!p.windowed) { try { assertion = readAssertionBody(body.assertion); } catch (e) { throw http(422, 'VALIDATION', e.message); } }
    const approver = { name: principal, channel: WEB_CHANNEL, kind: 'human' };
    let proof = null;
    const daemonVerifies = authority.mode === 'daemon' && (d.decision === 'APPROVE' || (d.decision === 'REVOKE' && rec.daemonGrant));
    try {
      if (p.windowed) { /* confirmed by the passkey that opened the window (in-process mode only) */ }
      else if (daemonVerifies) Object.defineProperty(approver, 'webauthn', { value: { nonce: p.binding.nonce, binding, assertion }, enumerable: false });
      else { proof = authority.assert({ purpose: 'decision', nonce: p.binding.nonce, binding, credential: body.assertion }); openWindow(s.rec.hash); }
      if (d.decision === 'APPROVE') { rt.approvals.grant(id, { approver, expiresInMinutes: d.expiresInMinutes, maxUses: d.maxUses }); try { rt.orchestrator.refreshActive(); } catch { /* best effort, as the CLI */ } }
      else if (d.decision === 'REJECT') rt.approvals.reject(id, { approver, reason: d.reason });
      else rt.approvals.revoke(id, { approver, reason: d.reason });
    } catch (e) {
      audit('web.step_up.failed', { id, decision: d.decision, reason: String(e.message).slice(0, 200) });
      if (e instanceof WebAuthnError) throw http(401, 'STEP_UP_REFUSED', `Passkey confirmation refused: ${e.message}. Nothing was decided.`);
      throw e;
    }
    credCache = null;
    audit('web.decision', { id, decision: d.decision, reason: d.reason, keyRef: proof?.credentialId?.slice(0, 16) ?? (p.windowed ? 'window' : 'verified-by-daemon'), confirmedBy: p.windowed ? 'window' : 'passkey', mode: authority.mode, ...(d.decision === 'APPROVE' ? { expiresInMinutes: d.expiresInMinutes, maxUses: d.maxUses } : {}) });
    // A mandate asked for with the objective (daemon mode): approved, the agents decide from now on;
    // rejected, the objective starts and the person decides. Either way the run starts now.
    const mandateRun = rec.action === 'run.autonomy' && d.decision !== 'REVOKE' ? /^run:(run-[A-Za-z0-9-]+)$/.exec(rec.target)?.[1] ?? null : null;
    let workflowResumed = null;
    if (mandateRun) { try { const st = await runWorkflowWeb(s, mandateRun); workflowResumed = st.status === 'RUNNING' ? mandateRun : null; } catch (e) { audit('web.workflow.resume.failed', { runId: mandateRun, reason: terminalText(String(e?.message ?? e)).slice(0, 200) }); } }
    else if (d.decision === 'APPROVE') workflowResumed = await resumeAfterApproval(id);
    const fresh = runtime().approvals.list().find((x) => x.id === id);
    return { ...approvalView(fresh, runtime()), workflowResumed };
  }

  // Several pending requests approved with one confirmation. In-process mode only (in
  // daemon mode the approver signs each grant). Every request is checked before anything is granted;
  // destructive ones are refused (they are always decided one by one). One passkey assertion signs
  // the exact list, or none when every request is SENSITIVE and the decision window is open.
  function parseBatch(body) {
    const ids = Array.isArray(body.ids) ? body.ids : null;
    if (!ids || ids.length < 1 || ids.length > BATCH_MAX || ids.some((x) => typeof x !== 'string' || !APPROVAL_ID.test(x)) || new Set(ids).size !== ids.length) {
      throw http(422, 'VALIDATION', `ids must list 1 to ${BATCH_MAX} distinct approval ids.`);
    }
    return { ids, ...parseDecision({ ...body, decision: 'APPROVE' }) };
  }
  function batchRecords(rt, b) {
    return b.ids.map((id) => {
      const rec = getApproval(rt, id);
      if (rec.class === 'DESTRUCTIVE') throw http(403, 'BATCH_REFUSED', `${id} is DESTRUCTIVE: destructive requests are approved one by one.`);
      decidable(rt, rec, b);
      return rec;
    });
  }
  function batchOptions(s, body) {
    if (!decisionsEnabled) throw decisionsOff();
    if (authority.mode !== 'in-process') throw http(409, 'BATCH_UNAVAILABLE', 'With the separate approver identity each request is approved on its own.');
    const b = parseBatch(body);
    const rt = runtime();
    const recs = batchRecords(rt, b);
    const creds = credentials();
    if (!creds.length) throw http(409, 'NOT_ENROLLED', 'A passkey is required to confirm decisions; none is enrolled.');
    const ch = authority.challenge('batch');
    const now = clock();
    const notAfter = Math.min(now + STEP_UP_MS, Date.parse(ch.expiresAt) || now + STEP_UP_MS);
    const binding = batchBinding({ approvals: recs, expiresInMinutes: b.expiresInMinutes, maxUses: b.maxUses, reason: b.reason, nonce: ch.nonce, rpId: authority.rpId, issuedAt: new Date(now).toISOString(), notAfter: new Date(notAfter).toISOString() });
    const windowed = recs.every((r) => inWindow(s, r));
    keepStepUp(ch.nonce, { session: s.rec.hash, batch: b.ids.join(','), binding, expiresAt: notAfter, windowed });
    if (windowed) return { stepUpId: ch.nonce, binding, windowed: true, windowExpiresAt: new Date(windows.get(s.rec.hash)).toISOString() };
    return { stepUpId: ch.nonce, binding, windowed: false, publicKey: { challenge: bindingChallenge(binding), rpId: authority.rpId, allowCredentials: creds.map((c) => ({ type: 'public-key', id: c.id })), userVerification: 'required', timeout: STEP_UP_MS } };
  }
  async function batchDecide(s, body) {
    if (!decisionsEnabled) throw decisionsOff();
    if (authority.mode !== 'in-process') throw http(409, 'BATCH_UNAVAILABLE', 'With the separate approver identity each request is approved on its own.');
    const b = parseBatch(body);
    const stepUpId = typeof body.stepUpId === 'string' ? body.stepUpId : '';
    const p = stepUpOf(stepUpId);
    stepUps.delete(stepUpId);
    if (!p || p.session !== s.rec.hash || p.batch !== b.ids.join(',') || p.expiresAt <= clock()) {
      audit('web.step_up.failed', { ids: b.ids, decision: 'APPROVE', reason: 'missing, expired, reused or foreign batch step-up' });
      throw http(401, 'STEP_UP_REQUIRED', 'The confirmation is missing, expired, already used, or belongs to another selection or session. Nothing was decided.');
    }
    const rt = runtime();
    const recs = batchRecords(rt, b);
    const binding = batchBinding({ approvals: recs, expiresInMinutes: b.expiresInMinutes, maxUses: b.maxUses, reason: b.reason, nonce: p.binding.nonce, rpId: p.binding.rpId, issuedAt: p.binding.issuedAt, notAfter: p.binding.notAfter });
    if (canonical(binding) !== canonical(p.binding)) {
      audit('web.step_up.failed', { ids: b.ids, decision: 'APPROVE', reason: 'a request changed after the confirmation was prepared' });
      throw http(409, 'BINDING_CHANGED', 'A request changed after the confirmation was prepared. Nothing was decided; prepare it again.');
    }
    let proof = null;
    if (p.windowed) {
      if (!recs.every((r) => inWindow(s, r))) {
        audit('web.step_up.failed', { ids: b.ids, decision: 'APPROVE', reason: 'decision window closed' });
        throw http(401, 'WINDOW_CLOSED', 'The passkey window closed before the decision was sent. Nothing was decided; approve again and confirm with your passkey.');
      }
    } else {
      try { readAssertionBody(body.assertion); } catch (e) { throw http(422, 'VALIDATION', e.message); }
      try { proof = authority.assert({ purpose: 'batch', nonce: p.binding.nonce, binding, credential: body.assertion }); } catch (e) {
        audit('web.step_up.failed', { ids: b.ids, decision: 'APPROVE', reason: String(e.message).slice(0, 200) });
        if (e instanceof WebAuthnError) throw http(401, 'STEP_UP_REFUSED', `Passkey confirmation refused: ${e.message}. Nothing was decided.`);
        throw e;
      }
      openWindow(s.rec.hash);
    }
    const approver = { name: principal, channel: WEB_CHANNEL, kind: 'human' };
    const granted = [];
    let failure = null;
    for (const id of b.ids) {
      try { rt.approvals.grant(id, { approver, expiresInMinutes: b.expiresInMinutes, maxUses: b.maxUses }); granted.push(id); } catch (e) { failure = { id, message: safeMessage(e, env) }; break; }
    }
    try { rt.orchestrator.refreshActive(); } catch { /* best effort, as the CLI */ }
    credCache = null;
    audit('web.decision.batch', { ids: granted, decision: 'APPROVE', reason: b.reason, keyRef: proof?.credentialId?.slice(0, 16) ?? 'window', confirmedBy: p.windowed ? 'window' : 'passkey', mode: authority.mode, expiresInMinutes: b.expiresInMinutes, maxUses: b.maxUses, ...(failure ? { stoppedAt: failure.id } : {}) });
    const resumed = [];
    for (const id of granted) { const r = await resumeAfterApproval(id); if (r && !resumed.includes(r)) resumed.push(r); }
    const all = runtime().approvals.list();
    return { decided: granted.map((id) => approvalView(all.find((x) => x.id === id), runtime())), workflowsResumed: resumed, ...(failure ? { stopped: failure } : {}) };
  }

  // ---------------------------------------------------------------- missions

  const latestMission = (rt, pred) => rt.missions.list().filter(pred).at(-1) ?? null;
  // Waits up to WEB.startWaitMs for the run to start (a mission RUNNING, or an execution with an
  // attempt under way) or to end (blocked, failed...), whichever comes first.
  async function settle(rt, promise, pred, execPred = null) {
    const deadline = clock() + WEB.startWaitMs;
    let outcome; let error; let settled = false;
    promise.then((o) => { outcome = o; settled = true; }, (e) => { error = e; settled = true; });
    for (;;) {
      if (settled) break;
      const m = latestMission(rt, pred);
      if (m && m.status === 'RUNNING') return { running: m };
      if (execPred) {
        const x = rt.state.list('executions', execPred).at(-1);
        if (x && x.status === 'RUNNING' && x.current && !x.missionId) return { runningExecution: x };
      }
      if (clock() > deadline || Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return settled ? { outcome, error } : { pending: true };
  }
  function track(rt, kind, ref, promise, ac) {
    const entry = { rt, kind, ref, ac };
    runs.add(entry);
    promise.then(() => runs.delete(entry), () => runs.delete(entry));
    return entry;
  }

  // Agent tasks, AI-provider tasks (or their read-only agent mission) and decision gates
  // can be started; a task that cannot start gets 409 NOT_STARTABLE with the precise reason and what
  // blocks it (startability), instead of a generic refusal.
  const startabilityView = (st) => Object.fromEntries(STARTABILITY_KEYS.map((k) => [k, st[k] ?? null]));
  async function runTask(s, id) {
    const rt = runtime();
    let task; try { task = rt.tasks.get(id); } catch (e) { if (e?.code === 'NOT_FOUND') throw http(404, 'NOT_FOUND', 'Task not found.'); throw e; }
    const executor = rt.orchestrator.executorFor(task);
    if (rt.config.interaction === 'AGENT_FIRST' && executor === 'agent') throw http(409, 'AGENT_FIRST', 'AGENT_FIRST mode: tasks are claimed by the agent session, not started from the web UI.');
    const st = rt.orchestrator.startability(task, { via: 'web' });
    if (!st.canStart) throw http(409, 'NOT_STARTABLE', terminalText(st.reason ?? `The task is ${task.status}.`).slice(0, 500), {}, { startability: redact(startabilityView(st), { env }) });
    if (runs.size >= WEB.maxRuns) throw http(429, 'TOO_MANY_RUNS', `At most ${WEB.maxRuns} tasks or missions can be started from the web UI at once.`, { 'Retry-After': '30' });
    const actor = `web:${principal}`;
    if (st.action === 'retry') {
      rt.tasks.transition(id, 'READY', { by: actor, reason: 'retry from the web UI' });
      audit('web.task.retry', { taskId: id });
    }
    const since = new Date(clock() - 1000).toISOString();
    const ac = new AbortController();
    audit(executor === 'agent' ? 'web.mission.start' : 'web.task.start', { taskId: id, executor });
    const p = rt.orchestrator.runTask(id, { actor, signal: ac.signal });
    track(rt, 'run', id, p, ac);
    const r = await settle(rt, p, (m) => m.taskId === id && m.createdAt >= since, (x) => x.taskId === id && x.startedAt >= since);
    if (r.error) {
      // Lost a race (started elsewhere meanwhile): the precise reason, not a bare conflict.
      if (r.error?.code === 'CONFLICT' && r.error.details?.startability) throw http(409, 'NOT_STARTABLE', terminalText(r.error.details.startability.reason ?? r.error.message).slice(0, 500), {}, { startability: redact(startabilityView(r.error.details.startability), { env }) });
      throw r.error;
    }
    const exe = (o) => (typeof o?.executionId === 'string' ? o.executionId : rt.state.list('executions', (x) => x.taskId === id && x.startedAt >= since).at(-1)?.id ?? null);
    if (r.outcome) {
      if (r.outcome.status === 'BLOCKED' && r.outcome.approval) {
        const a = rt.approvals.list().find((x) => x.id === r.outcome.approval);
        return { status: 'APPROVAL_REQUIRED', taskId: id, approvalId: r.outcome.approval, executionId: exe(r.outcome), executor,
          reason: `The ${a?.action ?? 'required'} approval for this task is needed first. Decide it on the Approvals page, then start again.` };
      }
      const m = latestMission(rt, (x) => x.taskId === id && x.createdAt >= since);
      return { status: String(r.outcome.status), taskId: id, missionId: m?.id ?? null, executionId: exe(r.outcome), executor, cancelled: r.outcome.cancelled === true, reason: typeof r.outcome.reason === 'string' ? terminalText(r.outcome.reason).slice(0, 300) : null };
    }
    const m = r.running ?? latestMission(rt, (x) => x.taskId === id && x.createdAt >= since);
    return { status: 'RUNNING', taskId: id, missionId: m?.id ?? null, executionId: r.runningExecution?.id ?? exe(null), executor, reason: null };
  }

  // An agent asked the person a question (the task waits, BLOCKED): the answer resumes the agent's
  // session. The continuation is a new mission and needs its own agent.execute approval, asked for
  // here so a missing approval changes nothing.
  async function answerTask(s, id, body) {
    const text = cleanText(body.text, { max: 4000, what: 'The answer' });
    const rt = runtime();
    let task; try { task = rt.tasks.get(id); } catch (e) { if (e?.code === 'NOT_FOUND') throw http(404, 'NOT_FOUND', 'Task not found.'); throw e; }
    const q = task.question;
    if (task.status !== 'BLOCKED' || task.intervention?.kind !== 'question' || !q || q.answeredAt) throw http(409, 'NOT_WAITING', 'This task is not waiting for an answer.');
    if (body.allowFiles !== undefined && typeof body.allowFiles !== 'boolean') throw http(422, 'VALIDATION', 'allowFiles must be true or false.');
    const allowFiles = body.allowFiles === true;
    if (allowFiles && !q.filesNeeded?.length) throw http(422, 'VALIDATION', 'The question names no file to allow.');
    if (runs.size >= WEB.maxRuns) throw http(429, 'TOO_MANY_RUNS', `At most ${WEB.maxRuns} tasks or missions can be started from the web UI at once.`, { 'Retry-After': '30' });
    const actor = `web:${principal}`;
    const target = `task:${id}`;
    if (!rt.guard.check({ action: 'agent.execute', target }).allowed) {
      const req = rt.approvals.request({ action: 'agent.execute', target, environment: 'local', reason: `Answer to the question of mission ${q.missionId} from the web console`, requestedBy: actor });
      audit('web.task.answer', { taskId: id, missionId: q.missionId, chars: text.length, outcome: 'approval-required', approvalId: req.id });
      return { status: 'APPROVAL_REQUIRED', taskId: id, approvalId: req.id, missionId: q.missionId, reason: 'The agent goes on in a new mission, which needs its own agent.execute approval. Decide it on the Approvals page, then send the answer again.' };
    }
    const since = new Date(clock() - 1000).toISOString();
    const ac = new AbortController();
    audit('web.task.answer', { taskId: id, missionId: q.missionId, chars: text.length, allowFiles, outcome: 'started' });
    const p = rt.orchestrator.answerQuestion(id, text, { actor, signal: ac.signal, allowFiles });
    track(rt, 'answer', id, p, ac);
    const r = await settle(rt, p, (m) => m.parentMissionId === q.missionId && m.createdAt >= since);
    if (r.error) throw r.error;
    const m = r.running ?? latestMission(rt, (x) => x.parentMissionId === q.missionId && x.createdAt >= since);
    return { status: r.outcome ? String(r.outcome.status) : 'RUNNING', taskId: id, missionId: m?.id ?? null, parentMissionId: q.missionId, reason: typeof r.outcome?.reason === 'string' ? terminalText(r.outcome.reason).slice(0, 300) : null };
  }

  // ------------------------------------------------------------ autopilot
  // Workflow runs that advance by themselves (runtime/core/orchestrator/autopilot.mjs). The setting
  // is persisted on the run; this process hosts the supervisor. "Run the workflow" turns it on and
  // looks at the run at once; Stop pauses it (persisted) and aborts its chain here. The periodic
  // pass (options.autopilot, on in "kelvyron serve") also picks up approvals granted with the CLI
  // and resumes runs after a restart.
  // One autopilot per project. With the periodic pass on, every project of the registry has its own
  // from the start (a project registered later: within a minute), so runs left on autopilot resume
  // after a restart in every project. Otherwise a project's is made the first time a signed-in
  // person opens it (openProject) or acts on it. A server without a project has none of its own.
  const pilots = new Map();
  function pilotFor(r = here()) {
    let p = pilots.get(r);
    // A retired autopilot (its project was forgotten) is replaced once its last chain ended.
    if (p && !(p.stopped && !p.holders().length)) return p;
    p = new Autopilot({ runtime: () => createRuntime(r, { env, overrides }), clock, onEvent: (e) => { if (e.type === 'paused') scope.run({ root: r }, () => audit('web.autopilot.paused', { runId: e.runId, reason: String(e.reason).slice(0, 200) })); } });
    pilots.set(r, p);
    if (options.autopilot) p.start();
    return p;
  }
  if (served) pilotFor(root);
  let projectScan = null;
  let rescanProjects = () => {};
  if (options.autopilot) {
    // A project forgotten meanwhile ("kelvyron projects forget") has its autopilot retired here: no
    // new chain starts, one already running finishes.
    const everyProject = () => {
      let known;
      try { known = knownProjects(served, env); } catch (e) { log(`project registry unreadable: ${e?.code ?? 'ERROR'}`); return; }
      for (const k of known) if (!k.served) pilotFor(k.root);
      const roots = new Set(known.map((k) => k.root));
      for (const [r, p] of pilots) {
        if (r === root || roots.has(r) || p.stopped) continue;
        p.retire();
        scope.run({ root: r }, () => audit('web.autopilot.retired', { reason: 'the project was forgotten (kelvyron projects forget)' }, 'system'));
      }
    };
    everyProject();
    rescanProjects = everyProject;
    projectScan = setInterval(everyProject, 60_000);
    projectScan.unref?.();
  }
  const chainOf = (runId) => { for (const p of pilots.values()) { const c = p.chainOf(runId); if (c) return c; } return null; };
  /** Why nothing starts now: a fixed, actionable sentence (no request data echoed). */
  function chainBlocker(rt, runId) {
    const list = rt.tasks.list({ workflowRunId: runId });
    if (list.length && list.every((t) => ['COMPLETED', 'CANCELLED'].includes(t.status))) return 'Every task of this run is finished.';
    const awaiting = list.find((t) => t.status === 'BLOCKED' && /^awaiting approval apr-/.test(t.blockedReason ?? ''));
    if (awaiting) return `Waiting for an approval (${awaiting.blockedReason.match(/apr-[\w-]+/)[0]}). Decide it on the Approvals page: the workflow then continues by itself.`;
    if (list.some((t) => t.status === 'REVIEW')) return 'A task waits for a human review. Accept or reject it on its page: the workflow then continues by itself.';
    const failed = list.find((t) => t.status === 'FAILED');
    if (failed) return `A task failed (${failed.id}). Retry it from its page: the workflow then continues by itself.`;
    if (list.some((t) => t.status === 'RUNNING')) return 'A task of this run is already running.';
    return 'No task of this run is ready to start.';
  }
  async function runWorkflowWeb(s, id) {
    const rt = runtime();
    let run; try { run = rt.workflows.getRun(id); } catch (e) { if (e?.code === 'NOT_FOUND') throw http(404, 'NOT_FOUND', 'Workflow run not found.'); throw e; }
    if (rt.config.interaction === 'AGENT_FIRST') throw http(409, 'AGENT_FIRST', 'AGENT_FIRST mode: tasks are claimed by the agent session, not started from the web UI.');
    if (['COMPLETED', 'CANCELLED', 'FAILED'].includes(rt.workflows.refresh(id).status)) throw http(409, 'NOT_STARTABLE', chainBlocker(rt, id) === 'Every task of this run is finished.' ? 'Every task of this run is finished.' : `This run is ${run.status}.`);
    const st = await pilotFor().resume(id, `web:${principal}`, { only: id });
    const chain = pilotFor().chainOf(id);
    const fresh = runtime();
    if (chain) {
      return { status: 'RUNNING', runId: id, startedAt: chain.startedAt, readyTaskIds: [], autopilot: st, reason: null };
    }
    const reason = st.enabled ? chainBlocker(fresh, id) : (st.pausedReason ?? 'The autopilot is paused.');
    return { status: st.enabled ? 'WAITING' : 'PAUSED', runId: id, startedAt: null, readyTaskIds: [], autopilot: autopilotOf(fresh.workflows.getRun(id)), reason };
  }
  function stopWorkflowWeb(s, id) {
    const rt = runtime();
    try { rt.workflows.getRun(id); } catch (e) { if (e?.code === 'NOT_FOUND') throw http(404, 'NOT_FOUND', 'Workflow run not found.'); throw e; }
    const st = pilotFor().pause(id, `web:${principal}`, 'paused from the web UI');
    return { status: 'PAUSED', runId: id, startedAt: null, readyTaskIds: [], autopilot: st, reason: null };
  }
  // ---------------------------------------------------------------- deliverable exports

  // A signed-in person generates the publication export of one deliverable version (the same as
  // "kelvyron deliverable export"): a PDF printed by a local Chrome or Chromium, or HTML. A version
  // that is not approved is exported as a working draft only (marked on its title page and in its
  // file name); approving a version stays on the CLI (approver passphrase). The file goes to
  // <workspace>/exports/ and its sha256 to the protected state, so the download endpoint serves it
  // only while it is unchanged. One export at a time per server: printing a PDF starts a browser.
  let exporting = false;
  async function exportDeliverableWeb(s, id, version, body) {
    const format = body.format ?? 'pdf';
    if (format !== 'pdf' && format !== 'html') throw http(422, 'VALIDATION', 'format must be "pdf" or "html".');
    if (body.draft !== undefined && typeof body.draft !== 'boolean') throw http(422, 'VALIDATION', 'draft must be true or false.');
    const rt = runtime();
    const all = rt.deliverables.list();
    const named = all.find((d) => d.id === id);
    if (!named) throw http(404, 'NOT_FOUND', 'Deliverable not found.');
    const rec = all.find((d) => d.slug === named.slug && d.version === version);
    if (!rec) throw http(404, 'NOT_FOUND', 'Deliverable version not found.');
    if (exporting) throw http(409, 'BUSY', 'Another document is being generated. Try again in a moment.');
    exporting = true;
    let r;
    try { r = await exportDeliverable({ paths: rt.paths, config: rt.config, rec, format, draft: body.draft === true, env }); } finally { exporting = false; }
    const by = `web:${principal}`;
    rt.deliverables.recordExport(rec.id, r, by);
    rt.audit.record('deliverable.exported', { id: rec.id, slug: rec.slug, version: rec.version, format: r.format, draft: r.draft, file: r.relative, sha256: r.sha256, channel: 'web' }, by);
    return { name: r.name, format: r.format, draft: r.draft, approved: r.approved, sizeBytes: r.bytes, fallback: r.fallback };
  }

  // A person approves a deliverable version for publication from the web UI (as "kelvyron deliverable
  // approve" does in a terminal). Always confirmed with the passkey over a binding that names the
  // version and the SHA-256 of its content; the store checks the content against that hash again
  // before recording the approval. Only where web decisions are on and the passkeys are verified in
  // this process: the approval daemon does not verify this kind of binding, so in daemon mode the
  // approval stays on the CLI.
  const deliverableApprovalOn = () => decisionsEnabled && authority.mode === 'in-process';
  function deliverableVersion(rt, id, version) {
    const all = rt.deliverables.list();
    const named = all.find((d) => d.id === id);
    if (!named) throw http(404, 'NOT_FOUND', 'Deliverable not found.');
    const rec = all.find((d) => d.slug === named.slug && d.version === version);
    if (!rec) throw http(404, 'NOT_FOUND', 'Deliverable version not found.');
    return rec;
  }
  function approvalAllowed(rt) {
    if (!decisionsEnabled) throw decisionsOff();
    if (authority.mode !== 'in-process' || rt.approvals.remote) throw http(409, 'APPROVE_ON_CLI', 'With the separate approver identity, a deliverable is approved in a terminal: kelvyron deliverable approve SLUG.');
  }
  const noteOf = (body) => (body.note === undefined || body.note === '' ? '' : cleanText(body.note, { min: 1, max: 500, what: 'The note' }));
  function approveDeliverableOptions(s, id, version, body) {
    const rt = runtime();
    approvalAllowed(rt);
    const rec = deliverableVersion(rt, id, version);
    if (rec.status === 'APPROVED') throw http(409, 'ALREADY_APPROVED', `Version ${rec.version} is already approved.`);
    const note = noteOf(body);
    const creds = credentials();
    if (!creds.length) throw http(409, 'NOT_ENROLLED', 'A passkey is required to approve a deliverable; none is enrolled.');
    const ch = authority.challenge('deliverable');
    const now = clock();
    const notAfter = Math.min(now + STEP_UP_MS, Date.parse(ch.expiresAt) || now + STEP_UP_MS);
    const binding = deliverableBinding({ deliverable: rec, note, nonce: ch.nonce, rpId: authority.rpId, issuedAt: new Date(now).toISOString(), notAfter: new Date(notAfter).toISOString() });
    keepStepUp(ch.nonce, { session: s.rec.hash, kind: 'deliverable', binding, expiresAt: notAfter });
    return { stepUpId: ch.nonce, binding, publicKey: { challenge: bindingChallenge(binding), rpId: authority.rpId, allowCredentials: creds.map((c) => ({ type: 'public-key', id: c.id })), userVerification: 'required', timeout: STEP_UP_MS } };
  }
  function approveDeliverable(s, id, version, body) {
    const stepUpId = typeof body.stepUpId === 'string' ? body.stepUpId : '';
    const p = stepUpOf(stepUpId);
    stepUps.delete(stepUpId); // single use
    const rt = runtime();
    approvalAllowed(rt);
    const rec = deliverableVersion(rt, id, version);
    const note = noteOf(body);
    const what = { id: rec.id, slug: rec.slug, version: rec.version };
    if (!p || p.kind !== 'deliverable' || p.session !== s.rec.hash || p.expiresAt <= clock()) {
      audit('web.step_up.failed', { action: 'deliverable.approve', ...what, reason: 'missing, expired, reused or foreign step-up' });
      throw http(401, 'STEP_UP_REQUIRED', 'The passkey confirmation is missing, expired, already used, or belongs to another version or session. Nothing was approved.');
    }
    const binding = deliverableBinding({ deliverable: rec, note, nonce: p.binding.nonce, rpId: p.binding.rpId, issuedAt: p.binding.issuedAt, notAfter: p.binding.notAfter });
    if (canonical(binding) !== canonical(p.binding)) {
      audit('web.step_up.failed', { action: 'deliverable.approve', ...what, reason: 'version or note differs from the confirmed one' });
      throw http(409, 'BINDING_CHANGED', 'The version or the note changed after the confirmation was prepared. Nothing was approved; confirm again.');
    }
    if (rec.status === 'APPROVED') throw http(409, 'ALREADY_APPROVED', `Version ${rec.version} is already approved.`);
    let proof;
    try { readAssertionBody(body.assertion); } catch (e) { throw http(422, 'VALIDATION', e.message); }
    try { proof = authority.assert({ purpose: 'deliverable', nonce: p.binding.nonce, binding, credential: body.assertion }); } catch (e) {
      audit('web.step_up.failed', { action: 'deliverable.approve', ...what, reason: String(e.message).slice(0, 200) });
      if (e instanceof WebAuthnError) throw http(401, 'STEP_UP_REFUSED', `Passkey confirmation refused: ${e.message}. Nothing was approved.`);
      throw e;
    }
    credCache = null;
    const r = rt.deliverables.approve(rec.id, { name: principal, channel: WEB_CHANNEL, kind: 'human' }, { note });
    audit('web.deliverable.approved', { ...what, contentHash: rec.contentHash, keyRef: proof?.credentialId?.slice(0, 16) ?? null });
    return { id: r.id, slug: r.slug, version: r.version, status: r.status, approvedBy: r.approvedBy ?? null, approvedAt: r.approvedAt ?? null };
  }

  // ---------------------------------------------------------------- review of a task

  // A task in REVIEW waits for a person. They accept the result, always confirmed with the passkey
  // over a binding that names the result they read (in daemon mode: in a terminal, the daemon does
  // not check this kind of binding), or send it back with a comment, which approves nothing (a
  // signed-in session is enough, as for an objective sent back). Then the run goes on.
  function reviewedTask(rt, id) {
    let t; try { t = rt.tasks.get(id); } catch (e) { if (e?.code === 'NOT_FOUND') throw http(404, 'NOT_FOUND', 'Task not found.'); throw e; }
    const review = personReview(t, rt.orchestrator.executorFor(t));
    if (!review) throw http(409, 'NOT_IN_REVIEW', 'This task no longer waits for a review.');
    return { t, review };
  }
  function acceptable(rt, id) {
    if (!decisionsEnabled) throw decisionsOff();
    if (authority.mode !== 'in-process' || rt.approvals.remote) throw http(409, 'REVIEW_ON_CLI', `With the separate approver identity, a result is accepted in a terminal: kelvyron task review ${id} --accept.`);
    const r = reviewedTask(rt, id);
    if (r.review.failed.length) throw http(409, 'CHECKS_FAILED', `Mandatory checks failed (${r.review.failed.join(', ')}). Send the work back, or accept a documented exception in a terminal.`);
    return r;
  }
  // The content of one changed file, to read before deciding (review-changes.mjs). The file is named by
  // its place in the lists of the review that was read, never by a path. A signed-in session only:
  // project files are not for the read-only token.
  const sameReview = (review, sha) => { if (sha !== review.digest) throw http(409, 'BINDING_CHANGED', 'The result changed since you read it. Read it again.'); };
  const placed = (review, ref) => { try { return reviewFile(review, ref); } catch (e) { throw http(422, 'VALIDATION', e.message); } };
  async function taskChange(id, body) {
    const rt = runtime();
    const { t, review } = reviewedTask(rt, id);
    sameReview(review, body.resultSha256);
    const r = await fileChange(reviewRoot(rt, t), placed(review, { list: body.list, index: body.index }), { env });
    return { list: body.list, index: body.index, ...r, file: r.file.slice(0, 300) };
  }
  // The files the person opened on the page, as the page received them. Accepting signs their content
  // too: a file that changed since is refused, whoever changed it.
  const MAX_READ = 100; // what the page lists: 50 names in each list
  function readFiles(body) {
    if (body.read === undefined) return [];
    const ok = Array.isArray(body.read) && body.read.length <= MAX_READ && body.read.every((x) => x && typeof x === 'object' && typeof x.sha256 === 'string' && /^[a-f0-9]{64}$/.test(x.sha256));
    if (!ok) throw http(422, 'VALIDATION', 'The list of the files that were read is not valid.');
    return body.read.map(({ list, index, sha256 }) => ({ list, index, sha256 }));
  }
  function readBinding(rt, { t, review }, read) {
    if (!read.length) return null;
    const root_ = reviewRoot(rt, t); const now = new Map();
    for (const x of read) {
      const file = placed(review, x);
      if (!now.has(file)) now.set(file, fileMark(root_, file));
      if (now.get(file) !== x.sha256) throw http(409, 'FILE_CHANGED', 'A file changed since you read it on this page. Nothing was accepted; read it again.');
    }
    // Over the list as the page sent it: the browser computes the same value before it asks for the passkey.
    return { files: read.length, sha256: createHash('sha256').update(canonical(read)).digest('hex') };
  }
  const reviewed = ({ t, review }) => ({ id: t.id, title: terminalText(t.title), resultSha256: review.digest, sensitiveFiles: review.sensitive.length });
  function acceptTaskOptions(s, id, body) {
    const rt = runtime();
    const r = acceptable(rt, id);
    const note = noteOf(body);
    const read = readFiles(body);
    const what = readBinding(rt, r, read);
    const creds = credentials();
    if (!creds.length) throw http(409, 'NOT_ENROLLED', 'A passkey is required to accept a result; none is enrolled.');
    const ch = authority.challenge('task-review');
    const at = clock();
    const notAfter = Math.min(at + STEP_UP_MS, Date.parse(ch.expiresAt) || at + STEP_UP_MS);
    const binding = taskReviewBinding({ task: reviewed(r), read: what, note, nonce: ch.nonce, rpId: authority.rpId, issuedAt: new Date(at).toISOString(), notAfter: new Date(notAfter).toISOString() });
    keepStepUp(ch.nonce, { session: s.rec.hash, kind: 'task-review', binding, read, expiresAt: notAfter });
    return { stepUpId: ch.nonce, binding, publicKey: { challenge: bindingChallenge(binding), rpId: authority.rpId, allowCredentials: creds.map((c) => ({ type: 'public-key', id: c.id })), userVerification: 'required', timeout: STEP_UP_MS } };
  }
  async function acceptTask(s, id, body) {
    const stepUpId = typeof body.stepUpId === 'string' ? body.stepUpId : '';
    const p = stepUpOf(stepUpId);
    stepUps.delete(stepUpId); // single use
    const rt = runtime();
    const r = acceptable(rt, id);
    const note = noteOf(body);
    const failed = (reason) => audit('web.step_up.failed', { action: 'task.accept', taskId: id, reason });
    if (!p || p.kind !== 'task-review' || p.session !== s.rec.hash || p.expiresAt <= clock()) {
      failed('missing, expired, reused or foreign step-up');
      throw http(401, 'STEP_UP_REQUIRED', 'The passkey confirmation is missing, expired, already used, or belongs to another result or session. Nothing was accepted.');
    }
    let what;
    try { what = readBinding(rt, r, p.read); } catch (e) { failed('a file changed after it was read'); throw e; }
    const binding = taskReviewBinding({ task: reviewed(r), read: what, note, nonce: p.binding.nonce, rpId: p.binding.rpId, issuedAt: p.binding.issuedAt, notAfter: p.binding.notAfter });
    if (canonical(binding) !== canonical(p.binding)) {
      failed('result or note differs from the confirmed one');
      throw http(409, 'BINDING_CHANGED', 'The result or the note changed after the confirmation was prepared. Nothing was accepted; read it and confirm again.');
    }
    let proof;
    try { readAssertionBody(body.assertion); } catch (e) { throw http(422, 'VALIDATION', e.message); }
    try { proof = authority.assert({ purpose: 'task-review', nonce: p.binding.nonce, binding, credential: body.assertion }); } catch (e) {
      failed(String(e.message).slice(0, 200));
      if (e instanceof WebAuthnError) throw http(401, 'STEP_UP_REFUSED', `Passkey confirmation refused: ${e.message}. Nothing was accepted.`);
      throw e;
    }
    credCache = null;
    const done = rt.orchestrator.review(id, { accept: true, note, approver: { name: principal, channel: WEB_CHANNEL, kind: 'human' } });
    audit('web.task.accepted', { taskId: id, resultSha256: r.review.digest, sensitive: r.review.sensitive.length, filesRead: what?.files ?? 0, keyRef: proof?.credentialId?.slice(0, 16) ?? null });
    return { taskId: id, status: done.status, workflowResumed: done.workflowRunId ? await continueRun(done.workflowRunId) : null };
  }
  async function sendTaskBack(s, id, body) {
    const text = cleanText(body.text, { min: 3, max: SEND_BACK_CHARS, what: 'The comment' });
    const rt = runtime();
    const { t, review } = reviewedTask(rt, id);
    // The person comments on the result they read, not on one that came since.
    if (body.resultSha256 !== review.digest) throw http(409, 'BINDING_CHANGED', 'The result changed since you read it. Nothing was sent back; read it again.');
    try { rt.orchestrator.sendBack(id, { text, by: `web:${principal}` }); } catch (e) {
      if (e?.code === 'CONFLICT') throw http(409, 'CONFLICT', safeMessage(e, env));
      if (e?.code === 'VALIDATION') throw http(422, 'VALIDATION', safeMessage(e, env));
      throw e;
    }
    audit('web.task.sent_back', { taskId: id, chars: text.length, round: review.sentBack.length + 1 });
    if (t.workflowRunId) return { taskId: id, status: 'SENT_BACK', workflowResumed: await continueRun(t.workflowRunId), started: null };
    // A task on its own: started at once; what it still needs (an approval) is said.
    let started = null;
    try { started = await runTask(s, id); } catch (e) { audit('web.task.restart.failed', { taskId: id, reason: terminalText(String(e?.message ?? e)).slice(0, 200) }); }
    return { taskId: id, status: 'SENT_BACK', workflowResumed: null, started };
  }

  // ---------------------------------------------------------------- provider check

  // "Check now" on the Providers page: what "kelvyron provider check" does (provider-check.mjs). It
  // starts the agent CLIs and contacts the configured AI services, so the read-only token cannot ask
  // for it. It changes no setting and bills nothing: a signed-in session is enough, no passkey.
  // Requests made at the same time for one project share one check.
  const providerChecks = new Map();
  async function checkProvidersWeb() {
    const rt = runtime();
    if (!providerChecks.has(rt.root)) {
      const check = checkProviders(rt).then((rows) => {
        audit('web.providers.checked', { results: Object.fromEntries(rows.map((r) => [r.id, r.status])) });
        return { at: new Date(clock()).toISOString(), providers: rows.map((r) => ({ id: r.id, kind: r.kind, status: r.status })) };
      });
      providerChecks.set(rt.root, check);
      check.catch(() => {}).finally(() => providerChecks.delete(rt.root));
    }
    return providerChecks.get(rt.root);
  }

  // ---------------------------------------------------------------- isolation self-test

  // "Run the self-test" on the Security page: the same checks as "kelvyron doctor" (the real sandbox
  // with every boundary probe, the workspace manifest, the approval broker), run by this server, which
  // already starts the sandbox for every mission. The result is recorded keyed (security/self-test.json)
  // and audited. A measurement, not a decision: a signed-in session is enough, no passkey. Refused
  // when this server runs inside an agent session. One at a time.
  let selfTesting = false;
  async function runSelfTestWeb() {
    const marker = AGENT_ENV.find((k) => env[k]);
    if (marker) throw http(403, 'AGENT_SESSION', `This server runs inside an agent session (${marker} is set): run "kelvyron doctor" in a terminal.`);
    if (selfTesting) throw http(409, 'BUSY', 'The self-test is already running.');
    selfTesting = true;
    try {
      const rt = runtime();
      const r = await runIsolationSelfTest(rt, { env });
      const w = writeSelfTestRecord(rt.paths.home, rt.audit.key, r);
      const results = Object.fromEntries(ISOLATION_CAPABILITIES.map(([cid]) => [cid, r.capabilities[cid].status]));
      if (w.recorded) rt.audit.record('security.selftest', { at: r.at, kernel: r.kernel, results, channel: 'web' }, `web:${principal}`);
      return { at: r.at, recorded: w.recorded, detail: w.recorded ? null : w.detail, results };
    } finally { selfTesting = false; }
  }

  // ---------------------------------------------------------------- objectives

  // A person starts an objective from the web UI. With "let the agents decide" (agentsDecide) they
  // also grant the autonomy mandate of the new run (run.autonomy, SENSITIVE). In-process mode: confirmed
  // with the passkey, or by the open decision window, before the objective is created. Daemon mode:
  // the objective is created with the mandate pending; the person then confirms it like any decision
  // (passkey verified and grant signed by the approval daemon), which starts the run (decide above).
  // Without it the plan and its tasks wait for the person's decision as usual.
  const OBJECTIVE_MAX = 2000;
  const MANDATE_RECORD = { class: 'SENSITIVE', action: 'run.autonomy' };
  function parseObjective(body) {
    const objective = cleanText(body.objective, { min: 3, max: OBJECTIVE_MAX, what: 'The objective' });
    if (typeof body.agentsDecide !== 'boolean') throw http(422, 'VALIDATION', 'agentsDecide must be true or false.');
    const budgetUsd = body.budgetUsd ?? null;
    if (budgetUsd !== null && !(typeof budgetUsd === 'number' && Number.isFinite(budgetUsd) && budgetUsd > 0 && budgetUsd <= 10000)) throw http(422, 'VALIDATION', 'budgetUsd must be a number above 0 and at most 10000, or null.');
    // The interface language of the person, for the texts the agents write (used when the project
    // has no language of its own). Not part of the passkey binding: it changes no permission.
    const language = body.language ?? null;
    if (language !== null && !LANGUAGES.includes(language)) throw http(422, 'VALIDATION', `language must be one of ${LANGUAGES.join(', ')}, or null.`);
    return { objective, agentsDecide: body.agentsDecide, budgetUsd: budgetUsd === null ? null : Math.round(budgetUsd * 100) / 100, language };
  }
  function mandateAllowed(rt) {
    if (!decisionsEnabled) throw decisionsOff();
    const refusal = grantRefusal(rt, MANDATE_RECORD, env);
    if (refusal) throw http(403, 'POLICY_REFUSED', refusal);
  }
  const daemonMandate = (rt) => authority.mode === 'daemon' || Boolean(rt.approvals.remote);
  const objectiveDigest = (o) => createHash('sha256').update(o.objective, 'utf8').digest('hex');
  function objectiveOptions(s, body) {
    const o = parseObjective(body);
    if (!o.agentsDecide) throw http(422, 'VALIDATION', 'Only an objective the agents decide needs a confirmation; send it to /objectives directly.');
    const rt = runtime();
    mandateAllowed(rt);
    // Daemon mode: nothing to sign before the objective exists; the mandate is confirmed afterwards.
    if (daemonMandate(rt)) return { confirmAfter: true, mode: 'daemon' };
    const creds = credentials();
    if (!creds.length) throw http(409, 'NOT_ENROLLED', 'A passkey is required to let the agents decide; none is enrolled.');
    const ch = authority.challenge('objective');
    const now = clock();
    const notAfter = Math.min(now + STEP_UP_MS, Date.parse(ch.expiresAt) || now + STEP_UP_MS);
    const binding = objectiveBinding({ objectiveSha256: objectiveDigest(o), objectiveLength: o.objective.length, budgetUsd: o.budgetUsd, nonce: ch.nonce, rpId: authority.rpId, issuedAt: new Date(now).toISOString(), notAfter: new Date(notAfter).toISOString() });
    const windowed = inWindow(s, MANDATE_RECORD);
    keepStepUp(ch.nonce, { session: s.rec.hash, objective: binding.objective.sha256, binding, expiresAt: notAfter, windowed });
    if (windowed) return { stepUpId: ch.nonce, binding, windowed: true, windowExpiresAt: new Date(windows.get(s.rec.hash)).toISOString() };
    return { stepUpId: ch.nonce, binding, windowed: false, publicKey: { challenge: bindingChallenge(binding), rpId: authority.rpId, allowCredentials: creds.map((c) => ({ type: 'public-key', id: c.id })), userVerification: 'required', timeout: STEP_UP_MS } };
  }
  // Asked when the form of a new objective opens: does the folder have the latest version of its
  // remote? It contacts that remote with the person's git credentials, so a session is required.
  // Requests made at the same time for one project share one check.
  const remoteChecks = new Map();
  async function objectiveFolder() {
    const rt = runtime();
    if (rt.config.git?.checkRemote === false) return { state: 'OFF', remote: null, host: null, branches: [], command: null, cause: null };
    if (!remoteChecks.has(rt.root)) {
      const check = remoteState(rt.root, { env }).then((r) => {
        if (r.remote) audit('git.remote.checked', { remote: r.remote, host: r.host, state: r.state });
        return r;
      });
      remoteChecks.set(rt.root, check);
      check.catch(() => {}).finally(() => remoteChecks.delete(rt.root));
    }
    return redact(await remoteChecks.get(rt.root), { env });
  }
  // The logins of agent CLIs that end soon, asked with the folder: dates from files of this computer only.
  const objectiveLogins = () => ({ logins: endingLogins(runtime().agentProviders, env, { now: clock() }) });
  async function createObjective(s, body) {
    const o = parseObjective(body);
    const rt = runtime();
    let proof = null; let p = null;
    const later = o.agentsDecide && daemonMandate(rt);
    if (o.agentsDecide) mandateAllowed(rt);
    if (o.agentsDecide && !later) {
      const stepUpId = typeof body.stepUpId === 'string' ? body.stepUpId : '';
      p = stepUpOf(stepUpId);
      stepUps.delete(stepUpId);
      if (!p || p.session !== s.rec.hash || !p.objective || p.expiresAt <= clock()) {
        audit('web.step_up.failed', { action: 'run.autonomy', reason: 'missing, expired, reused or foreign step-up' });
        throw http(401, 'STEP_UP_REQUIRED', 'The passkey confirmation is missing, expired, already used, or belongs to another objective or session. Nothing was created.');
      }
      const binding = objectiveBinding({ objectiveSha256: objectiveDigest(o), objectiveLength: o.objective.length, budgetUsd: o.budgetUsd, nonce: p.binding.nonce, rpId: p.binding.rpId, issuedAt: p.binding.issuedAt, notAfter: p.binding.notAfter });
      if (canonical(binding) !== canonical(p.binding)) {
        audit('web.step_up.failed', { action: 'run.autonomy', reason: 'objective changed after the confirmation was prepared' });
        throw http(409, 'BINDING_CHANGED', 'The objective changed after the confirmation was prepared. Nothing was created; confirm again.');
      }
      if (p.windowed) {
        if (!inWindow(s, MANDATE_RECORD)) {
          audit('web.step_up.failed', { action: 'run.autonomy', reason: 'decision window closed' });
          throw http(401, 'WINDOW_CLOSED', 'The passkey window closed before the objective was sent. Nothing was created; confirm with your passkey.');
        }
      } else {
        try { readAssertionBody(body.assertion); } catch (e) { throw http(422, 'VALIDATION', e.message); }
        try { proof = authority.assert({ purpose: 'objective', nonce: p.binding.nonce, binding, credential: body.assertion }); } catch (e) {
          audit('web.step_up.failed', { action: 'run.autonomy', reason: String(e.message).slice(0, 200) });
          if (e instanceof WebAuthnError) throw http(401, 'STEP_UP_REFUSED', `Passkey confirmation refused: ${e.message}. Nothing was created.`);
          throw e;
        }
        openWindow(s.rec.hash);
      }
    }
    let planned;
    // A pending mandate (daemon mode): no autopilot yet, so nothing starts before the person decides.
    try { planned = await rt.orchestrator.plan(o.objective, { actor: `web:${principal}`, autopilot: !later, language: o.language }); } catch (e) {
      if (e?.code === 'VALIDATION') throw http(422, 'VALIDATION', safeMessage(e, env));
      if (e?.code === 'NOT_FOUND') throw http(409, 'NOT_INITIALIZED', safeMessage(e, env));
      throw e;
    }
    const runId = planned.run.id;
    let mandate = null; let warning = null; let pending = null;
    if (later) {
      try { pending = rt.orchestrator.requestMandate(runId, { requestedBy: `web:${principal}`, budgetUsd: o.budgetUsd, startWhenDecided: true }); } catch (e) {
        warning = `The objective was created, but the agents could not be given the decisions (${safeMessage(e, env)}): you decide.`;
      }
    } else if (o.agentsDecide) {
      try { mandate = rt.orchestrator.grantMandate(runId, { approver: { name: principal, channel: WEB_CHANNEL, kind: 'human' }, budgetUsd: o.budgetUsd }); } catch (e) {
        warning = `The objective was created, but the agents could not be given the decisions (${safeMessage(e, env)}): you decide.`;
      }
    }
    credCache = null;
    audit('web.objective.created', { runId, chars: o.objective.length, agentsDecide: Boolean(mandate || pending), mandate: mandate?.id ?? pending?.id ?? null, budgetUsd: o.budgetUsd,
      ...(pending ? { confirmedBy: 'pending-daemon' } : o.agentsDecide ? { confirmedBy: p?.windowed ? 'window' : 'passkey', keyRef: proof?.credentialId?.slice(0, 16) ?? 'window' } : {}) });
    // A pending mandate: the run waits for the person's confirmation (it starts when they decide).
    let started = null;
    if (!pending) { try { started = await runWorkflowWeb(s, runId); } catch (e) { audit('web.workflow.resume.failed', { runId, reason: terminalText(String(e?.message ?? e)).slice(0, 200) }); } }
    const autonomy = mandate ? { approvalId: mandate.id, status: 'ACTIVE', until: mandate.expiresAt } : pending ? { approvalId: pending.id, status: 'PENDING', until: null } : null;
    return { runId, workflowId: planned.run.workflowId, autonomy, started, ...(warning ? { warning } : {}) };
  }
  /**
   * "Request changes": the plan and its tasks go back to the author with the person's comment, or, at
   * the acceptance, the delivered tasks named in `tasks` go back to the agents; then the run continues.
   */
  async function reviseRun(s, id, body) {
    const feedback = cleanText(body.feedback, { min: 3, max: 4000, what: 'The comment' });
    let tasks;
    if (body.tasks !== undefined) {
      if (!Array.isArray(body.tasks) || body.tasks.length < 1 || body.tasks.length > 12 || body.tasks.some((k) => typeof k !== 'string' || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(k))) {
        throw http(422, 'VALIDATION', 'Name 1 to 12 delivered tasks to redo, by their keys.');
      }
      tasks = [...new Set(body.tasks)];
    }
    const rt = runtime();
    try { rt.workflows.getRun(id); } catch (e) { if (e?.code === 'NOT_FOUND') throw http(404, 'NOT_FOUND', 'Workflow run not found.'); throw e; }
    let sentBack = 'plan';
    try { sentBack = rt.orchestrator.requestChanges(id, { feedback, by: `web:${principal}`, tasks }).sentBack ?? 'plan'; } catch (e) {
      if (e?.code === 'CONFLICT') throw http(409, 'CONFLICT', safeMessage(e, env));
      if (e?.code === 'VALIDATION') throw http(422, 'VALIDATION', safeMessage(e, env));
      throw e;
    }
    audit('web.objective.changes_requested', { runId: id, chars: feedback.length, sentBack, ...(tasks ? { tasks: tasks.length } : {}) });
    let started = null;
    try { started = await runWorkflowWeb(s, id); } catch (e) { audit('web.workflow.resume.failed', { runId: id, reason: terminalText(String(e?.message ?? e)).slice(0, 200) }); }
    return { runId: id, status: sentBack === 'work' ? 'REWORKING' : 'REVISING', started };
  }

  /**
   * After a web approval: the workflow runs whose task waited for exactly this approval continue by
   * themselves. A run whose autopilot was never set (older runs) gets it on; a run a person paused
   * stays paused. Never in AGENT_FIRST mode.
   */
  /** A run goes on after a decision of the person: its id when a chain started, else null (see below). */
  async function continueRun(runId) {
    try {
      const rt = runtime();
      if (rt.config.interaction === 'AGENT_FIRST') return null;
      const ap = autopilotOf(rt.workflows.getRun(runId));
      if (ap && !ap.enabled) return null;
      if (!ap) setAutopilot(rt, runId, { enabled: true, by: `web:${principal}` });
      await pilotFor().tick('approval', { only: runId });
      return pilotFor().chainOf(runId) ? runId : null;
    } catch (e) { audit('web.workflow.resume.failed', { runId, reason: terminalText(String(e?.message ?? e)).slice(0, 200) }); return null; }
  }
  async function resumeAfterApproval(approvalId) {
    try {
      const rt = runtime();
      if (rt.config.interaction === 'AGENT_FIRST') return null;
      const re = new RegExp(`^awaiting approval ${approvalId}(\\b|$)`);
      const runIds = [...new Set(rt.tasks.list({ status: 'BLOCKED' }).filter((t) => t.workflowRunId && re.test(t.blockedReason ?? '')).map((t) => t.workflowRunId))];
      for (const runId of runIds) if (await continueRun(runId)) return runId;
    } catch (e) { audit('web.workflow.resume.failed', { approvalId, reason: terminalText(String(e?.message ?? e)).slice(0, 200) }); }
    return null;
  }

  /** Whether this server process runs the execution (so it can cancel it). */
  const holders = () => [...runs, ...[...pilots.values()].flatMap((p) => p.holders())];
  const executionHeld = (id) => holders().some((e) => e.rt.orchestrator?.executions?.holds(id));

  function cancelExecution(s, id) {
    const owner = holders().find((e) => e.rt.orchestrator?.executions?.holds(id));
    const rt = owner?.rt ?? runtime();
    const rec = rt.state.get('executions', id);
    if (!rec) throw http(404, 'NOT_FOUND', 'Execution not found.');
    if (rec.status !== 'RUNNING') throw http(409, 'CONFLICT', `This execution is ${rec.status}; only a running execution can be cancelled.`);
    if (!owner) throw http(409, 'NOT_CANCELLABLE', 'This execution was started by another process (the CLI or another server); stop it there.');
    rt.orchestrator.executions.cancel(id, `web:${principal}`);
    audit('web.execution.cancel', { executionId: id, taskId: rec.taskId });
    return redact(executionView(rt.state.get('executions', id), { held: executionHeld }), { env });
  }

  async function message(s, id, body) {
    const text = cleanText(body.text, { max: WEB.maxMessageChars, what: 'The message' });
    const rt = runtime();
    const prev = rt.state.get('missions', id);
    if (!prev) throw http(404, 'NOT_FOUND', 'Mission not found.');
    if (runs.size >= WEB.maxRuns) throw http(429, 'TOO_MANY_RUNS', `At most ${WEB.maxRuns} missions can be started from the web UI at once.`, { 'Retry-After': '30' });
    // A continuation is a new mission and needs its own agent.execute approval. Asked for here, so a
    // missing approval never creates a failed mission.
    const target = `task:${prev.taskId}`;
    if (!rt.guard.check({ action: 'agent.execute', target }).allowed) {
      const req = rt.approvals.request({ action: 'agent.execute', target, environment: 'local', reason: `Follow-up message to mission ${id} from the web console`, requestedBy: `web:${principal}` });
      audit('web.mission.message', { missionId: id, chars: text.length, outcome: 'approval-required', approvalId: req.id });
      return { status: 'APPROVAL_REQUIRED', missionId: id, approvalId: req.id, reason: 'Each follow-up runs as a new mission and needs its own agent.execute approval. Decide it on the Approvals page, then send the message again.' };
    }
    const since = new Date(clock() - 1000).toISOString();
    const ac = new AbortController();
    audit('web.mission.message', { missionId: id, chars: text.length, outcome: 'started' });
    const p = rt.missions.continue(id, text, { actor: `web:${principal}`, signal: ac.signal });
    track(rt, 'message', id, p, ac);
    const r = await settle(rt, p, (m) => m.parentMissionId === id && m.createdAt >= since);
    if (r.error) throw r.error;
    const m = r.running ?? (r.outcome?.mission ?? latestMission(rt, (x) => x.parentMissionId === id && x.createdAt >= since));
    return { status: r.outcome ? String(r.outcome.status) : 'RUNNING', missionId: m?.id ?? null, parentMissionId: id, reason: null };
  }

  function cancel(s, id) {
    // Prefer the runtime that launched the mission (it holds the child process handle).
    const owner = [...runs].find((e) => e.rt.missions.children.has(id));
    const rt = owner?.rt ?? runtime();
    if (!rt.state.get('missions', id)) throw http(404, 'NOT_FOUND', 'Mission not found.');
    const m = rt.missions.cancel(id, `web:${principal}`);
    audit('web.mission.cancel', { missionId: id });
    return missionView(m);
  }

  // ---------------------------------------------------------------- SSE

  const streams = new Set();
  // Each stream follows the audit log of its project; the offsets are kept per project.
  const tails = new Map();
  let timer = null;
  const tailOf = (r) => { let t = tails.get(r); if (!t) { t = { file: projectPaths(r, env).audit, offset: null }; tails.set(r, t); } return t; };
  // Streams opened with "projects=all" are also told when another project changes (the list of
  // projects and what waits in each): one "projects.changed" event naming the project, never the
  // content of its events. The registry is read again every 30 seconds while such a stream is open.
  let registry = { at: null, list: [] };
  const knownList = () => {
    if (registry.at === null || clock() - registry.at >= 30_000) {
      let list = registry.list;
      try { list = knownProjects(served, env); } catch (e) { log(`project registry unreadable: ${e?.code ?? 'ERROR'}`); }
      registry = { at: clock(), list };
    }
    return registry.list;
  };

  function writeEvent(st, ev) {
    let json = JSON.stringify(ev);
    if (Buffer.byteLength(json) > WEB.maxEventBytes) {
      const d = { ...ev.data }; if (typeof d.text === 'string') d.text = `${d.text.slice(0, 2000)} [truncated]`;
      json = JSON.stringify({ ...ev, data: d });
      if (Buffer.byteLength(json) > WEB.maxEventBytes) return;
    }
    if (st.res.writableLength > WEB.maxBufferedBytes) { closeStream(st); return; } // slow consumer
    st.res.write(`id: ${String(ev.id).replace(/[\r\n]/g, '')}\ndata: ${json}\n\n`);
  }
  function closeStream(st) {
    if (!streams.has(st)) return;
    streams.delete(st);
    clearInterval(st.heartbeat); clearTimeout(st.lifetime);
    try { st.res.end(); } catch { /* gone */ }
    if (!streams.size && timer) { clearInterval(timer); timer = null; }
  }
  function tick() {
    const watchers = [...streams].filter((st) => st.watch);
    const roots = new Set([...streams].map((st) => st.root));
    const ids = new Map();
    if (watchers.length) for (const k of knownList()) { roots.add(k.root); ids.set(k.root, k.id); }
    for (const pr of roots) {
      const t = tailOf(pr);
      if (t.offset === null) t.offset = fileSize(t.file);
      const r = readFrom(t.file, t.offset, WEB.maxReadPerTick);
      if (r?.reset) { t.offset = r.size; continue; }
      if (!r || !r.buf.length) continue;
      const last = r.buf.lastIndexOf(0x0a);
      if (last < 0) continue;
      const chunk = r.buf.subarray(0, last + 1);
      t.offset += chunk.length;
      let changed = false;
      for (const line of chunk.toString('utf8').split('\n')) {
        if (!line.trim()) continue;
        let e; try { e = JSON.parse(line); } catch { continue; }
        const ev = auditToEvent(e, env);
        if (!ev) continue;
        changed = true;
        for (const st of streams) if (st.root === pr) writeEvent(st, ev);
      }
      const id = ids.get(pr);
      if (changed && id) {
        const note = { id: `projects:${id}:${t.offset}`, type: 'projects.changed', at: new Date(clock()).toISOString(), subject: id, data: { project: id } };
        for (const st of watchers) if (st.projectId !== id) writeEvent(st, note);
      }
    }
    for (const st of streams) {
      if (!st.mission) continue;
      const mr = readFrom(st.mission.file, st.mission.offset, 64 * 1024);
      if (!mr || !mr.buf.length) continue;
      const last = mr.buf.lastIndexOf(0x0a);
      if (last < 0) continue;
      let off = st.mission.offset; let count = 0;
      for (const part of mr.buf.subarray(0, last + 1).toString('utf8').split('\n').slice(0, -1)) {
        const seq = off; off += Buffer.byteLength(part) + 1;
        if (st.mission.skipFirst) { st.mission.skipFirst = false; continue; }
        if (!part.trim()) continue;
        const line = logLine(seq, part, env);
        writeEvent(st, { id: `${st.mission.id}:${seq}`, type: 'mission.output', at: line.at || new Date(clock()).toISOString(), subject: st.mission.id, data: { missionId: st.mission.id, ...line } });
        if (++count >= WEB.maxLinesPerTick) break;
      }
      st.mission.offset = off;
    }
  }

  function openStream(req, res, url, sendHeaders) {
    const keys = [...url.searchParams.keys()];
    // "project" was resolved by the server (it is the scope of this request).
    if (keys.some((k) => !['mission', 'after', 'project', 'projects'].includes(k)) || new Set(keys).size !== keys.length) throw http(400, 'VALIDATION', 'Allowed query parameters: mission, after, project, projects.');
    const watch = url.searchParams.has('projects');
    if (watch && (url.searchParams.get('projects') !== 'all' || url.searchParams.has('mission'))) throw http(400, 'VALIDATION', 'projects takes the value all, without mission.');
    let mission = null;
    const mid = url.searchParams.get('mission');
    if (mid !== null) {
      if (!MISSION_ID.test(mid)) throw http(400, 'VALIDATION', 'Invalid mission id.');
      const rt = runtime();
      if (!rt.state.get('missions', mid)) throw http(404, 'NOT_FOUND', 'Mission not found.');
      const dir = join(projectPaths(here(), env).missions, mid);
      let dst = null; try { dst = lstatSync(dir); } catch { /* no output yet */ }
      if (dst && (dst.isSymbolicLink() || !dst.isDirectory())) throw http(500, 'INTEGRITY', 'The mission output directory is not a plain directory.');
      const file = join(dir, 'events.jsonl');
      const after = url.searchParams.get('after');
      let offset = fileSize(file); let skipFirst = false;
      if (after !== null) {
        if (!/^[0-9]{1,12}$/.test(after)) throw http(400, 'VALIDATION', 'after must be a log sequence number.');
        offset = Math.min(Number(after), offset); skipFirst = Number(after) < fileSize(file);
      }
      mission = { id: mid, file, offset, skipFirst };
    } else if (url.searchParams.has('after')) throw http(400, 'VALIDATION', 'after needs mission.');
    if (streams.size >= WEB.maxStreams) throw http(429, 'TOO_MANY_STREAMS', `At most ${WEB.maxStreams} event streams at once.`, { 'Retry-After': '10' });
    req.socket.setTimeout(0);
    sendHeaders();
    const st = { res, mission, root: here(), watch, projectId: projectId(here()) };
    if (watch) {
      registry.at = null;
      // Changes are counted from now on in every project (not from the first tick a second later).
      for (const k of knownList()) { const t = tailOf(k.root); if (t.offset === null) t.offset = fileSize(t.file); }
    }
    const tl = tailOf(st.root);
    if (tl.offset === null) tl.offset = fileSize(tl.file);
    streams.add(st);
    st.heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch { closeStream(st); } }, WEB.heartbeatMs);
    st.lifetime = setTimeout(() => closeStream(st), WEB.streamLifetimeMs);
    st.heartbeat.unref?.(); st.lifetime.unref?.();
    res.write(`retry: 5000\n: kelvyron events, bounded to ${WEB.streamLifetimeMs / 60000} minutes; reconnect after\n\n`);
    req.on('close', () => closeStream(st));
    res.on('error', () => closeStream(st));
    if (!timer) { timer = setInterval(() => { try { tick(); } catch (e) { log(`events tick failed: ${e?.code ?? 'ERROR'}`); } }, WEB.tickMs); timer.unref?.(); }
  }

  // ---------------------------------------------------------------- provider configuration

  /** Whether provider keys and settings can be changed from the web UI right now, and why not. */
  function providerWritable(rt) {
    const marker = AGENT_ENV.find((k) => env[k]);
    if (marker) return { ok: false, code: 'AGENT_SESSION', reason: `This server runs inside an agent session (${marker} is set): provider configuration cannot be changed from it.` };
    if (rt.config.interaction === 'AGENT_FIRST') return { ok: false, code: 'AGENT_FIRST', reason: 'AGENT_FIRST mode: provider keys and settings are not changed from the web UI (an unconfined agent shares this account). Use the global config and environment variables.' };
    if (daemonRequired) return { ok: false, code: 'APPROVER_DAEMON_REQUIRED', reason: DAEMON_REQUIRED };
    let n = 0; try { n = credentials().length; } catch { /* unreadable: none */ }
    if (!n) return { ok: false, code: 'NOT_ENROLLED', reason: 'A passkey is required to confirm provider changes; none is enrolled.' };
    return { ok: true, code: null, reason: null };
  }
  function requireWritable(rt) {
    const w = providerWritable(rt);
    if (!w.ok) throw http(['AGENT_SESSION', 'APPROVER_DAEMON_REQUIRED'].includes(w.code) ? 403 : 409, w.code, w.reason);
  }
  const changeOf = (rt, body) => { try { return normalizeChange(rt, body.change); } catch (e) { if (e?.code === 'VALIDATION') throw http(422, 'VALIDATION', e.message); throw e; } };
  const changeAudit = (c) => (c.type === 'SETTINGS' ? { type: c.type, paths: Object.keys(c.values) } : { type: c.type, provider: c.provider, variable: c.variable });

  function providerConfigOptions(s, body) {
    const rt = runtime();
    requireWritable(rt);
    const change = changeOf(rt, body);
    const creds = credentials();
    const ch = authority.challenge('config');
    const now = clock();
    const notAfter = Math.min(now + STEP_UP_MS, Date.parse(ch.expiresAt) || now + STEP_UP_MS);
    const binding = configBinding({ change, nonce: ch.nonce, rpId: authority.rpId, issuedAt: new Date(now).toISOString(), notAfter: new Date(notAfter).toISOString() });
    for (const [k, v] of stepUps) if (v.expiresAt <= now) stepUps.delete(k);
    while (stepUps.size >= WEB.maxStepUps) stepUps.delete(stepUps.keys().next().value);
    stepUps.set(ch.nonce, { session: s.rec.hash, kind: 'config', binding, expiresAt: notAfter, root: here() });
    return { stepUpId: ch.nonce, binding, publicKey: { challenge: bindingChallenge(binding), rpId: authority.rpId, allowCredentials: creds.map((c) => ({ type: 'public-key', id: c.id })), userVerification: 'required', timeout: STEP_UP_MS } };
  }

  function providerConfig(s, body) {
    const stepUpId = typeof body.stepUpId === 'string' ? body.stepUpId : '';
    const p = stepUpOf(stepUpId);
    stepUps.delete(stepUpId); // single use
    const rt = runtime();
    requireWritable(rt);
    const change = changeOf(rt, body);
    if (!p || p.kind !== 'config' || p.session !== s.rec.hash || p.expiresAt <= clock()) {
      audit('web.step_up.failed', { purpose: 'provider-config', ...changeAudit(change), reason: 'missing, expired, reused or foreign step-up' });
      throw http(401, 'STEP_UP_REQUIRED', 'The passkey confirmation is missing, expired, already used, or belongs to another change or session. Nothing was changed.');
    }
    if (canonical(change) !== canonical(p.binding.change)) {
      audit('web.step_up.failed', { purpose: 'provider-config', ...changeAudit(change), reason: 'change differs from the confirmed one' });
      throw http(409, 'BINDING_CHANGED', 'The change differs from the one confirmed with the passkey. Nothing was changed; prepare it again.');
    }
    // The key itself is sent only now, and must be the one whose digest was confirmed.
    let value = null;
    if (change.type === 'SET_KEY') {
      try { value = keyMatches(change, body.value); } catch (e) { if (e?.code === 'VALIDATION') throw http(422, 'VALIDATION', e.message); throw e; }
      if (!value) {
        audit('web.step_up.failed', { purpose: 'provider-config', ...changeAudit(change), reason: 'key does not match the confirmed digest' });
        throw http(409, 'BINDING_CHANGED', 'The key does not match the one confirmed with the passkey (digest, length or last characters). Nothing was changed.');
      }
    }
    // Daemon mode: provider keys live in the approval daemon's home. The daemon verifies the passkey
    // assertion over this exact change, checks the key against the confirmed digest and stores it;
    // nothing is written to the user's disk.
    const daemonKeys = authority.mode === 'daemon' && change.type !== 'SETTINGS';
    let proof; let stored = null;
    try {
      const assertion = readAssertionBody(body.assertion);
      if (daemonKeys) stored = change.type === 'SET_KEY'
        ? remote.secretSet({ provider: change.provider, value, ...configBindingProof(p.binding, assertion) })
        : remote.secretRemove({ provider: change.provider, ...configBindingProof(p.binding, assertion) });
      else proof = authority.assert({ purpose: 'config', nonce: p.binding.nonce, binding: p.binding, credential: body.assertion });
    } catch (e) {
      audit('web.step_up.failed', { purpose: 'provider-config', ...changeAudit(change), reason: String(e.message).slice(0, 200) });
      if (e instanceof WebAuthnError || /passkey refused/i.test(String(e?.message))) throw http(401, 'STEP_UP_REFUSED', `Passkey confirmation refused: ${e.message}. Nothing was changed.`);
      throw e;
    }
    credCache = null;
    const keyRef = daemonKeys ? 'verified-by-daemon' : String(proof?.credentialId ?? '').slice(0, 16);
    let warning = null;
    if (change.type === 'SET_KEY') {
      const r = daemonKeys ? stored : setProviderSecret(env, change.provider, value, { now: new Date(clock()).toISOString() });
      value = null;
      warning = r.warning ?? null;
      audit('web.provider.key.set', { provider: change.provider, variable: change.variable, replaced: r.replaced, keyRef, protection: r.protection ?? 'daemon' });
    } else if (change.type === 'REMOVE_KEY') {
      const r = daemonKeys ? stored : removeProviderSecret(env, change.provider);
      audit('web.provider.key.removed', { provider: change.provider, variable: change.variable, existed: r.existed, keyRef });
    } else {
      let r;
      try { r = applySettings(rt, change.values); } catch (e) { if (e?.code === 'VALIDATION') throw http(422, 'VALIDATION', safeMessage(e, env)); throw e; }
      audit('web.provider.settings', { paths: Object.keys(change.values), before: r.before, after: change.values, keyRef });
    }
    const fresh = runtime();
    const out = redact(providerSettingsView(fresh, { writable: providerWritable(fresh) }), { env });
    if (warning) out.warning = warning;
    return out;
  }

  // ------------------------------------------------------------ project settings
  // The settings page (runtime/api/runtime-settings.mjs): same rules as provider settings (signed-in
  // person, passkey step-up over the exact change, single use, refused in an agent session, in
  // AGENT_FIRST mode or without an enrolled passkey).
  const projectChangeOf = (rt, body) => {
    try { return normalizeProjectChange(rt, body.change); } catch (e) {
      if (e?.code === 'VALIDATION') throw http(422, 'VALIDATION', e.message);
      if (e?.code === 'CONFLICT') throw http(409, 'AGENT_BUSY', e.message);
      throw e;
    }
  };
  const projectAudit = (c) => ({ type: c.type, paths: Object.keys(c.values), agents: Object.keys(c.agents) });
  function settingsWritable(rt) {
    const w = providerWritable(rt);
    if (!w.ok) return { ...w, reason: String(w.reason).replace(/provider (configuration|keys and settings|changes)/, 'settings') };
    return w;
  }
  function requireSettingsWritable(rt) {
    const w = settingsWritable(rt);
    if (!w.ok) throw http(['AGENT_SESSION', 'APPROVER_DAEMON_REQUIRED'].includes(w.code) ? 403 : 409, w.code, w.reason);
  }

  function settingsOptions(s, body) {
    const rt = runtime();
    requireSettingsWritable(rt);
    rt.orchestrator.requireProject();
    const change = projectChangeOf(rt, body);
    const creds = credentials();
    const ch = authority.challenge('config');
    const now = clock();
    const notAfter = Math.min(now + STEP_UP_MS, Date.parse(ch.expiresAt) || now + STEP_UP_MS);
    const binding = configBinding({ change, nonce: ch.nonce, rpId: authority.rpId, issuedAt: new Date(now).toISOString(), notAfter: new Date(notAfter).toISOString() });
    for (const [k, v] of stepUps) if (v.expiresAt <= now) stepUps.delete(k);
    while (stepUps.size >= WEB.maxStepUps) stepUps.delete(stepUps.keys().next().value);
    stepUps.set(ch.nonce, { session: s.rec.hash, kind: 'settings', binding, expiresAt: notAfter, root: here() });
    return { stepUpId: ch.nonce, binding, publicKey: { challenge: bindingChallenge(binding), rpId: authority.rpId, allowCredentials: creds.map((c) => ({ type: 'public-key', id: c.id })), userVerification: 'required', timeout: STEP_UP_MS } };
  }

  function settingsChange(s, body) {
    const stepUpId = typeof body.stepUpId === 'string' ? body.stepUpId : '';
    const p = stepUpOf(stepUpId);
    stepUps.delete(stepUpId); // single use
    const rt = runtime();
    requireSettingsWritable(rt);
    const change = projectChangeOf(rt, body);
    if (!p || p.kind !== 'settings' || p.session !== s.rec.hash || p.expiresAt <= clock()) {
      audit('web.step_up.failed', { purpose: 'settings', ...projectAudit(change), reason: 'missing, expired, reused or foreign step-up' });
      throw http(401, 'STEP_UP_REQUIRED', 'The passkey confirmation is missing, expired, already used, or belongs to another change or session. Nothing was changed.');
    }
    if (canonical(change) !== canonical(p.binding.change)) {
      audit('web.step_up.failed', { purpose: 'settings', ...projectAudit(change), reason: 'change differs from the confirmed one' });
      throw http(409, 'BINDING_CHANGED', 'The change differs from the one confirmed with the passkey. Nothing was changed; prepare it again.');
    }
    let proof;
    try { proof = authority.assert({ purpose: 'config', nonce: p.binding.nonce, binding: p.binding, credential: body.assertion }); }
    catch (e) {
      audit('web.step_up.failed', { purpose: 'settings', ...projectAudit(change), reason: String(e.message).slice(0, 200) });
      if (e instanceof WebAuthnError || /passkey refused/i.test(String(e?.message))) throw http(401, 'STEP_UP_REFUSED', `Passkey confirmation refused: ${e.message}. Nothing was changed.`);
      throw e;
    }
    credCache = null;
    const keyRef = String(proof?.credentialId ?? '').slice(0, 16);
    let r;
    try { r = applyProjectChange(rt, change, `web:${principal}`); } catch (e) {
      if (e?.code === 'VALIDATION') throw http(422, 'VALIDATION', safeMessage(e, env));
      if (e?.code === 'CONFLICT') throw http(409, 'AGENT_BUSY', safeMessage(e, env));
      throw e;
    }
    audit('web.settings.changed', { paths: Object.keys(change.values), before: r.before, after: change.values, agents: r.agents, keyRef });
    const fresh = runtime();
    return redact(runtimeSettingsView(fresh, { writable: settingsWritable(fresh) }), { env });
  }

  // ---------------------------------------------------------------- routing

  /** Sign-in, sign-out and the event stream: answered without a project (a server without one). */
  const projectFree = (r) => ['public', 'pre', 'events'].includes(r.kind) || r.intents?.includes('auth') === true;

  /** Returns a route descriptor for a web endpoint, or null when the path is not one. */
  function route(method, path) {
    if (path === '/auth/status') return { kind: 'public', name: 'status' };
    const pre = { '/auth/enroll/options': 'enrollOptions', '/auth/enroll': 'enroll', '/auth/login/options': 'loginOptions', '/auth/login': 'login', '/auth/totp/login': 'totpLogin' }[path];
    if (pre) return { kind: 'pre', name: pre };
    if (path === '/auth/logout') return { kind: 'session', name: 'logout', intents: ['auth'] };
    if (path === '/auth/unlock') return { kind: 'session', name: 'unlock', intents: ['auth'] };
    if (path === '/approvals/batch/options') return { kind: 'session', name: 'batchOptions', intents: ['approval-decision'] };
    if (path === '/approvals/batch/decide') return { kind: 'session', name: 'batchDecide', intents: ['approval-decision'] };
    let m = /^\/approvals\/([^/]+)\/decision(\/options)?$/.exec(path);
    if (m) return { kind: 'session', name: m[2] ? 'decisionOptions' : 'decide', rawId: m[1], idRe: APPROVAL_ID, intents: ['approval-decision'] };
    m = /^\/tasks\/([^/]+)\/(run|answer)$/.exec(path);
    if (m) return { kind: 'session', name: m[2] === 'run' ? 'runTask' : 'answerTask', rawId: m[1], idRe: TASK_ID, intents: ['mission'] };
    m = /^\/tasks\/([^/]+)\/change$/.exec(path);
    if (m) return { kind: 'session', name: 'taskChange', rawId: m[1], idRe: TASK_ID, intents: ['task-review'] };
    m = /^\/tasks\/([^/]+)\/(accept|accept\/options|send-back)$/.exec(path);
    if (m) return { kind: 'session', name: { accept: 'acceptTask', 'accept/options': 'acceptTaskOptions', 'send-back': 'sendTaskBack' }[m[2]], rawId: m[1], idRe: TASK_ID, intents: [m[2] === 'send-back' ? 'mission' : 'task-review'] };
    if (path === '/objectives/options') return { kind: 'session', name: 'objectiveOptions', intents: ['mission'] };
    if (path === '/objectives/folder') return { kind: 'session', name: 'objectiveFolder', intents: ['mission'] };
    if (path === '/objectives/logins') return { kind: 'session', name: 'objectiveLogins', intents: ['mission'] };
    if (path === '/objectives') return { kind: 'session', name: 'createObjective', intents: ['mission'] };
    m = /^\/workflow-runs\/([^/]+)\/revise$/.exec(path);
    if (m) return { kind: 'session', name: 'reviseRun', rawId: m[1], idRe: RUN_ID, intents: ['mission'] };
    m = /^\/workflow-runs\/([^/]+)\/(run|stop)$/.exec(path);
    if (m) return { kind: 'session', name: m[2] === 'run' ? 'runWorkflow' : 'stopWorkflow', rawId: m[1], idRe: RUN_ID, intents: ['mission'] };
    m = /^\/executions\/([^/]+)\/cancel$/.exec(path);
    if (m) return { kind: 'session', name: 'cancelExecution', rawId: m[1], idRe: EXECUTION_ID, intents: ['mission'] };
    m = /^\/missions\/([^/]+)\/(messages|cancel)$/.exec(path);
    if (m) return { kind: 'session', name: m[2] === 'messages' ? 'message' : 'cancel', rawId: m[1], idRe: MISSION_ID, intents: ['mission'] };
    m = /^\/providers\/config(\/options)?$/.exec(path);
    if (m) return { kind: 'session', name: m[1] ? 'providerConfigOptions' : 'providerConfig', intents: ['provider-config'] };
    m = /^\/settings(\/options)?$/.exec(path);
    if (m && method === 'POST') return { kind: 'session', name: m[1] ? 'settingsOptions' : 'settingsChange', intents: ['settings'] };
    m = /^\/deliverables\/([^/]+)\/versions\/([1-9][0-9]{0,5})\/approve(\/options)?$/.exec(path);
    if (m) return { kind: 'session', name: m[3] ? 'approveDeliverableOptions' : 'approveDeliverable', rawId: m[1], idRe: DELIVERABLE_ID, version: Number(m[2]), intents: ['deliverable-approval'] };
    if (path === '/providers/check') return { kind: 'session', name: 'checkProviders', intents: ['provider-check'] };
    if (path === '/security/self-test') return { kind: 'session', name: 'selfTest', intents: ['security-self-test'] };
    m = /^\/deliverables\/([^/]+)\/versions\/([1-9][0-9]{0,5})\/export$/.exec(path);
    if (m) return { kind: 'session', name: 'exportDeliverable', rawId: m[1], idRe: DELIVERABLE_ID, version: Number(m[2]), intents: ['deliverable-export'] };
    if (path === '/events') return { kind: 'events' };
    return null;
  }

  // The server resolved the project of the request (projectRoot); everything below acts on it.
  function dispatch(r, req, res, url, ctx) {
    return scope.run({ root: ctx.projectRoot ?? root }, () => dispatchIn(r, req, res, url, ctx));
  }
  /** A signed-in person opened another project: its autopilot runs from now on (as the server's own does). */
  function openProject(r) { if (r && r !== root) pilotFor(r); }
  async function dispatchIn(r, req, res, url, { send, markAuthed, tokenOk }) {
    if (r.kind === 'public') {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw http(405, 'METHOD_NOT_ALLOWED', 'Only GET and HEAD are allowed.', { Allow: 'GET, HEAD' });
      return send(200, authStatus(req));
    }
    if (r.kind === 'events') {
      if (req.method !== 'GET') throw http(405, 'METHOD_NOT_ALLOWED', 'Only GET is allowed.', { Allow: 'GET' });
      const raw = sessions.rawFrom(req);
      if (!tokenOk && !(raw && sessions.lookup(raw))) throw http(401, 'UNAUTHORIZED', 'A valid bearer token or a signed-in session is required.', { 'WWW-Authenticate': 'Bearer realm="kelvyron"' });
      markAuthed();
      return openStream(req, res, url, () => res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' }));
    }
    if (r.kind === 'pre') {
      browserWrite(req, ['auth']);
      const body = await readBody(req);
      if (r.name === 'enrollOptions') return send(200, await enrollOptions(req, body));
      if (r.name === 'enroll') return send(200, await enroll(req, res, body));
      if (r.name === 'loginOptions') return send(200, await loginOptions(req, body));
      if (r.name === 'login') return send(200, await login(req, res, body));
      return send(200, await totpLogin(req, res, body));
    }
    // Session endpoints: the session comes first, so a bearer-only request gets a clear 401.
    if (req.method !== 'POST') throw http(405, 'METHOD_NOT_ALLOWED', 'Only POST is allowed.', { Allow: 'POST' });
    const s = humanSession(req, markAuthed);
    browserWrite(req, r.intents);
    let id = null;
    if (r.rawId !== undefined) {
      try { id = decodeURIComponent(r.rawId); } catch { /* invalid escape */ }
      if (!id || !r.idRe.test(id)) throw http(400, 'VALIDATION', 'Invalid id.');
    }
    const body = await readBody(req);
    // The server drops a quiet connection after a few seconds; one whose signed-in request is being
    // served is not idle (seen live: a self-test of 5.5 s was cut, "socket hang up").
    req.socket.setTimeout(WEB.actionSocketMs);
    if (r.name === 'logout') {
      sessions.destroy(s.raw);
      windows.delete(s.rec.hash);
      res.setHeader('Set-Cookie', sessions.clearCookies());
      audit('web.logout', { method: s.rec.method });
      return send(200, { authenticated: false });
    }
    if (r.name === 'unlock') {
      // In-process mode, after a restart with a persisted session: opens the passkey store seal with
      // the approver passphrase so that step-ups can be verified again.
      if (authority.mode !== 'in-process') throw http(409, 'NOT_APPLICABLE', 'Only the in-process passkey store is unlocked with the passphrase.');
      if (typeof body.passphrase !== 'string' || !body.passphrase || body.passphrase.length > 1024) throw http(422, 'VALIDATION', 'The approver passphrase is required.');
      await guardCeremony(async () => {
        try { authority.verifyPassphrase(body.passphrase); } catch (e) { audit('web.unlock.failed', { reason: String(e.message).slice(0, 200) }); throw e; }
      });
      audit('web.unlock', {});
      return send(200, { storeIntegrity: authority.integrity() });
    }
    if (r.name === 'decisionOptions') return send(200, decisionOptions(s, id, body));
    if (r.name === 'decide') return send(200, await decide(s, id, body));
    if (r.name === 'batchOptions') return send(200, batchOptions(s, body));
    if (r.name === 'batchDecide') return send(200, await batchDecide(s, body));
    if (r.name === 'providerConfigOptions') return send(200, providerConfigOptions(s, body));
    if (r.name === 'providerConfig') return send(200, providerConfig(s, body));
    if (r.name === 'settingsOptions') return send(200, settingsOptions(s, body));
    if (r.name === 'settingsChange') return send(200, settingsChange(s, body));
    if (r.name === 'runTask') { const out = await runTask(s, id); return send(out.status === 'RUNNING' ? 202 : 200, out); }
    if (r.name === 'message') { const out = await message(s, id, body); return send(out.status === 'RUNNING' ? 202 : 200, out); }
    if (r.name === 'answerTask') { const out = await answerTask(s, id, body); return send(out.status === 'RUNNING' ? 202 : 200, out); }
    if (r.name === 'cancelExecution') return send(200, cancelExecution(s, id));
    if (r.name === 'runWorkflow') { const out = await runWorkflowWeb(s, id); return send(out.status === 'RUNNING' ? 202 : 200, out); }
    if (r.name === 'stopWorkflow') return send(200, stopWorkflowWeb(s, id));
    if (r.name === 'objectiveOptions') return send(200, objectiveOptions(s, body));
    if (r.name === 'objectiveFolder') return send(200, await objectiveFolder());
    if (r.name === 'objectiveLogins') return send(200, objectiveLogins());
    if (r.name === 'createObjective') return send(201, await createObjective(s, body));
    if (r.name === 'reviseRun') return send(202, await reviseRun(s, id, body));
    if (r.name === 'exportDeliverable') return send(201, await exportDeliverableWeb(s, id, r.version, body));
    if (r.name === 'taskChange') return send(200, await taskChange(id, body));
    if (r.name === 'acceptTaskOptions') return send(200, acceptTaskOptions(s, id, body));
    if (r.name === 'acceptTask') return send(200, await acceptTask(s, id, body));
    if (r.name === 'sendTaskBack') return send(200, await sendTaskBack(s, id, body));
    if (r.name === 'approveDeliverableOptions') return send(200, approveDeliverableOptions(s, id, r.version, body));
    if (r.name === 'approveDeliverable') return send(200, approveDeliverable(s, id, r.version, body));
    if (r.name === 'checkProviders') return send(200, await checkProvidersWeb());
    if (r.name === 'selfTest') return send(200, await runSelfTestWeb());
    return send(200, cancel(s, id));
  }

  /** Session of a read request (cookie only; never a write authorization by itself). */
  function readSession(req) {
    const raw = sessions.rawFrom(req);
    const rec = raw ? sessions.lookup(raw) : null;
    return rec ? { raw, rec, view: () => sessions.view(raw, rec, { canDecide: canDecide() }) } : null;
  }

  function close() {
    for (const st of [...streams]) closeStream(st);
    for (const e of runs) e.ac.abort();
    for (const p of pilots.values()) p.close();
    if (projectScan) clearInterval(projectScan);
    if (timer) clearInterval(timer);
  }

  return {
    route, projectFree, dispatch, openProject, readSession, pilotRoots: () => [...pilots].filter(([, p]) => !p.stopped).map(([r]) => r), rescanProjects: () => rescanProjects(), close, sessions, limiter, authority, streams, runs, providerWritable, settingsWritable, executionHeld, chainOf,
    setPort(p) { port = p; },
    report() { let n = 0; try { n = credentials().length; } catch { /* unreadable: reported as none */ } return { decisions: decisionsEnabled, credentials: n, mode: authority.mode, approverDaemonRequired: daemonRequired, storeIntegrity: authority.integrity() }; },
    capabilities: () => ({ events: true, approvalDecisions: decisionsEnabled, missions: true, webAuth: true, agentQuestions: true, usage: true, providerConfig: true, projectSettings: true, taskRuns: true, executionCancel: true, workflowRuns: true, deliverableExport: true, deliverableApproval: deliverableApprovalOn(), taskReview: deliverableApprovalOn(), securitySelfTest: !AGENT_ENV.some((k) => env[k]), approverDaemonRequired: daemonRequired }),
    errorStatus(e) {
      if (e instanceof HttpError) return e;
      if (e instanceof RateLimitedError) return http(429, 'RATE_LIMITED', e.message, { 'Retry-After': String(e.retryAfter) });
      if (e instanceof WebAuthnError) return http(401, 'WEBAUTHN_REFUSED', `Passkey refused: ${e.message}.`);
      const map = { NOT_FOUND: 404, CONFLICT: 409, VALIDATION: 422, USAGE: 422, INVALID_INPUT: 422, UNAUTHORIZED: 403, INTEGRITY: 409, LOCKED: 423, PROVIDER: 409 };
      const status = map[e?.code];
      if (!status) return null;
      // A refused passphrase or a daemon refusal of a passkey is an authentication failure.
      const authFail = e.code === 'UNAUTHORIZED' && /passphrase|passkey refused/i.test(String(e.message));
      const storeLocked = e.code === 'LOCKED' && /passkey store/i.test(String(e.message));
      return http(authFail ? 401 : status, authFail ? 'AUTH_REFUSED' : storeLocked ? 'PASSKEY_STORE_LOCKED' : e.code, safeMessage(e, env));
    },
  };
}

