// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { THEME_STORAGE_KEY } from '../src/app/theme';
import { offlineAdapter, renderApp } from './helpers';

afterEach(() => { window.localStorage.clear(); delete document.documentElement.dataset.theme; vi.unstubAllGlobals(); });

function stubSystemTheme(light: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('light') ? light : !light, media: query,
    addEventListener: () => {}, removeEventListener: () => {},
  }));
}

describe('theme', () => {
  it('defaults to the system preference and persists an explicit choice', async () => {
    stubSystemTheme(false);
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/');
    expect(document.documentElement.dataset.theme).toBe('dark');
    await user.click(screen.getByRole('button', { name: 'Session' }));
    const group = screen.getByRole('radiogroup', { name: 'Theme' });
    expect(within(group).getByRole('radio', { name: /System/ })).toHaveAttribute('aria-checked', 'true');
    await user.click(within(group).getByRole('radio', { name: /Light/ }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(within(group).getByRole('radio', { name: /Light/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('follows a light system preference by default', async () => {
    stubSystemTheme(true);
    renderApp(new DemoRuntimeAdapter(), '/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('restores the stored preference and stores nothing else', async () => {
    stubSystemTheme(false);
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light');
    // Settings, not Home: Home remembers the last visit (bootstrap.brief.lastVisit) by design.
    renderApp(new DemoRuntimeAdapter(), '/settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(Object.keys(window.localStorage)).toEqual([THEME_STORAGE_KEY]);
  });
});

describe('command palette', () => {
  it('opens with Ctrl+K and navigates to a page', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await user.keyboard('{Control>}k{/Control}');
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    await user.type(within(dialog).getByRole('combobox'), 'security');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Security' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();
  });

  it('finds loaded records from the header trigger and opens their details', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await user.click(screen.getByRole('button', { name: 'Search and jump to' }));
    await user.type(screen.getByRole('combobox'), 'runbook');
    const option = await screen.findByRole('option', { name: /Draft incident runbook/ });
    await user.click(option);
    expect(await screen.findByRole('dialog')).toHaveTextContent('Draft incident runbook');
  });

  it('closes with Escape and lists no records when the runtime is unreachable', async () => {
    const user = userEvent.setup();
    renderApp(offlineAdapter(), '/');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(screen.getByRole('combobox'), 'runbook');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();
  });
});

describe('demo labelling', () => {
  it('labels the header runtime state as demo, never as online', async () => {
    renderApp(new DemoRuntimeAdapter(), '/');
    const health = await screen.findByLabelText('Runtime health');
    expect(health).toHaveTextContent('Demo runtime');
    expect(health).not.toHaveTextContent(/online/i);
  });
});
