// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { N_ } from '../../i18n';

/**
 * Shared selection of the Control center, carried in the URL so every facet reads the same
 * selection, links can be shared and the browser Back button walks the trail.
 * run: workflow run, task, agent, mission, deliverable (ids only, validated).
 */
export const TRACE_KEYS = ['run', 'task', 'agent', 'mission', 'deliverable'] as const;
export type TraceKey = (typeof TRACE_KEYS)[number];
export type Trace = Partial<Record<TraceKey, string>>;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const validTraceId = (v: string | null | undefined): v is string => !!v && ID_RE.test(v);

/** The four facets of the Control center, in the order work flows through them. */
export type FacetKey = 'process' | 'dependencies' | 'execution' | 'deliverables';
/** label, step and question are English (N_): show them with tr(). */
export interface Facet { key: FacetKey; label: string; step: string; question: string }

export const CONTROL_PATH = '/control';
export const FACETS: Facet[] = [
  { key: 'process', label: N_('Process'), step: N_('Plan'), question: N_('How the workflow is built, stage by stage') },
  { key: 'dependencies', label: N_('Dependencies'), step: N_('Organize'), question: N_('What depends on what, what blocks, what runs in parallel') },
  { key: 'execution', label: N_('Execution'), step: N_('Execute'), question: N_('What agents are doing: missions, events, logs') },
  { key: 'deliverables', label: N_('Deliverables'), step: N_('Deliver'), question: N_('What was produced, its versions and its origin') },
];
/** Names used by earlier links (the four separate pages), still understood. */
// Map lookups (never plain-object indexing): a URL value such as "constructor" or "__proto__"
// must not resolve to an inherited Object.prototype member (A411-04).
const FACET_ALIASES = new Map<string, FacetKey>([['workflows', 'process'], ['executions', 'execution'], ['workflow', 'process'], ['graph', 'dependencies']]);
const FACET_KEYS = new Map<string, FacetKey>(FACETS.map((f) => [f.key, f.key]));
export const facetFrom = (v: string | null | undefined): FacetKey | null =>
  !v ? null : FACET_KEYS.get(v) ?? FACET_ALIASES.get(v) ?? null;

export function traceSearch(trace: Trace, facet?: FacetKey): string {
  const p = new URLSearchParams();
  if (facet) p.set('facet', facet);
  for (const k of TRACE_KEYS) if (validTraceId(trace[k])) p.set(k, trace[k]!);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Link to one facet of the Control center with the given selection (invalid ids are dropped). */
export const traceHref = (facet: FacetKey, trace: Trace) => `${CONTROL_PATH}${traceSearch(trace, facet)}`;

/** Link to a workflow run on the Process facet. */
export const runHref = (id: string) => traceHref('process', { run: id });

/** Reads the shared context from the URL and updates it (null removes a key). */
export function useTrace(): [Trace, (patch: Partial<Record<TraceKey, string | null>>) => void] {
  const [params, setParams] = useSearchParams();
  const key = params.toString();
  const trace = useMemo(() => {
    const t: Trace = {};
    for (const k of TRACE_KEYS) { const v = params.get(k); if (validTraceId(v)) t[k] = v; }
    return t;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const update = useCallback((patch: Partial<Record<TraceKey, string | null>>) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined || !validTraceId(v)) next.delete(k); else next.set(k, v);
      }
      return next;
    });
  }, [setParams]);
  return [trace, update];
}

/** The current facet (?facet=, validated; Process when absent or unknown) and a setter that keeps the selection. */
export function useFacet(): [FacetKey, (f: FacetKey) => void] {
  const [params, setParams] = useSearchParams();
  const facet = facetFrom(params.get('facet')) ?? 'process';
  const set = useCallback((f: FacetKey) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    next.set('facet', f);
    return next;
  }), [setParams]);
  return [facet, set];
}

/** Changes the selection and, optionally, the facet in one navigation (one history entry). */
export function useControlNav(): (patch: Partial<Record<TraceKey, string | null>>, facet?: FacetKey) => void {
  const [, setParams] = useSearchParams();
  return useCallback((patch, facet) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === undefined || !validTraceId(v)) next.delete(k); else next.set(k, v);
    }
    if (facet) next.set('facet', facet);
    return next;
  }), [setParams]);
}
