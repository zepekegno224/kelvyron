// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, bareEnv, makeRuntime, grantAll, cli, WORK_OK } from '../helpers.mjs';
import { buildReport } from '../../runtime/core/reporting/reports.mjs';

test('STARTUP_MODE without a repository: full startup workflow with gates and traceable deliverables', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    const init = await rt.orchestrator.init({ mode: 'STARTUP_MODE', name: 'agri-saas' });
    assert.equal(init.project.mode, 'STARTUP_MODE');
    assert.equal(rt.git.isRepo(), false);
    const { run, tasks } = await rt.orchestrator.plan('Launch a SaaS for agricultural producers');
    assert.equal(run.workflowId, 'startup-launch');
    assert.ok(tasks.length >= 35, `expanded sub-workflows: ${tasks.length}`);
    const gates = tasks.filter((x) => x.type === 'gate').map((x) => x.gate);
    for (const g of ['business-idea-validation', 'target-market-validation', 'mvp-scope-approval', 'budget-approval', 'pricing-approval', 'go-to-market-approval', 'launch-approval']) assert.ok(gates.includes(g), g);
    let rounds = 0; let r;
    for (;;) {
      r = await rt.orchestrator.runWorkflow(run.id);
      if (r.run.status !== 'WAITING_APPROVAL') break;
      const granted = grantAll(rt, (a) => a.action === 'decision.approve');
      assert.ok(granted.length >= 1);
      rounds++;
      assert.ok(rounds < 20);
    }
    assert.equal(r.run.status, 'COMPLETED', JSON.stringify(r.run.counts));
    assert.equal(rounds, 6, 'gates are reached in dependency order (pricing and MVP gates can be pending together)');
    const report = buildReport(rt, 'startup');
    const names = report.facts.deliverables.map((d) => d.name);
    for (const n of ['Startup Brief', 'Market Research Report', 'Competitor Analysis', 'Customer Personas', 'Value Proposition', 'Business Model', 'Product Vision', 'MVP Specification', 'Product Roadmap', 'Technical Feasibility Report', 'Financial Model', 'Budget', 'Go-To-Market Plan', 'Marketing Plan', 'Sales Plan', 'Operations Plan', 'Risk Register', 'Launch Checklist', 'Execution Roadmap']) assert.ok(names.includes(n), `missing deliverable ${n}`);
    for (const d of rt.deliverables.list()) {
      assert.ok(rt.tasks.get(d.taskId), 'deliverable linked to its task');
      assert.ok(existsSync(join(rt.paths.base, d.files.markdown)));
      assert.equal(d.workflowRunId, run.id);
    }
    const md = readFileSync(join(rt.paths.base, rt.deliverables.latest()[0].files.markdown), 'utf8');
    assert.match(md, /Evidence level/); assert.match(md, /not established company facts/);
    assert.ok(report.facts.gates.every((g) => g.decision === 'APPROVED'));
    assert.equal(rt.knowledge.facts().length, 7, 'each gate decision recorded with human provenance');
    assert.ok(rt.knowledge.facts().every((k) => k.provenance.source === 'human'));
  } finally { t.cleanup(); }
});

test('research without sources: fabricated sourced findings are rejected and escalated, never accepted', async () => {
  const t = tempDir();
  try {
    const fabricated = { ...WORK_OK, findings: [{ statement: 'The market is worth $4.2B', level: 'VERIFIED_FACT', sourceId: 'src-made-up' }] };
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', json: fabricated }]));
    await rt.orchestrator.init({ mode: 'STARTUP_MODE' });
    const task = rt.tasks.create({ title: 'Market research', objective: 'size the market', type: 'research', assignedAgent: 'growth-manager' });
    const o = await rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'FAILED');
    const attempts = rt.audit.read({ type: 'provider.call' });
    assert.ok(attempts.length >= 2, 'invalid output re-asked/escalated');
    assert.ok(attempts.every((a) => a.data.outcome === 'invalid-output'));
    assert.equal(rt.deliverables.list().length, 0, 'no deliverable from rejected output');
  } finally { t.cleanup(); }
});

test('research with human-recorded sources: findings cite real sources and carry evidence', async () => {
  const t = tempDir();
  try {
    const envBase = scriptedEnv(t.dir, []);
    const rt0 = makeRuntime(t.dir, envBase);
    await rt0.orchestrator.init({ mode: 'STARTUP_MODE' });
    const src = rt0.sources.add({ title: 'National farm census', url: 'https://example.org/census', excerpt: 'There were 1,000 registered farms in region X.', retrievedAt: '2026-12-01' });
    const sourced = { ...WORK_OK, findings: [{ statement: '1,000 registered farms in region X', level: 'SOURCE_SUPPORTED_FINDING', sourceId: src.id, confidence: 'medium' }] };
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', json: sourced }]));
    const task = rt.tasks.create({ title: 'Market research', objective: 'count farms', type: 'research', assignedAgent: 'growth-manager' });
    const o = await rt.orchestrator.runTask(task.id);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    const f = rt.tasks.get(task.id).result.output.findings[0];
    assert.equal(f.reference, 'https://example.org/census');
    assert.equal(f.retrievedAt, '2026-12-01');
    assert.match(f.excerpt, /1,000 registered farms/);
    assert.deepEqual(rt.deliverables.list()[0].evidence.sources, [src.id]);
  } finally { t.cleanup(); }
});

test('knowledge: AI statements are unverified until a human verifies them', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    const k = rt.knowledge.add({ kind: 'business-assumption', statement: 'Farmers pay monthly', provenance: { source: 'ai', taskId: 'task-x' } });
    assert.equal(k.status, 'UNVERIFIED');
    assert.equal(rt.knowledge.facts().length, 0);
    assert.throws(() => rt.knowledge.verify(k.id, { name: 'bot', channel: 'agent' }), /not a trusted/);
    rt.knowledge.verify(k.id, { name: 'owner', channel: 'cli-tty', kind: 'human' });
    assert.equal(rt.knowledge.facts().length, 1);
    const u = rt.knowledge.update(k.id, { statement: 'Farmers pay yearly', by: 'ai:growth-manager' });
    assert.equal(u.status, 'UNVERIFIED'); assert.equal(u.version, 2);
  } finally { t.cleanup(); }
});

test('knowledge: an entry is VERIFIED only through an approval or knowledge verify, whoever adds it', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    // A "human" source alone proves nothing: unverified until verified.
    const said = rt.knowledge.add({ kind: 'business-assumption', statement: 'Farmers pay monthly', provenance: { source: 'human', by: 'cli' } });
    assert.equal(said.status, 'UNVERIFIED');
    rt.knowledge.verify(said.id, { name: 'owner', channel: 'cli-tty', kind: 'human' });
    // A verified entry whose text changes is unverified again, whoever changes it.
    assert.equal(rt.knowledge.update(said.id, { statement: 'Farmers pay yearly', by: 'human:owner' }).status, 'UNVERIFIED');
    // A person's decision through a used approval (a gate) is verified.
    assert.equal(rt.knowledge.add({ kind: 'strategic-decision', statement: 'Gate: approved', provenance: { source: 'human', by: 'owner', approvalId: 'apr-x' } }).status, 'VERIFIED');
  } finally { t.cleanup(); }
});

test('knowledge add (CLI): unverified outside and inside agent sessions; the source is only a label', async () => {
  const t = tempDir();
  try {
    const env = bareEnv(t.dir);
    assert.equal(cli(['init', '--mode', 'startup'], { cwd: t.dir, env }).code, 0);
    const add = (extra) => {
      const r = cli(['knowledge', 'add', 'business-assumption', 'Farmers prefer SMS alerts', '--json'], { cwd: t.dir, env: { ...env, ...extra } });
      assert.equal(r.code, 0, r.err);
      const o = JSON.parse(r.out); return o.data ?? o;
    };
    const person = add({});
    assert.equal(person.status, 'UNVERIFIED'); assert.equal(person.provenance.source, 'human');
    // A Codex session (no CLAUDECODE) is recognized as an agent session.
    const codex = add({ CODEX_THREAD_ID: 'thread-test' });
    assert.equal(codex.status, 'UNVERIFIED'); assert.equal(codex.provenance.source, 'ai');
    const text = cli(['knowledge', 'add', 'business-assumption', 'Co-ops buy in bulk'], { cwd: t.dir, env });
    assert.match(text.out, /UNVERIFIED \(to verify it: kelvyron knowledge verify kn-/);
  } finally { t.cleanup(); }
});
