// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { mapAttention, mapPage, mapTask } from '../src/services/api/mappers';
import { pageSearch } from '../src/services/api/http-adapter';
import { SORTS, paginate } from '../src/services/api/paging';
import { attentionFromSummary } from '../src/utils/attention';
import { showingText } from '../src/components/shared/Paging';
import { fakeHttp, jsonResponse, renderApp } from './helpers';

const task = (i: number) => ({ id: `task-${String(i).padStart(3, '0')}`, title: `T${i}`, status: 'READY', createdAt: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z` });

describe('page envelope mapper', () => {
  it('maps the envelope and keeps untrusted page fields safe', () => {
    const p = mapPage({ items: [task(1), { id: 'x', apiKey: 'sk-SECRET' }], page: { limit: 2, nextCursor: 'abc_-.0123456789abcdefghijkl', total: 9, truncated: false, statusCounts: { READY: 3, '<b>': 2, DONE: -1 } } }, mapTask);
    expect(p.items).toHaveLength(2);
    expect(JSON.stringify(p)).not.toContain('SECRET');
    expect(p.nextCursor).toBe('abc_-.0123456789abcdefghijkl');
    expect(p.total).toBe(9);
    expect(p.statusCounts).toEqual({ READY: 3 });
  });
  it('drops a cursor that is not base64url and never reports total below the items', () => {
    const p = mapPage({ items: [task(1), task(2)], page: { nextCursor: '<script>', total: 1, truncated: 'yes' } }, mapTask);
    expect(p.nextCursor).toBeNull(); expect(p.total).toBe(2); expect(p.truncated).toBe(false);
  });
  it('accepts a bare array from an older server as one complete page', () => {
    const p = mapPage([task(1)], mapTask);
    expect(p).toMatchObject({ total: 1, nextCursor: null, truncated: false });
  });
  it('maps the attention summary and keeps only pending approvals and failed checks', () => {
    const a = mapAttention({ pendingApprovals: [{ id: 'apr-1', status: 'PENDING' }, { id: 'apr-2', status: 'APPROVED' }], pendingTotal: 1200, failedChecks: [{ id: 'c', status: 'FAIL' }, { id: 'd', status: 'PASS' }], failedTotal: 1, truncated: true });
    expect(a.pendingApprovals.map((x) => x.id)).toEqual(['apr-1']);
    expect(a.failedChecks.map((x) => x.id)).toEqual(['c']);
    expect(a.pendingTotal).toBe(1200); expect(a.truncated).toBe(true);
    expect(() => mapAttention({})).toThrow();
  });
  it('builds a safe query string', () => {
    expect(pageSearch({ limit: 9999, status: ['READY', 'bad value'], cursor: 'a.b' })).toBe('?limit=500&status=READY&cursor=a.b');
    expect(pageSearch()).toBe('');
    // The run scope is sent only as a plain id.
    expect(pageSearch({ limit: 5, run: 'run-sd-0142' })).toBe('?limit=5&run=run-sd-0142');
    expect(pageSearch({ run: '../x' })).toBe('');
  });
});

describe('counters from the attention summary', () => {
  it('counts the exact server totals, even when the list is capped', () => {
    const a = attentionFromSummary({ pendingApprovals: [], pendingTotal: 1500, work: [], workTotal: 0, needsYouTotal: 0, failedChecks: [], failedTotal: 2, truncated: true, generatedAt: '' });
    expect(a.count).toBe(1502);
    expect(a.label).toBe('1500 approvals waiting, 2 safety checks failed');
    expect(a.truncated).toBe(true);
  });
  it('the sidebar badge shows every pending approval, not one page', async () => {
    const pending = Array.from({ length: 130 }, (_, i) => ({ id: `apr-${i}`, status: 'PENDING', class: 'SENSITIVE', action: 'deploy', target: 't', requestedAt: '2026-01-01T00:00:00Z' }));
    const { adapter } = fakeHttp({
      '/runtime/status': { available: true, capabilities: {} }, '/session': { authenticated: true },
      '/attention': { pendingApprovals: pending, pendingTotal: 130, failedChecks: [], failedTotal: 0, truncated: false },
      '/approvals': () => jsonResponse({ items: pending.slice(0, 100), page: { limit: 100, total: 130, nextCursor: 'x.y', truncated: false } }),
    });
    renderApp(adapter, '/settings');
    const nav = screen.getByRole('complementary', { name: 'Primary' });
    expect(await within(nav).findByText('130 waiting')).toBeInTheDocument();
  });
});

describe('demo adapter paging', () => {
  const demo = new DemoRuntimeAdapter();
  it('walks every task exactly once in the API order', async () => {
    const all = await demo.listTasks();
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const p = await demo.pageTasks({ limit: 40, cursor });
      seen.push(...p.items.map((t) => t.id)); cursor = p.nextCursor;
      expect(p.total).toBe(all.length);
    } while (cursor);
    expect(seen).toEqual(all.map((t) => t.id));
    expect(new Set(seen).size).toBe(seen.length);
    expect(all.length).toBeGreaterThan(100);
  });
  it('filters by status on the "server" and reports status counts', async () => {
    const p = await demo.pageTasks({ status: ['COMPLETED'], limit: 10 });
    expect(p.items.every((t) => t.status === 'COMPLETED')).toBe(true);
    expect(p.total).toBe(p.statusCounts?.COMPLETED);
  });
  it('rejects a tampered cursor and sorts approvals PENDING first', async () => {
    await expect(demo.pageTasks({ cursor: 'garbage' })).rejects.toThrow(/cursor/);
    const p = await demo.pageApprovals({ limit: 5 });
    expect(p.items.slice(0, 3).every((a) => a.status === 'PENDING')).toBe(true);
    expect((await demo.getAttention()).pendingTotal).toBe(3);
  });
  it('generic paginate starts strictly after a removed cursor item', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, at: `2026-01-0${i + 1}`, type: 'x', category: 'runtime' as const, severity: 'info' as const, securityCritical: false, message: '', subject: null }));
    const p1 = paginate(rows, SORTS.activity, { limit: 2 });
    expect(p1.items.map((e) => e.id)).toEqual(['e4', 'e3']);
    const p2 = paginate(rows.filter((e) => e.id !== 'e3'), SORTS.activity, { limit: 2, cursor: p1.nextCursor });
    expect(p2.items.map((e) => e.id)).toEqual(['e2', 'e1']);
  });
});

describe('Load more flow', () => {
  it('shows "Showing N of M", loads the next page and announces it', async () => {
    expect(showingText(50, 204, 'workflow runs')).toBe('Showing 50 of 204 workflow runs');
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/workflows');
    const status = await screen.findByTestId('page-status');
    // Phase 6: the demo gained one objective-delivery run (11 tasks, 7 completed, 2 running; 2 decided approvals; 3 deliverables).
    expect(status).toHaveTextContent('Showing 50 of 68 workflow runs');
    expect(status).toHaveAttribute('aria-live', 'polite');
    const more = screen.getByRole('button', { name: /Load more \(18 left\)/ });
    more.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('page-status')).toHaveTextContent('Showing 68 of 68 workflow runs'));
    expect(screen.queryByRole('button', { name: /Load more/ })).toBeNull();
  });
  it('Activity and Approvals history page too', async () => {
    renderApp(new DemoRuntimeAdapter(), '/activity');
    expect(await screen.findByTestId('page-status')).toHaveTextContent('Showing 50 of 172 events');
  });
  it('keeps one tabbable ticket row across loaded pages', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/tasks?status=COMPLETED');
    await screen.findByRole('region', { name: 'Tasks' });
    await user.click(screen.getByRole('button', { name: /^Load all/ }));
    await waitFor(() => expect(screen.getByTestId('page-status')).toHaveTextContent('Showing 136 of 136 tasks'));
    const rows = [...document.querySelectorAll<HTMLElement>('[data-ticket-row]')];
    // Phase 6: the demo gained one objective-delivery run (11 tasks, 7 completed, 2 running; 2 decided approvals; 3 deliverables).
    expect(rows).toHaveLength(136);
    expect(rows.filter((r) => r.tabIndex === 0)).toHaveLength(1);
    rows[100].focus();
    await user.keyboard('{End}');
    expect(rows[135]).toHaveFocus();
  });
  it('the approvals page lists pending approvals from the attention summary', async () => {
    renderApp(new DemoRuntimeAdapter(), '/approvals');
    expect(await screen.findByRole('heading', { name: /Pending 3/ })).toBeInTheDocument();
    expect(await screen.findByText(/Showing 50 of 77 decided approvals/)).toBeInTheDocument();
  });
});
