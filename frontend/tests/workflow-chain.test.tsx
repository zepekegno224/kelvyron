// "Run the workflow" (chain started from the web) and the automatic resumption after a web approval:
// mappers, adapter calls and the run page control. Backend is a route table.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { RunChain } from '../src/components/workflows/RunChain';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { OperationUnavailableError } from '../src/services/api/errors';
import { mapChainResult, mapWorkflowRun } from '../src/services/api/mappers';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import type { WorkflowRun } from '../src/types/domain';
import { fakeHttp, jsonResponse } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const TOKEN_SESSION = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
const STATUS = { available: true, version: '2.1.0', capabilities: { events: true, approvalDecisions: true, missions: true, webAuth: true, taskRuns: true, executionCancel: true, workflowRuns: true } };

const run = (extra: Record<string, unknown> = {}): WorkflowRun => mapWorkflowRun({ id: 'run-abc-1', workflowId: 'software-delivery', name: 'Software delivery', status: 'BLOCKED', stages: [], ...extra });

function harness(routes: Record<string, unknown | ((init?: RequestInit, path?: string) => Response)>, session: unknown = HUMAN) {
  const http = fakeHttp({ '/runtime/status': STATUS, '/session': session, ...routes });
  const posts = () => http.fetchImpl.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'POST')
    .map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), headers: (i as RequestInit).headers as Record<string, string> }));
  return { ...http, posts };
}
const wrap = (adapter: HttpRuntimeAdapter | DemoRuntimeAdapter, r: WorkflowRun) => render(<MemoryRouter><RuntimeProvider adapter={adapter}><RunChain run={r} /></RuntimeProvider></MemoryRouter>);

describe('workflow chain mappers', () => {
  it('keeps only an active chain, with a known trigger and a valid date', () => {
    expect(run({ chain: { active: true, startedAt: '2026-12-14T01:00:00.000Z', trigger: 'approval' } }).chain).toEqual({ active: true, startedAt: '2026-12-14T01:00:00.000Z', trigger: 'approval' });
    expect(run({ chain: { active: true, startedAt: 'nope', trigger: '<b>' } }).chain).toEqual({ active: true, startedAt: null, trigger: 'button' });
    for (const c of [null, undefined, 'yes', { active: 'true' }, { active: false }]) expect(run({ chain: c }).chain).toBeNull();
  });

  it('maps a chain answer through a whitelist', () => {
    expect(mapChainResult({ status: 'RUNNING', runId: 'run-abc-1', startedAt: '2026-12-14T01:00:00.000Z', readyTaskIds: ['task-1', 7, 'task-2'], extra: 'x' }))
      .toEqual({ status: 'RUNNING', runId: 'run-abc-1', startedAt: '2026-12-14T01:00:00.000Z', readyTaskIds: ['task-1', 'task-2'] });
    expect(() => mapChainResult({ status: 'DONE' })).toThrow();
  });
});

describe('workflow chain adapter', () => {
  it('posts run and stop with the mission intent and the CSRF token; refuses a bad id without a request', async () => {
    const { adapter, posts } = harness({
      '/workflow-runs/run-abc-1/run': () => jsonResponse({ status: 'RUNNING', runId: 'run-abc-1', startedAt: null, readyTaskIds: ['task-1'] }, 202),
      '/workflow-runs/run-abc-1/stop': () => jsonResponse({ status: 'STOPPING', runId: 'run-abc-1' }),
    });
    await adapter.getSession();
    expect((await adapter.runWorkflow('run-abc-1')).readyTaskIds).toEqual(['task-1']);
    expect((await adapter.stopWorkflow('run-abc-1')).status).toBe('STOPPING');
    const p = posts();
    expect(p.map((x) => x.path)).toEqual(['/workflow-runs/run-abc-1/run', '/workflow-runs/run-abc-1/stop']);
    for (const x of p) { expect(x.headers['X-Bootstrap-Intent']).toBe('mission'); expect(x.headers['X-CSRF-Token']).toBe(CSRF); }
    for (const bad of ['../x', 'run-<b>', 'task-1', '']) await expect(adapter.runWorkflow(bad)).rejects.toBeInstanceOf(OperationUnavailableError);
    expect(posts()).toHaveLength(2);
  });

  it('demo mode refuses to run or stop a workflow', async () => {
    const demo = new DemoRuntimeAdapter();
    await expect(demo.runWorkflow('run-abc-1')).rejects.toBeInstanceOf(OperationUnavailableError);
    await expect(demo.stopWorkflow('run-abc-1')).rejects.toBeInstanceOf(OperationUnavailableError);
  });

  it('a decision reports the run that continued by itself, and drops a malformed run id', async () => {
    const { bindingDigest } = await import('../src/services/auth/webauthn');
    const binding = { v: 1, kind: 'bootstrap.web.decision', rpId: 'localhost', nonce: 'n1', issuedAt: '2026-12-13T10:00:00.000Z', notAfter: '2026-12-13T10:02:00.000Z', decision: 'APPROVE',
      approval: { id: 'apr-1', action: 'decision.approve', target: 'gate:run-abc-1:plan-approval', environment: 'local', scope: 'Plan approval', class: 'SENSITIVE', context: null }, grant: { expiresInMinutes: 30, maxUses: 1 }, reason: 'plan is fine' };
    const challenge = await bindingDigest(binding as never);
    for (const [resumed, expected] of [['run-abc-1', 'run-abc-1'], ['../evil', null], [null, null]] as const) {
      const passkeys = { create: vi.fn(), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
      const { fetchImpl } = fakeHttp({
        '/runtime/status': STATUS, '/session': HUMAN,
        '/approvals/apr-1/decision/options': () => jsonResponse({ stepUpId: 'n1', binding, publicKey: { challenge, rpId: 'localhost', allowCredentials: [], userVerification: 'required' } }),
        '/approvals/apr-1/decision': () => jsonResponse({ id: 'apr-1', status: 'APPROVED', class: 'SENSITIVE', workflowResumed: resumed }),
      });
      const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys });
      const prepared = await adapter.prepareDecision({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'plan is fine', expiresInMinutes: 30, maxUses: 1 });
      const result = await adapter.confirmDecision(prepared);
      expect(result.status).toBe('APPROVED');
      expect(result.workflowResumed).toBe(expected);
    }
  });
});

describe('Run the workflow control', () => {
  it('starts the chain for a signed-in person and says what happens next', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = harness({ '/workflow-runs/run-abc-1/run': () => jsonResponse({ status: 'RUNNING', runId: 'run-abc-1', startedAt: null, readyTaskIds: ['task-1', 'task-2'] }, 202) });
    wrap(adapter, run());
    const button = await screen.findByRole('button', { name: 'Run the workflow' });
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.getByText(/Stops at approvals, reviews and failures/)).toBeInTheDocument();
    await user.click(button);
    expect(await screen.findByText(/Started: 2 ready tasks now/)).toBeInTheDocument();
    expect(posts().map((p) => p.path)).toEqual(['/workflow-runs/run-abc-1/run']);
  });

  it('shows the runtime reason when nothing can start', async () => {
    const user = userEvent.setup();
    const { adapter } = harness({ '/workflow-runs/run-abc-1/run': () => jsonResponse({ error: { code: 'NOT_STARTABLE', message: 'Waiting for an approval (apr-9). Decide it on the Approvals page: the workflow then continues by itself.' } }, 409) });
    wrap(adapter, run());
    const button = await screen.findByRole('button', { name: 'Run the workflow' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot run the workflow now: Waiting for an approval (apr-9)');
  });

  it('while a chain runs: says so and offers Stop', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = harness({ '/workflow-runs/run-abc-1/stop': () => jsonResponse({ status: 'STOPPING', runId: 'run-abc-1' }) });
    wrap(adapter, run({ status: 'RUNNING', chain: { active: true, startedAt: new Date(Date.now() - 120000).toISOString(), trigger: 'approval' } }));
    const box = await screen.findByTestId('run-chain');
    expect(box).toHaveTextContent('Running the workflow, resumed after an approval (started 2 min ago)');
    expect(screen.queryByRole('button', { name: 'Run the workflow' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(await screen.findByText(/Stopping: the running step is cancelled/)).toBeInTheDocument();
    expect(posts().map((p) => p.path)).toEqual(['/workflow-runs/run-abc-1/stop']);
  });

  it('read-only token: disabled with a sign-in link; demo: disabled with the reason; finished run: nothing', async () => {
    const { adapter } = harness({}, TOKEN_SESSION);
    const { unmount } = wrap(adapter, run());
    expect(await screen.findByText(/Sign in to run the workflow/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run the workflow' })).toBeDisabled();
    unmount();
    const demo = wrap(new DemoRuntimeAdapter(), run());
    expect(await screen.findByText('Demo mode: nothing is started.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run the workflow' })).toBeDisabled();
    demo.unmount();
    wrap(harness({}).adapter, run({ status: 'COMPLETED' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('run-chain')).toBeNull();
  });
});
