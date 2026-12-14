// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import themeInitSource from '../public/theme-init.js?raw';
import indexHtml from '../index.html?raw';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { renderApp } from './helpers';

afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); delete document.documentElement.dataset.theme; });

describe('detail drawer', () => {
  it('is a modal dialog that traps focus, hides the background and returns focus on Escape', async () => {
    const user = userEvent.setup();
    const { container } = renderApp(new DemoRuntimeAdapter(), '/agents');
    const row = (await screen.findByText('Operations Manager')).closest('tr')!;
    row.focus();
    await user.keyboard('{Enter}');

    const dialog = await screen.findByRole('dialog', { name: 'Operations Manager' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveFocus();
    expect(container).toHaveAttribute('inert');
    expect(container).toHaveAttribute('aria-hidden', 'true');

    const focusables = [...dialog.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')];
    const first = focusables[0], last = focusables[focusables.length - 1];
    expect(first).toHaveAccessibleName('Close details');

    // Shift+Tab from the dialog itself wraps to the last control, Tab from the last wraps to the first.
    await user.tab({ shift: true });
    expect(last).toHaveFocus();
    await user.tab();
    expect(first).toHaveFocus();
    await user.tab({ shift: true });
    expect(last).toHaveFocus();
    for (let i = 0; i < focusables.length * 2; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container).not.toHaveAttribute('inert');
    expect(container).not.toHaveAttribute('aria-hidden');
    expect(row).toHaveFocus();
  });

  it('closes from the close button and restores focus', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/agents');
    const row = (await screen.findByText('Operations Manager')).closest('tr')!;
    await user.click(row);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close details' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(row).toHaveFocus();
  });
});

describe('command palette modality', () => {
  it('traps focus, makes the app inert and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    const { container } = renderApp(new DemoRuntimeAdapter(), '/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    const trigger = screen.getByRole('button', { name: 'Search and jump to' });
    await user.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    expect(within(dialog).getByRole('combobox')).toHaveFocus();
    expect(container).toHaveAttribute('inert');
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container).not.toHaveAttribute('inert');
    expect(trigger).toHaveFocus();
  });
});

describe('phone layout for tables', () => {
  function stubWidth(wide: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('min-width') ? wide : false, media: query,
      addEventListener: () => {}, removeEventListener: () => {},
    }));
  }

  it('renders stacked rows below md that keep sorting and selection', async () => {
    stubWidth(false);
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/agents');
    const list = await screen.findByRole('list', { name: 'Agents' });
    expect(screen.queryByRole('table')).toBeNull();
    const titles = () => within(list).getAllByRole('button').map((b) => b.querySelector('p')?.textContent);

    await user.selectOptions(screen.getByLabelText('Sort by'), 'Agent');
    const dirButton = () => screen.getByRole('button', { name: /switch to (ascending|descending)/ });
    // Normalise to ascending whatever direction carried over from the initial sort.
    if (/switch to ascending/.test(dirButton().getAttribute('aria-label') ?? dirButton().textContent ?? '')) await user.click(dirButton());
    const asc = titles();
    expect(asc).toEqual([...asc].sort((a, b) => String(a).localeCompare(String(b))));
    await user.click(screen.getByRole('button', { name: /switch to descending/ }));
    expect(titles()).toEqual([...asc].reverse());

    const card = within(list).getByRole('button', { name: /Operations Manager/ });
    expect(within(card).getByText('Domain')).toBeInTheDocument();
    await user.click(card);
    expect(await screen.findByRole('dialog', { name: 'Operations Manager' })).toBeInTheDocument();
    expect(card).toHaveAttribute('aria-pressed', 'true');
    await user.keyboard('{Escape}');
    expect(card).toHaveFocus();
  });
});

describe('theme bootstrap script', () => {
  const source = themeInitSource;
  const run = () => new Function(source)();

  it('applies the system light preference before React mounts', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('light'), media: q }));
    run();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('prefers the stored choice over the system preference', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('light'), media: q }));
    window.localStorage.setItem('bootstrap.theme', 'dark');
    run();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('is loaded from an external file before the stylesheet, with no inline script', () => {
    const html = indexHtml;
    expect(html).toMatch(/<script src="\/theme-init\.js"><\/script>/);
    expect(html).not.toMatch(/<script>(?!<)/);
    expect(html).not.toMatch(/unsafe-inline'[^"]*script|script-src[^;]*unsafe/);
  });
});
