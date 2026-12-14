// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

const state = vi.hoisted(() => ({ fail: true }));
vi.mock('../src/pages/ControlCenterPage', () => ({
  ControlCenterPage: () => { if (state.fail) throw new Error('control broke'); return <p>control ok</p>; },
}));

import { routes } from '../src/app/router';

describe('A412-03: the Control center route has its own error boundary', () => {
  afterEach(() => vi.restoreAllMocks());
  it('catches a Control center render error inside the route, without relying on the AppShell boundary', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const control = routes[0].children!.find((r) => r.path === 'control')!;
    // Mounted on its own (no AppShell): only the route-level boundary can catch the error.
    const router = createMemoryRouter([{ path: '/control', element: control.element, errorElement: <p>router error page</p> }], { initialEntries: ['/control'] });
    render(<RouterProvider router={router} />);
    expect(await screen.findByTestId('error-boundary')).toHaveTextContent('Control center could not be displayed');
    expect(screen.getByText('control broke')).toBeInTheDocument();
    expect(screen.queryByText('router error page')).toBeNull();
  });
});
