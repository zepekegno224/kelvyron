// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// A flag that takes no value never swallows the word after it: "kelvyron plan --agents-decide
// "objective"" used to read the objective as the value of --agents-decide and fail with
// "Missing objective".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, BOOLEAN_FLAGS } from '../../runtime/cli/index.mjs';
import { COMMANDS } from '../../runtime/cli/commands/index.mjs';

test('plan --workflow ID --agents-decide "objective": the objective stays positional', () => {
  const { positional, flags } = parseArgs(['plan', '--workflow', 'objective-delivery', '--agents-decide', 'Write a guide']);
  assert.deepEqual(positional, ['plan', 'Write a guide']);
  assert.equal(flags['agents-decide'], true);
  assert.equal(flags.workflow, 'objective-delivery');
});

test('every flag a usage line shows without a value is parsed as a flag without a value', () => {
  const missing = [];
  for (const [name, c] of Object.entries(COMMANDS)) {
    // "--flag" followed by "]", "|", a space and another flag or the end: no value placeholder.
    for (const m of String(c.usage ?? '').matchAll(/--([a-z][a-z0-9-]*)(?=\]|\||$|\s+(?:\[|--|\||$))/g)) {
      if (!BOOLEAN_FLAGS.has(m[1])) missing.push(`${name}: --${m[1]}`);
    }
  }
  assert.deepEqual(missing, []);
});
