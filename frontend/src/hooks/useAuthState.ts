// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useState } from 'react';
import { useRuntime } from '../app/providers';
import type { WebAuthState } from '../types/domain';

/** The public web sign-in state (GET /auth/status), refreshed with the runtime revision. */
export function useAuthState(): { data: WebAuthState | null; error: unknown } {
  const { adapter, revision } = useRuntime();
  const [state, setState] = useState<{ data: WebAuthState | null; error: unknown }>({ data: null, error: null });
  useEffect(() => {
    let cancelled = false;
    adapter.getAuthState().then((data) => !cancelled && setState({ data, error: null }), (error: unknown) => !cancelled && setState({ data: null, error }));
    return () => { cancelled = true; };
  }, [adapter, revision]);
  return state;
}
