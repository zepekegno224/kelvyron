// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Eye, FilePen, Globe, KeyRound, Trash2, type LucideIcon } from 'lucide-react';
import type { Approval, ApprovalClass } from '../../types/domain';
import { humanize, relativeTime } from '../../utils/format';
import { N_, tr, trc } from '../../i18n';

/** What each class lets happen, in English: show it with tr(CLASS_HELP[cls]). */
export const CLASS_HELP: Record<ApprovalClass, string> = {
  READ_ONLY: N_('Reads data only.'),
  LOCAL_WRITE: N_('Writes inside the local workspace.'),
  SENSITIVE: N_('Touches protected configuration, secrets or decisions.'),
  DESTRUCTIVE: N_('Deletes or overwrites data. Usually irreversible.'),
  EXTERNAL: N_('Leaves this machine: network, remote repositories or third parties.'),
};

const RISK: Record<ApprovalClass, { icon: LucideIcon; rail: string; tag: string; high: boolean }> = {
  READ_ONLY: { icon: Eye, rail: 'bg-border-strong', tag: 'bg-surface-3 text-muted', high: false },
  LOCAL_WRITE: { icon: FilePen, rail: 'bg-info/60', tag: 'bg-info/12 text-info', high: false },
  SENSITIVE: { icon: KeyRound, rail: 'bg-warning/70', tag: 'bg-warning/14 text-warning', high: false },
  EXTERNAL: { icon: Globe, rail: 'bg-warning', tag: 'bg-warning/16 text-warning ring-1 ring-inset ring-warning/35', high: true },
  DESTRUCTIVE: { icon: Trash2, rail: 'bg-danger', tag: 'bg-danger/16 text-danger ring-1 ring-inset ring-danger/40', high: true },
};

export const isHighRisk = (c: ApprovalClass) => RISK[c].high;

/** Risk class tag: icon and text, louder for DESTRUCTIVE and EXTERNAL. */
export function RiskTag({ cls, size = 'sm' }: { cls: ApprovalClass; size?: 'sm' | 'md' }) {
  const r = RISK[cls];
  return (
    <span data-risk={cls} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md font-semibold ${r.tag} ${size === 'md' ? 'h-6 px-2 text-[12px]' : 'h-5 px-1.5 text-[11.5px]'}`}>
      <r.icon aria-hidden className={size === 'md' ? 'size-3.5' : 'size-3'} strokeWidth={2.25} />
      {tr(humanize(cls))}
    </span>
  );
}

function RiskRail({ cls }: { cls: ApprovalClass }) {
  return <span aria-hidden className={`absolute inset-y-0 left-0 w-[3px] ${RISK[cls].rail}`} />;
}

/** Shown when the runtime reports that the stored approval record fails its signature check. */
export function IntegrityWarning({ className = 'mx-4 mb-2 ml-5' }: { className?: string }) {
  return (
    <p role="alert" data-integrity="TAMPERED" className={`${className} rounded-md bg-danger/12 px-2 py-1 text-xs font-semibold text-danger`}>
      {tr('Integrity check failed: this record was modified outside the approval broker. Do not grant it; inspect it with kelvyron approval list in a terminal.')}
    </p>
  );
}

/** Expiry text, urgent (danger) under 30 minutes. */
export function expiryOf(expiresAt: string | null, now = Date.now()): { text: string; urgent: boolean } {
  if (!expiresAt) return { text: tr('no expiry'), urgent: false };
  const left = Date.parse(expiresAt) - now;
  return { text: left <= 0 ? tr('expired') : tr('expires {when}', { when: relativeTime(expiresAt) }), urgent: left < 30 * 60 * 1000 };
}

/**
 * Pending request as one row of the decision queue: risk class, exact action and target, why it was
 * asked (context, else scope), who asked and when, expiry (red when close), and the Review button.
 */
export function ApprovalCard({ approval: a, selected, onOpen }: { approval: Approval; selected: boolean; onOpen: () => void }) {
  const exp = expiryOf(a.expiresAt);
  return (
    <article data-approval={a.id}
      className={`relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 pl-5 transition-colors hover:bg-surface-2 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto] ${selected ? 'bg-primary/[0.06]' : ''}`}>
      <RiskRail cls={a.class} />
      <span className="hidden sm:block"><RiskTag cls={a.class} /></span>
      <div className="min-w-0">
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="sm:hidden"><RiskTag cls={a.class} /></span>
          <span className="shrink-0 font-mono text-[13px] font-semibold">{a.action}</span>
          <span className="min-w-0 truncate font-mono text-[12px] text-muted" title={a.target}>{a.target}</span>
        </p>
        <p className="mt-0.5 truncate text-xs text-muted" title={a.context ?? a.scope}>{a.context || a.scope || tr('No context provided by the requester.')}</p>
        {a.integrity === 'TAMPERED' && <IntegrityWarning className="mt-1.5" />}
      </div>
      <div className="flex items-center gap-4 text-xs">
        <span className="hidden w-44 truncate text-faint xl:block" title={tr('{by} in {environment}', { by: a.requestedBy, environment: a.environment })}>{a.requestedBy} · {relativeTime(a.requestedAt)}</span>
        <span className={`hidden w-28 whitespace-nowrap text-right tabular-nums md:block ${exp.urgent ? 'font-medium text-danger' : 'text-faint'}`}>{exp.text}</span>
        <button type="button" onClick={onOpen} aria-current={selected} aria-label={tr('Review {action} on {target}', { action: a.action, target: a.target })}
          className="h-8 shrink-0 rounded-md border border-border-strong bg-surface px-3 text-[13px] font-medium text-text hover:bg-surface-3 after:absolute after:inset-0 after:content-['']">
          {trc('verb', 'Review')}
        </button>
      </div>
    </article>
  );
}
