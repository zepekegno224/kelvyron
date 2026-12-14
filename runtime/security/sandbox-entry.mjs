// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Runs INSIDE the agent sandbox, before the provider CLI. The sandbox has its own network
// namespace (loopback only), so the CLI reaches its API through HTTPS_PROXY=http://127.0.0.1:<port>,
// which this process relays to the orchestrator's egress proxy socket (runtime/security/
// egress-proxy.mjs). The policy is enforced by that proxy, outside the sandbox: this relay grants
// nothing an agent could not already do by connecting to the socket itself.
//
// Usage: node sandbox-entry.mjs --proxy-socket PATH --port N -- COMMAND [ARGS...]
import { createServer, connect } from 'node:net';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 && i < sep ? argv[i + 1] : null; };
const socket = opt('--proxy-socket');
const port = Number(opt('--port'));
const [command, ...args] = argv.slice(sep + 1);
if (sep < 0 || !command) { process.stderr.write('sandbox-entry: missing command\n'); process.exit(126); }

async function relay() {
  if (!socket) return null;
  const server = createServer((c) => {
    const u = connect(socket);
    c.on('error', () => u.destroy()); u.on('error', () => c.destroy());
    c.pipe(u); u.pipe(c);
  });
  await new Promise((ok, ko) => { server.once('error', ko); server.listen(port, '127.0.0.1', ok); });
  return server;
}

try { await relay(); } catch (e) { process.stderr.write(`sandbox-entry: egress relay failed (${e.code ?? e.message}); refusing to start\n`); process.exit(126); }
const child = spawn(command, args, { stdio: 'inherit', env: process.env });
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { try { child.kill(s); } catch { /* gone */ } });
child.on('error', (e) => { process.stderr.write(`sandbox-entry: ${e.code ?? e.message}\n`); process.exit(127); });
child.on('exit', (code, sig) => process.exit(code ?? (sig ? 128 : 1)));
