// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { renderApp } from './helpers';

/** Shows where the app ended up: the router's location is reflected by the sidebar and the page. */
const current = () => within(screen.getByRole('complementary', { name: 'Primary' })).getByRole('link', { current: 'page' });
const selected = () => screen.getByRole('tab', { selected: true });
const selection = () => screen.getByRole('region', { name: 'Current selection' });

describe('old addresses redirect to the consolidated pages', () => {
  it.each([
    ['/overview', 'Home'],
    ['/console', 'Home'],
    ['/brief', 'Home'],
  ])('%s leads to %s', async (from, title) => {
    renderApp(new DemoRuntimeAdapter(), from);
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(current()).toHaveTextContent(title);
  });

  it.each([
    ['/control/workflows', 'Process'],
    ['/control/dependencies', 'Dependencies'],
    ['/control/executions', 'Execution'],
    ['/control/deliverables', 'Deliverables'],
    ['/executions', 'Execution'],
    ['/deliverables', 'Deliverables'],
    ['/tasks?view=dependencies', 'Dependencies'],
    ['/tasks?view=graph', 'Dependencies'],
    ['/control?facet=workflows', 'Process'],
    ['/control?facet=executions', 'Execution'],
  ])('%s opens the %s facet of the Control center', async (from, facet) => {
    renderApp(new DemoRuntimeAdapter(), from);
    expect(await screen.findByRole('heading', { level: 1, name: 'Control center' })).toBeInTheDocument();
    expect(current()).toHaveTextContent('Control center');
    expect(selected()).toHaveTextContent(facet);
  });

  it('keeps the shared selection of an old control center link', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control/workflows?run=run-sd-0142&task=task-sd-implement');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    expect(within(selection()).getByText('Software delivery')).toBeInTheDocument();
    expect(within(selection()).getByText('Implement invoice export endpoint')).toBeInTheDocument();
  });

  it('keeps the task, focus and depth of the old Tasks dependencies mode, and carries an open ticket', async () => {
    const first = renderApp(new DemoRuntimeAdapter(), '/tasks?view=dependencies&task=task-sd-implement&focus=task-sd-implement&depth=1');
    expect(await screen.findByText(/Neighbourhood of/)).toHaveTextContent('task-sd-implement');
    expect(await screen.findByTestId('task-insight')).toBeInTheDocument();
    first.unmount();
    renderApp(new DemoRuntimeAdapter(), '/tasks?view=dependencies&id=task-sd-verify');
    expect(await screen.findByRole('group', { name: 'Task dependency graph' })).toBeInTheDocument();
    expect(selection().querySelector('[data-trace="task"]')).not.toBeNull();
  });

  it('keeps the query of the old Executions and Deliverables addresses', async () => {
    const first = renderApp(new DemoRuntimeAdapter(), '/executions?task=task-sd-implement');
    expect(await screen.findByRole('list', { name: 'Log of mission msn-sd-impl-1' })).toBeInTheDocument();
    first.unmount();
    const second = renderApp(new DemoRuntimeAdapter(), '/control/executions?task=task-sd-implement');
    expect(await screen.findByRole('list', { name: 'Log of mission msn-sd-impl-1' })).toBeInTheDocument();
    second.unmount();
    renderApp(new DemoRuntimeAdapter(), '/deliverables?deliverable=dlv-discovery-1');
    expect(await screen.findByTestId('deliverable-content')).toBeInTheDocument();
  });

  it('turns an opened run on Workflows (/workflows?run=ID) into its run page, and keeps /workflows/:runId as the run page', async () => {
    const first = renderApp(new DemoRuntimeAdapter(), '/workflows?run=run-sd-0142');
    expect(await screen.findByTestId('workflow-detail')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Software delivery' })).toBeInTheDocument();
    expect(current()).toHaveTextContent('Workflows');
    expect(screen.queryByRole('tab', { selected: true })).toBeNull();
    first.unmount();
    renderApp(new DemoRuntimeAdapter(), '/workflows/run-sl-0007?task=task-sl-market');
    expect(await screen.findByTestId('workflow-detail')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Workflow stages' })).toBeInTheDocument();
  });

  it('drops an invalid run id from the Workflows addresses instead of carrying it', async () => {
    const first = renderApp(new DemoRuntimeAdapter(), '/workflows/%3Cscript%3E');
    expect(await screen.findByRole('table', { name: 'Workflow runs' })).toBeInTheDocument();
    expect(screen.queryByTestId('workflow-detail')).toBeNull();
    first.unmount();
    renderApp(new DemoRuntimeAdapter(), '/workflows?run=%3Cscript%3E');
    expect(await screen.findByRole('table', { name: 'Workflow runs' })).toBeInTheDocument();
    expect(screen.queryByTestId('workflow-detail')).toBeNull();
    expect(document.querySelector('script:not([src])')).toBeNull();
  });
});

describe('sidebar', () => {
  it('has one Control center entry and no separate facet pages', async () => {
    renderApp(new DemoRuntimeAdapter(), '/');
    const nav = screen.getByRole('complementary', { name: 'Primary' });
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    // Navigation entries only: the license notice under the menu adds a "Source code" link when the
    // build has a repository URL (AGPL-3.0 section 13); it is not a navigation entry.
    const labels = within(nav).getAllByRole('link').map((l) => l.textContent?.replace(/\d+$/, '').trim()).filter((x) => x !== 'Source code');
    for (const l of ['Home', 'Objectives', 'Control center', 'Workflows', 'Tasks', 'Agents', 'Approvals', 'Security', 'Activity', 'Audit', 'Decisions', 'Policies', 'Providers', 'Usage', 'Settings']) {
      expect(labels.some((x) => x?.startsWith(l))).toBe(true);
    }
    // The Usage page was added to the sidebar (was 11 entries), then Audit, Decisions and Policies
    // to Govern (was 12 entries), then Objectives to Pilot (was 15); Projects left it (the list of
    // projects is "/" outside any project, and the project menu of the header).
    expect(labels).toHaveLength(15);
    for (const gone of ['Projects', 'Executions', 'Deliverables', 'Overview', 'Console', 'Brief', 'Workflow Designer', 'Dependency Explorer', 'Execution Center', 'Deliverables Center']) {
      expect(labels.some((x) => x?.includes(gone))).toBe(false);
    }
    expect(labels.indexOf('Objectives')).toBe(labels.indexOf('Home') + 1);
    expect(labels.indexOf('Control center')).toBe(labels.indexOf('Objectives') + 1);
  });

  it('Workflows opens a run on its own page, which links to the Control center', async () => {
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/workflows');
    await user.click(await screen.findByText('Software delivery'));
    expect(await screen.findByTestId('workflow-detail')).toBeInTheDocument();
    expect(current()).toHaveTextContent('Workflows');
    await user.click(screen.getByRole('link', { name: 'Open in Control center' }));
    expect(await screen.findByTestId('control-room')).toBeInTheDocument();
    expect(current()).toHaveTextContent('Control center');
    expect(selected()).toHaveTextContent('Process');
  });
});
