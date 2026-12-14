// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useEffect, useState } from 'react';
import { useRuntime } from '../../app/providers';
import type { RuntimeAdapter } from '../../services/api/adapter';
import type { ResourceState } from '../../hooks/useResource';

/**
 * Like useResource, for loads that depend on a parameter (a selected id). `key` identifies the
 * request: a new key restarts the load and drops late answers for the previous one. A null key
 * means "nothing selected" and stays idle.
 */
export function useAdapterQuery<T>(key: string | null, load: (adapter: RuntimeAdapter) => Promise<T>): (ResourceState<T> | { status: 'idle'; data: undefined; error: undefined }) & { reload: () => void } {
  const { adapter, revision } = useRuntime();
  const [state, setState] = useState<{ key: string | null; s: ResourceState<T> }>({ key: null, s: { status: 'loading', data: undefined, error: undefined } });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    // Same key refreshed by a runtime event: keep showing the last answer until the new one arrives
    // (task runs report progress often; blanking the inspector on each event would flicker).
    setState((prev) => (prev.key === key && prev.s.status === 'success' ? prev : { key, s: { status: 'loading', data: undefined, error: undefined } }));
    load(adapter).then(
      (data) => { if (!cancelled) setState({ key, s: { status: 'success', data, error: undefined } }); },
      (error: unknown) => { if (!cancelled) setState({ key, s: { status: 'error', data: undefined, error } }); },
    );
    return () => { cancelled = true; };
    // `load` is derived from `key`; re-running on key change is the contract.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter, key, revision, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  if (key === null) return { status: 'idle', data: undefined, error: undefined, reload };
  if (state.key !== key) return { status: 'loading', data: undefined, error: undefined, reload };
  return { ...state.s, reload };
}
