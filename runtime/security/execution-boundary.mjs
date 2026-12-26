// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Shared execution boundary for everything KELVYRON runs that it does not control.
//
// Execution classes:
//   WORKSPACE_DERIVED_EXECUTION   code or commands whose behavior can come from the workspace
//                                 (agent CLIs, quality gates, detected test/build/lint commands,
//                                 package scripts, custom validation commands). NEVER runs on the
//                                 host: always inside the sandbox (runtime/security/agent-sandbox.mjs).
//   TRUSTED_KELVYRON_EXECUTION   KELVYRON's own code and fixed, argument-only invocations of
//                                 installed tools that read no workspace-controlled executable
//                                 configuration (git with read-only .git, version probes).
// Anything that cannot be classified is WORKSPACE_DERIVED_EXECUTION.
//
// openAgentBoundary(): everything an agent mission needs, set up and torn down in one place,
// provider-neutral: self-test, approval broker, egress proxy (only for the provider's declared
// destinations), private home, minimal environment, bwrap wrapper.
// runWorkspaceCommand(): a workspace-derived command in the validation sandbox: workspace read-only
// (or a disposable copy), no network, no broker, no credentials, minimal environment.
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { cpSync, rmSync } from 'node:fs';
import { prepareSandbox, buildSandbox, makeExchangeDir, makePrivateDir, resolveExecutable, RELAY_PORT } from './agent-sandbox.mjs';
import { startBroker } from './approval-broker.mjs';
import { startEgressProxy, egressAllowlist } from './egress-proxy.mjs';
import { createMissionHome, buildIsolatedEnv, proxyEnv, removeMissionHome, BASE_ENV, saveSessionState, restoreSessionState, passthroughEnv } from './provider-home.mjs';
import { redactString } from './secret-redaction.mjs';
import { envPairs } from '../core/util/env.mjs';

export const EXECUTION_CLASS = Object.freeze({ WORKSPACE_DERIVED: 'WORKSPACE_DERIVED_EXECUTION', TRUSTED_KELVYRON: 'TRUSTED_KELVYRON_EXECUTION' });

export async function openAgentBoundary({ config, paths, audit, guard, mission, provider, hostEnv = process.env, readOnly = false }) {
  // A provider that starts its own bubblewrap sandbox (Codex) declares nestedSandbox: it then runs
  // through the dedicated bubblewrap path when one is configured (see agent-sandbox.mjs).
  const nested = Boolean(provider.isolationProfile?.(hostEnv)?.nestedSandbox);
  const sb = await prepareSandbox({ config, paths, audit, missionId: mission.id, env: hostEnv, nested });
  if (!sb.sandboxed) return { sandboxed: false, sandbox: null, close: async () => {}, info: sb };
  const opened = [];
  try {
    const broker = await startBroker({ guard, approvals: guard.approvals, audit, mission }); opened.push(() => broker.close());
    const profile = provider.isolationProfile?.(hostEnv) ?? {};
    const allow = [...new Set([...(profile.egress ?? []), ...egressAllowlist(provider.id, config)])];
    let proxy = null;
    if (allow.length) { proxy = await startEgressProxy({ socket: join(broker.dir, 'egress.sock'), allow, audit, missionId: mission.id }); opened.push(() => proxy.close()); }
    const missionHome = createMissionHome(); opened.push(() => removeMissionHome(missionHome));
    // Provider session state, per task (see provider-home.mjs). Saved before the home is removed
    // (cleanups run in reverse order), restored only when this mission resumes a session.
    const stateDirs = profile.sessionState ?? [];
    const stateStore = stateDirs.length && mission.taskId && /^[A-Za-z0-9_.-]+$/.test(mission.taskId) ? join(dirname(paths.missions), 'session-state', mission.taskId) : null;
    if (stateStore) {
      if (mission.resumeSessionId) { const r = restoreSessionState(stateStore, missionHome, stateDirs); audit?.record('mission.session_state.restored', { id: mission.id, files: r?.files ?? 0, skipped: r?.skipped ?? 0 }, 'orchestrator'); }
      opened.push(() => { const r = saveSessionState(missionHome, stateDirs, stateStore); audit?.record('mission.session_state.saved', { id: mission.id, files: r?.files ?? 0, skipped: r?.skipped ?? 0, truncated: r?.truncated ?? false }, 'orchestrator'); });
    }
    const exchangeDir = makeExchangeDir(); opened.push(() => rmSync(exchangeDir, { recursive: true, force: true }));
    const markers = { ...(profile.setEnv ?? {}), ...broker.env, ...(proxy ? proxyEnv(RELAY_PORT) : {}),
      ...envPairs({ PROJECT_ROOT: paths.root, MISSION_ID: mission.id, AGENT_SESSION: '1', SANDBOX: '1', EXCHANGE_DIR: exchangeDir }) };
    const { env, notes } = buildIsolatedEnv({ hostEnv, profile, missionHome, config, markers });
    const cleanups = [];
    const sandbox = {
      exchangeDir, missionHome,
      wrap: ({ command, args, cwd }) => {
        const exe = resolveExecutable(command, hostEnv) ?? command;
        const extraReadOnly = exe.startsWith('/') ? [join(exe, '..')] : [];
        const w = buildSandbox({ command: exe, args, cwd, projectRoot: paths.root, home: paths.home, readOnly, network: proxy ? { socket: proxy.socket, port: RELAY_PORT } : null, missionHome, exchangeDir, brokerDir: broker.dir, extraWritable: config?.security?.sandboxExtraWritable ?? [], extraReadOnly, hostEnv, bwrap: sb.bwrap });
        cleanups.push(w.cleanup);
        return { command: w.command, args: w.args, env };
      },
    };
    audit?.record('mission.sandbox.started', { id: mission.id, provider: provider.id, check: sb.selfTest, bwrap: sb.bwrap, nested: sb.nested ?? null, readOnly, egress: allow, envNames: Object.keys(env).filter((k) => !/TOKEN|KEY|SECRET/i.test(k)), credentialNotes: notes }, 'orchestrator');
    return {
      sandboxed: true, sandbox, info: { ...sb, egress: allow, notes, brokerSocket: broker.socket, egressSocket: proxy?.socket ?? null, egressStats: proxy?.stats ?? null },
      close: async () => { for (const c of cleanups) c(); for (const f of opened.reverse()) { try { await f(); } catch { /* best effort */ } } },
    };
  } catch (e) {
    for (const f of opened.reverse()) { try { await f(); } catch { /* best effort */ } }
    throw e;
  }
}

// Runs a workspace-derived command (quality gate, detected test) in the validation sandbox.
// Returns { status, signal, stdout, stderr, error, sandboxed, executionClass }.
export async function runWorkspaceCommand({ command, cwd, config, paths, audit, hostEnv = process.env, timeoutMs = 300000, writable = 'none' }) {
  const base = { executionClass: EXECUTION_CLASS.WORKSPACE_DERIVED };
  let sb;
  try { sb = await prepareSandbox({ config, paths, audit, missionId: 'validation', env: hostEnv }); } catch (e) { return { ...base, status: null, error: `refused: ${e.message}`, sandboxed: false }; }
  if (!sb.sandboxed) return { ...base, status: null, error: 'refused: workspace-derived commands never run outside the sandbox, and the sandbox is disabled (security.agentSandbox)', sandboxed: false };
  const home = makePrivateDir('bsv');
  let workdir = cwd; let copy = null;
  try {
    // "copy": the command may write, but only to a disposable copy of the workspace.
    if (writable === 'copy') { copy = makePrivateDir('bsc'); cpSync(cwd, join(copy, 'ws'), { recursive: true, verbatimSymlinks: true, filter: (s) => !s.split('/').includes('.git') }); workdir = join(copy, 'ws'); }
    const env = { HOME: home, TMPDIR: '/tmp', CI: '1' };
    for (const k of BASE_ENV) if (hostEnv[k] != null) env[k] = hostEnv[k];
    Object.assign(env, passthroughEnv(hostEnv, config?.security?.validationEnvPassthrough ?? []));
    const w = buildSandbox({ command: '/bin/sh', args: ['-c', command], cwd: workdir, projectRoot: workdir, home: paths.home, readOnly: writable !== 'copy', network: null, missionHome: home, hostEnv });
    const r = await new Promise((done) => {
      const c = spawn(w.command, w.args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let o = ''; let e = ''; let timedOut = false;
      c.stdout.on('data', (d) => { if (o.length < 1e6) o += d; }); c.stderr.on('data', (d) => { if (e.length < 1e6) e += d; });
      const t = setTimeout(() => { timedOut = true; c.kill('SIGKILL'); }, timeoutMs);
      c.on('close', (code, signal) => { clearTimeout(t); done({ status: timedOut ? null : code, signal, stdout: o, stderr: e, error: timedOut ? 'timeout' : null }); });
      c.on('error', (err) => { clearTimeout(t); done({ status: null, stdout: o, stderr: e, error: err.code ?? err.message }); });
    });
    w.cleanup();
    audit?.record('validation.sandboxed', { command: redactString(command).slice(0, 200), exitCode: r.status, writable }, 'orchestrator');
    return { ...base, ...r, sandboxed: true };
  } finally {
    rmSync(home, { recursive: true, force: true });
    if (copy) rmSync(copy, { recursive: true, force: true });
  }
}
