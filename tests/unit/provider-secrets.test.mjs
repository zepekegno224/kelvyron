// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Provider key store (cycle 2.15, runtime/security/provider-secrets.mjs) and the usage totals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, chmodSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setProviderSecret, removeProviderSecret, readSecretStore, describeSecrets, createSecretSource, checkSecretValue, last4Of, credentialVariable, secretsDir } from '../../runtime/security/provider-secrets.mjs';
import { totals, parseUsageQuery, UsageQueryError } from '../../runtime/api/usage.mjs';
import { checkSetting } from '../../runtime/api/provider-settings.mjs';

const KEY = 'zzUNITKEYzz0123456789abcdLAST';
const withHome = (fn) => { const home = mkdtempSync(join(tmpdir(), 'bs-ps-')); try { return fn({ BOOTSTRAP_HOME: home }); } finally { rmSync(home, { recursive: true, force: true }); } };

test('values: length and charset checked, errors never contain the value; last 4 only for long keys', () => {
  assert.equal(checkSecretValue(`  ${KEY}\n`), KEY);
  for (const bad of ['short', 'has space inside 123', 'tab\tinside12345', 'é-accent-12345678', 'x'.repeat(513), 42, null]) {
    assert.throws(() => checkSecretValue(bad), (e) => e.code === 'VALIDATION' && !(typeof bad === 'string' && bad.length > 4 && e.message.includes(bad)));
  }
  assert.equal(last4Of(KEY), 'LAST'); assert.equal(last4Of('0123456789abcdefghi'), null);
});

test('store: 0700 directory, 0600 file, set, replace and remove; unknown providers refused', () => withHome((env) => {
  assert.deepEqual(readSecretStore(env), { version: 1, secrets: {} });
  assert.equal(setProviderSecret(env, 'openai', KEY).replaced, false);
  assert.equal(setProviderSecret(env, 'openai', `${KEY}2`).replaced, true);
  assert.equal(statSync(secretsDir(env)).mode & 0o777, 0o700);
  assert.equal(statSync(join(secretsDir(env), 'providers.json')).mode & 0o777, 0o600);
  assert.equal(readSecretStore(env).secrets.openai.value, `${KEY}2`);
  assert.throws(() => setProviderSecret(env, 'claude-code', KEY), /no API key managed/);
  assert.equal(removeProviderSecret(env, 'openai').existed, true);
  assert.equal(removeProviderSecret(env, 'openai').existed, false);
}));

test('store: a link, a group-readable file or a foreign format is refused', () => withHome((env) => {
  setProviderSecret(env, 'gemini', KEY);
  const file = join(secretsDir(env), 'providers.json');
  chmodSync(file, 0o640);
  assert.throws(() => readSecretStore(env), /0600/);
  chmodSync(file, 0o600);
  writeFileSync(file, '{"version":2}', { mode: 0o600 });
  assert.throws(() => readSecretStore(env), /unknown format/);
  rmSync(file);
  const elsewhere = join(env.BOOTSTRAP_HOME, 'elsewhere.json');
  writeFileSync(elsewhere, JSON.stringify({ version: 1, secrets: {} }), { mode: 0o600 });
  symlinkSync(elsewhere, file);
  assert.throws(() => readSecretStore(env), /not a readable regular file/);
}));

// Cycle 2.16 (behaviour change): stored keys are no longer copied into an environment at start
// (providerEnv is gone); a secret source hands a key out at call time, and providers prefer the
// environment variable (tests/integration/web-providers-usage.test.mjs checks the provider side).
test('describe never returns a value; the secret source hands out stored keys at call time only', () => withHome((env) => {
  setProviderSecret(env, 'anthropic', KEY);
  setProviderSecret(env, 'openai', 'sk0123456789'); // short: no last 4
  const cfg = { providers: { ai: { anthropic: { apiKeyEnv: 'MY_ANTHROPIC' } } } };
  const d = describeSecrets({ ...env, OPENAI_API_KEY: 'from-env-123456' }, cfg);
  assert.ok(!JSON.stringify(d).includes(KEY));
  const a = d.slots.find((s) => s.provider === 'anthropic');
  assert.deepEqual({ v: a.variable, src: a.source, l4: a.last4 }, { v: 'MY_ANTHROPIC', src: 'store', l4: 'LAST' });
  const o = d.slots.find((s) => s.provider === 'openai');
  assert.deepEqual({ src: o.source, l4: o.last4 }, { src: 'environment', l4: null });
  const src = createSecretSource({ env });
  assert.equal(src.has('anthropic'), true); assert.equal(src.has('gemini'), false); assert.equal(src.has('claude-code'), false);
  assert.deepEqual(src.knownValues(), [], 'nothing is read before a call needs it');
  assert.equal(src.value('anthropic'), KEY); assert.equal(src.value('gemini'), undefined);
  assert.deepEqual(src.knownValues(), [KEY]);
  assert.equal(credentialVariable({ providers: { ai: { anthropic: { apiKeyEnv: 'bad name' } } } }, 'anthropic'), 'ANTHROPIC_API_KEY');
}));

test('usage totals keep "not reported" as null and separate reported from estimated money', () => {
  assert.deepEqual(totals([]), { calls: 0, failures: 0, usageReportedCalls: 0, usageUnreportedCalls: 0, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reportedCostUsd: null, reportedCostCalls: 0, estimatedCostUsd: null, estimatedCostCalls: 0 });
  const t = totals([
    { outcome: 'success', usageReported: true, inputTokens: 10, outputTokens: 2, cacheReadTokens: null, reportedCostUsd: 0.1, estimatedCostUsd: null },
    { outcome: 'error', usageReported: false, inputTokens: 999, outputTokens: 999, reportedCostUsd: null, estimatedCostUsd: null },
    { outcome: 'success', usageReported: true, inputTokens: 5, outputTokens: 1, cacheReadTokens: 7, reportedCostUsd: null, estimatedCostUsd: 0.000001 },
  ]);
  assert.deepEqual({ i: t.inputTokens, o: t.outputTokens, c: t.cacheReadTokens, w: t.cacheWriteTokens, r: t.reportedCostUsd, e: t.estimatedCostUsd, u: t.usageUnreportedCalls, f: t.failures },
    { i: 15, o: 3, c: 7, w: null, r: 0.1, e: 0.000001, u: 1, f: 1 });
  const now = Date.parse('2026-03-10T12:00:00Z');
  const q = parseUsageQuery(new URLSearchParams(''), now);
  assert.deepEqual({ from: q.from, to: q.to, g: q.groupBy }, { from: '2026-02-09', to: '2026-03-10', g: 'day' });
  assert.throws(() => parseUsageQuery(new URLSearchParams('from=2026-02-29'), now), UsageQueryError);
});

test('settings validation is closed and strict', () => {
  const int = { path: 'resources.maxConcurrency', label: 'x', kind: 'int', min: 1, max: 16 };
  assert.equal(checkSetting(int, 4), 4);
  assert.throws(() => checkSetting(int, '4'), /integer/); assert.throws(() => checkSetting(int, null), /required/);
  const url = { path: 'providers.ai.ollama.baseUrl', label: 'Ollama host', kind: 'loopbackUrl', nullable: true };
  assert.equal(checkSetting(url, 'http://127.0.0.1:11434/'), 'http://127.0.0.1:11434');
  assert.equal(checkSetting(url, 'https://ollama.example.org'), 'https://ollama.example.org');
  assert.equal(checkSetting(url, null), undefined);
  for (const bad of ['http://10.0.0.1:11434', 'file:///etc/passwd', 'http://localhost:1/?q=1', 'javascript:alert(1)']) assert.throws(() => checkSetting(url, bad), /Ollama host/);
});
