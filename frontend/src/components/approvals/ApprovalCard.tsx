import { Eye, FilePen, Globe, KeyRound, Trash2, type LucideIcon } from 'lucide-react';
import type { Approval, ApprovalClass } from '../../types/domain';
import { humanize, relativeTime } from '../../utils/format';

export const CLASS_HELP: Record<ApprovalClass, string> = {
  READ_ONLY: 'Reads data only.',
  LOCAL_WRITE: 'Writes inside the local workspace.',
  SENSITIVE: 'Touches protected configuration, secrets or decisions.',
  DESTRUCTIVE: 'Deletes or overwrites data. Usually irreversible.',
  EXTERNAL: 'Leaves this machine: network, remote repositories or third parties.',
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
      {humanize(cls)}
    </span>
  );
}

function RiskRail({ cls }: { cls: ApprovalClass }) {
  return <span aria-hidden className={`absolute inset-y-0 left-0 w-[3px] ${RISK[cls].rail}`} />;
}

/** Shown when the runtime reports that the stored approval record fails its signature check. */
export function IntegrityWarning() {
  return (
    <p role="alert" data-integrity="TAMPERED" className="mx-4 mb-2 ml-5 rounded-md bg-danger/12 px-2 py-1 text-xs font-semibold text-danger">
      Integrity check failed: this record was modified outside the approval broker. Do not grant it; inspect it with bootstrap approval list in a terminal.
    </p>
  );
}

/** Pending request card: risk class, exact action, target and scope are the most legible things. */
export function ApprovalCard({ approval: a, selected, onOpen }: { approval: Approval; selected: boolean; onOpen: () => void }) {
  const high = isHighRisk(a.class);
  return (
    <article data-approval={a.id}
      className={`relative overflow-hidden rounded-[var(--radius-card)] border bg-surface transition-colors hover:border-border-strong ${selected ? 'border-primary/60' : high ? (a.class === 'DESTRUCTIVE' ? 'border-danger/30' : 'border-warning/30') : 'border-border'}`}>
      <RiskRail cls={a.class} />
      <div className="flex items-start justify-between gap-3 px-4 pb-2 pl-5 pt-3.5">
        <div className="min-w-0">
          <RiskTag cls={a.class} size="md" />
          <p className="mt-1.5 text-xs text-muted">{CLASS_HELP[a.class]}</p>
        </div>
        <span className="shrink-0 text-xs tabular-nums text-faint">{a.expiresAt ? `expires ${relativeTime(a.expiresAt)}` : 'no expiry'}</span>
      </div>
      {a.integrity === 'TAMPERED' && <IntegrityWarning />}
      <dl className="grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1.5 px-4 pb-3.5 pl-5 text-[13px]">
        <dt className="text-faint">Action</dt><dd className="min-w-0 font-mono text-[12.5px] font-semibold">{a.action}</dd>
        <dt className="text-faint">Target</dt><dd className="min-w-0 break-all font-mono text-[12.5px]">{a.target}</dd>
        <dt className="text-faint">Scope</dt><dd className="min-w-0 text-muted">{a.scope || 'not specified'}</dd>
      </dl>
      <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-2 pl-5 text-xs text-faint">
        <span className="truncate">{a.requestedBy} in <span className="font-mono text-[11.5px]">{a.environment}</span></span>
        <button type="button" onClick={onOpen} aria-current={selected}
          className="shrink-0 font-medium text-primary after:absolute after:inset-0 after:content-[''] hover:underline">
          Review request
        </button>
      </div>
    </article>
  );
}
