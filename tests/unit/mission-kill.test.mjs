// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cancelling a mission stops every process of it, even when the signal arrives while bubblewrap is
// still setting up its namespaces: bwrap dies, but the process inside (its own session and PID
// namespace) used to survive and keep the output open until it finished by itself. runProcess now
// finds the processes of the mission by the KELVYRON_MISSION_ID (or BOOTSTRAP_MISSION_ID) entry of their environment and
// forces them while the output stays open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runProcess, missionProcesses } from '../../runtime/adapters/agent-providers/base.mjs';

const BWRAP = ['/usr/bin/bwrap', '/bin/bwrap'].find((p) => existsSync(p));
const skip = (!BWRAP || process.platform !== 'linux') && 'bwrap not installed';
// The namespace flags of the agent sandbox (runtime/security/agent-sandbox.mjs), around a long sleep.
const sandbox = { wrap: ({ command, args, env }) => ({ command: BWRAP, args: ['--die-with-parent', '--new-session', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-net', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--', command, ...args], env }) };

test('a mission killed at any moment of the sandbox start ends quickly and leaves no process behind', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bs-kill-'));
  try {
    for (const delay of [0, 3, 10, 30, 200]) {
      const id = `msn-killtest-${process.pid}-${delay}`;
      const started = Date.now();
      const run = runProcess({
        command: '/bin/sleep', args: ['30'], cwd: dir, env: { PATH: process.env.PATH, [delay === 3 ? 'BOOTSTRAP_MISSION_ID' : 'KELVYRON_MISSION_ID']: id }, // either name is found
        outFile: join(dir, `${delay}.out`), errFile: join(dir, `${delay}.err`), timeoutMs: 60000, sandbox,
        onSpawn: (child) => setTimeout(() => child.killTree('SIGTERM'), delay),
      });
      const r = await run;
      assert.ok(Date.now() - started < 12000, `killed after ${delay} ms: ended in ${Date.now() - started} ms`);
      assert.notEqual(r.exitCode, 0);
      await new Promise((ok) => setTimeout(ok, 200));
      assert.deepEqual(missionProcesses(id), [], `nothing of the mission survives (killed after ${delay} ms)`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('missionProcesses only accepts mission ids and never returns this process', () => {
  assert.deepEqual(missionProcesses('not-a-mission'), []);
  assert.deepEqual(missionProcesses('msn-a b'), []);
  assert.deepEqual(missionProcesses(''), []);
  assert.ok(!missionProcesses(`msn-${process.pid}-none`).includes(process.pid));
});
