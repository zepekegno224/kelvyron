// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// HTTP client for the web write side tests (cycle 2.15): a cookie jar, the browser headers a page on
// the allowed origin would send (Origin, Sec-Fetch-Site, X-Bootstrap-Intent, X-CSRF-Token), and an
// SSE reader. Every header can be removed or overridden per call to test refusals.
import { request } from 'node:http';

export class WebClient {
  constructor({ port, origin = 'http://localhost:7878', token = null } = {}) {
    this.port = port; this.origin = origin; this.token = token; this.jar = new Map(); this.csrf = null;
  }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) {
    for (const c of [res.headers['set-cookie'] ?? []].flat()) {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim(); const v = pair.slice(i + 1).trim();
      if (/Max-Age=0/.test(c) || v === '') this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  call(path, { method = 'GET', body, headers = {}, intent, csrf = true, browser = true, token = this.token, raw } = {}) {
    const h = {};
    if (token) h.Authorization = `Bearer ${token}`;
    if (this.jar.size) h.Cookie = this.cookieHeader();
    if (browser && method !== 'GET') { h.Origin = this.origin; h['Sec-Fetch-Site'] = 'same-origin'; }
    if (intent) h['X-Bootstrap-Intent'] = intent;
    if (csrf && this.csrf && method !== 'GET') h['X-CSRF-Token'] = this.csrf;
    const payload = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined;
    if (payload !== undefined) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    for (const [k, v] of Object.entries(headers)) { if (v === null) { for (const hk of Object.keys(h)) if (hk.toLowerCase() === k.toLowerCase()) delete h[hk]; } else h[k] = v; }
    return new Promise((ok, ko) => {
      const req = request({ host: '127.0.0.1', port: this.port, path, method, headers: h, timeout: 30000 }, (res) => {
        let data = ''; res.on('data', (c) => { data += c; });
        res.on('end', () => {
          this.absorb(res);
          let json = null; try { json = JSON.parse(data); } catch { /* not json */ }
          if (json?.session?.csrfToken) this.csrf = json.session.csrfToken;
          ok({ status: res.statusCode, headers: res.headers, text: data, json });
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', ko);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }
  post(path, body, intent, opts = {}) { return this.call(path, { method: 'POST', body, intent, ...opts }); }

  /** Opens an SSE stream; returns { status, headers, events, waitFor(pred, ms), close() }. */
  stream(path, { token = this.token, cookies = true } = {}) {
    const h = { Accept: 'text/event-stream' };
    if (token) h.Authorization = `Bearer ${token}`;
    if (cookies && this.jar.size) h.Cookie = this.cookieHeader();
    return new Promise((ok, ko) => {
      const req = request({ host: '127.0.0.1', port: this.port, path, method: 'GET', headers: h }, (res) => {
        const events = []; let buf = ''; let text = ''; const waiters = [];
        res.setEncoding('utf8');
        res.on('data', (c) => {
          text += c; buf += c;
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
            if (data) { try { events.push(JSON.parse(data)); } catch { /* ignored */ } }
          }
          for (const w of [...waiters]) { const hit = events.find(w.pred); if (hit) { waiters.splice(waiters.indexOf(w), 1); w.ok(hit); } }
        });
        const ended = new Promise((r) => res.on('close', r));
        ok({
          status: res.statusCode, headers: res.headers, events, get text() { return text; }, ended,
          waitFor(pred, ms = 5000) {
            const hit = events.find(pred); if (hit) return Promise.resolve(hit);
            return new Promise((resolve, reject) => { const w = { pred, ok: resolve }; waiters.push(w); setTimeout(() => reject(new Error(`no matching event in ${ms} ms; got ${JSON.stringify(events.map((e) => e.type))}`)), ms).unref(); });
          },
          close() { req.destroy(); },
        });
      });
      req.on('error', ko);
      req.end();
    });
  }
}
