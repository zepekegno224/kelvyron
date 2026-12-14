// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { AIProvider, httpJson, streamLines, ProviderError, extractJson } from './base.mjs';

// Local models through Ollama. Configured when a base URL is set; availability is verified by health().
export class OllamaProvider extends AIProvider {
  constructor(opts) { super({ id: 'ollama', ...opts }); }
  get remote() { return false; }
  base() { return (this.env.OLLAMA_HOST && !this.config.baseUrlLocked ? normalize(this.env.OLLAMA_HOST) : this.config.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/$/, ''); }
  isConfigured() { return Boolean(this.base()); }
  capabilities() { return { textGeneration: true, structuredOutput: 'json-schema', streaming: true, toolCalling: 'model-dependent', modelDiscovery: true, usageReporting: true, cancellation: true }; }

  async listModels({ signal } = {}) {
    const { json } = await httpJson(this.id, `${this.base()}/api/tags`, { method: 'GET', timeoutMs: 5000, signal });
    return (json.models ?? []).map((m) => ({
      id: m.name, contextWindow: m.details?.context_length ?? null, parameterSize: m.details?.parameter_size,
      toolCalling: Array.isArray(m.capabilities) ? m.capabilities.includes('tools') : null,
      embeddingOnly: Array.isArray(m.capabilities) ? !m.capabilities.includes('completion') : false,
    }));
  }
  async health() {
    try { const m = await this.listModels(); return { status: m.length ? 'HEALTHY' : 'DEGRADED', detail: m.length ? `${m.length} local models` : 'server reachable but no models pulled' }; } catch (e) { return { status: 'UNAVAILABLE', detail: e.message, kind: e.kind }; }
  }
  buildBody({ model, system, messages, maxTokens = 4096, temperature, schema, tools }) {
    const body = { model, stream: false, think: false, messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages], options: { num_predict: maxTokens } };
    if (temperature != null) body.options.temperature = temperature;
    if (schema) body.format = schema;
    if (tools?.length) body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    return body;
  }
  async generate(req) {
    const { json } = await httpJson(this.id, `${this.base()}/api/chat`, { body: this.buildBody(req), timeoutMs: req.timeoutMs ?? 300000, signal: req.signal });
    const text = json.message?.content ?? '';
    let structured;
    if (req.schema) {
      structured = extractJson(text);
      if (structured == null) throw new ProviderError('INVALID_OUTPUT', 'ollama structured output was not valid JSON', { provider: this.id });
    }
    return {
      provider: this.id, model: json.model ?? req.model, text, json: structured, finishReason: json.done_reason,
      toolCalls: (json.message?.tool_calls ?? []).map((t) => ({ name: t.function?.name, arguments: t.function?.arguments })),
      usage: { inputTokens: json.prompt_eval_count ?? null, outputTokens: json.eval_count ?? null, reported: json.eval_count != null },
    };
  }
  async *stream(req) {
    for await (const ev of streamLines(this.id, `${this.base()}/api/chat`, { body: { ...this.buildBody(req), stream: true }, timeoutMs: req.timeoutMs, signal: req.signal, ndjson: true })) {
      if (ev.message?.content) yield { type: 'text', text: ev.message.content };
      if (ev.done) yield { type: 'usage', inputTokens: ev.prompt_eval_count, outputTokens: ev.eval_count };
    }
  }
}
const normalize = (h) => (/^https?:\/\//.test(h) ? h : `http://${h}`);
