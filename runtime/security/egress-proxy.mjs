// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Controlled egress for sandboxed agents (audit finding V-02).
//
// The agent sandbox has its own network namespace: no route to the host, the LAN or the internet,
// and no access to host abstract Unix sockets (X11, D-Bus, ...). The provider CLI still needs its
// API, so the orchestrator serves this HTTP CONNECT proxy on a Unix socket inside the mission's
// private broker directory. Inside the sandbox, runtime/security/sandbox-entry.mjs relays
// 127.0.0.1:<port> to that socket and the CLI uses it through HTTPS_PROXY.
//
// Policy, enforced here, outside the sandbox:
//   - only CONNECT, only to port 443, only to host names on the mission's allowlist (exact names
//     or "*.suffix" entries); IP literals are refused;
//   - the name is resolved here and EVERY resolved address must be public: loopback, private,
//     link-local, CGNAT, multicast, unspecified, ULA and IPv4-mapped forms are refused, so an
//     allowed name cannot be pointed at a host or LAN service (DNS rebinding);
//   - the connection goes to the validated address, never re-resolved;
//   - plain HTTP requests, other ports and anything malformed are refused (403/400);
//   - TLS is end to end (the proxy never sees plaintext); an HTTP redirect to another host needs a
//     new CONNECT, which is validated again.
// If the proxy is not running, the sandbox has no network at all: failure is closed.
import { assertSocketPath } from '../core/util/fs.mjs';
import { createServer, connect, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { chmodSync } from 'node:fs';

// Destinations needed by each provider CLI. Kept minimal; extended only through the GLOBAL setting
// security.egress.allow.<providerId> (a project file cannot change it).
export const DEFAULT_EGRESS = Object.freeze({
  // platform.claude.com: the interactive Claude Code checks it when it starts and stops if it cannot
  // reach it (seen live with 2.1.345: "Unable to connect to Anthropic services", ERR_PROXY_TUNNEL);
  // managed missions (claude -p) only need the API host.
  'claude-code': ['api.anthropic.com', 'platform.claude.com'],
  codex: ['api.openai.com', 'chatgpt.com', 'auth.openai.com'],
});

export function egressAllowlist(providerId, config) {
  const extra = config?.security?.egress?.allow?.[providerId] ?? [];
  return [...new Set([...(DEFAULT_EGRESS[providerId] ?? []), ...extra].map((h) => String(h).toLowerCase().trim()).filter(Boolean))];
}

export function hostAllowed(host, allow) {
  const h = String(host).toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9.-]{1,253}$/.test(h) || isIP(h)) return false;
  return allow.some((a) => (a.startsWith('*.') ? h.endsWith(a.slice(1)) && h.length > a.length - 1 : h === a));
}

// True when an address must never be reached from a sandbox.
// Destination address policy (audit N-09). Allow-list, not deny-list: the address is parsed into
// bytes and only public unicast is accepted. IPv6: only global unicast 2000::/3, minus Teredo
// (2001::/32), ORCHID (2001:10::/28, 2001:20::/28), documentation (2001:db8::/32) and 6to4
// (2002::/16, which embeds an IPv4 address). Mapped, compatible, NAT64 and every other form are
// refused (NAT64 64:ff9b::/96 is outside 2000::/3). Zone identifiers are refused.
const V4_DENY = [[0, 8], [10 << 24, 8], [100 << 24 | 64 << 16, 10], [127 << 24, 8], [169 << 24 | 254 << 16, 16], [172 << 24 | 16 << 16, 12],
  [192 << 24, 24], [192 << 24 | 2 << 8, 24], [192 << 24 | 88 << 16 | 99 << 8, 24], [192 << 24 | 168 << 16, 16], [198 << 24 | 18 << 16, 15],
  [198 << 24 | 51 << 16 | 100 << 8, 24], [203 << 24 | 113 << 8, 24], [224 << 24, 4], [240 << 24, 4]].map(([n, len]) => [n >>> 0, len]);
function v4Int(ip) {
  const p = ip.split('.');
  if (p.length !== 4 || p.some((x) => !/^(0|[1-9][0-9]{0,2})$/.test(x) || Number(x) > 255)) return null;
  return p.reduce((acc, x) => ((acc << 8) | Number(x)) >>> 0, 0);
}
function v6Bytes(ip) {
  if (ip.includes('%')) return null;
  let s = ip.toLowerCase();
  const m = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (m) { const n = v4Int(m[2]); if (n === null) return null; s = `${m[1]}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`; }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parse = (h) => (h ? h.split(':') : []);
  const head = parse(halves[0]); const tail = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 2 && missing < 1) || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}
export function forbiddenAddress(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const n = v4Int(ip);
    if (n === null || n === 0xffffffff) return true;
    return V4_DENY.some(([net, len]) => (len === 0 ? true : ((n >>> (32 - len)) === (net >>> (32 - len)))));
  }
  if (v === 6) {
    const g = v6Bytes(ip);
    if (!g) return true;
    if ((g[0] & 0xe000) !== 0x2000) return true; // not global unicast 2000::/3
    if (g[0] === 0x2001 && g[1] === 0x0000) return true; // Teredo
    if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0010) return true; // ORCHID
    if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0020) return true; // ORCHIDv2
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
    if (g[0] === 0x2002) return true; // 6to4
    // IANA IPv6 special-purpose registry entries that are not globally reachable (C41-06):
    if (g[0] === 0x2001 && g[1] === 0x0002 && g[2] === 0x0000) return true; // benchmarking 2001:2::/48
    if (g[0] === 0x3fff && (g[1] & 0xf000) === 0) return true; // documentation 3fff::/20
    if (g[0] === 0x5f00) return true; // SRv6 SIDs 5f00::/16
    return false;
  }
  return true;
}

export async function startEgressProxy({ socket, allow, audit, missionId, resolve = lookup, connectTimeoutMs = 15000 }) {
  // unreachable: allowed destinations that could not be reached (no network), not refusals.
  const stats = { allowed: 0, denied: 0, unreachable: 0, hosts: new Set() };
  const deny = (sock, code, reason, host) => {
    stats.denied++;
    audit?.record('egress.denied', { missionId, host: String(host ?? '').slice(0, 120), reason }, 'orchestrator');
    try { sock.end(`HTTP/1.1 ${code} ${code === 403 ? 'Forbidden' : 'Bad Request'}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`); } catch { /* gone */ }
  };
  // 502, not 403: a client told "forbidden" blames its proxy credentials (seen live after a sleep
  // and after a change of Wi-Fi, when the name did not resolve).
  const unreachable = (sock, reason, host) => {
    stats.unreachable++;
    audit?.record('egress.unreachable', { missionId, host: String(host ?? '').slice(0, 120), reason }, 'orchestrator');
    try { sock.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); } catch { /* gone */ }
  };
  const open = new Set();
  const server = createServer((client) => {
    open.add(client); client.on('close', () => open.delete(client));
    let head = Buffer.alloc(0);
    client.setTimeout(30000, () => client.destroy());
    client.on('error', () => {});
    const onData = async (d) => {
      head = Buffer.concat([head, d]);
      if (head.length > 8192) { client.removeListener('data', onData); deny(client, 400, 'request head too large'); return; }
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      client.removeListener('data', onData);
      client.pause();
      const rest = head.subarray(end + 4);
      const m = /^CONNECT ([^\s:]+):(\d+) HTTP\/1\.[01]\r\n/.exec(head.subarray(0, end + 2).toString('latin1'));
      if (!m) { deny(client, 403, 'only CONNECT is allowed'); return; }
      const [, host, portStr] = m;
      if (Number(portStr) !== 443) { deny(client, 403, `port ${portStr} not allowed`, host); return; }
      if (!hostAllowed(host, allow)) { deny(client, 403, 'destination not on the allowlist', host); return; }
      let addrs;
      try { addrs = await resolve(host, { all: true, verbatim: true }); } catch { unreachable(client, 'name did not resolve', host); return; }
      if (!addrs.length || addrs.some((x) => forbiddenAddress(x.address))) { deny(client, 403, 'name resolves to a non-public address', host); return; }
      const upstream = connect({ host: addrs[0].address, port: 443 });
      const t = setTimeout(() => upstream.destroy(new Error('connect timeout')), connectTimeoutMs);
      upstream.on('connect', () => {
        clearTimeout(t);
        stats.allowed++; stats.hosts.add(host.toLowerCase());
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length) upstream.write(rest);
        client.pipe(upstream); upstream.pipe(client); client.resume();
      });
      let connected = false;
      upstream.on('connect', () => { connected = true; });
      upstream.on('error', (e) => { clearTimeout(t); if (!connected) unreachable(client, e.message === 'connect timeout' ? 'connect timeout' : String(e.code ?? 'connect failed'), host); else client.destroy(); });
      client.on('close', () => upstream.destroy());
      upstream.on('close', () => client.destroy());
    };
    client.on('data', onData);
  });
  assertSocketPath(socket);
  await new Promise((ok, ko) => { server.once('error', ko); server.listen(socket, ok); });
  chmodSync(socket, 0o600);
  return {
    socket, stats,
    close: () => new Promise((r) => {
      server.close(() => r());
      for (const c of open) c.destroy();
      audit?.record('egress.summary', { missionId, allowed: stats.allowed, denied: stats.denied, hosts: [...stats.hosts] }, 'orchestrator');
    }),
  };
}
