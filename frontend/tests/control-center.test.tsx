import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { BackendGapError, isBackendGap } from '../src/services/api/errors';
import { computeWaves, rankBlockers } from '../src/components/control/flow';
import { layoutProcess } from '../src/components/control/ProcessCanvas';
import { facetFrom, runHref, traceHref, validTraceId } from '../src/components/control/trace';
import { scopeGraph } from '../src/components/control/facets/DependenciesFacet';
import { escapeSelection } from '../src/pages/ControlCenterPage';
import { buildTaskGraph } from '../src/utils/taskGraph';
import { demoTasks, demoWorkflowRuns } from '../src/services/demo/demo-data';
import type { Task } from '../src/types/domain';
import { fakeHttp, renderApp } from './helpers';

const mk = (id: string, status: Task['status'], dependencies: string[] = [], extra: Partial<Task> = {}): Task => ({
  id, title: id, objective: '', projectId: 'p', type: 'generic', mode: 'GENERIC_MODE', status, priority: 50, assignedAgent: null, provider: null,
  dependencies, expectedOutputs: [], acceptanceCriteria: [], workflowRunId: null, attempts: 0, history: [], createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra,
});

/** Demo data for everything the runtime serves, HTTP behavior for what it does not: the live situation. */
class LiveLikeAdapter extends DemoRuntimeAdapter {
  private readonly http = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: (async () => { throw new Error('no request expected'); }) as typeof fetch });
  getWorkflowDefinition = (id: string) => this.http.getWorkflowDefinition(id);
  getExecutionLog = (id: string) => this.http.getExecutionLog(id);
  pageDeliverables = () => this.http.pageDeliverables();
  getDeliverable = (id: string) => this.http.getDeliverable(id);
  getDeliverableContent = (id: string, v: number) => this.http.getDeliverableContent(id, v);
}

describe('control center analysis (pure)', () => {
  it('groups unfinished tasks into parallel waves and flags tasks that cannot start', () => {
    const all = [mk('task-a', 'COMPLETED'), mk('task-b', 'READY', ['task-a']), mk('task-c', 'DRAFT', ['task-a']), mk('task-d', 'BLOCKED', ['task-b', 'task-c']),
      mk('task-f', 'FAILED'), mk('task-g', 'BLOCKED', ['task-f']), mk('task-m', 'BLOCKED', ['task-gone'])];
    const { waves, stuck } = computeWaves(buildTaskGraph(all));
    expect(waves.map((w) => w.map((n) => n.id).sort())).toEqual([['task-b', 'task-c'], ['task-d']]);
    expect(Object.fromEntries(stuck.map((s) => [s.node.id, s.why]))).toEqual({ 'task-g': 'failed-upstream', 'task-m': 'missing' });
  });

  it('ranks blockers by the unfinished work they hold back', () => {
    const all = [mk('task-x', 'FAILED'), mk('task-y', 'BLOCKED', ['task-x']), mk('task-z', 'DRAFT', ['task-y']), mk('task-r', 'REVIEW')];
    expect(rankBlockers(buildTaskGraph(all)).map((b) => [b.node.id, b.holds])).toEqual([['task-x', 2], ['task-y', 1], ['task-r', 0]]);
  });

  it('lays out a process from start to end with parallel stages in one column', () => {
    const run = demoWorkflowRuns[1];
    const l = layoutProcess(run.stages);
    expect(l.starts).toEqual(['idea']);
    expect(l.ends).toEqual(['discovery']);
    expect(l.boxes.get('discovery')!.col).toBe(3);
    expect(l.width).toBeGreaterThan(l.boxes.get('discovery')!.x);
  });

  it('scopes a graph to one run and keeps the trace in links, ignoring odd ids', () => {
    const g = scopeGraph(buildTaskGraph(demoTasks), 'run-cr-0031');
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['task-cr-consolidate', 'task-cr-implement', 'task-cr-review']);
    expect(traceHref('execution', { task: 'task-a', run: 'run-1' })).toBe('/control?facet=execution&run=run-1&task=task-a');
    expect(traceHref('dependencies', { task: 'task-a' })).toBe('/control?facet=dependencies&task=task-a');
    expect(runHref('run-1')).toBe('/control?facet=process&run=run-1');
    expect(validTraceId('<script>')).toBe(false);
    expect(traceHref('deliverables', { task: 'a b' })).toBe('/control?facet=deliverables');
  });

  it('understands earlier facet names and rejects unknown ones; Esc clears detail first, then the run', () => {
    expect(facetFrom('workflows')).toBe('process');
    expect(facetFrom('executions')).toBe('execution');
    expect(facetFrom('dependencies')).toBe('dependencies');
    expect(facetFrom('<b>')).toBeNull();
    expect(escapeSelection({ run: 'r', task: 't', agent: 'a' })).toEqual({ task: null, agent: null, mission: null, deliverable: null });
    expect(escapeSelection({ run: 'r' })).toEqual({ run: null });
    expect(escapeSelection({})).toBeNull();
  });
});

describe('HTTP adapter control center gaps', () => {
  it('reports every missing read model as a backend gap without sending a request', async () => {
    const { adapter, fetchImpl } = fakeHttp({});
    const calls = [adapter.getWorkflowDefinition('software-delivery'), adapter.getExecutionLog('msn-1'), adapter.pageDeliverables(), adapter.getDeliverable('dlv-1'), adapter.getDeliverableContent('dlv-1', 1)];
    const results = await Promise.allSettled(calls);
    for (const r of results) {
      expect(r.status).toBe('rejected');
      expect(isBackendGap((r as PromiseRejectedResult).reason)).toBe(true);
    }
    expect(((results[2] as PromiseRejectedResult).reason as BackendGapError).proposed).toBe('GET /deliverables');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

const tab = (name: RegExp) => screen.getByRole('tab', { name });
const selection = () => screen.getByRole('region', { name: 'Current selection' });

describe('Control center: one page, four facets (demo)', () => {
  it('shows one header row and the facet canvas only: no inspector, chips or events until asked', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control');
    expect(screen.getByRole('heading', { level: 1, name: 'Control center' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const tabs = within(screen.getByRole('tablist', { name: 'Control center facets' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      expect.stringContaining('Process'), expect.stringContaining('Dependencies'), expect.stringContaining('Execution'), expect.stringContaining('Deliverables'),
    ]);
    expect(tab(/Process/)).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tab(/Process/).id);
    expect(screen.getByRole('combobox', { name: 'Workflow run' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Current selection' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Latest events, newest first' })).toBeNull();
    expect(await screen.findByText('Choose a workflow run')).toBeInTheDocument();
    const runs = await screen.findByRole('list', { name: 'Recent workflow runs' });
    expect(within(runs).getAllByRole('button').length).toBeLessThanOrEqual(5);
    await user.click(screen.getByRole('button', { name: 'Latest events' }));
    expect(await screen.findByRole('list', { name: 'Latest events, newest first' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('list', { name: 'Latest events, newest first' })).toBeNull();
  });

  it('opens the inspector only for a selection, and closing it keeps the selection', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=process&run=run-sd-0142');
    await screen.findByTestId('process-canvas');
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Implement invoice export endpoint, Running/ }));
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    await user.click(within(inspector).getByRole('button', { name: 'Close the inspector' }));
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(within(selection()).getByText('Implement invoice export endpoint')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeInTheDocument();
  });

  it('keeps secondary run details in a lists sheet, closed by default, every section open inside', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=process&run=run-sd-0142');
    await screen.findByTestId('process-canvas');
    expect(screen.queryByRole('complementary', { name: 'Run details' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Run details' }));
    const sheet = screen.getByRole('complementary', { name: 'Run details' });
    expect(within(sheet).getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
      'Agents across the process', 'Validation results', 'Execution events', 'Process template',
    ]);
    expect(sheet.querySelector('details')).toBeNull();
  });

  it('switches facets by click, arrow keys and the 1 to 4 shortcuts, keeping the selection', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?run=run-sd-0142');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    await user.click(tab(/Dependencies/));
    expect(await screen.findByRole('group', { name: 'Task dependency graph' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Only tasks of/ })).toBeChecked();
    await user.keyboard('{ArrowRight}');
    expect(tab(/Execution/)).toHaveAttribute('aria-selected', 'true');
    expect(tab(/Execution/)).toHaveFocus();
    await user.keyboard('4');
    expect(tab(/Deliverables/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('process-canvas')).toHaveAttribute('data-mode', 'deliverables');
    await user.keyboard('1');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    expect(within(selection()).getByText('Software delivery')).toBeInTheDocument();
  });

  it('ignores the shortcuts while typing in a field', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control');
    await user.click(screen.getByRole('button', { name: 'Search runs, tasks and agents' }));
    expect(screen.getByRole('combobox', { name: /Search runs, tasks and agents/ })).toHaveFocus();
    await user.keyboard('3');
    expect(tab(/Process/)).toHaveAttribute('aria-selected', 'true');
  });

  it('scopes to a run from the header selector, opening the Process facet with its details', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=execution');
    const picker = screen.getByRole('combobox', { name: 'Workflow run' });
    await within(picker).findByRole('option', { name: /Software delivery/ });
    await user.selectOptions(picker, 'run-sd-0142');
    expect(tab(/Process/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Software delivery' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Run status' })).toHaveTextContent(/% done, 6 stages/);
    expect(picker).toHaveValue('run-sd-0142');
  });

  it('chooses a run from the short list when none is selected', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control');
    const runs = await screen.findByRole('list', { name: 'Recent workflow runs' });
    await user.click(within(runs).getByRole('button', { name: /Software delivery/ }));
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
  });

  it('a task selected on the process map opens in the inspector, which follows it across facets', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=process&run=run-sd-0142');
    await user.click(await screen.findByRole('button', { name: /^Implement invoice export endpoint, Running/ }));
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    expect(within(inspector).getByRole('heading', { name: 'Task' })).toBeInTheDocument();
    expect(await within(inspector).findByTestId('task-insight')).toBeInTheDocument();
    expect(within(selection()).getByText('Implement invoice export endpoint')).toBeInTheDocument();
    await user.click(within(inspector).getByRole('link', { name: 'Follow its execution' }));
    expect(tab(/Execution/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('list', { name: 'Log of mission msn-sd-impl-1' })).toBeInTheDocument();
    expect(within(screen.getByRole('complementary', { name: 'Inspector' })).getByTestId('task-insight')).toBeInTheDocument();
  });

  it('Esc closes the open panel, then clears the selection, then the run; / focuses the search', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=execution&run=run-sd-0142&task=task-sd-implement');
    within(await screen.findByTestId('execution-detail')).getByRole('list', { name: 'Missions' });
    expect(selection().querySelector('[data-trace="task"]')).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(selection().querySelector('[data-trace="task"]')).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(selection().querySelector('[data-trace="task"]')).toBeNull();
    expect(selection().querySelector('[data-trace="run"]')).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Current selection' })).toBeNull();
    await user.keyboard('/');
    expect(screen.getByRole('combobox', { name: /Search runs, tasks and agents/ })).toHaveFocus();
  });

  it('searches runs, tasks and agents and selects the result', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies');
    await screen.findByRole('group', { name: 'Task dependency graph' });
    await user.keyboard('/');
    await user.keyboard('invoice export');
    const results = screen.getByRole('listbox', { name: 'Search results' });
    await user.click(within(results).getByRole('option', { name: /Implement invoice export endpoint/ }));
    expect(within(selection()).getByText('Implement invoice export endpoint')).toBeInTheDocument();
    expect(tab(/Dependencies/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('task-insight')).toBeInTheDocument();
  });

  it('follows an execution with plain text logs, then the deliverable and its origin', async () => {
    const user = userEvent.setup();
    const first = renderApp(new DemoRuntimeAdapter(), '/control?facet=execution');
    await user.click(await screen.findByRole('button', { name: /Implement invoice export endpoint/ }));
    const log = await screen.findByRole('list', { name: 'Log of mission msn-sd-impl-1' });
    expect(log).toHaveTextContent('<b>Markup in output is shown as text.</b>');
    expect(log.querySelector('b')).toBeNull();
    expect(await screen.findByRole('list', { name: 'Task events, newest first' })).toBeInTheDocument();
    first.unmount();

    renderApp(new DemoRuntimeAdapter(), '/control?facet=execution&task=task-sd-plan&run=run-sd-0142');
    const results = await screen.findByRole('list', { name: 'Deliverables of this task' });
    await user.click(within(results).getByRole('link', { name: /Implementation plan/ }));
    expect(tab(/Deliverables/)).toHaveAttribute('aria-selected', 'true');
    const content = await screen.findByTestId('deliverable-content');
    expect(content).toHaveTextContent('Implementation plan v2');
    expect(screen.getByRole('list', { name: 'Versions, newest first' }).children).toHaveLength(2);
    const origin = screen.getByRole('list', { name: 'Origin, from plan to result' });
    expect(within(origin).getByRole('link', { name: /msn-sd-plan-1/ })).toHaveAttribute('href', expect.stringContaining('/control?facet=execution&'));
    expect(within(origin).getByRole('link', { name: /Task/ })).toHaveAttribute('href', expect.stringContaining('task=task-sd-plan'));
  });

  it('never renders deliverable text as HTML', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?facet=deliverables&deliverable=dlv-discovery-1');
    const content = await screen.findByTestId('deliverable-content');
    expect(content.textContent).toContain('<script>alert(1)</script>');
    expect(content.querySelector('script')).toBeNull();
  });

  it('pages the deliverables index', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=deliverables');
    await user.click(screen.getByRole('button', { name: 'Deliverables index' }));
    const panel = within(screen.getByRole('complementary', { name: 'Deliverables index' }));
    await panel.findByRole('list', { name: 'Deliverables' });
    expect(panel.getByTestId('page-status')).toHaveTextContent('Showing 50 of 93 deliverables');
    await user.click(panel.getByRole('button', { name: /Load more/ }));
    await waitFor(() => expect(panel.getByTestId('page-status')).toHaveTextContent('Showing 93 of 93 deliverables'));
  });

  it('ignores an unknown facet and invalid ids in the address', async () => {
    renderApp(new DemoRuntimeAdapter(), '/control?facet=%3Cscript%3E&task=%3Cimg%20src%3Dx%3E');
    expect(tab(/Process/)).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('region', { name: 'Current selection' })).toBeNull();
    expect(document.querySelector('img, script[src]')).toBeNull();
  });
});

describe('Control center degraded states (live runtime without the new endpoints)', () => {
  it('Process still draws the run, and says the template is not available', async () => {
    renderApp(new LiveLikeAdapter(), '/control?facet=process&run=run-sd-0142');
    expect(await screen.findByTestId('process-canvas')).toBeInTheDocument();
    const gap = await screen.findByTestId('backend-gap');
    expect(gap).toHaveTextContent('Not available from this runtime yet');
    expect(gap).toHaveTextContent('GET /workflows/{workflowId}/definition');
  });

  it('Execution shows real missions and a gap for logs, with no invented lines', async () => {
    renderApp(new LiveLikeAdapter(), '/control?facet=execution&task=task-sd-implement');
    const detail = await within(screen.getByRole('complementary', { name: 'Inspector' })).findByTestId('execution-detail');
    expect(within(detail).getByRole('list', { name: 'Missions' })).toHaveTextContent('msn-sd-impl-1');
    expect(await screen.findByTestId('backend-gap')).toHaveTextContent('GET /missions/{id}/log');
    expect(screen.queryByRole('list', { name: /Log of mission/ })).toBeNull();
  });

  it('Deliverables explains the missing index and falls back to the task deliverables the runtime reports', async () => {
    renderApp(new LiveLikeAdapter(), '/control?facet=deliverables&task=task-sd-plan');
    expect(await screen.findByTestId('backend-gap')).toHaveTextContent('GET /deliverables');
    const list = await screen.findByRole('list', { name: 'Task deliverables' });
    expect(list).toHaveTextContent('Implementation plan');
    expect(within(screen.getByRole('tabpanel')).queryByRole('list', { name: 'Deliverables' })).toBeNull();
  });

  it('a runtime that does not answer shows errors, not data, in every region', async () => {
    const user = userEvent.setup();
    const { adapter } = fakeHttp({});
    renderApp(adapter, '/control?facet=dependencies');
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0);
    expect(screen.queryByRole('group', { name: 'Task dependency graph' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Latest events' }));
    expect(await screen.findByText(/The runtime did not return its event timeline/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Latest events, newest first' })).toBeNull();
  });

  it('the HTTP adapter sends no request for the deliverables index on the Deliverables facet', async () => {
    const { adapter, fetchImpl } = fakeHttp({});
    renderApp(adapter, '/control?facet=deliverables');
    expect(await screen.findByTestId('backend-gap')).toHaveTextContent('GET /deliverables');
    expect(fetchImpl.mock.calls.map((c) => String(c[0]))).not.toContainEqual(expect.stringMatching(/\/deliverables(\?|$)/));
  });
});
