// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Idempotency keys for retryable operations. A completed operation is never repeated; an operation
// interrupted mid-flight becomes UNCERTAIN, and UNCERTAIN external operations are not retried
// automatically: they require verification by a human.
import { now } from '../util/ids.mjs';
import { BootstrapError } from '../util/errors.mjs';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export class IdempotencyStore {
  constructor({ state, audit }) { this.state = state; this.audit = audit; }
  get(key) { return this.state.get('operations', key); }

  async runOnce(key, { operation, target, external = false, verify }, fn) {
    const begin = this.state.transact(['operations'], (s) => {
      const cur = s.operations[key];
      if (cur?.status === 'SUCCEEDED') return { replay: cur };
      if (cur?.status === 'STARTED' && alive(cur.pid) && cur.pid !== process.pid) throw new BootstrapError('CONFLICT', `Operation ${key} is already in progress (pid ${cur.pid})`);
      if (cur && (cur.status === 'UNCERTAIN' || (cur.status === 'STARTED' && !alive(cur.pid))) && external) {
        s.operations[key] = { ...cur, status: 'UNCERTAIN', updatedAt: now() };
        return { uncertain: s.operations[key] };
      }
      s.operations[key] = { id: key, operation, target: target ?? null, external, status: 'STARTED', pid: process.pid, startedAt: now(), updatedAt: now(), attempts: (cur?.attempts ?? 0) + 1, result: null };
      return { start: true };
    });
    if (begin.replay) { this.audit?.record('idempotency.replayed', { key, operation }); return { ...begin.replay.result, replayed: true }; }
    if (begin.uncertain) {
      const verified = verify ? await verify() : null;
      if (verified?.completed) { this.state.update('operations', key, (o) => ({ ...o, status: 'SUCCEEDED', result: verified.result ?? null, verifiedAt: now() })); return { ...verified.result, replayed: true }; }
      throw new BootstrapError('CONFLICT', `External operation ${operation} (${key}) may already have run; refusing to repeat it without human verification`, { key, status: 'UNCERTAIN' });
    }
    try {
      const result = await fn();
      this.state.update('operations', key, (o) => ({ ...o, status: 'SUCCEEDED', result: result ?? null, updatedAt: now() }));
      return result;
    } catch (e) {
      this.state.update('operations', key, (o) => ({ ...o, status: external ? 'UNCERTAIN' : 'FAILED', error: e.message, updatedAt: now() }));
      throw e;
    }
  }

  resolveUncertain(key, { completed, by }) {
    return this.state.update('operations', key, (o) => ({ ...o, status: completed ? 'SUCCEEDED' : 'FAILED', resolvedBy: by, updatedAt: now() }));
  }
}
