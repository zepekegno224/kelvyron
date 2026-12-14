// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Configurable task prioritization. Factors are 0-5 scales; weights are configurable. A priority
// locked by a human (priority.locked) is never recomputed and cannot be changed by AI input.
export const DEFAULT_WEIGHTS = Object.freeze({ businessImpact: 3, technicalImportance: 2, urgency: 3, risk: 2, effort: 1, criticalPath: 2, resourceAvailability: 1 });
const clamp = (v) => Math.max(0, Math.min(5, Number(v ?? 2.5)));

export function scorePriority(factors = {}, { weights = DEFAULT_WEIGHTS, dependents = 0 } = {}) {
  const f = {
    businessImpact: clamp(factors.businessImpact), technicalImportance: clamp(factors.technicalImportance),
    urgency: clamp(factors.urgency), risk: clamp(factors.risk), effort: 5 - clamp(factors.effort),
    criticalPath: clamp(Math.min(5, dependents)), resourceAvailability: clamp(factors.resourceAvailability),
  };
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  const score = Object.entries(weights).reduce((s, [k, w]) => s + f[k] * w, 0) / total;
  return Math.round(score * 100) / 100;
}

export function applyPriorityChange(task, { factors, score, authority }) {
  if (task.priority.locked && authority !== 'HUMAN_OWNER') {
    return { changed: false, reason: 'priority is locked by the human owner' };
  }
  const next = { ...task.priority };
  if (factors) next.factors = { ...next.factors, ...factors };
  next.score = score ?? scorePriority(next.factors);
  if (authority === 'HUMAN_OWNER') next.locked = true;
  return { changed: true, priority: next };
}
