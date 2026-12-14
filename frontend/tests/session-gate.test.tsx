// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Session gate (src/app/SessionGate.tsx): without a session, or once it has expired, every page but
// the sign-in page gives way to the sign-in page, which brings the person back afterwards (next).
// The runtime being unreachable is not a sign-out. Backend is a route table.
import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { SessionGate } from '../src/app/SessionGate';
import { fakeHttp, jsonResponse, renderApp } from './helpers';

const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: 'csrf-token-0123456789abcdefghij' };
const STATUS = { available: true, version: '2.1.0', capabilities: { events: false, approvalDecisions: true, missions: true, webAuth: true, agentQuestions: true, usage: true } };
const AUTH = { storeIntegrity: { status: 'VALID' }, enrolled: true, methods: ['webauthn'] };
const PAGE = { items: [], page: { limit: 50, nextCursor: null, total: 0 } };
const expired = () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'A valid bearer token or a signed-in session is required.' } }, 401);
const requested = (fetchImpl: { mock: { calls: unknown[][] } }, path: string) => fetchImpl.mock.calls.some(([u]) => String(u).replace('/api/v1', '').split('?')[0] === path);

describe('session gate', () => {
  it('without a session, a page gives way to the sign-in page and its data is never read', async () => {
    const { adapter, fetchImpl } = fakeHttp({ '/session': expired, '/auth/status': AUTH, '/runtime/status': expired, '/approvals': expired });
    renderApp(adapter, '/approvals');
    expect(await screen.findByRole('button', { name: /Sign in with a passkey/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Approvals' })).toBeNull();
    expect(requested(fetchImpl, '/approvals')).toBe(false);
  });

  it('a session that expires while a page is open sends the page to sign-in at the next refused request', async () => {
    let valid = true;
    const { adapter } = fakeHttp({
      '/session': () => (valid ? jsonResponse(HUMAN) : expired()), '/auth/status': AUTH,
      '/runtime/status': () => (valid ? jsonResponse(STATUS) : expired()), '/approvals': () => (valid ? jsonResponse(PAGE) : expired()),
    });
    renderApp(adapter, '/approvals');
    await waitFor(() => expect(screen.queryByTestId('session-check')).toBeNull());
    expect(screen.queryByRole('button', { name: /Sign in with a passkey/ })).toBeNull();
    valid = false;
    // Any read the page makes now is refused with 401: the gate checks the session and gives way.
    await act(async () => { await adapter.getRuntimeStatus().catch(() => null); });
    expect(await screen.findByRole('button', { name: /Sign in with a passkey/ })).toBeInTheDocument();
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
