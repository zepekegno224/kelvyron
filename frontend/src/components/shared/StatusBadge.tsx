// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { AlertTriangle, CheckCircle2, CircleDashed, CircleHelp, Info, Loader, MinusCircle, XCircle } from 'lucide-react';
import { toneFor, type Tone } from '../../utils/status';
import { humanize } from '../../utils/format';
import { VERIFICATION_STATUSES } from '../../types/domain';
import { tr } from '../../i18n';

const VERBATIM = new Set<string>(VERIFICATION_STATUSES);

const STYLES: Record<Tone, string> = {
  success: 'bg-success/12 text-success',
  info: 'bg-info/12 text-info',
  warning: 'bg-warning/14 text-warning',
  danger: 'bg-danger/14 text-danger',
  neutral: 'bg-surface-3 text-muted',
  workflow: 'bg-primary/14 text-primary',
  // UNKNOWN is deliberately not green, has no fill and a dashed outline.
  unknown: 'bg-transparent text-muted border border-dashed border-muted/70',
};

const ICONS: Record<Tone, typeof Info> = {
  success: CheckCircle2, info: Info, warning: AlertTriangle, danger: XCircle,
  neutral: MinusCircle, workflow: Loader, unknown: CircleHelp,
};

/** Status pill with icon and text: never color alone. */
export function StatusBadge({ status, label, tone }: { status: string; label?: string; tone?: Tone }) {
  const t = tone ?? toneFor(status);
  const Icon = status === 'DRAFT' ? CircleDashed : ICONS[t];
  return (
    <span data-tone={t} data-status={status} className={`inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-full pl-1.5 pr-2 text-[11.5px] font-medium leading-none ${STYLES[t]}`}>
      <Icon aria-hidden className="size-3 shrink-0" strokeWidth={2.25} />
      {label ?? (VERBATIM.has(status) || !/^[A-Z_]+$/.test(status) ? status : tr(humanize(status)))}
    </span>
  );
}
