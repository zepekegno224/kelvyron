// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { tr } from '../i18n';

const NOW = () => Date.now();

export function relativeTime(iso: string | null | undefined, now: number = NOW()): string {
  if (!iso) return tr('never');
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return tr('unknown');
  const diff = Math.round((now - t) / 1000);
  const abs = Math.abs(diff);
  // Short units, in the interface language: "5 min ago", "in 2 h" (French: "il y a 5 min", "dans 2 h").
  const past = diff >= 0;
  if (abs < 60) return past ? tr('{n} s ago', { n: abs }) : tr('in {n} s', { n: abs });
  if (abs < 3600) { const n = Math.round(abs / 60); return past ? tr('{n} min ago', { n }) : tr('in {n} min', { n }); }
  if (abs < 86400) { const n = Math.round(abs / 3600); return past ? tr('{n} h ago', { n }) : tr('in {n} h', { n }); }
  const n = Math.round(abs / 86400);
  return past ? tr('{n} d ago', { n }) : tr('in {n} d', { n });
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return tr('not set');
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? tr('unknown') : d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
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
  const title = dateOnly ? tr('{date} (end of day, UTC)', { date: dueAt }) : dateTime(dueAt);
  const time = relativeTime(new Date(t).toISOString(), now);
  return { label: overdue ? tr('Overdue ({time})', { time }) : tr('Due {time}', { time }), title, overdue };
}

export const percent = (ratio: number) => tr('{n}%', { n: Math.round(ratio * 100) });
export const humanize = (value: string) => value.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
/**
 * A status code as a lower-case word inside a sentence ("was rejected"): the code lower-cased in
 * English, its translated word (utils/status.ts STATUS_WORDS) in another language when there is one.
 */
export const statusWord = (code: string) => { const h = humanize(code); const t = tr(h); return t === h ? code.toLowerCase() : t.toLowerCase(); };

/** Case-insensitive match of a query against several fields. */
export function matches(query: string, ...fields: (string | null | undefined)[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => f?.toLowerCase().includes(q));
}
