// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useEffect, useState } from 'react';
import { useRuntime } from '../app/providers';
import type { RuntimeAdapter } from '../services/api/adapter';

export type ResourceState<T> =
  | { status: 'loading'; data: undefined; error: undefined }
  | { status: 'success'; data: T; error: undefined }
  | { status: 'error'; data: undefined; error: unknown };

/** Loads one read model through the adapter. Refetches when live events arrive, and when `also` changes. */
export function useResource<T>(load: (adapter: RuntimeAdapter) => Promise<T>, also = 0): ResourceState<T> & { reload: () => void } {
  const { adapter, revision } = useRuntime();
  const [state, setState] = useState<ResourceState<T>>({ status: 'loading', data: undefined, error: undefined });
  const [nonce, setNonce] = useState(0);
  // `load` is expected to be a stable module-level selector.
  const run = useCallback(load, []);

  useEffect(() => {
    let cancelled = false;
    run(adapter).then(
      (data) => !cancelled && setState({ status: 'success', data, error: undefined }),
      (error: unknown) => !cancelled && setState({ status: 'error', data: undefined, error }),
    );
    return () => { cancelled = true; };
  }, [adapter, run, revision, nonce, also]);

  const reload = useCallback(() => {
    setState({ status: 'loading', data: undefined, error: undefined });
    setNonce((n) => n + 1);
  }, []);
  return { ...state, reload };
}

export const selectors = {
  status: (a: RuntimeAdapter) => a.getRuntimeStatus(),
  session: (a: RuntimeAdapter) => a.getSession(),
  projects: (a: RuntimeAdapter) => a.listProjects(),
  agents: (a: RuntimeAdapter) => a.listAgents(),
  tasks: (a: RuntimeAdapter) => a.listTasks(),
  workflows: (a: RuntimeAdapter) => a.listWorkflowRuns(),
  providers: (a: RuntimeAdapter) => a.listProviders(),
  approvals: (a: RuntimeAdapter) => a.listApprovals(),
  security: (a: RuntimeAdapter) => a.getSecurityReport(),
  activity: (a: RuntimeAdapter) => a.listActivity(),
  /** Complete pending approvals and failed checks: the source of every "needs attention" count. */
  attention: (a: RuntimeAdapter) => a.getAttention(),
  auditIntegrity: (a: RuntimeAdapter) => a.getAuditIntegrity(),
  policies: (a: RuntimeAdapter) => a.getPolicies(),
};
