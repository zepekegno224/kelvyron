// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Web research adapter. Every outbound request is EXTERNAL (it sends the query or URL to a third
// party) and goes through the Execution Guard: approval per host, a grant derived from the autonomy
// mandate of a run for one host and one task of that run, or "research.web" pre-authorized in the
// GLOBAL security config. Private, loopback and link-local addresses are refused unless the
// global setting security.allowPrivateResearchHosts is true. Fetched pages become recorded sources
// marked as automatically retrieved, so findings can cite them but a human still reviews them.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { forbiddenAddress } from '../../security/egress-proxy.mjs';
import { createHash } from 'node:crypto';
import { KelvyronError } from '../../core/util/errors.mjs';
import { redact } from '../../security/secret-redaction.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const MAX_REDIRECTS = 3;
const TEXT_TYPES = /^(text\/html|text\/plain|application\/xhtml\+xml|application\/json)/i;

// One address policy for research and the egress proxy (audit C2-02): mapped, compatible, NAT64,
// 6to4, site-local, multicast and reserved ranges are all refused.
export function isPrivateAddress(ip) { return forbiddenAddress(ip); }

// Fetch over node:http(s) whose DNS lookup refuses private answers at connect time, so the address
// checked is the address connected to (no resolve-then-fetch rebinding).
function guardedLookup(allowPrivate) {
  return (hostname, opts, cb) => {
    dnsLookup(hostname, { ...opts, all: true }, (err, addrs) => {
      if (err) return cb(err);
      if (!allowPrivate && addrs.some((a) => forbiddenAddress(a.address))) return cb(Object.assign(new Error(`${hostname} resolves to a private or local address`), { code: 'EPRIVATE' }));
      if (opts?.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
  };
}
export function guardedFetch(allowPrivate = false) {
  return (url, { signal, headers } = {}) => new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    // A dedicated agent with no proxy (audit C41-04): NODE_USE_ENV_PROXY with HTTP(S)_PROXY makes the
    // default agent forward through a proxy, where the connect-time address check never runs.
    // Research always connects directly, to the address its lookup validated.
    const agent = new mod.Agent({ keepAlive: false, proxyEnv: {} });
    const req = mod.request(u, { method: 'GET', headers, signal, agent, lookup: guardedLookup(allowPrivate) }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(', ') : v);
      const status = res.statusCode;
      const body = status === 204 || status === 304 ? null : Readable.toWeb(res);
      if (!body) res.resume();
      resolve(new Response(body, { status, headers: h }));
    });
    req.on('error', reject);
    req.on('close', () => agent.destroy());
    req.end();
  });
}
// Page chrome is dropped (navigation, header, footer, side bars: seen live on nodejs.org, where the
// menu of every module became the excerpt), and the main content is kept when the page marks it.
export function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim();
  const main = [...html.matchAll(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => m[2]).sort((a, b) => b.length - a.length)[0];
  const body = main && main.length > 200 ? main : html;
  const text = body
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|p|div|li|h[1-6]|tr|section|article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
  return { title: decode(title).replace(/\s+/g, ' '), text: decode(text).replace(/[ \t\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim() };
}

// Picks the passage most relevant to the query terms; falls back to the start of the text. A window
// scores the terms it holds (each up to three times), weighted by how much of it is prose (lines of
// at least 60 characters): a menu or a table of contents names every term but says nothing.
export function selectExcerpt(text, query, size = 1200) {
  const terms = (query ?? '').toLowerCase().split(/\W+/).filter((t) => t.length > 2);
  if (!terms.length) return text.slice(0, size);
  const lower = text.toLowerCase();
  const prose = (win) => { const lines = win.split('\n'); const long = lines.filter((l) => l.trim().length >= 60).reduce((n, l) => n + l.length, 0); return long / Math.max(1, win.length); };
  let best = 0, bestScore = -1;
  for (let i = 0; i < lower.length; i += 200) {
    const win = lower.slice(i, i + size);
    const hits = terms.reduce((n, t) => n + Math.min(3, win.split(t).length - 1), 0);
    const score = hits * (0.1 + prose(win));
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return text.slice(best, best + size);
}

export class WebResearch {
  constructor({ config, env, guard, audit, sources, fetchImpl = null, secrets = null }) {
    this.config = config; this.env = env; this.guard = guard; this.audit = audit; this.sources = sources; this.secrets = secrets;
    this.cfg = config.research ?? {};
    this.allowPrivate = config.security?.allowPrivateResearchHosts === true;
    this.fetch = fetchImpl ?? guardedFetch(this.allowPrivate);
  }

  // The environment variable, else the key stored from the web UI, fetched now (at call time).
  braveKey() {
    const v = this.env[this.cfg.braveApiKeyEnv ?? 'BRAVE_API_KEY'];
    if (v) return v;
    return this.secrets?.has('brave') ? this.secrets.value('brave', 'research:brave') : undefined;
  }

  searchProvider() {
    const p = this.cfg.searchProvider ?? 'none';
    if (p === 'searxng' && this.cfg.searxngUrl) return { id: 'searxng', available: true, detail: `SearXNG at ${this.cfg.searxngUrl}` };
    if (p === 'brave') {
      const key = this.env[this.cfg.braveApiKeyEnv ?? 'BRAVE_API_KEY'] || this.secrets?.has('brave');
      return key ? { id: 'brave', available: true, detail: 'Brave Search API' } : { id: 'brave', available: false, detail: `Brave selected but ${this.cfg.braveApiKeyEnv ?? 'BRAVE_API_KEY'} is not set` };
    }
    return { id: 'none', available: false, detail: 'No search provider configured (research.searchProvider = searxng | brave). Direct URL fetch is still available.' };
  }

  capability() {
    const s = this.searchProvider();
    return { available: true, detail: `web fetch available (approval per host); search: ${s.detail}`, search: s };
  }

  async assertHostAllowed(url) {
    if (!['http:', 'https:'].includes(url.protocol)) throw new KelvyronError('VALIDATION', 'Only http and https URLs can be fetched');
    if (url.username || url.password) throw new KelvyronError('VALIDATION', 'URLs with credentials are refused');
    if (this.allowPrivate) return;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => { throw new KelvyronError('PROVIDER', `Cannot resolve ${host}`); });
    if (addrs.some((a) => isPrivateAddress(a.address))) throw new KelvyronError('UNAUTHORIZED', `Host ${host} resolves to a private or local address; refused (global setting security.allowPrivateResearchHosts)`);
  }

  // context ({ taskId }) lets a grant bound to that task count (web research covered by a run's mandate).
  authorize(host, actor, context = null) { return this.guard.authorize({ action: 'research.web', target: `host:${host}`, ...(context ? { context } : {}) }, actor); }

  async request(rawUrl, { actor, headers = {}, accept, context = null } = {}) {
    let url = new URL(rawUrl);
    const host = url.hostname;
    this.authorize(host, actor, context);
    for (let hop = 0; ; hop++) {
      await this.assertHostAllowed(url);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs ?? TIMEOUT_MS);
      let res;
      try {
        res = await this.fetch(url, { redirect: 'manual', signal: ctrl.signal, headers: { 'user-agent': 'bootstrap-research/2.1', accept: accept ?? 'text/html,text/plain;q=0.9,*/*;q=0.1', ...headers } });
      } catch (e) {
        clearTimeout(timer);
        throw new KelvyronError('PROVIDER', e.name === 'AbortError' ? `Request to ${host} timed out` : `Request to ${host} failed: ${e.message}`);
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        clearTimeout(timer);
        const next = new URL(res.headers.get('location'), url);
        if (next.hostname !== host) throw new KelvyronError('UNAUTHORIZED', `Redirect to another host (${next.hostname}) refused; fetch it explicitly to request its own approval`);
        if (hop >= MAX_REDIRECTS) throw new KelvyronError('PROVIDER', 'Too many redirects');
        url = next; continue;
      }
      try {
        if (!res.ok) throw new KelvyronError('PROVIDER', `${host} answered HTTP ${res.status}`);
        const type = res.headers.get('content-type') ?? '';
        if (!TEXT_TYPES.test(type)) throw new KelvyronError('VALIDATION', `Unsupported content type ${type || 'unknown'}; only text, HTML and JSON are read`);
        const reader = res.body.getReader(); const chunks = []; let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_BYTES) { await reader.cancel(); throw new KelvyronError('VALIDATION', `Response larger than ${MAX_BYTES} bytes`); }
          chunks.push(value);
        }
        return { url: url.href, status: res.status, type, body: Buffer.concat(chunks).toString('utf8') };
      } finally { clearTimeout(timer); }
    }
  }

  async search(query, { limit = 8, actor = 'human', context = null } = {}) {
    if (!query?.trim()) throw new KelvyronError('USAGE', 'A search query is required');
    const p = this.searchProvider();
    if (!p.available) throw new KelvyronError('PROVIDER', p.detail);
    let results;
    if (p.id === 'searxng') {
      const u = new URL('/search', this.cfg.searxngUrl); u.searchParams.set('q', query); u.searchParams.set('format', 'json');
      const r = await this.request(u.href, { actor, accept: 'application/json', context });
      results = (JSON.parse(r.body).results ?? []).map((x) => ({ title: x.title, url: x.url, snippet: x.content ?? '' }));
    } else {
      const u = new URL('https://api.search.brave.com/res/v1/web/search'); u.searchParams.set('q', query); u.searchParams.set('count', String(limit));
      const r = await this.request(u.href, { actor, context, accept: 'application/json', headers: { 'x-subscription-token': this.braveKey() } });
      results = (JSON.parse(r.body).web?.results ?? []).map((x) => ({ title: x.title, url: x.url, snippet: x.description ?? '' }));
    }
    results = results.filter((x) => x.url && /^https?:\/\//.test(x.url)).slice(0, limit).map((x) => ({ ...x, snippet: redact(htmlToText(x.snippet).text) }));
    this.audit?.record('research.web.search', { provider: p.id, query: redact(query), results: results.length }, actor);
    // Search results are leads, not sources: a page must be fetched before a finding can cite it.
    return { provider: p.id, query, results };
  }

  async fetchSource(rawUrl, { query, actor = 'human', context = null } = {}) {
    const r = await this.request(rawUrl, { actor, context });
    const parsed = /html|xhtml/i.test(r.type) ? htmlToText(r.body) : { title: '', text: r.body.trim() };
    if (!parsed.text) throw new KelvyronError('VALIDATION', `No readable text at ${r.url}`);
    const excerpt = selectExcerpt(parsed.text, query);
    const source = this.sources.add({
      title: parsed.title || new URL(r.url).hostname + new URL(r.url).pathname,
      url: r.url, excerpt, addedBy: `web-research:${actor}`,
      limitations: 'Retrieved automatically; content not reviewed by a human. Verify before treating as a VERIFIED_FACT.',
    });
    const contentSha256 = createHash('sha256').update(parsed.text).digest('hex');
    this.sources.state.update('sources', source.id, (s) => ({ ...s, contentSha256, retrieval: 'automatic', textChars: parsed.text.length }));
    this.audit?.record('research.web.fetched', { id: source.id, url: r.url, chars: parsed.text.length }, actor);
    return this.sources.get(source.id);
  }
}
