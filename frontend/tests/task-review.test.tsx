// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Reviewing a task from the web UI: what waits and why, accepting with the passkey over the result
// the page read, sending back with a comment. Fake authenticator, route table.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { TaskInsight } from '../src/components/tasks/TaskInsight';
import { ObjectivePage } from '../src/pages/ObjectivePage';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { OperationUnavailableError } from '../src/services/api/errors';
import { mapTaskDetail } from '../src/services/api/mappers';
import { bindingDigest } from '../src/services/auth/webauthn';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { I18nProvider, LANGUAGE_STORAGE_KEY, setLanguageForTests } from '../src/i18n';
import type { TaskReviewBinding } from '../src/types/domain';
import { jsonResponse } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const TOKEN_SESSION = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
const STATUS = { available: true, version: '0.1.0', capabilities: { events: true, webAuth: true, taskReview: true } };
const SHA = 'c'.repeat(64);
const ID = 'task-rev-1';
const review = (over = {}) => ({ why: 'SENSITIVE', sensitive: { total: 60, files: ['.envrc', '.claude/settings.json'] }, changed: { total: 3, files: ['.envrc', '.claude/settings.json', 'src/a.ts'] }, failedChecks: [], resultSha256: SHA, sentBack: [], cannotSendBack: null, ...over });
const detail = (personReview: unknown, status = 'REVIEW') => ({ task: { id: ID, title: 'Add the import', objective: 'o', type: 'implementation', status, dependencies: [], acceptanceCriteria: [], validation: { status: 'PASS', requirements: [] }, attempts: 1, maxRetries: 2 }, blocks: [], downstream: [], upstream: [], resultSummary: 'Import added.', personReview });
const binding = (over: { note?: string; task?: Partial<TaskReviewBinding['task']> } = {}): TaskReviewBinding => ({
  v: 1, kind: 'kelvyron.web.task-review', rpId: 'localhost', nonce: 'n'.repeat(43), issuedAt: '2027-01-01T10:00:00Z', notAfter: '2027-01-01T10:05:00Z',
  action: 'task.accept', note: over.note ?? '', task: { id: ID, title: 'Add the import', resultSha256: SHA, sensitiveFiles: 60, ...(over.task ?? {}) },
});

function live(routes: Record<string, unknown>, { session = HUMAN, status = STATUS }: { session?: unknown; status?: unknown } = {}) {
  const passkeys = { create: vi.fn(async () => ({ id: 'n', response: {} })), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
  const all: Record<string, unknown> = { '/runtime/status': status, '/session': session, ...routes };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const route = all[path] ?? all[path.split('?')[0]];
    if (route === undefined) return new Response('not found', { status: 404 });
    return typeof route === 'function' ? (route as (i?: RequestInit) => Response)(init) : jsonResponse(route);
  });
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys: passkeys as never });
  const posts = () => fetchImpl.mock.calls.filter(([, i]) => i?.method === 'POST')
    .map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), body: JSON.parse(String(i!.body)), headers: i!.headers as Record<string, string> }));
  return { adapter, passkeys, posts };
}
const options = async (b: TaskReviewBinding, challenge?: string) => jsonResponse({ stepUpId: b.nonce, binding: b, publicKey: { challenge: challenge ?? await bindingDigest(b), rpId: 'localhost', allowCredentials: [] } });
const show = (adapter: HttpRuntimeAdapter | DemoRuntimeAdapter) => render(<MemoryRouter><RuntimeProvider adapter={adapter}><I18nProvider><TaskInsight taskId={ID} onSelect={() => undefined} /></I18nProvider></RuntimeProvider></MemoryRouter>);
const OPTIONS = `/tasks/${ID}/accept/options`;
afterEach(() => { window.localStorage.removeItem(LANGUAGE_STORAGE_KEY); setLanguageForTests('en'); });

describe('review of a task from the web UI', () => {
  it('shows why it waits and the files to read, then accepts with the passkey over that result', async () => {
    let done = false;
    const { adapter, passkeys, posts } = live({
      [`/tasks/${ID}`]: () => jsonResponse(detail(done ? null : review(), done ? 'COMPLETED' : 'REVIEW')),
      [OPTIONS]: () => options(binding()),
      [`/tasks/${ID}/accept`]: () => { done = true; return jsonResponse({ taskId: ID, status: 'COMPLETED', workflowResumed: 'run-1' }); },
    });
    show(adapter);
    const box = await screen.findByTestId('task-review');
    expect(box).toHaveTextContent('files that other tools run or obey');
    expect(box).toHaveTextContent('What the agent says it did'); expect(box).toHaveTextContent('Import added.');
    const first = within(box).getByRole('list', { name: 'To read before accepting' });
    expect(first).toHaveTextContent('.claude/settings.json'); expect(first).toHaveTextContent('and 58 more');
    await userEvent.setup().click(await within(box).findByRole('button', { name: 'Accept this result' }));
    expect(await screen.findByText(/Result accepted\. The work goes on\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('task-review')).toBeNull());
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    const [o, a] = posts();
    expect([o.path, a.path]).toEqual([OPTIONS, `/tasks/${ID}/accept`]);
    expect(a.body).toMatchObject({ stepUpId: 'n'.repeat(43), assertion: { id: 'cred' } });
    for (const p of [o, a]) { expect(p.headers['X-Kelvyron-Intent']).toBe('task-review'); expect(p.headers['X-CSRF-Token']).toBe(CSRF); }
  });

  it('another result, another task, another note or a wrong challenge is never signed', async () => {
    const cases: Array<[TaskReviewBinding, string | undefined]> = [
      [binding({ task: { resultSha256: 'd'.repeat(64) } }), undefined], [binding({ task: { id: 'task-other' } }), undefined], [binding({ note: 'x' }), undefined], [binding(), 'x'.repeat(43)],
    ];
    for (const [b, challenge] of cases) {
      const { adapter, passkeys, posts } = live({ [OPTIONS]: () => options(b, challenge) });
      const p = await adapter.prepareTaskAccept(ID, { resultSha256: SHA }, '');
      expect(p.digestVerified).toBe(false);
      await expect(adapter.confirmTaskAccept(p)).rejects.toBeInstanceOf(OperationUnavailableError);
      expect(passkeys.get).not.toHaveBeenCalled(); expect(posts()).toHaveLength(1);
    }
  });

  it('sends back with the comment and the result it read, without a passkey', async () => {
    const { adapter, passkeys, posts } = live({
      [`/tasks/${ID}`]: detail(review({ why: 'SENT_BACK', sensitive: { total: 0, files: [] }, sentBack: [{ round: 1, text: 'Shorter names.', by: 'owner', at: '2027-01-01T09:00:00Z' }] })),
      [`/tasks/${ID}/send-back`]: { taskId: ID, status: 'SENT_BACK', workflowResumed: 'run-1', started: null },
    });
    show(adapter);
    const box = await screen.findByTestId('task-review');
    expect(within(box).getByRole('list', { name: 'What you already asked' })).toHaveTextContent('Shorter names.');
    expect(within(box).queryByRole('list', { name: 'To read before accepting' })).toBeNull();
    const send = await within(box).findByRole('button', { name: 'Send back with this comment' });
    expect(send).toBeDisabled();
    const user = userEvent.setup();
    await user.type(within(box).getByRole('textbox', { name: 'Or say what to change' }), 'Keep the old name.');
    await user.click(send);
    expect(await within(box).findByRole('status')).toHaveTextContent('The agent does the work again with your comment');
    expect(posts()).toMatchObject([{ path: `/tasks/${ID}/send-back`, body: { text: 'Keep the old name.', resultSha256: SHA } }]);
    expect(posts()[0].headers['X-Kelvyron-Intent']).toBe('mission');
    expect(passkeys.get).not.toHaveBeenCalled();
  });

  it('says what came next: an approval to give, or a start to do', async () => {
    for (const [started, text] of [[{ status: 'APPROVAL_REQUIRED', approvalId: 'apr-9' }, 'needs an approval'], [null, 'not started yet']] as const) {
      const { adapter } = live({ [`/tasks/${ID}`]: detail(review()), [`/tasks/${ID}/send-back`]: { taskId: ID, status: 'SENT_BACK', workflowResumed: null, started } });
      const { unmount } = show(adapter);
      const box = await screen.findByTestId('task-review');
      const user = userEvent.setup();
      await user.type(await within(box).findByRole('textbox'), 'Again please');
      await user.click(within(box).getByRole('button', { name: 'Send back with this comment' }));
      expect(await within(box).findByRole('status')).toHaveTextContent(text);
      unmount();
    }
  });

  it('a result that changed meanwhile is said, and nothing is signed', async () => {
    const { adapter, passkeys } = live({ [`/tasks/${ID}`]: detail(review()), [OPTIONS]: () => jsonResponse({ error: { code: 'NOT_IN_REVIEW', message: 'x' } }, 409) });
    show(adapter);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept this result' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The result changed since this page read it');
    expect(passkeys.get).not.toHaveBeenCalled();
  });

  it('what the page cannot do is not offered: failed checks, no more send back, terminal-only acceptance, read-only access, demo', async () => {
    const cases: Array<[unknown, { session?: unknown; status?: unknown }, { accept: boolean; back: boolean; text: string }]> = [
      [review({ failedChecks: ['test'] }), {}, { accept: false, back: true, text: '--exception' }],
      [review({ cannotSendBack: 'This task was already sent back 5 times.' }), {}, { accept: true, back: false, text: 'already sent back 5 times' }],
      [review(), { status: { ...STATUS, capabilities: { ...STATUS.capabilities, taskReview: false } } }, { accept: false, back: true, text: 'in a terminal only' }],
      [review(), { session: TOKEN_SESSION }, { accept: false, back: false, text: 'Sign in to review this result' }],
    ];
    for (const [r, opts, want] of cases) {
      const { adapter } = live({ [`/tasks/${ID}`]: detail(r) }, opts);
      const { unmount } = show(adapter);
      const box = await screen.findByTestId('task-review');
      await waitFor(() => expect(box).toHaveTextContent(want.text));
      await waitFor(() => expect([within(box).queryByRole('button', { name: 'Accept this result' }) !== null, within(box).queryByRole('textbox') !== null]).toEqual([want.accept, want.back]));
      unmount();
    }
    await expect(new DemoRuntimeAdapter().sendTaskBack()).rejects.toBeInstanceOf(OperationUnavailableError);
  });

  it('the page of the objective offers the same review, and no command to type', async () => {
    const stage = (key: string, status: string) => ({ key, title: key, kind: 'SEQUENTIAL', status, taskIds: [key === 'work' ? ID : `task-${key}`], agents: [], dependsOn: [], gate: null });
    const RUN = { id: 'run-rev-1', workflowId: 'software-delivery', name: 'Software delivery', projectId: 'p', status: 'RUNNING', progress: 0.5, currentStage: 'work', stages: [stage('plan', 'COMPLETED'), stage('work', 'REVIEW')], validation: [], blockers: [], startedAt: '2027-01-01T07:00:00Z', updatedAt: '2027-01-01T07:10:00Z', objective: 'Import' };
    const row = (id: string, key: string, type: string, status: string) => ({ id, title: key === 'work' ? 'Add the import' : key, type, status, workflowRunId: 'run-rev-1', workflowKey: key, objective: key, acceptanceCriteria: [], dependencies: [], history: [], priority: 'MEDIUM' });
    const tasks = [row('task-plan', 'plan', 'planning', 'COMPLETED'), row(ID, 'work', 'implementation', 'REVIEW')];
    const page = (items: unknown[]) => ({ items, total: items.length, nextCursor: null });
    const { adapter } = live({ '/workflow-runs': page([RUN]), '/workflow-runs/run-rev-1': RUN, '/tasks': page(tasks), '/approvals': page([]), '/runtime/attention': page([]), [`/tasks/${ID}`]: detail(review()) });
    render(<MemoryRouter initialEntries={['/objectives/run-rev-1']}><RuntimeProvider adapter={adapter}><Routes><Route path="/objectives/:runId" element={<ObjectivePage />} /></Routes></RuntimeProvider></MemoryRouter>);
    const now = await screen.findByTestId('objective-now');
    expect(now).toHaveAttribute('data-kind', 'review');
    expect(await within(now).findByRole('button', { name: 'Accept this result' })).toBeInTheDocument();
    expect(now).not.toHaveTextContent('kelvyron task review');
  });

  it('in French, and nothing for a task that waits for nobody or an older runtime', async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'fr');
    const { adapter } = live({ [`/tasks/${ID}`]: detail(review({ cannotSendBack: 'This task was already sent back 5 times.' })) });
    const { unmount } = show(adapter);
    const box = await screen.findByTestId('task-review');
    expect(await within(box).findByRole('button', { name: 'Accepter ce résultat' })).toBeInTheDocument();
    expect(box).toHaveTextContent('Cette tâche a déjà été renvoyée 5 fois.');
    unmount();
    expect(mapTaskDetail(detail(null)).personReview).toBeNull();
    expect(mapTaskDetail(detail(undefined)).personReview).toBeNull();
    expect(mapTaskDetail(detail(review({ resultSha256: 'x' }))).personReview).toBeNull();
  });
});
