// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { ChevronDown, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { tr } from '../../i18n';

const CONTROL = 'h-8 rounded-md border border-border bg-surface-2 text-[13px] text-text transition-colors hover:border-border-strong focus:border-primary focus:outline-none';

export function SearchInput({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string }) {
  return (
    <label className="relative flex min-w-0 flex-[1_1_12rem] items-center sm:max-w-xs">
      <span className="sr-only">{label}</span>
      <Search aria-hidden className="pointer-events-none absolute left-2.5 size-3.5 text-faint" />
      <input
        type="search"
        value={value}
        maxLength={200}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? label}
        className={`${CONTROL} w-full pl-8 pr-2 placeholder:text-faint`}
      />
    </label>
  );
}

export function SelectFilter<T extends string>({ value, onChange, label, options }: {
  value: T | 'ALL'; onChange: (v: T | 'ALL') => void; label: string; options: readonly { value: T; label: string }[];
}) {
  return (
    <label className="relative flex items-center gap-2 text-xs text-muted">
      <span>{label}</span>
      <span className="relative flex items-center">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value as T | 'ALL')}
          className={`${CONTROL} appearance-none pl-2.5 pr-7`}
        >
          <option value="ALL">{tr('All')}</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <ChevronDown aria-hidden className="pointer-events-none absolute right-2 size-3.5 text-faint" />
      </span>
    </label>
  );
}

export function Toolbar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-3 py-2.5">{children}</div>;
}

/** Segmented filter chips (status, class). */
export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs transition-colors ${active ? 'bg-surface-3 font-medium text-text shadow-[inset_0_0_0_1px_var(--border-strong)]' : 'text-muted hover:bg-surface-2 hover:text-text'}`}>
      {children}
    </button>
  );
}

export function Button({ children, onClick, variant = 'secondary', disabled, type = 'button' }: {
  children: ReactNode; onClick?: () => void; variant?: 'primary' | 'secondary' | 'ghost'; disabled?: boolean; type?: 'button' | 'submit';
}) {
  const styles = {
    primary: 'bg-primary-strong text-on-primary hover:brightness-110',
    secondary: 'border border-border-strong bg-surface-2 text-text hover:bg-surface-3',
    ghost: 'text-muted hover:bg-surface-2 hover:text-text',
  }[variant];
  return (
    <button type={type} onClick={onClick} disabled={disabled}
      className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${styles}`}>
      {children}
    </button>
  );
}
