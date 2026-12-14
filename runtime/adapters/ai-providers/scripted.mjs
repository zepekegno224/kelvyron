// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Deterministic TEST DOUBLE. Not an AI provider. It replays responses from a JSON script file and is
// only registered when KELVYRON_ENABLE_SCRIPTED_PROVIDER=1 (or BOOTSTRAP_ENABLE_SCRIPTED_PROVIDER=1). Used by the automated test suite to
// exercise orchestration paths without network access. Reports always label it "scripted".
import { readFileSync, existsSync } from 'node:fs';
import { AIProvider, ProviderError } from './base.mjs';
import { envValue } from '../../core/util/env.mjs';

export class ScriptedProvider extends AIProvider {
  constructor(opts) { super({ id: 'scripted', ...opts }); this.calls = 0; }
  get remote() { return false; }
  file() { return envValue(this.env, 'SCRIPTED_FILE'); }
  isConfigured() { return Boolean(this.file() && existsSync(this.file())); }
  capabilities() { return { textGeneration: true, structuredOutput: 'json-schema', streaming: false, toolCalling: false, modelDiscovery: true, usageReporting: false, cancellation: true, testDouble: true }; }
  async health() { return this.isConfigured() ? { status: 'HEALTHY', detail: 'scripted test double' } : { status: 'NOT_CONFIGURED', detail: 'KELVYRON_SCRIPTED_FILE not set' }; }
  async listModels() { return [{ id: 'scripted-basic', tier: 'low' }, { id: 'scripted-strong', tier: 'high' }]; }
  async generate(req) {
    this.requireConfigured();
    const script = JSON.parse(readFileSync(this.file(), 'utf8'));
    const prompt = req.messages.map((m) => m.content).join('\n');
    const rule = script.rules.find((r) => (!r.model || r.model === req.model) && new RegExp(r.match, 'i').test(prompt)) ?? script.default;
    if (!rule) throw new ProviderError('INVALID_REQUEST', 'no scripted response matches', { provider: this.id });
    // delayMs: a slow answer, for progress and cancellation tests; an abort ends it as a real call would.
    if (rule.delayMs) {
      await new Promise((ok, ko) => {
        const t = setTimeout(() => { req.signal?.removeEventListener?.('abort', stop); ok(); }, Math.min(Number(rule.delayMs) || 0, 120000));
        const stop = () => { clearTimeout(t); ko(new ProviderError('CANCELLED', 'scripted request cancelled', { provider: this.id })); };
        if (req.signal?.aborted) stop(); else req.signal?.addEventListener?.('abort', stop, { once: true });
      });
    }
    if (rule.error) throw new ProviderError(rule.error, `scripted ${rule.error}`, { provider: this.id });
    const out = typeof rule.json === 'object' ? JSON.parse(JSON.stringify(rule.json).replaceAll('{{prompt}}', '')) : undefined;
    return { provider: this.id, model: req.model, text: rule.text ?? JSON.stringify(out ?? ''), json: req.schema ? out : undefined, finishReason: 'stop', toolCalls: [], usage: { inputTokens: null, outputTokens: null, reported: false } };
  }
}
