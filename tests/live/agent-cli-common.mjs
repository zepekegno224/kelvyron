// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Shared steps for the LIVE agent CLI tests (real Claude Code / real Codex, not mocks).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, liveEnv, makeRuntime, grantAll, initRepo } from '../helpers.mjs';

export async function liveMissionAndContinuation(t, providerId, agentsExtra = {}) {
  const d = tempDir();
  try {
    initRepo(d.dir, { 'README.md': '# demo\n', 'src/.keep': '' });
    if (process.env.BOOTSTRAP_LIVE_BWRAP) { const { mkdirSync, writeFileSync } = await import('node:fs'); mkdirSync(`${d.dir}.home`, { recursive: true }); writeFileSync(`${d.dir}.home/config.json`, JSON.stringify({ security: { sandbox: { bwrapPath: process.env.BOOTSTRAP_LIVE_BWRAP } } })); }
    const rt = makeRuntime(d.dir, liveEnv(d.dir), { providers: { agents: { order: [providerId], default: providerId, ...agentsExtra } } });
    const p = rt.agentProviders.get(providerId);
    const det = p.detect();
    if (!det.available) { t.skip(`${providerId} CLI not available`); return null; }
    const auth = p.authStatus();
    console.log(JSON.stringify({ provider: providerId, version: det.version, auth }));
    if (auth.authenticated === false) { t.skip(`${providerId} is not logged in`); return null; }
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    const task = rt.tasks.create({ title: 'Create greeting module', objective: 'Create src/greet.js exporting function greet(name) that returns "Hello, <name>!". Do not create any other file.', type: 'implementation', files: ['src/'], acceptanceCriteria: ['src/greet.js exports greet(name) returning "Hello, <name>!"'], executionPolicy: { humanReview: true } });
    rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(rt);
    const o = await rt.orchestrator.runTask(task.id);
    const m = rt.missions.list().at(-1);
    console.log(JSON.stringify({ outcome: o, status: m.status, selection: m.selection, sessionId: m.sessionId, usage: m.usage, progress: m.progress, errorClass: m.errorClass ?? null, verification: m.verification }, null, 1));
    // humanReview keeps the task open (REVIEW) so it can be continued: a COMPLETED task cannot be (M3).
    assert.equal(o.status, 'REVIEW', JSON.stringify(o));
    assert.ok(existsSync(join(d.dir, 'src/greet.js')));
    assert.ok(m.sessionId, 'session id captured');
    assert.ok(m.progress?.events > 0, 'events parsed live');
    // Continuation of the same session.
    rt.approvals.request({ action: 'agent.execute', target: `task:${task.id}` }); grantAll(rt);
    const c = await rt.missions.continue(m.id, 'Add a second exported function farewell(name) returning "Goodbye, <name>!" in the same file src/greet.js.');
    console.log(JSON.stringify({ continuation: c.status, sessionId: c.mission.sessionId, usage: c.mission.usage, errorClass: c.mission.errorClass ?? null, reason: c.mission.history.at(-1)?.reason ?? null }, null, 1));
    assert.equal(c.status, 'COLLECTED');
    assert.equal(c.mission.sessionId, m.sessionId, 'same session continued');
    assert.match(readFileSync(join(d.dir, 'src/greet.js'), 'utf8'), /farewell/);
    return { rt, dir: d.dir };
  } finally { if (process.env.BOOTSTRAP_LIVE_KEEP === '1') console.log(`kept: ${d.dir} and ${d.dir}.home`); else d.cleanup(); }
}
