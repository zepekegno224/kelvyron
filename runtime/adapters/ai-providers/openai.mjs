// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { AIProvider, httpJson, streamLines, ProviderError } from './base.mjs';

// The OpenAI chat completions API. Providers with a compatible API (xai.mjs) extend this class with
// their own id, key variable and destination.
export class OpenAIProvider extends AIProvider {
  constructor(opts) { super({ id: 'openai', ...opts }); }
  get keyEnv() { return 'OPENAI_API_KEY'; }
  get defaultBase() { return 'https://api.openai.com'; }
  key() { return this.credential(this.keyEnv); }
  isConfigured() { return this.hasCredential(this.keyEnv); }
  capabilities() { return { textGeneration: true, structuredOutput: 'json-schema', streaming: true, toolCalling: true, modelDiscovery: true, usageReporting: true, cancellation: true }; }
  headers() { return { authorization: `Bearer ${this.key()}` }; }
  base() { return this.trustedBase(this.defaultBase); }

  async listModels({ signal } = {}) {
    this.requireConfigured();
    const { json } = await httpJson(this.id, `${this.base()}/v1/models`, { method: 'GET', headers: this.headers(), timeoutMs: 15000, signal });
    return (json.data ?? []).filter((m) => typeof m?.id === 'string').map((m) => ({ id: m.id, contextWindow: null }));
  }
  async health() {
    if (!this.isConfigured()) return { status: 'NOT_CONFIGURED', detail: `set ${this.credentialEnv(this.keyEnv)}` };
    try { const m = await this.listModels(); return { status: 'HEALTHY', detail: `${m.length} models visible` }; } catch (e) { return { status: 'UNHEALTHY', detail: e.message, kind: e.kind }; }
  }
  buildBody({ model, system, messages, maxTokens = 4096, temperature, schema, tools, effort }) {
    const msgs = [...(system ? [{ role: 'system', content: system }] : []), ...messages];
    const body = { model, messages: msgs, max_completion_tokens: maxTokens };
    if (temperature != null) body.temperature = temperature;
    // Effort (providers.ai.openai.efforts): reasoning models only; others refuse the parameter.
    if (effort) body.reasoning_effort = effort;
    if (schema) body.response_format = { type: 'json_schema', json_schema: { name: 'result', schema, strict: false } };
    if (tools?.length) body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    return body;
  }
  async generate(req) {
    this.requireConfigured();
    const { json } = await httpJson(this.id, `${this.base()}/v1/chat/completions`, { headers: this.headers(), body: this.buildBody(req), timeoutMs: req.timeoutMs, signal: req.signal });
    const choice = json.choices?.[0];
    const text = choice?.message?.content ?? '';
    let structured;
    if (req.schema) { try { structured = JSON.parse(text); } catch { throw new ProviderError('INVALID_OUTPUT', `${this.id} structured output was not valid JSON`, { provider: this.id }); } }
    return {
      provider: this.id, model: json.model, text, json: structured, finishReason: choice?.finish_reason,
      toolCalls: (choice?.message?.tool_calls ?? []).map((t) => ({ id: t.id, name: t.function.name, arguments: safeParse(t.function.arguments) })),
      usage: this.usageOf(json.usage),
    };
  }
  usageOf(u) { return { inputTokens: u?.prompt_tokens ?? null, outputTokens: u?.completion_tokens ?? null, reported: Boolean(u) }; }
  async *stream(req) {
    this.requireConfigured();
    for await (const ev of streamLines(this.id, `${this.base()}/v1/chat/completions`, { headers: this.headers(), body: { ...this.buildBody(req), stream: true }, timeoutMs: req.timeoutMs, signal: req.signal })) {
      const d = ev.choices?.[0]?.delta?.content;
      if (d) yield { type: 'text', text: d };
    }
  }
}
const safeParse = (s) => { try { return JSON.parse(s); } catch { return s; } };
