// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// LIVE test: real AI-assisted analysis through a local Ollama model. Not part of "npm test".
// Run: node --test tests/live/ollama.live.mjs   (requires a running Ollama with a pulled chat model)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, writeTree, liveEnv, makeRuntime } from '../helpers.mjs';

test('real provider: Ollama performs a validated analysis task through the orchestrator', { timeout: 600000 }, async (t) => {
  const d = tempDir();
  try {
    const env = { ...liveEnv(d.dir), OLLAMA_HOST: process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434' };
    const rt = makeRuntime(d.dir, env, { providers: { ai: { preferredModel: process.env.BOOTSTRAP_LIVE_MODEL ?? 'qwen3:8b' } } });
    const health = await rt.aiProviders.get('ollama').health();
    if (health.status !== 'HEALTHY') { t.skip(`Ollama unavailable: ${health.detail}`); return; }
    writeTree(d.dir, { 'README.md': '# Invoicer\n\nInvoicer is a command line tool that generates PDF invoices for freelancers from a YAML file of billable hours.\n', 'package.json': { name: 'invoicer', dependencies: { pdfkit: '0.15', yaml: '2' } }, 'src/cli.js': '', 'src/render.js': '', 'src/parse.js': '' });
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    await rt.orchestrator.discover({ probeTools: false });
    const task = rt.tasks.create({ title: 'Describe the project purpose', objective: 'State in two sentences what this project does and for whom, based on the README', type: 'analysis', assignedAgent: 'tech-lead', acceptanceCriteria: ['The purpose and the target users are stated'] });
    const o = await rt.orchestrator.runTask(task.id);
    const tk = rt.tasks.get(task.id);
    console.log(JSON.stringify({ outcome: o, provider: tk.result?.provider, summary: tk.result?.output?.summary, usage: rt.resources.summary().byProvider }, null, 2));
    assert.equal(tk.result.provider.provider, 'ollama');
    assert.equal(tk.result.provider.testDouble, false);
    assert.ok(['COMPLETED', 'FAILED', 'REVIEW'].includes(o.status));
    assert.ok(rt.resources.summary().byProvider.ollama.inputTokens > 0, 'Ollama reports token usage');
    assert.equal(o.status, 'COMPLETED', `validation result: ${JSON.stringify(tk.validation.results.map((r) => [r.method, r.result]))}`);
  } finally { d.cleanup(); }
});
