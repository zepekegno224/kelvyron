// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import rootPackage from '../package.json';

// Edition and AGPL-3.0 section 13: the license comes from "license" in the root package.json
// (AGPL-3.0-or-later in the Community Edition, the commercial license in the private edition).
// People who use the Community Edition over a network are offered the source of the version they
// use: the link comes from "repository" in the root package.json; whoever runs a modified version
// sets it to where their modified source is published. https only.
function sourceUrl(pkg: { repository?: string | { url?: string } }): string {
  const raw = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url ?? '';
  const url = raw.replace(/^git\+/, '').replace(/\.git$/, '');
  try { return new URL(url).protocol === 'https:' ? url : ''; } catch { return ''; }
}

// Live mode: point the dev proxy at a running `kelvyron serve` with KELVYRON_API_TARGET.
// Reads accept the bearer token (KELVYRON_HOME/api/token). The proxy adds it from
// KELVYRON_API_TOKEN on the server side: the token never reaches the browser bundle or storage.
// The token is read-only: decisions and mission actions need a passkey sign-in on this page
// (open it at http://localhost:5173, the default allowed origin; passkeys refuse IP addresses).
// `kelvyron serve` also serves the built UI itself (npm run build), with no token in the browser.
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
// KELVYRON_<NAME> wins; BOOTSTRAP_<NAME>, the former name, is still read.
const setting = (name: string) => env[`KELVYRON_${name}`] || env[`BOOTSTRAP_${name}`];
const apiTarget = setting('API_TARGET');
const apiToken = setting('API_TOKEN')?.trim();

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The libraries go in their own files, apart from the application code: each stays under the
  // 500 kB warning, and an update of the application does not invalidate the cached libraries.
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 3 },
            { name: 'router', test: /node_modules[\\/](react-router|react-router-dom)[\\/]/, priority: 2 },
            { name: 'icons', test: /node_modules[\\/]lucide-react[\\/]/, priority: 2 },
            { name: 'vendor', test: /node_modules[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
  define: {
    __KELVYRON_SOURCE_URL__: JSON.stringify(sourceUrl(rootPackage as { repository?: string | { url?: string } })),
    __KELVYRON_LICENSE__: JSON.stringify(typeof (rootPackage as { license?: unknown }).license === 'string' ? (rootPackage as { license: string }).license : ''),
  },
  // The dev server listens on loopback only, and the token is added only to requests the browser
  // marks as coming from this page (Sec-Fetch-Site: same-origin). A request from another local
  // process without that header reaches the API without the token (audit A48-03). A local process
  // can still forge the header: do not run the dev server on a machine shared with other users.
  server: apiTarget ? {
    host: '127.0.0.1',
    proxy: { '/api': { target: apiTarget, changeOrigin: false, configure: (proxy) => {
      type ProxyReq = { removeHeader(name: string): void; setHeader(name: string, value: string): void };
      type InReq = { headers: Record<string, string | string[] | undefined> };
      (proxy as unknown as { on(event: 'proxyReq', fn: (proxyReq: ProxyReq, req: InReq) => void): void }).on('proxyReq', (proxyReq, req) => {
        proxyReq.removeHeader('authorization');
        if (apiToken && req.headers['sec-fetch-site'] === 'same-origin') proxyReq.setHeader('Authorization', `Bearer ${apiToken}`);
      });
    } } },
  } : undefined,
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    // Cycle 2.14 (audit A413-07): the rendering tests take 1 to 4 s each on a loaded machine, close to
    // the 5 s default. A wider per-test budget removes the timeouts; no assertion changes.
    testTimeout: 20_000,
  },
});
