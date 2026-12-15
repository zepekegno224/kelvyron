// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Interface language in the running app: Automatic follows the project language served by the
// runtime status, an explicit choice in the session menu wins and is kept, and the page language
// (<html lang>) follows.
import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { LANGUAGE_STORAGE_KEY, setLanguageForTests } from '../src/i18n';
import { fakeHttp, renderApp } from './helpers';

class FrenchProject extends DemoRuntimeAdapter {
  getRuntimeStatus = async () => ({ ...(await new DemoRuntimeAdapter().getRuntimeStatus()), language: 'fr' as const });
}

afterEach(() => { window.localStorage.clear(); setLanguageForTests('en'); document.documentElement.lang = ''; });

describe('interface language', () => {
  it('is English by default, without a project language', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/');
    await user.click(await screen.findByRole('button', { name: 'Session' }));
    const group = screen.getByRole('radiogroup', { name: 'Language' });
    expect(within(group).getByRole('radio', { name: 'Automatic' })).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.lang).toBe('en');
  });

  it('Automatic follows the project language; an explicit choice wins and is kept', async () => {
    const user = userEvent.setup();
    renderApp(new FrenchProject(), '/');
    await waitFor(() => expect(document.documentElement.lang).toBe('fr'));
    await user.click(await screen.findByRole('button', { name: 'Session' }));
    const group = screen.getByRole('radiogroup', { name: 'Langue' });
    expect(within(group).getByRole('radio', { name: 'Automatique' })).toHaveAttribute('aria-checked', 'true');
    await user.click(within(group).getByRole('radio', { name: 'English' }));
    await waitFor(() => expect(document.documentElement.lang).toBe('en'));
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('en');
    await user.click(await screen.findByRole('button', { name: 'Session' }));
    expect(within(screen.getByRole('radiogroup', { name: 'Language' })).getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true');
  });

  it('can be changed on the sign-in page, before signing in', async () => {
    const user = userEvent.setup();
    const { adapter } = fakeHttp({ '/session': { authenticated: false, kind: 'none' }, '/projects': { items: [] } });
    renderApp(adapter, '/login', { root: true });
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    await user.selectOptions(screen.getByTestId('language-select'), 'fr');
    expect(await screen.findByRole('heading', { level: 1, name: 'Se connecter' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('fr');
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('fr');
    expect(screen.getByTestId('language-select')).toHaveValue('fr');
  });
});
