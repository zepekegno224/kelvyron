// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useState, Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { navItemFor } from '../../app/navigation';
import { useRuntime } from '../../app/providers';
import { CommandPalette, isPaletteShortcut } from './CommandPalette';
import { DemoBanner } from './DemoBanner';
import { RouteErrorBoundary } from '../shared/ErrorBoundary';
import { Header } from './Header';
import { Sidebar } from './Sidebar';
import { SessionGate } from '../../app/SessionGate';
import { Loading } from '../shared/states';
import { tr } from '../../i18n';

export function AppShell() {
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const { adapter } = useRuntime();
  const { pathname } = useLocation();
  const item = navItemFor(pathname);
  const isDetail = pathname.split('/').filter(Boolean).length > 1;
  // The control room is a focus layout: icon rail, no page padding, the canvas fills the rest.
  const room = item.layout === 'room';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (isPaletteShortcut(e)) { e.preventDefault(); setPalette((p) => !p); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="flex h-full flex-col print:block print:h-auto">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[70] focus:rounded-md focus:bg-primary-strong focus:px-3 focus:py-1.5 focus:text-on-primary">{tr('Skip to content')}</a>
      {adapter.mode === 'demo' && <DemoBanner />}
      <div className="flex min-h-0 flex-1 print:block">
        <Sidebar open={open} onNavigate={() => setOpen(false)} compact={room} />
        {open && <div aria-hidden className="anim-fade fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setOpen(false)} />}
        {/* relative: visually hidden text (sr-only, absolutely positioned) stays inside the area that
            scrolls; without it, it is placed against the page and makes the page scroll too. */}
        <div className={`relative flex min-w-0 flex-1 flex-col print:static print:block print:overflow-visible ${room ? 'overflow-hidden' : 'overflow-y-auto'}`}>
          <Header onMenu={() => setOpen((o) => !o)} sidebarOpen={open} onSearch={() => setPalette(true)} />
          <main id="main" key={pathname} className={room ? 'relative min-h-0 w-full flex-1' : `w-full ${pathname === '/' ? '' : 'max-w-[1680px] '}flex-1 px-4 pb-10 pt-6 lg:px-8 print:p-0`}>
            {!item.ownTitle && <h1 className={isDetail ? 'sr-only' : 'mb-1.5 text-[22px] font-semibold leading-tight tracking-[-0.02em]'}>{tr(item.label)}</h1>}
            <RouteErrorBoundary label={item.label}><SessionGate><Suspense fallback={<Loading label={tr('Loading')} rows={2} />}><Outlet /></Suspense></SessionGate></RouteErrorBoundary>
          </main>
        </div>
      </div>
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
    </div>
  );
}
