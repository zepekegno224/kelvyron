// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Suspense } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { Coins, LogIn, Monitor, Moon, ScrollText, Sun, UserCircle2 } from 'lucide-react';
import { useTheme, type ThemePreference } from '../../app/theme';
import { selectors, useResource } from '../../hooks/useResource';
import { visibleText } from '../../utils/visible';
import { RouteErrorBoundary } from '../shared/ErrorBoundary';
import { BrandLogo } from './BrandLogo';
import { SessionGate } from '../../app/SessionGate';
import { Loading } from '../shared/states';
import { LanguageSelect } from './LanguageSelect';
import { LicenseNotice } from './LicenseNotice';
import { N_, tr } from '../../i18n';

const NEXT_THEME: Record<ThemePreference, ThemePreference> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_ICON = { system: Monitor, light: Sun, dark: Moon };
const THEME_NAME: Record<ThemePreference, string> = { system: N_('system'), light: N_('light'), dark: N_('dark') };
const TITLES: Record<string, string> = { '/login': N_('Sign in'), '/server/audit': N_('Server log'), '/usage': N_('Usage, all projects') };

/**
 * The pages outside any project (workspaces, app/workspace.ts): the list of projects and the
 * sign-in page. No sidebar: every other page belongs to a project and lives under its address.
 * The header carries the language choice, so it can be changed before signing in.
 */
export function RootShell() {
  const { pathname } = useLocation();
  const session = useResource(selectors.session);
  const theme = useTheme();
  const ThemeIcon = THEME_ICON[theme.preference];
  const human = session.status === 'success' && session.data.authenticated && session.data.kind === 'human' ? session.data : null;
  const title = tr(Object.hasOwn(TITLES, pathname) ? TITLES[pathname] : N_('Projects'));

  return (
    <div className="relative flex h-full flex-col overflow-y-auto">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[70] focus:rounded-md focus:bg-primary-strong focus:px-3 focus:py-1.5 focus:text-on-primary">{tr('Skip to content')}</a>
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-3 border-b border-border bg-bg/85 px-4 backdrop-blur-md lg:px-8">
        <Link to="/" aria-label={tr('All projects')} className="flex items-center"><BrandLogo className="-ml-1 w-[195px]" /></Link>
        <span className="flex-1" />
        {human && (
          <Link to="/usage" data-testid="all-usage" className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-muted hover:bg-surface-2 hover:text-text">
            <Coins aria-hidden className="size-4" />{tr('Usage')}
          </Link>
        )}
        {human && (
          <Link to="/server/audit" data-testid="server-log" className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-muted hover:bg-surface-2 hover:text-text">
            <ScrollText aria-hidden className="size-4" />{tr('Server log')}
          </Link>
        )}
        <LanguageSelect />
        <button type="button" onClick={() => theme.setPreference(NEXT_THEME[theme.preference])} aria-label={tr('Theme: {theme}. Change theme', { theme: tr(THEME_NAME[theme.preference]) })}
          className="grid size-8 place-items-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-text">
          <ThemeIcon aria-hidden className="size-4" />
        </button>
        {human ? (
          <Link to="/login" className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-muted hover:bg-surface-2 hover:text-text">
            <UserCircle2 aria-hidden className="size-4" />{human.principal != null ? visibleText(human.principal) : tr('Signed in')}
          </Link>
        ) : pathname !== '/login' && (
          <Link to="/login" className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] font-medium text-primary hover:bg-surface-2">
            <LogIn aria-hidden className="size-4" />{tr('Sign in')}
          </Link>
        )}
      </header>
      <main id="main" className="mx-auto w-full max-w-[1100px] flex-1 px-4 pb-10 pt-6 lg:px-8">
        <h1 className="mb-1.5 text-[22px] font-semibold leading-tight tracking-[-0.02em]">{title}</h1>
        <RouteErrorBoundary label={title}><SessionGate><Suspense fallback={<Loading label={tr('Loading')} rows={2} />}><Outlet /></Suspense></SessionGate></RouteErrorBoundary>
      </main>
      <footer className="mx-auto w-full max-w-[1100px] px-4 pb-6 lg:px-8"><LicenseNotice /></footer>
    </div>
  );
}
