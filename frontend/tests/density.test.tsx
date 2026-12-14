// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { renderApp } from './helpers';

/**
 * Composition of the control room (replaces the density ceilings of the "airy" version, which
 * counted borders and text nodes in a scrolling column; the room has no such column). What is
 * checked instead: the canvas owns the screen, overlays are the compact HUD set and nothing more,
 * no sheet is open by default, no detail hides behind a disclosure, and the always-visible
 * controls stay within a budget so the HUD cannot creep back into a dashboard.
 */
const HUD_BUDGET = 24;

describe('Control room composition (demo, default view)', () => {
  it.each(['/control', '/control?run=run-sd-0142'])('%s', async (path) => {
    renderApp(new DemoRuntimeAdapter(), path);
    const room = await screen.findByTestId('control-room');
    await waitFor(() => expect(room.querySelector('[aria-busy="true"], .skeleton')).toBeNull(), { timeout: 3000 });
    // Focus layout: the room fills main, without page padding or a second h1.
    expect(room.closest('main')!.className).not.toMatch(/px-4/);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    // HUD overlays.
    expect(within(room).getByRole('tablist', { name: 'Control center facets' })).toBeInTheDocument();
    expect(within(room).getByTestId('kpi-chips').querySelectorAll('[data-kpi]')).toHaveLength(4);
    expect(within(room).getByRole('region', { name: 'Legend' })).toBeInTheDocument();
    expect(within(room).getByTestId('event-ticker')).toBeInTheDocument();
    // Closed by default.
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(room.querySelector('[data-testid="lists-sheet"]')).toBeNull();
    expect(room.querySelector('details:not(.cc-help)')).toBeNull();
    // The canvas (with a run) or the run chooser over the empty grid (without).
    if (path.includes('run=')) {
      expect(await within(room).findByTestId('room-canvas')).toBeInTheDocument();
      expect(within(room).getByRole('group', { name: 'Zoom' })).toBeInTheDocument();
    } else {
      expect(await within(room).findByText('Choose a workflow run')).toBeInTheDocument();
    }
    // Always-visible controls outside the canvas stay within budget.
    const canvas = room.querySelector('[data-testid="room-canvas"]');
    const controls = [...room.querySelectorAll('a[href], button, select, input, summary')].filter((e) => !canvas?.contains(e));
    expect(controls.length).toBeLessThanOrEqual(HUD_BUDGET);
  });
});
