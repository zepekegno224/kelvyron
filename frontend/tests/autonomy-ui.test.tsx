// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// A new objective from the web UI ("let the agents decide", checked by default), the
// agents' deliberation on the Objective page, "request changes" instead of rejecting, and the
// mandate the person can take back. The authenticator is a fake; the backend is a route table.
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { bindingDigest, sha256Hex } from '../src/services/auth/webauthn';
import { mapEndingLogins, mapFolderState, mapWorkflowRun, mapApproval } from '../src/services/api/mappers';
import { journey, nextStep, redoable } from '../src/utils/objective';
import { OperationUnavailableError } from '../src/services/api/errors';
import { LANGUAGE_STORAGE_KEY, setLanguageForTests } from '../src/i18n';
import type { Approval, Task, WorkflowRun } from '../src/types/domain';
import { jsonResponse, renderApp } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const STATUS = { available: true, version: '2.1.0', capabilities: { events: true, approvalDecisions: true, missions: true, webAuth: true, agentQuestions: false } };
const OBJECTIVE = 'Write an onboarding guide for new contributors';

type Route = unknown | ((init?: RequestInit, path?: string) => Response | Promise<Response>);
function live(routes: Record<string, Route>) {
  const passkeys = { create: vi.fn(), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const route = routes[path] ?? routes[path.split('?')[0]];
    if (route === undefined) return new Response('not found', { status: 404 });
    return typeof route === 'function' ? (route as (i?: RequestInit, p?: string) => Response)(init, path) : jsonResponse(route);
  });
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys, eventSourceFactory: () => ({ close() {} }) as unknown as EventSource });
  const posts = () => fetchImpl.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'POST').map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), body: JSON.parse(String((i as RequestInit).body)) }));
  return { adapter, passkeys, posts };
}
async function objectiveBinding(objective: string, budgetUsd: number | null) {
  return { v: 1, kind: 'kelvyron.web.objective-mandate', rpId: 'localhost', nonce: 'n1', issuedAt: '2026-12-14T08:00:00Z', notAfter: '2026-12-14T08:02:00Z', action: 'run.autonomy', objective: { sha256: await sha256Hex(objective), length: objective.length }, budgetUsd } as const;
}

// A 2.0.0 run waiting at the one decision, with a deliberation that escalated.
const stage = (key: string, status: string, gate: string | null = null) => ({ key, title: key, kind: 'SEQUENTIAL', status, taskIds: [`task-${key}`], agents: [], dependsOn: [], gate });
const task = (key: string, type: string, status: Task['status']): Record<string, unknown> => ({ id: `task-${key}`, title: key === 'plan' ? 'Write the plan' : key, type, status, workflowRunId: 'run-auto-1', workflowKey: key, objective: key, acceptanceCriteria: [], dependencies: [], history: [], priority: 'MEDIUM' });
const RUN = {
  id: 'run-auto-1', workflowId: 'objective-delivery', name: 'Objective delivery', projectId: 'p', status: 'BLOCKED', progress: 0.5, currentStage: 'plan-and-tasks-approval',
  stages: [stage('clarify', 'COMPLETED'), stage('plan', 'COMPLETED'), stage('breakdown', 'COMPLETED'), stage('plan-and-tasks-approval', 'BLOCKED', 'plan-and-tasks-approval'), stage('create-tasks', 'BLOCKED')],
  validation: [], blockers: [], startedAt: '2026-12-14T07:00:00Z', updatedAt: '2026-12-14T07:10:00Z', objective: OBJECTIVE,
  autonomy: { approvalId: 'apr-mandate', status: 'ACTIVE', until: '2026-12-21T07:00:00Z', by: 'owner', grantedAt: '2026-12-14T07:00:00Z' },
  deliberation: { 'plan-and-tasks-approval': { revisions: 2, critiques: 3, escalated: true, revisionPending: false, entries: [
    { at: '2026-12-14T07:05:00Z', role: 'critic', agent: 'product-owner', provider: 'openai', relayedFrom: 'codex', sameProviderAsAuthor: true, verdict: 'revise', summary: 'An FAQ is missing.', issues: ['Add an FAQ task'] },
    { at: '2026-12-14T07:06:00Z', role: 'author', agent: 'project-manager', provider: 'anthropic', verdict: null, summary: 'Added an FAQ task.', issues: [] },
    { at: '2026-12-14T07:07:00Z', role: 'system', agent: null, provider: null, verdict: null, summary: 'Escalated to you.', issues: [] },
  ] } },
};
const TASKS = [task('clarify', 'analysis', 'COMPLETED'), task('plan', 'planning', 'COMPLETED'), task('breakdown', 'breakdown', 'COMPLETED'), task('plan-and-tasks-approval', 'gate', 'BLOCKED'), task('create-tasks', 'materialize', 'BLOCKED')];
const GATE = { id: 'apr-gate-2', status: 'PENDING', action: 'decision.approve', class: 'SENSITIVE', target: 'gate:run-auto-1:plan-and-tasks-approval', environment: 'local', scope: 's', requestedBy: 'orchestrator', requestedAt: '2026-12-14T07:07:00Z', integrity: 'VALID', context: 'Requester reason (unverified): The agents did not agree after 2 revisions.' };
const MANDATE = { id: 'apr-mandate', status: 'APPROVED', action: 'run.autonomy', class: 'SENSITIVE', target: 'run:run-auto-1', environment: 'local', scope: 's', requestedBy: 'owner', requestedAt: '2026-12-14T07:00:00Z', integrity: 'VALID', decidedBy: 'owner' };

describe('mapping and reading (pure)', () => {
  it('maps the mandate, the deliberation and agent-decided approvals; unknown values collapse safely', () => {
    const run = mapWorkflowRun({ ...RUN, autonomy: { ...RUN.autonomy, status: 'WHATEVER' }, deliberation: { g: { revisions: -3, entries: [{ role: 'hacker', summary: 'x', issues: 'no' }] } } });
    expect(run.autonomy?.status).toBe('EXPIRED');
    expect(run.deliberation?.g).toMatchObject({ revisions: 0, escalated: false, entries: [{ role: 'system', verdict: null, issues: [], relayedFrom: null, sameProviderAsAuthor: false }] });
    expect(mapWorkflowRun({ ...RUN, autonomy: null, deliberation: [] }).deliberation).toBeNull();
    const a = mapApproval({ ...GATE, derivedFrom: 'apr-mandate', decidedByAgents: true });
    expect([a.derivedFrom, a.decidedByAgents]).toEqual(['apr-mandate', true]);
    expect(mapApproval({ ...GATE, derivedFrom: 'not an id' }).derivedFrom).toBeNull();
  });

  it('the next step says when the agents disagreed, and when they are deliberating', () => {
    const run = mapWorkflowRun(RUN) as WorkflowRun;
    const tasks = TASKS.map((t) => ({ ...t, comments: [], criteria: [] })) as unknown as Task[];
    const approvals = [mapApproval(GATE)] as Approval[];
    expect(nextStep(run, journey(run, tasks, approvals), tasks, approvals).title).toBe('The agents did not agree. Approve the plan and its tasks');
    const running = tasks.map((t) => (t.type === 'gate' ? { ...t, status: 'RUNNING' as const } : t));
    const n = nextStep(run, journey(run, running, []), running, []);
    expect(n).toMatchObject({ kind: 'working', title: 'The agents are reviewing the plan and the task list' });
    const mine = { ...run, autonomy: null };
    expect(nextStep(mine, journey(mine, running, []), running, []).title).toMatch(/KELVYRON is working on/);
  });

  it('each step says who decides it: the agents under a mandate, the person when they do not agree or without one', () => {
    const rows = (status: Task['status']) => [task('plan', 'planning', 'COMPLETED'), task('plan-approval', 'gate', status)].map((t) => ({ ...t, comments: [], criteria: [] })) as unknown as Task[];
    const software = (extra: object, gate = 'implementation-plan-approval') => mapWorkflowRun({ ...RUN, workflowId: 'software-delivery', deliberation: null, stages: [stage('plan', 'COMPLETED'), stage('plan-approval', 'BLOCKED', gate)], ...extra }) as WorkflowRun;
    const asked = (extra: object = {}) => [mapApproval({ ...GATE, target: 'gate:run-auto-1:implementation-plan-approval', ...extra })] as Approval[];
    const step = (run: WorkflowRun, approvals: Approval[] = [], status: Task['status'] = 'BLOCKED') => journey(run, rows(status), approvals)[1];
    const agents = { explain: 'The agents decide before the run goes on. You are asked only when they do not agree.', agentStages: ['plan-approval'] };
    const person = { explain: 'A person decides before the run goes on.', agentStages: [] };
    // Before any request: the mandate says, for the gates the agents deliberate on.
    expect(step(software({}))).toMatchObject(agents);
    expect(step(software({ autonomy: null }))).toMatchObject(person);
    expect(step(software({}, 'plan-approval'))).toMatchObject(person);
    // Once asked or decided: the approval says, whatever the mandate became.
    expect(step(software({}), asked())).toMatchObject(person);
    expect(step(software({ autonomy: null }), asked({ status: 'CONSUMED', decidedByAgents: true }), 'COMPLETED')).toMatchObject(agents);
    expect(step(software({}), asked({ status: 'CONSUMED' }), 'COMPLETED')).toMatchObject(person);
    // Objective delivery: the plan and its tasks, and the acceptance before the run even has one.
    const run = mapWorkflowRun({ ...RUN, deliberation: null }) as WorkflowRun;
    const tasks = TASKS.map((t) => ({ ...t, comments: [], criteria: [] })) as unknown as Task[];
    const explains = (r: WorkflowRun) => Object.fromEntries(journey(r, tasks, []).map((p) => [p.key, p.explain]));
    expect(explains(run).plan).toMatch(/The agents review both and approve them/);
    expect(explains(run).accept).toMatch(/The agents check the delivered work and accept it/);
    expect(explains({ ...run, autonomy: null }).plan).toMatch(/You read both and approve them/);
    expect(explains({ ...run, autonomy: null }).accept).toBe('You accept the delivered work, or send it back.');
  });

  it('a task KELVYRON will try again by itself asks nothing of the person', () => {
    const rows = [task('clarify', 'analysis', 'COMPLETED'), task('plan', 'planning', 'FAILED')].map((t) => ({ ...t, comments: [], criteria: [] })) as unknown as Task[];
    const run = (autoRetries: unknown) => mapWorkflowRun({ ...RUN, deliberation: null, autoRetries }) as WorkflowRun;
    const read = (r: WorkflowRun) => nextStep(r, journey(r, rows, []), rows, []);
    const at = new Date(Date.now() + 5 * 60000).toISOString();
    expect(read(run([{ taskId: 'task-plan', retry: 2, of: 2, at, errorClass: 'NETWORK' }]))).toMatchObject({
      kind: 'waiting', command: null, title: '"Write the plan" stopped: KELVYRON will try again by itself',
      detail: expect.stringMatching(/^The connection was lost\. Retry 2 of 2 in \d+ (min|s)\. You have nothing to do\.$/) });
    expect(read(run([{ taskId: 'task-plan', retry: 1, of: 2, at: '2020-01-01T00:00:00Z', errorClass: 'RATE_LIMIT' }])).detail)
      .toBe('It stopped on a passing error. Retry 1 of 2 shortly. You have nothing to do.');
    // Nothing scheduled: the failure is the person's, with the command to retry.
    expect(read(run([]))).toMatchObject({ kind: 'failed', title: '"Write the plan" failed', command: 'kelvyron task retry task-plan' });
  });

  it('a failed task says why, without the mission that carried it', () => {
    const rows = [task('plan', 'planning', 'FAILED')].map((t) => ({ ...t, comments: [], criteria: [] })) as unknown as Task[];
    const read = (failures: unknown) => { const r = mapWorkflowRun({ ...RUN, deliberation: null, failures }) as WorkflowRun; return nextStep(r, journey(r, rows, []), rows, []); };
    const why = 'unreadable result block (not valid JSON)';
    for (const reason of [`mission msn-ab-12 FAILED: ${why}`, `read-only codex mission msn-ab-12 FAILED: ${why}`, why]) {
      expect(read([{ taskId: 'task-plan', reason }])).toMatchObject({ kind: 'failed', detail: why });
    }
    // Nothing recorded, or about another task: no reason is made up.
    expect(read(undefined).detail).toBeNull();
    expect(read([{ taskId: 'task-other', reason: why }]).detail).toBeNull();
  });

  it('the implementation plan of a software delivery reads as a plan, without a task list', () => {
    const run = mapWorkflowRun({ ...RUN, workflowId: 'software-delivery', deliberation: null, stages: [stage('plan', 'COMPLETED'), stage('plan-approval', 'BLOCKED', 'implementation-plan-approval')] }) as WorkflowRun;
    const rows = (status: Task['status']) => [task('plan', 'planning', 'COMPLETED'), task('plan-approval', 'gate', status)].map((t) => ({ ...t, comments: [], criteria: [] })) as unknown as Task[];
    const asked = [mapApproval({ ...GATE, target: 'gate:run-auto-1:implementation-plan-approval' })] as Approval[];
    const waiting = rows('BLOCKED');
    expect(nextStep(run, journey(run, waiting, asked), waiting, asked).title).toBe('Approve the plan');
    const running = rows('RUNNING');
    expect(nextStep(run, journey(run, running, []), running, []).title).toBe('The agents are reviewing the plan');
  });
});

describe('reworks (pure)', () => {
  it('a rework and the acceptance after it stay in the Work and Acceptance phases; the superseded gate counts as finished', () => {
    const stages = [stage('clarify', 'COMPLETED'), stage('plan', 'COMPLETED'), stage('breakdown', 'COMPLETED'), stage('plan-and-tasks-approval', 'COMPLETED', 'plan-and-tasks-approval'), stage('create-tasks', 'COMPLETED'),
      stage('work:draft', 'COMPLETED'), stage('delivery-acceptance', 'CANCELLED', 'delivery-acceptance'), stage('work:draft~r1', 'RUNNING'), stage('delivery-acceptance~r1', 'BLOCKED', 'delivery-acceptance')];
    const run = mapWorkflowRun({ ...RUN, status: 'RUNNING', stages, deliberation: null }) as WorkflowRun;
    const keys = ['clarify', 'plan', 'breakdown', 'plan-and-tasks-approval', 'create-tasks', 'work:draft', 'delivery-acceptance', 'work:draft~r1', 'delivery-acceptance~r1'];
    const types: Record<string, string> = { 'plan-and-tasks-approval': 'gate', 'delivery-acceptance': 'gate', 'delivery-acceptance~r1': 'gate' };
    const tasks = keys.map((k) => ({ ...task(k, types[k] ?? 'document', stages.find((s) => s.key === k)!.status as Task['status']), comments: [], criteria: [] })) as unknown as Task[];
    const phases = journey(run, tasks, []);
    const work = phases.find((p) => p.key === 'work')!;
    const accept = phases.find((p) => p.key === 'accept')!;
    expect(work.stages.map((s) => s.key)).toEqual(['work:draft', 'work:draft~r1']);
    expect(accept.stages.map((s) => s.key)).toEqual(['delivery-acceptance', 'delivery-acceptance~r1']);
    expect([accept.done, accept.total]).toEqual([1, 2]);
    expect(accept.state).not.toBe('done');
  });
});

describe('HTTP adapter: objectives', () => {
  it('prepareObjective checks the objective digest, the budget and the challenge before the passkey prompt', async () => {
    const binding = await objectiveBinding(OBJECTIVE, 3);
    const challenge = await bindingDigest(binding as never);
    const { adapter, passkeys, posts } = live({
      '/session': HUMAN,
      '/objectives/options': () => jsonResponse({ stepUpId: 'n1', binding, windowed: false, publicKey: { challenge, rpId: 'localhost' } }),
      '/objectives': () => jsonResponse({ runId: 'run-new-1', workflowId: 'objective-delivery', autonomy: { approvalId: 'apr-m', status: 'ACTIVE', until: '2026-12-21T08:00:00Z' }, started: null }, 201),
    });
    const p = await adapter.prepareObjective({ objective: `  ${OBJECTIVE}\r\n`, agentsDecide: true, budgetUsd: 3 });
    expect([p.windowed, p.digestVerified]).toEqual([false, true]);
    const r = await adapter.confirmObjective(p);
    expect(r).toMatchObject({ runId: 'run-new-1', autonomy: { approvalId: 'apr-m', status: 'ACTIVE' } });
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    expect(posts()[1].body).toMatchObject({ objective: OBJECTIVE, agentsDecide: true, budgetUsd: 3, stepUpId: 'n1', assertion: { id: 'cred' } });
    // Another budget than the one signed: never signed nor sent.
    const other = await adapter.prepareObjective({ objective: OBJECTIVE, agentsDecide: true, budgetUsd: 5 });
    expect(other.digestVerified).toBe(false);
    await expect(adapter.confirmObjective(other)).rejects.toBeInstanceOf(OperationUnavailableError);
    expect(passkeys.get).toHaveBeenCalledTimes(1);
  });

  it('createObjective without a mandate, requestChanges, and the checks before sending', async () => {
    const { adapter, posts } = live({
      '/session': HUMAN,
      '/objectives': () => jsonResponse({ runId: 'run-new-2', workflowId: 'objective-delivery', autonomy: null, started: { status: 'RUNNING', runId: 'run-new-2', startedAt: null, reason: null } }, 201),
      '/workflow-runs/run-new-2/revise': () => jsonResponse({ runId: 'run-new-2', status: 'REVISING' }, 202),
    });
    const r = await adapter.createObjective({ objective: 'Plan an offsite', agentsDecide: true });
    expect([r.runId, r.autonomy, r.started?.status]).toEqual(['run-new-2', null, 'RUNNING']);
    expect(posts()[0].body).toEqual({ objective: 'Plan an offsite', agentsDecide: false, budgetUsd: null, language: 'en' });
    await adapter.requestChanges('run-new-2', ' Add an FAQ ');
    expect(posts()[1]).toEqual({ path: '/workflow-runs/run-new-2/revise', body: { feedback: 'Add an FAQ' } });
    // The interface language goes with the objective: the agents write in it when the project has none.
    setLanguageForTests('fr');
    try {
      await adapter.createObjective({ objective: 'Plan an offsite', agentsDecide: false });
      expect(posts()[2].body).toEqual({ objective: 'Plan an offsite', agentsDecide: false, budgetUsd: null, language: 'fr' });
    } finally { setLanguageForTests('en'); }
    await expect(adapter.createObjective({ objective: 'no', agentsDecide: false })).rejects.toThrow(/3 to 2000/);
    await expect(adapter.createObjective({ objective: 'Plan ‮ an offsite', agentsDecide: false })).rejects.toThrow(/control or invisible/);
    await expect(adapter.prepareObjective({ objective: 'Plan an offsite', agentsDecide: true, budgetUsd: 0 })).rejects.toThrow(/budget/);
    await expect(adapter.requestChanges('bad id', 'Add an FAQ')).rejects.toThrow(/Invalid workflow run id/);
    await expect(adapter.requestChanges('run-new-2', 'x')).rejects.toThrow(/3 to 4000/);
    expect(posts()).toHaveLength(3);
  });

  it('daemon mode: nothing signed before the objective exists; it is created with the mandate pending, and a mandate decision is always 7 days, once', async () => {
    const { adapter, passkeys, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN,
      '/objectives/options': () => jsonResponse({ confirmAfter: true, mode: 'daemon' }),
      '/objectives': () => jsonResponse({ runId: 'run-new-4', workflowId: 'objective-delivery', autonomy: { approvalId: 'apr-m4', status: 'PENDING', until: null }, started: null }, 201),
      '/approvals/apr-m4/decision/options': () => jsonResponse({ error: { code: 'CONFLICT', message: 'stop here' } }, 409),
    });
    const p = await adapter.prepareObjective({ objective: OBJECTIVE, agentsDecide: true, budgetUsd: null });
    expect([p.confirmAfter, p.binding, p.digestVerified]).toEqual([true, null, false]);
    const r = await adapter.confirmObjective(p);
    expect(r).toMatchObject({ runId: 'run-new-4', autonomy: { approvalId: 'apr-m4', status: 'PENDING' }, started: null });
    expect(passkeys.get).not.toHaveBeenCalled();
    expect(posts()[1]).toEqual({ path: '/objectives', body: { objective: OBJECTIVE, agentsDecide: true, budgetUsd: null, language: 'en' } });
    // A mandate decision asks for exactly 7 days and one use; anything else is refused before sending.
    await expect(adapter.prepareDecision({ approvalId: 'apr-m4', decision: 'APPROVE', reason: 'let them', expiresInMinutes: 60, maxUses: 1, mandate: true })).rejects.toThrow(/7 days, once/);
    await expect(adapter.prepareDecision({ approvalId: 'apr-m4', decision: 'APPROVE', reason: 'let them', expiresInMinutes: 10080, maxUses: 1 })).rejects.toThrow(/1 to 1440/);
    await expect(adapter.prepareDecision({ approvalId: 'apr-m4', decision: 'APPROVE', reason: 'let them', expiresInMinutes: 10080, maxUses: 1, mandate: true })).rejects.toThrow(/stop here/);
    expect(posts().at(-1)).toEqual({ path: '/approvals/apr-m4/decision/options', body: { decision: 'APPROVE', reason: 'let them', expiresInMinutes: 10080, maxUses: 1 } });
  });

  it('the demo adapter refuses to start objectives or send a plan back', async () => {
    const demo = new DemoRuntimeAdapter();
    await expect(demo.createObjective({ objective: 'Plan an offsite', agentsDecide: false })).rejects.toBeInstanceOf(OperationUnavailableError);
    await expect(demo.requestChanges('run-od-0003', 'Add an FAQ')).rejects.toBeInstanceOf(OperationUnavailableError);
  });
});

describe('Objectives pages', () => {
  it('New objective: "let the agents decide" is checked by default; inside the window it starts at once and opens the objective', async () => {
    const user = userEvent.setup();
    const binding = await objectiveBinding(OBJECTIVE, null);
    const { adapter, passkeys, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/workflow-runs': { items: [] }, '/tasks': { items: [] }, '/approvals': { items: [] },
      '/objectives/options': () => jsonResponse({ stepUpId: 'n1', binding, windowed: true }),
      '/objectives': () => jsonResponse({ runId: 'run-new-1', workflowId: 'objective-delivery', autonomy: { approvalId: 'apr-m', status: 'ACTIVE', until: null }, started: null }, 201),
    });
    renderApp(adapter, '/objectives');
    await user.click(await screen.findByTestId('new-objective-open'));
    const form = screen.getByTestId('new-objective');
    expect(within(form).getByTestId('agents-decide')).toBeChecked();
    expect(form).toHaveTextContent(/decide its plan, task list, technology choices and acceptance .*Deleting, pushing, deploying and executable configuration changes \(such as a new dependency\) still ask you/);
    await waitFor(() => expect(within(form).queryByTestId('new-objective-why')).toBeNull());
    await user.type(within(form).getByTestId('objective-input'), OBJECTIVE);
    await user.click(within(form).getByTestId('objective-start'));
    await waitFor(() => expect(posts().some((p) => p.path === '/objectives')).toBe(true));
    expect(passkeys.get).not.toHaveBeenCalled();
    expect(posts().find((p) => p.path === '/objectives')!.body).toEqual({ objective: OBJECTIVE, agentsDecide: true, budgetUsd: null, language: 'en', stepUpId: 'n1' });
    // The page of the new objective opens.
    expect(await screen.findByText(/Objective not found|run-new-1/)).toBeInTheDocument();
  });

  it('New objective unchecked: no confirmation; the demo explains why nothing can start', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/workflow-runs': { items: [] }, '/tasks': { items: [] }, '/approvals': { items: [] },
      '/objectives': () => jsonResponse({ runId: 'run-new-3', workflowId: 'objective-delivery', autonomy: null, started: null }, 201),
    });
    renderApp(adapter, '/objectives');
    await user.click(await screen.findByTestId('new-objective-open'));
    const form = screen.getByTestId('new-objective');
    await user.click(within(form).getByTestId('agents-decide'));
    expect(within(form).queryByTestId('objective-budget')).toBeNull();
    await user.type(within(form).getByTestId('objective-input'), 'Plan an offsite');
    await user.click(within(form).getByTestId('objective-start'));
    // The checks made when the form opens, the login once more, then the objective.
    await waitFor(() => expect(posts().map((p) => p.path)).toEqual(['/objectives/folder', '/objectives/logins', '/objectives/logins', '/objectives']));
    expect(posts()[3].body).toEqual({ objective: 'Plan an offsite', agentsDecide: false, budgetUsd: null, language: 'en' });
  });

  it('the demo explains why nothing can start', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/objectives');
    await user.click(await screen.findByTestId('new-objective-open'));
    expect(await screen.findByTestId('new-objective-why')).toHaveTextContent(/Demo mode/);
    expect(screen.getByTestId('objective-start')).toBeDisabled();
  });

  it('daemon mode: the mandate asked for with the objective waits on its page; approving it asks for 7 days, once, with no lifetime to choose', async () => {
    const user = userEvent.setup();
    const pendingRun = { ...RUN, status: 'PENDING', autonomy: { approvalId: 'apr-mandate', status: 'PENDING', until: null, by: null, grantedAt: null }, deliberation: null };
    const { adapter, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/workflow-runs': { items: [pendingRun] }, '/tasks': { items: TASKS }, '/approvals': { items: [{ ...MANDATE, status: 'PENDING', decidedBy: null }] },
      '/approvals/apr-mandate/decision/options': () => jsonResponse({ error: { code: 'CONFLICT', message: 'stop here' } }, 409),
    });
    renderApp(adapter, '/objectives/run-auto-1');
    const banner = await screen.findByTestId('autonomy-banner');
    expect(banner).toHaveAttribute('data-status', 'PENDING');
    expect(banner).toHaveTextContent(/Let the agents decide for this objective\?/);
    const decision = within(banner).getByTestId('approval-decision');
    expect(within(decision).getByTestId('mandate-terms')).toHaveTextContent(/7 days/);
    expect(within(decision).queryByText(/If approved, valid for/)).toBeNull();
    await waitFor(() => expect(within(decision).getByRole('button', { name: 'Approve' })).toBeEnabled());
    await user.click(within(decision).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(posts().some((p) => p.path === '/approvals/apr-mandate/decision/options')).toBe(true));
    expect(posts().find((p) => p.path === '/approvals/apr-mandate/decision/options')!.body).toMatchObject({ decision: 'APPROVE', expiresInMinutes: 10080, maxUses: 1 });
  });

  it('an objection nothing followed is said as unanswered, not under what the author wrote before it', () => {
    const tasks = TASKS.map((t) => ({ ...t, comments: [], criteria: [] })) as unknown as Task[];
    const approvals = [mapApproval({ ...GATE, context: 'the request text' })] as Approval[];
    const entry = (role: string, verdict: string | null = null) => ({ at: '2026-12-14T07:06:00Z', role, agent: role === 'author' ? 'project-manager' : 'product-owner', verdict, summary: 's', issues: [] });
    const detail = (...entries: unknown[]) => {
      const run = mapWorkflowRun({ ...RUN, deliberation: { 'plan-and-tasks-approval': { revisions: 2, critiques: 3, escalated: true, entries } } }) as WorkflowRun;
      return nextStep(run, journey(run, tasks, approvals), tasks, approvals).detail;
    };
    expect(detail(entry('author'), entry('critic', 'revise'), entry('system'))).toBe('The last objection of product-owner has no answer: the plan has not changed since. Read it below before you decide.');
    // The agents agree (the technology choices are the person's): the request says it.
    expect(detail(entry('critic', 'agree'), entry('system'))).toMatch(/the request text/);
    expect(detail(entry('author'), entry('system'))).toMatch(/the request text/);
  });

  it('the plan of a generic plan reads as decided by the agents under a mandate, never that of another workflow', () => {
    const explain = (workflowId: string) => {
      const run = mapWorkflowRun({ ...RUN, workflowId, stages: [{ key: 'plan-approval', title: 'Human approval of the plan', type: 'gate', gate: 'plan-approval', status: 'PENDING', taskIds: [], dependsOn: [] }], deliberation: {} }) as WorkflowRun;
      return journey(run, [], []).find((p) => p.key === 'plan-approval' || p.key === 'plan')!.explain;
    };
    expect(explain('generic-plan')).toContain('The agents decide');
    expect(explain('objective-delivery')).toContain('You read it and approve it');
    expect(explain('custom-flow')).toContain('A person decides');
  });

  it('an objective the agents could not agree on: the banner, both positions, the decision and "request changes"', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/workflow-runs': { items: [RUN] }, '/tasks': { items: TASKS }, '/approvals': { items: [GATE, MANDATE] },
      '/workflow-runs/run-auto-1/revise': () => jsonResponse({ runId: 'run-auto-1', status: 'REVISING' }, 202),
    });
    renderApp(adapter, '/objectives/run-auto-1');
    const banner = await screen.findByTestId('autonomy-banner');
    expect(banner).toHaveAttribute('data-status', 'ACTIVE');
    expect(banner).toHaveTextContent(/The agents decide between themselves/);
    const now = screen.getByTestId('objective-now');
    expect(within(now).getByRole('heading', { name: 'The agents did not agree. Approve the plan and its tasks' })).toBeInTheDocument();
    const log = within(now).getByTestId('deliberation');
    expect(log).toHaveTextContent(/3 reviews, 2 revisions\. They did not agree: you decide\./);
    expect(within(log).getAllByTestId('deliberation-entry').map((e) => e.dataset.role)).toEqual(['critic', 'author', 'system']);
    expect(log).toHaveTextContent(/product-owner asks for changes/);
    expect(log).toHaveTextContent(/Add an FAQ task/);
    // A review taken over after its provider failed says so, and when it is the author's provider.
    const relays = within(log).getAllByTestId('deliberation-relay');
    expect(relays).toHaveLength(1);
    expect(relays[0]).toHaveTextContent('codex failed, so openai took this review over. It is the provider that wrote the work: the review is less independent.');
    expect(within(now).getByTestId('approval-decision')).toBeInTheDocument();
    await user.click(within(now).getByTestId('request-changes'));
    await user.type(within(now).getByTestId('changes-input'), 'Keep the FAQ, drop the market notes');
    await user.click(within(now).getByRole('button', { name: 'Send to the author' }));
    expect(await within(now).findByTestId('changes-sent')).toBeInTheDocument();
    expect(posts().find((p) => p.path === '/workflow-runs/run-auto-1/revise')!.body).toEqual({ feedback: 'Keep the FAQ, drop the market notes' });
    // Taking the decisions back revokes the mandate (passkey, as every revocation).
    await user.click(within(banner).getByTestId('take-back'));
    expect(within(banner).getByTestId('approval-decision')).toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
  });

  it('a disagreement on the implementation plan of a software delivery: the plan to read, both positions, no task list', async () => {
    const run = { ...RUN, workflowId: 'software-delivery', name: 'Software delivery', currentStage: 'plan-approval',
      stages: [stage('plan', 'COMPLETED'), stage('plan-approval', 'BLOCKED', 'implementation-plan-approval')],
      deliberation: { 'implementation-plan-approval': { revisions: 2, critiques: 3, escalated: true, revisionPending: false, entries: [
        { at: '2026-12-14T07:06:00Z', role: 'author', agent: 'tech-lead', provider: 'anthropic', verdict: null, summary: 'Kept the file storage.', issues: [] },
      ] } } };
    const { adapter } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/workflow-runs': { items: [run] }, '/tasks': { items: [task('plan', 'planning', 'COMPLETED'), task('plan-approval', 'gate', 'BLOCKED')] },
      '/approvals': { items: [{ ...GATE, target: 'gate:run-auto-1:implementation-plan-approval' }, MANDATE] },
    });
    renderApp(adapter, '/objectives/run-auto-1');
    const now = await screen.findByTestId('objective-now');
    expect(within(now).getByRole('heading', { name: 'The agents did not agree. Approve the plan' })).toBeInTheDocument();
    expect(now).toHaveTextContent('Write the plan');
    expect(within(now).getByTestId('deliberation')).toHaveTextContent(/tech-lead revised the plan(?! and the tasks)/);
    const detail = screen.getByTestId('phase-detail');
    expect(detail).toHaveTextContent('A person decides before the run goes on.');
    expect(detail).toHaveTextContent(/your decision/);
    expect(within(now).queryByTestId('request-changes')).toBeNull();
  });
});

describe('request changes at the acceptance', () => {
  const ACC_STAGES = [stage('clarify', 'COMPLETED'), stage('plan', 'COMPLETED'), stage('breakdown', 'COMPLETED'), stage('plan-and-tasks-approval', 'COMPLETED', 'plan-and-tasks-approval'), stage('create-tasks', 'COMPLETED'),
    stage('work:outline', 'COMPLETED'), stage('work:draft', 'COMPLETED'), stage('delivery-acceptance', 'BLOCKED', 'delivery-acceptance')];
  const ACC_RUN = { ...RUN, currentStage: 'delivery-acceptance', stages: ACC_STAGES, autonomy: null, deliberation: null };
  const ACC_TASKS = ACC_STAGES.map((s) => ({ ...task(s.key, s.gate ? 'gate' : s.key.startsWith('work:') ? 'document' : 'analysis', s.status as Task['status']), title: s.key.startsWith('work:') ? `Task ${s.key.slice(5)}` : s.key }));
  const ACC_GATE = { ...GATE, id: 'apr-acc-1', target: 'gate:run-auto-1:delivery-acceptance', context: null };

  it('the delivered tasks a person can send back: the latest version of each, when it completed (pure)', () => {
    const stages = [...ACC_STAGES.slice(0, 7), stage('work:faq', 'FAILED'), stage('delivery-acceptance', 'CANCELLED', 'delivery-acceptance'), stage('work:draft~r1', 'COMPLETED'), stage('delivery-acceptance~r1', 'BLOCKED', 'delivery-acceptance')];
    const run = mapWorkflowRun({ ...ACC_RUN, stages }) as WorkflowRun;
    const tasks = stages.map((s) => ({ ...task(s.key, s.gate ? 'gate' : 'document', s.status as Task['status']), title: s.key === 'work:draft~r1' ? 'Task draft (rework 1)' : `Task ${s.key}`, comments: [], criteria: [] })) as unknown as Task[];
    expect(redoable(journey(run, tasks, []))).toEqual([{ key: 'outline', title: 'Task work:outline' }, { key: 'draft', title: 'Task draft' }]);
  });

  it('the adapter sends the chosen task keys, and checks them before sending', async () => {
    const { adapter, posts } = live({ '/session': HUMAN, '/workflow-runs/run-auto-1/revise': () => jsonResponse({ runId: 'run-auto-1', status: 'REWORKING' }, 202) });
    await adapter.requestChanges('run-auto-1', ' Add the setup section ', ['draft', 'draft']);
    expect(posts()[0]).toEqual({ path: '/workflow-runs/run-auto-1/revise', body: { feedback: 'Add the setup section', tasks: ['draft'] } });
    await expect(adapter.requestChanges('run-auto-1', 'Add the setup section', [])).rejects.toThrow(/1 to 12 delivered tasks/);
    await expect(adapter.requestChanges('run-auto-1', 'Add the setup section', ['Bad Key'])).rejects.toThrow(/1 to 12 delivered tasks/);
    expect(posts()).toHaveLength(1);
  });

  it('the person ticks the tasks to redo (all at first) and sends the work back to the agents with a comment', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/workflow-runs': { items: [ACC_RUN] }, '/tasks': { items: ACC_TASKS }, '/approvals': { items: [ACC_GATE] },
      '/workflow-runs/run-auto-1/revise': () => jsonResponse({ runId: 'run-auto-1', status: 'REWORKING' }, 202),
    });
    renderApp(adapter, '/objectives/run-auto-1');
    const now = await screen.findByTestId('objective-now');
    await waitFor(() => expect(within(now).getByTestId('approval-decision')).toBeInTheDocument());
    await user.click(within(now).getByTestId('request-changes'));
    const form = within(now).getByTestId('request-changes-form');
    expect(form).toHaveAttribute('data-gate', 'delivery-acceptance');
    const boxes = within(form).getAllByTestId('redo-task') as HTMLInputElement[];
    expect(boxes.map((b) => [b.value, b.checked])).toEqual([['outline', true], ['draft', true]]);
    await user.type(within(form).getByTestId('changes-input'), 'The guide skips the setup step');
    const send = within(form).getByRole('button', { name: 'Send to the agents' });
    await user.click(boxes[0]); await user.click(boxes[1]);
    expect(send).toBeDisabled();
    await user.click(boxes[1]);
    await user.click(send);
    expect(await within(now).findByTestId('changes-sent')).toHaveTextContent(/back to the agents/);
    expect(posts().find((p) => p.path === '/workflow-runs/run-auto-1/revise')!.body).toEqual({ feedback: 'The guide skips the setup step', tasks: ['draft'] });
  });
});

// The form of a new objective, opened, and what it sent.
const base = { '/runtime/status': STATUS, '/session': HUMAN, '/workflow-runs': { items: [] }, '/tasks': { items: [] }, '/approvals': { items: [] } };
const created = () => jsonResponse({ runId: 'run-auto-1', workflowId: 'objective-delivery', autonomy: null, started: null }, 201);
const open = async (routes: Record<string, Route>) => {
  const user = userEvent.setup();
  const l = live({ ...base, ...routes });
  renderApp(l.adapter, '/objectives');
  await user.click(await screen.findByTestId('new-objective-open'));
  return { user, sent: () => l.posts().map((p) => p.path) };
};

describe('New objective: is the folder up to date?', () => {
  const BEHIND = { state: 'BEHIND', remote: 'origin', host: 'github.com', branches: [{ name: 'main', commits: 18 }], command: 'git pull --no-rebase origin main', cause: null };
  it('a newer version is said before the start, in plain words, with how to get it; starting anyway stays possible', async () => {
    let answer: unknown = BEHIND;
    const { user, sent } = await open({ '/objectives/folder': () => jsonResponse(answer), '/objectives': created });
    const notice = await screen.findByTestId('folder-behind');
    expect(notice).toHaveTextContent('There is a newer version on github.com: main (18 commits).');
    expect(notice).toHaveTextContent('git pull --no-rebase origin main');
    expect(screen.getByTestId('objective-start')).toHaveTextContent('Start anyway');
    // The person gets it, and asks again.
    answer = { ...BEHIND, state: 'CURRENT', branches: [], command: null };
    await user.click(screen.getByTestId('folder-check-again'));
    await waitFor(() => expect(screen.queryByTestId('folder-behind')).toBeNull());
    expect(screen.getByTestId('objective-start')).toHaveTextContent(/^Start$/);
    expect(sent().filter((p) => p !== '/objectives/logins')).toEqual(['/objectives/folder', '/objectives/folder']);
  });

  it('sent before the answer: a newer version is shown first, and the second click starts', async () => {
    let release = () => {};
    const gate = new Promise<void>((ok) => { release = ok; });
    const { user, sent } = await open({ '/objectives/folder': async () => { await gate; return jsonResponse(BEHIND); }, '/objectives': created });
    await user.type(screen.getByTestId('objective-input'), OBJECTIVE);
    await user.click(screen.getByTestId('agents-decide'));
    await waitFor(() => expect(screen.getByTestId('objective-start')).toBeEnabled());
    await user.click(screen.getByTestId('objective-start'));
    release();
    await screen.findByTestId('folder-behind');
    expect(sent().filter((p) => p !== '/objectives/logins')).toEqual(['/objectives/folder']);
    await waitFor(() => expect(screen.getByTestId('objective-start')).toBeEnabled());
    await user.click(screen.getByTestId('objective-start'));
    await waitFor(() => expect(sent()).toContain('/objectives'));
  });

  it('a check that failed is said when a remote was asked, and never prevents the start', async () => {
    const { user, sent } = await open({ '/objectives/folder': { ...BEHIND, state: 'UNKNOWN', branches: [], command: null, cause: 'NETWORK' }, '/objectives': created });
    expect(await screen.findByTestId('folder-unknown')).toHaveTextContent('could not check whether this folder has the latest version on github.com: the network is not available.');
    await user.type(screen.getByTestId('objective-input'), OBJECTIVE);
    await user.click(screen.getByTestId('agents-decide'));
    await waitFor(() => expect(screen.getByTestId('objective-start')).toBeEnabled());
    await user.click(screen.getByTestId('objective-start'));
    await waitFor(() => expect(sent()).toContain('/objectives'));
  });

  it('nothing to say: up to date, no remote, turned off, or an older runtime without the check', async () => {
    for (const route of [{ state: 'CURRENT', host: 'github.com' }, { state: 'NONE' }, { state: 'OFF' }, () => new Response('not found', { status: 404 })]) {
      const { adapter } = live({ ...base, '/objectives/folder': route as Route });
      const view = renderApp(adapter, '/objectives');
      await userEvent.setup().click(await screen.findByTestId('new-objective-open'));
      await waitFor(() => expect(screen.queryByTestId('new-objective-why')).toBeNull());
      expect(screen.queryByTestId('folder-behind')).toBeNull();
      expect(screen.queryByTestId('folder-unknown')).toBeNull();
      expect(screen.getByTestId('objective-start')).toHaveTextContent(/^Start$/);
      view.unmount();
    }
  });

  it('unknown values from the runtime are dropped: no command that is not a git pull, no odd state', () => {
    expect(mapFolderState({ ...BEHIND, command: 'rm -rf ~', branches: [{ name: 'main', commits: -1 }, {}] })).toMatchObject({ command: null, branches: [{ name: 'main', commits: null }] });
    expect(mapFolderState({ ...BEHIND, command: 'git pull --no-rebase origin main && git pull --no-rebase origin feat/x' }).command).toMatch(/feat\/x$/);
    expect(mapFolderState({ state: 'HACKED' })).toMatchObject({ state: 'UNKNOWN', where: null });
  });

  it('in French, without git words in the sentence', async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'fr');
    try {
      await open({ '/objectives/folder': BEHIND });
      const notice = await screen.findByTestId('folder-behind');
      expect(notice).toHaveTextContent("Ce dossier n'a pas la dernière version du projet");
      expect(notice).toHaveTextContent('main (18 modifications enregistrées)');
      expect(screen.getByTestId('objective-start')).toHaveTextContent('Démarrer quand même');
    } finally { window.localStorage.clear(); setLanguageForTests('en'); }
  });
});

describe('New objective: is the login of Codex about to end?', () => {
  const ENDING = { logins: [{ provider: 'codex', expiresAt: '2027-01-11T03:07:33.000Z', expired: false, command: 'codex login' }] };

  it('said when the form opens, with the command; once renewed, checking again clears it', async () => {
    let answer: unknown = ENDING;
    const { user } = await open({ '/objectives/folder': { state: 'NONE' }, '/objectives/logins': () => jsonResponse(answer) });
    const notice = await screen.findByTestId('login-ending');
    expect(notice).toHaveTextContent('The login of Codex ends soon');
    expect(notice).toHaveTextContent('the objective would stop and wait for you');
    expect(notice).toHaveTextContent('codex login');
    expect(screen.getByTestId('objective-start')).toHaveTextContent('Start anyway');
    answer = { logins: [] };
    await user.click(screen.getByTestId('login-check-again'));
    await waitFor(() => expect(screen.queryByTestId('login-ending')).toBeNull());
    expect(screen.getByTestId('objective-start')).toHaveTextContent(/^Start$/);
  });

  it('a login that came near its end while the form was open stops the first try only', async () => {
    let answer: unknown = { logins: [] };
    const { user, sent } = await open({ '/objectives/folder': { state: 'NONE' }, '/objectives/logins': () => jsonResponse(answer), '/objectives': created });
    await user.type(screen.getByTestId('objective-input'), OBJECTIVE);
    await user.click(screen.getByTestId('agents-decide'));
    await waitFor(() => expect(screen.getByTestId('objective-start')).toBeEnabled());
    answer = { logins: [{ ...ENDING.logins[0], expired: true }] };
    await user.click(screen.getByTestId('objective-start'));
    expect(await screen.findByTestId('login-ending')).toHaveTextContent('The login of Codex has ended');
    expect(sent()).not.toContain('/objectives');
    await waitFor(() => expect(screen.getByTestId('objective-start')).toBeEnabled());
    await user.click(screen.getByTestId('objective-start'));
    await waitFor(() => expect(sent()).toContain('/objectives'));
  });

  it('odd answers are dropped, and it is said in French', async () => {
    expect(mapEndingLogins({ logins: [{ ...ENDING.logins[0], command: 'x; rm -rf ~' }, { provider: 'codex' }, null] })).toEqual([{ ...ENDING.logins[0], command: null }]);
    expect(mapEndingLogins(null)).toEqual([]);
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'fr');
    try {
      await open({ '/objectives/folder': { state: 'NONE' }, '/objectives/logins': ENDING });
      expect(await screen.findByTestId('login-ending')).toHaveTextContent('La connexion de Codex expire bientôt');
    } finally { window.localStorage.clear(); setLanguageForTests('en'); }
  });
});
