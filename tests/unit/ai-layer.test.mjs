// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, scriptedEnv, bareEnv, makeRuntime, HUMAN, WORK_OK } from '../helpers.mjs';
import { selectModels } from '../../runtime/adapters/ai-providers/model-selection.mjs';
import { extractJson, kindFromStatus } from '../../runtime/adapters/ai-providers/base.mjs';
import { AIProvider } from '../../runtime/adapters/ai-providers/base.mjs';

test('model selection: capability fit, locality, configuration', () => {
  const m = (provider, id, tier, extra = {}) => ({ provider, id, tier, configured: true, availability: 'AVAILABLE', structuredOutput: true, toolCalling: true, remote: provider !== 'ollama', contextWindow: null, ...extra });
  const entries = [m('anthropic', 'big', 'high'), m('anthropic', 'mid', 'medium'), m('anthropic', 'small', 'low'), m('ollama', 'local', 'local'), m('openai', 'x', 'medium', { configured: false })];
  assert.equal(selectModels(entries, { complexity: 'high' }, { order: ['anthropic', 'ollama'] }).primary.id, 'big');
  assert.equal(selectModels(entries, { complexity: 'low' }, { order: ['anthropic', 'ollama'] }).primary.id, 'small');
  assert.equal(selectModels(entries, { complexity: 'medium', localOnly: true }).primary.id, 'local');
  const s = selectModels(entries, { complexity: 'low' }, { order: ['anthropic'] });
  assert.ok(s.escalation.map((x) => x.id).includes('big'));
  assert.ok(!selectModels(entries, {}).fallbacks.some((x) => x.provider === 'openai'), 'unconfigured providers are never selected');
  assert.equal(selectModels([], {}).primary, null);
});

test('json extraction and error normalization', () => {
  assert.deepEqual(extractJson('<think>hmm</think>Here:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('text {"b":[1,2]} trailing'), { b: [1, 2] });
  assert.equal(extractJson('no json'), null);
  // A code block inside a JSON string is part of the answer, not the answer.
  const answer = { summary: 's', content: 'Config:\n\n```json\n[1, 2]\n```\n\nRun:\n\n```bash\nnode --watch index.js\n```' };
  assert.deepEqual(extractJson(JSON.stringify(answer)), answer);
  assert.deepEqual(extractJson('Here:\n```json\n' + JSON.stringify(answer) + '\n```'), answer);
  assert.equal(kindFromStatus(401), 'AUTH'); assert.equal(kindFromStatus(429), 'RATE_LIMIT'); assert.equal(kindFromStatus(503), 'UNAVAILABLE');
});

test('missing provider is reported honestly', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, bareEnv(t.dir));
    await assert.rejects(rt.ai.invoke({ purpose: 'x', messages: [{ role: 'user', content: 'hi' }] }), (e) => e.details.kind === 'NOT_CONFIGURED' && /No configured/.test(e.message));
    const desc = [...rt.aiProviders.values()].map((p) => p.describe());
    assert.ok(desc.filter((d) => d.id !== 'ollama').every((d) => d.configured === false));
  } finally { t.cleanup(); }
});

test('AI service: structured output, usage recorded, audit trail', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: 'hello', json: { answer: 'world' } }]));
    const schema = { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } };
    const r = await rt.ai.invoke({ purpose: 'test', messages: [{ role: 'user', content: 'hello' }], schema });
    assert.deepEqual(r.json, { answer: 'world' });
    assert.equal(r.provider, 'scripted');
    const usage = rt.resources.summary();
    assert.equal(usage.calls, 1);
    assert.equal(usage.uncostedCalls, 1, 'no pricing and no reported usage: cost not claimed');
    assert.equal(rt.audit.read({ type: 'provider.call' }).length, 1);
  } finally { t.cleanup(); }
});

test('AI service: invalid output triggers re-ask then escalation to a stronger model', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ model: 'scripted-basic', match: '.', json: { wrong: true } }, { model: 'scripted-strong', match: '.', json: { answer: 'ok' } }]));
    const schema = { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } };
    const r = await rt.ai.invoke({ purpose: 'esc', requirements: { complexity: 'low' }, messages: [{ role: 'user', content: 'q' }], schema });
    assert.equal(r.model, 'scripted-strong');
    assert.equal(r.escalated, true);
    assert.equal(r.attempts.filter((a) => a.outcome === 'invalid-output').length, 2);
  } finally { t.cleanup(); }
});

test('remote AI calls are EXTERNAL and need approval or global pre-authorization; prompts are redacted', async () => {
  const t = tempDir();
  try {
    const env = bareEnv(t.dir, { MY_API_TOKEN: 'supersecretvalue123' });
    const rt = makeRuntime(t.dir, env);
    const seen = [];
    class FakeRemote extends AIProvider {
      constructor() { super({ id: 'fakeremote' }); }
      isConfigured() { return true; }
      async listModels() { return [{ id: 'fr-1', tier: 'medium' }]; }
      async generate(req) { seen.push(req.messages[0].content); return { provider: 'fakeremote', model: req.model, text: 'ok', usage: { inputTokens: 10, outputTokens: 5, reported: true } }; }
    }
    rt.aiProviders.set('fakeremote', new FakeRemote());
    rt.config.providers.ai.fakeremote = { models: [{ id: 'fr-1', tier: 'medium', pricing: { inputPerMTok: 1, outputPerMTok: 2 } }] };
    await assert.rejects(rt.ai.invoke({ purpose: 'x', messages: [{ role: 'user', content: 'k' }] }), (e) => e.code === 'UNAUTHORIZED');
    const req = rt.approvals.list({ status: 'PENDING' })[0] ?? rt.approvals.request({ action: 'ai.invoke.remote', target: 'provider:fakeremote' });
    rt.approvals.grant(req.id, { approver: HUMAN, maxUses: 5 });
    const r = await rt.ai.invoke({ purpose: 'x', messages: [{ role: 'user', content: 'my token is supersecretvalue123 and key sk-ant-abcdefghijklmnopqrstu' }] });
    assert.equal(r.text, 'ok');
    assert.ok(!seen[0].includes('supersecretvalue123') && !seen[0].includes('sk-ant-abc'), seen[0]);
    const u = rt.resources.summary();
    assert.equal(u.estimatedCostUsd, (10 * 1 + 5 * 2) / 1e6);
  } finally { t.cleanup(); }
});

test('budget: soft limit refuses new calls once estimated spend reaches the budget', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []), { resources: { budgetUsd: 0 } });
    await assert.rejects(rt.ai.invoke({ purpose: 'x', messages: [{ role: 'user', content: 'q' }] }), /budget/);
  } finally { t.cleanup(); }
});

test('provider error kinds: retryable errors retried, then fallback', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ model: 'scripted-basic', match: '.', error: 'UNAVAILABLE' }, { model: 'scripted-strong', match: '.', json: WORK_OK }]));
    const r = await rt.ai.invoke({ purpose: 'x', requirements: { complexity: 'low' }, messages: [{ role: 'user', content: 'q' }], maxRetries: 1 });
    assert.equal(r.model, 'scripted-strong');
    assert.equal(r.attempts.filter((a) => a.outcome === 'error:UNAVAILABLE').length, 2);
  } finally { t.cleanup(); }
});
