// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { AIProvider, httpJson, streamLines, ProviderError } from './base.mjs';

const VERSION_HEADER = '2023-06-01';

/**
 * Whether a model returns its structured result through JSON outputs (output_config.format):
 * Claude 4.5 and later, and any newer family. The recent models (Opus 5.5, Sonnet 5.5, Fable 5.1
 * and later) reject a forced tool_choice with HTTP 400; older models (Claude 3, Claude 4.0 and 4.1)
 * have no JSON outputs and keep the forced call to the emit_result tool.
 */
export function usesJsonOutput(model) {
  const id = String(model ?? '');
  const m = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(id);
  if (!m) return !/^claude-\d/.test(id);
  if (m[1] === 'fable' || m[1] === 'mythos') return true;
  const major = Number(m[2]), minor = Number(m[3] ?? 0);
  return major > 4 || (major === 4 && minor >= 5);
}

// JSON outputs accept a subset of JSON Schema. The runtime checks the full schema on every result
// (ai-service validates res.json), so what the API does not accept is left out of what it is sent.
const DROPPED = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'pattern',
  'minItems', 'maxItems', 'uniqueItems', 'minProperties', 'maxProperties', 'nullable', 'default', 'examples', '$schema', '$id']);
const FORMATS = new Set(['date-time', 'time', 'date', 'duration', 'email', 'hostname', 'uri', 'ipv4', 'ipv6', 'uuid']);

/** The schema as JSON outputs accept it: objects closed, oneOf as anyOf, definitions as $defs. */
export function jsonOutputSchema(schema) {
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (DROPPED.has(k)) continue;
      if (k === 'format' && !FORMATS.has(v)) continue;
      if (k === '$ref' && typeof v === 'string') { out.$ref = v.replace(/^#\/definitions\//, '#/$defs/'); continue; }
      const key = k === 'oneOf' ? 'anyOf' : k === 'definitions' ? '$defs' : k;
      if (k === 'enum' || k === 'const' || k === 'required') out[key] = v;
      else if (k === 'properties' || k === 'definitions' || k === '$defs') out[key] = Object.fromEntries(Object.entries(v).map(([n, sub]) => [n, walk(sub)]));
      else out[key] = walk(v);
    }
    const isObject = out.type === 'object' || [].concat(out.type ?? []).includes('object') || (out.properties && !out.type);
    if (isObject) out.additionalProperties = false;
    return out;
  };
  return walk(schema);
}

export class AnthropicProvider extends AIProvider {
  constructor(opts) { super({ id: 'anthropic', ...opts }); }
  key() { return this.credential('ANTHROPIC_API_KEY'); }
  isConfigured() { return this.hasCredential('ANTHROPIC_API_KEY'); }
  capabilities() { return { textGeneration: true, structuredOutput: 'json-schema',  streaming: true, toolCalling: true, modelDiscovery: true, usageReporting: true, cancellation: true }; }
  headers() { return { 'x-api-key': this.key(), 'anthropic-version': VERSION_HEADER }; }
  base() { return this.trustedBase('https://api.anthropic.com'); }

  async listModels({ signal } = {}) {
    this.requireConfigured();
    const { json } = await httpJson(this.id, `${this.base()}/v1/models?limit=100`, { method: 'GET', headers: this.headers(), timeoutMs: 15000, signal });
    return (json.data ?? []).map((m) => ({ id: m.id, displayName: m.display_name, contextWindow: m.max_input_tokens ?? null }));
  }
  async health() {
    if (!this.isConfigured()) return { status: 'NOT_CONFIGURED', detail: `set ${this.credentialEnv('ANTHROPIC_API_KEY')}` };
    try { const m = await this.listModels(); return { status: 'HEALTHY', detail: `${m.length} models visible` }; } catch (e) { return { status: 'UNHEALTHY', detail: e.message, kind: e.kind }; }
  }

  buildBody({ model, system, messages, maxTokens = 4096, temperature, schema, tools, effort }) {
    const body = { model, max_tokens: maxTokens, messages: messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })) };
    if (system) body.system = system;
    // Effort (providers.ai.anthropic.efforts): thinking depth and token spend.
    if (effort) body.output_config = { effort };
    if (temperature != null) body.temperature = temperature;
    const t = (tools ?? []).map((x) => ({ name: x.name, description: x.description, input_schema: x.parameters }));
    if (schema && usesJsonOutput(model)) {
      body.output_config = { ...body.output_config, format: { type: 'json_schema', schema: jsonOutputSchema(schema) } };
    } else if (schema) {
      t.push({ name: 'emit_result', description: 'Return the final structured result.', input_schema: schema });
      body.tool_choice = { type: 'tool', name: 'emit_result' };
    }
    if (t.length) body.tools = t;
    return body;
  }

  /** The structured result of a response: the JSON text (JSON outputs) or the emit_result call. */
  structured(req, json, text, toolUses) {
    if (!req.schema) return undefined;
    if (!usesJsonOutput(req.model)) return toolUses.find((t) => t.name === 'emit_result')?.input ?? null;
    if (json.stop_reason === 'refusal') throw new ProviderError('INVALID_OUTPUT', 'anthropic declined the request (stop_reason refusal)', { provider: this.id });
    if (json.stop_reason === 'max_tokens') throw new ProviderError('INVALID_OUTPUT', 'anthropic stopped at max_tokens before the structured result was complete', { provider: this.id });
    try { return JSON.parse(text); } catch { return null; }
  }

  async generate(req) {
    this.requireConfigured();
    const { json } = await httpJson(this.id, `${this.base()}/v1/messages`, { headers: this.headers(), body: this.buildBody(req), timeoutMs: req.timeoutMs, signal: req.signal });
    const text = (json.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    const toolUses = (json.content ?? []).filter((c) => c.type === 'tool_use');
    const structured = this.structured(req, json, text, toolUses);
    if (req.schema && !structured) throw new ProviderError('INVALID_OUTPUT', 'anthropic did not return the structured result', { provider: this.id });
    return {
      provider: this.id, model: json.model, text, json: structured, finishReason: json.stop_reason,
      toolCalls: toolUses.filter((t) => t.name !== 'emit_result').map((t) => ({ id: t.id, name: t.name, arguments: t.input })),
      usage: { inputTokens: json.usage?.input_tokens ?? null, outputTokens: json.usage?.output_tokens ?? null, reported: Boolean(json.usage) },
    };
  }

  async *stream(req) {
    this.requireConfigured();
    for await (const ev of streamLines(this.id, `${this.base()}/v1/messages`, { headers: this.headers(), body: { ...this.buildBody(req), stream: true }, timeoutMs: req.timeoutMs, signal: req.signal })) {
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') yield { type: 'text', text: ev.delta.text };
      if (ev.type === 'message_delta' && ev.usage) yield { type: 'usage', outputTokens: ev.usage.output_tokens };
    }
  }
}
