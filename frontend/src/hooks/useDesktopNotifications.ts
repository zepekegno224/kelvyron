// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useRef } from 'react';
import type { AttentionSummary, Project } from '../types/domain';
import { WORK_KIND_LABEL } from '../utils/attention';
import { visibleText } from '../utils/visible';
import { tr } from '../i18n';

/** Browser preference (no credential): "on" when the person turned desktop notifications on. */
export const NOTIFICATIONS_KEY = 'bootstrap.notifications';

export const notificationsSupported = (): boolean => typeof window !== 'undefined' && 'Notification' in window;
export function notificationsWanted(): boolean { try { return window.localStorage.getItem(NOTIFICATIONS_KEY) === 'on'; } catch { return false; } }
export function setNotificationsWanted(on: boolean): void {
  try { if (on) window.localStorage.setItem(NOTIFICATIONS_KEY, 'on'); else window.localStorage.removeItem(NOTIFICATIONS_KEY); } catch { /* storage refused */ }
}

interface Note { key: string; title: string; body: string }

/** What a notification would announce: approvals waiting and other work that needs a person. */
export function attentionNotes(summary: AttentionSummary): Note[] {
  return [
    ...summary.pendingApprovals.filter((a) => a.status === 'PENDING').map((a) => ({ key: `apr:${a.id}`, title: tr('Approval waiting for you'), body: tr('{action} on {target}', { action: a.action, target: a.target }) })),
    ...(summary.work ?? []).filter((w) => w.needsYou).map((w) => ({ key: `${w.kind}:${w.taskId ?? w.runId ?? w.reason}`, title: tr(WORK_KIND_LABEL[w.kind]), body: `${w.title ? `${w.title}: ` : ''}${w.reason}` })),
  ];
}

/**
 * Shows a desktop notification for each new item waiting for a person, while the interface is open,
 * when the person turned them on (Settings) and the browser allowed them. Items present when the page
 * loads are not announced; at most three notifications per update.
 */
export function useDesktopNotifications(summary: AttentionSummary | undefined): void {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!summary) return;
    const notes = attentionNotes(summary);
    if (seen.current === null) { seen.current = new Set(notes.map((n) => n.key)); return; }
    const known = seen.current;
    const fresh = notes.filter((n) => !known.has(n.key));
    for (const n of notes) known.add(n.key);
    if (!fresh.length || !canNotify()) return;
    for (const n of fresh.slice(0, 3)) {
      try { new Notification(`KELVYRON: ${n.title}`, { body: visibleText(n.body).slice(0, 200), tag: n.key }); } catch { /* refused by the browser */ }
    }
  }, [summary]);
}

const canNotify = () => notificationsSupported() && Notification.permission === 'granted' && notificationsWanted();

/**
 * Workspaces: a desktop notification when more waits for a person in a project not shown here (the
 * pages of one project only announce their own), with the same opt-in. Counts present when the page
 * loads are not announced; one notification per project (the browser replaces an older one).
 */
export function useProjectNotifications(projects: Project[] | undefined): void {
  const seen = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    if (!projects) return;
    const others = projects.filter((p) => !p.current && p.waiting !== null);
    const counts = new Map(others.map((p) => [p.id, p.waiting ?? 0]));
    const before = seen.current;
    seen.current = counts;
    if (before === null || !canNotify()) return;
    for (const p of others.filter((x) => (x.waiting ?? 0) > (before.get(x.id) ?? 0)).slice(0, 3)) {
      try { new Notification(`KELVYRON: ${visibleText(p.name).slice(0, 80)}`, { body: tr('{n} waiting for you in this project', { n: p.waiting ?? 0 }), tag: `project:${p.id}` }); } catch { /* refused by the browser */ }
    }
  }, [projects]);
}
