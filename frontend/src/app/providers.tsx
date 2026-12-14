import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ConnectionState, RuntimeAdapter } from '../services/api/adapter';
import type { RuntimeEvent } from '../types/events';

interface RuntimeContextValue {
  adapter: RuntimeAdapter;
  connection: ConnectionState;
  /** Incremented on every live event, so data hooks can refetch. Never changes in demo mode. */
  revision: number;
  lastEvent: RuntimeEvent | null;
  /** Refetches every read model (after sign-in, sign-out or an action). */
  refresh: () => void;
  /** Multi-project: the chosen project's id, or null for the project the server serves. */
  project: string | null;
  /** Chooses another project: every page is rebuilt, so nothing of the previous project stays shown. */
  setProject: (id: string | null) => void;
}

const RuntimeContext = createContext<RuntimeContextValue | null>(null);

/** Where the chosen project is remembered in this browser (its id only). */
export const PROJECT_STORAGE_KEY = 'kelvyron.project';
const PROJECT_ID_RE = /^[0-9a-f]{20}$/;

function storedProject(): string | null {
  try { const v = window.localStorage.getItem(PROJECT_STORAGE_KEY); return v && PROJECT_ID_RE.test(v) ? v : null; } catch { return null; }
}
function storeProject(id: string | null): void {
  try { if (id) window.localStorage.setItem(PROJECT_STORAGE_KEY, id); else window.localStorage.removeItem(PROJECT_STORAGE_KEY); } catch { /* storage unavailable: kept in memory */ }
}

export function RuntimeProvider({ adapter, children }: { adapter: RuntimeAdapter; children: ReactNode }) {
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [revision, setRevision] = useState(0);
  const [lastEvent, setLastEvent] = useState<RuntimeEvent | null>(null);
  // The adapter is told before the first request, so the first page already reads the right project.
  const [project, setProjectState] = useState<string | null>(() => {
    if (!adapter.setProject) return null;
    const id = storedProject();
    adapter.setProject(id);
    return id;
  });

  const setProject = useCallback((id: string | null) => {
    if (!adapter.setProject) return;
    adapter.setProject(id);
    storeProject(id);
    setLastEvent(null);
    setProjectState(id);
  }, [adapter]);

  // The server no longer knows the chosen project (removed, or another Bootstrap home): back to its own.
  useEffect(() => {
    if (!adapter.setProject) return undefined;
    adapter.onProjectLost = () => { storeProject(null); setProjectState(null); };
    return () => { adapter.onProjectLost = null; };
  }, [adapter]);

  useEffect(() => {
    const sub = adapter.subscribe(
      // Mission output lines only arrive on per-mission streams; they never trigger a global refetch.
      (event) => { if (event.type === 'mission.output') return; setLastEvent(event); setRevision((r) => r + 1); },
      setConnection,
    );
    return () => sub.close();
  }, [adapter, project]);

  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  const value = useMemo(() => ({ adapter, connection, revision, lastEvent, refresh, project, setProject }), [adapter, connection, revision, lastEvent, refresh, project, setProject]);
  // Keyed by project: switching rebuilds every page and drops what was loaded for the previous one.
  return <RuntimeContext.Provider value={value}><Fragment key={project ?? 'served'}>{children}</Fragment></RuntimeContext.Provider>;
}

export function useRuntime(): RuntimeContextValue {
  const ctx = useContext(RuntimeContext);
  if (!ctx) throw new Error('useRuntime must be used inside RuntimeProvider');
  return ctx;
}
