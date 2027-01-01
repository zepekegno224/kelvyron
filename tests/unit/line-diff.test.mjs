// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, hunksOf } from '../../runtime/core/util/line-diff.mjs';

const text = (s, a, b) => s.map((l) => `${l.op}${l.op === '+' ? b[l.b] : a[l.a]}`);
/** Length of the longest common subsequence: the best a line comparison can keep. */
function lcs(a, b) {
  const d = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = a[i - 1] === b[j - 1] ? d[i - 1][j - 1] + 1 : Math.max(d[i - 1][j], d[i][j - 1]);
  return d[a.length][b.length];
}

test('line comparison: every line of both sides once, in order, and as few changes as possible', () => {
  assert.deepEqual(text(diffLines(['a', 'b', 'c'], ['a', 'x', 'c']), ['a', 'b', 'c'], ['a', 'x', 'c']), [' a', '-b', '+x', ' c']);
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (let t = 0; t < 3000; t++) {
    const side = () => Array.from({ length: rnd(14) }, () => 'abcd'[rnd(4)]);
    const a = side(); const b = side(); const bounded = t % 4 === 0;
    const s = diffLines(a, b, bounded ? { maxEdits: 3 } : {});
    assert.deepEqual(s.filter((l) => l.op !== '+').map((l) => l.a), a.map((_, i) => i));
    assert.deepEqual(s.filter((l) => l.op !== '-').map((l) => l.b), b.map((_, i) => i));
    const same = s.filter((l) => l.op === ' ');
    assert.ok(same.every((l) => a[l.a] === b[l.b]));
    if (!bounded) assert.equal(same.length, lcs(a, b), `${a} / ${b}`);
  }
});

test('line comparison: two large files without a line in common are compared at once', () => {
  const big = (k) => Array.from({ length: 20000 }, (_, i) => `${k}${i}`);
  const t0 = Date.now();
  assert.equal(diffLines(big('a'), big('b')).length, 40000);
  assert.ok(Date.now() - t0 < 3000);
});

test('parts to show: changes with the lines around them, joined when they touch', () => {
  const a = Array.from({ length: 40 }, (_, i) => `l${i}`);
  const change = (...at) => hunksOf(diffLines(a, a.map((l, i) => (at.includes(i) ? 'new' : l)))).map((h) => h.length);
  assert.deepEqual(change(), []);
  assert.deepEqual(change(10), [8]);
  assert.deepEqual(change(10, 17), [16], 'the lines around them touch');
  assert.deepEqual(change(10, 18), [8, 8]);
  assert.deepEqual(change(0, 39), [5, 5]);
});
