// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Structured results from Anthropic: the recent models reject a forced tool_choice (HTTP 400), so
// Claude 4.5 and later get JSON outputs (output_config.format) and older models keep the forced
// emit_result call. A local loopback server stands in for the API; the key is synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { AnthropicProvider, jsonOutputSchema, usesJsonOutput } from '../../runtime/adapters/ai-providers/anthropic.mjs';
import { WORK_SCHEMA } from '../../runtime/core/orchestrator/work-schema.mjs';

const MSG = [{ role: 'user', content: 'x' }];
const SCHEMA = {
  type: 'object', required: ['verdict', 'items'],
  properties: {
    verdict: { type: 'string', enum: ['agree', 'revise'], minLength: 1, maxLength: 20 },
    items: { type: 'array', maxItems: 3, items: { type: 'object', properties: { n: { type: 'integer', minimum: 0 }, at: { type: 'string', format: 'date-time' }, tag: { type: 'string', format: 'slug', pattern: '^[a-z]+$' } } } },
    pick: { oneOf: [{ $ref: '#/definitions/a' }, { type: 'null' }] },
  },
  definitions: { a: { type: 'object', properties: { minimum: { type: 'string' } } } },
};

test('models: Claude 4.5 and later use JSON outputs, Claude 3, 4.0 and 4.1 the forced tool call', () => {
  for (const m of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-mythos-5-1', 'claude-opus-4-8', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-4-5-20250929']) assert.equal(usesJsonOutput(m), true, m);
  for (const m of ['claude-opus-4-1', 'claude-opus-4-1-20250805', 'claude-sonnet-4-20250514', 'claude-3-5-sonnet-20241022', 'claude-3-haiku-20240307']) assert.equal(usesJsonOutput(m), false, m);
});

test('a recent model gets output_config.format, never a forced tool_choice, and keeps its effort', () => {
  const body = new AnthropicProvider({ config: {}, env: {} }).buildBody({ model: 'claude-opus-5-5', messages: MSG, schema: WORK_SCHEMA, effort: 'high' });
  assert.equal(body.tool_choice, undefined);
  assert.equal(body.tools, undefined);
  assert.equal(body.output_config.effort, 'high');
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.output_config.format.schema.additionalProperties, false);
  assert.equal(body.output_config.format.schema.properties.findings.items.additionalProperties, false);
  assert.equal(body.output_config.format.schema.properties.summary.minLength, undefined);
});

test('the schema sent keeps what JSON outputs accept and leaves the rest to the runtime check', () => {
  const s = jsonOutputSchema(SCHEMA);
  assert.deepEqual(s.properties.verdict, { type: 'string', enum: ['agree', 'revise'] });
  assert.deepEqual(s.properties.items, { type: 'array', items: { type: 'object', properties: { n: { type: 'integer' }, at: { type: 'string', format: 'date-time' }, tag: { type: 'string' } }, additionalProperties: false } });
  assert.deepEqual(s.properties.pick, { anyOf: [{ $ref: '#/$defs/a' }, { type: 'null' }] });
  // A property named like a keyword is a property, not a keyword.
  assert.deepEqual(s.$defs.a, { type: 'object', properties: { minimum: { type: 'string' } }, additionalProperties: false });
  assert.equal(s.definitions, undefined);
  assert.equal(SCHEMA.properties.verdict.minLength, 1, 'the original schema is not changed');
});

test('an older model keeps the forced emit_result tool call', () => {
  const body = new AnthropicProvider({ config: {}, env: {} }).buildBody({ model: 'claude-sonnet-4-20250514', messages: MSG, schema: SCHEMA });
  assert.deepEqual(body.tool_choice, { type: 'tool', name: 'emit_result' });
  assert.equal(body.tools[0].name, 'emit_result');
  assert.equal(body.output_config, undefined);
});

async function withApi(reply, fn) {
  const seen = [];
  const server = createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => { seen.push(JSON.parse(raw)); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(reply)); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const p = new AnthropicProvider({ config: { baseUrl: `http://127.0.0.1:${server.address().port}` }, env: { ANTHROPIC_API_KEY: 'sk-ant-synthetic-test' } });
    return await fn(p, seen);
  } finally { server.close(); }
}

test('generate reads the JSON text of a JSON-outputs response', async () => {
  const reply = { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"verdict":"agree","items":[]}' }], usage: { input_tokens: 10, output_tokens: 5 } };
  await withApi(reply, async (p, seen) => {
    const res = await p.generate({ model: 'claude-opus-5-5', messages: MSG, schema: SCHEMA });
    assert.deepEqual(res.json, { verdict: 'agree', items: [] });
    assert.equal(seen[0].tool_choice, undefined);
    assert.equal(seen[0].output_config.format.type, 'json_schema');
  });
});

test('a refusal or a cut response is an invalid output, not a half-parsed result', async () => {
  await withApi({ model: 'claude-opus-5-5', stop_reason: 'refusal', content: [], usage: {} }, async (p) => {
    await assert.rejects(p.generate({ model: 'claude-opus-5-5', messages: MSG, schema: SCHEMA }), (e) => e.kind === 'INVALID_OUTPUT' && /refusal/.test(e.message));
  });
  await withApi({ model: 'claude-opus-5-5', stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"verdict":"ag' }], usage: {} }, async (p) => {
    await assert.rejects(p.generate({ model: 'claude-opus-5-5', messages: MSG, schema: SCHEMA }), (e) => e.kind === 'INVALID_OUTPUT' && /max_tokens/.test(e.message));
  });
  await withApi({ model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }], usage: {} }, async (p) => {
    await assert.rejects(p.generate({ model: 'claude-opus-5-5', messages: MSG, schema: SCHEMA }), (e) => e.kind === 'INVALID_OUTPUT');
  });
});

test('an older model still reads the emit_result call', async () => {
  const reply = { model: 'claude-sonnet-4-20250514', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'emit_result', input: { verdict: 'revise', items: [] } }], usage: {} };
  await withApi(reply, async (p, seen) => {
    const res = await p.generate({ model: 'claude-sonnet-4-20250514', messages: MSG, schema: SCHEMA });
    assert.deepEqual(res.json, { verdict: 'revise', items: [] });
    assert.deepEqual(seen[0].tool_choice, { type: 'tool', name: 'emit_result' });
  });
});
