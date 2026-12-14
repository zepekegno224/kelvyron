#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Load and endurance (soak) testing for the runtime, with the scripted AI provider so results
// measure KELVYRON itself, not a model. Usage:
//   node scripts/perf.mjs load            sized scenarios with thresholds (exit 1 on breach)
//   node scripts/perf.mjs soak [seconds]  repeated workflow cycles; checks memory, locks, integrity
// Sizes can be raised with KELVYRON_PERF_SCALE (default 1). Writes a JSON report to stdout.
import { mkdtempSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRuntime, createStorage } from '../runtime/core/runtime.mjs';
import { StateManager } from '../runtime/core/state-manager/state-manager.mjs';
import { envValue, envPairs } from '../runtime/core/util/env.mjs';
const BACKEND = envValue(process.env, 'STORAGE') || 'file';
const stateAt = (root) => new StateManager({ storage: createStorage(BACKEND, { base: root, state: join(root, 'state'), locks: join(root, 'locks'), checkpoints: join(root, 'checkpoints') }) });

const SCALE = Number(envValue(process.env, 'PERF_SCALE') ?? 1);
const WORK_OK = { summary: 'done', content: '# Result\n\nDone.', findings: [], criteria: [{ criterion: 'done', met: true, evidence: 'scripted' }] };
const ms = (t) => Math.round(Number(process.hrtime.bigint() - t) / 1e6);
const clock = () => process.hrtime.bigint();

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'bootstrap-perf-'));
  const file = join(dir, 'scripted.json');
  writeFileSync(file, JSON.stringify({ rules: [], default: { json: WORK_OK } }));
  const env = { ...process.env, CLAUDECODE: '', CLAUDE_CODE_ENTRYPOINT: '', CODEX_THREAD_ID: '', OLLAMA_HOST: 'http://127.0.0.1:9', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '', XAI_API_KEY: '', ...envPairs({ MISSION_ID: '', AGENT_SESSION: '', HOME: `${dir}.home`, ENABLE_SCRIPTED_PROVIDER: '1', SCRIPTED_FILE: file }) };
  return { dir, env, cleanup: () => { rmSync(dir, { recursive: true, force: true }); rmSync(`${dir}.home`, { recursive: true, force: true }); } };
}

function adhocRun(rt, id, tasks) {
  for (const t of tasks) rt.state.update('tasks', t.id, (y) => ({ ...y, workflowRunId: id }));
  rt.state.put('workflowRuns', { id, workflowId: 'adhoc', version: '1.0.0', status: 'RUNNING', startedAt: new Date().toISOString(), taskMap: {}, failurePolicy: 'CONTINUE' });
}

function leftoverLocks(dir) {
  const out = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.lock')) out.push(p); } };
  walk(dir); return out;
}

async function load() {
  const results = [];
  const check = (name, value, limit, extra = {}) => results.push({ name, value, limit, unit: 'ms', pass: value <= limit, ...extra });

  { // Task creation and readiness at scale.
    const w = workspace(); const rt = createRuntime(w.dir, { env: w.env });
    const n = 2000 * SCALE;
    let t = clock(); const created = rt.tasks.createMany(Array.from({ length: n }, (_, i) => ({ title: `T${i}`, objective: `o${i}` })));
    check(`create ${n} tasks`, ms(t), 30000 * SCALE);
    t = clock(); for (let i = 1; i < 200; i++) rt.tasks.addDependency(created[i].id, created[i - 1].id);
    check('add 199 dependencies', ms(t), 20000 * SCALE);
    t = clock(); const ready = rt.tasks.ready(); check(`ready() over ${n} tasks`, ms(t), 5000 * SCALE, { ready: ready.length });
    w.cleanup();
  }
  { // Workflow throughput: many independent AI tasks through the scheduler at maxConcurrency 5.
    const w = workspace(); const rt = createRuntime(w.dir, { env: w.env });
    await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const n = 150 * SCALE;
    const tasks = Array.from({ length: n }, (_, i) => rt.tasks.create({ title: `Analysis ${i}`, objective: `analyse ${i}`, type: 'analysis', files: [`f${i}`], acceptanceCriteria: ['done'] }));
    adhocRun(rt, 'load', tasks);
    const t = clock(); const r = await rt.orchestrator.runWorkflow('load', { maxTasks: n });
    const elapsed = ms(t);
    const completed = rt.tasks.list({ workflowRunId: 'load' }).filter((x) => x.status === 'COMPLETED').length;
    check(`run ${n} AI tasks (scripted)`, elapsed, 120000 * SCALE, { completed, runStatus: r.run.status, tasksPerSecond: Math.round((n / elapsed) * 10000) / 10 });
    if (completed !== n) results.push({ name: 'all workflow tasks completed', pass: false, completed, expected: n });
    w.cleanup();
  }
  { // Audit log: append and full chain verification.
    const w = workspace(); const rt = createRuntime(w.dir, { env: w.env });
    const n = 5000 * SCALE;
    let t = clock(); for (let i = 0; i < n; i++) rt.audit.record('perf.event', { i }, 'perf');
    check(`append ${n} audit entries`, ms(t), 30000 * SCALE);
    t = clock(); const v = rt.audit.verify(); check('verify audit chain', ms(t), 10000 * SCALE, { valid: v.valid });
    if (!v.valid) results.push({ name: 'audit chain valid', pass: false });
    w.cleanup();
  }
  { // Contention: several OS processes updating the same record under the lock.
    const w = workspace(); const procs = 8; const each = 100 * SCALE;
    const sm = stateAt(w.dir);
    sm.put('counters', { id: 'c', n: 0 });
    const self = fileURLToPath(import.meta.url);
    const t = clock();
    await Promise.all(Array.from({ length: procs }, () => new Promise((res, rej) => {
      const p = spawn(process.execPath, [self, 'worker', w.dir, String(each)], { stdio: 'inherit' });
      p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`worker exit ${c}`))));
    })));
    const final = stateAt(w.dir).get('counters', 'c').n;
    check(`${procs} processes x ${each} locked updates`, ms(t), 60000 * SCALE, { final, expected: procs * each });
    if (final !== procs * each) results.push({ name: 'no lost updates under contention', pass: false, final, expected: procs * each });
    w.cleanup();
  }
  return { kind: 'load', backend: BACKEND, scale: SCALE, node: process.version, results, pass: results.every((r) => r.pass) };
}

async function soak(seconds) {
  const w = workspace(); const rt = createRuntime(w.dir, { env: w.env });
  await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
  const samples = []; let cycles = 0; let tasksDone = 0; const errors = [];
  const end = Date.now() + seconds * 1000;
  globalThis.gc?.();
  const heap0 = process.memoryUsage().heapUsed;
  while (Date.now() < end) {
    try {
      const batch = Array.from({ length: 10 }, (_, i) => rt.tasks.create({ title: `Cycle ${cycles} ${i}`, objective: 'soak', type: 'analysis', files: [`c${cycles}-${i}`], acceptanceCriteria: ['done'] }));
      const join = rt.tasks.create({ title: `Join ${cycles}`, objective: 'join', type: 'document', dependencies: batch.map((b) => b.id), acceptanceCriteria: ['done'] });
      adhocRun(rt, `soak-${cycles}`, [...batch, join]);
      const r = await rt.orchestrator.runWorkflow(`soak-${cycles}`);
      if (r.run.status !== 'COMPLETED') errors.push(`cycle ${cycles}: ${r.run.status}`);
      tasksDone += 11; cycles++;
      if (cycles % 10 === 0) { globalThis.gc?.(); samples.push({ cycle: cycles, heapMB: Math.round(process.memoryUsage().heapUsed / 1e5) / 10, rssMB: Math.round(process.memoryUsage().rss / 1e5) / 10 }); }
    } catch (e) { errors.push(`cycle ${cycles}: ${e.message}`); break; }
  }
  globalThis.gc?.();
  const heapGrowthMB = Math.round((process.memoryUsage().heapUsed - heap0) / 1e5) / 10;
  const locks = leftoverLocks(join(w.dir, '.bootstrap'));
  const audit = rt.audit.verify();
  // Heap growth is reported against the work done; state is held on disk, so growth per cycle should stay small.
  const half = samples.length >> 1;
  const avg = (a) => a.reduce((s, x) => s + x.heapMB, 0) / (a.length || 1);
  const lateGrowthMB = samples.length >= 4 ? Math.round((avg(samples.slice(half)) - avg(samples.slice(0, half))) * 10) / 10 : null;
  const checks = [
    { name: 'no cycle errors', pass: errors.length === 0, errors: errors.slice(0, 5) },
    { name: 'no leftover lock files', pass: locks.length === 0, locks },
    { name: 'audit chain valid', pass: audit.valid },
    { name: 'heap stable (second half vs first half < 64 MB)', pass: lateGrowthMB === null || lateGrowthMB < 64, lateGrowthMB },
  ];
  w.cleanup();
  return { kind: 'soak', backend: BACKEND, seconds, cycles, tasksDone, tasksPerSecond: Math.round((tasksDone / seconds) * 10) / 10, heapGrowthMB, samples, checks, pass: checks.every((c) => c.pass) };
}

async function worker(root, each) {
  const sm = stateAt(root);
  for (let i = 0; i < each; i++) sm.update('counters', 'c', (x) => ({ ...x, n: x.n + 1 }));
}

const [mode = 'load', arg] = process.argv.slice(2);
if (mode === 'worker') await worker(arg, Number(process.argv[4]));
else {
  const report = mode === 'soak' ? await soak(Number(arg ?? 60)) : await load();
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.pass ? 0 : 1;
}
