import { useMemo } from 'react';
import { createBrowserRouter, createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { RuntimeAdapter } from '../services/api/adapter';
import { RuntimeProvider } from './providers';
import { routes } from './router';
import { ThemeProvider } from './theme';

/** `initialPath` switches to an in-memory router (used by tests). */
export function App({ adapter, initialPath }: { adapter: RuntimeAdapter; initialPath?: string }) {
  const router = useMemo(
    () => (initialPath ? createMemoryRouter(routes, { initialEntries: [initialPath] }) : createBrowserRouter(routes)),
    [initialPath],
  );
  return (
    <ThemeProvider>
      <RuntimeProvider adapter={adapter}>
        <RouterProvider router={router} />
      </RuntimeProvider>
    </ThemeProvider>
  );
}
