// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Resource and cost management: usage ledger, per-task and per-provider reports, budgets and
// in-process concurrency limits. Cost is only estimated when the provider reported token usage AND
// pricing is known (user-configured). Budgets are enforced by Bootstrap refusing new calls; this is a
// soft limit and does not cap spending performed outside Bootstrap or already in flight.
import { newId, now } from '../util/ids.mjs';
import { BootstrapError } from '../util/errors.mjs';

export class Semaphore {
  constructor(n) { this.n = n; this.active = 0; this.queue = []; }
  async acquire() {
    if (this.active < this.n) { this.active++; return () => this.release(); }
    await new Promise((r) => this.queue.push(r));
    this.active++;
    return () => this.release();
  }
  release() { this.active--; this.queue.shift()?.(); }
}

export class ResourceManager {
  constructor({ state, config, audit }) {
    this.state = state; this.config = config; this.audit = audit; this.limits = new Map();
  }
  limiter(key, n) {
    if (!this.limits.has(key)) this.limits.set(key, new Semaphore(n));
    return this.limits.get(key);
  }

  estimateCost(usage, pricing) {
    if (!usage?.reported || usage.inputTokens == null || usage.outputTokens == null) return { usd: null, basis: 'usage not reported by provider' };
    if (!pricing) return { usd: null, basis: 'pricing unknown (configure providers.ai.<id>.models[].pricing)' };
    const usd = (usage.inputTokens * pricing.inputPerMTokUsd + usage.outputTokens * pricing.outputPerMTokUsd) / 1e6;
    return { usd: Math.round(usd * 1e6) / 1e6, basis: 'estimate from reported tokens and configured pricing' };
  }

  record({ provider, model, taskId, missionId, purpose, usage, pricing, durationMs, outcome, kind = 'ai' }) {
    const cost = this.estimateCost(usage, pricing);
    // Cache tokens and a cost reported by the provider itself are kept as reported (null when not
    // reported; never derived). Recorded since cycle 2.15, with the mission id of agent runs.
    const num = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
    const entry = { id: newId('use'), at: now(), kind, provider, model, taskId: taskId ?? null, missionId: missionId ?? null, purpose: purpose ?? null, durationMs, outcome,
      inputTokens: usage?.inputTokens ?? null, outputTokens: usage?.outputTokens ?? null,
      cacheReadTokens: usage?.reported ? num(usage.cacheReadTokens ?? usage.cachedInputTokens) : null, cacheWriteTokens: usage?.reported ? num(usage.cacheWriteTokens) : null,
      reportedCostUsd: usage?.reported ? num(usage.costUsdReportedByProvider) : null,
      usageReported: Boolean(usage?.reported), estimatedCostUsd: cost.usd, costBasis: cost.basis };
    this.state.put('usage', entry);
    return entry;
  }

  summary(filter = () => true) {
    const rows = this.state.list('usage', filter);
    const agg = (key) => rows.reduce((acc, r) => {
      const k = r[key] ?? 'none';
      const a = acc[k] ??= { calls: 0, failures: 0, inputTokens: 0, outputTokens: 0, unreportedCalls: 0, estimatedCostUsd: 0, uncostedCalls: 0, reportedCostUsd: 0, reportedCostCalls: 0 };
      a.calls++; if (r.outcome !== 'success') a.failures++;
      if (r.usageReported) { a.inputTokens += r.inputTokens ?? 0; a.outputTokens += r.outputTokens ?? 0; } else a.unreportedCalls++;
      if (r.estimatedCostUsd != null) a.estimatedCostUsd += r.estimatedCostUsd; else a.uncostedCalls++;
      if (Number.isFinite(r.reportedCostUsd)) { a.reportedCostUsd = Math.round((a.reportedCostUsd + r.reportedCostUsd) * 1e6) / 1e6; a.reportedCostCalls++; }
      return acc;
    }, {});
    const known = rows.filter((r) => r.estimatedCostUsd != null).reduce((s, r) => s + r.estimatedCostUsd, 0);
    return { calls: rows.length, byProvider: agg('provider'), byTask: agg('taskId'), byModel: agg('model'),
      estimatedCostUsd: Math.round(known * 1e6) / 1e6, uncostedCalls: rows.filter((r) => r.estimatedCostUsd == null).length,
      // The cost a provider reported itself (Claude Code does; on a subscription it is an estimate by
      // the provider, not a charge), kept apart from Bootstrap's own estimate (cycle 2.17).
      reportedCostUsd: Math.round(rows.reduce((s, r) => s + (Number.isFinite(r.reportedCostUsd) ? r.reportedCostUsd : 0), 0) * 1e6) / 1e6,
      reportedCostCalls: rows.filter((r) => Number.isFinite(r.reportedCostUsd)).length,
      note: 'estimatedCostUsd is computed by Bootstrap only from reported tokens and configured pricing; reportedCostUsd is what providers reported themselves.' };
  }

  checkBudget() {
    const budget = this.config.resources?.budgetUsd;
    if (budget == null) return { ok: true, enforced: false };
    const spent = this.summary().estimatedCostUsd;
    if (spent >= budget) {
      this.audit?.record('resource.budget.exceeded', { budget, spent });
      throw new BootstrapError('UNAUTHORIZED', `Configured budget of $${budget} reached (estimated $${spent}); new provider calls are refused`, { soft: true });
    }
    return { ok: true, enforced: 'soft', budget, spent };
  }
}
