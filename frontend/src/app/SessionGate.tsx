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
/** After the expiry the runtime gave, the check waits this long, so the runtime has ended the session. */
export const EXPIRY_GRACE_MS = 1_000;
/** Longest delay a timer accepts (about 24.8 days); a later expiry is left to the regular checks. */
const MAX_TIMER_MS = 2_147_483_647;

/** When the session ends if nothing touches it: the sooner of its idle and absolute expiry, or null. */
export function sessionEnd(s: { expiresAt: string | null; idleExpiresAt: string | null }): number | null {
  const times = [s.expiresAt, s.idleExpiresAt].map((t) => (t ? Date.parse(t) : NaN)).filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

type GateState = 'checking' | 'in' | 'out';

/**
 * Every page but the sign-in page needs a session. The runtime already refuses every read without
 * one (401); this gate makes the interface follow: when the session is missing or has expired, the
 * page is replaced by the sign-in page, which brings the person back here afterwards (`next`).
 * The session is checked when the page opens, whenever the runtime refuses it, at the time the
 * runtime said it ends (idle or absolute expiry, checked again because any request pushes the idle
 * expiry back), every minute while the tab is visible, when the tab becomes visible or gets the
 * focus again, when the page comes back from the browser cache, when the network comes back and
 * when the live stream drops. When it has ended, every page reloads its data, so nothing still
 * shows the person as signed in (the header), and the sign-in page opens.
 * The runtime being unreachable is not a sign-out: the pages say so themselves. Demo mode has no
 * sign-in and passes through.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const { adapter, authCheck, connection, refresh } = useRuntime();
  const location = useLocation();
  const live = adapter.mode === 'live';
  const [state, setState] = useState<GateState>(live ? 'checking' : 'in');
  const [tick, setTick] = useState(0);
  const [end, setEnd] = useState<number | null>(null);
  const onLogin = location.pathname === '/login';

  // On the sign-in page nothing is checked; leaving it (signed in, or not) starts a fresh check, so
  // an earlier "signed out" never sends the person back.
  useEffect(() => {
    if (!live) return undefined;
    if (onLogin) { setState('checking'); return undefined; }
    let cancelled = false;
    adapter.getSession().then(
      (s) => { if (!cancelled) { setState(s.authenticated ? 'in' : 'out'); setEnd(s.authenticated ? sessionEnd(s) : null); } },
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
    for (const type of ['focus', 'pageshow', 'online'] as const) window.addEventListener(type, check);
    return () => {
      clearInterval(timer); document.removeEventListener('visibilitychange', check);
      for (const type of ['focus', 'pageshow', 'online'] as const) window.removeEventListener(type, check);
    };
  }, [live]);

  // Checked again right after the time the runtime said the session ends. A timer that was due while
  // the computer slept runs at wake-up, so the page does not wait for the next minute.
  useEffect(() => {
    if (!live || onLogin || state !== 'in' || end === null) return undefined;
    const delay = Math.max(end - Date.now(), 0) + EXPIRY_GRACE_MS;
    if (delay > MAX_TIMER_MS) return undefined;
    const timer = setTimeout(() => setTick((n) => n + 1), delay);
    return () => clearTimeout(timer);
  }, [live, onLogin, state, end]);

  // Signed out: every page reloads its data, so the header no longer shows the person as signed in.
  useEffect(() => { if (live && state === 'out') refresh(); }, [live, state, refresh]);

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
