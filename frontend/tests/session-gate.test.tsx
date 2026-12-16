// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Session gate (src/app/SessionGate.tsx): without a session, or once it has expired, every page but
// the sign-in page gives way to the sign-in page, which brings the person back afterwards (next).
// The runtime being unreachable is not a sign-out. Backend is a route table.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { EXPIRY_GRACE_MS, SessionGate, sessionEnd } from '../src/app/SessionGate';
import { pageNavigation } from '../src/app/workspace';
import { TEST_PROJECT, fakeHttp, jsonResponse, renderApp } from './helpers';

const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: 'csrf-token-0123456789abcdefghij' };
const STATUS = { available: true, version: '2.1.0', capabilities: { events: false, approvalDecisions: true, missions: true, webAuth: true, agentQuestions: true, usage: true } };
const AUTH = { storeIntegrity: { status: 'VALID' }, enrolled: true, methods: ['webauthn'] };
const PAGE = { items: [], page: { limit: 50, nextCursor: null, total: 0 } };
const expired = () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'A valid bearer token or a signed-in session is required.' } }, 401);
const requested = (fetchImpl: { mock: { calls: unknown[][] } }, path: string) => fetchImpl.mock.calls.some(([u]) => String(u).replace('/api/v1', '').split('?')[0] === path);

// Inside a project the sign-in page is the server's, outside any project: the page loads it again
// (pageNavigation, replaced here) with the project page to come back to.
const leaving = () => vi.spyOn(pageNavigation, 'replace').mockImplementation(() => {});
const signInFor = (page: string) => `/login?next=${encodeURIComponent(`/p/${TEST_PROJECT}${page}`)}`;

describe('session gate', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('without a session, a page gives way to the sign-in page and its data is never read', async () => {
    const replace = leaving();
    const { adapter, fetchImpl } = fakeHttp({ '/session': expired, '/auth/status': AUTH, '/runtime/status': expired, '/approvals': expired });
    renderApp(adapter, '/approvals');
    await waitFor(() => expect(replace).toHaveBeenCalledWith(signInFor('/approvals')));
    expect(screen.queryByRole('heading', { name: 'Approvals' })).toBeNull();
    expect(requested(fetchImpl, '/approvals')).toBe(false);
  });

  it('a session that expires while a page is open sends the page to sign-in at the next refused request', async () => {
    let valid = true;
    const { adapter } = fakeHttp({
      '/session': () => (valid ? jsonResponse(HUMAN) : expired()), '/auth/status': AUTH,
      '/runtime/status': () => (valid ? jsonResponse(STATUS) : expired()), '/approvals': () => (valid ? jsonResponse(PAGE) : expired()),
    });
    const replace = leaving();
    renderApp(adapter, '/approvals');
    await waitFor(() => expect(screen.queryByTestId('session-check')).toBeNull());
    expect(replace).not.toHaveBeenCalled();
    valid = false;
    // Any read the page makes now is refused with 401: the gate checks the session and gives way.
    await act(async () => { await adapter.getRuntimeStatus().catch(() => null); });
    await waitFor(() => expect(replace).toHaveBeenCalledWith(signInFor('/approvals')));
  });

  it('a page left alone goes to sign-in right after the time the runtime said the session ends', async () => {
    const end = Date.now() + 300;
    const { adapter } = fakeHttp({
      '/session': () => (Date.now() < end ? jsonResponse({ ...HUMAN, idleExpiresAt: new Date(end).toISOString(), expiresAt: new Date(end + 3_600_000).toISOString() }) : expired()),
      '/auth/status': AUTH, '/runtime/status': STATUS, '/approvals': PAGE,
    });
    const replace = leaving();
    renderApp(adapter, '/approvals');
    await waitFor(() => expect(screen.queryByTestId('session-check')).toBeNull());
    expect(replace).not.toHaveBeenCalled();
    // No request and no minute check in between: the timer set from idleExpiresAt does it.
    await waitFor(() => expect(replace).toHaveBeenCalledWith(signInFor('/approvals')), { timeout: 300 + EXPIRY_GRACE_MS + 2_000 });
  });

  it('coming back to the tab (focus) checks the session at once', async () => {
    let valid = true;
    const { adapter } = fakeHttp({
      '/session': () => (valid ? jsonResponse(HUMAN) : expired()), '/auth/status': AUTH,
      '/runtime/status': () => (valid ? jsonResponse(STATUS) : expired()), '/approvals': () => (valid ? jsonResponse(PAGE) : expired()),
    });
    const replace = leaving();
    renderApp(adapter, '/approvals');
    await waitFor(() => expect(screen.queryByTestId('session-check')).toBeNull());
    valid = false;
    act(() => { fireEvent(window, new Event('focus')); });
    await waitFor(() => expect(replace).toHaveBeenCalledWith(signInFor('/approvals')));
  });

  it('once the session has ended, the header no longer shows the person as signed in', async () => {
    let valid = true;
    const { adapter } = fakeHttp({
      '/session': () => (valid ? jsonResponse(HUMAN) : expired()), '/auth/status': AUTH,
      '/runtime/status': () => (valid ? jsonResponse(STATUS) : expired()), '/projects': () => (valid ? jsonResponse(PAGE) : expired()),
    });
    renderApp(adapter, '/', { root: true });
    expect(await screen.findByRole('link', { name: 'owner' })).toBeInTheDocument();
    valid = false;
    act(() => { fireEvent(window, new Event('focus')); });
    expect(await screen.findByRole('button', { name: /Sign in with a passkey/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('link', { name: 'owner' })).toBeNull());
  });

  it('the project sign-in address opens the server sign-in page, with the project page as next', async () => {
    const replace = leaving();
    const { adapter } = fakeHttp({ '/session': expired, '/auth/status': AUTH, '/runtime/status': expired });
    renderApp(adapter, `/login?next=${encodeURIComponent('/control?run=run-1')}`);
    await waitFor(() => expect(replace).toHaveBeenCalledWith(signInFor('/control?run=run-1')));
    expect(screen.queryByRole('button', { name: /Sign in with a passkey/ })).toBeNull();
  });

  it('signed in on the server sign-in page, the person goes back to the project page (a page load)', async () => {
    const replace = leaving();
    const { adapter } = fakeHttp({ '/session': expired, '/auth/status': AUTH, '/runtime/status': expired, '/projects': PAGE });
    vi.spyOn(adapter, 'signInWithPasskey').mockResolvedValue(undefined as never);
    renderApp(adapter, signInFor('/tasks'), { root: true });
    fireEvent.click(await screen.findByRole('button', { name: /Sign in with a passkey/ }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`/p/${TEST_PROJECT}/tasks`));
  });

  it('a refused session reads "Signed out" in the header, not "Runtime unreachable", and no stream badge', async () => {
    leaving();
    let valid = true;
    const { adapter } = fakeHttp({
      '/session': () => (valid ? jsonResponse(HUMAN) : expired()), '/auth/status': AUTH,
      '/runtime/status': () => (valid ? jsonResponse(STATUS) : expired()), '/approvals': () => (valid ? jsonResponse(PAGE) : expired()),
    });
    renderApp(adapter, '/approvals');
    const health = await screen.findByLabelText('Runtime health');
    await waitFor(() => expect(health).toHaveTextContent('Runtime online'));
    valid = false;
    act(() => { fireEvent(window, new Event('focus')); });
    await waitFor(() => expect(health).toHaveTextContent('Signed out'));
    expect(health).not.toHaveTextContent('Runtime unreachable');
    expect(health).not.toHaveTextContent(/Reconnecting|Connecting|Closed/);
  });

  it('a runtime that does not answer still reads "Runtime unreachable"', async () => {
    const { adapter } = fakeHttp({ '/session': () => jsonResponse(HUMAN), '/auth/status': AUTH, '/runtime/status': () => { throw new TypeError('Failed to fetch'); }, '/approvals': PAGE });
    renderApp(adapter, '/approvals');
    const health = await screen.findByLabelText('Runtime health');
    await waitFor(() => expect(health).toHaveTextContent('Runtime unreachable'));
    expect(health).not.toHaveTextContent('Signed out');
  });

  it('sessionEnd: the sooner of the idle and absolute expiry; null without either', () => {
    expect(sessionEnd({ expiresAt: '2026-12-16T10:00:00.000Z', idleExpiresAt: '2026-12-16T09:15:00.000Z' })).toBe(Date.parse('2026-12-16T09:15:00.000Z'));
    expect(sessionEnd({ expiresAt: '2026-12-16T10:00:00.000Z', idleExpiresAt: null })).toBe(Date.parse('2026-12-16T10:00:00.000Z'));
    expect(sessionEnd({ expiresAt: null, idleExpiresAt: 'not a date' })).toBeNull();
  });

  it('the runtime being unreachable is not a sign-out: the page stays and says so', async () => {
    const { adapter } = fakeHttp({ '/session': () => { throw new TypeError('Failed to fetch'); } });
    renderApp(adapter, '/approvals');
    await waitFor(() => expect(screen.queryByTestId('session-check')).toBeNull());
    expect(screen.queryByRole('button', { name: /Sign in with a passkey/ })).toBeNull();
  });

  it('the sign-in address keeps the page to come back to; the sign-in page itself is never gated', async () => {
    const { adapter } = fakeHttp({ '/session': expired });
    const Where = () => { const l = useLocation(); return <p data-testid="where">{l.pathname}{l.search}</p>; };
    render(
      <MemoryRouter initialEntries={['/tasks?id=task-1']}>
        <RuntimeProvider adapter={adapter}>
          <Routes>
            <Route path="/login" element={<SessionGate><Where /></SessionGate>} />
            <Route path="*" element={<SessionGate><p>secret page</p></SessionGate>} />
          </Routes>
        </RuntimeProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('where')).toHaveTextContent(`/login?next=${encodeURIComponent('/tasks?id=task-1')}`);
    expect(screen.queryByText('secret page')).toBeNull();
  });
});
