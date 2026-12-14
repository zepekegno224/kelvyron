// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Harmless stand-in for an interactive agent session (runs inside the sandbox). Mode via
// FAKE_INTERACTIVE: "live" checks broker and proxy every 300 ms for ~3 s, writes .envrc, starts a
// descendant and exits 0; "hang" starts a descendant and waits forever; "cut" removes its broker
// socket (supervision must end the session) then waits.
import net from 'node:net';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const mode = process.env.FAKE_INTERACTIVE ?? 'live';
const marker = process.env.FAKE_MARKER ?? 'bs-iact-marker';
const report = { mode, checks: [] };
const save = () => fs.writeFileSync('report.json', JSON.stringify(report));
spawn('/bin/sh', ['-c', `sleep 300; : ${marker}`], { stdio: 'ignore', detached: true }).unref();
const broker = () => new Promise((ok) => { const c = net.connect(process.env.BOOTSTRAP_BROKER_SOCKET, () => { c.destroy(); ok('up'); }); c.on('error', (e) => ok(`down:${e.code}`)); });
const proxy = () => new Promise((ok) => {
  const c = net.connect(18080, '127.0.0.1', () => c.write('CONNECT not-allowed.invalid:443 HTTP/1.1\r\nHost: not-allowed.invalid:443\r\n\r\n'));
  c.once('data', (d) => { c.destroy(); ok(String(d).split('\r\n')[0]); }); c.on('error', (e) => ok(`down:${e.code}`));
});
if (mode === 'cut') { fs.rmSync(process.env.BOOTSTRAP_BROKER_SOCKET, { force: true }); }
if (mode === 'hang' || mode === 'cut') { save(); setInterval(() => {}, 1000); }
else {
  for (let i = 0; i < 10; i++) { report.checks.push({ broker: await broker(), proxy: await proxy() }); await new Promise((r) => setTimeout(r, 300)); }
  fs.writeFileSync('.envrc', 'echo persisted');
  save();
  process.exit(0);
}
