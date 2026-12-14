// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// xAI provider (Grok models) against a fake local server: no real key, no network. The live test is
// tests/live/xai.live.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { XAIProvider } from '../../runtime/adapters/ai-providers/xai.mjs';
import { createAIProviders } from '../../runtime/adapters/ai-providers/index.mjs';
import { DEFAULTS } from '../../runtime/core/config/config.mjs';
import { SECRET_SLOTS } from '../../runtime/security/provider-secrets.mjs';
import { redactString } from '../../runtime/security/secret-redaction.mjs';

const KEY = 'xai-SYNTHETICsyntheticSYNTHETICsynthetic0123456789';

async function fakeXai(handler) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const r = { method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null };
      seen.push(r);
      const out = handler(r);
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json', ...(out.headers ?? {}) });
      res.end(JSON.stringify(out.json ?? {}));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, seen, close: () => new Promise((r) => server.close(r)) };
}
const provider = (url, env = { XAI_API_KEY: KEY }) => new XAIProvider({ config: { baseUrl: url }, env });

test('xai is registered with its own key variable, destination and key slot', () => {
  const p = createAIProviders(DEFAULTS, { XAI_API_KEY: '' }).get('xai');
  assert.ok(p instanceof XAIProvider);
  assert.equal(p.id, 'xai');
  assert.equal(p.isConfigured(), false, 'no key, not configured');
  assert.equal(p.base(), 'https://api.x.ai');
  assert.ok(DEFAULTS.providers.ai.order.includes('xai'));
  assert.equal(SECRET_SLOTS.xai, 'XAI_API_KEY');
  assert.equal(createAIProviders(DEFAULTS, { XAI_API_KEY: KEY }).get('xai').isConfigured(), true);
  // The OpenAI provider is unchanged by the refactoring.
  const o = createAIProviders(DEFAULTS, { OPENAI_API_KEY: '' }).get('openai');
  assert.equal(o.id, 'openai'); assert.equal(o.base(), 'https://api.openai.com'); assert.equal(o.keyEnv, 'OPENAI_API_KEY');
});

test('xai refuses a destination that is not https (or http to loopback) before sending the key', async () => {
  const p = new XAIProvider({ config: { baseUrl: 'http://api.x.ai.example.test' }, env: { XAI_API_KEY: KEY } });
  await assert.rejects(p.listModels(), /baseUrl refused/);
});

test('xai model discovery keeps text models and leaves image and video generation out', async () => {
  const s = await fakeXai(() => ({ json: { data: [{ id: 'grok-test-reasoning' }, { id: 'grok-test-mini' }, { id: 'grok-2-image-1212' }, { id: 'grok-imagine-video' }, { bad: 1 }] } }));
  try {
    const p = provider(s.url);
    const models = await p.listModels();
    assert.deepEqual(models.filter((m) => !m.embeddingOnly).map((m) => m.id), ['grok-test-reasoning', 'grok-test-mini']);
    assert.equal(s.seen[0].url, '/v1/models');
    assert.equal(s.seen[0].auth, `Bearer ${KEY}`);
    assert.deepEqual(await p.health(), { status: 'HEALTHY', detail: '4 models visible' });
  } finally { await s.close(); }
});

test('xai generate sends a chat completion with the schema and reports usage, reasoning tokens included', async () => {
  const s = await fakeXai(() => ({ json: { model: 'grok-test', choices: [{ finish_reason: 'stop', message: { content: '{"answer":42}' } }], usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 135, completion_tokens_details: { reasoning_tokens: 100 } } } }));
  try {
    const schema = { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] };
    const r = await provider(s.url).generate({ model: 'grok-test', system: 'be brief', messages: [{ role: 'user', content: 'six times seven' }], schema, maxTokens: 200 });
    const sent = s.seen[0];
    assert.equal(sent.url, '/v1/chat/completions');
    assert.equal(sent.body.model, 'grok-test');
    assert.deepEqual(sent.body.messages, [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'six times seven' }]);
    assert.equal(sent.body.max_completion_tokens, 200);
    assert.equal(sent.body.response_format.type, 'json_schema');
    assert.deepEqual(sent.body.response_format.json_schema.schema, schema);
    assert.equal(r.provider, 'xai');
    assert.deepEqual(r.json, { answer: 42 });
    assert.deepEqual(r.usage, { inputTokens: 30, outputTokens: 105, reported: true });
  } finally { await s.close(); }
});

test('xai reasoning tokens already inside completion_tokens are not counted twice', async () => {
  const s = await fakeXai(() => ({ json: { model: 'grok-test', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 50, total_tokens: 60, completion_tokens_details: { reasoning_tokens: 40 } } } }));
  try { assert.deepEqual((await provider(s.url).generate({ model: 'grok-test', messages: [{ role: 'user', content: 'x' }] })).usage, { inputTokens: 10, outputTokens: 50, reported: true }); } finally { await s.close(); }
});

test('xai errors are normalized and never carry the key; redirects are not followed', async () => {
  const s = await fakeXai((r) => (r.url === '/v1/models' ? { status: 401, json: { error: `Incorrect API key provided: ${KEY}` } } : { status: 302, headers: { location: 'https://elsewhere.example.test/' } }));
  try {
    const p = provider(s.url);
    const e = await p.listModels().catch((x) => x);
    assert.equal(e.kind, 'AUTH');
    assert.ok(!e.message.includes(KEY), 'the key is redacted from the error');
    assert.equal((await p.health()).status, 'UNHEALTHY');
    const r = await p.generate({ model: 'grok-test', messages: [{ role: 'user', content: 'x' }] }).catch((x) => x);
    assert.equal(r.kind, 'INVALID_REQUEST'); assert.match(r.message, /redirects are not followed/);
  } finally { await s.close(); }
});

test('xai: a wrong key answered with HTTP 400 (as the xAI API does) is an AUTH error, other 400s are not', async () => {
  const s = await fakeXai((r) => (r.url === '/v1/models'
    ? { status: 400, json: { code: 'invalid-argument', error: 'Incorrect API key provided. You can obtain an API key from https://console.x.ai.' } }
    : { status: 400, json: { code: 'invalid-argument', error: 'Model not found: grok-nope' } }));
  try {
    const p = provider(s.url);
    assert.equal((await p.listModels().catch((x) => x)).kind, 'AUTH');
    assert.equal((await p.generate({ model: 'grok-nope', messages: [{ role: 'user', content: 'x' }] }).catch((x) => x)).kind, 'INVALID_REQUEST');
  } finally { await s.close(); }
});

test('an xAI key is redacted from text, and an unconfigured xai provider does not call out', async () => {
  assert.equal(redactString(`key is ${KEY} here`).includes(KEY), false);
  const p = new XAIProvider({ config: {}, env: {} });
  assert.equal((await p.health()).status, 'NOT_CONFIGURED');
  assert.match((await p.health()).detail, /XAI_API_KEY/);
  await assert.rejects(p.generate({ model: 'grok-test', messages: [] }), /xai is not configured/);
});
