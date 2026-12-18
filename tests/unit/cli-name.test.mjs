// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The command is named kelvyron, and it is its only name: every text the CLI prints names it, and the
// guard recognizes it (and the CLI run directly with node).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../../runtime/cli/index.mjs';
import { classifyCommand } from '../../runtime/security/classification.mjs';

async function run(argv) {
  const out = []; const err = [];
  const code = await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s) }, { ...process.env });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('the CLI names itself kelvyron in its version, help and command help', async () => {
  const v = await run(['version']);
  assert.match(v.out, /^kelvyron \d+\.\d+\.\d+$/);
  const h = await run(['--help']);
  assert.match(h.out, /^Usage: kelvyron <command>/m);
  assert.doesNotMatch(h.out, /same command|former name|alias/i, 'no other name');
  const p = await run(['help', 'plan']);
  assert.match(p.out, /^kelvyron plan/);
  assert.match(p.out, /Usage: kelvyron plan/);
});

test('the guard recognizes the approval grant and read-only commands of the CLI', () => {
  for (const cli of ['kelvyron', 'node runtime/cli/index.mjs']) assert.equal(classifyCommand(`${cli} approval grant apr-1`).action, 'decision.approve', cli);
  assert.equal(classifyCommand('kelvyron status').class, 'READ_ONLY');
  // Another program with the same subcommands is not the CLI: never read-only by its name.
  assert.notEqual(classifyCommand('othercli status').class, 'READ_ONLY');
});
