// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { ApiAuthError } from '../services/api/errors';
import { useRuntime } from './providers';
import { tr } from '../i18n';

/** How often a signed-in page checks that its session still holds, while the tab is visible. */
export const SESSION_CHECK_MS = 60_000;

type GateState = 'checking' | 'in' | 'out';

/**
 * Every page but the sign-in page needs a session. The runtime already refuses every read without
 * one (401); this gate makes the interface follow: when the session is missing or has expired, the
 * page is replaced by the sign-in page, which brings the person back here afterwards (`next`).
 * The session is checked when the page opens, whenever the runtime refuses it, every minute while
 * the tab is visible, when the tab becomes visible again and when the live stream drops.
 * The runtime being unreachable is not a sign-out: the pages say so themselves. Demo mode has no
 * sign-in and passes through.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const { adapter, authCheck, connection } = useRuntime();
  const location = useLocation();
  const live = adapter.mode === 'live';
  const [state, setState] = useState<GateState>(live ? 'checking' : 'in');
  const [tick, setTick] = useState(0);
  const onLogin = location.pathname === '/login';

  // On the sign-in page nothing is checked; leaving it (signed in, or not) starts a fresh check, so
  // an earlier "signed out" never sends the person back.
  useEffect(() => {
    if (!live) return undefined;
    if (onLogin) { setState('checking'); return undefined; }
    let cancelled = false;
    adapter.getSession().then(
      (s) => { if (!cancelled) setState(s.authenticated ? 'in' : 'out'); },
      (e: unknown) => { if (!cancelled) setState((prev) => (e instanceof ApiAuthError && e.status === 401 ? 'out' : prev === 'checking' ? 'in' : prev)); },
    );
    return () => { cancelled = true; };
  }, [adapter, live, authCheck, tick, onLogin]);

  // A stream that drops may mean the session ended: check it.
  useEffect(() => { if (live && (connection === 'reconnecting' || connection === 'closed')) setTick((n) => n + 1); }, [live, connection]);

  useEffect(() => {
    if (!live) return undefined;
    const check = () => { if (document.visibilityState === 'visible') setTick((n) => n + 1); };
    const timer = setInterval(check, SESSION_CHECK_MS);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, [live]);

  if (!live || onLogin) return <>{children}</>;
  if (state === 'out') {
    const here = `${location.pathname}${location.search}`;
    return <Navigate to={`/login${here === '/' ? '' : `?next=${encodeURIComponent(here)}`}`} replace />;
  }
  if (state === 'checking') {
    return (
      <p role="status" data-testid="session-check" className="flex items-center gap-2 p-6 text-[13px] text-muted">
        <Loader2 aria-hidden className="size-4 motion-safe:animate-spin" />{tr('Checking your session...')}
      </p>
    );
  }
  return <>{children}</>;
}
