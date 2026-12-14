// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Child helper for approverRequestSync: reads { socket, msg, timeoutMs } on stdin, prints the reply.
import { approverRequest } from './approver-client.mjs';

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; if (input.length > 64 * 1024) process.exit(3); });
process.stdin.on('end', async () => {
  let req; try { req = JSON.parse(input); } catch { process.stdout.write(JSON.stringify({ ok: false, error: 'invalid call' })); return; }
  const r = await approverRequest(String(req.socket), req.msg ?? {}, { timeoutMs: Number(req.timeoutMs) || 8000 });
  process.stdout.write(JSON.stringify(r));
});
