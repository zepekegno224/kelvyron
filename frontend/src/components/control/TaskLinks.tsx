// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Link } from 'react-router-dom';
import { traceHref, type FacetKey, type Trace } from './trace';

const LABELS: Record<FacetKey, string> = {
  process: 'See it in the workflow', dependencies: 'Explore its dependencies', execution: 'Follow its execution', deliverables: 'See its deliverables',
};

/** Jumps from the selection to the other facets of the Control center, keeping the selection. */
export function FacetJumps({ trace, exclude }: { trace: Trace; exclude?: FacetKey }) {
  const keys = (['process', 'dependencies', 'execution', 'deliverables'] as FacetKey[]).filter((k) => k !== exclude && (k !== 'process' || trace.run));
  return (
    <ul aria-label="Open in another facet" className="flex flex-wrap gap-1.5">
      {keys.map((k) => (
        <li key={k}><Link to={traceHref(k, trace)} className="inline-flex h-7 items-center rounded-md border border-border-strong bg-surface-2 px-2.5 text-xs font-medium text-text transition-colors hover:bg-surface-3">{LABELS[k]}</Link></li>
      ))}
    </ul>
  );
}
