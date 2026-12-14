#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// kelvyron-approverd: entry point of the approval daemon (separate approver identity, opt-in).
// Meant to run as the dedicated system user created by scripts/install-approver-identity.sh.
//   kelvyron-approverd init            create the private home and the Ed25519 key pair (idempotent)
//   kelvyron-approverd set-passphrase  set the human approver passphrase (read from /dev/tty)
//   kelvyron-approverd pubkey          print the public key (PEM)
//   kelvyron-approverd serve           listen on the Unix socket
// Options: --home DIR (default /var/lib/kelvyron-approver), --socket PATH
// (default /run/kelvyron-approver/approverd.sock), --socket-mode OCTAL (default 660),
// (an installation made before the rename keeps /var/lib/bootstrap-approver and its socket:
// without --home and --socket the installation present on this host is used),
// --rp-id ID and --origin URL[,URL] (web UI passkeys; default localhost and http://localhost:7878).
import { initApproverHome, setDaemonPassphrase, startApproverDaemon, MIN_PASSPHRASE, WEBAUTHN_DEFAULTS } from '../security/approverd.mjs';
import { readSync, writeSync } from 'node:fs';
import { isatty } from 'node:tty';
import { spawnSync } from 'node:child_process';
import { envValue } from '../core/util/env.mjs';
import { approverInstallation, APPROVER_NAMES } from '../security/approver-names.mjs';

// Reads a secret from standard input, which must be a terminal, with echo off. /dev/tty is not
// used: under "sudo -u kelvyron-approver" the daemon user cannot open the human's terminal device,
// but it inherits it as an already open standard input. Piped input is refused.
function readSecret(prompt) {
  if (!isatty(0)) throw new Error('set-passphrase needs an interactive terminal on standard input');
  writeSync(2, prompt);
  const off = spawnSync('stty', ['-echo'], { stdio: [0, 'ignore', 'ignore'] });
  const bytes = [];
  try {
    const b = Buffer.alloc(1);
    for (;;) { const n = readSync(0, b, 0, 1, null); if (n <= 0 || b[0] === 10 || b[0] === 13) break; bytes.push(b[0]); if (bytes.length > 4096) break; }
  } finally { if (off.status === 0) spawnSync('stty', ['echo'], { stdio: [0, 'ignore', 'ignore'] }); writeSync(2, '\n'); }
  return Buffer.from(bytes).toString('utf8');
}

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i > 0 && argv[i + 1] ? argv[i + 1] : def; };
const installed = approverInstallation();
const home = opt('home', envValue(process.env, 'APPROVER_HOME') || installed.home);
const socket = opt('socket', envValue(process.env, 'APPROVER_SOCKET') || installed.socket);
const log = (m) => process.stderr.write(`${APPROVER_NAMES.daemon}: ${m}\n`);

try {
  if (cmd === 'init') {
    const r = initApproverHome(home);
    process.stdout.write(`home ready: ${home}\npublic key: ${r.publicKeyFile}\n`);
  } else if (cmd === 'pubkey') {
    process.stdout.write(initApproverHome(home).publicKeyPem);
  } else if (cmd === 'set-passphrase') {
    const p1 = readSecret(`New approver passphrase (at least ${MIN_PASSPHRASE} characters): `);
    const p2 = readSecret('Repeat: ');
    if (p1 !== p2) throw new Error('the two entries differ; nothing was changed');
    setDaemonPassphrase(home, p1);
    process.stdout.write('approver passphrase set\n');
  } else if (cmd === 'serve') {
    process.umask(0o077);
    const webauthn = { rpId: opt('rp-id', WEBAUTHN_DEFAULTS.rpId), origins: opt('origin', WEBAUTHN_DEFAULTS.origins.join(',')).split(',').map((o) => o.trim()).filter(Boolean) };
    const d = await startApproverDaemon({ home, socket, socketMode: parseInt(opt('socket-mode', '660'), 8), log, webauthn });
    log(`listening on ${d.socket} (key ${d.keyId})`);
    const stop = () => { d.close().then(() => process.exit(0)); };
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
  } else {
    process.stderr.write('usage: kelvyron-approverd init|set-passphrase|pubkey|serve [--home DIR] [--socket PATH] [--socket-mode OCTAL] [--rp-id ID] [--origin URL[,URL]]\n');
    process.exit(2);
  }
} catch (e) { log(e.message); process.exit(1); }
