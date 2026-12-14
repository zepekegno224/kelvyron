// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Adaptive parallelism. Decides which ready tasks may run together and how they are isolated.
// Rules: never exceed maxConcurrency (default 5, an upper bound not a target); tasks that touch the
// same files, or that both write to the working tree without declared files, never run concurrently
// unless each one is isolated in its own worktree; per-provider limits are respected.
export function writesWorkingTree(task) {
  return ['implementation', 'code-change', 'test-fix', 'refactor'].includes(task.type) || task.executionPolicy?.class === 'LOCAL_WRITE' && task.files?.length > 0;
}

export function conflicts(a, b) {
  const isoA = a.executionPolicy?.isolation === 'worktree';
  const isoB = b.executionPolicy?.isolation === 'worktree';
  if (isoA && isoB) return null;
  const fa = new Set(a.files ?? []);
  const shared = (b.files ?? []).filter((f) => fa.has(f));
  if (shared.length) return { reason: 'shared files', files: shared };
  if (writesWorkingTree(a) && writesWorkingTree(b) && (!a.files?.length || !b.files?.length)) return { reason: 'both modify the working tree without declared files' };
  return null;
}

export function planBatch(ready, running = [], { maxConcurrency = 5, providerLimits = {}, providerOf = () => null } = {}) {
  const selected = [];
  const deferred = [];
  const active = [...running];
  const perProvider = {};
  // providerOf may return one key or several (for example a global "agent" pool and "agent:codex").
  const keysOf = (t) => [providerOf(t)].flat().filter(Boolean);
  for (const t of active) for (const p of keysOf(t)) perProvider[p] = (perProvider[p] ?? 0) + 1;
  for (const t of ready) {
    if (active.length >= maxConcurrency) { deferred.push({ id: t.id, reason: 'concurrency limit' }); continue; }
    const keys = keysOf(t);
    const full = keys.find((p) => providerLimits[p] != null && (perProvider[p] ?? 0) >= providerLimits[p]);
    if (full) { deferred.push({ id: t.id, reason: `provider ${full} limit` }); continue; }
    const clash = active.map((r) => ({ r, c: conflicts(t, r) })).find((x) => x.c);
    if (clash) { deferred.push({ id: t.id, reason: `conflicts with ${clash.r.id}: ${clash.c.reason}` }); continue; }
    selected.push(t); active.push(t);
    for (const p of keys) perProvider[p] = (perProvider[p] ?? 0) + 1;
  }
  return { selected, deferred, mode: selected.length > 1 ? 'parallel' : 'sequential' };
}

// Bounded worker pool that runs async jobs with a concurrency limit and supports cancellation.
export async function runPool(items, worker, { concurrency = 1, signal } = {}) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      if (signal?.aborted) return;
      const i = next++;
      try { results[i] = { status: 'fulfilled', value: await worker(items[i], i) }; } catch (e) { results[i] = { status: 'rejected', reason: e }; }
    }
  });
  await Promise.all(workers);
  return results;
}
