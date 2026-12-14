// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cycle 2.17 (found by the live web task-run check): token COUNTS are not credentials, and the CLI
// usage summary reports the cost a provider reported itself, apart from Bootstrap's estimate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../../runtime/security/secret-redaction.mjs';
import { ResourceManager } from '../../runtime/core/resource-manager/resource-manager.mjs';

test('C217: redaction keeps numeric token counts and still redacts every other token field', () => {
  const r = redact({ inputTokens: 4, outputTokens: 1295, cacheReadTokens: 31173, cache_read_input_tokens: 7, maxTokens: 6000,
    token: 123456789, apiToken: 12345678, accessToken: 'abc', refreshTokens: 7, inputTokens2: 5, sessionId: 's', nested: { totalTokens: 9, token: 'x' } });
  assert.equal(r.inputTokens, 4); assert.equal(r.outputTokens, 1295); assert.equal(r.cacheReadTokens, 31173);
  assert.equal(r.cache_read_input_tokens, 7); assert.equal(r.maxTokens, 6000); assert.equal(r.nested.totalTokens, 9);
  for (const k of ['token', 'apiToken', 'accessToken', 'refreshTokens', 'inputTokens2', 'sessionId']) assert.equal(r[k], '[REDACTED:FIELD]', k);
  assert.equal(r.nested.token, '[REDACTED:FIELD]');
  // A string under a count name is not a count: still redacted.
  assert.equal(redact({ inputTokens: 'sk-live-abcdefgh12345678' }).inputTokens, '[REDACTED:FIELD]');
});

test('C217: usage summary carries the provider-reported cost separately from the estimate', () => {
  const rows = [];
  const state = { put: (_c, e) => rows.push(e), list: (_c, f) => rows.filter(f) };
  const rm = new ResourceManager({ state, config: { resources: {} }, audit: null });
  rm.record({ provider: 'claude-code', model: null, taskId: 't1', missionId: 'm1', usage: { reported: true, inputTokens: 4, outputTokens: 1295, costUsdReportedByProvider: 0.0475113 }, pricing: null, durationMs: 1, outcome: 'success', kind: 'agent' });
  rm.record({ provider: 'ollama', model: 'qwen3:8b', taskId: 't2', usage: { reported: false }, pricing: null, durationMs: 1, outcome: 'failure' });
  const s = rm.summary();
  assert.equal(s.reportedCostUsd, 0.047511); assert.equal(s.reportedCostCalls, 1);
  assert.equal(s.byProvider['claude-code'].reportedCostUsd, 0.047511); assert.equal(s.byProvider.ollama.reportedCostCalls, 0);
  assert.equal(s.byProvider['claude-code'].outputTokens, 1295);
  assert.equal(s.estimatedCostUsd, 0);
});
