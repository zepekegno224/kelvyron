// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Model Selection Engine. Ranks configured models by requirements (complexity, tools, structured
// output, context size, locality, cost policy, provider order and availability) and returns a
// primary model plus ordered fallbacks and escalation targets.
import { TIER_RANK } from './model-registry.mjs';

const NEED = { low: 1, medium: 2, high: 3 };

export function selectModels(entries, req = {}, prefs = {}) {
  const order = prefs.order ?? [];
  const candidates = entries.filter((m) => m.configured && m.availability !== 'NOT_LISTED'
    && (!req.needsTools || m.toolCalling === true)
    && (!req.needsStructured || m.structuredOutput)
    && (!req.minContext || m.contextWindow == null || m.contextWindow >= req.minContext)
    && (!req.localOnly || !m.remote)
    && (!req.provider || m.provider === req.provider)
    && (!m.testDouble || prefs.allowTestDouble));
  // Cost policy (providers.ai.costPolicy): cheapest aims one tier below what the task needs, best
  // one tier above, balanced at it. A result that fails validation still escalates to a higher tier.
  const policy = req.costPolicy ?? prefs.costPolicy ?? 'balanced';
  const need = Math.min(3, Math.max(1, (NEED[req.complexity] ?? NEED.medium) + (policy === 'cheapest' ? -1 : policy === 'best' ? 1 : 0)));
  const score = (m) => {
    const rank = TIER_RANK[m.tier] ?? 2;
    let s = 0;
    s -= Math.abs(rank - need) * 10;           // closest fit to required capability
    if (rank < need) s -= 15;                   // under-powered is worse than over-powered
    if (policy === 'best') s += rank;           // tie-break: the stronger model
    if (policy === 'cheapest') s -= rank;       // tie-break: the cheaper model
    if (m.availability === 'AVAILABLE') s += 5;
    if (req.preferLocal && !m.remote) s += 20;
    const oi = order.indexOf(m.provider);
    s -= (oi < 0 ? order.length : oi) * 2;
    if (prefs.preferredModel === m.id) s += 50;
    return s;
  };
  const ranked = candidates.map((m) => ({ ...m, score: score(m) })).sort((a, b) => b.score - a.score);
  const primary = ranked[0] ?? null;
  const escalation = ranked.filter((m) => primary && (TIER_RANK[m.tier] ?? 2) > (TIER_RANK[primary.tier] ?? 2)).sort((a, b) => (TIER_RANK[a.tier] ?? 2) - (TIER_RANK[b.tier] ?? 2));
  const fallbacks = ranked.slice(1).filter((m) => !escalation.includes(m));
  return { primary, fallbacks, escalation, considered: entries.length, eligible: ranked.length };
}
