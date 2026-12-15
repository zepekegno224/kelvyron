// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { FlaskConical } from 'lucide-react';
import { tr } from '../../i18n';

/** Thin, always visible bar. Demo data must never be mistaken for a real runtime. */
export function DemoBanner() {
  return (
    <div role="status" data-testid="demo-banner"
      className="flex min-h-8 shrink-0 items-center gap-x-2.5 gap-y-1 border-b border-warning/25 bg-[repeating-linear-gradient(135deg,transparent_0_10px,color-mix(in_srgb,var(--warning)_6%,transparent)_10px_20px)] px-4 py-1 text-xs leading-snug">
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-warning/15 px-2 py-0.5 font-medium text-warning">
        <FlaskConical aria-hidden className="size-3" />{tr('Demonstration data')}
      </span>
      <span className="min-w-0 text-muted sm:hidden">{tr('Sample records only. No action runs.')}</span>
      <span className="hidden min-w-0 text-muted sm:inline">{tr('Nothing on screen comes from a KELVYRON runtime, and no action executes anything.')}</span>
    </div>
  );
}
