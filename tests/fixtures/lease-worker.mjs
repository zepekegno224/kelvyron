// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Test worker (Cycle 2.15): takes the workspace lease exactly as MissionService does
// (acquireWorkspaceLease: per-user lock plus the workspace writer lock), with the BOOTSTRAP_HOME
// and BOOTSTRAP_LOCK_DIR of its own environment, holds it, and reports the interval.
// argv: workspace holdMs [mode]   mode: hold (default) | crash (print LOCKED, wait to be killed)
//                                       | live (print LOCKED, hold until killed, release on SIGTERM)
import { acquireWorkspaceLease } from '../../runtime/security/workspace-writer-lock.mjs';
const [ws, holdMs, mode = 'hold'] = process.argv.slice(2);
const events = [];
const lease = await acquireWorkspaceLease({ workspace: ws, missionId: `w${process.pid}`, home: process.env.BOOTSTRAP_HOME, env: process.env,
  timeoutMs: Number(process.env.LEASE_TIMEOUT_MS ?? 60000), pollMs: 10, audit: (event, data) => events.push({ event, lock: data.lock ?? null, reason: data.reason ?? null }) });
const start = Date.now();
if (mode === 'crash' || mode === 'live') {
  process.on('SIGTERM', () => { lease.release(); process.exit(0); });
  process.stdout.write(`LOCKED ${JSON.stringify({ pid: process.pid, file: lease.writerLock })}\n`);
  setInterval(() => {}, 1000);
} else {
  await new Promise((ok) => setTimeout(ok, Number(holdMs)));
  const end = Date.now();
  lease.release();
  process.stdout.write(JSON.stringify({ pid: process.pid, start, end, events }));
}
