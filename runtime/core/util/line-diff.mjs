// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Line difference between two texts (Myers, greedy), bounded in time and memory: past MAX_EDITS the
// part that differs is given as removed then added. Longer to read, never wrong.

const MAX_EDITS = 1000;

/**
 * The script that turns the lines `a` into the lines `b`: [{ op: ' ' | '-' | '+', a, b }], where a and
 * b are 0-based indexes (null on the side that does not have the line). Every line of both sides is
 * in it exactly once.
 */
export function diffLines(a, b, { maxEdits = MAX_EDITS } = {}) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let enda = a.length; let endb = b.length;
  while (enda > start && endb > start && a[enda - 1] === b[endb - 1]) { enda--; endb--; }
  const out = [];
  for (let i = 0; i < start; i++) out.push({ op: ' ', a: i, b: i });
  out.push(...middle(a, b, start, enda, endb, maxEdits));
  for (let i = enda, j = endb; i < a.length; i++, j++) out.push({ op: ' ', a: i, b: j });
  return out;
}

function middle(a, b, start, enda, endb, maxEdits) {
  const n = enda - start; const m = endb - start;
  const all = () => [
    ...Array.from({ length: n }, (_, i) => ({ op: '-', a: start + i, b: null })),
    ...Array.from({ length: m }, (_, j) => ({ op: '+', a: null, b: start + j })),
  ];
  if (!n || !m) return all();
  const max = Math.min(n + m, maxEdits);
  const v = new Int32Array(2 * max + 3); const mid = max + 1;
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(mid - d - 1, mid + d + 2)); // what step d reads: diagonals -d-1 to d+1
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) { x++; y++; }
      v[mid + k] = x;
      if (x >= n && y >= m) return back(trace, start, n, m);
    }
  }
  return all();
}

function back(trace, start, n, m) {
  const out = []; let x = n; let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d]; const at = (k) => v[k + d + 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const px = d === 0 ? 0 : down ? at(k + 1) : at(k - 1);
    const py = d === 0 ? 0 : px - (down ? k + 1 : k - 1);
    while (x > px && y > py) { x--; y--; out.push({ op: ' ', a: start + x, b: start + y }); }
    if (d === 0) break;
    if (down) { y--; out.push({ op: '+', a: null, b: start + y }); } else { x--; out.push({ op: '-', a: start + x, b: null }); }
  }
  return out.reverse();
}

/** The parts of a script to show: every change with `context` unchanged lines around it. */
export function hunksOf(script, context = 3) {
  const hunks = []; let cur = null; let last = -1;
  script.forEach((l, i) => {
    if (l.op === ' ') return;
    const from = Math.max(0, i - context);
    if (!cur || from > last + 1) { cur = { from, to: i }; hunks.push(cur); }
    cur.to = Math.min(script.length - 1, i + context);
    last = cur.to;
  });
  return hunks.map((h) => script.slice(h.from, h.to + 1));
}
