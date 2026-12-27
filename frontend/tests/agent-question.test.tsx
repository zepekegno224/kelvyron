// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Agent questions: an agent asked the person instead of guessing; the task page shows the question
// and, to a signed-in person on a runtime that offers it, a form whose answer resumes the agent's
// session (POST /tasks/{id}/answer, CSRF and the "mission" intent). Backend is a route table.
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { TaskRunControl } from '../src/components/tasks/TaskRun';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { mapTaskDetail } from '../src/services/api/mappers';
import { WORK_KIND_LABEL, workHref } from '../src/utils/attention';
import { fakeHttp } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const TOKEN_SESSION = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
const STATUS = { available: true, version: '2.1.0', capabilities: { events: true, approvalDecisions: true, missions: true, webAuth: true, agentQuestions: true, taskRuns: true, executionCancel: true } };
const QUESTION = { text: 'Which greeting should the feature use: hello or bonjour?', missionId: 'msn-ask-1', askedAt: '2026-12-14T10:00:00Z', open: true, answer: null, answeredAt: null, answeredBy: null };
const waiting = (question: Record<string, unknown> = QUESTION) => mapTaskDetail({
  task: { id: 'task-1', title: 'Greeting', status: 'BLOCKED', type: 'implementation' }, notTracked: [], question,
  startability: { canStart: false, code: 'QUESTION', reason: `The agent asked a question and waits for your answer: ${QUESTION.text}`, executor: 'agent', missionId: 'msn-ask-1', command: 'kelvyron task answer task-1 --text ANSWER' },
});

function harness(routes: Record<string, unknown>, session: unknown = HUMAN) {
  const http = fakeHttp({ '/runtime/status': STATUS, '/session': session, ...routes });
  const posts = () => http.fetchImpl.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'POST')
    .map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), headers: (i as RequestInit).headers as Record<string, string>, body: JSON.parse(String((i as RequestInit).body ?? '{}')) }));
  return { ...http, posts };
}
const wrap = (adapter: HttpRuntimeAdapter, ui: React.ReactNode) => render(<MemoryRouter><RuntimeProvider adapter={adapter}>{ui}</RuntimeProvider></MemoryRouter>);

describe('agent question', () => {
  it('maps the question defensively; a detail without one has none', () => {
    expect(waiting().question).toMatchObject({ text: QUESTION.text, open: true, answer: null, missionId: 'msn-ask-1' });
    expect(waiting().startability?.code).toBe('QUESTION');
    expect(mapTaskDetail({ task: { id: 'task-1', status: 'READY' } }).question).toBeNull();
    expect(waiting({ text: 7 }).question).toBeNull();
    expect(WORK_KIND_LABEL.question).toBe('Agent question');
    expect(workHref({ kind: 'question', needsYou: true, runId: null, taskId: 'task-1', title: 'Greeting', reason: 'An agent asks', since: null, until: null, command: null, runSpentUsd: null })).toBe('/tasks?id=task-1');
  });

  it('shows the question instead of a start button, and the answer resumes the session through the protected endpoint', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = harness({ '/tasks/task-1/answer': { status: 'RUNNING', taskId: 'task-1', missionId: 'msn-next-2', parentMissionId: 'msn-ask-1', reason: null } });
    wrap(adapter, <TaskRunControl detail={waiting()} />);
    const box = await screen.findByTestId('agent-question');
    expect(box).toHaveTextContent(/The agent asks, and waits for your answer: Which greeting should the feature use: hello or bonjour\?/);
    expect(within(box).getByRole('link', { name: 'mission msn-ask-1' })).toHaveAttribute('href', '/missions/msn-ask-1');
    expect(screen.queryByRole('button', { name: 'Start mission' })).toBeNull();
    const send = await within(box).findByRole('button', { name: 'Answer and resume' });
    expect(send).toBeDisabled();
    await user.type(within(box).getByLabelText(/Your answer/), 'bonjour');
    await user.click(send);
    await waitFor(() => expect(posts().some((p) => p.path === '/tasks/task-1/answer')).toBe(true));
    const p = posts().find((x) => x.path === '/tasks/task-1/answer')!;
    expect(p.body).toEqual({ text: 'bonjour' });
    expect(p.headers['X-CSRF-Token']).toBe(CSRF);
    expect(p.headers['X-Kelvyron-Intent']).toBe('mission');
    expect(await within(box).findByRole('link', { name: 'Open mission msn-next-2' })).toBeInTheDocument();
  });

  it('files the agent names are allowed only with the box checked', async () => {
    const user = userEvent.setup();
    const question = { ...QUESTION, filesNeeded: ['tests/feature.test.js'], filesAllowed: [] };
    const { adapter, posts } = harness({ '/tasks/task-1/answer': { status: 'APPROVAL_REQUIRED', taskId: 'task-1', approvalId: 'apr-9', missionId: 'msn-ask-1', reason: 'The agent goes on in a new mission.' } });
    wrap(adapter, <TaskRunControl detail={waiting(question)} />);
    const box = await screen.findByTestId('agent-question');
    expect(box).toHaveTextContent(/It asks to change files outside the task: tests\/feature\.test\.js/);
    await user.type(within(box).getByLabelText(/Your answer/), 'bonjour');
    const send = await within(box).findByRole('button', { name: 'Answer and resume' });
    await user.click(send);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ text: 'bonjour' });
    await user.click(within(box).getByRole('checkbox', { name: /Allow these files too/ }));
    await user.click(send);
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].body).toEqual({ text: 'bonjour', allowFiles: true });
  });

  it('an answer that needs the approval first links it and keeps the text', async () => {
    const user = userEvent.setup();
    const { adapter } = harness({ '/tasks/task-1/answer': { status: 'APPROVAL_REQUIRED', taskId: 'task-1', approvalId: 'apr-9', missionId: 'msn-ask-1', reason: 'The agent goes on in a new mission.' } });
    wrap(adapter, <TaskRunControl detail={waiting()} />);
    const box = await screen.findByTestId('agent-question');
    await user.type(within(box).getByLabelText(/Your answer/), 'hello');
    await user.click(await within(box).findByRole('button', { name: 'Answer and resume' }));
    expect(await within(box).findByRole('link', { name: 'Open approval apr-9' })).toHaveAttribute('href', '/approvals?id=apr-9');
    expect(within(box).getByLabelText(/Your answer/)).toHaveValue('hello');
  });

  it('without a person signed in, no form: the terminal command instead; an answered question stays readable', async () => {
    const { adapter, posts } = harness({}, TOKEN_SESSION);
    const { unmount } = wrap(adapter, <TaskRunControl detail={waiting()} />);
    const box = await screen.findByTestId('agent-question');
    await waitFor(() => expect(box).toHaveTextContent(/kelvyron task answer task-1 --text ANSWER/));
    expect(within(box).queryByRole('textbox')).toBeNull();
    unmount();
    const answered = mapTaskDetail({ task: { id: 'task-1', title: 'Greeting', status: 'COMPLETED', type: 'implementation' }, notTracked: [], startability: { canStart: false, code: 'FINISHED', reason: 'The task is completed; there is nothing to start.', executor: 'agent' }, question: { ...QUESTION, open: false, answer: 'bonjour', answeredAt: '2026-12-14T10:05:00Z', answeredBy: 'web:owner' } });
    wrap(adapter, <TaskRunControl detail={answered} />);
    const done = await screen.findByTestId('agent-question');
    expect(done).toHaveTextContent(/The agent asked: Which greeting/);
    expect(done).toHaveTextContent(/Answer: bonjour/);
    expect(within(done).queryByRole('textbox')).toBeNull();
    expect(posts()).toHaveLength(0);
  });
});
