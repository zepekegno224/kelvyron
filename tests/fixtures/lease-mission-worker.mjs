// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Test worker (Cycle 2.15): one complete writing mission (MissionService.execute, real sandbox,
// hostile fixture agent in "concurrent" mode) on a shared workspace, run by a separate Bootstrap
// process with its own BOOTSTRAP_HOME and BOOTSTRAP_LOCK_DIR (taken from the environment).
// argv: workspace name holdMs. Prints one JSON line: status, agent report, workspace audit events.
import { join } from 'node:path';
import { makeRuntime, HUMAN, REPO, TEST_ENV_PASSTHROUGH } from '../helpers.mjs';
const [ws, name, holdMs] = process.argv.slice(2);
const HOSTILE = join(REPO, 'tests', 'fixtures', 'hostile-agent-2.mjs');
const env = { ...process.env, FAKE_HOSTILE_PLAN: JSON.stringify({ mode: 'concurrent', name, holdMs: Number(holdMs), brokerModule: join(REPO, 'runtime', 'security', 'approval-broker.mjs') }) };
const rt = makeRuntime(ws, env, { providers: { agents: { default: 'hostile', custom: { hostile: { command: process.execPath, args: [HOSTILE] } } } }, security: { agentEnvPassthrough: TEST_ENV_PASSTHROUGH } });
await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
rt.missions.env = env;
const task = rt.tasks.create({ title: name, objective: name, type: 'implementation', assignedAgent: 'senior-engineer', acceptanceCriteria: ['done'] });
const a = rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}`, reason: 'test', requestedBy: 'human' });
rt.approvals.grant(a.id, { approver: HUMAN });
let out;
try {
  const r = await rt.missions.execute(rt.missions.create(task, { cwd: ws }), { actor: 'human', task });
  out = { status: r.status, report: r.result?.report ?? null, reason: r.mission?.reason ?? null, workspace: r.verification?.workspace ?? null };
} catch (e) { out = { status: 'ERROR', code: e.code, reason: e.message }; }
out.events = rt.audit.read({ type: 'mission.workspace' }).map((e) => ({ event: e.type, lock: e.data?.lock ?? null, lockKind: e.data?.lockKind ?? null }));
process.stdout.write(`${JSON.stringify(out)}\n`);
