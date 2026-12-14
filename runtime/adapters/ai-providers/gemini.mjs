// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { AIProvider, httpJson, streamLines, ProviderError } from './base.mjs';

export class GeminiProvider extends AIProvider {
  constructor(opts) { super({ id: 'gemini', ...opts }); }
  key() { return this.credential('GEMINI_API_KEY'); }
  isConfigured() { return this.hasCredential('GEMINI_API_KEY'); }
  capabilities() { return { textGeneration: true, structuredOutput: 'json-schema', streaming: true, toolCalling: true, modelDiscovery: true, usageReporting: true, cancellation: true }; }
  headers() { return { 'x-goog-api-key': this.key() }; }
  base() { return this.trustedBase('https://generativelanguage.googleapis.com'); }

  async listModels({ signal } = {}) {
    this.requireConfigured();
    const { json } = await httpJson(this.id, `${this.base()}/v1beta/models`, { method: 'GET', headers: this.headers(), timeoutMs: 15000, signal });
    return (json.models ?? []).filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m) => ({ id: m.name.replace(/^models\//, ''), displayName: m.displayName, contextWindow: m.inputTokenLimit ?? null }));
  }
  async health() {
    if (!this.isConfigured()) return { status: 'NOT_CONFIGURED', detail: `set ${this.credentialEnv('GEMINI_API_KEY')}` };
    try { const m = await this.listModels(); return { status: 'HEALTHY', detail: `${m.length} models visible` }; } catch (e) { return { status: 'UNHEALTHY', detail: e.message, kind: e.kind }; }
  }
  buildBody({ system, messages, maxTokens = 4096, temperature, schema, tools }) {
    const body = {
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: maxTokens, ...(temperature != null ? { temperature } : {}) },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (schema) Object.assign(body.generationConfig, { responseMimeType: 'application/json', responseJsonSchema: schema });
    if (tools?.length) body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
    return body;
  }
  async generate(req) {
    this.requireConfigured();
    const { json } = await httpJson(this.id, `${this.base()}/v1beta/models/${encodeURIComponent(req.model)}:generateContent`, { headers: this.headers(), body: this.buildBody(req), timeoutMs: req.timeoutMs, signal: req.signal });
    const parts = json.candidates?.[0]?.content?.parts ?? [];
    const text = parts.filter((p) => p.text).map((p) => p.text).join('');
    let structured;
    if (req.schema) { try { structured = JSON.parse(text); } catch { throw new ProviderError('INVALID_OUTPUT', 'gemini structured output was not valid JSON', { provider: this.id }); } }
    return {
      provider: this.id, model: req.model, text, json: structured, finishReason: json.candidates?.[0]?.finishReason,
      toolCalls: parts.filter((p) => p.functionCall).map((p) => ({ name: p.functionCall.name, arguments: p.functionCall.args })),
      usage: { inputTokens: json.usageMetadata?.promptTokenCount ?? null, outputTokens: json.usageMetadata?.candidatesTokenCount ?? null, reported: Boolean(json.usageMetadata) },
    };
  }
  async *stream(req) {
    this.requireConfigured();
    for await (const ev of streamLines(this.id, `${this.base()}/v1beta/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`, { headers: this.headers(), body: this.buildBody(req), timeoutMs: req.timeoutMs, signal: req.signal })) {
      const t = ev.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('');
      if (t) yield { type: 'text', text: t };
    }
  }
}
