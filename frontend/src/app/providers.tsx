// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConnectionState, RuntimeAdapter } from '../services/api/adapter';
import type { RuntimeEvent } from '../types/events';
import { pageNavigation, rememberProject } from './workspace';

/** Refresh interval of the pages while no live event stream is open. */
export const FALLBACK_REFRESH_MS = 30_000;

interface RuntimeContextValue {
  adapter: RuntimeAdapter;
  connection: ConnectionState;
  /** Incremented on every live event, so data hooks can refetch. Never changes in demo mode. */
  revision: number;
  lastEvent: RuntimeEvent | null;
  /** Refetches every read model (after sign-in, sign-out or an action). */
  refresh: () => void;
  /** Workspaces (app/workspace.ts): each project has its own address. False in demo mode. */
  workspaces: boolean;
  /** The project of this workspace (from the address), or null outside one (the list of projects). */
  project: string | null;
  /** Incremented when another project changes ("projects.changed"): only the list of projects refetches. */
  projectsRevision: number;
  /** Incremented when the runtime refused the session (401): the session gate checks it again. */
  authCheck: number;
}

const RuntimeContext = createContext<RuntimeContextValue | null>(null);

export function RuntimeProvider({ adapter, project = null, children }: { adapter: RuntimeAdapter; project?: string | null; children: ReactNode }) {
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [revision, setRevision] = useState(0);
  const [lastEvent, setLastEvent] = useState<RuntimeEvent | null>(null);
  const [projectsRevision, setProjectsRevision] = useState(0);
  const [authCheck, setAuthCheck] = useState(0);
  const workspaces = typeof adapter.setProject === 'function';
  // The adapter is told before the first request, so the first page already reads the right project.
  useState(() => { adapter.setProject?.(project); return null; });

  useEffect(() => { if (workspaces && project) rememberProject(project); }, [workspaces, project]);
  // The server no longer knows this project (removed, or another KELVYRON home): back to the list.
  useEffect(() => {
    if (!workspaces) return undefined;
    adapter.onProjectLost = () => { rememberProject(null); pageNavigation.assign('/?lost=1'); };
    return () => { adapter.onProjectLost = null; };
  }, [adapter, workspaces]);

  useEffect(() => {
    if (adapter.mode !== 'live') return undefined;
    adapter.onUnauthorized = () => setAuthCheck((n) => n + 1);
    return () => { adapter.onUnauthorized = null; };
  }, [adapter]);

  useEffect(() => {
    const sub = adapter.subscribe(
      // Mission output lines only arrive on per-mission streams; they never trigger a global refetch.
      (event) => {
        if (event.type === 'mission.output') return;
        if (event.type === 'projects.changed') { setProjectsRevision((r) => r + 1); return; }
        setLastEvent(event); setRevision((r) => r + 1);
      },
      setConnection,
    );
    return () => sub.close();
  }, [adapter]);

  // Without a live stream (not open yet, reconnecting, or not offered by the runtime) the pages are
  // refreshed every 30 seconds, so they never stay stale; when the stream comes back after a break,
  // one refresh catches up with what happened meanwhile.
  const previous = useRef<ConnectionState>(connection);
  useEffect(() => {
    if (connection === 'open' && previous.current === 'reconnecting') setRevision((r) => r + 1);
    previous.current = connection;
    if (adapter.mode !== 'live' || connection === 'open' || connection === 'closed') return undefined;
    const id = setInterval(() => setRevision((r) => r + 1), FALLBACK_REFRESH_MS);
    return () => clearInterval(id);
  }, [adapter, connection]);

  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  const value = useMemo(() => ({ adapter, connection, revision, lastEvent, refresh, workspaces, project, projectsRevision, authCheck }), [adapter, connection, revision, lastEvent, refresh, workspaces, project, projectsRevision, authCheck]);
  return <RuntimeContext.Provider value={value}>{children}</RuntimeContext.Provider>;
}

export function useRuntime(): RuntimeContextValue {
  const ctx = useContext(RuntimeContext);
  if (!ctx) throw new Error('useRuntime must be used inside RuntimeProvider');
  return ctx;
}
