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
import { mapFileChange, mapTaskDetail } from '../src/services/api/mappers';
import { bindingDigest, canonical, sha256Hex } from '../src/services/auth/webauthn';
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
const binding = (over: { note?: string; read?: TaskReviewBinding['read']; task?: Partial<TaskReviewBinding['task']> } = {}): TaskReviewBinding => ({
  v: 1, kind: 'kelvyron.web.task-review', rpId: 'localhost', nonce: 'n'.repeat(43), issuedAt: '2027-01-01T10:00:00Z', notAfter: '2027-01-01T10:05:00Z',
  action: 'task.accept', note: over.note ?? '', task: { id: ID, title: 'Add the import', resultSha256: SHA, sensitiveFiles: 60, ...(over.task ?? {}) }, read: over.read ?? null,
});

function live(routes: Record<string, unknown>, { session = HUMAN, status = STATUS }: { session?: unknown; status?: unknown } = {}) {
  const passkeys = { create: vi.fn(async () => ({ id: 'n', response: {} })), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
  const all: Record<string, unknown> = { '/runtime/status': status, '/session': session, [CHANGE]: content(), ...routes };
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
const CHANGE = `/tasks/${ID}/change`;
const MARK = 'e'.repeat(64);
type Ref = { list: string; index: number };
const line = (op: string, text: string, before: number | null, after: number | null, cut = 0) => ({ op, text, before, after, cut });
const FILE = { kind: 'FILE', executable: false, size: 3, target: null };
const change = (ref: Ref, over = {}) => ({ ...ref, file: 'x', base: 'GIT', before: FILE, after: FILE, content: 'TEXT', hunks: [{ lines: [line(' ', 'same', 1, 1), line('-', 'old', 2, null), line('+', 'new', null, 2)] }], added: 1, removed: 1, notShown: 0, masked: 0, lastBreak: false, sha256: MARK, ...over });
const bodyOf = <T,>(init?: RequestInit) => JSON.parse(String(init!.body)) as T;
/** Answers each file; over can depend on the place asked. */
const content = (over: (r: Ref) => object = () => ({})) => (init?: RequestInit) => { const { list, index } = bodyOf<Ref>(init); return jsonResponse(change({ list, index }, over({ list, index }))); };
/** The runtime signs the list of files the page sent. */
const signing = (init?: RequestInit) => { const { read } = bodyOf<{ read?: unknown[] }>(init); return (async () => options(binding({ read: read ? { files: read.length, sha256: await sha256Hex(canonical(read)) } : null })))(); };
afterEach(() => { window.localStorage.removeItem(LANGUAGE_STORAGE_KEY); setLanguageForTests('en'); });

describe('review of a task from the web UI', () => {
  it('shows why it waits and the files to read, then accepts with the passkey over that result', async () => {
    let done = false;
    const { adapter, passkeys, posts } = live({
      [`/tasks/${ID}`]: () => jsonResponse(detail(done ? null : review(), done ? 'COMPLETED' : 'REVIEW')),
      [OPTIONS]: signing,
      [`/tasks/${ID}/accept`]: () => { done = true; return jsonResponse({ taskId: ID, status: 'COMPLETED', workflowResumed: 'run-1' }); },
    });
    show(adapter);
    const box = await screen.findByTestId('task-review');
    expect(box).toHaveTextContent('files that other tools run or obey');
    expect(box).toHaveTextContent('What the agent says it did'); expect(box).toHaveTextContent('Import added.');
    const first = within(box).getByRole('list', { name: 'To read before accepting' });
    expect(first).toHaveTextContent('.claude/settings.json'); expect(first).toHaveTextContent('and 58 more');
    await userEvent.setup().click(await within(box).findByRole('button', { name: 'Accept this result' }));
    // The page reads the task again at once and shows the same sentence from another place.
    await waitFor(() => expect(screen.getByText(/Result accepted\. The work goes on\./)).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByTestId('task-review')).toBeNull());
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    const [o, a] = posts().filter((p) => p.path !== CHANGE);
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

  it('the files to read are open on what changed in them; the others open on a click', async () => {
    const { adapter, posts } = live({ [`/tasks/${ID}`]: detail(review()) });
    show(adapter);
    const box = await screen.findByTestId('task-review');
    const first = await within(box).findByRole('region', { name: 'Content of .envrc' });
    await within(box).findByRole('region', { name: 'Content of .claude/settings.json' });
    expect([...first.querySelectorAll('tr')].map((r) => [r.getAttribute('data-op'), r.textContent])).toEqual([[' ', '11same'], ['-', '2-removedold'], ['+', '2+addednew']]);
    expect(posts().map((p) => p.body)).toEqual([0, 1].map((index) => ({ resultSha256: SHA, list: 'sensitive', index })));
    for (const p of posts()) expect(p.headers['X-Kelvyron-Intent']).toBe('task-review');
    expect(box).toHaveTextContent('Files to read that you have not opened: 58.');
    await userEvent.setup().click(within(box).getByRole('button', { name: 'src/a.ts' }));
    await within(box).findByRole('region', { name: 'Content of src/a.ts' });
    expect(posts().at(-1)!.body).toEqual({ resultSha256: SHA, list: 'changed', index: 2 });
  });

  it('says what the lines do not show: hidden values, hidden characters, links, programs, files it does not show', async () => {
    const cases: Array<[object, string]> = [
      [{ base: 'NEW', before: null, masked: 1, hunks: [{ lines: [line('+', 'key = [REDACTED:CREDENTIAL]\u202E', null, 1, 12)] }] }, 'New: the last version saved in git does not have it.Hidden values: 1.'],
      [{ base: 'NEW', before: null, hunks: [{ lines: [line('+', 'key = [REDACTED:CREDENTIAL]\u202E', null, 1, 12)] }] }, 'key = hidden\\u{202E} (12 more characters)'],
      [{ after: null }, 'This file was deleted.'], [{ before: null, after: null, content: 'NONE', hunks: [] }, 'does not find this file'],
      [{ after: { ...FILE, kind: 'LINK', target: '/etc/passwd' } }, 'It is a link to /etc/passwd. KELVYRON does not follow it.'],
      [{ after: { ...FILE, executable: true }, hunks: [], added: 0, removed: 0 }, 'It can now be run as a program.'],
      [{ content: 'SECRET', hunks: [] }, 'its content is not shown here'], [{ content: 'TOO_LARGE', hunks: [] }, 'too large'], [{ content: 'BINARY', hunks: [] }, 'not text'], [{ content: 'UNREADABLE', hunks: [] }, 'could not read this file safely'],
      [{ content: 'something new', hunks: [] }, 'could not read this file safely'], [{ content: 'NOTE', hunks: [] }, 'This is a remark of KELVYRON'],
      [{ base: 'NO_GIT', before: null }, 'no earlier version to compare with'], [{ notShown: 9 }, 'Lines not shown here: 9.'], [{ lastBreak: true, hunks: [] }, 'line break at the end'], [{ hunks: [] }, 'Same content as the last saved version.'],
    ];
    for (const [over, text] of cases) {
      const { adapter } = live({ [`/tasks/${ID}`]: detail(review({ sensitive: { total: 1, files: ['f'] } })), [CHANGE]: content(() => over) });
      const { unmount } = show(adapter);
      const list = await screen.findByRole('list', { name: 'To read before accepting' });
      await waitFor(() => expect(list).toHaveTextContent(text));
      unmount();
    }
    expect(() => mapFileChange(change({ list: 'sensitive', index: 1 }), { list: 'sensitive', index: 0 })).toThrow(TypeError);
  });

  it('what the passkey signs covers the files that were read; a list the page did not send is never signed', async () => {
    const read = [{ list: 'sensitive' as const, index: 0, sha256: MARK }];
    const good = { files: 1, sha256: await sha256Hex(canonical(read)) };
    for (const [sent, got, ok] of [[read, good, true], [read, null, false], [read, { ...good, files: 2 }, false], [read, { ...good, sha256: MARK }, false], [[], good, false], [[], null, true]] as const) {
      const { adapter } = live({ [OPTIONS]: () => options(binding({ read: got })) });
      expect((await adapter.prepareTaskAccept(ID, { resultSha256: SHA, read: [...sent] }, '')).digestVerified).toBe(ok);
    }
    const { adapter, posts, passkeys } = live({ [`/tasks/${ID}`]: detail(review()), [OPTIONS]: signing, [`/tasks/${ID}/accept`]: { taskId: ID, status: 'COMPLETED', workflowResumed: null } });
    show(adapter);
    await screen.findByRole('region', { name: 'Content of .claude/settings.json' });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept this result' }));
    await waitFor(() => expect(passkeys.get).toHaveBeenCalledTimes(1));
    expect((posts().find((p) => p.path === OPTIONS)!.body.read as Ref[]).map((r) => r.index).sort()).toEqual([0, 1]);
  });

  it('a file that changed after it was read: nothing is accepted, and it is shown again', async () => {
    let text = 'first';
    const { adapter, passkeys } = live({ [`/tasks/${ID}`]: detail(review()), [CHANGE]: content(() => ({ hunks: [{ lines: [line('+', text, null, 1)] }] })), [OPTIONS]: () => jsonResponse({ error: { code: 'FILE_CHANGED', message: 'x' } }, 409) });
    show(adapter);
    expect(await screen.findByRole('region', { name: 'Content of .envrc' })).toHaveTextContent('first');
    text = 'second';
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept this result' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A file changed since you read it here. Nothing was accepted');
    await waitFor(() => expect(screen.getByRole('region', { name: 'Content of .envrc' })).toHaveTextContent('second'));
    expect(passkeys.get).not.toHaveBeenCalled();
  });

  it('a file that could not be read is said, and read again on request; without a session only the names are given', async () => {
    let fail = true;
    const one = review({ sensitive: { total: 1, files: ['.envrc'] } });
    const { adapter } = live({ [`/tasks/${ID}`]: detail(one), [CHANGE]: (i?: RequestInit) => (fail ? jsonResponse({ error: { code: 'INTERNAL', message: 'x' } }, 500) : content()(i)) });
    const { unmount } = show(adapter);
    fail = await screen.findByRole('button', { name: 'Try again' }).then(() => false);
    expect(screen.getByTestId('task-review')).toHaveTextContent('Files to read that you have not opened: 1.');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('region', { name: 'Content of .envrc' });
    expect(screen.getByTestId('task-review')).not.toHaveTextContent('you have not opened');
    unmount();
    const token = live({ [`/tasks/${ID}`]: detail(one) }, { session: TOKEN_SESSION });
    show(token.adapter);
    const box = await screen.findByTestId('task-review');
    await waitFor(() => expect(box).toHaveTextContent('Sign in to read what changed in these files'));
    expect(box).toHaveTextContent('.envrc'); expect(token.posts()).toEqual([]);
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
    expect(posts().filter((p) => p.path !== CHANGE)).toMatchObject([{ path: `/tasks/${ID}/send-back`, body: { text: 'Keep the old name.', resultSha256: SHA } }]);
    expect(posts().at(-1)!.headers['X-Kelvyron-Intent']).toBe('mission');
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
    await screen.findByRole('region', { name: 'Content of .envrc' });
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
