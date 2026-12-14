// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Authority hierarchy. Lower number = higher authority. AI recommendations rank last and can never
// override a directive from a higher level.
export const AUTHORITY = Object.freeze({
  HUMAN_OWNER: 1, PROJECT_POLICY: 2, GOVERNANCE: 3, WORKFLOW: 4, AGENT_CONTRACT: 5, AI_RECOMMENDATION: 6,
});
const NAMES = Object.fromEntries(Object.entries(AUTHORITY).map(([k, v]) => [v, k]));
export const authorityName = (level) => NAMES[level] ?? 'UNKNOWN';

// Resolve competing directives on the same subject. Highest authority wins; ties keep the earliest.
export function resolveDirectives(directives) {
  const bySubject = new Map();
  for (const d of directives) {
    if (!(d.level in NAMES)) throw new Error(`Unknown authority level ${d.level}`);
    const cur = bySubject.get(d.subject);
    if (!cur || d.level < cur.level) bySubject.set(d.subject, d);
  }
  return Object.fromEntries([...bySubject].map(([k, d]) => [k, { value: d.value, source: authorityName(d.level) }]));
}

// Fields an AI recommendation may never set, whatever it claims.
const PROTECTED_FIELDS = ['approval', 'approved', 'authorization', 'priorityLocked', 'qualityGates', 'security', 'status'];
export function sanitizeAiRecommendation(rec) {
  const clean = { ...rec };
  const stripped = [];
  for (const f of PROTECTED_FIELDS) if (f in clean) { delete clean[f]; stripped.push(f); }
  return { recommendation: clean, stripped, authority: 'AI_RECOMMENDATION' };
}
