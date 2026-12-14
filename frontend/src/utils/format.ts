// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
const NOW = () => Date.now();

export function relativeTime(iso: string | null | undefined, now: number = NOW()): string {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 'unknown';
  const diff = Math.round((now - t) / 1000);
  const abs = Math.abs(diff);
  const unit = abs < 60 ? [abs, 's'] : abs < 3600 ? [Math.round(abs / 60), 'min'] : abs < 86400 ? [Math.round(abs / 3600), 'h'] : [Math.round(abs / 86400), 'd'];
  return diff >= 0 ? `${unit[0]} ${unit[1]} ago` : `in ${unit[0]} ${unit[1]}`;
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return 'not set';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown' : d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/**
 * Due date shown to a person. A calendar date (YYYY-MM-DD) is due at the end of that day (UTC). A
 * task already finished is never overdue. Returns null when there is no valid due date.
 */
export function dueInfo(dueAt: string | null | undefined, finished = false, now: number = NOW()): { label: string; title: string; overdue: boolean } | null {
  if (!dueAt) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(dueAt);
  const t = Date.parse(dateOnly ? `${dueAt}T23:59:59Z` : dueAt);
  if (Number.isNaN(t)) return null;
  const overdue = !finished && t < now;
  const title = dateOnly ? `${dueAt} (end of day, UTC)` : dateTime(dueAt);
  return { label: overdue ? `Overdue (${relativeTime(new Date(t).toISOString(), now)})` : `Due ${relativeTime(new Date(t).toISOString(), now)}`, title, overdue };
}

export const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;
export const humanize = (value: string) => value.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/** Case-insensitive match of a query against several fields. */
export function matches(query: string, ...fields: (string | null | undefined)[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => f?.toLowerCase().includes(q));
}
