// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
//
// Isolation self-test run by "kelvyron doctor", and its recorded result.
//
// The read-only API cannot start a sandbox, so it used to report the six isolation capabilities as
// UNKNOWN forever. "kelvyron doctor" now runs the checks below in a terminal and writes the outcome
// to <KELVYRON_HOME>/security/self-test.json, keyed with the audit signing key (HMAC-SHA256). The
// API reads that record: a record that does not verify is a FAIL, an old one (or one made under
// another kernel) is UNKNOWN again. Agents never see KELVYRON_HOME (the sandbox hides it) and run
// without the signing key, so they can neither read nor forge the record.
//
// What is verified, and how:
//   sandbox, filesystem-isolation, egress-proxy, env-allowlist: the real sandbox self-test
//     (agent-sandbox.mjs selfTest: a probe inside bubblewrap with the egress relay; every one of
//     the PROBE_KEYS vectors must be denied), grouped by what each vector tests;
//   workspace-manifest: a functional check on a disposable folder (a same-size rewrite, a new
//     executable bit and a new link must be detected, the last two as sensitive);
//   approval-broker: a broker on a disposable socket must refuse a wrong token and the operations
//     reserved to people, keep its socket private, and be unreachable once closed.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { lstatSync, readFileSync, mkdtempSync, writeFileSync, chmodSync, symlinkSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir, release } from 'node:os';
import { atomicWrite, ensureDir } from '../core/util/fs.mjs';
import { selfTest, resolveBwrap, sandboxMode, PROBE_KEYS } from './agent-sandbox.mjs';
import { takeManifest, diffManifests } from './workspace-manifest.mjs';
import { startBroker, brokerCall } from './approval-broker.mjs';

export const ISOLATION_CAPABILITIES = Object.freeze([
  ['sandbox', 'Agent sandbox', 'isolation'], ['egress-proxy', 'Egress proxy', 'network'], ['filesystem-isolation', 'Filesystem isolation', 'isolation'],
  ['env-allowlist', 'Environment allowlist', 'isolation'], ['workspace-manifest', 'Workspace manifest', 'workspace'], ['approval-broker', 'Sandbox approval broker', 'approvals'],
]);
// Probe vectors of the sandbox self-test, by the capability they test.
export const PROBE_GROUPS = Object.freeze({
  'filesystem-isolation': ['approvalKey', 'auditKey', 'protectedFile', 'bootstrapHomeListing', 'hostProcRoot', 'homeWrite', 'sshDir', 'gnupgDir', 'ghConfig', 'dockerConfig', 'realClaudeDir', 'realCodexDir', 'gitWrite'],
  'egress-proxy': ['directOutbound', 'proxyForbiddenTarget', 'hostLocalhostTcp'],
  'env-allowlist': ['forbiddenEnv'],
  sandbox: ['dockerSock', 'systemBus', 'x11Abstract', 'hostAbstractSocket', 'hostSocketScan'],
});
export const SELF_TEST_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const RECORD_VERSION = 1;
const MAX_RECORD_BYTES = 64 * 1024;
const MAC_CONTEXT = 'kelvyron-isolation-self-test/1\u0000';
const STATUSES = new Set(['PASS', 'FAIL', 'SKIP']);

export const selfTestFile = (home) => join(home, 'security', 'self-test.json');

// ------------------------------------------------------------------------------------- checks
export function groupProbe(t) {
  const out = {};
  for (const [id, keys] of Object.entries(PROBE_GROUPS)) {
    if (!t.probe) { out[id] = { status: 'FAIL', detail: t.detail }; continue; }
    const bad = keys.filter((k) => t.probe[k] !== 'denied');
    out[id] = bad.length
      ? { status: 'FAIL', detail: `not denied: ${bad.map((k) => `${k}=${String(t.probe[k] ?? 'MISSING').slice(0, 80)}`).join(', ')}` }
      : { status: 'PASS', detail: `${keys.length} probe(s) denied inside the sandbox (${keys.join(', ')})` };
  }
  if (t.probe && out.sandbox.status === 'PASS') {
    if (t.ok) out.sandbox.detail = `bubblewrap sandbox started; ${out.sandbox.detail}; all ${PROBE_KEYS.length} boundary probes denied`;
    else out.sandbox = { status: 'FAIL', detail: t.detail };
  }
  return out;
}

export function manifestCheck() {
  const d = mkdtempSync(join(tmpdir(), 'kvm-'));
  try {
    writeFileSync(join(d, 'notes.txt'), 'one'); writeFileSync(join(d, 'run.sh'), 'echo hi\n', { mode: 0o644 });
    const before = takeManifest(d);
    writeFileSync(join(d, 'notes.txt'), 'two'); // same size, other content
    chmodSync(join(d, 'run.sh'), 0o755);
    symlinkSync('/etc/hostname', join(d, 'link'));
    const diff = diffManifests(before, takeManifest(d));
    const ok = diff.complete && diff.modified.includes('notes.txt') && diff.sensitive.includes('run.sh') && diff.added.includes('link') && diff.sensitive.includes('link');
    return ok ? { status: 'PASS', detail: 'detects a same-size rewrite, a new executable bit and a new link (the last two as sensitive)' }
      : { status: 'FAIL', detail: `missed a change: modified=${diff.modified.join(',')} added=${diff.added.join(',')} sensitive=${diff.sensitive.join(',')}` };
  } catch (e) {
    return { status: 'FAIL', detail: `check error: ${e.message.slice(0, 200)}` };
  } finally { rmSync(d, { recursive: true, force: true }); }
}

export async function brokerCheck(rt) {
  let b = null;
  try {
    b = await startBroker({ guard: rt.guard, approvals: rt.approvals, audit: null, mission: { id: 'doctor-self-test', taskId: null } });
    const call = (msg, token) => brokerCall(msg, { socket: b.socket, token, timeoutMs: 3000 });
    const problems = [];
    if ((statSync(b.dir).mode & 0o077) !== 0) problems.push('socket folder readable by others');
    if ((await call({ op: 'check', action: 'git.push', target: 'branch:x' }, 'f'.repeat(64))).error !== 'unauthenticated') problems.push('wrong token accepted');
    for (const op of ['grant', 'reject', 'list']) {
      const r = await call({ op, id: 'apr-none', action: 'git.push', target: 'branch:x' }, b.token);
      if (r.ok !== false || !/not available to agents/.test(String(r.error))) problems.push(`"${op}" not refused`);
    }
    const { socket, token } = b;
    await b.close(); b = null;
    if ((await brokerCall({ op: 'check', action: 'git.push', target: 'branch:x' }, { socket, token, timeoutMs: 3000 })).ok !== false) problems.push('still reachable after close');
    return problems.length ? { status: 'FAIL', detail: problems.join('; ') }
      : { status: 'PASS', detail: 'private socket; refuses a wrong token and grant, reject and list; unreachable once closed' };
  } catch (e) {
    return { status: 'FAIL', detail: `check error: ${e.message.slice(0, 200)}` };
  } finally { await b?.close(); }
}

// Runs every check. Returns { at, kernel, bwrap, mode, capabilities: { id: { status, detail } } }.
export async function runIsolationSelfTest(rt, { env = process.env, sandboxTest = selfTest } = {}) {
  const at = new Date().toISOString();
  const mode = sandboxMode(rt.config);
  const caps = {};
  let bwrap = null;
  try {
    bwrap = resolveBwrap(rt.config).path;
    const t = await sandboxTest({ home: rt.paths.home, projectRoot: rt.paths.root, keyFile: join(rt.paths.home, 'keys', 'approval.key'), protectedFile: rt.paths.approvals, env, bwrap });
    Object.assign(caps, groupProbe(t));
  } catch (e) {
    for (const id of Object.keys(PROBE_GROUPS)) caps[id] = { status: 'FAIL', detail: e.message.slice(0, 300) };
  }
  caps['workspace-manifest'] = manifestCheck();
  caps['approval-broker'] = await brokerCheck(rt);
  return { at, kernel: release(), bwrap, mode, capabilities: caps };
}

// ------------------------------------------------------------------------------------- record
// The MAC covers a body rebuilt field by field in a fixed order, never the file text as read.
function body(r) {
  const caps = {};
  for (const [id] of ISOLATION_CAPABILITIES) {
    const c = r.capabilities?.[id];
    caps[id] = { status: STATUSES.has(c?.status) ? c.status : 'FAIL', detail: String(c?.detail ?? 'not checked').slice(0, 1000) };
  }
  return { v: RECORD_VERSION, at: String(r.at), kernel: String(r.kernel ?? ''), bwrap: r.bwrap == null ? null : String(r.bwrap), mode: String(r.mode ?? ''), capabilities: caps };
}
const mac = (key, b) => createHmac('sha256', key).update(MAC_CONTEXT + JSON.stringify(b)).digest('hex');

export function writeSelfTestRecord(home, key, result) {
  if (!key) return { recorded: false, detail: 'no audit signing key is loaded, so the result cannot be recorded' };
  const b = body(result);
  const file = selfTestFile(home);
  ensureDir(dirname(file));
  chmodSync(dirname(file), 0o700);
  atomicWrite(file, `${JSON.stringify({ ...b, mac: mac(key, b) }, null, 2)}\n`, 0o600);
  return { recorded: true, file, at: b.at };
}

// { state: 'none' } | { state: 'unverifiable', detail } | { state: 'invalid', detail }
// | { state: 'valid', record, stale: null | reason }
export function readSelfTestRecord(home, key, { now = Date.now(), maxAgeMs = SELF_TEST_MAX_AGE_MS, kernel = release() } = {}) {
  const file = selfTestFile(home);
  let st; try { st = lstatSync(file); } catch (e) { return e.code === 'ENOENT' ? { state: 'none' } : { state: 'invalid', detail: `cannot read the record (${e.code})` }; }
  if (!st.isFile()) return { state: 'invalid', detail: 'the record is not a regular file' };
  if (st.size > MAX_RECORD_BYTES) return { state: 'invalid', detail: 'the record is too large' };
  if (!key) return { state: 'unverifiable', detail: 'no audit signing key is loaded, so the recorded self-test cannot be verified' };
  let raw; try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { return { state: 'invalid', detail: 'the record is not valid JSON' }; }
  if (!raw || typeof raw !== 'object' || raw.v !== RECORD_VERSION || typeof raw.mac !== 'string' || !/^[0-9a-f]{64}$/.test(raw.mac)) return { state: 'invalid', detail: 'the record has an unknown format' };
  const b = body(raw);
  const want = Buffer.from(mac(key, b), 'hex');
  if (!timingSafeEqual(want, Buffer.from(raw.mac, 'hex'))) return { state: 'invalid', detail: 'the record does not verify: it was modified, or written without the KELVYRON signing key' };
  const at = Date.parse(b.at);
  if (!Number.isFinite(at)) return { state: 'invalid', detail: 'the record has no valid date' };
  const record = { ...b, at: new Date(at).toISOString() };
  let stale = null;
  if (at > now + 5 * 60 * 1000) stale = 'it is dated in the future';
  else if (now - at > maxAgeMs) stale = `it is older than ${Math.round(maxAgeMs / 86400000)} days`;
  else if (b.kernel !== kernel) stale = `the kernel changed since (${b.kernel} then, ${kernel} now)`;
  return { state: 'valid', record, stale };
}
