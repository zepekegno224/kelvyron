// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Autopilot of a run ("Turn autopilot on" / "Pause autopilot") and the automatic resumption after a web
// approval: mappers, adapter calls and the run page control. Backend is a route table.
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
    expect(run({ chain: { active: true, startedAt: 'x', trigger: 'request' } }).chain?.trigger).toBe('button');
    expect(run({ chain: { active: true, startedAt: 'nope', trigger: '<b>' } }).chain).toEqual({ active: true, startedAt: null, trigger: 'autopilot' });
    for (const c of [null, undefined, 'yes', { active: 'true' }, { active: false }]) expect(run({ chain: c }).chain).toBeNull();
  });

  it('maps a chain answer through a whitelist', () => {
    expect(mapChainResult({ status: 'WAITING', runId: 'run-abc-1', startedAt: null, reason: 'Waiting for an approval (apr-1).', extra: 'x' }))
      .toEqual({ status: 'WAITING', runId: 'run-abc-1', startedAt: null, reason: 'Waiting for an approval (apr-1).' });
    expect(() => mapChainResult({ status: 'STOPPING' })).toThrow();
  });

  it('maps the persisted autopilot defensively', () => {
    const a = run({ autopilot: { enabled: true, by: 'web:owner', since: '2026-12-14T01:00:00.000Z', budgetUsd: 5, pausedReason: null, spentUsd: 0.42, uncostedCalls: 2, secret: 'x' } }).autopilot;
    expect(a).toEqual({ enabled: true, by: 'web:owner', since: '2026-12-14T01:00:00.000Z', budgetUsd: 5, pausedReason: null, pausedAt: null, spentUsd: 0.42, uncostedCalls: 2 });
    expect(run({ autopilot: { enabled: 'yes', budgetUsd: -1, spentUsd: 'a', uncostedCalls: -4 } }).autopilot).toMatchObject({ enabled: false, budgetUsd: null, spentUsd: 0, uncostedCalls: 0 });
    expect(run({ autopilot: null }).autopilot).toBeNull();
  });
});

describe('workflow chain adapter', () => {
  it('posts run and stop with the mission intent and the CSRF token; refuses a bad id without a request', async () => {
    const { adapter, posts } = harness({
      '/workflow-runs/run-abc-1/run': () => jsonResponse({ status: 'RUNNING', runId: 'run-abc-1', startedAt: null, reason: null }, 202),
      '/workflow-runs/run-abc-1/stop': () => jsonResponse({ status: 'PAUSED', runId: 'run-abc-1', reason: null }),
    });
    await adapter.getSession();
    expect((await adapter.runWorkflow('run-abc-1')).status).toBe('RUNNING');
    expect((await adapter.stopWorkflow('run-abc-1')).status).toBe('PAUSED');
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

describe('Autopilot control', () => {
  const AP = { enabled: true, by: 'human', since: '2026-12-14T01:00:00.000Z', budgetUsd: 5, pausedReason: null, pausedAt: null, spentUsd: 0.42, uncostedCalls: 2 };

  it('off: turning it on starts the ready tasks and says so', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = harness({ '/workflow-runs/run-abc-1/run': () => jsonResponse({ status: 'RUNNING', runId: 'run-abc-1', startedAt: null, reason: null }, 202) });
    wrap(adapter, run());
    const box = await screen.findByTestId('run-chain');
    expect(box).toHaveAttribute('data-autopilot', 'off');
    expect(box).toHaveTextContent('Autopilot off. Turn it on and the run advances by itself');
    const button = screen.getByRole('button', { name: 'Turn autopilot on' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await screen.findByText('Autopilot on: the ready tasks are starting.')).toBeInTheDocument();
    expect(posts().map((p) => p.path)).toEqual(['/workflow-runs/run-abc-1/run']);
  });

  it('turned on while waiting: says what it waits for', async () => {
    const user = userEvent.setup();
    const { adapter } = harness({ '/workflow-runs/run-abc-1/run': () => jsonResponse({ status: 'WAITING', runId: 'run-abc-1', startedAt: null, reason: 'Waiting for an approval (apr-9). Decide it on the Approvals page: the workflow then continues by itself.' }) });
    wrap(adapter, run({ autopilot: { ...AP, enabled: false, pausedReason: 'paused from the web UI' } }));
    expect(await screen.findByTestId('run-chain')).toHaveTextContent('Autopilot paused: paused from the web UI');
    const button = screen.getByRole('button', { name: 'Turn autopilot on' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await screen.findByText(/^Autopilot on\. Waiting for an approval \(apr-9\)/)).toBeInTheDocument();
  });

  it('on, with budget and spend; a running chain is shown; Pause pauses it', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = harness({ '/workflow-runs/run-abc-1/stop': () => jsonResponse({ status: 'PAUSED', runId: 'run-abc-1', reason: null }) });
    wrap(adapter, run({ status: 'RUNNING', autopilot: AP, chain: { active: true, startedAt: new Date(Date.now() - 120000).toISOString(), trigger: 'approval' } }));
    const box = await screen.findByTestId('run-chain');
    expect(box).toHaveAttribute('data-autopilot', 'running');
    expect(box).toHaveTextContent('Autopilot is running this workflow, resumed after an approval (since 2 min ago)');
    expect(screen.getByTestId('run-budget')).toHaveTextContent('Budget $5, spent $0.42 (+2 calls without a cost). It stops by itself at approvals, reviews and failures.');
    expect(screen.queryByRole('button', { name: 'Turn autopilot on' })).toBeNull();
    const pause = screen.getByRole('button', { name: 'Pause autopilot' });
    await waitFor(() => expect(pause).toBeEnabled());
    await user.click(pause);
    expect(await screen.findByText(/^Autopilot paused: the running step is cancelled/)).toBeInTheDocument();
    expect(posts().map((p) => p.path)).toEqual(['/workflow-runs/run-abc-1/stop']);
  });

  it('on but idle: explains that it continues by itself', async () => {
    const { adapter } = harness({});
    wrap(adapter, run({ autopilot: AP }));
    const box = await screen.findByTestId('run-chain');
    expect(box).toHaveAttribute('data-autopilot', 'on');
    expect(box).toHaveTextContent('Autopilot on. It continues by itself as soon as a task is ready');
  });

  it('read-only token: disabled with a sign-in link; demo: disabled with the reason; finished run: nothing', async () => {
    const { adapter } = harness({}, TOKEN_SESSION);
    const { unmount } = wrap(adapter, run());
    expect(await screen.findByText(/Sign in to change the autopilot/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn autopilot on' })).toBeDisabled();
    unmount();
    const demo = wrap(new DemoRuntimeAdapter(), run());
    expect(await screen.findByText('Demo mode: nothing is started.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn autopilot on' })).toBeDisabled();
    demo.unmount();
    wrap(harness({}).adapter, run({ status: 'COMPLETED', autopilot: AP }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('run-chain')).toBeNull();
  });
});

describe('Workflows list: autopilot mark', () => {
  it('marks runs on autopilot (running, on, paused) and nothing for runs started by hand or finished', async () => {
    const { AutopilotMark } = await import('../src/pages/WorkflowsPage');
    const AP = { enabled: true, by: 'human', since: null, budgetUsd: 5, pausedReason: null, pausedAt: null, spentUsd: 0, uncostedCalls: 0 };
    const cases: [WorkflowRun, string | null][] = [
      [run({ chain: { active: true, trigger: 'autopilot' }, autopilot: AP }), 'Autopilot running'],
      [run({ autopilot: AP }), 'Autopilot on'],
      [run({ autopilot: { ...AP, enabled: false, pausedReason: 'Budget reached' } }), 'Autopilot paused'],
      [run(), null],
      [run({ status: 'COMPLETED', autopilot: AP }), null],
    ];
    for (const [r, label] of cases) {
      const { container, unmount } = render(<AutopilotMark run={r} />);
      if (label) expect(container).toHaveTextContent(label); else expect(container.textContent).toBe('');
      unmount();
    }
  });
});
