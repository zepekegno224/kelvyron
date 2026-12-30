// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The commands KELVYRON runs before a code review (runtime/core/validation/quality-gates.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewTestCommands } from '../../runtime/core/validation/quality-gates.mjs';

const profile = { stack: { testCommands: [{ name: 'npm test' }] } };

test('review tests: declared commands of the review and of the reviewed tasks, without duplicates', () => {
  const review = { acceptanceCriteria: ['The code is readable', '`node --test` passes'] };
  const impl = { validation: { testCommand: 'node --test' }, acceptanceCriteria: ['`npm run lint` succeeds', 'src/a.js exists'] };
  assert.deepEqual(reviewTestCommands(review, [impl], profile), ['node --test', 'npm run lint']);
});

test('review tests: the detected test commands only when none is declared, and at most three', () => {
  assert.deepEqual(reviewTestCommands({ acceptanceCriteria: ['It works'] }, [], profile), ['npm test']);
  assert.deepEqual(reviewTestCommands({ acceptanceCriteria: [] }, [], null), []);
  const many = { acceptanceCriteria: ['`a` passes', '`b` passes', '`c` passes', '`d` passes'] };
  assert.deepEqual(reviewTestCommands(many, [], profile), ['a', 'b', 'c']);
  assert.deepEqual(reviewTestCommands({ validation: { testCommand: '   ' } }, [{ validation: { testCommand: 'x'.repeat(501) } }], null), []);
});

test('review tests: the detected type check is added to the declared or detected tests, within the limit', () => {
  const typed = { stack: { ...profile.stack, typecheckCommands: [{ name: 'npm run typecheck' }] } };
  assert.deepEqual(reviewTestCommands({ acceptanceCriteria: ['It works'] }, [], typed), ['npm test', 'npm run typecheck']);
  assert.deepEqual(reviewTestCommands({ acceptanceCriteria: ['`node --test` passes'] }, [], typed), ['node --test', 'npm run typecheck']);
  assert.deepEqual(reviewTestCommands({ acceptanceCriteria: ['`npm run typecheck` passes'] }, [], typed), ['npm run typecheck']);
  assert.deepEqual(reviewTestCommands({ acceptanceCriteria: ['`a` passes', '`b` passes', '`c` passes'] }, [], typed), ['a', 'b', 'c']);
});
