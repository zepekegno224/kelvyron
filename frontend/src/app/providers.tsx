import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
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
}

const RuntimeContext = createContext<RuntimeContextValue | null>(null);

export function RuntimeProvider({ adapter, children }: { adapter: RuntimeAdapter; children: ReactNode }) {
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [revision, setRevision] = useState(0);
  const [lastEvent, setLastEvent] = useState<RuntimeEvent | null>(null);

  useEffect(() => {
    const sub = adapter.subscribe(
      // Mission output lines only arrive on per-mission streams; they never trigger a global refetch.
      (event) => { if (event.type === 'mission.output') return; setLastEvent(event); setRevision((r) => r + 1); },
      setConnection,
    );
    return () => sub.close();
  }, [adapter]);

  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  const value = useMemo(() => ({ adapter, connection, revision, lastEvent, refresh }), [adapter, connection, revision, lastEvent, refresh]);
  return <RuntimeContext.Provider value={value}>{children}</RuntimeContext.Provider>;
}

export function useRuntime(): RuntimeContextValue {
  const ctx = useContext(RuntimeContext);
  if (!ctx) throw new Error('useRuntime must be used inside RuntimeProvider');
  return ctx;
}
