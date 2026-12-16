// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Read-only web decisions and provider changes in the default in-process mode (with the
// install steps), the passphrase field of the first sign-in after a restart (sealed passkey store),
// the unlock prompt of a decision, and how stored keys are protected. Fake authenticator, route table.
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { bindingDigest } from '../src/services/auth/webauthn';
import { mapProviderSettings, mapRuntimeStatus, mapWebAuthState } from '../src/services/api/mappers';
import type { DecisionBinding } from '../src/types/domain';
import { jsonResponse, renderApp } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: false, csrfToken: CSRF };
const READ_ONLY_STATUS = { available: true, version: '2.1.0', capabilities: { events: false, approvalDecisions: false, approverDaemonRequired: true, missions: true, webAuth: true, agentQuestions: false, usage: true, providerConfig: true } };
const STEPS = ['scripts/install-approver-identity.sh --dry-run --client-user "$USER"', 'sudo scripts/install-approver-identity.sh --client-user "$USER"'];
const AUTH_RO = { mode: 'in-process', rpId: 'localhost', enrolled: true, enrollmentOpen: false, totp: false, decisions: false, signedIn: true, storeIntegrity: 'VALID', storeLocked: false, approverDaemonRequired: true, readOnlyReason: 'Web approval decisions and provider key changes need the separate approver identity.', installSteps: STEPS };
const APPROVAL = { id: 'apr-1', status: 'PENDING', action: 'git.push', class: 'EXTERNAL', target: 'origin/main', environment: 'local', scope: 'origin/main', requestedBy: 'agent', requestedAt: '2026-12-12T08:00:00Z', integrity: 'VALID' };

function live(routes: Record<string, unknown>) {
  const passkeys = { create: vi.fn(async () => ({ id: 'n', response: {} })), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const route = routes[path] ?? routes[path.split('?')[0]];
    if (route === undefined) return new Response('not found', { status: 404 });
    return typeof route === 'function' ? (route as (i?: RequestInit) => Response)(init) : jsonResponse(route);
  });
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys });
  const posts = () => fetchImpl.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'POST').map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), body: JSON.parse(String((i as RequestInit).body)) }));
  return { adapter, passkeys, posts };
}

describe('mappers', () => {
  it('maps the cycle 2.16 auth state, tolerating older runtimes', () => {
    const m = mapWebAuthState(AUTH_RO);
    expect(m).toMatchObject({ approverDaemonRequired: true, storeIntegrity: 'VALID', storeLocked: false, installSteps: STEPS });
    expect(mapWebAuthState({ mode: 'in-process' })).toMatchObject({ approverDaemonRequired: false, storeIntegrity: 'UNKNOWN', storeLocked: false, installSteps: [], readOnlyReason: null });
    expect(mapWebAuthState({ storeIntegrity: 'SOMETHING' }).storeIntegrity).toBe('UNKNOWN');
    expect(mapRuntimeStatus(READ_ONLY_STATUS).capabilities.approverDaemonRequired).toBe(true);
  });
  it('maps key protection and store warnings without ever keeping a value', () => {
    const v = mapProviderSettings({
      providers: [{ id: 'openai', kind: 'ai', method: 'x', key: { provider: 'openai', variable: 'OPENAI_API_KEY', stored: true, last4: 'WXYZ', source: 'store', protection: 'keyring', value: 'should-not-pass' } }],
      settings: [], writable: true, note: 'n', storeWarning: 'Provider keys are stored UNENCRYPTED', keyStorage: 'Stored keys are encrypted', warning: null,
    });
    expect(v.providers[0].key?.protection).toBe('keyring');
    expect(JSON.stringify(v)).not.toContain('should-not-pass');
    expect(v.storeWarning).toMatch(/UNENCRYPTED/); expect(v.keyStorage).toMatch(/encrypted/);
  });
});

describe('in-process default: read-only with the install steps', () => {
  it('the approvals page shows the notice with the exact commands; the decision controls are disabled', async () => {
    const { adapter, posts } = live({ '/runtime/status': READ_ONLY_STATUS, '/session': HUMAN, '/auth/status': AUTH_RO, '/approvals': [APPROVAL] });
    renderApp(adapter, '/approvals?id=apr-1');
    const notice = await screen.findByTestId('approver-identity-notice');
    expect(notice).toHaveTextContent(/Read-only: web approval decisions need the separate approver identity/);
    const steps = within(notice).getByTestId('approver-install-steps');
    for (const s of STEPS) expect(steps).toHaveTextContent(s);
    const panel = await screen.findByTestId('approval-decision');
    await waitFor(() => expect(within(panel).getByTestId('decision-unavailable')).toHaveTextContent(/separate approver identity/));
    expect(within(panel).getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(posts()).toEqual([]);
  });
  it('the providers page shows the notice and keeps the editor read-only', async () => {
    const settings = { providers: [], settings: [], writable: false, notWritableReason: 'Web approval decisions and provider key changes need the separate approver identity.', storeError: null, note: 'Keys are write-only.', keyStorage: 'Stored keys are encrypted (AES-256-GCM).', storeWarning: null };
    const { adapter } = live({ '/runtime/status': READ_ONLY_STATUS, '/session': HUMAN, '/auth/status': AUTH_RO, '/providers': [], '/providers/settings': settings });
    renderApp(adapter, '/providers');
    expect(await screen.findByTestId('approver-identity-notice')).toHaveTextContent(/provider key and settings changes need the separate approver identity/);
    expect(await screen.findByTestId('provider-config-unavailable')).toHaveTextContent(/separate approver identity/);
    expect(screen.getByTestId('key-storage')).toHaveTextContent(/AES-256-GCM/);
  });
  it('daemon mode shows no notice', async () => {
    const { adapter } = live({ '/runtime/status': { ...READ_ONLY_STATUS, capabilities: { ...READ_ONLY_STATUS.capabilities, approvalDecisions: true, approverDaemonRequired: false } }, '/session': HUMAN, '/auth/status': { ...AUTH_RO, mode: 'daemon', approverDaemonRequired: false, installSteps: [], readOnlyReason: null, storeIntegrity: 'DAEMON' }, '/approvals': [APPROVAL] });
    renderApp(adapter, '/approvals');
    await screen.findByRole('heading', { level: 1, name: 'Approvals' });
    await waitFor(() => expect(screen.queryByTestId('approver-identity-notice')).toBeNull());
  });
});

describe('sealed in-process passkey store', () => {
  it('the first sign-in after a restart asks for the approver passphrase and sends it with the passkey', async () => {
    const user = userEvent.setup();
    let session: unknown = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
    const { adapter, passkeys, posts } = live({
      '/runtime/status': READ_ONLY_STATUS, '/session': () => jsonResponse(session),
      '/auth/status': { ...AUTH_RO, signedIn: false, storeLocked: true, storeIntegrity: 'LOCKED' },
      '/auth/login/options': () => jsonResponse({ loginId: 'L1', publicKey: { challenge: 'L1', rpId: 'localhost', allowCredentials: [] } }),
      '/auth/login': () => { session = { ...HUMAN }; return jsonResponse({ session: HUMAN }); },
    });
    renderApp(adapter, '/login', { root: true });
    const field = await screen.findByTestId('unlock-passphrase');
    const button = screen.getByRole('button', { name: /Sign in with a passkey/ });
    expect(button).toBeDisabled();
    await user.type(within(field).getByLabelText(/Approver passphrase/), 'correct horse battery staple');
    await user.click(button);
    await waitFor(() => expect(passkeys.get).toHaveBeenCalled());
    await waitFor(() => expect(posts().find((p) => p.path === '/auth/login')?.body).toMatchObject({ loginId: 'L1', passphrase: 'correct horse battery staple' }));
  });
  it('a store that fails its seal check is reported with the repair commands', async () => {
    const { adapter } = live({ '/runtime/status': READ_ONLY_STATUS, '/session': { authenticated: false }, '/auth/status': { ...AUTH_RO, signedIn: false, storeIntegrity: 'TAMPERED' } });
    renderApp(adapter, '/login', { root: true });
    expect(await screen.findByText(/fails its integrity check/)).toHaveTextContent(/kelvyron web credentials seal/);
  });
  it('an unsealed store (created before 2.16) is explained without claiming tampering', async () => {
    const { adapter } = live({ '/runtime/status': READ_ONLY_STATUS, '/session': { authenticated: false }, '/auth/status': { ...AUTH_RO, signedIn: false, storeIntegrity: 'UNSEALED' } });
    renderApp(adapter, '/login', { root: true });
    expect(await screen.findByTestId('store-unsealed')).toHaveTextContent(/not sealed yet.*kelvyron web credentials seal/);
    expect(screen.queryByText(/fails its integrity check/)).toBeNull();
  });
  it('a decision refused because the store is locked offers to unlock it with the passphrase', async () => {
    const user = userEvent.setup();
    const binding: DecisionBinding = { v: 1, kind: 'bootstrap.web.decision', rpId: 'localhost', nonce: 'n1', issuedAt: '2026-12-13T10:00:00.000Z', notAfter: '2026-12-13T10:02:00.000Z', decision: 'REJECT', approval: { id: 'apr-1', action: 'git.push', target: 'origin/main', environment: 'local', scope: 'origin/main', class: 'EXTERNAL', context: null }, grant: null, reason: 'not now please' };
    const STATUS = { ...READ_ONLY_STATUS, capabilities: { ...READ_ONLY_STATUS.capabilities, approvalDecisions: true, approverDaemonRequired: false } };
    const { adapter, posts } = live({
      '/runtime/status': STATUS, '/session': { ...HUMAN, canDecide: true }, '/auth/status': { ...AUTH_RO, approverDaemonRequired: false, installSteps: [], decisions: true }, '/approvals': [APPROVAL],
      '/approvals/apr-1/decision/options': async () => jsonResponse({ stepUpId: 'n1', binding, publicKey: { challenge: await bindingDigest(binding), rpId: 'localhost', allowCredentials: [] } }),
      '/approvals/apr-1/decision': () => jsonResponse({ error: { code: 'PASSKEY_STORE_LOCKED', message: 'The passkey store is locked since the server started.' } }, 423),
      '/auth/unlock': () => jsonResponse({ storeIntegrity: 'VALID' }),
    });
    renderApp(adapter, '/approvals?id=apr-1');
    const panel = await screen.findByTestId('approval-decision');
    await waitFor(() => expect(within(panel).queryByTestId('decision-unavailable')).toBeNull());
    await user.type(within(panel).getByRole('textbox'), 'not now please');
    await user.click(within(panel).getByRole('button', { name: 'Reject' }));
    await user.click(await within(panel).findByRole('button', { name: /Confirm with passkey/ }));
    const form = await within(panel).findByRole('form', { name: 'Unlock the passkey store' });
    await user.type(within(form).getByLabelText(/Approver passphrase/), 'correct horse battery staple');
    await user.click(within(form).getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(posts().find((p) => p.path === '/auth/unlock')?.body).toEqual({ passphrase: 'correct horse battery staple' }));
    expect(await within(panel).findByRole('status')).toHaveTextContent(/unlocked/);
  });
});

describe('sign out (found by the browser e2e run)', () => {
  it('signing out keeps the sign-in page open instead of going to a page that can no longer load', async () => {
    const user = userEvent.setup();
    let signedIn = true;
    const { adapter, posts } = live({
      '/runtime/status': READ_ONLY_STATUS, '/auth/status': { ...AUTH_RO, signedIn: false },
      '/session': () => jsonResponse(signedIn ? HUMAN : { authenticated: false, kind: 'anonymous' }),
      '/auth/logout': () => { signedIn = false; return jsonResponse({ signedOut: true }); },
    });
    renderApp(adapter, '/login', { root: true });
    await user.click(await screen.findByRole('button', { name: /Sign out/ }));
    await waitFor(() => expect(posts().some((p) => p.path === '/auth/logout')).toBe(true));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Sign out/ })).toBeNull());
    expect(screen.getByRole('form', { name: 'Enroll a passkey' })).toBeInTheDocument();
  });
});
