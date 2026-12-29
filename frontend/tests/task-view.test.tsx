// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { mapTaskDetail, mapTaskGraph } from '../src/services/api/mappers';
import { buildTaskDetail, buildTaskGraph, dependentCounts, detectCycles, explainTask, graphAsTree, isBlocked, layoutGraph, paths } from '../src/utils/taskGraph';
import type { Task, TaskDetail } from '../src/types/domain';
import { demoTasks } from '../src/services/demo/demo-data';
import { fakeHttp, renderApp } from './helpers';
import { ReportReader } from '../src/components/shared/DeliverableReader';

const mk = (id: string, status: Task['status'], dependencies: string[] = [], extra: Partial<Task> = {}): Task => ({
  id, title: id, objective: '', projectId: 'p', type: 'generic', mode: 'GENERIC_MODE', status, priority: 50, assignedAgent: null, provider: null,
  dependencies, expectedOutputs: [], acceptanceCriteria: [], workflowRunId: null, attempts: 0, history: [], createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra,
});
const detail = (all: Task[], id: string, extra: Partial<Parameters<typeof buildTaskDetail>[2]> = {}): TaskDetail =>
  buildTaskDetail(all, id, { approvals: [], missions: [], deliverables: [], ...extra });

describe('why a task is blocked (pure)', () => {
  // a (BLOCKED, awaiting approval) <- b (BLOCKED deps) <- c (BLOCKED deps); x COMPLETED <- c
  const all = [
    mk('task-a', 'BLOCKED', [], { blockedReason: 'awaiting approval apr-1 (deploy on prod)' }),
    mk('task-b', 'BLOCKED', ['task-a'], { blockedReason: 'dependencies' }),
    mk('task-x', 'COMPLETED'),
    mk('task-c', 'BLOCKED', ['task-b', 'task-x'], { blockedReason: 'dependencies' }),
  ];
  it('lists unmet dependencies only, with the transitive root cause', () => {
    const e = explainTask(detail(all, 'task-c'));
    expect(e.stuck).toBe(true);
    expect(e.reasons[0].kind).toBe('dependencies');
    expect(e.reasons[0].tasks?.map((t) => t.id)).toEqual(['task-b']);
    expect(e.rootCauses.map((t) => t.id)).toEqual(['task-a']);
    expect(e.reasons[0].command).toBe('kelvyron task unblock task-c');
  });
  it('names the pending approval from the recorded reason, as an intervention with the CLI command', () => {
    const e = explainTask(detail(all, 'task-a'));
    const r = e.reasons.find((x) => x.kind === 'approval')!;
    expect(r.approvalId).toBe('apr-1'); expect(r.needsPerson).toBe(true);
    expect(r.command).toBe('kelvyron approval grant apr-1');
  });
  it('a task whose agent asked a question is answered, not unblocked', () => {
    const t = [mk('task-q', 'BLOCKED', [], { blockedReason: 'agent question (mission msn-1)' })];
    const question = { text: 'hello?', filesNeeded: ['a.test.js'], filesAllowed: [], missionId: 'msn-1', askedAt: null, open: true, answer: null, answeredAt: null, answeredBy: null };
    const e = explainTask({ ...detail(t, 'task-q'), question });
    expect(e.reasons.map((r) => [r.kind, r.command])).toEqual([['question', 'kelvyron task answer task-q --text ANSWER [--allow-files]']]);
  });
  it('reports missing dependencies, provider problems, failed missions and the retry budget', () => {
    const t = [mk('task-m', 'BLOCKED', ['task-gone'], { blockedReason: 'provider unavailable: no API key' })];
    const e = explainTask(detail(t, 'task-m', { missions: [{ id: 'msn-1', status: 'FAILED', provider: 'codex', kind: null, reason: 'sandbox', createdAt: null, updatedAt: null, taskId: 'task-m' } as never] }));
    expect(e.reasons.map((r) => r.kind)).toEqual(['missing-dependency', 'mission', 'provider']);
    const failed = detail([mk('task-f', 'FAILED', [], { attempts: 3 })], 'task-f');
    expect(explainTask(failed).reasons.map((r) => r.kind)).toEqual(['validation', 'retries-exhausted']);
    const retry = detail([mk('task-r', 'FAILED', [], { attempts: 1 })], 'task-r');
    expect(explainTask(retry).reasons.find((r) => r.kind === 'failed')?.command).toBe('kelvyron task retry task-r');
  });
  it('a task in review waits for a human decision; a ready task is not stuck', () => {
    expect(explainTask(detail([mk('task-g', 'REVIEW', [], { type: 'gate' })], 'task-g')).reasons[0]).toMatchObject({ kind: 'human-review', needsPerson: true, command: 'kelvyron task review task-g --accept' });
    expect(explainTask(detail([mk('task-ok', 'READY')], 'task-ok'))).toEqual({ stuck: false, reasons: [], rootCauses: [] });
  });
  it('counts dependents and the blocked-only filter uses loaded data only', () => {
    expect(dependentCounts(all).get('task-a')).toBe(1);
    expect(dependentCounts(all).get('task-x')).toBe(1);
    const byId = new Map(all.map((t) => [t.id, t]));
    expect(isBlocked(mk('task-n', 'READY', ['task-a']), byId)).toBe(true);
    expect(isBlocked(mk('task-n', 'READY', ['task-not-loaded']), byId)).toBe(false);
    expect(isBlocked(mk('task-n', 'COMPLETED', ['task-a']), byId)).toBe(false);
  });
});

describe('the report of a task', () => {
  const raw = (report: unknown) => ({ task: { id: 'task-r', title: 'r', status: 'COMPLETED' }, report });
  it('is mapped with its invisible characters shown, and is null when nothing was written', () => {
    expect(mapTaskDetail(raw({ text: 'a\u202eb', truncated: true })).report).toEqual({ text: 'a\\u{202E}b', truncated: true });
    for (const none of [undefined, null, { text: '' }]) expect(mapTaskDetail(raw(none)).report).toBeNull();
  });
  it('keeps the lines of command outputs, and offers the raw text', async () => {
    render(<ReportReader text={'sha256sum x\n4f2a91  x'} truncated />);
    const box = screen.getByTestId('task-report');
    expect(within(box).getByTestId('rich-text').querySelector('p')!.textContent).toBe('sha256sum x\n4f2a91  x');
    expect(box.textContent).toMatch(/Only the beginning is shown/);
    await userEvent.click(within(box).getByRole('button', { name: 'Raw text' }));
    expect(box.querySelector('pre')!.textContent).toBe('sha256sum x\n4f2a91  x');
  });
});

describe('graph layout and cycles (pure)', () => {
  it('detects cycles and self loops, not plain chains', () => {
    expect(detectCycles(['a', 'b', 'c'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }])).toEqual([]);
    expect(detectCycles(['a', 'b', 'c', 'd'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }, { from: 'c', to: 'd' }])).toEqual([['a', 'b', 'c']]);
    expect(detectCycles(['s'], [{ from: 's', to: 's' }])).toEqual([['s']]);
  });
  it('lays dependencies left of their dependents, with layers from the longest path', () => {
    const l = layoutGraph(['a', 'b', 'c', 'd'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'c' }, { from: 'a', to: 'd' }]);
    expect(l.layers).toEqual([['a'], ['b', 'd'], ['c']]);
    expect(l.pos.get('a')!.x).toBeLessThan(l.pos.get('b')!.x);
    expect(l.pos.get('c')!.layer).toBe(2);
    expect(l.width).toBeGreaterThan(0); expect(l.cycles).toEqual([]);
  });
  it('terminates on cycles and marks their edges', () => {
    const l = layoutGraph(['a', 'b', 'c'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }, { from: 'b', to: 'c' }]);
    expect(l.cycles).toEqual([['a', 'b']]);
    expect([...l.cycleEdges].sort()).toEqual(['a>b', 'b>a']);
    expect(l.pos.get('c')!.layer).toBe(1);
  });
  it('computes upstream and downstream paths, and the nested-list text version', () => {
    const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'x', to: 'c' }];
    const p = paths('b', edges);
    expect([...p.upstream]).toEqual(['a']); expect([...p.downstream]).toEqual(['c']);
    const nodes = ['a', 'b', 'c', 'x'].map((id) => ({ id, title: id.toUpperCase(), status: 'READY' as const, priority: 0, assignedAgent: null, blockedReason: null, dependencies: [], workflowRunId: null }));
    const tree = graphAsTree({ nodes, edges });
    expect(tree.map((n) => n.id)).toEqual(['a', 'x']);
    expect(tree[0].children[0].children[0].id).toBe('c');
    expect(tree[1].children[0]).toMatchObject({ id: 'c', repeat: true });
    const cyc = graphAsTree({ nodes: nodes.slice(0, 2), edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] });
    expect(cyc.length).toBe(1);
  });
  it('builds the graph like the API: missing dependencies, focus and cap', () => {
    const g = buildTaskGraph(demoTasks, { focus: 'task-sd-verify', depth: 1 });
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['task-sd-implement', 'task-sd-review', 'task-sd-verify']);
    expect(buildTaskGraph(demoTasks).missing).toEqual([{ from: 'task-ops-index-v0', to: 'task-ops-runbook' }]);
    const many = Array.from({ length: 520 }, (_, i) => mk(`task-${i}`, 'READY'));
    const big = buildTaskGraph(many);
    expect(big.truncated).toBe(true); expect(big.nodes).toHaveLength(500);
  });
});

describe('mappers for the task endpoints', () => {
  it('maps the detail and graph defensively', () => {
    const d = mapTaskDetail({ task: { id: 'task-1', status: 'BLOCKED', inputs: { k: 'SECRET' }, validation: { status: 'ok' } }, dependsOn: [{ id: 'task-0', missing: true }], notTracked: ['deadline'] });
    expect(JSON.stringify(d)).not.toContain('SECRET');
    expect(d.task.validation.status).toBe('UNKNOWN');
    expect(d.dependsOn[0]).toMatchObject({ id: 'task-0', missing: true, status: null });
    expect(() => mapTaskDetail({})).toThrow();
    const g = mapTaskGraph({ nodes: [{ id: 'task-1', status: 'nope' }], edges: [{ from: 'a', to: 'b' }], truncated: 'yes' });
    expect(g.nodes[0].status).toBe('DRAFT'); expect(g.truncated).toBe(false);
  });
  it('the HTTP adapter refuses an invalid task id before any request', async () => {
    const { adapter, fetchImpl } = fakeHttp({});
    await expect(adapter.getTask('../etc')).rejects.toThrow(/Invalid task id/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('Tasks view modes (demo)', () => {
  it('switches between list and Kanban through the URL, and links the dependency map into the Control center', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    await screen.findByRole('region', { name: 'Tasks' });
    await user.click(screen.getByRole('button', { name: 'Kanban' }));
    const board = await screen.findByRole('region', { name: 'Kanban board' });
    expect(within(board).getByRole('heading', { name: /^Blocked/ })).toBeInTheDocument();
    expect(within(board).getByRole('button', { name: /^SD-IMPLEMENT .*blocks 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dependencies' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Task dependency graph' })).toBeNull();
    // Finished columns start as narrow rails with their count, and open on demand.
    expect(within(board).queryByRole('list', { name: 'Completed column' })).toBeNull();
    await user.click(within(board).getByRole('button', { name: /^Show the Completed column \(\d+\)$/ }));
    expect(within(board).getByRole('list', { name: 'Completed column' })).toBeInTheDocument();
    await user.click(within(board).getByRole('button', { name: 'Collapse' }));
    expect(within(board).queryByRole('list', { name: 'Completed column' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Detailed list' }));
    expect(await screen.findByRole('region', { name: 'Tasks' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Dependency map in the Control center' }));
    expect(await screen.findByRole('group', { name: 'Task dependency graph' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Dependencies/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Missing dependencies');
  });
  it('the graph has a text alternative and keyboard navigation, and focuses on a task', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies');
    const svg = await screen.findByRole('group', { name: 'Task dependency graph' });
    await user.click(screen.getByRole('button', { name: 'Text view' }));
    const list = screen.getByRole('list', { name: 'Dependency graph as a list' });
    expect(within(list).getAllByRole('button', { name: 'Discover billing-api codebase' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('group', { name: 'Task dependency graph' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Text view' }));
    expect(svg).not.toBeInTheDocument();
    const graph = screen.getByRole('group', { name: 'Task dependency graph' });
    const verify = graph.querySelector<SVGGElement>('[data-node="task-sd-verify"]')!;
    verify.focus();
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement?.getAttribute('data-node')).toBe('task-sd-implement');
    await user.keyboard('f');
    await waitFor(() => expect(document.querySelectorAll('[data-node]').length).toBeLessThan(10));
    expect(screen.getByText(/Neighbourhood of/)).toHaveTextContent('task-sd-implement');
  });
  it('filters by agent, priority and blocked only, kept in the URL', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks?blocked=1&priority=medium');
    await screen.findByRole('region', { name: 'Tasks' });
    const rows = [...document.querySelectorAll<HTMLElement>('[data-ticket-row]')].map((r) => r.dataset.ticketRow);
    expect(rows).toEqual(expect.arrayContaining(['task-sd-verify', 'task-sd-review']));
    expect(rows).not.toContain('task-sd-implement');
    expect(screen.getByTestId('search-scope')).toBeInTheDocument();
  });
  it('the drawer explains why a task is blocked, its downstream tasks and the gaps', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks?id=task-sd-verify');
    const insight = await screen.findByTestId('task-insight');
    expect(within(insight).getByRole('heading', { name: 'Why this task is blocked' })).toBeInTheDocument();
    expect(within(insight).getByRole('list', { name: 'Reasons' })).toHaveTextContent('Implement invoice export endpoint');
    expect(within(insight).getByRole('heading', { name: 'Blocks 1 task' })).toBeInTheDocument();
    expect(insight).toHaveTextContent('Deadline');
    expect(within(insight).getByTestId('deadline')).toHaveTextContent(/^Due in /);
    expect(await within(insight).findByText('No change recorded.')).toBeInTheDocument();
  });
  it('the change history is paged from the runtime', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks?id=task-sd-implement');
    const insight = await screen.findByTestId('task-insight');
    expect(await within(insight).findByText(/Showing \d+ of \d+ changes/)).toBeInTheDocument();
    expect(within(insight).getByRole('list', { name: 'Change history' })).toHaveTextContent('moved it from Ready to Running');
  });
  it('a failed task shows the failed mission and its intervention', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks?id=task-cr-review');
    const insight = await screen.findByTestId('task-insight');
    expect(insight).toHaveTextContent('codex mission failed closed');
    expect(insight).toHaveTextContent('kelvyron task retry task-cr-review');
  });
  it('the intervention counter uses the attention summary, like the Brief', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    expect(await screen.findByTestId('intervention-count')).toHaveTextContent('3 approvals waiting, 1 safety check failed, 1 other item waiting, 1 task waiting for a human review');
    // The review waiting in GET /attention "work" is the one counted from REVIEW: not counted twice.
  });
});

describe('Dependencies facet of the Control center (former Dependency Explorer)', () => {
  it('shows the graph, parallel waves and the blockers ranking, and selects through the shared ?task=', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies');
    expect(await screen.findByRole('group', { name: 'Task dependency graph' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Execution waves' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Waves and blockers' }));
    const waves = screen.getByRole('list', { name: 'Execution waves' });
    expect(screen.getByRole('list', { name: 'Blockers, most impact first' })).toBeInTheDocument();
    await user.click(within(waves).getAllByRole('button')[0]);
    expect(await screen.findByTestId('task-insight')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Current selection' }).querySelector('[data-trace="task"]')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Follow its execution' })).toHaveAttribute('href', expect.stringMatching(/^\/control\?facet=execution&/));
  });

  it('focuses on a task with a depth kept in the URL, and ignores invalid focus ids', async () => {
    const user = userEvent.setup();
    const first = renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies&focus=task-sd-implement&depth=1');
    expect(await screen.findByText(/Neighbourhood of/)).toHaveTextContent('task-sd-implement');
    expect(screen.getByRole('combobox', { name: /Depth/ })).toHaveValue('1');
    await user.click(screen.getByRole('button', { name: 'Show the whole graph' }));
    expect(screen.queryByText(/Neighbourhood of/)).toBeNull();
    first.unmount();
    renderApp(new DemoRuntimeAdapter(), '/control?facet=dependencies&focus=%3Cimg%20src%3Dx%3E&depth=99');
    expect(await screen.findByRole('group', { name: 'Task dependency graph' })).toBeInTheDocument();
    expect(screen.queryByText(/Neighbourhood of/)).toBeNull();
    expect(document.querySelector('img')).toBeNull();
  });

});
