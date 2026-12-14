// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Test worker: tries to take the workspace lock until it succeeds, holds it, reports the interval.
// argv: workspace holdMs [crash]
import { tryLockWorkspace } from '../../runtime/security/workspace-lock.mjs';
const [ws, holdMs, crash] = process.argv.slice(2);
for (;;) {
  const r = tryLockWorkspace(ws, { missionId: `w${process.pid}` });
  if (r.release) {
    const start = Date.now();
    if (crash) { process.stdout.write('LOCKED\n'); setInterval(() => {}, 1000); break; }
    await new Promise((ok) => setTimeout(ok, Number(holdMs)));
    const end = Date.now();
    r.release();
    process.stdout.write(JSON.stringify({ pid: process.pid, start, end }));
    break;
  }
  await new Promise((ok) => setTimeout(ok, 5));
}
