// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { demoActivity, demoApprovals, demoTasks, demoWorkflowRuns } from '../src/services/demo/demo-data';
import { ticketContext, ticketKey, ticketTimeline } from '../src/components/tasks/ticket';
import { renderApp } from './helpers';

const implement = demoTasks.find((t) => t.id === 'task-sd-implement')!;

describe('ticket helpers', () => {
  it('derives a short key from the task id', () => {
    expect(ticketKey('task-sd-implement')).toBe('SD-IMPLEMENT');
    expect(ticketKey('custom-id')).toBe('CUSTOM-ID');
  });
  it('links workflow, stage, dependencies, blocked tasks and approvals', () => {
    const ctx = ticketContext(implement, demoTasks, demoWorkflowRuns, demoApprovals);
    expect(ctx.run?.id).toBe('run-sd-0142');
    expect(ctx.stage?.title).toBe('Implement');
    expect(ctx.dependencies.map((d) => d.id)).toEqual(['task-sd-plan']);
    expect(ctx.blocking.map((t) => t.id)).toContain('task-sd-verify');
    expect(ctx.approvals.map((a) => a.id).sort()).toEqual(['apr-7f3c21', 'apr-c4d811']);
  });
  it('merges history and events newest first', () => {
    const tl = ticketTimeline(implement, demoActivity);
    expect(tl.some((e) => e.kind === 'event')).toBe(true);
    expect(tl.some((e) => e.kind === 'transition')).toBe(true);
    const times = tl.map((e) => Date.parse(e.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
});

describe('Tasks as tickets', () => {
  it('groups tickets by status, attention first, with finished groups collapsed', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    const region = await screen.findByRole('region', { name: 'Tasks' });
    const headers = within(region).getAllByRole('button', { expanded: true }).concat(within(region).getAllByRole('button', { expanded: false }));
    expect(headers.length).toBeGreaterThan(3);
    expect(within(region).getAllByRole('heading', { level: 3 })[0]).toHaveTextContent(/^In review/);
    const completed = within(region).getByRole('button', { name: /^Completed/ });
    expect(completed).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: 'Completed tasks' })).toBeNull();
    await userEvent.setup().click(completed);
    expect(screen.getByRole('list', { name: 'Completed tasks' })).toBeInTheDocument();
  });

  it('shows key, assignee, workflow and pending approval on a row', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    const row = await screen.findByRole('button', { name: /^SD-IMPLEMENT Implement invoice export endpoint, Running$/ });
    expect(row).toHaveTextContent('senior-engineer');
    expect(row).toHaveTextContent('Software delivery / Implement');
    expect(row).toHaveTextContent('Approval pending');
    expect(row).toHaveTextContent('P80');
  });

  it('moves between rows with arrow keys and opens a ticket with Enter, closing with Escape', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    await screen.findByRole('region', { name: 'Tasks' });
    const rows = [...document.querySelectorAll<HTMLElement>('[data-ticket-row]')];
    rows[0].focus();
    await user.keyboard('{ArrowDown}');
    expect(rows[1]).toHaveFocus();
    await user.keyboard('{End}');
    expect(rows[rows.length - 1]).toHaveFocus();
    await user.keyboard('{Home}{Enter}');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(rows[0]).toHaveFocus();
  });

  it('opens a ticket view with checklist, dependencies, approvals and activity', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/tasks?id=task-sd-implement');
    const dialog = await screen.findByRole('dialog', { name: 'Implement invoice export endpoint' });
    expect(dialog).toHaveTextContent('SD-IMPLEMENT');
    expect((await within(dialog).findByRole('list', { name: 'Acceptance criteria status' })).children).toHaveLength(3);
    expect(dialog).toHaveTextContent('Acceptance criteria (1 of 3 met)');
    const props = within(dialog).getByRole('complementary', { name: 'Ticket properties' });
    expect(within(props).getByRole('link', { name: 'Software delivery' })).toHaveAttribute('href', '/control?facet=process&run=run-sd-0142');
    expect(props).toHaveTextContent('Implement');
    expect(within(dialog).getAllByRole('link', { name: 'Open approval' })).toHaveLength(2);
    expect(within(dialog).getByRole('list', { name: 'Ticket activity' })).toHaveTextContent('moved it from Ready to Running');
    await user.click(within(dialog).getAllByRole('button', { name: 'Verify invoice export' })[0]);
    expect(await screen.findByRole('dialog', { name: 'Verify invoice export' })).toBeInTheDocument();
  });

  it('opens completed groups when filtering on that status', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    await screen.findByRole('region', { name: 'Tasks' });
    // Chip counts are the server's complete totals (demo: 5 live plus generated archive tasks).
    // Phase 6: the demo gained one objective-delivery run (11 tasks, 7 completed, 2 running; 2 decided approvals; 3 deliverables).
    await user.click(screen.getByRole('button', { name: /^Completed 136$/ }));
    // The status filter runs on the server: the first page holds 50 completed tasks.
    await waitFor(() => expect(screen.getByRole('list', { name: 'Completed tasks' }).children).toHaveLength(50));
    expect(screen.getByTestId('page-status')).toHaveTextContent('Showing 50 of 136 tasks');
  });
});

describe('Tasks keyboard and URL', () => {
  it('keeps a single row in the Tab order and follows focus', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    await screen.findByRole('region', { name: 'Tasks' });
    const rows = [...document.querySelectorAll<HTMLElement>('[data-ticket-row]')];
    expect(rows.filter((r) => r.tabIndex === 0)).toHaveLength(1);
    expect(rows[0].tabIndex).toBe(0);
    rows[2].focus();
    await waitFor(() => expect(rows[2].tabIndex).toBe(0));
    expect(rows[0].tabIndex).toBe(-1);
  });

  it('enters a group from its header with ArrowDown', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    const region = await screen.findByRole('region', { name: 'Tasks' });
    within(region).getByRole('button', { name: /^Blocked/ }).focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toHaveAccessibleName(/^SD-VERIFY/);
  });

  it('keeps the search in the URL and counts chips on the searched tasks', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks?q=invoice');
    expect(await screen.findByRole('searchbox', { name: 'Search tasks' })).toHaveValue('invoice');
    expect(screen.getByRole('button', { name: /^All \d+$/ }).textContent).not.toBe(`All ${demoTasks.length}`);
    expect(await screen.findByText(/of 50 loaded match/)).toBeInTheDocument();
    // The search covers only the loaded tasks and says so, with a way to load the rest.
    expect(screen.getByTestId('search-scope')).toHaveTextContent('Searching the 50 loaded tasks of 166, not all of them.');
  });

  it('goes back to the ticket a dependency was opened from', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/tasks?id=task-sd-implement');
    const dialog = await screen.findByRole('dialog', { name: 'Implement invoice export endpoint' });
    await user.click(within(dialog).getAllByRole('button', { name: 'Verify invoice export' })[0]);
    const next = await screen.findByRole('dialog', { name: 'Verify invoice export' });
    await user.click(within(next).getByRole('button', { name: /^Back to SD-IMPLEMENT/ }));
    expect(await screen.findByRole('dialog', { name: 'Implement invoice export endpoint' })).toBeInTheDocument();
  });
});
