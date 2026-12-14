// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { ReactNode } from 'react';
import type { ResourceState } from '../../hooks/useResource';
import { ErrorState, Loading } from './states';

/** Renders loading and error states uniformly, then the content with the loaded data. */
export function Resource<T>({ state, children, label }: { state: ResourceState<T> & { reload: () => void }; children: (data: T) => ReactNode; label?: string }) {
  if (state.status === 'loading') return <Loading label={label} />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={state.reload} />;
  return <>{children(state.data)}</>;
}
