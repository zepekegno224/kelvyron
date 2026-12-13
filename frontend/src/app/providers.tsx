import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ConnectionState, RuntimeAdapter } from '../services/api/adapter';
import type { RuntimeEvent } from '../types/events';

interface RuntimeContextValue {
  adapter: RuntimeAdapter;
  connection: ConnectionState;
  /** Incremented on every live event, so data hooks can refetch. Never changes in demo mode. */
  revision: number;
  lastEvent: RuntimeEvent | null;
}

const RuntimeContext = createContext<RuntimeContextValue | null>(null);

export function RuntimeProvider({ adapter, children }: { adapter: RuntimeAdapter; children: ReactNode }) {
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [revision, setRevision] = useState(0);
  const [lastEvent, setLastEvent] = useState<RuntimeEvent | null>(null);

  useEffect(() => {
    const sub = adapter.subscribe(
      (event) => { setLastEvent(event); setRevision((r) => r + 1); },
      setConnection,
    );
    return () => sub.close();
  }, [adapter]);

  const value = useMemo(() => ({ adapter, connection, revision, lastEvent }), [adapter, connection, revision, lastEvent]);
  return <RuntimeContext.Provider value={value}>{children}</RuntimeContext.Provider>;
}

export function useRuntime(): RuntimeContextValue {
  const ctx = useContext(RuntimeContext);
  if (!ctx) throw new Error('useRuntime must be used inside RuntimeProvider');
  return ctx;
}
