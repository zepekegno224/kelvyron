// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Checking the providers from their page: the button, the check made by itself when the last one is
// old, and when the login of an agent CLI ends.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { ProvidersPage } from '../src/pages/ProvidersPage';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { mapProvider, mapProviderCheck } from '../src/services/api/mappers';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { I18nProvider, LANGUAGE_STORAGE_KEY, setLanguageForTests } from '../src/i18n';
import { jsonResponse } from './helpers';

const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: 'csrf-token-0123456789abcdefghij' };
const TOKEN = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
const MIN = 60_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const codex = (over = {}) => ({ id: 'codex', name: 'codex', kind: 'agent', availability: 'AVAILABLE', auth: 'AUTHENTICATED', capabilities: [], limitations: [], checkedAt: at(-5 * MIN), lastSuccessAt: null, lastFailureAt: null, login: null, ...over });
const RESULT = { at: at(0), providers: [{ id: 'codex', kind: 'agent', status: 'AVAILABLE' }] };

function page(providers: () => unknown, { session = HUMAN as unknown, check = () => jsonResponse(RESULT) as Response | Promise<Response> } = {}) {
  const routes: Record<string, () => Response | Promise<Response>> = {
    '/runtime/status': () => jsonResponse({ available: true, version: '0.1.0', capabilities: { webAuth: true } }), '/session': () => jsonResponse(session),
    '/providers': () => jsonResponse(providers()), '/providers/check': check,
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => (routes[String(input).replace('/api/v1', '').split('?')[0]] ?? (() => new Response('not found', { status: 404 })))());
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch });
  const view = render(<MemoryRouter><RuntimeProvider adapter={adapter}><I18nProvider><ProvidersPage /></I18nProvider></RuntimeProvider></MemoryRouter>);
  return { ...view, checks: () => fetchImpl.mock.calls.filter(([u]) => String(u).endsWith('/providers/check')) };
}
const quiet = () => new Promise((r) => setTimeout(r, 60));
afterEach(() => { window.localStorage.removeItem(LANGUAGE_STORAGE_KEY); setLanguageForTests('en'); });

describe('checking the providers from their page', () => {
  it('a recent check is not made again; the button makes one and shows the new answer', async () => {
    let now = codex({ auth: 'NOT_AUTHENTICATED' });
    const { checks } = page(() => [now]);
    const button = await screen.findByRole('button', { name: 'Check now' });
    await quiet();
    expect(checks()).toHaveLength(0);
    const card = () => document.querySelector('[data-provider="codex"]');
    expect(card()).toHaveTextContent(/Not authenticated/i);
    now = codex({ checkedAt: at(0) });
    await userEvent.setup().click(button);
    expect(await screen.findByText('Checked just now.')).toBeInTheDocument();
    await waitFor(() => expect(card()).not.toHaveTextContent(/Not authenticated/i));
    expect(checks()).toHaveLength(1);
    const init = checks()[0][1]!;
    expect((init.headers as Record<string, string>)['X-Kelvyron-Intent']).toBe('provider-check');
    expect(init.body).toBe('{}');
  });

  it('never checked, or more than an hour ago: checked once when the page opens, even when that fails', async () => {
    for (const checkedAt of [null, at(-61 * MIN)]) {
      const { checks, unmount } = page(() => [codex(), codex({ id: 'claude-code', checkedAt })], { check: () => jsonResponse({ error: { code: 'INTERNAL', message: 'x' } }, 500) });
      expect(await within(await screen.findByTestId('provider-check')).findByRole('alert')).toHaveTextContent('The providers could not be checked');
      await quiet();
      expect(checks()).toHaveLength(1);
      unmount();
    }
  });

  it('never by itself, and without a button, for the read-only access and the demo', async () => {
    const { checks, unmount } = page(() => [codex({ checkedAt: null })], { session: TOKEN });
    await screen.findByText('codex', { selector: 'h3' });
    await quiet();
    expect(checks()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    unmount();
    const demo = new DemoRuntimeAdapter(); const spy = vi.spyOn(demo, 'checkProviders');
    render(<MemoryRouter><RuntimeProvider adapter={demo}><ProvidersPage /></RuntimeProvider></MemoryRouter>);
    await screen.findByRole('heading', { name: 'AI model providers' });
    await quiet();
    expect(spy).not.toHaveBeenCalled(); expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
  });

  it('when a login ends: the date, and in the last day the command that renews it', async () => {
    for (const [ms, label, command] of [[9 * 24 * 60 * MIN, 'Login valid until', false], [60 * MIN, 'Login valid until', true], [-MIN, 'Login ended on', true]] as const) {
      const { unmount } = page(() => [codex({ login: { endsAt: at(ms), command: 'codex login' } })]);
      const login = await screen.findByTestId('provider-login');
      expect(login).toHaveTextContent(label);
      expect(login.textContent!.includes('codex login')).toBe(command);
      unmount();
    }
    expect(mapProvider(codex({ login: { endsAt: at(0), command: 'x; rm -rf ~' } })).login!.command).toBeNull();
    for (const login of [undefined, null, {}, { endsAt: 'soon' }]) expect(mapProvider(codex({ login })).login).toBeNull();
    expect(() => mapProviderCheck({ providers: [] })).toThrow(TypeError);
  });

  it('in French, with what the last check said', async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'fr');
    page(() => [codex({ limitations: ['The last check says: codex is not available: codex not found'] }), codex({ id: 'x', limitations: ['Not checked yet.'] })]);
    expect(await screen.findByRole('button', { name: 'Vérifier maintenant' })).toBeInTheDocument();
    expect(screen.getByText(/La dernière vérification dit/)).toBeInTheDocument();
    expect(screen.getByText('Pas encore vérifié.')).toBeInTheDocument();
  });
});
