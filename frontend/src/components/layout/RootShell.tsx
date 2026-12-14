// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Link, Outlet, useLocation } from 'react-router-dom';
import { Coins, LogIn, Monitor, Moon, ScrollText, Sun, UserCircle2 } from 'lucide-react';
import { useTheme, type ThemePreference } from '../../app/theme';
import { selectors, useResource } from '../../hooks/useResource';
import { visibleText } from '../../utils/visible';
import { RouteErrorBoundary } from '../shared/ErrorBoundary';
import { BrandLogo } from './BrandLogo';
import { SessionGate } from '../../app/SessionGate';

const NEXT_THEME: Record<ThemePreference, ThemePreference> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_ICON = { system: Monitor, light: Sun, dark: Moon };

/**
 * The pages outside any project (workspaces, app/workspace.ts): the list of projects and the
 * sign-in page. No sidebar: every other page belongs to a project and lives under its address.
 */
export function RootShell() {
  const { pathname } = useLocation();
  const session = useResource(selectors.session);
  const theme = useTheme();
  const ThemeIcon = THEME_ICON[theme.preference];
  const human = session.status === 'success' && session.data.authenticated && session.data.kind === 'human' ? session.data : null;
  const title = { '/login': 'Sign in', '/server/audit': 'Server log', '/usage': 'Usage, all projects' }[pathname] ?? 'Projects';

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[70] focus:rounded-md focus:bg-primary-strong focus:px-3 focus:py-1.5 focus:text-on-primary">Skip to content</a>
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-3 border-b border-border bg-bg/85 px-4 backdrop-blur-md lg:px-8">
        <Link to="/" aria-label="All projects" className="flex items-center"><BrandLogo className="-ml-1.5 block h-9 w-36" /></Link>
        <span className="flex-1" />
        {human && (
          <Link to="/usage" data-testid="all-usage" className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-muted hover:bg-surface-2 hover:text-text">
            <Coins aria-hidden className="size-4" />Usage
          </Link>
        )}
        {human && (
          <Link to="/server/audit" data-testid="server-log" className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-muted hover:bg-surface-2 hover:text-text">
            <ScrollText aria-hidden className="size-4" />Server log
          </Link>
        )}
        <button type="button" onClick={() => theme.setPreference(NEXT_THEME[theme.preference])} aria-label={`Theme: ${theme.preference}. Change theme`}
          className="grid size-8 place-items-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-text">
          <ThemeIcon aria-hidden className="size-4" />
        </button>
        {human ? (
          <Link to="/login" className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-muted hover:bg-surface-2 hover:text-text">
            <UserCircle2 aria-hidden className="size-4" />{visibleText(human.principal ?? 'Signed in')}
          </Link>
        ) : pathname !== '/login' && (
          <Link to="/login" className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] font-medium text-primary hover:bg-surface-2">
            <LogIn aria-hidden className="size-4" />Sign in
          </Link>
        )}
      </header>
      <main id="main" className="mx-auto w-full max-w-[1100px] flex-1 px-4 pb-10 pt-6 lg:px-8">
        <h1 className="mb-1.5 text-[22px] font-semibold leading-tight tracking-[-0.02em]">{title}</h1>
        <RouteErrorBoundary label={title}><SessionGate><Outlet /></SessionGate></RouteErrorBoundary>
      </main>
    </div>
  );
}
