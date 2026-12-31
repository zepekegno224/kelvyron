// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import type { PageQuery } from '../src/types/domain';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { renderApp } from './helpers';

class NoTemplateAdapter extends DemoRuntimeAdapter {
  // A runtime that predates GET /workflows/{id}/definition: 404 "Unknown endpoint.".
  private readonly http = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: (async () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } }), { status: 404, headers: { 'content-type': 'application/json' } })) as typeof fetch });
  getWorkflowDefinition = (id: string) => this.http.getWorkflowDefinition(id);
}

const SECTIONS = ['Stages and dependencies', 'Agents per stage', 'Validation results', 'Process template', /^Tasks of this run \(\d+\)$/, 'Execution events'];

describe('Workflow run page (restored)', () => {
  it('shows every section of a run, open, with a prominent link to the Control center', async () => {
    renderApp(new DemoRuntimeAdapter(), '/workflows/run-sd-0142');
    const page = await screen.findByTestId('workflow-detail');
    expect(within(page).getByRole('heading', { level: 2, name: 'Software delivery' })).toBeInTheDocument();
    expect(page).toHaveTextContent('run-sd-0142');
    for (const s of SECTIONS) expect(within(page).getByRole('heading', { level: 2, name: s })).toBeVisible();
    expect(page.querySelector('details')).toBeNull();
    expect(page.querySelectorAll('[aria-expanded="false"]')).toHaveLength(0);
    expect(within(page).getByRole('link', { name: 'Open in Control center' })).toHaveAttribute('href', '/control?facet=process&run=run-sd-0142');
    // Header fields of the former page.
    for (const f of ['Project', 'Current stage', 'Progress', 'Started', 'Updated']) expect(within(page).getByText(f)).toBeInTheDocument();
    expect(within(page).getByText('billing-api')).toBeInTheDocument();
    expect(within(page).queryByRole('link', { name: 'billing-api' })).toBeNull();
    expect(within(page).getByRole('region', { name: 'Run blockers' })).toBeInTheDocument();
    // The process map is not on this page (user request): it lives in the Control center.
    expect(within(page).queryByRole('heading', { level: 2, name: 'Process map' })).toBeNull();
    expect(within(page).queryByTestId('process-canvas')).toBeNull();
    // Stage graph, agents, validation, tasks, events.
    expect(within(page).getByRole('list', { name: 'Workflow stages' })).toBeInTheDocument();
    expect(within(page).getByRole('table')).toHaveAccessibleName(/Agent assignments per stage/);
    expect(await within(page).findByRole('list', { name: 'Tasks of Software delivery' })).toHaveTextContent('Implement invoice export endpoint');
    const template = within(page).getByRole('heading', { level: 2, name: 'Process template' }).closest('section')!;
    expect((await within(template).findAllByText(/^Produces: /)).length).toBeGreaterThan(0);
    expect(page.querySelector('script, img')).toBeNull();
  });

  it('agents per stage: status per cell, the current stage marked, a decision step shown as one merged cell', async () => {
    renderApp(new DemoRuntimeAdapter(), '/workflows/run-sd-0142');
    const table = await screen.findByRole('table', { name: /Agent assignments per stage/ });
    const headers = within(table).getAllByRole('columnheader');
    const current = headers.find((h) => h.getAttribute('aria-current') === 'step')!;
    expect(current).toHaveTextContent('Implement');
    expect(current).toHaveTextContent('current stage');
    expect(headers.filter((h) => h.getAttribute('aria-current'))).toHaveLength(1);
    const rows = within(table).getAllByRole('row').slice(1);
    const lead = rows.find((r) => within(r).queryByRole('button', { name: 'tech-lead' }))!;
    expect(lead).toHaveTextContent('3 tasks');
    expect(lead).toHaveTextContent('2 done');
    expect(within(lead).getAllByText('Completed')).toHaveLength(2);
    // The plan approval gate has no agent: one cell over every agent row, not empty cells.
    const gate = within(table).getByText('Decided by a person').closest('td')!;
    expect(gate).toHaveAttribute('rowspan', String(rows.length));
    expect(within(table).getAllByText('Decided by a person')).toHaveLength(1);
    const senior = rows.find((r) => within(r).queryByRole('button', { name: 'senior-engineer' }))!;
    expect(within(senior).getByText('Running')).toBeInTheDocument();
  });

  it('a task on the run page opens its ticket', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/workflows/run-sd-0142');
    const list = await screen.findByRole('list', { name: 'Tasks of Software delivery' });
    await user.click(within(list).getByRole('link', { name: 'Implement invoice export endpoint' }));
    expect(await screen.findByTestId('task-insight')).toBeInTheDocument();
  });

  it('says when a run is not found, with a way back', async () => {
    renderApp(new DemoRuntimeAdapter(), '/workflows/run-does-not-exist');
    expect(await screen.findByText('Workflow run not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to workflows' })).toHaveAttribute('href', '/workflows');
  });

  it('says plainly that the template is not available from a runtime that predates the endpoint', async () => {
    renderApp(new NoTemplateAdapter(), '/workflows/run-sd-0142');
    const gap = await screen.findByTestId('backend-gap');
    expect(gap).toHaveTextContent('Not available from this runtime yet');
    expect(gap).toHaveTextContent('GET /workflows/{workflowId}/definition');
    expect(screen.getByRole('list', { name: 'Workflow stages' })).toBeInTheDocument(); // the rest of the page still renders
  });

  it.each([
    ['/workflows?run=run-sd-0142', 'detail'],
    ['/workflows?run=run-sd-0142&q=x', 'detail'],
    ['/workflows/run-sd-0142', 'detail'],
    ['/workflows?run=%3Cscript%3E', 'list'],
    ['/workflows/%3Cimg%20src%3Dx%3E', 'list'],
    ['/workflows', 'list'],
  ])('%s shows the %s', async (path, kind) => {
    renderApp(new DemoRuntimeAdapter(), path);
    if (kind === 'detail') expect(await screen.findByTestId('workflow-detail')).toBeInTheDocument();
    else {
      expect(await screen.findByRole('table', { name: 'Workflow runs' })).toBeInTheDocument();
      expect(screen.queryByTestId('workflow-detail')).toBeNull();
      expect(document.querySelector('img, script:not([src])')).toBeNull();
    }
  });
});

describe('run events', () => {
  it('asks the runtime for the run\'s events (scoped and paged), and filters the loaded ones', async () => {
    const queries: PageQuery[] = [];
    const adapter = new DemoRuntimeAdapter();
    const page = adapter.pageActivity;
    adapter.pageActivity = async (q?: PageQuery) => { queries.push(q ?? {}); return page(q); };
    const user = userEvent.setup();
    renderApp(adapter, '/workflows/run-sd-0142');
    const panel = await screen.findByTestId('run-events');
    expect(await within(panel).findByText(/reached stage implement/)).toBeInTheDocument();
    expect(queries.some((q) => q.run === 'run-sd-0142')).toBe(true);
    // Every event shown is about the run or one of its tasks, never another run.
    expect(panel).not.toHaveTextContent('run-cr-0031');
    expect(within(panel).getByTestId('page-status')).toHaveTextContent(/Showing \d+ of \d+ events/);
    await user.type(within(panel).getByRole('searchbox', { name: 'Search the events of Software delivery' }), 'mission');
    expect(within(panel).getByText(/started a mission/)).toBeInTheDocument();
    expect(within(panel).queryByText(/reached stage implement/)).toBeNull();
  });
});
