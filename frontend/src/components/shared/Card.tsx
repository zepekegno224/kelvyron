// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { ReactNode } from 'react';
import { tr } from '../../i18n';

export function Card({ title, action, children, className = '', bodyClassName = 'p-4', id }: {
  title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; id?: string;
}) {
  return (
    <section id={id} className={`min-w-0 rounded-[var(--radius-card)] border border-border bg-surface ${className}`}>
      {title && (
        <header className="flex h-11 items-center justify-between gap-2 border-b border-border px-4">
          <h2 className="text-[13px] font-semibold text-text">{title}</h2>
          {action}
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/** Small text link used in card headers. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="mt-0.5 break-words text-[13px] text-text">{children}</dd>
    </div>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="mb-1.5 text-xs font-medium text-faint">{children}</p>;
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className="flex items-center gap-2.5">
      <div role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1 w-full overflow-hidden rounded-full bg-surface-3">
        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-8 shrink-0 text-right text-xs tabular-nums text-muted">{tr('{n}%', { n: pct })}</span>
    </div>
  );
}

export function Mono({ children }: { children: ReactNode }) {
  // A long command wraps at its spaces instead of running out of its panel; a word (an id such as
  // apr-c4d811) is kept whole, since the browser would otherwise also break it at a hyphen.
  const text = Array.isArray(children) && children.every((c) => typeof c === 'string' || typeof c === 'number') ? children.join('') : children;
  const words = typeof text === 'string' ? text.split(/( +)/).map((w, i) => (w.trim() ? <span key={i} className="whitespace-nowrap">{w}</span> : w)) : text;
  return <code className="box-decoration-clone rounded-[5px] border border-border bg-surface-2 px-1 py-px font-mono text-[12px] text-text">{words}</code>;
}
