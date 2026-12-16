// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Visible AI task runs (live panel, attempts, cancel), the start control disabled with the
// runtime's precise reason, and the mapping of executions and startability. Backend is a route table.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { ExecutionPanel, TaskRunControl, durationText, runningHeadline } from '../src/components/tasks/TaskRun';
import { ApiResponseError } from '../src/services/api/errors';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { mapExecution, mapStartability, mapTaskDetail } from '../src/services/api/mappers';
import type { TaskDetail } from '../src/types/domain';
import { fakeHttp, jsonResponse, renderApp } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const TOKEN_SESSION = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
const STATUS = { available: true, version: '2.1.0', capabilities: { events: true, approvalDecisions: true, missions: true, webAuth: true, agentQuestions: false, taskRuns: true, executionCancel: true } };
const T0 = Date.parse('2026-12-13T10:00:00Z');
const iso = (ms: number) => new Date(T0 + ms).toISOString();

const RUNNING_RAW = {
  id: 'exe-1', taskId: 'task-1', taskTitle: 'Clarify', taskType: 'analysis', executor: 'ai', status: 'RUNNING', actor: 'web:owner',
  startedAt: iso(0), updatedAt: iso(120000), finishedAt: null, maxAttempts: 6,
  selection: { executor: 'ai', provider: null, mode: 'auto', reason: 'no keyed AI provider and no agent available; using the configured local provider', keyedProviders: [], localProviders: ['ollama'], agentUnavailable: 'claude-code: not authenticated' },
  current: { attempt: 2, provider: 'ollama', model: 'qwen3:8b', role: 'primary', startedAt: iso(90000) },
  attempts: [
    { attempt: 1, provider: 'ollama', model: 'qwen3:8b', role: 'primary', status: 'invalid-output', startedAt: iso(0), finishedAt: iso(90000), durationMs: 90000, errorClass: 'INVALID_OUTPUT', error: 'output did not match the schema', issues: ['missing summary'] },
    { attempt: 2, provider: 'ollama', model: 'qwen3:8b', role: 'primary', status: 'running', startedAt: iso(90000), finishedAt: null, durationMs: null, errorClass: null, error: null, issues: [] },
  ],
  missionId: null, cancellable: true, cancelUnavailableReason: null, cancelRequested: null, errorClass: null, error: null, taskOutcome: null, approvalId: null,
  secretField: 'sk-should-not-pass',
};

function detail(extra: Record<string, unknown> = {}): TaskDetail {
  return mapTaskDetail({ task: { id: 'task-1', title: 'Clarify', status: 'READY', type: 'analysis' }, notTracked: [], ...extra });
}

function harness(routes: Record<string, unknown | ((init?: RequestInit, path?: string) => Response)>) {
  const http = fakeHttp({ '/runtime/status': STATUS, '/session': HUMAN, ...routes });
  const posts = () => http.fetchImpl.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'POST')
    .map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), headers: (i as RequestInit).headers as Record<string, string> }));
  return { ...http, posts };
}

const wrap = (adapter: HttpRuntimeAdapter, ui: React.ReactNode) => render(<MemoryRouter><RuntimeProvider adapter={adapter}>{ui}</RuntimeProvider></MemoryRouter>);

describe('execution and startability mappers', () => {
  it('maps an execution through a whitelist and refuses a bad id', () => {
    const x = mapExecution(RUNNING_RAW);
    expect(x).toMatchObject({ id: 'exe-1', taskId: 'task-1', executor: 'ai', status: 'RUNNING', maxAttempts: 6, cancellable: true });
    expect(x.current).toMatchObject({ attempt: 2, provider: 'ollama', model: 'qwen3:8b' });
    expect(x.attempts.map((a) => a.status)).toEqual(['invalid-output', 'running']);
    expect(JSON.stringify(x)).not.toContain('sk-should-not-pass');
    expect(mapExecution({ ...RUNNING_RAW, status: 'WEIRD', attempts: [{ status: 'odd' }] })).toMatchObject({ status: 'FAILED', attempts: [{ status: 'failed' }] });
    for (const bad of ['../x', 'exe-<b>', 7, null]) expect(() => mapExecution({ ...RUNNING_RAW, id: bad })).toThrow();
  });

  it('maps startability defensively and a legacy task detail without the new fields', () => {
    const s = mapStartability({ canStart: false, code: 'DEPENDENCIES', reason: 'Waiting for 1 task', blockingTasks: [{ id: 'task-0', title: 'Setup', status: 'RUNNING' }, { id: '../evil' }], approvalId: 'javascript:x', executor: 'ai' });
    expect(s).toMatchObject({ canStart: false, code: 'DEPENDENCIES', action: 'start', approvalId: null });
    expect(s?.blockingTasks).toEqual([{ id: 'task-0', title: 'Setup', status: 'RUNNING', missing: false }]);
    expect(mapStartability({ code: 'SOMETHING_NEW' })?.code).toBe('UNKNOWN');
    expect(mapStartability(null)).toBeNull();
    const legacy = mapTaskDetail({ task: { id: 'task-1', status: 'READY' } });
    expect(legacy).toMatchObject({ startability: null, executionPlan: null, executions: [], executionsTotal: 0 });
    const d = detail({ executions: [RUNNING_RAW, { id: 'bad id' }], executionsTotal: 3 });
    expect(d.executions.map((x) => x.id)).toEqual(['exe-1']);
  });

  it('a 409 NOT_STARTABLE answer carries the structured reason', async () => {
    const { adapter } = harness({
      '/tasks/task-1/run': () => jsonResponse({ error: { code: 'NOT_STARTABLE', message: 'Waiting for task-0' }, startability: { canStart: false, code: 'DEPENDENCIES', reason: 'Waiting for task-0', blockingTasks: [{ id: 'task-0', title: 'Setup', status: 'READY' }] } }, 409),
    });
    const err = await adapter.startTaskMission('task-1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiResponseError);
    expect((err as ApiResponseError).code).toBe('NOT_STARTABLE');
    expect((err as ApiResponseError).startability?.blockingTasks[0].id).toBe('task-0');
  });
});

describe('live run panel', () => {
  it('reads like the runtime: provider, model, attempt of N and elapsed time', () => {
    expect(durationText(5000)).toBe('5 s');
    expect(durationText(90000)).toBe('1 min 30 s');
    expect(durationText(3600000 + 5 * 60000)).toBe('1 h 5 min');
    const x = mapExecution(RUNNING_RAW);
    expect(runningHeadline(x, T0 + 180000)).toBe('Running with Ollama qwen3:8b, attempt 2 of up to 6, 1 min 30 s');
    expect(runningHeadline({ ...x, current: null }, T0 + 4000)).toMatch(/^Preparing the run .*4 s$/);
    const agent = mapExecution({ ...RUNNING_RAW, executor: 'agent', selection: { executor: 'agent', provider: 'claude-code', reason: 'no keyed AI provider' }, current: { attempt: 1, provider: 'claude-code', startedAt: iso(0) }, missionId: 'msn-abc' });
    expect(runningHeadline(agent, T0 + 61000)).toBe('Running as a read-only Claude Code mission, 1 min 1 s');
  });

  it('shows the outcome history and cancels through the authenticated, CSRF-protected endpoint', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = harness({ '/executions/exe-1/cancel': { ...RUNNING_RAW, cancelRequested: { by: 'web:owner', at: iso(1) } } });
    const onChanged = vi.fn();
    wrap(adapter, <ExecutionPanel execution={mapExecution(RUNNING_RAW)} canAct onChanged={onChanged} />);
    const panel = screen.getByTestId('execution-panel');
    expect(within(panel).getByTestId('execution-headline')).toHaveTextContent(/Running with Ollama qwen3:8b, attempt 2 of up to 6/);
    expect(panel).toHaveTextContent(/no keyed AI provider and no agent available/);
    const attempts = within(panel).getByRole('list', { name: 'Attempts' });
    expect(attempts).toHaveTextContent(/Attempt 1.*invalid output.*after 1 min 30 s/);
    expect(attempts).toHaveTextContent(/output did not match the schema/);
    await user.click(within(panel).getByRole('button', { name: 'Cancel run' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const p = posts().find((x) => x.path === '/executions/exe-1/cancel');
    expect(p?.headers['X-CSRF-Token']).toBe(CSRF);
    expect(p?.headers['X-Bootstrap-Intent']).toBe('mission');
  });

  it('disables cancel with the reason when the run is held by another process or the viewer cannot act', () => {
    const { adapter } = harness({});
    const other = mapExecution({ ...RUNNING_RAW, cancellable: false, cancelUnavailableReason: 'This run is executing in another process (the CLI); cancel it there.' });
    const { unmount } = wrap(adapter, <ExecutionPanel execution={other} canAct />);
    expect(screen.getByRole('button', { name: 'Cancel run' })).toBeDisabled();
    expect(screen.getByText(/executing in another process/)).toBeInTheDocument();
    unmount();
    wrap(adapter, <ExecutionPanel execution={mapExecution(RUNNING_RAW)} canAct={false} />);
    expect(screen.getByRole('button', { name: 'Cancel run' })).toBeDisabled();
    expect(screen.getByText('Sign in to cancel runs.')).toBeInTheDocument();
  });

  it('a finished run states its outcome and links the approval it stopped on', () => {
    const { adapter } = harness({});
    const blocked = mapExecution({ ...RUNNING_RAW, status: 'BLOCKED', current: null, finishedAt: iso(2000), errorClass: 'APPROVAL_REQUIRED', error: 'agent.execute needs approval', approvalId: 'apr-7', executor: 'agent', selection: { executor: 'agent', provider: 'codex', reason: 'no keyed AI provider; Codex is authenticated' } });
    wrap(adapter, <ExecutionPanel execution={blocked} canAct={false} />);
    expect(screen.getByTestId('execution-headline')).toHaveTextContent(/Stopped before running after 2 s/);
    expect(screen.getByRole('link', { name: 'Open approval apr-7' })).toHaveAttribute('href', '/approvals?id=apr-7');
    expect(screen.getByTestId('execution-panel')).toHaveTextContent(/read-only Codex mission: no keyed AI provider; Codex is authenticated/);
    expect(screen.queryByRole('button', { name: 'Cancel run' })).toBeNull();
  });
});

describe('start control', () => {
  it('is disabled with the dependency reason and links the blocking task', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = harness({});
    const onSelect = vi.fn();
    const d = detail({ task: { id: 'task-2', title: 'Decompose', status: 'BLOCKED', type: 'planning' }, startability: { canStart: false, code: 'DEPENDENCIES', reason: 'Waiting for 1 unfinished dependency: Clarify (running).', executor: 'ai', blockingTasks: [{ id: 'task-1', title: 'Clarify', status: 'RUNNING' }] } });
    wrap(adapter, <TaskRunControl detail={d} onSelect={onSelect} />);
    const button = await screen.findByRole('button', { name: 'Start task' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Waiting for 1 unfinished dependency/);
    await user.click(within(screen.getByRole('list', { name: 'Blocking tasks' })).getByRole('button', { name: 'Clarify' }));
    expect(onSelect).toHaveBeenCalledWith('task-1');
    expect(posts()).toHaveLength(0);
  });

  it('links the pending approval and the CLI command, and is disabled for CLI-only tasks', () => {
    const { adapter } = harness({});
    const { unmount } = wrap(adapter, <TaskRunControl detail={detail({ task: { id: 'task-3', status: 'BLOCKED', type: 'gate' }, startability: { canStart: false, code: 'APPROVAL_PENDING', reason: 'Waiting for the human decision on approval apr-3.', executor: 'gate', approvalId: 'apr-3', command: 'bootstrap approve apr-3' } })} />);
    expect(screen.getByRole('button', { name: 'Request the decision' })).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Open approval apr-3' })).toHaveAttribute('href', '/approvals?id=apr-3');
    expect([...document.querySelectorAll('code')].some((c) => c.textContent === 'bootstrap approve apr-3')).toBe(true);
    unmount();
    wrap(adapter, <TaskRunControl detail={detail({ task: { id: 'task-4', status: 'READY', type: 'validation' }, startability: { canStart: false, code: 'CLI_ONLY', reason: 'Validation tasks run their commands on this machine; start them from the CLI.', executor: 'validation', command: 'bootstrap task run task-4' } })} />);
    expect(screen.getByRole('button', { name: 'Start task' })).toBeDisabled();
    expect(screen.getByText(/start them from the CLI/)).toBeInTheDocument();
  });

  it('starts a READY AI task, says who will run it, and shows the outcome', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = harness({ '/tasks/task-1/run': { status: 'RUNNING', reason: 'Running with the AI provider layer.', executionId: 'exe-9', executor: 'ai' } });
    const d = detail({ startability: { canStart: true, code: 'READY', reason: null, executor: 'ai' }, executionPlan: { executor: 'agent', provider: 'claude-code', mode: 'auto', reason: 'no keyed AI provider is configured; Claude Code is available', keyedProviders: [], localProviders: ['ollama'] } });
    wrap(adapter, <TaskRunControl detail={d} />);
    expect(screen.getByTestId('execution-plan')).toHaveTextContent(/read-only Claude Code mission.*agent\.execute approval.*no keyed AI provider is configured/);
    const button = await screen.findByRole('button', { name: 'Start (read-only Claude Code mission)' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent(/The runtime answered: RUNNING\. Running with the AI provider layer\./);
    const p = posts().find((x) => x.path === '/tasks/task-1/run');
    expect(p?.headers['X-CSRF-Token']).toBe(CSRF);
  });

  it('a refused start shows the structured reason with the blocking task', async () => {
    const user = userEvent.setup();
    const { adapter } = harness({
      '/tasks/task-1/run': () => jsonResponse({ error: { code: 'NOT_STARTABLE', message: 'Waiting for 1 unfinished dependency: Setup (ready).' }, startability: { canStart: false, code: 'DEPENDENCIES', reason: 'Waiting for 1 unfinished dependency: Setup (ready).', executor: 'ai', blockingTasks: [{ id: 'task-0', title: 'Setup', status: 'READY' }] } }, 409),
    });
    wrap(adapter, <TaskRunControl detail={detail({ startability: { canStart: true, code: 'READY', reason: null, executor: 'ai' } })} />);
    const button = await screen.findByRole('button', { name: 'Start task' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Cannot start: Waiting for 1 unfinished dependency: Setup (ready).');
    expect(within(alert).getByRole('link', { name: 'Setup' })).toHaveAttribute('href', '/tasks?id=task-0');
  });

  it('a retry within budget is offered as Retry task; the read-only token cannot start', async () => {
    const { adapter } = harness({ '/session': TOKEN_SESSION });
    wrap(adapter, <TaskRunControl detail={detail({ task: { id: 'task-1', status: 'FAILED', type: 'analysis' }, startability: { canStart: true, code: 'RETRY', reason: 'The last attempt failed; retrying returns it to READY (attempt 2 of 3).', action: 'retry', executor: 'ai' } })} />);
    const button = await screen.findByRole('button', { name: 'Retry task' });
    expect(button).toBeDisabled();
    expect(await screen.findByText(/Sign in to start tasks/)).toBeInTheDocument();
  });

  it('while running, the live panel replaces the start button', async () => {
    const { adapter } = harness({});
    wrap(adapter, <TaskRunControl detail={detail({ task: { id: 'task-1', status: 'RUNNING', type: 'analysis' }, startability: { canStart: false, code: 'RUNNING', reason: 'This task is already running.', executor: 'ai', executionId: 'exe-1' }, executions: [RUNNING_RAW], executionsTotal: 1 })} />);
    expect(screen.getByTestId('execution-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('start-task')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Cancel run' })).toBeEnabled();
  });
});

describe('task drawer', () => {
  it('shows the Run block with the disabled start and its reason, for statuses beyond READY', async () => {
    const task = { id: 'task-2', title: 'Decompose', status: 'BLOCKED', type: 'planning', dependencies: ['task-1'], updatedAt: iso(0), createdAt: iso(0) };
    const { adapter } = harness({
      '/tasks': { items: [task, { id: 'task-1', title: 'Clarify', status: 'RUNNING', type: 'analysis', updatedAt: iso(0), createdAt: iso(0) }], total: 2, limit: 500, nextCursor: null },
      '/tasks/task-2': { task, notTracked: [], startability: { canStart: false, code: 'DEPENDENCIES', reason: 'Waiting for 1 unfinished dependency: Clarify (running).', executor: 'ai', blockingTasks: [{ id: 'task-1', title: 'Clarify', status: 'RUNNING' }] }, executions: [], executionsTotal: 0 },
      '/tasks/task-2/history': { items: [], total: 0, limit: 20, nextCursor: null },
    });
    renderApp(adapter, '/tasks?id=task-2');
    const run = await screen.findByTestId('task-run');
    expect(within(run).getByRole('button', { name: 'Start task' })).toBeDisabled();
    expect(run).toHaveTextContent(/Waiting for 1 unfinished dependency: Clarify \(running\)/);
  });
});
