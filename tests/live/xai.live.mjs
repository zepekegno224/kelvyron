// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// LIVE test: the xAI API (Grok models) with a real key. Not part of "npm test"; may incur usage.
// Run: XAI_API_KEY=... node --test tests/live/xai.live.mjs
//   BOOTSTRAP_LIVE_XAI_MODEL picks the model (default: the first text model the API lists that
//   looks small: "mini" or "fast" in its id, else the first one). The key is never printed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, writeTree, liveEnv, makeRuntime, HUMAN } from '../helpers.mjs';
import { XAIProvider } from '../../runtime/adapters/ai-providers/xai.mjs';

const KEY = process.env.XAI_API_KEY ?? '';
const skip = KEY ? false : 'set XAI_API_KEY to run (uses your xAI account)';
let chosen = process.env.BOOTSTRAP_LIVE_XAI_MODEL ?? null;

async function pickModel() {
  if (chosen) return chosen;
  const models = (await new XAIProvider({ env: { XAI_API_KEY: KEY } }).listModels()).filter((m) => !m.embeddingOnly).map((m) => m.id);
  chosen = models.find((id) => /mini|fast/i.test(id)) ?? models[0];
  return chosen;
}
const noKey = (s) => assert.ok(!String(s).includes(KEY), 'the key never appears in output');

test('LIVE xai: health and model discovery', { skip, timeout: 60000 }, async () => {
  const p = new XAIProvider({ env: { XAI_API_KEY: KEY } });
  const h = await p.health();
  const models = await p.listModels();
  console.log(JSON.stringify({ health: h, models: models.map((m) => `${m.id}${m.embeddingOnly ? ' (not text)' : ''}`) }, null, 1));
  assert.equal(h.status, 'HEALTHY', h.detail);
  assert.ok(models.some((m) => !m.embeddingOnly), 'at least one text model');
});

test('LIVE xai: text and structured output, usage reported', { skip, timeout: 180000 }, async () => {
  const model = await pickModel();
  const p = new XAIProvider({ env: { XAI_API_KEY: KEY } });
  const text = await p.generate({ model, messages: [{ role: 'user', content: 'Reply with the single word: pong' }], maxTokens: 2000 });
  const schema = { type: 'object', properties: { sum: { type: 'integer' }, explanation: { type: 'string' } }, required: ['sum', 'explanation'], additionalProperties: false };
  const json = await p.generate({ model, messages: [{ role: 'user', content: 'What is 17 + 25? Answer in the requested JSON.' }], schema, maxTokens: 2000 });
  const report = { model, text: { model: text.model, text: text.text.slice(0, 80), finish: text.finishReason, usage: text.usage }, structured: { json: json.json, usage: json.usage } };
  console.log(JSON.stringify(report, null, 1)); noKey(JSON.stringify(report));
  assert.match(text.text, /pong/i);
  assert.equal(json.json.sum, 42);
  assert.ok(text.usage.reported && text.usage.inputTokens > 0 && text.usage.outputTokens > 0);
});

test('LIVE xai: streaming yields text', { skip, timeout: 120000 }, async () => {
  const model = await pickModel();
  let out = '';
  for await (const ev of new XAIProvider({ env: { XAI_API_KEY: KEY } }).stream({ model, messages: [{ role: 'user', content: 'Count from 1 to 5, digits separated by spaces.' }], maxTokens: 2000 })) out += ev.text;
  console.log(JSON.stringify({ model, streamed: out.slice(0, 80) }));
  assert.match(out, /1\D+2\D+3\D+4\D+5/);
});

test('LIVE xai: the orchestrator runs a validated analysis task through xai', { skip, timeout: 600000 }, async () => {
  const model = await pickModel();
  const d = tempDir();
  try {
    const env = { ...liveEnv(d.dir), XAI_API_KEY: KEY };
    const rt = makeRuntime(d.dir, env, { providers: { ai: { order: ['xai'], preferredModel: model, useAgentsForAnalysis: 'never' } } });
    writeTree(d.dir, { 'README.md': '# Invoicer\n\nInvoicer is a command line tool that generates PDF invoices for freelancers from a YAML file of billable hours.\n', 'package.json': { name: 'invoicer', dependencies: { pdfkit: '0.15', yaml: '2' } }, 'src/cli.js': '', 'src/render.js': '', 'src/parse.js': '' });
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    await rt.orchestrator.discover({ probeTools: false });
    const task = rt.tasks.create({ title: 'Describe the project purpose', objective: 'State in two sentences what this project does and for whom, based on the README', type: 'analysis', assignedAgent: 'tech-lead', acceptanceCriteria: ['The purpose and the target users are stated'] });
    // A remote call is EXTERNAL: the human approval for this task stands in for the terminal.
    const req = rt.approvals.request({ action: 'ai.invoke.remote', target: 'provider:xai', context: { taskId: task.id } });
    rt.approvals.grant(req.id, { approver: HUMAN });
    const o = await rt.orchestrator.runTask(task.id);
    const tk = rt.tasks.get(task.id);
    const report = { outcome: o, provider: tk.result?.provider, summary: tk.result?.output?.summary, usage: rt.resources.summary().byProvider };
    console.log(JSON.stringify(report, null, 2)); noKey(JSON.stringify(report));
    assert.equal(tk.result.provider.provider, 'xai');
    assert.ok(rt.resources.summary().byProvider.xai.inputTokens > 0, 'xai reports token usage');
    assert.equal(o.status, 'COMPLETED', `validation result: ${JSON.stringify(tk.validation.results.map((r) => [r.method, r.result]))}`);
  } finally { d.cleanup(); }
});
