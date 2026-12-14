// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The command is named kelvyron; bootstrap, its former name, runs the same CLI. Every text the CLI
// prints names kelvyron, and the guard still recognizes both names.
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
  assert.match(h.out, /"bootstrap" is the same command under its former name/);
  assert.doesNotMatch(h.out, /(^|\s)bootstrap (init|status|plan|run|approval|serve)\b/, 'no usage line under the former name');
  const p = await run(['help', 'plan']);
  assert.match(p.out, /^kelvyron plan/);
  assert.match(p.out, /Usage: kelvyron plan/);
});

test('the guard recognizes the approval grant under both names, and read-only commands under both', () => {
  for (const name of ['kelvyron', 'bootstrap']) {
    assert.equal(classifyCommand(`${name} approval grant apr-1`).action, 'decision.approve', name);
    assert.equal(classifyCommand(`${name} status`).class, 'READ_ONLY', name);
  }
});
