// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// AI Provider contract. Every adapter exposes identity, version, capabilities (detected, never
// assumed), configuration status, health, model discovery and generate(). Errors are normalized
// to ProviderError with a kind and a retryable flag.
import { KelvyronError } from '../../core/util/errors.mjs';
import { redactString } from '../../security/secret-redaction.mjs';

export const ERROR_KINDS = Object.freeze(['AUTH', 'RATE_LIMIT', 'TIMEOUT', 'UNAVAILABLE', 'INVALID_REQUEST', 'CONTEXT_LENGTH', 'CANCELLED', 'NOT_CONFIGURED', 'INVALID_OUTPUT', 'UNKNOWN']);
const RETRYABLE = new Set(['RATE_LIMIT', 'TIMEOUT', 'UNAVAILABLE']);

export class ProviderError extends KelvyronError {
  constructor(kind, message, { provider, status, retryAfterMs } = {}) {
    super('PROVIDER', redactString(message), { kind, provider, status, retryable: RETRYABLE.has(kind), retryAfterMs });
    this.kind = kind; this.retryable = RETRYABLE.has(kind); this.provider = provider; this.retryAfterMs = retryAfterMs;
  }
}

export function kindFromStatus(status, body = '') {
  if (status === 401 || status === 403) return 'AUTH';
  // Some APIs (xAI) answer a wrong or revoked key with 400: still an authentication problem.
  if (status === 400 && /(incorrect|invalid|missing|revoked|expired)[^.]{0,40}api[ _-]?key|api[ _-]?key[^.]{0,40}(incorrect|invalid|not valid|revoked|expired)/i.test(body)) return 'AUTH';
  if (status === 429) return 'RATE_LIMIT';
  if (status === 408 || status === 504) return 'TIMEOUT';
  if (status >= 500) return 'UNAVAILABLE';
  if (/context|too long|maximum.*tokens/i.test(body)) return 'CONTEXT_LENGTH';
  if (status >= 400) return 'INVALID_REQUEST';
  return 'UNKNOWN';
}

// fetch with timeout + external cancellation, normalized errors.
export async function httpJson(provider, url, { method = 'POST', headers = {}, body, timeoutMs = 120000, signal } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => ctl.abort(new Error('cancelled'));
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(url, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
    // Credentials are never forwarded to another destination (audit N-01): redirects are errors.
    if (res.status >= 300 && res.status < 400) throw new ProviderError('INVALID_REQUEST', `${provider} answered with a redirect; redirects are not followed`, { provider, status: res.status });
    const text = await res.text();
    if (!res.ok) {
      const ra = Number(res.headers.get('retry-after'));
      throw new ProviderError(kindFromStatus(res.status, text), `${provider} HTTP ${res.status}: ${text.slice(0, 400)}`, { provider, status: res.status, retryAfterMs: Number.isFinite(ra) ? ra * 1000 : undefined });
    }
    try { return { json: JSON.parse(text), headers: res.headers }; } catch { throw new ProviderError('INVALID_OUTPUT', `${provider} returned non-JSON response`, { provider }); }
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (ctl.signal.aborted) {
      const why = String(ctl.signal.reason?.message ?? '');
      throw new ProviderError(why === 'cancelled' ? 'CANCELLED' : 'TIMEOUT', `${provider} request ${why || 'aborted'}`, { provider });
    }
    throw new ProviderError('UNAVAILABLE', `${provider} unreachable: ${e.cause?.code ?? e.message}`, { provider });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

// Server-sent events / NDJSON streaming reader. Yields parsed JSON objects.
export async function* streamLines(provider, url, { headers = {}, body, timeoutMs = 300000, signal, ndjson = false }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), timeoutMs);
  signal?.addEventListener('abort', () => ctl.abort(new Error('cancelled')), { once: true });
  let res;
  try {
    res = await fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
  } catch (e) { clearTimeout(timer); throw new ProviderError(ctl.signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE', `${provider}: ${e.message}`, { provider }); }
  if (res.status >= 300 && res.status < 400) { clearTimeout(timer); throw new ProviderError('INVALID_REQUEST', `${provider} answered with a redirect; redirects are not followed`, { provider, status: res.status }); }
  if (!res.ok) { clearTimeout(timer); const t = await res.text(); throw new ProviderError(kindFromStatus(res.status, t), `${provider} HTTP ${res.status}: ${t.slice(0, 300)}`, { provider, status: res.status }); }
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        const data = ndjson ? line : line.startsWith('data:') ? line.slice(5).trim() : null;
        if (!data || data === '[DONE]') continue;
        try { yield JSON.parse(data); } catch { /* ignore keepalive lines */ }
      }
    }
  } finally { clearTimeout(timer); }
}

// Extracts the first JSON object/array from model text (handles fenced blocks and <think> tags).
export function extractJson(text) {
  if (typeof text !== 'string') return null;
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  // A fence counts only at the start of a line: a code block inside a JSON string (a note with
  // examples) is on escaped line breaks and is not taken for the answer.
  const fenced = cleaned.match(/(?:^|\n)[ \t]*```(?:json)?[ \t]*\n([\s\S]*?)\n[ \t]*```/);
  try { return JSON.parse(cleaned.trim()); } catch { /* not a bare JSON answer */ }
  const candidates = [fenced?.[1], cleaned];
  for (const c of candidates) {
    if (!c) continue;
    const start = c.search(/[{[]/);
    if (start < 0) continue;
    for (let end = c.length; end > start; end--) {
      const ch = c[end - 1];
      if (ch !== '}' && ch !== ']') continue;
      try { return JSON.parse(c.slice(start, end)); } catch { /* keep shrinking */ }
    }
  }
  return null;
}

export class AIProvider {
  // secrets: the runtime's SecretSource (provider-secrets.mjs) for keys stored from the web UI; read
  // only when a call needs the key. An environment variable always wins.
  constructor({ id, config = {}, env = process.env, secrets = null }) { this.id = id; this.config = config; this.env = env; this.secrets = secrets; this.version = '1.0.0'; }
  get kind() { return 'ai'; }
  get remote() { return true; }
  isConfigured() { return false; }
  configurationStatus() { return this.isConfigured() ? 'CONFIGURED' : 'NOT_CONFIGURED'; }
  // Static capability declaration; model-level capabilities come from the Model Registry.
  capabilities() { return { textGeneration: true, structuredOutput: 'prompted', streaming: false, toolCalling: false, modelDiscovery: false, usageReporting: false, cancellation: true }; }
  async health() { return { status: 'UNKNOWN', detail: 'health check not implemented' }; }
  async listModels() { return []; }
  async generate() { throw new ProviderError('NOT_CONFIGURED', `${this.id} generate() not available`, { provider: this.id }); }
  describe() { return { id: this.id, kind: 'ai', version: this.version, remote: this.remote, configured: this.isConfigured(), capabilities: this.capabilities() }; }
  // Destination and credential variable of a credential-bearing provider (audit N-01). Both come
  // only from defaults or the human-owned global config (the project file cannot set them). Still
  // validated here, before any credential is attached: https only (http only to loopback), no
  // userinfo, query or fragment; the variable name must look like a plain identifier.
  trustedBase(defaultUrl) {
    const raw = this.config.baseUrl ?? defaultUrl;
    let u;
    try { u = new URL(raw); } catch { throw new ProviderError('NOT_CONFIGURED', `${this.id}: invalid baseUrl`, { provider: this.id }); }
    const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname);
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback)) || u.username || u.password || u.search || u.hash) {
      throw new ProviderError('NOT_CONFIGURED', `${this.id}: baseUrl refused (https only, http only to loopback, no credentials, query or fragment in the URL)`, { provider: this.id });
    }
    return `${u.origin}${u.pathname}`.replace(/\/$/, '');
  }
  credentialEnv(defaultName) {
    const name = this.config.apiKeyEnv ?? defaultName;
    return /^[A-Z][A-Z0-9_]{0,63}$/.test(name) ? name : defaultName;
  }
  /** The API key: the environment variable, else the stored key (fetched now, at call time). */
  credential(defaultName) {
    const v = this.env[this.credentialEnv(defaultName)];
    if (v) return v;
    if (!this.secrets?.has(this.id)) return undefined;
    try { return this.secrets.value(this.id, `ai:${this.id}`); } catch (e) { throw new ProviderError('NOT_CONFIGURED', `${this.id}: the stored API key is unavailable (${e.message})`, { provider: this.id }); }
  }
  /** Whether a key is available, without reading a stored value. */
  hasCredential(defaultName) { return Boolean(this.env[this.credentialEnv(defaultName)]) || Boolean(this.secrets?.has(this.id)); }
  requireConfigured() { if (!this.isConfigured()) throw new ProviderError('NOT_CONFIGURED', `${this.id} is not configured`, { provider: this.id }); }
}
