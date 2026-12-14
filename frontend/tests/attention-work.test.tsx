// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Phase 4: what waits for a person besides approvals (GET /attention "work"), the retries Bootstrap
// scheduled, desktop notifications (opt-in, while the interface is open) and their Settings control.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { mapAttention, mapWorkItem } from '../src/services/api/mappers';
import { attentionFromSummary, workHref } from '../src/utils/attention';
import { NOTIFICATIONS_KEY, attentionNotes, useDesktopNotifications } from '../src/hooks/useDesktopNotifications';
import { WorkItemList } from '../src/components/shared/AttentionWork';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import type { AttentionSummary } from '../src/types/domain';
import { renderApp } from './helpers';

const item = (extra: Record<string, unknown> = {}) => ({ kind: 'failed', needsYou: true, runId: 'run-a-1', taskId: 'task-a-1', title: 'Write the outline', reason: 'Failed: timeout.', since: '2026-12-14T10:00:00.000Z', until: null, command: 'bootstrap task retry task-a-1', runSpentUsd: 0.42, ...extra });
const summary = (work: unknown[], extra: Record<string, unknown> = {}): AttentionSummary => mapAttention({ pendingApprovals: [], pendingTotal: 0, failedChecks: [], failedTotal: 0, truncated: false, work, workTotal: work.length, ...extra });

describe('attention work mapping', () => {
  it('copies allowlisted fields, drops unknown kinds and refuses bad ids and commands', () => {
    expect(mapWorkItem({ ...item(), secret: 'x' })).toEqual({ kind: 'failed', needsYou: true, runId: 'run-a-1', taskId: 'task-a-1', title: 'Write the outline', reason: 'Failed: timeout.', since: '2026-12-14T10:00:00.000Z', until: null, command: 'bootstrap task retry task-a-1', runSpentUsd: 0.42 });
    expect(mapWorkItem(item({ kind: 'deploy' }))).toBeNull();
    const bad = mapWorkItem(item({ runId: '../x', taskId: 'task-<b>', command: 'rm -rf /', runSpentUsd: -1, since: 'yesterday' }))!;
    expect([bad.runId, bad.taskId, bad.command, bad.runSpentUsd, bad.since]).toEqual([null, null, null, null, null]);
    expect(mapWorkItem(item({ command: 'bootstrap task retry x\u0007' }))!.command).toBeNull();
    // The CLI under its name and its former name (a server not yet updated); nothing else.
    expect(mapWorkItem(item({ command: 'kelvyron task retry task-a-1' }))!.command).toBe('kelvyron task retry task-a-1');
    expect(mapWorkItem(item({ command: 'bootstrap task retry task-a-1' }))!.command).toBe('bootstrap task retry task-a-1');
    expect(mapWorkItem(item({ command: 'kelvyronx task retry task-a-1' }))!.command).toBeNull();
    expect(mapWorkItem(item({ kind: 'retry-scheduled', needsYou: true }))!.needsYou, 'a scheduled retry never needs a person').toBe(false);
    expect(mapWorkItem(item({ title: 'a‮b' }))!.title).not.toContain('‮');
  });

  it('an older runtime without work items maps to an empty list; counts use the server totals', () => {
    const old = mapAttention({ pendingApprovals: [], pendingTotal: 2, failedChecks: [], failedTotal: 0, truncated: false });
    expect([old.work, old.workTotal, old.needsYouTotal]).toEqual([[], 0, 0]);
    const s = summary([item(), item({ kind: 'retry-scheduled', needsYou: false, taskId: 'task-a-2' })], { pendingTotal: 1, needsYouTotal: 7 });
    const a = attentionFromSummary(s);
    expect(a.work.map((w) => w.kind)).toEqual(['failed']);
    expect(a.approvalsCount).toBe(1);
    expect(a.count).toBe(8);
    expect(a.label).toBe('1 approval waiting, 7 other items waiting');
  });

  it('links each item where it is handled', () => {
    expect(workHref(mapWorkItem(item())!)).toBe('/tasks?id=task-a-1');
    expect(workHref(mapWorkItem(item({ kind: 'paused', taskId: null }))!)).toBe('/workflows/run-a-1');
    expect(workHref(mapWorkItem(item({ kind: 'stale-approval', taskId: null }))!)).toBe('/approvals');
  });
});

describe('work lists', () => {
  it('says what, why, since when, the run spend and the terminal command', () => {
    render(<MemoryRouter><WorkItemList items={[mapWorkItem(item())!]} label="Other work waiting for you" /></MemoryRouter>);
    const list = screen.getByRole('list', { name: 'Other work waiting for you' });
    expect(within(list).getByRole('link', { name: 'Write the outline' })).toHaveAttribute('href', '/tasks?id=task-a-1');
    expect(list.textContent).toMatch(/Failed task:.*Failed: timeout\..*Run spend \$0\.42.*bootstrap task retry task-a-1/);
  });

  it('Home lists the work waiting and the bell counts it (demo data)', async () => {
    renderApp(new DemoRuntimeAdapter(), '/?tab=needs');
    const work = await screen.findByTestId('home-work');
    expect(within(work).getByRole('link', { name: 'Independent review of policy update' })).toHaveAttribute('href', '/tasks?id=task-cr-review');
    expect(work.textContent).toMatch(/Review needed:.*Business idea validation gate/);
    expect(screen.getByRole('button', { name: /Notifications: .*2 other items waiting/ })).toBeInTheDocument();
  });
});

describe('desktop notifications', () => {
  const shown: { title: string; body?: string }[] = [];
  class FakeNotification { static permission: NotificationPermission = 'granted'; static requestPermission = vi.fn(async () => 'granted' as NotificationPermission); constructor(title: string, o?: NotificationOptions) { shown.push({ title, body: o?.body }); } }
  afterEach(() => { shown.length = 0; window.localStorage.removeItem(NOTIFICATIONS_KEY); vi.unstubAllGlobals(); });
  function Probe({ s }: { s: AttentionSummary }) { useDesktopNotifications(s); return null; }

  it('announces only new items, only when turned on and allowed', () => {
    vi.stubGlobal('Notification', FakeNotification);
    window.localStorage.setItem(NOTIFICATIONS_KEY, 'on');
    const first = summary([item()]);
    const { rerender } = render(<Probe s={first} />);
    expect(shown, 'what is there at load is not announced').toEqual([]);
    rerender(<Probe s={summary([item(), item({ kind: 'review', taskId: 'task-b-2', title: 'Check draft', reason: 'Waiting for a human review of its result.' }), item({ kind: 'retry-scheduled', needsYou: false, taskId: 'task-c-3' })])} />);
    expect(shown).toEqual([{ title: 'KELVYRON: Review needed', body: 'Check draft: Waiting for a human review of its result.' }]);
    window.localStorage.removeItem(NOTIFICATIONS_KEY);
    rerender(<Probe s={summary([item({ kind: 'paused', taskId: null, title: 'Launch', reason: 'Autopilot paused: budget.' })])} />);
    expect(shown, 'turned off: nothing more').toHaveLength(1);
  });

  it('approvals are announced with their action and target', () => {
    const s = mapAttention({ pendingApprovals: [{ id: 'apr-1', status: 'PENDING', action: 'decision.approve', target: 'gate:run-a-1:breakdown-approval' }], pendingTotal: 1, failedChecks: [], failedTotal: 0, truncated: false });
    expect(attentionNotes(s)).toEqual([{ key: 'apr:apr-1', title: 'Approval waiting for you', body: 'decision.approve on gate:run-a-1:breakdown-approval' }]);
  });

  it('Settings turns them on after the browser allows them, and off', async () => {
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission = vi.fn(async () => { FakeNotification.permission = 'granted'; return 'granted' as NotificationPermission; });
    vi.stubGlobal('Notification', FakeNotification);
    renderApp(new DemoRuntimeAdapter(), '/settings');
    const box = await screen.findByTestId('notifications-setting');
    expect(box).toHaveAttribute('data-state', 'off');
    await act(async () => { await userEvent.click(within(box).getByRole('button', { name: 'Turn on desktop notifications' })); });
    expect(FakeNotification.requestPermission).toHaveBeenCalled();
    expect(box).toHaveAttribute('data-state', 'on');
    expect(window.localStorage.getItem(NOTIFICATIONS_KEY)).toBe('on');
    await userEvent.click(within(box).getByRole('button', { name: 'Turn off' }));
    expect(box).toHaveAttribute('data-state', 'off');
    expect(window.localStorage.getItem(NOTIFICATIONS_KEY)).toBeNull();
  });

  it('a browser without notifications says so', async () => {
    vi.stubGlobal('Notification', undefined);
    // 'Notification' in window stays true with a stubbed undefined; remove it for this check.
    const desc = Object.getOwnPropertyDescriptor(window, 'Notification');
    delete (window as unknown as Record<string, unknown>).Notification;
    try {
      renderApp(new DemoRuntimeAdapter(), '/settings');
      expect(await screen.findByTestId('notifications-setting')).toHaveAttribute('data-state', 'unsupported');
    } finally { if (desc) Object.defineProperty(window, 'Notification', desc); }
  });
});
