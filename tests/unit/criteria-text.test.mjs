// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// A criterion an agent reports is matched with the task's criterion up to typography only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criterionKey, reportedFor } from '../../runtime/core/validation/criteria-text.mjs';
import { ValidationEngine } from '../../runtime/core/validation/validation-engine.mjs';

test('typography is ignored, words are not', () => {
  assert.equal(criterionKey('L’absence de dépendance.'), criterionKey("l'absence de dépendance"));
  assert.equal(criterionKey('“node --test” passe – vite'), criterionKey('"node --test" passe - vite'));
  assert.equal(criterionKey('a  b\n c'), criterionKey('a b c'));
  assert.notEqual(criterionKey('Les tests passent'), criterionKey('Les tests ne passent pas'));
});

test('the reported entry: same text first, else the same position unless it is another criterion', () => {
  const crit = ['A first', 'B second'];
  assert.equal(reportedFor([{ criterion: 'b second.' }, { criterion: 'A FIRST' }], crit, 0).criterion, 'A FIRST');
  assert.equal(reportedFor([{ criterion: 'rephrased 1' }, { criterion: 'rephrased 2' }], crit, 1).criterion, 'rephrased 2');
  assert.equal(reportedFor([{ criterion: 'B second' }, { criterion: 'other' }], crit, 0), undefined, 'the entry at its position is another criterion');
  assert.equal(reportedFor([{ criterion: 'other' }], crit, 0).criterion, 'other', 'the acceptance check reads by position whatever the count');
  assert.equal(reportedFor([{ criterion: 'other' }], crit, 0, { sameCount: true }), undefined, 'a review: not as many entries, no position');
  assert.equal(reportedFor(null, crit, 0), undefined);
});

test('a numbered entry is matched by its number, only when asked, and never against another criterion', () => {
  const crit = ['A first', 'B second'];
  const reported = [{ n: 2, criterion: 'reworded B' }, { n: 1, criterion: 'reworded A' }, { criterion: 'something else' }];
  const opts = { sameCount: true, numbered: true };
  assert.equal(reportedFor(reported, crit, 0, opts).criterion, 'reworded A', 'more entries than criteria: the number decides');
  assert.equal(reportedFor(reported, crit, 1, opts).criterion, 'reworded B');
  assert.equal(reportedFor(reported, crit, 0, { sameCount: true }), undefined, 'numbers are read only for the list the agent was given');
  assert.equal(reportedFor([{ n: 1, criterion: 'B second' }, {}, {}], crit, 0, opts), undefined, 'the text of another criterion wins over a wrong number');
  assert.equal(reportedFor([{ n: 1, criterion: 'x' }, { n: 1, criterion: 'y' }, {}], crit, 0, opts), undefined, 'two entries with the same number: neither');
});

test('the acceptance check reads a criterion reported with other typography', async () => {
  const v = new ValidationEngine();
  const crit = ["L'absence de dépendance est vérifiée", "Une conclusion dit s'il reste des points bloquants"];
  const out = { criteria: crit.map((c) => ({ criterion: c.replace(/'/g, '\u2019'), met: true, evidence: 'checked' })).reverse() };
  assert.equal((await v.run('t', [{ method: 'acceptance', criteria: crit }], out)).status, 'PASS');
  const unmet = { criteria: [{ criterion: crit[1], met: true, evidence: 'ok' }, { criterion: crit[0].replace("'", '\u2019'), met: false, evidence: 'a dependency remains' }] };
  const r = await v.run('t', [{ method: 'acceptance', criteria: crit }], unmet);
  assert.equal(r.status, 'FAIL');
  assert.deepEqual(r.results[0].evidence.unmet, [crit[0]]);
});

test('the acceptance check leaves a criterion that could not be checked undecided, never passed', async () => {
  const v = new ValidationEngine();
  const crit = ['It reads', 'The server answers'];
  const out = { criteria: [{ criterion: crit[0], met: true, evidence: 'checked' }, { criterion: crit[1], met: null, evidence: 'read-only: no server' }] };
  const r = await v.run('t', [{ method: 'acceptance', criteria: crit }], out);
  assert.equal(r.status, 'UNKNOWN');
  assert.deepEqual(r.results[0].evidence.notChecked, [crit[1]]);
  assert.deepEqual(r.results[0].evidence.unmet, []);
  out.criteria[0].met = false;
  assert.equal((await v.run('t', [{ method: 'acceptance', criteria: crit }], out)).status, 'FAIL', 'an unmet criterion still fails');
});
