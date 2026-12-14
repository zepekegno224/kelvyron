// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Approval broker: the only channel from a sandboxed agent back to KELVYRON's governance.
// One broker per mission, served by the orchestrating process (outside the sandbox) on a Unix
// socket in a private 0700 directory that is bind-mounted into the sandbox.
//
// Requests are authenticated with a random per-mission token and are bound to that mission's
// task: an agent can only check, consume or request approvals for operations of its own mission.
// The broker can never grant, reject or revoke an approval, never returns approval records, and
// never exposes keys. Any failure on the client side (no socket, bad token, timeout) is a denial.
import { assertSocketPath } from '../core/util/fs.mjs';
import { createServer, createConnection } from 'node:net';
import { mkdtempSync, rmSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { classify, REQUIRES_APPROVAL } from './classification.mjs';
import { makePrivateDir } from './agent-sandbox.mjs';
import { envPairs, envValue } from '../core/util/env.mjs';

const MAX_REQUESTS = 20;
const MAX_LINE = 16 * 1024;

export async function startBroker({ guard, approvals, audit, mission }) {
  const dir = makePrivateDir('bsb');
  chmodSync(dir, 0o700);
  const socket = join(dir, 'broker.sock');
  const token = randomBytes(32).toString('hex');
  const tokenBuf = Buffer.from(token);
  const actor = `agent:${mission.id}`;
  let requests = 0;
  const context = { taskId: mission.taskId, missionId: mission.id };

  const handle = (msg) => {
    const t = Buffer.from(String(msg.token ?? ''));
    if (t.length !== tokenBuf.length || !timingSafeEqual(t, tokenBuf)) return { ok: false, error: 'unauthenticated' };
    const action = String(msg.action ?? ''); const target = String(msg.target ?? '');
    if (!action || action.length > 100 || target.length > 500) return { ok: false, error: 'invalid request' };
    const cls = classify(action);
    if (msg.op === 'check') {
      const d = guard.check({ action, target, context, requireBound: true });
      return { ok: true, allowed: d.allowed, class: cls, reason: d.reason };
    }
    if (msg.op === 'authorize') {
      try { const d = guard.authorize({ action, target, context, requireBound: true }, actor); return { ok: true, allowed: true, class: d.class, reason: d.reason }; }
      catch (e) { return { ok: true, allowed: false, class: cls, reason: e.message }; }
    }
    if (msg.op === 'request') {
      if (!REQUIRES_APPROVAL.has(cls)) return { ok: true, id: null, note: `${action} is ${cls} and needs no approval` };
      if (++requests > MAX_REQUESTS) return { ok: false, error: 'request limit reached for this mission' };
      const r = approvals.request({ action, target, environment: 'local', scope: String(msg.scope ?? '').slice(0, 300) || undefined, reason: `[requested by agent mission ${mission.id}] ${String(msg.reason ?? '').slice(0, 500)}`, requestedBy: actor, context });
      return { ok: true, id: r.id, status: r.status };
    }
    // Grant, reject, revoke, list and anything else are not available to agents.
    audit?.record('broker.refused', { missionId: mission.id, op: String(msg.op).slice(0, 40) }, actor);
    return { ok: false, error: `operation ${String(msg.op).slice(0, 40)} is not available to agents` };
  };

  const server = createServer((conn) => {
    let buf = '';
    conn.setTimeout(10000, () => conn.destroy());
    conn.on('data', (d) => {
      buf += d.toString('utf8');
      if (buf.length > MAX_LINE) { conn.end(`${JSON.stringify({ ok: false, error: 'request too large' })}\n`); return; }
      const i = buf.indexOf('\n');
      if (i < 0) return;
      let msg; try { msg = JSON.parse(buf.slice(0, i)); } catch { conn.end(`${JSON.stringify({ ok: false, error: 'invalid json' })}\n`); return; }
      let res; try { res = handle(msg); } catch (e) { res = { ok: false, error: 'broker error' }; audit?.record('broker.error', { missionId: mission.id, error: e.message.slice(0, 200) }, 'orchestrator'); }
      conn.end(`${JSON.stringify(res)}\n`);
    });
    conn.on('error', () => {});
  });
  assertSocketPath(socket);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  chmodSync(socket, 0o600);
  return {
    dir, socket, token,
    env: envPairs({ BROKER_SOCKET: socket, BROKER_TOKEN: token }),
    close: () => new Promise((r) => { server.close(() => { rmSync(dir, { recursive: true, force: true }); r(); }); }),
  };
}

// Client used by the guard hook and the CLI inside a sandbox. Never throws: errors are denials.
export function brokerCall(msg, { socket = envValue(process.env, 'BROKER_SOCKET'), token = envValue(process.env, 'BROKER_TOKEN'), timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    if (!socket || !token) { resolve({ ok: false, error: 'approval broker not configured' }); return; }
    let done = false; let buf = '';
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const c = createConnection(socket);
    const timer = setTimeout(() => { c.destroy(); finish({ ok: false, error: 'approval broker timeout' }); }, timeoutMs);
    c.on('connect', () => c.write(`${JSON.stringify({ ...msg, token })}\n`));
    c.on('data', (d) => { buf += d.toString('utf8'); });
    c.on('end', () => { clearTimeout(timer); try { finish(JSON.parse(buf)); } catch { finish({ ok: false, error: 'invalid broker response' }); } });
    c.on('error', (e) => { clearTimeout(timer); finish({ ok: false, error: `approval broker unavailable (${e.code ?? e.message})` }); });
  });
}
